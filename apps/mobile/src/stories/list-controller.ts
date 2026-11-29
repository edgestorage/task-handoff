import type { ControlPlaneClient } from '@task-handoff/control-plane-client';
import type { AssistantStorySnapshot } from '@task-handoff/protocol/assistant-stories';
import type { LocalAssistantStoryEntry } from '@task-handoff/protocol/local-assistant-story';
import type { Story } from '@task-handoff/protocol/stories';
import { StoryDecisionChangedEventType } from '@task-handoff/protocol/stories';
import type { MobileControlPlaneConnectionCoordinator, MobileControlPlaneDomain } from '../control-plane/use-mobile-control-plane-runtime';
import { traceDiagnosticTask } from '../observability/diagnostic-timing';
import { diagnosticLog } from '../observability/diagnostic-logs';
import { StoryNodeRecovery } from './story-node-recovery';
import { mergeStoryTreeSnapshot, storyTreeKey } from './story-tree-model';

type StoryList = Awaited<ReturnType<ControlPlaneClient['stories']['list']>>;
export type MobileStoryListState = {
  stories: Story[];
  unavailableNodeIds: string[];
  phase: 'idle' | 'loading' | 'ready' | 'error' | 'offline';
  localAssistant?: LocalAssistantStoryEntry;
  localAssistantPhase: 'idle' | 'loading' | 'ready' | 'error' | 'offline';
  localAssistantError?: string;
  result?: StoryList;
  error?: string;
};

/** One snapshot owner per client lifetime; views and approval projections share it. */
export class MobileStoryListController {
  private state: MobileStoryListState = { stories: [], unavailableNodeIds: [], phase: 'idle', localAssistantPhase: 'idle' };
  private listeners = new Set<() => void>();
  private consumers = 0;
  private unregister?: () => void;
  private domain?: MobileControlPlaneDomain;
  private abort?: AbortController;
  private generation = 0;
  private inFlight?: Promise<StoryList>;
  private timer?: ReturnType<typeof setTimeout>;
  private queued = false;
  private lastError?: unknown;
  private localAssistantStoryKey?: string;
  private readonly nodeRecovery = new StoryNodeRecovery();

  constructor(private readonly client: ControlPlaneClient) {}
  snapshot = () => this.state;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };
  private set(patch: Partial<MobileStoryListState>) {
    this.state = { ...this.state, ...patch };
    for (const listener of this.listeners) listener();
  }

  acquire(coordinator?: Pick<MobileControlPlaneConnectionCoordinator, 'register'>) {
    if (++this.consumers === 1) {
      const domain = this.domain ??= {
        key: 'stories-list', topics: ['stories', 'node.state'], snapshotTopics: ['stories'], background: true,
        start: async (signal: AbortSignal) => { await this.start(signal).catch(() => undefined); },
        stop: () => this.stop(), offline: () => this.stop(),
        onConnectionError: () => this.stop(),
        onEvent: (event: Parameters<MobileControlPlaneDomain['onEvent']>[0]) => {
          // Decisions have their own authority and do not change the Story list.
          if ((event.topic === 'stories' && event.type !== StoryDecisionChangedEventType) || this.nodeRecovery.apply(event)) this.scheduleRefresh();
        },
      };
      this.unregister = coordinator ? coordinator.register(domain) : () => domain.stop();
      if (!coordinator) void domain.start(new AbortController().signal);
    }
    return () => {
      if (--this.consumers !== 0) return;
      this.unregister?.();
      this.unregister = undefined;
      // The coordinator owns stopping registered domains. Keeping its stable
      // domain alive through an immediate React remount avoids abort/restart.
    };
  }

  async start(signal: AbortSignal) {
    // A consumer can request the first snapshot before domain startup runs.
    // Adopt that in-flight request rather than cancelling and duplicating it.
    if (!this.inFlight) this.stop();
    const abort = this.abort ?? new AbortController();
    this.abort = abort;
    const forward = () => abort.abort();
    if (signal.aborted) forward();
    else signal.addEventListener('abort', forward, { once: true });
    try { return await this.refresh(); }
    finally { signal.removeEventListener('abort', forward); }
  }

  stop() {
    this.generation++;
    this.nodeRecovery.reset();
    this.abort?.abort();
    this.abort = undefined;
    this.inFlight = undefined;
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    this.queued = false;
    this.set({ phase: 'offline', localAssistantPhase: 'offline' });
  }

  /** A reader never owns cancellation of the shared HTTP request. */
  async read(signal?: AbortSignal): Promise<StoryList> {
    throwIfAborted(signal);
    if (this.state.phase === 'error') throw this.lastError;
    const result = this.inFlight ? await this.inFlight
      : this.state.phase === 'ready' && this.state.result ? this.state.result : await this.refresh();
    throwIfAborted(signal);
    return result;
  }

  refresh = (): Promise<StoryList> => {
    if (this.inFlight) return this.inFlight;
    this.abort ??= new AbortController();
    const signal = this.abort.signal;
    const generation = this.generation;
    this.lastError = undefined;
    this.set({ phase: 'loading', error: undefined, localAssistantPhase: 'loading', localAssistantError: undefined });
    void this.refreshLocalAssistant(signal, generation);
    const request = traceDiagnosticTask('stories.shared.list', {}, () => this.client.stories.list(undefined, signal), signal)
      .then((result) => {
        if (generation !== this.generation || signal.aborted) throw new Error('Story snapshot was superseded.');
        const filtered = { ...result, stories: this.excludeAssistantStories(result.stories) };
        this.set({ result: filtered, stories: mergeStoryTreeSnapshot(this.excludeAssistantStories(this.state.stories), filtered.stories, filtered.unavailableNodeIds),
          unavailableNodeIds: result.unavailableNodeIds, phase: 'ready' });
        diagnosticLog.info('stories.shared.snapshot', { storyCount: filtered.stories.length, unavailableNodeIds: result.unavailableNodeIds });
        return filtered;
      }).catch((cause: unknown) => {
        if (generation === this.generation && !signal.aborted) {
          this.lastError = cause;
          this.set({ phase: 'error', error: cause instanceof Error ? cause.message : String(cause) });
        }
        throw cause;
      }).finally(() => {
        if (this.inFlight !== request) return;
        this.inFlight = undefined;
        if (this.queued) { this.queued = false; this.scheduleRefresh(); }
      });
    this.inFlight = request;
    return request;
  };

  private async refreshLocalAssistant(signal: AbortSignal, generation: number) {
    try {
      const entry = await traceDiagnosticTask('stories.shared.local-assistant', {}, () => this.client.stories.localAssistant(signal), signal);
      if (generation !== this.generation || signal.aborted) return;
      this.setLocalAssistant(entry);
    } catch (cause) {
      if (generation !== this.generation || signal.aborted) return;
      this.set({ localAssistantPhase: 'error', localAssistantError: cause instanceof Error ? cause.message : String(cause) });
      diagnosticLog.warn('stories.shared.local-assistant-failed', { error: cause instanceof Error ? cause.message : String(cause) });
    }
  }

  private setLocalAssistant(entry: LocalAssistantStoryEntry) {
    if (entry.status === 'available') this.localAssistantStoryKey = storyTreeKey(entry.snapshot.story);
    const stories = this.excludeAssistantStories(this.state.stories);
    const result = this.state.result
      ? { ...this.state.result, stories: this.excludeAssistantStories(this.state.result.stories) }
      : undefined;
    this.set({
      localAssistant: entry,
      localAssistantPhase: 'ready',
      localAssistantError: undefined,
      stories,
      ...(result ? { result } : {}),
    });
  }

  private excludeAssistantStories(stories: Story[]) {
    return this.localAssistantStoryKey
      ? stories.filter((story) => storyTreeKey(story) !== this.localAssistantStoryKey)
      : stories;
  }

  private scheduleRefresh() {
    if (this.inFlight) { this.queued = true; return; }
    if (this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      void this.refresh().catch(() => undefined);
    }, 100);
  }

  // Only authoritative mutation responses may update the shared snapshot.
  replaceStory(story: Story) {
    const replace = (stories: Story[]) => stories.map((entry) => storyTreeKey(entry) === storyTreeKey(story) ? story : entry);
    this.set({ stories: replace(this.state.stories), result: this.state.result && { ...this.state.result, stories: replace(this.state.result.stories) } });
  }
  removeStory(story: Story) {
    const remove = (stories: Story[]) => stories.filter((entry) => storyTreeKey(entry) !== storyTreeKey(story));
    this.set({ stories: remove(this.state.stories), result: this.state.result && { ...this.state.result, stories: remove(this.state.result.stories) } });
  }

  /** Apply the authoritative mutation response, including the assistant Story's hidden state. */
  replaceLocalAssistant(snapshot: AssistantStorySnapshot) {
    this.setLocalAssistant({ status: 'available', snapshot });
  }
}

const controllers = new WeakMap<ControlPlaneClient, MobileStoryListController>();
export function mobileStoryListFor(client: ControlPlaneClient) {
  let controller = controllers.get(client);
  if (!controller) { controller = new MobileStoryListController(client); controllers.set(client, controller); }
  return controller;
}

function throwIfAborted(signal?: AbortSignal) {
  if (signal?.aborted) throw (signal as AbortSignal & { reason?: unknown }).reason ?? new Error('Aborted');
}

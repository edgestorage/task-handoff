import { AI_SESSION_DEFAULT_REASONING_EFFORT, AiSessionGoalSchema, AiSessionReasoningEffortSchema, AiSessionTimelineSchema, AiSessionTurnTimelineSchema, isAiSessionBuiltinModelSelection, isAiSessionEntityModelSelection, isAiSessionModelSelectionAllowedForAgent, isAiSessionSideChat, sameAiSessionModelSelection, sameAiSessionModelSelectionProvider, type AiSessionCommandInput, type AiSessionCommandResult, type AiSessionEntityModelSelection, type AiSessionGoal, type AiSessionModelSelection, type AiSessionReasoningEffort, type AiSessionStatus, type AiSessionTimelineItem } from "@task-handoff/protocol/ai-sessions";
import type { AiSessionActionResult, AiSessionApprovalDecision, AiSessionControlProvider, AiSessionProviderCreateInput, AiSessionProviderCreateResult, AiSessionProviderForkInput, AiSessionProviderForkResult, AiSessionProviderSideChatInput, AiSessionProviderSideChatResult, AiSessionProviderTimelineItemListener, AiSessionSendInput } from "./ai-session-control";
import { aiSessionControlError } from "./ai-session-control";
import type { AiSessionDiscoveryContext, AiSessionDiscoveryProvider } from "./ai-session-discovery";
import type { AiSessionApplyOptions, AiSessionRegistry } from "./ai-session-registry";
import { isAiSessionStorageFailure } from "./ai-session/file-store";
import { CodexAppServerClient, type CodexAppServerClientOptions } from "./codex-app-server/client/client";
import type { CodexAppServerClientLike, CodexThreadResumeOptions } from "./codex-app-server/client/contract";
import type { CodexDynamicToolCall, CodexDynamicToolCallResult, CodexDynamicToolSpec, CodexThreadStartOptions } from "./codex-app-server/client/contract";
import { CodexAppServerConnectionManager, type CodexAppServerConnection } from "./codex-app-server/client/connection-manager";
import type { CodexAppServerEvent, CodexThread, CodexThreadStatus, JsonValue } from "./codex-app-server/protocol/types";
import { CodexAppServerApprovalCoordinator } from "./codex-app-server/session/approval-coordinator";
import { CodexAppServerSessionBinding, type CodexAppSession } from "./codex-app-server/session/binding";
import { CodexAppServerSessionControl } from "./codex-app-server/session/control";
import { codexPermissionOverrides } from "./codex-app-server/session/control";
import { CodexAppServerSessionDiscovery } from "./codex-app-server/session/discovery";
import { CodexAppServerSessionProjector } from "./codex-app-server/session/projector";
import { CodexThreadTitleGenerator } from "./codex-app-server/session/title-generator";
import { CodexAppServerSubscriptionAdapter, codexAppServerSubscriptionCapabilities } from "./codex-app-server/subscription-adapter";
import { AiSessionTimelineStore as CodexTimelineStore } from "./ai-session/timeline-store";
import { CodexAppServerMentions } from "./codex-app-server/mentions";
import { codexItemTimeline, codexThreadTimeline, mergeCodexTimelineItems } from "./codex-app-server/protocol/timeline";
import { AI_SESSION_NEXT_INPUT_OUTPUT_SCHEMA, AiSessionNextInputGenerationError } from "./ai-session-next-input";
import { CODEX_SIDE_CHAT_DEVELOPER_INSTRUCTIONS, codexSideChatBoundaryItem } from "./codex-app-server/side-chat";

type CodexGoalCommandAction =
  | { kind: "clear" }
  | { kind: "set"; options: { objective?: string; status?: NonNullable<AiSessionGoal["status"]>; tokenBudget?: number | null } };

const GOAL_STATUS_COMMANDS: Record<string, NonNullable<AiSessionGoal["status"]>> = {
  pause: "paused",
  resume: "active",
  active: "active",
  blocked: "blocked",
  stall: "blocked",
  usage: "usageLimited",
  "usage-limited": "usageLimited",
  budget: "budgetLimited",
  complete: "complete",
};

export function codexTimelineHistorySource(thread: Pick<CodexThread, "ephemeral" | "historyMode">): "adapter-store" | "codex-native" {
  // Ephemeral threads inherit thread metadata such as historyMode, but their
  // items intentionally never enter native paginated history.
  return thread.ephemeral === true || thread.historyMode !== "paginated" ? "adapter-store" : "codex-native";
}

function parseGoalCommand(argument: string): CodexGoalCommandAction {
  const trimmed = argument.trim();
  if (trimmed.toLowerCase() === "clear") return { kind: "clear" };
  const explicitObjective = /^(?:set|edit)\s+([\s\S]+)$/i.exec(trimmed);
  if (explicitObjective?.[1]?.trim()) {
    return { kind: "set", options: { objective: explicitObjective[1].trim(), status: "active" } };
  }
  const status = GOAL_STATUS_COMMANDS[trimmed.toLowerCase()];
  if (status) return { kind: "set", options: { status } };
  const statusCommand = /^status\s+(\S+)$/i.exec(trimmed);
  if (statusCommand?.[1]) {
    const requested = GOAL_STATUS_COMMANDS[statusCommand[1].toLowerCase()];
    if (requested) return { kind: "set", options: { status: requested } };
    throw aiSessionControlError("AI_SESSION_GOAL_STATUS_INVALID", `Unknown goal status: ${statusCommand[1]}`, 400);
  }
  const budgetCommand = /^budget(?:\s+(.+))?$/i.exec(trimmed);
  if (budgetCommand) {
    const value = budgetCommand[1]?.trim();
    if (!value) throw aiSessionControlError("AI_SESSION_GOAL_BUDGET_INVALID", "A token budget is required.", 400);
    if (["off", "none", "clear"].includes(value.toLowerCase())) {
      return { kind: "set", options: { tokenBudget: null } };
    }
    if (!/^\d+$/.test(value) || Number(value) <= 0 || !Number.isSafeInteger(Number(value))) {
      throw aiSessionControlError("AI_SESSION_GOAL_BUDGET_INVALID", "Goal token budget must be a positive integer.", 400);
    }
    return { kind: "set", options: { tokenBudget: Number(value) } };
  }
  return { kind: "set", options: { objective: trimmed, status: "active" } };
}

function nextInputNonemptyString(value: unknown) {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function codexBuiltinProviderUnsupported() {
  return aiSessionControlError(
    "AI_SESSION_MODEL_SELECTION_UNSUPPORTED",
    "The Codex built-in provider is not available in this runtime.",
    409,
  );
}

function codexModelSelection(selection: AiSessionModelSelection): AiSessionModelSelection {
  if (isAiSessionModelSelectionAllowedForAgent(selection, "codex")) return selection;
  throw codexBuiltinProviderUnsupported();
}

function parseCodexGoal(value: unknown): AiSessionGoal | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const record = value as Record<string, unknown>;
  const parsed = AiSessionGoalSchema.safeParse({
    objective: record.objective,
    status: record.status,
    tokenBudget: record.tokenBudget,
    tokensUsed: record.tokensUsed,
    timeUsedSeconds: record.timeUsedSeconds,
  });
  return parsed.success ? parsed.data : undefined;
}

function requireCodexGoal(value: unknown): AiSessionGoal {
  const goal = parseCodexGoal(value);
  if (!goal) throw aiSessionControlError("AI_SESSION_GOAL_INVALID_RESPONSE", "Codex returned an invalid goal.", 502);
  return goal;
}

export { CodexAppServerClient } from "./codex-app-server/client/client";
type CodexAppServerBridgeOptions = {
  allowSpawn?: boolean;
  createClient?: (options: CodexAppServerClientOptions) => CodexAppServerClientLike;
  ensureAppSessions?: () => Promise<CodexAppSession[]>;
  onEventSourceClose?: () => void;
  onMessageDelta?: (event: {
    sessionId: string;
    providerSessionId: string;
    turnId: string;
    itemId: string;
    delta: string;
  }) => void;
  onTimelineItem?: (event: { sessionId: string; providerSessionId: string; item: AiSessionTimelineItem }) => void;
  onSuccessfulTurn?: (sessionId: string, providerTurnId?: string) => void;
  timelineStorePath?: string;
  threadStartDefaults?: Pick<CodexThreadStartOptions, "model" | "modelProvider">;
  /** Recompute unselected thread defaults from the current instance state. */
  resolveThreadStartDefaults?: () => Pick<CodexThreadStartOptions, "model" | "modelProvider">;
  resolveModelSelection?: (selection: AiSessionModelSelection) => Pick<CodexThreadStartOptions, "model" | "modelProvider">;
  projectModelSelection?: (modelProvider: string, model: string) => AiSessionModelSelection | undefined;
  onDiagnostic?: (diagnostic: Record<string, unknown>) => void;
  dynamicTools?: CodexDynamicToolSpec[];
  onDynamicToolCall?: (call: CodexDynamicToolCall) => Promise<CodexDynamicToolCallResult>;
  projectUnboundThreads?: boolean;
  // The capability document derives from the app-server artifact version.
  // Owners republish their snapshot when that version resolves so a lazy
  // app-server start cannot leave stale capabilities behind.
  onCapabilitiesChanged?: () => void;
  subscriptionIsolationGuard?: () => boolean;
  subscriptionOfficialProviderEnabled?: () => boolean;
  subscriptionOfficialAuthFilePath?: () => string | undefined;
  subscriptionReloadProcess?: () => Promise<void>;
};

export type { CodexAppServerClientLike } from "./codex-app-server/client/contract";

export class CodexAppServerSessionBridge implements AiSessionControlProvider, AiSessionDiscoveryProvider {
  readonly id = "codex-app-server";
  readonly agent = "codex";
  private readonly binding = new CodexAppServerSessionBinding();
  private readonly connection: CodexAppServerConnectionManager;
  private readonly approvalCoordinator: CodexAppServerApprovalCoordinator;
  private readonly control: CodexAppServerSessionControl;
  private readonly discovery: CodexAppServerSessionDiscovery;
  private readonly projector: CodexAppServerSessionProjector;
  private readonly titleGenerator: CodexThreadTitleGenerator;
  private readonly mentions: CodexAppServerMentions;
  readonly subscription: CodexAppServerSubscriptionAdapter;
  private readonly timelineStore?: CodexTimelineStore;
  private readonly injectedClient?: CodexAppServerClientLike;
  private capabilityClient?: CodexAppServerClientLike;
  private readonly options: CodexAppServerBridgeOptions;
  private readonly timelineItemListeners = new Set<AiSessionProviderTimelineItemListener>();
  private readonly timelineSourceByThread = new Map<string, "adapter-store" | "codex-native">();
  private readonly timelineSourceReads = new Map<string, Promise<"adapter-store" | "codex-native">>();
  private readonly checkedForkTurnIdentities = new Set<string>();
  private readonly partialHistoryThreads = new WeakSet<CodexThread>();
  private directCreateRequests = 0;
  private readonly pendingThreadSettings = new Set<string>();

  constructor(
    private readonly registry: AiSessionRegistry,
    clientOrOptions: CodexAppServerClientLike | CodexAppServerBridgeOptions = {},
    injectedOptions: CodexAppServerBridgeOptions = {},
  ) {
    if ("start" in clientOrOptions && "listLoadedThreadIds" in clientOrOptions) {
      this.injectedClient = clientOrOptions;
      this.options = { allowSpawn: true, ...injectedOptions };
    } else {
      this.options = clientOrOptions;
    }
    this.timelineStore = this.options.timelineStorePath
      ? new CodexTimelineStore(this.options.timelineStorePath)
      : undefined;
    const connection = new CodexAppServerConnectionManager({
      injectedClient: this.injectedClient,
      createClient: (options) => this.createClient(options),
      threadResumeOptions: (threadId) => this.threadResumeOptions(threadId, {
        excludeTurns: connection.client?.supportsPaginatedTimeline?.() === true,
      }),
      onEvent: (event) => this.applyProviderEvent(event),
      onInvalidate: () => {
        this.subscription?.connectionInvalidated();
        this.discardEphemeralSideChats();
        this.timelineSourceByThread.clear();
        this.timelineSourceReads.clear();
        this.checkedForkTurnIdentities.clear();
        this.options.onEventSourceClose?.();
        this.approvalCoordinator?.resetConnection();
        this.projector?.resetConnection();
        this.titleGenerator?.resetConnection();
        this.mentions?.resetConnection();
      },
    });
    this.connection = connection;
    this.subscription = new CodexAppServerSubscriptionAdapter({
      readyClient: () => this.requireReadyClient(),
      readClient: async () => this.connection.readyExisting()?.client,
      isolationGuard: this.options.subscriptionIsolationGuard,
      officialProviderEnabled: this.options.subscriptionOfficialProviderEnabled,
      officialAuthFilePath: this.options.subscriptionOfficialAuthFilePath,
      reloadProcess: this.options.subscriptionReloadProcess,
      onDiagnostic: this.options.onDiagnostic,
    });
    this.approvalCoordinator = new CodexAppServerApprovalCoordinator({
      registry,
      currentClient: () => this.connection.client,
      readyClient: () => this.requireReadyClient(),
      readyThreadClient: (threadId) => this.requireReadyThreadClient(threadId),
      findSession: (threadId) => this.registry.getByProviderSessionId("codex", threadId),
      applyThreadSnapshot: (thread) => this.upsertThread(thread, { bindAppSession: true }),
    });
    this.projector = new CodexAppServerSessionProjector({
      registry,
      findSession: (threadId) => this.registry.getByProviderSessionId("codex", threadId),
      clearApprovalSession: (sessionId) => this.approvalCoordinator.clearSession(sessionId),
      attachApprovalLifecycle: (sessionId, lifecycle) => this.approvalCoordinator.attachLifecycle(sessionId, lifecycle),
      latestApprovalSummary: (sessionId) => this.approvalCoordinator.latestForSession(sessionId)?.summary,
      threadForkSupported: () => this.connection.client?.threadForkCapabilities?.().fullHistory === true,
      threadSideChatSupported: () => this.supportsEphemeralSideChat(),
      projectModelSelection: this.options.projectModelSelection,
      onMessageDelta: (event) => this.options.onMessageDelta?.(event),
      onTimelineItem: (event) => {
        if (this.timelineHistorySource(event.providerSessionId) === "adapter-store") {
          this.timelineStore?.upsert(event.providerSessionId, event.item);
        }
        this.options.onTimelineItem?.(event);
        for (const listener of this.timelineItemListeners) listener(event);
      },
    });
    this.titleGenerator = new CodexThreadTitleGenerator({
      currentClient: () => this.connection.client,
      findSession: (threadId) => this.registry.getByProviderSessionId("codex", threadId),
      applyTitle: (threadId, title) => {
        const session = this.registry.getByProviderSessionId("codex", threadId);
        if (session && !session.title?.trim()) this.registry.patch(session.id, { title });
      },
      projectModelSelection: this.options.projectModelSelection,
      resolveModelSelection: this.options.resolveModelSelection,
      onDiagnostic: this.options.onDiagnostic,
    });
    this.mentions = new CodexAppServerMentions({
      readyClient: () => this.requireReadyClient(),
      readyThreadClient: (threadId) => this.requireReadyThreadClient(threadId),
      connectionEpoch: () => this.connection.epoch,
    });
    this.control = new CodexAppServerSessionControl({
      registry,
      readyThreadClient: (threadId) => this.requireReadyThreadClient(threadId),
      validateReferences: (session, references) => this.mentions.validateReferences(session, references),
    });
    this.discovery = new CodexAppServerSessionDiscovery({
      applyThreadSnapshot: (thread) => this.upsertThread(thread, { bindAppSession: true }),
      recoverableThreadIds: () => this.registry.list()
        .filter((session) => (
          session.agent === "codex"
          && Boolean(session.providerSessionId)
          && session.actions?.send !== false
          && session.actions?.close !== false
          && (
            session.status === "running"
            || session.status === "waiting"
            || Boolean(session.activeTurnId)
            || (session.queue.pendingCount > 0 && session.queue.paused !== true)
          )
        ))
        .map((session) => session.providerSessionId as string),
      ensureThreadSubscribed: (client, threadId) => {
        const connection = this.connection.connectionFor(client);
        if (!connection) return Promise.resolve(undefined);
        return this.connection.ensureThreadSubscribed(connection, threadId)
          .then((thread) => thread ? this.hydrateThreadForProjection(client, thread) : undefined);
      },
    });
  }

  private threadResumeOptions(threadId: string, options: { excludeTurns?: boolean } = {}): CodexThreadResumeOptions {
    const session = this.registry.getByProviderSessionId("codex", threadId);
    const selection = session?.modelSelection ? codexModelSelection(session.modelSelection) : undefined;
    return {
      ...(selection ? this.resolveCodexModelSelection(selection) : {}),
      ...(session?.reasoningEffort ? { reasoningEffort: session.reasoningEffort } : {}),
      ...(options.excludeTurns ? { excludeTurns: true } : {}),
    };
  }

  private withResumeExcludeTurns(client: CodexAppServerClientLike, options: CodexThreadResumeOptions): CodexThreadResumeOptions {
    return client.supportsPaginatedTimeline?.() === true ? { ...options, excludeTurns: true } : options;
  }

  /**
   * A paginated thread must not hydrate its complete item history through
   * `thread/resume`: long-lived sessions grow far beyond the WebSocket frame
   * bound. Resume stays metadata-only and the projection rebuilds recent turn
   * summaries from the paginated turn list; only the active turn needs items
   * for live tool activity and sub-agent state.
   */
  private async hydrateThreadForProjection(
    client: CodexAppServerClientLike,
    thread: CodexThread,
    fallbackResumeOptions?: CodexThreadResumeOptions,
  ): Promise<CodexThread> {
    if (thread.ephemeral === true) return thread;
    const threadId = typeof thread.id === "string" ? thread.id.trim() : "";
    if (!threadId) return thread;
    if (thread.historyMode === "paginated" && client.listThreadTurns) {
      const descending = await client.listThreadTurns(threadId, {
        limit: 50,
        maxTurns: 50,
        sortDirection: "desc",
        itemsView: "summary",
      });
      if (descending) {
        const turns = descending.slice().reverse();
        let activeIndex = -1;
        for (let index = turns.length - 1; index >= 0; index -= 1) {
          if (turns[index]?.status === "inProgress") {
            activeIndex = index;
            break;
          }
        }
        if (activeIndex >= 0) {
          const activeTurn = turns[activeIndex];
          const activeTurnId = typeof activeTurn.id === "string" ? activeTurn.id : undefined;
          if (activeTurnId && client.listThreadItems) {
            try {
              const entries = await client.listThreadItems(threadId, activeTurnId);
              if (entries) {
                turns[activeIndex] = {
                  ...activeTurn,
                  items: entries.map((entry) => entry.item),
                  itemsView: "full",
                };
              }
            } catch (error) {
              this.options.onDiagnostic?.({
                code: "CODEX_PAGINATED_ACTIVE_TURN_ITEMS_FAILED",
                threadId,
                turnId: activeTurnId,
                error: error instanceof Error ? error.message : String(error),
              });
            }
          }
        }
        const hydrated: CodexThread = { ...thread, turns };
        this.partialHistoryThreads.add(hydrated);
        return hydrated;
      }
    }
    // Legacy threads on a paginated-capable app-server were resumed without
    // turns by the transport. Reload the full legacy history once so the
    // adapter-owned projection and Timeline remain unchanged.
    if (
      client.resumeThread
      && client.supportsPaginatedTimeline?.() === true
      && (!Array.isArray(thread.turns) || thread.turns.length === 0)
      && thread.historyMode !== "paginated"
    ) {
      const { excludeTurns: _excludeTurns, ...options } = fallbackResumeOptions || this.threadResumeOptions(threadId);
      const full = await client.resumeThread(threadId, options);
      if (full) return full;
    }
    return thread;
  }

  private async readThreadForProjection(client: CodexAppServerClientLike, threadId: string): Promise<CodexThread | undefined> {
    if (!client.readThread) return undefined;
    if (!client.listThreadTurns || client.supportsPaginatedTimeline?.() === false) {
      return client.readThread(threadId, { includeTurns: true });
    }
    const metadata = await client.readThread(threadId, { includeTurns: false });
    if (!metadata) return undefined;
    this.recordTimelineHistorySource(metadata);
    if (metadata.historyMode !== "paginated") {
      return client.readThread(threadId, { includeTurns: true });
    }
    return this.hydrateThreadForProjection(client, metadata);
  }

  private applyThreadSnapshotWithPartialHistory(
    thread: CodexThread,
    context: { creationSource?: AiSessionStatus["creationSource"]; appSessionId?: string; historyAuthoritative?: boolean } = {},
    options: AiSessionApplyOptions = {},
  ) {
    this.projector.applyThreadSnapshot(thread, {
      ...context,
      ...(this.partialHistoryThreads.has(thread) ? { preserveExistingSubAgents: true } : {}),
    }, options);
  }

  subscribeTimelineItems(listener: AiSessionProviderTimelineItemListener) {
    this.timelineItemListeners.add(listener);
    return () => this.timelineItemListeners.delete(listener);
  }

  timelineCapabilities() {
    const client = this.connection.client;
    const reads = Boolean(client?.listThreadItems || (this.timelineStore && client?.readThread));
    return { sessionRead: reads, turnRead: reads, liveItems: true };
  }

  retainTimelineHistory(providerSessionIds: Iterable<string>) {
    return this.timelineStore?.retain(providerSessionIds) || 0;
  }

  /**
   * Ephemeral Codex forks live only in the app-server generation that created
   * them. A lost generation can never restore those threads, so drop their
   * authority records before the next snapshot and let the owner reconcile
   * persisted Timeline files through onEventSourceClose.
   */
  private discardEphemeralSideChats() {
    const sideChats = this.registry.all().filter(isAiSessionSideChat);
    if (!sideChats.length) return;
    for (const session of sideChats) this.registry.discard(session.id);
    this.options.onDiagnostic?.({
      code: "AI_SESSION_SIDE_CHATS_DISCARDED_ON_PROVIDER_RESET",
      count: sideChats.length,
      aiSessionIds: sideChats.map((session) => session.id),
    });
  }

  private timelineHistorySource(providerSessionId: string): "adapter-store" | "codex-native" {
    return this.timelineSourceByThread.get(providerSessionId) || "adapter-store";
  }

  /**
   * A connection generation can find a thread already loaded and therefore
   * skip `thread/resume`, which is normally the source of `historyMode`.
   * Resolve the source from metadata instead of assuming adapter-owned
   * history: that fallback hydrates the complete thread for every read and
   * makes long paginated threads take seconds per Timeline request.
   */
  private async resolveTimelineHistorySource(
    client: CodexAppServerClientLike,
    providerSessionId: string,
  ): Promise<"adapter-store" | "codex-native"> {
    const known = this.timelineSourceByThread.get(providerSessionId);
    if (known) return known;
    const pending = this.timelineSourceReads.get(providerSessionId);
    if (pending) return pending;
    const read = (async () => {
      const thread = client.readThread
        ? await client.readThread(providerSessionId, { includeTurns: false })
        : undefined;
      if (!thread) return "adapter-store" as const;
      this.recordTimelineHistorySource(thread);
      return this.timelineHistorySource(providerSessionId);
    })().finally(() => {
      if (this.timelineSourceReads.get(providerSessionId) === read) {
        this.timelineSourceReads.delete(providerSessionId);
      }
    });
    this.timelineSourceReads.set(providerSessionId, read);
    return read;
  }

  async ensureReady(appSessions: CodexAppSession[] = []) {
    await this.connect(appSessions);
  }

  async sync(appSessions: CodexAppSession[] = []) {
    const ready = await this.connect(appSessions);
    if (!ready || !this.connection.isCurrent(ready)) return;
    try {
      await this.discovery.sync(ready.client, () => this.connection.isCurrent(ready));
      await this.projectAppSessionBindings(ready, () => this.connection.isCurrent(ready));
      await this.repairIncompleteForkHistory(ready, () => this.connection.isCurrent(ready));
    } catch {
      this.connection.markUnhealthy(ready);
    }
  }

  /**
   * Older fork projections could inherit the provider summary while an empty
   * `thread/started` snapshot cleared their inherited turns. Later turns can be
   * appended to such a session, so an empty timeline is not the only symptom:
   * a fork that no longer contains its lineage cut turn is incomplete too. Fork
   * history is authoritative in the provider, so a bounded read repairs those
   * persisted sessions without fabricating turn counts or bodies locally.
   */
  private async repairIncompleteForkHistory(ready: CodexAppServerConnection, isCurrent: () => boolean) {
    const incompleteForks = this.registry.list().filter((session) => {
      if (session.agent !== "codex" || session.lineage?.kind !== "fork" || !session.providerSessionId) {
        return false;
      }
      const turns = session.turns || [];
      if (!turns.length) {
        return Boolean(session.userPrompt?.trim() || session.lastMessage?.trim());
      }
      if (!this.checkedForkTurnIdentities.has(session.id) && turns.some((turn) => !turn.providerTurnId)) {
        return true;
      }
      const throughTurnId = session.lineage.throughTurnId;
      return Boolean(throughTurnId) && !turns.some((turn) => (
        turn.id === throughTurnId || turn.providerTurnId === throughTurnId
      ));
    });
    for (const session of incompleteForks) {
      if (!isCurrent()) return;
      try {
        const thread = await this.readThreadForProjection(ready.client, session.providerSessionId as string);
        if (!Array.isArray(thread?.turns) || !isCurrent()) continue;
        this.recordTimelineHistorySource(thread);
        this.applyThreadSnapshotWithPartialHistory(thread, { creationSource: session.creationSource });
        this.checkedForkTurnIdentities.add(session.id);
      } catch (error) {
        this.options.onDiagnostic?.({
          code: "AI_SESSION_FORK_HISTORY_REPAIR_FAILED",
          sessionId: session.id,
          providerSessionId: session.providerSessionId,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
  }

  /**
   * App-session metadata can bind a thread without any AI session activity,
   * for example when Open App resumes an idle Direct session. Periodic
   * discovery intentionally ignores idle threads, so project only the
   * explicitly missing App binding here.
   */
  private async projectAppSessionBindings(
    ready: CodexAppServerConnection,
    isCurrent: () => boolean,
  ) {
    const candidates = this.registry.list().flatMap((session) => {
      if (session.agent !== "codex") return [];
      const threadId = session.providerSessionId;
      if (!threadId) return [];
      const appSessionId = this.binding.appSessionIdForThread(threadId);
      return appSessionId && appSessionId !== session.appSessionId
        ? [{ threadId, appSessionId }]
        : [];
    });
    for (const { threadId } of candidates) {
      if (!isCurrent()) return;
      try {
        const subscribed = await this.connection.ensureThreadSubscribed(ready, threadId);
        if (!isCurrent()) return;
        const hydrated = subscribed ? await this.hydrateThreadForProjection(ready.client, subscribed) : undefined;
        const thread = hydrated || await ready.client.readThread?.(threadId, { includeTurns: false });
        if (thread && isCurrent()) {
          // `thread/read` without turns returns `turns: []`. Only a resume
          // response carries authoritative history for this projection.
          this.upsertThread(thread, { bindAppSession: true, historyAuthoritative: Boolean(subscribed) });
        }
      } catch {
        // A thread that is still loading will be retried on the next app
        // session refresh without blocking recovery of other threads.
      }
    }
  }

  private async connect(appSessions: CodexAppSession[] = []) {
    const previousTargetKey = this.binding.targetKey;
    const previousCommand = this.binding.command;
    this.binding.update(appSessions);
    const target = this.binding.target;
    const targetKey = this.binding.targetKey;
    const command = this.binding.command;
    if (!this.injectedClient && !target && !this.options.allowSpawn) {
      this.stop();
      return undefined;
    }
    if (!this.injectedClient && (
      !this.connection.client
      || previousTargetKey !== targetKey
      || previousCommand !== command
    )) {
      this.connection.configure(target, command);
    } else if (this.injectedClient && !this.connection.client) {
      this.connection.configure();
    }
    if (!this.connection.client) {
      return undefined;
    }
    try {
      return await this.connection.ready({ respectRetry: true });
    } catch {
      return undefined;
    }
  }

  async refresh(context: AiSessionDiscoveryContext) {
    await this.sync(context.appSessions);
  }

  stop() {
    this.connection.stop();
    this.binding.clear();
    this.capabilityClient?.stop?.();
    this.subscription.connectionInvalidated();
  }

  subscriptionCapabilities() {
    const capabilities = codexAppServerSubscriptionCapabilities(this.capabilitySource());
    if (!this.subscription.isolationAllowed()) {
      return {
        status: false,
        loginInteractions: [],
        cancelLogin: false,
        logout: false,
        models: false,
        usage: false,
        notifications: false,
      };
    }
    if (!this.subscription.isOfficialProviderEnabled()) {
      return {
        ...capabilities,
        loginInteractions: [],
        cancelLogin: false,
        models: false,
        usage: false,
      };
    }
    return capabilities;
  }

  supportsThreadSettingsUpdate() {
    return this.capabilitySource()?.supportsThreadSettingsUpdate?.() === true;
  }

  supportsProviderReload() {
    const client = this.capabilitySource();
    return Boolean(client?.archiveThread && client.unarchiveThread && client.resumeThread);
  }

  /**
   * Version-derived capability probes must answer before the app-server has
   * ever connected: the connection client only exists after the first session
   * action, which previously advertised "no in-session model switching" for
   * every instance that had just started.
   */
  private capabilitySource(): CodexAppServerClientLike | undefined {
    const connected = this.connection.current()?.client;
    if (connected) return connected;
    if (this.injectedClient) return this.injectedClient;
    if (!this.capabilityClient) this.capabilityClient = this.createClient({});
    // Warm the artifact version so the first heartbeat already reports the
    // deployment's real capabilities instead of waiting for a session action.
    // The probe is promise-cached once it succeeds and clears itself after a
    // failure, so this also retries until the artifact is actually installed.
    const probing = this.capabilityClient.resolveAppServerVersion?.();
    if (probing) void probing.catch(() => undefined);
    return this.capabilityClient;
  }

  async sendMessage(session: AiSessionStatus, input: AiSessionSendInput): Promise<AiSessionActionResult> {
    return this.control.sendMessage(session, input);
  }

  async createSession(input: AiSessionProviderCreateInput): Promise<AiSessionProviderCreateResult> {
    const requestedSelection = input.modelSelection ? codexModelSelection(input.modelSelection) : undefined;
    const client = await this.requireReadyClient();
    if (!client.startThread) {
      throw aiSessionControlError("AI_SESSION_CREATE_UNSUPPORTED", "Codex app-server does not support thread creation.", 400);
    }
    this.directCreateRequests += 1;
    try {
      const requestedModel = requestedSelection
        ? this.resolveCodexModelSelection(requestedSelection)
        : undefined;
      const requestedReasoningEffort = input.reasoningEffort ?? AI_SESSION_DEFAULT_REASONING_EFFORT;
      const thread = await client.startThread({
        cwd: input.cwd,
        ...(input.appendedPrompt ? { developerInstructions: input.appendedPrompt } : {}),
        runtimeWorkspaceRoots: input.runtimeWorkspaceRoots || [input.cwd],
        ...(this.options.resolveThreadStartDefaults?.() ?? this.options.threadStartDefaults),
        ...requestedModel,
        ...(client.supportsPaginatedTimeline?.() ? { historyMode: "paginated" as const } : {}),
        permissions: codexPermissionOverrides(input.permissionMode),
        reasoningEffort: requestedReasoningEffort,
        ...(this.options.dynamicTools?.length ? { dynamicTools: this.options.dynamicTools } : {}),
        storyAgentTools: input.storyAgentTools || [],
      });
      const providerSessionId = typeof thread.id === "string" ? thread.id.trim() : "";
      const cwd = typeof thread.cwd === "string" ? thread.cwd.trim() : "";
      if (!providerSessionId || !cwd) {
        throw aiSessionControlError("AI_SESSION_CREATE_INVALID_RESPONSE", "Codex app-server returned an invalid thread identity.", 502);
      }
      // thread/start creates the thread and subscribes this connection to it. Record that
      // authoritative fact before the first turn so the restart-recovery path does not mistake
      // a newly created thread for an unloaded persisted thread and call thread/resume.
      this.connection.registerStartedThread(client, providerSessionId);
      this.recordTimelineHistorySource(thread);
      try {
        this.projector.applyThreadSnapshot(thread, { creationSource: "ai-session" }, { persistence: "strict" });
      } catch (error) {
        await this.discardStartedThread(client, providerSessionId, "create-projection-failed");
        throw error;
      }
      this.titleGenerator.arm(providerSessionId);
      return {
        providerSessionId,
        cwd,
        creationSource: "ai-session",
        ...(() => {
          const modelSelection = this.actualModelSelection(thread, requestedSelection);
          const reasoningEffort = this.actualReasoningEffort(thread, requestedReasoningEffort);
          return {
            ...(modelSelection ? { modelSelection } : {}),
            ...(reasoningEffort ? { reasoningEffort } : {}),
          };
        })(),
      };
    } finally {
      this.directCreateRequests -= 1;
    }
  }

  async updateModelSelection(session: AiSessionStatus, selection: AiSessionModelSelection) {
    const targetSelection = codexModelSelection(selection);
    const currentSelection = session.modelSelection ? codexModelSelection(session.modelSelection) : undefined;
    const threadId = session.providerSessionId;
    if (!threadId || !currentSelection) {
      throw aiSessionControlError("AI_SESSION_MODEL_SELECTION_UNKNOWN", "The current Codex provider is unknown.", 409);
    }
    if (this.pendingThreadSettings.has(session.id)) {
      throw aiSessionControlError("AI_SESSION_MODEL_SELECTION_CONFLICT", "A model change is already pending.", 409);
    }
    this.pendingThreadSettings.add(session.id);
    try {
      // A switch replaces the stored selection, so loading the thread must not
      // resolve the previous one: the catalog may have dropped that model, and
      // the resume/send scoped error must not block switching to an available
      // one. Resume against the requested selection instead of Codex's own
      // persisted thread metadata, whose recorded provider id can be a retired
      // identity that no longer resolves in config.toml (for example after a
      // model entity id migration). The resumed thread is verified below.
      const requestedModel = this.resolveCodexModelSelection(targetSelection);
      const client = await this.requireReadyThreadClient(threadId, {
        ...requestedModel,
        reasoningEffort: session.reasoningEffort ?? AI_SESSION_DEFAULT_REASONING_EFFORT,
      }, false);
      if (!sameAiSessionModelSelectionProvider(targetSelection, currentSelection)) {
        if (session.lineage?.kind === "subagent" || this.registry.all().some((candidate) => (
          candidate.lineage?.kind === "subagent"
          && candidate.lineage.parentProviderSessionId === threadId
        ))) {
          throw aiSessionControlError("AI_SESSION_PROVIDER_SWITCH_HAS_ACTIVE_DESCENDANTS", "Provider switching is unavailable for sessions with a live subagent hierarchy.", 409);
        }
        if (!client.archiveThread || !client.unarchiveThread || !client.resumeThread) {
          throw aiSessionControlError("AI_SESSION_PROVIDER_SWITCH_UNSUPPORTED", "This Codex version does not support provider switching.", 409);
        }
        const previousSelection = currentSelection;
        await client.archiveThread(threadId);
        try {
          return await this.resumeArchivedThread(client, threadId, targetSelection, session.reasoningEffort);
        } catch (error: unknown) {
          try {
            await client.archiveThread(threadId);
            await this.resumeArchivedThread(client, threadId, previousSelection, session.reasoningEffort);
          } catch (rollbackError: unknown) {
            this.options.onDiagnostic?.({
              code: "AI_SESSION_PROVIDER_SWITCH_ROLLBACK_FAILED",
              aiSessionId: session.id,
              providerSessionId: threadId,
              error: rollbackError instanceof Error ? rollbackError.message : String(rollbackError),
            });
          }
          throw error;
        }
      }
      if (!client.updateThreadSettings || client.supportsThreadSettingsUpdate?.() !== true) {
        throw aiSessionControlError("AI_SESSION_MODEL_SELECTION_UNSUPPORTED", "This Codex version does not support model switching.", 409);
      }
      // The settings-updated notification is delivered to the connection that
      // owns the thread subscription, so ensure this generation is attached.
      const settingsClient = await this.requireReadyThreadClient(threadId);
      // Switch to the stable upstream name, matching how the thread was started.
      const updated = await settingsClient.updateThreadSettings(threadId, { model: targetSelection.modelUpstreamName ?? targetSelection.modelName });
      if (!updated.model) {
        throw aiSessionControlError("AI_SESSION_MODEL_SELECTION_INVALID_RESPONSE", "Codex reported no model after updating thread settings.", 502);
      }
      const expectedProvider = this.options.resolveModelSelection?.(targetSelection)?.modelProvider;
      if (updated.modelProvider && expectedProvider && updated.modelProvider !== expectedProvider) {
        throw aiSessionControlError("AI_SESSION_PROVIDER_SWITCH_REQUIRES_NEW_SESSION", "Codex changed to an unexpected provider.", 409);
      }
      const actualSelection = updated.modelProvider
        ? this.options.projectModelSelection
          ? this.options.projectModelSelection(updated.modelProvider, updated.model)
          // Without a catalog projection the observed slug is the stable
          // upstream identity; keep the display label as-is rather than
          // overwriting it with the upstream name.
          : expectedProvider === updated.modelProvider ? { ...targetSelection, modelUpstreamName: updated.model } : undefined
        : { ...targetSelection, modelUpstreamName: updated.model };
      if (!actualSelection || !sameAiSessionModelSelection(targetSelection, actualSelection)) {
        throw aiSessionControlError("AI_SESSION_MODEL_SELECTION_INVALID_RESPONSE", "Codex reported an unknown model provider.", 502);
      }
      this.registry.applyRealtimeEvent(session.id, {
        kind: "model-selection",
        modelSelection: actualSelection,
        observedAt: new Date().toISOString(),
      }, { persistence: "strict" });
      return actualSelection;
    } finally {
      this.pendingThreadSettings.delete(session.id);
    }
  }

  async updateReasoningEffort(session: AiSessionStatus, effort: AiSessionReasoningEffort) {
    const threadId = session.providerSessionId;
    if (!threadId) {
      throw aiSessionControlError("AI_SESSION_REASONING_EFFORT_UNKNOWN", "The Codex thread identity is unknown.", 409);
    }
    if (session.modelSelection) codexModelSelection(session.modelSelection);
    if (this.pendingThreadSettings.has(session.id)) {
      throw aiSessionControlError("AI_SESSION_REASONING_EFFORT_CONFLICT", "A thread setting change is already pending.", 409);
    }
    this.pendingThreadSettings.add(session.id);
    try {
      const client = await this.requireReadyThreadClient(threadId);
      if (!client.updateThreadSettings || client.supportsThreadSettingsUpdate?.() !== true) {
        throw aiSessionControlError("AI_SESSION_REASONING_EFFORT_UNSUPPORTED", "This Codex version does not support reasoning effort changes.", 409);
      }
      const updated = await client.updateThreadSettings(threadId, { effort });
      const actual = AiSessionReasoningEffortSchema.safeParse(updated.effort);
      if (!actual.success) {
        throw aiSessionControlError("AI_SESSION_REASONING_EFFORT_INVALID_RESPONSE", "Codex reported an invalid reasoning effort.", 502);
      }
      this.registry.applyRealtimeEvent(session.id, {
        kind: "reasoning-effort",
        reasoningEffort: actual.data,
        observedAt: new Date().toISOString(),
      }, { persistence: "strict" });
      return actual.data;
    } finally {
      this.pendingThreadSettings.delete(session.id);
    }
  }

  async forkSession(input: AiSessionProviderForkInput): Promise<AiSessionProviderForkResult> {
    const sourceProviderSessionId = input.source.providerSessionId;
    if (!sourceProviderSessionId) {
      throw aiSessionControlError("AI_SESSION_FORK_SOURCE_INVALID", "Fork source has no provider identity.", 409);
    }
    const sourceSelection = input.source.modelSelection ? codexModelSelection(input.source.modelSelection) : undefined;
    const client = await this.requireReadyClient();
    const capability = client.threadForkCapabilities?.();
    if (!client.forkThread || capability?.fullHistory !== true || (input.providerThroughTurnId && capability.throughTurn !== true)) {
      throw aiSessionControlError("AI_SESSION_FORK_UNSUPPORTED", "Codex app-server does not support the requested Fork operation.", 409);
    }
    try {
      const requestedModel = sourceSelection
        ? this.resolveCodexModelSelection(sourceSelection)
        : undefined;
      const requestedReasoningEffort = input.source.reasoningEffort ?? AI_SESSION_DEFAULT_REASONING_EFFORT;
      const thread = await client.forkThread({
        threadId: sourceProviderSessionId,
        ...(input.providerThroughTurnId ? { lastTurnId: input.providerThroughTurnId } : {}),
        ...(input.cwd ? { cwd: input.cwd } : {}),
        ...requestedModel,
        reasoningEffort: requestedReasoningEffort,
        storyAgentTools: input.storyAgentTools || [],
      });
      const providerSessionId = typeof thread.id === "string" ? thread.id.trim() : "";
      const cwd = typeof thread.cwd === "string" ? thread.cwd.trim() : "";
      if (!providerSessionId || providerSessionId === sourceProviderSessionId || !cwd) {
        throw aiSessionControlError("AI_SESSION_FORK_INVALID_RESPONSE", "Codex app-server returned an invalid Fork thread.", 502);
      }
      const lineage = {
        kind: "fork" as const,
        parentProviderSessionId: sourceProviderSessionId,
        ...(input.throughTurnId ? { throughTurnId: input.throughTurnId } : {}),
      };
      this.connection.registerStartedThread(client, providerSessionId);
      this.recordTimelineHistorySource(thread);
      try {
        this.projector.applyThreadSnapshot(thread, { creationSource: "ai-session", lineage }, { persistence: "strict" });
      } catch (error) {
        await this.discardStartedThread(client, providerSessionId, "fork-projection-failed");
        throw error;
      }
      this.titleGenerator.arm(providerSessionId);
      return {
        providerSessionId,
        cwd,
        creationSource: "ai-session",
        lineage,
        modelSelection: this.actualModelSelection(thread, sourceSelection),
        reasoningEffort: this.actualReasoningEffort(thread, requestedReasoningEffort),
      };
    } catch (error) {
      if (error && typeof error === "object" && "rpcCode" in error && error.rpcCode === -32601) {
        try {
          this.registry.patch(input.source.id, {
            actions: { ...input.source.actions, fork: false },
          });
        } catch {
          // Capability projection is best-effort; never mask the provider error.
        }
        throw aiSessionControlError("AI_SESSION_FORK_UNSUPPORTED", "Codex app-server does not support Fork.", 409);
      }
      throw error;
    }
  }

  supportsEphemeralSideChat() {
    return this.connection.client?.threadSideChatCapabilities?.().ephemeral === true;
  }

  async forkSideChat(input: AiSessionProviderSideChatInput): Promise<AiSessionProviderSideChatResult> {
    const sourceProviderSessionId = input.source.providerSessionId;
    if (!sourceProviderSessionId) {
      throw aiSessionControlError("AI_SESSION_SIDE_CHAT_PARENT_INVALID", "Side-chat parent has no provider identity.", 409);
    }
    const sourceSelection = input.source.modelSelection ? codexModelSelection(input.source.modelSelection) : undefined;
    const client = await this.requireReadyClient();
    if (!client.forkThread || !client.injectThreadItems || client.threadSideChatCapabilities?.().ephemeral !== true) {
      throw aiSessionControlError("AI_SESSION_SIDE_CHAT_UNSUPPORTED", "Codex app-server does not support ephemeral side chats.", 409);
    }
    const requestedModel = sourceSelection
      ? this.resolveCodexModelSelection(sourceSelection)
      : undefined;
    const requestedReasoningEffort = input.source.reasoningEffort ?? AI_SESSION_DEFAULT_REASONING_EFFORT;
    let cleanupThreadId: string | undefined;
    try {
      const thread = await client.forkThread({
        threadId: sourceProviderSessionId,
        ...requestedModel,
        reasoningEffort: requestedReasoningEffort,
        storyAgentTools: input.storyAgentTools || [],
        developerInstructions: CODEX_SIDE_CHAT_DEVELOPER_INSTRUCTIONS,
        ephemeral: true,
        excludeTurns: true,
      });
      const providerSessionId = typeof thread.id === "string" ? thread.id.trim() : "";
      const cwd = typeof thread.cwd === "string" ? thread.cwd.trim() : "";
      if (!providerSessionId || providerSessionId === sourceProviderSessionId || !cwd) {
        throw aiSessionControlError("AI_SESSION_SIDE_CHAT_PROVIDER_UNAVAILABLE", "Codex returned an invalid side-chat thread.", 502);
      }
      cleanupThreadId = providerSessionId;
      await client.injectThreadItems(providerSessionId, [codexSideChatBoundaryItem()]);
      const lineage = {
        kind: "side-chat" as const,
        parentProviderSessionId: sourceProviderSessionId,
      };
      this.connection.registerStartedThread(client, providerSessionId);
      this.recordTimelineHistorySource(thread);
      try {
        this.projector.applyThreadSnapshot(thread, { creationSource: "ai-session", lineage }, { persistence: "strict" });
      } catch (error) {
        await this.discardStartedThread(client, providerSessionId, "side-chat-projection-failed");
        cleanupThreadId = undefined;
        throw aiSessionControlError("AI_SESSION_SIDE_CHAT_PROJECTION_FAILED", error instanceof Error ? error.message : "Side chat could not be projected.", 502);
      }
      cleanupThreadId = undefined;
      return {
        providerSessionId,
        cwd,
        creationSource: "ai-session",
        lineage,
        modelSelection: this.actualModelSelection(thread, sourceSelection),
        reasoningEffort: this.actualReasoningEffort(thread, requestedReasoningEffort),
      };
    } catch (error) {
      if (cleanupThreadId) {
        await this.discardStartedThread(client, cleanupThreadId, "side-chat-failed");
      }
      if (error && typeof error === "object" && "rpcCode" in error && error.rpcCode === -32601) {
        try {
          this.registry.patch(input.source.id, {
            actions: { ...input.source.actions, sideChat: undefined },
          });
        } catch {}
        throw aiSessionControlError("AI_SESSION_SIDE_CHAT_BOUNDARY_FAILED", "Codex app-server does not support the side-chat boundary.", 409);
      }
      throw error;
    }
  }

  async readSession(providerSessionId: string) {
    const client = await this.requireReadyClient();
    if (!client.readThread) throw aiSessionControlError("AI_SESSION_READ_UNSUPPORTED", "Codex app-server does not support thread reads.", 400);
    const thread = await this.readThreadForProjection(client, providerSessionId);
    if (!thread) throw aiSessionControlError("AI_SESSION_THREAD_NOT_FOUND", "Codex thread was not found.", 404);
    this.recordTimelineHistorySource(thread);
    this.applyThreadSnapshotWithPartialHistory(thread, { creationSource: "ai-session" });
  }

  async timeline(session: AiSessionStatus) {
    return this.readTimeline(session);
  }

  async turnTimeline(session: AiSessionStatus, turnId: string) {
    const turn = session.turns?.find((candidate) => candidate.id === turnId || candidate.providerTurnId === turnId);
    if (!turn) {
      throw aiSessionControlError("AI_SESSION_TURN_NOT_FOUND", "AI session turn was not found.", 404);
    }
    const providerTurnId = turn.providerTurnId || turn.id;
    const timeline = await this.readTimeline(session, providerTurnId, turn.id);
    return AiSessionTurnTimelineSchema.parse({
      sessionId: session.id,
      turnId: turn.id,
      items: timeline.items,
      generatedAt: timeline.generatedAt,
    });
  }

  private async readTimeline(session: AiSessionStatus, providerTurnId?: string, publicTurnId?: string) {
    if (session.agent !== "codex" || !session.providerSessionId) {
      throw aiSessionControlError("AI_SESSION_TIMELINE_UNSUPPORTED", "Only Codex app-server sessions support Timeline reads.", 400);
    }
    const client = await this.requireReadyThreadClient(session.providerSessionId, undefined, false);
    const matchesTurn = (turnId: string) => !providerTurnId || turnId === providerTurnId || turnId === publicTurnId;
    const realtimeItems = this.projector.realtimeTimelineItems(session.providerSessionId)
      .filter((entry) => matchesTurn(entry.turnId));
    const source = await this.resolveTimelineHistorySource(client, session.providerSessionId);
    if (source === "adapter-store") {
      const sideChat = session.lineage?.kind === "side-chat";
      if (!this.timelineStore || (!sideChat && !client.readThread)) {
        throw aiSessionControlError("AI_SESSION_TIMELINE_UNSUPPORTED", "Codex adapter Timeline history is unavailable.", 409);
      }
      const durableItems = this.timelineStore.items(session.providerSessionId)
        .filter((item) => matchesTurn(item.turnId));
      const generatedAt = new Date().toISOString();
      let timeline: ReturnType<typeof codexThreadTimeline>;
      if (sideChat) {
        // Ephemeral threads reject includeTurns, and their pre-boundary turns
        // are intentionally reference-only. Adapter Timeline starts after the
        // boundary with the durable stream and live items.
        timeline = codexItemTimeline(session.id, session.providerSessionId, [], generatedAt, realtimeItems);
      } else {
        const thread = await client.readThread!(session.providerSessionId, { includeTurns: true });
        if (!thread) throw aiSessionControlError("AI_SESSION_THREAD_NOT_FOUND", "Codex thread was not found.", 404);
        const rawTurns = Array.isArray(thread.turns) ? thread.turns : [];
        const threadForRead = providerTurnId
          ? {
              ...thread,
              turns: rawTurns.filter((rawTurn) => {
                const turnId = rawTurn && typeof rawTurn === "object" && !Array.isArray(rawTurn)
                  ? (rawTurn as Record<string, unknown>).id
                  : undefined;
                return typeof turnId === "string" && matchesTurn(turnId);
              }),
            }
          : thread;
        timeline = codexThreadTimeline(
          session.id,
          session.providerSessionId,
          threadForRead,
          generatedAt,
          realtimeItems,
        );
      }
      return AiSessionTimelineSchema.parse({
        ...timeline,
        items: mergeCodexTimelineItems(
          timeline.items.filter((item) => matchesTurn(item.turnId)),
          durableItems,
        ),
      });
    }
    const persistedItems = await client.listThreadItems?.(session.providerSessionId, providerTurnId);
    if (!persistedItems) {
      throw aiSessionControlError("AI_SESSION_TIMELINE_UNSUPPORTED", "Codex native Timeline history became unavailable.", 409);
    }
    return AiSessionTimelineSchema.parse(codexItemTimeline(
      session.id,
      session.providerSessionId,
      persistedItems,
      new Date().toISOString(),
      realtimeItems,
    ));
  }

  async resumeSession(providerSessionId: string, modelSelection?: AiSessionModelSelection, reasoningEffort?: AiSessionReasoningEffort, storyAgentTools: import("@task-handoff/protocol/ai-session-agent-tools").AiSessionAgentToolName[] = []) {
    const requestedSelection = modelSelection ? codexModelSelection(modelSelection) : undefined;
    const client = await this.requireReadyClient();
    const requestedModel = requestedSelection ? this.resolveCodexModelSelection(requestedSelection) : undefined;
    try {
      if (client.unarchiveThread) await client.unarchiveThread(providerSessionId);
      const resumeOptions = { ...requestedModel, reasoningEffort: reasoningEffort ?? AI_SESSION_DEFAULT_REASONING_EFFORT, storyAgentTools };
      let thread = client.resumeThread
        ? await client.resumeThread(providerSessionId, this.withResumeExcludeTurns(client, resumeOptions))
        : client.readThread ? await this.readThreadForProjection(client, providerSessionId) : undefined;
      if (!thread) throw aiSessionControlError("AI_SESSION_RESUME_UNSUPPORTED", "Codex app-server could not resume the thread.", 409);
      if (client.resumeThread) {
        thread = await this.hydrateThreadForProjection(client, thread, resumeOptions);
        this.connection.markThreadSubscribed(client, providerSessionId);
      }
      const actualSelection = this.verifiedModelSelection(thread, requestedSelection);
      this.recordTimelineHistorySource(thread);
      this.applyThreadSnapshotWithPartialHistory(thread, { creationSource: "ai-session" }, { persistence: "strict" });
      return actualSelection;
    } catch (error: unknown) {
      // A storage outage is not a provider failure: leave the resumed thread active so
      // the caller can retry the projection instead of silently archiving the session.
      if (!isAiSessionStorageFailure(error)) {
        try { await client.archiveThread?.(providerSessionId); } catch {}
      }
      throw error;
    }
  }

  async archiveSession(providerSessionId: string) {
    const session = this.registry.getByProviderSessionId("codex", providerSessionId);
    if (session && this.pendingThreadSettings.has(session.id)) {
      throw aiSessionControlError("AI_SESSION_MODEL_SELECTION_CONFLICT", "A session setting change is already pending.", 409);
    }
    const client = await this.requireReadyClient();
    if (!client.archiveThread) throw aiSessionControlError("AI_SESSION_CLOSE_UNSUPPORTED", "Codex app-server does not support thread archive.", 400);
    await client.archiveThread(providerSessionId);
  }

  private async resumeArchivedThread(
    client: CodexAppServerClientLike,
    threadId: string,
    selection: AiSessionModelSelection,
    reasoningEffort?: AiSessionReasoningEffort,
  ) {
    const requestedSelection = codexModelSelection(selection);
    const requestedModel = this.resolveCodexModelSelection(requestedSelection);
    await client.unarchiveThread?.(threadId);
    const resumeOptions = {
      ...requestedModel,
      reasoningEffort: reasoningEffort ?? AI_SESSION_DEFAULT_REASONING_EFFORT,
    };
    let thread = await client.resumeThread?.(threadId, this.withResumeExcludeTurns(client, resumeOptions));
    if (!thread) throw aiSessionControlError("AI_SESSION_RESUME_UNSUPPORTED", "Codex app-server could not reload the thread.", 409);
    thread = await this.hydrateThreadForProjection(client, thread, resumeOptions);
    this.connection.markThreadSubscribed(client, threadId);
    const actualSelection = this.verifiedModelSelection(thread, requestedSelection);
    this.recordTimelineHistorySource(thread);
    this.applyThreadSnapshotWithPartialHistory(thread, { creationSource: "ai-session" }, { persistence: "strict" });
    return actualSelection;
  }

  private async discardStartedThread(client: CodexAppServerClientLike, providerSessionId: string, reason: string) {
    try { await client.unsubscribeThread?.(providerSessionId); } catch {}
    this.connection.forgetStartedThread(client, providerSessionId);
    try {
      if (client.deleteThread) await client.deleteThread(providerSessionId);
      else await client.archiveThread?.(providerSessionId);
    } catch (error) {
      try {
        this.options.onDiagnostic?.({
          code: "AI_SESSION_PROVIDER_CLEANUP_FAILED",
          providerSessionId,
          reason,
          error: error instanceof Error ? error.message : String(error),
        });
      } catch {}
    }
  }

  private verifiedModelSelection(thread: CodexThread, requested?: AiSessionModelSelection) {
    if (requested && (typeof thread.model !== "string"
      || typeof thread.modelProvider !== "string"
      || (!this.options.projectModelSelection && !isAiSessionBuiltinModelSelection(requested)))) {
      throw aiSessionControlError("AI_SESSION_MODEL_SELECTION_INVALID_RESPONSE", "Codex did not confirm the resumed provider and model.", 502);
    }
    const actual = this.actualModelSelection(thread, requested);
    if (requested && (!actual || !sameAiSessionModelSelection(requested, actual))) {
      throw aiSessionControlError("AI_SESSION_MODEL_SELECTION_INVALID_RESPONSE", "Codex resumed the thread with a different provider or model.", 502);
    }
    return actual;
  }

  private actualModelSelection(thread: CodexThread, requested?: AiSessionModelSelection) {
    if (typeof thread.model !== "string" || typeof thread.modelProvider !== "string") return requested;
    // A built-in selection is verified against the exact provider and stable
    // execution name. The projector is ambiguous for a shared `openai`
    // namespace (legacy custom threads may report it too), so the requested
    // binding remains the authority here.
    if (requested && isAiSessionBuiltinModelSelection(requested)) {
      return thread.modelProvider === requested.builtinProvider && thread.model === requested.modelUpstreamName
        ? requested
        : undefined;
    }
    if (!this.options.projectModelSelection) {
      if (!requested) return requested;
      return undefined;
    }
    const actual = this.options.projectModelSelection?.(thread.modelProvider, thread.model);
    if (!actual) {
      // An unmanaged Codex default has no public model entity to project. This is
      // valid when the caller did not request a managed selection; keep the
      // session model unknown instead of inventing a cross-boundary identity.
      if (!requested) return undefined;
      throw aiSessionControlError("AI_SESSION_MODEL_SELECTION_INVALID_RESPONSE", "Codex reported an unknown model provider.", 502);
    }
    if (requested && !sameAiSessionModelSelection(requested, actual)) {
      this.options.onDiagnostic?.({
        code: "AI_SESSION_MODEL_SELECTION_RECONCILED",
        requested,
        actual,
      });
    }
    return actual;
  }

  private actualReasoningEffort(thread: CodexThread, requested?: AiSessionReasoningEffort) {
    const actual = AiSessionReasoningEffortSchema.safeParse(thread.reasoningEffort);
    if (!actual.success) return requested;
    if (requested && requested !== actual.data) {
      this.options.onDiagnostic?.({
        code: "AI_SESSION_REASONING_EFFORT_RECONCILED",
        requested,
        actual: actual.data,
      });
    }
    return actual.data;
  }

  async activeSessionExists(providerSessionId: string) {
    const client = await this.requireReadyClient();
    if (client.activeThreadExists) return client.activeThreadExists(providerSessionId);
    if (client.listThreads) {
      return (await client.listThreads()).some((thread) => thread.id === providerSessionId);
    }
    throw aiSessionControlError("AI_SESSION_READ_UNSUPPORTED", "Codex app-server cannot verify active threads.", 400);
  }

  async deleteSession(providerSessionId: string) {
    const client = await this.requireReadyClient();
    if (!client.deleteThread) throw aiSessionControlError("AI_SESSION_DELETE_UNSUPPORTED", "Codex app-server does not support thread deletion.", 400);
    await client.deleteThread(providerSessionId);
    this.connection.forgetStartedThread(client, providerSessionId);
  }

  async unsubscribeSession(providerSessionId: string) {
    const client = await this.requireReadyClient();
    await client.unsubscribeThread?.(providerSessionId);
    this.connection.forgetStartedThread(client, providerSessionId);
  }

  async startMessage(session: AiSessionStatus, input: AiSessionSendInput): Promise<AiSessionActionResult> {
    return this.control.startMessage(session, input);
  }

  async steerMessage(session: AiSessionStatus, input: AiSessionSendInput): Promise<AiSessionActionResult> {
    return this.control.steerMessage(session, input);
  }

  async interrupt(session: AiSessionStatus): Promise<AiSessionActionResult> {
    return this.control.interrupt(session);
  }

  async resolveApproval(session: AiSessionStatus, decision: AiSessionApprovalDecision): Promise<AiSessionActionResult> {
    return this.approvalCoordinator.resolve(session, decision);
  }

  mentionCatalog(session: AiSessionStatus) {
    return this.mentions.catalog(session);
  }

  searchMentionFiles(session: AiSessionStatus, query: string) {
    return this.mentions.searchFiles(session, query);
  }

  async executeCommand(session: AiSessionStatus, input: AiSessionCommandInput): Promise<AiSessionCommandResult> {
    if (session.agent !== "codex" || !session.providerSessionId) {
      throw aiSessionControlError("AI_SESSION_COMMAND_UNSUPPORTED", "Only Codex app-server sessions support commands.", 400);
    }
    if ((input.command === "review" || input.command === "compact") && (session.status === "running" || session.status === "waiting")) {
      throw aiSessionControlError("AI_SESSION_BUSY", `${input.command} is unavailable while the session is busy.`, 409);
    }
    const threadId = session.providerSessionId;
    const client = await this.requireReadyThreadClient(threadId);
    if (input.command === "review") {
      if (!client.startReview) throw aiSessionControlError("AI_SESSION_COMMAND_UNSUPPORTED", "Codex app-server does not support review.", 409);
      const result = await client.startReview(threadId);
      return { command: input.command, turnId: result.turnId };
    }
    if (input.command === "compact") {
      if (!client.compactThread) throw aiSessionControlError("AI_SESSION_COMMAND_UNSUPPORTED", "Codex app-server does not support compaction.", 409);
      await client.compactThread(threadId);
      return { command: input.command };
    }
    if (input.command === "rename") {
      const result = await this.renameSession(session, input.argument || "");
      return { command: input.command, value: result.title };
    }
    const argument = input.argument?.trim();
    if (argument) {
      const action = parseGoalCommand(argument);
      if (action.kind === "clear") {
        if (!client.clearThreadGoal) throw aiSessionControlError("AI_SESSION_COMMAND_UNSUPPORTED", "Codex app-server does not support goals.", 409);
        await client.clearThreadGoal(threadId, { origin: "user" });
        this.syncGoal(session.id, null);
        return { command: input.command, value: "No active goal." };
      }
      if (!client.setThreadGoal) throw aiSessionControlError("AI_SESSION_COMMAND_UNSUPPORTED", "Codex app-server does not support goals.", 409);
      const result = await client.setThreadGoal(threadId, { origin: "user", ...action.options });
      const goal = requireCodexGoal(result.goal);
      this.syncGoal(session.id, goal);
      return { command: input.command, value: goal.objective };
    }
    if (!client.getThreadGoal) throw aiSessionControlError("AI_SESSION_COMMAND_UNSUPPORTED", "Codex app-server does not support goals.", 409);
    const result = await client.getThreadGoal(threadId);
    const goal = parseCodexGoal(result.goal);
    if (result.goal !== null && result.goal !== undefined && !goal) {
      throw aiSessionControlError("AI_SESSION_GOAL_INVALID_RESPONSE", "Codex returned an invalid goal.", 502);
    }
    this.syncGoal(session.id, goal || null);
    return { command: input.command, value: goal?.objective || "No active goal." };
  }

  private syncGoal(sessionId: string, goal: AiSessionGoal | null) {
    this.registry.applyRealtimeEvent(sessionId, { kind: "goal", goal, source: "control" });
  }

  async renameSession(session: AiSessionStatus, title: string) {
    if (session.agent !== "codex" || !session.providerSessionId) {
      throw aiSessionControlError("AI_SESSION_RENAME_UNSUPPORTED", "Only Codex app-server sessions support this rename adapter.", 409);
    }
    this.titleGenerator.cancel(session.providerSessionId);
    const normalized = title.trim();
    const updated = this.registry.patch(session.id, { title: normalized || undefined });
    if (!updated) throw aiSessionControlError("AI_SESSION_NOT_FOUND", "AI session not found.", 404);
    return { title: normalized, authority: "adapter" as const };
  }

  private createClient(options: CodexAppServerClientOptions) {
    const configured = {
      ...options,
      onDynamicToolCall: this.options.onDynamicToolCall,
      onDiagnostic: this.options.onDiagnostic,
      onVersionResolved: () => this.options.onCapabilitiesChanged?.(),
    };
    return this.options.createClient ? this.options.createClient(configured) : new CodexAppServerClient(configured);
  }

  async generateNextInputSuggestion(
    session: AiSessionStatus,
    prompt: string,
    signal: AbortSignal,
    reasoningEffort?: AiSessionReasoningEffort,
  ) {
    if (session.agent !== "codex" || !session.providerSessionId || signal.aborted) return undefined;
    if (session.modelSelection && isAiSessionBuiltinModelSelection(session.modelSelection)) {
      this.options.onDiagnostic?.({
        code: "CODEX_NEXT_INPUT_SUGGESTION_ROUTE_UNRESOLVED",
        sessionId: session.id,
        modelSelection: session.modelSelection,
      });
      throw new AiSessionNextInputGenerationError(
        "AI_SESSION_NEXT_INPUT_MODEL_UNRESOLVED",
        "AI model is not configured for this session.",
      );
    }
    const sessionSelection = session.modelSelection && isAiSessionEntityModelSelection(session.modelSelection)
      ? session.modelSelection
      : undefined;
    const client = await this.requireReadyClient();
    if (!client.readThread || !client.runEphemeralStructuredTurn) {
      this.options.onDiagnostic?.({ code: "CODEX_NEXT_INPUT_SUGGESTION_UNSUPPORTED", sessionId: session.id });
      throw new AiSessionNextInputGenerationError(
        "AI_SESSION_NEXT_INPUT_GENERATION_UNSUPPORTED",
        "Codex app-server does not support next input suggestions.",
      );
    }
    const thread = await client.readThread(session.providerSessionId, { includeTurns: false });
    if (signal.aborted) return undefined;
    if (!thread) {
      throw new AiSessionNextInputGenerationError(
        "AI_SESSION_NEXT_INPUT_SESSION_UNAVAILABLE",
        "Codex session is unavailable.",
      );
    }
    let resolved: Pick<CodexThreadStartOptions, "model" | "modelProvider"> | undefined;
    if (sessionSelection) {
      resolved = this.options.resolveModelSelection?.(sessionSelection);
    } else if (thread.model && thread.modelProvider) {
      const threadModel = nextInputNonemptyString(thread.model);
      const threadProvider = nextInputNonemptyString(thread.modelProvider);
      const projected = threadModel && threadProvider
        ? this.options.projectModelSelection?.(threadProvider, threadModel)
        : undefined;
      if (projected && isAiSessionEntityModelSelection(projected)) {
        resolved = this.options.resolveModelSelection?.(projected);
      }
    }
    const model = nextInputNonemptyString(resolved?.model);
    const modelProvider = nextInputNonemptyString(resolved?.modelProvider);
    const cwd = nextInputNonemptyString(session.cwd) || nextInputNonemptyString(thread.cwd);
    if (!model || !modelProvider) {
      this.options.onDiagnostic?.({
        code: "CODEX_NEXT_INPUT_SUGGESTION_ROUTE_UNRESOLVED",
        sessionId: session.id,
        modelSelection: sessionSelection,
      });
      throw new AiSessionNextInputGenerationError(
        "AI_SESSION_NEXT_INPUT_MODEL_UNRESOLVED",
        "AI model is not configured for this session.",
      );
    }
    if (!cwd) {
      this.options.onDiagnostic?.({ code: "CODEX_NEXT_INPUT_SUGGESTION_CWD_UNRESOLVED", sessionId: session.id });
      throw new AiSessionNextInputGenerationError(
        "AI_SESSION_NEXT_INPUT_CWD_UNRESOLVED",
        "Session working directory is not available.",
      );
    }
    return client.runEphemeralStructuredTurn({
      cwd,
      model,
      modelProvider,
      prompt,
      outputSchema: AI_SESSION_NEXT_INPUT_OUTPUT_SCHEMA as JsonValue,
      ...(reasoningEffort ? { reasoningEffort } : {}),
    });
  }

  private applyProviderEvent(event: CodexAppServerEvent) {
    if (event.type === "thread") {
      this.upsertThread(event.thread, {
        bindAppSession: true,
        creationSource: this.directCreateRequests > 0 ? "ai-session" : undefined,
        historyAuthoritative: event.historyAuthoritative,
      });
      return;
    }
    if (event.type === "approval-request") {
      this.approvalCoordinator.register(event.request);
      return;
    }
    if (event.type === "thread-name") {
      return;
    }
    this.projector.apply(event);
    this.titleGenerator.handle(event);
    if (event.type === "turn-completed" && event.status === "completed" && !event.error) {
      const session = this.registry.getByProviderSessionId("codex", event.threadId);
      if (session) this.options.onSuccessfulTurn?.(session.id, event.turnId);
    }
  }

  private upsertThread(thread: CodexThread, options: {
    bindAppSession: boolean;
    creationSource?: AiSessionStatus["creationSource"];
    historyAuthoritative?: boolean;
  }) {
    const id = typeof thread.id === "string" ? thread.id : undefined;
    if (!id || thread.ephemeral === true) {
      return;
    }
    this.recordTimelineHistorySource(thread);
    const appSessionId = options.bindAppSession ? this.binding.appSessionIdForThread(id) : undefined;
    const existing = this.registry.getByProviderSessionId("codex", id);
    if (this.options.projectUnboundThreads === false && !existing && !appSessionId && !options.creationSource) {
      return;
    }
    const context = {
      appSessionId,
      creationSource: options.creationSource,
      historyAuthoritative: options.historyAuthoritative,
      ...(this.partialHistoryThreads.has(thread) ? { preserveExistingSubAgents: true } : {}),
    };
    this.projector.applyThreadSnapshot(thread, context);
  }

  private recordTimelineHistorySource(thread: CodexThread) {
    if (typeof thread.id !== "string") return;
    this.timelineSourceByThread.set(thread.id, codexTimelineHistorySource(thread));
  }

  private async requireReadyClient() {
    try {
      const ready = await this.readyConnection();
      if (ready) return ready.client;
    } catch (error) {
      if (error && typeof error === "object" && "code" in error) throw error;
      throw aiSessionControlError("AI_SESSION_CONTROL_NOT_CONNECTED", error instanceof Error ? error.message : "Codex app-server is not connected.", 503);
    }
    throw aiSessionControlError("AI_SESSION_CONTROL_NOT_CONNECTED", "Codex app-server is not connected.", 503);
  }

  private resolveCodexModelSelection(selection: AiSessionModelSelection) {
    const resolved = this.options.resolveModelSelection?.(selection);
    if (isAiSessionBuiltinModelSelection(selection)) {
      if (!resolved || resolved.modelProvider !== selection.builtinProvider) {
        throw codexBuiltinProviderUnsupported();
      }
      return resolved;
    }
    if (!resolved) {
      throw aiSessionControlError("AI_SESSION_MODEL_SELECTION_UNAVAILABLE", "The Codex provider for this session is no longer available.", 409);
    }
    return resolved;
  }

  private async requireReadyThreadClient(
    threadId: string,
    resumeOptions?: CodexThreadResumeOptions | null,
    requireSubscription = true,
  ) {
    try {
      const ready = await this.readyConnection();
      if (!ready) {
        throw new Error("Codex app-server is not connected.");
      }
      return await this.connection.ensureThreadReady(ready, threadId, resumeOptions, { requireSubscription });
    } catch (error) {
      if (error && typeof error === "object" && "code" in error) throw error;
      throw aiSessionControlError(
        "AI_SESSION_THREAD_RESUME_FAILED",
        error instanceof Error ? error.message : "Codex thread could not be resumed.",
        409,
      );
    }
  }

  /** Re-establishes the runtime-owned provider before a user control action. */
  private async readyConnection() {
    let firstError: unknown;
    if (this.connection.client) {
      try {
        return await this.connection.ready();
      } catch (error) {
        firstError = error;
      }
    }
    if (!this.options.ensureAppSessions) {
      if (firstError) throw firstError;
      throw new Error("Codex app-server is not connected.");
    }
    const appSessions = await this.options.ensureAppSessions();
    await this.ensureReady(appSessions);
    return this.connection.ready();
  }

}

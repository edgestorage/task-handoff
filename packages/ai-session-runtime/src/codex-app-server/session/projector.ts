import { AiSessionReasoningEffortSchema, isCurrentAiSessionSubAgent, type AiSessionLineage, type AiSessionModelSelection, type AiSessionStatus, type AiSessionSubAgent, type AiSessionTimelineItem } from "@task-handoff/protocol/ai-sessions";
import type { AiSessionApplyOptions, AiSessionRegistry } from "../../ai-session-registry";
import { CodexSubAgentTracker, CodexToolActivityTracker } from "../protocol/activity";
import { lifecycleForStatus } from "../protocol/status";
import { summarizeThreadTurns } from "../protocol/thread-summary";
import type { CodexAppServerEvent, CodexSubAgentUpdate, CodexThread, CodexToolActivityState, JsonValue } from "../protocol/types";
import { projectCodexTimelineItem, type CodexRealtimeTimelineItem } from "../protocol/timeline";

type ProjectorOptions = {
  registry: AiSessionRegistry;
  findSession: (threadId: string) => AiSessionStatus | undefined;
  clearApprovalSession: (sessionId: string) => void;
  attachApprovalLifecycle: (sessionId: string | undefined, lifecycle: ReturnType<typeof lifecycleForStatus>) => ReturnType<typeof lifecycleForStatus>;
  latestApprovalSummary: (sessionId: string) => string | undefined;
  threadForkSupported: () => boolean;
  threadSideChatSupported: () => boolean;
  projectModelSelection?: (modelProvider: string, model: string) => AiSessionModelSelection | undefined;
  onMessageDelta?: (event: {
    sessionId: string;
    providerSessionId: string;
    turnId: string;
    itemId: string;
    delta: string;
  }) => void;
  onTimelineItem?: (event: { sessionId: string; providerSessionId: string; item: AiSessionTimelineItem }) => void;
};

type ThreadProjectionContext = {
  appSessionId?: string;
  creationSource?: AiSessionStatus["creationSource"];
  lineage?: AiSessionLineage;
  historyAuthoritative?: boolean;
  preserveExistingSubAgents?: boolean;
};

export class CodexAppServerSessionProjector {
  private readonly toolActivityByThread = new Map<string, CodexToolActivityTracker>();
  private readonly subAgentsByThread = new Map<string, CodexSubAgentTracker>();
  private readonly parentThreadsBySubAgent = new Map<string, Set<string>>();
  private readonly lifecycleByThread = new Map<string, CodexSubAgentUpdate>();
  private readonly turnErrorsByThread = new Map<string, { turnId: string; error: string }>();
  private readonly retryWarningsByThread = new Map<string, { turnId: string; itemId: string; error: string }>();
  private readonly realtimeTimelineByThread = new Map<string, Map<string, CodexRealtimeTimelineItem>>();

  constructor(private readonly options: ProjectorOptions) {}

  clearThread(threadId: string) {
    this.toolActivityByThread.delete(threadId);
    this.subAgentsByThread.delete(threadId);
    this.turnErrorsByThread.delete(threadId);
    this.retryWarningsByThread.delete(threadId);
    this.realtimeTimelineByThread.delete(threadId);
    for (const [subAgentThreadId, parentThreadIds] of this.parentThreadsBySubAgent) {
      parentThreadIds.delete(threadId);
      if (!parentThreadIds.size) this.parentThreadsBySubAgent.delete(subAgentThreadId);
    }
  }

  resetConnection() {
    this.toolActivityByThread.clear();
    this.subAgentsByThread.clear();
    this.parentThreadsBySubAgent.clear();
    this.lifecycleByThread.clear();
    this.turnErrorsByThread.clear();
    this.retryWarningsByThread.clear();
    this.realtimeTimelineByThread.clear();
  }

  apply(event: CodexAppServerEvent) {
    if (event.type === "thread" || event.type === "approval-request") {
      return false;
    }
    this.observeThreadLifecycleEvent(event);
    const session = this.options.findSession(event.threadId);
    if (!session) {
      return false;
    }
    if (this.isRetryRecoveryProgress(event)) {
      this.clearRetryWarning(session.id, event.threadId, event.turnId);
    }
    if ("timelineItem" in event && event.timelineItem) {
      this.recordRealtimeTimelineItem(event.threadId, event.turnId || session.activeTurnId, event.timelineItem);
      this.emitTimelineItem(session.id, event.threadId, event.turnId || session.activeTurnId, event.timelineItem);
    }
    if (event.type === "thread-closed") {
      this.options.clearApprovalSession(session.id);
      this.applyToolActivity(session.id, this.toolTracker(event.threadId).clearActiveTools());
      this.options.registry.applyRealtimeEvent(session.id, { kind: "turn-completed", activeTurnId: session.activeTurnId, status: "idle", phase: "unknown", text: "Codex thread closed.", source: "realtime" });
      this.clearThread(event.threadId);
      return true;
    }
    if (event.type === "thread-status") {
      const providerLifecycle = lifecycleForStatus(event.status);
      if (providerLifecycle.phase !== "approval") {
        this.options.clearApprovalSession(session.id);
      }
      const lifecycle = this.options.attachApprovalLifecycle(session.id, providerLifecycle);
      this.options.registry.applyRealtimeEvent(session.id, {
        kind: "lifecycle",
        activeTurnId: session.activeTurnId,
        status: lifecycle.status,
        phase: lifecycle.phase,
        source: "realtime",
      });
      return true;
    }
    if (event.type === "goal") {
      this.options.registry.applyRealtimeEvent(session.id, {
        kind: "goal",
        goal: event.goal,
        source: "realtime",
      });
      return true;
    }
    if (event.type === "turn-started") {
      this.clearRetryWarning(session.id, event.threadId);
      this.turnErrorsByThread.delete(event.threadId);
      this.options.registry.applyRealtimeEvent(session.id, { kind: "turn-started", activeTurnId: event.turnId, providerTurnId: event.turnId, observedAt: event.observedAt, source: "realtime" });
      return true;
    }
    if (event.type === "turn-error") {
      if (event.willRetry) {
        this.publishRetryWarning(session.id, event.threadId, event.turnId, event.error);
        return true;
      }
      this.turnErrorsByThread.set(event.threadId, { turnId: event.turnId, error: event.error });
      return true;
    }
    if (event.type === "thread-error") {
      this.options.registry.applyRealtimeEvent(session.id, {
        kind: "session-error",
        error: event.error,
        source: "realtime",
      });
      return true;
    }
    if (event.type === "context-compaction") {
      this.applyToolActivity(session.id, this.toolTracker(event.threadId).compacting(event.turnId, event.status, event.observedAt));
      this.options.registry.applyRealtimeEvent(session.id, {
        kind: "context-compaction",
        activeTurnId: event.turnId,
        providerTurnId: event.turnId,
        contextCompaction: {
          id: event.itemId,
          status: event.status,
          ...(event.status === "running" && event.observedAt ? { startedAt: event.observedAt } : {}),
          ...(event.status === "completed" && event.observedAt ? { completedAt: event.observedAt } : {}),
        },
        observedAt: event.observedAt,
        source: "realtime",
      });
      return true;
    }
    if (event.type === "tool-item-started") {
      if (event.subAgents?.length) this.applySubAgentUpdates(session.id, event.threadId, event.subAgents);
      this.applyToolActivity(session.id, this.toolTracker(event.threadId).started(event.tool));
      return true;
    }
    if (event.type === "tool-item-completed") {
      if (event.subAgents?.length) this.applySubAgentUpdates(session.id, event.threadId, event.subAgents);
      this.applyToolActivity(session.id, this.toolTracker(event.threadId).completed(event.tool));
      return true;
    }
    if (event.type === "sub-agent-activity") {
      this.applySubAgentUpdates(session.id, event.threadId, [event.subAgent]);
      return true;
    }
    if (event.type === "timeline-item") return true;
    if (event.type === "user-message") {
      this.options.registry.applyRealtimeEvent(session.id, { kind: "user-message", activeTurnId: event.turnId || session.activeTurnId, providerTurnId: event.turnId || session.activeTurnId, userPrompt: event.text, source: "realtime" });
      return true;
    }
    if (event.type === "turn-completed") {
      this.clearRetryWarning(session.id, event.threadId, event.turnId);
      const pendingError = this.turnErrorsByThread.get(event.threadId);
      const error = event.error || (pendingError && (!event.turnId || pendingError.turnId === event.turnId) ? pendingError.error : undefined);
      this.turnErrorsByThread.delete(event.threadId);
      this.options.clearApprovalSession(session.id);
      this.applyToolActivity(session.id, this.toolTracker(event.threadId).clearActiveTools());
      this.options.registry.applyRealtimeEvent(session.id, {
        kind: "turn-completed",
        activeTurnId: event.turnId,
        providerTurnId: event.turnId,
        status: event.status === "failed" ? "failed" : "idle",
        error: event.status === "failed" ? error : undefined,
        observedAt: event.observedAt,
        source: "realtime",
      });
      return true;
    }
    if (event.type === "agent-message-delta") {
      this.options.onMessageDelta?.({
        sessionId: session.id,
        providerSessionId: event.threadId,
        turnId: event.turnId,
        itemId: event.itemId,
        delta: event.delta,
      });
      return true;
    }
    if (event.type === "agent-message-completed") {
      this.applyToolActivity(session.id, this.toolTracker(event.threadId).resetForAgentMessage());
      this.options.registry.applyRealtimeEvent(session.id, { kind: "assistant-message", activeTurnId: event.turnId || session.activeTurnId, providerTurnId: event.turnId || session.activeTurnId, itemId: event.itemId, text: event.text, status: session.status, source: "realtime" });
      return true;
    }
    return false;
  }

  applyThreadSnapshot(thread: CodexThread, context: ThreadProjectionContext = {}, options: AiSessionApplyOptions = {}) {
    const threadId = typeof thread.id === "string" ? thread.id : undefined;
    const existing = threadId ? this.options.findSession(threadId) : undefined;
    // Ephemeral threads are normally hidden from AI Session authority. The one
    // exception is a side-chat fork, whose whole lifecycle is intentionally
    // process-local and still needs an authoritative projection until close or
    // provider reset.
    const sideChat = context.lineage?.kind === "side-chat" || existing?.lineage?.kind === "side-chat";
    if (!threadId || (thread.ephemeral === true && !sideChat)) {
      return;
    }
    this.observeThreadSnapshot(threadId, thread);
    const lifecycle = this.options.attachApprovalLifecycle(existing?.id, lifecycleForStatus(thread.status || {}));
    const history = summarizeThreadTurns(thread);
    const historyAuthoritative = context.historyAuthoritative !== false && Array.isArray(thread.turns);
    const sessionStatus = lifecycle.status === "running" || lifecycle.status === "waiting"
      ? lifecycle.status
      : history.latestTurnStatus === "failed" ? "failed" : lifecycle.status;
    const activity = historyAuthoritative
      ? this.replaceThreadActivity(threadId, history.toolActivity, history.subAgents)
      : this.snapshotThreadActivity(threadId);
    return this.options.registry.applyAdapterSnapshot({
      ...this.threadSnapshotBase(thread, context, existing, { status: sessionStatus, phase: lifecycle.phase }),
      // A snapshot without turns carries binding and lifecycle metadata only.
      // Preserve history loaded by a previous authoritative read instead of
      // treating the absence of turns as an empty conversation.
      activeTurnId: historyAuthoritative ? history.activeTurnId : existing?.activeTurnId,
      userPrompt: historyAuthoritative ? history.userPrompt : existing?.userPrompt,
      turns: historyAuthoritative ? history.turns : existing?.turns,
      summary: historyAuthoritative
        ? existing ? this.options.latestApprovalSummary(existing.id) || history.summary : history.summary
        : existing?.summary,
      lastMessage: historyAuthoritative ? history.lastMessage : existing?.lastMessage,
      lastMessageItemId: historyAuthoritative ? history.lastMessageItemId : existing?.lastMessageItemId,
      error: historyAuthoritative ? history.error : existing?.error,
      currentTool: historyAuthoritative ? activity.toolActivity.currentTool : existing?.currentTool,
      toolCallsSinceLastMessage: historyAuthoritative
        ? activity.toolActivity.toolCallsSinceLastMessage
        : existing?.toolCallsSinceLastMessage,
      subAgents: historyAuthoritative
        ? context.preserveExistingSubAgents
          ? mergeExistingSubAgents(existing?.subAgents, activity.subAgents)
          : activity.subAgents
        : existing?.subAgents,
      replaceActivity: historyAuthoritative,
    }, options);
  }

  private threadSnapshotBase(
    thread: CodexThread,
    context: ThreadProjectionContext,
    existing: AiSessionStatus | undefined,
    lifecycle: Pick<AiSessionStatus, "status" | "phase">,
  ) {
    const threadId = thread.id as string;
    const lineage = context.lineage || existing?.lineage || (
      typeof thread.parentThreadId === "string" && thread.parentThreadId
        ? { kind: "subagent", parentProviderSessionId: thread.parentThreadId }
        : typeof thread.forkedFromId === "string" && thread.forkedFromId
          ? { kind: "fork", parentProviderSessionId: thread.forkedFromId }
          : undefined
    );
    const sideChat = lineage?.kind === "side-chat";
    return {
      source: "adapter-snapshot",
      agent: "codex",
      creationSource: context.creationSource || (context.appSessionId ? "app-session" : existing?.creationSource),
      appId: context.appSessionId ? "codex" : "codex-app-server",
      appSessionId: context.appSessionId,
      providerSessionId: threadId,
      appBindingKeys: context.appSessionId ? [`app:${context.appSessionId}`] : undefined,
      actions: {
        send: true,
        interrupt: lifecycle.status === "running" || lifecycle.status === "waiting",
        approval: lifecycle.status === "waiting" && lifecycle.phase === "approval",
        fork: !sideChat && this.options.threadForkSupported(),
        rename: !sideChat,
        ...(!sideChat && this.options.threadSideChatSupported() ? { sideChat: { ephemeral: true } } : {}),
      },
      lineage,
      cwd: typeof thread.cwd === "string" ? thread.cwd : undefined,
      status: lifecycle.status,
      phase: lifecycle.phase,
      modelSelection: typeof thread.model === "string" && typeof thread.modelProvider === "string"
        ? this.options.projectModelSelection?.(thread.modelProvider, thread.model)
        : existing?.modelSelection,
      reasoningEffort: AiSessionReasoningEffortSchema.safeParse(thread.reasoningEffort).data || existing?.reasoningEffort,
    } as const;
  }

  replaceThreadActivity(threadId: string, toolActivity: CodexToolActivityState, subAgents: Parameters<CodexSubAgentTracker["replace"]>[0]) {
    this.recordSubAgentRelationships(threadId, subAgents);
    const tracker = this.subAgentTracker(threadId);
    const replacedSubAgents = tracker.replace(subAgents);
    return {
      toolActivity: this.toolTracker(threadId).replace(toolActivity),
      subAgents: this.replayObservedLifecycles(tracker, replacedSubAgents),
    };
  }

  snapshotThreadActivity(threadId: string) {
    return {
      toolActivity: this.toolTracker(threadId).snapshot(),
      subAgents: this.subAgentTracker(threadId).snapshot(),
    };
  }

  realtimeTimelineItems(threadId: string) {
    return [...(this.realtimeTimelineByThread.get(threadId)?.values() || [])];
  }

  private recordRealtimeTimelineItem(
    threadId: string,
    turnId: string | undefined,
    item: JsonValue,
  ) {
    const itemId = typeof item.id === "string" ? item.id : undefined;
    if (!itemId || !turnId) return;
    let activities = this.realtimeTimelineByThread.get(threadId);
    if (!activities) {
      activities = new Map();
      this.realtimeTimelineByThread.set(threadId, activities);
    }
    activities.set(itemId, {
      turnId,
      item,
    });
    while (activities.size > 500) activities.delete(activities.keys().next().value as string);
  }

  private emitTimelineItem(sessionId: string, providerSessionId: string, turnId: string | undefined, item: JsonValue) {
    const itemId = typeof item.id === "string" ? item.id : undefined;
    if (!itemId || !turnId) return;
    const projected = projectCodexTimelineItem(itemId, turnId, item);
    if (projected) this.options.onTimelineItem?.({ sessionId, providerSessionId, item: projected });
  }

  private publishRetryWarning(sessionId: string, threadId: string, turnId: string, error: string) {
    const itemId = `codex_retry:${turnId}`;
    const item = { id: itemId, type: "codexRetry", status: "pending", message: error };
    this.retryWarningsByThread.set(threadId, { turnId, itemId, error });
    this.recordRealtimeTimelineItem(threadId, turnId, item);
    this.emitTimelineItem(sessionId, threadId, turnId, item);
  }

  private clearRetryWarning(sessionId: string, threadId: string, turnId?: string) {
    const warning = this.retryWarningsByThread.get(threadId);
    if (!warning || (turnId && warning.turnId !== turnId)) return;
    const item = {
      id: warning.itemId,
      type: "codexRetry",
      status: "completed",
      message: warning.error,
    };
    this.retryWarningsByThread.delete(threadId);
    this.recordRealtimeTimelineItem(threadId, warning.turnId, item);
    this.emitTimelineItem(sessionId, threadId, warning.turnId, item);
  }

  private isRetryRecoveryProgress(event: CodexAppServerEvent): event is CodexAppServerEvent & { turnId: string } {
    return (
      event.type === "context-compaction"
      || event.type === "tool-item-started"
      || event.type === "tool-item-completed"
      || event.type === "sub-agent-activity"
      || event.type === "timeline-item"
      || event.type === "agent-message-delta"
      || event.type === "agent-message-completed"
    ) && typeof event.turnId === "string";
  }

  private toolTracker(threadId: string) {
    let tracker = this.toolActivityByThread.get(threadId);
    if (!tracker) {
      tracker = new CodexToolActivityTracker();
      this.toolActivityByThread.set(threadId, tracker);
    }
    return tracker;
  }

  private subAgentTracker(threadId: string) {
    let tracker = this.subAgentsByThread.get(threadId);
    if (!tracker) {
      tracker = new CodexSubAgentTracker();
      this.subAgentsByThread.set(threadId, tracker);
    }
    return tracker;
  }

  private applyToolActivity(sessionId: string, state: CodexToolActivityState) {
    this.options.registry.applyRealtimeEvent(sessionId, {
      kind: "tool-activity",
      currentTool: state.currentTool || null,
      toolCallsSinceLastMessage: state.toolCallsSinceLastMessage,
      source: "realtime",
    });
  }

  private applySubAgentUpdates(sessionId: string, threadId: string, updates: CodexSubAgentUpdate[]) {
    this.recordSubAgentRelationships(threadId, updates);
    const tracker = this.subAgentTracker(threadId);
    const subAgents = this.replayObservedLifecycles(
      tracker,
      tracker.apply(updates, new Date().toISOString()),
    );
    this.options.registry.applyRealtimeEvent(sessionId, {
      kind: "sub-agent-activity",
      subAgents,
      source: "realtime",
    });
  }

  private recordSubAgentRelationships(parentThreadId: string, subAgents: Array<Pick<AiSessionSubAgent, "threadId">>) {
    for (const subAgent of subAgents) {
      let parentThreadIds = this.parentThreadsBySubAgent.get(subAgent.threadId);
      if (!parentThreadIds) {
        parentThreadIds = new Set();
        this.parentThreadsBySubAgent.set(subAgent.threadId, parentThreadIds);
      }
      parentThreadIds.add(parentThreadId);
    }
  }

  private replayObservedLifecycles(tracker: CodexSubAgentTracker, subAgents: AiSessionSubAgent[]) {
    const observedAt = new Date().toISOString();
    const updates = subAgents.flatMap((subAgent) => {
      if (!isCurrentAiSessionSubAgent(subAgent)) return [];
      const lifecycle = this.lifecycleByThread.get(subAgent.threadId);
      const addsState = lifecycle && (
        lifecycle.status !== subAgent.status ||
        Boolean(lifecycle.message && lifecycle.message !== subAgent.message)
      );
      return addsState ? [{ ...lifecycle, observedAt }] : [];
    });
    return updates.length ? tracker.apply(updates, observedAt) : subAgents;
  }

  private observeThreadLifecycleEvent(event: CodexAppServerEvent) {
    if (event.type === "turn-started") {
      this.observeThreadLifecycle(event.threadId, "running");
      return;
    }
    if (event.type === "turn-completed") {
      this.observeThreadLifecycle(
        event.threadId,
        event.status === "failed"
          ? "errored"
          : event.status === "interrupted"
            ? "interrupted"
            : "completed",
        event.error,
      );
      return;
    }
    if (event.type === "thread-closed") {
      this.observeThreadLifecycle(event.threadId, "shutdown");
      return;
    }
    if (event.type !== "thread-status") return;
    const type = String(event.status.type || "");
    if (type === "active") {
      this.observeThreadLifecycle(event.threadId, "running");
    } else if (type === "systemError") {
      this.observeThreadLifecycle(event.threadId, "errored");
    } else if (this.parentThreadsBySubAgent.has(event.threadId) && type === "idle") {
      this.observeThreadLifecycle(event.threadId, "completed");
    } else if (this.parentThreadsBySubAgent.has(event.threadId) && type === "notLoaded") {
      this.observeThreadLifecycle(event.threadId, "shutdown");
    }
  }

  private observeThreadSnapshot(threadId: string, thread: CodexThread) {
    const turns = Array.isArray(thread.turns) ? thread.turns : [];
    const latestTurn = turns.length ? turns[turns.length - 1] : undefined;
    const latestTurnStatus = latestTurn && typeof latestTurn === "object" && !Array.isArray(latestTurn)
      ? String((latestTurn as Record<string, unknown>).status || "")
      : "";
    if (latestTurnStatus === "inProgress") {
      this.observeThreadLifecycle(threadId, "running");
    } else if (latestTurnStatus === "failed") {
      this.observeThreadLifecycle(threadId, "errored");
    } else if (latestTurnStatus === "interrupted") {
      this.observeThreadLifecycle(threadId, "interrupted");
    } else if (latestTurnStatus === "completed") {
      this.observeThreadLifecycle(threadId, "completed");
    } else if (thread.status?.type === "active") {
      this.observeThreadLifecycle(threadId, "running");
    } else if (thread.status?.type === "systemError") {
      this.observeThreadLifecycle(threadId, "errored");
    }
  }

  private observeThreadLifecycle(
    threadId: string,
    status: AiSessionSubAgent["status"],
    message?: string,
  ) {
    const observedAt = new Date().toISOString();
    const update: CodexSubAgentUpdate = {
      threadId,
      status,
      ...(message ? { message } : {}),
      observation: "state",
      observedAt,
    };
    this.lifecycleByThread.set(threadId, update);
    for (const parentThreadId of this.parentThreadsBySubAgent.get(threadId) || []) {
      const parentSession = this.options.findSession(parentThreadId);
      if (parentSession) this.applySubAgentUpdates(parentSession.id, parentThreadId, [update]);
    }
  }
}

function mergeExistingSubAgents(
  existing: AiSessionStatus["subAgents"] | undefined,
  rebuilt: AiSessionStatus["subAgents"],
): AiSessionStatus["subAgents"] {
  const byThreadId = new Map((existing || []).map((agent) => [agent.threadId, agent]));
  for (const agent of rebuilt) byThreadId.set(agent.threadId, agent);
  return [...byThreadId.values()].sort((left, right) => left.threadId.localeCompare(right.threadId));
}

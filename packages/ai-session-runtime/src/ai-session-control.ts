import { createHash, randomUUID } from "node:crypto";
import { aiSessionControlError } from "./ai-session-errors";
import {
  AiSessionConversationAttachmentSchema,
  aiSessionMessageHasContent,
  isAiSessionResourceMentionKind,
  isAiSessionRootSession,
  isAiSessionModelSelectionAllowedForAgent,
  sameAiSessionModelSelection,
} from "@task-handoff/protocol/ai-sessions";
import type {
  AiSessionActionResult,
  AiSessionApprovalInput,
  AiSessionCreationSource,
  AiSessionMessageAttachment,
  AiSessionMessageAttachmentMeta,
  AiSessionMessageTrigger,
  AiSessionMentionSpan,
  AiSessionConversationAttachment,
  AiSessionPermissionMode,
  AiSessionLineage,
  AiSessionModelSelection,
  AiSessionReasoningEffort,
  AiSessionReference,
  AiSessionSendMode,
  AiSessionStatus,
  AiSessionTimeline,
  AiSessionTimelineItem,
  AiSessionTurnTimeline,
} from "@task-handoff/protocol/ai-sessions";
import type { AiSessionTimelineCapabilities } from "@task-handoff/protocol/control-plane";
import { aiSessionToolActivityWindow } from "./ai-session-tool-activity-window.ts";
import type { AiSessionAgentToolName } from "@task-handoff/protocol/ai-session-agent-tools";
import { TRIGGER_SESSION_QUEUE_FORBIDDEN } from "@task-handoff/protocol/triggers";
import type { AiSessionRegistry } from "./ai-session-registry";
import { aiSessionAttachmentMetas } from "./ai-session/persistence";
import { buildResourceDispatchContext } from "./ai-session-resource-mentions";
import { buildTriggerDispatchContext } from "./ai-session-trigger-context";

export type AiSessionSendInput = {
  message: string;
  mode?: AiSessionSendMode;
  steerWhenBusy?: boolean;
  /** Optional caller-supplied idempotency key; a retry with the same key reuses the first result. */
  clientRequestId?: string;
  attachments?: AiSessionMessageAttachment[];
  references?: AiSessionReference[];
  mentions?: AiSessionMentionSpan[];
  /** Sending-time trigger snapshot; never accepted from the public send input. */
  trigger?: AiSessionMessageTrigger;
  permissionMode?: AiSessionPermissionMode;
  /** Internal provider-only text with dispatch context; never persisted as user-visible text. */
  providerMessage?: string;
  /** Internal controlled-instance identity; never accepted from the public wire model. */
  messageId?: string;
  userMessageAttachments?: AiSessionConversationAttachment[];
  /** Internal controlled-instance draft handles, scoped before provider dispatch. */
  draftAttachmentIds?: string[];
  draftScopeType?: "session" | "create-request";
  draftScopeId?: string;
  /** Provider-private Story tool allowlist; never persisted or accepted from public wire input. */
  storyAgentTools?: AiSessionAgentToolName[];
  /** Internal Control Plane provenance; never accepted from public wire input. */
  senderControlPlaneId?: string;
};

export type AiSessionDispatchIntent = "start-if-idle" | "steer-if-busy-or-start";

export type AiSessionDispatchResult =
  | { accepted: true; result: AiSessionActionResult }
  | { accepted: false; reason: "session-busy" | "user-queue" };

export type AiSessionDispatchGate = {
  readonly session: AiSessionStatus;
  readonly busy: boolean;
  readonly hasPendingUserQueue: boolean;
  readonly steerSupported: boolean;
  start(input: AiSessionSendInput): Promise<AiSessionActionResult>;
  steer(input: AiSessionSendInput): Promise<AiSessionActionResult>;
};

export function acceptedAiSessionUserMessage(input: AiSessionSendInput, id = input.messageId) {
  return id ? {
    id, text: input.message, attachments: input.userMessageAttachments || [],
    ...(input.mentions?.length ? { mentions: input.mentions } : {}),
    ...(input.trigger ? { trigger: input.trigger } : {}),
  } : undefined;
}

export type AiSessionApprovalDecision = AiSessionApprovalInput["decision"];
export type { AiSessionActionResult } from "@task-handoff/protocol/ai-sessions";

export type AiSessionQueueAttachmentEdit = {
  retainedAttachmentIds: string[];
  attachments: AiSessionMessageAttachment[];
  draftAttachmentIds: string[];
  draftScopeType: "session";
  draftScopeId: string;
};

export type AiSessionProviderCreateInput = {
  cwd: string;
  /** Provider-native instruction text. Never sent as a visible user message. */
  appendedPrompt?: string;
  /** Provider-private write roots. Public AI Session create input cannot set these. */
  runtimeWorkspaceRoots?: string[];
  permissionMode?: AiSessionPermissionMode;
  modelSelection?: AiSessionModelSelection;
  reasoningEffort?: AiSessionReasoningEffort;
  storyAgentTools?: AiSessionAgentToolName[];
};

export type AiSessionProviderCreateResult = {
  providerSessionId: string;
  cwd: string;
  creationSource: AiSessionCreationSource;
  modelSelection?: AiSessionModelSelection;
  reasoningEffort?: AiSessionReasoningEffort;
};

export type AiSessionProviderForkInput = {
  source: AiSessionStatus;
  throughTurnId?: string;
  providerThroughTurnId?: string;
  cwd?: string;
  storyAgentTools?: AiSessionAgentToolName[];
};

export type AiSessionProviderForkResult = AiSessionProviderCreateResult & {
  lineage: AiSessionLineage;
};

export type AiSessionProviderSideChatInput = {
  source: AiSessionStatus;
  storyAgentTools?: AiSessionAgentToolName[];
};

export type AiSessionProviderSideChatResult = AiSessionProviderCreateResult & {
  lineage: Extract<AiSessionLineage, { kind: "side-chat" }>;
};

export type PendingAiSessionApproval = {
  id: string;
  sessionId: string;
  provider: string;
  summary: string;
  metadata?: Record<string, unknown>;
  resolve: (decision: AiSessionApprovalDecision) => Promise<void> | void;
};

export type AiSessionProviderTimelineItemEvent = {
  sessionId: string;
  providerSessionId: string;
  item: AiSessionTimelineItem;
};

export type AiSessionProviderTimelineItemListener = (event: AiSessionProviderTimelineItemEvent) => void;

export type AiSessionMessageDeliveryState = "queued" | "written";

export type AiSessionProviderRenameResult = {
  title: string;
  authority: "provider" | "app-session" | "adapter";
};

function queuedConversationAttachments(attachments: readonly AiSessionMessageAttachmentMeta[]) {
  return attachments.map((attachment) => AiSessionConversationAttachmentSchema.parse({
    id: attachment.id,
    kind: attachment.kind,
    name: attachment.name,
    mime: attachment.mime,
    size: attachment.size,
    contentState: "available",
  }));
}

export type AiSessionProviderTimelineCapabilities = {
  sessionRead: boolean;
  turnRead: boolean;
  liveItems: boolean;
};

export type AiSessionControllerOptions = {
  instanceId?: string;
  appSessions?: () => readonly unknown[];
  browserPages?: () => readonly unknown[];
};

export type AiSessionControllerRegisterOptions = {
  /** Authoritative provider capability resolver; defaults to method presence for test providers. */
  steerSupported?: () => boolean;
};

export interface AiSessionControlProvider {
  readonly agent: string;
  createSession?(input: AiSessionProviderCreateInput): Promise<AiSessionProviderCreateResult>;
  updateModelSelection?(session: AiSessionStatus, selection: AiSessionModelSelection): Promise<AiSessionModelSelection>;
  updateReasoningEffort?(session: AiSessionStatus, effort: AiSessionReasoningEffort): Promise<AiSessionReasoningEffort>;
  forkSession?(input: AiSessionProviderForkInput): Promise<AiSessionProviderForkResult>;
  forkSideChat?(input: AiSessionProviderSideChatInput): Promise<AiSessionProviderSideChatResult>;
  renameSession?(session: AiSessionStatus, title: string): Promise<AiSessionProviderRenameResult>;
  readSession?(providerSessionId: string): Promise<void>;
  resumeSession?(providerSessionId: string, modelSelection?: AiSessionModelSelection, reasoningEffort?: AiSessionReasoningEffort, storyAgentTools?: AiSessionAgentToolName[]): Promise<AiSessionModelSelection | void>;
  archiveSession?(providerSessionId: string): Promise<void>;
  activeSessionExists?(providerSessionId: string): Promise<boolean>;
  deleteSession?(providerSessionId: string): Promise<void>;
  unsubscribeSession?(providerSessionId: string): Promise<void>;
  /**
   * When true, closing a session detaches it from task-handoff without
   * archiving the provider session. Providers that cannot restore an archived
   * session must keep it live so it stays resumable.
   */
  readonly closeDetachesProviderSession?: boolean;
  startMessage?(session: AiSessionStatus, input: AiSessionSendInput): Promise<AiSessionActionResult>;
  steerMessage?(session: AiSessionStatus, input: AiSessionSendInput): Promise<AiSessionActionResult>;
  sendMessage?(session: AiSessionStatus, input: AiSessionSendInput): Promise<AiSessionActionResult>;
  /** Reads an authoritative snapshot for the complete session Timeline. */
  timeline?(session: AiSessionStatus): Promise<AiSessionTimeline>;
  /** Reads one Turn independently; implementing this does not require a complete-session reader. */
  turnTimeline?(session: AiSessionStatus, turnId: string): Promise<AiSessionTurnTimeline>;
  /** Publishes authoritative single-item lifecycle updates; implementing reads does not imply this capability. */
  subscribeTimelineItems?(listener: AiSessionProviderTimelineItemListener): () => void;
  /** Reports the provider's current runtime support for each independent Timeline operation. */
  timelineCapabilities?(): AiSessionProviderTimelineCapabilities;
  interrupt(session: AiSessionStatus): Promise<AiSessionActionResult>;
  resolveApproval?(session: AiSessionStatus, decision: AiSessionApprovalDecision, approvalRequestId?: string): Promise<AiSessionActionResult>;
}

export class PendingAiSessionApprovalStore {
  private readonly approvals = new Map<string, PendingAiSessionApproval>();

  register(approval: PendingAiSessionApproval) {
    this.approvals.set(approval.id, approval);
    return approval;
  }

  latestForSession(sessionId: string) {
    return [...this.approvals.values()].filter((approval) => approval.sessionId === sessionId).at(-1);
  }

  async resolveForSession(sessionId: string, decision: AiSessionApprovalDecision) {
    const approval = this.latestForSession(sessionId);
    if (!approval) {
      return undefined;
    }
    await approval.resolve(decision);
    this.approvals.delete(approval.id);
    return approval;
  }

  remove(id: string) {
    return this.approvals.delete(id);
  }

  clearSession(sessionId: string) {
    for (const approval of this.approvals.values()) {
      if (approval.sessionId === sessionId) {
        this.approvals.delete(approval.id);
      }
    }
  }

  clear() {
    this.approvals.clear();
  }
}

export class AiSessionController {
  private readonly providers = new Map<string, AiSessionControlProvider>();
  private readonly providerSteerSupport = new Map<string, () => boolean>();
  private readonly timelineItemListeners = new Set<AiSessionProviderTimelineItemListener>();
  private readonly providerTimelineSubscriptions = new Map<string, () => void>();
  private readonly pendingSettings = new Set<string>();
  private readonly completedSendOperations = new Map<string, { fingerprint: string; result: AiSessionActionResult }>();
  private readonly sessionGates = new Map<string, { tail: Promise<void>; pending: number }>();
  private readonly queuedDrains = new Map<string, Promise<AiSessionActionResult | undefined>>();

  constructor(
    private readonly registry: AiSessionRegistry,
    private readonly resolveStoryAgentTools?: (session: AiSessionStatus) => Promise<AiSessionAgentToolName[]>,
    private readonly options: AiSessionControllerOptions = {},
  ) {}

  register(provider: AiSessionControlProvider, options: AiSessionControllerRegisterOptions = {}) {
    this.providerTimelineSubscriptions.get(provider.agent)?.();
    this.providers.set(provider.agent, provider);
    this.providerSteerSupport.set(provider.agent, options.steerSupported || (() => Boolean(provider.steerMessage)));
    if (provider.subscribeTimelineItems) {
      this.providerTimelineSubscriptions.set(
        provider.agent,
        provider.subscribeTimelineItems((event) => {
          for (const listener of this.timelineItemListeners) listener(event);
        }),
      );
    } else {
      this.providerTimelineSubscriptions.delete(provider.agent);
    }
  }

  subscribeTimelineItems(listener: AiSessionProviderTimelineItemListener) {
    this.timelineItemListeners.add(listener);
    return () => this.timelineItemListeners.delete(listener);
  }

  provider(agent: string) {
    const provider = this.providers.get(agent);
    if (!provider) {
      throw aiSessionControlError("AI_SESSION_CONTROL_UNSUPPORTED", `${agent} sessions do not support direct control yet.`, 400);
    }
    return provider;
  }

  timelineCapabilities(): AiSessionTimelineCapabilities {
    const providers = [...this.providers.values()];
    const supports = (provider: AiSessionControlProvider, capability: keyof AiSessionProviderTimelineCapabilities) => {
      const reported = provider.timelineCapabilities?.();
      if (reported) return reported[capability];
      if (capability === "sessionRead") return Boolean(provider.timeline);
      if (capability === "turnRead") return Boolean(provider.turnTimeline);
      return Boolean(provider.subscribeTimelineItems);
    };
    return {
      sessionReadAgents: providers.filter((provider) => supports(provider, "sessionRead")).map((provider) => provider.agent),
      turnReadAgents: providers.filter((provider) => supports(provider, "turnRead")).map((provider) => provider.agent),
      liveItemAgents: providers.filter((provider) => supports(provider, "liveItems")).map((provider) => provider.agent),
      toolActivityAgents: providers.filter((provider) => supports(provider, "turnRead")).map((provider) => provider.agent),
    };
  }

  async createSession(agent: string, input: AiSessionProviderCreateInput) {
    const provider = this.provider(agent);
    if (!provider.createSession) {
      throw aiSessionControlError("AI_SESSION_CREATE_UNSUPPORTED", `${agent} does not support direct AI session creation.`, 400);
    }
    return provider.createSession(input);
  }

  async forkSession(sessionId: string, input: { throughTurnId?: string; cwd?: string; storyAgentTools?: AiSessionAgentToolName[] } = {}) {
    const source = this.requireSession(sessionId);
    if (!source.providerSessionId || source.actions?.fork !== true) {
      throw aiSessionControlError("AI_SESSION_FORK_UNSUPPORTED", "AI session does not support Fork.", 409);
    }
    const provider = this.requireProvider(source);
    if (!provider.forkSession) {
      throw aiSessionControlError("AI_SESSION_FORK_UNSUPPORTED", `${source.agent} does not support Fork.`, 409);
    }
    let providerThroughTurnId: string | undefined;
    if (input.throughTurnId) {
      const turn = source.turns?.find((candidate) => candidate.id === input.throughTurnId);
      if (!turn && source.activeTurnId === input.throughTurnId && isSessionBusy(source)) {
        throw aiSessionControlError("AI_SESSION_FORK_INVALID_TURN_STATE", "An in-progress turn cannot be used as the Fork boundary.", 409);
      }
      if (!turn) throw aiSessionControlError("AI_SESSION_FORK_TURN_NOT_FOUND", "Fork turn was not found.", 404);
      if (turn.status === "running" || turn.status === "waiting") {
        throw aiSessionControlError("AI_SESSION_FORK_INVALID_TURN_STATE", "An in-progress turn cannot be used as the Fork boundary.", 409);
      }
      providerThroughTurnId = turn.providerTurnId;
      if (!providerThroughTurnId) {
        throw aiSessionControlError("AI_SESSION_FORK_TURN_NOT_FOUND", "Fork turn has no provider identity.", 409);
      }
    }
    return provider.forkSession({ source, throughTurnId: input.throughTurnId, providerThroughTurnId, cwd: input.cwd, storyAgentTools: input.storyAgentTools });
  }

  async forkSideChat(sessionId: string, input: { storyAgentTools?: AiSessionAgentToolName[] } = {}) {
    const source = this.requireSession(sessionId);
    if (!source.providerSessionId || !isAiSessionRootSession(source) || source.actions?.sideChat?.ephemeral !== true) {
      throw aiSessionControlError("AI_SESSION_SIDE_CHAT_UNSUPPORTED", "AI session does not support an ephemeral side chat.", 409);
    }
    const provider = this.requireProvider(source);
    if (!provider.forkSideChat) {
      throw aiSessionControlError("AI_SESSION_SIDE_CHAT_UNSUPPORTED", `${source.agent} does not support an ephemeral side chat.`, 409);
    }
    return provider.forkSideChat({ source, storyAgentTools: input.storyAgentTools });
  }

  async updateModelSelection(sessionId: string, selection: AiSessionModelSelection) {
    let apply: (() => Promise<AiSessionModelSelection>) | undefined;
    const immediate = await this.withSessionGate(sessionId, async () => {
      const session = this.requireSession(sessionId);
      if (session.creationSource !== "ai-session") {
        throw aiSessionControlError("AI_SESSION_MODEL_SELECTION_UNSUPPORTED", "Only Direct AI Sessions support model switching.", 409);
      }
      if (!isAiSessionModelSelectionAllowedForAgent(selection, session.agent)) {
        throw aiSessionControlError("AI_SESSION_MODEL_SELECTION_UNSUPPORTED", `${session.agent} does not support the selected built-in model provider.`, 409);
      }
      if (isSessionBusy(session)) {
        throw aiSessionControlError("AI_SESSION_MODEL_SELECTION_CONFLICT", "The model cannot be changed while a turn is active.", 409);
      }
      if (session.modelSelection && sameAiSessionModelSelection(session.modelSelection, selection)) {
        return { done: true as const, value: selection };
      }
      const provider = this.requireProvider(session);
      if (!provider.updateModelSelection) {
        throw aiSessionControlError("AI_SESSION_MODEL_SELECTION_UNSUPPORTED", `${session.agent} does not support model switching.`, 409);
      }
      if (this.pendingSettings.has(session.id)) {
        throw aiSessionControlError("AI_SESSION_MODEL_SELECTION_CONFLICT", "A session setting change is already pending.", 409);
      }
      this.pendingSettings.add(session.id);
      apply = () => provider.updateModelSelection!(session, selection);
      return { done: false as const };
    });
    if (immediate.done) return immediate.value;
    try {
      return await apply!();
    } finally {
      this.pendingSettings.delete(sessionId);
    }
  }

  async updateReasoningEffort(sessionId: string, effort: AiSessionReasoningEffort) {
    let apply: (() => Promise<AiSessionReasoningEffort>) | undefined;
    const immediate = await this.withSessionGate(sessionId, async () => {
      const session = this.requireSession(sessionId);
      if (session.creationSource !== "ai-session") {
        throw aiSessionControlError("AI_SESSION_REASONING_EFFORT_UNSUPPORTED", "Only Direct AI Sessions support reasoning effort changes.", 409);
      }
      if (isSessionBusy(session)) {
        throw aiSessionControlError("AI_SESSION_REASONING_EFFORT_CONFLICT", "Reasoning effort cannot be changed while a turn is active.", 409);
      }
      if (session.reasoningEffort === effort) return { done: true as const, value: effort };
      const provider = this.requireProvider(session);
      if (!provider.updateReasoningEffort) {
        throw aiSessionControlError("AI_SESSION_REASONING_EFFORT_UNSUPPORTED", `${session.agent} does not support reasoning effort changes.`, 409);
      }
      if (this.pendingSettings.has(session.id)) {
        throw aiSessionControlError("AI_SESSION_REASONING_EFFORT_CONFLICT", "A session setting change is already pending.", 409);
      }
      this.pendingSettings.add(session.id);
      apply = () => provider.updateReasoningEffort!(session, effort);
      return { done: false as const };
    });
    if (immediate.done) return immediate.value;
    try {
      return await apply!();
    } finally {
      this.pendingSettings.delete(sessionId);
    }
  }

  async renameSession(sessionId: string, title: string) {
    const session = this.requireSession(sessionId);
    const provider = this.requireProvider(session);
    if (!provider.renameSession) {
      throw aiSessionControlError("AI_SESSION_RENAME_UNSUPPORTED", `${session.agent} sessions do not support renaming.`, 409);
    }
    return provider.renameSession(session, title);
  }

  async sendMessage(sessionId: string, input: AiSessionSendInput) {
    const clientRequestId = input.clientRequestId;
    const fingerprint = clientRequestId ? sendOperationFingerprint(sessionId, input) : undefined;
    return this.withSessionGate(sessionId, async () => {
      if (clientRequestId && fingerprint) {
        const completed = this.completedSendOperations.get(clientRequestId);
        if (completed) {
          if (completed.fingerprint !== fingerprint) {
            throw aiSessionControlError("AI_SESSION_SEND_REQUEST_CONFLICT", "The clientRequestId was already used for a different message.", 409);
          }
          return completed.result;
        }
      }
      const result = await this.sendMessageOnce(sessionId, input);
      if (clientRequestId && fingerprint) {
        this.completedSendOperations.set(clientRequestId, { fingerprint, result });
      }
      return result;
    });
  }

  private async sendMessageOnce(sessionId: string, input: AiSessionSendInput) {
    const session = this.requireSession(sessionId);
    this.assertNoSettingsUpdate(session.id);
    const message = input.message.trim();
    this.assertMessageContent({ ...input, message });
    const mode = input.steerWhenBusy ? (isSessionBusy(session) ? "steer" : "immediate") : input.mode || "auto";
    const prepared = this.prepareMessage(session, { ...input, message });
    if (mode === "queue" || (mode === "auto" && isSessionBusy(session))) {
      const queued = this.registry.enqueueMessage(session.id, message, prepared.attachments || [], input.references || [], input.permissionMode, prepared.messageId, input.mentions, input.trigger, input.senderControlPlaneId);
      if (!queued) {
        throw aiSessionControlError("AI_SESSION_NOT_FOUND", "AI session not found.", 404);
      }
      return { session: queued.session, provider: session.agent, action: "queue" as const, queueId: queued.item.id };
    }
    if (mode === "steer") {
      return this.steerPreparedMessage(session, prepared);
    }
    if (isSessionBusy(session)) {
      throw aiSessionControlError("AI_SESSION_BUSY", "AI session is busy. Queue the message or steer it into the running turn.", 409);
    }
    return this.startPreparedMessage(session, prepared);
  }

  async startMessage(sessionId: string, input: AiSessionSendInput) {
    return this.withSessionGate(sessionId, async () => {
      const session = this.requireSession(sessionId);
      this.assertNoSettingsUpdate(session.id);
      const normalized = { ...input, message: input.message.trim() };
      this.assertMessageContent(normalized);
      if (isSessionBusy(session)) {
        throw aiSessionControlError("AI_SESSION_BUSY", "AI session is busy. Queue the message or steer it into the running turn.", 409);
      }
      return this.startPreparedMessage(session, this.prepareMessage(session, normalized));
    });
  }

  async dispatchMessage(
    sessionId: string,
    input: AiSessionSendInput,
    intent: AiSessionDispatchIntent,
  ): Promise<AiSessionDispatchResult> {
    return this.withDispatchGate(sessionId, async (gate) => {
      if (gate.busy) {
        if (intent === "start-if-idle") return { accepted: false, reason: "session-busy" };
        if (!gate.steerSupported) this.throwSteerUnsupported(gate.session);
        return { accepted: true, result: await gate.steer(input) };
      }
      if (gate.hasPendingUserQueue) {
        return { accepted: false, reason: "user-queue" };
      }
      return { accepted: true, result: await gate.start(input) };
    });
  }

  async withDispatchGate<T>(sessionId: string, operation: (gate: AiSessionDispatchGate) => Promise<T>): Promise<T> {
    return this.withSessionGate(sessionId, async () => {
      const session = this.requireSession(sessionId);
      this.assertNoSettingsUpdate(session.id);
      const busy = isSessionBusy(session);
      const steerSupported = this.providerSupportsSteer(this.requireProvider(session));
      let dispatched = false;
      const normalize = (input: AiSessionSendInput) => {
        const normalized = { ...input, message: input.message.trim() };
        this.assertMessageContent(normalized);
        return normalized;
      };
      const gate: AiSessionDispatchGate = {
        session,
        busy,
        hasPendingUserQueue: hasPendingUserQueue(session),
        steerSupported,
        start: async (input) => {
          if (dispatched) throw new Error("The AI Session dispatch gate already started or steered a turn.");
          if (busy) throw aiSessionControlError("AI_SESSION_BUSY", "AI session is busy. Queue the message or steer it into the running turn.", 409);
          dispatched = true;
          const prepared = this.prepareMessage(session, normalize(input));
          return this.startPreparedMessage(session, prepared, { forbidQueuedResult: true });
        },
        steer: async (input) => {
          if (dispatched) throw new Error("The AI Session dispatch gate already started or steered a turn.");
          if (!busy) throw aiSessionControlError("AI_SESSION_NOT_ACTIVE", "AI session is not active.", 409);
          if (!steerSupported) this.throwSteerUnsupported(session);
          dispatched = true;
          const prepared = this.prepareMessage(session, normalize(input));
          return this.steerPreparedMessage(session, prepared, { forbidQueuedResult: true });
        },
      };
      return operation(gate);
    });
  }

  private async startPreparedMessage(
    session: AiSessionStatus,
    input: AiSessionSendInput,
    options: { rollbackAttachmentsOnError?: boolean; forbidQueuedResult?: boolean } = {},
  ) {
    const provider = this.requireProvider(session);
    const start = provider.startMessage || provider.sendMessage;
    if (!start) {
      throw aiSessionControlError("AI_SESSION_SEND_UNSUPPORTED", `${session.agent} sessions do not support starting turns.`, 400);
    }
    try {
      const storyAgentTools = input.storyAgentTools !== undefined
        ? input.storyAgentTools
        : this.resolveStoryAgentTools
        ? await this.resolveStoryAgentTools(session)
        : undefined;
      const providerInput = this.prepareProviderDispatch(session, input);
      const result = await start.call(provider, session, {
        ...providerInput,
        ...(storyAgentTools !== undefined ? { storyAgentTools } : {}),
      });
      if (options.forbidQueuedResult) this.assertTriggerDispatchResult(result);
      const updated = this.registry.recordAcceptedMessageSender(session.id, input.senderControlPlaneId);
      if (input.messageId) this.registry.commitMessageAttachments(session.id, input.messageId, result?.turnId);
      return updated ? { ...result, session: updated } : result;
    } catch (error) {
      if (input.messageId && options.rollbackAttachmentsOnError !== false) {
        this.registry.rollbackMessageAttachments(session.id, input.messageId);
      }
      throw error;
    }
  }

  async steerMessage(sessionId: string, input: string | AiSessionSendInput) {
    return this.withSessionGate(sessionId, async () => {
      const session = this.requireSession(sessionId);
      this.assertNoSettingsUpdate(session.id);
      const normalized = typeof input === "string" ? { message: input.trim() } : { ...input, message: input.message.trim() };
      this.assertMessageContent(normalized);
      if (!isSessionBusy(session)) {
        throw aiSessionControlError("AI_SESSION_NOT_ACTIVE", "AI session is not active.", 409);
      }
      this.requireSteerProvider(session);
      return this.steerPreparedMessage(session, this.prepareMessage(session, normalized));
    });
  }

  private assertMessageContent(input: AiSessionSendInput) {
    if (!aiSessionMessageHasContent(input) && !input.draftAttachmentIds?.length) {
      throw aiSessionControlError("AI_SESSION_MESSAGE_EMPTY", "A message, attachment, or reference is required.");
    }
  }

  private async steerPreparedMessage(
    session: AiSessionStatus,
    input: AiSessionSendInput,
    options: { rollbackAttachmentsOnError?: boolean; forbidQueuedResult?: boolean } = {},
  ) {
    const provider = this.requireProvider(session);
    const steer = this.requireSteerProvider(session);
    try {
      const result = await steer.call(provider, session, this.prepareProviderDispatch(session, input));
      if (options.forbidQueuedResult) this.assertTriggerDispatchResult(result);
      const updated = this.registry.recordAcceptedMessageSender(session.id, input.senderControlPlaneId);
      if (input.messageId) this.registry.commitMessageAttachments(session.id, input.messageId, result?.turnId || session.activeTurnId);
      return updated ? { ...result, session: updated } : result;
    } catch (error) {
      if (input.messageId && options.rollbackAttachmentsOnError !== false) {
        this.registry.rollbackMessageAttachments(session.id, input.messageId);
      }
      throw error;
    }
  }

  private prepareMessage(session: AiSessionStatus, input: AiSessionSendInput): AiSessionSendInput {
    if (input.messageId && input.userMessageAttachments) return input;
    const messageId = input.messageId || `msg_${randomUUID().replace(/-/g, "").slice(0, 24)}`;
    const staged = this.registry.stageMessageAttachments({
      sessionId: session.id,
      messageId,
      attachments: input.attachments,
      runtimePathRoot: session.cwd,
      draftAttachmentIds: input.draftAttachmentIds,
      draftScopeType: input.draftScopeType,
      draftScopeId: input.draftScopeId,
    });
    return {
      ...input,
      messageId,
      attachments: staged.providerAttachments,
      userMessageAttachments: staged.attachments,
    };
  }

  private prepareProviderDispatch(session: AiSessionStatus, input: AiSessionSendInput): AiSessionSendInput {
    const references = input.references || [];
    const resourceKinds = new Set(references.map(({ kind }) => kind).filter(isAiSessionResourceMentionKind));
    const hasResourceReferences = resourceKinds.size > 0;
    const resourceContext = hasResourceReferences
      ? buildResourceDispatchContext({
        instanceId: this.options.instanceId || "",
        currentSessionId: session.id,
        appSessions: resourceKinds.has("terminal") ? this.options.appSessions?.() ?? [] : [],
        aiSessions: resourceKinds.has("ai-session") ? this.registry.list() : [],
        browserPages: resourceKinds.has("browser-tab") ? this.options.browserPages?.() ?? [] : [],
        references,
      })
      : undefined;
    const triggerContext = input.trigger ? buildTriggerDispatchContext(input.trigger) : undefined;
    if (!hasResourceReferences && !triggerContext) return input;
    const parts = [triggerContext, input.message.trim(), resourceContext].filter((part): part is string => Boolean(part));
    return {
      ...input,
      ...(hasResourceReferences
        ? { references: references.filter((reference) => !isAiSessionResourceMentionKind(reference.kind)) }
        : {}),
      ...(parts.length ? { providerMessage: parts.join("\n\n") } : {}),
    };
  }

  async sendNextQueuedMessage(sessionId: string) {
    return this.withSessionGate(sessionId, () => this.sendNextQueuedMessageLocked(sessionId));
  }

  async drainQueuedMessages(sessionId: string) {
    const active = this.queuedDrains.get(sessionId);
    if (active) return active;
    const promise = this.withSessionGate(sessionId, () => this.sendNextQueuedMessageLocked(sessionId)).finally(() => {
      if (this.queuedDrains.get(sessionId) === promise) this.queuedDrains.delete(sessionId);
    });
    this.queuedDrains.set(sessionId, promise);
    return promise;
  }

  private async sendNextQueuedMessageLocked(sessionId: string) {
    const session = this.requireSession(sessionId);
    if (isSessionBusy(session) || session.queue.paused === true) {
      return undefined;
    }
    const item = this.registry.nextQueuedMessage(session.id);
    if (!item) {
      return undefined;
    }
    this.registry.markQueuedMessageSending(session.id, item.id);
    try {
      const dispatch = this.registry.queuedMessageDispatch(item.id);
      const result = await this.startPreparedMessage(session, {
        message: item.message,
        messageId: dispatch.messageId,
        attachments: dispatch.attachments,
        userMessageAttachments: queuedConversationAttachments(item.attachments),
        references: item.references,
        mentions: item.mentions,
        trigger: item.trigger,
        permissionMode: item.permissionMode,
        senderControlPlaneId: item.senderControlPlaneId,
      }, { rollbackAttachmentsOnError: false });
      const updated = this.registry.removeQueuedMessage(session.id, item.id);
      return { ...result, session: updated || result.session, queueId: item.id };
    } catch (error) {
      this.registry.markQueuedMessageFailed(session.id, item.id, error);
      throw error;
    }
  }

  async steerQueuedMessage(sessionId: string, queueId: string) {
    return this.withSessionGate(sessionId, async () => {
      const session = this.requireSession(sessionId);
      const item = session.queue.items.find((entry) => entry.id === queueId);
      if (!item) {
        throw aiSessionControlError("AI_SESSION_QUEUE_ITEM_NOT_FOUND", "Queued message not found.", 404);
      }
      const dispatch = this.registry.queuedMessageDispatch(item.id);
      const result = await this.steerPreparedMessage(session, {
        message: item.message,
        messageId: dispatch.messageId,
        attachments: dispatch.attachments,
        userMessageAttachments: queuedConversationAttachments(item.attachments),
        references: item.references,
        mentions: item.mentions,
        trigger: item.trigger,
        senderControlPlaneId: item.senderControlPlaneId,
      }, { rollbackAttachmentsOnError: false });
      const updated = this.registry.removeQueuedMessage(session.id, item.id);
      return { ...result, session: updated || result.session, action: "steer" as const, queueId: item.id };
    });
  }

  async retryQueuedMessage(sessionId: string, queueId: string) {
    return this.withSessionGate(sessionId, async () => {
      const session = this.registry.retryQueuedMessage(sessionId, queueId);
      if (!session) {
        throw aiSessionControlError("AI_SESSION_QUEUE_ITEM_NOT_FOUND", "Queued message not found.", 404);
      }
      return session;
    });
  }

  async removeQueuedMessage(sessionId: string, queueId: string) {
    return this.withSessionGate(sessionId, async () => {
      this.requireSession(sessionId);
      const session = this.registry.removeQueuedMessage(sessionId, queueId);
      if (!session) {
        throw aiSessionControlError("AI_SESSION_QUEUE_ITEM_NOT_FOUND", "Queued message not found.", 404);
      }
      return session;
    });
  }

  async editQueuedMessage(sessionId: string, queueId: string, expectedRevision: number, message: string, attachmentEdit?: AiSessionQueueAttachmentEdit) {
    return this.withSessionGate(sessionId, async () => this.editQueuedMessageLocked(sessionId, queueId, expectedRevision, message, attachmentEdit));
  }

  private editQueuedMessageLocked(sessionId: string, queueId: string, expectedRevision: number, message: string, attachmentEdit?: AiSessionQueueAttachmentEdit) {
    const session = this.requireSession(sessionId);
    const item = session.queue.items.find((entry) => entry.id === queueId);
    if (!item) throw aiSessionControlError("AI_SESSION_QUEUE_ITEM_NOT_FOUND", "Queued message not found.", 404);
    let attachmentUpdate: Parameters<AiSessionRegistry["editQueuedMessage"]>[4];
    let replacementMessageId: string | undefined;
    if (attachmentEdit) {
      const existingIds = new Set(item.attachments.map((attachment) => attachment.id));
      if (attachmentEdit.retainedAttachmentIds.some((id) => !existingIds.has(id))) {
        throw aiSessionControlError("AI_SESSION_QUEUE_ATTACHMENT_INVALID", "Queued message attachment was not found.", 409);
      }
      const attachmentStore = this.registry.conversationAttachmentStore();
      const retainedPayloads = attachmentStore ? [] : this.registry.queuedMessageDispatch(queueId).attachments
        .filter((attachment) => attachmentEdit.retainedAttachmentIds.includes(attachment.id));
      replacementMessageId = `msg_${randomUUID().replace(/-/g, "").slice(0, 24)}`;
      const staged = this.registry.stageMessageAttachments({
        sessionId,
        messageId: replacementMessageId,
        attachments: [...retainedPayloads, ...attachmentEdit.attachments],
        retainedAttachmentIds: attachmentStore ? attachmentEdit.retainedAttachmentIds : [],
        runtimePathRoot: session.cwd,
        draftAttachmentIds: attachmentEdit.draftAttachmentIds,
        draftScopeType: attachmentEdit.draftScopeType,
        draftScopeId: attachmentEdit.draftScopeId,
      });
      attachmentUpdate = {
        attachments: aiSessionAttachmentMetas(staged.providerAttachments),
        payloads: staged.providerAttachments,
        messageId: replacementMessageId,
      };
    }
    if (!aiSessionMessageHasContent({
      message,
      attachments: attachmentUpdate?.attachments || item.attachments,
      references: item.mentions?.length && item.message !== message.trim() ? [] : item.references,
    })) {
      if (replacementMessageId) this.registry.rollbackMessageAttachments(sessionId, replacementMessageId);
      throw aiSessionControlError("AI_SESSION_MESSAGE_EMPTY", "A message, attachment, or reference is required.");
    }
    const result = this.registry.editQueuedMessage(sessionId, queueId, expectedRevision, message, attachmentUpdate);
    if (result && result.kind !== "updated" && replacementMessageId) this.registry.rollbackMessageAttachments(sessionId, replacementMessageId);
    if (!result) throw aiSessionControlError("AI_SESSION_NOT_FOUND", "AI session not found.", 404);
    if (result.kind === "revision-conflict") {
      throw aiSessionControlError("AI_SESSION_QUEUE_REVISION_CONFLICT", `AI session queue changed at revision ${result.currentRevision}.`, 409);
    }
    if (result.kind === "not-found") {
      throw aiSessionControlError("AI_SESSION_QUEUE_ITEM_NOT_FOUND", "Queued message not found.", 404);
    }
    if (result.kind === "not-editable") {
      throw aiSessionControlError("AI_SESSION_QUEUE_ITEM_NOT_EDITABLE", "Only queued messages can be edited.", 409);
    }
    if (result.kind === "updated" && attachmentUpdate) {
      const previousMessageId = item.messageId
        || this.registry.conversationAttachmentStore()?.messageIdForAttachments(sessionId, item.attachments.map((attachment) => attachment.id));
      if (previousMessageId) this.registry.rollbackMessageAttachments(sessionId, previousMessageId);
    }
    return result.session;
  }

  async reorderQueuedMessages(sessionId: string, expectedRevision: number, queueIds: string[]) {
    return this.withSessionGate(sessionId, async () => {
      const result = this.registry.reorderQueuedMessages(sessionId, expectedRevision, queueIds);
      if (!result) {
        throw aiSessionControlError("AI_SESSION_NOT_FOUND", "AI session not found.", 404);
      }
      if (result.kind === "revision-conflict") {
        throw aiSessionControlError("AI_SESSION_QUEUE_REVISION_CONFLICT", `AI session queue changed at revision ${result.currentRevision}.`, 409);
      }
      if (result.kind === "order-invalid") {
        throw aiSessionControlError("AI_SESSION_QUEUE_ORDER_INVALID", "Queue order must contain every currently queued message exactly once.", 409);
      }
      return result.session;
    });
  }

  async setQueuePaused(sessionId: string, paused: boolean) {
    return this.withSessionGate(sessionId, async () => {
      const session = this.requireSession(sessionId);
      return this.registry.setQueuePaused(session.id, paused) || session;
    });
  }

  async interrupt(sessionId: string) {
    const session = this.requireSession(sessionId);
    this.assertNoSettingsUpdate(session.id);
    if (session.status !== "running" && session.status !== "waiting") {
      throw aiSessionControlError("AI_SESSION_NOT_ACTIVE", "AI session is not active.", 400);
    }
    // 用户按停止时队列里还有待发送内容，则先暂停队列，避免中断完成后排队消息继续自动发送。
    if (session.queue.pendingCount > 0) {
      this.registry.setQueuePaused(session.id, true);
    }
    return this.requireProvider(session).interrupt(session);
  }

  private assertNoSettingsUpdate(sessionId: string) {
    if (this.pendingSettings.has(sessionId)) {
      throw aiSessionControlError("AI_SESSION_MODEL_SELECTION_CONFLICT", "A session setting change is already pending.", 409);
    }
  }

  async timeline(sessionId: string) {
    const session = this.requireSession(sessionId);
    const provider = this.requireProvider(session);
    if (!provider.timeline) {
      throw aiSessionControlError("AI_SESSION_TIMELINE_UNSUPPORTED", `${session.agent} sessions do not expose Timeline reads.`, 409);
    }
    return provider.timeline(session);
  }

  /**
   * Correlates a preassigned message identity with authoritative session state.
   * Queue entries are only queued; accepted or Timeline-visible user messages
   * prove the message was written to the session.
   */
  async messageDeliveryState(sessionId: string, messageId: string): Promise<AiSessionMessageDeliveryState | undefined> {
    const session = this.registry.get(sessionId);
    if (!session) return undefined;
    if (session.queue.items.some((item) => item.messageId === messageId)) return "queued";
    const accepted = session.turns?.some((turn) => turn.userMessages?.some((message) => message.id === messageId));
    if (accepted) return "written";
    let provider: AiSessionControlProvider;
    try {
      provider = this.requireProvider(session);
    } catch {
      return undefined;
    }
    if (!provider.timeline) return undefined;
    try {
      const timeline = await provider.timeline(session);
      return timeline.items.some((item) => item.type === "user-message" && item.id === messageId) ? "written" : undefined;
    } catch {
      // A recovery check is best-effort. The durable run remains unknown
      // rather than being resent when the provider cannot expose history.
      return undefined;
    }
  }

  async turnTimeline(sessionId: string, turnId: string) {
    const session = this.requireSession(sessionId);
    const provider = this.requireProvider(session);
    if (!provider.turnTimeline) {
      throw aiSessionControlError("AI_SESSION_TURN_TIMELINE_UNSUPPORTED", `${session.agent} sessions do not expose per-turn Timeline reads.`, 409);
    }
    return provider.turnTimeline(session, turnId);
  }

  async toolActivityWindow(sessionId: string, turnId: string) {
    return aiSessionToolActivityWindow(await this.turnTimeline(sessionId, turnId));
  }

  async resolveApproval(sessionId: string, decision: AiSessionApprovalDecision, approvalRequestId?: string) {
    const session = this.requireSession(sessionId);
    const provider = this.requireProvider(session);
    if (provider.resolveApproval) {
      return provider.resolveApproval(session, decision, approvalRequestId);
    }
    throw aiSessionControlError("AI_SESSION_APPROVAL_UNSUPPORTED", `${session.agent} sessions do not expose structured approval control.`, 400);
  }

  private requireSession(sessionId: string) {
    const session = this.registry.get(sessionId);
    if (!session) {
      throw aiSessionControlError("AI_SESSION_NOT_FOUND", "AI session not found.", 404);
    }
    return session;
  }

  private requireProvider(session: AiSessionStatus) {
    return this.provider(session.agent);
  }

  private providerSupportsSteer(provider: AiSessionControlProvider) {
    const resolver = this.providerSteerSupport.get(provider.agent);
    return resolver ? resolver() : Boolean(provider.steerMessage);
  }

  private requireSteerProvider(session: AiSessionStatus) {
    const provider = this.requireProvider(session);
    if (!provider.steerMessage || !this.providerSupportsSteer(provider)) {
      this.throwSteerUnsupported(session);
    }
    return provider.steerMessage.bind(provider);
  }

  private throwSteerUnsupported(session: AiSessionStatus): never {
    throw aiSessionControlError("AI_SESSION_STEER_UNSUPPORTED", `${session.agent} sessions do not support turn steering.`, 400);
  }

  private assertTriggerDispatchResult(result: AiSessionActionResult) {
    if (result.action === "queue") {
      throw aiSessionControlError(
        TRIGGER_SESSION_QUEUE_FORBIDDEN,
        "Session trigger dispatch must start or steer a turn and cannot enter the AI session queue.",
        409,
      );
    }
    return result;
  }

  private async withSessionGate<T>(sessionId: string, operation: () => Promise<T>): Promise<T> {
    const gate = this.sessionGates.get(sessionId) || { tail: Promise.resolve(), pending: 0 };
    gate.pending += 1;
    this.sessionGates.set(sessionId, gate);
    const ready = gate.tail;
    let release!: () => void;
    gate.tail = new Promise<void>((resolve) => {
      release = resolve;
    });
    await ready;
    try {
      return await operation();
    } finally {
      release();
      gate.pending -= 1;
      if (gate.pending === 0 && this.sessionGates.get(sessionId) === gate) {
        this.sessionGates.delete(sessionId);
      }
    }
  }
}

function isSessionBusy(session: AiSessionStatus) {
  return session.status === "running" || session.status === "waiting";
}

function hasPendingUserQueue(session: AiSessionStatus) {
  return session.queue.paused !== true && session.queue.items.some((item) => item.status === "queued");
}

function sendOperationFingerprint(sessionId: string, input: AiSessionSendInput) {
  return createHash("sha256").update(JSON.stringify([
    sessionId,
    input.message,
    input.mode || "auto",
    input.permissionMode || null,
    input.references || [],
    input.attachments?.map((attachment) => attachment.id) || [],
    ...(input.mentions?.length ? [input.mentions] : []),
    ...(input.trigger
      ? [input.trigger.name, input.trigger.triggerId || null, input.trigger.sourceType, input.trigger.eventSummary || null]
      : []),
    ...(input.steerWhenBusy ? [true] : []),
  ])).digest("hex");
}

export { aiSessionControlError } from "./ai-session-errors";

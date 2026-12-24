import {
  AI_SESSION_MENTIONS_HEADER,
  AI_SESSION_SENDER_CONTROL_PLANE_HEADER,
  AI_SESSION_RESOURCE_MENTIONS_HEADER,
  AI_SESSION_BROWSER_TARGET_MENTIONS_HEADER,
  AI_SESSION_INSTANCE_MENTIONS_HEADER,
  type AiSessionMentionSpan,
  AI_SESSION_MAX_MESSAGE_ATTACHMENT_BYTES,
  isAiSessionModelSelectionAllowedForAgent,
  sameAiSessionModelSelectionProvider,
  AiSessionActionCompatibleResponseSchema,
  AiSessionCreateResultSchema,
  AiSessionForkResultSchema,
  AiSessionSideChatCreateInputSchema,
  AiSessionSideChatCreateResultSchema,
  AiSessionSideChatDeleteResultSchema,
  AiSessionSideChatListSchema,
  AiSessionCloseResultSchema,
  AiSessionOpenAppResultSchema,
  AiSessionCommandResultSchema,
  AiSessionHistoryDetailSchema,
  AiSessionHistoryListSchema,
  AiSessionTimelineSchema,
  AiSessionTimelineReadSchema,
  AiSessionTimelineSyncInputSchema,
  AiSessionTimelineSyncReadSchema,
  AiSessionToolActivityWindowSchema,
  AiSessionTurnTimelineSchema,
  AiSessionTurnTimelineReadSchema,
  AiSessionMentionCatalogSchema,
  AiSessionMentionFileSearchSchema,
  AiSessionResourceMentionCatalogSchema,
  AiSessionBrowserTargetMentionCatalogSchema,
  AiSessionCreationMentionFileSearchSchema,
  AiSessionQueueSchema,
  projectAiSessionQueueForPublicRead,
  AiSessionQueueEditInputSchema,
  AiSessionQueuePauseInputSchema,
  AiSessionQueueReorderInputSchema,
  AiSessionResumeInputSchema,
  AiSessionResumeResultSchema,
  AiSessionModelSelectionActionResponseSchema,
  AiSessionReasoningEffortActionResponseSchema,
  AiSessionReadResultSchema,
  AiSessionRenameInputSchema,
  AiSessionRenameResultSchema,
  AiSessionSetColorTagInputSchema,
  AiSessionSetColorTagResultSchema,
  AiSessionSetPinnedInputSchema,
  AiSessionSetPinnedResultSchema,
  AiSessionTagColorSchema,
  supportsAiSessionColorTags,
  supportsAiSessionPinned,
  type AiSessionSetColorTagInput,
  type AiSessionSetPinnedInput,
  type AiSessionTagColor,
  AiSessionStatusSchema,
  AiSessionDetailSchema,
  AiSessionDetailReadSchema,
  AiSessionTurnIndexSchema,
  AiSessionTurnIndexReadSchema,
  AiSessionTurnBodySchema,
  AiSessionTurnBodyReadSchema,
  AiSessionActiveMessageReadSchema,
  AiSessionQueueMutationResponseSchema,
  type AiSessionActionResponse,
  type AiSessionCommandInput,
  type AiSessionCommandResult,
  type AiSessionQueueEditInput,
  type AiSessionCreateWorkspaceSelection,
  type AiSessionCreationMentionFileSearch,
  type AiSessionCreateResult,
  type AiSessionForkInput,
  type AiSessionForkResult,
  type AiSessionSideChatCreateInput,
  type AiSessionSideChatCreateResult,
  type AiSessionSideChatDeleteResult,
  type AiSessionSideChatList,
  type AiSessionCloseResult,
  type AiSessionOpenAppResult,
  type AiSessionHistoryDetail,
  type AiSessionHistoryList,
  type AiSessionTimelineItem,
  type AiSessionTimelineRead,
  type AiSessionTimelineSyncRead,
  type AiSessionToolActivityWindow,
  type AiSessionTurnTimelineRead,
  type AiSessionMessageAttachment,
  type AiSessionMessageAttachmentRef,
  type AiSessionPermissionMode,
  type AiSessionReference,
  type AiSessionResumeInput,
  type AiSessionResumeResult,
  type AiSessionSendMode,
  type AiSessionStatus,
  type AiSessionModelSelection,
  type AiSessionReasoningEffort,
  type AiSessionReadResult,
  type AiSessionRenameInput,
  type AiSessionRenameResult,
  type AiSessionTurn,
} from "@task-handoff/protocol/ai-sessions";
import { supportsAiSessionBrowserTargetMentions, supportsAiSessionMessageMentions } from "@task-handoff/protocol/control-plane";
import {
  aiSessionProviderCapability,
  aiSessionTimelineCapabilityAgents,
  modelSelectionForInstance,
  supportsAiSessionQueuePause,
  supportsAiSessionCreationMentions,
  supportsAiSessionSendIdempotency,
  supportsAiSessionWorkspaceCheckout,
  supportsAiSessionWorkspaceSelection,
  type ControlledInstance,
  type NodeRuntime,
} from "@task-handoff/protocol/control-plane";
import { normalizeAiSessionMentionCapabilities, normalizeAiSessionModelSelectionCapabilities, normalizeAiSessionReasoningEffortCapabilities } from "@task-handoff/protocol/ai-session-provider-capabilities";
import { parseResponse } from "@task-handoff/protocol/response-validation";
import { clientRequestTraceId, TRACE_ID_HEADER, type RequestTimingDiagnostics } from "@task-handoff/runtime-shared/http/server-timing";
import {
  RepositoryAiSessionWorkspaceSchema,
  type AiSessionWorkspaceMentionFileSearchInput,
  type RepositoryAiSessionGitSelection,
  type RepositoryAiSessionWorkspace,
} from "@task-handoff/protocol/repository";
import { z } from "zod";
import { createHash } from "node:crypto";

type AiSessionActionServiceOptions = {
  requireInstance: (instanceId: string) => Promise<ControlledInstance>;
  request: (
    instance: ControlledInstance,
    route: string,
    init?: RequestInit,
    onTiming?: (diagnostics: RequestTimingDiagnostics) => void,
  ) => Promise<unknown>;
  requireRuntime: (nodeId: string, runtimeId: string) => Promise<NodeRuntime>;
  /**
   * Re-pushes the node-agent model catalog to the instance. The instance keeps
   * the catalog it resolved models against in its own memory, so a switch can
   * target a model the assignment already contains while the runtime still holds
   * an older snapshot.
   */
  syncInstanceModels?: (instanceId: string) => Promise<void>;
  /** Current Control Plane identity written as trusted message provenance. */
  controlPlaneId: () => string;
  /** Bind legacy HMAC pairings to the current Control Plane before using the pairing id as attribution. */
  prepareInstanceForControlPlane?: (instance: ControlledInstance) => Promise<void>;
};

// The instance reports a stale or missing catalog either with the switch-scoped
// target code or, on older instances, with the resume/send scoped codes.
const INSTANCE_MODEL_CATALOG_STALE_CODES = new Set([
  "AI_SESSION_MODEL_TARGET_UNAVAILABLE",
  "AI_SESSION_MODEL_CATALOG_UNAVAILABLE",
  "AI_SESSION_MODEL_ENTITY_UNAVAILABLE",
  "AI_SESSION_MODEL_NAME_UNAVAILABLE",
]);

function isInstanceModelCatalogStaleError(error: unknown) {
  if (!error || typeof error !== "object" || !("code" in error)) return false;
  return INSTANCE_MODEL_CATALOG_STALE_CODES.has(String((error as { code?: unknown }).code));
}

/**
 * Re-pushing the assignment makes the instance rebuild its shared
 * codex/opencode app-server, which every bound AI session runs inside, so a
 * stale catalog may only be corrected while the instance reports nothing bound
 * to it. Instances that already hold sessions keep their catalog: the product
 * answer for applying model configuration to a running instance is an instance
 * restart, not a teardown of sessions someone else is using.
 */
function instanceHoldsNoBoundSessions(instance: ControlledInstance) {
  return (instance.aiSessions?.sessions?.length ?? 0) === 0
    && (instance.aiSessions?.runningCount ?? 0) === 0;
}

function projectAiSessionDetail(session: AiSessionStatus) {
  return AiSessionDetailSchema.parse({
    id: session.id,
    appBindingKeys: session.appBindingKeys,
    cwd: session.cwd,
    error: session.error,
    providerMeta: session.providerMeta,
    queue: projectAiSessionQueueForPublicRead(session.queue),
    subAgents: session.subAgents,
  });
}

function projectAiSessionTurnIndexEntry(turn: AiSessionTurn) {
  return {
    id: turn.id,
    providerTurnId: turn.providerTurnId,
    status: turn.status,
    phase: turn.phase,
    revision: turn.revision,
    startedAt: turn.startedAt,
    updatedAt: turn.updatedAt,
    completedAt: turn.completedAt,
    bodyRevision: legacyAiSessionTurnBodyRevision(turn),
  };
}

function legacyAiSessionTurnBodyRevision(turn: AiSessionTurn) {
  return createHash("sha256").update(JSON.stringify(turn)).digest("base64url").slice(0, 22);
}

function legacyAiSessionTimelineRevision(items: readonly AiSessionTimelineItem[]) {
  return createHash("sha256").update(JSON.stringify(canonicalTimelineValue(items))).digest("base64url").slice(0, 22);
}

function canonicalTimelineValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalTimelineValue);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(Object.entries(value as Record<string, unknown>)
    .filter(([, entry]) => entry !== undefined)
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([key, entry]) => [key, canonicalTimelineValue(entry)]));
}

export class AiSessionActionService {
  private readonly options: AiSessionActionServiceOptions;
  private resumeSnapshotRefreshFailures = 0;
  private lastResumeSnapshotRefreshFailure: { instanceId: string; aiSessionId: string; code: string; message: string; occurredAt: string } | undefined;

  constructor(options: AiSessionActionServiceOptions) {
    this.options = options;
  }

  async resolveApproval(instanceId: string, sessionId: string, decision: "allow" | "deny" | "skip", approvalRequestId?: string): Promise<AiSessionActionResponse> {
    return parseResponse(AiSessionActionCompatibleResponseSchema, await this.post(instanceId, sessionRoute(sessionId, "approval"), { decision, ...(approvalRequestId ? { approvalRequestId } : {}) }));
  }

  async listHistory(instanceId: string, agents?: readonly string[]): Promise<AiSessionHistoryList> {
    const query = new URLSearchParams({ hierarchy: "subagents", builtinProviders: "openai" });
    if (agents?.length) query.set("agents", agents.join(","));
    return parseResponse(AiSessionHistoryListSchema, await this.get(instanceId, `/ai-sessions/history?${query}`));
  }

  async historyDetail(instanceId: string, aiSessionId: string, mentions = false, resourceMentions = false, browserTargetMentions = false, instanceMentions = false): Promise<AiSessionHistoryDetail> {
    return parseResponse(AiSessionHistoryDetailSchema, await this.get(instanceId, `/ai-sessions/history/${encodeURIComponent(aiSessionId)}?hierarchy=subagents&builtinProviders=openai`, mentions, resourceMentions, browserTargetMentions, instanceMentions));
  }

  async detail(instanceId: string, aiSessionId: string, revision?: string, resourceMentions = false, browserTargetMentions = false, instanceMentions = false) {
    const query = revision ? `?revision=${encodeURIComponent(revision)}` : "";
    const response = await this.get(instanceId, `/ai-sessions/${encodeURIComponent(aiSessionId)}${query}`, false, resourceMentions, browserTargetMentions, instanceMentions);
    const current = AiSessionDetailReadSchema.safeParse(response);
    if (current.success) return current.data;
    // Compatibility for v0.0.23: project the legacy full status into the new
    // metadata-only detail model. Turn bodies are recovered separately.
    const legacy = parseResponse(AiSessionStatusSchema, response);
    const legacyRevision = `legacy:${legacy.updatedAt}`;
    return AiSessionDetailReadSchema.parse({
      kind: revision === legacyRevision ? "not-modified" : "updated",
      revision: legacyRevision,
      ...(revision === legacyRevision ? {} : { detail: projectAiSessionDetail(legacy) }),
    });
  }

  async turnIndex(instanceId: string, aiSessionId: string, revision?: string) {
    const query = new URLSearchParams({ projection: "index" });
    if (revision) query.set("revision", revision);
    try {
      return parseResponse(AiSessionTurnIndexReadSchema, await this.get(instanceId, `${sessionRoute(aiSessionId, "turns")}?${query}`));
    } catch (error) {
      if (!splitAiSessionReadUnavailable(error)) throw error;
      // Compatibility for v0.0.23: the old endpoint ignores projection=index
      // and the old server has no single-Turn route. Derive both projections
      // from its complete detail response only at this compatibility boundary.
      const legacy = await this.legacyStatus(instanceId, aiSessionId);
      const legacyRevision = `legacy:${legacy.updatedAt}`;
      if (revision === legacyRevision) return AiSessionTurnIndexReadSchema.parse({ kind: "not-modified", revision: legacyRevision });
      const index = AiSessionTurnIndexSchema.parse({
        sessionId: legacy.id,
        revision: legacyRevision,
        turns: (legacy.turns || []).filter((turn) => (
          turn.userPrompt?.trim()
          || turn.lastMessage?.trim()
          || turn.summary?.trim()
          || turn.contextCompactions?.length
        )).map(projectAiSessionTurnIndexEntry),
      });
      return AiSessionTurnIndexReadSchema.parse({ kind: "updated", revision: legacyRevision, index });
    }
  }

  async turnBody(instanceId: string, aiSessionId: string, turnId: string, revision?: string, mentions = false, resourceMentions = false, browserTargetMentions = false, instanceMentions = false) {
    const query = revision ? `?revision=${encodeURIComponent(revision)}` : "";
    try {
      return parseResponse(AiSessionTurnBodyReadSchema, await this.get(instanceId, `${sessionRoute(aiSessionId, "turns")}/${encodeURIComponent(turnId)}${query}`, mentions, resourceMentions, browserTargetMentions, instanceMentions));
    } catch (error) {
      if (!splitAiSessionReadUnavailable(error)) throw error;
      const legacy = await this.legacyStatus(instanceId, aiSessionId);
      const turn = (legacy.turns || []).find((candidate) => candidate.id === turnId || candidate.providerTurnId === turnId);
      if (!turn) throw new Error(`AI session Turn ${turnId} was not found.`);
      const legacyRevision = legacyAiSessionTurnBodyRevision(turn);
      if (revision === legacyRevision) return AiSessionTurnBodyReadSchema.parse({ kind: "not-modified", revision: legacyRevision });
      const body = AiSessionTurnBodySchema.parse({ sessionId: legacy.id, revision: legacyRevision, turn });
      return AiSessionTurnBodyReadSchema.parse({ kind: "updated", revision: legacyRevision, body });
    }
  }

  async activeMessage(instanceId: string, aiSessionId: string) {
    return parseResponse(AiSessionActiveMessageReadSchema, await this.get(instanceId, sessionRoute(aiSessionId, "active-message")));
  }

  private async legacyStatus(instanceId: string, aiSessionId: string) {
    return parseResponse(AiSessionStatusSchema, await this.get(instanceId, `/ai-sessions/${encodeURIComponent(aiSessionId)}`));
  }

  async timeline(instanceId: string, aiSessionId: string, revision?: string): Promise<AiSessionTimelineRead> {
    const instance = await this.options.requireInstance(instanceId);
    if (!instanceSupportsAiSessionTimeline(instance)) {
      throw aiSessionTimelineUnsupported();
    }
    const query = revision ? `?revision=${encodeURIComponent(revision)}` : "";
    const response = await this.options.request(
      instance,
      `${sessionRoute(aiSessionId, "timeline")}${query}`,
      { method: "GET" },
    );
    const current = AiSessionTimelineReadSchema.safeParse(response);
    if (current.success) return current.data;
    const legacy = parseResponse(AiSessionTimelineSchema, response);
    const legacyRevision = legacyAiSessionTimelineRevision(legacy.items);
    if (revision === legacyRevision) {
      return AiSessionTimelineReadSchema.parse({ kind: "not-modified", revision: legacyRevision });
    }
    return AiSessionTimelineReadSchema.parse({ kind: "updated", revision: legacyRevision, timeline: legacy });
  }

  async turnTimeline(instanceId: string, aiSessionId: string, turnId: string, revision?: string): Promise<AiSessionTurnTimelineRead> {
    const instance = await this.options.requireInstance(instanceId);
    if (!instanceSupportsAiSessionTurnTimeline(instance)) {
      throw aiSessionTurnTimelineUnsupported();
    }
    const query = revision ? `?revision=${encodeURIComponent(revision)}` : "";
    const response = await this.options.request(
      instance,
      `${sessionRoute(aiSessionId, "turns")}/${encodeURIComponent(turnId)}/timeline${query}`,
      { method: "GET" },
    );
    const current = AiSessionTurnTimelineReadSchema.safeParse(response);
    if (current.success) return current.data;
    const legacy = parseResponse(AiSessionTurnTimelineSchema, response);
    const legacyRevision = legacyAiSessionTimelineRevision(legacy.items);
    if (revision === legacyRevision) {
      return AiSessionTurnTimelineReadSchema.parse({ kind: "not-modified", revision: legacyRevision });
    }
    return AiSessionTurnTimelineReadSchema.parse({ kind: "updated", revision: legacyRevision, timeline: legacy });
  }

  async toolActivityWindow(instanceId: string, aiSessionId: string, turnId: string): Promise<AiSessionToolActivityWindow> {
    const instance = await this.options.requireInstance(instanceId);
    if (!instanceSupportsAiSessionToolActivity(instance)) {
      throw aiSessionToolActivityUnsupported();
    }
    return parseResponse(AiSessionToolActivityWindowSchema, await this.options.request(
      instance,
      `${sessionRoute(aiSessionId, "turns")}/${encodeURIComponent(turnId)}/tool-activity`,
      { method: "GET" },
    ));
  }

  async syncTimeline(
    instanceId: string,
    aiSessionId: string,
    knownItems: ReadonlyArray<{ id: string; revision: string }>,
  ): Promise<AiSessionTimelineSyncRead> {
    const instance = await this.options.requireInstance(instanceId);
    if (!instanceSupportsAiSessionTimeline(instance)) {
      throw aiSessionTimelineUnsupported();
    }
    const input = AiSessionTimelineSyncInputSchema.parse({ knownItems });
    return parseResponse(AiSessionTimelineSyncReadSchema, await this.options.request(
      instance,
      sessionRoute(aiSessionId, "timeline/sync"),
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(input),
      },
    ));
  }

  async syncTurnTimeline(
    instanceId: string,
    aiSessionId: string,
    turnId: string,
    knownItems: ReadonlyArray<{ id: string; revision: string }>,
  ): Promise<AiSessionTimelineSyncRead> {
    const instance = await this.options.requireInstance(instanceId);
    if (!instanceSupportsAiSessionTurnTimeline(instance)) {
      throw aiSessionTurnTimelineUnsupported();
    }
    const input = AiSessionTimelineSyncInputSchema.parse({ knownItems });
    return parseResponse(AiSessionTimelineSyncReadSchema, await this.options.request(
      instance,
      `${sessionRoute(aiSessionId, "turns")}/${encodeURIComponent(turnId)}/timeline/sync`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(input),
      },
    ));
  }

  async resume(instanceId: string, aiSessionId: string, input: AiSessionResumeInput = {}): Promise<AiSessionResumeResult> {
    const instance = await this.options.requireInstance(instanceId);
    const parsed = AiSessionResumeInputSchema.parse(input);
    const session = instance.aiSessions?.sessions?.find((candidate) => candidate.id === aiSessionId);
    if (parsed.modelSelection && session && !isAiSessionModelSelectionAllowedForAgent(parsed.modelSelection, session.agent)) {
      throw Object.assign(new Error(`${session.agent} does not support the selected built-in model provider.`), {
        statusCode: 409,
        code: "AI_SESSION_MODEL_SELECTION_UNSUPPORTED",
      });
    }
    const body = parsed.modelSelection && session
      ? { ...parsed, modelSelection: modelSelectionForInstance(instance.capabilities, session.agent, parsed.modelSelection) }
      : parsed;
    return parseResponse(AiSessionResumeResultSchema, await this.requestWithModelCatalogResync(
      instance,
      sessionRoute(aiSessionId, "resume"),
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      },
    ));
  }

  async create(
    instanceId: string,
    input: {
      agent: string;
      cwd: { type: "runtime-path"; path: string };
      cwdFolderId?: string;
      gitSelection?: RepositoryAiSessionGitSelection;
      workspaceSelection?: AiSessionCreateWorkspaceSelection;
      message: string;
      attachments?: Array<AiSessionMessageAttachment | AiSessionMessageAttachmentRef>;
      references?: AiSessionReference[];
      mentions?: AiSessionMentionSpan[];
      permissionMode?: AiSessionPermissionMode;
      clientRequestId: string;
      modelSelection?: AiSessionModelSelection;
      reasoningEffort?: AiSessionReasoningEffort;
    },
    onTiming?: (timing: RequestTimingDiagnostics) => void,
  ): Promise<AiSessionCreateResult> {
    assertAiSessionAttachmentsWithinLimit((input.attachments || []).filter((attachment): attachment is AiSessionMessageAttachment => attachment.source.type !== "upload-ref"));
    const instance = await this.options.requireInstance(instanceId);
    await this.options.prepareInstanceForControlPlane?.(instance);
    if (input.modelSelection) {
      if (!isAiSessionModelSelectionAllowedForAgent(input.modelSelection, input.agent)) {
        throw Object.assign(new Error(`${input.agent} does not support the selected built-in model provider.`), {
          statusCode: 409,
          code: "AI_SESSION_MODEL_SELECTION_UNSUPPORTED",
        });
      }
      const capability = normalizeAiSessionModelSelectionCapabilities(aiSessionProviderCapability(instance.capabilities, input.agent));
      if (!capability.selectModelAtCreate) {
        throw Object.assign(new Error(`${input.agent} does not support selecting a model at creation.`), {
          statusCode: 409,
          code: "AI_SESSION_MODEL_SELECTION_UNSUPPORTED",
        });
      }
    }
    // Reasoning effort is an additive capability. Older instances may omit it;
    // creation must still proceed without the optional setting.
    const supportsWorkspaceSelection = instanceSupportsAiSessionWorkspaceSelection(instance);
    if ((input.gitSelection || input.workspaceSelection) && !supportsWorkspaceSelection) {
      throw aiSessionWorkspaceSelectionUnsupported();
    }
    const effectivePermissionMode = input.permissionMode
      || (input.agent === "codex" ? instance.config.defaultCodexPermissionMode : undefined);
    const route = input.gitSelection || input.workspaceSelection ? "/repository/ai-session-workspace/create" : "/ai-sessions";
    const { cwdFolderId, reasoningEffort, modelSelection, mentions, ...baseInput } = input;
    const reasoningCapability = normalizeAiSessionReasoningEffortCapabilities(aiSessionProviderCapability(instance.capabilities, input.agent));
    const result = parseResponse(AiSessionCreateResultSchema, await this.requestWithModelCatalogResync(instance, route, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        [TRACE_ID_HEADER]: clientRequestTraceId(input.clientRequestId),
        [AI_SESSION_SENDER_CONTROL_PLANE_HEADER]: this.options.controlPlaneId(),
      },
      body: JSON.stringify({
        ...baseInput,
        ...(mentions?.length && supportsAiSessionMessageMentions(instance.capabilities) ? { mentions } : {}),
        ...(modelSelection ? { modelSelection: modelSelectionForInstance(instance.capabilities, input.agent, modelSelection) } : {}),
        // Compatibility for v0.0.21: its strict controlled-instance create schema does not accept cwdFolderId.
        ...(supportsWorkspaceSelection && cwdFolderId ? { cwdFolderId } : {}),
        // Older controlled instances may omit the additive reasoning capability.
        // Do not send the optional setting in that case; creation remains usable.
        ...(reasoningCapability.selectAtCreate && reasoningEffort ? { reasoningEffort } : {}),
        ...(effectivePermissionMode ? { permissionMode: effectivePermissionMode } : {}),
      }),
    }, onTiming));
    return result;
  }

  async inspectWorkspace(instanceId: string, cwd: { type: "runtime-path"; path: string }): Promise<RepositoryAiSessionWorkspace> {
    const instance = await this.options.requireInstance(instanceId);
    if (!instanceSupportsAiSessionWorkspaceSelection(instance)) {
      throw aiSessionWorkspaceSelectionUnsupported();
    }
    return parseResponse(RepositoryAiSessionWorkspaceSchema, await this.options.request(instance, "/repository/ai-session-workspace/inspect", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ cwd }),
    }));
  }

  async checkoutWorkspaceBranch(instanceId: string, cwd: { type: "runtime-path"; path: string }, branch: string): Promise<RepositoryAiSessionWorkspace> {
    const instance = await this.options.requireInstance(instanceId);
    if (!supportsAiSessionWorkspaceCheckout(instance.capabilities)) {
      throw Object.assign(new Error("This controlled instance does not support pre-session branch checkout."), {
        statusCode: 409,
        code: "AI_SESSION_WORKSPACE_CHECKOUT_UNSUPPORTED",
      });
    }
    return parseResponse(RepositoryAiSessionWorkspaceSchema, await this.options.request(instance, "/repository/ai-session-workspace/checkout", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ cwd, branch }),
    }));
  }

  async fork(instanceId: string, aiSessionId: string, input: AiSessionForkInput): Promise<AiSessionForkResult> {
    return parseResponse(AiSessionForkResultSchema, await this.post(instanceId, sessionRoute(aiSessionId, "fork"), input, input.clientRequestId));
  }

  async sideChats(instanceId: string, aiSessionId: string): Promise<AiSessionSideChatList> {
    return parseResponse(AiSessionSideChatListSchema, await this.get(instanceId, sessionRoute(aiSessionId, "side-chats")));
  }

  async createSideChat(instanceId: string, aiSessionId: string, input: AiSessionSideChatCreateInput): Promise<AiSessionSideChatCreateResult> {
    const parsed = AiSessionSideChatCreateInputSchema.parse(input);
    return parseResponse(
      AiSessionSideChatCreateResultSchema,
      await this.post(instanceId, sessionRoute(aiSessionId, "side-chats"), parsed, parsed.clientRequestId),
    );
  }

  async deleteSideChat(instanceId: string, aiSessionId: string, sideChatSessionId: string): Promise<AiSessionSideChatDeleteResult> {
    const instance = await this.options.requireInstance(instanceId);
    return parseResponse(AiSessionSideChatDeleteResultSchema, await this.options.request(
      instance,
      `${sessionRoute(aiSessionId, "side-chats")}/${encodeURIComponent(sideChatSessionId)}`,
      { method: "DELETE" },
    ));
  }

  async updateModelSelection(instanceId: string, aiSessionId: string, clientRequestId: string, selection: AiSessionModelSelection) {
    const instance = await this.options.requireInstance(instanceId);
    const session = instance.aiSessions.sessions.find((candidate) => candidate.id === aiSessionId);
    if (!session) throw Object.assign(new Error("AI Session was not found."), { statusCode: 404, code: "AI_SESSION_NOT_FOUND" });
    const capability = normalizeAiSessionModelSelectionCapabilities(aiSessionProviderCapability(instance.capabilities, session.agent));
    if (!isAiSessionModelSelectionAllowedForAgent(selection, session.agent)) {
      throw Object.assign(new Error(`${session.agent} does not support the selected built-in model provider.`), {
        statusCode: 409,
        code: "AI_SESSION_MODEL_SELECTION_UNSUPPORTED",
      });
    }
    const changesProvider = Boolean(session.modelSelection && !sameAiSessionModelSelectionProvider(session.modelSelection, selection));
    if (changesProvider ? !capability.switchProviderDuringSession : !capability.switchModelWithinProvider) {
      const code = changesProvider && session.agent === "codex"
        ? "AI_SESSION_PROVIDER_SWITCH_REQUIRES_NEW_SESSION"
        : "AI_SESSION_MODEL_SELECTION_UNSUPPORTED";
      throw Object.assign(new Error(changesProvider && session.agent === "codex"
        ? "Codex provider changes require a new session."
        : `${session.agent} does not support this model change.`), { statusCode: 409, code });
    }
    // The switch always holds its own session, so the resync gate withholds the
    // re-push and the instance error tells the user to restart the instance rather
    // than tearing the shared app-server out from under the running sessions.
    return parseResponse(AiSessionModelSelectionActionResponseSchema, await this.requestWithModelCatalogResync(
      instance,
      sessionRoute(aiSessionId, "model-selection"),
      {
        method: "PUT",
        headers: { "content-type": "application/json", ...clientRequestTraceHeader(clientRequestId) },
        body: JSON.stringify({ clientRequestId, modelSelection: modelSelectionForInstance(instance.capabilities, session.agent, selection) }),
      },
    ));
  }

  async updateReasoningEffort(instanceId: string, aiSessionId: string, clientRequestId: string, effort: AiSessionReasoningEffort) {
    const instance = await this.options.requireInstance(instanceId);
    const session = instance.aiSessions.sessions.find((candidate) => candidate.id === aiSessionId);
    if (!session) throw Object.assign(new Error("AI Session was not found."), { statusCode: 404, code: "AI_SESSION_NOT_FOUND" });
    const capability = normalizeAiSessionReasoningEffortCapabilities(aiSessionProviderCapability(instance.capabilities, session.agent));
    if (!capability.updateDuringSession) {
      throw Object.assign(new Error(`${session.agent} does not support reasoning effort changes.`), {
        statusCode: 409,
        code: "AI_SESSION_REASONING_EFFORT_UNSUPPORTED",
      });
    }
    return parseResponse(AiSessionReasoningEffortActionResponseSchema, await this.options.request(
      instance,
      sessionRoute(aiSessionId, "reasoning-effort"),
      {
        method: "PUT",
        headers: { "content-type": "application/json", ...clientRequestTraceHeader(clientRequestId) },
        body: JSON.stringify({ clientRequestId, reasoningEffort: effort }),
      },
    ));
  }

  async openApp(instanceId: string, aiSessionId: string, clientRequestId: string): Promise<AiSessionOpenAppResult> {
    const result = parseResponse(AiSessionOpenAppResultSchema, await this.post(instanceId, sessionRoute(aiSessionId, "open-app"), { clientRequestId }, clientRequestId));
    return result;
  }

  async read(instanceId: string, aiSessionId: string): Promise<AiSessionReadResult> {
    return parseResponse(AiSessionReadResultSchema, await this.post(instanceId, sessionRoute(aiSessionId, "read"), {}));
  }

  async unread(instanceId: string, aiSessionId: string): Promise<AiSessionReadResult> {
    return parseResponse(AiSessionReadResultSchema, await this.post(instanceId, sessionRoute(aiSessionId, "unread"), {}));
  }

  async close(instanceId: string, aiSessionId: string, clientRequestId: string): Promise<AiSessionCloseResult> {
    const result = parseResponse(AiSessionCloseResultSchema, await this.post(instanceId, sessionRoute(aiSessionId, "close"), { clientRequestId }, clientRequestId));
    return result;
  }

  diagnostics() {
    return {
      resumeSnapshotRefreshFailures: this.resumeSnapshotRefreshFailures,
      lastResumeSnapshotRefreshFailure: this.lastResumeSnapshotRefreshFailure,
    };
  }

  async sendMessage(
    instanceId: string,
    sessionId: string,
    message: string,
    mode?: AiSessionSendMode,
    attachments: Array<AiSessionMessageAttachment | AiSessionMessageAttachmentRef> = [],
    references: AiSessionReference[] = [],
    permissionMode?: AiSessionPermissionMode,
    clientRequestId?: string,
    diagnostics?: { traceId: string; onTiming?: (timing: RequestTimingDiagnostics) => void },
    mentions?: AiSessionMentionSpan[],
  ): Promise<AiSessionActionResponse> {
    const materializedAttachments = attachments.filter((attachment): attachment is AiSessionMessageAttachment => attachment.source.type !== "upload-ref");
    assertAiSessionAttachmentsWithinLimit(materializedAttachments);
    const instance = await this.options.requireInstance(instanceId);
    await this.options.prepareInstanceForControlPlane?.(instance);
    if (attachments.some((attachment) => attachment.source.type === "runtime-path")) {
      const runtime = await this.options.requireRuntime(instance.nodeId, instance.runtimeId);
      assertAiSessionRuntimePathSupport(materializedAttachments, runtime.type);
    }
    const session = instance.aiSessions.sessions.find((candidate) => candidate.id === sessionId);
    const effectivePermissionMode = permissionMode
      || (session?.agent === "codex" ? instance.config.defaultCodexPermissionMode : undefined);
    return parseResponse(AiSessionActionCompatibleResponseSchema, await this.options.request(instance, sessionRoute(sessionId, "messages"), {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(diagnostics?.traceId ? { [TRACE_ID_HEADER]: diagnostics.traceId } : {}),
        [AI_SESSION_SENDER_CONTROL_PLANE_HEADER]: this.options.controlPlaneId(),
      },
      body: JSON.stringify({
        message,
        ...(mode ? { mode } : {}),
        ...(attachments.length ? { attachments } : {}),
        ...(references.length ? { references } : {}),
        ...(mentions?.length && supportsAiSessionMessageMentions(instance.capabilities) ? { mentions } : {}),
        ...(effectivePermissionMode ? { permissionMode: effectivePermissionMode } : {}),
        // Compatibility for v0.0.33: only instances that declare send idempotency
        // receive the additive field; older instances keep the legacy body shape.
        ...(clientRequestId && supportsAiSessionSendIdempotency(instance.capabilities) ? { clientRequestId } : {}),
      }),
    }, diagnostics?.onTiming));
  }

  async mentionCatalog(instanceId: string, sessionId: string) {
    return parseResponse(AiSessionMentionCatalogSchema, await this.get(instanceId, sessionRoute(sessionId, "mentions")));
  }

  async resourceMentionCatalog(instanceId: string, sessionId: string, query: string) {
    const suffix = query ? `mentions/resources?query=${encodeURIComponent(query)}` : "mentions/resources";
    return parseResponse(AiSessionResourceMentionCatalogSchema, await this.get(instanceId, sessionRoute(sessionId, suffix)));
  }

  async browserTargetMentionCatalog(instanceId: string, sessionId: string, query: string) {
    const instance = await this.options.requireInstance(instanceId);
    const session = instance.aiSessions.sessions.find((candidate) => candidate.id === sessionId);
    const mentions = session
      ? normalizeAiSessionMentionCapabilities(aiSessionProviderCapability(instance.capabilities, session.agent))
      : undefined;
    if (!supportsAiSessionBrowserTargetMentions(instance.capabilities)
      || (mentions && (!mentions.browserTabs || !mentions.references.browserTabs))) {
      throw Object.assign(new Error("Browser tab mentions are not supported for this instance."), {
        statusCode: 404,
        code: "AI_SESSION_BROWSER_TARGET_MENTIONS_UNSUPPORTED",
      });
    }
    const suffix = query ? `mentions/browser-targets?query=${encodeURIComponent(query)}` : "mentions/browser-targets";
    return parseResponse(AiSessionBrowserTargetMentionCatalogSchema, await this.get(instanceId, sessionRoute(sessionId, suffix)));
  }

  async searchMentionFiles(instanceId: string, sessionId: string, query: string) {
    return parseResponse(AiSessionMentionFileSearchSchema, await this.post(instanceId, sessionRoute(sessionId, "mentions/files"), { query }));
  }

  async searchCreationMentionFiles(instanceId: string, input: AiSessionWorkspaceMentionFileSearchInput): Promise<AiSessionCreationMentionFileSearch> {
    const instance = await this.options.requireInstance(instanceId);
    if (!supportsAiSessionCreationMentions(instance.capabilities)) {
      throw Object.assign(new Error("This controlled instance does not support mentions while creating an AI Session."), {
        statusCode: 409,
        code: "AI_SESSION_CREATION_MENTIONS_UNSUPPORTED",
      });
    }
    return parseResponse(AiSessionCreationMentionFileSearchSchema, await this.options.request(instance, "/repository/ai-session-workspace/mentions/files", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(input),
    }));
  }

  async executeCommand(instanceId: string, sessionId: string, input: AiSessionCommandInput): Promise<AiSessionCommandResult> {
    return parseResponse(AiSessionCommandResultSchema, await this.post(instanceId, sessionRoute(sessionId, "commands"), input));
  }

  async setColorTag(instanceId: string, sessionId: string, color: AiSessionTagColor, input: AiSessionSetColorTagInput, requestId: string) {
    const instance = await this.options.requireInstance(instanceId);
    const session = instance.aiSessions.sessions.find((candidate) => candidate.id === sessionId);
    if (!session) throw Object.assign(new Error("AI Session was not found."), { statusCode: 404, code: "AI_SESSION_NOT_FOUND" });
    if (!supportsAiSessionColorTags(session.actions)) {
      throw Object.assign(new Error("This AI Session does not support color tags."), { statusCode: 409, code: "AI_SESSION_COLOR_TAGS_UNAVAILABLE" });
    }
    return parseResponse(AiSessionSetColorTagResultSchema, await this.options.request(instance, sessionRoute(sessionId, `color-tags/${AiSessionTagColorSchema.parse(color)}`), {
      method: "PUT",
      headers: { "content-type": "application/json", ...clientRequestTraceHeader(requestId) },
      body: JSON.stringify(AiSessionSetColorTagInputSchema.parse(input)),
    }));
  }

  async setPinned(instanceId: string, sessionId: string, input: AiSessionSetPinnedInput, requestId: string) {
    const instance = await this.options.requireInstance(instanceId);
    const session = instance.aiSessions.sessions.find((candidate) => candidate.id === sessionId);
    if (!session) throw Object.assign(new Error("AI Session was not found."), { statusCode: 404, code: "AI_SESSION_NOT_FOUND" });
    if (!supportsAiSessionPinned(session.actions)) {
      throw Object.assign(new Error("This AI Session does not support pinning."), { statusCode: 409, code: "AI_SESSION_PIN_UNAVAILABLE" });
    }
    return parseResponse(AiSessionSetPinnedResultSchema, await this.options.request(instance, sessionRoute(sessionId, "pinned"), {
      method: "PUT",
      headers: { "content-type": "application/json", ...clientRequestTraceHeader(requestId) },
      body: JSON.stringify(AiSessionSetPinnedInputSchema.parse(input)),
    }));
  }

  async rename(instanceId: string, sessionId: string, input: AiSessionRenameInput): Promise<AiSessionRenameResult> {
    const body = AiSessionRenameInputSchema.parse(input);
    const instance = await this.options.requireInstance(instanceId);
    const session = instance.aiSessions.sessions.find((candidate) => candidate.id === sessionId);
    if (!session) throw Object.assign(new Error("AI Session was not found."), { statusCode: 404, code: "AI_SESSION_NOT_FOUND" });
    if (session.actions?.rename !== true) {
      throw Object.assign(new Error("This AI session does not support renaming."), { statusCode: 409, code: "AI_SESSION_RENAME_UNSUPPORTED" });
    }
    return parseResponse(AiSessionRenameResultSchema, await this.options.request(instance, sessionRoute(sessionId, "title"), {
      method: "PUT",
      headers: { "content-type": "application/json", ...clientRequestTraceHeader(body.clientRequestId) },
      body: JSON.stringify(body),
    }));
  }

  async queue(instanceId: string, sessionId: string, resourceMentions = false, browserTargetMentions = false, instanceMentions = false) {
    return parseResponse(AiSessionQueueSchema, await this.get(instanceId, sessionRoute(sessionId, "queue"), false, resourceMentions, browserTargetMentions, instanceMentions));
  }

  async steerQueuedMessage(instanceId: string, sessionId: string, queueId: string) {
    return parseResponse(AiSessionActionCompatibleResponseSchema, await this.post(instanceId, queueRoute(sessionId, queueId, "steer"), {}));
  }

  async retryQueuedMessage(instanceId: string, sessionId: string, queueId: string) {
    return parseResponse(AiSessionQueueMutationResponseSchema, await this.post(instanceId, queueRoute(sessionId, queueId, "retry"), {}));
  }

  async removeQueuedMessage(instanceId: string, sessionId: string, queueId: string) {
    const instance = await this.options.requireInstance(instanceId);
    return parseResponse(AiSessionQueueMutationResponseSchema, await this.options.request(instance, queueRoute(sessionId, queueId), { method: "DELETE" }));
  }

  async editQueuedMessage(instanceId: string, sessionId: string, queueId: string, input: AiSessionQueueEditInput) {
    const body = AiSessionQueueEditInputSchema.parse(input);
    return parseResponse(AiSessionQueueMutationResponseSchema, await this.patch(instanceId, queueRoute(sessionId, queueId), body));
  }

  async reorderQueuedMessages(instanceId: string, sessionId: string, input: { expectedRevision: number; queueIds: string[] }) {
    const body = AiSessionQueueReorderInputSchema.parse(input);
    return parseResponse(AiSessionQueueMutationResponseSchema, await this.patch(instanceId, sessionRoute(sessionId, "queue/reorder"), body));
  }

  async setQueuePaused(instanceId: string, sessionId: string, paused: boolean) {
    const instance = await this.options.requireInstance(instanceId);
    if (!supportsAiSessionQueuePause(instance.capabilities)) {
      throw aiSessionQueuePauseUnsupported();
    }
    const body = AiSessionQueuePauseInputSchema.parse({ paused });
    return parseResponse(AiSessionQueueMutationResponseSchema, await this.options.request(instance, sessionRoute(sessionId, "queue/pause"), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }));
  }

  async interrupt(instanceId: string, sessionId: string): Promise<AiSessionActionResponse> {
    return parseResponse(AiSessionActionCompatibleResponseSchema, await this.post(instanceId, sessionRoute(sessionId, "interrupt"), {}));
  }

  /**
   * Runs an instance request that resolves a model against the catalog the
   * instance loaded into its own memory, healing a stale catalog once.
   *
   * Re-pushing the assignment makes the instance rebuild the shared
   * codex/opencode app-server that every bound AI session runs inside, so the
   * retry is limited to instances that report nothing bound to them. An instance
   * that already holds sessions keeps its catalog: applying a model change to a
   * running instance is an instance restart, not a teardown of the sessions
   * someone else is using. Every caller resolves its target before mutating
   * anything, so a rejected request can be replayed without double-applying.
   */
  private async requestWithModelCatalogResync(
    instance: ControlledInstance,
    route: string,
    init: RequestInit,
    onTiming?: (timing: RequestTimingDiagnostics) => void,
  ) {
    try {
      return await this.options.request(instance, route, init, onTiming);
    } catch (error) {
      if (!this.options.syncInstanceModels
        || !isInstanceModelCatalogStaleError(error)
        || !instanceHoldsNoBoundSessions(instance)) throw error;
      await this.options.syncInstanceModels(instance.id).catch(() => undefined);
      return await this.options.request(instance, route, init, onTiming);
    }
  }

  private async get(instanceId: string, route: string, mentions = false, resourceMentions = false, browserTargetMentions = false, instanceMentions = false) {
    const headers = {
      ...(mentions ? { [AI_SESSION_MENTIONS_HEADER]: "1" } : {}),
      ...(resourceMentions ? { [AI_SESSION_RESOURCE_MENTIONS_HEADER]: "1" } : {}),
      ...(browserTargetMentions ? { [AI_SESSION_BROWSER_TARGET_MENTIONS_HEADER]: "1" } : {}),
      ...(instanceMentions ? { [AI_SESSION_INSTANCE_MENTIONS_HEADER]: "1" } : {}),
    };
    return this.options.request(await this.options.requireInstance(instanceId), route, Object.keys(headers).length ? { headers } : undefined);
  }

  private async post(instanceId: string, route: string, body: unknown, clientRequestId?: string) {
    return this.options.request(await this.options.requireInstance(instanceId), route, {
      method: "POST",
      headers: { "content-type": "application/json", ...clientRequestTraceHeader(clientRequestId) },
      body: JSON.stringify(body),
    });
  }

  private async patch(instanceId: string, route: string, body: unknown) {
    return this.options.request(await this.options.requireInstance(instanceId), route, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  }

}

function instanceSupportsAiSessionWorkspaceSelection(instance: ControlledInstance) {
  return supportsAiSessionWorkspaceSelection(instance.capabilities);
}

function instanceSupportsAiSessionTimeline(instance: ControlledInstance) {
  return aiSessionTimelineCapabilityAgents(instance.capabilities, "session-read").length > 0;
}

function instanceSupportsAiSessionTurnTimeline(instance: ControlledInstance) {
  return aiSessionTimelineCapabilityAgents(instance.capabilities, "turn-read").length > 0;
}

function instanceSupportsAiSessionToolActivity(instance: ControlledInstance) {
  return aiSessionTimelineCapabilityAgents(instance.capabilities, "tool-activity").length > 0;
}

function aiSessionTimelineUnsupported() {
  const error = new Error("The controlled instance does not support AI session Timeline reads.");
  Object.assign(error, { statusCode: 409, code: "AI_SESSION_TIMELINE_UNSUPPORTED" });
  return error;
}

function aiSessionTurnTimelineUnsupported() {
  const error = new Error("The controlled instance does not support per-turn AI session Timeline reads.");
  Object.assign(error, { statusCode: 409, code: "AI_SESSION_TURN_TIMELINE_UNSUPPORTED" });
  return error;
}

function aiSessionToolActivityUnsupported() {
  const error = new Error("The controlled instance does not support bounded AI session tool activity reads.");
  Object.assign(error, { statusCode: 409, code: "AI_SESSION_TOOL_ACTIVITY_UNSUPPORTED" });
  return error;
}

function aiSessionWorkspaceSelectionUnsupported() {
  const error = new Error("The controlled instance does not support AI session workspace selection.");
  Object.assign(error, { statusCode: 409, code: "AI_SESSION_WORKSPACE_SELECTION_UNSUPPORTED" });
  return error;
}

function aiSessionQueuePauseUnsupported() {
  const error = new Error("The controlled instance does not support pausing the AI session message queue.");
  Object.assign(error, { statusCode: 409, code: "AI_SESSION_QUEUE_PAUSE_UNSUPPORTED" });
  return error;
}

function sessionRoute(sessionId: string, suffix: string) {
  return `/ai-sessions/${encodeURIComponent(sessionId)}/${suffix}`;
}

/**
 * 控制面 -> 实例的唯一关联不变量：调用方的 clientRequestId 在转发时同步成为 trace id，
 * 用于把两侧日志对齐。
 */
function clientRequestTraceHeader(clientRequestId?: string) {
  return clientRequestId ? { [TRACE_ID_HEADER]: clientRequestTraceId(clientRequestId) } : {};
}

function splitAiSessionReadUnavailable(error: unknown) {
  if (error instanceof z.ZodError) return true;
  if (!error || typeof error !== "object") return false;
  const record = error as { statusCode?: unknown; status?: unknown; code?: unknown };
  const status = record.statusCode ?? record.status;
  return status === 404
    && record.code !== "AI_SESSION_NOT_FOUND"
    && record.code !== "AI_SESSION_TURN_NOT_FOUND";
}

function queueRoute(sessionId: string, queueId: string, suffix?: string) {
  return `${sessionRoute(sessionId, "queue")}/${encodeURIComponent(queueId)}${suffix ? `/${suffix}` : ""}`;
}

function assertAiSessionAttachmentsWithinLimit(attachments: AiSessionMessageAttachment[]) {
  const totalBytes = attachments.reduce(
    (total, attachment) => total + (attachment.source.type === "inline" ? attachment.size : 0),
    0,
  );
  if (totalBytes <= AI_SESSION_MAX_MESSAGE_ATTACHMENT_BYTES) return;
  const error = new Error(`Inline attachments must be ${AI_SESSION_MAX_MESSAGE_ATTACHMENT_BYTES} bytes or less in total.`);
  Object.assign(error, { statusCode: 400, code: "AI_SESSION_ATTACHMENTS_TOO_LARGE" });
  throw error;
}

export function assertAiSessionRuntimePathSupport(
  attachments: AiSessionMessageAttachment[],
  // Non-enum runtime types fail closed until their runtime declares support (add-wsl-runtime 2.3).
  runtimeType: string,
) {
  if (!attachments.some((attachment) => attachment.source.type === "runtime-path") || runtimeType === "local") return;
  const error = new Error("Runtime path attachments are currently available only for Local Runtime instances.");
  Object.assign(error, { statusCode: 400, code: "AI_SESSION_RUNTIME_PATH_UNSUPPORTED" });
  throw error;
}

import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import {
  AI_SESSION_MENTION_DESCRIPTION_MAX_LENGTH,
  AiSessionMentionCatalogSchema,
  type AiSessionLineage,
  type AiSessionMentionCandidate,
  type AiSessionMentionCatalog,
  type AiSessionStatus,
  type AiSessionTimelineItem,
} from "@task-handoff/protocol/ai-sessions";
import {
  aiSessionControlError,
  type AiSessionActionResult,
  type AiSessionApprovalDecision,
  type AiSessionControlProvider,
  type AiSessionProviderCreateInput,
  type AiSessionProviderForkInput,
  type AiSessionProviderTimelineItemListener,
  type AiSessionSendInput,
  acceptedAiSessionUserMessage,
} from "./ai-session-control";
import type { AiSessionModelSelection, AiSessionReasoningEffort } from "@task-handoff/protocol/ai-sessions";
import { sameAiSessionModelSelection } from "@task-handoff/protocol/ai-sessions";
import type { AiSessionAgentToolName } from "@task-handoff/protocol/ai-session-agent-tools";
import type { AiSessionDiscoveryContext, AiSessionDiscoveryProvider } from "./ai-session-discovery";
import type { AiSessionApplyOptions, AiSessionRegistry } from "./ai-session-registry";
import { appendAttachmentPaths, isRetainedAiSessionAttachment, materializeAiSessionAttachments } from "./ai-session-attachments";
import {
  appendAiSessionReferencePaths,
  assertStructuredReferenceKinds,
  assertStructuredReferencesAvailable,
  resolveAiSessionReferences,
  structuredAiSessionReferences,
  structuredReferenceKey,
  type AiSessionResolvedReference,
} from "./ai-session-references";
import { isSkillInvocationName, skillInvocationNames } from "./ai-session-skills";
import { AI_SESSION_TITLE_OUTPUT_SCHEMA, aiSessionTitlePrompt, parseAiSessionTitle } from "./ai-session-title";
import { OpenCodeClient, type OpenCodeConnection, type OpenCodePermissionRule, type OpenCodePromptPart } from "./opencode/client";
import { openCodeSessionPermissionRules } from "./opencode/story-tool-permissions.ts";
import {
  openCodeErrorText,
  openCodePartDelta,
  openCodePartIdentity,
  openCodeRetryActivity,
  projectOpenCodePart,
  projectOpenCodeSession,
  reconcileOpenCodeReasoning,
  type OpenCodeProjection,
} from "./opencode/projector";
import {
  OpenCodeSessionErrorEventPropertiesSchema,
  OpenCodeSessionStatusEventPropertiesSchema,
  OpenCodeSkillSchema,
  type OpenCodeGlobalEvent,
  type OpenCodeMessage,
  type OpenCodeSession,
} from "./opencode/wire";

export type OpenCodeSessionBridgeOptions = {
  connection: () => OpenCodeConnection | Promise<OpenCodeConnection>;
  workspaceRoots: () => string[] | Promise<string[]>;
  /** Provider-private, restart-persistent Story instruction snapshot path. */
  instructionSnapshotPath?: string;
  briefToolUpdates?: boolean;
  onMessageDelta?: (event: { sessionId: string; providerSessionId: string; turnId: string; itemId: string; delta: string }) => void;
  onTimelineItemDelta?: (event: { sessionId: string; providerSessionId: string; turnId: string; itemId: string; field: "output"; delta: string }) => void;
  onEventSourceClose?: () => void;
  onDiagnostic?: (event: Record<string, unknown>) => void;
  onProviderLifecycleTransition?: (event: {
    session: AiSessionStatus;
    disposition: "closed" | "cleared";
  }) => void | Promise<void>;
  reconnectBaseMs?: number;
  reconnectMaxMs?: number;
  /**
   * Provider session ids that task-handoff has closed. Discovery and provider
   * events must not re-adopt them until an explicit resume removes the entry.
   */
  closedProviderSessionIds?: () => ReadonlySet<string>;
  resolveModelSelection?: (selection: AiSessionModelSelection) => { providerID: string; modelID: string } | undefined;
  projectModelSelection?: (providerID: string, modelID: string) => AiSessionModelSelection | undefined;
  generateTitle?: (input: {
    prompt: string;
    outputSchema: Record<string, unknown>;
    modelSelection: AiSessionModelSelection;
    reasoningEffort?: AiSessionReasoningEffort;
  }) => Promise<string | undefined>;
  onSuccessfulTurn?: (sessionId: string, providerTurnId?: string) => void;
};

// Timeline reads are served from the last projection. SSE events still drive
// reconciliation, so a bounded staleness window avoids fetching four OpenCode
// endpoints on every timeline request while keeping a lossy stream recoverable.
const OPENCODE_TIMELINE_PROJECTION_MAX_AGE_MS = 30_000;
// Provider events arrive in bursts. Coalesce the resulting reconcile instead of
// reading session/status/messages/permissions for every event.
const OPENCODE_RECONCILE_COALESCE_MS = 300;
const BRIEF_TOOL_UPDATES = "Before every tool call, write one short sentence in the user's language describing your next action. Immediately call the tool in the same response without waiting for confirmation. Never chain tool calls silently; briefly announce each new step. This overrides default instructions to skip preambles or minimize output.";

export class OpenCodeSessionBridge implements AiSessionControlProvider, AiSessionDiscoveryProvider {
  readonly agent = "opencode";
  readonly id = "opencode-session-discovery";
  // OpenCode has no API to restore an archived session, so close detaches the
  // provider session instead of archiving it (see AiSessionControlProvider).
  readonly closeDetachesProviderSession = true;
  private readonly client: OpenCodeClient;
  private readonly directoryBySession = new Map<string, string>();
  private readonly projectionBySession = new Map<string, OpenCodeProjection>();
  private readonly projectionRefreshedAt = new Map<string, number>();
  private readonly projectionRefreshes = new Map<string, Promise<OpenCodeProjection>>();
  private readonly lineageBySession = new Map<string, AiSessionLineage>();
  private readonly pendingSettingsBySession = new Map<string, { modelSelection: AiSessionModelSelection; reasoningEffort?: AiSessionReasoningEffort }>();
  private readonly instructionBySession = new Map<string, string>();
  private readonly pendingPartDeltas = new Map<string, Map<string, { partID: string; messageID: string; field: string; chunks: string[]; size: number }>>();
  private readonly retryWarningsBySession = new Map<string, { turnId: string; message: string }>();
  private readonly armedTitleSessions = new Set<string>();
  private readonly attemptedTitleSessions = new Set<string>();
  private readonly titleGenerationBySession = new Map<string, number>();
  private readonly armedSuggestionSessions = new Set<string>();
  private readonly unsuggestableTurnBySession = new Map<string, string>();
  private readonly timelineListeners = new Set<AiSessionProviderTimelineItemListener>();
  private readonly reconcileTimers = new Map<string, NodeJS.Timeout>();
  private eventAbort?: AbortController;
  private reconnectTimer?: NodeJS.Timeout;
  private discoveryRefresh?: Promise<void>;
  private reconnectAttempt = 0;
  private closed = false;
  private briefToolUpdates: boolean;
  constructor(private readonly registry: AiSessionRegistry, private readonly options: OpenCodeSessionBridgeOptions) {
    this.briefToolUpdates = options.briefToolUpdates ?? true;
    this.client = new OpenCodeClient(options.connection);
    this.restoreInstructionSnapshots();
  }

  setBriefToolUpdates(enabled: boolean) {
    this.briefToolUpdates = enabled;
  }

  async ensureReady() {
    await this.client.health();
    this.startEventStream();
  }

  async mentionCatalog(session: AiSessionStatus): Promise<AiSessionMentionCatalog> {
    if (!session.cwd || !path.isAbsolute(session.cwd)) {
      throw aiSessionControlError("AI_SESSION_CWD_NOT_FOUND", "AI session has no accessible working directory.", 409);
    }
    const diagnostics: AiSessionMentionCatalog["diagnostics"] = [];
    let raw: unknown[] = [];
    try {
      raw = await this.client.skills(session.cwd);
    } catch (error) {
      diagnostics.push({
        category: "skills",
        code: "CATALOG_QUERY_FAILED",
        message: errorText(error).slice(0, 2000),
      });
    }
    return AiSessionMentionCatalogSchema.parse({
      sessionId: session.id,
      providerSessionId: session.providerSessionId || session.id,
      cwd: session.cwd,
      candidates: normalizeOpenCodeSkillCandidates(raw),
      diagnostics,
    });
  }

  async refresh(_context: AiSessionDiscoveryContext) {
    if (this.discoveryRefresh) return this.discoveryRefresh;
    const refresh = this.refreshAllSessions();
    this.discoveryRefresh = refresh;
    try {
      await refresh;
    } finally {
      if (this.discoveryRefresh === refresh) this.discoveryRefresh = undefined;
    }
  }

  private async refreshAllSessions() {
    await this.ensureReady();
    const roots = (await this.options.workspaceRoots()).map((root) => path.resolve(root));
    const activeSessionIds = new Set<string>();
    const discover = async (session: OpenCodeSession) => {
      if (session.time.archived || activeSessionIds.has(session.id)) return;
      const tracked = this.registry.getByProviderSessionId(this.agent, session.id);
      if (!inSessionScope(session.directory, roots, tracked?.cwd)) return;
      await this.reconcile(session.id, session.directory, session, "ai-session");
      activeSessionIds.add(session.id);
    };
    try {
      let cursor: string | undefined;
      do {
        const page = await this.client.listGlobalSessions(cursor);
        for (const session of page.data) await discover(session);
        cursor = page.nextCursor;
      } while (cursor);
    } catch (error) {
      this.options.onDiagnostic?.({ code: "OPENCODE_GLOBAL_DISCOVERY_FAILED", error: errorText(error) });
      for (const root of roots) {
        const sessions = await this.client.listSessions(root);
        for (const session of sessions) await discover(session);
      }
    }
    await this.reconcileMissingSessions(activeSessionIds, roots);
  }

  async createSession(input: AiSessionProviderCreateInput) {
    await this.ensureReady();
    const model = input.modelSelection ? this.modelRef(input.modelSelection, input.reasoningEffort) : undefined;
    if (input.modelSelection && !model) throw aiSessionControlError("AI_SESSION_MODEL_SELECTION_INVALID", "OpenCode model selection is unavailable.", 409);
    const created = await this.client.createSession(input.cwd, model, openCodeSessionPermissionRules(input.permissionMode, input.storyAgentTools));
    if (input.appendedPrompt) {
      this.instructionBySession.set(created.id, input.appendedPrompt);
      this.persistInstructionSnapshots();
    }
    this.armTitleGeneration(created.id);
    try {
      await this.reconcile(created.id, created.directory, created, "ai-session", { persistence: "strict" });
    } catch (error) {
      this.forget(created.id);
      try { await this.client.deleteSession(created.id, created.directory); } catch {}
      throw error;
    }
    return { providerSessionId: created.id, cwd: created.directory, creationSource: "ai-session" as const, modelSelection: input.modelSelection, reasoningEffort: input.reasoningEffort };
  }

  async readSession(providerSessionId: string) {
    await this.ensureReady();
    await this.reconcile(providerSessionId, await this.resolveDirectory(providerSessionId), undefined, "ai-session", { persistence: "strict" });
  }

  async resumeSession(providerSessionId: string, _modelSelection?: AiSessionModelSelection, _reasoningEffort?: AiSessionReasoningEffort, storyAgentTools?: AiSessionAgentToolName[]) {
    await this.readSession(providerSessionId);
    const directory = await this.resolveDirectory(providerSessionId);
    const current = await this.client.getSession(providerSessionId, directory);
    // OpenCode has no API to clear `time.archived`, so a session archived by an
    // older close implementation can never be restored. Fail loudly instead of
    // reporting a resume that the next convergence would silently discard.
    if (current.time.archived) {
      throw aiSessionControlError("AI_SESSION_RESUME_UNAVAILABLE", "OpenCode cannot restore an archived session.", 409);
    }
    if (storyAgentTools !== undefined) {
      await this.client.setPermission(providerSessionId, directory, openCodeSessionPermissionRules(undefined, storyAgentTools, current.permission)!);
    }
    if (!current.parentID && isDefaultOpenCodeSessionTitle(current.title)) this.armTitleGeneration(providerSessionId);
  }

  async updateModelSelection(session: AiSessionStatus, selection: AiSessionModelSelection) {
    if (!session.providerSessionId || !session.cwd) throw aiSessionControlError("AI_SESSION_NOT_FOUND", "OpenCode session identity is missing.", 404);
    if (session.status === "running" || session.status === "waiting") throw aiSessionControlError("AI_SESSION_MODEL_SELECTION_CONFLICT", "Model cannot be changed while a turn is active.", 409);
    const pending = this.pendingSettingsBySession.get(session.providerSessionId);
    const reasoningEffort = pending?.reasoningEffort ?? session.reasoningEffort;
    const ref = this.modelRef(selection, reasoningEffort);
    if (!ref) throw aiSessionControlError("AI_SESSION_MODEL_SELECTION_INVALID", "OpenCode model selection is unavailable.", 409);
    // Store the catalog's canonical selection, like the Codex path: a request
    // may carry only a label (or only the upstream name), and the stable
    // identity plus the current display label must survive a later rename.
    const canonical = this.options.projectModelSelection?.(ref.providerID, ref.modelID) ?? selection;
    this.pendingSettingsBySession.set(session.providerSessionId, { modelSelection: canonical, reasoningEffort });
    this.registry.applyRealtimeEvent(session.id, {
      kind: "model-selection",
      modelSelection: canonical,
      observedAt: new Date().toISOString(),
    }, { persistence: "strict" });
    return canonical;
  }

  async updateReasoningEffort(session: AiSessionStatus, effort: AiSessionReasoningEffort) {
    if (!session.providerSessionId || !session.cwd) throw aiSessionControlError("AI_SESSION_NOT_FOUND", "OpenCode session identity is missing.", 404);
    if (session.status === "running" || session.status === "waiting") throw aiSessionControlError("AI_SESSION_REASONING_EFFORT_CONFLICT", "Reasoning effort cannot be changed while a turn is active.", 409);
    const selection = this.pendingSettingsBySession.get(session.providerSessionId)?.modelSelection ?? session.modelSelection;
    if (!selection) throw aiSessionControlError("AI_SESSION_REASONING_EFFORT_UNKNOWN", "The current OpenCode model is unknown.", 409);
    if (!this.modelRef(selection, effort)) throw aiSessionControlError("AI_SESSION_REASONING_EFFORT_UNSUPPORTED", "OpenCode reasoning variant is unavailable.", 409);
    this.pendingSettingsBySession.set(session.providerSessionId, { modelSelection: selection, reasoningEffort: effort });
    this.registry.applyRealtimeEvent(session.id, {
      kind: "reasoning-effort",
      reasoningEffort: effort,
      observedAt: new Date().toISOString(),
    }, { persistence: "strict" });
    return effort;
  }

  async renameSession(session: AiSessionStatus, title: string) {
    if (!session.providerSessionId || !session.cwd) {
      throw aiSessionControlError("AI_SESSION_RENAME_UNSUPPORTED", "OpenCode session identity is incomplete.", 409);
    }
    this.cancelTitleGeneration(session.providerSessionId);
    const updated = await this.client.renameSession(session.providerSessionId, session.cwd, title);
    await this.reconcile(updated.id, updated.directory, updated, "ai-session", { persistence: "strict" });
    const actual = this.registry.getByProviderSessionId(this.agent, session.providerSessionId)?.title;
    if (actual !== title) {
      throw aiSessionControlError("AI_SESSION_RENAME_NOT_CONFIRMED", "OpenCode did not confirm the requested session title.", 502);
    }
    return { title: actual, authority: "provider" as const };
  }

  async activeSessionExists(providerSessionId: string) {
    try {
      await this.ensureReady();
      const session = await this.client.getSession(providerSessionId, await this.resolveDirectory(providerSessionId));
      return !session.time.archived;
    } catch (error) {
      if (isNotFound(error)) return false;
      throw error;
    }
  }

  async archiveSession(providerSessionId: string) {
    const directory = await this.resolveDirectory(providerSessionId);
    await this.client.archiveSession(providerSessionId, directory);
    const projected = this.registry.getByProviderSessionId(this.agent, providerSessionId);
    if (projected) this.registry.discard(projected.id);
    this.forget(providerSessionId);
  }

  async deleteSession(providerSessionId: string) {
    const directory = await this.resolveDirectory(providerSessionId);
    await this.client.deleteSession(providerSessionId, directory);
    const projected = this.registry.getByProviderSessionId(this.agent, providerSessionId);
    if (projected) this.registry.discard(projected.id);
    this.forget(providerSessionId);
  }

  async unsubscribeSession(providerSessionId: string) {
    this.forget(providerSessionId);
  }

  async forkSession(input: AiSessionProviderForkInput) {
    const providerSessionId = input.source.providerSessionId;
    if (!providerSessionId) throw aiSessionControlError("AI_SESSION_FORK_UNSUPPORTED", "OpenCode session has no provider identity.", 409);
    const directory = input.cwd || input.source.cwd || await this.resolveDirectory(providerSessionId);
    const messages = await this.client.messages(providerSessionId, input.source.cwd || directory);
    const messageID = input.providerThroughTurnId ? nextUserMessageId(messages, input.providerThroughTurnId) : undefined;
    const forked = await this.client.forkSession(providerSessionId, directory, messageID);
    const inheritedTitle = input.source.title?.trim();
    const projected = inheritedTitle
      ? await this.client.renameSession(forked.id, forked.directory, inheritedTitle)
      : forked;
    if (input.storyAgentTools !== undefined) {
      const sourceSession = await this.client.getSession(providerSessionId, input.source.cwd || directory);
      await this.client.setPermission(projected.id, projected.directory, openCodeSessionPermissionRules(undefined, input.storyAgentTools, sourceSession.permission)!);
    }
    const lineage = { kind: "fork" as const, parentProviderSessionId: providerSessionId, throughTurnId: input.throughTurnId };
    this.lineageBySession.set(projected.id, lineage);
    if (!inheritedTitle) this.armTitleGeneration(projected.id);
    try {
      await this.reconcile(projected.id, projected.directory, projected, "ai-session", { persistence: "strict" });
    } catch (error) {
      this.forget(projected.id);
      try { await this.client.deleteSession(projected.id, projected.directory); } catch {}
      throw error;
    }
    return {
      providerSessionId: projected.id,
      cwd: projected.directory,
      creationSource: "ai-session" as const,
      lineage,
    };
  }

  async startMessage(session: AiSessionStatus, input: AiSessionSendInput): Promise<AiSessionActionResult> {
    const messageId = await this.submitMessage(session, input);
    const updated = this.registry.applyRealtimeEvent(session.id, {
      kind: "send-ack",
      activeTurnId: messageId,
      providerTurnId: messageId,
      userPrompt: input.message,
      userMessage: acceptedAiSessionUserMessage(input, messageId),
      status: "running",
      phase: "thinking",
      source: "realtime",
    }, { persistence: "strict" }) || session;
    return { session: updated, provider: this.agent, action: "send", turnId: messageId, providerTurnId: messageId };
  }

  async steerMessage(session: AiSessionStatus, input: AiSessionSendInput): Promise<AiSessionActionResult> {
    const messageId = await this.submitMessage(session, input);
    const updated = this.registry.applyRealtimeEvent(session.id, {
      kind: "user-message",
      activeTurnId: session.activeTurnId,
      providerTurnId: session.activeTurnId,
      userPrompt: input.message,
      userMessage: acceptedAiSessionUserMessage(input, messageId),
      status: "running",
      phase: "thinking",
      source: "realtime",
    }, { persistence: "strict" }) || session;
    return { session: updated, provider: this.agent, action: "steer", turnId: updated.activeTurnId, providerTurnId: session.activeTurnId };
  }

  private async submitMessage(session: AiSessionStatus, input: AiSessionSendInput) {
    if (!session.providerSessionId || !session.cwd || !input.messageId) {
      throw aiSessionControlError("AI_SESSION_SEND_INVALID", "OpenCode session, cwd, and message identity are required.", 409);
    }
    const references = resolveAiSessionReferences(session, input.references, { allowStructured: true });
    assertStructuredReferenceKinds(this.agent, references, new Set(["skill"]));
    const structured = structuredAiSessionReferences(references);
    const skillCatalog = structured.length ? await this.mentionCatalog(session) : undefined;
    if (skillCatalog) assertStructuredReferencesAvailable(this.agent, references, skillCatalog);
    let parts = await promptParts(session.cwd, input, references);
    if (input.permissionMode !== undefined || input.storyAgentTools !== undefined) {
      const current = input.permissionMode === undefined
        ? await this.client.getSession(session.providerSessionId, session.cwd)
        : undefined;
      await this.client.setPermission(
        session.providerSessionId,
        session.cwd,
        openCodeSessionPermissionRules(input.permissionMode, input.storyAgentTools, current?.permission)!,
      );
    }
    const pending = this.pendingSettingsBySession.get(session.providerSessionId);
    const selection = pending?.modelSelection || session.modelSelection;
    const model = selection ? this.modelRef(selection, pending?.reasoningEffort || session.reasoningEffort) : undefined;
    const storyInstruction = this.instructionBySession.get(session.providerSessionId);
    const system = this.briefToolUpdates
      ? [storyInstruction, BRIEF_TOOL_UPDATES].filter(Boolean).join("\n\n")
      : storyInstruction;
    const skillNames = skillCatalog ? skillInvocationNames(references, skillCatalog) : [];
    if (skillNames.length === 1 && !system) {
      const text = parts.find((part) => part.type === "text")?.text || "";
      const fileParts = parts.filter((part): part is Extract<OpenCodePromptPart, { type: "file" }> => part.type === "file");
      await this.client.command(
        session.providerSessionId,
        session.cwd,
        input.messageId,
        skillNames[0]!,
        text,
        fileParts,
        model,
      );
    } else {
      if (skillNames.length) parts = appendOpenCodeSkillInstructions(parts, skillCatalog!, references);
      // Compatibility for OpenCode v1.18.21: prompt_async persists prompts
      // submitted during an active run and promotes them in its next loop step.
      await this.client.promptAsync(
        session.providerSessionId,
        session.cwd,
        input.messageId,
        parts,
        model,
        system,
      );
    }
    this.armedSuggestionSessions.add(session.providerSessionId);
    this.unsuggestableTurnBySession.delete(session.providerSessionId);
    this.scheduleReconcile(session.providerSessionId, session.cwd);
    return input.messageId;
  }

  private modelRef(selection: AiSessionModelSelection, effort?: AiSessionReasoningEffort) {
    const resolved = this.options.resolveModelSelection?.(selection);
    if (!resolved) return undefined;
    return { ...resolved, ...(effort ? { variant: effort } : {}) };
  }

  async interrupt(session: AiSessionStatus): Promise<AiSessionActionResult> {
    if (!session.providerSessionId || !session.cwd) throw aiSessionControlError("AI_SESSION_NOT_FOUND", "OpenCode session identity is missing.", 404);
    await this.client.abort(session.providerSessionId, session.cwd);
    this.armedSuggestionSessions.delete(session.providerSessionId);
    if (session.activeTurnId) this.unsuggestableTurnBySession.set(session.providerSessionId, session.activeTurnId);
    const updated = this.registry.applyRealtimeEvent(session.id, {
      kind: "turn-completed",
      activeTurnId: session.activeTurnId,
      providerTurnId: session.activeTurnId,
      status: "idle",
      phase: "unknown",
      source: "realtime",
    }, { persistence: "strict" }) || session;
    this.scheduleReconcile(session.providerSessionId, session.cwd);
    return { session: updated, provider: this.agent, action: "interrupt", turnId: session.activeTurnId, providerTurnId: session.activeTurnId };
  }

  async resolveApproval(session: AiSessionStatus, decision: AiSessionApprovalDecision): Promise<AiSessionActionResult> {
    if (decision === "skip") {
      throw aiSessionControlError("AI_SESSION_APPROVAL_UNSUPPORTED", "OpenCode has no equivalent for skipping a permission request.", 409);
    }
    if (!session.providerSessionId || !session.cwd) throw aiSessionControlError("AI_SESSION_NOT_FOUND", "OpenCode session identity is missing.", 404);
    await this.reconcile(session.providerSessionId, session.cwd, undefined, undefined, { persistence: "strict" });
    const permission = this.projectionBySession.get(session.providerSessionId)?.pendingPermission;
    if (!permission) throw aiSessionControlError("AI_SESSION_APPROVAL_NOT_FOUND", "No pending OpenCode permission request was found.", 404);
    await this.client.replyPermission(permission.id, session.cwd, decision === "allow" ? "once" : "reject");
    await this.reconcile(session.providerSessionId, session.cwd, undefined, undefined, { persistence: "strict" });
    const updated = this.registry.get(session.id) || session;
    return { session: updated, provider: this.agent, action: "approval", decision };
  }

  async timeline(session: AiSessionStatus) {
    if (!session.providerSessionId || !session.cwd) throw aiSessionControlError("AI_SESSION_NOT_FOUND", "OpenCode session identity is missing.", 404);
    const projection = this.projectionBySession.get(session.providerSessionId);
    const refreshedAt = this.projectionRefreshedAt.get(session.providerSessionId) || 0;
    if (!projection || Date.now() - refreshedAt > OPENCODE_TIMELINE_PROJECTION_MAX_AGE_MS) {
      await this.refreshProjection(session.providerSessionId, session.cwd);
    }
    return {
      sessionId: session.id,
      providerSessionId: session.providerSessionId,
      items: this.projectionBySession.get(session.providerSessionId)?.timeline || [],
      generatedAt: new Date().toISOString(),
    };
  }

  async turnTimeline(session: AiSessionStatus, turnId: string) {
    const timeline = await this.timeline(session);
    return { sessionId: session.id, turnId, items: timeline.items.filter((item) => item.turnId === turnId), generatedAt: timeline.generatedAt };
  }

  subscribeTimelineItems(listener: AiSessionProviderTimelineItemListener) {
    this.timelineListeners.add(listener);
    return () => this.timelineListeners.delete(listener);
  }

  timelineCapabilities() {
    return { sessionRead: true, turnRead: true, liveItems: true };
  }

  close() {
    this.closed = true;
    this.eventAbort?.abort();
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    for (const timer of this.reconcileTimers.values()) clearTimeout(timer);
    this.reconcileTimers.clear();
    this.projectionRefreshes.clear();
    this.projectionRefreshedAt.clear();
  }

  private async reconcile(
    providerSessionId: string,
    directory: string,
    supplied?: OpenCodeSession,
    creationSource?: "ai-session" | "app-session",
    applyOptions: AiSessionApplyOptions = {},
  ) {
    // A session task-handoff closed must stay closed until it is explicitly
    // resumed, so provider events and discovery cannot re-adopt it.
    if (!this.registry.getByProviderSessionId(this.agent, providerSessionId)
      && this.options.closedProviderSessionIds?.().has(providerSessionId)) {
      return;
    }
    const projection = await this.refreshProjection(providerSessionId, directory, supplied);
    const existing = this.registry.getByProviderSessionId(this.agent, providerSessionId);
    const session = this.registry.applyAdapterSnapshot({
      ...projection.snapshot,
      lineage: this.lineageBySession.get(providerSessionId) || projection.snapshot.lineage,
      creationSource: existing?.creationSource || creationSource || "ai-session",
      source: "adapter-snapshot",
    }, applyOptions);
    const userPrompt = projection.snapshot.turns?.find((turn) => turn.userPrompt?.trim())?.userPrompt;
    if (session && userPrompt && this.armedTitleSessions.has(providerSessionId)) {
      void this.maybeGenerateTitle(providerSessionId, directory, userPrompt).catch((error) => {
        this.options.onDiagnostic?.({
          code: "OPENCODE_SESSION_TITLE_GENERATION_FAILED",
          providerSessionId,
          error: errorText(error),
        });
      });
    }
    if (session) {
      if (session.status === "running" || session.status === "waiting") this.armedSuggestionSessions.add(providerSessionId);
      const latestTurn = session.turns?.at(-1);
      const suppressedTurnId = this.unsuggestableTurnBySession.get(providerSessionId);
      if (
        session.status === "idle"
        && session.queue.pendingCount === 0
        && latestTurn?.status === "completed"
        && latestTurn.completedAt
        && latestTurn.id !== suppressedTurnId
        && (this.armedSuggestionSessions.has(providerSessionId) || existing?.status === "running" || existing?.status === "waiting")
      ) {
        this.armedSuggestionSessions.delete(providerSessionId);
        this.options.onSuccessfulTurn?.(session.id, latestTurn.id);
      }
    }
    return session;
  }

  private refreshProjection(providerSessionId: string, directory: string, supplied?: OpenCodeSession) {
    const inFlight = this.projectionRefreshes.get(providerSessionId);
    if (inFlight) return inFlight;
    const refresh = this.loadProjection(providerSessionId, directory, supplied);
    this.projectionRefreshes.set(providerSessionId, refresh);
    const cleanup = () => {
      if (this.projectionRefreshes.get(providerSessionId) === refresh) this.projectionRefreshes.delete(providerSessionId);
    };
    void refresh.then(cleanup, cleanup);
    return refresh;
  }

  private async loadProjection(providerSessionId: string, directory: string, supplied?: OpenCodeSession) {
    const [session, statuses, messages, permissions] = await Promise.all([
      supplied || this.client.getSession(providerSessionId, directory),
      this.client.status(directory),
      this.client.messages(providerSessionId, directory),
      this.client.permissions(directory),
    ]);
    this.directoryBySession.set(providerSessionId, session.directory);
    const attachedSessionId = this.registry.getByProviderSessionId(this.agent, providerSessionId)?.id;
    const attachmentStore = attachedSessionId ? this.registry.conversationAttachmentStore() : undefined;
    const observedProjection = projectOpenCodeSession({
      session,
      status: statuses[providerSessionId],
      messages,
      permissions,
      projectModelSelection: this.options.projectModelSelection,
      resolveConversationAttachments: attachmentStore && attachedSessionId
        ? (messageId, projected) => {
            const stored = attachmentStore.attachmentsForMessage(attachedSessionId, messageId);
            return stored.length ? stored : projected;
          }
        : undefined,
    });
    const pending = this.pendingSettingsBySession.get(providerSessionId);
    let projection = observedProjection;
    if (pending) {
      const observed = observedProjection.snapshot.modelSelection;
      const observedEffort = observedProjection.snapshot.reasoningEffort;
      if (observed && sameAiSessionModelSelection(observed, pending.modelSelection)
        && observedEffort === pending.reasoningEffort) {
        this.pendingSettingsBySession.delete(providerSessionId);
      } else {
        projection = {
          ...observedProjection,
          snapshot: {
            ...observedProjection.snapshot,
            modelSelection: pending.modelSelection,
            ...(pending.reasoningEffort ? { reasoningEffort: pending.reasoningEffort } : {}),
          },
        };
      }
    }
    const previous = this.projectionBySession.get(providerSessionId);
    if (previous) reconcileOpenCodeReasoning(projection, previous);
    this.projectionBySession.set(providerSessionId, projection);
    this.projectionRefreshedAt.set(providerSessionId, Date.now());
    return projection;
  }

  private async resolveDirectory(providerSessionId: string) {
    const known = this.directoryBySession.get(providerSessionId) || this.registry.getByProviderSessionId(this.agent, providerSessionId)?.cwd;
    if (known) return known;
    let cursor: string | undefined;
    do {
      const page = await this.client.listGlobalSessions(cursor);
      const found = page.data.find((session) => session.id === providerSessionId);
      if (found) {
        this.directoryBySession.set(providerSessionId, found.directory);
        return found.directory;
      }
      cursor = page.nextCursor;
    } while (cursor);
    throw aiSessionControlError("AI_SESSION_NOT_FOUND", `OpenCode session ${providerSessionId} was not found.`, 404);
  }

  private startEventStream() {
    if (this.closed || this.eventAbort || this.reconnectTimer) return;
    const abort = new AbortController();
    this.eventAbort = abort;
    void this.client.subscribeGlobal((event) => this.onGlobalEvent(event), abort.signal).then(
      () => this.onEventStreamClosed(abort, undefined),
      (error) => this.onEventStreamClosed(abort, error),
    );
  }

  private onEventStreamClosed(abort: AbortController, error: unknown) {
    if (this.eventAbort !== abort) return;
    this.eventAbort = undefined;
    this.options.onEventSourceClose?.();
    if (this.closed || abort.signal.aborted) return;
    this.options.onDiagnostic?.({ code: "OPENCODE_EVENT_STREAM_CLOSED", error: errorText(error), attempt: this.reconnectAttempt + 1 });
    const base = this.options.reconnectBaseMs ?? 250;
    const max = this.options.reconnectMaxMs ?? 10_000;
    const delay = Math.min(max, base * 2 ** this.reconnectAttempt++);
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = undefined;
      this.startEventStream();
    }, delay);
    this.reconnectTimer.unref?.();
  }

  private async onGlobalEvent(event: OpenCodeGlobalEvent) {
    this.reconnectAttempt = 0;
    if (event.payload.type === "server.connected") {
      // The SSE stream has no replay cursor. A session created while this
      // connection was down would not be in directoryBySession, so reconnect
      // must perform discovery rather than only refreshing known sessions.
      await this.refresh({ registry: this.registry, appSessions: [] });
      return;
    }
    // OpenCode emits a `sync` envelope for every durable event. It is a
    // replication hint, not a reconnect signal; the matching provider event
    // follows on the same stream. Treating every sync as a reconnect queued a
    // full discovery behind the SSE reader, delaying later part events by the
    // duration of that scan.
    if (event.payload.type === "sync") return;
    const properties = event.payload.properties;
    const info = asRecord(properties.info);
    const part = asRecord(properties.part);
    const sessionID = stringValue(properties.sessionID)
      || stringValue(info.sessionID)
      || stringValue(part.sessionID)
      || (event.payload.type.startsWith("session.") ? stringValue(info.id) : "");
    if (!sessionID) return;
    if (event.payload.type === "session.deleted") {
      await this.discardSession(sessionID, "cleared");
      return;
    }
    if (event.payload.type === "session.updated" && sessionInfoArchived(properties)) {
      await this.discardSession(sessionID, "closed");
      return;
    }
    if (event.payload.type === "session.updated") {
      const title = stringValue(info.title);
      if (title && !isDefaultOpenCodeSessionTitle(title)) this.cancelTitleGeneration(sessionID);
    }
    const projectedSession = this.registry.getByProviderSessionId(this.agent, sessionID);
    const directory = event.directory || projectedSession?.cwd || this.directoryBySession.get(sessionID);
    if (!directory) return;
    const roots = (await this.options.workspaceRoots()).map((root) => path.resolve(root));
    if (!inSessionScope(directory, roots, projectedSession?.cwd)) return;
    this.directoryBySession.set(sessionID, directory);
    if (event.payload.type === "session.status" && projectedSession) {
      const parsed = OpenCodeSessionStatusEventPropertiesSchema.safeParse(properties);
      const status = parsed.success ? parsed.data.status : undefined;
      if (status?.type === "retry") {
        const turnId = projectedSession.activeTurnId;
        if (turnId) {
          this.retryWarningsBySession.set(sessionID, { turnId, message: status.message });
          this.publishTimelineItem(projectedSession.id, sessionID, openCodeRetryActivity(turnId, status.message));
          this.registry.applyRealtimeEvent(projectedSession.id, {
            kind: "lifecycle",
            activeTurnId: turnId,
            status: "running",
            phase: "thinking",
            source: "realtime",
          });
        }
      } else if (status?.type === "busy" || status?.type === "idle") {
        this.clearRetryWarning(projectedSession.id, sessionID);
      }
    }
    if (event.payload.type === "session.error" && projectedSession) {
      const parsed = OpenCodeSessionErrorEventPropertiesSchema.safeParse(properties);
      const error = parsed.success ? openCodeErrorText(parsed.data.error) : undefined;
      if (error) {
        const turnId = projectedSession.activeTurnId;
        this.armedSuggestionSessions.delete(sessionID);
        if (turnId) this.unsuggestableTurnBySession.set(sessionID, turnId);
        this.clearRetryWarning(projectedSession.id, sessionID);
        this.registry.applyRealtimeEvent(projectedSession.id, turnId ? {
          kind: "turn-completed",
          activeTurnId: turnId,
          providerTurnId: turnId,
          status: "failed",
          error,
          source: "realtime",
        } : {
          kind: "session-error",
          error,
          source: "realtime",
        });
      }
    }
    if (event.payload.type === "message.updated") {
      const messageID = stringValue(info.id);
      const role = stringValue(info.role);
      const projection = this.projectionBySession.get(sessionID);
      if (messageID && projection && role === "user") {
        projection.messageById.set(messageID, { turnId: messageID, role });
      } else if (messageID && projection && role === "assistant") {
        const parentID = stringValue(info.parentID);
        const parent = parentID ? projection.messageById.get(parentID) : undefined;
        if (parent) projection.messageById.set(messageID, { turnId: parent.turnId, role });
      }
    }
    if (event.payload.type === "message.part.delta") {
      const rawDelta = {
        partID: stringValue(properties.partID) || "",
        messageID: stringValue(properties.messageID) || "",
        field: stringValue(properties.field) || "",
        delta: stringValue(properties.delta) || "",
      };
      if (!this.publishPartDelta(sessionID, rawDelta) && rawDelta.partID && rawDelta.messageID && rawDelta.field === "text" && rawDelta.delta) {
        const message = this.projectionBySession.get(sessionID)?.messageById.get(rawDelta.messageID);
        if (message?.role === "assistant") {
          const pending = this.pendingPartDeltas.get(sessionID) || new Map();
          const previous = pending.get(rawDelta.partID);
          if (!previous || previous.messageID === rawDelta.messageID) {
            const size = previous?.size ?? 0;
            const remaining = Math.max(0, 1_000_000 - size);
            const chunk = remaining > 0 ? rawDelta.delta.slice(0, remaining) : "";
            const chunks = previous?.chunks ? [...previous.chunks] : [];
            if (chunk) chunks.push(chunk);
            pending.set(rawDelta.partID, {
              partID: rawDelta.partID,
              messageID: rawDelta.messageID,
              field: rawDelta.field,
              chunks,
              size: size + chunk.length,
            });
            while (pending.size > 500) pending.delete(pending.keys().next().value as string);
            this.pendingPartDeltas.set(sessionID, pending);
          }
        }
      }
    }
    if (event.payload.type === "message.part.updated") {
      const messageID = stringValue(part.messageID);
      const projection = this.projectionBySession.get(sessionID);
      const message = messageID ? projection?.messageById.get(messageID) : undefined;
      if (message?.role === "assistant" && projectedSession) {
        const partID = stringValue(part.id);
        const partType = stringValue(part.type);
        if (partID && partType) projection?.partById.set(partID, openCodePartIdentity(message, messageID, part));
        const pending = partID ? this.pendingPartDeltas.get(sessionID)?.get(partID) : undefined;
        if (pending) this.pendingPartDeltas.get(sessionID)?.delete(partID);
        // Assistant text has a separate streaming channel from its timeline
        // item. Replay buffered chunks before publishing the completed text so
        // the UI sees the same delta-before-snapshot order as the Codex
        // app-server. Reasoning deltas must still follow their timeline item so
        // the timeline store can merge them into the activity output.
        if (pending && partType === "text" && !stringValue(part.text)) {
          for (const chunk of pending.chunks) this.publishPartDelta(sessionID, { ...pending, delta: chunk });
        }
        const item = projectOpenCodePart(part as never, message.turnId);
        if (item) this.publishTimelineItem(projectedSession.id, sessionID, item);
        if (pending && partType !== "text" && !stringValue(part.text)) {
          for (const chunk of pending.chunks) this.publishPartDelta(sessionID, { ...pending, delta: chunk });
        }
      }
    }
    this.scheduleReconcile(sessionID, directory);
  }

  private scheduleReconcile(sessionID: string, directory: string) {
    if (this.reconcileTimers.has(sessionID)) return;
    const timer = setTimeout(() => {
      this.reconcileTimers.delete(sessionID);
      void this.reconcile(sessionID, directory).catch((error) => {
        this.options.onDiagnostic?.({ code: "OPENCODE_RECONCILE_FAILED", providerSessionId: sessionID, error: errorText(error) });
      });
    }, OPENCODE_RECONCILE_COALESCE_MS);
    timer.unref?.();
    this.reconcileTimers.set(sessionID, timer);
  }

  private publishTimelineItem(sessionId: string, providerSessionId: string, item: AiSessionTimelineItem) {
    for (const listener of this.timelineListeners) listener({ sessionId, providerSessionId, item });
  }

  private clearRetryWarning(sessionId: string, providerSessionId: string) {
    const warning = this.retryWarningsBySession.get(providerSessionId);
    if (!warning) return;
    this.retryWarningsBySession.delete(providerSessionId);
    this.publishTimelineItem(sessionId, providerSessionId, openCodeRetryActivity(warning.turnId, warning.message, "completed"));
  }

  private publishPartDelta(providerSessionId: string, event: { partID: string; messageID: string; field: string; delta: string }) {
    const projection = this.projectionBySession.get(providerSessionId);
    const session = this.registry.getByProviderSessionId(this.agent, providerSessionId);
    if (!projection || !session) return false;
    const delta = openCodePartDelta(event, projection.partById);
    if (!delta) return false;
    if (delta.kind === "ignored") return true;
    if (delta.kind === "replacement") {
      this.publishTimelineItem(session.id, providerSessionId, delta.item);
      return true;
    }
    if (delta.kind === "message") {
      this.options.onMessageDelta?.({ sessionId: session.id, providerSessionId, turnId: delta.turnId, itemId: delta.itemId, delta: delta.delta });
    } else {
      this.options.onTimelineItemDelta?.({ sessionId: session.id, providerSessionId, turnId: delta.turnId, itemId: delta.itemId, field: delta.field, delta: delta.delta });
    }
    return true;
  }

  private forget(providerSessionId: string) {
    this.directoryBySession.delete(providerSessionId);
    this.projectionBySession.delete(providerSessionId);
    this.projectionRefreshedAt.delete(providerSessionId);
    this.projectionRefreshes.delete(providerSessionId);
    this.lineageBySession.delete(providerSessionId);
    this.pendingSettingsBySession.delete(providerSessionId);
    if (this.instructionBySession.delete(providerSessionId)) this.persistInstructionSnapshots();
    this.pendingPartDeltas.delete(providerSessionId);
    this.retryWarningsBySession.delete(providerSessionId);
    this.armedTitleSessions.delete(providerSessionId);
    this.attemptedTitleSessions.delete(providerSessionId);
    this.titleGenerationBySession.set(providerSessionId, (this.titleGenerationBySession.get(providerSessionId) || 0) + 1);
    const timer = this.reconcileTimers.get(providerSessionId);
    if (timer) clearTimeout(timer);
    this.reconcileTimers.delete(providerSessionId);
  }

  private restoreInstructionSnapshots() {
    const filePath = this.options.instructionSnapshotPath;
    if (!filePath || !fs.existsSync(filePath)) return;
    try {
      const raw = JSON.parse(fs.readFileSync(filePath, "utf8")) as { version?: unknown; sessions?: unknown };
      if (raw.version !== 1 || !raw.sessions || typeof raw.sessions !== "object" || Array.isArray(raw.sessions)) {
        throw new Error("Unsupported OpenCode Story instruction snapshot.");
      }
      for (const [providerSessionId, instruction] of Object.entries(raw.sessions)) {
        if (providerSessionId.trim() && typeof instruction === "string" && instruction) {
          this.instructionBySession.set(providerSessionId, instruction);
        }
      }
    } catch (error) {
      this.options.onDiagnostic?.({ code: "OPENCODE_INSTRUCTION_SNAPSHOT_INVALID", error: errorText(error) });
    }
  }

  private persistInstructionSnapshots() {
    const filePath = this.options.instructionSnapshotPath;
    if (!filePath) return;
    try {
      fs.mkdirSync(path.dirname(filePath), { recursive: true });
      const temporaryPath = `${filePath}.${process.pid}.tmp`;
      fs.writeFileSync(temporaryPath, JSON.stringify({
        version: 1,
        sessions: Object.fromEntries(this.instructionBySession),
      }, null, 2));
      fs.renameSync(temporaryPath, filePath);
    } catch (error) {
      this.options.onDiagnostic?.({ code: "OPENCODE_INSTRUCTION_SNAPSHOT_WRITE_FAILED", error: errorText(error) });
    }
  }

  private async discardSession(providerSessionId: string, disposition?: "closed" | "cleared") {
    const projected = this.registry.getByProviderSessionId(this.agent, providerSessionId);
    if (projected) this.registry.discard(projected.id);
    this.forget(providerSessionId);
    if (projected && disposition) await this.options.onProviderLifecycleTransition?.({ session: projected, disposition });
  }

  private async reconcileMissingSessions(activeSessionIds: Set<string>, roots: string[]) {
    for (const session of this.registry.all()) {
      if (session.agent !== this.agent || !session.providerSessionId || !session.cwd) continue;
      if (activeSessionIds.has(session.providerSessionId)) continue;
      try {
        const providerSession = await this.client.getSession(session.providerSessionId, session.cwd);
        if (providerSession.time.archived || !inSessionScope(providerSession.directory, roots, session.cwd)) {
          await this.discardSession(session.providerSessionId, "closed");
          continue;
        }
        await this.reconcile(providerSession.id, providerSession.directory, providerSession, session.creationSource);
      } catch (error) {
        if (isNotFound(error)) {
          await this.discardSession(session.providerSessionId, "cleared");
          continue;
        }
        this.options.onDiagnostic?.({ code: "OPENCODE_SESSION_CONVERGENCE_FAILED", providerSessionId: session.providerSessionId, error: errorText(error) });
      }
    }
  }

  private armTitleGeneration(providerSessionId: string) {
    if (this.attemptedTitleSessions.has(providerSessionId)) return;
    this.armedTitleSessions.add(providerSessionId);
    if (!this.titleGenerationBySession.has(providerSessionId)) this.titleGenerationBySession.set(providerSessionId, 0);
  }

  private cancelTitleGeneration(providerSessionId: string) {
    this.armedTitleSessions.delete(providerSessionId);
    this.attemptedTitleSessions.add(providerSessionId);
    this.titleGenerationBySession.set(providerSessionId, (this.titleGenerationBySession.get(providerSessionId) || 0) + 1);
  }

  private async maybeGenerateTitle(providerSessionId: string, directory: string, userPrompt: string) {
    if (!this.armedTitleSessions.delete(providerSessionId) || this.attemptedTitleSessions.has(providerSessionId)) return;
    this.attemptedTitleSessions.add(providerSessionId);
    const generation = this.titleGenerationBySession.get(providerSessionId) || 0;
    const session = this.registry.getByProviderSessionId(this.agent, providerSessionId);
    if (!session?.modelSelection) {
      this.options.onDiagnostic?.({ code: "OPENCODE_SESSION_TITLE_MODEL_UNRESOLVED", providerSessionId });
      return;
    }
    if (!this.options.generateTitle) {
      this.options.onDiagnostic?.({ code: "OPENCODE_SESSION_TITLE_GENERATION_UNSUPPORTED", providerSessionId });
      return;
    }
    const providerSession = await this.client.getSession(providerSessionId, directory);
    if (providerSession.parentID || !isDefaultOpenCodeSessionTitle(providerSession.title)) return;

    const response = await this.options.generateTitle({
      prompt: aiSessionTitlePrompt(userPrompt),
      outputSchema: AI_SESSION_TITLE_OUTPUT_SCHEMA,
      modelSelection: session.modelSelection,
      ...(session.reasoningEffort ? { reasoningEffort: session.reasoningEffort } : {}),
    });
    const title = response ? parseAiSessionTitle(response) : undefined;
    if (!title) throw new Error("OpenCode title model returned an invalid structured title.");
    if (!this.isTitleGenerationCurrent(providerSessionId, generation)) return;

    const latest = await this.client.getSession(providerSessionId, directory);
    if (!this.isTitleGenerationCurrent(providerSessionId, generation) || !isDefaultOpenCodeSessionTitle(latest.title)) return;
    await this.client.renameSession(providerSessionId, directory, title);
    await this.reconcile(providerSessionId, directory);
  }

  private isTitleGenerationCurrent(providerSessionId: string, generation: number) {
    return !this.closed
      && this.titleGenerationBySession.get(providerSessionId) === generation
      && Boolean(this.registry.getByProviderSessionId(this.agent, providerSessionId));
  }
}

// OpenCode forwards file parts to the provider unchanged, and provider adapters
// only accept image, audio, PDF, and text media types. Anything else, such as
// browser uploads typed application/octet-stream, must be delivered as a
// workspace path reference instead of a binary part. This mirrors the Codex
// runtime, which only inlines images and appends every other attachment path.
const OPEN_CODE_FILE_PART_MIME = /^(?:audio|image|text)\//;

function supportsOpenCodeFilePart(mime: string) {
  return OPEN_CODE_FILE_PART_MIME.test(mime) || mime === "application/pdf";
}

function normalizeOpenCodeSkillCandidates(values: unknown[]) {
  const byName = new Map<string, AiSessionMentionCandidate>();
  for (const value of values) {
    const parsed = OpenCodeSkillSchema.safeParse(value);
    if (!parsed.success) continue;
    const skill = parsed.data;
    if (!path.isAbsolute(skill.location) || !isSkillInvocationName(skill.name) || byName.has(skill.name)) continue;
    const description = skill.description?.trim();
    byName.set(skill.name, {
      kind: "skill",
      name: skill.name,
      ...(description ? { description: truncateMentionDescription(description) } : {}),
      path: skill.location,
    });
  }
  return [...byName.values()].sort((left, right) => left.name.localeCompare(right.name));
}

function truncateMentionDescription(description: string) {
  if (description.length <= AI_SESSION_MENTION_DESCRIPTION_MAX_LENGTH) return description;
  return description.slice(0, AI_SESSION_MENTION_DESCRIPTION_MAX_LENGTH)
    .replace(/[\uD800-\uDBFF]$/u, "")
    .trimEnd();
}

function appendOpenCodeSkillInstructions(
  parts: OpenCodePromptPart[],
  catalog: AiSessionMentionCatalog,
  references: readonly AiSessionResolvedReference[],
): OpenCodePromptPart[] {
  const candidates = new Map(catalog.candidates
    .filter((candidate) => candidate.kind === "skill")
    .map((candidate) => [structuredReferenceKey(candidate), candidate]));
  const instructions = references
    .filter((reference) => reference.kind === "skill")
    .flatMap((reference) => {
      const candidate = candidates.get(structuredReferenceKey(reference));
      if (!candidate) return [];
      try {
        const content = fs.readFileSync(candidate.path, "utf8").trim();
        if (!content) return [];
        return [
          `<skill_content name="${candidate.name}">`,
          content,
          "",
          `Base directory for this skill: ${path.dirname(candidate.path)}`,
          "Relative paths in this skill are relative to this base directory.",
          "</skill_content>",
        ].join("\n");
      } catch {
        return [];
      }
    });
  if (!instructions.length) return parts;
  const skillText = instructions.join("\n\n");
  const textIndex = parts.findIndex((part) => part.type === "text");
  if (textIndex < 0) return [{ type: "text", text: skillText }, ...parts];
  return parts.map((part, index) => index === textIndex && part.type === "text"
    ? { ...part, text: `${skillText}\n\n${part.text}` }
    : part);
}

async function promptParts(cwd: string, input: AiSessionSendInput, references: AiSessionResolvedReference[]): Promise<OpenCodePromptPart[]> {
  const parts: OpenCodePromptPart[] = [];
  const pathReferences: ReturnType<typeof materializeAiSessionAttachments> = [];
  for (const attachment of input.attachments || []) {
    if (!supportsOpenCodeFilePart(attachment.mime)) {
      pathReferences.push(materializeAiSessionAttachments([attachment], cwd)[0]);
      continue;
    }
    if (attachment.source.type === "inline") {
      parts.push({ type: "file", mime: attachment.mime, filename: attachment.name, url: `data:${attachment.mime};base64,${attachment.source.data}` });
      continue;
    }
    if (isRetainedAiSessionAttachment(attachment)) {
      const retained = materializeAiSessionAttachments([attachment], cwd)[0];
      parts.push({ type: "file", mime: retained.mime, filename: retained.name, url: pathToFileURL(retained.path).href });
      continue;
    }
    if (!path.isAbsolute(attachment.source.path)) {
      throw aiSessionControlError("AI_SESSION_ATTACHMENT_PATH_INVALID", "OpenCode runtime-path attachments must be absolute.", 400);
    }
    const relative = path.relative(cwd, attachment.source.path);
    if (relative.startsWith("..") || path.isAbsolute(relative)) {
      throw aiSessionControlError("AI_SESSION_ATTACHMENT_PATH_INVALID", "OpenCode runtime-path attachments must remain inside the session workspace.", 400);
    }
    parts.push({ type: "file", mime: attachment.mime, filename: attachment.name, url: pathToFileURL(attachment.source.path).href });
  }
  const referencedMessage = appendAiSessionReferencePaths(input.providerMessage ?? input.message, references);
  const text = pathReferences.length ? appendAttachmentPaths(referencedMessage, pathReferences) : referencedMessage;
  return text.trim() ? [{ type: "text", text }, ...parts] : parts;
}

function nextUserMessageId(messages: OpenCodeMessage[], throughUserMessageId: string) {
  const ordered = [...messages].sort((left, right) => left.info.time.created - right.info.time.created);
  const index = ordered.findIndex((message) => message.info.id === throughUserMessageId && message.info.role === "user");
  if (index < 0) throw aiSessionControlError("AI_SESSION_FORK_TURN_NOT_FOUND", "OpenCode Fork boundary was not found.", 404);
  return ordered.slice(index + 1).find((message) => message.info.role === "user")?.info.id;
}

function inSessionScope(directory: string, roots: string[], trackedCwd?: string) {
  const resolved = path.resolve(directory);
  if (trackedCwd && path.isAbsolute(directory) && path.resolve(trackedCwd) === resolved) return true;
  return roots.some((root) => {
    const relative = path.relative(root, resolved);
    return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
  });
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function sessionInfoArchived(properties: Record<string, unknown>) {
  return typeof asRecord(asRecord(properties.info).time).archived === "number";
}

function stringValue(value: unknown) {
  return typeof value === "string" && value ? value : undefined;
}

function isDefaultOpenCodeSessionTitle(title: string) {
  return /^New session - \d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(title);
}

function isNotFound(error: unknown) {
  return typeof error === "object" && error !== null && "statusCode" in error
    && (error as { statusCode?: unknown }).statusCode === 404;
}

function errorText(error: unknown) {
  return error instanceof Error ? error.message : String(error || "OpenCode stream ended.");
}

export { OpenCodeClient } from "./opencode/client";
export * from "./opencode/wire";
export * from "./opencode/projector";

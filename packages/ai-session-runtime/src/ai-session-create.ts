import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type {
  AiAgentKind,
  AiSessionCreateResult,
  AiSessionMessageAttachment,
  AiSessionPermissionMode,
  AiSessionModelSelection,
  AiSessionReasoningEffort,
  AiSessionReference,
} from "@task-handoff/protocol/ai-sessions";
import type { Story } from "@task-handoff/protocol/stories";
import type { AiSessionAgentToolName } from "@task-handoff/protocol/ai-session-agent-tools";
import { AiSessionCreateResultSchema, isAiSessionModelSelectionAllowedForAgent } from "@task-handoff/protocol/ai-sessions";
import { normalizeAiSessionReasoningEffortCapabilities } from "@task-handoff/protocol/ai-session-provider-capabilities";
import { aiSessionControlError, type AiSessionController } from "./ai-session-control";
import type { AiSessionRegistry } from "./ai-session-registry";
import { isAiSessionStorageFailure } from "./ai-session/file-store";

export type AiSessionCreateCoordinatorInput = {
  agent: AiAgentKind;
  cwd: string;
  /** Provider-native instructions kept separate from the visible first user message. */
  appendedPrompt?: string;
  /** Internal runtime roots for managed member sessions; never accepted from public wire input. */
  runtimeWorkspaceRoots?: string[];
  cwdFolderId?: string;
  message: string;
  attachments?: AiSessionMessageAttachment[];
  draftAttachmentIds?: string[];
  draftScopeType?: "session" | "create-request";
  draftScopeId?: string;
  references?: AiSessionReference[];
  mentions?: import("@task-handoff/protocol/ai-sessions").AiSessionMentionSpan[];
  permissionMode?: AiSessionPermissionMode;
  clientRequestId: string;
  idempotencyFingerprint?: string;
  modelSelection?: AiSessionModelSelection;
  reasoningEffort?: AiSessionReasoningEffort;
  storyId?: Story["id"];
  /** Internal exact tool set. When present it supersedes Story policy resolution. */
  agentTools?: AiSessionAgentToolName[];
  /** Internal Control Plane provenance; never accepted from public wire input. */
  senderControlPlaneId?: string;
};

export type AiSessionCreateTiming = {
  clientRequestId: string;
  agent: string;
  stage: string;
  durationMs: number;
  outcome: "completed" | "failed";
  /**
   * Failure identity for the stage. Only present when the stage failed, so a
   * "provider-create failed" timing line explains itself instead of forcing a
   * second investigation into the app-server logs.
   */
  errorCode?: string;
  errorMessage?: string;
  errorStatusCode?: number;
};

export type AiSessionCreateCoordinatorOptions = {
  registry: AiSessionRegistry;
  controller: AiSessionController;
  ensureProvider?: (agent: string) => void | Promise<void>;
  getProviderCapability?: (agent: string) => unknown;
  resolveModelSelection?: (agent: AiAgentKind, requested?: AiSessionModelSelection) => AiSessionModelSelection | undefined;
  materializationTimeoutMs?: number;
  operationStorePath?: string;
  onDiagnostic?: (diagnostic: Record<string, unknown>) => void;
  onTiming?: (timing: AiSessionCreateTiming) => void;
  resolveStoryAgentTools?: (storyId: Story["id"] | undefined, agent: AiAgentKind) => Promise<AiSessionAgentToolName[]>;
};

export class AiSessionCreateCoordinator {
  private readonly pending = new Map<string, { fingerprint: string; promise: Promise<AiSessionCreateResult> }>();
  private readonly completed = new Map<string, { fingerprint?: string; result: AiSessionCreateResult }>();

  constructor(private readonly options: AiSessionCreateCoordinatorOptions) {
    this.restoreCompleted();
  }

  create(input: AiSessionCreateCoordinatorInput): Promise<AiSessionCreateResult> {
    const fingerprint = input.idempotencyFingerprint || aiSessionCreateRequestFingerprint(createFingerprintInput(input));
    const completed = this.completed.get(input.clientRequestId);
    if (completed) {
      assertAiSessionCreateRequestFingerprint(completed.fingerprint, fingerprint);
      return Promise.resolve({ ...completed.result, disposition: "already-created" });
    }
    const active = this.pending.get(input.clientRequestId);
    if (active) {
      assertAiSessionCreateRequestFingerprint(active.fingerprint, fingerprint);
      return active.promise;
    }
    const promise = this.measure(input, "total", () => this.perform(input)).finally(() => {
      if (this.pending.get(input.clientRequestId)?.promise === promise) this.pending.delete(input.clientRequestId);
    });
    this.pending.set(input.clientRequestId, { fingerprint, promise });
    return promise;
  }

  completedResult(clientRequestId: string, fingerprint: string) {
    const completed = this.completed.get(clientRequestId);
    if (!completed) return undefined;
    assertAiSessionCreateRequestFingerprint(completed.fingerprint, fingerprint);
    return { ...completed.result, disposition: "already-created" as const };
  }

  private async perform(input: AiSessionCreateCoordinatorInput): Promise<AiSessionCreateResult> {
    if (input.modelSelection && !isAiSessionModelSelectionAllowedForAgent(input.modelSelection, input.agent)) {
      throw aiSessionControlError("AI_SESSION_MODEL_SELECTION_UNSUPPORTED", `${input.agent} does not support the selected built-in model provider.`, 409);
    }
    await this.measure(input, "ensure-provider", () => this.options.ensureProvider?.(input.agent));
    if (input.reasoningEffort && this.options.getProviderCapability
      && !normalizeAiSessionReasoningEffortCapabilities(this.options.getProviderCapability(input.agent)).selectAtCreate) {
      throw aiSessionControlError("AI_SESSION_REASONING_EFFORT_UNSUPPORTED", `${input.agent} does not support selecting reasoning effort at creation.`, 409);
    }
    const provider = this.options.controller.provider(input.agent);
    if (!provider.createSession) {
      throw aiSessionControlError("AI_SESSION_CREATE_UNSUPPORTED", `${input.agent} does not support direct AI session creation.`, 400);
    }
    const modelSelection = this.options.resolveModelSelection?.(input.agent, input.modelSelection) || input.modelSelection;
    if (modelSelection && !isAiSessionModelSelectionAllowedForAgent(modelSelection, input.agent)) {
      throw aiSessionControlError("AI_SESSION_MODEL_SELECTION_UNSUPPORTED", `${input.agent} does not support the selected built-in model provider.`, 409);
    }
    const storyAgentTools = await this.measure(input, "story-agent-tools", async () => (
      input.agentTools !== undefined
        ? input.agentTools
        : this.options.resolveStoryAgentTools
          ? await this.options.resolveStoryAgentTools(input.storyId, input.agent)
          : undefined
    ));
    const created = await this.measure(input, "provider-create", () => provider.createSession!({
      cwd: input.cwd,
      appendedPrompt: input.appendedPrompt,
      runtimeWorkspaceRoots: input.runtimeWorkspaceRoots,
      permissionMode: input.permissionMode,
      modelSelection,
      reasoningEffort: input.reasoningEffort,
      ...(storyAgentTools !== undefined ? { storyAgentTools } : {}),
    }));
    const providerSessionId = created.providerSessionId.trim();
    if (!providerSessionId || created.creationSource !== "ai-session") {
      throw aiSessionControlError("AI_SESSION_CREATE_INVALID_RESPONSE", "Provider returned an invalid Direct AI session identity.", 502);
    }
    let session = this.options.registry.getByProviderSessionId(input.agent, providerSessionId);
    try {
      if (!session) {
        session = this.options.registry.applyAdapterSnapshot({
          source: "control",
          agent: input.agent,
          creationSource: "ai-session",
          appId: input.agent === "codex" ? "codex-app-server" : input.agent,
          providerSessionId,
          modelSelection: created.modelSelection || modelSelection,
          reasoningEffort: created.reasoningEffort || input.reasoningEffort,
          storyId: input.storyId,
          cwd: created.cwd || input.cwd,
          cwdFolderId: input.cwdFolderId,
          status: "idle",
          phase: "unknown",
        }, { persistence: "strict" });
      }
      if (!session || session.creationSource !== "ai-session") {
        throw aiSessionControlError("AI_SESSION_MATERIALIZATION_FAILED", "Direct AI session could not be projected.", 502);
      }
      if (input.cwdFolderId && session.cwdFolderId !== input.cwdFolderId) {
        session = this.options.registry.patch(session.id, { cwdFolderId: input.cwdFolderId });
      }
      if (input.storyId && session.storyId !== input.storyId) {
        session = this.options.registry.patch(session.id, { storyId: input.storyId });
      }
      const actualModelSelection = created.modelSelection || modelSelection;
      if (actualModelSelection && session.modelSelection !== actualModelSelection) {
        session = this.options.registry.patch(session.id, { modelSelection: actualModelSelection });
      }
      const actualReasoningEffort = created.reasoningEffort || input.reasoningEffort;
      if (actualReasoningEffort && session.reasoningEffort !== actualReasoningEffort) {
        session = this.options.registry.patch(session.id, { reasoningEffort: actualReasoningEffort });
      }
    } catch (error: unknown) {
      await this.compensate(provider, providerSessionId, session?.id, "registry-projection-failed", error);
      if (isAiSessionStorageFailure(error)) throw error;
      if (error instanceof Error && (error as { code?: string }).code === "AI_SESSION_MATERIALIZATION_FAILED") throw error;
      throw aiSessionControlError(
        "AI_SESSION_MATERIALIZATION_FAILED",
        error instanceof Error ? error.message : "Direct AI session could not be projected.",
        502,
      );
    }
    try {
      await this.measure(input, "first-turn", () => withTimeout(
        this.options.controller.startMessage(session.id, {
          message: input.message,
          attachments: input.attachments || [],
          draftAttachmentIds: input.draftAttachmentIds,
          draftScopeType: input.draftScopeType,
          draftScopeId: input.draftScopeId,
          references: input.references || [],
          mentions: input.mentions,
          permissionMode: input.permissionMode,
          senderControlPlaneId: input.senderControlPlaneId,
        }),
        this.options.materializationTimeoutMs ?? 15_000,
      ));
    } catch (error: unknown) {
      const original = error;
      await this.compensate(provider, providerSessionId, session.id, "first-turn-failed", original);
      if (isAiSessionStorageFailure(original)) throw original;
      throw aiSessionControlError(
        "AI_SESSION_MATERIALIZATION_FAILED",
        original instanceof Error ? original.message : "The first provider turn could not be materialized.",
        502,
      );
    }
    const result = AiSessionCreateResultSchema.parse({
      disposition: "created",
      aiSessionId: session.id,
      providerSessionId,
      creationSource: "ai-session",
    });
    const fingerprint = input.idempotencyFingerprint || aiSessionCreateRequestFingerprint(createFingerprintInput(input));
    this.completed.set(input.clientRequestId, { fingerprint, result });
    await this.measure(input, "persist-operation", () => this.persistCompleted());
    return result;
  }

  private async measure<T>(input: AiSessionCreateCoordinatorInput, stage: string, operation: () => T | Promise<T>): Promise<T> {
    const startedAt = performance.now();
    let outcome: "completed" | "failed" = "failed";
    let failure: unknown;
    try {
      const result = await operation();
      outcome = "completed";
      return result;
    } catch (error) {
      failure = error;
      throw error;
    } finally {
      try {
        this.options.onTiming?.({
          clientRequestId: input.clientRequestId,
          agent: input.agent,
          stage,
          durationMs: performance.now() - startedAt,
          outcome,
          ...(outcome === "failed" ? aiSessionCreateFailureTiming(failure) : {}),
        });
      } catch {}
    }
  }

  private restoreCompleted() {
    const storePath = this.options.operationStorePath;
    if (!storePath || !fs.existsSync(storePath)) return;
    try {
      const parsed = JSON.parse(fs.readFileSync(storePath, "utf8"));
      const records = parsed && typeof parsed === "object" && !Array.isArray(parsed) && Array.isArray(parsed.completed)
        ? parsed.completed
        : [];
      for (const record of records) {
        if (!record || typeof record !== "object" || Array.isArray(record) || typeof record.clientRequestId !== "string") continue;
        const result = AiSessionCreateResultSchema.safeParse(record.result);
        if (result.success) this.completed.set(record.clientRequestId, {
          fingerprint: typeof record.fingerprint === "string" && /^[a-f0-9]{64}$/.test(record.fingerprint) ? record.fingerprint : undefined,
          result: result.data,
        });
      }
    } catch (error: unknown) {
      this.options.onDiagnostic?.({
        code: "AI_SESSION_CREATE_STORE_INVALID",
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  private persistCompleted() {
    const storePath = this.options.operationStorePath;
    if (!storePath) return;
    try {
      fs.mkdirSync(path.dirname(storePath), { recursive: true });
      const temporaryPath = `${storePath}.${process.pid}.tmp`;
      const completed = [...this.completed.entries()].map(([clientRequestId, record]) => ({ clientRequestId, ...record }));
      fs.writeFileSync(temporaryPath, JSON.stringify({ version: 2, completed }, null, 2));
      fs.renameSync(temporaryPath, storePath);
    } catch (error: unknown) {
      this.options.onDiagnostic?.({
        code: "AI_SESSION_CREATE_STORE_WRITE_FAILED",
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  private async compensate(
    provider: ReturnType<AiSessionController["provider"]>,
    providerSessionId: string,
    aiSessionId: string | undefined,
    reason: string,
    error?: unknown,
  ) {
    const failures: string[] = [];
    if (aiSessionId) {
      try {
        this.options.registry.discard(aiSessionId);
      } catch (cleanupError: unknown) {
        failures.push(cleanupError instanceof Error ? cleanupError.message : String(cleanupError));
      }
    }
    try {
      if (provider.deleteSession) await provider.deleteSession(providerSessionId);
      else await provider.archiveSession?.(providerSessionId);
    } catch (cleanupError: unknown) {
      failures.push(cleanupError instanceof Error ? cleanupError.message : String(cleanupError));
    }
    try {
      await provider.unsubscribeSession?.(providerSessionId);
    } catch (cleanupError: unknown) {
      failures.push(cleanupError instanceof Error ? cleanupError.message : String(cleanupError));
    }
    try {
      this.options.onDiagnostic?.({
        code: "AI_SESSION_CREATE_COMPENSATED",
        reason,
        aiSessionId,
        providerSessionId,
        error: error instanceof Error ? error.message : error === undefined ? undefined : String(error),
        cleanupFailures: failures,
      });
    } catch {
      // Compensation diagnostics are best-effort and must not mask the original failure.
    }
  }
}

export function aiSessionCreateRequestFingerprint(value: unknown) {
  return crypto.createHash("sha256").update(canonicalJson(value)).digest("hex");
}

export function assertAiSessionCreateRequestFingerprint(expected: string | undefined, actual: string) {
  // Compatibility for v0.0.21: restored operation records did not persist fingerprints.
  if (!expected || expected === actual) return;
  throw aiSessionControlError("AI_SESSION_CREATE_REQUEST_CONFLICT", "The client request ID was already used with different session creation input.", 409);
}

function createFingerprintInput(input: AiSessionCreateCoordinatorInput) {
  const {
    clientRequestId: _clientRequestId,
    idempotencyFingerprint: _idempotencyFingerprint,
    senderControlPlaneId: _senderControlPlaneId,
    ...value
  } = input;
  return value;
}

function aiSessionCreateFailureTiming(error: unknown) {
  if (!error || typeof error !== "object") return {};
  const record = error as { code?: unknown; statusCode?: unknown };
  const message = error instanceof Error ? error.message : undefined;
  return {
    ...(typeof record.code === "string" && record.code ? { errorCode: record.code } : {}),
    ...(message ? { errorMessage: message } : {}),
    ...(typeof record.statusCode === "number" ? { errorStatusCode: record.statusCode } : {}),
  };
}

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record).sort().filter((key) => record[key] !== undefined).map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    promise,
    new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => reject(new Error(`Provider materialization timed out after ${timeoutMs}ms.`)), timeoutMs);
    }),
  ]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

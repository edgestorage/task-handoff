import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { AiSessionCreateCoordinator, AiSessionRegistry } from "@task-handoff/ai-session-runtime";
import type { AiSessionStatus, AiSessionTimelineItem, AiSessionTurn } from "@task-handoff/protocol/ai-sessions";
import {
  TH_MINI_APP_CAPABILITIES,
  ThMiniAppBackendStatusSchema,
  ThMiniAppProtocolError,
  compileThMiniAppJsonSchema,
  thMiniAppAgentToolDirectory,
  thMiniAppEffectiveHostPermissions,
  type ThMiniAppCapability,
} from "@task-handoff/th-mini-app-protocol";
import type { ThMiniAppAiProvider, ThMiniAppHttpProvider, ThMiniAppRuntime, ThMiniAppRuntimeCapabilityOptions } from "@task-handoff/th-mini-app-runtime";
import { ThMiniAppDebugTraceCollector, loadThMiniAppBackendPackage, type ThMiniAppLoadedBackendPackage } from "@task-handoff/th-mini-app-runtime";
import {
  TH_MINI_APP_BRIDGE_SESSION_TTL_MS,
  ThMiniAppBridgeBindingSchema,
  ThMiniAppBridgeCancelInputSchema,
  ThMiniAppBridgeCancelResultSchema,
  ThMiniAppBridgeCatalogResultSchema,
  parseThMiniAppBridgeDebugInvokeResult,
  ThMiniAppBridgeInvokeInputSchema,
  ThMiniAppBridgeInvokeResultSchema,
  ThMiniAppBridgeSessionCreateInputSchema,
  ThMiniAppBridgeSessionSchema,
  type ThMiniAppBridgeBinding,
  type ThMiniAppBridgeCancelInput,
  type ThMiniAppBridgeCancelResult,
  type ThMiniAppBridgeCatalogResult,
  type ThMiniAppBridgeDebugInvokeResult,
  type ThMiniAppBridgeErrorCode,
  type ThMiniAppBridgeInvokeInput,
  type ThMiniAppBridgeInvokeResult,
  type ThMiniAppBridgeSession,
  type ThMiniAppBridgeSessionCreateInput,
} from "@task-handoff/protocol/th-mini-app-internal";
import { z } from "zod";
import { instanceFileAccessBoundaryRoot } from "../web/runtime-path-policy.ts";
import type { ThMiniAppPackageStore } from "./package-store";
import type { ThMiniAppStorageProvider } from "@task-handoff/th-mini-app-runtime";
import {
  ThMiniAppInstanceAgentCancelInputSchema,
  ThMiniAppInstanceAgentCancelResultSchema,
  ThMiniAppInstanceAgentInvokeInputSchema,
  ThMiniAppInstanceAgentInvokeResultSchema,
  publicThMiniAppToolError,
  thMiniAppToolErrorResult,
  thMiniAppToolSuccessResult,
  type ThMiniAppInstanceAgentCancelInput,
  type ThMiniAppInstanceAgentCancelResult,
  type ThMiniAppInstanceAgentInvokeInput,
  type ThMiniAppInstanceAgentInvokeResult,
  type ThMiniAppToolErrorCode,
} from "@task-handoff/protocol/th-mini-app-widget";

export function thMiniAppAgentToolErrorCode(code: string): ThMiniAppToolErrorCode {
  if (code === "timeout") return "AGENT_TOOL_TIMEOUT";
  if (code === "cancelled") return "AGENT_TOOL_CANCELLED";
  if (code === "input_invalid") return "AGENT_TOOL_INPUT_INVALID";
  if (code === "output_invalid" || code === "limit_exceeded") return "AGENT_TOOL_OUTPUT_INVALID";
  if (code === "capability_denied") return "AGENT_TOOL_APPROVAL_DENIED";
  if (code === "capability_unavailable") return "AGENT_TOOL_UNAVAILABLE";
  if (code === "method_not_found") return "AGENT_TOOL_NOT_FOUND";
  return "AGENT_TOOL_EXECUTION_FAILED";
}

type ThMiniAppBridgeErrorOptions = {
  statusCode?: number;
  path?: string;
};

export class ThMiniAppBridgeError extends Error {
  readonly code: ThMiniAppBridgeErrorCode;
  readonly statusCode: number;
  readonly path?: string;

  constructor(code: ThMiniAppBridgeErrorCode, message: string, options: ThMiniAppBridgeErrorOptions = {}) {
    super(message);
    this.name = "ThMiniAppBridgeError";
    this.code = code;
    this.statusCode = options.statusCode ?? defaultBridgeStatus(code);
    if (options.path !== undefined) this.path = options.path;
  }
}

export type ThMiniAppBridgeControllerOptions = {
  instanceId: string;
  store: ThMiniAppPackageStore;
  runtime: ThMiniAppRuntime;
  providerId?: string;
  workspaceRoot?: string;
  dataRoot: string;
  storage?: ThMiniAppStorageProvider;
  http?: ThMiniAppHttpProvider;
  aiSessions?: Pick<AiSessionRegistry, "get" | "list">;
  aiSessionCreate?: Pick<AiSessionCreateCoordinator, "create">;
  aiSessionTimeline?: { turnTimeline(sessionId: string, turnId: string): Promise<{ items: AiSessionTimelineItem[] }> };
  now?: () => Date;
  ttlMs?: number;
};

type ThMiniAppBridgeScope = {
  binding: ThMiniAppBridgeBinding;
  workspaceRoot?: string;
  appDataRoot: string;
  storyId?: string;
};

type StoredBridgeSession = ThMiniAppBridgeScope & {
  session: ThMiniAppBridgeSession;
  backend?: ThMiniAppLoadedBackendPackage;
};

function defaultBridgeStatus(code: ThMiniAppBridgeErrorCode) {
  if (code === "bridge_session_not_found") return 404;
  if (code === "bridge_session_expired" || code === "bridge_capability_denied" || code === "bridge_feature_disabled") return 403;
  if (code === "bridge_revision_mismatch" || code === "bridge_session_conflict" || code === "bridge_package_mismatch" || code === "bridge_execution_failed") return 409;
  return 400;
}

function bridgeError(code: ThMiniAppBridgeErrorCode, message: string, options: ThMiniAppBridgeErrorOptions = {}) {
  return new ThMiniAppBridgeError(code, message, options);
}

function withinRoot(candidate: string, root: string) {
  const relative = path.relative(root, candidate);
  return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
}

function canonicalWorkspaceRoot(input: string | undefined) {
  if (!input?.trim()) return undefined;
  let root: string;
  try {
    root = fs.realpathSync(input);
  } catch {
    return undefined;
  }
  return fs.statSync(root, { throwIfNoEntry: false })?.isDirectory() ? root : undefined;
}

function pagination(totalItems: number, page: number, pageSize: number) {
  return {
    page,
    pageSize,
    totalItems,
    totalPages: totalItems === 0 ? 0 : Math.ceil(totalItems / pageSize),
    hasMore: page * pageSize < totalItems,
  };
}

function sessionSummary(session: AiSessionStatus) {
  return {
    id: session.id,
    agent: session.agent,
    ...(session.title ? { title: session.title } : {}),
    status: session.status,
    ...(session.storyId ? { storyId: session.storyId } : {}),
    updatedAt: session.updatedAt,
  };
}

function turnSummary(turn: AiSessionTurn) {
  const startedAt = turn.startedAt || turn.updatedAt || turn.completedAt;
  if (!startedAt) return undefined;
  return {
    id: turn.id,
    status: turn.status,
    phase: turn.phase || "unknown",
    startedAt,
    updatedAt: turn.updatedAt || startedAt,
    ...(turn.completedAt ? { completedAt: turn.completedAt } : {}),
  };
}

function projectTimelineItems(sessionId: string, turnId: string, items: AiSessionTimelineItem[]) {
  const maxTextChars = 8_000;
  const text = (value: string | undefined) => value === undefined ? undefined : Array.from(value).slice(0, maxTextChars).join("");
  return items.map((item) => {
    if (item.type === "user-message") return { id: `${sessionId}:${turnId}:${item.id}`, type: "user-message", text: text(item.text) || "" };
    if (item.type === "ai-message") return { id: `${sessionId}:${turnId}:${item.id}`, type: "ai-message", text: text(item.text) || "" };
    return {
      id: `${sessionId}:${turnId}:${item.id}`,
      type: "activity",
      activityKind: item.activityKind,
      title: item.title,
      ...(item.status ? { status: item.status } : {}),
      ...(text(item.summary) !== undefined ? { summary: text(item.summary) } : {}),
      ...(text(item.input) !== undefined ? { input: text(item.input) } : {}),
      ...(text(item.output) !== undefined ? { output: text(item.output) } : {}),
    };
  });
}

function unavailableBackendStatus() {
  return ThMiniAppBackendStatusSchema.parse({
    available: false,
    methods: [],
    capabilities: TH_MINI_APP_CAPABILITIES.map((capability) => ({ capability, available: false })),
  });
}

export class ThMiniAppBridgeController {
  private readonly instanceId: string;
  private readonly store: ThMiniAppPackageStore;
  private readonly runtime: ThMiniAppRuntime;
  private readonly providerId: string;
  private readonly workspaceRoot?: string;
  private readonly dataRoot: string;
  private readonly storage?: ThMiniAppStorageProvider;
  private readonly http?: ThMiniAppHttpProvider;
  private readonly aiSessions?: Pick<AiSessionRegistry, "get" | "list">;
  private readonly aiSessionCreate?: Pick<AiSessionCreateCoordinator, "create">;
  private readonly aiSessionTimeline?: ThMiniAppBridgeControllerOptions["aiSessionTimeline"];
  private readonly now: () => Date;
  private readonly ttlMs: number;
  private readonly sessions = new Map<string, StoredBridgeSession>();

  constructor(options: ThMiniAppBridgeControllerOptions) {
    this.instanceId = options.instanceId;
    this.store = options.store;
    this.runtime = options.runtime;
    this.providerId = options.providerId || "local";
    this.workspaceRoot = canonicalWorkspaceRoot(options.workspaceRoot);
    this.dataRoot = path.resolve(options.dataRoot);
    this.storage = options.storage;
    this.http = options.http;
    this.aiSessions = options.aiSessions;
    this.aiSessionCreate = options.aiSessionCreate;
    this.aiSessionTimeline = options.aiSessionTimeline;
    this.now = options.now || (() => new Date());
    this.ttlMs = options.ttlMs || TH_MINI_APP_BRIDGE_SESSION_TTL_MS;
  }

  async start(rawInput: unknown): Promise<ThMiniAppBridgeSession> {
    const input = ThMiniAppBridgeBindingSchema.parse(rawInput);
    this.prune();
    const previous = this.sessions.get(input.sessionId);
    if (previous) {
      if (sameBinding(previous.binding, input)) return this.publicSession(previous.session);
      throw bridgeError("bridge_session_conflict", "Bridge session ID is already bound to another view.");
    }
    const manifest = this.store.readManifest(input.manifestDigest).manifest;
    this.store.readFrontendDelivery(input.manifestDigest, input.frontendDigest);
    if (Boolean(manifest.backend) !== Boolean(input.backendDigest)) {
      throw bridgeError("bridge_package_mismatch", "The Bridge binding does not match the manifest backend package.");
    }
    const backend = input.backendDigest
      ? loadThMiniAppBackendPackage({
          root: this.store.readArtifact("backend", input.backendDigest, { verify: true }).root,
          manifest,
          manifestDigest: input.manifestDigest,
          expectedDigest: input.backendDigest,
        })
      : undefined;
    const scope = {
      binding: input,
      appDataRoot: this.appDataRoot(input.appId),
      ...(this.workspaceRoot ? { workspaceRoot: this.workspaceRoot } : {}),
      ...(input.storyId ? { storyId: input.storyId } : {}),
    };
    const backendStatus = backend ? await this.backendStatus(backend, scope) : unavailableBackendStatus();
    const session = ThMiniAppBridgeSessionSchema.parse({
      id: input.sessionId,
      instanceId: this.instanceId,
      appId: input.appId,
      viewId: input.viewId,
      revision: input.revision,
      frontendDigest: input.frontendDigest,
      ...(input.storyId ? { storyId: input.storyId } : {}),
      bridge: { invoke: Boolean(backend), cancel: true, catalog: true },
      hostPermissions: thMiniAppEffectiveHostPermissions(manifest),
      frontendTools: manifest.tools?.filter((tool) => tool.implementation === "frontend").map((tool) => tool.name),
      backend: backendStatus,
      expiresAt: new Date(this.now().getTime() + this.ttlMs).toISOString(),
    });
    this.sessions.set(session.id, {
      session,
      ...scope,
      ...(backend ? { backend } : {}),
    });
    return this.publicSession(session);
  }

  close(binding: ThMiniAppBridgeBinding) {
    this.prune();
    const parsed = ThMiniAppBridgeBindingSchema.parse(binding);
    const session = this.sessions.get(parsed.sessionId);
    if (!session) return false;
    if (session.binding.actorRef !== parsed.actorRef) {
      throw bridgeError("bridge_capability_denied", "Bridge session belongs to another operator.");
    }
    if (!sameCloseBinding(session.binding, parsed)) {
      throw bridgeError("bridge_revision_mismatch", "Bridge request does not match the bound App view.");
    }
    return this.sessions.delete(parsed.sessionId);
  }

  async invoke(binding: ThMiniAppBridgeBinding, rawInput: ThMiniAppBridgeInvokeInput): Promise<ThMiniAppBridgeInvokeResult> {
    return this.invokeInternal(binding, rawInput);
  }

  async invokeDebug(binding: ThMiniAppBridgeBinding, rawInput: ThMiniAppBridgeInvokeInput): Promise<ThMiniAppBridgeDebugInvokeResult> {
    const trace = new ThMiniAppDebugTraceCollector();
    const outcome = await this.invokeInternal(binding, rawInput, trace);
    return parseThMiniAppBridgeDebugInvokeResult({ outcome, trace: trace.snapshot() });
  }

  private async invokeInternal(
    binding: ThMiniAppBridgeBinding,
    rawInput: ThMiniAppBridgeInvokeInput,
    trace?: ThMiniAppDebugTraceCollector,
  ): Promise<ThMiniAppBridgeInvokeResult> {
    const input = ThMiniAppBridgeInvokeInputSchema.parse(rawInput);
    const stored = this.requireSession(binding, "invoke");
    if (!stored.backend) {
      return ThMiniAppBridgeInvokeResultSchema.parse({
        ok: false,
        requestId: input.requestId,
        method: input.method,
        error: { code: "backend_invalid", message: "This App has no backend package.", retryable: false },
      });
    }
    return ThMiniAppBridgeInvokeResultSchema.parse(await this.runtime.invoke({
      appId: stored.session.appId,
      revision: stored.session.revision,
      binding: {
        appId: stored.session.appId,
        revision: stored.session.revision,
        backendDigest: stored.backend.digest,
        providerId: this.providerId,
      },
      backend: stored.backend,
      contextId: stored.session.id,
      requestId: input.requestId,
      method: input.method,
      input: input.input,
      ...(input.options?.clientRequestId ? { clientRequestId: input.options.clientRequestId } : {}),
      ...(input.options?.timeoutMs ? { timeoutMs: input.options.timeoutMs } : {}),
      capabilities: this.capabilityOptions(stored, trace),
      ...(trace ? { diagnostics: { stderr: (line: string) => trace.stderr(line) } } : {}),
    }));
  }

  cancel(binding: ThMiniAppBridgeBinding, rawInput: ThMiniAppBridgeCancelInput): ThMiniAppBridgeCancelResult {
    const input = ThMiniAppBridgeCancelInputSchema.parse(rawInput);
    this.requireSession(binding, "cancel");
    return ThMiniAppBridgeCancelResultSchema.parse({ cancelled: this.runtime.cancel(input.requestId) });
  }

  catalog(binding: ThMiniAppBridgeBinding): ThMiniAppBridgeCatalogResult {
    const stored = this.requireSession(binding, "catalog");
    return ThMiniAppBridgeCatalogResultSchema.parse(stored.session.backend);
  }

  /** Direct agent invocation for a manifest-declared backend tool. No frontend view or ephemeral Bridge session is created. */
  async invokeAgentTool(rawInput: unknown, signal?: AbortSignal): Promise<ThMiniAppInstanceAgentInvokeResult> {
    this.prune();
    const input = ThMiniAppInstanceAgentInvokeInputSchema.parse(rawInput);
    const manifest = this.store.readManifest(input.manifestDigest).manifest;
    this.store.readFrontendDelivery(input.manifestDigest, input.frontendDigest);
    if (Boolean(manifest.backend) !== Boolean(input.backendDigest)) {
      return thMiniAppToolErrorResult(publicThMiniAppToolError(
        "AGENT_TOOL_EXECUTION_FAILED",
        "The backend package does not match the agent tool declaration.",
        { appId: input.appId, appRevision: input.appRevision, tool: input.tool },
      ));
    }
    const descriptor = thMiniAppAgentToolDirectory(manifest).find((candidate) => candidate.name === input.tool);
    if (!descriptor) {
      return thMiniAppToolErrorResult(publicThMiniAppToolError(
        "AGENT_TOOL_NOT_FOUND",
        `TH App tool ${input.tool} is not declared.`,
        { appId: input.appId, appRevision: input.appRevision, tool: input.tool },
      ));
    }
    if (descriptor.implementation !== "backend") {
      return thMiniAppToolErrorResult(publicThMiniAppToolError(
        "AGENT_TOOL_UNAVAILABLE",
        "This TH App tool executes in the frontend Widget.",
        { appId: input.appId, appRevision: input.appRevision, tool: input.tool },
      ));
    }
    if ((input.mode === "read") !== descriptor.annotations.readOnlyHint) {
      return thMiniAppToolErrorResult(publicThMiniAppToolError(
        "AGENT_TOOL_READ_ONLY_MISMATCH",
        input.mode === "read" ? "This tool is not read-only." : "This tool is read-only; use the read path.",
        { appId: input.appId, appRevision: input.appRevision, tool: input.tool },
      ));
    }
    const validatedInput = compileThMiniAppJsonSchema(descriptor.inputSchema).safeParse(input.arguments);
    if (!validatedInput.success) {
      return thMiniAppToolErrorResult(publicThMiniAppToolError(
        "AGENT_TOOL_INPUT_INVALID",
        "The TH App tool arguments do not match its input schema.",
        { appId: input.appId, appRevision: input.appRevision, tool: input.tool },
      ));
    }
    const backend = input.backendDigest
      ? loadThMiniAppBackendPackage({
          root: this.store.readArtifact("backend", input.backendDigest, { verify: true }).root,
          manifest,
          manifestDigest: input.manifestDigest,
          expectedDigest: input.backendDigest,
        })
      : undefined;
    if (!backend) {
      return thMiniAppToolErrorResult(publicThMiniAppToolError(
        "AGENT_TOOL_UNAVAILABLE",
        "This TH App has no backend package.",
        { appId: input.appId, appRevision: input.appRevision, tool: input.tool },
      ));
    }
    const binding = ThMiniAppBridgeBindingSchema.parse({
      sessionId: `agent-${input.requestId}`,
      actorRef: `agent-${input.sessionId ?? "unknown"}`,
      appId: input.appId,
      viewId: `agent-view-${input.requestId}`,
      revision: input.appRevision,
      manifestDigest: input.manifestDigest,
      frontendDigest: input.frontendDigest,
      backendDigest: input.backendDigest,
      ...(input.storyId ? { storyId: input.storyId } : {}),
    });
    const scope: ThMiniAppBridgeScope = {
      binding,
      appDataRoot: this.appDataRoot(input.appId),
      ...(this.workspaceRoot ? { workspaceRoot: this.workspaceRoot } : {}),
      ...(input.storyId ? { storyId: input.storyId } : {}),
    };
    const outcome = await this.runtime.invoke({
      appId: input.appId,
      revision: input.appRevision,
      binding: {
        appId: input.appId,
        revision: input.appRevision,
        backendDigest: backend.digest,
        providerId: this.providerId,
      },
      backend,
      contextId: `agent:${input.sessionId ?? "unknown"}:${input.requestId}`,
      requestId: input.requestId,
      method: input.tool,
      input: validatedInput.data,
      ...(input.clientRequestId ? { clientRequestId: input.clientRequestId } : {}),
      ...(input.timeoutMs ? { timeoutMs: input.timeoutMs } : {}),
      ...(signal ? { signal } : {}),
      capabilities: this.capabilityOptions(scope),
    });
    if (!("error" in outcome)) {
      try {
        return thMiniAppToolSuccessResult(outcome.result, descriptor.outputSchema);
      } catch (error) {
        return thMiniAppToolErrorResult(publicThMiniAppToolError(
          "AGENT_TOOL_OUTPUT_INVALID",
          error instanceof Error ? error.message : "The TH App tool result is invalid.",
          { appId: input.appId, appRevision: input.appRevision, tool: input.tool },
        ));
      }
    } else {
      const error = outcome.error;
      const code = thMiniAppAgentToolErrorCode(error.code);
      return thMiniAppToolErrorResult(publicThMiniAppToolError(code, error.message, {
        appId: input.appId,
        appRevision: input.appRevision,
        tool: input.tool,
        retryable: error.retryable,
      }));
    }
  }

  /** Cancels a private agent invocation whose caller has gone away. */
  cancelAgentTool(rawInput: unknown): ThMiniAppInstanceAgentCancelResult {
    const input: ThMiniAppInstanceAgentCancelInput = ThMiniAppInstanceAgentCancelInputSchema.parse(rawInput);
    return ThMiniAppInstanceAgentCancelResultSchema.parse({ cancelled: this.runtime.cancel(input.requestId) });
  }

  private async backendStatus(backend: ThMiniAppLoadedBackendPackage, scope: ThMiniAppBridgeScope) {
    const probe = await this.runtime.probeProvider(this.providerId).catch(() => undefined);
    return this.runtime.methodCatalog({
      appId: scope.binding.appId,
      revision: scope.binding.revision,
      backend,
      capabilities: this.capabilityOptions(scope),
      providerAvailable: probe?.available === true,
    });
  }

  private capabilityOptions(stored: ThMiniAppBridgeScope, audit?: ThMiniAppDebugTraceCollector): ThMiniAppRuntimeCapabilityOptions {
    return {
      dataRoot: stored.appDataRoot,
      ...(this.storage ? { storage: this.storage } : {}),
      ...(this.http ? { http: this.http } : {}),
      ...(stored.workspaceRoot ? { workspaceRoot: stored.workspaceRoot, workspaceWritable: true } : {}),
      instanceRoot: instanceFileAccessBoundaryRoot(),
      instanceWritable: true,
      ...(this.aiSessions ? { ai: this.aiProvider(stored) } : {}),
      ...(audit ? { audit } : {}),
    };
  }

  private aiProvider(stored: ThMiniAppBridgeScope): ThMiniAppAiProvider {
    return {
      listSessions: async (rawInput) => {
        const input = z.object({ page: z.number().int().min(1), pageSize: z.number().int().min(1).max(100) }).parse(rawInput);
        const candidates = this.authorizedAiSessions(stored).sort((left, right) => right.updatedAt.localeCompare(left.updatedAt) || left.id.localeCompare(right.id));
        const offset = (input.page - 1) * input.pageSize;
        return { sessions: candidates.slice(offset, offset + input.pageSize).map(sessionSummary), pagination: pagination(candidates.length, input.page, input.pageSize) };
      },
      readSession: async (rawInput) => {
        const input = z.object({ sessionId: z.string().min(1) }).parse(rawInput);
        const target = this.requireAiSession(stored, input.sessionId);
        const workspaceRoot = stored.workspaceRoot;
        let cwd: string | undefined;
        if (workspaceRoot && target.cwd) {
          try {
            const canonical = fs.realpathSync(target.cwd);
            if (withinRoot(canonical, workspaceRoot)) cwd = path.relative(workspaceRoot, canonical).split(path.sep).join("/") || ".";
          } catch {
            cwd = undefined;
          }
        }
        return {
          session: sessionSummary(target),
          ...(cwd ? { cwd } : {}),
          ...(target.modelSelection?.modelName ? { modelName: target.modelSelection.modelName } : {}),
          ...(target.reasoningEffort ? { reasoningEffort: target.reasoningEffort } : {}),
          turns: (target.turns || []).map(turnSummary).filter((turn) => turn !== undefined).slice(0, 50),
        };
      },
      readTurn: async (rawInput) => {
        const input = z.object({
          sessionId: z.string().min(1),
          turnId: z.string().min(1),
          page: z.number().int().min(1),
          pageSize: z.number().int().min(1).max(100),
        }).parse(rawInput);
        const target = this.requireAiSession(stored, input.sessionId);
        const turn = (target.turns || []).find((candidate) => candidate.id === input.turnId || candidate.providerTurnId === input.turnId);
        if (!turn) throw new ThMiniAppProtocolError("provider_failed", "AI Session turn was not found.", { path: input.turnId });
        if (!this.aiSessionTimeline) throw new ThMiniAppProtocolError("capability_unavailable", "AI Session timeline reads are not available.");
        const timeline = await this.aiSessionTimeline.turnTimeline(target.id, turn.id).catch((error: unknown) => {
          throw new ThMiniAppProtocolError("provider_failed", error instanceof Error ? error.message : String(error));
        });
        const offset = (input.page - 1) * input.pageSize;
        return {
          sessionId: target.id,
          turnId: turn.id,
          items: projectTimelineItems(target.id, turn.id, timeline.items.slice(offset, offset + input.pageSize)),
          pagination: pagination(timeline.items.length, input.page, input.pageSize),
        };
      },
      createSession: async (rawInput) => {
        const input = z.object({ clientRequestId: z.string().min(1), message: z.string().min(1) }).parse(rawInput);
        if (!this.aiSessionCreate) throw new ThMiniAppProtocolError("capability_unavailable", "AI Session creation is not available.");
        if (!stored.workspaceRoot) throw new ThMiniAppProtocolError("capability_unavailable", "AI Session creation requires an authorized workspace.");
        const result = await this.aiSessionCreate.create({
          agent: "codex",
          cwd: stored.workspaceRoot,
          ...(stored.storyId ? { storyId: stored.storyId } : {}),
          message: input.message,
          permissionMode: "ask",
          clientRequestId: input.clientRequestId,
          attachments: [],
          references: [],
        }).catch((error: unknown) => {
          throw new ThMiniAppProtocolError("provider_failed", error instanceof Error ? error.message : String(error));
        });
        return { disposition: result.disposition === "already-created" ? "already-created" : "created", aiSessionId: result.aiSessionId };
      },
    };
  }

  private authorizedAiSessions(stored: ThMiniAppBridgeScope) {
    return (this.aiSessions?.list() || []).filter((candidate) => {
      if (candidate.lineage?.kind === "subagent") return false;
      return stored.storyId ? candidate.storyId === stored.storyId : true;
    });
  }

  private requireAiSession(stored: ThMiniAppBridgeScope, sessionId: string) {
    const target = this.aiSessions?.get(sessionId);
    if (!target) throw new ThMiniAppProtocolError("provider_failed", "AI Session was not found.");
    if (stored.storyId && target.storyId !== stored.storyId) {
      throw new ThMiniAppProtocolError("capability_denied", "AI Session is not part of this App's Story.");
    }
    if (target.lineage?.kind === "subagent") {
      throw new ThMiniAppProtocolError("capability_denied", "Sub-agent sessions are not exposed through th-mini-app capabilities.");
    }
    return target;
  }

  private appDataRoot(appId: string) {
    const name = crypto.createHash("sha256").update(appId).digest("hex");
    const root = path.join(this.dataRoot, "apps", name);
    fs.mkdirSync(root, { recursive: true, mode: 0o700 });
    fs.chmodSync(root, 0o700);
    return fs.realpathSync(root);
  }

  private publicSession(session: ThMiniAppBridgeSession) {
    return ThMiniAppBridgeSessionSchema.parse(session);
  }

  private requireSession(binding: ThMiniAppBridgeBinding, capability: keyof ThMiniAppBridgeSession["bridge"]): StoredBridgeSession {
    this.prune();
    const parsed = ThMiniAppBridgeBindingSchema.parse(binding);
    const stored = this.sessions.get(parsed.sessionId);
    if (!stored) throw bridgeError("bridge_session_not_found", "Bridge session was not found.");
    this.assertSameBinding(stored, parsed);
    if (!stored.session.bridge[capability]) throw bridgeError("bridge_capability_denied", `Bridge capability ${capability} is not granted.`);
    return stored;
  }

  private assertSameBinding(stored: StoredBridgeSession, binding: ThMiniAppBridgeBinding) {
    if (stored.binding.actorRef !== binding.actorRef) {
      throw bridgeError("bridge_capability_denied", "Bridge session belongs to another operator.");
    }
    if (!sameBinding(stored.binding, binding)) {
      throw bridgeError("bridge_revision_mismatch", "Bridge request does not match the bound App revision.");
    }
  }

  private prune() {
    const now = this.now().getTime();
    for (const [id, session] of this.sessions) {
      if (Date.parse(session.session.expiresAt) <= now) this.sessions.delete(id);
    }
  }
}

function sameBinding(left: ThMiniAppBridgeBinding, right: ThMiniAppBridgeBinding) {
  return left.actorRef === right.actorRef
    && left.appId === right.appId
    && left.viewId === right.viewId
    && left.revision === right.revision
    && left.frontendDigest === right.frontendDigest
    && left.backendDigest === right.backendDigest
    && left.storyId === right.storyId;
}

/** The private execution binding is never exposed to the view that closes it. */
function sameCloseBinding(left: ThMiniAppBridgeBinding, right: ThMiniAppBridgeBinding) {
  return left.actorRef === right.actorRef
    && left.appId === right.appId
    && left.viewId === right.viewId
    && left.revision === right.revision
    && left.frontendDigest === right.frontendDigest
    && left.storyId === right.storyId;
}

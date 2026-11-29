import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { AiSessionCreateCoordinator, AiSessionRegistry } from "@task-handoff/ai-session-runtime";
import type { AiSessionStatus, AiSessionTimelineItem, AiSessionTurn } from "@task-handoff/protocol/ai-sessions";
import { MINI_APP_CAPABILITIES, MiniAppBackendStatusSchema, MiniAppProtocolError, type MiniAppCapability } from "@task-handoff/mini-app-protocol";
import type { MiniAppAiProvider, MiniAppHttpProvider, MiniAppRuntime, MiniAppRuntimeCapabilityOptions } from "@task-handoff/mini-app-runtime";
import { MiniAppDebugTraceCollector, loadMiniAppBackendPackage, type MiniAppLoadedBackendPackage } from "@task-handoff/mini-app-runtime";
import {
  MINI_APP_BRIDGE_SESSION_TTL_MS,
  MiniAppBridgeBindingSchema,
  MiniAppBridgeCancelInputSchema,
  MiniAppBridgeCancelResultSchema,
  MiniAppBridgeCatalogResultSchema,
  parseMiniAppBridgeDebugInvokeResult,
  MiniAppBridgeInvokeInputSchema,
  MiniAppBridgeInvokeResultSchema,
  MiniAppBridgeSessionCreateInputSchema,
  MiniAppBridgeSessionSchema,
  type MiniAppBridgeBinding,
  type MiniAppBridgeCancelInput,
  type MiniAppBridgeCancelResult,
  type MiniAppBridgeCatalogResult,
  type MiniAppBridgeDebugInvokeResult,
  type MiniAppBridgeErrorCode,
  type MiniAppBridgeInvokeInput,
  type MiniAppBridgeInvokeResult,
  type MiniAppBridgeSession,
  type MiniAppBridgeSessionCreateInput,
} from "@task-handoff/protocol/mini-app-internal";
import { z } from "zod";
import type { MiniAppPackageStore } from "./package-store";
import type { MiniAppStorageProvider } from "@task-handoff/mini-app-runtime";

type MiniAppBridgeErrorOptions = {
  statusCode?: number;
  path?: string;
};

export class MiniAppBridgeError extends Error {
  readonly code: MiniAppBridgeErrorCode;
  readonly statusCode: number;
  readonly path?: string;

  constructor(code: MiniAppBridgeErrorCode, message: string, options: MiniAppBridgeErrorOptions = {}) {
    super(message);
    this.name = "MiniAppBridgeError";
    this.code = code;
    this.statusCode = options.statusCode ?? defaultBridgeStatus(code);
    if (options.path !== undefined) this.path = options.path;
  }
}

export type MiniAppBridgeControllerOptions = {
  instanceId: string;
  store: MiniAppPackageStore;
  runtime: MiniAppRuntime;
  providerId?: string;
  workspaceRoot?: string;
  dataRoot: string;
  storage?: MiniAppStorageProvider;
  http?: MiniAppHttpProvider;
  aiSessions?: Pick<AiSessionRegistry, "get" | "list">;
  aiSessionCreate?: Pick<AiSessionCreateCoordinator, "create">;
  aiSessionTimeline?: { turnTimeline(sessionId: string, turnId: string): Promise<{ items: AiSessionTimelineItem[] }> };
  now?: () => Date;
  ttlMs?: number;
};

type MiniAppBridgeScope = {
  binding: MiniAppBridgeBinding;
  workspaceRoot?: string;
  appDataRoot: string;
  storyId?: string;
};

type StoredBridgeSession = MiniAppBridgeScope & {
  session: MiniAppBridgeSession;
  backend?: MiniAppLoadedBackendPackage;
};

function defaultBridgeStatus(code: MiniAppBridgeErrorCode) {
  if (code === "bridge_session_not_found") return 404;
  if (code === "bridge_session_expired" || code === "bridge_capability_denied" || code === "bridge_feature_disabled") return 403;
  if (code === "bridge_revision_mismatch" || code === "bridge_session_conflict" || code === "bridge_package_mismatch" || code === "bridge_execution_failed") return 409;
  return 400;
}

function bridgeError(code: MiniAppBridgeErrorCode, message: string, options: MiniAppBridgeErrorOptions = {}) {
  return new MiniAppBridgeError(code, message, options);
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
  return MiniAppBackendStatusSchema.parse({
    available: false,
    methods: [],
    capabilities: MINI_APP_CAPABILITIES.map((capability) => ({ capability, available: false })),
  });
}

export class MiniAppBridgeController {
  private readonly instanceId: string;
  private readonly store: MiniAppPackageStore;
  private readonly runtime: MiniAppRuntime;
  private readonly providerId: string;
  private readonly workspaceRoot?: string;
  private readonly dataRoot: string;
  private readonly storage?: MiniAppStorageProvider;
  private readonly http?: MiniAppHttpProvider;
  private readonly aiSessions?: Pick<AiSessionRegistry, "get" | "list">;
  private readonly aiSessionCreate?: Pick<AiSessionCreateCoordinator, "create">;
  private readonly aiSessionTimeline?: MiniAppBridgeControllerOptions["aiSessionTimeline"];
  private readonly now: () => Date;
  private readonly ttlMs: number;
  private readonly sessions = new Map<string, StoredBridgeSession>();

  constructor(options: MiniAppBridgeControllerOptions) {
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
    this.ttlMs = options.ttlMs || MINI_APP_BRIDGE_SESSION_TTL_MS;
  }

  async start(rawInput: unknown): Promise<MiniAppBridgeSession> {
    const input = MiniAppBridgeBindingSchema.parse(rawInput);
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
      ? loadMiniAppBackendPackage({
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
    const session = MiniAppBridgeSessionSchema.parse({
      id: input.sessionId,
      instanceId: this.instanceId,
      appId: input.appId,
      viewId: input.viewId,
      revision: input.revision,
      frontendDigest: input.frontendDigest,
      ...(input.storyId ? { storyId: input.storyId } : {}),
      bridge: { invoke: Boolean(backend), cancel: true, catalog: true },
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

  close(binding: MiniAppBridgeBinding) {
    this.prune();
    const parsed = MiniAppBridgeBindingSchema.parse(binding);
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

  async invoke(binding: MiniAppBridgeBinding, rawInput: MiniAppBridgeInvokeInput): Promise<MiniAppBridgeInvokeResult> {
    return this.invokeInternal(binding, rawInput);
  }

  async invokeDebug(binding: MiniAppBridgeBinding, rawInput: MiniAppBridgeInvokeInput): Promise<MiniAppBridgeDebugInvokeResult> {
    const trace = new MiniAppDebugTraceCollector();
    const outcome = await this.invokeInternal(binding, rawInput, trace);
    return parseMiniAppBridgeDebugInvokeResult({ outcome, trace: trace.snapshot() });
  }

  private async invokeInternal(
    binding: MiniAppBridgeBinding,
    rawInput: MiniAppBridgeInvokeInput,
    trace?: MiniAppDebugTraceCollector,
  ): Promise<MiniAppBridgeInvokeResult> {
    const input = MiniAppBridgeInvokeInputSchema.parse(rawInput);
    const stored = this.requireSession(binding, "invoke");
    if (!stored.backend) {
      return MiniAppBridgeInvokeResultSchema.parse({
        ok: false,
        requestId: input.requestId,
        method: input.method,
        error: { code: "backend_invalid", message: "This App has no backend package.", retryable: false },
      });
    }
    return MiniAppBridgeInvokeResultSchema.parse(await this.runtime.invoke({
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

  cancel(binding: MiniAppBridgeBinding, rawInput: MiniAppBridgeCancelInput): MiniAppBridgeCancelResult {
    const input = MiniAppBridgeCancelInputSchema.parse(rawInput);
    this.requireSession(binding, "cancel");
    return MiniAppBridgeCancelResultSchema.parse({ cancelled: this.runtime.cancel(input.requestId) });
  }

  catalog(binding: MiniAppBridgeBinding): MiniAppBridgeCatalogResult {
    const stored = this.requireSession(binding, "catalog");
    return MiniAppBridgeCatalogResultSchema.parse(stored.session.backend);
  }

  private async backendStatus(backend: MiniAppLoadedBackendPackage, scope: MiniAppBridgeScope) {
    const probe = await this.runtime.probeProvider(this.providerId).catch(() => undefined);
    return this.runtime.methodCatalog({
      appId: scope.binding.appId,
      revision: scope.binding.revision,
      backend,
      capabilities: this.capabilityOptions(scope),
      providerAvailable: probe?.available === true,
    });
  }

  private capabilityOptions(stored: MiniAppBridgeScope, audit?: MiniAppDebugTraceCollector): MiniAppRuntimeCapabilityOptions {
    return {
      dataRoot: stored.appDataRoot,
      ...(this.storage ? { storage: this.storage } : {}),
      ...(this.http ? { http: this.http } : {}),
      ...(stored.workspaceRoot ? { workspaceRoot: stored.workspaceRoot, workspaceWritable: true } : {}),
      ...(this.aiSessions ? { ai: this.aiProvider(stored) } : {}),
      ...(audit ? { audit } : {}),
    };
  }

  private aiProvider(stored: MiniAppBridgeScope): MiniAppAiProvider {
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
        if (!turn) throw new MiniAppProtocolError("provider_failed", "AI Session turn was not found.", { path: input.turnId });
        if (!this.aiSessionTimeline) throw new MiniAppProtocolError("capability_unavailable", "AI Session timeline reads are not available.");
        const timeline = await this.aiSessionTimeline.turnTimeline(target.id, turn.id).catch((error: unknown) => {
          throw new MiniAppProtocolError("provider_failed", error instanceof Error ? error.message : String(error));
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
        if (!this.aiSessionCreate) throw new MiniAppProtocolError("capability_unavailable", "AI Session creation is not available.");
        if (!stored.workspaceRoot) throw new MiniAppProtocolError("capability_unavailable", "AI Session creation requires an authorized workspace.");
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
          throw new MiniAppProtocolError("provider_failed", error instanceof Error ? error.message : String(error));
        });
        return { disposition: result.disposition === "already-created" ? "already-created" : "created", aiSessionId: result.aiSessionId };
      },
    };
  }

  private authorizedAiSessions(stored: MiniAppBridgeScope) {
    return (this.aiSessions?.list() || []).filter((candidate) => {
      if (candidate.lineage?.kind === "subagent") return false;
      return stored.storyId ? candidate.storyId === stored.storyId : true;
    });
  }

  private requireAiSession(stored: MiniAppBridgeScope, sessionId: string) {
    const target = this.aiSessions?.get(sessionId);
    if (!target) throw new MiniAppProtocolError("provider_failed", "AI Session was not found.");
    if (stored.storyId && target.storyId !== stored.storyId) {
      throw new MiniAppProtocolError("capability_denied", "AI Session is not part of this App's Story.");
    }
    if (target.lineage?.kind === "subagent") {
      throw new MiniAppProtocolError("capability_denied", "Sub-agent sessions are not exposed through mini-app capabilities.");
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

  private publicSession(session: MiniAppBridgeSession) {
    return MiniAppBridgeSessionSchema.parse(session);
  }

  private requireSession(binding: MiniAppBridgeBinding, capability: keyof MiniAppBridgeSession["bridge"]): StoredBridgeSession {
    this.prune();
    const parsed = MiniAppBridgeBindingSchema.parse(binding);
    const stored = this.sessions.get(parsed.sessionId);
    if (!stored) throw bridgeError("bridge_session_not_found", "Bridge session was not found.");
    this.assertSameBinding(stored, parsed);
    if (!stored.session.bridge[capability]) throw bridgeError("bridge_capability_denied", `Bridge capability ${capability} is not granted.`);
    return stored;
  }

  private assertSameBinding(stored: StoredBridgeSession, binding: MiniAppBridgeBinding) {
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

function sameBinding(left: MiniAppBridgeBinding, right: MiniAppBridgeBinding) {
  return left.actorRef === right.actorRef
    && left.appId === right.appId
    && left.viewId === right.viewId
    && left.revision === right.revision
    && left.frontendDigest === right.frontendDigest
    && left.backendDigest === right.backendDigest
    && left.storyId === right.storyId;
}

/** The private execution binding is never exposed to the view that closes it. */
function sameCloseBinding(left: MiniAppBridgeBinding, right: MiniAppBridgeBinding) {
  return left.actorRef === right.actorRef
    && left.appId === right.appId
    && left.viewId === right.viewId
    && left.revision === right.revision
    && left.frontendDigest === right.frontendDigest
    && left.storyId === right.storyId;
}

import crypto from "node:crypto";
import {
  MINI_APP_DEBUG_ACCESS_TTL_MS,
  MINI_APP_DEBUG_DEFAULT_WAIT_MS,
  MINI_APP_DEBUG_MAX_CDP_MESSAGE_BYTES,
  MINI_APP_DEBUG_PROFILE,
  MINI_APP_DEBUG_PROTOCOL_VERSION,
  MINI_APP_DEBUG_REQUEST_TTL_MS,
  MINI_APP_DEBUG_TRACE_METHOD,
  MiniAppDebugAccessInputSchema,
  MiniAppDebugAccessResultSchema,
  MiniAppDebugClaimInputSchema,
  MiniAppDebugClaimResultSchema,
  MiniAppDebugCdpCommandSchema,
  MiniAppDebugCdpServerMessageSchema,
  MiniAppDebugDenyResultSchema,
  MiniAppDebugHostClientMessageSchema,
  MiniAppDebugHostRequestInputSchema,
  MiniAppDebugHostServerMessageSchema,
  MiniAppDebugInvocationTraceSchema,
  MiniAppDebugRequestBindingSchema,
  MiniAppDebugRequestSnapshotSchema,
  MiniAppDebugRequestSchema,
  MiniAppDebugSessionActivateInputSchema,
  MiniAppDebugSessionBindingSchema,
  MiniAppDebugSessionReadySchema,
  MiniAppDebugSessionSchema,
  assertMiniAppDebugCdpMethod,
  supportsMiniAppDebugCdpMethod,
  type MiniAppDebugAccessResult,
  type MiniAppDebugClaimResult,
  type MiniAppDebugCdpServerMessage,
  type MiniAppDebugDenyResult,
  type MiniAppDebugInvocationTrace,
  type MiniAppDebugHostRegistration,
  type MiniAppDebugRequest,
  type MiniAppDebugRequestBinding,
  type MiniAppDebugRequestState,
  type MiniAppDebugSession,
  type MiniAppDebugSessionActivateInput,
  type MiniAppDebugSessionBinding,
  type MiniAppDebugSessionReady,
  type MiniAppDebugSessionStatus,
} from "@task-handoff/protocol/mini-app-debug";
import type { MiniAppBridgeBinding, MiniAppBridgeDebugTrace, MiniAppBridgeInvokeInput } from "@task-handoff/protocol/mini-app-internal";
import {
  MINI_APP_SDK_CHANNEL,
  MINI_APP_SDK_CHANNEL_VERSION,
  MiniAppBridgeCancelInputSchema,
  MiniAppBridgeInvokeInputSchema,
  MiniAppSdkResponseSchema,
  type MiniAppBridgeCancelResult,
  type MiniAppBridgeCapabilities,
  type MiniAppBridgeCatalogResult,
  type MiniAppBridgeInvokeResult,
  type MiniAppError,
  type MiniAppSdkRequest,
  type MiniAppSdkResponse,
} from "@task-handoff/protocol/mini-apps";
import { createId } from "@task-handoff/runtime-shared/persistence/store";
import type { NodeAgentState } from "../state.ts";
import type { MiniAppRepository } from "./store.ts";

export type MiniAppDebugSocket = {
  readyState?: number;
  send(data: string | Buffer): void;
  close(code?: number, reason?: string): void;
  on(event: string, listener: (...args: unknown[]) => void): void;
  off?(event: string, listener: (...args: unknown[]) => void): void;
};

type DebugRequestRecord = {
  requestRef: string;
  binding: MiniAppDebugRequestBinding;
  requesterActorRef: string;
  requesterSessionId: string;
  requesterKind: "ai-session" | "host";
  controlPlaneId?: string;
  state: MiniAppDebugRequestState;
  createdAtMs: number;
  updatedAtMs: number;
  expiresAtMs: number;
  debugSessionRef: string;
  targetRef?: string;
  hostRef?: string;
  hostActorRef?: string;
  failure?: { code: string; message: string };
  expiryTimer?: NodeJS.Timeout;
};

type DebugSessionRecord = {
  debugSessionRef: string;
  targetRef: string;
  requestRef: string;
  binding: MiniAppDebugSessionBinding;
  bridgeBinding: MiniAppBridgeBinding;
  bridgeCapabilities: MiniAppBridgeCapabilities;
  requesterActorRef: string;
  requesterSessionId: string;
  requesterKind: "ai-session" | "host";
  controlPlaneId: string;
  hostRef: string;
  hostActorRef: string;
  status: MiniAppDebugSessionStatus;
  createdAtMs: number;
  updatedAtMs: number;
  expiresAtMs: number;
  hostToken: string;
  cdpToken: string;
  hostRelayPath: string;
  cdpWebSocketUrl: string;
  hostSocket?: MiniAppDebugSocket;
  hostRegistered: boolean;
  agentSocket?: MiniAppDebugSocket;
  sequence: number;
  closing: boolean;
  expiryTimer?: NodeJS.Timeout;
};

type MiniAppDebugServiceOptions = {
  state: NodeAgentState;
  repository: MiniAppRepository;
  bridgeSessions: {
    assertBridgeSessionBinding(input: {
      instanceId: string;
      appId: string;
      sessionId: string;
      viewId: string;
      revision: number;
      frontendDigest: string;
      actorRef: string;
    }): { binding: MiniAppBridgeBinding; capabilities: MiniAppBridgeCapabilities };
  };
  bridgeOperations?: {
    invoke(instanceId: string, appId: string, binding: MiniAppBridgeBinding, input: unknown): Promise<MiniAppBridgeInvokeResult>;
    invokeDebug?(instanceId: string, appId: string, binding: MiniAppBridgeBinding, input: unknown): Promise<{ outcome: MiniAppBridgeInvokeResult; trace: MiniAppBridgeDebugTrace }>;
    cancel(instanceId: string, appId: string, binding: MiniAppBridgeBinding, input: unknown): Promise<MiniAppBridgeCancelResult>;
    catalog(instanceId: string, appId: string, binding: MiniAppBridgeBinding): Promise<MiniAppBridgeCatalogResult>;
  };
  publish: (event: unknown) => void;
  closeBridge?: (input: { instanceId: string; appId: string; binding: MiniAppBridgeBinding }) => Promise<void>;
  now?: () => number;
  createToken?: () => string;
  createRef?: (prefix: string) => string;
  accessWaitMs?: number;
  onInstanceEventDemandChanged?: () => void;
};

const TERMINAL_REQUEST_STATES = new Set<MiniAppDebugRequestState>(["failed", "expired", "cancelled", "revoked"]);
const TERMINAL_SESSION_STATES = new Set<MiniAppDebugSessionStatus>(["failed", "expired", "revoked", "closed"]);

function requestAccessSettled(state: MiniAppDebugRequestState) {
  return state === "ready" || TERMINAL_REQUEST_STATES.has(state);
}

const EMPTY_DEBUG_TRACE: MiniAppBridgeDebugTrace = {
  hostCalls: [],
  stderr: [],
  hostCallsTruncated: false,
  stderrTruncated: false,
};

function jsonByteLength(value: unknown) {
  try {
    const serialized = JSON.stringify(value);
    return serialized === undefined ? 0 : Buffer.byteLength(serialized, "utf8");
  } catch {
    return 0;
  }
}

function errorDetails(error: unknown) {
  const record = error && typeof error === "object" ? error as Record<string, unknown> : {};
  return {
    code: typeof record.code === "string" ? record.code : "MINI_APP_DEBUG_FAILED",
    message: error instanceof Error ? error.message : String(error),
    statusCode: typeof record.statusCode === "number" ? record.statusCode : 500,
  };
}

function normalizePublicOrigin(value: string) {
  const url = new URL(value);
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw Object.assign(new Error("Mini app debug requires an HTTP(S) public origin."), {
      code: "MINI_APP_DEBUG_PUBLIC_ORIGIN_INVALID",
      statusCode: 400,
    });
  }
  return url.origin;
}

function requireControlPlaneId(value: string) {
  const controlPlaneId = typeof value === "string" ? value.trim() : "";
  if (!controlPlaneId || controlPlaneId.length > 160) {
    throw Object.assign(new Error("A valid Control Plane identity is required for mini app debug approval."), {
      code: "MINI_APP_DEBUG_CONTROL_PLANE_REQUIRED",
      statusCode: 400,
    });
  }
  return controlPlaneId;
}

function aiSessionActorRef(instanceId: string, sessionId: string) {
  return `ai_session_${crypto.createHash("sha256").update(`${instanceId}\0${sessionId}`).digest("hex").slice(0, 40)}`;
}

function requestKey(binding: MiniAppDebugRequestBinding, actorRef: string) {
  return JSON.stringify([
    actorRef,
    binding.instanceId,
    binding.appId,
    binding.revision,
    binding.frontendDigest,
    binding.backendDigest ?? null,
  ]);
}

export class MiniAppDebugService {
  private readonly state: NodeAgentState;
  private readonly repository: MiniAppRepository;
  private readonly bridgeSessions: MiniAppDebugServiceOptions["bridgeSessions"];
  private readonly bridgeOperations: MiniAppDebugServiceOptions["bridgeOperations"];
  private readonly publish: MiniAppDebugServiceOptions["publish"];
  private readonly closeBridge: MiniAppDebugServiceOptions["closeBridge"];
  private readonly now: () => number;
  private readonly createToken: () => string;
  private readonly createRef: (prefix: string) => string;
  private readonly accessWaitMs: number;
  private readonly onInstanceEventDemandChanged?: () => void;
  private readonly requestsByRef = new Map<string, DebugRequestRecord>();
  private readonly requestsByKey = new Map<string, DebugRequestRecord>();
  private readonly sessionsByRef = new Map<string, DebugSessionRecord>();
  private readonly sessionsByTarget = new Map<string, DebugSessionRecord>();
  private readonly requestWaiters = new Map<string, Set<() => void>>();
  private readonly controlPlaneDenials = new Map<string, Set<string>>();

  constructor(options: MiniAppDebugServiceOptions) {
    this.state = options.state;
    this.repository = options.repository;
    this.bridgeSessions = options.bridgeSessions;
    this.bridgeOperations = options.bridgeOperations;
    this.publish = options.publish;
    this.closeBridge = options.closeBridge;
    this.now = options.now || Date.now;
    this.createToken = options.createToken || (() => crypto.randomBytes(32).toString("base64url"));
    this.createRef = options.createRef || ((prefix) => createId(prefix));
    this.accessWaitMs = Math.max(0, options.accessWaitMs ?? MINI_APP_DEBUG_DEFAULT_WAIT_MS);
    this.onInstanceEventDemandChanged = options.onInstanceEventDemandChanged;
  }

  async access(instanceId: string, sessionId: string, input: unknown): Promise<MiniAppDebugAccessResult> {
    const parsed = MiniAppDebugAccessInputSchema.parse(input);
    this.state.requireInstance(instanceId);
    this.prune();
    const requesterActorRef = aiSessionActorRef(instanceId, sessionId);
    if (parsed.requestRef) {
      const request = this.requestsByRef.get(parsed.requestRef);
      if (!request || request.binding.instanceId !== instanceId) {
        return MiniAppDebugAccessResultSchema.parse({
          status: "denied",
          code: "MINI_APP_DEBUG_REQUEST_NOT_FOUND",
          message: "The mini app debug request was not found for this instance.",
          requestRef: parsed.requestRef,
        });
      }
      if (request.requesterActorRef !== requesterActorRef) {
        return MiniAppDebugAccessResultSchema.parse({
          status: "denied",
          code: "MINI_APP_DEBUG_REQUEST_FORBIDDEN",
          message: "The mini app debug request belongs to another AI Session.",
          requestRef: parsed.requestRef,
        });
      }
      await this.waitForAccess(request);
      return this.projectAccess(request);
    }

    try {
      const record = await this.repository.get(instanceId, parsed.appId!);
      if (!record) throw Object.assign(new Error("Mini app was not found."), { code: "MINI_APP_NOT_FOUND", statusCode: 404 });
      if (record.status !== "active") throw Object.assign(new Error("Archived mini apps cannot be debugged."), { code: "MINI_APP_ARCHIVED", statusCode: 409 });
      if (record.revision !== parsed.expectedRevision) {
        throw Object.assign(new Error("Mini app changed since the expected revision."), {
          code: "MINI_APP_REVISION_CONFLICT",
          statusCode: 409,
        });
      }
      const binding = MiniAppDebugRequestBindingSchema.parse({
        instanceId,
        appId: record.id,
        revision: record.revision,
        frontendDigest: record.frontend.digest,
        ...(record.backend ? { backendDigest: record.backend.digest } : {}),
      });
      const key = requestKey(binding, requesterActorRef);
      const existing = this.requestsByKey.get(key);
      if (existing && !TERMINAL_REQUEST_STATES.has(existing.state)) return this.projectAccess(existing);
      if (existing) this.requestsByKey.delete(key);
      const request = this.createRequest(binding, requesterActorRef, sessionId, "ai-session");
      this.publishRequest(request);
      await this.waitForAccess(request);
      return this.projectAccess(request);
    } catch (error) {
      const details = errorDetails(error);
      return MiniAppDebugAccessResultSchema.parse({
        status: "failed",
        code: details.code,
        message: details.message,
        retryable: details.statusCode === 409,
      });
    }
  }

  async requestHost(
    instanceId: string,
    appId: string,
    input: unknown,
    requesterActorRef: string,
  ): Promise<MiniAppDebugRequest> {
    const parsed = MiniAppDebugHostRequestInputSchema.parse(input);
    this.state.requireInstance(instanceId);
    this.prune();
    const record = await this.repository.get(instanceId, appId);
    if (!record) throw Object.assign(new Error("Mini app was not found."), { code: "MINI_APP_NOT_FOUND", statusCode: 404 });
    if (record.status !== "active") {
      throw Object.assign(new Error("Archived mini apps cannot be debugged."), { code: "MINI_APP_ARCHIVED", statusCode: 409 });
    }
    if (record.revision !== parsed.expectedRevision) {
      throw Object.assign(new Error("Mini app changed since the expected revision."), {
        code: "MINI_APP_REVISION_CONFLICT",
        statusCode: 409,
      });
    }
    const binding = MiniAppDebugRequestBindingSchema.parse({
      instanceId,
      appId: record.id,
      revision: record.revision,
      frontendDigest: record.frontend.digest,
      ...(record.backend ? { backendDigest: record.backend.digest } : {}),
    });
    const existing = this.requestsByKey.get(requestKey(binding, requesterActorRef));
    if (existing && !TERMINAL_REQUEST_STATES.has(existing.state)) return this.projectRequest(existing);
    if (existing) this.requestsByKey.delete(requestKey(binding, requesterActorRef));
    const request = this.createRequest(binding, requesterActorRef, `host:${requesterActorRef}`, "host");
    this.publishRequest(request);
    return this.projectRequest(request);
  }

  request(requestRef: string) {
    this.prune();
    const request = this.requestsByRef.get(requestRef);
    return request ? this.projectRequest(request) : undefined;
  }

  /** Return only AI-owned requests the calling Control Plane may still approve or observe. */
  requestSnapshot(instanceId: string, controlPlaneId: string) {
    const caller = requireControlPlaneId(controlPlaneId);
    this.state.requireInstance(instanceId);
    this.prune();
    const now = this.now();
    const requests = [...this.requestsByRef.values()]
      .filter((request) => request.binding.instanceId === instanceId)
      .filter((request) => request.requesterKind === "ai-session")
      .filter((request) => request.controlPlaneId === undefined || request.controlPlaneId === caller)
      .filter((request) => !this.controlPlaneDenials.get(request.requestRef)?.has(caller))
      .filter((request) => !TERMINAL_REQUEST_STATES.has(request.state)
        || request.updatedAtMs + MINI_APP_DEBUG_REQUEST_TTL_MS > now)
      .sort((left, right) => right.updatedAtMs - left.updatedAtMs)
      .slice(0, 100)
      .map((request) => this.projectRequest(request));
    return MiniAppDebugRequestSnapshotSchema.parse({ instanceId, requests });
  }

  session(debugSessionRef: string) {
    this.prune();
    const session = this.sessionsByRef.get(debugSessionRef);
    return session ? this.projectSession(session) : undefined;
  }

  claim(
    instanceId: string,
    appId: string,
    input: unknown,
    hostActorRef: string,
    controlPlaneId: string,
  ): MiniAppDebugClaimResult {
    const parsed = MiniAppDebugClaimInputSchema.parse(input);
    const caller = requireControlPlaneId(controlPlaneId);
    this.state.requireInstance(instanceId);
    this.prune();
    const request = this.requireRequest(instanceId, appId, parsed.requestRef);
    if (request.state === "expired") throw this.debugError("MINI_APP_DEBUG_REQUEST_EXPIRED", "The mini app debug request expired.", 410);
    if (TERMINAL_REQUEST_STATES.has(request.state)) throw this.debugError("MINI_APP_DEBUG_REQUEST_CLOSED", "The mini app debug request is no longer active.", 409);
    if (request.controlPlaneId && request.controlPlaneId !== caller) {
      throw this.debugError(
        "MINI_APP_DEBUG_REQUEST_CLAIMED_BY_OTHER_CONTROL_PLANE",
        "Another Control Plane already claimed this debug request.",
        409,
      );
    }
    if (this.controlPlaneDenials.get(request.requestRef)?.has(caller)) {
      throw this.debugError(
        "MINI_APP_DEBUG_REQUEST_APPROVAL_DENIED",
        "This Control Plane already denied the debug request.",
        409,
      );
    }
    const sameHost = request.hostActorRef === hostActorRef && request.hostRef === parsed.hostRef;
    if (request.hostActorRef && !sameHost) {
      throw this.debugError("MINI_APP_DEBUG_REQUEST_ALREADY_CLAIMED", "Another Electron host already claimed this debug request.", 409);
    }
    if (!request.hostActorRef) {
      request.controlPlaneId = caller;
      request.hostActorRef = hostActorRef;
      request.hostRef = parsed.hostRef;
      request.state = "claimed";
      request.updatedAtMs = this.now();
      this.publishRequest(request);
    }
    return MiniAppDebugClaimResultSchema.parse({
      requestRef: request.requestRef,
      debugSessionRef: request.debugSessionRef,
      binding: request.binding,
      expiresAt: new Date(request.expiresAtMs).toISOString(),
    });
  }

  deny(
    instanceId: string,
    appId: string,
    requestRef: string,
    controlPlaneId: string,
  ): MiniAppDebugDenyResult {
    const caller = requireControlPlaneId(controlPlaneId);
    this.state.requireInstance(instanceId);
    this.prune();
    const request = this.requireRequest(instanceId, appId, requestRef);
    if (request.state === "expired") throw this.debugError("MINI_APP_DEBUG_REQUEST_EXPIRED", "The mini app debug request expired.", 410);
    if (TERMINAL_REQUEST_STATES.has(request.state)) {
      throw this.debugError("MINI_APP_DEBUG_REQUEST_CLOSED", "The mini app debug request is no longer active.", 409);
    }
    if (request.controlPlaneId && request.controlPlaneId !== caller) {
      throw this.debugError(
        "MINI_APP_DEBUG_REQUEST_CLAIMED_BY_OTHER_CONTROL_PLANE",
        "Another Control Plane already claimed this debug request.",
        409,
      );
    }
    if (request.state !== "pending") {
      throw this.debugError("MINI_APP_DEBUG_REQUEST_STATE_INVALID", "The debug request is no longer awaiting approval.", 409);
    }
    const denials = this.controlPlaneDenials.get(request.requestRef) ?? new Set<string>();
    denials.add(caller);
    this.controlPlaneDenials.set(request.requestRef, denials);
    this.publishRequest(request);
    return MiniAppDebugDenyResultSchema.parse({ requestRef: request.requestRef, denied: true });
  }

  async activate(
    instanceId: string,
    appId: string,
    input: unknown,
    hostActorRef: string,
    publicOrigin: string,
    controlPlaneId: string,
  ): Promise<MiniAppDebugSessionReady> {
    const parsed = MiniAppDebugSessionActivateInputSchema.parse(input);
    const caller = requireControlPlaneId(controlPlaneId);
    this.state.requireInstance(instanceId);
    this.prune();
    const request = this.requireRequest(instanceId, appId, parsed.requestRef);
    const ownerControlPlaneId = request.controlPlaneId;
    if (ownerControlPlaneId !== caller) {
      throw this.debugError("MINI_APP_DEBUG_CLAIM_FORBIDDEN", "The debug request belongs to another Control Plane.", 403);
    }
    if (request.debugSessionRef !== parsed.debugSessionRef) throw this.debugError("MINI_APP_DEBUG_SESSION_MISMATCH", "The debug session does not match the claimed request.", 409);
    if (request.hostActorRef !== hostActorRef) throw this.debugError("MINI_APP_DEBUG_CLAIM_FORBIDDEN", "The debug request was claimed by another host actor.", 403);
    const existingSession = this.sessionsByRef.get(request.debugSessionRef);
    if (existingSession) {
      if (TERMINAL_SESSION_STATES.has(existingSession.status)) {
        throw this.debugError("MINI_APP_DEBUG_SESSION_CLOSED", "The debug session is no longer active.", 410);
      }
      if (existingSession.targetRef !== parsed.targetRef) {
        throw this.debugError("MINI_APP_DEBUG_TARGET_CONFLICT", "The debug session is already bound to another target.", 409);
      }
      return this.sessionReady(existingSession);
    }
    const conflictingTarget = this.sessionsByTarget.get(parsed.targetRef);
    if (conflictingTarget) {
      throw this.debugError("MINI_APP_DEBUG_TARGET_CONFLICT", "The debug target is already bound to another debug session.", 409);
    }
    if (request.state !== "claimed" && request.state !== "opening") {
      if (request.state === "ready") {
        const existing = this.sessionsByRef.get(request.debugSessionRef);
        if (existing && existing.targetRef === parsed.targetRef) return this.sessionReady(existing);
      }
      throw this.debugError("MINI_APP_DEBUG_REQUEST_STATE_INVALID", "The debug request is not ready to activate.", 409);
    }
    const record = await this.repository.get(instanceId, appId);
    if (!record || record.status !== "active" || record.revision !== request.binding.revision || record.frontend.digest !== request.binding.frontendDigest) {
      this.revokeRequest(request, "MINI_APP_DEBUG_REVISION_CHANGED", "The mini app changed before the debug surface was activated.");
      throw this.debugError("MINI_APP_DEBUG_REVISION_CHANGED", "The mini app changed before the debug surface was activated.", 409);
    }
    const lease = await this.repository.opening(instanceId, appId, parsed.openingLeaseId);
    if (!lease) throw this.debugError("MINI_APP_DEBUG_LEASE_INVALID", "The opening lease is missing or expired.", 409);
    if (lease.revision !== request.binding.revision || lease.frontendDigest !== request.binding.frontendDigest) {
      throw this.debugError("MINI_APP_DEBUG_LEASE_INVALID", "The opening lease does not match the requested App revision.", 409);
    }
    const { binding: bridgeBinding, capabilities: bridgeCapabilities } = this.bridgeSessions.assertBridgeSessionBinding({
      instanceId,
      appId,
      sessionId: parsed.bridgeSessionId,
      viewId: parsed.viewId,
      revision: request.binding.revision,
      frontendDigest: request.binding.frontendDigest,
      actorRef: hostActorRef,
    });
    const origin = normalizePublicOrigin(publicOrigin);
    const now = this.now();
    const expiresAtMs = now + MINI_APP_DEBUG_ACCESS_TTL_MS;
    const sessionBinding = MiniAppDebugSessionBindingSchema.parse({
      ...request.binding,
      viewId: parsed.viewId,
      bridgeSessionId: parsed.bridgeSessionId,
      openingLeaseId: parsed.openingLeaseId,
      actorRef: hostActorRef,
    });
    const hostToken = this.createToken();
    const cdpToken = this.createToken();
    const targetRef = parsed.targetRef;
    const session: DebugSessionRecord = {
      debugSessionRef: parsed.debugSessionRef,
      targetRef,
      requestRef: request.requestRef,
      binding: sessionBinding,
      bridgeBinding,
      bridgeCapabilities,
      requesterActorRef: request.requesterActorRef,
      requesterSessionId: request.requesterSessionId,
      requesterKind: request.requesterKind,
      controlPlaneId: ownerControlPlaneId,
      hostRef: request.hostRef!,
      hostActorRef,
      status: "opening",
      createdAtMs: now,
      updatedAtMs: now,
      expiresAtMs,
      hostToken,
      cdpToken,
      hostRelayPath: `${this.debugBasePath(instanceId, appId)}/host/${encodeURIComponent(targetRef)}?token=${encodeURIComponent(hostToken)}`,
      cdpWebSocketUrl: `${this.websocketOrigin(origin)}${this.debugBasePath(instanceId, appId)}/cdp/${encodeURIComponent(targetRef)}?token=${encodeURIComponent(cdpToken)}`,
      sequence: 0,
      hostRegistered: false,
      closing: false,
    };
    this.sessionsByRef.set(session.debugSessionRef, session);
    this.sessionsByTarget.set(session.targetRef, session);
    request.state = "opening";
    request.updatedAtMs = now;
    request.expiresAtMs = expiresAtMs;
    request.targetRef = targetRef;
    this.scheduleRequestExpiry(request);
    this.scheduleSessionExpiry(session);
    this.publishRequest(request);
    this.publishSession(session);
    return this.sessionReady(session);
  }

  attachHostSocket(input: {
    instanceId: string;
    appId: string;
    targetRef: string;
    token: string;
    socket: MiniAppDebugSocket;
  }) {
    this.prune();
    const session = this.requireSessionByTarget(input.instanceId, input.appId, input.targetRef);
    if (session.hostToken !== input.token) throw this.debugError("MINI_APP_DEBUG_HOST_TOKEN_INVALID", "The mini app debug host token is invalid or expired.", 401);
    if (TERMINAL_SESSION_STATES.has(session.status)) throw this.debugError("MINI_APP_DEBUG_SESSION_CLOSED", "The mini app debug session is closed.", 410);
    if (session.hostSocket && session.hostSocket !== input.socket) {
      try { session.hostSocket.close(4001, "Replaced by a newer debug host connection."); } catch { /* best effort */ }
    }
    session.hostSocket = input.socket;
    session.hostRegistered = false;
    const onMessage = (raw: unknown) => {
      if (session.hostSocket !== input.socket || session.closing) return;
      this.handleHostMessage(session, raw);
    };
    const onClose = () => {
      if (session.hostSocket !== input.socket) return;
      session.hostSocket = undefined;
      session.hostRegistered = false;
      if (!session.closing) this.revokeSession(session, "MINI_APP_DEBUG_HOST_DISCONNECTED", "The Electron debug host disconnected.", false);
    };
    input.socket.on("message", onMessage);
    input.socket.on("close", onClose);
    input.socket.on("error", onClose);
  }

  attachCdpSocket(input: {
    instanceId: string;
    appId: string;
    targetRef: string;
    token: string;
    socket: MiniAppDebugSocket;
  }) {
    this.prune();
    const session = this.requireSessionByTarget(input.instanceId, input.appId, input.targetRef);
    if (session.cdpToken !== input.token) throw this.debugError("MINI_APP_DEBUG_CDP_TOKEN_INVALID", "The mini app CDP token is invalid or expired.", 401);
    if (session.status !== "ready" || !session.hostRegistered || !session.hostSocket) {
      throw this.debugError("MINI_APP_DEBUG_TARGET_NOT_READY", "The mini app debug target is not ready.", 409);
    }
    if (session.agentSocket && session.agentSocket !== input.socket) {
      try { session.agentSocket.close(4000, "Replaced by a newer CDP client."); } catch { /* best effort */ }
    }
    session.agentSocket = input.socket;
    this.sendAgent(session, {
      type: "hello",
      protocolVersion: MINI_APP_DEBUG_PROTOCOL_VERSION,
      debugSessionRef: session.debugSessionRef,
      targetRef: session.targetRef,
      profile: MINI_APP_DEBUG_PROFILE,
    });
    const onMessage = (raw: unknown) => {
      if (session.agentSocket !== input.socket || session.closing) return;
      this.handleAgentMessage(session, raw);
    };
    const onClose = () => {
      if (session.agentSocket === input.socket) session.agentSocket = undefined;
    };
    input.socket.on("message", onMessage);
    input.socket.on("close", onClose);
    input.socket.on("error", onClose);
  }

  closeSession(debugSessionRef: string, reason = "closed", hostActorRef?: string, controlPlaneId?: string) {
    this.prune();
    const session = this.sessionsByRef.get(debugSessionRef);
    if (!session) return false;
    if (controlPlaneId !== undefined && session.controlPlaneId !== requireControlPlaneId(controlPlaneId)) {
      throw this.debugError("MINI_APP_DEBUG_SESSION_FORBIDDEN", "The mini app debug session belongs to another Control Plane.", 403);
    }
    if (hostActorRef && session.hostActorRef !== hostActorRef) {
      throw this.debugError("MINI_APP_DEBUG_SESSION_FORBIDDEN", "The mini app debug session belongs to another host actor.", 403);
    }
    this.revokeSession(session, "MINI_APP_DEBUG_SESSION_CLOSED", `The mini app debug session was ${reason}.`, false);
    return true;
  }

  revokeApp(instanceId: string, appId: string) {
    for (const session of [...this.sessionsByRef.values()]) {
      if (session.binding.instanceId !== instanceId || session.binding.appId !== appId) continue;
      this.revokeSession(session, "MINI_APP_DEBUG_REVISION_CHANGED", "The mini app changed, so the debug target was revoked.");
    }
    for (const request of [...this.requestsByRef.values()]) {
      if (request.binding.instanceId !== instanceId || request.binding.appId !== appId) continue;
      this.revokeRequest(request, "MINI_APP_DEBUG_REVISION_CHANGED", "The mini app changed, so the debug request was revoked.");
    }
  }

  revokeInstance(instanceId: string, code = "MINI_APP_DEBUG_INSTANCE_UNAVAILABLE") {
    const message = "The controlled instance is no longer available for mini app debugging.";
    for (const session of [...this.sessionsByRef.values()]) {
      if (session.binding.instanceId !== instanceId) continue;
      this.revokeSession(session, code, message);
    }
    for (const request of [...this.requestsByRef.values()]) {
      if (request.binding.instanceId !== instanceId) continue;
      this.revokeRequest(request, code, message);
    }
  }

  /** Revoke only debug state created by AI Sessions that are no longer live. */
  revokeAiSessions(instanceId: string, sessionIds: readonly string[]) {
    if (sessionIds.length === 0) return;
    const closed = new Set(sessionIds);
    this.prune();
    for (const session of [...this.sessionsByRef.values()]) {
      if (session.binding.instanceId === instanceId && closed.has(session.requesterSessionId)) {
        this.revokeSession(
          session,
          "MINI_APP_DEBUG_SESSION_CLOSED",
          "The AI Session for this mini app debug target was closed.",
        );
      }
    }
    for (const request of [...this.requestsByRef.values()]) {
      if (request.binding.instanceId === instanceId && closed.has(request.requesterSessionId)) {
        this.revokeRequest(
          request,
          "MINI_APP_DEBUG_REQUEST_CLOSED",
          "The AI Session for this mini app debug request was closed.",
        );
      }
    }
  }

  /**
   * Reconcile against an authoritative AI Session snapshot. This catches a
   * session that closed while the instance event stream was reconnecting.
   */
  reconcileAiSessions(instanceId: string, sessionIds: readonly string[]) {
    const live = new Set(sessionIds);
    this.prune();
    for (const session of [...this.sessionsByRef.values()]) {
      if (
        session.binding.instanceId === instanceId
        && session.requesterKind === "ai-session"
        && !live.has(session.requesterSessionId)
      ) {
        this.revokeSession(
          session,
          "MINI_APP_DEBUG_SESSION_CLOSED",
          "The AI Session for this mini app debug target was closed.",
        );
      }
    }
    for (const request of [...this.requestsByRef.values()]) {
      if (
        request.binding.instanceId === instanceId
        && request.requesterKind === "ai-session"
        && !live.has(request.requesterSessionId)
      ) {
        this.revokeRequest(
          request,
          "MINI_APP_DEBUG_REQUEST_CLOSED",
          "The AI Session for this mini app debug request was closed.",
        );
      }
    }
  }

  /** Keep the instance event stream open while an AI-owned debug request is live. */
  wantsInstanceEvents(instanceId: string) {
    for (const request of this.requestsByRef.values()) {
      if (
        request.binding.instanceId === instanceId
        && request.requesterKind === "ai-session"
        && !TERMINAL_REQUEST_STATES.has(request.state)
      ) {
        return true;
      }
    }
    return false;
  }

  prune() {
    const now = this.now();
    for (const request of [...this.requestsByRef.values()]) {
      if (request.expiresAtMs > now || TERMINAL_REQUEST_STATES.has(request.state)) continue;
      this.revokeRequest(request, "MINI_APP_DEBUG_REQUEST_EXPIRED", "The mini app debug request expired.", true);
    }
    for (const session of [...this.sessionsByRef.values()]) {
      if (session.expiresAtMs > now || TERMINAL_SESSION_STATES.has(session.status)) continue;
      this.revokeSession(session, "MINI_APP_DEBUG_SESSION_EXPIRED", "The mini app debug session expired.", true);
    }
  }

  private createRequest(
    binding: MiniAppDebugRequestBinding,
    requesterActorRef: string,
    requesterSessionId: string,
    requesterKind: "ai-session" | "host",
  ) {
    const now = this.now();
    const request: DebugRequestRecord = {
      requestRef: this.createRef("mini_app_debug_request"),
      binding,
      requesterActorRef,
      requesterSessionId,
      requesterKind,
      state: "pending",
      createdAtMs: now,
      updatedAtMs: now,
      expiresAtMs: now + MINI_APP_DEBUG_REQUEST_TTL_MS,
      debugSessionRef: this.createRef("mini_app_debug_session"),
    };
    this.requestsByRef.set(request.requestRef, request);
    this.requestsByKey.set(requestKey(binding, requesterActorRef), request);
    this.scheduleRequestExpiry(request);
    this.notifyInstanceEventDemandChanged();
    return request;
  }

  private projectAccess(request: DebugRequestRecord): MiniAppDebugAccessResult {
    if (request.state === "ready") {
      const session = this.sessionsByRef.get(request.debugSessionRef);
      if (session?.status === "ready") {
        return MiniAppDebugAccessResultSchema.parse({
          status: "ready",
          requestRef: request.requestRef,
          debugSessionRef: session.debugSessionRef,
          targetRef: session.targetRef,
          appId: session.binding.appId,
          revision: session.binding.revision,
          cdpWebSocketUrl: session.cdpWebSocketUrl,
          token: session.cdpToken,
          expiresAt: new Date(session.expiresAtMs).toISOString(),
          protocolVersion: MINI_APP_DEBUG_PROTOCOL_VERSION,
          profile: MINI_APP_DEBUG_PROFILE,
        });
      }
    }
    if (request.state === "expired") {
      return MiniAppDebugAccessResultSchema.parse({
        status: "expired",
        requestRef: request.requestRef,
        code: request.failure?.code || "MINI_APP_DEBUG_REQUEST_EXPIRED",
        message: request.failure?.message || "The mini app debug request expired.",
      });
    }
    if (TERMINAL_REQUEST_STATES.has(request.state)) {
      return MiniAppDebugAccessResultSchema.parse({
        status: "failed",
        requestRef: request.requestRef,
        code: request.failure?.code || "MINI_APP_DEBUG_REQUEST_CLOSED",
        message: request.failure?.message || "The mini app debug request is no longer active.",
        retryable: false,
      });
    }
    return MiniAppDebugAccessResultSchema.parse({
      status: "pending",
      requestRef: request.requestRef,
      expiresAt: new Date(request.expiresAtMs).toISOString(),
      message: request.state === "claimed" || request.state === "opening"
        ? "The Electron debug host is opening the mini app."
        : "Waiting for an Electron debug host to open the mini app.",
    });
  }

  private async waitForAccess(request: DebugRequestRecord) {
    if (this.accessWaitMs === 0 || requestAccessSettled(request.state)) return;
    const deadline = Date.now() + Math.min(this.accessWaitMs, Math.max(0, request.expiresAtMs - this.now()));
    while (!requestAccessSettled(request.state)) {
      const remainingMs = Math.min(deadline - Date.now(), request.expiresAtMs - this.now());
      if (remainingMs <= 0) return;
      await new Promise<void>((resolve) => {
        const waiters = this.requestWaiters.get(request.requestRef) ?? new Set<() => void>();
        this.requestWaiters.set(request.requestRef, waiters);
        const finish = () => {
          clearTimeout(timer);
          waiters.delete(finish);
          if (waiters.size === 0 && this.requestWaiters.get(request.requestRef) === waiters) {
            this.requestWaiters.delete(request.requestRef);
          }
          resolve();
        };
        const timer = setTimeout(finish, remainingMs);
        timer.unref?.();
        waiters.add(finish);
      });
    }
  }

  private notifyRequestWaiters(requestRef: string) {
    for (const finish of [...(this.requestWaiters.get(requestRef) ?? [])]) finish();
  }

  private projectRequest(request: DebugRequestRecord): MiniAppDebugRequest {
    return MiniAppDebugRequestSchema.parse({
      requestRef: request.requestRef,
      binding: request.binding,
      ...(request.controlPlaneId ? { controlPlaneId: request.controlPlaneId } : {}),
      state: request.state,
      createdAt: new Date(request.createdAtMs).toISOString(),
      updatedAt: new Date(request.updatedAtMs).toISOString(),
      expiresAt: new Date(request.expiresAtMs).toISOString(),
      ...(request.debugSessionRef ? { debugSessionRef: request.debugSessionRef } : {}),
      ...(request.targetRef ? { targetRef: request.targetRef } : {}),
    });
  }

  private projectSession(session: DebugSessionRecord): MiniAppDebugSession {
    return MiniAppDebugSessionSchema.parse({
      debugSessionRef: session.debugSessionRef,
      targetRef: session.targetRef,
      controlPlaneId: session.controlPlaneId,
      binding: session.binding,
      status: session.status,
      createdAt: new Date(session.createdAtMs).toISOString(),
      updatedAt: new Date(session.updatedAtMs).toISOString(),
      expiresAt: new Date(session.expiresAtMs).toISOString(),
    });
  }

  private sessionReady(session: DebugSessionRecord): MiniAppDebugSessionReady {
    const host: MiniAppDebugHostRegistration = {
      hostToken: session.hostToken,
      hostRelayPath: session.hostRelayPath,
      expiresAt: new Date(session.expiresAtMs).toISOString(),
    };
    return MiniAppDebugSessionReadySchema.parse({
      debugSession: this.projectSession(session),
      host,
      cdpWebSocketUrl: session.cdpWebSocketUrl,
      cdpToken: session.cdpToken,
    });
  }

  private handleHostMessage(session: DebugSessionRecord, raw: unknown) {
    const bytes = Buffer.isBuffer(raw) ? raw : Buffer.from(String(raw));
    if (bytes.byteLength > MINI_APP_DEBUG_MAX_CDP_MESSAGE_BYTES) {
      this.revokeSession(session, "MINI_APP_DEBUG_MESSAGE_TOO_LARGE", "The debug host sent an oversized message.");
      return;
    }
    let message;
    try {
      message = MiniAppDebugHostClientMessageSchema.parse(JSON.parse(bytes.toString("utf8")));
    } catch {
      this.sendHostError(session, "MINI_APP_DEBUG_HOST_MESSAGE_INVALID", "The debug host message is invalid.");
      return;
    }
    if (!session.hostRegistered) {
      if (message.type !== "register" || message.debugSessionRef !== session.debugSessionRef || message.targetRef !== session.targetRef) {
        this.revokeSession(session, "MINI_APP_DEBUG_HOST_REGISTRATION_INVALID", "The debug host did not register the expected target.");
        return;
      }
      session.hostRegistered = true;
      session.status = "ready";
      session.updatedAtMs = this.now();
      const request = this.requestsByRef.get(session.requestRef);
      if (request) {
        request.state = "ready";
        request.updatedAtMs = session.updatedAtMs;
        request.expiresAtMs = session.expiresAtMs;
        request.targetRef = session.targetRef;
        this.publishRequest(request);
      }
      this.publishSession(session);
      this.sendHost(session, {
        type: "ready",
        debugSessionRef: session.debugSessionRef,
        targetRef: session.targetRef,
        protocolVersion: MINI_APP_DEBUG_PROTOCOL_VERSION,
        profile: MINI_APP_DEBUG_PROFILE,
      });
      return;
    }
    if (message.type === "bridge-request") {
      if (message.requestId !== message.request.requestId) {
        this.sendHostError(session, "MINI_APP_DEBUG_BRIDGE_REQUEST_INVALID", "The Bridge request id does not match its envelope.");
        return;
      }
      void this.executeBridgeRequest(session, message.request).then((response) => {
        if (TERMINAL_SESSION_STATES.has(session.status) || session.closing) return;
        this.sendHost(session, { type: "bridge-response", requestId: message.requestId, response });
      });
      return;
    }
    if (message.type === "event") {
      if (!supportsMiniAppDebugCdpMethod(message.method)) return;
      this.sendAgent(session, {
        type: "event",
        sequence: session.sequence++,
        debugSessionRef: session.debugSessionRef,
        targetRef: session.targetRef,
        method: message.method,
        ...(message.params === undefined ? {} : { params: message.params }),
      });
      return;
    }
    if (message.type === "response") {
      this.sendAgent(session, {
        type: "response",
        id: message.id,
        ...(message.error ? { error: message.error } : { result: message.result ?? {} }),
      });
      return;
    }
    if (message.type === "close") {
      this.revokeSession(session, "MINI_APP_DEBUG_SESSION_CLOSED", message.reason || "The debug host closed the target.", false);
    }
  }

  private handleAgentMessage(session: DebugSessionRecord, raw: unknown) {
    const bytes = Buffer.isBuffer(raw) ? raw : Buffer.from(String(raw));
    if (bytes.byteLength > MINI_APP_DEBUG_MAX_CDP_MESSAGE_BYTES) {
      this.revokeSession(session, "MINI_APP_DEBUG_MESSAGE_TOO_LARGE", "The CDP client sent an oversized message.");
      return;
    }
    let value: unknown;
    try {
      value = JSON.parse(bytes.toString("utf8"));
    } catch {
      this.sendAgentError(session, null, -32700, "MINI_APP_DEBUG_CDP_PARSE_ERROR", "Parse error");
      return;
    }
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      this.sendAgentError(session, null, -32600, "MINI_APP_DEBUG_CDP_INVALID_REQUEST", "Invalid request");
      return;
    }
    const input = value as Record<string, unknown>;
    const inputId = typeof input.id === "number" && Number.isInteger(input.id) && input.id >= 0 ? input.id : undefined;
    if (input.type !== undefined && input.type !== "command") {
      this.sendAgentError(session, inputId ?? null, -32600, "MINI_APP_DEBUG_CDP_INVALID_REQUEST", "Only CDP commands are accepted.");
      return;
    }
    if (inputId === undefined) {
      this.sendAgentError(session, null, -32600, "MINI_APP_DEBUG_CDP_INVALID_REQUEST", "A CDP command id is required.");
      return;
    }
    if (typeof input.method !== "string") {
      this.sendAgentError(session, inputId, -32600, "MINI_APP_DEBUG_CDP_INVALID_REQUEST", "A CDP method is required.");
      return;
    }
    const command = MiniAppDebugCdpCommandSchema.safeParse({
      type: "command",
      id: inputId,
      method: input.method,
      ...(input.params === undefined ? {} : { params: input.params }),
      debugSessionRef: input.debugSessionRef ?? (input.type === undefined ? session.debugSessionRef : undefined),
      targetRef: input.targetRef ?? (input.type === undefined ? session.targetRef : undefined),
    });
    if (!command.success) {
      this.sendAgentError(session, inputId, -32600, "MINI_APP_DEBUG_CDP_INVALID_REQUEST", "The CDP command envelope is invalid.");
      return;
    }
    if (command.data.debugSessionRef !== session.debugSessionRef) {
      this.sendAgentError(session, inputId, -32602, "MINI_APP_DEBUG_SESSION_MISMATCH", "The CDP command targets another debug session.");
      return;
    }
    if (command.data.targetRef !== session.targetRef) {
      this.sendAgentError(session, inputId, -32602, "MINI_APP_DEBUG_TARGET_MISMATCH", "The CDP command targets another debug target.");
      return;
    }
    let normalizedMethod: string;
    try {
      normalizedMethod = assertMiniAppDebugCdpMethod(command.data.method);
    } catch {
      this.sendAgentError(session, inputId, -32601, "MINI_APP_DEBUG_CDP_METHOD_DENIED", "The CDP method is outside the Mini App debug profile.");
      return;
    }
    if (!session.hostRegistered || !session.hostSocket) {
      this.sendAgentError(session, inputId, -32000, "MINI_APP_DEBUG_TARGET_NOT_READY", "The mini app debug target is not ready.");
      return;
    }
    this.sendHost(session, {
      type: "command",
      id: inputId,
      method: normalizedMethod,
      ...(command.data.params === undefined ? {} : { params: command.data.params }),
    });
  }

  private sendHost(session: DebugSessionRecord, message: unknown) {
    try { session.hostSocket?.send(JSON.stringify(MiniAppDebugHostServerMessageSchema.parse(message))); } catch { /* detached hosts are pruned by their close event */ }
  }

  private sendAgent(session: DebugSessionRecord, message: MiniAppDebugCdpServerMessage) {
    try {
      const outgoing = JSON.stringify(MiniAppDebugCdpServerMessageSchema.parse(message));
      const bytes = Buffer.byteLength(outgoing, "utf8");
      if (bytes > MINI_APP_DEBUG_MAX_CDP_MESSAGE_BYTES) {
        this.revokeSession(session, "MINI_APP_DEBUG_MESSAGE_TOO_LARGE", "The CDP event exceeded the debug message limit.");
        return;
      }
      session.agentSocket?.send(outgoing);
    } catch { /* detached agents are pruned by their close event */ }
  }

  private async executeBridgeRequest(session: DebugSessionRecord, request: MiniAppSdkRequest): Promise<MiniAppSdkResponse> {
    const response = (result: unknown) => MiniAppSdkResponseSchema.parse({
      channel: MINI_APP_SDK_CHANNEL,
      version: MINI_APP_SDK_CHANNEL_VERSION,
      type: "response",
      requestId: request.requestId,
      ok: true,
      result: result === undefined ? null : result,
    });
    const failure = (error: MiniAppError) => MiniAppSdkResponseSchema.parse({
      channel: MINI_APP_SDK_CHANNEL,
      version: MINI_APP_SDK_CHANNEL_VERSION,
      type: "response",
      requestId: request.requestId,
      ok: false,
      error: {
        code: error.code,
        message: String(error.message || "The mini app Bridge request failed.").slice(0, 4_000),
        retryable: error.retryable === true,
        ...(error.path ? { path: String(error.path).slice(0, 1_024) } : {}),
      },
    });
    if (!this.bridgeOperations) {
      return failure({ code: "bridge_request_failed", message: "The mini app Bridge is unavailable for this debug session.", retryable: false });
    }
    const capabilities = session.bridgeCapabilities;
    if (request.operation === "backend.invoke" && !capabilities.invoke
      || request.operation === "backend.cancel" && !capabilities.cancel
      || request.operation === "backend.catalog" && !capabilities.catalog) {
      return failure({ code: "capability_denied", message: `Bridge operation ${request.operation} is not granted for this view.`, retryable: false });
    }
    try {
      if (request.operation === "backend.invoke") {
        const input = MiniAppBridgeInvokeInputSchema.parse({ requestId: request.requestId, ...request.payload });
        return this.executeBackendInvoke(session, input, response, failure);
      }
      if (request.operation === "backend.cancel") {
        const input = MiniAppBridgeCancelInputSchema.parse(request.payload);
        return response(await this.bridgeOperations.cancel(session.binding.instanceId, session.binding.appId, session.bridgeBinding, input));
      }
      return response(await this.bridgeOperations.catalog(session.binding.instanceId, session.binding.appId, session.bridgeBinding));
    } catch (error) {
      const record = error && typeof error === "object" ? error as { message?: unknown; code?: unknown } : {};
      return failure({
        code: typeof record.code === "string" && record.code ? record.code as MiniAppError["code"] : "bridge_request_failed",
        message: typeof record.message === "string" ? record.message : "The mini app Bridge request failed.",
        retryable: false,
      });
    }
  }

  private async executeBackendInvoke(
    session: DebugSessionRecord,
    input: MiniAppBridgeInvokeInput,
    response: (result: unknown) => MiniAppSdkResponse,
    failure: (error: MiniAppError) => MiniAppSdkResponse,
  ): Promise<MiniAppSdkResponse> {
    const started = Date.now();
    const startedAt = new Date(started).toISOString();
    const inputBytes = jsonByteLength(input);
    this.sendInvocationTrace(session, {
      phase: "start",
      requestId: input.requestId,
      method: input.method,
      at: startedAt,
      inputBytes,
    });
    try {
      const result = this.bridgeOperations?.invokeDebug
        ? await this.bridgeOperations.invokeDebug(session.binding.instanceId, session.binding.appId, session.bridgeBinding, input)
        : {
          outcome: await this.bridgeOperations!.invoke(session.binding.instanceId, session.binding.appId, session.bridgeBinding, input),
          trace: EMPTY_DEBUG_TRACE,
        };
      const outcome = result.outcome;
      const succeeded = outcome.ok === true;
      const error = succeeded ? undefined : (outcome as unknown as { error: MiniAppError }).error;
      const resultBytes = succeeded
        ? jsonByteLength((outcome as unknown as { result: unknown }).result)
        : jsonByteLength(error);
      this.sendInvocationTrace(session, {
        phase: "end",
        requestId: input.requestId,
        method: input.method,
        at: new Date().toISOString(),
        durationMs: Math.max(0, Date.now() - started),
        ok: !error,
        inputBytes,
        resultBytes,
        ...(error ? { errorCode: error.code } : {}),
        ...result.trace,
      });
      if (!succeeded) return failure(error!);
      return response((outcome as unknown as { result: unknown }).result);
    } catch (cause) {
      const record = cause && typeof cause === "object" ? cause as { code?: unknown; message?: unknown; stack?: unknown } : {};
      this.sendInvocationTrace(session, {
        phase: "end",
        requestId: input.requestId,
        method: input.method,
        at: new Date().toISOString(),
        durationMs: Math.max(0, Date.now() - started),
        ok: false,
        inputBytes,
        resultBytes: 0,
        errorCode: typeof record.code === "string" && record.code ? record.code : "bridge_request_failed",
        ...(typeof record.stack === "string" ? { errorStack: record.stack.slice(0, 8_000) } : {}),
        ...EMPTY_DEBUG_TRACE,
      });
      throw cause;
    }
  }

  private sendInvocationTrace(session: DebugSessionRecord, trace: MiniAppDebugInvocationTrace) {
    const parsed = MiniAppDebugInvocationTraceSchema.parse(trace);
    this.sendHost(session, { type: "trace", trace: parsed });
    if (!session.agentSocket) return;
    this.sendAgent(session, {
      type: "event",
      sequence: session.sequence++,
      debugSessionRef: session.debugSessionRef,
      targetRef: session.targetRef,
      method: MINI_APP_DEBUG_TRACE_METHOD,
      params: parsed,
    });
  }

  private sendHostError(session: DebugSessionRecord, code: string, message: string) {
    try { session.hostSocket?.send(JSON.stringify({ type: "revoked", code, message })); } catch { /* best effort */ }
  }

  private sendAgentError(session: DebugSessionRecord, id: number | null, code: number, data: string, message: string) {
    if (id === null) {
      this.sendAgent(session, { type: "error", code: data, message });
      return;
    }
    this.sendAgent(session, { type: "response", id, error: { code, message, data } });
  }

  private requireRequest(instanceId: string, appId: string, requestRef: string) {
    const request = this.requestsByRef.get(requestRef);
    if (!request || request.binding.instanceId !== instanceId || request.binding.appId !== appId) {
      throw this.debugError("MINI_APP_DEBUG_REQUEST_NOT_FOUND", "The mini app debug request was not found.", 404);
    }
    return request;
  }

  private requireSessionByTarget(instanceId: string, appId: string, targetRef: string) {
    const session = this.sessionsByTarget.get(targetRef);
    if (!session || session.binding.instanceId !== instanceId || session.binding.appId !== appId) {
      throw this.debugError("MINI_APP_DEBUG_TARGET_NOT_FOUND", "The mini app debug target was not found.", 404);
    }
    return session;
  }

  private revokeRequest(request: DebugRequestRecord, code: string, message: string, expired = false) {
    if (request.expiryTimer) clearTimeout(request.expiryTimer);
    request.expiryTimer = undefined;
    request.failure = { code, message };
    request.state = expired ? "expired" : "revoked";
    request.updatedAtMs = this.now();
    this.controlPlaneDenials.delete(request.requestRef);
    const key = requestKey(request.binding, request.requesterActorRef);
    if (this.requestsByKey.get(key) === request) this.requestsByKey.delete(key);
    this.publishRequest(request);
    const session = this.sessionsByRef.get(request.debugSessionRef);
    if (session && !TERMINAL_SESSION_STATES.has(session.status)) this.revokeSession(session, code, message, expired);
    this.notifyInstanceEventDemandChanged();
  }

  private revokeSession(session: DebugSessionRecord, code: string, message: string, expired = false) {
    if (TERMINAL_SESSION_STATES.has(session.status) || session.closing) return;
    session.closing = true;
    if (session.expiryTimer) clearTimeout(session.expiryTimer);
    session.expiryTimer = undefined;
    session.status = expired ? "expired" : "revoked";
    session.updatedAtMs = this.now();
    const request = this.requestsByRef.get(session.requestRef);
    if (request && !TERMINAL_REQUEST_STATES.has(request.state)) {
      request.failure = { code, message };
      request.state = expired ? "expired" : "revoked";
      request.updatedAtMs = session.updatedAtMs;
      if (request.expiryTimer) clearTimeout(request.expiryTimer);
      request.expiryTimer = undefined;
      this.publishRequest(request);
    }
    this.sendHost(session, { type: "revoked", code, message });
    this.sendAgent(session, { type: "revoked", code, message });
    try { session.hostSocket?.close(4001, message.slice(0, 120)); } catch { /* best effort */ }
    try { session.agentSocket?.close(4001, message.slice(0, 120)); } catch { /* best effort */ }
    session.hostSocket = undefined;
    session.agentSocket = undefined;
    this.sessionsByTarget.delete(session.targetRef);
    this.publishSession(session);
    if (this.closeBridge) {
      void this.closeBridge({
        instanceId: session.binding.instanceId,
        appId: session.binding.appId,
        binding: session.bridgeBinding,
      }).catch(() => undefined);
    }
    session.closing = false;
    this.notifyInstanceEventDemandChanged();
  }

  private notifyInstanceEventDemandChanged() {
    try {
      this.onInstanceEventDemandChanged?.();
    } catch {
      // Event transport reconciliation is best effort; debug state remains authoritative here.
    }
  }

  private scheduleRequestExpiry(request: DebugRequestRecord) {
    if (request.expiryTimer) clearTimeout(request.expiryTimer);
    request.expiryTimer = setTimeout(() => {
      if (TERMINAL_REQUEST_STATES.has(request.state)) return;
      this.revokeRequest(request, "MINI_APP_DEBUG_REQUEST_EXPIRED", "The mini app debug request expired.", true);
    }, Math.max(0, request.expiresAtMs - this.now()));
    request.expiryTimer.unref?.();
  }

  private scheduleSessionExpiry(session: DebugSessionRecord) {
    if (session.expiryTimer) clearTimeout(session.expiryTimer);
    session.expiryTimer = setTimeout(() => {
      if (TERMINAL_SESSION_STATES.has(session.status)) return;
      this.revokeSession(session, "MINI_APP_DEBUG_SESSION_EXPIRED", "The mini app debug session expired.", true);
    }, Math.max(0, session.expiresAtMs - this.now()));
    session.expiryTimer.unref?.();
  }

  private publishRequest(request: DebugRequestRecord) {
    this.publish({
      type: "mini-app.debug.request.changed",
      requestRef: request.requestRef,
      instanceId: request.binding.instanceId,
      appId: request.binding.appId,
      revision: request.binding.revision,
      state: request.state,
      expiresAt: new Date(request.expiresAtMs).toISOString(),
    });
    this.notifyRequestWaiters(request.requestRef);
  }

  private publishSession(session: DebugSessionRecord) {
    this.publish({
      type: "mini-app.debug.session.changed",
      debugSessionRef: session.debugSessionRef,
      targetRef: session.targetRef,
      instanceId: session.binding.instanceId,
      appId: session.binding.appId,
      revision: session.binding.revision,
      status: session.status,
      expiresAt: new Date(session.expiresAtMs).toISOString(),
    });
  }

  private debugBasePath(instanceId: string, appId: string) {
    return `/api/controlled-instances/${encodeURIComponent(instanceId)}/mini-apps/${encodeURIComponent(appId)}/debug`;
  }

  private websocketOrigin(origin: string) {
    const url = new URL(origin);
    url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
    return url.origin;
  }

  private debugError(code: string, message: string, statusCode: number) {
    return Object.assign(new Error(message), { code, statusCode });
  }
}

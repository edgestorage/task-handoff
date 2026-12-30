import {
  createThMiniAppBridgePortHost,
  type ControlPlaneThMiniAppsApi,
} from "@task-handoff/control-plane-client";
import type { ThMiniAppDebugSessionReady } from "@task-handoff/protocol/th-mini-app-debug";

export type ThMiniAppRenderMode = "iframe" | "electron-debug";
export type ThMiniAppSurfacePhase = "loading" | "ready" | "error";
export type ThMiniAppDebugSurfaceStatus = "preparing" | "connecting" | "ready" | "revoked" | "error";

export type ThMiniAppDebugSurface = {
  surfaceRef: string;
  partition: string;
  targetRef: string;
  debugSessionRef: string;
  status: ThMiniAppDebugSurfaceStatus;
};

export type ThMiniAppSurfaceSnapshot = {
  phase: ThMiniAppSurfacePhase;
  entryDocumentUrl: string;
  error: string;
  leaseId: string;
  bridgeSessionId: string;
  renderMode: ThMiniAppRenderMode;
  debugSurface?: ThMiniAppDebugSurface;
};

export type ThMiniAppSurfaceBinding = {
  instanceId: string;
  appId: string;
  appRevision: number;
  frontendDigest: string;
};

export type ThMiniAppDebugRequestRef = {
  requestRef: string;
  debugSessionRef: string;
};

export type ThMiniAppDebugHostAdapter = {
  prepareSurface(input: {
    instanceId: string;
    appId: string;
    entryDocumentUrl: string;
  }): Promise<{ ok: boolean; code?: string; message?: string; surfaceRef?: string; partition?: string }>;
  registerTarget(input: {
    surfaceRef: string;
    debugSessionRef: string;
    targetRef: string;
    hostRelayPath: string;
    handshakeNonce: string;
  }): Promise<{ ok: boolean; code?: string; message?: string }>;
  releaseSurface(surfaceRef: string): Promise<unknown>;
  openDevTools(surfaceRef: string): Promise<{ ok: boolean; code?: string; message?: string }>;
};

type ThMiniAppSurfaceApi = Pick<
  ControlPlaneThMiniAppsApi,
  "acquireOpening" | "renewOpening" | "releaseOpening" | "createBridgeSession" | "closeBridgeSession" | "authorizeEntryDocument"
  | "invokeBridge" | "cancelBridge" | "catalogBridge" | "activateDebugSession" | "closeDebugSession"
>;

type ThMiniAppBridgeHost = ReturnType<typeof createThMiniAppBridgePortHost>;
type ThMiniAppBridgeHostOptions = Parameters<typeof createThMiniAppBridgePortHost>[0];

export type ThMiniAppSurfaceControllerOptions = {
  api: ThMiniAppSurfaceApi;
  binding: () => ThMiniAppSurfaceBinding;
  navigationBlockedMessage: string;
  formatError?: (cause: unknown) => string;
  createId: () => string;
  resolveEntryDocumentUrl: (url: string) => string;
  renderMode?: () => ThMiniAppRenderMode;
  requiresAgentChannel?: () => boolean;
  sessionHost?: () => ThMiniAppBridgeHostOptions["aiSession"];
  debugRequest?: () => ThMiniAppDebugRequestRef | undefined;
  debugHost?: ThMiniAppDebugHostAdapter;
  onChange?: (snapshot: ThMiniAppSurfaceSnapshot) => void;
  createBridgeHost?: (options: ThMiniAppBridgeHostOptions) => ThMiniAppBridgeHost;
  renewIntervalMs?: number;
  setInterval?: typeof globalThis.setInterval;
  clearInterval?: typeof globalThis.clearInterval;
};

const EMPTY_SNAPSHOT: ThMiniAppSurfaceSnapshot = Object.freeze({
  phase: "loading",
  entryDocumentUrl: "",
  error: "",
  leaseId: "",
  bridgeSessionId: "",
  renderMode: "iframe",
});

function errorMessage(cause: unknown) {
  return cause instanceof Error ? cause.message : String(cause);
}

/**
 * Owns the non-visual TH App lifecycle shared by every render host. Hosts only
 * render the authorized document and forward frame-originated messages.
 */
export function createThMiniAppSurfaceController(options: ThMiniAppSurfaceControllerOptions) {
  const createBridgeHost = options.createBridgeHost ?? createThMiniAppBridgePortHost;
  const scheduleInterval = options.setInterval ?? globalThis.setInterval;
  const cancelInterval = options.clearInterval ?? globalThis.clearInterval;
  const renewIntervalMs = options.renewIntervalMs ?? 60_000;
  const bridgeViewId = `th-mini-app-view-${options.createId()}`;
  let leaseId = "";
  let leaseTimer: ReturnType<typeof globalThis.setInterval> | undefined;
  let bridgeSessionId = "";
  let bridgeHost: ThMiniAppBridgeHost | undefined;
  let handshakeNonce = "";
  let debugSessionRef = "";
  let debugTargetRef = "";
  let debugHostRelayPath = "";
  let debugSurfaceRef = "";
  let debugRegistered = false;
  let loadGeneration = 0;
  let frameLoaded = false;
  let disposed = false;
  let snapshot: ThMiniAppSurfaceSnapshot = { ...EMPTY_SNAPSHOT, renderMode: options.renderMode?.() ?? "iframe" };

  function publish(patch: Partial<ThMiniAppSurfaceSnapshot>) {
    snapshot = Object.freeze({ ...snapshot, ...patch });
    options.onChange?.(snapshot);
  }

  function debugMode() {
    return (options.renderMode?.() ?? "iframe") === "electron-debug";
  }

  async function releaseOpening(instanceId: string, appId: string, openingLeaseId: string) {
    if (!openingLeaseId) return;
    await options.api.releaseOpening(instanceId, appId, openingLeaseId).catch(() => undefined);
  }

  async function releaseLease() {
    if (leaseTimer !== undefined) cancelInterval(leaseTimer);
    leaseTimer = undefined;
    const currentLease = leaseId;
    leaseId = "";
    if (!currentLease) return;
    const binding = options.binding();
    await releaseOpening(binding.instanceId, binding.appId, currentLease);
  }

  async function abandonLease(openingLeaseId: string) {
    if (leaseId === openingLeaseId) {
      if (leaseTimer !== undefined) cancelInterval(leaseTimer);
      leaseTimer = undefined;
      leaseId = "";
    }
    const binding = options.binding();
    await releaseOpening(binding.instanceId, binding.appId, openingLeaseId);
  }

  async function closeBridgeSession(sessionId = bridgeSessionId) {
    if (bridgeSessionId === sessionId) {
      bridgeHost?.close();
      bridgeSessionId = "";
      bridgeHost = undefined;
    }
    if (!sessionId) return;
    const binding = options.binding();
    await options.api.closeBridgeSession(binding.instanceId, binding.appId, sessionId).catch(() => undefined);
  }

  async function releaseDebugSurface() {
    if (debugSurfaceRef) {
      await options.debugHost?.releaseSurface(debugSurfaceRef).catch(() => undefined);
    }
    debugSurfaceRef = "";
    debugRegistered = false;
    debugHostRelayPath = "";
    debugTargetRef = "";
  }

  async function releaseDebugSession() {
    await releaseDebugSurface();
    const currentSession = debugSessionRef;
    debugSessionRef = "";
    if (!currentSession || !options.api.closeDebugSession) return;
    const binding = options.binding();
    await options.api.closeDebugSession(binding.instanceId, binding.appId, currentSession).catch(() => undefined);
  }

  async function activateDebugSession(input: {
    binding: ThMiniAppSurfaceBinding;
    leaseId: string;
    bridgeSessionId: string;
    request: ThMiniAppDebugRequestRef;
  }): Promise<ThMiniAppDebugSessionReady> {
    const targetRef = `th_mini_app_debug_target_${options.createId()}`;
    const session = await options.api.activateDebugSession(input.binding.instanceId, input.binding.appId, {
      requestRef: input.request.requestRef,
      debugSessionRef: input.request.debugSessionRef,
      targetRef,
      viewId: bridgeViewId,
      bridgeSessionId: input.bridgeSessionId,
      openingLeaseId: input.leaseId,
    });
    debugSessionRef = session.debugSession.debugSessionRef;
    debugTargetRef = session.debugSession.targetRef;
    debugHostRelayPath = session.host.hostRelayPath;
    return session;
  }

  async function load() {
    const generation = ++loadGeneration;
    frameLoaded = false;
    const mode = options.renderMode?.() ?? "iframe";
    publish({ phase: "loading", entryDocumentUrl: "", error: "", leaseId: "", bridgeSessionId: "", renderMode: mode, debugSurface: undefined });
    await releaseDebugSession();
    await closeBridgeSession();
    await releaseLease();
    if (disposed || generation !== loadGeneration) return;

    const binding = options.binding();
    const request = debugMode() ? options.debugRequest?.() : undefined;
    if (debugMode() && (!request || !options.debugHost)) {
      publish({ phase: "error", error: "TH App debugging is unavailable for this desktop host." });
      return;
    }
    try {
      const lease = await options.api.acquireOpening(binding.instanceId, binding.appId, {
        clientRequestId: `th-mini-app-open-${options.createId()}`,
        expectedRevision: binding.appRevision,
        frontendDigest: binding.frontendDigest,
      });
      if (disposed || generation !== loadGeneration) {
        await abandonLease(lease.leaseId);
        return;
      }
      leaseId = lease.leaseId;
      publish({ leaseId });
      leaseTimer = scheduleInterval(() => {
        const currentLease = leaseId;
        if (!currentLease) return;
        const currentBinding = options.binding();
        void options.api.renewOpening(currentBinding.instanceId, currentBinding.appId, currentLease).catch(() => undefined);
      }, renewIntervalMs);

      const aiSession = debugMode() ? undefined : options.sessionHost?.();
      const needsBridgeSession = lease.app.hasBackend || debugMode() || !!aiSession || options.requiresAgentChannel?.() === true;
      handshakeNonce = needsBridgeSession ? `${options.createId()}${options.createId()}` : "";
      const bridgeSession = needsBridgeSession
        ? await options.api.createBridgeSession(binding.instanceId, binding.appId, {
          viewId: bridgeViewId,
          expectedRevision: binding.appRevision,
          frontendDigest: binding.frontendDigest,
        })
        : undefined;
      if (disposed || generation !== loadGeneration) {
        if (bridgeSession) await closeBridgeSession(bridgeSession.id);
        await abandonLease(lease.leaseId);
        return;
      }
      if (bridgeSession) {
        bridgeSessionId = bridgeSession.id;
        bridgeHost = createBridgeHost({
          instanceId: binding.instanceId,
          appId: binding.appId,
          appName: lease.app.name,
          sessionId: bridgeSession.id,
          handshakeNonce,
          capabilities: bridgeSession.bridge,
          hostPermissions: bridgeSession.hostPermissions,
          expiresAt: bridgeSession.expiresAt,
          aiSession,
          api: options.api,
        });
        publish({ bridgeSessionId });
      }

      const entry = await options.api.authorizeEntryDocument(
        binding.instanceId,
        binding.appId,
        lease.leaseId,
        bridgeSession
          ? { bridgeSessionId: bridgeSession.id, handshakeNonce, ...(debugMode() ? { bridgeTransport: "electron-debug" as const } : {}) }
          : {},
      );
      if (disposed || generation !== loadGeneration) {
        if (bridgeSession) await closeBridgeSession(bridgeSession.id);
        await abandonLease(lease.leaseId);
        return;
      }
      const entryDocumentUrl = options.resolveEntryDocumentUrl(entry.entryDocumentUrl);
      if (!debugMode()) {
        publish({ entryDocumentUrl });
        return;
      }
      if (!request || !bridgeSession) throw new Error("TH App debugging requires a Bridge session.");
      await activateDebugSession({ binding, leaseId: lease.leaseId, bridgeSessionId: bridgeSession.id, request });
      const prepared = await options.debugHost!.prepareSurface({
        instanceId: binding.instanceId,
        appId: binding.appId,
        entryDocumentUrl,
      });
      if (!prepared.ok || !prepared.surfaceRef || !prepared.partition) {
        throw new Error(prepared.message || prepared.code || "The TH App debug surface could not be created.");
      }
      if (disposed || generation !== loadGeneration) {
        await options.debugHost!.releaseSurface(prepared.surfaceRef).catch(() => undefined);
        return;
      }
      debugSurfaceRef = prepared.surfaceRef;
      publish({
        entryDocumentUrl,
        debugSurface: {
          surfaceRef: prepared.surfaceRef,
          partition: prepared.partition,
          targetRef: debugTargetRef,
          debugSessionRef,
          status: "preparing",
        },
      });
    } catch (cause) {
      if (disposed || generation !== loadGeneration) return;
      await releaseDebugSession();
      publish({ phase: "error", error: options.formatError?.(cause) ?? errorMessage(cause) });
      await closeBridgeSession();
      await releaseLease();
    }
  }

  async function handleDebugGuestAttached() {
    if (!debugMode() || disposed || debugRegistered || !debugSurfaceRef || !options.debugHost) return false;
    const result = await options.debugHost.registerTarget({
      surfaceRef: debugSurfaceRef,
      debugSessionRef,
      targetRef: debugTargetRef,
      hostRelayPath: debugHostRelayPath,
      handshakeNonce,
    });
    if (!result.ok) {
      publish({
        phase: "error",
        error: result.message || result.code || "The TH App debug target could not be registered.",
        debugSurface: snapshot.debugSurface ? { ...snapshot.debugSurface, status: "error" } : undefined,
      });
      await releaseDebugSession();
      return false;
    }
    debugRegistered = true;
    publish({ debugSurface: snapshot.debugSurface ? { ...snapshot.debugSurface, status: "connecting" } : undefined });
    return true;
  }

  function handleDebugReady() {
    if (!debugMode()) return;
    publish({ debugSurface: snapshot.debugSurface ? { ...snapshot.debugSurface, status: "ready" } : undefined });
  }

  function handleDebugRevoked(code?: string, message?: string) {
    if (!debugMode()) return;
    publish({
      phase: "error",
      error: message || code || "The TH App debug session ended.",
      debugSurface: snapshot.debugSurface ? { ...snapshot.debugSurface, status: "revoked" } : undefined,
    });
  }

  async function openDevTools() {
    if (!debugSurfaceRef || !options.debugHost) return { ok: false, code: "TH_MINI_APP_DEBUG_SURFACE_NOT_READY" };
    return options.debugHost.openDevTools(debugSurfaceRef);
  }

  async function handleNavigationDeparture() {
    if (!snapshot.entryDocumentUrl) return;
    publish({
      phase: "error",
      entryDocumentUrl: "",
      error: options.navigationBlockedMessage,
    });
    await releaseDebugSession();
    await closeBridgeSession();
    await releaseLease();
  }

  return {
    get snapshot() {
      return snapshot;
    },
    load,
    handleFrameLoad() {
      if (!frameLoaded) {
        frameLoaded = true;
        if (!snapshot.error) publish({ phase: "ready" });
        return false;
      }
      void handleNavigationDeparture();
      return true;
    },
    handleNavigationDeparture,
    handleDebugGuestAttached,
    handleDebugReady,
    handleDebugRevoked,
    openDevTools,
    acceptBridgeHandshake(data: unknown, port: MessagePort | undefined) {
      return bridgeHost?.acceptHandshake(data, port) ?? false;
    },
    invokeAgentTool(input: { requestId?: string; tool: string; arguments: Record<string, unknown>; timeoutMs?: number }) {
      if (!bridgeHost) {
        return Promise.reject(Object.assign(new Error("The TH App agent surface is not mounted."), { code: "AGENT_SURFACE_UNAVAILABLE" }));
      }
      return bridgeHost.invokeAgentTool(input);
    },
    cancelAgentTool(requestId: string, message?: string) {
      return bridgeHost?.cancelAgentTool(requestId, message) ?? false;
    },
    notifyAgentInvoked(input: { invocationId: string; tool: string; annotations: { readOnlyHint: boolean; destructiveHint: boolean; idempotentHint: boolean; openWorldHint: boolean }; isError: boolean }) {
      return bridgeHost?.notifyAgentInvoked(input) ?? false;
    },
    closeBridgeSession,
    async dispose() {
      if (disposed) return;
      disposed = true;
      loadGeneration += 1;
      await releaseDebugSession();
      await closeBridgeSession();
      await releaseLease();
    },
  };
}

export type ThMiniAppSurfaceController = ReturnType<typeof createThMiniAppSurfaceController>;

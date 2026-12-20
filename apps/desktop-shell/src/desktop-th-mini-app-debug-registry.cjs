const crypto = require("node:crypto");
const WebSocket = require("ws");
const {
  TH_MINI_APP_DEBUG_MAX_MESSAGE_BYTES,
  normalizeThMiniAppDebugCdpMethod,
  supportsThMiniAppDebugCdpEvent,
} = require("./th-mini-app-debug-cdp-policy.cjs");

const PARTITION_PREFIX = "th-mini-app-debug:";

function failure(code, message) {
  return { ok: false, code, ...(message ? { message } : {}) };
}

function randomRef(prefix) {
  return `${prefix}_${crypto.randomBytes(18).toString("base64url")}`;
}

function originOf(value) {
  try {
    const url = new URL(String(value || ""));
    return ["http:", "https:"].includes(url.protocol) ? url.origin : undefined;
  } catch {
    return undefined;
  }
}

function websocketOrigin(origin) {
  const url = new URL(origin);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  return url.origin;
}

const DEBUG_HOST_CAPABILITIES = new Set(["storage", "workspace.read", "workspace.write", "http.fetch", "ai", "app"]);
const DEBUG_HOST_CALL_OUTCOMES = new Set(["allowed", "denied", "failed"]);

function boundedString(value, min, max) {
  return typeof value === "string" && value.length >= min && value.length <= max;
}

function timestampString(value) {
  return boundedString(value, 1, 80) && Number.isFinite(Date.parse(value));
}

function nonNegativeInteger(value) {
  return typeof value === "number" && Number.isInteger(value) && value >= 0;
}

function isDebugHostCall(value) {
  return Boolean(value)
    && typeof value === "object"
    && timestampString(value.at)
    && boundedString(value.operation, 1, 120)
    && DEBUG_HOST_CAPABILITIES.has(value.capability)
    && DEBUG_HOST_CALL_OUTCOMES.has(value.outcome);
}

function isDebugStderr(value) {
  return Boolean(value)
    && typeof value === "object"
    && timestampString(value.at)
    && typeof value.line === "string"
    && value.line.length <= 2_000;
}

function isDebugInvocationTrace(value) {
  if (!value || typeof value !== "object") return false;
  if (!boundedString(value.requestId, 1, 160) || !boundedString(value.method, 1, 160)) return false;
  if (!timestampString(value.at) || !nonNegativeInteger(value.inputBytes)) return false;
  if (value.phase === "start") return true;
  return value.phase === "end"
    && nonNegativeInteger(value.durationMs)
    && typeof value.ok === "boolean"
    && nonNegativeInteger(value.resultBytes)
    && (value.errorCode === undefined || boundedString(value.errorCode, 1, 120))
    && (value.errorStack === undefined || boundedString(value.errorStack, 0, 8_000))
    && Array.isArray(value.hostCalls)
    && value.hostCalls.length <= 100
    && value.hostCalls.every(isDebugHostCall)
    && Array.isArray(value.stderr)
    && value.stderr.length <= 80
    && value.stderr.every(isDebugStderr)
    && typeof value.hostCallsTruncated === "boolean"
    && typeof value.stderrTruncated === "boolean";
}

class DesktopThMiniAppDebugRegistry {
  constructor(options) {
    this.preloadPath = options.preloadPath;
    this.logInfo = options.logInfo;
    this.logError = options.logError;
    this.sessionApi = options.sessionApi;
    this.configureWebAuthnSession = options.configureWebAuthnSession;
    this.createWebSocket = options.createWebSocket || ((url, socketOptions) => new WebSocket(url, socketOptions));
    this.surfaces = new Map();
    this.surfacesByPartition = new Map();
    this.surfacesBySession = new Map();
    this.targets = new Map();
  }

  prepareSurface({ host, instanceId, appId, entryDocumentUrl }) {
    if (!host || host.isDestroyed?.()) return failure("TH_MINI_APP_DEBUG_HOST_UNAVAILABLE");
    const origin = originOf(entryDocumentUrl);
    if (!origin) return failure("TH_MINI_APP_DEBUG_ENTRY_INVALID", "The TH Mini App debug entry document must use HTTP(S).");
    const partition = `${PARTITION_PREFIX}${crypto.randomBytes(18).toString("base64url")}`;
    const sessionApi = this.sessionApi || require("electron").session;
    const guestSession = sessionApi.fromPartition(partition);
    const removeWebAuthnAccountSelection = this.configureWebAuthnSession?.(guestSession);
    const surfaceRef = randomRef("th_mini_app_debug_surface");
    const surface = {
      surfaceRef,
      hostId: host.id,
      host,
      instanceId,
      appId,
      origin,
      entryDocumentUrl: String(entryDocumentUrl),
      partition,
      session: guestSession,
      removeWebAuthnAccountSelection,
      guest: undefined,
      target: undefined,
      status: "preparing",
      navigationStarted: false,
      guestListeners: [],
    };
    this.surfaces.set(surfaceRef, surface);
    this.surfacesByPartition.set(`${host.id}\0${partition}`, surface);
    this.surfacesBySession.set(guestSession.id, surface);
    this.logInfo(`[desktop-shell] th-mini-app debug surface prepared host=${host.id} surface=${surfaceRef} partition=${partition}`);
    return { ok: true, surfaceRef, partition };
  }

  surfaceForPartition(host, partition) {
    if (!host || typeof partition !== "string") return undefined;
    return this.surfacesByPartition.get(`${host.id}\0${partition}`);
  }

  surfaceForSession(guestSession) {
    if (!guestSession || typeof guestSession.id !== "string") return undefined;
    return this.surfacesBySession.get(guestSession.id);
  }

  attachGuest(surface, guest) {
    if (!surface || !guest) return false;
    if (surface.guest && surface.guest !== guest) {
      this.logError(`[desktop-shell] th-mini-app debug surface ${surface.surfaceRef} already has a guest`);
      return false;
    }
    surface.guest = guest;
    surface.status = "attached";
    const listen = (event, listener) => {
      guest.on(event, listener);
      surface.guestListeners.push([event, listener]);
    };
    listen("did-start-navigation", (_event, url, isInPlace, isMainFrame) => {
      if (!isMainFrame || isInPlace) return;
      if (!surface.navigationStarted && url === surface.entryDocumentUrl) {
        surface.navigationStarted = true;
        return;
      }
      this.revoke(surface, "TH_MINI_APP_DEBUG_NAVIGATION", "The TH Mini App debug surface left its authorized entry document.");
    });
    listen("will-navigate", (event, url) => {
      if (url === surface.entryDocumentUrl) return;
      event.preventDefault();
      this.revoke(surface, "TH_MINI_APP_DEBUG_NAVIGATION", "The TH Mini App debug surface left its authorized entry document.");
    });
    listen("did-fail-load", (_event, errorCode, errorDescription, _validatedUrl, isMainFrame) => {
      if (!isMainFrame) return;
      this.revoke(surface, "TH_MINI_APP_DEBUG_LOAD_FAILED", `The TH Mini App debug surface failed to load (${errorCode}: ${String(errorDescription || "").slice(0, 160)}).`);
    });
    listen("render-process-gone", (_event, details) => {
      this.revoke(surface, "TH_MINI_APP_DEBUG_RENDERER_GONE", `The TH Mini App debug renderer stopped (${String(details?.reason || "unknown")}).`);
    });
    listen("destroyed", () => {
      this.releaseSurface(surface.surfaceRef, "The TH Mini App debug surface was destroyed.");
    });
    this.sendHost(surface, "task-handoff:th-mini-app-debug-guest-attached", {
      surfaceRef: surface.surfaceRef,
      instanceId: surface.instanceId,
      appId: surface.appId,
    });
    return true;
  }

  async registerTarget({ host, surfaceRef, debugSessionRef, targetRef, hostRelayPath, handshakeNonce }) {
    const surface = this.surfaces.get(surfaceRef);
    if (!surface || surface.hostId !== host?.id) return failure("TH_MINI_APP_DEBUG_SURFACE_NOT_FOUND");
    if (!surface.guest || surface.guest.isDestroyed?.()) return failure("TH_MINI_APP_DEBUG_GUEST_NOT_READY");
    if (this.targets.has(targetRef) || surface.target) return failure("TH_MINI_APP_DEBUG_TARGET_CONFLICT");
    if (typeof debugSessionRef !== "string" || !debugSessionRef) return failure("TH_MINI_APP_DEBUG_SESSION_INVALID");
    if (typeof targetRef !== "string" || targetRef.length < 1 || targetRef.length > 240) return failure("TH_MINI_APP_DEBUG_TARGET_INVALID");
    if (typeof hostRelayPath !== "string" || hostRelayPath.length > 4_096 || !hostRelayPath.startsWith("/") || hostRelayPath.startsWith("//")) {
      return failure("TH_MINI_APP_DEBUG_RELAY_INVALID");
    }
    if (typeof handshakeNonce !== "string" || handshakeNonce.length < 32 || handshakeNonce.length > 200) return failure("TH_MINI_APP_DEBUG_NONCE_INVALID");
    let relayUrl;
    try {
      relayUrl = new URL(`${websocketOrigin(surface.origin)}${hostRelayPath}`);
    } catch {
      return failure("TH_MINI_APP_DEBUG_RELAY_INVALID");
    }
    if (relayUrl.origin !== websocketOrigin(surface.origin)) return failure("TH_MINI_APP_DEBUG_RELAY_INVALID");
    const debuggerApi = surface.guest.debugger;
    if (!debuggerApi || typeof debuggerApi.attach !== "function" || typeof debuggerApi.sendCommand !== "function") {
      return failure("TH_MINI_APP_DEBUG_DEBUGGER_UNAVAILABLE");
    }
    try {
      if (debuggerApi.isAttached?.()) debuggerApi.detach();
      debuggerApi.attach("1.3");
    } catch (error) {
      this.logError(`[desktop-shell] th-mini-app debug attach failed surface=${surfaceRef} error=${error instanceof Error ? error.message : String(error)}`);
      return failure("TH_MINI_APP_DEBUG_DEBUGGER_ATTACH_FAILED", error instanceof Error ? error.message : String(error));
    }
    const target = {
      surface,
      debugSessionRef,
      targetRef,
      handshakeNonce,
      websocket: undefined,
      debuggerApi,
      ready: false,
      closing: false,
      onMessage: undefined,
      onDetach: undefined,
    };
    surface.target = target;
    surface.status = "connecting";
    this.targets.set(targetRef, target);
    target.onMessage = (_event, method, params) => this.handleDebuggerMessage(target, method, params);
    target.onDetach = (_event, reason) => this.revoke(target.surface, "TH_MINI_APP_DEBUG_DEBUGGER_DETACHED", `The TH Mini App debugger detached (${String(reason || "unknown")}).`);
    debuggerApi.on?.("message", target.onMessage);
    debuggerApi.on?.("detach", target.onDetach);
    const websocket = this.createWebSocket(relayUrl.toString(), { maxPayload: TH_MINI_APP_DEBUG_MAX_MESSAGE_BYTES });
    target.websocket = websocket;
    websocket.on("open", () => {
      this.sendWebSocket(target, { type: "register", debugSessionRef, targetRef });
    });
    websocket.on("message", (raw) => this.handleHostMessage(target, raw));
    websocket.on("close", () => {
      if (!target.closing) this.revoke(surface, "TH_MINI_APP_DEBUG_HOST_DISCONNECTED", "The TH Mini App debug host disconnected.");
    });
    websocket.on("error", (error) => {
      this.logError(`[desktop-shell] th-mini-app debug websocket error surface=${surfaceRef} error=${error instanceof Error ? error.message : String(error)}`);
    });
    this.logInfo(`[desktop-shell] th-mini-app debug target registered surface=${surfaceRef} target=${targetRef} session=${debugSessionRef}`);
    return { ok: true };
  }

  handleHostMessage(target, raw) {
    if (target.closing) return;
    const rawBytes = Buffer.isBuffer(raw) ? raw.byteLength : Buffer.byteLength(String(raw || ""), "utf8");
    if (rawBytes > TH_MINI_APP_DEBUG_MAX_MESSAGE_BYTES) {
      this.revoke(target.surface, "TH_MINI_APP_DEBUG_MESSAGE_TOO_LARGE", "The TH Mini App debug host sent an oversized message.");
      return;
    }
    let message;
    try {
      message = JSON.parse(Buffer.isBuffer(raw) ? raw.toString("utf8") : String(raw));
    } catch {
      this.revoke(target.surface, "TH_MINI_APP_DEBUG_HOST_MESSAGE_INVALID", "The TH Mini App debug host sent an invalid message.");
      return;
    }
    if (!message || typeof message !== "object") return;
    if (message.type === "ready") {
      if (message.debugSessionRef !== target.debugSessionRef || message.targetRef !== target.targetRef) {
        this.revoke(target.surface, "TH_MINI_APP_DEBUG_REGISTRATION_INVALID", "The TH Mini App debug host registered another target.");
        return;
      }
      target.ready = true;
      target.surface.status = "ready";
      this.sendHost(target.surface, "task-handoff:th-mini-app-debug-ready", {
        surfaceRef: target.surface.surfaceRef,
        targetRef: target.targetRef,
        debugSessionRef: target.debugSessionRef,
      });
      return;
    }
    if (message.type === "command") {
      void this.executeCommand(target, message);
      return;
    }
    if (message.type === "bridge-response") {
      this.sendGuest(target.surface, "task-handoff:th-mini-app-debug-bridge-message", message.response);
      return;
    }
    if (message.type === "trace") {
      if (!isDebugInvocationTrace(message.trace)) {
        this.revoke(target.surface, "TH_MINI_APP_DEBUG_HOST_MESSAGE_INVALID", "The TH Mini App debug host sent an invalid trace.");
        return;
      }
      this.sendHost(target.surface, "task-handoff:th-mini-app-debug-trace", {
        surfaceRef: target.surface.surfaceRef,
        targetRef: target.targetRef,
        debugSessionRef: target.debugSessionRef,
        trace: message.trace,
      });
      return;
    }
    if (message.type === "revoked") {
      this.revoke(target.surface, String(message.code || "TH_MINI_APP_DEBUG_REVOKED"), String(message.message || "The TH Mini App debug session was revoked."));
    }
  }

  async executeCommand(target, message) {
    const id = Number.isInteger(message.id) && message.id >= 0 ? message.id : null;
    const method = normalizeThMiniAppDebugCdpMethod(message.method);
    if (id === null || !method) {
      this.sendWebSocket(target, {
        type: "response",
        id: id ?? 0,
        error: {
          code: -32601,
          message: "The CDP method is outside the TH Mini App debug profile.",
          data: "TH_MINI_APP_DEBUG_CDP_METHOD_DENIED",
        },
      });
      return;
    }
    try {
      const result = await target.debuggerApi.sendCommand(method, message.params === undefined ? undefined : message.params);
      this.sendWebSocket(target, { type: "response", id, result: result === undefined ? {} : result });
    } catch (error) {
      this.sendWebSocket(target, {
        type: "response",
        id,
        error: {
          code: -32000,
          message: error instanceof Error ? error.message.slice(0, 4_000) : String(error).slice(0, 4_000),
          data: "TH_MINI_APP_DEBUG_CDP_COMMAND_FAILED",
        },
      });
    }
  }

  handleDebuggerMessage(target, method, params) {
    if (target.closing || !supportsThMiniAppDebugCdpEvent(method)) return;
    this.sendWebSocket(target, { type: "event", method, ...(params === undefined ? {} : { params }) });
  }

  handleBridgeSend({ sender, envelope }) {
    const surface = [...this.surfaces.values()].find((candidate) => candidate.guest && candidate.guest.id === sender?.id);
    const target = surface?.target;
    if (!surface || !target) return false;
    if (!envelope || typeof envelope !== "object" || typeof envelope.token !== "string" || envelope.token !== target.handshakeNonce) return false;
    const request = envelope.request;
    if (!request || typeof request !== "object"
      || request.channel !== "task-handoff.th-mini-app-sdk"
      || request.version !== 1
      || request.type !== "request"
      || typeof request.requestId !== "string"
      || !request.requestId
      || request.requestId.length > 240) return false;
    let bytes;
    try {
      bytes = Buffer.byteLength(JSON.stringify({ requestId: request.requestId, request }), "utf8");
    } catch {
      return false;
    }
    if (bytes > TH_MINI_APP_DEBUG_MAX_MESSAGE_BYTES) return false;
    this.sendWebSocket(target, { type: "bridge-request", requestId: request.requestId, request });
    return true;
  }

  openDevTools(surfaceRef) {
    const surface = this.surfaces.get(surfaceRef);
    if (!surface?.guest || surface.guest.isDestroyed?.()) return failure("TH_MINI_APP_DEBUG_GUEST_NOT_READY");
    try {
      surface.guest.openDevTools({ mode: "detach" });
      return { ok: true };
    } catch (error) {
      return failure("TH_MINI_APP_DEBUG_DEVTOOLS_FAILED", error instanceof Error ? error.message : String(error));
    }
  }

  releaseSurface(surfaceRef, reason = "The TH Mini App debug surface was closed.") {
    const surface = this.surfaces.get(surfaceRef);
    if (!surface) return { ok: true };
    this.revoke(surface, "TH_MINI_APP_DEBUG_SURFACE_CLOSED", reason);
    for (const [event, listener] of surface.guestListeners) {
      try { surface.guest?.removeListener?.(event, listener); } catch { /* guest is already gone */ }
    }
    surface.guestListeners = [];
    this.surfaces.delete(surface.surfaceRef);
    this.surfacesByPartition.delete(`${surface.hostId}\0${surface.partition}`);
    this.surfacesBySession.delete(surface.session.id);
    surface.removeWebAuthnAccountSelection?.();
    surface.removeWebAuthnAccountSelection = undefined;
    surface.status = "closed";
    this.logInfo(`[desktop-shell] th-mini-app debug surface released surface=${surface.surfaceRef}`);
    return { ok: true };
  }

  releaseHost(hostId) {
    for (const surface of [...this.surfaces.values()]) {
      if (surface.hostId === hostId) this.releaseSurface(surface.surfaceRef, "The host window closed.");
    }
  }

  revoke(surface, code, message) {
    if (!surface || surface.status === "revoked" || surface.status === "closed") return;
    const target = surface.target;
    if (target?.closing) return;
    if (target) {
      target.closing = true;
      try { target.websocket?.close(4001, String(message || code).slice(0, 120)); } catch { /* best effort */ }
      target.websocket = undefined;
      try { target.debuggerApi?.removeListener?.("message", target.onMessage); } catch { /* debugger is already gone */ }
      try { target.debuggerApi?.removeListener?.("detach", target.onDetach); } catch { /* debugger is already gone */ }
      try { if (target.debuggerApi?.isAttached?.()) target.debuggerApi.detach(); } catch { /* debugger is already gone */ }
      this.targets.delete(target.targetRef);
      surface.target = undefined;
    }
    surface.status = "revoked";
    this.sendHost(surface, "task-handoff:th-mini-app-debug-revoked", {
      surfaceRef: surface.surfaceRef,
      ...(target ? { targetRef: target.targetRef, debugSessionRef: target.debugSessionRef } : {}),
      code,
      message,
    });
  }

  sendWebSocket(target, message) {
    try {
      if (target.websocket?.readyState !== WebSocket.OPEN) return;
      const encoded = JSON.stringify(message);
      if (Buffer.byteLength(encoded, "utf8") > TH_MINI_APP_DEBUG_MAX_MESSAGE_BYTES) {
        this.revoke(target.surface, "TH_MINI_APP_DEBUG_MESSAGE_TOO_LARGE", "The TH Mini App debug message exceeded the size limit.");
        return;
      }
      target.websocket.send(encoded);
    } catch (error) {
      this.logError(`[desktop-shell] th-mini-app debug send failed target=${target.targetRef} error=${error instanceof Error ? error.message : String(error)}`);
    }
  }

  sendHost(surface, channel, payload) {
    try {
      if (surface.host && !surface.host.isDestroyed?.()) surface.host.send(channel, payload);
    } catch (error) {
      this.logError(`[desktop-shell] th-mini-app debug host notification failed surface=${surface.surfaceRef} error=${error instanceof Error ? error.message : String(error)}`);
    }
  }

  sendGuest(surface, channel, payload) {
    try {
      if (surface.guest && !surface.guest.isDestroyed?.()) surface.guest.send(channel, payload);
    } catch (error) {
      this.logError(`[desktop-shell] th-mini-app debug guest notification failed surface=${surface.surfaceRef} error=${error instanceof Error ? error.message : String(error)}`);
    }
  }
}

module.exports = { DesktopThMiniAppDebugRegistry, PARTITION_PREFIX };

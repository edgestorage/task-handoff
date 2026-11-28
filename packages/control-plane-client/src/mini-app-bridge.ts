import { z } from "zod";
import {
  MINI_APP_SDK_CHANNEL,
  MINI_APP_SDK_CHANNEL_VERSION,
  MiniAppSdkRequestSchema,
  MiniAppSdkResponseSchema,
  type MiniAppBackendStatus,
  type MiniAppError,
  type MiniAppSdkRequest,
  type MiniAppSdkResponse,
} from "@task-handoff/mini-app-protocol";
import {
  MiniAppBridgeCancelInputSchema,
  MiniAppBridgeInvokeInputSchema,
  type MiniAppBridgeCapabilities,
} from "@task-handoff/protocol/mini-apps";
import type { ControlPlaneMiniAppsApi } from "./mini-apps.ts";

/** SDK wire contract carried by the App-owned MessagePort or native WebView. */
export const MINI_APP_BRIDGE_RPC_CHANNEL = MINI_APP_SDK_CHANNEL;
export const MINI_APP_BRIDGE_RPC_VERSION = MINI_APP_SDK_CHANNEL_VERSION;
export const MINI_APP_BRIDGE_HANDSHAKE_CHANNEL = "task-handoff.mini-app-bridge-handshake";
export const MINI_APP_BRIDGE_HANDSHAKE_VERSION = 1;

export const MiniAppBridgeHandshakeSchema = z
  .object({
    channel: z.literal(MINI_APP_BRIDGE_HANDSHAKE_CHANNEL),
    version: z.literal(MINI_APP_BRIDGE_HANDSHAKE_VERSION),
    type: z.literal("hello"),
    nonce: z.string().min(32).max(200),
  })
  .strict();
export type MiniAppBridgeHandshake = z.infer<typeof MiniAppBridgeHandshakeSchema>;

/** Native WebView envelope. The App sees the SDK message, never the Bridge ID. */
export const MiniAppWebViewBridgeRequestSchema = z
  .object({
    token: z.string().min(16).max(200),
    request: MiniAppSdkRequestSchema,
  })
  .strict();
export type MiniAppWebViewBridgeRequest = z.infer<typeof MiniAppWebViewBridgeRequestSchema>;

type MiniAppBridgeSdkApi = Pick<ControlPlaneMiniAppsApi, "invokeBridge" | "cancelBridge" | "catalogBridge">;

type MiniAppBridgeHostOptions = {
  instanceId: string;
  appId: string;
  sessionId: string;
  capabilities: MiniAppBridgeCapabilities;
  api: MiniAppBridgeSdkApi;
};

function errorResponse(requestId: string, error: MiniAppError): MiniAppSdkResponse {
  return MiniAppSdkResponseSchema.parse({
    channel: MINI_APP_SDK_CHANNEL,
    version: MINI_APP_SDK_CHANNEL_VERSION,
    type: "response",
    requestId,
    ok: false,
    error,
  });
}

function successResponse(requestId: string, result: unknown): MiniAppSdkResponse {
  return MiniAppSdkResponseSchema.parse({
    channel: MINI_APP_SDK_CHANNEL,
    version: MINI_APP_SDK_CHANNEL_VERSION,
    type: "response",
    requestId,
    ok: true,
    result: result === undefined ? null : result,
  });
}

function bridgeError(code: MiniAppError["code"], message: string, path?: string): MiniAppError {
  return {
    code,
    message: message.trim().slice(0, 4_000) || "The mini-app bridge request failed.",
    retryable: false,
    ...(path === undefined ? {} : { path: path.slice(0, 1_024) }),
  };
}

function publicBridgeError(error: unknown): MiniAppError {
  const record = error && typeof error === "object" ? error as { message?: unknown; path?: unknown } : {};
  return bridgeError(
    "bridge_request_failed",
    typeof record.message === "string" ? record.message : "The mini-app bridge request failed.",
    typeof record.path === "string" ? record.path : undefined,
  );
}

function capabilityGranted(capabilities: MiniAppBridgeCapabilities, request: MiniAppSdkRequest) {
  if (request.operation === "backend.invoke") return capabilities.invoke === true;
  if (request.operation === "backend.cancel") return capabilities.cancel === true;
  return capabilities.catalog === true;
}

async function executeMiniAppBridgeRequest(
  options: MiniAppBridgeHostOptions,
  request: MiniAppSdkRequest,
): Promise<MiniAppSdkResponse> {
  if (!capabilityGranted(options.capabilities, request)) {
    return errorResponse(request.requestId, bridgeError(
      "capability_denied",
      `Bridge operation ${request.operation} is not granted for this view.`,
    ));
  }
  try {
    if (request.operation === "backend.invoke") {
      const input = MiniAppBridgeInvokeInputSchema.parse({
        requestId: request.requestId,
        ...request.payload,
      });
      const outcome = await options.api.invokeBridge(options.instanceId, options.appId, options.sessionId, input);
      if ("error" in outcome) return errorResponse(request.requestId, outcome.error);
      return successResponse(request.requestId, outcome.result);
    }
    if (request.operation === "backend.cancel") {
      const input = MiniAppBridgeCancelInputSchema.parse(request.payload);
      return successResponse(
        request.requestId,
        await options.api.cancelBridge(options.instanceId, options.appId, options.sessionId, input),
      );
    }
    return successResponse(
      request.requestId,
      await options.api.catalogBridge(options.instanceId, options.appId, options.sessionId),
    );
  } catch (error) {
    if (error instanceof z.ZodError) {
      return errorResponse(request.requestId, bridgeError(
        "input_invalid",
        error.issues.map((issue) => `${issue.path.join(".") || "request"}: ${issue.message}`).join("; "),
      ));
    }
    return errorResponse(request.requestId, publicBridgeError(error));
  }
}

/** Native WebView hosts authenticate each SDK envelope with a per-load token. */
export function createMiniAppBridgeHost(options: MiniAppBridgeHostOptions & { token: string }) {
  return {
    /** Returns undefined for unrelated, malformed, or unauthenticated messages. */
    async handleMessage(data: unknown): Promise<MiniAppSdkResponse | undefined> {
      const parsed = MiniAppWebViewBridgeRequestSchema.safeParse(data);
      if (!parsed.success || parsed.data.token !== options.token) return undefined;
      return executeMiniAppBridgeRequest(options, parsed.data.request);
    },
  };
}

/**
 * Hosts a Bridge channel created by the isolated App document. The transferred
 * port belongs to the document that completed the nonce handshake; navigating
 * the frame destroys that endpoint, so a replacement document cannot receive
 * requests or responses through it.
 */
export function createMiniAppBridgePortHost(options: MiniAppBridgeHostOptions & { handshakeNonce: string }) {
  let port: MessagePort | undefined;
  let closed = false;

  const handlePortMessage = async (currentPort: MessagePort, event: MessageEvent) => {
    if (closed || port !== currentPort) return;
    const parsed = MiniAppSdkRequestSchema.safeParse(event.data);
    if (!parsed.success) return;
    const response = await executeMiniAppBridgeRequest(options, parsed.data);
    if (closed || port !== currentPort) return;
    try {
      currentPort.postMessage(response);
    } catch {
      // The App document may have navigated while the request was in flight.
    }
  };

  return {
    /** Accepts exactly one handshake carrying the per-load nonce and port. */
    acceptHandshake(data: unknown, transferredPort: MessagePort | undefined) {
      if (closed || port || !transferredPort) return false;
      const parsed = MiniAppBridgeHandshakeSchema.safeParse(data);
      if (!parsed.success || parsed.data.nonce !== options.handshakeNonce) return false;
      port = transferredPort;
      port.onmessage = (event) => { void handlePortMessage(transferredPort, event); };
      return true;
    },
    close() {
      closed = true;
      const current = port;
      port = undefined;
      if (!current) return;
      current.onmessage = null;
      current.close();
    },
  };
}

function safeJson(value: unknown) {
  return JSON.stringify(value)
    .replace(/</g, "\\u003c")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

function miniAppSdkFacadeSource(catalog: MiniAppBackendStatus, capabilities: MiniAppBridgeCapabilities) {
  const config = safeJson({
    channel: MINI_APP_SDK_CHANNEL,
    version: MINI_APP_SDK_CHANNEL_VERSION,
    catalog,
    capabilities: {
      invoke: capabilities.invoke === true,
      cancel: capabilities.cancel === true,
      catalog: capabilities.catalog === true,
    },
  });
  return `  const config = ${config};
  const catalog = Object.freeze({
    available: config.catalog.available === true,
    methods: Object.freeze((config.catalog.methods || []).map((method) => Object.freeze({
      ...method,
      capabilities: Object.freeze((method.capabilities || []).slice()),
    }))),
    capabilities: Object.freeze((config.catalog.capabilities || []).map((capability) => Object.freeze({ ...capability }))),
  });
  const available = config.capabilities.invoke && catalog.available;
  const methodIds = new Set(catalog.methods.map((method) => method.id));
  const pending = new Map();
  let sequence = 0;
  let disposed = false;
  function nextRequestId() {
    sequence += 1;
    return (globalThis.crypto && typeof globalThis.crypto.randomUUID === "function")
      ? globalThis.crypto.randomUUID()
      : "mini-app-" + Date.now().toString(36) + "-" + sequence.toString(36);
  }
  function sdkError(code, message, options) {
    const error = new Error(message);
    error.name = "MiniAppSdkError";
    error.code = code;
    error.retryable = Boolean(options && options.retryable);
    if (options && options.path) error.path = options.path;
    return error;
  }
  function errorFromWire(error) {
    return sdkError(
      error && error.code ? error.code : "bridge_request_failed",
      error && error.message ? error.message : "The mini-app bridge request failed.",
      { retryable: error && error.retryable === true, path: error && error.path },
    );
  }
  function send(operation, payload) {
    const request = {
      channel: config.channel,
      version: config.version,
      type: "request",
      requestId: nextRequestId(),
      operation,
      payload,
    };
    sendBridgeRequest(request);
    return request.requestId;
  }
  function call(operation, payload, signal) {
    if (disposed) return Promise.reject(sdkError("transport_unavailable", "The mini-app bridge is closed."));
    return new Promise((resolve, reject) => {
      const requestId = nextRequestId();
      let cleanup = () => {};
      const settle = (callback) => {
        pending.delete(requestId);
        cleanup();
        callback();
      };
      pending.set(requestId, {
        resolve: (value) => settle(() => resolve(value)),
        reject: (error) => settle(() => reject(error)),
      });
      if (signal) {
        if (signal.aborted) {
          settle(() => reject(sdkError("cancelled", "The mini-app call was cancelled.")));
          try { send("backend.cancel", { requestId }); } catch (_) {}
          return;
        }
        const abort = () => {
          if (!pending.has(requestId)) return;
          settle(() => reject(sdkError("cancelled", "The mini-app call was cancelled.")));
          try { send("backend.cancel", { requestId }); } catch (_) {}
        };
        signal.addEventListener("abort", abort, { once: true });
        cleanup = () => signal.removeEventListener("abort", abort);
      }
      try {
        sendBridgeRequest({
          channel: config.channel,
          version: config.version,
          type: "request",
          requestId,
          operation,
          payload,
        });
      } catch (error) {
        settle(() => reject(sdkError("transport_unavailable", error instanceof Error ? error.message : "The mini-app bridge failed.")));
      }
    });
  }
  function receiveBridgeResponse(message) {
    if (!message || message.channel !== config.channel || message.version !== config.version || message.type !== "response") return;
    const entry = pending.get(message.requestId);
    if (!entry) return;
    if (message.ok === true) entry.resolve(message.result);
    else entry.reject(errorFromWire(message.error));
  }
  function invoke(method, input, options) {
    if (typeof method !== "string" || !methodIds.has(method)) {
      return Promise.reject(sdkError("method_not_found", "The requested mini-app method is not declared.", { path: method }));
    }
    if (!available) {
      return Promise.reject(sdkError("transport_unavailable", "This mini-app is running without a backend host."));
    }
    const invokeOptions = options || {};
    const signal = invokeOptions.signal;
    const wireOptions = {};
    if (invokeOptions.clientRequestId !== undefined) wireOptions.clientRequestId = invokeOptions.clientRequestId;
    if (invokeOptions.timeoutMs !== undefined) wireOptions.timeoutMs = invokeOptions.timeoutMs;
    return call("backend.invoke", { method, input, options: wireOptions }, signal);
  }
  function catalogValue() {
    return JSON.parse(JSON.stringify({ available, methods: catalog.methods, capabilities: catalog.capabilities }));
  }
  const backend = Object.freeze({
    available,
    methods: catalog.methods,
    capabilities: available ? catalog.capabilities : Object.freeze([]),
    invoke,
    cancel(requestId) {
      try { send("backend.cancel", { requestId: String(requestId) }); } catch (_) {}
    },
    hasMethod(method) { return methodIds.has(method); },
    catalog() { return catalogValue(); },
  });
  const sdk = Object.freeze({
    available,
    methods: catalog.methods,
    capabilities: available ? catalog.capabilities : Object.freeze([]),
    backend,
    dispose() {
      if (disposed) return;
      disposed = true;
      for (const entry of pending.values()) entry.reject(sdkError("transport_unavailable", "The mini-app bridge is closed."));
      pending.clear();
      closeBridgeTransport();
    },
  });
  Object.defineProperty(window, "miniApp", {
    value: sdk,
    configurable: false,
    enumerable: true,
    writable: false,
  });`;
}

function navigationGuardSource() {
  return `  window.open = () => null;
  document.addEventListener("click", (event) => {
    const target = event.target;
    const anchor = target && typeof target.closest === "function" ? target.closest("a[href]") : null;
    if (!anchor) return;
    const href = anchor.getAttribute("href") || "";
    if (!href || href.startsWith("#") || href.startsWith("blob:") || href.startsWith("data:")) return;
    event.preventDefault();
    event.stopImmediatePropagation();
  }, true);
  document.addEventListener("submit", (event) => {
    event.preventDefault();
    event.stopImmediatePropagation();
  }, true);`;
}

/** Web host bootstrap. The frame owns the only channel able to receive responses. */
export function createMiniAppBridgePortBootstrapScript(
  catalog: MiniAppBackendStatus,
  capabilities: MiniAppBridgeCapabilities,
  handshakeNonce: string,
) {
  const handshake = safeJson({
    channel: MINI_APP_BRIDGE_HANDSHAKE_CHANNEL,
    version: MINI_APP_BRIDGE_HANDSHAKE_VERSION,
    type: "hello",
    nonce: handshakeNonce,
  });
  return `(() => {
  "use strict";
  if (window.parent === window) return;
  const bridge = new MessageChannel();
  function sendBridgeRequest(message) { bridge.port1.postMessage(message); }
  function closeBridgeTransport() { bridge.port1.close(); }
${miniAppSdkFacadeSource(catalog, capabilities)}
  bridge.port1.onmessage = (event) => receiveBridgeResponse(event.data);
${navigationGuardSource()}
  try { document.currentScript?.remove(); } catch (_) {}
  window.parent.postMessage(${handshake}, "*", [bridge.port2]);
})();`;
}

/** React Native WebView bootstrap with the same SDK surface as the Web host. */
export function createMiniAppWebViewBootstrapScript(
  catalog: MiniAppBackendStatus,
  capabilities: MiniAppBridgeCapabilities,
  token: string,
) {
  return `(() => {
  "use strict";
  const native = window.ReactNativeWebView;
  if (!native || typeof native.postMessage !== "function") return;
  const token = ${safeJson(token)};
  function sendBridgeRequest(message) { native.postMessage(JSON.stringify({ token, request: message })); }
  function closeBridgeTransport() {}
${miniAppSdkFacadeSource(catalog, capabilities)}
  window.addEventListener("message", (event) => {
    let message = event.data;
    if (typeof message === "string") {
      try { message = JSON.parse(message); } catch { return; }
    }
    receiveBridgeResponse(message);
  });
${navigationGuardSource()}
})();`;
}

export function createMiniAppWebViewResponseScript(response: MiniAppSdkResponse) {
  const payload = JSON.stringify(MiniAppSdkResponseSchema.parse(response))
    .replace(/</g, "\\u003c")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
  return `window.dispatchEvent(new MessageEvent("message", { data: ${payload} })); true;`;
}

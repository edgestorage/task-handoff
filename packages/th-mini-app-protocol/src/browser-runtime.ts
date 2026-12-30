import {
  TH_MINI_APP_SDK_CHANNEL,
  TH_MINI_APP_SDK_CHANNEL_VERSION,
  ThMiniAppSdkResponseSchema,
  type ThMiniAppBackendStatus,
  type ThMiniAppSdkResponse,
} from "./method.ts";
import { TH_MINI_APP_AGENT_CHANNEL, TH_MINI_APP_AGENT_CHANNEL_VERSION } from "./agent.ts";

export const TH_MINI_APP_NAVIGATION_CHANNEL = "task-handoff.th-mini-app-navigation";
export const TH_MINI_APP_NAVIGATION_GUARD_VERSION = 1;
export const TH_MINI_APP_BRIDGE_HANDSHAKE_CHANNEL = "task-handoff.th-mini-app-bridge-handshake";
export const TH_MINI_APP_BRIDGE_HANDSHAKE_VERSION = 1;

export type ThMiniAppBrowserBridgeCapabilities = {
  readonly invoke: boolean;
  readonly cancel: boolean;
  readonly catalog: boolean;
};

function safeJson(value: unknown) {
  return JSON.stringify(value)
    .replace(/</g, "\\u003c")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

export type ThMiniAppIdentity = Readonly<{ id: string; name: string; revision: number }>;

function thMiniAppSdkFacadeSource(
  catalog: ThMiniAppBackendStatus,
  capabilities: ThMiniAppBrowserBridgeCapabilities,
  agentTools: readonly string[] = [],
  app?: ThMiniAppIdentity,
) {
  const config = safeJson({
    app: app && { id: app.id, name: app.name, revision: app.revision },
    channel: TH_MINI_APP_SDK_CHANNEL,
    version: TH_MINI_APP_SDK_CHANNEL_VERSION,
    agentChannel: TH_MINI_APP_AGENT_CHANNEL,
    agentVersion: TH_MINI_APP_AGENT_CHANNEL_VERSION,
    catalog,
    agentTools: [...new Set(agentTools)],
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
  const agentHandlers = new Map();
  const agentInvokedListeners = new Set();
  const stateListeners = new Set();
  const activeAgentRequests = new Map();
  const declaredAgentTools = new Set(config.agentTools || []);
  let sequence = 0;
  let disposed = false;
  function nextRequestId() {
    sequence += 1;
    return (globalThis.crypto && typeof globalThis.crypto.randomUUID === "function")
      ? globalThis.crypto.randomUUID()
      : "th-mini-app-" + Date.now().toString(36) + "-" + sequence.toString(36);
  }
  function sdkError(code, message, options) {
    const error = new Error(message);
    error.name = "ThMiniAppSdkError";
    error.code = code;
    error.retryable = Boolean(options && options.retryable);
    if (options && options.path) error.path = options.path;
    return error;
  }
  function errorFromWire(error) {
    return sdkError(
      error && error.code ? error.code : "bridge_request_failed",
      error && error.message ? error.message : "The th-mini-app bridge request failed.",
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
    if (disposed) return Promise.reject(sdkError("transport_unavailable", "The th-mini-app bridge is closed."));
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
          settle(() => reject(sdkError("cancelled", "The th-mini-app call was cancelled.")));
          try { send("backend.cancel", { requestId }); } catch (_) {}
          return;
        }
        const abort = () => {
          if (!pending.has(requestId)) return;
          settle(() => reject(sdkError("cancelled", "The th-mini-app call was cancelled.")));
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
        settle(() => reject(error && error.name === "ThMiniAppSdkError" ? error : sdkError("transport_unavailable", error instanceof Error ? error.message : "The th-mini-app bridge failed.")));
      }
    });
  }
  function receiveBridgeResponse(message) {
    if (!message || message.channel !== config.channel || message.version !== config.version) return;
    if (message.type === "session.stateChanged") {
      for (const listener of stateListeners) {
        try { listener(Object.freeze(message.state)); } catch (_) {}
      }
      return;
    }
    if (message.type !== "response") return;
    const entry = pending.get(message.requestId);
    if (!entry) return;
    if (message.ok === true) entry.resolve(message.result);
    else entry.reject(errorFromWire(message.error));
  }
  function agentSuccess(value) {
    if (value && typeof value === "object" && Array.isArray(value.content) && "structuredContent" in value && typeof value.isError === "boolean") {
      return JSON.parse(JSON.stringify({ content: value.content, structuredContent: value.structuredContent, isError: value.isError }));
    }
    return { content: [{ type: "text", text: JSON.stringify(value === undefined ? null : value) }], structuredContent: value === undefined ? null : value, isError: false };
  }
  function receiveAgentHostMessage(message) {
    if (!message || message.channel !== config.agentChannel || message.version !== config.agentVersion) return false;
    if (message.type === "agent.invoked") {
      for (const listener of agentInvokedListeners) {
        try { listener(Object.freeze({ invocationId: message.invocationId, tool: message.tool, annotations: Object.freeze({ ...message.annotations }), isError: message.isError === true })); } catch (_) {}
      }
      return true;
    }
    if (message.type === "agent.cancel") {
      const active = activeAgentRequests.get(String(message.requestId || ""));
      if (active) {
        activeAgentRequests.delete(String(message.requestId || ""));
        active.controller.abort();
      }
      return true;
    }
    if (message.type !== "agent.invoke") return false;
    const requestId = String(message.requestId || "");
    const respond = (payload) => {
      try { sendBridgeRequest({ channel: config.agentChannel, version: config.agentVersion, type: "agent.response", requestId, ...payload }); } catch (_) {}
    };
    const handler = agentHandlers.get(message.tool);
    if (!handler) {
      respond({ ok: false, error: { code: "agent_tool_unavailable", message: "The th-mini-app frontend did not register this agent tool." } });
      return true;
    }
    const controller = new AbortController();
    activeAgentRequests.set(requestId, { controller });
    const complete = (payload) => {
      if (!activeAgentRequests.has(requestId)) return;
      activeAgentRequests.delete(requestId);
      respond(payload);
    };
    Promise.resolve()
      .then(() => handler(message.arguments || {}, Object.freeze({ signal: controller.signal })))
      .then((value) => complete({ ok: true, result: agentSuccess(value) }))
      .catch((error) => complete({ ok: false, error: {
        code: error && error.code ? String(error.code) : "agent_tool_execution_failed",
        message: error && error.message ? String(error.message) : "The th-mini-app frontend agent tool failed.",
      } }));
    return true;
  }
  function invoke(method, input, options) {
    if (typeof method !== "string" || !methodIds.has(method)) {
      return Promise.reject(sdkError("method_not_found", "The requested th-mini-app method is not declared.", { path: method }));
    }
    if (!available) {
      return Promise.reject(sdkError("transport_unavailable", "This th-mini-app is running without a backend host."));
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
  const tools = Object.freeze({
    names: Object.freeze((config.agentTools || []).slice()),
    register(tool, handler) {
      if (typeof tool !== "string" || !declaredAgentTools.has(tool)) {
        throw sdkError("agent_tool_not_declared", "This agent tool is not declared by the th-mini-app manifest.", { path: String(tool) });
      }
      if (typeof handler !== "function") throw sdkError("agent_tool_invalid_handler", "Agent tool handlers must be functions.");
      if (agentHandlers.has(tool)) throw sdkError("agent_tool_already_registered", "This agent tool already has a registered handler.");
      agentHandlers.set(tool, handler);
      return () => { if (agentHandlers.get(tool) === handler) agentHandlers.delete(tool); };
    },
    onInvoked(listener) {
      if (typeof listener !== "function") throw sdkError("agent_tool_invalid_handler", "Agent invocation listeners must be functions.");
      agentInvokedListeners.add(listener);
      return () => agentInvokedListeners.delete(listener);
    },
  });
  const sdk = Object.freeze({
    available,
    methods: catalog.methods,
    capabilities: available ? catalog.capabilities : Object.freeze([]),
    backend,
    app: Object.freeze(config.app),
    tools,
    session: Object.freeze({
      getState() { return call("session.getState", {}).then(Object.freeze); },
      setInput(input) {
        if (!input || typeof input.text !== "string" ||
          (input.mode !== undefined && !["insert", "append", "replace"].includes(input.mode)) ||
          (input.focus !== undefined && typeof input.focus !== "boolean") ||
          (input.mentionSelf !== undefined && typeof input.mentionSelf !== "boolean")) {
          return Promise.reject(sdkError("input_invalid", "Invalid session input."));
        }
        if (document.hidden || window.navigator?.userActivation?.isActive === false) {
          return Promise.reject(sdkError("capability_denied", "A user action is required to edit the input."));
        }
        const { text, mode, focus, mentionSelf } = input;
        return call("session.setInput", { text, mode, focus, mentionSelf }).then(() => undefined);
      },
      onStateChange(listener) {
        if (typeof listener !== "function") throw sdkError("input_invalid", "Expected a session state listener.");
        stateListeners.add(listener);
        return () => stateListeners.delete(listener);
      },
      sendMessage(input) {
        if (!input || typeof input.text !== "string" || !input.text.trim() ||
          (input.mode !== undefined && !["auto", "queue", "steer", "immediate"].includes(input.mode))) {
          return Promise.reject(sdkError("input_invalid", "Invalid message text or mode."));
        }
        return call("session.sendMessage", { text: input.text, mode: input.mode });
      },
    }),
    dispose() {
      if (disposed) return;
      disposed = true;
      for (const active of activeAgentRequests.values()) active.controller.abort();
      activeAgentRequests.clear();
      for (const entry of pending.values()) entry.reject(sdkError("transport_unavailable", "The th-mini-app bridge is closed."));
      pending.clear();
      agentHandlers.clear();
      agentInvokedListeners.clear();
      stateListeners.clear();
      closeBridgeTransport();
    },
  });
  Object.defineProperty(window, "thapp", {
    value: sdk,
    configurable: false,
    enumerable: true,
    writable: false,
  });`;
}

function anchorNavigationSource() {
  return `  window.open = () => null;
  document.addEventListener("click", (event) => {
    const target = event.target;
    const anchor = target && typeof target.closest === "function" ? target.closest("a[href]") : null;
    if (!anchor) return;
    const href = anchor.getAttribute("href") || "";
    if (!href || href.startsWith("#")) return;
    try {
      const documentUrl = new URL(location.href);
      const destination = new URL(href, documentUrl);
      if (destination.origin === documentUrl.origin && destination.pathname === documentUrl.pathname) return;
    } catch (_) {}
    event.preventDefault();
    event.stopImmediatePropagation();
  }, true);
  document.addEventListener("submit", (event) => {
    event.preventDefault();
    event.stopImmediatePropagation();
  }, true);`;
}

/**
 * Installs the Web iframe navigation guard before package scripts run.
 *
 * Browser sandboxing prevents top navigation and popups but cannot synchronously
 * cancel every location.href assignment. This guard is best-effort; Bridge data
 * is confined to a frame-owned MessagePort so navigation cannot transfer it to
 * the replacement document.
 */
export function createThMiniAppNavigationGuardScript() {
  return `(() => {
  "use strict";
  if (window.parent === window) return;
  if (window.__taskHandoffThMiniAppNavigationGuard) return;
  const channel = ${JSON.stringify(TH_MINI_APP_NAVIGATION_CHANNEL)};
  const version = ${TH_MINI_APP_NAVIGATION_GUARD_VERSION};
  const documentUrl = new URL(location.href);
  const report = (type, detail = {}) => {
    try {
      parent.postMessage({ channel, version, type, ...detail }, "*");
    } catch (_) {}
  };
  const navigationAllowed = (value) => {
    try {
      const target = new URL(String(value), documentUrl);
      return target.origin === documentUrl.origin && target.pathname === documentUrl.pathname;
    } catch (_) {
      return false;
    }
  };
  const block = (type, value) => {
    report("blocked", { kind: type, url: String(value || "").slice(0, 2048) });
    return false;
  };
  const blockExternalAnchor = (event) => {
    const path = typeof event.composedPath === "function" ? event.composedPath() : [];
    let anchor = null;
    for (const node of path) {
      if (node && typeof node.closest === "function") {
        anchor = node.closest("a[href]");
        if (anchor) break;
      }
    }
    const target = event.target;
    if (!anchor && target && typeof target.closest === "function") anchor = target.closest("a[href]");
    if (!anchor || navigationAllowed(anchor.href)) return;
    event.preventDefault();
    block("anchor", anchor.href);
  };
  const blockSubmit = (event) => {
    event.preventDefault();
    block("form", event.target && event.target.action);
  };
  const blockDynamicNavigationMetadata = (root) => {
    if (!root) return;
    const elements = [];
    if (root.nodeType === 1) elements.push(root);
    if (typeof root.querySelectorAll === "function") elements.push(...root.querySelectorAll("base, meta[http-equiv], link[rel]"));
    for (const element of elements) {
      const tag = String(element.tagName || "").toLowerCase();
      const httpEquiv = tag === "meta" ? String(element.getAttribute("http-equiv") || "").toLowerCase() : "";
      const rel = tag === "link" ? String(element.getAttribute("rel") || "").toLowerCase() : "";
      if (tag === "base" || httpEquiv === "refresh" || httpEquiv === "content-security-policy" || ["preconnect", "dns-prefetch", "prefetch", "preload", "modulepreload"].includes(rel)) {
        element.remove();
        block("metadata", tag === "link" ? element.href : element.outerHTML);
      }
    }
  };

  document.addEventListener("click", blockExternalAnchor, true);
  document.addEventListener("submit", blockSubmit, true);
  if (globalThis.HTMLFormElement?.prototype) {
    globalThis.HTMLFormElement.prototype.submit = function blockedThMiniAppFormSubmit() {
      block("form", this.action);
    };
  }
  window.open = function blockedThMiniAppPopup(value) {
    block("popup", value);
    return null;
  };

  const navigation = window.navigation;
  if (navigation && typeof navigation.addEventListener === "function") {
    navigation.addEventListener("navigate", (event) => {
      let destination;
      try { destination = event.destination; } catch (_) { return; }
      if (destination && destination.sameDocument) return;
      const targetUrl = destination && destination.url;
      if (navigationAllowed(targetUrl)) return;
      event.preventDefault();
      block("location", targetUrl);
    });
  }

  if (typeof globalThis.MutationObserver === "function" && document.documentElement) {
    new MutationObserver((records) => {
      for (const record of records) {
        for (const node of record.addedNodes || []) blockDynamicNavigationMetadata(node);
      }
    }).observe(document.documentElement, { childList: true, subtree: true });
  }
  window.addEventListener("pagehide", () => report("departed", { url: location.href.slice(0, 2048) }), true);
  Object.defineProperty(window, "__taskHandoffThMiniAppNavigationGuard", {
    value: Object.freeze({ channel, version }),
    configurable: false,
    enumerable: false,
    writable: false,
  });
})();`;
}

/** Web host bootstrap. The frame owns the only channel able to receive responses. */
export function createThMiniAppBridgePortBootstrapScript(
  catalog: ThMiniAppBackendStatus,
  capabilities: ThMiniAppBrowserBridgeCapabilities,
  handshakeNonce: string,
  agentTools: readonly string[] = [],
  app?: ThMiniAppIdentity,
) {
  const handshake = safeJson({
    channel: TH_MINI_APP_BRIDGE_HANDSHAKE_CHANNEL,
    version: TH_MINI_APP_BRIDGE_HANDSHAKE_VERSION,
    type: "hello",
    nonce: handshakeNonce,
  });
  return `(() => {
  "use strict";
  if (window.parent === window) return;
  const bridge = new MessageChannel();
  function sendBridgeRequest(message) { bridge.port1.postMessage(message); }
  function closeBridgeTransport() { bridge.port1.close(); }
${thMiniAppSdkFacadeSource(catalog, capabilities, agentTools, app)}
  bridge.port1.onmessage = (event) => {
    if (receiveAgentHostMessage(event.data)) return;
    receiveBridgeResponse(event.data);
  };
${anchorNavigationSource()}
  try { document.currentScript?.remove(); } catch (_) {}
  window.parent.postMessage(${handshake}, "*", [bridge.port2]);
})();`;
}

/** React Native WebView bootstrap with the same SDK surface as the Web host. */
export function createThMiniAppWebViewBootstrapScript(
  catalog: ThMiniAppBackendStatus,
  capabilities: ThMiniAppBrowserBridgeCapabilities,
  token: string,
  agentTools: readonly string[] = [],
  app?: ThMiniAppIdentity,
) {
  return `(() => {
  "use strict";
  const native = window.ReactNativeWebView;
  if (!native || typeof native.postMessage !== "function") return;
  const token = ${safeJson(token)};
  function sendBridgeRequest(message) { native.postMessage(JSON.stringify({ token, request: message })); }
  function closeBridgeTransport() {}
${thMiniAppSdkFacadeSource(catalog, capabilities, agentTools, app)}
  window.addEventListener("message", (event) => {
    let message = event.data;
    if (typeof message === "string") {
      try { message = JSON.parse(message); } catch { return; }
    }
    if (receiveAgentHostMessage(message)) return;
    receiveBridgeResponse(message);
  });
${anchorNavigationSource()}
})();`;
}

/** Electron debug webview bootstrap. The guest preload only forwards the
 * authenticated SDK envelope over a fixed, stateful host channel. */
export function createThMiniAppElectronDebugBootstrapScript(
  catalog: ThMiniAppBackendStatus,
  capabilities: ThMiniAppBrowserBridgeCapabilities,
  token: string,
  agentTools: readonly string[] = [],
  app?: ThMiniAppIdentity,
) {
  return `(() => {
  "use strict";
  const transport = window.taskHandoffThMiniAppDebugBridge;
  if (!transport || typeof transport.send !== "function" || typeof transport.onMessage !== "function") return;
  const token = ${safeJson(token)};
  function sendBridgeRequest(message) { transport.send({ token, request: message }); }
  function closeBridgeTransport() {}
${thMiniAppSdkFacadeSource(catalog, capabilities, agentTools, app)}
  transport.onMessage((message) => {
    if (receiveAgentHostMessage(message)) return;
    receiveBridgeResponse(message);
  });
${anchorNavigationSource()}
})();`;
}

export function createThMiniAppStandaloneBootstrapScript(app: ThMiniAppIdentity) {
  return `(() => {
  "use strict";
  function sendBridgeRequest(message) {
    if (message.operation.startsWith("session.")) throw sdkError("no_session_context", "No AI session is bound to this view.");
    throw sdkError("transport_unavailable", "No Bridge is available.");
  }
  function closeBridgeTransport() {}
${thMiniAppSdkFacadeSource({ available: false, methods: [], capabilities: [] }, { invoke: false, cancel: false, catalog: false }, [], app)}
${anchorNavigationSource()}
})();`;
}

export function createThMiniAppWebViewResponseScript(response: ThMiniAppSdkResponse) {
  const payload = JSON.stringify(ThMiniAppSdkResponseSchema.parse(response))
    .replace(/</g, "\\u003c")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
  return `window.dispatchEvent(new MessageEvent("message", { data: ${payload} })); true;`;
}

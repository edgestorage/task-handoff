import { z } from "zod";
import {
  MiniAppBridgeAiSessionCreateInputSchema,
  MiniAppBridgeAiSessionListInputSchema,
  MiniAppBridgeAiSessionReadInputSchema,
  MiniAppBridgeAiSessionTurnReadInputSchema,
  MiniAppBridgeFileReadInputSchema,
  MiniAppBridgeScriptExecuteInputSchema,
  MiniAppBridgeScriptRunInputSchema,
  assertSafeMiniAppRelativePath,
  type MiniAppBridgeCapabilities,
} from "@task-handoff/protocol/mini-apps";
import type { ControlPlaneMiniAppsApi } from "./mini-apps.ts";

/** Private postMessage contract between the isolated App document and its host. */
export const MINI_APP_BRIDGE_RPC_CHANNEL = "task-handoff.mini-app-bridge";
export const MINI_APP_BRIDGE_RPC_VERSION = 1;

const MiniAppBridgeRpcMethodSchema = z.enum([
  "workspace.readFile",
  "aiSessions.list",
  "aiSessions.read",
  "aiSessions.readTurn",
  "aiSessions.create",
  "scripts.execute",
  "scripts.read",
  "scripts.cancel",
]);
export type MiniAppBridgeRpcMethod = z.infer<typeof MiniAppBridgeRpcMethodSchema>;

export const MiniAppBridgeRpcRequestSchema = z
  .object({
    channel: z.literal(MINI_APP_BRIDGE_RPC_CHANNEL),
    version: z.literal(MINI_APP_BRIDGE_RPC_VERSION),
    type: z.literal("request"),
    requestId: z.string().trim().min(1).max(160),
    token: z.string().min(16).max(200),
    method: MiniAppBridgeRpcMethodSchema,
    args: z.unknown().optional(),
  })
  .strict();
export type MiniAppBridgeRpcRequest = z.infer<typeof MiniAppBridgeRpcRequestSchema>;

export const MiniAppBridgeRpcErrorSchema = z
  .object({
    code: z.string().trim().min(1).max(120),
    message: z.string().trim().min(1).max(2_000),
    path: z.string().max(4_096).optional(),
  })
  .strict();
export type MiniAppBridgeRpcError = z.infer<typeof MiniAppBridgeRpcErrorSchema>;

export const MiniAppBridgeRpcResponseSchema = z.discriminatedUnion("ok", [
  z
    .object({
      channel: z.literal(MINI_APP_BRIDGE_RPC_CHANNEL),
      version: z.literal(MINI_APP_BRIDGE_RPC_VERSION),
      type: z.literal("response"),
      requestId: z.string().trim().min(1).max(160),
      ok: z.literal(true),
      result: z.unknown(),
    })
    .strict(),
  z
    .object({
      channel: z.literal(MINI_APP_BRIDGE_RPC_CHANNEL),
      version: z.literal(MINI_APP_BRIDGE_RPC_VERSION),
      type: z.literal("response"),
      requestId: z.string().trim().min(1).max(160),
      ok: z.literal(false),
      error: MiniAppBridgeRpcErrorSchema,
    })
    .strict(),
]);
export type MiniAppBridgeRpcResponse = z.infer<typeof MiniAppBridgeRpcResponseSchema>;

type MiniAppBridgeRpcApi = Pick<
  ControlPlaneMiniAppsApi,
  | "readBridgeFile"
  | "listBridgeAiSessions"
  | "readBridgeAiSession"
  | "readBridgeAiSessionTurn"
  | "createBridgeAiSession"
  | "executeBridgeScript"
  | "readBridgeScriptRun"
  | "cancelBridgeScriptRun"
>;

type MiniAppBridgeCapabilityKey = "fileRead" | "aiSessionRead" | "aiSessionCreate" | "scriptExecute";

const methodCapability: Record<MiniAppBridgeRpcMethod, MiniAppBridgeCapabilityKey> = {
  "workspace.readFile": "fileRead",
  "aiSessions.list": "aiSessionRead",
  "aiSessions.read": "aiSessionRead",
  "aiSessions.readTurn": "aiSessionRead",
  "aiSessions.create": "aiSessionCreate",
  "scripts.execute": "scriptExecute",
  "scripts.read": "scriptExecute",
  "scripts.cancel": "scriptExecute",
};

function errorResponse(requestId: string, error: MiniAppBridgeRpcError): MiniAppBridgeRpcResponse {
  return MiniAppBridgeRpcResponseSchema.parse({
    channel: MINI_APP_BRIDGE_RPC_CHANNEL,
    version: MINI_APP_BRIDGE_RPC_VERSION,
    type: "response",
    requestId,
    ok: false,
    error,
  });
}

function successResponse(requestId: string, result: unknown): MiniAppBridgeRpcResponse {
  return MiniAppBridgeRpcResponseSchema.parse({
    channel: MINI_APP_BRIDGE_RPC_CHANNEL,
    version: MINI_APP_BRIDGE_RPC_VERSION,
    type: "response",
    requestId,
    ok: true,
    result: result === undefined ? null : result,
  });
}

function publicRpcError(error: unknown, fallbackCode = "bridge_request_failed"): MiniAppBridgeRpcError {
  const candidate = error && typeof error === "object" ? error as {
    code?: unknown;
    message?: unknown;
    path?: unknown;
  } : {};
  const code = typeof candidate.code === "string" && /^[a-z][a-z0-9._-]{0,119}$/.test(candidate.code)
    ? candidate.code
    : fallbackCode;
  const message = typeof candidate.message === "string" && candidate.message.trim()
    ? candidate.message.trim().slice(0, 2_000)
    : "The mini-app bridge request failed.";
  const path = typeof candidate.path === "string" && candidate.path.length <= 4_096
    ? candidate.path
    : undefined;
  return { code, message, ...(path !== undefined ? { path } : {}) };
}

export function createMiniAppBridgeHost(options: {
  instanceId: string;
  appId: string;
  sessionId: string;
  token: string;
  capabilities: MiniAppBridgeCapabilities;
  api: MiniAppBridgeRpcApi;
}) {
  return {
    /** Returns undefined for unrelated or malformed frame messages. */
    async handleMessage(data: unknown): Promise<MiniAppBridgeRpcResponse | undefined> {
      const parsed = MiniAppBridgeRpcRequestSchema.safeParse(data);
      if (!parsed.success) return undefined;
      const request = parsed.data;
      if (request.token !== options.token) return undefined;
      if (!options.capabilities[methodCapability[request.method]]) {
        return errorResponse(request.requestId, {
          code: "bridge_capability_denied",
          message: `Bridge capability ${methodCapability[request.method]} is not granted.`,
        });
      }
      try {
        const result = await dispatchMiniAppBridgeRequest(options, request);
        return successResponse(request.requestId, result);
      } catch (error) {
        return errorResponse(request.requestId, publicRpcError(error));
      }
    },
  };
}

async function dispatchMiniAppBridgeRequest(
  options: {
    instanceId: string;
    appId: string;
    sessionId: string;
    api: MiniAppBridgeRpcApi;
  },
  request: MiniAppBridgeRpcRequest,
) {
  switch (request.method) {
    case "workspace.readFile": {
      const input = MiniAppBridgeFileReadInputSchema.parse(request.args);
      assertSafeMiniAppRelativePath(input.path, "file path");
      return options.api.readBridgeFile(options.instanceId, options.appId, options.sessionId, input);
    }
    case "aiSessions.list": {
      const input = MiniAppBridgeAiSessionListInputSchema.parse(request.args);
      return options.api.listBridgeAiSessions(options.instanceId, options.appId, options.sessionId, input);
    }
    case "aiSessions.read": {
      const input = MiniAppBridgeAiSessionReadInputSchema.parse(request.args);
      return options.api.readBridgeAiSession(options.instanceId, options.appId, options.sessionId, input);
    }
    case "aiSessions.readTurn": {
      const input = MiniAppBridgeAiSessionTurnReadInputSchema.parse(request.args);
      return options.api.readBridgeAiSessionTurn(options.instanceId, options.appId, options.sessionId, input);
    }
    case "aiSessions.create": {
      const input = MiniAppBridgeAiSessionCreateInputSchema.parse(request.args);
      return options.api.createBridgeAiSession(options.instanceId, options.appId, options.sessionId, input);
    }
    case "scripts.execute": {
      const input = MiniAppBridgeScriptExecuteInputSchema.parse(request.args);
      return options.api.executeBridgeScript(options.instanceId, options.appId, options.sessionId, input);
    }
    case "scripts.read": {
      const input = MiniAppBridgeScriptRunInputSchema.parse(request.args);
      return options.api.readBridgeScriptRun(options.instanceId, options.appId, options.sessionId, input);
    }
    case "scripts.cancel": {
      const input = MiniAppBridgeScriptRunInputSchema.parse(request.args);
      return options.api.cancelBridgeScriptRun(options.instanceId, options.appId, options.sessionId, input);
    }
  }
}

/**
 * Produces the small client-side API injected into the isolated App document.
 * The iframe never receives a Control Plane credential or Bridge session ID.
 */
export function createMiniAppBridgeBootstrapScript(capabilities: MiniAppBridgeCapabilities, token: string) {
  const config = JSON.stringify({
    channel: MINI_APP_BRIDGE_RPC_CHANNEL,
    version: MINI_APP_BRIDGE_RPC_VERSION,
    token,
    capabilities: {
      fileRead: capabilities.fileRead === true,
      aiSessionRead: capabilities.aiSessionRead === true,
      aiSessionCreate: capabilities.aiSessionCreate === true,
      scriptExecute: capabilities.scriptExecute === true,
    },
  });
  return `(() => {
  "use strict";
  const config = ${config};
  if (window.parent === window) return;
  const pending = new Map();
  let sequence = 0;
  function requestId() {
    sequence += 1;
    return (globalThis.crypto && typeof globalThis.crypto.randomUUID === "function")
      ? globalThis.crypto.randomUUID()
      : "request-" + Date.now().toString(36) + "-" + sequence.toString(36);
  }
  function call(method, args) {
    return new Promise((resolve, reject) => {
      const id = requestId();
      pending.set(id, { resolve, reject });
      window.parent.postMessage({
        channel: config.channel,
        version: config.version,
        type: "request",
        requestId: id,
        token: config.token,
        method,
        args,
      }, "*");
    });
  }
  window.open = () => null;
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
  }, true);
  window.addEventListener("message", (event) => {
    if (event.source !== window.parent) return;
    const message = event.data;
    if (!message || message.channel !== config.channel || message.type !== "response") return;
    const entry = pending.get(message.requestId);
    if (!entry) return;
    pending.delete(message.requestId);
    if (message.ok === true) {
      entry.resolve(message.result);
      return;
    }
    const error = new Error(message.error && message.error.message ? message.error.message : "Mini-app bridge request failed.");
    error.code = message.error && message.error.code ? message.error.code : "bridge_request_failed";
    if (message.error && message.error.path) error.path = message.error.path;
    entry.reject(error);
  });
  const api = { version: config.version, capabilities: Object.freeze({ ...config.capabilities }) };
  if (config.capabilities.fileRead) {
    api.workspace = Object.freeze({ readFile: (input) => call("workspace.readFile", input) });
  }
  if (config.capabilities.aiSessionRead) {
    api.aiSessions = Object.freeze({
      list: (input) => call("aiSessions.list", input),
      read: (input) => call("aiSessions.read", input),
      readTurn: (input) => call("aiSessions.readTurn", input),
    });
  }
  if (config.capabilities.aiSessionCreate) {
    api.aiSessions = Object.freeze({
      ...(api.aiSessions || {}),
      create: (input) => call("aiSessions.create", input),
    });
  }
  if (config.capabilities.scriptExecute) {
    api.scripts = Object.freeze({
      execute: (input) => call("scripts.execute", input),
      read: (input) => call("scripts.read", input),
      cancel: (input) => call("scripts.cancel", input),
    });
  }
  Object.defineProperty(window, "taskHandoffMiniApp", {
    value: Object.freeze(api),
    configurable: false,
    enumerable: true,
    writable: false,
  });
})();`;
}

/**
 * React Native WebView variant of the isolated App Bridge. The document posts
 * JSON through the native WebView bridge; the host injects responses back as a
 * window message. It still receives no Control Plane credential or Bridge ID.
 */
export function createMiniAppWebViewBootstrapScript(capabilities: MiniAppBridgeCapabilities, token: string) {
  const config = JSON.stringify({
    channel: MINI_APP_BRIDGE_RPC_CHANNEL,
    version: MINI_APP_BRIDGE_RPC_VERSION,
    token,
    capabilities: {
      fileRead: capabilities.fileRead === true,
      aiSessionRead: capabilities.aiSessionRead === true,
      aiSessionCreate: capabilities.aiSessionCreate === true,
      scriptExecute: capabilities.scriptExecute === true,
    },
  });
  return `(() => {
  "use strict";
  const config = ${config};
  const native = window.ReactNativeWebView;
  if (!native || typeof native.postMessage !== "function") return;
  const pending = new Map();
  let sequence = 0;
  function requestId() {
    sequence += 1;
    return (globalThis.crypto && typeof globalThis.crypto.randomUUID === "function")
      ? globalThis.crypto.randomUUID()
      : "request-" + Date.now().toString(36) + "-" + sequence.toString(36);
  }
  function call(method, args) {
    return new Promise((resolve, reject) => {
      const id = requestId();
      pending.set(id, { resolve, reject });
      native.postMessage(JSON.stringify({
        channel: config.channel,
        version: config.version,
        type: "request",
        requestId: id,
        token: config.token,
        method,
        args,
      }));
    });
  }
  window.open = () => null;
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
  }, true);
  window.addEventListener("message", (event) => {
    let message = event.data;
    if (typeof message === "string") {
      try { message = JSON.parse(message); } catch { return; }
    }
    if (!message || message.channel !== config.channel || message.type !== "response") return;
    const entry = pending.get(message.requestId);
    if (!entry) return;
    pending.delete(message.requestId);
    if (message.ok === true) {
      entry.resolve(message.result);
      return;
    }
    const error = new Error(message.error && message.error.message ? message.error.message : "Mini-app bridge request failed.");
    error.code = message.error && message.error.code ? message.error.code : "bridge_request_failed";
    if (message.error && message.error.path) error.path = message.error.path;
    entry.reject(error);
  });
  const api = { version: config.version, capabilities: Object.freeze({ ...config.capabilities }) };
  if (config.capabilities.fileRead) {
    api.workspace = Object.freeze({ readFile: (input) => call("workspace.readFile", input) });
  }
  if (config.capabilities.aiSessionRead) {
    api.aiSessions = Object.freeze({
      list: (input) => call("aiSessions.list", input),
      read: (input) => call("aiSessions.read", input),
      readTurn: (input) => call("aiSessions.readTurn", input),
    });
  }
  if (config.capabilities.aiSessionCreate) {
    api.aiSessions = Object.freeze({
      ...(api.aiSessions || {}),
      create: (input) => call("aiSessions.create", input),
    });
  }
  if (config.capabilities.scriptExecute) {
    api.scripts = Object.freeze({
      execute: (input) => call("scripts.execute", input),
      read: (input) => call("scripts.read", input),
      cancel: (input) => call("scripts.cancel", input),
    });
  }
  Object.defineProperty(window, "taskHandoffMiniApp", {
    value: Object.freeze(api),
    configurable: false,
    enumerable: true,
    writable: false,
  });
})();`;
}

export function createMiniAppWebViewResponseScript(response: MiniAppBridgeRpcResponse) {
  const payload = JSON.stringify(MiniAppBridgeRpcResponseSchema.parse(response));
  return `window.dispatchEvent(new MessageEvent("message", { data: ${payload} })); true;`;
}

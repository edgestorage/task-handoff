import assert from "node:assert/strict";
import test from "node:test";
import vm from "node:vm";
import {
  MINI_APP_BRIDGE_RPC_CHANNEL,
  MINI_APP_BRIDGE_RPC_VERSION,
  createMiniAppBridgeBootstrapScript,
  createMiniAppBridgeHost,
  createMiniAppWebViewBootstrapScript,
  createMiniAppWebViewResponseScript,
} from "../src/mini-app-bridge.ts";

const capabilities = { fileRead: true, aiSessionRead: true, aiSessionCreate: true, scriptExecute: false };
const token = "test-token-0123456789abcdef";

function request(method: string, args?: unknown) {
  return {
    channel: MINI_APP_BRIDGE_RPC_CHANNEL,
    version: MINI_APP_BRIDGE_RPC_VERSION,
    type: "request",
    requestId: "request-1",
    token,
    method,
    ...(args === undefined ? {} : { args }),
  };
}

test("mini-app bridge host maps only granted RPC methods to the authenticated API", async () => {
  const calls: unknown[] = [];
  const host = createMiniAppBridgeHost({
    instanceId: "ins_1",
    appId: "mini_app_1",
    sessionId: "bridge_1",
    token,
    capabilities,
    api: {
      readBridgeFile: async (...args: unknown[]) => { calls.push(["read", ...args]); return { path: "src/index.ts" }; },
      listBridgeAiSessions: async (...args: unknown[]) => { calls.push(["list", ...args]); return { sessions: [] }; },
      readBridgeAiSession: async (...args: unknown[]) => { calls.push(["read-session", ...args]); return { session: { id: "ai_1" } }; },
      readBridgeAiSessionTurn: async (...args: unknown[]) => { calls.push(["read-turn", ...args]); return { items: [] }; },
      createBridgeAiSession: async (...args: unknown[]) => { calls.push(["create", ...args]); return { disposition: "created", aiSessionId: "ai_2" }; },
    } as never,
  });

  const response = await host.handleMessage(request("workspace.readFile", { path: "src/index.ts" }));
  assert.deepEqual(response, {
    channel: MINI_APP_BRIDGE_RPC_CHANNEL,
    version: MINI_APP_BRIDGE_RPC_VERSION,
    type: "response",
    requestId: "request-1",
    ok: true,
    result: { path: "src/index.ts" },
  });
  assert.deepEqual((calls[0] as unknown[]).slice(0, 3), ["read", "ins_1", "mini_app_1"]);
  assert.equal((calls[0] as unknown[])[3], "bridge_1");
  assert.deepEqual((calls[0] as unknown[])[4], { path: "src/index.ts", encoding: "utf8" });

  assert.equal(await host.handleMessage({ type: "unrelated" }), undefined);
  assert.equal(await host.handleMessage({ ...request("workspace.readFile", { path: "src/index.ts" }), token: "wrong-token-0123456789" }), undefined);
  assert.equal((await host.handleMessage(request("workspace.readFile", { path: "../secret" })))?.ok, false);
});

test("mini-app bridge host denies calls disabled by the App capability document", async () => {
  const host = createMiniAppBridgeHost({
    instanceId: "ins_1",
    appId: "mini_app_1",
    sessionId: "bridge_1",
    token,
    capabilities: { ...capabilities, aiSessionCreate: false },
    api: {} as never,
  });
  const response = await host.handleMessage(request("aiSessions.create", {
    clientRequestId: "create-1",
    message: "hello",
  }));
  assert.equal(response?.ok, false);
  assert.equal(response?.ok === false ? response.error.code : "", "bridge_capability_denied");
});

test("the injected bootstrap exposes only granted APIs and resolves through the host", async () => {
  const outbound: Array<Record<string, unknown>> = [];
  let messageListener: ((event: { source: unknown; data: unknown }) => void) | undefined;
  const parent = { postMessage: (value: Record<string, unknown>) => { outbound.push(value); } };
  const windowObject: Record<string, unknown> = {
    parent,
    addEventListener: (type: string, listener: typeof messageListener) => {
      if (type === "message") messageListener = listener;
    },
  };
  vm.runInNewContext(createMiniAppBridgeBootstrapScript(capabilities, token), {
    window: windowObject,
    document: { addEventListener: () => undefined },
    crypto: { randomUUID: () => "request-from-app" },
    Map,
    Promise,
    Date,
  });

  const api = windowObject.taskHandoffMiniApp as {
    capabilities: unknown;
    workspace?: { readFile(input: unknown): Promise<unknown> };
    aiSessions?: { create(input: unknown): Promise<unknown> };
  };
  assert.equal(JSON.stringify(api.capabilities), JSON.stringify({
    fileRead: true,
    aiSessionRead: true,
    aiSessionCreate: true,
    scriptExecute: false,
  }));
  assert.equal(typeof api.workspace?.readFile, "function");
  assert.equal(typeof api.aiSessions?.create, "function");

  const pending = api.workspace!.readFile({ path: "README.md" });
  assert.equal(JSON.stringify(outbound[0]), JSON.stringify({
    channel: MINI_APP_BRIDGE_RPC_CHANNEL,
    version: MINI_APP_BRIDGE_RPC_VERSION,
    type: "request",
    requestId: "request-from-app",
    token,
    method: "workspace.readFile",
    args: { path: "README.md" },
  }));
  messageListener?.({
    source: parent,
    data: {
      channel: MINI_APP_BRIDGE_RPC_CHANNEL,
      version: MINI_APP_BRIDGE_RPC_VERSION,
      type: "response",
      requestId: "request-from-app",
      ok: true,
      result: { path: "README.md", content: "hello" },
    },
  });
  assert.deepEqual(await pending, { path: "README.md", content: "hello" });
});

test("the bootstrap omits Bridge groups that the host did not grant", () => {
  const windowObject: Record<string, unknown> = {
    parent: {},
    addEventListener: () => undefined,
  };
  vm.runInNewContext(createMiniAppBridgeBootstrapScript({
    fileRead: false,
    aiSessionRead: false,
    aiSessionCreate: false,
    scriptExecute: false,
  }, token), { window: windowObject, document: { addEventListener: () => undefined }, Map, Promise, Date });
  assert.equal(JSON.stringify(windowObject.taskHandoffMiniApp), JSON.stringify({
    version: MINI_APP_BRIDGE_RPC_VERSION,
    capabilities: { fileRead: false, aiSessionRead: false, aiSessionCreate: false, scriptExecute: false },
  }));
});

test("the WebView bootstrap uses the native message bridge without exposing the Bridge session", async () => {
  const outbound: string[] = [];
  let messageListener: ((event: { data: unknown }) => void) | undefined;
  const windowObject: Record<string, unknown> = {
    ReactNativeWebView: { postMessage: (value: string) => { outbound.push(value); } },
    addEventListener: (type: string, listener: typeof messageListener) => {
      if (type === "message") messageListener = listener;
    },
  };
  vm.runInNewContext(createMiniAppWebViewBootstrapScript(capabilities, token), {
    window: windowObject,
    document: { addEventListener: () => undefined },
    crypto: { randomUUID: () => "native-request" },
    Map,
    Promise,
    Date,
    JSON,
  });
  const api = windowObject.taskHandoffMiniApp as { workspace: { readFile(input: unknown): Promise<unknown> } };
  const pending = api.workspace.readFile({ path: "README.md" });
  const request = JSON.parse(outbound[0]!);
  assert.equal(request.token, token);
  assert.equal(request.method, "workspace.readFile");
  assert.equal(JSON.stringify(request).includes("bridge_1"), false);

  const response = {
    channel: MINI_APP_BRIDGE_RPC_CHANNEL,
    version: MINI_APP_BRIDGE_RPC_VERSION,
    type: "response" as const,
    requestId: "native-request",
    ok: true as const,
    result: { path: "README.md" },
  };
  messageListener?.({ data: JSON.stringify(response) });
  assert.deepEqual(await pending, { path: "README.md" });
  assert.match(createMiniAppWebViewResponseScript(response), /dispatchEvent\(new MessageEvent/u);
});

import assert from "node:assert/strict";
import test from "node:test";
import vm from "node:vm";
import {
  TH_MINI_APP_BRIDGE_HANDSHAKE_CHANNEL,
  TH_MINI_APP_BRIDGE_HANDSHAKE_VERSION,
  TH_MINI_APP_BRIDGE_RPC_CHANNEL,
  TH_MINI_APP_BRIDGE_RPC_VERSION,
  createThMiniAppBridgeHost,
  createThMiniAppBridgePortBootstrapScript,
  createThMiniAppBridgePortHost,
  createThMiniAppWebViewBootstrapScript,
  createThMiniAppWebViewResponseScript,
} from "../src/th-mini-app-bridge.ts";

const bridge = { invoke: true, cancel: true, catalog: true } as const;
const token = "test-token-0123456789abcdef";
const handshakeNonce = "handshake-nonce-0123456789abcdef";
const catalog = {
  available: true,
  methods: [{
    id: "workspace.read",
    inputSchema: { type: "object", additionalProperties: false, required: ["path"], properties: { path: { type: "string" } } },
    outputSchema: { type: "object" },
    effect: "read" as const,
    capabilities: ["workspace.read" as const],
    idempotent: true,
    timeoutMs: 30_000,
    maxOutputBytes: 1_048_576,
  }],
  capabilities: [{ capability: "workspace.read" as const, available: true }],
};

class TestMessagePort {
  onmessage: ((event: { data: unknown }) => void) | null = null;
  messages: unknown[] = [];
  closed = false;

  postMessage(value: unknown) {
    this.messages.push(value);
  }

  close() {
    this.closed = true;
  }
}

function sdkRequest(
  operation: "backend.invoke" | "backend.cancel" | "backend.catalog",
  payload: unknown,
  requestId = "sdk-request-1",
) {
  return {
    channel: TH_MINI_APP_BRIDGE_RPC_CHANNEL,
    version: TH_MINI_APP_BRIDGE_RPC_VERSION,
    type: "request" as const,
    requestId,
    operation,
    payload,
  };
}

function nativeEnvelope(request: ReturnType<typeof sdkRequest>, envelopeToken = token) {
  return { token: envelopeToken, request };
}

function bridgeApi() {
  return {
    invokeBridge: async (..._args: unknown[]) => ({
      ok: true as const,
      requestId: "sdk-request-1",
      method: "workspace.read",
      result: { path: "README.md", content: "hello" },
      replayed: false,
    }),
    cancelBridge: async (..._args: unknown[]) => ({ cancelled: true }),
    catalogBridge: async (..._args: unknown[]) => catalog,
  };
}

function createPortBootstrapContext(capabilities = bridge, nonce = handshakeNonce) {
  const port1 = new TestMessagePort();
  const port2 = new TestMessagePort();
  const handshakes: Array<{ message: Record<string, unknown>; transfer: unknown[]; targetOrigin: unknown }> = [];
  const parent = {
    postMessage: (message: Record<string, unknown>, targetOrigin: unknown, transfer: unknown[] = []) => {
      handshakes.push({ message, targetOrigin, transfer });
    },
  };
  const windowObject: Record<string, unknown> = { parent };
  class MessageChannelStub {
    port1 = port1;
    port2 = port2;
  }
  vm.runInNewContext(createThMiniAppBridgePortBootstrapScript(catalog, capabilities, nonce), {
    window: windowObject,
    document: { addEventListener: () => undefined, currentScript: { remove: () => undefined } },
    crypto: { randomUUID: () => "request-from-app" },
    MessageChannel: MessageChannelStub,
    Map,
    Set,
    Promise,
    Date,
    JSON,
    Error,
    Object,
  });
  return { port1, port2, handshakes, windowObject };
}

function createWebViewContext() {
  const outbound: string[] = [];
  let messageListener: ((event: { data: unknown }) => void) | undefined;
  const windowObject: Record<string, unknown> = {
    ReactNativeWebView: { postMessage: (value: string) => { outbound.push(value); } },
    addEventListener: (type: string, listener: typeof messageListener) => {
      if (type === "message") messageListener = listener;
    },
  };
  vm.runInNewContext(createThMiniAppWebViewBootstrapScript(catalog, bridge, token), {
    window: windowObject,
    document: { addEventListener: () => undefined },
    crypto: { randomUUID: () => "native-request" },
    Map,
    Set,
    Promise,
    Date,
    JSON,
    Error,
    Object,
  });
  return { outbound, windowObject, listener: () => messageListener };
}

test("the native host maps backend.invoke to the authenticated API with its SDK request ID", async () => {
  const calls: unknown[][] = [];
  const host = createThMiniAppBridgeHost({
    instanceId: "ins_1",
    appId: "th_mini_app_1",
    sessionId: "bridge_1",
    token,
    capabilities: bridge,
    api: {
      ...bridgeApi(),
      invokeBridge: async (...args: unknown[]) => {
        calls.push(args);
        return { ok: true as const, requestId: "sdk-request-1", method: "workspace.read", result: { path: "README.md", content: "hello" }, replayed: false };
      },
    } as never,
  });

  const response = await host.handleMessage(nativeEnvelope(sdkRequest("backend.invoke", {
    method: "workspace.read",
    input: { path: "README.md" },
    options: { clientRequestId: "client-1", timeoutMs: 1_000 },
  })));

  assert.deepEqual(response, {
    channel: TH_MINI_APP_BRIDGE_RPC_CHANNEL,
    version: TH_MINI_APP_BRIDGE_RPC_VERSION,
    type: "response",
    requestId: "sdk-request-1",
    ok: true,
    result: { path: "README.md", content: "hello" },
  });
  assert.deepEqual(calls[0]?.slice(0, 3), ["ins_1", "th_mini_app_1", "bridge_1"]);
  assert.deepEqual(calls[0]?.[3], {
    requestId: "sdk-request-1",
    method: "workspace.read",
    input: { path: "README.md" },
    options: { clientRequestId: "client-1", timeoutMs: 1_000 },
  });
});

test("the native host forwards cancel and catalog without exposing a second API", async () => {
  const calls: unknown[][] = [];
  const host = createThMiniAppBridgeHost({
    instanceId: "ins_1",
    appId: "th_mini_app_1",
    sessionId: "bridge_1",
    token,
    capabilities: bridge,
    api: {
      invokeBridge: bridgeApi().invokeBridge,
      cancelBridge: async (...args: unknown[]) => { calls.push(["cancel", ...args]); return { cancelled: true }; },
      catalogBridge: async (...args: unknown[]) => { calls.push(["catalog", ...args]); return catalog; },
    } as never,
  });

  assert.deepEqual(await host.handleMessage(nativeEnvelope(sdkRequest("backend.cancel", { requestId: "sdk-request-1" }))), {
    channel: TH_MINI_APP_BRIDGE_RPC_CHANNEL,
    version: TH_MINI_APP_BRIDGE_RPC_VERSION,
    type: "response",
    requestId: "sdk-request-1",
    ok: true,
    result: { cancelled: true },
  });
  assert.deepEqual(await host.handleMessage(nativeEnvelope(sdkRequest("backend.catalog", {}))), {
    channel: TH_MINI_APP_BRIDGE_RPC_CHANNEL,
    version: TH_MINI_APP_BRIDGE_RPC_VERSION,
    type: "response",
    requestId: "sdk-request-1",
    ok: true,
    result: catalog,
  });
  assert.deepEqual(calls, [
    ["cancel", "ins_1", "th_mini_app_1", "bridge_1", { requestId: "sdk-request-1" }],
    ["catalog", "ins_1", "th_mini_app_1", "bridge_1"],
  ]);
});

test("the native host denies SDK operations outside the session capability document", async () => {
  const host = createThMiniAppBridgeHost({
    instanceId: "ins_1",
    appId: "th_mini_app_1",
    sessionId: "bridge_1",
    token,
    capabilities: { invoke: false, cancel: false, catalog: false },
    api: bridgeApi() as never,
  });

  const response = await host.handleMessage(nativeEnvelope(sdkRequest("backend.invoke", {
    method: "workspace.read",
    input: { path: "README.md" },
  })));
  assert.equal(response?.ok, false);
  assert.equal(response && !response.ok ? response.error.code : undefined, "capability_denied");
});

test("the native host ignores unrelated, malformed, and unauthenticated messages", async () => {
  const host = createThMiniAppBridgeHost({
    instanceId: "ins_1",
    appId: "th_mini_app_1",
    sessionId: "bridge_1",
    token,
    capabilities: bridge,
    api: bridgeApi() as never,
  });
  assert.equal(await host.handleMessage({ type: "unrelated" }), undefined);
  assert.equal(await host.handleMessage(nativeEnvelope(sdkRequest("backend.catalog", {}), "wrong-token-0123456789")), undefined);
});

test("the Web bootstrap exposes the shared thMiniApp SDK façade, not the old Bridge API", () => {
  const { windowObject, handshakes, port1, port2 } = createPortBootstrapContext();
  const sdk = windowObject.thMiniApp as Record<string, unknown>;
  assert.equal(windowObject.taskHandoffThMiniApp, undefined);
  assert.equal(sdk.available, true);
  assert.deepEqual(Object.keys(sdk.backend as object).sort(), ["available", "cancel", "capabilities", "catalog", "hasMethod", "invoke", "methods"]);
  assert.equal(JSON.stringify(handshakes[0]?.message), JSON.stringify({
    channel: TH_MINI_APP_BRIDGE_HANDSHAKE_CHANNEL,
    version: TH_MINI_APP_BRIDGE_HANDSHAKE_VERSION,
    type: "hello",
    nonce: handshakeNonce,
  }));
  assert.equal(handshakes[0]?.transfer.length, 1);
  assert.equal(handshakes[0]?.transfer[0], port2);
  assert.equal(port1.onmessage === null, false);
});

test("Web MessagePort and mobile WebView hosts expose the same SDK surface", () => {
  const { windowObject: portWindow } = createPortBootstrapContext();
  const { windowObject: webViewWindow } = createWebViewContext();
  const shape = (value: unknown) => {
    const sdk = value as { available: boolean; backend: Record<string, unknown>; dispose: unknown };
    return {
      available: sdk.available,
      backend: Object.keys(sdk.backend).sort(),
      dispose: typeof sdk.dispose,
    };
  };
  assert.deepEqual(shape(portWindow.thMiniApp), shape(webViewWindow.thMiniApp));
});

test("the port host accepts one matching handshake and stops responding after close", async () => {
  const port = new TestMessagePort();
  const calls: unknown[][] = [];
  const host = createThMiniAppBridgePortHost({
    instanceId: "ins_1",
    appId: "th_mini_app_1",
    sessionId: "bridge_1",
    handshakeNonce,
    capabilities: bridge,
    api: {
      ...bridgeApi(),
      invokeBridge: async (...args: unknown[]) => {
        calls.push(args);
        return { ok: true as const, requestId: "port-request", method: "workspace.read", result: { path: "README.md" }, replayed: false };
      },
    } as never,
  });
  const hello = {
    channel: TH_MINI_APP_BRIDGE_HANDSHAKE_CHANNEL,
    version: TH_MINI_APP_BRIDGE_HANDSHAKE_VERSION,
    type: "hello",
    nonce: handshakeNonce,
  };

  assert.equal(host.acceptHandshake({ ...hello, nonce: "wrong-nonce-0123456789abcdef" }, port as unknown as MessagePort), false);
  assert.equal(host.acceptHandshake(hello, port as unknown as MessagePort), true);
  assert.equal(host.acceptHandshake(hello, port as unknown as MessagePort), false);

  const listener = port.onmessage;
  listener?.({
    data: sdkRequest("backend.invoke", { method: "workspace.read", input: { path: "README.md" } }, "port-request"),
  });
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.deepEqual(port.messages[0], {
    channel: TH_MINI_APP_BRIDGE_RPC_CHANNEL,
    version: TH_MINI_APP_BRIDGE_RPC_VERSION,
    type: "response",
    requestId: "port-request",
    ok: true,
    result: { path: "README.md" },
  });
  assert.equal(calls.length, 1);
  assert.equal(calls[0]?.[3] && (calls[0]?.[3] as { requestId?: string }).requestId, "port-request");

  host.close();
  assert.equal(port.closed, true);
  const messageCount = port.messages.length;
  listener?.({ data: sdkRequest("backend.invoke", { method: "workspace.read", input: { path: "README.md" } }, "late-request") });
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(port.messages.length, messageCount);
  assert.equal(calls.length, 1);
});

test("the WebView bootstrap sends only the SDK envelope and resolves its matching response", async () => {
  const { outbound, windowObject, listener } = createWebViewContext();
  const sdk = windowObject.thMiniApp as { backend: { invoke(input: unknown, method: unknown, options: unknown): Promise<unknown> } };
  const pending = sdk.backend.invoke("workspace.read", { path: "README.md" }, { clientRequestId: "client-1" });
  const envelope = JSON.parse(outbound[0]!);
  assert.equal(envelope.token, token);
  assert.equal(envelope.request.operation, "backend.invoke");
  assert.equal(envelope.request.payload.method, "workspace.read");
  assert.equal(envelope.request.payload.options.clientRequestId, "client-1");
  assert.equal(JSON.stringify(envelope).includes("bridge_1"), false);

  const response = {
    channel: TH_MINI_APP_BRIDGE_RPC_CHANNEL,
    version: TH_MINI_APP_BRIDGE_RPC_VERSION,
    type: "response" as const,
    requestId: envelope.request.requestId,
    ok: true as const,
    result: { path: "README.md", content: "hello" },
  };
  listener()?.({ data: JSON.stringify(response) });
  assert.deepEqual(await pending, { path: "README.md", content: "hello" });
  assert.match(createThMiniAppWebViewResponseScript(response), /dispatchEvent\(new MessageEvent/u);
});

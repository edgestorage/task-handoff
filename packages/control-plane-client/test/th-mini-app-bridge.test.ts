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
  createThMiniAppStandaloneBootstrapScript,
  type ThMiniAppSessionHost,
  createThMiniAppWebViewBootstrapScript,
  createThMiniAppWebViewResponseScript,
} from "../src/th-mini-app-bridge.ts";
import {
  TH_MINI_APP_AGENT_CHANNEL,
  TH_MINI_APP_AGENT_CHANNEL_VERSION,
} from "@task-handoff/th-mini-app-protocol";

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
  operation: "backend.invoke" | "backend.cancel" | "backend.catalog" | "session.getState" | "session.sendMessage" | "session.setInput",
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

test("standalone apps get immutable metadata, no legacy aliases and a settled session error", async () => {
  const guest: Record<string, any> = {};
  const app = { id: "app-a", name: "</script> Panel", revision: 4 };
  const script = createThMiniAppStandaloneBootstrapScript(app);
  assert.doesNotMatch(script, /<\/script>/);
  vm.runInNewContext(script, { window: guest, document: { addEventListener() {} } });
  const sdk = guest.thapp;
  assert.deepEqual({ ...sdk.app }, app);
  assert.ok(Object.isFrozen(sdk.app));
  for (const key of ["agent", "composer", "ui", "context"]) assert.equal(key in sdk, false);
  await assert.rejects(sdk.session.getState(), { code: "no_session_context" });
  await assert.rejects(sdk.session.setInput({ text: "张三" }), { code: "no_session_context" });
  await assert.rejects(sdk.session.sendMessage({ text: " " }), { code: "input_invalid" });
});

test("session access is bound by the host and separates read, send, steering and confirmation", async () => {
  const sent: unknown[] = [];
  let approved = false;
  const summary = {
    id: "owner", title: "Plan", agent: "codex", status: "running", phase: "tool", actions: { send: true, interrupt: true },
    queue: { items: [{ text: "private" }] }, lastMessage: "private",
  } as ReturnType<ThMiniAppSessionHost["current"]>;
  const aiSession: ThMiniAppSessionHost = {
    id: "owner", current: () => summary, subscribe: () => () => {}, confirm: async () => approved,
    async send(input) { sent.push(input); return { action: "queue", queueId: "queued", session: summary }; },
  };
  const base = { token, instanceId: "instance", appId: "app", sessionId: "bridge", capabilities: bridge, api: bridgeApi() };
  const read = nativeEnvelope(sdkRequest("session.getState", {}));
  const send = nativeEnvelope(sdkRequest("session.sendMessage", { text: "hello", sessionId: "wrong", mode: "queue", approved: true }));
  const steer = nativeEnvelope(sdkRequest("session.sendMessage", { text: "hello", mode: "steer" }));
  const denied = async (host: ReturnType<typeof createThMiniAppBridgeHost>, request: typeof read, code: string) => {
    const result = await host.handleMessage(request);
    assert.equal(result && !result.ok && result.error.code, code);
  };
  await denied(createThMiniAppBridgeHost(base), read, "no_session_context");
  await denied(createThMiniAppBridgeHost({ ...base, aiSession, expiresAt: new Date(0).toISOString(), hostPermissions: ["session.read"] }), read, "no_session_context");
  await denied(createThMiniAppBridgeHost({ ...base, aiSession }), read, "capability_denied");
  const host = createThMiniAppBridgeHost({ ...base, aiSession, hostPermissions: ["session.read", "session.send"] });
  const state = await host.handleMessage(read);
  assert.deepEqual(state?.ok && state.result, {
    id: "owner", title: "Plan", agent: "codex", status: "running", phase: "tool", queueCount: 1,
    canSend: true, canSteer: true, canInterrupt: true,
  });
  await denied(host, send, "cancelled");
  approved = true;
  await denied(host, steer, "capability_denied");
  const reply = await host.handleMessage(send);
  assert.deepEqual(reply?.ok && reply.result, { action: "queue", queueId: "queued" });
  assert.deepEqual(sent, [{ text: "hello", mode: "queue" }]);
  aiSession.confirm = async () => { host.close(); return true; };
  await denied(host, send, "cancelled");
  assert.equal(sent.length, 1);
});

test("session.input writes only the bound composer, never discloses drafts or authorizes sending", async () => {
  const { windowObject, port1, handshakes } = createPortBootstrapContext();
  const edits: unknown[] = [];
  const aiSession: ThMiniAppSessionHost = {
    id: "bound", current: () => ({ id: "bound", agent: "codex", status: "running", queue: { items: [] } }) as ReturnType<ThMiniAppSessionHost["current"]>,
    subscribe: () => () => {}, confirm: async () => assert.fail(), send: async () => assert.fail(),
    setInput(edit) { edits.push(edit); return true; },
  };
  const options = { instanceId: "instance", appId: "owner", appName: "通讯录", sessionId: "bridge", capabilities: bridge, api: bridgeApi(), aiSession };
  const host = createThMiniAppBridgePortHost({ ...options, handshakeNonce, hostPermissions: ["session.input"] });
  const endpoint = new TestMessagePort();
  endpoint.postMessage = data => port1.onmessage?.({ data });
  port1.postMessage = data => endpoint.onmessage?.({ data });
  assert.ok(host.acceptHandshake(handshakes[0].message, endpoint as unknown as MessagePort));
  const session = (windowObject.thapp as any).session;
  assert.equal(await session.setInput({ text: " 张三 ", mentionSelf: true, appId: "other", sessionId: "other" }), undefined);
  await session.setInput({ text: "", mode: "replace", focus: false });
  await assert.rejects(session.setInput({ text: "hello", mentionSelf: "true" }), { code: "input_invalid" });
  await assert.rejects(session.getState(), { code: "capability_denied" });
  await assert.rejects(session.sendMessage({ text: "hello" }), { code: "capability_denied" });
  windowObject.navigator = { userActivation: { isActive: false } };
  await assert.rejects(session.setInput({ text: "background" }), { code: "capability_denied" });
  const native = createThMiniAppBridgeHost({ ...options, token, hostPermissions: ["session.send", "session.read"] });
  const request = nativeEnvelope(sdkRequest("session.setInput", { text: "unauthorized" }));
  const result = await native.handleMessage(request);
  assert.equal(result && !result.ok && result.error.code, "capability_denied");
  assert.deepEqual(edits, [
    { text: " 张三 ", mode: "insert", focus: true, app: { id: "owner", name: "通讯录" } },
    { text: "", mode: "replace", focus: false, app: undefined },
  ]);
  host.close();
  native.close();
});

test("session changes reach the injected SDK once and unsubscribe on disposal", async () => {
  const { windowObject, port1, handshakes } = createPortBootstrapContext();
  const summary = { id: "target", title: "Test", agent: "codex", status: "idle", queue: { items: [] } };
  let update: (() => void) | undefined;
  const host = createThMiniAppBridgePortHost({
    instanceId: "instance", appId: "app", sessionId: "bridge", handshakeNonce, capabilities: bridge, api: bridgeApi(),
    hostPermissions: ["session.read"], aiSession: {
      id: "target", current: () => summary as ReturnType<ThMiniAppSessionHost["current"]>,
      subscribe(listener) { update = listener; return () => { update = undefined; }; },
      confirm: async () => false, send: async () => assert.fail(),
    },
  });
  const endpoint = new TestMessagePort();
  endpoint.postMessage = (data) => port1.onmessage?.({ data });
  port1.postMessage = (data) => endpoint.onmessage?.({ data });
  assert.ok(host.acceptHandshake(handshakes[0].message, endpoint as unknown as MessagePort));
  const session = (windowObject.thapp as any).session;
  assert.equal((await session.getState()).status, "idle");
  const statuses: string[] = [];
  const stop = session.onStateChange((state: { status: string }) => statuses.push(state.status));
  summary.status = "running";
  update?.();
  update?.();
  stop();
  summary.status = "idle";
  update?.();
  assert.deepEqual(statuses, ["running"]);
  host.close();
  assert.equal(update, undefined);
});

function createPortBootstrapContext(capabilities = bridge, nonce = handshakeNonce, agentTools: string[] = []) {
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
  vm.runInNewContext(createThMiniAppBridgePortBootstrapScript(catalog, capabilities, nonce, agentTools), {
    window: windowObject,
    document: { addEventListener: () => undefined, currentScript: { remove: () => undefined } },
    crypto: { randomUUID: () => "request-from-app" },
    MessageChannel: MessageChannelStub,
    AbortController,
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

test("the Web bootstrap exposes the shared thapp SDK façade, not the old Bridge API", () => {
  const { windowObject, handshakes, port1, port2 } = createPortBootstrapContext();
  const sdk = windowObject.thapp as Record<string, unknown>;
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

test("a Widget frontend can register and answer declared agent tools without a backend", async () => {
  const { windowObject, port1 } = createPortBootstrapContext(
    { invoke: false, cancel: false, catalog: false },
    handshakeNonce,
    ["lookup.weather"],
  );
  const sdk = windowObject.thapp as {
    tools: {
      names: string[];
      register(tool: string, handler: (args: Record<string, unknown>, context: { signal: AbortSignal }) => unknown): () => void;
      onInvoked(listener: (event: Record<string, unknown>) => void): () => void;
    };
  };
  assert.deepEqual(Array.from(sdk.tools.names), ["lookup.weather"]);
  assert.throws(
    () => sdk.tools.register("lookup.unknown", () => undefined),
    (error: any) => error.code === "agent_tool_not_declared",
  );
  sdk.tools.register("lookup.weather", (args) => ({ text: `Weather in ${String(args.city)}` }));

  let invoked: Record<string, unknown> | undefined;
  sdk.tools.onInvoked((event) => { invoked = event; });
  port1.onmessage?.({
    data: {
      channel: TH_MINI_APP_AGENT_CHANNEL,
      version: TH_MINI_APP_AGENT_CHANNEL_VERSION,
      type: "agent.invoke",
      requestId: "agent-runtime-1",
      tool: "lookup.weather",
      arguments: { city: "Shanghai" },
    },
  });
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.deepEqual(JSON.parse(JSON.stringify(port1.messages.find((message: any) => message.type === "agent.response"))), {
    channel: TH_MINI_APP_AGENT_CHANNEL,
    version: TH_MINI_APP_AGENT_CHANNEL_VERSION,
    type: "agent.response",
    requestId: "agent-runtime-1",
    ok: true,
    result: {
      content: [{ type: "text", text: "{\"text\":\"Weather in Shanghai\"}" }],
      structuredContent: { text: "Weather in Shanghai" },
      isError: false,
    },
  });

  port1.onmessage?.({
    data: {
      channel: TH_MINI_APP_AGENT_CHANNEL,
      version: TH_MINI_APP_AGENT_CHANNEL_VERSION,
      type: "agent.invoked",
      invocationId: "backend-call-1",
      tool: "items.list",
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      isError: false,
    },
  });
  assert.equal(invoked?.invocationId, "backend-call-1");
  assert.equal(invoked?.tool, "items.list");
});

test("agent cancellation reaches the frontend handler and rejects the pending host call", async () => {
  const port = new TestMessagePort();
  const host = createThMiniAppBridgePortHost({
    instanceId: "ins_1",
    appId: "th_mini_app_1",
    sessionId: "bridge_1",
    handshakeNonce,
    capabilities: bridge,
    api: bridgeApi() as never,
  });
  const hello = {
    channel: TH_MINI_APP_BRIDGE_HANDSHAKE_CHANNEL,
    version: TH_MINI_APP_BRIDGE_HANDSHAKE_VERSION,
    type: "hello",
    nonce: handshakeNonce,
  };
  assert.equal(host.acceptHandshake(hello, port as unknown as MessagePort), true);
  const pending = host.invokeAgentTool({
    requestId: "agent-cancel-1",
    tool: "lookup.weather",
    arguments: { city: "Shanghai" },
    timeoutMs: 5_000,
  });
  assert.equal(host.cancelAgentTool("agent-cancel-1"), true);
  await assert.rejects(pending, (error: any) => error.code === "AGENT_TOOL_CANCELLED");
  assert.deepEqual(port.messages.find((message: any) => message.type === "agent.cancel"), {
    channel: TH_MINI_APP_AGENT_CHANNEL,
    version: TH_MINI_APP_AGENT_CHANNEL_VERSION,
    type: "agent.cancel",
    requestId: "agent-cancel-1",
  });
  assert.equal(host.cancelAgentTool("agent-cancel-1"), false);

  const { windowObject, port1 } = createPortBootstrapContext(
    { invoke: false, cancel: false, catalog: false },
    handshakeNonce,
    ["lookup.weather"],
  );
  const sdk = windowObject.thapp as {
    tools: {
      register(tool: string, handler: (args: Record<string, unknown>, context: { signal: AbortSignal }) => unknown): () => void;
    };
  };
  let signal: AbortSignal | undefined;
  sdk.tools.register("lookup.weather", (_args, context) => {
    signal = context.signal;
    return new Promise((_resolve, reject) => {
      context.signal.addEventListener("abort", () => reject(Object.assign(new Error("cancelled"), { code: "agent_tool_cancelled" })), { once: true });
    });
  });
  port1.onmessage?.({
    data: {
      channel: TH_MINI_APP_AGENT_CHANNEL,
      version: TH_MINI_APP_AGENT_CHANNEL_VERSION,
      type: "agent.invoke",
      requestId: "agent-runtime-cancel-1",
      tool: "lookup.weather",
      arguments: { city: "Shanghai" },
    },
  });
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(signal?.aborted, false);
  port1.onmessage?.({
    data: {
      channel: TH_MINI_APP_AGENT_CHANNEL,
      version: TH_MINI_APP_AGENT_CHANNEL_VERSION,
      type: "agent.cancel",
      requestId: "agent-runtime-cancel-1",
    },
  });
  assert.equal(signal?.aborted, true);
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(port1.messages.some((message: any) => message.type === "agent.response" && message.requestId === "agent-runtime-cancel-1"), false);
});

test("the port host relays agent calls and rejects pending calls when the surface closes", async () => {
  const port = new TestMessagePort();
  const host = createThMiniAppBridgePortHost({
    instanceId: "ins_1",
    appId: "th_mini_app_1",
    sessionId: "bridge_1",
    handshakeNonce,
    capabilities: bridge,
    api: bridgeApi() as never,
  });
  const hello = {
    channel: TH_MINI_APP_BRIDGE_HANDSHAKE_CHANNEL,
    version: TH_MINI_APP_BRIDGE_HANDSHAKE_VERSION,
    type: "hello",
    nonce: handshakeNonce,
  };
  assert.equal(host.acceptHandshake(hello, port as unknown as MessagePort), true);
  const listener = port.onmessage;
  const pending = host.invokeAgentTool({ tool: "lookup.weather", arguments: { city: "Shanghai" }, timeoutMs: 5_000 });
  const request = port.messages.find((message: any) => message.type === "agent.invoke") as Record<string, any>;
  assert.equal(request?.tool, "lookup.weather");
  assert.deepEqual(request?.arguments, { city: "Shanghai" });
  listener?.({
    data: {
      channel: TH_MINI_APP_AGENT_CHANNEL,
      version: TH_MINI_APP_AGENT_CHANNEL_VERSION,
      type: "agent.response",
      requestId: request?.requestId,
      ok: true,
      result: {
        content: [{ type: "text", text: "{\"text\":\"clear\"}" }],
        structuredContent: { text: "clear" },
        isError: false,
      },
    },
  });
  assert.deepEqual(await pending, {
    content: [{ type: "text", text: "{\"text\":\"clear\"}" }],
    structuredContent: { text: "clear" },
    isError: false,
  });

  const lost = host.invokeAgentTool({ tool: "lookup.weather", arguments: { city: "Beijing" }, timeoutMs: 5_000 });
  host.close();
  await assert.rejects(lost, (error: any) => error.code === "AGENT_SURFACE_LOST");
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
  assert.deepEqual(shape(portWindow.thapp), shape(webViewWindow.thapp));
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
  const sdk = windowObject.thapp as { backend: { invoke(input: unknown, method: unknown, options: unknown): Promise<unknown> } };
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

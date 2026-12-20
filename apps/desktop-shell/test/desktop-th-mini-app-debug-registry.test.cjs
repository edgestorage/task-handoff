const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const test = require("node:test");
const WebSocket = require("ws");

const { DesktopThMiniAppDebugRegistry, PARTITION_PREFIX } = require("../src/desktop-th-mini-app-debug-registry.cjs");

function fakeHost(id = 11) {
  return {
    id,
    destroyed: false,
    sent: [],
    isDestroyed() {
      return this.destroyed;
    },
    send(channel, payload) {
      this.sent.push({ channel, payload });
    },
  };
}

function fakeGuest(id = 41) {
  const guest = new EventEmitter();
  const debuggerApi = new EventEmitter();
  const calls = [];
  let attached = false;
  debuggerApi.attach = (version) => {
    attached = true;
    calls.push(["attach", version]);
  };
  debuggerApi.detach = () => {
    attached = false;
    calls.push(["detach"]);
  };
  debuggerApi.isAttached = () => attached;
  debuggerApi.sendCommand = async (method, params) => {
    calls.push(["sendCommand", method, params]);
    return { method };
  };
  guest.id = id;
  guest.debugger = debuggerApi;
  guest.calls = calls;
  guest.sent = [];
  guest.destroyed = false;
  guest.isDestroyed = () => guest.destroyed;
  guest.send = (channel, payload) => guest.sent.push({ channel, payload });
  guest.openDevTools = () => calls.push(["openDevTools"]);
  guest.destroy = () => {
    guest.destroyed = true;
    guest.emit("destroyed");
  };
  return guest;
}

function fakeWebSocket() {
  const socket = new EventEmitter();
  socket.readyState = WebSocket.OPEN;
  socket.sent = [];
  socket.send = (value) => socket.sent.push(JSON.parse(value));
  socket.close = () => socket.emit("close");
  return socket;
}

function createRegistry() {
  const partitions = [];
  const sockets = [];
  const registry = new DesktopThMiniAppDebugRegistry({
    sessionApi: {
      fromPartition(partition) {
        partitions.push(partition);
        return { id: `session_${partitions.length}` };
      },
    },
    createWebSocket(url, options) {
      const socket = fakeWebSocket();
      socket.url = url;
      socket.options = options;
      sockets.push(socket);
      return socket;
    },
    logInfo() {},
    logError() {},
  });
  return { registry, partitions, sockets };
}

async function registerSurface() {
  const harness = createRegistry();
  const host = fakeHost();
  const guest = fakeGuest();
  const prepared = harness.registry.prepareSurface({
    host,
    instanceId: "instance_1",
    appId: "th_mini_app_1",
    entryDocumentUrl: "https://control-plane.example.com/th-mini-apps/th_mini_app_1/entry",
  });
  assert.equal(prepared.ok, true);
  assert.equal(prepared.partition.startsWith(PARTITION_PREFIX), true);
  assert.equal(prepared.partition.startsWith("persist:"), false);
  const surface = harness.registry.surfaceForPartition(host, prepared.partition);
  assert.equal(surface?.surfaceRef, prepared.surfaceRef);
  assert.equal(harness.registry.attachGuest(surface, guest), true);
  assert.deepEqual(host.sent.at(-1), {
    channel: "task-handoff:th-mini-app-debug-guest-attached",
    payload: { surfaceRef: prepared.surfaceRef, instanceId: "instance_1", appId: "th_mini_app_1" },
  });
  const nonce = "n".repeat(32);
  const registered = await harness.registry.registerTarget({
    host,
    surfaceRef: prepared.surfaceRef,
    debugSessionRef: "debug_session_1",
    targetRef: "debug_target_1",
    hostRelayPath: "/api/controlled-instances/instance_1/th-mini-apps/th_mini_app_1/debug/host/debug_target_1?token=host_token",
    handshakeNonce: nonce,
  });
  assert.deepEqual(registered, { ok: true });
  assert.deepEqual(guest.calls[0], ["attach", "1.3"]);
  const socket = harness.sockets[0];
  assert.equal(socket.url, "wss://control-plane.example.com/api/controlled-instances/instance_1/th-mini-apps/th_mini_app_1/debug/host/debug_target_1?token=host_token");
  assert.equal(socket.options.maxPayload, 2 * 1024 * 1024);
  socket.emit("open");
  assert.deepEqual(socket.sent[0], { type: "register", debugSessionRef: "debug_session_1", targetRef: "debug_target_1" });
  socket.emit("message", JSON.stringify({
    type: "ready",
    debugSessionRef: "debug_session_1",
    targetRef: "debug_target_1",
  }));
  assert.equal(host.sent.at(-1).channel, "task-handoff:th-mini-app-debug-ready");
  return { ...harness, host, guest, socket, prepared, nonce };
}

test("debug surfaces use isolated partitions and bind one target per host guest", async () => {
  const harness = await registerSurface();
  const otherHost = fakeHost(12);
  assert.equal(harness.registry.surfaceForPartition(otherHost, harness.prepared.partition), undefined);
  const duplicate = await harness.registry.registerTarget({
    host: harness.host,
    surfaceRef: harness.prepared.surfaceRef,
    debugSessionRef: "debug_session_2",
    targetRef: "debug_target_2",
    hostRelayPath: "/host/debug_target_2",
    handshakeNonce: "x".repeat(32),
  });
  assert.equal(duplicate.code, "TH_MINI_APP_DEBUG_TARGET_CONFLICT");
});

test("Bridge and CDP envelopes stay on the registered target and enforce the profile", async () => {
  const harness = await registerSurface();
  assert.equal(harness.registry.handleBridgeSend({
    sender: harness.guest,
    envelope: {
      token: "wrong",
      request: { channel: "task-handoff.th-mini-app-sdk", version: 1, type: "request", requestId: "req_1" },
    },
  }), false);
  assert.equal(harness.registry.handleBridgeSend({
    sender: harness.guest,
    envelope: {
      token: harness.nonce,
      request: { channel: "task-handoff.th-mini-app-sdk", version: 1, type: "request", requestId: "req_1", operation: "backend.catalog" },
    },
  }), true);
  assert.deepEqual(harness.socket.sent.at(-1), {
    type: "bridge-request",
    requestId: "req_1",
    request: { channel: "task-handoff.th-mini-app-sdk", version: 1, type: "request", requestId: "req_1", operation: "backend.catalog" },
  });

  harness.socket.emit("message", JSON.stringify({ type: "command", id: 1, method: "Page.navigate" }));
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(harness.guest.calls.some((call) => call[0] === "sendCommand" && call[1] === "Page.navigate"), false);
  assert.deepEqual(harness.socket.sent.at(-1), {
    type: "response",
    id: 1,
    error: {
      code: -32601,
      message: "The CDP method is outside the TH Mini App debug profile.",
      data: "TH_MINI_APP_DEBUG_CDP_METHOD_DENIED",
    },
  });

  harness.socket.emit("message", JSON.stringify({ type: "command", id: 2, method: "Runtime.evaluate", params: { expression: "1 + 1" } }));
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(harness.guest.calls.find((call) => call[0] === "sendCommand"), ["sendCommand", "Runtime.evaluate", { expression: "1 + 1" }]);
  assert.deepEqual(harness.socket.sent.at(-1), { type: "response", id: 2, result: { method: "Runtime.evaluate" } });
});

test("backend traces are validated and forwarded only to their host surface", async () => {
  const harness = await registerSurface();
  const trace = {
    phase: "end",
    requestId: "req_debug_1",
    method: "workspace.read",
    at: "2026-11-29T12:00:00.125Z",
    durationMs: 125,
    ok: true,
    inputBytes: 42,
    resultBytes: 96,
    hostCalls: [{
      at: "2026-11-29T12:00:00.050Z",
      operation: "fs.readFile",
      capability: "workspace.read",
      outcome: "allowed",
    }],
    stderr: [{ at: "2026-11-29T12:00:00.100Z", line: "backend warning" }],
    hostCallsTruncated: false,
    stderrTruncated: false,
  };
  harness.socket.emit("message", JSON.stringify({ type: "trace", trace }));
  assert.deepEqual(harness.host.sent.at(-1), {
    channel: "task-handoff:th-mini-app-debug-trace",
    payload: {
      surfaceRef: harness.prepared.surfaceRef,
      targetRef: "debug_target_1",
      debugSessionRef: "debug_session_1",
      trace,
    },
  });
  assert.equal(harness.registry.surfaceForPartition(harness.host, harness.prepared.partition)?.status, "ready");
});

test("malformed backend traces revoke the target", async () => {
  const harness = await registerSurface();
  harness.socket.emit("message", JSON.stringify({
    type: "trace",
    trace: {
      phase: "end",
      requestId: "req_debug_1",
      method: "workspace.read",
      at: "2026-11-29T12:00:00.125Z",
      durationMs: 125,
      ok: true,
      inputBytes: 42,
      resultBytes: 96,
      hostCalls: [{
        at: "2026-11-29T12:00:00.050Z",
        operation: "fs.readFile",
        capability: "workspace.read",
        outcome: "unexpected",
      }],
      stderr: [],
      hostCallsTruncated: false,
      stderrTruncated: false,
    },
  }));
  assert.equal(harness.host.sent.at(-1).channel, "task-handoff:th-mini-app-debug-revoked");
  assert.equal(harness.host.sent.at(-1).payload.code, "TH_MINI_APP_DEBUG_HOST_MESSAGE_INVALID");
  assert.equal(harness.guest.calls.some((call) => call[0] === "detach"), true);
});

test("guest destruction detaches the debugger and removes the opaque target", async () => {
  const harness = await registerSurface();
  harness.guest.destroy();
  assert.equal(harness.guest.calls.some((call) => call[0] === "detach"), true);
  const release = harness.registry.releaseSurface(harness.prepared.surfaceRef);
  assert.deepEqual(release, { ok: true });
  assert.equal(harness.registry.surfaceForPartition(harness.host, harness.prepared.partition), undefined);
});

test("debug surface configures webauthn account selection on its isolated session", () => {
  const configured = [];
  const cleanup = [];
  const registry = new DesktopThMiniAppDebugRegistry({
    sessionApi: {
      fromPartition(partition) {
        return { id: `session_${partition}`, partition };
      },
    },
    configureWebAuthnSession(guestSession) {
      configured.push(guestSession);
      return () => cleanup.push(guestSession);
    },
    logInfo() {},
    logError() {},
  });
  const host = fakeHost();
  const prepared = registry.prepareSurface({
    host,
    instanceId: "instance_1",
    appId: "th_mini_app_1",
    entryDocumentUrl: "https://control-plane.example.com/th-mini-apps/th_mini_app_1/entry",
  });
  assert.equal(prepared.ok, true);
  assert.equal(configured.length, 1);
  assert.equal(configured[0].partition, prepared.partition);
  assert.deepEqual(cleanup, []);
  assert.deepEqual(registry.releaseSurface(prepared.surfaceRef), { ok: true });
  assert.deepEqual(cleanup, [configured[0]]);
});

test("oversized host messages revoke the target instead of being parsed", async () => {
  const harness = await registerSurface();
  harness.socket.emit("message", Buffer.alloc(2 * 1024 * 1024 + 1, 0x20));
  assert.equal(harness.host.sent.at(-1).channel, "task-handoff:th-mini-app-debug-revoked");
  assert.equal(harness.host.sent.at(-1).payload.code, "TH_MINI_APP_DEBUG_MESSAGE_TOO_LARGE");
  assert.equal(harness.guest.calls.some((call) => call[0] === "detach"), true);
});

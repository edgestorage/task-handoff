const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const test = require("node:test");

const { CONTROL_PLANE_PROTOCOL_VERSION, ControlledInstanceSchema, NodeAgentControlPlaneConnectionSchema, NodeAgentHealthSchema, NodeConnectionDiagnosticsSchema } = require("../packages/protocol/src/control-plane.ts");
const { ControlPlaneFleetDirectoryMetaSchema } = require("../packages/protocol/src/control-plane-directory.ts");
const { ControlPlaneNodeAgentClient } = require("../packages/control-plane/src/control-plane/nodes/client.ts");
const { ControlPlaneNodeAgentGateway } = require("../packages/control-plane/src/control-plane/nodes/gateway.ts");
const { NodeConnectionRuntime } = require("../packages/control-plane/src/control-plane/nodes/connection-runtime.ts");
const { createDirectNodeAgentTransport } = require("../packages/control-plane/src/control-plane/nodes/direct-transport.ts");
const { ControlPlaneNodeAgentTunnelTransport, ControlPlaneNodeEventSubscriber } = require("../packages/control-plane/src/control-plane/nodes/tunnel.ts");
const { NodeTunnelIngress } = require("../packages/control-plane/src/control-plane/nodes/tunnel-ingress.ts");
const { WebSocketConnectionSupervisor } = require("../packages/runtime-shared/src/transport/websocket-connection-supervisor.ts");
const { runtimeVersionStateForActual, runtimeVersionStateForReport } = require("../packages/node-agent/src/runtime-version-state.ts");

function fakeClock() {
  let timestamp = 0;
  let sequence = 0;
  const tasks = new Map();
  const setTimeoutFn = (callback, delay) => {
    const handle = { id: ++sequence, unref() {} };
    tasks.set(handle, { callback, at: timestamp + delay });
    return handle;
  };
  const clearTimeoutFn = (handle) => tasks.delete(handle);
  const advance = (duration) => {
    const target = timestamp + duration;
    while (true) {
      const next = [...tasks.entries()]
        .filter(([, task]) => task.at <= target)
        .sort((left, right) => left[1].at - right[1].at || left[0].id - right[0].id)[0];
      if (!next) break;
      tasks.delete(next[0]);
      timestamp = next[1].at;
      next[1].callback();
    }
    timestamp = target;
  };
  return { advance, clearTimeoutFn, now: () => timestamp, setTimeoutFn };
}

test("shared websocket supervisor detects connect handshake and half-open failures", () => {
  const clock = fakeClock();
  const timeouts = [];
  let pings = 0;
  let stable = 0;
  const supervisor = new WebSocketConnectionSupervisor({
    connectTimeoutMs: 10,
    handshakeTimeoutMs: 8,
    heartbeatIntervalMs: 6,
    heartbeatTimeoutMs: 4,
    stableThresholdMs: 20,
    ...clock,
    ping: () => { pings += 1; },
    onStable: () => { stable += 1; },
    onTimeout: (kind) => timeouts.push(kind),
  });

  supervisor.start();
  clock.advance(5);
  supervisor.opened();
  clock.advance(3);
  supervisor.healthy();
  clock.advance(6);
  assert.equal(pings, 1);
  clock.advance(4);
  assert.equal(pings, 2);
  assert.deepEqual(timeouts, []);
  clock.advance(4);
  assert.deepEqual(timeouts, ["heartbeat"]);
  assert.equal(supervisor.phase, "failed");
  assert.equal(stable, 0);
});

test("shared websocket supervisor treats business traffic as liveness and requires consecutive missed probes", () => {
  const clock = fakeClock();
  const timeouts = [];
  let pings = 0;
  const supervisor = new WebSocketConnectionSupervisor({
    heartbeatIntervalMs: 6,
    heartbeatTimeoutMs: 4,
    heartbeatMissThreshold: 2,
    ...clock,
    ping: () => { pings += 1; },
    onTimeout: (kind) => timeouts.push(kind),
  });
  supervisor.start();
  supervisor.opened();
  supervisor.healthy();

  clock.advance(6);
  assert.equal(pings, 1);
  clock.advance(3);
  supervisor.activity();
  clock.advance(6);
  assert.equal(pings, 2);
  clock.advance(4);
  assert.equal(pings, 3);
  supervisor.pong();
  clock.advance(6);
  assert.equal(pings, 4);
  assert.deepEqual(timeouts, []);
});

test("shared websocket supervisor resets retry only after a stable healthy window", () => {
  const clock = fakeClock();
  let stable = 0;
  const supervisor = new WebSocketConnectionSupervisor({
    connectTimeoutMs: 10,
    handshakeTimeoutMs: 10,
    heartbeatIntervalMs: 50,
    heartbeatTimeoutMs: 10,
    stableThresholdMs: 20,
    ...clock,
    ping() {},
    onStable: () => { stable += 1; },
    onTimeout: () => assert.fail("connection should remain healthy"),
  });
  supervisor.start();
  supervisor.opened();
  supervisor.healthy();
  clock.advance(19);
  assert.equal(stable, 0);
  clock.advance(1);
  assert.equal(stable, 1);
  supervisor.close();
});

test("shared websocket supervisor reports current and recent p95 ping RTT", () => {
  const clock = fakeClock();
  const supervisor = new WebSocketConnectionSupervisor({
    heartbeatIntervalMs: 10,
    heartbeatTimeoutMs: 100,
    ...clock,
    ping() {},
    onTimeout: () => assert.fail("connection should remain healthy"),
  });
  supervisor.start();
  supervisor.opened();
  supervisor.healthy();

  for (const rtt of [5, 8, 3, 12]) {
    clock.advance(10);
    clock.advance(rtt);
    supervisor.pong();
  }

  assert.deepEqual(supervisor.diagnostics(), {
    phase: "healthy",
    stable: false,
    pingRttMs: 12,
    pingRttP95Ms: 12,
    lastActivityAt: new Date(clock.now()).toISOString(),
    lastPongAt: new Date(clock.now()).toISOString(),
  });
});

test("control-plane connection diagnostics remain optional across the v0.0.21 boundary", () => {
  const base = {
    id: "connection_1",
    pairingKeyId: "key_1",
    url: "https://control.example.test",
    enabled: true,
    createdAt: "2026-08-18T00:00:00.000Z",
    updatedAt: "2026-08-18T00:00:00.000Z",
    status: "connected",
  };
  assert.equal(NodeAgentControlPlaneConnectionSchema.safeParse(base).success, true);
  assert.deepEqual(NodeAgentControlPlaneConnectionSchema.parse({
    ...base,
    pingRttMs: 18,
    pingRttP95Ms: 31,
    consecutiveReconnects: 2,
    nextRetryAt: "2026-08-18T00:00:05.000Z",
  }), {
    ...base,
    pingRttMs: 18,
    pingRttP95Ms: 31,
    consecutiveReconnects: 2,
    nextRetryAt: "2026-08-18T00:00:05.000Z",
  });
});

test("node connection diagnostics validate the ephemeral public projection", () => {
  assert.deepEqual(NodeConnectionDiagnosticsSchema.parse({
    pingRttMs: 9,
    pingRttP95Ms: 14,
    consecutiveReconnects: 3,
    nextRetryAt: "2026-08-20T00:00:05.000Z",
  }), {
    pingRttMs: 9,
    pingRttP95Ms: 14,
    consecutiveReconnects: 3,
    nextRetryAt: "2026-08-20T00:00:05.000Z",
  });
});

test("runtime projection rejects persisted direct HTTP health until the control API is observed", () => {
  const runtime = new NodeConnectionRuntime();
  const observations = [];
  runtime.onChange((observation) => observations.push(observation));
  const node = {
    id: "node_runtime",
    name: "Node",
    connectionMode: "direct-http",
    connectionEnabled: true,
    status: "online",
    health: "ok",
    auth: { mode: "paired-hmac" },
    labels: {},
    capabilities: {},
    connectionPath: { kind: "direct" },
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
  assert.equal(runtime.project(node).status, "unknown");
  const first = runtime.begin(node.id, "direct-http");
  assert.equal(runtime.project(node).connectionPhase, "connecting");
  const second = runtime.begin(node.id, "direct-http");
  assert.equal(runtime.connected(node.id, first), false);
  assert.equal(runtime.connected(node.id, second), true);
  assert.equal(runtime.project(node).status, "unknown");
  assert.equal(runtime.observedReachable(node), true);
  assert.equal(runtime.project(node).status, "online");
  assert.equal(runtime.project(node).connectionPhase, "healthy");
  assert.deepEqual(runtime.project(node).connectionDiagnostics, { consecutiveReconnects: 0 });
  assert.equal(runtime.pong(node.id, second, { pingRttMs: 7, pingRttP95Ms: 11 }), true);
  assert.deepEqual(runtime.project(node).connectionDiagnostics, {
    pingRttMs: 7,
    pingRttP95Ms: 11,
    consecutiveReconnects: 0,
  });
  const publishedAfterReachable = observations.length;
  const controlChangedAt = runtime.observation(node.id).controlChangedAt;
  assert.equal(runtime.observedReachable(node), true);
  assert.equal(observations.length, publishedAfterReachable);
  assert.equal(runtime.observation(node.id).controlChangedAt, controlChangedAt);
  runtime.disconnected(node.id, second, { error: "closed", nextRetryAt: "2026-08-20T00:00:05.000Z" });
  assert.equal(runtime.project(node).status, "online");
  assert.equal(runtime.project(node).connectionPhase, "healthy");
  assert.deepEqual(runtime.project(node).connectionDiagnostics, {
    pingRttMs: 7,
    pingRttP95Ms: 11,
    consecutiveReconnects: 1,
    nextRetryAt: "2026-08-20T00:00:05.000Z",
  });
  assert.equal(runtime.observedFailure(node, "request timed out"), true);
  assert.equal(runtime.project(node).status, "offline");
  assert.equal(runtime.project(node).health, "failed");
});

test("reverse tunnel becomes healthy only after identify and ignores a replaced generation", () => {
  class Socket extends EventEmitter {
    constructor() {
      super();
      this.readyState = 1;
      this.sent = [];
      this.failSend = false;
    }
    send(value) {
      if (this.failSend) throw new Error("reverse subscription send failed");
      this.sent.push(String(value));
    }
    ping() {}
    terminate() { this.readyState = 3; this.emit("close", 1006, Buffer.alloc(0)); }
    close(code = 1000, reason = "") { this.readyState = 3; this.emit("close", code, Buffer.from(reason)); }
  }
  const runtime = new NodeConnectionRuntime();
  const transport = new ControlPlaneNodeAgentTunnelTransport(undefined, { connectionRuntime: runtime });
  transport.setEventSubscription("node_reverse", {
    legacyAll: false,
    messageDeltas: { allInstances: false, instanceIds: [] },
    timelineAllSessions: false,
    timelineSessions: [],
  });
  const ingress = new NodeTunnelIngress(transport);
  const first = new Socket();
  ingress.attachMain("node_reverse", first);
  assert.equal(JSON.parse(first.sent[0]).type, "control-plane.hello");
  assert.equal(runtime.observation("node_reverse").phase, "handshaking");
  first.emit("message", JSON.stringify({ type: "node-agent.identify" }));
  assert.equal(runtime.observation("node_reverse").phase, "healthy");
  assert.equal(JSON.parse(first.sent[1]).type, "control-plane.identified");
  assert.deepEqual(JSON.parse(first.sent[2]), {
    type: "control-plane.event-subscribe",
    eventEnvelopeVersion: "2026-08-25",
    aiSessionHierarchy: { subagents: true, nextInputSuggestion: true, resourceMentions: true, browserTargetMentions: true, instanceMentions: true, sideChats: true, builtinProviders: ["openai"] },
    aiSessionTransient: {
      messageDeltas: { allInstances: false, instanceIds: [] },
      timelineAllSessions: false,
      timelineSessions: [],
    },
  });

  const second = new Socket();
  ingress.attachMain("node_reverse", second);
  assert.equal(runtime.observation("node_reverse").phase, "handshaking");
  first.emit("close", 1006, Buffer.alloc(0));
  assert.equal(runtime.observation("node_reverse").phase, "handshaking");
  second.emit("message", JSON.stringify({ type: "node-agent.identify" }));
  assert.equal(runtime.observation("node_reverse").phase, "healthy");
  second.failSend = true;
  assert.doesNotThrow(() => transport.setEventSubscription("node_reverse", {
    legacyAll: false,
    messageDeltas: { allInstances: true, instanceIds: [] },
    timelineAllSessions: false,
    timelineSessions: [],
  }));
  assert.equal(runtime.observation("node_reverse").phase, "offline");
  const third = new Socket();
  ingress.attachMain("node_reverse", third);
  assert.equal(JSON.parse(third.sent[0]).type, "control-plane.hello");
  third.emit("message", JSON.stringify({ type: "node-agent.identify" }));
  assert.equal(JSON.parse(third.sent[2]).aiSessionTransient.messageDeltas.allInstances, true);
  third.emit("close", 1000, Buffer.alloc(0));
});

test("direct requests enforce total and streaming-header deadlines", async () => {
  const neverRespond = (_url, init) => new Promise((_resolve, reject) => {
    init.signal.addEventListener("abort", () => reject(init.signal.reason), { once: true });
  });
  const transport = createDirectNodeAgentTransport(neverRespond, { requestTimeoutMs: 5, streamHeaderTimeoutMs: 5 });
  const node = {
    id: "node_direct_timeout",
    connectionMode: "direct-http",
    endpoint: "http://127.0.0.1:18080",
    auth: { mode: "local-static-key", secret: "secret" },
  };
  await assert.rejects(transport.request(node, "/health"), (error) => error?.name === "TimeoutError");
  await assert.rejects(transport.requestStream(node, "/logs"), (error) => error?.code === "NODE_AGENT_RESPONSE_HEADER_TIMEOUT");
});

test("fleet aggregation serves node snapshots without waiting for a slow or reconnecting agent", async () => {
  const timestamp = new Date().toISOString();
  const runtime = {
    id: "runtime_cached",
    nodeId: "node_cached",
    name: "Cached Runtime",
    type: "docker",
    status: "online",
    accessStrategy: "direct-port",
    capabilities: {},
    labels: {},
    createdAt: timestamp,
    updatedAt: timestamp,
  };
  let requests = 0;
  let slow = false;
  const client = new ControlPlaneNodeAgentClient({
    request: async () => {
      requests += 1;
      if (slow) return new Promise(() => undefined);
      return new Response(JSON.stringify({ data: [runtime] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    },
  });
  const gateway = new ControlPlaneNodeAgentGateway(client, { fleetRequestTimeoutMs: 5 });
  const node = {
    id: "node_cached",
    connectionMode: "direct-http",
    status: "online",
    auth: { mode: "paired-hmac", keyId: "key_cached" },
    connectionPhase: "healthy",
  };

  const initial = await gateway.listFleetRuntimes([node]);
  assert.deepEqual(initial.items.map((item) => item.id), [runtime.id]);
  assert.deepEqual(initial.nodeErrors, []);

  slow = true;
  const startedAt = Date.now();
  const timedOut = await gateway.listFleetRuntimes([node]);
  assert.ok(Date.now() - startedAt < 100);
  assert.deepEqual(timedOut.items.map((item) => item.id), [runtime.id]);
  assert.equal(timedOut.nodeErrors[0].code, "NODE_AGENT_FLEET_TIMEOUT");

  const requestsBeforeReconnect = requests;
  const reconnecting = await gateway.listFleetRuntimes([{ ...node, status: "offline", connectionPhase: "reconnecting" }]);
  assert.equal(requests, requestsBeforeReconnect + 1);
  assert.deepEqual(reconnecting.items.map((item) => item.id), [runtime.id]);
  assert.equal(reconnecting.nodeErrors[0].code, "NODE_AGENT_FLEET_TIMEOUT");

  const replacedConnection = await gateway.listFleetRuntimes([{
    ...node,
    endpoint: "https://replacement-node.example",
    status: "offline",
    connectionPhase: "connecting",
  }]);
  assert.deepEqual(replacedConnection.items, []);
});

test("fleet aggregation tolerates remote projections slower than the legacy two-second deadline", async () => {
  const timestamp = new Date().toISOString();
  const runtime = {
    id: "runtime_remote",
    nodeId: "node_remote",
    name: "Remote Runtime",
    type: "docker",
    status: "online",
    accessStrategy: "direct-port",
    capabilities: {},
    labels: {},
    createdAt: timestamp,
    updatedAt: timestamp,
  };
  const client = new ControlPlaneNodeAgentClient({
    request: async () => {
      await new Promise((resolve) => setTimeout(resolve, 2_200));
      return new Response(JSON.stringify({ data: [runtime] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    },
  });
  const gateway = new ControlPlaneNodeAgentGateway(client);
  const node = {
    id: "node_remote",
    connectionMode: "control-plane-proxy",
    connectionPath: {
      kind: "control-plane-proxy",
      proxyId: "proxy_remote",
      proxyBindingId: "binding_remote",
      targetNodeId: "node_remote",
    },
    status: "online",
    auth: { mode: "proxy-binding" },
    connectionPhase: "healthy",
  };

  const result = await gateway.listFleetRuntimes([node]);
  assert.deepEqual(result.items.map((item) => item.id), [runtime.id]);
  assert.deepEqual(result.nodeErrors, []);
});

test("instance lookup consumes the current node fleet snapshot without another request", async () => {
  const timestamp = "2026-08-21T00:00:00.000Z";
  const instance = ControlledInstanceSchema.parse({
    id: "inst_cached",
    name: "Cached instance",
    source: { type: "local-folder", path: "/workspace" },
    sourceSnapshot: {},
    modelSelection: {},
    nodeId: "node_cached_instance",
    runtimeId: "runtime_cached",
    target: { strategy: "node-proxy", status: "reachable", web: "http://127.0.0.1:32100", api: "http://127.0.0.1:32100/api" },
    runtime: { labels: {} },
    registrationToken: "instance-secret",
    protocolVersion: CONTROL_PLANE_PROTOCOL_VERSION,
    createdAt: timestamp,
    updatedAt: timestamp,
  });
  let requests = 0;
  const client = new ControlPlaneNodeAgentClient({
    request: async () => {
      requests += 1;
      return new Response(JSON.stringify({ data: [instance] }), { status: 200, headers: { "content-type": "application/json" } });
    },
  });
  const gateway = new ControlPlaneNodeAgentGateway(client);
  const node = {
    id: instance.nodeId,
    connectionMode: "direct-http",
    endpoint: "http://127.0.0.1:8091",
    status: "online",
    auth: { mode: "paired-hmac", keyId: "key_cached" },
    connectionPhase: "healthy",
  };

  await gateway.listFleetInstances([node]);
  assert.equal(requests, 1);
  assert.equal(gateway.instanceFromSnapshot([node], instance.id)?.id, instance.id);
  assert.equal(requests, 1);
  assert.equal(gateway.instanceFromSnapshot([{ ...node, endpoint: "http://127.0.0.1:8092" }], instance.id), undefined);
});

test("instance lifecycle events converge a fresh fleet snapshot by revision", async () => {
  const timestamp = "2026-08-21T00:00:00.000Z";
  const instance = ControlledInstanceSchema.parse({
    id: "inst_lifecycle",
    name: "Lifecycle instance",
    source: { type: "local-folder", path: "/workspace" },
    sourceSnapshot: {},
    modelSelection: {},
    nodeId: "node_lifecycle",
    runtimeId: "runtime_lifecycle",
    stateRevision: 1,
    status: "starting",
    connectionStatus: "offline",
    runtime: { labels: {} },
    registrationToken: "instance-secret",
    protocolVersion: CONTROL_PLANE_PROTOCOL_VERSION,
    createdAt: timestamp,
    updatedAt: timestamp,
  });
  let requests = 0;
  const client = new ControlPlaneNodeAgentClient({
    request: async () => {
      requests += 1;
      return new Response(JSON.stringify({ data: [instance] }), { status: 200, headers: { "content-type": "application/json" } });
    },
  });
  const gateway = new ControlPlaneNodeAgentGateway(client);
  const node = {
    id: instance.nodeId,
    connectionMode: "direct-http",
    endpoint: "http://127.0.0.1:8091",
    status: "online",
    auth: { mode: "paired-hmac", keyId: "key_lifecycle" },
    connectionPhase: "healthy",
  };

  assert.equal(gateway.applyInstanceLifecycle(node, {
    instanceId: instance.id,
    revision: 2,
    updatedAt: "2026-08-21T00:00:01.000Z",
    status: "running",
    health: "ok",
    connectionStatus: "online",
    accessStatus: "reachable",
    workspace: { status: "ready", path: "/workspace" },
    runtime: { pid: 42, labels: {} },
    ready: true,
  }), "missing");

  await gateway.listFleetInstances([node]);
  assert.equal(gateway.applyInstanceLifecycle(node, {
    instanceId: instance.id,
    revision: 2,
    updatedAt: "2026-08-21T00:00:01.000Z",
    status: "running",
    health: "ok",
    connectionStatus: "online",
    accessStatus: "reachable",
    workspace: { status: "ready", path: "/workspace" },
    runtime: { pid: 42, labels: {} },
    ready: true,
  }), "applied");
  assert.equal(gateway.applyInstanceLifecycle(node, {
    instanceId: instance.id,
    revision: 1,
    updatedAt: timestamp,
    status: "starting",
    health: "unknown",
    connectionStatus: "offline",
    accessStatus: "endpoint-unreachable",
    workspace: { status: "unknown" },
    runtime: { labels: {} },
    ready: false,
  }), "ignored");

  const converged = gateway.instanceFromSnapshot([node], instance.id);
  assert.equal(converged.stateRevision, 2);
  assert.equal(converged.connectionStatus, "online");
  assert.equal(converged.uiAccessStatus, "reachable");
  assert.equal(converged.ready, true);
  assert.equal(converged.runtime.pid, 42);
  assert.equal(requests, 1);
});

test("gateway applies process incarnation changes and preserves it when a snapshot omits it", async () => {
  const timestamp = "2026-08-21T00:00:00.000Z";
  const instance = ControlledInstanceSchema.parse({
    id: "inst_incarnation",
    name: "Incarnation instance",
    source: { type: "local-folder", path: "/workspace" },
    sourceSnapshot: {},
    modelSelection: {},
    nodeId: "node_incarnation",
    runtimeId: "runtime_incarnation",
    processIncarnationId: "incarnation-1",
    stateRevision: 1,
    status: "starting",
    connectionStatus: "offline",
    runtime: { labels: {} },
    registrationToken: "instance-secret",
    protocolVersion: CONTROL_PLANE_PROTOCOL_VERSION,
    createdAt: timestamp,
    updatedAt: timestamp,
  });
  const client = new ControlPlaneNodeAgentClient({
    request: async () => new Response(JSON.stringify({ data: [instance] }), { status: 200, headers: { "content-type": "application/json" } }),
  });
  const gateway = new ControlPlaneNodeAgentGateway(client);
  const node = {
    id: instance.nodeId,
    connectionMode: "direct-http",
    endpoint: "http://127.0.0.1:8091",
    status: "online",
    auth: { mode: "paired-hmac", keyId: "key_incarnation" },
    connectionPhase: "healthy",
  };
  const snapshot = (revision, processIncarnationId) => ({
    instanceId: instance.id,
    ...(processIncarnationId ? { processIncarnationId } : {}),
    revision,
    updatedAt: `2026-08-21T00:00:0${revision}.000Z`,
    status: "running",
    health: "ok",
    connectionStatus: "online",
    accessStatus: "reachable",
    workspace: { status: "ready", path: "/workspace" },
    runtime: { pid: 42, labels: {} },
    ready: true,
  });

  await gateway.listFleetInstances([node]);
  assert.equal(gateway.applyInstanceLifecycle(node, snapshot(2, "incarnation-2")), "applied");
  assert.equal(gateway.instanceFromSnapshot([node], instance.id).processIncarnationId, "incarnation-2");

  assert.equal(gateway.applyInstanceLifecycle(node, snapshot(3)), "applied");
  assert.equal(gateway.instanceFromSnapshot([node], instance.id).processIncarnationId, "incarnation-2");
});

test("a lifecycle replay at the revision the gateway already holds stays publishable", async () => {
  const timestamp = "2026-08-21T00:00:00.000Z";
  const instance = ControlledInstanceSchema.parse({
    id: "inst_replay",
    name: "Replay instance",
    source: { type: "local-folder", path: "/workspace" },
    sourceSnapshot: {},
    modelSelection: {},
    nodeId: "node_replay",
    runtimeId: "runtime_replay",
    stateRevision: 4,
    status: "running",
    connectionStatus: "online",
    runtime: { labels: {} },
    registrationToken: "instance-secret",
    protocolVersion: CONTROL_PLANE_PROTOCOL_VERSION,
    createdAt: timestamp,
    updatedAt: timestamp,
  });
  const client = new ControlPlaneNodeAgentClient({
    request: async () => new Response(JSON.stringify({ data: [instance] }), { status: 200, headers: { "content-type": "application/json" } }),
  });
  const gateway = new ControlPlaneNodeAgentGateway(client);
  const node = {
    id: instance.nodeId,
    connectionMode: "direct-http",
    endpoint: "http://127.0.0.1:8091",
    status: "online",
    auth: { mode: "paired-hmac", keyId: "key_replay" },
    connectionPhase: "healthy",
  };
  const snapshot = (revision) => ({
    instanceId: instance.id,
    revision,
    updatedAt: "2026-08-21T00:00:01.000Z",
    status: "running",
    health: "ok",
    connectionStatus: "online",
    accessStatus: "reachable",
    workspace: { status: "ready", path: "/workspace" },
    runtime: { pid: 42, labels: {} },
    ready: true,
  });
  const heartbeat = (revision) => ({
    instanceId: instance.id,
    revision,
    updatedAt: "2026-08-21T00:00:01.000Z",
    lastHeartbeatAt: "2026-08-21T00:00:01.000Z",
  });
  await gateway.listFleetInstances([node]);

  // A node agent replays its current state whenever a Control Plane reconnects. That replay
  // carries the revision the gateway already holds, and a consumer that has not seen the
  // instance yet only learns about it from this event, so it stays publishable.
  assert.equal(gateway.applyInstanceLifecycle(node, snapshot(4)), "applied");
  assert.equal(gateway.applyInstanceLifecycleHeartbeat(node, heartbeat(4)), "applied");
  // Only a strictly older observation is stale enough to suppress.
  assert.equal(gateway.applyInstanceLifecycle(node, snapshot(3)), "ignored");
  assert.equal(gateway.applyInstanceLifecycleHeartbeat(node, heartbeat(3)), "ignored");
  assert.equal(gateway.instanceFromSnapshot([node], instance.id).stateRevision, 4);
});

test("instance lifecycle heartbeats refresh the board clock without rewriting snapshot fields", async () => {
  const timestamp = "2026-08-21T00:00:00.000Z";
  const instance = ControlledInstanceSchema.parse({
    id: "inst_heartbeat",
    name: "Heartbeat instance",
    source: { type: "local-folder", path: "/workspace" },
    sourceSnapshot: {},
    modelSelection: {},
    nodeId: "node_heartbeat",
    runtimeId: "runtime_heartbeat",
    stateRevision: 1,
    status: "starting",
    connectionStatus: "offline",
    runtime: { labels: {} },
    registrationToken: "instance-secret",
    protocolVersion: CONTROL_PLANE_PROTOCOL_VERSION,
    createdAt: timestamp,
    updatedAt: timestamp,
  });
  const client = new ControlPlaneNodeAgentClient({
    request: async () => new Response(JSON.stringify({ data: [instance] }), { status: 200, headers: { "content-type": "application/json" } }),
  });
  const gateway = new ControlPlaneNodeAgentGateway(client);
  const node = {
    id: instance.nodeId,
    connectionMode: "direct-http",
    endpoint: "http://127.0.0.1:8091",
    status: "online",
    auth: { mode: "paired-hmac", keyId: "key_heartbeat" },
    connectionPhase: "healthy",
  };
  const heartbeat = (revision, at) => ({ instanceId: instance.id, revision, updatedAt: at, lastHeartbeatAt: at });

  assert.equal(gateway.applyInstanceLifecycleHeartbeat(node, heartbeat(2, "2026-08-21T00:00:01.000Z")), "missing");

  await gateway.listFleetInstances([node]);
  assert.equal(gateway.applyInstanceLifecycleHeartbeat(node, heartbeat(2, "2026-08-21T00:00:01.000Z")), "applied");
  assert.equal(gateway.applyInstanceLifecycleHeartbeat(node, heartbeat(3, "2026-08-21T00:00:11.000Z")), "applied");
  assert.equal(gateway.applyInstanceLifecycleHeartbeat(node, heartbeat(1, timestamp)), "ignored");

  const converged = gateway.instanceFromSnapshot([node], instance.id);
  assert.equal(converged.stateRevision, 3);
  assert.equal(converged.lastHeartbeatAt, "2026-08-21T00:00:11.000Z");
  // A heartbeat never rewrites the directory fields a snapshot owns.
  assert.equal(converged.status, "starting");
  assert.equal(converged.connectionStatus, "offline");
});

test("fleet snapshots expose each node as soon as that node finishes", async () => {
  const timestamp = "2026-08-22T00:00:00.000Z";
  const runtime = (nodeId) => ({
    id: `runtime_${nodeId}`,
    nodeId,
    name: nodeId,
    type: "docker",
    status: "online",
    accessStrategy: "direct-port",
    capabilities: {},
    labels: {},
    createdAt: timestamp,
    updatedAt: timestamp,
  });
  let resolveSlow;
  const slowResponse = new Promise((resolve) => { resolveSlow = resolve; });
  const observed = [];
  const client = new ControlPlaneNodeAgentClient({
    request: async (node) => node.id === "node_slow"
      ? slowResponse
      : new Response(JSON.stringify({ data: [runtime(node.id)] }), { status: 200, headers: { "content-type": "application/json" } }),
  });
  const gateway = new ControlPlaneNodeAgentGateway(client, { onFleetStateChanged: (state) => observed.push(state) });
  const nodes = ["node_fast", "node_slow"].map((id) => ({
    id,
    connectionMode: "direct-http",
    endpoint: `http://${id}.test`,
    status: "online",
    auth: { mode: "paired-hmac", keyId: `key_${id}` },
    connectionPhase: "healthy",
  }));

  const refresh = gateway.refreshFleetRuntimes(nodes);
  await new Promise((resolve) => setImmediate(resolve));
  const partial = gateway.readFleetRuntimes(nodes);
  assert.deepEqual(partial.items.map((item) => item.nodeId), ["node_fast"]);
  assert.equal(partial.nodeStates.find((state) => state.nodeId === "node_fast").phase, "ready");
  assert.equal(partial.nodeStates.find((state) => state.nodeId === "node_slow").phase, "loading");

  resolveSlow(new Response(JSON.stringify({ data: [runtime("node_slow")] }), { status: 200, headers: { "content-type": "application/json" } }));
  await refresh;
  assert.deepEqual(gateway.readFleetRuntimes(nodes).items.map((item) => item.nodeId), ["node_fast", "node_slow"]);
  assert.ok(observed.some((state) => state.nodeId === "node_fast" && state.phase === "ready"));
});

test("scoped fleet reads preserve snapshots owned by nodes outside the requested scope", async () => {
  const timestamp = "2026-08-22T00:00:00.000Z";
  const runtime = (nodeId) => ({
    id: `runtime_${nodeId}`,
    nodeId,
    name: nodeId,
    type: "docker",
    status: "online",
    accessStrategy: "direct-port",
    capabilities: {},
    labels: {},
    createdAt: timestamp,
    updatedAt: timestamp,
  });
  const client = new ControlPlaneNodeAgentClient({
    request: async (node) => new Response(JSON.stringify({ data: [runtime(node.id)] }), {
      status: 200,
      headers: { "content-type": "application/json" },
    }),
  });
  const gateway = new ControlPlaneNodeAgentGateway(client);
  const nodes = ["node_a", "node_b"].map((id) => ({
    id,
    connectionMode: "direct-http",
    endpoint: `http://${id}.test`,
    status: "online",
    auth: { mode: "paired-hmac", keyId: `key_${id}` },
    connectionPhase: "healthy",
  }));

  await gateway.refreshFleetRuntimes(nodes);
  assert.deepEqual(gateway.readFleetRuntimes(nodes).items.map((item) => item.nodeId), ["node_a", "node_b"]);
  assert.deepEqual(gateway.readFleetRuntimes([nodes[0]]).items.map((item) => item.nodeId), ["node_a"]);
  assert.deepEqual(gateway.readFleetRuntimes(nodes).items.map((item) => item.nodeId), ["node_a", "node_b"]);
});

test("fleet revalidation publishes only semantic state changes after the initial snapshot", async () => {
  const observed = [];
  let runtimeName = "Runtime A";
  const runtime = () => ({
    id: "runtime_stable",
    nodeId: "node_stable",
    name: runtimeName,
    type: "docker",
    status: "online",
    accessStrategy: "direct-port",
    capabilities: {},
    labels: {},
    createdAt: "2026-08-22T00:00:00.000Z",
    updatedAt: "2026-08-22T00:00:00.000Z",
  });
  const client = new ControlPlaneNodeAgentClient({
    request: async () => new Response(JSON.stringify({ data: [runtime()] }), {
      status: 200,
      headers: { "content-type": "application/json" },
    }),
  });
  const gateway = new ControlPlaneNodeAgentGateway(client, {
    fleetSnapshotFreshMs: 0,
    onFleetStateChanged: (state) => observed.push(state),
  });
  const node = {
    id: "node_stable",
    connectionMode: "direct-http",
    endpoint: "http://node-stable.test",
    status: "online",
    auth: { mode: "paired-hmac", keyId: "key_stable" },
    connectionPhase: "healthy",
  };

  await gateway.refreshFleetRuntimes([node]);
  assert.deepEqual(observed.map((state) => state.phase), ["loading", "ready"]);
  assert.equal(observed[0].contentChanged, false);
  assert.equal(observed[1].contentChanged, true);

  observed.length = 0;
  await gateway.refreshFleetRuntimes([node]);
  assert.deepEqual(observed, []);

  runtimeName = "Runtime B";
  await gateway.refreshFleetRuntimes([node]);
  assert.deepEqual(observed.map((state) => state.phase), ["ready"]);
  assert.equal(observed[0].contentChanged, true);
  assert.equal(gateway.readFleetRuntimes([node]).items[0].name, "Runtime B");
});

test("default fleet freshness absorbs the desktop tray's 15-second directory poll", async () => {
  let requests = 0;
  const runtime = {
    id: "runtime_cached",
    nodeId: "node_cached",
    name: "Cached runtime",
    type: "docker",
    status: "online",
    accessStrategy: "direct-port",
    capabilities: {},
    labels: {},
    createdAt: "2026-08-22T00:00:00.000Z",
    updatedAt: "2026-08-22T00:00:00.000Z",
  };
  const client = new ControlPlaneNodeAgentClient({
    request: async () => {
      requests += 1;
      return new Response(JSON.stringify({ data: [runtime] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    },
  });
  const gateway = new ControlPlaneNodeAgentGateway(client);
  const node = {
    id: "node_cached",
    connectionMode: "direct-http",
    endpoint: "http://node-cached.test",
    status: "online",
    auth: { mode: "paired-hmac", keyId: "key_cached" },
    connectionPhase: "healthy",
  };

  await gateway.refreshFleetRuntimes([node]);
  await gateway.refreshFleetRuntimes([node]);
  assert.equal(requests, 1);
});

test("runtime checks update the fleet snapshot without exposing an empty directory", async () => {
  const timestamp = "2026-08-22T00:00:00.000Z";
  let checked = false;
  const localRuntime = {
    id: "runtime_local_host",
    nodeId: "node_runtime_check",
    name: "Local",
    type: "local",
    status: "online",
    accessStrategy: "node-proxy",
    capabilities: {},
    labels: {},
    createdAt: timestamp,
    updatedAt: timestamp,
  };
  const runtime = () => ({
    id: "runtime_local_docker",
    nodeId: "node_runtime_check",
    name: "Local Docker",
    type: "docker",
    status: checked ? "online" : "unknown",
    accessStrategy: "direct-port",
    capabilities: {},
    labels: {},
    createdAt: timestamp,
    updatedAt: checked ? "2026-08-22T00:00:01.000Z" : timestamp,
  });
  const observed = [];
  const client = new ControlPlaneNodeAgentClient({
    request: async (_node, route, init = {}) => {
      if (route.endsWith("/check") && init.method === "POST") {
        checked = true;
        return new Response(JSON.stringify({ data: runtime() }), { status: 200, headers: { "content-type": "application/json" } });
      }
      return new Response(JSON.stringify({ data: [localRuntime, runtime()] }), { status: 200, headers: { "content-type": "application/json" } });
    },
  });
  const gateway = new ControlPlaneNodeAgentGateway(client, { onFleetStateChanged: (state) => observed.push(state) });
  const node = {
    id: "node_runtime_check",
    connectionMode: "direct-http",
    endpoint: "http://node-runtime-check.test",
    status: "online",
    auth: { mode: "paired-hmac", keyId: "key_runtime_check" },
    connectionPhase: "healthy",
  };

  await gateway.refreshFleetRuntimes([node]);
  observed.length = 0;
  await gateway.checkRuntime(node, "runtime_local_docker");

  const snapshot = gateway.readFleetRuntimes([node]);
  assert.deepEqual(snapshot.items.map((item) => item.id), ["runtime_local_host", "runtime_local_docker"]);
  assert.equal(snapshot.items[1].status, "online");
  assert.equal(snapshot.nodeStates[0].phase, "ready");
  assert.deepEqual(observed.map((state) => ({ phase: state.phase, contentChanged: state.contentChanged })), [
    { phase: "ready", contentChanged: true },
  ]);
});

test("event-owned instance projections do not publish fleet content changes", async () => {
  const timestamp = "2026-08-22T00:00:00.000Z";
  let heartbeat = 0;
  let instanceName = "Heartbeat instance";
  const instance = () => ControlledInstanceSchema.parse({
    id: "inst_heartbeat",
    name: instanceName,
    source: { type: "local-folder", path: "/workspace" },
    sourceSnapshot: {},
    modelSelection: {},
    nodeId: "node_heartbeat",
    runtimeId: "runtime_heartbeat",
    target: { strategy: "node-proxy", status: "reachable", web: "http://127.0.0.1:32100", api: "http://127.0.0.1:32100/api" },
    protocolVersion: CONTROL_PLANE_PROTOCOL_VERSION,
    status: heartbeat ? "running" : "starting",
    health: heartbeat ? "ok" : "unknown",
    connectionStatus: heartbeat ? "online" : "offline",
    ready: Boolean(heartbeat),
    access: { strategy: "node-proxy", status: heartbeat ? "reachable" : "unknown" },
    workspace: { status: heartbeat ? "ready" : "pending", path: "/workspace" },
    runtime: { pid: heartbeat ? 42 : undefined, labels: {} },
    runtimeVersion: {
      desiredVersion: "1.0.0",
      actualVersion: "1.0.0",
      phase: "matched",
      attempt: heartbeat,
      matchedAt: timestamp,
      lastAttemptAt: new Date(Date.parse(timestamp) + heartbeat * 1_000).toISOString(),
    },
    apps: {
      runningCount: heartbeat,
      problemCount: 0,
      revision: heartbeat,
      updatedAt: new Date(Date.parse(timestamp) + heartbeat * 1_000).toISOString(),
    },
    stateRevision: heartbeat,
    appInventory: {
      items: [],
      issues: [],
      observedAt: new Date(Date.parse(timestamp) + heartbeat * 1_000).toISOString(),
    },
    lastHeartbeatAt: new Date(Date.parse(timestamp) + heartbeat * 1_000).toISOString(),
    createdAt: timestamp,
    updatedAt: new Date(Date.parse(timestamp) + heartbeat * 1_000).toISOString(),
  });
  const observed = [];
  const client = new ControlPlaneNodeAgentClient({
    request: async () => new Response(JSON.stringify({ data: [instance()] }), {
      status: 200,
      headers: { "content-type": "application/json" },
    }),
  });
  const gateway = new ControlPlaneNodeAgentGateway(client, {
    fleetSnapshotFreshMs: 0,
    onFleetStateChanged: (state) => observed.push(state),
  });
  const node = {
    id: "node_heartbeat",
    connectionMode: "direct-http",
    endpoint: "http://node-heartbeat.test",
    status: "online",
    auth: { mode: "paired-hmac", keyId: "key_heartbeat" },
    connectionPhase: "healthy",
  };

  await gateway.refreshFleetInstances([node]);
  observed.length = 0;
  heartbeat += 1;
  await gateway.refreshFleetInstances([node]);
  assert.deepEqual(observed, []);

  instanceName = "Renamed instance";
  await gateway.refreshFleetInstances([node]);
  assert.deepEqual(observed.map((state) => ({ resource: state.resource, contentChanged: state.contentChanged })), [
    { resource: "instances", contentChanged: true },
  ]);
});

test("reachability probe observations do not publish fleet content changes", async () => {
  const timestamp = "2026-08-22T00:00:00.000Z";
  let probeAnswered = false;
  let instanceName = "Probed instance";
  const instance = () => ControlledInstanceSchema.parse({
    id: "inst_probe",
    name: instanceName,
    source: { type: "local-folder", path: "/workspace" },
    sourceSnapshot: {},
    modelSelection: {},
    nodeId: "node_probe",
    runtimeId: "runtime_probe",
    runtime: { labels: {} },
    protocolVersion: CONTROL_PLANE_PROTOCOL_VERSION,
    // A v1.0.0 node agent keeps the stored probe fields at `unknown` while its
    // lifecycle projection derives `reachable` from the connection status, so the
    // two observations disagree on every revalidation. None of the probe fields
    // reach a client: publicInstance() drops them and the directory reads the
    // access status from the lifecycle projection instead.
    agentStatus: probeAnswered ? "online" : "unknown",
    targetStatus: probeAnswered ? "reachable" : "unknown",
    uiAccessStatus: probeAnswered ? "reachable" : "unknown",
    target: { strategy: "node-proxy", status: probeAnswered ? "reachable" : "unknown", web: "http://127.0.0.1:32100", api: "http://127.0.0.1:32100/api" },
    createdAt: timestamp,
    updatedAt: timestamp,
  });
  const observed = [];
  const client = new ControlPlaneNodeAgentClient({
    request: async () => new Response(JSON.stringify({ data: [instance()] }), {
      status: 200,
      headers: { "content-type": "application/json" },
    }),
  });
  const gateway = new ControlPlaneNodeAgentGateway(client, {
    fleetSnapshotFreshMs: 0,
    onFleetStateChanged: (state) => observed.push(state),
  });
  const node = {
    id: "node_probe",
    connectionMode: "direct-http",
    endpoint: "http://node-probe.test",
    status: "online",
    auth: { mode: "paired-hmac", keyId: "key_probe" },
    connectionPhase: "healthy",
  };

  await gateway.refreshFleetInstances([node]);
  observed.length = 0;
  probeAnswered = true;
  await gateway.refreshFleetInstances([node]);
  assert.deepEqual(observed, []);

  instanceName = "Renamed instance";
  await gateway.refreshFleetInstances([node]);
  assert.deepEqual(observed.map((state) => ({ resource: state.resource, contentChanged: state.contentChanged })), [
    { resource: "instances", contentChanged: true },
  ]);
});

test("background instance refreshes use an ETag and retain the cached fleet on 304", async () => {
  const timestamp = "2026-08-22T00:00:00.000Z";
  const instance = () => ControlledInstanceSchema.parse({
    id: "inst_conditional",
    name: "Conditional instance",
    source: { type: "local-folder", path: "/workspace" },
    sourceSnapshot: {},
    modelSelection: {},
    nodeId: "node_conditional",
    runtimeId: "runtime_conditional",
    runtime: { labels: {} },
    protocolVersion: CONTROL_PLANE_PROTOCOL_VERSION,
    createdAt: timestamp,
    updatedAt: timestamp,
  });
  const requestHeaders = [];
  const client = new ControlPlaneNodeAgentClient({
    request: async (_node, _route, init) => {
      const headers = new Headers(init.headers);
      requestHeaders.push(headers.get("if-none-match"));
      if (requestHeaders.length === 1) {
        return new Response(JSON.stringify({ data: [instance()] }), {
          status: 200,
          headers: { "content-type": "application/json", etag: '"fleet-v1"' },
        });
      }
      return new Response(null, { status: 304, headers: { etag: '"fleet-v1"' } });
    },
  });
  const gateway = new ControlPlaneNodeAgentGateway(client, { fleetSnapshotFreshMs: 0 });
  const node = {
    id: "node_conditional",
    connectionMode: "direct-http",
    endpoint: "http://node-conditional.test",
    status: "online",
    auth: { mode: "paired-hmac", keyId: "key_conditional" },
    connectionPhase: "healthy",
  };

  await gateway.refreshFleetInstances([node]);
  await gateway.refreshFleetInstances([node]);
  await gateway.refreshFleetInstances([node], {}, true);

  assert.deepEqual(requestHeaders, [null, '"fleet-v1"', '"fleet-v1"']);
  assert.deepEqual(gateway.readFleetInstances([node]).items.map((item) => item.id), ["inst_conditional"]);
});

test("direct instance list calls reuse the cached fleet validator", async () => {
  const timestamp = "2026-08-22T00:00:00.000Z";
  const instance = () => ControlledInstanceSchema.parse({
    id: "inst_direct_conditional",
    name: "Direct conditional instance",
    source: { type: "local-folder", path: "/workspace" },
    sourceSnapshot: {},
    modelSelection: {},
    nodeId: "node_direct_conditional",
    runtimeId: "runtime_direct_conditional",
    runtime: { labels: {} },
    protocolVersion: CONTROL_PLANE_PROTOCOL_VERSION,
    createdAt: timestamp,
    updatedAt: timestamp,
  });
  const requestHeaders = [];
  const client = new ControlPlaneNodeAgentClient({
    request: async (_node, _route, init) => {
      const headers = new Headers(init.headers);
      requestHeaders.push(headers.get("if-none-match"));
      if (requestHeaders.length === 1) {
        return new Response(JSON.stringify({ data: [instance()] }), {
          status: 200,
          headers: { "content-type": "application/json", etag: '"direct-fleet-v1"' },
        });
      }
      return new Response(null, { status: 304, headers: { etag: '"direct-fleet-v1"' } });
    },
  });
  const gateway = new ControlPlaneNodeAgentGateway(client, { fleetSnapshotFreshMs: 0 });
  const node = {
    id: "node_direct_conditional",
    connectionMode: "direct-http",
    endpoint: "http://node-direct-conditional.test",
    status: "online",
    auth: { mode: "paired-hmac", keyId: "key_direct_conditional" },
    connectionPhase: "healthy",
  };

  await gateway.refreshFleetInstances([node]);
  const instances = await gateway.listInstances(node);

  assert.deepEqual(requestHeaders, [null, '"direct-fleet-v1"']);
  assert.deepEqual(instances.map((item) => item.id), ["inst_direct_conditional"]);
});

test("fleet directory requests omit Session detail and overlay the live Session aggregator", async () => {
  const timestamp = "2026-08-22T00:00:00.000Z";
  const session = (overrides = {}) => ({
    id: "session_directory_overlay",
    agent: "codex",
    creationSource: "app-session",
    lineage: {},
    status: "running",
    phase: "thinking",
    startedAt: timestamp,
    updatedAt: timestamp,
    ...overrides,
  });
  const instance = (sessions) => ControlledInstanceSchema.parse({
    id: "inst_directory_overlay",
    name: "Directory overlay instance",
    source: { type: "local-folder", path: "/workspace" },
    sourceSnapshot: {},
    modelSelection: {},
    nodeId: "node_directory_overlay",
    runtimeId: "runtime_directory_overlay",
    runtime: { labels: {} },
    protocolVersion: CONTROL_PLANE_PROTOCOL_VERSION,
    createdAt: timestamp,
    updatedAt: timestamp,
    aiSessions: {
      runningCount: sessions.length,
      waitingCount: 0,
      staleCount: 0,
      sessions,
      updatedAt: timestamp,
    },
  });
  const requests = [];
  const client = new ControlPlaneNodeAgentClient({
    request: async (_node, route, init) => {
      const headers = new Headers(init.headers);
      requests.push({
        route,
        projection: headers.get("x-task-handoff-instance-projection"),
        ifNoneMatch: headers.get("if-none-match"),
      });
      if (requests.length === 1) {
        return new Response(JSON.stringify({ data: [instance([])] }), {
          status: 200,
          headers: { "content-type": "application/json", etag: '"compact-v1"' },
        });
      }
      if (requests.length === 2) {
        return new Response(JSON.stringify({ data: [instance([session({ userPrompt: "full bootstrap" })])] }), {
          status: 200,
          headers: { "content-type": "application/json", etag: '"full-v1"' },
        });
      }
      return new Response(null, { status: 304, headers: { etag: '"compact-v1"' } });
    },
  });
  const gateway = new ControlPlaneNodeAgentGateway(client, { fleetSnapshotFreshMs: 0 });
  gateway.setAiSessionSnapshotProvider((instanceId) => instanceId === "inst_directory_overlay" ? {
    runningCount: 1,
    waitingCount: 0,
    staleCount: 0,
    sessions: [session({ title: "Live Session title" })],
    updatedAt: "2026-08-22T00:00:10.000Z",
  } : undefined);
  const node = {
    id: "node_directory_overlay",
    connectionMode: "direct-http",
    endpoint: "http://node-directory-overlay.test",
    status: "online",
    auth: { mode: "paired-hmac", keyId: "key_directory_overlay" },
    connectionPhase: "healthy",
  };

  await gateway.refreshFleetInstances([node]);
  await gateway.listInstancesWithAiSessions(node);
  await gateway.refreshFleetInstances([node]);

  assert.deepEqual(requests, [
    { route: "/instances", projection: "directory", ifNoneMatch: null },
    { route: "/instances", projection: null, ifNoneMatch: null },
    { route: "/instances", projection: "directory", ifNoneMatch: '"compact-v1"' },
  ]);
  assert.deepEqual(gateway.readFleetInstances([node]).items[0].aiSessions.sessions.map((item) => item.title), ["Live Session title"]);
  assert.equal(gateway.instanceFromSnapshot([node], "inst_directory_overlay").aiSessions.sessions[0].title, "Live Session title");
});

test("AI Session projections do not publish fleet content changes", async () => {
  const timestamp = "2026-08-22T00:00:00.000Z";
  let aiSessionRevision = 1;
  const instance = () => ControlledInstanceSchema.parse({
    id: "inst_ai_sessions",
    name: "AI Session instance",
    source: { type: "local-folder", path: "/workspace" },
    sourceSnapshot: {},
    modelSelection: {},
    nodeId: "node_ai_sessions",
    runtimeId: "runtime_ai_sessions",
    target: { strategy: "node-proxy", status: "reachable", web: "http://127.0.0.1:32100", api: "http://127.0.0.1:32100/api" },
    runtime: { labels: {} },
    protocolVersion: CONTROL_PLANE_PROTOCOL_VERSION,
    aiSessions: {
      runningCount: aiSessionRevision,
      waitingCount: 0,
      staleCount: 0,
      sessions: [],
      updatedAt: new Date(Date.parse(timestamp) + aiSessionRevision * 1_000).toISOString(),
    },
    createdAt: timestamp,
    updatedAt: timestamp,
  });
  const observed = [];
  const client = new ControlPlaneNodeAgentClient({
    request: async () => new Response(JSON.stringify({ data: [instance()] }), {
      status: 200,
      headers: { "content-type": "application/json" },
    }),
  });
  const gateway = new ControlPlaneNodeAgentGateway(client, {
    fleetSnapshotFreshMs: 0,
    onFleetStateChanged: (state) => observed.push(state),
  });
  const node = {
    id: "node_ai_sessions",
    connectionMode: "direct-http",
    endpoint: "http://node-ai-sessions.test",
    status: "online",
    auth: { mode: "paired-hmac", keyId: "key_ai_sessions" },
    connectionPhase: "healthy",
  };

  await gateway.refreshFleetInstances([node]);
  observed.length = 0;
  aiSessionRevision += 1;
  await gateway.refreshFleetInstances([node]);
  assert.deepEqual(observed, []);
});

test("Local Runtime heartbeats preserve the original matched version timestamp", () => {
  const desiredVersion = runtimeVersionStateForActual().desiredVersion;
  const current = {
    desiredVersion,
    actualVersion: desiredVersion,
    phase: "matched",
    attempt: 0,
    matchedAt: "2026-08-22T00:00:00.000Z",
  };
  assert.equal(
    runtimeVersionStateForReport({ runtimeVersion: current }, desiredVersion, false),
    current,
  );
});

test("failed fleet refreshes retry with backoff without republishing identical failure states", async () => {
  let requests = 0;
  let available = false;
  const observed = [];
  const runtime = {
    id: "runtime_retry",
    nodeId: "node_retry",
    name: "Retry runtime",
    type: "docker",
    status: "online",
    accessStrategy: "direct-port",
    capabilities: {},
    labels: {},
    createdAt: "2026-08-22T00:00:00.000Z",
    updatedAt: "2026-08-22T00:00:00.000Z",
  };
  const client = new ControlPlaneNodeAgentClient({
    request: async () => {
      requests += 1;
      if (!available) throw Object.assign(new Error("node offline"), { code: "ECONNREFUSED" });
      return new Response(JSON.stringify({ data: [runtime] }), { status: 200, headers: { "content-type": "application/json" } });
    },
  });
  const gateway = new ControlPlaneNodeAgentGateway(client, {
    fleetRetryBaseMs: 20,
    fleetRetryMaxMs: 20,
    onFleetStateChanged: (state) => observed.push(state),
  });
  const node = {
    id: "node_retry",
    connectionMode: "direct-http",
    endpoint: "http://node-retry.test",
    status: "online",
    auth: { mode: "paired-hmac", keyId: "key_retry" },
    connectionPhase: "healthy",
  };

  await gateway.refreshFleetRuntimes([node]);
  assert.equal(requests, 1);
  assert.deepEqual(observed.map((state) => state.phase), ["loading", "error"]);
  await gateway.refreshFleetRuntimes([node]);
  assert.equal(requests, 1);

  await new Promise((resolve) => setTimeout(resolve, 25));
  assert.equal(requests, 2);
  assert.deepEqual(observed.map((state) => state.phase), ["loading", "error"]);

  available = true;
  await new Promise((resolve) => setTimeout(resolve, 25));
  assert.equal(requests, 3);
  assert.deepEqual(observed.map((state) => state.phase), ["loading", "error", "ready"]);
  assert.deepEqual(gateway.readFleetRuntimes([node]).items.map((item) => item.id), [runtime.id]);
});

test("malformed fleet responses do not republish observation-only failure changes", async () => {
  let requests = 0;
  const observed = [];
  const client = new ControlPlaneNodeAgentClient({
    request: async () => {
      requests += 1;
      return new Response(JSON.stringify({ data: [{ id: "inst_malformed" }] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    },
  });
  const gateway = new ControlPlaneNodeAgentGateway(client, {
    fleetRetryBaseMs: 20,
    fleetRetryMaxMs: 20,
    onFleetStateChanged: (state) => observed.push(state),
  });
  const node = {
    id: "node_malformed",
    connectionMode: "direct-http",
    endpoint: "http://node-malformed.test",
    status: "online",
    auth: { mode: "paired-hmac", keyId: "key_malformed" },
    connectionPhase: "healthy",
  };

  await gateway.refreshFleetInstances([node]);
  assert.equal(requests, 1);
  assert.deepEqual(observed.map((state) => state.phase), ["loading", "stale"]);

  await new Promise((resolve) => setTimeout(resolve, 25));
  assert.equal(requests, 2);
  assert.deepEqual(observed.map((state) => state.phase), ["loading", "stale"]);
  gateway.dispose();
});

test("v0.0.21 directory metadata without node states normalizes to an empty progressive state", () => {
  assert.deepEqual(ControlPlaneFleetDirectoryMetaSchema.parse({}), { nodeStates: [] });
});

test("node agent health response drops unknown cross-version fields", () => {
  const parsed = NodeAgentHealthSchema.parse({
    ok: true,
    hostname: "  test-node.local  ",
    futureTopLevel: true,
    capabilities: { modelEndpointProbe: true, futureProbe: true },
    build: { component: "node-agent", packageVersion: "1.2.3", futureBuildField: true },
    listener: { host: "127.0.0.1", port: 8091, futureListenerField: true },
    process: { pid: 42, startIdentity: "process-start", futureProcessField: true },
    eventTransport: { status: "congested", activeOutputs: 1, bufferedBytes: 16_777_216, peakBufferedBytes: 16_777_216, coalescedEvents: 12, futureMetric: true },
  });
  assert.deepEqual(parsed, {
    ok: true,
    hostname: "test-node.local",
    capabilities: { modelEndpointProbe: true },
    build: { component: "node-agent", packageVersion: "1.2.3" },
    listener: { host: "127.0.0.1", port: 8091 },
    process: { pid: 42, startIdentity: "process-start" },
    eventTransport: { status: "congested", activeOutputs: 1, bufferedBytes: 16_777_216, peakBufferedBytes: 16_777_216, coalescedEvents: 12 },
  });
});

test("direct event connection terminates a half-open socket and publishes reconnecting state", async (t) => {
  const clock = fakeClock();
  let pings = 0;
  const runtime = new NodeConnectionRuntime();
  const node = {
    id: "node_direct_events",
    connectionMode: "direct-http",
    connectionEnabled: true,
    endpoint: "http://127.0.0.1:18080",
    auth: { mode: "local-static-key", secret: "secret" },
  };
  const transport = {
    async request() { return Response.json({ data: { ok: true } }); },
    proxyWebSocket(_node, socket, route) {
      assert.equal(route, "/events?aiSessionTransient=1");
      queueMicrotask(() => socket.send(JSON.stringify({ type: "node-agent.events.connected" })));
      return { ping: () => { pings += 1; } };
    },
  };
  const subscriber = new ControlPlaneNodeEventSubscriber(
    { listNodes: () => [node], resolveNodeAgentTransport: () => transport },
    { handleMessage() {} },
    {
      connectionRuntime: runtime,
      connectTimeoutMs: 20,
      handshakeTimeoutMs: 20,
      heartbeatIntervalMs: 5,
      heartbeatTimeoutMs: 5,
      stableThresholdMs: 50,
      ...clock,
    },
  );
  t.after(() => subscriber.stop());
  subscriber.start();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(runtime.observation(node.id).phase, "healthy");
  clock.advance(15);
  assert.equal(pings, 2);
  assert.equal(runtime.observation(node.id).phase, "reconnecting");
});

test("proxy node event subscriber opens the authoritative node-agent event stream through the shared transport", async (t) => {
  const hellos = [];
  const opened = [];
  const node = {
    id: "node_proxy_events",
    connectionMode: "control-plane-proxy",
    connectionEnabled: true,
    connectionPath: {
      kind: "control-plane-proxy",
      proxyId: "proxy.example.test",
      proxyBindingId: "binding_proxy_events",
      targetNodeId: "node_target_events",
    },
    auth: { mode: "paired-hmac" },
  };
  const transport = {
    proxyWebSocket(target, socket, route) {
      opened.push({ target, route });
      queueMicrotask(() => socket.send(JSON.stringify({
        type: "node-agent.streams.hello",
        instanceId: "inst_proxy_events",
        payload: {
          protocolVersion: 1,
          streams: [],
        },
      })));
    },
  };
  const subscriber = new ControlPlaneNodeEventSubscriber(
    {
      listNodes: () => [node],
      resolveNodeAgentTransport: () => transport,
    },
    new ControlPlaneNodeAgentTunnelTransport(undefined, {
      onStreamsHello: (instanceId, hello) => hellos.push({ instanceId, hello }),
      validateInstanceScope: () => true,
    }),
    { safetyIntervalMs: 60_000 },
  );
  t.after(() => subscriber.stop());

  subscriber.start();
  await new Promise((resolve) => setImmediate(resolve));

  assert.equal(opened.length, 1);
  assert.equal(opened[0].target, node);
  assert.equal(opened[0].route, "/events?aiSessionTransient=1");
  assert.equal(hellos.length, 1);
  assert.equal(hellos[0].instanceId, "inst_proxy_events");
  assert.equal(subscriber.diagnostics().activeConnections, 1);
});

test("cloud-relay nodes carry events and transient demand on the main relay tunnel", async (t) => {
  let openedAuxiliaryConnections = 0;
  class Socket extends EventEmitter {
    constructor() {
      super();
      this.readyState = 1;
      this.sent = [];
    }
    send(value) {
      this.sent.push(String(value));
    }
    ping() {}
    close() {
      this.readyState = 3;
      this.emit("close");
    }
  }
  const node = {
    id: "node_cloud_relay_events",
    connectionMode: "cloud-relay",
    connectionEnabled: true,
    connectionPath: { kind: "cloud-relay", nodeHandle: "nrh_cloud_relay_events" },
    auth: { mode: "paired-hmac" },
  };
  const tunnel = new ControlPlaneNodeAgentTunnelTransport();
  const ingress = new NodeTunnelIngress(tunnel);
  const subscriber = new ControlPlaneNodeEventSubscriber(
    {
      listNodes: () => [node],
      resolveNodeAgentTransport: () => ({
        proxyWebSocket() {
          openedAuxiliaryConnections += 1;
        },
      }),
    },
    tunnel,
    { safetyIntervalMs: 60_000 },
  );
  t.after(() => subscriber.stop());
  subscriber.setAiSessionTransientDemand({
    legacyAll: false,
    messageDeltas: { allInstances: false, instanceIds: ["instance-card"] },
    timelineAllSessions: false,
    timelineSessions: [{ instanceId: "instance-detail", sessionId: "session-detail" }],
  });
  subscriber.setResourceMetricDemand({ all: false, instanceIds: ["instance-metrics"] });
  subscriber.start();
  await new Promise((resolve) => setImmediate(resolve));

  assert.equal(openedAuxiliaryConnections, 0);
  assert.equal(subscriber.diagnostics().activeConnections, 0);

  const main = new Socket();
  ingress.attachMain(node.id, main);
  main.emit("message", JSON.stringify({ type: "node-agent.identify", nodeId: node.id }));
  const subscription = main.sent.map((message) => JSON.parse(message)).find((message) => message.type === "control-plane.event-subscribe");
  assert.deepEqual(subscription.aiSessionTransient, {
    messageDeltas: { allInstances: false, instanceIds: ["instance-card"] },
    timelineAllSessions: false,
    timelineSessions: [{ instanceId: "instance-detail", sessionId: "session-detail" }],
  });
  assert.deepEqual(subscription.metricInstanceIds, ["instance-metrics"]);
});

test("proxy node event subscriber logs authoritative app-session frames before routing", async (t) => {
  const logs = [];
  const node = {
    id: "node_proxy_app_events",
    connectionMode: "control-plane-proxy",
    connectionEnabled: true,
    connectionPath: {
      kind: "control-plane-proxy",
      proxyId: "proxy.example.test",
      proxyBindingId: "binding_proxy_app_events",
      targetNodeId: "node_target_app_events",
    },
    auth: { mode: "paired-hmac" },
  };
  const payload = {
    meta: {
      instanceId: "inst_proxy_app_events",
      streamId: "aps_proxy_app_events",
      revision: 11,
      previousRevision: 10,
      traceId: "aps_evt_proxy_app_events",
      generatedAt: "2026-08-23T00:00:00.000Z",
      reason: "app-session-created",
    },
    session: { id: "app_proxy", appId: "terminal-tty", status: "running", bindings: [] },
  };
  const transport = {
    proxyWebSocket(_target, socket) {
      queueMicrotask(() => socket.send(JSON.stringify({
        type: "node-agent.event.forwarded",
        event: {
          v: 1,
          id: "evt_proxy_app",
          seq: 11,
          type: "app-session.patch",
          topic: "app.sessions",
          createdAt: "2026-08-23T00:00:00.000Z",
          payload,
          scope: { instanceId: payload.meta.instanceId },
        },
      })));
    },
  };
  const tunnel = new ControlPlaneNodeAgentTunnelTransport(undefined, {
    onSessionEvent: () => true,
    validateInstanceScope: () => true,
  });
  const subscriber = new ControlPlaneNodeEventSubscriber(
    { listNodes: () => [node], resolveNodeAgentTransport: () => transport },
    tunnel,
    { safetyIntervalMs: 60_000, logger: { info: (data, message) => logs.push({ data, message }) } },
  );
  t.after(() => subscriber.stop());

  subscriber.start();
  await new Promise((resolve) => setImmediate(resolve));

  assert.deepEqual(logs.find((entry) => entry.message === "app-session.event.transport.received"), {
    message: "app-session.event.transport.received",
    data: {
      nodeId: node.id,
      instanceId: payload.meta.instanceId,
      eventType: "app-session.patch",
      traceId: payload.meta.traceId,
      streamId: payload.meta.streamId,
      revision: payload.meta.revision,
    },
  });
});

test("node event subscriber sends aggregated transient demand over the reused upstream", async (t) => {
  const sent = [];
  let failControlSend = false;
  const node = {
    id: "node_transient_events",
    connectionMode: "direct-http",
    connectionEnabled: true,
    endpoint: "http://127.0.0.1:18080",
    auth: { mode: "local-static-key", secret: "secret" },
  };
  const subscriber = new ControlPlaneNodeEventSubscriber(
    {
      listNodes: () => [node],
      resolveNodeAgentTransport: () => ({
        proxyWebSocket(_node, socket) {
          queueMicrotask(() => socket.send(JSON.stringify({ type: "node-agent.events.connected" })));
          return { send: (value) => {
            if (failControlSend) throw new Error("subscription transport failed");
            sent.push(JSON.parse(String(value)));
          } };
        },
      }),
    },
    { handleMessage() {} },
    { safetyIntervalMs: 60_000 },
  );
  t.after(() => subscriber.stop());
  subscriber.setAiSessionTransientDemand({
    legacyAll: false,
    messageDeltas: { allInstances: false, instanceIds: ["instance-card"] },
    timelineAllSessions: false,
    timelineSessions: [{ instanceId: "instance-detail", sessionId: "session-detail" }],
  });
  subscriber.setResourceMetricDemand({ all: false, instanceIds: ["instance-metrics"] });
  subscriber.start();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(sent.at(-1).aiSessionTransient, {
    messageDeltas: { allInstances: false, instanceIds: ["instance-card"] },
    timelineAllSessions: false,
    timelineSessions: [{ instanceId: "instance-detail", sessionId: "session-detail" }],
  });
  assert.deepEqual(sent.at(-1).metricInstanceIds, ["instance-metrics"]);
  failControlSend = true;
  assert.doesNotThrow(() => subscriber.setAiSessionTransientDemand({
    legacyAll: false,
    messageDeltas: { allInstances: false, instanceIds: [] },
    timelineAllSessions: false,
    timelineSessions: [],
  }));
  assert.equal(subscriber.diagnostics().activeConnections, 0);
});

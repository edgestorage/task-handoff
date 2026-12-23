import assert from "node:assert/strict";
import test from "node:test";
import { COMPACT_EVENT_ENVELOPE_VERSION, normalizeEventEnvelope } from "@task-handoff/protocol/events";
import { AgentSubscriptionEventFrameSchema } from "@task-handoff/protocol/agent-subscription";
import { acceptsResourceMetricInstance, ControlPlaneEventBus } from "../src/control-plane/events/bus.ts";

function socket() {
  const listeners = {};
  const sent = [];
  let pingCount = 0;
  return {
    listeners,
    sent,
    pingCount: () => pingCount,
    value: {
      readyState: 1,
      OPEN: 1,
      send: (value) => sent.push(JSON.parse(value)),
      ping: () => { pingCount += 1; },
      on: (event, listener) => { listeners[event] = listener; },
    },
  };
}

test("public event projection keeps child sessions flat until hierarchy is negotiated", () => {
  const events = new ControlPlaneEventBus();
  const legacy = socket();
  const current = socket();
  events.connect(legacy.value);
  events.connect(current.value);
  current.listeners.message(JSON.stringify({ type: "subscribe", aiSessionHierarchy: { subagents: true } }));
  const now = "2026-09-09T00:00:00.000Z";
  const child = {
    id: "child",
    agent: "codex",
    creationSource: "ai-session",
    providerSessionId: "provider-child",
    lineage: { kind: "subagent", parentProviderSessionId: "provider-parent" },
    status: "idle",
    phase: "unknown",
    startedAt: now,
    updatedAt: now,
  };
  events.publish("ai-session.snapshot", {
    meta: { streamId: "stream", instanceId: "instance", revision: 1, traceId: "trace", generatedAt: now, reason: "startup" },
    snapshot: { runningCount: 0, waitingCount: 0, staleCount: 0, sessions: [child], updatedAt: now },
  }, { scope: { instanceId: "instance" } });

  assert.equal(legacy.sent[0].payload.snapshot.sessions.length, 1);
  assert.equal(legacy.sent[0].payload.snapshot.sessions[0].lineage, undefined);
  assert.equal(current.sent[0].payload.snapshot.sessions[0].lineage.kind, "subagent");
});

test("event bus keeps browser sockets alive with server transport pings", (context) => {
  context.mock.timers.enable({ apis: ["setInterval"] });
  const events = new ControlPlaneEventBus();
  const client = socket();
  events.connect(client.value);
  context.mock.timers.tick(20_000);
  assert.equal(client.pingCount(), 1);
  client.listeners.close();
  context.mock.timers.tick(20_000);
  assert.equal(client.pingCount(), 1);
});

test("event bus answers browser keepalives on the existing socket", () => {
  const events = new ControlPlaneEventBus();
  const client = socket();
  events.connect(client.value);
  client.listeners.message(JSON.stringify({ v: 1, type: "ping", sentAt: "2026-08-25T04:00:00.000Z" }));
  assert.equal(client.sent.length, 1);
  assert.equal(client.sent[0].v, 1);
  assert.equal(client.sent[0].type, "pong");
  assert.equal(client.sent[0].sentAt, "2026-08-25T04:00:00.000Z");
  assert.match(client.sent[0].receivedAt, /^2026-/);
});

test("event bus preserves v0.0.21 all-instance behavior when no scope is requested", () => {
  const events = new ControlPlaneEventBus();
  const client = socket();
  events.connect(client.value);
  events.publish("instance.updated", {}, { scope: { instanceId: "a" } });
  events.publish("instance.updated", {}, { scope: { instanceId: "b" } });
  assert.deepEqual(client.sent.map((event) => event.scope.instanceId), ["a", "b"]);
});

test("event bus combines topic and optional instance subscription filters", () => {
  const events = new ControlPlaneEventBus();
  const client = socket();
  events.connect(client.value);
  client.listeners.message(JSON.stringify({ type: "subscribe", topics: ["instances"], instanceIds: ["a"] }));
  events.publish("instance.updated", {}, { topic: "instances", scope: { instanceId: "a" } });
  events.publish("instance.updated", {}, { topic: "instances", scope: { instanceId: "b" } });
  events.publish("project.updated", {}, { topic: "projects" });
  assert.deepEqual(client.sent.map((event) => event.scope.instanceId), ["a"]);
});

test("agent subscription updates stay within the subscribed instance and preserve the agent scope", () => {
  const events = new ControlPlaneEventBus();
  const subscribed = socket();
  const browser = socket();
  const otherTopic = socket();
  const otherInstance = socket();
  const authorization = {
    userId: "user",
    authorizationRevision: 1,
    permissionIds: ["instances:read"],
    allowedInstanceIds: new Set(["instance_a"]),
  };
  events.connect(subscribed.value, { authorization });
  events.connect(browser.value, { authorization });
  browser.listeners.message(JSON.stringify({ type: "subscribe", topics: ["*"], eventEnvelopeVersion: COMPACT_EVENT_ENVELOPE_VERSION }));
  events.connect(otherTopic.value, { authorization });
  events.connect(otherInstance.value, {
    authorization: { ...authorization, allowedInstanceIds: new Set(["instance_b"]) },
  });
  subscribed.listeners.message(JSON.stringify({ type: "subscribe", topics: ["agent.subscriptions"], instanceIds: ["instance_a"] }));
  otherTopic.listeners.message(JSON.stringify({ type: "subscribe", topics: ["instances"], instanceIds: ["instance_a"] }));
  otherInstance.listeners.message(JSON.stringify({ type: "subscribe", topics: ["agent.subscriptions"], instanceIds: ["instance_b"] }));

  const payload = {
    streamId: "ags_instance_codex",
    revision: 1,
    state: "authenticated",
    loginPending: false,
    reloadRequired: false,
    updatedAt: "2026-12-22T00:00:00.000Z",
  };
  events.publish("agent-subscription.updated", payload, {
    scope: { nodeId: "node_a", instanceId: "instance_a", agent: "codex" },
  });

  assert.equal(subscribed.sent.length, 1);
  assert.equal(subscribed.sent[0].topic, "agent.subscriptions");
  assert.deepEqual(subscribed.sent[0].scope, { nodeId: "node_a", instanceId: "instance_a", agent: "codex" });
  assert.deepEqual(subscribed.sent[0].payload, payload);
  assert.equal(browser.sent[0].v, COMPACT_EVENT_ENVELOPE_VERSION);
  const update = AgentSubscriptionEventFrameSchema.parse(normalizeEventEnvelope(browser.sent[0]));
  assert.deepEqual(update.scope, { instanceId: "instance_a", agent: "codex" });
  assert.deepEqual(update.payload, payload);
  assert.deepEqual(otherTopic.sent, []);
  assert.deepEqual(otherInstance.sent, []);
});

test("thctl approval notices reach only interactive subscribers in the instance scope", () => {
  const events = new ControlPlaneEventBus();
  const panel = socket();
  const otherInstance = socket();
  const readOnly = socket();
  const anonymous = socket();
  const interactive = { userId: "operator", authorizationRevision: 1, permissionIds: ["instances:interactive"] };
  events.connect(panel.value, { authorization: interactive });
  events.connect(otherInstance.value, { authorization: { ...interactive, allowedInstanceIds: new Set(["instance_a"]) } });
  events.connect(readOnly.value, { authorization: { ...interactive, permissionIds: ["instances:read"] } });
  events.connect(anonymous.value);

  const type = "thctl.instance-connections.changed";
  const payload = { type, instanceId: "instance_b", generation: "generation", revision: 2 };
  events.publish(type, payload, { scope: { nodeId: "node", instanceId: "instance_b" } });
  events.publish(type, { revision: 3 });

  assert.deepEqual(panel.sent.map((event) => event.payload), [payload]);
  assert.deepEqual(otherInstance.sent, []);
  assert.deepEqual(readOnly.sent, []);
  assert.deepEqual(anonymous.sent, []);
});

test("resource metrics use an independent active-instance scope without hiding lifecycle events", () => {
  const events = new ControlPlaneEventBus();
  const legacy = socket();
  const activeOnly = socket();
  const disabled = socket();
  events.connect(legacy.value);
  events.connect(activeOnly.value);
  events.connect(disabled.value);
  activeOnly.listeners.message(JSON.stringify({ type: "subscribe", topics: ["*"], metricInstanceIds: ["a"] }));
  disabled.listeners.message(JSON.stringify({ type: "subscribe", topics: ["*"], metricInstanceIds: [] }));

  events.publish("instance.metrics.snapshot", { instanceId: "a" }, { scope: { instanceId: "a" } });
  events.publish("instance.metrics.snapshot", { instanceId: "b" }, { scope: { instanceId: "b" } });
  events.publish("instance.lifecycle.snapshot", { instanceId: "b" }, { scope: { instanceId: "b" } });

  assert.deepEqual(legacy.sent.map((event) => event.type), [
    "instance.metrics.snapshot",
    "instance.metrics.snapshot",
    "instance.lifecycle.snapshot",
  ]);
  assert.deepEqual(activeOnly.sent.map((event) => [event.type, event.scope.instanceId]), [
    ["instance.metrics.snapshot", "a"],
    ["instance.lifecycle.snapshot", "b"],
  ]);
  assert.deepEqual(disabled.sent.map((event) => event.type), ["instance.lifecycle.snapshot"]);
});

test("new metric-scoped clients receive no snapshots before their subscription frame", () => {
  const events = new ControlPlaneEventBus();
  const client = socket();
  events.connect(client.value, { expectsMetricSubscription: true });
  events.publish("instance.metrics.snapshot", { instanceId: "a" }, { scope: { instanceId: "a" } });
  assert.equal(client.sent.length, 0);

  client.listeners.message(JSON.stringify({ type: "subscribe", metricInstanceIds: ["a"] }));
  events.publish("instance.metrics.snapshot", { instanceId: "a" }, { scope: { instanceId: "a" } });
  assert.equal(client.sent.length, 1);
});

test("a resource-metric scope narrows only metrics, so a Relay subscription keeps its directory topics", () => {
  const metrics = (instanceId) => ({ type: "instance.metrics.snapshot", scope: { instanceId } });
  assert.equal(acceptsResourceMetricInstance(undefined, metrics("a")), true);
  assert.equal(acceptsResourceMetricInstance(new Set(), metrics("a")), false);
  assert.equal(acceptsResourceMetricInstance(new Set(["a"]), metrics("a")), true);
  assert.equal(acceptsResourceMetricInstance(new Set(["a"]), metrics("b")), false);
  // An unscoped metrics event cannot belong to any scoped subscriber, so it must
  // not reach every scoped client through the Relay fan-out.
  assert.equal(acceptsResourceMetricInstance(new Set(["a"]), { type: "instance.metrics.snapshot" }), false);
  assert.equal(acceptsResourceMetricInstance(new Set(["a"]), { type: "instance.lifecycle.snapshot", scope: { instanceId: "b" } }), true);
});

test("resource metric demand aggregates browser scopes and relayed consumers", () => {
  const events = new ControlPlaneEventBus();
  const active = socket();
  const disabled = socket();
  events.connect(active.value, { expectsMetricSubscription: true });
  events.connect(disabled.value, { expectsMetricSubscription: true });
  active.listeners.message(JSON.stringify({ type: "subscribe", topics: ["instances"], metricInstanceIds: ["instance-a"] }));
  disabled.listeners.message(JSON.stringify({ type: "subscribe", topics: ["instances"], metricInstanceIds: [] }));
  const stopRelayed = events.registerResourceMetricDemand(["instance-b", "instance-a", " "]);

  assert.deepEqual(events.resourceMetricDemand(), { all: false, instanceIds: ["instance-a", "instance-b"] });

  stopRelayed();
  active.listeners.close();
  assert.deepEqual(events.resourceMetricDemand(), { all: false, instanceIds: [] });

  const stopLegacyRelayed = events.registerResourceMetricDemand();
  assert.deepEqual(events.resourceMetricDemand(), { all: true, instanceIds: [] });
  stopLegacyRelayed();
  disabled.listeners.close();
});

test("global events without instance scope remain visible to scoped clients", () => {
  const events = new ControlPlaneEventBus();
  const client = socket();
  events.connect(client.value, { instanceIds: ["a"] });
  events.publish("system.updated", {}, { topic: "system" });
  assert.equal(client.sent.length, 1);
});

test("new clients receive message deltas only while their list scope is demanded", () => {
  const events = new ControlPlaneEventBus();
  const client = socket();
  events.connect(client.value);
  client.listeners.message(JSON.stringify({
    type: "subscribe",
    topics: ["*"],
    aiSessionTransient: {
      messageDeltas: { allInstances: false, instanceIds: ["instance-a"] },
      timelineSessions: [],
    },
  }));
  events.publish("ai-session.snapshot", { meta: { instanceId: "instance-b" } }, { scope: { instanceId: "instance-b" } });
  events.publish("ai-session.message-delta", { instanceId: "instance-a", sessionId: "session-a", delta: "a" }, { scope: { instanceId: "instance-a" } });
  events.publish("ai-session.message-delta", { instanceId: "instance-b", sessionId: "session-b", delta: "b" }, { scope: { instanceId: "instance-b" } });
  assert.deepEqual(client.sent.map((event) => event.type), ["ai-session.snapshot", "ai-session.message-delta"]);
  assert.equal(client.sent[1].payload.sessionId, "session-a");
});

test("timeline items are filtered to open session details and aggregate across frontends", () => {
  const events = new ControlPlaneEventBus();
  const first = socket();
  const second = socket();
  const demands = [];
  events.onAiSessionTransientDemand((demand) => demands.push(demand));
  events.connect(first.value);
  events.connect(second.value);
  first.listeners.message(JSON.stringify({
    type: "subscribe",
    aiSessionTransient: {
      messageDeltas: { allInstances: true, instanceIds: [] },
      timelineSessions: [{ instanceId: "instance-a", sessionId: "session-a" }],
    },
  }));
  second.listeners.message(JSON.stringify({
    type: "subscribe",
    aiSessionTransient: {
      messageDeltas: { allInstances: false, instanceIds: ["instance-b"] },
      timelineSessions: [{ instanceId: "instance-b", sessionId: "session-b" }],
    },
  }));
  const demand = events.aiSessionTransientDemand();
  assert.equal(demand.messageDeltas.allInstances, true);
  assert.deepEqual(demand.timelineSessions, [
    { instanceId: "instance-a", sessionId: "session-a" },
    { instanceId: "instance-b", sessionId: "session-b" },
  ]);
  events.publish("ai-session.timeline-item", { instanceId: "instance-a", sessionId: "session-a" }, { scope: { instanceId: "instance-a" } });
  events.publish("ai-session.timeline-item", { instanceId: "instance-a", sessionId: "session-other" }, { scope: { instanceId: "instance-a" } });
  assert.equal(first.sent.length, 1);
  assert.equal(second.sent.length, 0);
  first.listeners.close();
  assert.deepEqual(events.aiSessionTransientDemand().timelineSessions, [{ instanceId: "instance-b", sessionId: "session-b" }]);
  assert.ok(demands.length >= 4);
});

test("v0.0.21 clients without transient subscription retain the full stream", () => {
  const events = new ControlPlaneEventBus();
  const client = socket();
  events.connect(client.value);
  client.listeners.message(JSON.stringify({ type: "subscribe", topics: ["*"] }));
  events.publish("ai-session.message-delta", { instanceId: "instance-a", sessionId: "session-a", delta: "legacy" }, { scope: { instanceId: "instance-a" } });
  assert.equal(client.sent.length, 1);
  assert.equal(events.aiSessionTransientDemand().legacyAll, true);
});

test("new clients do not create a legacy-full demand spike before their first subscription frame", () => {
  const events = new ControlPlaneEventBus();
  const client = socket();
  events.connect(client.value, { expectsTransientSubscription: true });
  assert.deepEqual(events.aiSessionTransientDemand(), {
    legacyAll: false,
    messageDeltas: { allInstances: false, instanceIds: [] },
    timelineAllSessions: false,
    timelineSessions: [],
  });

  events.publish("ai-session.message-delta", { instanceId: "instance-a", sessionId: "session-a" }, { scope: { instanceId: "instance-a" } });
  assert.equal(client.sent.length, 0);
  client.listeners.message(JSON.stringify({
    type: "subscribe",
    topics: ["ai.sessions"],
    aiSessionTransient: { messageDeltas: { allInstances: false, instanceIds: ["instance-a"] } },
  }));
  assert.deepEqual(events.aiSessionTransientDemand().messageDeltas, { allInstances: false, instanceIds: ["instance-a"] });
});

test("legacy clients subscribed only to non-AI topics do not activate transient AI demand", () => {
  const events = new ControlPlaneEventBus();
  const client = socket();
  events.connect(client.value);
  client.listeners.message(JSON.stringify({ type: "subscribe", topics: ["nodes", "instances"] }));
  assert.deepEqual(events.aiSessionTransientDemand(), {
    legacyAll: false,
    messageDeltas: { allInstances: false, instanceIds: [] },
    timelineAllSessions: false,
    timelineSessions: [],
  });

  client.listeners.message(JSON.stringify({ type: "subscribe", topics: ["ai.sessions"] }));
  assert.equal(events.aiSessionTransientDemand().legacyAll, true);
  client.listeners.message(JSON.stringify({ type: "subscribe", topics: ["nodes"] }));
  assert.equal(events.aiSessionTransientDemand().legacyAll, false);
});

test("an explicit empty browser topic list means no events or transient demand", () => {
  const events = new ControlPlaneEventBus();
  const client = socket();
  events.connect(client.value);
  client.listeners.message(JSON.stringify({ type: "subscribe", topics: [] }));
  events.publish("node.updated", {}, { topic: "nodes" });
  events.publish("ai-session.message-delta", { instanceId: "instance-a" }, { scope: { instanceId: "instance-a" } });
  assert.equal(client.sent.length, 0);
  assert.equal(events.aiSessionTransientDemand().legacyAll, false);
  assert.equal(events.aiSessionTransientDemand().messageDeltas.allInstances, false);
});

test("a slow browser event consumer is disconnected and removed from transient demand", () => {
  const events = new ControlPlaneEventBus();
  const client = socket();
  const closed = [];
  client.value.bufferedAmount = 16 * 1024 * 1024;
  client.value.close = (code, reason) => closed.push({ code, reason });
  events.connect(client.value);
  client.listeners.message(JSON.stringify({
    type: "subscribe",
    topics: ["ai.sessions"],
    aiSessionTransient: { messageDeltas: { allInstances: true, instanceIds: [] } },
  }));
  assert.equal(events.aiSessionTransientDemand().messageDeltas.allInstances, true);
  events.publish("ai-session.message-delta", { instanceId: "instance-a" }, { scope: { instanceId: "instance-a" } });
  assert.deepEqual(closed, [{ code: 1013, reason: "Event consumer is too slow." }]);
  assert.equal(events.aiSessionTransientDemand().messageDeltas.allInstances, false);
});

test("one failing transient demand listener does not block the remaining transports", () => {
  const events = new ControlPlaneEventBus();
  const received = [];
  let fail = false;
  events.onAiSessionTransientDemand(() => { if (fail) throw new Error("transport failed"); });
  events.onAiSessionTransientDemand((demand) => received.push(demand));
  fail = true;
  const client = socket();
  assert.doesNotThrow(() => events.connect(client.value));
  client.listeners.message(JSON.stringify({
    type: "subscribe",
    topics: ["ai.sessions"],
    aiSessionTransient: { messageDeltas: { allInstances: true, instanceIds: [] } },
  }));
  assert.equal(received.at(-1).messageDeltas.allInstances, true);
});

test("legacy cloud consumers keep full transient demand until their lease closes", () => {
  const events = new ControlPlaneEventBus();
  const stop = events.registerLegacyAiSessionTransientDemand(["ai.sessions"]);
  assert.deepEqual(events.aiSessionTransientDemand(), {
    legacyAll: true,
    messageDeltas: { allInstances: true, instanceIds: [] },
    timelineAllSessions: true,
    timelineSessions: [],
  });
  stop();
  assert.deepEqual(events.aiSessionTransientDemand(), {
    legacyAll: false,
    messageDeltas: { allInstances: false, instanceIds: [] },
    timelineAllSessions: false,
    timelineSessions: [],
  });
});

test("legacy relay topic demand distinguishes an explicit empty list from a missing wildcard default", () => {
  const events = new ControlPlaneEventBus();
  const stopEmpty = events.registerLegacyAiSessionTransientDemand([]);
  assert.equal(events.aiSessionTransientDemand().legacyAll, false);
  assert.equal(events.aiSessionTransientDemand().messageDeltas.allInstances, false);
  assert.equal(events.aiSessionTransientDemand().timelineAllSessions, false);

  const stopDelta = events.registerLegacyAiSessionTransientDemand(["ai-session.message-delta"]);
  assert.equal(events.aiSessionTransientDemand().legacyAll, false);
  assert.equal(events.aiSessionTransientDemand().messageDeltas.allInstances, true);
  assert.equal(events.aiSessionTransientDemand().timelineAllSessions, false);
  stopDelta();

  const stopTimeline = events.registerLegacyAiSessionTransientDemand(["ai-session.timeline-item"]);
  assert.equal(events.aiSessionTransientDemand().messageDeltas.allInstances, false);
  assert.equal(events.aiSessionTransientDemand().timelineAllSessions, true);
  stopTimeline();
  stopEmpty();
});

test("control-plane forwarding preserves transient source identity and replay metadata", () => {
  const events = new ControlPlaneEventBus();
  const client = socket();
  events.connect(client.value, { expectsTransientSubscription: true });
  client.listeners.message(JSON.stringify({
    type: "subscribe",
    topics: ["ai.sessions"],
    aiSessionTransient: { messageDeltas: { allInstances: true, instanceIds: [] } },
  }));
  events.publish("ai-session.message-delta", { instanceId: "instance-a" }, {
    scope: { instanceId: "instance-a" },
    sourceEvent: { id: "source-event-a", createdAt: "2026-08-21T00:00:00.000Z", replay: true },
  });
  assert.equal(client.sent[0].id, "source-event-a");
  assert.equal(client.sent[0].createdAt, "2026-08-21T00:00:00.000Z");
  assert.equal(client.sent[0].replay, true);
});

test("control-plane public v2 events omit internal routing and provider identities", () => {
  const events = new ControlPlaneEventBus();
  const legacy = socket();
  const compact = socket();
  events.connect(legacy.value);
  events.connect(compact.value);
  const demand = {
    messageDeltas: { allInstances: true, instanceIds: [] },
    timelineAllSessions: false,
    timelineSessions: [],
  };
  legacy.listeners.message(JSON.stringify({ type: "subscribe", topics: ["ai.sessions"], aiSessionTransient: demand }));
  compact.listeners.message(JSON.stringify({ type: "subscribe", eventEnvelopeVersion: "2026-08-25", topics: ["ai.sessions"], aiSessionTransient: demand }));
  const payload = {
    instanceId: "instance-a",
    nodeId: "node-a",
    sessionId: "session-a",
    providerSessionId: "provider-a",
    turnId: "turn-a",
    itemId: "item-a",
    delta: "hello",
    generatedAt: "2026-08-25T00:00:00.000Z",
  };
  events.publish("ai-session.message-delta", payload, { scope: { nodeId: "node-a", instanceId: "instance-a" } });

  assert.equal(legacy.sent[0].v, 1);
  assert.deepEqual(legacy.sent[0].scope, { nodeId: "node-a", instanceId: "instance-a" });
  assert.deepEqual(legacy.sent[0].payload, payload);
  assert.equal(compact.sent[0].v, "2026-08-25");
  assert.equal(compact.sent[0].seq, undefined);
  assert.equal(compact.sent[0].topic, undefined);
  assert.deepEqual(compact.sent[0].scope, { instanceId: "instance-a" });
  assert.deepEqual(compact.sent[0].payload, {
    sessionId: "session-a",
    turnId: "turn-a",
    itemId: "item-a",
    delta: "hello",
    generatedAt: "2026-08-25T00:00:00.000Z",
  });
});

test("user event authorization cannot be widened by a subscribe frame", () => {
  const events = new ControlPlaneEventBus();
  const client = socket();
  events.connect(client.value, {
    authorization: {
      userId: "user-a",
      authorizationRevision: 3,
      permissionIds: ["nodes:read", "instances:read", "ai-sessions:read"],
      allowedNodeIds: new Set(["node-a"]),
      allowedInstanceIds: new Set(["instance-a"]),
    },
  });
  client.listeners.message(JSON.stringify({
    type: "subscribe",
    topics: ["*"],
    instanceIds: ["instance-a", "instance-b"],
    aiSessionTransient: { messageDeltas: { allInstances: true, instanceIds: [] } },
  }));
  events.publish("node.updated", {}, { topic: "nodes", scope: { nodeId: "node-a" } });
  events.publish("node.updated", {}, { topic: "nodes", scope: { nodeId: "node-b" } });
  events.publish("instance.updated", {}, { topic: "instances", scope: { instanceId: "instance-a" } });
  events.publish("instance.updated", {}, { topic: "instances", scope: { instanceId: "instance-b" } });
  events.publish("instance.updated", {}, { topic: "instances" });
  events.publish("ai-session.message-delta", { instanceId: "instance-a" }, { scope: { instanceId: "instance-a" } });
  events.publish("ai-session.message-delta", { instanceId: "instance-b" }, { scope: { instanceId: "instance-b" } });
  assert.deepEqual(client.sent.map((event) => event.scope), [
    { nodeId: "node-a" },
    { instanceId: "instance-a" },
    { instanceId: "instance-a" },
  ]);
  assert.deepEqual(events.aiSessionTransientDemand().messageDeltas, { allInstances: false, instanceIds: ["instance-a"] });
});

test("node-scoped Agent events also require every referenced Instance scope", () => {
  const events = new ControlPlaneEventBus();
  const client = socket();
  events.connect(client.value, {
    authorization: {
      userId: "user-a",
      authorizationRevision: 3,
      permissionIds: ["nodes:read", "instances:read"],
      allowedNodeIds: new Set(["node-a"]),
      allowedInstanceIds: new Set(["instance-a"]),
    },
  });
  events.publish("agent.definition.changed", {}, { topic: "agents", scope: { nodeId: "node-a", instanceId: "instance-b" } });
  events.publish("agent.run.changed", {}, { topic: "agents", scope: { nodeId: "node-a", instanceIds: ["instance-a", "instance-b"] } });
  events.publish("agent.run.member.changed", {}, { topic: "agents", scope: { nodeId: "node-a", instanceId: "instance-a" } });
  assert.deepEqual(client.sent.map((event) => event.type), ["agent.run.member.changed"]);
});

test("user authorization revision invalidation closes the bound event connection", () => {
  const events = new ControlPlaneEventBus();
  const client = socket();
  const closed = [];
  client.value.close = (code, reason) => closed.push({ code, reason });
  events.connect(client.value, {
    authorization: {
      userId: "user-a",
      authorizationRevision: 3,
      permissionIds: ["nodes:read"],
      allowedNodeIds: new Set(["node-a"]),
      allowedInstanceIds: new Set(["instance-a"]),
    },
  });
  events.invalidateUserAuthorization("user-a", 4);
  events.publish("node.updated", {}, { topic: "nodes", scope: { nodeId: "node-a" } });
  assert.deepEqual(closed, [{ code: 4001, reason: "Authorization changed. Reconnect for a current snapshot." }]);
  assert.equal(client.sent.length, 0);
});

test("viewer event connections cannot read global trigger template events", () => {
  const events = new ControlPlaneEventBus();
  const client = socket();
  events.connect(client.value, {
    authorization: {
      userId: "user-a",
      authorizationRevision: 1,
      permissionIds: ["triggers:read"],
      allowedNodeIds: new Set(["node-a"]),
      allowedInstanceIds: new Set(),
    },
  });
  events.publish("trigger.updated", {}, { topic: "triggers" });
  assert.equal(client.sent.length, 0);
});

test("trigger events preserve authoritative order and instance scope", () => {
  const events = new ControlPlaneEventBus();
  const client = socket();
  events.connect(client.value, {
    authorization: {
      userId: "user-a",
      authorizationRevision: 1,
      permissionIds: ["ai-sessions:read"],
      allowedNodeIds: new Set(["node-a"]),
      allowedInstanceIds: new Set(["instance-a"]),
    },
  });
  client.listeners.message(JSON.stringify({ type: "subscribe", topics: ["triggers"], instanceIds: ["instance-a"] }));
  events.publish("trigger.session.changed", {
    instanceId: "instance-a", sessionId: "session-a", sessionTriggerId: "stg_a", revision: 4, change: "created",
  });
  events.publish("trigger.run.changed", {
    instanceId: "instance-a", sessionId: "session-a", sessionTriggerId: "stg_a", runId: "run_a", revision: 5, status: "running",
  });
  events.publish("trigger.session.changed", {
    instanceId: "instance-b", sessionId: "session-b", sessionTriggerId: "stg_b", revision: 6, change: "created",
  });
  assert.deepEqual(client.sent.map((event) => event.payload.revision), [4, 5]);
  assert.deepEqual(client.sent.map((event) => event.scope.instanceId), ["instance-a", "instance-a"]);
});

test("restricted user legacy subscribe demand is reduced to authorized instances", () => {
  const events = new ControlPlaneEventBus();
  const client = socket();
  events.connect(client.value, {
    authorization: {
      userId: "user-a",
      authorizationRevision: 1,
      permissionIds: ["ai-sessions:read"],
      allowedNodeIds: new Set(["node-a"]),
      allowedInstanceIds: new Set(["instance-a"]),
    },
  });
  assert.equal(events.aiSessionTransientDemand().legacyAll, false);
  client.listeners.message(JSON.stringify({ type: "subscribe", topics: ["ai.sessions"] }));
  assert.deepEqual(events.aiSessionTransientDemand().messageDeltas, {
    allInstances: false,
    instanceIds: ["instance-a"],
  });
});

test("event envelope derives routing scope from authoritative producer payload", () => {
  const events = new ControlPlaneEventBus();
  const allowed = socket();
  const denied = socket();
  events.connect(allowed.value, {
    authorization: {
      userId: "user-a",
      authorizationRevision: 1,
      permissionIds: ["instances:read", "ai-sessions:read"],
      allowedNodeIds: new Set(["node-a"]),
      allowedInstanceIds: new Set(["instance-a"]),
    },
  });
  events.connect(denied.value, {
    authorization: {
      userId: "user-b",
      authorizationRevision: 1,
      permissionIds: ["instances:read", "ai-sessions:read"],
      allowedNodeIds: new Set(["node-b"]),
      allowedInstanceIds: new Set(["instance-b"]),
    },
  });
  events.publish("instance.updated", { instanceId: "instance-a" }, { topic: "instances" });
  assert.deepEqual(allowed.sent[0].scope, { instanceId: "instance-a" });
  assert.equal(denied.sent.length, 0);

  events.publish("ai-session.snapshot", { meta: { instanceId: "instance-a" } });
  assert.deepEqual(allowed.sent[1].scope, { instanceId: "instance-a" });
  assert.equal(denied.sent.length, 0);
});

test("unscoped node-derived events fail closed for restricted members and remain diagnosable", () => {
  const events = new ControlPlaneEventBus();
  const client = socket();
  events.connect(client.value, {
    authorization: {
      userId: "user-a",
      authorizationRevision: 1,
      permissionIds: ["instances:read"],
      allowedNodeIds: new Set(["node-a"]),
      allowedInstanceIds: new Set(["instance-a"]),
    },
  });
  events.publish("instance.updated", { opaque: true }, { topic: "instances" });
  assert.equal(client.sent.length, 0);
  assert.deepEqual(events.authorizationDiagnostics(), {
    droppedUnscopedNodeEvents: 1,
    lastUnscopedNodeEvent: {
      type: "instance.updated",
      topic: "instances",
      createdAt: events.authorizationDiagnostics().lastUnscopedNodeEvent.createdAt,
    },
  });
});

test("browser events remain inside the member's authorized instance scope", () => {
  const events = new ControlPlaneEventBus();
  const client = socket();
  events.connect(client.value, {
    authorization: {
      userId: "user-a",
      authorizationRevision: 1,
      permissionIds: ["instances:read"],
      allowedNodeIds: new Set(["node-a"]),
      allowedInstanceIds: new Set(["instance-a"]),
    },
  });
  client.listeners.message(JSON.stringify({ type: "subscribe", topics: ["browser"] }));
  events.publish("browser.access.request.changed", { opaque: true }, { topic: "browser" });
  events.publish("browser.access.request.changed", { opaque: true }, { topic: "browser", scope: { instanceId: "instance-b" } });
  events.publish("browser.access.request.changed", { opaque: true }, { topic: "browser", scope: { instanceId: "instance-a" } });
  assert.equal(client.sent.length, 1);
  assert.deepEqual(client.sent[0].scope, { instanceId: "instance-a" });
  assert.equal(events.authorizationDiagnostics().droppedUnscopedNodeEvents, 1);
});

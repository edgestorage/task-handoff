import assert from "node:assert/strict";
import test from "node:test";
import { ControlledInstanceSchema, NodeSchema, type ControlledInstance, type Node } from "@task-handoff/protocol/control-plane";
import { InstanceBoardReader } from "../src/control-plane/instances/board-reader.ts";

const updatedAt = "2026-12-04T00:00:00.000Z";

function node(overrides: Record<string, unknown> = {}): Node {
  return NodeSchema.parse({
    id: "node_liveness",
    name: "Liveness node",
    connectionMode: "direct-http",
    connectionPath: { kind: "direct" },
    connectionEnabled: true,
    status: "online",
    health: "ok",
    capabilities: {},
    labels: {},
    createdAt: updatedAt,
    updatedAt,
    ...overrides,
  });
}

function instance(overrides: Record<string, unknown> = {}): ControlledInstance {
  return ControlledInstanceSchema.parse({
    id: "inst_liveness",
    name: "Liveness instance",
    source: { type: "local-folder", path: "/workspace" },
    sourceSnapshot: {},
    modelSelection: {},
    nodeId: "node_liveness",
    runtimeId: "runtime_liveness",
    runtime: { labels: {} },
    status: "running",
    health: "ok",
    connectionStatus: "online",
    agentStatus: "online",
    targetStatus: "reachable",
    uiAccessStatus: "reachable",
    ready: true,
    access: { strategy: "control-plane-proxy", status: "reachable" },
    createdAt: updatedAt,
    updatedAt,
    ...overrides,
  });
}

function project(instanceRecord: ControlledInstance, nodeRecord = node(), now = Date.parse("2026-12-04T00:01:00.000Z")) {
  const reader = new InstanceBoardReader();
  const originalNow = Date.now;
  Date.now = () => now;
  try {
    return reader.read({
      projects: [],
      images: [],
      nodes: [nodeRecord],
      runtimes: [],
      instances: [instanceRecord],
    }).items[0]!;
  } finally {
    Date.now = originalNow;
  }
}

test("fresh liveness projects online", () => {
  const item = project(instance({ lastHeartbeatAt: "2026-12-04T00:00:45.000Z", connectionStatus: "offline" }));
  assert.equal(item.connectionStatus, "online");
});

test("a heartbeat ahead of the control plane clock has zero age and remains fresh", () => {
  const item = project(instance({ lastHeartbeatAt: "2026-12-04T00:01:10.000Z", connectionStatus: "offline" }));
  assert.equal(item.connectionStatus, "online");
  assert.equal(item.heartbeatAgeMs, 0);
});

test("fresh liveness preserves an unreachable endpoint", () => {
  const item = project(instance({
    lastHeartbeatAt: "2026-12-04T00:00:45.000Z",
    connectionStatus: "endpoint-unreachable",
  }));
  assert.equal(item.connectionStatus, "endpoint-unreachable");
});

test("expired liveness projects offline", () => {
  const item = project(instance({ lastHeartbeatAt: "2026-12-04T00:00:29.000Z" }));
  assert.equal(item.connectionStatus, "offline");
  assert.equal(item.heartbeatAgeMs, 31_000);
});

test("missing liveness preserves the authoritative connection status", () => {
  const item = project(instance({ lastHeartbeatAt: undefined, connectionStatus: "endpoint-unreachable" }));
  assert.equal(item.connectionStatus, "endpoint-unreachable");
});

test("a paused node remains offline even with fresh liveness", () => {
  const item = project(
    instance({ lastHeartbeatAt: "2026-12-04T00:00:45.000Z" }),
    node({ connectionEnabled: false }),
  );
  assert.equal(item.connectionStatus, "offline");
  assert.equal(item.ready, false);
  assert.equal(item.access.status, "endpoint-unreachable");
});

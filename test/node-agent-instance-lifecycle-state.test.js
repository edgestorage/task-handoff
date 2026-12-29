const assert = require("node:assert/strict");
const test = require("node:test");

const { ControlledInstanceSchema } = require("../packages/protocol/src/control-plane.ts");
const { reduceInstanceLifecycle } = require("../packages/node-agent/src/instance-lifecycle-state.ts");

function instance(overrides = {}) {
  return ControlledInstanceSchema.parse({
    id: "inst_lifecycle",
    name: "lifecycle",
    source: { type: "local-folder", path: "/workspace" },
    sourceSnapshot: {},
    modelSelection: {},
    nodeId: "node_1",
    runtimeId: "runtime_1",
    status: "created",
    health: "unknown",
    connectionStatus: "offline",
    agentStatus: "offline",
    targetStatus: "unknown",
    uiAccessStatus: "unknown",
    controlMode: "controlled",
    ready: false,
    capabilities: {},
    config: {},
    workspace: { status: "pending" },
    target: { strategy: "node-proxy", status: "unknown" },
    apps: { runningCount: 0, problemCount: 0 },
    aiSessions: { runningCount: 0, waitingCount: 0, sessions: [], updatedAt: "2026-07-28T00:00:00.000Z" },
    runtime: { kind: "docker", containerId: "container_1", labels: {} },
    stateRevision: 1,
    createdAt: "2026-07-28T00:00:00.000Z",
    updatedAt: "2026-07-28T00:00:00.000Z",
    ...overrides,
  });
}

test("instance lifecycle reducer preserves an authoritative heartbeat that races runtime start", () => {
  const baseline = instance({ status: "starting", stateRevision: 4 });
  const heartbeat = instance({
    status: "running",
    health: "ok",
    connectionStatus: "online",
    agentStatus: "online",
    targetStatus: "reachable",
    uiAccessStatus: "reachable",
    ready: true,
    target: { strategy: "node-proxy", status: "reachable", web: "http://instance:8080" },
    workspace: { status: "ready", path: "/workspace" },
    apps: { runningCount: 2, problemCount: 0 },
    stateRevision: 6,
    lastHeartbeatAt: "2026-07-28T00:00:01.000Z",
  });

  const reduced = reduceInstanceLifecycle(heartbeat, {
    type: "runtime-lifecycle-completed",
    baseline,
    observation: {
      status: "registering",
      agentStatus: "unknown",
      target: { strategy: "direct-port", status: "reachable", web: "http://127.0.0.1:32000" },
      workspace: { status: "pending" },
      runtime: { containerName: "task-handoff-inst_lifecycle" },
    },
  }, "2026-07-28T00:00:02.000Z");

  assert.equal(reduced.status, "running");
  assert.equal(reduced.agentStatus, "online");
  assert.equal(reduced.ready, true);
  assert.equal(reduced.target.web, "http://127.0.0.1:32000");
  assert.equal(reduced.workspace.status, "ready");
  assert.equal(reduced.runtime.containerName, "task-handoff-inst_lifecycle");
  assert.equal(reduced.apps.runningCount, 2);
});

test("v0.0.84 local restart preserves racing process health and the primary project independently", () => {
  const baseline = instance({
    runtime: { kind: "local", workspacePath: "/moved", labels: {} },
    source: { type: "local-folder", path: "/moved", localFolderId: "folder_legacy" },
    workspace: { mode: "local-bind", path: "/moved", status: "failed", error: "missing" },
  });
  const heartbeat = instance({ ...baseline, stateRevision: 2, status: "running", ready: true,
    agentStatus: "online", lastHeartbeatAt: "2026-07-28T00:00:01.000Z" });
  const workspace = { mode: "persistent-volume", status: "ready", path: "/data/workspaces/local" };
  const reduced = reduceInstanceLifecycle(heartbeat, {
    type: "runtime-lifecycle-completed", baseline,
    observation: { status: "registering", workspace, runtime: { workspacePath: workspace.path } },
  });
  assert.equal(reduced.status, "running");
  assert.equal(reduced.ready, true);
  assert.deepEqual(reduced.workspace, workspace);
  assert.equal(reduced.runtime.workspacePath, workspace.path);
  assert.deepEqual(reduced.source, baseline.source);
});

test("runtime lifecycle probe survives a racing heartbeat that only inherited unknown target state", () => {
  const baseline = instance({ status: "starting", stateRevision: 4 });
  const heartbeat = instance({
    status: "running",
    health: "ok",
    connectionStatus: "online",
    agentStatus: "online",
    targetStatus: "unknown",
    uiAccessStatus: "unknown",
    ready: true,
    stateRevision: 6,
    lastHeartbeatAt: "2026-07-28T00:00:01.000Z",
  });

  const reduced = reduceInstanceLifecycle(heartbeat, {
    type: "runtime-lifecycle-completed",
    baseline,
    observation: {
      target: { strategy: "direct-port", status: "reachable", web: "http://127.0.0.1:32000" },
      targetStatus: "reachable",
      uiAccessStatus: "reachable",
    },
  }, "2026-07-28T00:00:02.000Z");

  assert.equal(reduced.status, "running");
  assert.equal(reduced.targetStatus, "reachable");
  assert.equal(reduced.uiAccessStatus, "reachable");
  assert.equal(reduced.target.web, "http://127.0.0.1:32000");
});

test("instance lifecycle reducer applies runtime start facts when no newer heartbeat exists", () => {
  const baseline = instance({ status: "starting", stateRevision: 4 });
  const reduced = reduceInstanceLifecycle(baseline, {
    type: "runtime-lifecycle-completed",
    baseline,
    observation: {
      status: "registering",
      connectionStatus: "online",
      target: { strategy: "direct-port", status: "reachable", web: "http://127.0.0.1:32000" },
      runtime: { containerName: "task-handoff-inst_lifecycle" },
    },
  }, "2026-07-28T00:00:02.000Z");

  assert.equal(reduced.status, "registering");
  assert.equal(reduced.connectionStatus, "online");
  assert.equal(reduced.ready, false);
  assert.equal(reduced.target.web, "http://127.0.0.1:32000");
});

test("Kubernetes init completion owns workspace readiness even when a process heartbeat arrives first", () => {
  const baseline = instance({ status: "starting", stateRevision: 4, runtime: { kind: "kubernetes", labels: {} } });
  const heartbeat = {
    ...baseline, status: "running", agentStatus: "online", connectionStatus: "online", ready: true,
    stateRevision: 6, lastHeartbeatAt: "2026-07-28T00:00:01.000Z",
  };
  const result = reduceInstanceLifecycle(heartbeat, {
    type: "runtime-lifecycle-completed", baseline,
    observation: { status: "registering", workspace: { status: "ready", path: "/workspace" }, targetStatus: "reachable" },
  });
  assert.equal(result.status, "running");
  assert.equal(result.workspace.status, "ready");
  assert.equal(result.targetStatus, "reachable");
  assert.equal(result.ready, true);
});

test("runtime lifecycle completion clears a stale workspace error from a racing heartbeat", () => {
  const baseline = instance({ status: "starting", stateRevision: 4 });
  const heartbeat = instance({
    status: "running",
    health: "ok",
    connectionStatus: "online",
    agentStatus: "online",
    ready: true,
    workspace: {
      status: "ready",
      path: "/workspace",
      error: "Local controlled instance exited unexpectedly",
    },
    stateRevision: 6,
    lastHeartbeatAt: "2026-07-28T00:00:01.000Z",
  });

  const reduced = reduceInstanceLifecycle(heartbeat, {
    type: "runtime-lifecycle-completed",
    baseline,
    observation: {
      workspace: { status: "ready", path: "/workspace", error: undefined },
    },
  }, "2026-07-28T00:00:02.000Z");

  assert.equal(reduced.status, "running");
  assert.equal(reduced.workspace.status, "ready");
  assert.equal(reduced.workspace.path, "/workspace");
  assert.equal(reduced.workspace.error, undefined);
});

test("stop completion consumes the latest snapshot and only normalizes lifecycle-owned fields", () => {
  const latest = instance({
    status: "running",
    health: "ok",
    connectionStatus: "online",
    agentStatus: "online",
    ready: true,
    apps: { runningCount: 3, problemCount: 0 },
    workspace: { status: "ready", path: "/workspace/new" },
    target: { strategy: "direct-port", status: "reachable", web: "http://127.0.0.1:32000" },
    runtime: { kind: "local", pid: 4321, port: 32000, labels: { nonce: "fresh" } },
    stateRevision: 8,
  });
  const reduced = reduceInstanceLifecycle(latest, {
    type: "stop-completed",
  }, "2026-07-28T00:00:02.000Z");

  assert.equal(reduced.status, "stopped");
  assert.equal(reduced.agentStatus, "offline");
  assert.equal(reduced.ready, false);
  assert.equal(reduced.apps.runningCount, 3);
  assert.equal(reduced.workspace.path, "/workspace/new");
  assert.equal(reduced.target.status, "unknown");
  assert.equal(reduced.target.web, "http://127.0.0.1:32000");
  assert.equal(reduced.runtime.pid, 4321);
  assert.equal(reduced.runtime.labels.nonce, "fresh");
});

test("start failure has one canonical offline state transition", () => {
  const current = instance({ status: "starting", connectionStatus: "online", agentStatus: "online" });
  const reduced = reduceInstanceLifecycle(current, {
    type: "start-failed",
    error: new Error("launcher failed"),
  }, "2026-07-28T00:00:02.000Z");

  assert.equal(reduced.status, "failed");
  assert.equal(reduced.health, "failed");
  assert.equal(reduced.connectionStatus, "offline");
  assert.equal(reduced.agentStatus, "offline");
  assert.equal(reduced.ready, false);
  assert.equal(reduced.workspace.error, "launcher failed");
});

test("unexpected runtime exit uses the canonical failed offline transition", () => {
  const current = instance({
    status: "running",
    health: "ok",
    connectionStatus: "online",
    agentStatus: "online",
    ready: true,
  });
  const reduced = reduceInstanceLifecycle(current, {
    type: "runtime-exited",
    error: new Error("process exited with code 17"),
  });

  assert.equal(reduced.status, "failed");
  assert.equal(reduced.health, "failed");
  assert.equal(reduced.connectionStatus, "offline");
  assert.equal(reduced.agentStatus, "offline");
  assert.equal(reduced.ready, false);
  assert.equal(reduced.workspace.error, "process exited with code 17");
});

test("stop request persists stopping intent before asynchronous shutdown", () => {
  const reduced = reduceInstanceLifecycle(instance({ status: "running", ready: true }), {
    type: "stop-requested",
  });
  assert.equal(reduced.status, "stopping");
  assert.equal(reduced.ready, false);
});

test("stop failure preserves the accepted stopping state", () => {
  const baseline = instance({
    status: "running",
    health: "ok",
    connectionStatus: "online",
    agentStatus: "online",
    targetStatus: "reachable",
    uiAccessStatus: "reachable",
    ready: true,
    target: { strategy: "direct-port", status: "reachable", web: "http://127.0.0.1:32000" },
  });
  const stopping = reduceInstanceLifecycle(baseline, { type: "stop-requested" });
  const reduced = reduceInstanceLifecycle(stopping, { type: "stop-failed", baseline });

  assert.equal(reduced, stopping);
  assert.equal(reduced.status, "stopping");
  assert.equal(reduced.ready, false);
});

test("stop failure preserves a newer authoritative lifecycle report", () => {
  const baseline = instance({ status: "running", health: "ok", ready: true, stateRevision: 4 });
  const newer = instance({
    status: "running",
    health: "degraded",
    connectionStatus: "online",
    agentStatus: "online",
    ready: true,
    stateRevision: 6,
    lastHeartbeatAt: "2026-07-28T00:00:03.000Z",
  });
  const reduced = reduceInstanceLifecycle(newer, { type: "stop-failed", baseline });
  assert.equal(reduced, newer);
  assert.equal(reduced.health, "degraded");
});

test("a newer runtime exit generation invalidates an older start completion", () => {
  const baseline = instance({ status: "starting", stateRevision: 4 });
  const exited = instance({
    status: "failed",
    health: "failed",
    connectionStatus: "offline",
    agentStatus: "offline",
    ready: false,
    stateRevision: 5,
    workspace: { status: "pending", error: "child exited" },
  });
  const reduced = reduceInstanceLifecycle(exited, {
    type: "runtime-lifecycle-completed",
    baseline,
    observation: {
      status: "registering",
      connectionStatus: "online",
      runtime: { pid: 4242 },
    },
  });

  assert.equal(reduced.status, "failed");
  assert.equal(reduced.connectionStatus, "offline");
  assert.equal(reduced.workspace.error, "child exited");
  assert.equal(reduced.runtime.pid, undefined);
});

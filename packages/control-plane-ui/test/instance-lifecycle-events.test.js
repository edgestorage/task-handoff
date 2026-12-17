import assert from "node:assert/strict";
import test from "node:test";
import { QueryClient } from "@tanstack/vue-query";
import { markInstanceTriggerProjectionAuthoritative, mergeInstanceBoardPayload, mergeInstanceBoardQueryData } from "../src/api/instanceBoardMerge.ts";
import { applyInstanceAppInventory, applyInstanceLifecycle, applyInstanceLifecycleHeartbeat, applyNodeFleetState, applyNodeStateProjection } from "../src/apps/control-plane/instanceLifecycleCache.ts";
import { controlPlaneQueryKeys } from "../src/api/queryKeys.ts";
import { applyInstanceBoardTargetSnapshot } from "../src/apps/control-plane/instanceBoardCache.ts";
import { aiSessionLaunchableAppsForInstance, launchableAppsForInstance } from "../src/apps/control-plane/useInstanceSessions.ts";

test("installed inventory and provider capabilities reach the AI new-session selector together", () => {
  const queryClient = new QueryClient();
  const app = (id) => ({ id, name: id, kind: "tty", source: "builtin", availability: "available", capabilities: {} });
  const capabilities = (agents) => ({ features: { aiSessionProviders: agents.map((agent) => ({ agent, actions: { create: true }, timeline: {} })) } });
  const initial = {
    ...boardInstance("inst_target", 1, "running"),
    connectionStatus: "online",
    ready: true,
    capabilities: capabilities(["codex"]),
    appInventory: { observedAt: "2026-11-19T00:00:00.000Z", items: [app("codex")], issues: [] },
  };
  queryClient.setQueryData(controlPlaneQueryKeys.instanceBoard, { data: [initial] });
  applyInstanceAppInventory(queryClient, {
    instanceId: initial.id,
    revision: 2,
    capabilities: capabilities(["codex", "opencode"]),
    appInventory: { ...initial.appInventory, observedAt: "2026-11-19T00:00:01.000Z", items: [app("codex"), app("opencode")] },
  });
  const installed = queryClient.getQueryData(controlPlaneQueryKeys.instanceBoard).data[0];
  const t = (key) => key;
  assert.deepEqual(launchableAppsForInstance(installed, t).map((item) => item.id), ["codex", "opencode"], "tab launch menu");
  assert.deepEqual(aiSessionLaunchableAppsForInstance(installed, t).map((item) => item.id), ["codex", "opencode"], "AI creation additionally requires provider capabilities");
  const stale = mergeInstanceBoardPayload({ data: [installed] }, { data: [initial] }).data[0];
  assert.deepEqual(aiSessionLaunchableAppsForInstance(stale, t).map((item) => item.id), ["codex", "opencode"], "late HTTP snapshot cannot revoke the newer provider projection");
  applyInstanceAppInventory(queryClient, {
    instanceId: initial.id,
    revision: 3,
    capabilities: capabilities(["codex"]),
    appInventory: initial.appInventory,
  });
  const removed = queryClient.getQueryData(controlPlaneQueryKeys.instanceBoard).data[0];
  assert.deepEqual(aiSessionLaunchableAppsForInstance(removed, t).map((item) => item.id), ["codex"], "newer revisions remain authoritative even if observedAt moves backwards");
  const lateInstalled = mergeInstanceBoardPayload({ data: [removed] }, { data: [installed] }).data[0];
  assert.deepEqual(aiSessionLaunchableAppsForInstance(lateInstalled, t).map((item) => item.id), ["codex"], "late installed snapshot cannot restore a removed provider");
});

function boardInstance(id, revision, status = "created") {
  return {
    id,
    stateRevision: revision,
    status,
    health: "unknown",
    connectionStatus: "unknown",
    imageProvisioning: undefined,
    workspace: { status: "unknown" },
    access: { strategy: "control-plane-proxy", status: "endpoint-unreachable" },
    runtime: { id: "runtime_local_docker", type: "docker" },
    ready: false,
    updatedAt: "2026-07-25T00:00:00.000Z",
  };
}

function lifecycle(revision, status) {
  return {
    instanceId: "inst_target",
    revision,
    updatedAt: `2026-07-25T00:00:0${revision}.000Z`,
    status,
    health: "unknown",
    connectionStatus: status === "registering" ? "online" : "unknown",
    accessStatus: status === "registering" ? "reachable" : "endpoint-unreachable",
    workspace: { status: "pending" },
    runtime: { containerId: `container-${revision}`, labels: {} },
    ready: status === "running",
  };
}

function runtimeVersion(phase) {
  return {
    desiredVersion: "0.0.1",
    actualVersion: "0.0.1",
    phase,
    attempt: 1,
  };
}

test("instance lifecycle snapshots patch one board item and reject stale revisions", () => {
  const queryClient = new QueryClient();
  const target = boardInstance("inst_target", 1);
  const untouched = boardInstance("inst_other", 4, "running");
  const meta = { nodeErrors: [{ nodeId: "node_offline", code: "OFFLINE", message: "offline", route: "/instances", method: "GET" }] };
  queryClient.setQueryData(controlPlaneQueryKeys.instanceBoard, { data: [target, untouched], meta });

  assert.equal(applyInstanceLifecycle(queryClient, lifecycle(2, "starting")), true);
  const updated = queryClient.getQueryData(controlPlaneQueryKeys.instanceBoard);
  assert.equal(updated.data[0].status, "starting");
  assert.equal(updated.data[0].stateRevision, 2);
  assert.equal(updated.data[0].runtime.id, "runtime_local_docker", "node runtime projection must not be replaced by container runtime state");
  assert.equal(updated.data[1], untouched);
  assert.equal(updated.meta, meta, "lifecycle patches must preserve board diagnostics metadata");

  assert.equal(applyInstanceLifecycle(queryClient, lifecycle(1, "failed")), true);
  assert.equal(queryClient.getQueryData(controlPlaneQueryKeys.instanceBoard).data[0].status, "starting");

  assert.equal(applyInstanceLifecycle(queryClient, { ...lifecycle(3, "registering"), connectionStatus: "online", accessStatus: "reachable" }), true);
  const registering = queryClient.getQueryData(controlPlaneQueryKeys.instanceBoard).data[0];
  assert.equal(registering.status, "registering");
  assert.equal(registering.access.status, "reachable");
  assert.equal(registering.ready, false);
});

test("instance lifecycle heartbeats refresh the heartbeat clock without rewriting snapshot fields", () => {
  const queryClient = new QueryClient();
  const target = {
    ...boardInstance("inst_target", 1, "running"),
    connectionStatus: "offline",
    lastHeartbeatAt: "2026-07-25T00:00:01.000Z",
  };
  const untouched = boardInstance("inst_other", 4, "running");
  queryClient.setQueryData(controlPlaneQueryKeys.instanceBoard, { data: [target, untouched] });
  queryClient.setQueryData(controlPlaneQueryKeys.instanceDirectory, [{
    id: "inst_target",
    status: "running",
    connectionStatus: "offline",
    ready: true,
    observedAt: "2026-07-25T00:00:01.000Z",
    lastHeartbeatAt: "2026-07-25T00:00:01.000Z",
    workspace: { status: "ready" },
  }]);
  let invalidations = 0;
  queryClient.invalidateQueries = async () => { invalidations += 1; };

  assert.equal(applyInstanceLifecycleHeartbeat(queryClient, {
    instanceId: "inst_target",
    revision: 2,
    updatedAt: "2026-07-25T00:00:30.000Z",
    lastHeartbeatAt: "2026-07-25T00:00:30.000Z",
  }), true);
  const updated = queryClient.getQueryData(controlPlaneQueryKeys.instanceBoard);
  assert.equal(updated.data[0].updatedAt, "2026-07-25T00:00:30.000Z");
  assert.equal(updated.data[0].lastHeartbeatAt, "2026-07-25T00:00:30.000Z");
  assert.equal(updated.data[0].stateRevision, 2);
  assert.equal(updated.data[0].connectionStatus, "online");
  // Liveness must never rewrite the directory fields only a snapshot owns.
  assert.equal(updated.data[0].status, "running");
  assert.equal(updated.data[0].workspace.status, "unknown");
  assert.equal(updated.data[1], untouched);
  assert.deepEqual(queryClient.getQueryData(controlPlaneQueryKeys.instanceDirectory)[0].workspace, { status: "ready" });
  assert.equal(queryClient.getQueryData(controlPlaneQueryKeys.instanceDirectory)[0].observedAt, "2026-07-25T00:00:30.000Z");
  assert.equal(queryClient.getQueryData(controlPlaneQueryKeys.instanceDirectory)[0].connectionStatus, "online");
  assert.equal(invalidations, 0, "heartbeat liveness must not invalidate or refetch the board");

  // A stale or unknown instance stays untouched instead of resurrecting a projection.
  assert.equal(applyInstanceLifecycleHeartbeat(queryClient, {
    instanceId: "inst_missing",
    revision: 2,
    updatedAt: "2026-07-25T00:00:31.000Z",
  }), false);
  assert.equal(queryClient.getQueryData(controlPlaneQueryKeys.instanceBoard).data[0].stateRevision, 2);
});

test("equal revision heartbeats advance newer liveness and reject stale replays", () => {
  const queryClient = new QueryClient();
  queryClient.setQueryData(controlPlaneQueryKeys.instanceBoard, { data: [{
    ...boardInstance("inst_target", 2, "running"),
    connectionStatus: "offline",
    updatedAt: "2026-07-25T00:00:10.000Z",
    lastHeartbeatAt: "2026-07-25T00:00:10.000Z",
  }] });

  assert.equal(applyInstanceLifecycleHeartbeat(queryClient, {
    instanceId: "inst_target",
    revision: 2,
    updatedAt: "2026-07-25T00:00:20.000Z",
    lastHeartbeatAt: "2026-07-25T00:00:20.000Z",
  }), true);
  assert.equal(queryClient.getQueryData(controlPlaneQueryKeys.instanceBoard).data[0].connectionStatus, "online");
  assert.equal(queryClient.getQueryData(controlPlaneQueryKeys.instanceBoard).data[0].lastHeartbeatAt, "2026-07-25T00:00:20.000Z");

  applyInstanceLifecycleHeartbeat(queryClient, {
    instanceId: "inst_target",
    revision: 1,
    updatedAt: "2026-07-25T00:00:30.000Z",
    lastHeartbeatAt: "2026-07-25T00:00:30.000Z",
  });
  assert.equal(queryClient.getQueryData(controlPlaneQueryKeys.instanceBoard).data[0].lastHeartbeatAt, "2026-07-25T00:00:20.000Z");

  applyInstanceLifecycleHeartbeat(queryClient, {
    instanceId: "inst_target",
    revision: 2,
    updatedAt: "2026-07-25T00:00:15.000Z",
    lastHeartbeatAt: "2026-07-25T00:00:15.000Z",
  });
  assert.equal(queryClient.getQueryData(controlPlaneQueryKeys.instanceBoard).data[0].lastHeartbeatAt, "2026-07-25T00:00:20.000Z");
});

test("heartbeats preserve a paused node projection", () => {
  const queryClient = new QueryClient();
  const pausedNode = { id: "node_paused", connectionEnabled: false };
  queryClient.setQueryData(controlPlaneQueryKeys.nodes, [pausedNode]);
  queryClient.setQueryData(controlPlaneQueryKeys.instanceBoard, { data: [{
    ...boardInstance("inst_target", 1, "running"),
    nodeId: pausedNode.id,
    node: pausedNode,
    connectionStatus: "offline",
    updatedAt: "2026-07-25T00:00:01.000Z",
  }] });
  queryClient.setQueryData(controlPlaneQueryKeys.instanceDirectory, [{
    id: "inst_target",
    nodeId: pausedNode.id,
    status: "running",
    connectionStatus: "offline",
    observedAt: "2026-07-25T00:00:01.000Z",
  }]);

  applyInstanceLifecycleHeartbeat(queryClient, {
    instanceId: "inst_target",
    revision: 2,
    updatedAt: "2026-07-25T00:00:30.000Z",
    lastHeartbeatAt: "2026-07-25T00:00:30.000Z",
  });
  assert.equal(queryClient.getQueryData(controlPlaneQueryKeys.instanceBoard).data[0].connectionStatus, "offline");
  assert.equal(queryClient.getQueryData(controlPlaneQueryKeys.instanceDirectory)[0].connectionStatus, "offline");
});

test("heartbeats preserve an unreachable endpoint", () => {
  const queryClient = new QueryClient();
  queryClient.setQueryData(controlPlaneQueryKeys.instanceBoard, { data: [{
    ...boardInstance("inst_target", 1, "running"),
    connectionStatus: "endpoint-unreachable",
    updatedAt: "2026-07-25T00:00:01.000Z",
  }] });
  queryClient.setQueryData(controlPlaneQueryKeys.instanceDirectory, [{
    id: "inst_target",
    status: "running",
    connectionStatus: "endpoint-unreachable",
    observedAt: "2026-07-25T00:00:01.000Z",
  }]);

  applyInstanceLifecycleHeartbeat(queryClient, {
    instanceId: "inst_target",
    revision: 2,
    updatedAt: "2026-07-25T00:00:30.000Z",
    lastHeartbeatAt: "2026-07-25T00:00:30.000Z",
  });
  assert.equal(queryClient.getQueryData(controlPlaneQueryKeys.instanceBoard).data[0].connectionStatus, "endpoint-unreachable");
  assert.equal(queryClient.getQueryData(controlPlaneQueryKeys.instanceDirectory)[0].connectionStatus, "endpoint-unreachable");
});

test("instance lifecycle snapshots patch both global and scoped board caches", () => {
  const queryClient = new QueryClient();
  queryClient.setQueryData(controlPlaneQueryKeys.instanceBoard, { data: [boardInstance("inst_target", 1)] });
  queryClient.setQueryData(controlPlaneQueryKeys.scopedInstanceBoard("inst_target"), { data: [boardInstance("inst_target", 1)] });

  assert.equal(applyInstanceLifecycle(queryClient, lifecycle(2, "starting")), true);
  assert.equal(queryClient.getQueryData(controlPlaneQueryKeys.instanceBoard).data[0].status, "starting");
  assert.equal(queryClient.getQueryData(controlPlaneQueryKeys.scopedInstanceBoard("inst_target")).data[0].status, "starting");
});

test("instance app inventory snapshots patch launchable apps and reject stale revisions", () => {
  const queryClient = new QueryClient();
  const codex = { id: "codex", name: "Codex", kind: "tty", source: "builtin", availability: "available", capabilities: {} };
  const target = {
    ...boardInstance("inst_target", 3),
    appInventory: { observedAt: "2026-11-19T00:00:00.000Z", items: [codex], issues: [] },
  };
  queryClient.setQueryData(controlPlaneQueryKeys.instanceBoard, { data: [target], meta: { nodeErrors: [] } });

  assert.equal(applyInstanceAppInventory(queryClient, {
    instanceId: "inst_target",
    revision: 4,
    appInventory: {
      observedAt: "2026-11-19T00:00:10.000Z",
      items: [
        codex,
        { id: "opencode", name: "OpenCode", kind: "tty", source: "builtin", availability: "available", capabilities: {} },
      ],
      issues: [],
    },
  }), true);
  const updated = queryClient.getQueryData(controlPlaneQueryKeys.instanceBoard).data[0];
  assert.equal(updated.stateRevision, 4);
  assert.equal(updated.appInventory.items[1].id, "opencode");

  assert.equal(applyInstanceAppInventory(queryClient, {
    instanceId: "inst_target",
    revision: 3,
    appInventory: { ...target.appInventory, observedAt: "2026-11-19T00:00:15.000Z" },
  }), true);
  assert.equal(queryClient.getQueryData(controlPlaneQueryKeys.instanceBoard).data[0].appInventory.items[1].id, "opencode");

  const merged = mergeInstanceBoardPayload(
    queryClient.getQueryData(controlPlaneQueryKeys.instanceBoard),
    { data: [target], meta: { nodeErrors: [] } },
  );
  assert.equal(merged.data[0].appInventory.items[1].id, "opencode");
});

test("instance lifecycle snapshots at the inventory revision still patch lifecycle fields", () => {
  const queryClient = new QueryClient();
  const codex = { id: "codex", name: "Codex", kind: "tty", source: "builtin", availability: "available", capabilities: {} };
  const target = {
    ...boardInstance("inst_target", 3, "running"),
    appInventory: { observedAt: "2026-11-19T00:00:00.000Z", items: [codex], issues: [] },
  };
  queryClient.setQueryData(controlPlaneQueryKeys.instanceBoard, { data: [target], meta: { nodeErrors: [] } });

  const inventory = {
    observedAt: "2026-11-19T00:00:10.000Z",
    items: [
      codex,
      { id: "opencode", name: "OpenCode", kind: "tty", source: "builtin", availability: "available", capabilities: {} },
    ],
    issues: [],
  };
  assert.equal(applyInstanceAppInventory(queryClient, {
    instanceId: "inst_target",
    revision: 4,
    appInventory: inventory,
  }), true);
  assert.equal(applyInstanceLifecycle(queryClient, lifecycle(4, "registering")), true);

  const updated = queryClient.getQueryData(controlPlaneQueryKeys.instanceBoard).data[0];
  assert.equal(updated.stateRevision, 4);
  assert.equal(updated.status, "registering");
  assert.equal(updated.connectionStatus, "online");
  assert.deepEqual(updated.appInventory, inventory);
});

test("node fleet events update diagnostics without replacing board rows", () => {
  const queryClient = new QueryClient();
  const target = boardInstance("inst_target", 4, "running");
  const previousError = {
    nodeId: "node_a",
    route: "/instances",
    method: "GET",
    code: "NODE_AGENT_FLEET_TIMEOUT",
    message: "old timeout",
  };
  queryClient.setQueryData(controlPlaneQueryKeys.instanceBoard, {
    data: [target],
    meta: {
      nodeStates: [{ nodeId: "node_a", resource: "instances", phase: "error", revision: 2, error: previousError }],
      nodeErrors: [previousError],
    },
  });

  assert.equal(applyNodeFleetState(queryClient, {
    nodeId: "node_a",
    resource: "instances",
    phase: "ready",
    revision: 3,
    updatedAt: "2026-07-25T00:00:03.000Z",
  }), true);
  const updated = queryClient.getQueryData(controlPlaneQueryKeys.instanceBoard);
  assert.equal(updated.data[0], target, "fleet progress must not replace authoritative lifecycle rows");
  assert.equal(updated.meta.nodeStates[0].phase, "ready");
  assert.equal(updated.meta.nodeStates[0].revision, 3);
  assert.deepEqual(updated.meta.nodeErrors, []);

  assert.equal(applyNodeFleetState(queryClient, {
    nodeId: "node_a",
    resource: "instances",
    phase: "loading",
    revision: 1,
  }), false);
  assert.equal(queryClient.getQueryData(controlPlaneQueryKeys.instanceBoard), updated);
});

test("node state events patch only the target node without refetching the directory", () => {
  const queryClient = new QueryClient();
  const target = {
    id: "node_target",
    name: "Target",
    status: "offline",
    health: "failed",
    connectionPhase: "reconnecting",
    capabilities: {},
    labels: {},
  };
  const untouched = { ...target, id: "node_other", name: "Other" };
  queryClient.setQueryData(controlPlaneQueryKeys.nodes, [target, untouched]);

  assert.equal(applyNodeStateProjection(queryClient, {
    nodeId: "node_target",
    status: "online",
    health: "ok",
    lastSeenAt: "2026-08-25T06:00:00.000Z",
    connectionPhase: "healthy",
    connectionDiagnostics: { consecutiveReconnects: 0, pingRttMs: 12 },
    proxyState: null,
  }), true);

  const updated = queryClient.getQueryData(controlPlaneQueryKeys.nodes);
  assert.equal(updated[0].status, "online");
  assert.equal(updated[0].connectionPhase, "healthy");
  assert.equal(updated[0].connectionDiagnostics.pingRttMs, 12);
  assert.equal(updated[0].proxyState, undefined);
  assert.equal(updated[1], untouched);
});

test("connecting recovery replaces only the requested board item", () => {
  const queryClient = new QueryClient();
  const target = boardInstance("inst_target", 1, "registering");
  const untouched = boardInstance("inst_other", 4, "running");
  queryClient.setQueryData(controlPlaneQueryKeys.instanceBoard, { data: [target, untouched], meta: { nodeErrors: [] } });

  assert.equal(applyInstanceBoardTargetSnapshot(
    queryClient,
    "",
    target.id,
    boardInstance(target.id, 2, "running"),
  ), true);
  const updated = queryClient.getQueryData(controlPlaneQueryKeys.instanceBoard);
  assert.equal(updated.data[0].status, "running");
  assert.equal(updated.data[1], untouched);
  assert.deepEqual(updated.meta, { nodeErrors: [] });
});

test("instance lifecycle snapshots patch the lightweight instance directory", () => {
  const queryClient = new QueryClient();
  queryClient.setQueryData(controlPlaneQueryKeys.instanceDirectory, [{
    id: "inst_target",
    name: "Target",
    nodeId: "node_a",
    status: "created",
    health: "unknown",
    connectionStatus: "unknown",
    ready: false,
    observedAt: "2026-07-25T00:00:00.000Z",
    workspace: { status: "unknown" },
  }]);

  assert.equal(applyInstanceLifecycle(queryClient, lifecycle(2, "starting")), true);
  const updated = queryClient.getQueryData(controlPlaneQueryKeys.instanceDirectory)[0];
  assert.equal(updated.status, "starting");
  assert.equal(updated.workspace.status, "pending");
});

test("instance lifecycle snapshots propagate process incarnation and preserve it when omitted", () => {
  const queryClient = new QueryClient();
  queryClient.setQueryData(controlPlaneQueryKeys.instanceBoard, {
    data: [boardInstance("inst_target", 1, "running")],
    meta: { nodeErrors: [] },
  });
  queryClient.setQueryData(controlPlaneQueryKeys.instanceDirectory, [{
    id: "inst_target",
    name: "Target",
    nodeId: "node_a",
    status: "running",
    health: "unknown",
    connectionStatus: "online",
    ready: true,
    observedAt: "2026-07-25T00:00:00.000Z",
    workspace: { status: "ready" },
  }]);

  assert.equal(applyInstanceLifecycle(queryClient, {
    ...lifecycle(2, "running"),
    processIncarnationId: "incarnation-1",
  }), true);
  assert.equal(queryClient.getQueryData(controlPlaneQueryKeys.instanceBoard).data[0].processIncarnationId, "incarnation-1");
  assert.equal(queryClient.getQueryData(controlPlaneQueryKeys.instanceDirectory)[0].processIncarnationId, "incarnation-1");

  assert.equal(applyInstanceLifecycle(queryClient, lifecycle(3, "running")), true);
  assert.equal(queryClient.getQueryData(controlPlaneQueryKeys.instanceBoard).data[0].processIncarnationId, "incarnation-1");
  assert.equal(queryClient.getQueryData(controlPlaneQueryKeys.instanceDirectory)[0].processIncarnationId, "incarnation-1");

  const merged = mergeInstanceBoardPayload(
    queryClient.getQueryData(controlPlaneQueryKeys.instanceBoard),
    { data: [{ ...boardInstance("inst_target", 3, "running"), updatedAt: "2026-07-25T00:00:09.000Z" }], meta: { nodeErrors: [] } },
  );
  assert.equal(merged.data[0].processIncarnationId, "incarnation-1");

  assert.equal(applyInstanceLifecycle(queryClient, {
    ...lifecycle(4, "running"),
    processIncarnationId: "incarnation-2",
  }), true);
  assert.equal(queryClient.getQueryData(controlPlaneQueryKeys.instanceBoard).data[0].processIncarnationId, "incarnation-2");
  assert.equal(queryClient.getQueryData(controlPlaneQueryKeys.instanceDirectory)[0].processIncarnationId, "incarnation-2");
});

test("instance lifecycle snapshots converge runtime upgrade phases in the authoritative board cache", () => {
  const queryClient = new QueryClient();
  const target = {
    ...boardInstance("inst_target", 1, "running"),
    runtimeVersion: runtimeVersion("installing"),
  };
  queryClient.setQueryData(controlPlaneQueryKeys.instanceBoard, { data: [target], meta: { nodeErrors: [] } });

  assert.equal(applyInstanceLifecycle(queryClient, {
    ...lifecycle(2, "running"),
    runtimeVersion: runtimeVersion("restarting"),
  }), true);
  assert.equal(queryClient.getQueryData(controlPlaneQueryKeys.instanceBoard).data[0].runtimeVersion.phase, "restarting");

  assert.equal(applyInstanceLifecycle(queryClient, {
    ...lifecycle(3, "running"),
    runtimeVersion: runtimeVersion("matched"),
  }), true);
  assert.equal(queryClient.getQueryData(controlPlaneQueryKeys.instanceBoard).data[0].runtimeVersion.phase, "matched");

  assert.equal(applyInstanceLifecycle(queryClient, {
    ...lifecycle(4, "running"),
    runtimeVersion: undefined,
  }), true);
  assert.equal(queryClient.getQueryData(controlPlaneQueryKeys.instanceBoard).data[0].runtimeVersion, undefined);
});

test("an in-flight stale board response cannot overwrite a newer lifecycle revision", async () => {
  const queryClient = new QueryClient();
  let resolveBoard;
  const boardResponse = new Promise((resolve) => {
    resolveBoard = resolve;
  });
  const target = boardInstance("inst_target", 1, "running");
  target.project = { id: "project_old", name: "Old project" };
  target.node = { id: "node_old", name: "Old node" };
  target.runtime = { id: "runtime_old", name: "Old runtime", type: "docker" };
  target.heartbeatAgeMs = 900;
  target.triggers = { configs: [], recentRuns: [{ id: "trigger_old" }], updatedAt: "2026-07-25T00:00:00.000Z" };
  const untouched = boardInstance("inst_other", 4, "running");

  const fetch = queryClient.fetchQuery({
    queryKey: controlPlaneQueryKeys.instanceBoard,
    queryFn: () => boardResponse,
    structuralSharing: mergeInstanceBoardQueryData,
  });
  queryClient.setQueryData(controlPlaneQueryKeys.instanceBoard, {
    data: [target, untouched],
    meta: { nodeErrors: [] },
  });
  assert.equal(applyInstanceLifecycle(queryClient, lifecycle(2, "stopped")), true);

  const added = boardInstance("inst_added", 1, "created");
  const incomingTarget = {
    ...target,
    project: { id: "project_new", name: "New project" },
    node: { id: "node_new", name: "New node" },
    runtime: { id: "runtime_new", name: "New runtime", type: "docker" },
    heartbeatAgeMs: 10,
    triggers: { configs: [], recentRuns: [{ id: "trigger_new" }], updatedAt: "2026-07-25T00:00:02.000Z" },
    access: { ...target.access, strategy: "direct-port", web: "http://new.example" },
  };
  resolveBoard({
    data: [incomingTarget, untouched, added],
    meta: { nodeErrors: [{ nodeId: "node_slow", code: "TIMEOUT", message: "timeout", route: "/instances", method: "GET" }] },
  });
  await fetch;

  const updated = queryClient.getQueryData(controlPlaneQueryKeys.instanceBoard);
  assert.equal(updated.data[0].stateRevision, 2);
  assert.equal(updated.data[0].status, "stopped");
  assert.equal(updated.data[0].project.name, "New project");
  assert.equal(updated.data[0].node.name, "New node");
  assert.equal(updated.data[0].runtime.name, "New runtime");
  assert.equal(updated.data[0].heartbeatAgeMs, 10);
  assert.equal(updated.data[0].triggers.recentRuns[0].id, "trigger_new");
  assert.equal(updated.data[0].access.strategy, "direct-port");
  assert.equal(updated.data[0].access.status, "endpoint-unreachable");
  assert.equal(updated.data[1], untouched, "unchanged instances should retain structural sharing");
  assert.equal(updated.data[2].id, "inst_added", "HTTP remains authoritative for board membership");
  assert.equal(updated.meta.nodeErrors[0].nodeId, "node_slow", "HTTP diagnostics should still refresh");
});

test("board HTTP merge accepts newer revisions and authoritative removals", () => {
  const previous = {
    data: [boardInstance("inst_target", 2, "stopped"), boardInstance("inst_removed", 3, "running")],
    meta: { nodeErrors: [] },
  };
  const incoming = {
    data: [boardInstance("inst_target", 3, "running")],
    meta: { nodeErrors: [] },
  };

  const merged = mergeInstanceBoardPayload(previous, incoming);
  assert.equal(merged.data.length, 1);
  assert.equal(merged.data[0].stateRevision, 3);
  assert.equal(merged.data[0].status, "running");
});

test("a newer lifecycle projection cannot restore availability on a paused node", () => {
  const pausedNode = { id: "node_paused", connectionEnabled: false };
  const previous = {
    ...boardInstance("inst_target", 2, "running"),
    connectionStatus: "online",
    ready: true,
    access: { strategy: "control-plane-proxy", status: "reachable" },
    node: pausedNode,
  };
  const incoming = {
    ...boardInstance("inst_target", 1, "running"),
    connectionStatus: "offline",
    node: pausedNode,
  };

  const merged = mergeInstanceBoardPayload({ data: [previous] }, { data: [incoming] });

  assert.equal(merged.data[0].stateRevision, 2);
  assert.equal(merged.data[0].status, "running");
  assert.equal(merged.data[0].connectionStatus, "offline");
  assert.equal(merged.data[0].ready, false);
  assert.equal(merged.data[0].access.status, "endpoint-unreachable");
});

test("a board heartbeat cannot overwrite an authoritative trigger projection", () => {
  markInstanceTriggerProjectionAuthoritative("inst_target");
  const previous = {
    ...boardInstance("inst_target", 2, "running"),
    lastHeartbeatAt: "2026-08-27T13:18:40.000Z",
    triggers: {
      configs: [{ configHash: "trg_new", deployments: [{ configHash: "trg_new" }] }],
      recentRuns: [],
      updatedAt: "2026-08-27T13:18:47.000Z",
    },
  };
  const stale = {
    ...previous,
    lastHeartbeatAt: "2026-08-27T13:18:45.000Z",
    triggers: { configs: [], recentRuns: [] },
  };

  const merged = mergeInstanceBoardPayload({ data: [previous] }, { data: [stale] });
  assert.equal(merged.data[0].triggers.configs[0].configHash, "trg_new");
});

test("trigger projections remain independent from later board heartbeats", () => {
  markInstanceTriggerProjectionAuthoritative("inst_target");
  const previous = {
    ...boardInstance("inst_target", 2, "running"),
    lastHeartbeatAt: "2026-08-27T13:18:40.000Z",
    triggers: {
      configs: [{ configHash: "trg_old", deployments: [{ configHash: "trg_old" }] }],
      recentRuns: [],
      updatedAt: "2026-08-27T13:18:47.000Z",
    },
  };
  const authoritative = {
    ...previous,
    lastHeartbeatAt: "2026-08-27T13:18:50.000Z",
    triggers: { configs: [{ configHash: "trg_new", deployments: [] }], recentRuns: [] },
  };

  const merged = mergeInstanceBoardPayload({ data: [previous] }, { data: [authoritative] });
  assert.equal(merged.data[0].triggers.configs[0].configHash, "trg_old");
});

test("board structural sharing accepts the item array produced by query select", () => {
  const previous = [boardInstance("inst_target", 2, "stopped")];
  const incoming = [boardInstance("inst_target", 1, "running"), boardInstance("inst_added", 1, "created")];

  const merged = mergeInstanceBoardQueryData(previous, incoming);

  assert.ok(Array.isArray(merged));
  assert.equal(merged.length, 2);
  assert.equal(merged[0].stateRevision, 2);
  assert.equal(merged[0].status, "stopped");
  assert.equal(merged[1].id, "inst_added");
});

test("board structural sharing advances an authoritative trigger projection", () => {
  markInstanceTriggerProjectionAuthoritative("inst_target");
  const previous = [{
    ...boardInstance("inst_target", 2, "running"),
    triggers: { configs: [], recentRuns: [], updatedAt: "2026-09-14T16:15:50.158Z" },
  }];
  const incoming = [{
    ...boardInstance("inst_target", 2, "running"),
    triggers: {
      configs: [{ configHash: "trg_target", config: {}, deployments: [{ deploymentId: "dep_target" }], runtime: [] }],
      recentRuns: [],
      updatedAt: "2026-09-14T16:15:53.025Z",
    },
  }];

  const merged = mergeInstanceBoardQueryData(previous, incoming);

  assert.equal(merged[0].triggers.configs[0].deployments[0].deploymentId, "dep_target");
});

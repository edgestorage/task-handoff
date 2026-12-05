const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const { setImmediate: waitForEvents } = require("node:timers/promises");
const { test } = require("node:test");
const { registerWorkspaceRequire } = require("./workspace-require.js");

registerWorkspaceRequire();

const { ControlPlaneEventBus } = require("../packages/control-plane/src/control-plane/events/bus.ts");
const { ControlPlaneUpdateCenter } = require("../packages/control-plane/src/control-plane/updates/center.ts");
const { ControlPlaneNodeAgentTunnelTransport } = require("../packages/control-plane/src/control-plane/nodes/tunnel.ts");
const { UpdateCenterDeltaSchema, UpdateCenterPageSchema, UpdateCenterSummarySchema, updateCenterAppKey, updateCenterNodeKey } = require("@task-handoff/protocol/update-center");

const owner = { type: "system", reason: "test" };
const checkedAt = "2026-12-04T05:00:00.000Z";

function node(id, builtin = false) {
  return { id, name: id, labels: builtin ? { "task-handoff.control-plane.builtin": "true" } : {}, status: "online" };
}

function release(nodeId, status = "available") {
  return { status, packageName: nodeId === "server" ? "@task-handoff/server" : "@task-handoff/node-agent",
    currentVersion: "0.0.67", availableVersion: "0.0.68", observedAt: checkedAt };
}

function user(nodeIds, instanceIds) {
  return { type: "user", userId: "reader", authorizationRevision: 1, permissionIds: ["nodes:read", "instances:read"],
    nodeScope: { kind: "selected", nodeIds }, instanceScope: instanceIds ? { kind: "selected", instanceIds } : undefined };
}

function setup(t, options = {}) {
  const events = new ControlPlaneEventBus();
  const nodes = options.nodes || [];
  const source = {
    listNodes: () => nodes,
    getSettings: () => ({ updateChannel: "stable" }),
    readNodeUpdateObservation: async (id) => release(id),
    observeNodeUpdateRelease: async (id) => release(id),
    listNodeUpdateJobs: async () => [],
    nodeUpdateObservationSupported: () => true,
    observedInstancesForUpdates: () => [],
    instanceAppManagement: async () => { throw new Error("No instance snapshot"); },
    ...options.source,
  };
  const center = new ControlPlaneUpdateCenter(source, events, { desktopBundle: options.desktopBundle });
  t.after(() => center.close());
  return { center, events, source };
}

test("update center authorized revisions, rows, and counts do not expose hidden fleet activity", async (t) => {
  const nodes = [node("server", true), node("other"), node("v0.0.67")];
  const { center, events } = setup(t, { nodes, source: { nodeUpdateObservationSupported: (id) => id !== "v0.0.67" } });
  const actor = user(["server"]);
  const before = UpdateCenterSummarySchema.parse(center.summary(actor));
  const observed = [];
  events.on((event) => { if (event.topic === "update-center") observed.push(event.payload); });
  center.refreshNode("other");
  await waitForEvents();
  assert.deepEqual(center.summary(actor), before);
  assert.deepEqual(UpdateCenterDeltaSchema.parse(center.delta(actor, before)).items, []);

  center.refreshNode("server");
  center.refreshNode("v0.0.67");
  await waitForEvents();
  const summary = center.summary(actor);
  assert.equal(summary.revision, before.revision + 1);
  assert.equal(summary.available, 0);
  assert.equal(summary.canCheck, false);
  assert.equal(center.summary(owner).available, 2);
  const page = UpdateCenterPageSchema.parse(center.page(actor, undefined, updateCenterNodeKey("other")));
  assert.deepEqual(page.items.map(({ name, kind, canUpdate }) => [name, kind, canUpdate]), [["server", "server", false]]);
  assert.equal(page.focused, undefined);
  assert.equal(center.page(owner, undefined, updateCenterNodeKey("v0.0.67")).focused.status, "unsupported");
  assert.equal(center.delta({ ...actor, authorizationRevision: 2, nodeScope: { kind: "selected", nodeIds: [] } }, summary).kind, "reset");
  assert.deepEqual(observed.map(({ revision }) => revision), [1, 1, 1]);

  nodes[0].status = "offline";
  center.refreshNode("server");
  await waitForEvents();
  const delta = center.delta(actor, summary);
  assert.equal(delta.items[0].status, "offline");
  assert.equal(delta.summary.available, 0);
});

function appSnapshot(streamId, sequence, version) {
  return { streamId, sequence, observedAt: checkedAt, activeJobs: [], recentJobs: [], capabilities: { platform: "linux", arch: "x64", installers: ["npm"], privilege: "user" }, apps: [{
    id: "app", name: "Managed app", kind: "tty", managementSource: "recipe", state: "installed", version: "1.0.0", canUpdate: true, canInstall: false, canUninstall: true,
    updateCheck: { status: "update-available", checkedAt, installedVersion: "1.0.0", latestVersion: version },
  }] };
}

test("desktop deduplication requires confirmed package ownership and survives disconnection", async (t) => {
  const embedded = node("embedded", true);
  const standalone = node("standalone");
  const server = node("server", true);
  const { center } = setup(t, { desktopBundle: true, nodes: [embedded, standalone, server], source: {
    readNodeUpdateObservation: async (id) => id === embedded.id ? { ...release(id, "unsupported"), installation: "desktop" } : release(id),
  } });
  for (const target of [embedded, standalone, server]) center.refreshNode(target.id);
  await waitForEvents();
  assert.deepEqual(center.page(owner).items.map(({ nodeId, kind }) => [nodeId, kind]).sort(), [["server", "server"], ["standalone", "node"]]);
  embedded.status = "offline";
  center.refreshNode(embedded.id);
  await waitForEvents();
  assert.equal(center.page(owner).items.some(({ nodeId }) => nodeId === embedded.id), false);
});

test("update notifications deliver only authorized target keys and stop on revocation", async (t) => {
  const nodes = [node("visible"), node("hidden")];
  const { center, events } = setup(t, { nodes });
  const socket = new EventEmitter();
  const delivered = [];
  const closed = [];
  Object.assign(socket, { OPEN: 1, readyState: 1, send: (value) => delivered.push(JSON.parse(value)), close: (code) => closed.push(code) });
  events.connect(socket, { authorization: {
    userId: "reader", authorizationRevision: 1, permissionIds: ["nodes:read", "instances:read"],
    allowedNodeIds: new Set(["visible"]), allowedInstanceIds: new Set(["app_visible"]),
  } });
  const appVisible = { id: "app_visible", nodeId: "hidden", name: "Visible app" };
  const appHidden = { id: "app_hidden", nodeId: "visible", name: "Hidden app" };
  center.observeInstance(appVisible, true);
  center.observeInstance(appHidden, true);
  center.acceptAppSnapshot(appVisible, appSnapshot("app_stream", 1, "2.0"));
  center.acceptAppSnapshot(appHidden, appSnapshot("hidden_stream", 1, "2.0"));
  center.refreshNode("visible");
  center.refreshNode("hidden");
  await waitForEvents();
  const notices = delivered.filter(({ topic }) => topic === "update-center").map(({ payload }) => payload);
  assert.deepEqual(notices.map(({ targetId }) => targetId).sort(), [updateCenterAppKey(appVisible.id, "app"), updateCenterNodeKey("visible")].sort());
  assert.ok(notices.every((payload) => Object.keys(payload).sort().join(",") === "revision,streamId,targetId"));
  events.invalidateUserAuthorization("reader", 2);
  center.acceptAppSnapshot(appVisible, appSnapshot("app_stream", 2, "3.0"));
  assert.deepEqual(closed, [4001]);
  assert.equal(delivered.filter(({ topic }) => topic === "update-center").length, 2);
});

test("instance app events recover from authoritative snapshots and ignore previous stream data", async (t) => {
  const first = { id: "instance_first", nodeId: "node", name: "First" };
  const second = { id: "instance_second", nodeId: "node", name: "Second" };
  let current = appSnapshot("stream_initial", 1, "2.0.0");
  const requests = [];
  const { center, events } = setup(t, { source: { instanceAppManagement: async (id) => { requests.push(id); return current; } } });
  const tunnel = new ControlPlaneNodeAgentTunnelTransport(events, { validateInstanceScope: () => true });
  const key = updateCenterAppKey(first.id, "app");
  const forward = (snapshot) => tunnel.handleMessage(first.nodeId, { type: "node-agent.event.forwarded", instanceId: first.id,
    event: { type: "app.management", topic: "apps", payload: { type: "app-management", observedAt: checkedAt, streamId: snapshot.streamId, sequence: snapshot.sequence, snapshot } } });

  center.observeInstance(first, true);
  center.observeInstance(second, true);
  await waitForEvents();
  const actor = user([], [first.id]);
  assert.equal(center.summary(owner).available, 2);
  assert.equal(center.page(actor).items.length, 1);
  assert.equal(center.page(actor, undefined, key).focused.availableVersion, "2.0.0");

  center.observeInstance(first, false);
  assert.equal(center.page(actor).items[0].status, "offline");
  current = appSnapshot("stream_new", 1, "3.0.0");
  center.observeInstance(first, true);
  await waitForEvents();
  forward(appSnapshot("stream_new", 2, "3.1.0"));
  await waitForEvents();
  assert.equal(center.page(actor).items[0].availableVersion, "3.1.0");
  current = appSnapshot("stream_new", 2, "3.1.0");
  forward(appSnapshot("stream_initial", 200, "9.0.0"));
  await waitForEvents();
  assert.equal(center.page(actor).items[0].availableVersion, "3.1.0");
  assert.deepEqual(requests, [first.id, second.id, first.id, first.id]);
});

test("concurrent checks share a bounded queue and continue after a failed probe", async (t) => {
  const nodes = Array.from({ length: 7 }, (_, index) => node(`node_${index}`));
  let active = 0;
  let peak = 0;
  const probes = [];
  const { center } = setup(t, { nodes, source: { async observeNodeUpdateRelease(id) {
    probes.push(id);
    peak = Math.max(peak, ++active);
    await waitForEvents();
    active--;
    if (id === "node_0") throw new Error("upstream unavailable");
    return release(id);
  } } });
  for (const { id } of nodes) center.refreshNode(id);
  await waitForEvents();
  await Promise.all([center.checkAll(owner), center.checkAll(owner)]);
  assert.equal(peak, 4);
  assert.deepEqual(probes, nodes.map(({ id }) => id));
});

test("node update projection follows the committed job and independent instance convergence", async (t) => {
  const target = node("node");
  const instance = { id: "instance_one", nodeId: target.id, name: "Instance", status: "running", runtimeVersion: { desiredVersion: "0.0.68", phase: "installing" } };
  const job = { id: "update_one", status: "queued", toVersion: "0.0.68", impact: { runningInstanceIds: [instance.id], stoppedInstanceIds: [] } };
  const { center, events } = setup(t, { nodes: [target], source: {
    listNodeUpdateJobs: async () => [job], observedInstancesForUpdates: () => [instance],
  } });
  const key = updateCenterNodeKey(target.id);
  const tunnel = new ControlPlaneNodeAgentTunnelTransport(events);
  const commit = () => tunnel.handleMessage(target.id, { type: "node-agent.event.forwarded",
    event: { type: "node-agent.update.committed", payload: { jobId: job.id } } });
  center.refreshNode(target.id);
  await waitForEvents();
  assert.equal(center.summary(owner).firstActive.task.phase, "queued");
  job.status = "restarting-node";
  commit();
  await waitForEvents();
  assert.equal(center.summary(owner).firstActive.task.phase, "restarting-node");
  target.status = "offline";
  center.refreshNode(target.id);
  await waitForEvents();
  assert.equal(center.page(owner, undefined, key).focused.task.phase, "restarting-node");
  target.status = "online";
  job.status = "succeeded";
  job.completedAt = checkedAt;
  center.refreshNode(target.id);
  await waitForEvents();
  assert.equal(center.page(owner, undefined, key).focused.task.phase, "converging-instances");
  instance.runtimeVersion.phase = "matched";
  center.observeInstance(instance, true);
  assert.equal(center.summary(owner).active, 0);
  assert.equal(center.summary(owner).available, 0);
  assert.equal(center.page(owner, undefined, key).focused.task.state, "succeeded");
  job.status = "degraded";
  job.error = { code: "FAILED", message: "Hidden instance path", retryable: true };
  commit();
  await waitForEvents();
  assert.equal(center.page(owner, undefined, key).focused.task.state, "partial");
  assert.equal(center.page(owner, undefined, key).focused.task.message, undefined);
});

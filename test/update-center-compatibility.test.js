const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { setTimeout: delay } = require("node:timers/promises");
const { test } = require("node:test");

const baseline = process.env.UPDATE_CENTER_V0067_SOURCE;
const current = path.resolve(__dirname, "..");

async function connectPair(t, controlPlaneRoot, nodeAgentRoot) {
  const { createControlPlaneApp } = require(path.join(controlPlaneRoot, "packages/control-plane/src/server.ts"));
  const { createNodeAgentApp } = require(path.join(nodeAgentRoot, "packages/node-agent/src/app.ts"));
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "update-center-matrix-"));
  const restoreToken = process.env.TASK_HANDOFF_NODE_AGENT_TOKEN;
  process.env.TASK_HANDOFF_NODE_AGENT_TOKEN = "matrix-secret";
  let controlPlane;
  let nodeAgent;
  t.after(async () => {
    try { await controlPlane?.close(); }
    finally {
      await nodeAgent?.close();
      if (restoreToken === undefined) delete process.env.TASK_HANDOFF_NODE_AGENT_TOKEN;
      else process.env.TASK_HANDOFF_NODE_AGENT_TOKEN = restoreToken;
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  });
  const commands = [];
  nodeAgent = await createNodeAgentApp({
    dataDir: path.join(dataDir, "node"), nodeId: "node_matrix", logger: false, token: "matrix-secret",
    managedUpdateSupport: () => ({ supported: true }),
    updateCommandRunner: async (_command, args) => {
      commands.push(args);
      const stdout = args[0] === "root" ? path.join(dataDir, "node_modules") : args[0] === "prefix" ? dataDir
        : JSON.stringify(args.includes("dist.integrity") ? `sha512-${Buffer.from("fixture").toString("base64")}` : "99.0.0");
      return { stdout, stderr: "" };
    },
  });
  const requests = [];
  const openControlPlane = () => createControlPlaneApp({
    dataDir: path.join(dataDir, "control-plane"), staticDir: path.join(dataDir, "static"), logger: false, auth: { mode: "disabled" },
    service: { async fetchImpl(input, init) {
      const url = new URL(String(input));
      requests.push(url.pathname);
      const result = await nodeAgent.inject({ method: init?.method || "GET", url: `${url.pathname}${url.search}`,
        headers: Object.fromEntries(new Headers(init?.headers)), payload: init?.body });
      return new Response(result.payload, { status: result.statusCode, headers: result.headers });
    } },
  });
  controlPlane = await openControlPlane();
  const synced = await controlPlane.inject({ method: "POST", url: "/api/nodes/local/sync" });
  assert.equal(synced.statusCode, 200, synced.payload);
  return { controlPlane, commands, requests, dataDir, nodeId: synced.json().data.id, async restartControlPlane() {
    await controlPlane.close();
    controlPlane = await openControlPlane();
    return controlPlane;
  } };
}

async function checkLegacy(pair) {
  const response = await pair.controlPlane.inject({ method: "POST", url: `/api/nodes/${pair.nodeId}/updates/check`, payload: { channel: "stable" } });
  assert.equal(response.statusCode, 200, response.payload);
  assert.equal(response.json().data.availableVersion, "99.0.0");
  assert.ok(response.json().data.preflightToken);
  const jobs = await pair.controlPlane.inject({ method: "GET", url: `/api/nodes/${pair.nodeId}/updates/jobs` });
  assert.equal(jobs.statusCode, 200, jobs.payload);
  assert.deepEqual(jobs.json().data, []);
}

test("current control plane degrades only discovery for a v0.0.67 node agent", { skip: !baseline }, async (t) => {
  const pair = await connectPair(t, current, baseline);
  let page;
  for (let attempt = 0; attempt < 20; attempt++) {
    page = await pair.controlPlane.inject({ url: "/api/update-center/targets" });
    assert.equal(page.statusCode, 200, page.payload);
    if (page.json().data.items.length) break;
    await delay(10);
  }
  assert.equal(page.json().data.items[0]?.status, "unsupported", page.payload);
  assert.ok(!pair.requests.some((url) => url.endsWith("/updates/discover")));
  assert.deepEqual(pair.commands, []);
  await checkLegacy(pair);
});

test("v0.0.67 control plane reads current node agent and retains manual preflight", { skip: !baseline }, async (t) => {
  const pair = await connectPair(t, baseline, current);
  const summary = await pair.controlPlane.inject({ url: "/api/update-center" });
  assert.equal(summary.statusCode, 404);
  await checkLegacy(pair);
});

test("current updates discover on node connection and channel changes without preparing an install", async (t) => {
  const pair = await connectPair(t, current, current);
  const readChannel = async (channel) => {
    for (let attempt = 0; attempt < 30; attempt++) {
      const response = await pair.controlPlane.inject({ url: "/api/update-center/targets" });
      assert.equal(response.statusCode, 200, response.payload);
      const row = response.json().data.items.find((item) => item.nodeId === pair.nodeId);
      if (row?.channel === channel && row.status === "available") return row;
      await delay(10);
    }
    assert.fail(`No discovered ${channel} release`);
  };
  await readChannel("stable");
  const changed = await pair.controlPlane.inject({ method: "PATCH", url: "/api/control-plane/settings", payload: { updateChannel: "beta" } });
  assert.equal(changed.statusCode, 200, changed.payload);
  const beta = await readChannel("beta");
  assert.equal(beta.availableVersion, "99.0.0");
  assert.equal(beta.preflightToken, undefined);
  assert.ok(pair.commands.some((args) => args.includes("@task-handoff/node-agent@beta")));
  assert.ok(!pair.commands.some((args) => args.includes("dist.integrity")));
  const jobs = await pair.controlPlane.inject({ url: `/api/nodes/${pair.nodeId}/updates/jobs` });
  assert.deepEqual(jobs.json().data, []);
});

test("feature-off only removes the update view and leaves existing manual routes", async (t) => {
  const previous = process.env.TASK_HANDOFF_UPDATE_CENTER_ENABLED;
  process.env.TASK_HANDOFF_UPDATE_CENTER_ENABLED = "0";
  t.after(() => {
    if (previous === undefined) delete process.env.TASK_HANDOFF_UPDATE_CENTER_ENABLED;
    else process.env.TASK_HANDOFF_UPDATE_CENTER_ENABLED = previous;
  });
  const pair = await connectPair(t, current, current);
  const summary = await pair.controlPlane.inject({ url: "/api/update-center" });
  assert.equal(summary.statusCode, 404);
  assert.equal(summary.json().error.code, "UPDATE_CENTER_DISABLED");
  await checkLegacy(pair);
});

test("disabling the update center leaves the same active node job under the existing executor", async (t) => {
  const { NodeUpdateJobs } = require("../packages/node-agent/src/updates.ts");
  const { nodeAgentStorePaths } = require("../packages/node-agent/src/persistence/paths.ts");
  const pair = await connectPair(t, current, current);
  const manual = await pair.controlPlane.inject({ method: "POST", url: `/api/nodes/${pair.nodeId}/updates/check`, payload: { channel: "stable" } });
  assert.equal(manual.statusCode, 200);
  const jobs = new NodeUpdateJobs(nodeAgentStorePaths(path.join(pair.dataDir, "node")));
  const job = jobs.create(pair.nodeId, manual.json().data);
  jobs.patch(job.id, { status: "updating-node", rollout: { ...job.rollout, phase: "updating-node" } });
  const previous = process.env.TASK_HANDOFF_UPDATE_CENTER_ENABLED;
  process.env.TASK_HANDOFF_UPDATE_CENTER_ENABLED = "0";
  t.after(() => {
    if (previous === undefined) delete process.env.TASK_HANDOFF_UPDATE_CENTER_ENABLED;
    else process.env.TASK_HANDOFF_UPDATE_CENTER_ENABLED = previous;
  });
  const disabled = await pair.restartControlPlane();
  assert.equal((await disabled.inject({ url: "/api/update-center" })).json().error.code, "UPDATE_CENTER_DISABLED");
  const readJobs = async () => {
    const response = await disabled.inject({ url: `/api/nodes/${pair.nodeId}/updates/jobs` });
    assert.equal(response.statusCode, 200, response.payload);
    return response.json().data.map(({ id, status }) => ({ id, status }));
  };
  assert.deepEqual(await readJobs(), [{ id: job.id, status: "updating-node" }]);
  jobs.patch(job.id, { status: "succeeded", rollout: { ...job.rollout, phase: "succeeded" }, completedAt: new Date().toISOString() });
  assert.deepEqual(await readJobs(), [{ id: job.id, status: "succeeded" }]);
  assert.equal(pair.requests.filter((url) => url.endsWith("/updates/apply")).length, 0);
});

const assert = require("node:assert/strict");
const { once, EventEmitter } = require("node:events");
const { spawn } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");

const { NodeUpdateController } = require("../packages/node-agent/src/node-update-controller.ts");
const { nodeAgentStorePaths } = require("../packages/node-agent/src/persistence/paths.ts");
const { NodeUpdateJobs } = require("../packages/node-agent/src/updates.ts");

test("read-only update discovery shares pending release checks without preflights or jobs", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "node-update-discovery-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const jobs = new NodeUpdateJobs(nodeAgentStorePaths(root));
  jobs.init();
  const calls = [];
  const integrity = `sha512-${Buffer.from("test").toString("base64")}`;
  const controller = new NodeUpdateController({
    nodeId: "node_discovery",
    jobs,
    moduleDir: path.join(__dirname, "../packages/node-agent/src"),
    currentRuntimeVersion: () => "1.0.0",
    listInstances: () => [],
    runCommand: async (command, args) => {
      assert.equal(command, "npm");
      if (args[0] === "root" || args[0] === "prefix") return { stdout: root, stderr: "" };
      calls.push(args);
      return { stdout: JSON.stringify(args.includes("dist.integrity") ? integrity : "1.1.0"), stderr: "" };
    },
  });
  const [first, duplicate, beta] = await Promise.all([
    controller.discover({ channel: "stable" }),
    controller.discover({ channel: "stable" }),
    controller.discover({ channel: "beta" }),
  ]);
  assert.deepEqual(duplicate, first);
  assert.equal(first.packageName, "@task-handoff/node-agent");
  assert.equal(first.check.updateAvailable, true);
  assert.equal(first.check.preflightToken, undefined);
  assert.equal(first.check.artifactRef, undefined);
  assert.equal(beta.check.channel, "beta");
  assert.deepEqual(calls.map((args) => args.slice(1, 3)), [
    ["@task-handoff/node-agent@latest", "version"],
    ["@task-handoff/node-agent@beta", "version"],
  ]);
  assert.deepEqual(jobs.list(), []);

  const preflight = await controller.check({ channel: "stable" });
  assert.ok(preflight.preflightToken);
  assert.equal(preflight.artifactRef, `npm:@task-handoff/node-agent@1.1.0#${integrity}`);
  assert.deepEqual(calls.slice(2).map((args) => args.slice(1, 3)), [
    ["@task-handoff/node-agent@latest", "version"],
    ["@task-handoff/node-agent@1.1.0", "dist.integrity"],
  ]);
  assert.deepEqual(jobs.list(), []);
});

test("changed impact invalidates preflight and an active job prevents a second install", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "node-update-conflict-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const jobs = new NodeUpdateJobs(nodeAgentStorePaths(root));
  jobs.init();
  const instances = [];
  const controller = new NodeUpdateController({
    nodeId: "node_conflict", jobs, moduleDir: path.join(__dirname, "../packages/node-agent/src"),
    currentRuntimeVersion: () => "1.0.0", listInstances: () => instances,
    runCommand: async (command, args) => {
      assert.equal(command, "npm");
      const stdout = args[0] === "root" || args[0] === "prefix" ? root
        : JSON.stringify(args.includes("dist.integrity") ? `sha512-${Buffer.from("fixture").toString("base64")}` : "1.1.0");
      return { stdout, stderr: "" };
    },
  });
  const start = (check) => controller.apply({ channel: check.channel, targetVersion: check.availableVersion, preflightToken: check.preflightToken });
  const stale = await controller.check({ channel: "stable" });
  instances.push({ id: "instance_changed", status: "running", apps: { runningCount: 0 }, aiSessions: { runningCount: 0 } });
  await assert.rejects(start(stale), { code: "UPDATE_PREFLIGHT_STALE" });
  await assert.rejects(start(stale), { code: "UPDATE_PREFLIGHT_EXPIRED" });
  assert.deepEqual(jobs.list(), []);
  const current = await controller.check({ channel: "stable" });
  const active = jobs.create("node_conflict", current);
  await assert.rejects(start(current), { code: "SERVER_UPDATE_ALREADY_RUNNING" });
  assert.deepEqual(jobs.list().map(({ id }) => id), [active.id]);
});

test("node update launch failure persists a terminal failed job", async () => {
  const globalRoot = fs.mkdtempSync(path.join(os.tmpdir(), "node-update-launch-failure-"));
  const integrity = `sha512-${Buffer.from("node-update-launch-failure").toString("base64")}`;
  const paths = nodeAgentStorePaths(path.join(globalRoot, "node-agent"));
  const jobs = new NodeUpdateJobs(paths);
  jobs.init();
  const controller = new NodeUpdateController({
    nodeId: "node_update_failure",
    jobs,
    moduleDir: path.join(__dirname, "../packages/node-agent/src"),
    currentRuntimeVersion: () => "1.0.0",
    listInstances: () => [],
    resolveRuntimeArtifacts: async () => [],
    managedUpdateSupport: () => ({ supported: true }),
    runCommand: async (command, args) => {
      if (command === "systemd-run") throw new Error("systemd is unavailable");
      assert.equal(command, "npm");
      if (args[0] === "root") return { stdout: globalRoot, stderr: "" };
      if (args[0] === "prefix") return { stdout: globalRoot, stderr: "" };
      if (args.includes("dist.integrity")) return { stdout: JSON.stringify(integrity), stderr: "" };
      return { stdout: JSON.stringify("9.8.7"), stderr: "" };
    },
  });

  const check = await controller.check({ channel: "stable" });
  await assert.rejects(
    controller.apply({
      channel: "stable",
      targetVersion: check.availableVersion,
      preflightToken: check.preflightToken,
    }),
    (error) => error.code === "NODE_UPDATE_WORKER_LAUNCH_FAILED",
  );

  const reloadedJobs = new NodeUpdateJobs(paths);
  reloadedJobs.init();
  const [stored] = reloadedJobs.list();
  assert.equal(stored.status, "failed");
  assert.equal(stored.rollout.phase, "failed");
  assert.equal(stored.error.code, "NODE_UPDATE_FAILED");
  assert.equal(stored.error.retryable, true);
  assert.ok(stored.completedAt);
});

test("node update systemd handoff fails when the worker never claims the queued job", async () => {
  const globalRoot = fs.mkdtempSync(path.join(os.tmpdir(), "node-update-unclaimed-"));
  const integrity = `sha512-${Buffer.from("node-update-unclaimed").toString("base64")}`;
  const paths = nodeAgentStorePaths(path.join(globalRoot, "node-agent"));
  const jobs = new NodeUpdateJobs(paths);
  jobs.init();
  const controller = new NodeUpdateController({
    nodeId: "node_update_unclaimed",
    jobs,
    moduleDir: path.join(__dirname, "../packages/node-agent/src"),
    currentRuntimeVersion: () => "1.0.0",
    listInstances: () => [],
    resolveRuntimeArtifacts: async () => [],
    managedUpdateSupport: () => ({ supported: true }),
    workerClaimTimeoutMs: 10,
    workerClaimPollMs: 1,
    runCommand: async (command, args) => {
      if (command === "systemd-run") return { stdout: "", stderr: "" };
      assert.equal(command, "npm");
      if (args[0] === "root") return { stdout: globalRoot, stderr: "" };
      if (args[0] === "prefix") return { stdout: globalRoot, stderr: "" };
      if (args.includes("dist.integrity")) return { stdout: JSON.stringify(integrity), stderr: "" };
      return { stdout: JSON.stringify("9.8.7"), stderr: "" };
    },
  });

  const check = await controller.check({ channel: "stable" });
  await assert.rejects(
    controller.apply({
      channel: "stable",
      targetVersion: check.availableVersion,
      preflightToken: check.preflightToken,
    }),
    (error) => error.code === "NODE_UPDATE_WORKER_START_TIMEOUT",
  );

  const [stored] = jobs.list();
  assert.equal(stored.status, "failed");
  assert.equal(stored.rollout.phase, "failed");
  assert.equal(stored.error.code, "NODE_UPDATE_FAILED");
  assert.match(stored.error.message, /did not claim/);
  assert.equal(stored.error.retryable, true);
  assert.ok(stored.completedAt);
});

test("node agent startup fails an update job left queued by an unclaimed worker", () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "node-update-recover-queued-"));
  const jobs = new NodeUpdateJobs(nodeAgentStorePaths(dataDir));
  jobs.init();
  const timestamp = new Date().toISOString();
  jobs.records.put({
    id: "update_unclaimed_restart",
    nodeId: "node_update_restart",
    source: "npm",
    channel: "stable",
    fromVersion: "1.0.0",
    toVersion: "1.1.0",
    artifactRef: `npm:@task-handoff/server@1.1.0#sha512-${Buffer.from("restart").toString("base64")}`,
    runtimeArtifacts: [],
    impact: {
      runningInstanceCount: 0,
      stoppedInstanceCount: 0,
      activeInstanceCount: 0,
      restartInstanceCount: 0,
      runningInstanceIds: [],
      stoppedInstanceIds: [],
      activeInstanceIds: [],
    },
    status: "queued",
    rollout: {
      phase: "queued",
      desiredVersion: "1.1.0",
      expectedInstanceIds: [],
      expectedInstanceCount: 0,
      matchedInstanceCount: 0,
      pendingInstanceCount: 0,
      failedInstanceCount: 0,
      deferredInstanceCount: 0,
    },
    createdAt: timestamp,
    updatedAt: timestamp,
  });

  jobs.reconcileServerUpdates("1.0.0", { processStarted: true });

  const stored = jobs.records.get("update_unclaimed_restart");
  assert.equal(stored.status, "failed");
  assert.equal(stored.rollout.phase, "failed");
  assert.equal(stored.error.code, "NODE_UPDATE_FAILED");
  assert.match(stored.error.message, /restarted before the update worker claimed/);
  assert.equal(stored.error.retryable, true);
});

test("node update notifications observe externally committed jobs and recovered terminal state", { timeout: 5000 }, async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "node-update-observe-"));
  const paths = nodeAgentStorePaths(root);
  const jobs = new NodeUpdateJobs(paths);
  const observed = [];
  const changes = new EventEmitter();
  const closeWatch = jobs.watchCommits((change) => {
    assert.deepEqual(jobs.records.get(change.id), JSON.parse(JSON.stringify(change)));
    observed.push(change.status);
    changes.emit("commit", change);
  }, (error) => changes.emit("error", error));
  t.after(() => {
    closeWatch();
    fs.rmSync(root, { recursive: true, force: true });
  });

  const check = await new NodeUpdateController({
    nodeId: "node_observed",
    jobs,
    moduleDir: path.join(__dirname, "../packages/node-agent/src"),
    currentRuntimeVersion: () => "1.0.0",
    listInstances: () => [],
    runCommand: async (_command, args) => ({
      stdout: args[0] === "view" ? JSON.stringify("1.1.0") : root,
      stderr: "",
    }),
  }).discover({ channel: "stable" });
  const queued = jobs.create("node_observed", check.check);
  assert.deepEqual(observed, ["queued"]);

  for (const status of ["updating-node", "restarting-node"]) {
    const child = spawn(process.execPath, ["-e", `
      const fs = require('node:fs');
      const [file, status] = process.argv.slice(1);
      const job = JSON.parse(fs.readFileSync(file, 'utf8'));
      const next = { ...job, status, rollout: { ...job.rollout, phase: status }, updatedAt: new Date().toISOString() };
      fs.writeFileSync(file + '.tmp', JSON.stringify(next));
      fs.renameSync(file + '.tmp', file);
    `, jobs.records.filePath(queued.id), status]);
    const [[committed], [code]] = await Promise.all([once(changes, "commit"), once(child, "exit")]);
    assert.equal(code, 0);
    assert.equal(committed.id, queued.id);
    assert.equal(committed.nodeId, "node_observed");
    assert.equal(committed.status, status);
  }
  closeWatch();
  const restarted = new NodeUpdateJobs(paths);
  restarted.reconcileServerUpdates("1.1.0", { processStarted: true });
  assert.equal(restarted.records.get(queued.id).status, "succeeded");
  assert.deepEqual(observed, ["queued", "updating-node", "restarting-node"]);
});

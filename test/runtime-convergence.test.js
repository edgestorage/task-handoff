const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");

const { ControlledInstanceSchema } = require("../packages/protocol/src/control-plane.ts");
const { RuntimeConvergenceCoordinator } = require("../packages/node-agent/src/runtime-convergence.ts");
const { NodeUpdateJobs } = require("../packages/node-agent/src/updates.ts");
const { GIT_WORKSPACE_PROVISIONING_PENDING_CODE } = require("../packages/node-agent/src/runtimes/docker.ts");
const { nodeAgentStorePaths } = require("../packages/node-agent/src/persistence/paths.ts");

function instance(overrides = {}) {
  const timestamp = new Date().toISOString();
  return ControlledInstanceSchema.parse({
    id: "inst_runtime",
    name: "Runtime",
    source: { type: "local-folder", path: "/workspace" },
    sourceSnapshot: {},
    modelSelection: {},
    nodeId: "node_1",
    runtimeId: "runtime_1",
    status: "running",
    health: "ok",
    connectionStatus: "online",
    agentStatus: "online",
    targetStatus: "reachable",
    uiAccessStatus: "reachable",
    controlMode: "controlled",
    build: { component: "controlled-instance", packageVersion: "1.0.0" },
    ready: true,
    capabilities: {},
    config: {},
    workspace: { status: "ready" },
    target: { strategy: "direct-port", web: "http://127.0.0.1:8080", status: "reachable" },
    access: { strategy: "node-proxy", status: "reachable" },
    apps: { runningCount: 0, problemCount: 0 },
    aiSessions: { runningCount: 0, waitingCount: 0, sessions: [], updatedAt: timestamp },
    runtime: { kind: "docker", containerId: "container_1", labels: {} },
    createdAt: timestamp,
    updatedAt: timestamp,
    ...overrides,
  });
}

function memoryStore(initial) {
  const records = new Map([[initial.id, initial]]);
  return {
    records,
    get: (id) => records.get(id),
    put(value) {
      records.set(value.id, value);
      return value;
    },
  };
}

test("repeated cancelled/stopped reconciliation preserves one authoritative pending revision and timestamp", async () => {
  const store = memoryStore(instance({ status: "stopped", ready: false }));
  const put = store.put.bind(store);
  let writes = 0, clock = Date.now();
  store.put = (value) => { writes++; return put(value); };
  const coordinator = new RuntimeConvergenceCoordinator(store, () => "2.0.0", {
    install: async () => { throw new Error("stopped instances must not install"); },
    restart: async () => { throw new Error("stopped instances must not restart"); },
  }, { now: () => new Date(clock += 1000) });
  coordinator.cancel("inst_runtime");
  const first = await coordinator.schedule("inst_runtime");
  for (let n = 0; n < 20; n++) assert.equal(await coordinator.schedule("inst_runtime"), first);
  assert.equal(writes, 1);
  assert.equal(first.status, "stopped");
  assert.equal(first.runtimeVersion.phase, "pending");
  assert.equal(first.runtimeVersion.attempt, 0);
});

for (const boundary of ["before-drain", "before-restart"]) {
  test(`runtime permission loss ${boundary} pauses the rollout and releases any drain`, async () => {
    const store = memoryStore(instance());
    const calls = [];
    let allowed = true;
    let revoke = true;
    const coordinator = new RuntimeConvergenceCoordinator(store, () => "2.0.0", {
      canConverge: () => allowed,
      async isRuntimeRunning() {
        if (revoke && boundary === "before-drain") allowed = false;
        return true;
      },
      beginDrain() { calls.push("drain"); },
      endDrain() { calls.push("release"); },
      async install() {
        calls.push("install");
        if (revoke && boundary === "before-restart") allowed = false;
      },
      async restart(value) {
        calls.push("restart");
        store.put({ ...value, build: { ...value.build, packageVersion: "2.0.0" } });
      },
    }, { verificationTimeoutMs: 0 });
    const paused = await coordinator.schedule("inst_runtime");
    assert.deepEqual(calls, boundary === "before-drain" ? [] : ["drain", "install", "release"]);
    assert.equal(paused.runtimeVersion.phase, "pending");
    assert.equal(paused.runtimeVersion.desiredVersion, "2.0.0");
    assert.equal(paused.build.packageVersion, "1.0.0");
    calls.length = 0;
    allowed = true;
    revoke = false;
    assert.equal((await coordinator.schedule("inst_runtime")).runtimeVersion.phase, "matched");
    assert.deepEqual(calls, ["drain", "install", "restart", "release"]);
  });
}

for (const change of ["revoked", "stopped", "new-report", "new-desired"]) {
  test(`final installation inspection respects ${change} while a Kubernetes rollout is in flight`, async () => {
    const store = memoryStore(instance({ runtime: { kind: "kubernetes", labels: {} } }));
    let allowed = true;
    let desired = "2.0.0";
    let released = 0;
    const coordinator = new RuntimeConvergenceCoordinator(store, () => desired, {
      canConverge: () => allowed,
      beginDrain() { return true; },
      endDrain() { released++; },
      async install() {},
      async restart(value) { store.put({ ...value, build: { ...value.build, packageVersion: desired } }); },
      async isInstalled(value) {
        if (change === "revoked") allowed = false;
        if (change === "stopped") store.put({ ...value, status: "stopped", ready: false });
        if (change === "new-report") store.put({ ...value, build: { ...value.build, packageVersion: "1.9.0" } });
        if (change === "new-desired") desired = "3.0.0";
        return true;
      },
    }, { verificationTimeoutMs: 0 });
    const result = await coordinator.schedule("inst_runtime");
    assert.equal(released, 1);
    assert.equal(result.ready, false);
    assert.equal(result.runtimeVersion.phase, "pending");
    assert.equal(result.runtimeVersion.desiredVersion, desired);
    assert.equal(result.runtimeVersion.actualVersion, result.build.packageVersion);
  });
}

test("runtime reconciliation installs, restarts, and verifies one exact version", async () => {
  const store = memoryStore(instance());
  const calls = [];
  const coordinator = new RuntimeConvergenceCoordinator(store, () => "2.0.0", {
    async install(value, version) {
      calls.push(["install", value.runtime.containerId, version]);
    },
    async restart(value) {
      calls.push(["restart", value.runtime.containerId]);
      store.put(ControlledInstanceSchema.parse({
        ...store.get(value.id),
        build: { component: "controlled-instance", packageVersion: "2.0.0" },
      }));
    },
  }, { verificationTimeoutMs: 0 });

  const first = coordinator.schedule("inst_runtime");
  const second = coordinator.schedule("inst_runtime");
  assert.equal(first, second);
  const updated = await first;
  assert.deepEqual(calls, [["install", "container_1", "2.0.0"], ["restart", "container_1"]]);
  assert.equal(updated.runtime.containerId, "container_1");
  assert.equal(updated.runtimeVersion.phase, "matched");
  assert.equal(updated.runtimeVersion.actualVersion, "2.0.0");
  assert.equal(updated.ready, true);
});

test("runtime reconciliation never restores registered over a newer running heartbeat", async () => {
  const initial = instance({
    status: "registered",
    ready: false,
    runtimeVersion: {
      desiredVersion: "1.0.0",
      actualVersion: "1.0.0",
      phase: "matched",
      attempt: 0,
    },
  });
  const store = memoryStore(initial);
  let inspectStarted;
  let finishInspection;
  const inspectionStarted = new Promise((resolve) => { inspectStarted = resolve; });
  const inspectionGate = new Promise((resolve) => { finishInspection = resolve; });
  const coordinator = new RuntimeConvergenceCoordinator(store, () => "1.0.0", {
    async isInstalled() {
      inspectStarted();
      await inspectionGate;
      return true;
    },
    async install() { throw new Error("must not install"); },
    async restart() { throw new Error("must not restart"); },
  });

  const convergence = coordinator.schedule("inst_runtime");
  await inspectionStarted;
  store.put(ControlledInstanceSchema.parse({
    ...store.get("inst_runtime"),
    status: "running",
    ready: false,
    lastHeartbeatAt: "2026-07-28T00:00:01.000Z",
  }));
  finishInspection();

  const updated = await convergence;
  assert.equal(updated.status, "running");
  assert.equal(updated.runtimeVersion.phase, "matched");
  assert.equal(updated.ready, true);
});

test("stopped instances remain pending until a start is requested", async () => {
  const store = memoryStore(instance({ status: "stopped", ready: false }));
  let installs = 0;
  const coordinator = new RuntimeConvergenceCoordinator(store, () => "2.0.0", {
    async install() { installs += 1; },
    async restart() {},
  });

  const updated = await coordinator.schedule("inst_runtime");
  assert.equal(installs, 0);
  assert.equal(updated.runtimeVersion.phase, "pending");
  assert.equal(updated.ready, false);
});

test("runtime reconciliation remains pending until Docker image preparation completes", async () => {
  const timestamp = new Date().toISOString();
  const store = memoryStore(instance({
    status: "starting",
    ready: false,
    imageProvisioning: {
      phase: "pulling-image",
      requestedReference: "example/app:latest",
      generation: 1,
      startedAt: timestamp,
      updatedAt: timestamp,
    },
  }));
  let installs = 0;
  let restarts = 0;
  const coordinator = new RuntimeConvergenceCoordinator(store, () => "2.0.0", {
    async install() { installs += 1; },
    async restart() { restarts += 1; },
  });

  const updated = await coordinator.schedule("inst_runtime", { startRequested: true });
  assert.equal(updated.runtimeVersion.phase, "pending");
  assert.equal(installs, 0);
  assert.equal(restarts, 0);
});

test("a first start without a registered runtime installs immediately instead of waiting for drain", async () => {
  let clock = 0;
  const store = memoryStore(instance({
    status: "starting",
    health: "unknown",
    connectionStatus: "unknown",
    agentStatus: "unknown",
    targetStatus: "unknown",
    uiAccessStatus: "unknown",
    build: undefined,
    instanceVersion: undefined,
    ready: false,
  }));
  const calls = [];
  const coordinator = new RuntimeConvergenceCoordinator(store, () => "2.0.0", {
    async beginDrain() {
      calls.push("drain");
      return false;
    },
    async onForcedDrain() { calls.push("forced"); },
    async install() { calls.push("install"); },
    async restart(value) {
      calls.push("restart");
      store.put(ControlledInstanceSchema.parse({
        ...store.get(value.id),
        status: "running",
        build: { component: "controlled-instance", packageVersion: "2.0.0" },
      }));
    },
  }, {
    now: () => new Date(clock),
    delay: async (milliseconds) => { clock += milliseconds; },
    drainTimeoutMs: 5 * 60_000,
    verificationTimeoutMs: 0,
  });

  const updated = await coordinator.schedule("inst_runtime", { startRequested: true });
  assert.deepEqual(calls, ["install", "restart"]);
  assert.equal(clock, 0);
  assert.equal(updated.runtimeVersion.phase, "matched");
});

test("a stopped runtime skips the drain deadline and restarts immediately", async () => {
  let clock = 0;
  const store = memoryStore(instance({
    apps: { runningCount: 1, problemCount: 0 },
    aiSessions: { runningCount: 1, waitingCount: 0, sessions: [], updatedAt: new Date().toISOString() },
  }));
  const calls = [];
  const coordinator = new RuntimeConvergenceCoordinator(store, () => "2.0.0", {
    async isRuntimeRunning() { return false; },
    async beginDrain() { calls.push("drain"); return false; },
    async onDrainSkipped() { calls.push("skip"); },
    async onForcedDrain() { calls.push("forced"); },
    async install() { calls.push("install"); },
    async restart(value) {
      calls.push("restart");
      store.put(ControlledInstanceSchema.parse({
        ...store.get(value.id),
        status: "running",
        build: { component: "controlled-instance", packageVersion: "2.0.0" },
      }));
    },
  }, {
    now: () => new Date(clock),
    delay: async (milliseconds) => { clock += milliseconds; },
    drainTimeoutMs: 5 * 60_000,
    verificationTimeoutMs: 0,
  });

  const updated = await coordinator.schedule("inst_runtime", { startRequested: true });
  // A dead runtime cannot drain and must not hold the restart behind the drain
  // deadline, even when the last observation still counted active work.
  assert.deepEqual(calls, ["skip", "install", "restart"]);
  assert.equal(clock, 0);
  assert.equal(updated.runtimeVersion.phase, "matched");
});

test("an explicit stop cancels restart after an in-flight install", async () => {
  const store = memoryStore(instance());
  let finishInstall;
  let restarts = 0;
  let rollbacks = 0;
  const installGate = new Promise((resolve) => { finishInstall = resolve; });
  const coordinator = new RuntimeConvergenceCoordinator(store, () => "2.0.0", {
    async install() { await installGate; },
    async restart() { restarts += 1; },
    async rollback() { rollbacks += 1; },
  });

  const convergence = coordinator.schedule("inst_runtime");
  while (store.get("inst_runtime").runtimeVersion?.phase !== "installing") await new Promise((resolve) => setImmediate(resolve));
  coordinator.cancel("inst_runtime");
  store.put(ControlledInstanceSchema.parse({ ...store.get("inst_runtime"), status: "stopped", ready: false }));
  finishInstall();

  const updated = await convergence;
  assert.equal(restarts, 0);
  assert.equal(rollbacks, 0);
  assert.equal(updated.status, "stopped");
  assert.equal(updated.runtimeVersion.phase, "pending");
});

test("a passive trigger cannot clear stop intent but an explicit start can resume", async () => {
  const store = memoryStore(instance({ status: "stopped", ready: false }));
  let installs = 0;
  const coordinator = new RuntimeConvergenceCoordinator(store, () => "2.0.0", {
    async install() { installs += 1; },
    async restart(value) {
      store.put(ControlledInstanceSchema.parse({
        ...store.get(value.id),
        status: "running",
        build: { component: "controlled-instance", packageVersion: "2.0.0" },
      }));
    },
  }, { verificationTimeoutMs: 0 });

  coordinator.cancel("inst_runtime");
  const passive = await coordinator.schedule("inst_runtime");
  assert.equal(installs, 0);
  assert.equal(passive.runtimeVersion.phase, "pending");

  const resumed = await coordinator.schedule("inst_runtime", { startRequested: true });
  assert.equal(installs, 1);
  assert.equal(resumed.runtimeVersion.phase, "matched");
});

test("cancellation while draining does not force, install, restart, or roll back", async () => {
  const store = memoryStore(instance({ apps: { runningCount: 1, problemCount: 0 } }));
  let releasePoll;
  let forced = 0;
  let installs = 0;
  let restarts = 0;
  let rollbacks = 0;
  let resumes = 0;
  const coordinator = new RuntimeConvergenceCoordinator(store, () => "2.0.0", {
    async endDrain() { resumes += 1; },
    async onForcedDrain() { forced += 1; },
    async install() { installs += 1; },
    async restart() { restarts += 1; },
    async rollback() { rollbacks += 1; },
  }, {
    drainTimeoutMs: 60_000,
    pollIntervalMs: 1,
    delay: () => new Promise((resolve) => { releasePoll = resolve; }),
  });

  const convergence = coordinator.schedule("inst_runtime");
  while (store.get("inst_runtime").runtimeVersion?.phase !== "draining" || !releasePoll) await new Promise((resolve) => setImmediate(resolve));
  coordinator.cancel("inst_runtime");
  releasePoll();

  const updated = await convergence;
  assert.equal(updated.runtimeVersion.phase, "pending");
  assert.equal(resumes, 1);
  assert.deepEqual({ forced, installs, restarts, rollbacks }, { forced: 0, installs: 0, restarts: 0, rollbacks: 0 });
});

test("cancellation during restart exits pending without rollback", async () => {
  const store = memoryStore(instance());
  let finishRestart;
  let restarts = 0;
  let rollbacks = 0;
  const restartGate = new Promise((resolve) => { finishRestart = resolve; });
  const coordinator = new RuntimeConvergenceCoordinator(store, () => "2.0.0", {
    async install() {},
    async restart() {
      restarts += 1;
      await restartGate;
    },
    async rollback() { rollbacks += 1; },
  });

  const convergence = coordinator.schedule("inst_runtime");
  while (store.get("inst_runtime").runtimeVersion?.phase !== "restarting") await new Promise((resolve) => setImmediate(resolve));
  const cancelled = coordinator.cancel("inst_runtime");
  assert.equal(cancelled, convergence);
  finishRestart();

  const updated = await convergence;
  assert.equal(updated.runtimeVersion.phase, "pending");
  assert.equal(restarts, 1);
  assert.equal(rollbacks, 0);
});

test("cancellation during verification exits pending without rollback", async () => {
  const store = memoryStore(instance());
  let releasePoll;
  let rollbacks = 0;
  const coordinator = new RuntimeConvergenceCoordinator(store, () => "2.0.0", {
    async install() {},
    async restart() {},
    async rollback() { rollbacks += 1; },
  }, {
    verificationTimeoutMs: 60_000,
    pollIntervalMs: 1,
    delay: () => new Promise((resolve) => { releasePoll = resolve; }),
  });

  const convergence = coordinator.schedule("inst_runtime");
  while (store.get("inst_runtime").runtimeVersion?.phase !== "verifying" || !releasePoll) await new Promise((resolve) => setImmediate(resolve));
  coordinator.cancel("inst_runtime");
  releasePoll();

  const updated = await convergence;
  assert.equal(updated.runtimeVersion.phase, "pending");
  assert.equal(rollbacks, 0);
});

test("a stopped instance with a matched runtime remains not ready", async () => {
  const store = memoryStore(instance({
    status: "stopped",
    ready: false,
    build: { component: "controlled-instance", packageVersion: "2.0.0" },
  }));
  const coordinator = new RuntimeConvergenceCoordinator(store, () => "2.0.0", {
    async install() { throw new Error("must not install"); },
    async restart() { throw new Error("must not restart"); },
  });

  const updated = await coordinator.schedule("inst_runtime");
  assert.equal(updated.runtimeVersion.phase, "matched");
  assert.equal(updated.ready, false);
});

test("retryable failures use bounded exponential backoff and eventually converge", async () => {
  const store = memoryStore(instance());
  const delays = [];
  let installs = 0;
  const coordinator = new RuntimeConvergenceCoordinator(store, () => "2.0.0", {
    async install() {
      installs += 1;
      if (installs < 3) throw new Error(`temporary failure ${installs}`);
    },
    async restart(value) {
      store.put(ControlledInstanceSchema.parse({
        ...store.get(value.id),
        build: { component: "controlled-instance", packageVersion: "2.0.0" },
      }));
    },
  }, {
    verificationTimeoutMs: 0,
    maxAttempts: 3,
    retryBaseDelayMs: 10,
    retryMaxDelayMs: 15,
    delay: async (milliseconds) => { delays.push(milliseconds); },
  });

  const updated = await coordinator.schedule("inst_runtime");
  assert.equal(installs, 3);
  assert.deepEqual(delays, [10, 15]);
  assert.equal(updated.runtimeVersion.attempt, 3);
  assert.equal(updated.runtimeVersion.phase, "matched");
});

test("a failed attempt batch remains diagnostic and passive recovery keeps converging", async () => {
  const store = memoryStore(instance());
  let installs = 0;
  const coordinator = new RuntimeConvergenceCoordinator(store, () => "2.0.0", {
    async install() {
      installs += 1;
      throw new Error("registry unavailable");
    },
    async restart() {},
  }, {
    maxAttempts: 2,
    retryBaseDelayMs: 0,
    delay: async () => {},
  });

  const updated = await coordinator.schedule("inst_runtime");
  assert.equal(installs, 2);
  assert.equal(updated.runtimeVersion.phase, "pending");
  assert.equal(updated.runtimeVersion.attempt, 2);
  assert.equal(updated.runtimeVersion.error.retryable, true);
  assert.match(updated.runtimeVersion.error.message, /paused after 2 attempts and will retry/);
  assert.match(updated.runtimeVersion.error.message, /Last error: registry unavailable/);
  assert.equal(updated.status, "running");
  assert.equal(updated.health, "ok");
  assert.equal(updated.ready, true);

  const recovered = await coordinator.schedule("inst_runtime");
  assert.equal(installs, 4);
  assert.equal(recovered.runtimeVersion.phase, "pending");
  assert.equal(recovered.runtimeVersion.attempt, 4);
});

test("passive recovery honors the remaining cross-batch backoff", async () => {
  let clock = Date.parse("2026-08-09T00:00:00.000Z");
  const delays = [];
  const store = memoryStore(instance());
  let installs = 0;
  const coordinator = new RuntimeConvergenceCoordinator(store, () => "2.0.0", {
    async install() {
      installs += 1;
      throw new Error("registry unavailable");
    },
    async restart() {},
  }, {
    maxAttempts: 1,
    retryBaseDelayMs: 1_000,
    retryMaxDelayMs: 10_000,
    now: () => new Date(clock),
    delay: async (milliseconds) => {
      delays.push(milliseconds);
      clock += milliseconds;
    },
  });

  await coordinator.schedule("inst_runtime");
  clock += 250;
  await coordinator.schedule("inst_runtime");

  assert.equal(installs, 2);
  assert.deepEqual(delays, [750]);
});

test("passive recovery rechecks authoritative version state after backoff", async () => {
  let releaseDelay;
  let installs = 0;
  const timestamp = new Date().toISOString();
  const store = memoryStore(instance({
    runtimeVersion: {
      desiredVersion: "2.0.0",
      actualVersion: "1.0.0",
      phase: "pending",
      attempt: 1,
      lastAttemptAt: timestamp,
      error: {
        code: "INSTANCE_RUNTIME_INSTALL_FAILED",
        message: "temporary failure",
        expectedVersion: "2.0.0",
        actualVersion: "1.0.0",
        retryable: true,
      },
    },
  }));
  const coordinator = new RuntimeConvergenceCoordinator(store, () => "2.0.0", {
    async install() { installs += 1; },
    async restart() {},
  }, {
    retryBaseDelayMs: 1_000,
    now: () => new Date(timestamp),
    delay: () => new Promise((resolve) => { releaseDelay = resolve; }),
  });

  const recovery = coordinator.schedule("inst_runtime");
  while (!releaseDelay) await new Promise((resolve) => setImmediate(resolve));
  store.put(instance({ build: { component: "controlled-instance", packageVersion: "2.0.0" } }));
  releaseDelay();

  const recovered = await recovery;
  assert.equal(installs, 0);
  assert.equal(recovered.runtimeVersion.phase, "matched");
});

test("a new instance run can retry after dependencies return", async () => {
  const store = memoryStore(instance());
  let installs = 0;
  let dependencyReady = false;
  const coordinator = new RuntimeConvergenceCoordinator(store, () => "2.0.0", {
    async install() {
      installs += 1;
      if (!dependencyReady) throw new Error("Docker daemon unavailable");
    },
    async restart() {
      const current = store.get("inst_runtime");
      store.put({ ...current, instanceVersion: "2.0.0", build: { ...current.build, packageVersion: "2.0.0" } });
    },
  }, {
    maxAttempts: 1,
    retryBaseDelayMs: 0,
    verificationTimeoutMs: 0,
    delay: async () => {},
  });

  const exhausted = await coordinator.schedule("inst_runtime");
  assert.equal(exhausted.runtimeVersion.phase, "pending");
  dependencyReady = true;

  store.put(instance({
    ready: false,
    runtimeVersion: {
      desiredVersion: "2.0.0",
      actualVersion: "1.0.0",
      phase: "pending",
      attempt: 0,
    },
  }));
  const recovered = await coordinator.schedule("inst_runtime", { startRequested: true });
  assert.equal(recovered.runtimeVersion.phase, "matched");
  assert.equal(recovered.runtimeVersion.attempt, 1);
  assert.equal(installs, 2);
});

test("an un-converged instance still converges after its start fails on the current layout", async () => {
  const store = memoryStore(instance());
  const delays = [];
  let installs = 0;
  let rebuilt = false;
  const coordinator = new RuntimeConvergenceCoordinator(store, () => "2.0.0", {
    async install() {
      installs += 1;
    },
    async restart(value) {
      // A container created before the current layout rejects its start. The
      // node agent has no legacy branch for it, so the failure is retryable and
      // only drives diagnostic backoff until the operator rebuilds the instance.
      if (!rebuilt) {
        throw Object.assign(new Error(`Git workspace provisioning is not scheduled for ${value.id}.`), {
          code: GIT_WORKSPACE_PROVISIONING_PENDING_CODE,
        });
      }
      store.put(ControlledInstanceSchema.parse({
        ...store.get(value.id),
        build: { component: "controlled-instance", packageVersion: "2.0.0" },
      }));
    },
  }, {
    maxAttempts: 2,
    retryBaseDelayMs: 5,
    retryMaxDelayMs: 5,
    verificationTimeoutMs: 0,
    delay: async (milliseconds) => { delays.push(milliseconds); },
  });

  const failed = await coordinator.schedule("inst_runtime");
  assert.equal(failed.runtimeVersion.phase, "pending");
  assert.equal(failed.runtimeVersion.error.retryable, true);
  assert.match(failed.runtimeVersion.error.message, /provisioning is not scheduled/);
  assert.equal(installs, 2);
  assert.deepEqual(delays, [5]);

  rebuilt = true;
  const recovered = await coordinator.schedule("inst_runtime", { startRequested: true });
  assert.equal(recovered.runtimeVersion.phase, "matched");
  assert.equal(recovered.runtimeVersion.actualVersion, "2.0.0");
});

test("executor error codes outside the convergence protocol retain their message without invalidating state", async () => {
  const store = memoryStore(instance());
  const coordinator = new RuntimeConvergenceCoordinator(store, () => "2.0.0", {
    async install() {
      throw Object.assign(new Error("launcher asset does not exist"), { code: "ENOENT" });
    },
    async restart() {},
  }, { maxAttempts: 1 });

  const updated = await coordinator.schedule("inst_runtime");
  assert.equal(updated.runtimeVersion.phase, "pending");
  assert.equal(updated.runtimeVersion.error.code, "INSTANCE_RUNTIME_INSTALL_FAILED");
  assert.match(updated.runtimeVersion.error.message, /launcher asset does not exist/);
});

test("an interrupted phase keeps the last concrete convergence error", async () => {
  const previousError = {
    code: "INSTANCE_RUNTIME_INSTALL_FAILED",
    message: "docker cp could not find the launcher asset",
    expectedVersion: "2.0.0",
    actualVersion: "1.0.0",
    retryable: true,
  };
  const store = memoryStore(instance({
    ready: false,
    runtimeVersion: {
      desiredVersion: "2.0.0",
      actualVersion: "1.0.0",
      phase: "installing",
      attempt: 1,
      error: previousError,
    },
  }));
  const observedErrors = [];
  const coordinator = new RuntimeConvergenceCoordinator(store, () => "2.0.0", {
    async install(value) {
      observedErrors.push(value.runtimeVersion.error);
      throw Object.assign(new Error("second install failed"), { code: "ENOENT" });
    },
    async restart() {},
  }, { maxAttempts: 2, retryBaseDelayMs: 0, delay: async () => {} });

  const updated = await coordinator.schedule("inst_runtime");
  assert.equal(observedErrors[0].message, previousError.message);
  assert.match(updated.runtimeVersion.error.message, /Last error: second install failed/);
});

test("non-retryable failures stop each batch but remain eligible for later convergence", async () => {
  const store = memoryStore(instance());
  let installs = 0;
  const coordinator = new RuntimeConvergenceCoordinator(store, () => "2.0.0", {
    async install() {
      installs += 1;
      throw {
        code: "INSTANCE_BASE_RUNTIME_INCOMPATIBLE",
        message: "launcher ABI is incompatible",
        retryable: false,
      };
    },
    async restart() {},
  }, { maxAttempts: 3, retryBaseDelayMs: 0, delay: async () => {} });

  const updated = await coordinator.schedule("inst_runtime");
  assert.equal(installs, 1);
  assert.equal(updated.runtimeVersion.error.code, "INSTANCE_BASE_RUNTIME_INCOMPATIBLE");
  assert.equal(updated.runtimeVersion.error.retryable, false);
  await coordinator.schedule("inst_runtime");
  assert.equal(installs, 2);
});

test("convergence is version-direction agnostic and can move to an older desired version", async () => {
  const store = memoryStore(instance({
    build: { component: "controlled-instance", packageVersion: "3.0.0" },
  }));
  const installed = [];
  const coordinator = new RuntimeConvergenceCoordinator(store, () => "2.0.0", {
    async install(_value, version) { installed.push(version); },
    async restart(value) {
      store.put(ControlledInstanceSchema.parse({
        ...store.get(value.id),
        build: { component: "controlled-instance", packageVersion: "2.0.0" },
      }));
    },
  }, { verificationTimeoutMs: 0 });

  const updated = await coordinator.schedule("inst_runtime");
  assert.deepEqual(installed, ["2.0.0"]);
  assert.equal(updated.runtimeVersion.actualVersion, "2.0.0");
  assert.equal(updated.runtimeVersion.phase, "matched");
});

test("concurrent triggers are single-flight and merge a start request", async () => {
  const store = memoryStore(instance({ status: "stopped", ready: false }));
  let installs = 0;
  const coordinator = new RuntimeConvergenceCoordinator(store, () => "2.0.0", {
    async install() { installs += 1; },
    async restart(value) {
      store.put(ControlledInstanceSchema.parse({
        ...store.get(value.id),
        build: { component: "controlled-instance", packageVersion: "2.0.0" },
      }));
    },
  }, { verificationTimeoutMs: 0 });

  const passive = coordinator.schedule("inst_runtime");
  const requested = coordinator.schedule("inst_runtime", { startRequested: true });
  assert.equal(passive, requested);
  const updated = await passive;
  assert.equal(installs, 1);
  assert.equal(updated.runtimeVersion.phase, "matched");
});

test("a matching reported version still repairs a missing active runtime release", async () => {
  const store = memoryStore(instance({
    status: "stopped",
    ready: false,
    build: { component: "controlled-instance", packageVersion: "2.0.0" },
  }));
  let installed = false;
  let installs = 0;
  const coordinator = new RuntimeConvergenceCoordinator(store, () => "2.0.0", {
    async isInstalled() { return installed; },
    async install() {
      installs += 1;
      installed = true;
    },
    async restart() {},
  }, { verificationTimeoutMs: 0 });

  const updated = await coordinator.schedule("inst_runtime", { startRequested: true });
  assert.equal(installs, 1);
  assert.equal(updated.runtimeVersion.phase, "matched");
  assert.equal(updated.ready, false);
});

test("same-version artifact install failures retain the artifact error and never roll back an unmanaged release", async () => {
  const store = memoryStore(instance({
    build: { component: "controlled-instance", packageVersion: "0.0.1" },
  }));
  let rollbacks = 0;
  const coordinator = new RuntimeConvergenceCoordinator(store, () => "0.0.1", {
    async isInstalled() { return false; },
    async install() {
      throw { code: "INSTANCE_RUNTIME_INSTALL_FAILED", message: "bootstrap stderr", retryable: true };
    },
    async restart() {},
    async rollback() { rollbacks += 1; },
  }, { maxAttempts: 2, retryBaseDelayMs: 0, delay: async () => {} });

  const failed = await coordinator.schedule("inst_runtime");
  assert.equal(rollbacks, 0);
  assert.equal(failed.runtimeVersion.error.code, "INSTANCE_RUNTIME_INSTALL_FAILED");
  assert.match(failed.runtimeVersion.error.message, /bootstrap stderr/);
  const repeated = await coordinator.schedule("inst_runtime");
  assert.equal(repeated.runtimeVersion.error.code, "INSTANCE_RUNTIME_INSTALL_FAILED");
  assert.match(repeated.runtimeVersion.error.message, /bootstrap stderr/);
});

test("recovery normalizes an interrupted phase and continues from the recorded attempt", async () => {
  const store = memoryStore(instance({
    ready: false,
    runtimeVersion: {
      desiredVersion: "2.0.0",
      actualVersion: "1.0.0",
      phase: "restarting",
      attempt: 1,
      lastAttemptAt: new Date(0).toISOString(),
    },
  }));
  let observedAttempt;
  const coordinator = new RuntimeConvergenceCoordinator(store, () => "2.0.0", {
    async install(value) { observedAttempt = value.runtimeVersion.attempt; },
    async restart(value) {
      store.put(ControlledInstanceSchema.parse({
        ...store.get(value.id),
        build: { component: "controlled-instance", packageVersion: "2.0.0" },
      }));
    },
  }, { verificationTimeoutMs: 0, maxAttempts: 3 });

  const updated = await coordinator.schedule("inst_runtime");
  assert.equal(observedAttempt, 2);
  assert.equal(updated.runtimeVersion.desiredVersion, "2.0.0");
  assert.equal(updated.runtimeVersion.attempt, 2);
  assert.equal(updated.runtimeVersion.phase, "matched");
});

test("a new desired version resets an exhausted attempt budget from an older rollout", async () => {
  const store = memoryStore(instance({
    ready: false,
    runtimeVersion: {
      desiredVersion: "1.5.0",
      actualVersion: "1.0.0",
      phase: "failed",
      attempt: 3,
      error: {
        code: "INSTANCE_RUNTIME_INSTALL_FAILED",
        message: "old rollout exhausted",
        expectedVersion: "1.5.0",
        actualVersion: "1.0.0",
        retryable: false,
      },
    },
  }));
  let observedAttempt;
  const coordinator = new RuntimeConvergenceCoordinator(store, () => "2.0.0", {
    async install(value) { observedAttempt = value.runtimeVersion.attempt; },
    async restart(value) {
      store.put(ControlledInstanceSchema.parse({
        ...store.get(value.id),
        build: { component: "controlled-instance", packageVersion: "2.0.0" },
      }));
    },
  }, { verificationTimeoutMs: 0, maxAttempts: 3 });

  const updated = await coordinator.schedule("inst_runtime");
  assert.equal(observedAttempt, 1);
  assert.equal(updated.runtimeVersion.attempt, 1);
  assert.equal(updated.runtimeVersion.phase, "matched");
});

test("active instances drain for a bounded time and still converge", async () => {
  let clock = 0;
  const active = instance({ apps: { runningCount: 1, problemCount: 0 } });
  const store = memoryStore(active);
  let forced = 0;
  let drainRequests = 0;
  const coordinator = new RuntimeConvergenceCoordinator(store, () => "2.0.0", {
    async beginDrain() { drainRequests += 1; },
    async onForcedDrain() { forced += 1; },
    async install() {},
    async restart(value) {
      store.put(ControlledInstanceSchema.parse({
        ...store.get(value.id),
        build: { component: "controlled-instance", packageVersion: "2.0.0" },
      }));
    },
  }, {
    now: () => new Date(clock),
    delay: async (milliseconds) => { clock += milliseconds; },
    drainTimeoutMs: 10,
    pollIntervalMs: 5,
    verificationTimeoutMs: 0,
  });

  const updated = await coordinator.schedule("inst_runtime");
  assert.equal(drainRequests, 1);
  assert.equal(forced, 1);
  assert.equal(updated.runtimeVersion.phase, "matched");
});

test("runtime reconciliation installs as soon as its drain request clears active work", async () => {
  const active = instance({ apps: { runningCount: 1, problemCount: 0 } });
  const store = memoryStore(active);
  const calls = [];
  const coordinator = new RuntimeConvergenceCoordinator(store, () => "2.0.0", {
    async beginDrain(value) {
      calls.push("drain");
      store.put(ControlledInstanceSchema.parse({
        ...store.get(value.id),
        apps: { runningCount: 0, problemCount: 0 },
      }));
    },
    async endDrain() { calls.push("resume"); },
    async install() { calls.push("install"); },
    async restart(value) {
      calls.push("restart");
      store.put(ControlledInstanceSchema.parse({
        ...store.get(value.id),
        build: { component: "controlled-instance", packageVersion: "2.0.0" },
      }));
    },
  }, { verificationTimeoutMs: 0 });

  const updated = await coordinator.schedule("inst_runtime");
  assert.deepEqual(calls, ["drain", "install", "restart", "resume"]);
  assert.equal(updated.runtimeVersion.phase, "matched");
});

test("runtime reconciliation retries a transiently unavailable drain endpoint", async () => {
  let clock = 0;
  const active = instance({ apps: { runningCount: 1, problemCount: 0 } });
  const store = memoryStore(active);
  const calls = [];
  let drainRequests = 0;
  const coordinator = new RuntimeConvergenceCoordinator(store, () => "2.0.0", {
    async beginDrain(value) {
      drainRequests += 1;
      calls.push(`drain-${drainRequests}`);
      if (drainRequests === 1) return false;
      store.put(ControlledInstanceSchema.parse({
        ...store.get(value.id),
        apps: { runningCount: 0, problemCount: 0 },
      }));
      return true;
    },
    async endDrain() { calls.push("resume"); },
    async onForcedDrain() { calls.push("forced"); },
    async install() { calls.push("install"); },
    async restart(value) {
      calls.push("restart");
      store.put(ControlledInstanceSchema.parse({
        ...store.get(value.id),
        build: { component: "controlled-instance", packageVersion: "2.0.0" },
      }));
    },
  }, {
    now: () => new Date(clock),
    delay: async (milliseconds) => { clock += milliseconds; },
    drainTimeoutMs: 5_000,
    drainRequestRetryMs: 1_000,
    verificationTimeoutMs: 0,
  });

  const updated = await coordinator.schedule("inst_runtime");
  assert.deepEqual(calls, ["drain-1", "drain-2", "install", "restart", "resume"]);
  assert.equal(clock, 1_000);
  assert.equal(updated.runtimeVersion.phase, "matched");
});

test("runtime reconciliation bounds unavailable drain retries by the existing deadline", async () => {
  let clock = 0;
  const active = instance({ apps: { runningCount: 1, problemCount: 0 } });
  const store = memoryStore(active);
  let drainRequests = 0;
  let forced = 0;
  let resumed = 0;
  const coordinator = new RuntimeConvergenceCoordinator(store, () => "2.0.0", {
    async beginDrain() {
      drainRequests += 1;
      return false;
    },
    async endDrain() { resumed += 1; },
    async onForcedDrain() { forced += 1; },
    async install() {},
    async restart(value) {
      store.put(ControlledInstanceSchema.parse({
        ...store.get(value.id),
        build: { component: "controlled-instance", packageVersion: "2.0.0" },
      }));
    },
  }, {
    now: () => new Date(clock),
    delay: async (milliseconds) => { clock += milliseconds; },
    drainTimeoutMs: 10,
    drainRequestRetryMs: 4,
    verificationTimeoutMs: 0,
  });

  const updated = await coordinator.schedule("inst_runtime");
  assert.equal(clock, 10);
  assert.equal(drainRequests, 4);
  assert.equal(forced, 1);
  assert.equal(resumed, 0);
  assert.equal(updated.runtimeVersion.phase, "matched");
});

test("runtime reconciliation closes admission before install even when no work is active", async () => {
  const store = memoryStore(instance());
  const calls = [];
  const coordinator = new RuntimeConvergenceCoordinator(store, () => "2.0.0", {
    async beginDrain() { calls.push("drain"); },
    async endDrain() { calls.push("resume"); },
    async install() { calls.push("install"); },
    async restart(value) {
      calls.push("restart");
      store.put(ControlledInstanceSchema.parse({
        ...store.get(value.id),
        build: { component: "controlled-instance", packageVersion: "2.0.0" },
      }));
    },
  }, { verificationTimeoutMs: 0 });

  const updated = await coordinator.schedule("inst_runtime");
  assert.deepEqual(calls, ["drain", "install", "restart", "resume"]);
  assert.equal(updated.runtimeVersion.phase, "matched");
});

test("verification failures remain diagnostic without moving away from the desired release", async () => {
  const store = memoryStore(instance());
  let rollbacks = 0;
  const coordinator = new RuntimeConvergenceCoordinator(store, () => "2.0.0", {
    async install() {},
    async restart() {},
    async rollback() {
      rollbacks += 1;
    },
  }, { verificationTimeoutMs: 0, maxAttempts: 1 });

  const updated = await coordinator.schedule("inst_runtime");
  assert.equal(rollbacks, 0);
  assert.equal(updated.runtimeVersion.phase, "pending");
  assert.equal(updated.runtimeVersion.error.code, "INSTANCE_RUNTIME_VERIFICATION_FAILED");
  assert.equal(updated.ready, false);
});

test("server update succeeds as soon as the target Node Agent version starts", () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "task-handoff-rollout-"));
  const jobs = new NodeUpdateJobs(nodeAgentStorePaths(dataDir));
  jobs.init();
  const check = {
    source: "npm",
    channel: "stable",
    currentVersion: "1.0.0",
    availableVersion: "2.0.0",
    runtimeArtifacts: [],
    impact: {
      runningInstanceCount: 2,
      stoppedInstanceCount: 1,
      activeInstanceCount: 0,
      restartInstanceCount: 2,
      runningInstanceIds: ["inst_1", "inst_2"],
      stoppedInstanceIds: ["inst_3"],
      activeInstanceIds: [],
    },
    updateAvailable: true,
    supported: true,
    checkedAt: new Date().toISOString(),
  };
  const created = jobs.create("node_1", check);
  jobs.patch(created.id, {
    status: "restarting-node",
    rollout: { ...created.rollout, phase: "restarting-node" },
  });

  jobs.reconcileServerUpdates("2.0.0", { processStarted: true });
  const succeeded = jobs.records.get(created.id);
  assert.equal(succeeded.status, "succeeded");
  assert.equal(succeeded.rollout.phase, "succeeded");
  assert.equal(succeeded.rollout.nodeVersion, "2.0.0");
  assert.deepEqual(succeeded.rollout.expectedInstanceIds, []);
  assert.equal(succeeded.rollout.expectedInstanceCount, 0);
  assert.equal(succeeded.rollout.matchedInstanceCount, 0);
  assert.equal(succeeded.rollout.pendingInstanceCount, 0);
  assert.equal(succeeded.rollout.failedInstanceCount, 0);
  assert.equal(succeeded.rollout.deferredInstanceCount, 0);
  assert.ok(succeeded.completedAt);
});

test("v0.0.32 instance-convergence jobs close when the upgraded Node Agent starts", () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "task-handoff-rollout-recovery-"));
  const jobs = new NodeUpdateJobs(nodeAgentStorePaths(dataDir));
  jobs.init();
  const check = {
    source: "npm",
    channel: "stable",
    currentVersion: "1.0.0",
    availableVersion: "2.0.0",
    runtimeArtifacts: [],
    impact: {
      runningInstanceCount: 1,
      stoppedInstanceCount: 0,
      activeInstanceCount: 0,
      restartInstanceCount: 1,
      runningInstanceIds: ["inst_pending"],
      stoppedInstanceIds: [],
      activeInstanceIds: [],
    },
    updateAvailable: true,
    supported: true,
    checkedAt: new Date().toISOString(),
  };
  const created = jobs.create("node_1", check);
  jobs.patch(created.id, {
    status: "converging-instances",
    rollout: {
      ...created.rollout,
      phase: "converging-instances",
      nodeVersion: "2.0.0",
      expectedInstanceIds: ["inst_pending"],
      expectedInstanceCount: 1,
      pendingInstanceCount: 1,
    },
  });

  jobs.reconcileServerUpdates("2.0.0", { processStarted: true });

  const succeeded = jobs.records.get(created.id);
  assert.equal(succeeded.status, "succeeded");
  assert.equal(succeeded.rollout.nodeVersion, "2.0.0");
  assert.deepEqual(succeeded.rollout.expectedInstanceIds, []);
  assert.equal(succeeded.rollout.expectedInstanceCount, 0);
  assert.equal(succeeded.rollout.pendingInstanceCount, 0);
});

test("server update records a restarted Node Agent that still runs the wrong version", () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "task-handoff-rollout-version-mismatch-"));
  const jobs = new NodeUpdateJobs(nodeAgentStorePaths(dataDir));
  jobs.init();
  const created = jobs.create("node_1", {
    source: "npm",
    channel: "stable",
    currentVersion: "1.0.0",
    availableVersion: "2.0.0",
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
    updateAvailable: true,
    supported: true,
    checkedAt: new Date().toISOString(),
  });
  jobs.patch(created.id, {
    status: "restarting-node",
    rollout: { ...created.rollout, phase: "restarting-node" },
  });

  jobs.reconcileServerUpdates("1.0.0", { processStarted: true });

  const failed = jobs.records.get(created.id);
  assert.equal(failed.status, "failed");
  assert.equal(failed.rollout.phase, "failed");
  assert.equal(failed.rollout.nodeVersion, "1.0.0");
  assert.equal(failed.error.code, "NODE_UPDATE_FAILED");
  assert.match(failed.error.message, /restarted with version 1\.0\.0, expected 2\.0\.0/);
});

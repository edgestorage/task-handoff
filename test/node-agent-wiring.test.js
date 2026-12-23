const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const ts = require("typescript");
const Fastify = require("fastify");

const { registerInstanceLifecycleRoutes } = require("../packages/node-agent/src/instances/lifecycle-routes.ts");
const { InstanceOperationGate } = require("../packages/node-agent/src/instances/instance-operation-gate.ts");
const { LocalhostRuntimeAdapter } = require("../packages/node-agent/src/runtimes/local-adapter.ts");
const { createLocalIpcTempEndpoint } = require("../packages/core/src/core/local-ipc-endpoint.ts");
const { ControlledInstanceSchema, NodeAgentInstanceLifecycleResultSchema } = require("../packages/protocol/src/control-plane.ts");
const { INSTANCE_BUILTIN_PROVIDERS_HEADER } = require("../packages/runtime-shared/src/instances/fleet-projection.ts");
const { EventEmitter } = require("node:events");

test("node-agent app wires local runtime exits into immediate recovery", () => {
  const filename = path.join(__dirname, "../packages/node-agent/src/app.ts");
  const source = ts.createSourceFile(
    filename,
    fs.readFileSync(filename, "utf8"),
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  );
  const adapters = [];
  const visit = (node) => {
    if (ts.isNewExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === "LocalhostRuntimeAdapter") {
      adapters.push(node);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);

  assert.equal(adapters.length, 1);
  const exitHandler = adapters[0].arguments?.[5];
  assert.ok(exitHandler && ts.isArrowFunction(exitHandler), "LocalhostRuntimeAdapter must receive an unexpected-exit callback");
  let recoveryCall;
  const findRecoveryCall = (node) => {
    if (
      ts.isCallExpression(node)
      && ts.isPropertyAccessExpression(node.expression)
      && ts.isIdentifier(node.expression.expression)
      && node.expression.expression.text === "recoverySupervisor"
      && node.expression.name.text === "handleUnexpectedLocalExit"
    ) {
      recoveryCall = node;
    }
    ts.forEachChild(node, findRecoveryCall);
  };
  findRecoveryCall(exitHandler);

  assert.ok(recoveryCall, "unexpected local exits must be forwarded to recoverySupervisor.handleUnexpectedLocalExit");
  assert.equal(recoveryCall.arguments[0]?.getText(source), "event.instanceId");
});

test("node-agent app starts runtime availability monitoring and resumes recovery when a runtime returns", () => {
  const filename = path.join(__dirname, "../packages/node-agent/src/app.ts");
  const source = ts.createSourceFile(
    filename,
    fs.readFileSync(filename, "utf8"),
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  );
  const monitors = [];
  const visit = (node) => {
    if (ts.isNewExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === "RuntimeAvailabilityMonitor") {
      monitors.push(node);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);

  assert.equal(monitors.length, 1, "the node agent must own exactly one runtime availability monitor");
  const options = monitors[0].arguments?.[0];
  assert.ok(options && ts.isObjectLiteralExpression(options));

  const property = (name) => options.properties.find((entry) => (
    ts.isPropertyAssignment(entry) && entry.name.getText(source) === name
  ));
  const onAvailable = property("onAvailable");
  assert.ok(onAvailable, "the monitor must react to a runtime coming back");

  let resumeCall;
  const findResumeCall = (node) => {
    if (
      ts.isCallExpression(node)
      && ts.isPropertyAccessExpression(node.expression)
      && ts.isIdentifier(node.expression.expression)
      && node.expression.expression.text === "recoverySupervisor"
      && node.expression.name.text === "notifyRuntimeAvailable"
    ) {
      resumeCall = node;
    }
    ts.forEachChild(node, findResumeCall);
  };
  findResumeCall(onAvailable);

  assert.ok(resumeCall, "a returned runtime must resume instance recovery instead of waiting for the next tick");
  assert.match(source.getFullText(), /app\.nodeAgentStartRuntimeAvailabilityMonitor\?\.\(\);/);
});

function fakeChild(pid) {
  const child = new EventEmitter();
  child.pid = pid;
  child.killed = false;
  child.exitCode = null;
  child.signalCode = null;
  child.unref = () => {};
  return child;
}

test("localhost adapter forwards supervised process exits to its recovery callback", () => {
  const exits = [];
  const adapter = new LocalhostRuntimeAdapter(
    async () => ({ stdout: "", stderr: "" }),
    { dataDir: os.tmpdir() },
    () => "http://127.0.0.1:8091",
    undefined,
    undefined,
    (event) => exits.push(event),
  );
  const child = fakeChild(701);

  adapter.processSupervisor.track("inst_adapter_exit", child);
  assert.equal(adapter.processSupervisor.markReady("inst_adapter_exit", child), true);
  child.exitCode = 17;
  child.emit("exit", 17, null);

  assert.deepEqual(exits, [{ instanceId: "inst_adapter_exit", pid: 701, code: 17, signal: null }]);
});

test("localhost adapter keeps the macOS Git broker socket below the Unix socket path limit", (t) => {
  const longMacTemporaryDirectory = "/var/folders/fn/d8yvkv5s14j7zxw15lg6x1rw0000gn/T";
  // The production darwin root is /private/tmp, which only exists on macOS. On other
  // hosts exercise the same shortening behaviour against a portable short root so the
  // platform simulation stays runnable on Linux CI.
  const portableRoot = process.platform === "darwin" ? "/private/tmp" : fs.mkdtempSync(path.join(os.tmpdir(), "th-git-root-"));
  if (portableRoot !== "/private/tmp") t.after(() => fs.rmSync(portableRoot, { recursive: true, force: true }));
  const expectedRoot = process.platform === "darwin" ? "/private/tmp" : portableRoot;
  const { endpoint, directory } = createLocalIpcTempEndpoint({
    scope: "th-git",
    key: "inst_a9d717a9fef24c93a7d6",
    keyHashLength: 12,
    fileName: "broker.sock",
    platform: "darwin",
    temporaryDirectory: longMacTemporaryDirectory,
    ...(process.platform === "darwin" ? {} : { rootDir: portableRoot }),
  });
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));

  assert.match(directory, new RegExp(`^${expectedRoot.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/th-git-[a-f0-9]{12}-[a-zA-Z0-9]{6}$`));
  assert.equal(path.basename(endpoint.path), "broker.sock");
  assert.ok(endpoint.path.length < 104, `expected a short macOS Unix socket path, received ${endpoint.path.length} characters`);
});

test("localhost adapter materializes its private Codex home before startup readiness", async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "local-adapter-ready-commit-"));
  const adapter = new LocalhostRuntimeAdapter(
    async () => ({ stdout: "", stderr: "" }),
    { dataDir },
    () => "http://127.0.0.1:8091",
    [process.execPath, "-e", "setInterval(() => {}, 1000)"],
  );
  t.after(() => adapter.processSupervisor.stopAll());
  adapter.processSupervisor.stop = async () => undefined;
  adapter.processSupervisor.track = () => undefined;
  adapter.processSupervisor.waitUntilHealthy = async () => true;
  adapter.processSupervisor.markReady = () => false;
  adapter.processSupervisor.release = () => undefined;

  await assert.rejects(adapter.start({
    instance: {
      id: "inst_ready_commit",
      name: "ready commit",
      registrationToken: "registration-token",
      source: { type: "local-folder", path: dataDir },
      runtime: { kind: "local", labels: {} },
    },
    project: { id: "project_ready_commit", source: { type: "local-folder", path: dataDir }, workspacePolicy: { mode: "local-bind", path: "/workspace", readOnly: false } },
    node: { id: "node_ready_commit" },
    runtime: { id: "runtime_ready_commit" },
    modelEnv: {},
  }), (error) => error.code === "LOCAL_INSTANCE_PROCESS_NOT_READY");
  const codexHome = path.join(dataDir, "local-instances", "inst_ready_commit", "configs", "codex");
  assert.equal(fs.statSync(codexHome).isDirectory(), true);
  assert.equal(fs.statSync(codexHome).mode & 0o777, 0o700);
});

function lifecycleRouteHarness(options = {}) {
  const calls = [];
  const lifecycleEvents = [];
  const runtimeType = options.runtimeType ?? "local";
  const baselineInstance = ControlledInstanceSchema.parse({
    id: "inst_routes",
    name: "routes",
    source: options.gitSource || { type: "local-folder", path: "/workspace" },
    sourceSnapshot: {},
    modelSelection: {},
    nodeId: "node_routes",
    runtimeId: "runtime_local",
    runtime: { kind: runtimeType, labels: {} },
    status: "running",
    health: "ok",
    connectionStatus: "online",
    agentStatus: "online",
    targetStatus: "reachable",
    uiAccessStatus: "reachable",
    controlMode: "controlled",
    ready: false,
    capabilities: {},
    config: {},
    workspace: { status: "ready", path: "/workspace" },
    target: { strategy: "node-proxy", status: "reachable" },
    apps: { runningCount: 0, problemCount: 0 },
    aiSessions: { runningCount: 0, waitingCount: 0, sessions: [], updatedAt: "2026-08-02T00:00:00.000Z" },
    ...(options.environmentTemplateOrigin ? { environmentTemplateOrigin: options.environmentTemplateOrigin } : {}),
    createdAt: "2026-08-02T00:00:00.000Z",
    updatedAt: "2026-08-02T00:00:00.000Z",
  });
  let instance = baselineInstance;
  let pendingGitProvisioningOperationId;
  let operationIntent;
  const app = Fastify({ logger: false });
  const state = {
    requestOperation: (_id, request) => {
      instance = { ...instance, stateRevision: instance.stateRevision + 1,
        ...(request.action === "start" && runtimeType === "kubernetes" ? { status: "starting", ready: false } : {}),
        ...(request.action === "stop" ? { status: "stopping", ready: false } : {}),
        ...(request.action === "restart" && runtimeType === "kubernetes" ? { status: "stopping", ready: false } : {}),
        ...(request.action === "delete" ? { status: "deleting", ready: false } : {}) };
      operationIntent = { ...request, requestRevision: instance.stateRevision };
      calls.push(`intent:${request.action}`);
      return instance;
    },
    operationIntent: () => operationIntent,
    requireInstance: () => instance,
    requireRuntime: () => ({ id: "runtime_local", type: runtimeType }),
    putInstance: (value) => { instance = ControlledInstanceSchema.parse(value); return instance; },
    deleteInstance: () => true,
    applyLifecycle: (_id, event) => {
      lifecycleEvents.push(event);
      calls.push(`lifecycle:${event.type}`);
      if (event.type === "stop-requested") instance = { ...instance, status: "stopping" };
      if (event.type === "stop-completed") instance = { ...instance, status: "stopped" };
      if (event.type === "stop-failed") instance = event.baseline;
      if (event.type === "runtime-lifecycle-completed") {
        instance = {
          ...instance,
          ...event.observation,
          runtime: event.observation.runtime ? { ...instance.runtime, ...event.observation.runtime } : instance.runtime,
          target: event.observation.target ? { ...instance.target, ...event.observation.target } : instance.target,
        };
      }
      return instance;
    },
    context: (target) => ({ instance: target }),
    setGitWorkspaceProvisioning: (input) => {
      pendingGitProvisioningOperationId = input.operationId;
      calls.push(`git-provisioning:${input.operationId}`);
    },
    discardGitWorkspaceProvisioning: () => {
      if (!pendingGitProvisioningOperationId) return false;
      pendingGitProvisioningOperationId = undefined;
      calls.push("git-provisioning:discard");
      return true;
    },
    gitWorkspaceProvisioningStatus: () => pendingGitProvisioningOperationId
      ? { status: options.consumeGitProvisioning ? "consumed" : "pending", operationId: pendingGitProvisioningOperationId }
      : options.consumedGitProvisioningOperationId
        ? { status: "consumed", operationId: options.consumedGitProvisioningOperationId }
        : undefined,
  };
  const adapter = {
    stop: async (context) => {
      calls.push("adapter:stop");
      options.stopInstanceObserved?.(context.instance);
      await options.stopGate;
      if (options.failStop) throw new Error("stop failed");
    },
    delete: async (context) => {
      calls.push("adapter:delete");
      options.deleteInstanceObserved?.(context.instance);
      await options.deleteGate;
      if (options.failDelete) throw new Error("delete failed");
      return {
        instanceId: context.instance.id,
        containerDeleted: true,
        completed: true,
        deletedVolumes: [],
        retainedVolumes: [],
        volumeResults: [],
      };
    },
    restart: async () => {
      calls.push("adapter:restart");
      options.restartEntered?.();
      await options.restartGate;
      if (options.failRestart) throw new Error("restart failed");
      return options.restartResult || {};
    },
  };
  const convergence = {
    cancel: async () => {
      calls.push("convergence:cancel");
      options.onCancel?.();
      await options.cancelGate;
      if (options.failCancel) throw new Error("cancel failed");
    },
    schedule: async () => {
      calls.push("convergence:schedule");
      options.scheduleEntered?.();
      await options.scheduleGate;
      return instance;
    },
  };
  const hooks = {
    start: async (_id, shouldContinue) => {
      calls.push("hook:start");
      options.startEntered?.();
      await options.startGate;
      options.startContinuationObserved?.(shouldContinue?.());
      if (options.failStart) throw new Error("start failed");
      return instance;
    },
    sync: () => { calls.push("hook:sync"); },
    isManaged: () => options.isManaged !== false,
    probe: async () => "unknown",
    autoImport: async () => undefined,
    markRestarted: () => undefined,
    allowRecovery: () => { calls.push("recovery:allow"); },
    suppressRecovery: async () => { calls.push("recovery:suppress"); },
    forgetRecovery: () => { calls.push("recovery:forget"); },
    completeSuppressedRecovery: () => { calls.push("recovery:complete-suppressed"); },
    deleteMetadata: () => { calls.push("metadata:delete"); },
    retireInstanceData: () => { calls.push("instance-data:retire"); },
    releaseEnvironmentImage: async (imageId) => { calls.push(`environment-image:release:${imageId}`); },
    diagnostic: () => undefined,
  };
  const operationGate = new InstanceOperationGate();
  const operations = {
    run: (id, operation) => {
      options.operationEnqueued?.();
      return operationGate.run(id, operation);
    },
    intent: (id) => operationGate.intent(id),
    invalidate: (id) => operationGate.invalidate(id),
    isIntentCurrent: (id, intent) => operationGate.isIntentCurrent(id, intent),
    clearIntent: (id) => operationGate.clearIntent(id),
  };
  const lifecycle = registerInstanceLifecycleRoutes(app, state, { forRuntime: () => adapter }, convergence, hooks, operations);
  return {
    app,
    calls,
    lifecycleEvents,
    baselineInstance,
    lifecycle,
    replaceInstance: (next) => { instance = ControlledInstanceSchema.parse(next); },
  };
}

test("Kubernetes start acknowledges one durable intent without waiting for a Pod or overriding stop", async (context) => {
  const { app, calls } = lifecycleRouteHarness({ runtimeType: "kubernetes" });
  context.after(() => app.close());
  const post = (action) => app.inject({ method: "POST", url: `/api/node-agent/instances/inst_routes/${action}` });
  const start = await post("start");
  assert.equal(start.statusCode, 202);
  assert.equal(start.json().data.status, "starting");
  assert.equal((await post("start")).json().data.stateRevision, start.json().data.stateRevision);
  assert.deepEqual(calls, ["intent:start", "recovery:allow", "hook:sync"]);
  assert.equal((await post("stop")).statusCode, 202);
  assert.equal((await post("start")).statusCode, 409);
});

test("Kubernetes lifecycle commands acknowledge durable intent before waiting for the Pod", async (t) => {
  let releasePod;
  const stopGate = new Promise((resolve) => { releasePod = resolve; });
  const { app, calls, lifecycle } = lifecycleRouteHarness({ runtimeType: "kubernetes", stopGate });
  t.after(() => app.close());
  const post = (action) => app.inject({ method: "POST", url: `/api/node-agent/instances/inst_routes/${action}` });
  const restart = await post("restart");
  assert.equal(restart.statusCode, 202);
  assert.equal(restart.json().data.status, "stopping");
  assert.equal((await post("restart")).json().data.stateRevision, restart.json().data.stateRevision);
  assert.deepEqual(calls, ["intent:restart", "convergence:cancel"]);

  const stop = await post("stop");
  assert.equal(stop.statusCode, 202);
  assert.equal(stop.json().data.status, "stopping");
  assert.equal((await post("restart")).statusCode, 409);
  const completion = lifecycle.replay("inst_routes");
  try {
    const repeated = await post("stop");
    assert.equal(repeated.statusCode, 202);
    assert.equal(repeated.json().data.stateRevision, stop.json().data.stateRevision);
    assert.equal(calls.filter((call) => call === "intent:stop").length, 1);
  } finally {
    releasePod();
  }
  assert.equal((await completion).data.status, "stopped");
  assert.equal(calls.filter((call) => call === "adapter:stop").length, 1);
});

test("instance lifecycle routes order recovery suppression and allowance around runtime actions", async (t) => {
  for (const entry of [
    {
      method: "POST",
      url: "/api/node-agent/instances/inst_routes/stop",
      expected: ["intent:stop", "convergence:cancel", "recovery:suppress", "adapter:stop", "lifecycle:stop-completed", "recovery:complete-suppressed", "hook:sync"],
    },
    {
      method: "POST",
      url: "/api/node-agent/instances/inst_routes/delete",
      payload: { deleteVolumes: true },
      expected: ["intent:delete", "convergence:cancel", "recovery:suppress", "adapter:delete", "recovery:forget", "metadata:delete", "instance-data:retire", "hook:sync"],
    },
    {
      method: "POST",
      url: "/api/node-agent/instances/inst_routes/start",
      payload: {},
      expected: ["intent:start", "recovery:allow", "hook:start"],
    },
    {
      method: "POST",
      url: "/api/node-agent/instances/inst_routes/restart",
      payload: {},
      expected: ["intent:restart", "recovery:allow", "convergence:schedule", "hook:sync"],
    },
  ]) {
    await t.test(entry.url.split("/").at(-1), async () => {
      const { app, calls } = lifecycleRouteHarness();
      try {
        const response = await app.inject(entry);
        assert.equal(response.statusCode, 200, response.body);
        assert.deepEqual(calls, entry.expected);
      } finally {
        await app.close();
      }
    });
  }
});

test("instance start acknowledges Git provisioning only after consumption without changing legacy responses", async (t) => {
  const source = {
    type: "git-repository",
    url: "https://git.example.com/team/repo.git",
    ref: { type: "branch", name: "main" },
    auth: { type: "none" },
    clone: { submodules: false, lfs: false, subdirectory: "" },
  };
  const managed = lifecycleRouteHarness({ gitSource: source });
  t.after(() => managed.app.close());
  const provisioning = {
    operationId: "gitop_routes",
    instanceId: "inst_routes",
    remoteUrl: source.url,
    ref: source.ref,
    clone: source.clone,
    credentials: [],
  };
  const accepted = await managed.app.inject({
    method: "POST",
    url: "/api/node-agent/instances/inst_routes/start",
    payload: { gitWorkspaceProvisioning: provisioning },
  });
  assert.equal(accepted.statusCode, 200, accepted.body);
  assert.equal(accepted.json().data.gitWorkspaceProvisioningOperationId, undefined);
  assert.equal(accepted.json().data.id, "inst_routes");
  assert.deepEqual(managed.calls.slice(0, 4), ["intent:start", "git-provisioning:gitop_routes", "recovery:allow", "hook:start"]);

  const consumed = lifecycleRouteHarness({ gitSource: source, consumeGitProvisioning: true });
  t.after(() => consumed.app.close());
  const completed = await consumed.app.inject({
    method: "POST",
    url: "/api/node-agent/instances/inst_routes/start",
    payload: { gitWorkspaceProvisioning: provisioning },
  });
  assert.equal(completed.statusCode, 200, completed.body);
  assert.equal(completed.json().data.gitWorkspaceProvisioningOperationId, provisioning.operationId);
  assert.equal(completed.json().data.instance.id, "inst_routes");

  const legacy = lifecycleRouteHarness({ gitSource: source });
  t.after(() => legacy.app.close());
  const response = await legacy.app.inject({ method: "POST", url: "/api/node-agent/instances/inst_routes/start", payload: {} });
  assert.equal(response.statusCode, 200, response.body);
  assert.equal(response.json().data.id, "inst_routes");
  assert.equal("instance" in response.json().data, false);
});

test("instance stop discards an unconsumed Git provisioning grant", async (t) => {
  const source = {
    type: "git-repository",
    url: "https://git.example.com/team/repo.git",
    ref: { type: "branch", name: "main" },
    auth: { type: "none" },
    clone: { submodules: false, lfs: false, subdirectory: "" },
  };
  const harness = lifecycleRouteHarness({ gitSource: source });
  t.after(() => harness.app.close());
  const provisioning = {
    operationId: "gitop_cancel",
    instanceId: "inst_routes",
    remoteUrl: source.url,
    ref: source.ref,
    clone: source.clone,
    credentials: [],
  };
  await harness.app.inject({ method: "POST", url: "/api/node-agent/instances/inst_routes/start", payload: { gitWorkspaceProvisioning: provisioning } });
  const stopped = await harness.app.inject({ method: "POST", url: "/api/node-agent/instances/inst_routes/stop" });
  assert.equal(stopped.statusCode, 200, stopped.body);
  assert.ok(harness.calls.includes("git-provisioning:discard"));
});

test("lifecycle response sanitizer ignores additive wrapper and instance fields", () => {
  const { baselineInstance } = lifecycleRouteHarness();
  const parsed = NodeAgentInstanceLifecycleResultSchema.parse({
    instance: { ...baselineInstance, futureInstanceDiagnostic: true },
    gitWorkspaceProvisioningOperationId: "gitop_future",
    futureWrapperDiagnostic: true,
  });
  assert.equal(parsed.instance.id, baselineInstance.id);
  assert.equal(parsed.gitWorkspaceProvisioningOperationId, "gitop_future");
  assert.equal("futureInstanceDiagnostic" in parsed.instance, false);
});

test("deleting a derived instance releases its environment image after instance metadata", async (t) => {
  const imageId = `sha256:${"d".repeat(64)}`;
  const harness = lifecycleRouteHarness({
    environmentTemplateOrigin: {
      templateId: "template_routes",
      name: "Routes template",
      nodeId: "node_routes",
      imageId,
      platform: "linux",
      architecture: "x64",
    },
  });
  t.after(() => harness.app.close());

  const response = await harness.app.inject({
    method: "POST",
    url: "/api/node-agent/instances/inst_routes/delete",
    payload: { deleteVolumes: true },
  });
  assert.equal(response.statusCode, 200);
  const metadataIndex = harness.calls.indexOf("metadata:delete");
  const releaseIndex = harness.calls.indexOf(`environment-image:release:${imageId}`);
  assert.ok(metadataIndex >= 0);
  assert.ok(releaseIndex > metadataIndex);
});

test("failed stop and delete preserve accepted intent and suppress resurrection", async (t) => {
  for (const action of ["stop", "delete"]) {
    await t.test(action, async () => {
      const { app, calls } = lifecycleRouteHarness({ [action === "stop" ? "failStop" : "failDelete"]: true });
      try {
        const response = await app.inject({ method: "POST", url: `/api/node-agent/instances/inst_routes/${action}`,
          ...(action === "delete" ? { payload: { deleteVolumes: true } } : {}) });
        assert.equal(response.statusCode, 500);
        assert.deepEqual(calls, [`intent:${action}`, "convergence:cancel", "recovery:suppress", `adapter:${action}`, "hook:sync"]);
      } finally { await app.close(); }
    });
  }
});

function deferred() {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
}

test("per-instance lifecycle queue serializes stop before restart", async () => {
  const gate = deferred();
  const { app, calls } = lifecycleRouteHarness({ stopGate: gate.promise, failRestart: true, isManaged: false });
  try {
    const stopping = app.inject({ method: "POST", url: "/api/node-agent/instances/inst_routes/stop" });
    while (!calls.includes("adapter:stop")) await new Promise((resolve) => setImmediate(resolve));
    const restarting = app.inject({ method: "POST", url: "/api/node-agent/instances/inst_routes/restart", payload: {} });
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(calls.includes("adapter:restart"), false);
    gate.resolve();
    assert.equal((await stopping).statusCode, 200);
    assert.equal((await restarting).statusCode, 500);
    assert.ok(calls.indexOf("adapter:restart") > calls.indexOf("lifecycle:stop-completed"));
  } finally {
    await app.close();
  }
});

test("per-instance lifecycle queue serializes delete before start", async () => {
  const gate = deferred();
  const { app, calls } = lifecycleRouteHarness({ deleteGate: gate.promise, failStart: true });
  try {
    const deleting = app.inject({ method: "POST", url: "/api/node-agent/instances/inst_routes/delete", payload: { deleteVolumes: true } });
    while (!calls.includes("adapter:delete")) await new Promise((resolve) => setImmediate(resolve));
    const starting = app.inject({ method: "POST", url: "/api/node-agent/instances/inst_routes/start", payload: {} });
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(calls.includes("hook:start"), false);
    gate.resolve();
    assert.equal((await deleting).statusCode, 200);
    assert.equal((await starting).statusCode, 500);
    assert.ok(calls.indexOf("hook:start") > calls.indexOf("recovery:forget"));
  } finally {
    await app.close();
  }
});

test("a rejected lifecycle operation does not poison the per-instance queue", async () => {
  const { app, calls } = lifecycleRouteHarness({ failCancel: true, failStart: true });
  try {
    const stopping = app.inject({ method: "POST", url: "/api/node-agent/instances/inst_routes/stop" });
    const starting = app.inject({ method: "POST", url: "/api/node-agent/instances/inst_routes/start", payload: {} });
    assert.equal((await stopping).statusCode, 500);
    assert.equal((await starting).statusCode, 500);
    assert.equal(calls.includes("hook:start"), true);
  } finally {
    await app.close();
  }
});

test("stop cancels in-flight start, reconcile, and restart before waiting for lifecycle serialization", async (t) => {
  for (const entry of [
    { name: "start", url: "/api/node-agent/instances/inst_routes/start", gateOption: "startGate", enteredOption: "startEntered", activeStatus: 200 },
    { name: "reconcile", url: "/api/node-agent/instances/inst_routes/runtime/reconcile", gateOption: "scheduleGate", enteredOption: "scheduleEntered", activeStatus: 409 },
    { name: "restart", url: "/api/node-agent/instances/inst_routes/restart", gateOption: "restartGate", enteredOption: "restartEntered", activeStatus: 409, isManaged: false },
  ]) {
    await t.test(entry.name, async () => {
      const blocked = deferred();
      const entered = deferred();
      const continuationValues = [];
      let activeCompleted = false;
      let cancelObservedBeforeActiveCompletion = false;
      const options = {
        [entry.gateOption]: blocked.promise,
        [entry.enteredOption]: entered.resolve,
        onCancel: () => {
          cancelObservedBeforeActiveCompletion = !activeCompleted;
          blocked.resolve();
        },
        startContinuationObserved: (value) => continuationValues.push(value),
        isManaged: entry.isManaged,
      };
      const { app, calls } = lifecycleRouteHarness(options);
      try {
        const active = app.inject({ method: "POST", url: entry.url, payload: {} });
        await entered.promise;
        void active.then(() => { activeCompleted = true; });
        const stopping = app.inject({ method: "POST", url: "/api/node-agent/instances/inst_routes/stop" });
        await new Promise((resolve) => setImmediate(resolve));
        assert.equal(calls.includes("convergence:cancel"), true);
        assert.equal(cancelObservedBeforeActiveCompletion, true);
        assert.equal((await active).statusCode, entry.activeStatus);
        assert.equal((await stopping).statusCode, 200);
        if (entry.name === "start") assert.deepEqual(continuationValues, [false]);
        assert.ok(calls.indexOf("convergence:cancel") < calls.indexOf("adapter:stop"));
      } finally {
        blocked.resolve();
        await app.close();
      }
    });
  }
});

test("node-agent app forwards lifecycle cancellation into the start continuation guard", () => {
  const source = fs.readFileSync(path.join(__dirname, "../packages/node-agent/src/app.ts"), "utf8");
  assert.match(source, /start:\s*\(id, shouldContinue, signal\)\s*=>\s*startInstanceWithFailureState\(id, "request", shouldContinue, signal\)/);
  assert.match(source, /if \(!shouldContinue\(\)\) return state\.requireInstance\(id\);/);
  assert.ok(
    source.indexOf("if (!shouldContinue()) return state.requireInstance(id);")
      < source.indexOf("await startNodeInstance(state, runtimeAdapters"),
    "the continuation guard must run before starting the runtime",
  );
});

test("a later stop supersedes a start already queued behind the instance gate", async () => {
  const stopGate = deferred();
  const startQueued = deferred();
  let operationCount = 0;
  const { app, calls } = lifecycleRouteHarness({
    stopGate: stopGate.promise,
    operationEnqueued: () => {
      operationCount += 1;
      if (operationCount === 2) startQueued.resolve();
    },
  });
  try {
    const firstStop = app.inject({ method: "POST", url: "/api/node-agent/instances/inst_routes/stop" });
    while (!calls.includes("adapter:stop")) await new Promise((resolve) => setImmediate(resolve));
    const queuedStart = app.inject({ method: "POST", url: "/api/node-agent/instances/inst_routes/start", payload: {} });
    void queuedStart.then(() => undefined);
    await startQueued.promise;
    const finalStop = app.inject({ method: "POST", url: "/api/node-agent/instances/inst_routes/stop" });
    await new Promise((resolve) => setImmediate(resolve));
    stopGate.resolve();

    assert.equal((await firstStop).statusCode, 409);
    const startResponse = await queuedStart;
    assert.equal(startResponse.statusCode, 409, startResponse.body);
    assert.equal((await finalStop).statusCode, 200);
    assert.equal(calls.includes("hook:start"), false);
  } finally {
    stopGate.resolve();
    await app.close();
  }
});

test("delete re-reads the authoritative instance after cancellation settles", async () => {
  const cancellation = deferred();
  const cancelEntered = deferred();
  let deletedInstance;
  const harness = lifecycleRouteHarness({
    cancelGate: cancellation.promise,
    onCancel: cancelEntered.resolve,
    deleteInstanceObserved: (instance) => { deletedInstance = instance; },
  });
  try {
    const deleting = harness.app.inject({ method: "POST", url: "/api/node-agent/instances/inst_routes/delete", payload: { deleteVolumes: true } });
    await cancelEntered.promise;
    harness.replaceInstance({
      ...harness.baselineInstance,
      runtime: { ...harness.baselineInstance.runtime, port: 45678 },
      updatedAt: "2026-08-02T00:00:01.000Z",
    });
    cancellation.resolve();

    assert.equal((await deleting).statusCode, 200);
    assert.equal(deletedInstance.runtime.port, 45678);
  } finally {
    cancellation.resolve();
    await harness.app.close();
  }
});

test("a cancelled restart commits its runtime identity before stop consumes it", async () => {
  const restart = deferred();
  const restartEntered = deferred();
  let stoppedInstance;
  const harness = lifecycleRouteHarness({
    isManaged: false,
    restartGate: restart.promise,
    restartEntered: restartEntered.resolve,
    restartResult: { runtime: { port: 45679 } },
    onCancel: restart.resolve,
    stopInstanceObserved: (instance) => { stoppedInstance = instance; },
  });
  try {
    const restarting = harness.app.inject({ method: "POST", url: "/api/node-agent/instances/inst_routes/restart", payload: {} });
    await restartEntered.promise;
    const stopping = harness.app.inject({ method: "POST", url: "/api/node-agent/instances/inst_routes/stop" });

    assert.equal((await restarting).statusCode, 409);
    assert.equal((await stopping).statusCode, 200);
    assert.equal(stoppedInstance.runtime.port, 45679);
  } finally {
    restart.resolve();
    await harness.app.close();
  }
});

test("node-agent lifecycle responses negotiate built-in provider selections", async () => {
  const harness = lifecycleRouteHarness({ runtimeType: "kubernetes" });
  const selection = { builtinProvider: "openai", modelName: "gpt-5", modelUpstreamName: "gpt-5" };
  harness.replaceInstance({
    ...harness.baselineInstance,
    aiSessions: {
      runningCount: 1,
      waitingCount: 0,
      staleCount: 0,
      sessions: [{
        id: "session_lifecycle_builtin",
        agent: "codex",
        creationSource: "app-session",
        providerSessionId: "thread-lifecycle-builtin",
        status: "running",
        phase: "thinking",
        startedAt: "2026-08-02T00:00:00.000Z",
        updatedAt: "2026-08-02T00:00:00.000Z",
        modelSelection: selection,
      }],
      updatedAt: "2026-08-02T00:00:00.000Z",
    },
  });
  try {
    const legacy = await harness.app.inject({ method: "POST", url: "/api/node-agent/instances/inst_routes/restart", payload: {} });
    assert.equal(legacy.statusCode, 202);
    assert.equal(legacy.json().data.aiSessions.sessions[0].modelSelection, undefined);

    const optedIn = await harness.app.inject({
      method: "POST",
      url: "/api/node-agent/instances/inst_routes/restart",
      payload: {},
      headers: { [INSTANCE_BUILTIN_PROVIDERS_HEADER]: "openai" },
    });
    assert.equal(optedIn.statusCode, 202);
    assert.deepEqual(optedIn.json().data.aiSessions.sessions[0].modelSelection, selection);
  } finally {
    await harness.app.close();
  }
});

test("instance operation intents invalidate continuations without waiting for the queue", async () => {
  const operations = new InstanceOperationGate();
  const initial = operations.intent("inst_intent");
  assert.equal(operations.isIntentCurrent("inst_intent", initial), true);

  const destructive = operations.invalidate("inst_intent");
  assert.equal(operations.isIntentCurrent("inst_intent", initial), false);
  assert.equal(operations.isIntentCurrent("inst_intent", destructive), true);

  operations.clearIntent("inst_intent");
  assert.equal(operations.isIntentCurrent("inst_intent", destructive), false);
});

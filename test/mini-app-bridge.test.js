const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const ts = require("typescript");
const { registerWorkspaceRequire } = require("./workspace-require.js");

registerWorkspaceRequire();
require.extensions[".ts"] = (module, filename) => {
  const output = ts.transpileModule(fs.readFileSync(filename, "utf8"), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, esModuleInterop: true, allowSyntheticDefaultImports: true },
    fileName: filename,
  });
  module._compile(output.outputText, filename);
};

const { MiniAppPackageStore } = require("../packages/controlled-instance/src/mini-apps/package-store.ts");
const { MiniAppBridgeController } = require("../packages/controlled-instance/src/mini-apps/bridge.ts");
const { MINI_APP_BRIDGE_FILE_MAX_BYTES, MINI_APP_SCRIPT_MAX_CONCURRENT_RUNS, MiniAppBridgeAiSessionCreateInputSchema } = require("@task-handoff/protocol/mini-app-internal");

const timestamp = "2026-11-26T00:00:00.000Z";
const actorRef = "actor_0000000001";
const appId = "mini_app_0000000000001";
const contract = JSON.parse(fs.readFileSync(path.join(__dirname, "fixtures/mini-app-contracts/private-boundary.json"), "utf8"));

function fixtureSession(overrides = {}) {
  return {
    id: "ai_story_one",
    agent: "codex",
    creationSource: "ai-session",
    storyId: "story_one",
    title: "One",
    cwd: "",
    status: "completed",
    phase: "completed",
    startedAt: timestamp,
    updatedAt: timestamp,
    turns: [{
      id: "turn_one",
      providerTurnId: "provider_turn_one",
      status: "completed",
      phase: "completed",
      startedAt: timestamp,
      updatedAt: timestamp,
      completedAt: timestamp,
    }],
    ...overrides,
  };
}

function fixture(t, options = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "task-handoff-mini-app-bridge-"));
  const workspace = path.join(root, "workspace");
  fs.mkdirSync(path.join(workspace, "subdir"), { recursive: true });
  fs.writeFileSync(path.join(workspace, "hello.txt"), "hello from workspace");
  fs.writeFileSync(path.join(workspace, "subdir", "nested.txt"), "nested");
  fs.writeFileSync(path.join(workspace, "invalid.bin"), Buffer.from([0xff, 0xfe]));
  fs.writeFileSync(path.join(workspace, "large.txt"), Buffer.alloc(MINI_APP_BRIDGE_FILE_MAX_BYTES + 1, 0x61));
  const outside = path.join(root, "outside.txt");
  fs.writeFileSync(outside, "outside");
  fs.symlinkSync(outside, path.join(workspace, "escape.txt"));
  fs.symlinkSync(path.join(workspace, "hello.txt"), path.join(workspace, "inside-link.txt"));

  const fixturePackages = path.join(__dirname, "fixtures/mini-app-packages");
  const frontendDir = options.frontendDir || path.join(fixturePackages, "frontend");
  const instanceDir = options.instanceDir === null
    ? undefined
    : options.instanceDir || path.join(fixturePackages, "instance");
  const store = new MiniAppPackageStore(path.join(root, "store"));
  const prepared = store.prepareRevision({
    revision: 3,
    frontendDir,
    ...(instanceDir ? { instanceDir } : {}),
  });
  const sessions = [
    fixtureSession({ cwd: path.join(workspace, "subdir") }),
    fixtureSession({ id: "ai_other_story", storyId: "story_two", title: "Other" }),
    fixtureSession({ id: "ai_subagent", lineage: { kind: "subagent", parentProviderSessionId: "provider_parent" }, storyId: "story_one", title: "Child" }),
  ];
  const createInputs = [];
  const created = new Map();
  const now = options.now || (() => new Date(Date.parse(timestamp) + 1_000));
  const controller = new MiniAppBridgeController({
    instanceId: "instance_one",
    store,
    workspaceRoot: workspace,
    now,
    ttlMs: options.ttlMs,
    aiSessions: {
      list: () => sessions,
      get: (id) => sessions.find((session) => session.id === id),
    },
    aiSessionCreate: {
      async create(input) {
        createInputs.push(input);
        const existing = created.get(input.clientRequestId);
        if (existing) return { disposition: "already-created", aiSessionId: existing };
        created.set(input.clientRequestId, "ai_created_one");
        return { disposition: "created", aiSessionId: "ai_created_one" };
      },
    },
    aiSessionTimeline: {
      async turnTimeline(sessionId, turnId) {
        return {
          items: [
            { id: "user_item", turnId, type: "user-message", text: "hello timeline" },
            { id: "ai_item", turnId, type: "ai-message", text: "a".repeat(40) },
          ],
        };
      },
    },
    scriptExecution: options.scriptExecution,
  });
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return { controller, prepared, workspace, createInputs, root, store };
}

function scriptFrontend(t, { capabilities = ["workspace.file.read", "script.execute"], scripts } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "task-handoff-mini-app-frontend-"));
  fs.cpSync(path.join(__dirname, "fixtures/mini-app-packages/frontend"), dir, { recursive: true });
  const manifestPath = path.join(dir, "mini-app.json");
  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  manifest.capabilities = capabilities;
  if (scripts !== undefined) manifest.scripts = scripts;
  fs.writeFileSync(manifestPath, JSON.stringify(manifest));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

function start(controller, prepared, overrides = {}) {
  return controller.start({
    sessionId: "bridge_one",
    actorRef,
    appId,
    viewId: "view_one",
    revision: 3,
    frontendDigest: prepared.frontend.ref.digest,
    ...(prepared.instance ? { instanceDigest: prepared.instance.ref.digest } : {}),
    storyId: "story_one",
    ...overrides,
  });
}

function binding(prepared, overrides = {}) {
  return {
    sessionId: "bridge_one",
    actorRef,
    appId,
    viewId: "view_one",
    revision: 3,
    frontendDigest: prepared.frontend.ref.digest,
    ...(prepared.instance ? { instanceDigest: prepared.instance.ref.digest } : {}),
    storyId: "story_one",
    ...overrides,
  };
}

function bridgeCode(code) {
  return (error) => error && error.code === code;
}

function contractCase(id) {
  const entry = contract.bridge.authorizationCases.find((candidate) => candidate.id === id);
  assert.ok(entry, `missing Bridge contract case ${id}`);
  return entry;
}

function assertContractError(id, operation) {
  const expected = contractCase(id);
  assert.throws(operation, (error) => error?.code === expected.expectedCode && error?.statusCode === expected.status);
}

test("mini-app Bridge authorization errors stay frozen by the shared contract", (t) => {
  const { controller, prepared } = fixture(t);
  start(controller, prepared);

  assertContractError("file-path-escape", () => controller.readFile(binding(prepared), { path: contractCase("file-path-escape").value }));
  assertContractError("file-symlink", () => controller.readFile(binding(prepared), { path: contractCase("file-symlink").value }));
  assertContractError("file-too-large", () => controller.readFile(binding(prepared), { path: contractCase("file-too-large").value }));
  for (const id of ["actor-changed", "view-changed", "revision-changed", "frontend-digest-changed", "app-changed"]) {
    const entry = contractCase(id);
    assertContractError(id, () => controller.readFile(binding(prepared, { [entry.change]: entry.value }), { path: "hello.txt" }));
  }
  for (const id of ["other-story-session", "subagent-session"]) {
    assertContractError(id, () => controller.readAiSession(binding(prepared), { sessionId: contractCase(id).value }));
  }
  assertContractError("session-rebind", () => start(controller, prepared, { viewId: contractCase("session-rebind").value }));

  let now = new Date(timestamp);
  const expiring = fixture(t, { now: () => now, ttlMs: 1_000 });
  start(expiring.controller, expiring.prepared);
  now = new Date(Date.parse(timestamp) + 1_001);
  assertContractError("session-expired", () => expiring.controller.readFile(binding(expiring.prepared), { path: "hello.txt" }));
});

test("mini-app Bridge enforces package, actor, view, Story, and workspace boundaries", async (t) => {
  const { controller, prepared, workspace, createInputs } = fixture(t);
  const session = start(controller, prepared);
  assert.equal(session.instanceId, "instance_one");
  assert.equal(session.workspaceId, "primary");
  assert.deepEqual(session.capabilities, { fileRead: true, aiSessionRead: true, aiSessionCreate: true, scriptExecute: false });
  assert.equal(JSON.stringify(session).includes(workspace), false);
  assert.equal("actorRef" in session, false);
  assert.equal("workspaceRoot" in session, false);

  const file = controller.readFile(binding(prepared), { path: "hello.txt" });
  assert.equal(file.content, "hello from workspace");
  assert.equal(file.encoding, "utf8");
  assert.match(file.digest, /^sha256:[a-f0-9]{64}$/);
  assert.deepEqual(controller.readFile(binding(prepared), { path: "subdir/nested.txt" }).content, "nested");
  assert.equal(controller.readFile(binding(prepared), { path: "invalid.bin", encoding: "base64" }).content, Buffer.from([0xff, 0xfe]).toString("base64"));

  assert.throws(() => controller.readFile(binding(prepared), { path: "../outside.txt" }), bridgeCode("bridge_path_forbidden"));
  assert.throws(() => controller.readFile(binding(prepared), { path: "escape.txt" }), bridgeCode("bridge_path_forbidden"));
  assert.throws(() => controller.readFile(binding(prepared), { path: "inside-link.txt" }), bridgeCode("bridge_path_forbidden"));
  assert.throws(() => controller.readFile(binding(prepared), { path: "large.txt" }), bridgeCode("bridge_file_too_large"));
  assert.throws(() => controller.readFile(binding(prepared), { path: "invalid.bin" }), bridgeCode("bridge_file_not_utf8"));
  assert.throws(() => controller.readFile(binding(prepared), { path: "missing.txt" }), (error) => error.code === "bridge_file_not_found" && error.statusCode === 404);
  assert.throws(() => controller.readFile(binding(prepared, { actorRef: "actor_0000000002" }), { path: "hello.txt" }), bridgeCode("bridge_capability_denied"));
  assert.throws(() => controller.readFile(binding(prepared, { viewId: "view_two" }), { path: "hello.txt" }), bridgeCode("bridge_revision_mismatch"));
  assert.throws(() => controller.readFile(binding(prepared, { revision: 4 }), { path: "hello.txt" }), bridgeCode("bridge_revision_mismatch"));
  assert.throws(() => controller.readFile(binding(prepared, { frontendDigest: `sha256:${"0".repeat(64)}` }), { path: "hello.txt" }), bridgeCode("bridge_revision_mismatch"));
  assert.throws(() => controller.readFile(binding(prepared, { appId: "mini_app_0000000000002" }), { path: "hello.txt" }), bridgeCode("bridge_revision_mismatch"));

  const list = controller.listAiSessions(binding(prepared), { page: 1, pageSize: 20 });
  assert.deepEqual(list.sessions.map((entry) => entry.id), ["ai_story_one"]);
  const read = controller.readAiSession(binding(prepared), { sessionId: "ai_story_one" });
  assert.equal(read.cwd, "subdir");
  assert.equal(JSON.stringify(read).includes(workspace), false);
  assert.throws(() => controller.readAiSession(binding(prepared), { sessionId: "ai_other_story" }), bridgeCode("bridge_ai_session_forbidden"));
  assert.throws(() => controller.readAiSession(binding(prepared), { sessionId: "ai_subagent" }), bridgeCode("bridge_ai_session_forbidden"));

  const turn = await controller.readAiSessionTurn(binding(prepared), {
    sessionId: "ai_story_one",
    turnId: "provider_turn_one",
    page: 1,
    pageSize: 20,
    maxTextChars: 8,
  });
  assert.equal(turn.turnId, "turn_one");
  assert.equal(turn.items[0].text, "hello ti");
  assert.equal(turn.items[1].text, "aaaaaaaa");

  const createInput = { clientRequestId: "create_one", message: "Create a session", agent: "codex", permissionMode: "ask" };
  const created = await controller.createAiSession(binding(prepared), createInput);
  assert.deepEqual(created, { disposition: "created", aiSessionId: "ai_created_one" });
  assert.equal(createInputs[0].storyId, "story_one");
  assert.equal(createInputs[0].cwd, fs.realpathSync(workspace));
  const alreadyCreated = await controller.createAiSession(binding(prepared), createInput);
  assert.deepEqual(alreadyCreated, { disposition: "already-created", aiSessionId: "ai_created_one" });
  assert.equal(JSON.stringify(created).includes(workspace), false);
  const createCallsBeforeRejected = createInputs.length;
  for (const permissionMode of ["auto-review", "full-access"]) {
    assert.equal(MiniAppBridgeAiSessionCreateInputSchema.safeParse({ ...createInput, permissionMode }).success, false);
    await assert.rejects(() => controller.createAiSession(binding(prepared), { ...createInput, permissionMode }));
  }
  assert.equal(createInputs.length, createCallsBeforeRejected);

  assert.equal(controller.close(binding(prepared)), true);
  assert.throws(() => controller.readFile(binding(prepared), { path: "hello.txt" }), bridgeCode("bridge_session_not_found"));
});

test("mini-app Bridge expires server-side sessions and rejects rebound IDs", (t) => {
  let now = new Date(timestamp);
  const { controller, prepared } = fixture(t, { now: () => now, ttlMs: 1_000 });
  start(controller, prepared);
  assert.throws(() => start(controller, prepared, { viewId: "view_two" }), bridgeCode("bridge_session_conflict"));
  now = new Date(Date.parse(timestamp) + 1_001);
  assert.throws(() => controller.readFile(binding(prepared), { path: "hello.txt" }), bridgeCode("bridge_session_not_found"));
  assert.equal(controller.close(binding(prepared)), false);
});

test("mini-app Bridge returns script runs immediately and keeps request idempotency", async (t) => {
  const pending = deferred();
  const calls = [];
  const scriptExecution = {
    available: true,
    async run(request) {
      calls.push(request);
      return pending.promise;
    },
  };
  const frontendDir = scriptFrontend(t);
  const { controller, prepared } = fixture(t, { frontendDir, scriptExecution });
  const session = start(controller, prepared);
  assert.equal(session.capabilities.scriptExecute, true);

  const input = { clientRequestId: "run_once", scriptId: "run-checks", input: { profile: "strict" } };
  const first = await controller.executeScript(binding(prepared), input);
  assert.equal(first.status, "running");
  assert.match(first.runId, /^mini_app_run_/);
  assert.equal(calls.length, 1);

  const retry = await controller.executeScript(binding(prepared), input);
  assert.equal(retry.runId, first.runId);
  assert.equal(calls.length, 1);
  await assert.rejects(
    controller.executeScript(binding(prepared), { ...input, input: { profile: "other" } }),
    bridgeCode("bridge_script_run_conflict"),
  );
  await assert.rejects(
    controller.executeScript(binding(prepared), { clientRequestId: "run_second", scriptId: "run-checks", input: { profile: "other" } }),
    bridgeCode("bridge_script_busy"),
  );

  pending.resolve({
    status: "succeeded",
    output: { ok: true },
    stdout: "done\n",
    stderr: "",
    outputBytes: 6,
    outputTruncated: false,
  });
  await pending.promise;
  await new Promise((resolve) => setImmediate(resolve));
  const completed = await controller.readScriptRun(binding(prepared), { runId: first.runId });
  assert.equal(completed.status, "succeeded");
  assert.deepEqual(completed.output, { ok: true });
  assert.equal(completed.stdout, "done\n");
});

test("mini-app Bridge resumes completed and running script runs after Bridge sessions are recreated", async (t) => {
  const pending = deferred();
  let calls = 0;
  const scriptExecution = { available: true, run: () => { calls += 1; return pending.promise; } };
  const frontendDir = scriptFrontend(t);
  const { controller, prepared, store } = fixture(t, { frontendDir, scriptExecution });
  start(controller, prepared);
  const run = await controller.executeScript(binding(prepared), {
    clientRequestId: "run_reconnect",
    scriptId: "run-checks",
    input: { profile: "strict" },
  });
  assert.equal(controller.close(binding(prepared)), true);

  const resumedBinding = binding(prepared, { sessionId: "bridge_two", viewId: "view_two" });
  start(controller, prepared, { sessionId: "bridge_two", viewId: "view_two" });
  assert.equal((await controller.readScriptRun(resumedBinding, { runId: run.runId })).status, "running");

  pending.resolve({
    status: "succeeded",
    output: { ok: true },
    stdout: "",
    stderr: "",
    outputBytes: 0,
    outputTruncated: false,
  });
  await pending.promise;
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal((await controller.readScriptRun(resumedBinding, { runId: run.runId })).status, "succeeded");
  const replayed = await controller.executeScript(resumedBinding, {
    clientRequestId: "run_reconnect",
    scriptId: "run-checks",
    input: { profile: "strict" },
  });
  assert.equal(replayed.runId, run.runId);
  assert.equal(calls, 1);
});

test("mini-app Bridge keeps file and AI Session access independent from script execution", async (t) => {
  const frontendDir = scriptFrontend(t, {
    capabilities: ["workspace.file.read", "ai-session.read", "ai-session.create", "script.execute"],
    scripts: [],
  });
  const { controller, prepared } = fixture(t, {
    frontendDir,
    instanceDir: null,
    scriptExecution: {
      available: true,
      run: async () => ({ status: "succeeded", output: { ok: true }, stdout: "", stderr: "", outputBytes: 0, outputTruncated: false }),
    },
  });
  const session = start(controller, prepared);
  assert.deepEqual(session.capabilities, {
    fileRead: true,
    aiSessionRead: true,
    aiSessionCreate: true,
    scriptExecute: false,
  });
  assert.equal("instanceDigest" in session, false);
  await assert.rejects(
    controller.executeScript(binding(prepared), {
      clientRequestId: "no_instance_package",
      scriptId: "run-checks",
      input: { profile: "strict" },
    }),
    bridgeCode("bridge_capability_denied"),
  );
});

test("mini-app Bridge scopes script runs by operator, App, revision, and instance digest", async (t) => {
  const pending = deferred();
  const scriptExecution = { available: true, run: () => pending.promise };
  const frontendDir = scriptFrontend(t);
  const { controller, prepared, store } = fixture(t, { frontendDir, scriptExecution });
  start(controller, prepared);
  const run = await controller.executeScript(binding(prepared), {
    clientRequestId: "run_scope",
    scriptId: "run-checks",
    input: { profile: "strict" },
  });

  const cases = [
    { sessionId: "bridge_actor", actorRef: "actor_0000000002" },
    { sessionId: "bridge_app", appId: "mini_app_0000000000002" },
    { sessionId: "bridge_revision", revision: 4 },
  ];
  for (const overrides of cases) {
    start(controller, prepared, overrides);
    await assert.rejects(
      controller.readScriptRun(binding(prepared, overrides), { runId: run.runId }),
      bridgeCode("bridge_script_run_not_found"),
    );
  }
  const alternateInstance = fs.mkdtempSync(path.join(os.tmpdir(), "task-handoff-mini-app-instance-"));
  fs.cpSync(path.join(__dirname, "fixtures/mini-app-packages/instance"), alternateInstance, { recursive: true });
  fs.appendFileSync(path.join(alternateInstance, "scripts/run-checks.js"), "\n// alternate instance digest\n");
  const alternatePrepared = store.prepareRevision({ revision: 4, frontendDir, instanceDir: alternateInstance });
  const alternateBinding = binding(alternatePrepared, { sessionId: "bridge_digest", revision: 4 });
  start(controller, alternatePrepared, { sessionId: "bridge_digest", revision: 4 });
  await assert.rejects(
    controller.readScriptRun(alternateBinding, { runId: run.runId }),
    bridgeCode("bridge_script_run_not_found"),
  );
  fs.rmSync(alternateInstance, { recursive: true, force: true });
  pending.resolve({ status: "succeeded", output: { ok: true }, stdout: "", stderr: "", outputBytes: 0, outputTruncated: false });
  await pending.promise;
});

test("mini-app Bridge only executes scripts declared by the bound frontend", async (t) => {
  const scriptExecution = { available: true, run: async () => ({ status: "succeeded", output: { ok: true }, stdout: "", stderr: "", outputBytes: 0, outputTruncated: false }) };
  const frontendDir = scriptFrontend(t, { scripts: [] });
  const { controller, prepared } = fixture(t, { frontendDir, scriptExecution });
  start(controller, prepared);
  await assert.rejects(
    controller.executeScript(binding(prepared), { clientRequestId: "hidden", scriptId: "run-checks", input: { profile: "strict" } }),
    bridgeCode("bridge_script_not_found"),
  );
});

test("mini-app Bridge validates script input and output schemas", async (t) => {
  let output = { ok: true };
  const scriptExecution = { available: true, run: async () => ({ status: "succeeded", output, stdout: "", stderr: "", outputBytes: 0, outputTruncated: false }) };
  const frontendDir = scriptFrontend(t);
  const { controller, prepared } = fixture(t, { frontendDir, scriptExecution });
  start(controller, prepared);

  await assert.rejects(
    controller.executeScript(binding(prepared), { clientRequestId: "bad_input", scriptId: "run-checks", input: {} }),
    bridgeCode("bridge_script_input_invalid"),
  );
  output = { ok: "yes" };
  const run = await controller.executeScript(binding(prepared), {
    clientRequestId: "bad_output",
    scriptId: "run-checks",
    input: { profile: "strict" },
  });
  await new Promise((resolve) => setImmediate(resolve));
  const completed = await controller.readScriptRun(binding(prepared), { runId: run.runId });
  assert.equal(completed.status, "failed");
  assert.equal(completed.error.code, "script_output_invalid");
});

test("mini-app Bridge keeps completed runs across session expiry and enforces the instance concurrency limit", async (t) => {
  let now = new Date(timestamp);
  const pending = [];
  const scriptExecution = {
    available: true,
    run(request) {
      const requestPending = deferred();
      pending.push({ request, requestPending });
      return requestPending.promise;
    },
  };
  const frontendDir = scriptFrontend(t);
  const { controller, prepared } = fixture(t, { frontendDir, scriptExecution, now: () => now, ttlMs: 1_000 });
  start(controller, prepared);
  const run = await controller.executeScript(binding(prepared), {
    clientRequestId: "run_expiry",
    scriptId: "run-checks",
    input: { profile: "strict" },
  });
  pending[0].requestPending.resolve({ status: "succeeded", output: { ok: true }, stdout: "", stderr: "", outputBytes: 0, outputTruncated: false });
  await pending[0].requestPending.promise;
  await new Promise((resolve) => setImmediate(resolve));

  now = new Date(Date.parse(timestamp) + 2_000);
  const resumedBinding = binding(prepared, { sessionId: "bridge_after_expiry" });
  start(controller, prepared, { sessionId: "bridge_after_expiry" });
  assert.equal((await controller.readScriptRun(resumedBinding, { runId: run.runId })).status, "succeeded");

  const otherApps = Array.from({ length: MINI_APP_SCRIPT_MAX_CONCURRENT_RUNS + 1 }, (_, index) => ({
    sessionId: `bridge_busy_${index}`,
    appId: `mini_app_00000000000${index + 2}`,
  }));
  for (const overrides of otherApps.slice(0, MINI_APP_SCRIPT_MAX_CONCURRENT_RUNS)) {
    start(controller, prepared, overrides);
    await controller.executeScript(binding(prepared, overrides), {
      clientRequestId: `busy_${overrides.appId}`,
      scriptId: "run-checks",
      input: { profile: "strict" },
    });
  }
  const saturated = otherApps[MINI_APP_SCRIPT_MAX_CONCURRENT_RUNS];
  start(controller, prepared, saturated);
  await assert.rejects(
    controller.executeScript(binding(prepared, saturated), {
      clientRequestId: "busy_saturated",
      scriptId: "run-checks",
      input: { profile: "strict" },
    }),
    bridgeCode("bridge_script_busy"),
  );
  for (const { requestPending } of pending.slice(1)) {
    requestPending.resolve({ status: "succeeded", output: { ok: true }, stdout: "", stderr: "", outputBytes: 0, outputTruncated: false });
  }
  await Promise.all(pending.slice(1).map(({ requestPending }) => requestPending.promise));
});

test("mini-app Bridge does not advertise script execution without isolation", async (t) => {
  const frontendDir = scriptFrontend(t);
  const { controller, prepared } = fixture(t, { frontendDir, scriptExecution: { available: false, run: async () => { throw new Error("unavailable"); } } });
  const session = start(controller, prepared);
  assert.equal(session.capabilities.scriptExecute, false);
  await assert.rejects(
    controller.executeScript(binding(prepared), { clientRequestId: "unavailable", scriptId: "run-checks", input: { profile: "strict" } }),
    bridgeCode("bridge_capability_denied"),
  );
});

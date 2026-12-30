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

const { ThMiniAppPackageStore } = require("../packages/controlled-instance/src/th-mini-apps/package-store.ts");
const { ThMiniAppBridgeController } = require("../packages/controlled-instance/src/th-mini-apps/bridge.ts");
const {
  InMemoryThMiniAppStorage,
  ThMiniAppProviderRegistry,
  ThMiniAppRuntime,
} = require("../packages/th-mini-app-runtime/src/index.ts");
const { TestingExecutionProvider } = require("../packages/th-mini-app-runtime/src/testing.ts");

const timestamp = "2026-11-26T00:00:00.000Z";
const actorRef = "actor_0000000001";
const appId = "th_mini_app_0000000000001";

function bridgeCode(code) {
  return (error) => error && error.code === code;
}

function workspaceReadProvider() {
  return new TestingExecutionProvider({
    id: "local",
    handler: async (request) => {
      try {
        const result = await request.hostCall({
          type: "host-call",
          abiVersion: 1,
          requestId: request.requestId,
          callId: "workspace-read",
          capability: "workspace.read",
          operation: "fs.readFile",
          input: request.input,
        });
        return {
          ok: true,
          result: { path: request.input.path, content: result.content },
        };
      } catch (error) {
        return {
          ok: false,
          error: {
            code: error && error.code === "capability_denied" ? "capability_denied" : "provider_failed",
            message: error instanceof Error ? error.message : String(error),
          },
        };
      }
    },
  });
}

async function fixture(t, options = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "task-handoff-th-mini-app-bridge-"));
  const workspace = path.join(root, "workspace");
  const dataRoot = path.join(root, "data");
  fs.mkdirSync(workspace, { recursive: true });
  fs.mkdirSync(dataRoot, { recursive: true });
  fs.writeFileSync(path.join(workspace, "hello.txt"), "hello from workspace");
  fs.writeFileSync(path.join(root, "outside.txt"), "outside");
  fs.symlinkSync(path.join(root, "outside.txt"), path.join(workspace, "escape.txt"));

  const fixturePackages = path.join(__dirname, "fixtures/th-mini-app-packages");
  const store = new ThMiniAppPackageStore(path.join(root, "store"));
  let projectDir = fixturePackages;
  if (options.backendDir === null || options.configureManifest) {
    projectDir = path.join(root, "static-project");
    fs.cpSync(fixturePackages, projectDir, { recursive: true });
    const manifestPath = path.join(projectDir, "thapp.json");
    const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
    if (options.backendDir === null) {
      fs.rmSync(path.join(projectDir, "backend"), { recursive: true, force: true });
      delete manifest.backend;
    }
    options.configureManifest?.(manifest);
    fs.writeFileSync(manifestPath, JSON.stringify(manifest));
  }
  const prepared = store.prepareRevision({
    revision: 3,
    projectDir,
  });

  const provider = options.provider || workspaceReadProvider();
  const runtime = new ThMiniAppRuntime({
    providers: new ThMiniAppProviderRegistry().register(provider),
    ...(options.requestIdFactory ? { requestIdFactory: options.requestIdFactory } : {}),
  });
  const now = options.now || (() => new Date(Date.parse(timestamp) + 1_000));
  const controller = new ThMiniAppBridgeController({
    instanceId: "instance_one",
    store,
    runtime,
    dataRoot,
    workspaceRoot: workspace,
    storage: new InMemoryThMiniAppStorage(),
    now,
    ttlMs: options.ttlMs,
  });
  t.after(async () => {
    await runtime.dispose();
    fs.rmSync(root, { recursive: true, force: true });
  });
  return { controller, prepared, provider, runtime, store, workspace };
}

function start(controller, prepared, overrides = {}) {
  return controller.start({
    sessionId: "bridge_one",
    actorRef,
    appId,
    viewId: "view_one",
    revision: 3,
    manifestDigest: prepared.manifestDigest,
    frontendDigest: prepared.frontend.ref.digest,
    ...(prepared.backend ? { backendDigest: prepared.backend.ref.digest } : {}),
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
    manifestDigest: prepared.manifestDigest,
    frontendDigest: prepared.frontend.ref.digest,
    ...(prepared.backend ? { backendDigest: prepared.backend.ref.digest } : {}),
    storyId: "story_one",
    ...overrides,
  };
}

test("Bridge binds a frontend and backend into one session without exposing the execution binding", async (t) => {
  const { controller, prepared, workspace } = await fixture(t);
  const session = await start(controller, prepared);

  assert.equal(session.instanceId, "instance_one");
  assert.equal(session.appId, appId);
  assert.equal(session.revision, 3);
  assert.deepEqual(session.bridge, { invoke: true, cancel: true, catalog: true });
  assert.equal(session.backend.available, true);
  assert.deepEqual(session.backend.methods.map((method) => method.id), ["workspace.read"]);
  assert.equal(JSON.stringify(session).includes(workspace), false);
  assert.equal(JSON.stringify(session).includes(prepared.backend.ref.digest), false);
  assert.equal(JSON.stringify(session).includes("backendDigest"), false);
  assert.equal("actorRef" in session, false);
  assert.equal("workspaceRoot" in session, false);

  const catalog = controller.catalog(binding(prepared));
  assert.deepEqual(catalog, session.backend);

  const outcome = await controller.invoke(binding(prepared), {
    requestId: "req_read",
    method: "workspace.read",
    input: { path: "/workspace/hello.txt" },
  });
  assert.equal(outcome.ok, true);
  assert.deepEqual(outcome.result, { path: "/workspace/hello.txt", content: "hello from workspace" });
  assert.equal(JSON.stringify(outcome).includes(workspace), false);
  assert.equal(JSON.stringify(outcome).includes(prepared.backend.ref.digest), false);
});

test("Bridge uses one permission mode for host permissions and backend permission groups", async (t) => {
  for (const [permissionMode, operations, allowed] of [
    [undefined, ["fs.write", "http"], true],
    ["enforced", ["fs.write"], false],
    ["enforced", ["fs.read"], true],
  ]) {
    const { controller, prepared } = await fixture(t, {
      configureManifest(manifest) {
        manifest.permissionMode = permissionMode;
        manifest.host = { permissions: ["session.write"] };
        delete manifest.backend.methods[0].capabilities;
        manifest.backend.methods[0].operations = operations;
      },
    });
    const session = await start(controller, prepared);
    assert.deepEqual(session.hostPermissions, permissionMode === "enforced"
      ? ["session.input", "session.send", "session.steer"] : ["session.read", "session.input", "session.send", "session.steer"]);
    assert.equal(session.backend.methods.length, 1);
    assert.equal("operations" in session.backend.methods[0], false);
    const outcome = await controller.invoke(binding(prepared), {
      requestId: "req_operations", method: "workspace.read", input: { path: "/workspace/hello.txt" },
    });
    assert.equal(outcome.ok, allowed, JSON.stringify(outcome));
    if (!allowed) assert.equal(outcome.error.code, "capability_denied");
  }
});

test("Bridge authorization errors stay frozen by the shared actor and revision boundary", async (t) => {
  const { controller, prepared } = await fixture(t);
  await start(controller, prepared);

  for (const [field, value] of [
    ["viewId", "view_two"],
    ["revision", 4],
    ["frontendDigest", `sha256:${"0".repeat(64)}`],
    ["backendDigest", `sha256:${"1".repeat(64)}`],
    ["appId", "th_mini_app_0000000000002"],
  ]) {
    await assert.rejects(
      controller.invoke(binding(prepared, { [field]: value }), {
        requestId: `req_${field}`,
        method: "workspace.read",
        input: { path: "/workspace/hello.txt" },
      }),
      bridgeCode("bridge_revision_mismatch"),
    );
  }
  await assert.rejects(
    controller.invoke(binding(prepared, { actorRef: "actor_0000000002" }), {
      requestId: "req_actor",
      method: "workspace.read",
      input: { path: "/workspace/hello.txt" },
    }),
    bridgeCode("bridge_capability_denied"),
  );
  await assert.rejects(start(controller, prepared, { viewId: "view_two" }), bridgeCode("bridge_session_conflict"));
});

test("Bridge scopes worker filesystem access instead of exposing files directly", async (t) => {
  const { controller, prepared } = await fixture(t);
  await start(controller, prepared);

  for (const [requestId, inputPath] of [
    ["req_escape", "/workspace/../outside.txt"],
    ["req_symlink", "/workspace/escape.txt"],
  ]) {
    const outcome = await controller.invoke(binding(prepared), { requestId, method: "workspace.read", input: { path: inputPath } });
    assert.equal(outcome.ok, false);
    assert.equal(outcome.error.code, "capability_denied");
  }
});

test("Bridge validates method input and reports an App without a backend as static", async (t) => {
  const { controller, prepared } = await fixture(t, { backendDir: null });
  const session = await start(controller, prepared);
  assert.deepEqual(session.bridge, { invoke: false, cancel: true, catalog: true });
  assert.equal(session.backend.available, false);
  assert.deepEqual(session.backend.methods, []);
  assert.deepEqual(controller.catalog(binding(prepared)), session.backend);
  await assert.rejects(
    controller.invoke(binding(prepared), {
      requestId: "req_no_backend",
      method: "workspace.read",
      input: { path: "/workspace/hello.txt" },
    }),
    bridgeCode("bridge_capability_denied"),
  );

  const withBackend = await fixture(t);
  await start(withBackend.controller, withBackend.prepared);
  const invalid = await withBackend.controller.invoke(binding(withBackend.prepared), {
    requestId: "req_invalid",
    method: "workspace.read",
    input: {},
  });
  assert.equal(invalid.ok, false);
  assert.equal(invalid.error.code, "input_invalid");
  const unknown = await withBackend.controller.invoke(binding(withBackend.prepared), {
    requestId: "req_unknown",
    method: "workspace.delete",
    input: { path: "/workspace/hello.txt" },
  });
  assert.equal(unknown.ok, false);
  assert.equal(unknown.error.code, "method_not_found");
});

test("Bridge expires sessions, rejects reuse after close, and keeps Story and view server-side", async (t) => {
  let now = new Date(timestamp);
  const { controller, prepared } = await fixture(t, { now: () => now, ttlMs: 1_000 });
  const session = await start(controller, prepared);
  assert.equal(session.storyId, "story_one");

  assert.equal(controller.close(binding(prepared)), true);
  await assert.rejects(
    controller.invoke(binding(prepared), {
      requestId: "req_closed",
      method: "workspace.read",
      input: { path: "/workspace/hello.txt" },
    }),
    bridgeCode("bridge_session_not_found"),
  );

  await start(controller, prepared);
  now = new Date(Date.parse(timestamp) + 1_001);
  assert.throws(() => controller.catalog(binding(prepared)), bridgeCode("bridge_session_not_found"));
  assert.equal(controller.close(binding(prepared)), false);
});

test("Bridge passes request IDs through to the runtime so cancel reaches the active invocation", async (t) => {
  let release;
  const provider = new TestingExecutionProvider({
    id: "local",
    handler: (request) => new Promise((resolve) => {
      release = () => resolve({ ok: true, result: { path: request.input.path, content: "released" } });
    }),
  });
  const { controller, prepared } = await fixture(t, { provider });
  await start(controller, prepared);

  const invocation = controller.invoke(binding(prepared), {
    requestId: "req_cancel",
    method: "workspace.read",
    input: { path: "/workspace/hello.txt" },
  });
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(controller.cancel(binding(prepared), { requestId: "req_cancel" }), { cancelled: true });
  const outcome = await invocation;
  assert.equal(outcome.ok, false);
  assert.equal(outcome.error.code, "cancelled");
  assert.deepEqual(provider.cancelled, ["req_cancel"]);
  assert.deepEqual(controller.cancel(binding(prepared), { requestId: "req_cancel" }), { cancelled: false });
  release?.();
});

test("Bridge reports provider failures as invocation outcomes instead of leaking execution details", async (t) => {
  const provider = new TestingExecutionProvider({
    id: "local",
    handler: () => ({ ok: true, result: { wrong: true } }),
  });
  const { controller, prepared, workspace } = await fixture(t, { provider });
  await start(controller, prepared);
  const outcome = await controller.invoke(binding(prepared), {
    requestId: "req_bad_output",
    method: "workspace.read",
    input: { path: "/workspace/hello.txt" },
  });
  assert.equal(outcome.ok, false);
  assert.equal(outcome.error.code, "output_invalid");
  assert.equal(JSON.stringify(outcome).includes(workspace), false);
});

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const ts = require("typescript");
const Fastify = require("fastify");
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
const { registerThMiniAppRoutes } = require("../packages/controlled-instance/src/web/th-mini-app-routes.ts");
const { controlledInstanceCapabilities } = require("../packages/controlled-instance/src/web/status.ts");
const {
  ThMiniAppProviderRegistry,
  ThMiniAppRuntime,
} = require("../packages/th-mini-app-runtime/src/index.ts");
const { TestingExecutionProvider } = require("../packages/th-mini-app-runtime/src/testing.ts");

function withRegistrationToken(t) {
  const previousMode = process.env.TASK_HANDOFF_CONTROL_MODE;
  const previousToken = process.env.TASK_HANDOFF_REGISTRATION_TOKEN;
  process.env.TASK_HANDOFF_CONTROL_MODE = "controlled";
  process.env.TASK_HANDOFF_REGISTRATION_TOKEN = "test-registration-token";
  t.after(() => {
    if (previousMode === undefined) delete process.env.TASK_HANDOFF_CONTROL_MODE;
    else process.env.TASK_HANDOFF_CONTROL_MODE = previousMode;
    if (previousToken === undefined) delete process.env.TASK_HANDOFF_REGISTRATION_TOKEN;
    else process.env.TASK_HANDOFF_REGISTRATION_TOKEN = previousToken;
  });
}

test("private th-mini-app routes deliver frontend files and prepare frontend plus backend packages", async (t) => {
  withRegistrationToken(t);
  const fixtureRoot = path.join(__dirname, "fixtures/th-mini-app-packages");
  const workspaceRoot = fs.mkdtempSync(path.join(os.tmpdir(), "task-handoff-th-mini-app-workspace-"));
  const projectRoot = path.join(workspaceRoot, "app");
  fs.cpSync(fixtureRoot, projectRoot, { recursive: true });
  const storeRoot = fs.mkdtempSync(path.join(os.tmpdir(), "task-handoff-th-mini-app-routes-"));
  const store = new ThMiniAppPackageStore(storeRoot);
  const prepared = store.prepareRevision({
    revision: 13,
    projectDir: projectRoot,
  });
  const app = Fastify();
  registerThMiniAppRoutes(app, store, { enabled: true, workspaceRoots: [workspaceRoot] });
  t.after(() => {
    fs.rmSync(workspaceRoot, { recursive: true, force: true });
    return app.close();
  });
  const authorization = { authorization: "Bearer test-registration-token" };

  const deliveryUrl = `/api/internal/node-agent/th-mini-apps/manifests/${prepared.manifestDigest}/frontends/${prepared.frontend.ref.digest}`;
  const denied = await app.inject({ method: "GET", url: deliveryUrl });
  assert.equal(denied.statusCode, 403);

  const delivery = await app.inject({
    method: "GET",
    url: deliveryUrl,
    headers: authorization,
  });
  assert.equal(delivery.statusCode, 200);
  assert.deepEqual(delivery.json().data.files.map((file) => file.path), [
    "assets/app.js",
    "assets/style.css",
    "index.html",
  ]);
  assert.equal(delivery.json().data.entry, "index.html");

  const html = await app.inject({
    method: "GET",
    url: `${deliveryUrl}/files/index.html`,
    headers: authorization,
  });
  assert.equal(html.statusCode, 200);
  assert.equal(html.headers["content-type"], "text/html");
  assert.equal(html.headers["content-security-policy"], "sandbox");
  assert.equal(html.headers["x-content-type-options"], "nosniff");
  assert.equal(html.headers["x-th-mini-app-frontend-digest"], prepared.frontend.ref.digest);
  assert.equal(html.headers["x-th-mini-app-manifest-digest"], prepared.manifestDigest);
  assert.match(html.body, /<!doctype html>/);

  const backendAsFrontend = await app.inject({
    method: "GET",
    url: `/api/internal/node-agent/th-mini-apps/manifests/${prepared.manifestDigest}/frontends/${prepared.backend.ref.digest}/files/index.js`,
    headers: authorization,
  });
  assert.equal(backendAsFrontend.statusCode, 400);
  assert.equal(backendAsFrontend.json().error.code, "invalid_package");

  const preparedByRoute = await app.inject({
    method: "POST",
    url: "/api/internal/node-agent/th-mini-apps/prepare",
    headers: authorization,
    payload: {
      revision: 14,
      projectPath: projectRoot,
    },
  });
  assert.equal(preparedByRoute.statusCode, 200, preparedByRoute.body);
  assert.equal(preparedByRoute.json().data.appRevision.revision, 14);
  assert.equal(preparedByRoute.json().data.appRevision.manifestDigest, prepared.manifestDigest);
  assert.equal(preparedByRoute.json().data.appRevision.frontend.digest, prepared.frontend.ref.digest);
  assert.equal(preparedByRoute.json().data.appRevision.backend.digest, prepared.backend.ref.digest);

  const reused = await app.inject({
    method: "POST",
    url: "/api/internal/node-agent/th-mini-apps/prepare",
    headers: authorization,
    payload: {
      revision: 15,
      projectPath: projectRoot,
    },
  });
  assert.equal(reused.statusCode, 200, reused.body);
  assert.equal(reused.json().data.appRevision.frontend.digest, prepared.frontend.ref.digest);
  assert.equal(reused.json().data.appRevision.backend.digest, prepared.backend.ref.digest);

  const staticProject = fs.mkdtempSync(path.join(workspaceRoot, "static-"));
  fs.cpSync(path.join(fixtureRoot, "frontend"), path.join(staticProject, "frontend"), { recursive: true });
  const staticManifest = JSON.parse(fs.readFileSync(path.join(fixtureRoot, "th-mini-app.json"), "utf8"));
  delete staticManifest.backend;
  fs.writeFileSync(path.join(staticProject, "th-mini-app.json"), JSON.stringify(staticManifest));
  const removedBackend = await app.inject({
    method: "POST",
    url: "/api/internal/node-agent/th-mini-apps/prepare",
    headers: authorization,
    payload: { revision: 16, projectPath: staticProject },
  });
  assert.equal(removedBackend.statusCode, 200, removedBackend.body);
  assert.equal("backend" in removedBackend.json().data.appRevision, false);

  const previousScope = {
    enabled: process.env.TASK_HANDOFF_FILE_ACCESS_SCOPE_ENABLED,
    json: process.env.TASK_HANDOFF_PRIVATE_FILE_ACCESS_SCOPE_JSON,
    privateConfig: process.env.TASK_HANDOFF_INSTANCE_PRIVATE_CONFIG_PATH,
    workspace: process.env.TASK_HANDOFF_WORKSPACE,
  };
  let outside;
  try {
    process.env.TASK_HANDOFF_FILE_ACCESS_SCOPE_ENABLED = "1";
    process.env.TASK_HANDOFF_PRIVATE_FILE_ACCESS_SCOPE_JSON = JSON.stringify({ mode: "instance-directory" });
    delete process.env.TASK_HANDOFF_INSTANCE_PRIVATE_CONFIG_PATH;
    process.env.TASK_HANDOFF_WORKSPACE = workspaceRoot;
    outside = await app.inject({
      method: "POST",
      url: "/api/internal/node-agent/th-mini-apps/prepare",
      headers: authorization,
      payload: { revision: 17, projectPath: os.tmpdir() },
    });
  } finally {
    const restore = (key, value) => value === undefined ? delete process.env[key] : process.env[key] = value;
    restore("TASK_HANDOFF_FILE_ACCESS_SCOPE_ENABLED", previousScope.enabled);
    restore("TASK_HANDOFF_PRIVATE_FILE_ACCESS_SCOPE_JSON", previousScope.json);
    restore("TASK_HANDOFF_INSTANCE_PRIVATE_CONFIG_PATH", previousScope.privateConfig);
    restore("TASK_HANDOFF_WORKSPACE", previousScope.workspace);
  }
  assert.equal(outside.statusCode, 400);
  assert.equal(outside.json().error.code, "unsafe_path");

  const orphanSource = fs.mkdtempSync(path.join(os.tmpdir(), "task-handoff-th-mini-app-orphan-"));
  fs.cpSync(fixtureRoot, orphanSource, { recursive: true });
  fs.appendFileSync(path.join(orphanSource, "frontend", "index.html"), "<div>orphan</div>");
  const orphanManifest = JSON.parse(fs.readFileSync(path.join(orphanSource, "th-mini-app.json"), "utf8"));
  orphanManifest.name = "Orphan panel";
  fs.writeFileSync(path.join(orphanSource, "th-mini-app.json"), JSON.stringify(orphanManifest));
  const orphan = store.importProject(orphanSource);
  const orphanIndex = path.join(storeRoot, "index", `frontend-${orphan.frontend.ref.digest.slice("sha256:".length)}.json`);
  const orphanMetadata = JSON.parse(fs.readFileSync(orphanIndex, "utf8"));
  orphanMetadata.storedAt = "2026-11-20T00:00:00.000Z";
  fs.writeFileSync(orphanIndex, JSON.stringify(orphanMetadata));
  const deniedGc = await app.inject({
    method: "POST",
    url: "/api/internal/node-agent/th-mini-apps/gc",
    payload: { deletedAppIds: [], liveProjectDigests: [], liveManifestDigests: [], liveFrontendDigests: [], liveBackendDigests: [] },
  });
  assert.equal(deniedGc.statusCode, 403);
  const gc = await app.inject({
    method: "POST",
    url: "/api/internal/node-agent/th-mini-apps/gc",
    headers: authorization,
    payload: {
      liveManifestDigests: [prepared.manifestDigest],
      liveProjectDigests: [prepared.projectDigest],
      deletedAppIds: [],
      liveFrontendDigests: [prepared.frontend.ref.digest],
      liveBackendDigests: [prepared.backend.ref.digest],
      minimumAgeMs: 0,
    },
  });
  assert.equal(gc.statusCode, 200, gc.body);
  assert.deepEqual(gc.json().data, {
    removedManifestDigests: [orphan.manifestDigest, removedBackend.json().data.appRevision.manifestDigest].sort(),
    removedFrontendDigests: [orphan.frontend.ref.digest],
    removedBackendDigests: [],
    skippedRecent: 0,
  });
});

test("private th-mini-app Bridge routes enforce path identity and proxy only backend invoke, cancel, and catalog", async (t) => {
  withRegistrationToken(t);
  const fixtureRoot = path.join(__dirname, "fixtures/th-mini-app-packages");
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "task-handoff-th-mini-app-bridge-routes-"));
  const store = new ThMiniAppPackageStore(path.join(root, "store"));
  const prepared = store.prepareRevision({
    revision: 3,
    projectDir: fixtureRoot,
  });
  let release;
  let started;
  const pendingStarted = new Promise((resolve) => { started = resolve; });
  const provider = new TestingExecutionProvider({
    id: "local",
    handler: (request) => {
      if (request.input.path !== "/workspace/slow.txt") {
        return { ok: true, result: { path: request.input.path, content: "from backend" } };
      }
      started();
      return new Promise((resolve) => {
        release = () => resolve({ ok: true, result: { path: request.input.path, content: "released" } });
      });
    },
  });
  const runtime = new ThMiniAppRuntime({ providers: new ThMiniAppProviderRegistry().register(provider) });
  const controller = new ThMiniAppBridgeController({
    instanceId: "instance_one",
    store,
    runtime,
    workspaceRoot: fixtureRoot,
    dataRoot: path.join(root, "data"),
  });
  const app = Fastify();
  registerThMiniAppRoutes(app, store, { enabled: true, workspaceRoots: [fixtureRoot], bridge: controller });
  t.after(async () => {
    await app.close();
    await runtime.dispose();
    fs.rmSync(root, { recursive: true, force: true });
  });
  const headers = { authorization: "Bearer test-registration-token" };
  const binding = {
    sessionId: "bridge_one",
    actorRef: "actor_0000000000000001",
    appId: "th_mini_app_0000000000001",
    viewId: "view_one",
    revision: 3,
    manifestDigest: prepared.manifestDigest,
    frontendDigest: prepared.frontend.ref.digest,
    backendDigest: prepared.backend.ref.digest,
    storyId: "story_one",
  };

  const denied = await app.inject({
    method: "POST",
    url: `/api/internal/node-agent/th-mini-apps/${binding.appId}/bridge/sessions`,
    payload: binding,
  });
  assert.equal(denied.statusCode, 403);

  const created = await app.inject({
    method: "POST",
    url: `/api/internal/node-agent/th-mini-apps/${binding.appId}/bridge/sessions`,
    headers,
    payload: binding,
  });
  assert.equal(created.statusCode, 201, created.body);
  assert.deepEqual(created.json().data.bridge, { invoke: true, cancel: true, catalog: true });
  assert.equal(created.json().data.backend.available, true);
  assert.deepEqual(created.json().data.backend.methods.map((method) => method.id), ["workspace.read"]);
  assert.equal(JSON.stringify(created.json()).includes(fixtureRoot), false);
  assert.equal(JSON.stringify(created.json()).includes(prepared.backend.ref.digest), false);

  const catalog = await app.inject({
    method: "POST",
    url: `/api/internal/node-agent/th-mini-apps/${binding.appId}/bridge/sessions/${binding.sessionId}/backend/catalog`,
    headers,
    payload: { binding },
  });
  assert.equal(catalog.statusCode, 200, catalog.body);
  assert.deepEqual(catalog.json().data, created.json().data.backend);

  const invoked = await app.inject({
    method: "POST",
    url: `/api/internal/node-agent/th-mini-apps/${binding.appId}/bridge/sessions/${binding.sessionId}/backend/invoke`,
    headers,
    payload: {
      binding,
      input: { requestId: "route_invoke", method: "workspace.read", input: { path: "/workspace/hello.txt" } },
    },
  });
  assert.equal(invoked.statusCode, 200, invoked.body);
  assert.equal(invoked.json().data.ok, true);
  assert.deepEqual(invoked.json().data.result, { path: "/workspace/hello.txt", content: "from backend" });
  assert.equal(JSON.stringify(invoked.json()).includes(prepared.backend.ref.digest), false);

  const wrongPathApp = await app.inject({
    method: "POST",
    url: `/api/internal/node-agent/th-mini-apps/${binding.appId}/bridge/sessions/other_session/backend/catalog`,
    headers,
    payload: { binding },
  });
  assert.equal(wrongPathApp.statusCode, 404, wrongPathApp.body);

  const wrongBodyApp = await app.inject({
    method: "POST",
    url: `/api/internal/node-agent/th-mini-apps/${binding.appId}/bridge/sessions/${binding.sessionId}/backend/catalog`,
    headers,
    payload: { binding: { ...binding, appId: "th_mini_app_0000000000002" } },
  });
  assert.equal(wrongBodyApp.statusCode, 404, wrongBodyApp.body);

  const otherActor = await app.inject({
    method: "POST",
    url: `/api/internal/node-agent/th-mini-apps/${binding.appId}/bridge/sessions/${binding.sessionId}/backend/catalog`,
    headers,
    payload: { binding: { ...binding, actorRef: "actor_0000000000000002" } },
  });
  assert.equal(otherActor.statusCode, 403, otherActor.body);
  assert.equal(otherActor.json().error.code, "bridge_capability_denied");

  const wrongRevision = await app.inject({
    method: "POST",
    url: `/api/internal/node-agent/th-mini-apps/${binding.appId}/bridge/sessions/${binding.sessionId}/backend/catalog`,
    headers,
    payload: { binding: { ...binding, revision: 4 } },
  });
  assert.equal(wrongRevision.statusCode, 409, wrongRevision.body);
  assert.equal(wrongRevision.json().error.code, "bridge_revision_mismatch");

  const pending = app.inject({
    method: "POST",
    url: `/api/internal/node-agent/th-mini-apps/${binding.appId}/bridge/sessions/${binding.sessionId}/backend/invoke`,
    headers,
    payload: {
      binding,
      input: { requestId: "route_cancel", method: "workspace.read", input: { path: "/workspace/slow.txt" } },
    },
  });
  await pendingStarted;
  const cancelled = await app.inject({
    method: "POST",
    url: `/api/internal/node-agent/th-mini-apps/${binding.appId}/bridge/sessions/${binding.sessionId}/backend/cancel`,
    headers,
    payload: { binding, input: { requestId: "route_cancel" } },
  });
  assert.equal(cancelled.statusCode, 200, cancelled.body);
  assert.deepEqual(cancelled.json().data, { cancelled: true });
  const cancelledOutcome = await pending;
  assert.equal(cancelledOutcome.statusCode, 200, cancelledOutcome.body);
  assert.equal(cancelledOutcome.json().data.ok, false);
  assert.equal(cancelledOutcome.json().data.error.code, "cancelled");
  release?.();

  const closed = await app.inject({
    method: "DELETE",
    url: `/api/internal/node-agent/th-mini-apps/${binding.appId}/bridge/sessions/${binding.sessionId}`,
    headers,
    payload: { binding },
  });
  assert.equal(closed.statusCode, 200, closed.body);
  assert.deepEqual(closed.json().data, { closed: true });
});

test("th-mini-app routes and instance capabilities stay disabled unless the feature gate is enabled", async (t) => {
  withRegistrationToken(t);
  const app = Fastify();
  registerThMiniAppRoutes(app, new ThMiniAppPackageStore(fs.mkdtempSync(path.join(os.tmpdir(), "task-handoff-th-mini-app-disabled-"))), {
    enabled: false,
    workspaceRoots: [],
  });
  t.after(() => app.close());
  const response = await app.inject({
    method: "GET",
    url: "/api/internal/node-agent/th-mini-apps",
    headers: { authorization: "Bearer test-registration-token" },
  });
  assert.equal(response.statusCode, 403);
  assert.equal(response.json().error.code, "feature_disabled");

  const appRuntime = { appInventory: () => ({ items: [] }) };
  const timeline = { sessionReadAgents: [], turnReadAgents: [], liveItemAgents: [], toolActivityAgents: [] };
  const blocked = controlledInstanceCapabilities(appRuntime, timeline, [], false, undefined, undefined, undefined, undefined);
  assert.deepEqual(blocked.features.thMiniApps.bridge, { invoke: false, cancel: false, catalog: false });
  const available = controlledInstanceCapabilities(appRuntime, timeline, [], false, undefined, undefined, undefined, [{
    engine: "node",
    available: true,
    abiVersions: [1],
    isolation: { available: true, kind: "test" },
  }]);
  assert.deepEqual(available.features.thMiniApps.bridge, { invoke: true, cancel: true, catalog: true });
  assert.deepEqual(available.features.thMiniApps.engines.map((engine) => engine.engine), ["node"]);
});

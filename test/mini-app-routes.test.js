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

const { MiniAppPackageStore } = require("../packages/controlled-instance/src/mini-apps/package-store.ts");
const { registerMiniAppRoutes } = require("../packages/controlled-instance/src/web/mini-app-routes.ts");
const { controlledInstanceCapabilities } = require("../packages/controlled-instance/src/web/status.ts");

test("private mini-app routes deliver only the verified frontend package", async (t) => {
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

  const fixtureRoot = path.join(__dirname, "fixtures/mini-app-packages");
  const storeRoot = fs.mkdtempSync(path.join(os.tmpdir(), "task-handoff-mini-app-routes-"));
  const store = new MiniAppPackageStore(storeRoot);
  const prepared = store.prepareRevision({
    revision: 13,
    frontendDir: path.join(fixtureRoot, "frontend"),
    instanceDir: path.join(fixtureRoot, "instance"),
  });
  const app = Fastify();
  registerMiniAppRoutes(app, store, { workspaceRoots: [fixtureRoot] });
  t.after(() => app.close());
  const authorization = { authorization: "Bearer test-registration-token" };

  const denied = await app.inject({ method: "GET", url: `/api/internal/node-agent/mini-apps/frontends/${prepared.frontend.ref.digest}` });
  assert.equal(denied.statusCode, 403);

  const delivery = await app.inject({
    method: "GET",
    url: `/api/internal/node-agent/mini-apps/frontends/${prepared.frontend.ref.digest}`,
    headers: authorization,
  });
  assert.equal(delivery.statusCode, 200);
  assert.deepEqual(delivery.json().data.files.map((file) => file.path), [
    "assets/app.js",
    "assets/style.css",
    "index.html",
    "mini-app.json",
  ]);
  assert.equal(delivery.json().data.entry, "index.html");

  const html = await app.inject({
    method: "GET",
    url: `/api/internal/node-agent/mini-apps/frontends/${prepared.frontend.ref.digest}/files/index.html`,
    headers: authorization,
  });
  assert.equal(html.statusCode, 200);
  assert.equal(html.headers["content-type"], "text/html");
  assert.equal(html.headers["content-security-policy"], "sandbox");
  assert.equal(html.headers["x-content-type-options"], "nosniff");
  assert.equal(html.headers["x-mini-app-frontend-digest"], prepared.frontend.ref.digest);
  assert.match(html.body, /<!doctype html>/);

  const instance = await app.inject({
    method: "GET",
    url: `/api/internal/node-agent/mini-apps/frontends/${prepared.instance.ref.digest}/files/scripts/run-checks.js`,
    headers: authorization,
  });
  assert.equal(instance.statusCode, 400);
  assert.equal(instance.json().error.code, "invalid_package");

  const preparedByRoute = await app.inject({
    method: "POST",
    url: "/api/internal/node-agent/mini-apps/prepare",
    headers: authorization,
    payload: {
      revision: 14,
      frontendPath: path.join(fixtureRoot, "frontend"),
      instancePath: path.join(fixtureRoot, "instance"),
    },
  });
  assert.equal(preparedByRoute.statusCode, 200, preparedByRoute.body);
  assert.equal(preparedByRoute.json().data.revision, 14);
  assert.equal(preparedByRoute.json().data.frontend.digest, prepared.frontend.ref.digest);
  assert.equal(preparedByRoute.json().data.instance.digest, prepared.instance.ref.digest);

  const reused = await app.inject({
    method: "POST",
    url: "/api/internal/node-agent/mini-apps/prepare",
    headers: authorization,
    payload: {
      revision: 15,
      frontendDigest: prepared.frontend.ref.digest,
      instanceDigest: prepared.instance.ref.digest,
    },
  });
  assert.equal(reused.statusCode, 200, reused.body);
  assert.equal(reused.json().data.frontend.digest, prepared.frontend.ref.digest);
  assert.equal(reused.json().data.instance.digest, prepared.instance.ref.digest);

  const outside = await app.inject({
    method: "POST",
    url: "/api/internal/node-agent/mini-apps/prepare",
    headers: authorization,
    payload: { revision: 16, frontendPath: os.tmpdir() },
  });
  assert.equal(outside.statusCode, 400);
  assert.equal(outside.json().error.code, "unsafe_path");

  const orphanSource = fs.mkdtempSync(path.join(os.tmpdir(), "task-handoff-mini-app-orphan-"));
  fs.cpSync(path.join(fixtureRoot, "frontend"), orphanSource, { recursive: true });
  fs.appendFileSync(path.join(orphanSource, "index.html"), "<div>orphan</div>");
  const orphan = store.importDirectory("frontend", orphanSource);
  const orphanIndex = path.join(storeRoot, "index", "frontend", `${orphan.ref.digest.slice("sha256:".length)}.json`);
  const orphanMetadata = JSON.parse(fs.readFileSync(orphanIndex, "utf8"));
  orphanMetadata.storedAt = "2026-11-20T00:00:00.000Z";
  fs.writeFileSync(orphanIndex, JSON.stringify(orphanMetadata));
  const deniedGc = await app.inject({
    method: "POST",
    url: "/api/internal/node-agent/mini-apps/gc",
    payload: { liveFrontendDigests: [], liveInstanceDigests: [] },
  });
  assert.equal(deniedGc.statusCode, 403);
  const gc = await app.inject({
    method: "POST",
    url: "/api/internal/node-agent/mini-apps/gc",
    headers: authorization,
    payload: {
      liveFrontendDigests: [prepared.frontend.ref.digest],
      liveInstanceDigests: [prepared.instance.ref.digest],
      minimumAgeMs: 0,
    },
  });
  assert.equal(gc.statusCode, 200, gc.body);
  assert.deepEqual(gc.json().data, {
    removedFrontendDigests: [orphan.ref.digest],
    removedInstanceDigests: [],
    skippedRecent: 0,
  });
});

test("private mini-app Bridge routes enforce path identity and server-side capabilities", async (t) => {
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

  const fixtureRoot = path.join(__dirname, "fixtures/mini-app-packages");
  const storeRoot = fs.mkdtempSync(path.join(os.tmpdir(), "task-handoff-mini-app-bridge-routes-"));
  const store = new MiniAppPackageStore(storeRoot);
  const prepared = store.prepareRevision({
    revision: 3,
    frontendDir: path.join(fixtureRoot, "frontend"),
    instanceDir: path.join(fixtureRoot, "instance"),
  });
  const app = Fastify();
  registerMiniAppRoutes(app, store, {
    workspaceRoots: [fixtureRoot],
    bridge: {
      instanceId: "instance_one",
      workspaceRoot: fixtureRoot,
      aiSessions: { list: () => [], get: () => undefined },
      aiSessionCreate: { create: async () => ({ disposition: "created", aiSessionId: "ai_one" }) },
      scriptExecution: {
        available: true,
        async run(request) {
          await new Promise((resolve) => setTimeout(resolve, 20));
          if (request.signal?.aborted) {
            return { status: "cancelled", error: { code: "script_cancelled", message: "The script run was cancelled." }, stdout: "", stderr: "", outputBytes: 0, outputTruncated: false };
          }
          return { status: "succeeded", output: { ok: request.input.profile === "strict" }, stdout: "", stderr: "", outputBytes: 0, outputTruncated: false };
        },
      },
    },
  });
  t.after(() => app.close());
  const headers = { authorization: "Bearer test-registration-token" };
  const binding = {
    sessionId: "bridge_one",
    actorRef: "actor_0000000000000001",
    appId: "mini_app_one",
    viewId: "view_one",
    revision: 3,
    frontendDigest: prepared.frontend.ref.digest,
    instanceDigest: prepared.instance.ref.digest,
  };

  const denied = await app.inject({
    method: "POST",
    url: "/api/internal/node-agent/mini-apps/mini_app_one/bridge/sessions",
    payload: binding,
  });
  assert.equal(denied.statusCode, 403);

  const created = await app.inject({
    method: "POST",
    url: "/api/internal/node-agent/mini-apps/mini_app_one/bridge/sessions",
    headers,
    payload: binding,
  });
  assert.equal(created.statusCode, 201, created.body);
  assert.equal(created.json().data.workspaceId, "primary");
  assert.equal(created.json().data.capabilities.fileRead, true);
  assert.equal(created.json().data.capabilities.scriptExecute, true);
  assert.equal(JSON.stringify(created.json()).includes(fixtureRoot), false);

  const file = await app.inject({
    method: "POST",
    url: "/api/internal/node-agent/mini-apps/mini_app_one/bridge/sessions/bridge_one/files/read",
    headers,
    payload: { binding, input: { path: "frontend/index.html" } },
  });
  assert.equal(file.statusCode, 200, file.body);
  assert.match(file.json().data.content, /<!doctype html>/i);

  const wrongPathApp = await app.inject({
    method: "POST",
    url: "/api/internal/node-agent/mini-apps/other_app/bridge/sessions/bridge_one/files/read",
    headers,
    payload: { binding, input: { path: "frontend/index.html" } },
  });
  assert.equal(wrongPathApp.statusCode, 404, wrongPathApp.body);

  const wrongBodyApp = await app.inject({
    method: "POST",
    url: "/api/internal/node-agent/mini-apps/mini_app_one/bridge/sessions/bridge_one/files/read",
    headers,
    payload: { binding: { ...binding, appId: "other_app" }, input: { path: "frontend/index.html" } },
  });
  assert.equal(wrongBodyApp.statusCode, 404, wrongBodyApp.body);

  const otherActor = await app.inject({
    method: "POST",
    url: "/api/internal/node-agent/mini-apps/mini_app_one/bridge/sessions/bridge_one/files/read",
    headers,
    payload: { binding: { ...binding, actorRef: "actor_0000000000000002" }, input: { path: "frontend/index.html" } },
  });
  assert.equal(otherActor.statusCode, 403, otherActor.body);
  assert.equal(otherActor.json().error.code, "bridge_capability_denied");

  const executed = await app.inject({
    method: "POST",
    url: "/api/internal/node-agent/mini-apps/mini_app_one/bridge/sessions/bridge_one/scripts/execute",
    headers,
    payload: { binding, input: { clientRequestId: "route_run", scriptId: "run-checks", input: { profile: "strict" } } },
  });
  assert.equal(executed.statusCode, 200, executed.body);
  assert.equal(executed.json().data.status, "running");
  assert.match(executed.json().data.runId, /^mini_app_run_/);
  const runId = executed.json().data.runId;
  await new Promise((resolve) => setTimeout(resolve, 30));
  const readRun = await app.inject({
    method: "POST",
    url: "/api/internal/node-agent/mini-apps/mini_app_one/bridge/sessions/bridge_one/scripts/runs/read",
    headers,
    payload: { binding, input: { runId } },
  });
  assert.equal(readRun.statusCode, 200, readRun.body);
  assert.deepEqual(readRun.json().data.output, { ok: true });
  const cancelled = await app.inject({
    method: "POST",
    url: "/api/internal/node-agent/mini-apps/mini_app_one/bridge/sessions/bridge_one/scripts/runs/cancel",
    headers,
    payload: { binding, input: { runId } },
  });
  assert.equal(cancelled.statusCode, 200, cancelled.body);
  assert.equal(cancelled.json().data.status, "succeeded");
});

test("instance capability advertises script execution only when the isolation gate passes", () => {
  const appRuntime = { appInventory: () => ({ items: [] }) };
  const timeline = { sessionReadAgents: [], turnReadAgents: [], liveItemAgents: [], toolActivityAgents: [] };
  const blocked = controlledInstanceCapabilities(appRuntime, timeline, [], false, undefined, undefined, undefined, false);
  assert.equal(blocked.features.miniApps.bridge.fileRead, true);
  assert.equal(blocked.features.miniApps.bridge.scriptExecute, false);
  const available = controlledInstanceCapabilities(appRuntime, timeline, [], false, undefined, undefined, undefined, true);
  assert.equal(available.features.miniApps.bridge.scriptExecute, true);
});

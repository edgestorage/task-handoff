const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const ts = require("typescript");
require.extensions[".ts"] = (module, filename) => {
  const source = fs.readFileSync(filename, "utf8");
  const output = ts.transpileModule(source, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, esModuleInterop: true },
    fileName: filename,
  });
  module._compile(
    output.outputText.replaceAll("import.meta.url", 'require("node:url").pathToFileURL(__filename).href'),
    filename,
  );
};
const { registerWorkspaceRequire } = require("./workspace-require.js");
registerWorkspaceRequire();

const { createWebApp } = require("../packages/controlled-instance/src/web/server.ts");
const { AppRuntimeManager } = require("../packages/app-runtime/src/runtime.ts");
const { resolveStoragePaths } = require("../packages/core/src/storage/paths.ts");

function withEnvironment(values) {
  const previous = new Map();
  for (const [key, value] of Object.entries(values)) {
    previous.set(key, process.env[key]);
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  return () => {
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  };
}

test("running Codex built-in provider changes stage a restart and apply only while idle", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "task-handoff-codex-builtin-toggle-"));
  const dataDir = path.join(root, "data");
  const codexHome = path.join(root, "codex");
  fs.mkdirSync(codexHome, { recursive: true, mode: 0o700 });
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  t.after(withEnvironment({
    HOME: path.join(root, "home"),
    CODEX_HOME: codexHome,
    CLAUDE_HOME: undefined,
    TASK_HANDOFF_WORKSPACE: path.join(root, "workspace"),
    TASK_HANDOFF_CONTROL_MODE: "controlled",
    TASK_HANDOFF_REGISTRATION_TOKEN: "instance-registration-token",
    TASK_HANDOFF_CONFIG: path.join(root, "config.json"),
    TASK_HANDOFF_DATA_DIR: dataDir,
    TASK_HANDOFF_APP_CATALOG_DIR: path.join(dataDir, "app-catalog"),
    TASK_HANDOFF_APP_SESSION_DIR: path.join(dataDir, "app-sessions"),
    TASK_HANDOFF_RUNTIME_DIR: path.join(dataDir, "runtime"),
    TASK_HANDOFF_EVENTS_DIR: path.join(dataDir, "events"),
    TASK_HANDOFF_ARTIFACT_DIR: path.join(dataDir, "artifacts"),
    TASK_HANDOFF_LOG_DIR: path.join(dataDir, "logs"),
    TASK_HANDOFF_WEB_TOKEN_FILE: path.join(dataDir, "web-token"),
    TASK_HANDOFF_WEB_AUTH: "off",
    TASK_HANDOFF_NOVNC_ROOT: path.join(root, "missing-novnc"),
    TASK_HANDOFF_AI_PROCESS_SCAN: "0",
    TASK_HANDOFF_AI_SESSION_SCAN: "0",
    TASK_HANDOFF_CODEX_APP_SERVER: "0",
    TASK_HANDOFF_TH_MINI_APPS_ENABLED: "0",
    XDG_DATA_HOME: path.join(dataDir, "xdg-data"),
    XDG_CONFIG_HOME: path.join(dataDir, "xdg-config"),
  }));

  const storagePaths = resolveStoragePaths();
  const appRuntime = new AppRuntimeManager(storagePaths, undefined, {
    managedAppRoot: path.join(dataDir, "managed-apps"),
  });
  let activeSharedProcess = true;
  let stops = 0;
  let sessions = [];
  const environmentUpdates = [];
  const originalReplace = appRuntime.replaceSharedResourcePrivateEnvironment.bind(appRuntime);
  appRuntime.replaceSharedResourcePrivateEnvironment = (appId, env, options) => {
    if (appId === "codex") environmentUpdates.push({ hasFlag: env.TASK_HANDOFF_CODEX_BUILTIN_PROVIDER_ENABLED === "1", options });
    return originalReplace(appId, env, options);
  };
  appRuntime.sharedResourceInfo = () => activeSharedProcess
    ? { kind: "codex-app-server", status: "running", details: {} }
    : undefined;
  appRuntime.stopSharedResource = async () => {
    stops += 1;
    activeSharedProcess = false;
  };
  appRuntime.listSessions = () => sessions;

  const app = await createWebApp({ staticDir: path.join(root, "missing-static"), logger: false, appRuntime });
  t.after(() => app.close());
  await app.ready();
  const headers = { authorization: "Bearer instance-registration-token" };

  const forbidden = await app.inject({ method: "PUT", url: "/api/internal/codex-builtin-provider", payload: { enabled: true } });
  assert.equal(forbidden.statusCode, 403);

  const pending = await app.inject({ method: "PUT", url: "/api/internal/codex-builtin-provider", headers, payload: { enabled: true } });
  assert.equal(pending.statusCode, 200, pending.body);
  assert.deepEqual(pending.json().data, { enabled: false, desiredEnabled: true, restartRequired: true });
  assert.equal(stops, 0);
  assert.equal(fs.existsSync(path.join(codexHome, "config.toml")), false);

  sessions = [{ id: "app_busy", appId: "codex", status: "running" }];
  const busy = await app.inject({ method: "POST", url: "/api/internal/codex-builtin-provider/apply", headers });
  assert.equal(busy.statusCode, 409, busy.body);
  assert.equal(busy.json().error.code, "CODEX_BUILTIN_PROVIDER_RESTART_BUSY");
  assert.equal(stops, 0);

  sessions = [];
  const applied = await app.inject({ method: "POST", url: "/api/internal/codex-builtin-provider/apply", headers });
  assert.equal(applied.statusCode, 200, applied.body);
  assert.deepEqual(applied.json().data, { enabled: true, desiredEnabled: true, restartRequired: false });
  assert.equal(stops, 1);
  assert.equal(environmentUpdates.at(-1).hasFlag, true);
  assert.equal(environmentUpdates.at(-1).options.preserveActive, true);
  const enabledConfig = fs.readFileSync(path.join(codexHome, "config.toml"), "utf8");
  assert.match(enabledConfig, /model_provider = "openai"/);

  environmentUpdates.length = 0;
  const disabled = await app.inject({ method: "PUT", url: "/api/internal/codex-builtin-provider", headers, payload: { enabled: false } });
  assert.equal(disabled.statusCode, 200, disabled.body);
  assert.deepEqual(disabled.json().data, { enabled: false, desiredEnabled: false, restartRequired: false });
  assert.equal(stops, 1);
  assert.equal(environmentUpdates.at(-1).hasFlag, false);
  assert.equal(environmentUpdates.at(-1).options.preserveActive, true);

  const current = await app.inject({ method: "GET", url: "/api/internal/codex-builtin-provider", headers });
  assert.equal(current.statusCode, 200, current.body);
  assert.deepEqual(current.json().data, { enabled: false, desiredEnabled: false, restartRequired: false });
});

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

test("Codex provider registers its subscription adapter and capability without another agent", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "task-handoff-codex-subscription-registration-"));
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

  const listeners = new Set();
  const calls = [];
  const adapter = {
    status: { state: "not-authenticated" },
    async readStatus() { return { ...this.status }; },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    dispose() { calls.push("dispose"); },
    async startLogin() {
      calls.push("startLogin");
      return { kind: "device-code", verificationUrl: "https://chatgpt.com/device", userCode: "ABCD-EFGH" };
    },
    async cancelLogin() { calls.push("cancelLogin"); },
    async logout() {
      calls.push("logout");
      this.status = { state: "not-authenticated" };
    },
  };
  const bridge = {
    id: "codex-subscription-stub",
    agent: "codex",
    refresh() {},
    stop() {},
    async ensureReady() {},
    supportsThreadSettingsUpdate: () => true,
    supportsProviderReload: () => true,
    supportsEphemeralSideChat: () => false,
    subscription: adapter,
    subscriptionCapabilities: () => ({
      status: true,
      loginInteractions: ["device-code"],
      cancelLogin: true,
      logout: true,
      models: false,
      usage: false,
      notifications: true,
    }),
  };
  const storagePaths = resolveStoragePaths();
  const appRuntime = new AppRuntimeManager(storagePaths, undefined, {
    managedAppRoot: path.join(dataDir, "managed-apps"),
  });
  appRuntime.appInventory = () => ({
    items: ["codex", "opencode"].map((id) => ({
      id,
      name: id,
      kind: "tty",
      source: "builtin",
      availability: "available",
      capabilities: { supportsCwdSelection: true, supportsProfiles: false },
    })),
    issues: [],
    observedAt: new Date().toISOString(),
  });
  const app = await createWebApp({ staticDir: path.join(root, "missing-static"), logger: false, appRuntime, codexAppServer: bridge });
  t.after(() => app.close());
  await app.ready();

  const capabilities = await app.inject({ method: "GET", url: "/api/instance/capabilities" });
  assert.equal(capabilities.statusCode, 200, capabilities.body);
  const providers = capabilities.json().data.features.aiSessionProviders;
  const codex = providers.find((provider) => provider.agent === "codex");
  const opencode = providers.find((provider) => provider.agent === "opencode");
  assert.deepEqual(codex.subscription, {
    status: true,
    loginInteractions: ["device-code"],
    cancelLogin: true,
    logout: true,
    models: false,
    usage: false,
    notifications: true,
  });
  assert.equal(opencode.subscription, undefined);

  const snapshot = await app.inject({ method: "GET", url: "/api/agent-subscriptions/codex" });
  assert.equal(snapshot.statusCode, 200, snapshot.body);
  assert.equal(snapshot.json().data.state, "not-authenticated");
  const login = await app.inject({ method: "POST", url: "/api/agent-subscriptions/codex/login", payload: {} });
  assert.equal(login.statusCode, 200, login.body);
  assert.equal(login.json().data.interaction.userCode, "ABCD-EFGH");
  const pending = await app.inject({ method: "GET", url: "/api/agent-subscriptions/codex" });
  assert.equal(pending.json().data.loginPending, true);
  assert.equal(pending.body.includes("ABCD-EFGH"), false);
  const cancel = await app.inject({ method: "POST", url: "/api/agent-subscriptions/codex/login/cancel" });
  assert.equal(cancel.statusCode, 200, cancel.body);
  const logout = await app.inject({ method: "POST", url: "/api/agent-subscriptions/codex/logout" });
  assert.equal(logout.statusCode, 200, logout.body);
  assert.deepEqual(calls, ["startLogin", "cancelLogin", "logout"]);
});

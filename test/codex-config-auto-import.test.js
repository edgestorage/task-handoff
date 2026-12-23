const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const ts = require("typescript");
const { registerWorkspaceRequire } = require("./workspace-require.js");

registerWorkspaceRequire();
require.extensions[".ts"] = (module, filename) => {
  const source = fs.readFileSync(filename, "utf8");
  const output = ts.transpileModule(source, {
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.CommonJS,
      esModuleInterop: true,
      allowSyntheticDefaultImports: true,
    },
    fileName: filename,
  });
  module._compile(
    output.outputText.replaceAll("import.meta.url", 'require("node:url").pathToFileURL(__filename).href'),
    filename,
  );
};

const { autoImportAgentConfig } = require("../packages/node-agent/src/app.ts");
const { createWebApp } = require("../packages/controlled-instance/src/web/server.ts");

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

test("node-agent auto import posts both presets and never imports Codex auth markers", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "task-handoff-auto-import-"));
  const workspace = path.join(root, "workspace");
  const home = path.join(root, "home");
  const dataDir = path.join(root, "data");
  const codexHome = path.join(dataDir, "local-instances", "inst_auto_import", "configs", "codex");
  const workspaceAuthRoot = path.join(workspace, ".task-handoff", "configs", "codex");
  const markers = {
    host: "invalid-auto-import-host-auth",
    private: "invalid-auto-import-private-auth",
    workspace: "invalid-auto-import-workspace-auth",
  };
  const hostAuth = path.join(home, ".codex", "auth.json");
  const privateAuth = path.join(codexHome, "auth.json");
  const workspaceAuth = path.join(workspaceAuthRoot, "auth.json");
  fs.mkdirSync(path.dirname(hostAuth), { recursive: true });
  fs.mkdirSync(codexHome, { recursive: true, mode: 0o700 });
  fs.mkdirSync(workspaceAuthRoot, { recursive: true });
  fs.writeFileSync(hostAuth, markers.host, { mode: 0o600 });
  fs.writeFileSync(privateAuth, markers.private, { mode: 0o600 });
  fs.writeFileSync(workspaceAuth, markers.workspace, { mode: 0o600 });
  fs.writeFileSync(path.join(workspaceAuthRoot, "config.toml"), 'model = "auto-imported"\n', { mode: 0o600 });
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const restoreEnv = withEnvironment({
    HOME: home,
    CODEX_HOME: codexHome,
    CLAUDE_HOME: undefined,
    TASK_HANDOFF_WORKSPACE: workspace,
    TASK_HANDOFF_CONTROL_MODE: "controlled",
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
    TASK_HANDOFF_ENABLE_CC_SWITCH: "0",
    XDG_DATA_HOME: path.join(dataDir, "xdg-data"),
    XDG_CONFIG_HOME: path.join(dataDir, "xdg-config"),
  });
  t.after(restoreEnv);

  const app = await createWebApp({ staticDir: path.join(root, "missing-static"), logger: false });
  t.after(() => app.close());
  await app.listen({ host: "127.0.0.1", port: 0 });
  const address = app.server.address();
  assert.ok(address && typeof address === "object");
  const instanceBase = `http://127.0.0.1:${address.port}`;

  const requests = [];
  const responses = [];
  const fetchImpl = async (input, init) => {
    const url = String(input);
    requests.push(`${init?.method || "GET"} ${new URL(url).pathname}`);
    const response = await fetch(input, init);
    responses.push(await response.clone().text());
    return response;
  };
  const logLines = [];
  const loggers = {
    diagnostic: (data, message) => logLines.push(JSON.stringify({ data, message })),
    warn: (data, message) => logLines.push(JSON.stringify({ data, message })),
  };

  await autoImportAgentConfig(fetchImpl, {
    id: "inst_auto_import",
    targetStatus: "reachable",
    config: { autoImportAgentConfigs: true },
  }, "start", loggers, async () => instanceBase);

  assert.deepEqual(requests, [
    "POST /api/config-sync/import/codex",
    "POST /api/config-sync/import/claude",
  ]);
  assert.match(responses[0], /"status":"copied"/);
  assert.equal(fs.readFileSync(path.join(codexHome, "config.toml"), "utf8"), 'model = "auto-imported"\n');
  assert.equal(fs.readFileSync(hostAuth, "utf8"), markers.host);
  assert.equal(fs.readFileSync(privateAuth, "utf8"), markers.private);
  assert.equal(fs.existsSync(path.join(codexHome, "auth.json.bak")), false);
  const observable = [...logLines, ...responses].join("\n");
  for (const marker of Object.values(markers)) assert.equal(observable.includes(marker), false);
});

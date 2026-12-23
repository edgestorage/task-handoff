const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const {
  DEFAULT_MARKET_CATALOG_PUBLIC_KEY,
  buildControlPlaneArgs,
  buildDesktopChildProcessEnv,
  buildNodeAgentArgs,
  controlPlaneUrl,
  nodeAgentUrl,
  resolveControlPlaneAuthMode,
  resolveControlPlaneHost,
  resolveControlPlanePort,
  resolveAssistantWorkspaceDir,
  resolveDataDir,
  resolveDesktopProcessCwd,
  resolveDesktopProcessEnv,
  resolveDesktopRuntimePaths,
  resolveDesktopServiceReadyTimeoutMs,
  resolveMarketCatalogPublicKey,
  resolveNodeAgentControlEndpoint,
  resolveNodeAgentDataDir,
  resolveNodeAgentHost,
  resolveNodeAgentIpcPath,
  resolveNodeAgentPort,
  resolveNodeCommand,
  readBundledCloudEnvironment,
  resolveStaticDir,
} = require("../src/config.cjs");

test("desktop config resolves control plane defaults", () => {
  const env = {};
  assert.equal(resolveControlPlaneHost(env), "127.0.0.1");
  assert.equal(resolveControlPlanePort(env), 18081);
  assert.equal(resolveControlPlaneAuthMode(env), "disabled");
  assert.equal(controlPlaneUrl({ env }), "http://127.0.0.1:18081");
  assert.equal(resolveNodeAgentHost(env), "127.0.0.1");
  assert.equal(resolveNodeAgentPort(env), 18091);
  assert.equal(nodeAgentUrl({ env }), "http://127.0.0.1:18091");
  assert.equal(resolveAssistantWorkspaceDir(env), path.join(os.homedir(), ".config", "task-handoff", "th-assistant"));
  assert.match(resolveDataDir(env), /desktop-control-plane$/);
  assert.match(resolveNodeAgentDataDir(env), /desktop-control-plane\/node-agent$/);
  assert.match(resolveNodeAgentIpcPath(env), /task-handoff-node-agent-.+\.sock$/);
  assert.match(resolveNodeAgentControlEndpoint(env), /^ipc:\/\//);
});

test("desktop config honors environment overrides", () => {
  const env = {
    TASK_HANDOFF_DESKTOP_CONTROL_PLANE_HOST: "0.0.0.0",
    TASK_HANDOFF_DESKTOP_CONTROL_PLANE_PORT: "19091",
    TASK_HANDOFF_DESKTOP_NODE_AGENT_HOST: "0.0.0.0",
    TASK_HANDOFF_DESKTOP_NODE_AGENT_PORT: "19092",
    TASK_HANDOFF_DESKTOP_DATA_DIR: "/tmp/task-handoff-desktop",
    TASK_HANDOFF_DESKTOP_NODE_AGENT_DATA_DIR: "/tmp/task-handoff-node-agent",
    TASK_HANDOFF_ASSISTANT_WORKSPACE_DIR: "/tmp/task-handoff-assistant",
    TASK_HANDOFF_DESKTOP_NODE_AGENT_IPC_PATH: "/tmp/task-handoff-node-agent.sock",
    TASK_HANDOFF_DESKTOP_NODE_AGENT_CONTROL_ENDPOINT: "ipc://custom",
    TASK_HANDOFF_DESKTOP_CONTROL_PLANE_AUTH_MODE: "password",
    TASK_HANDOFF_CONTROL_PLANE_STATIC_DIR: "/tmp/static",
  };
  assert.equal(resolveControlPlaneHost(env), "0.0.0.0");
  assert.equal(resolveControlPlanePort(env), 19091);
  assert.equal(resolveNodeAgentHost(env), "0.0.0.0");
  assert.equal(resolveNodeAgentPort(env), 19092);
  assert.equal(nodeAgentUrl({ env }), "http://0.0.0.0:19092");
  assert.equal(resolveDataDir(env), "/tmp/task-handoff-desktop");
  assert.equal(resolveNodeAgentDataDir(env), "/tmp/task-handoff-node-agent");
  assert.equal(resolveAssistantWorkspaceDir(env), "/tmp/task-handoff-assistant");
  assert.equal(resolveNodeAgentIpcPath(env), "/tmp/task-handoff-node-agent.sock");
  assert.equal(resolveNodeAgentControlEndpoint(env), "ipc://custom");
  assert.equal(resolveControlPlaneAuthMode(env), "password");
  assert.equal(resolveStaticDir("/repo", env), "/tmp/static");
});

test("desktop config pins the official market catalog public key", () => {
  const missing = { filePath: path.join(os.tmpdir(), "task-handoff-missing-market-key.txt") };
  assert.equal(resolveMarketCatalogPublicKey({}, missing), DEFAULT_MARKET_CATALOG_PUBLIC_KEY);
  assert.equal(resolveMarketCatalogPublicKey({ TASK_HANDOFF_MARKET_CATALOG_PUBLIC_KEY: "  " }, missing), DEFAULT_MARKET_CATALOG_PUBLIC_KEY);
  assert.equal(resolveMarketCatalogPublicKey({ TASK_HANDOFF_MARKET_CATALOG_PUBLIC_KEY: "custom-key" }, missing), "custom-key");
});

test("desktop config reads the bundled market catalog key and prefers environment overrides", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "task-handoff-market-key-"));
  const filePath = path.join(dir, "market-catalog-public-key.txt");
  fs.writeFileSync(filePath, "bundled-key\n");
  assert.equal(resolveMarketCatalogPublicKey({}, { filePath }), "bundled-key");
  assert.equal(resolveMarketCatalogPublicKey({ TASK_HANDOFF_MARKET_CATALOG_PUBLIC_KEY: "env-key" }, { filePath }), "env-key");
  fs.writeFileSync(filePath, "\n");
  assert.equal(resolveMarketCatalogPublicKey({}, { filePath }), DEFAULT_MARKET_CATALOG_PUBLIC_KEY);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("packaged desktop builds use the bundled cloud trust roots instead of runtime environment", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "task-handoff-desktop-cloud-"));
  const bundledCloudEnvironmentPath = path.join(dir, "desktop-cloud-environment.cjs");
  const bundled = {
    TASK_HANDOFF_CLOUD_ENV: "production",
    TASK_HANDOFF_CLOUD_SERVICE_ORIGIN: "https://cloud.bundled.test",
    TASK_HANDOFF_CLOUD_COORDINATOR_HOST_SUFFIXES: "bundled.test",
    TASK_HANDOFF_CLOUD_RELAY_HOST_SUFFIXES: "bundled.test",
    TASK_HANDOFF_CLOUD_ALLOW_INSECURE_RELAY: "0",
    TASK_HANDOFF_CLOUD_DISCOVERY_RECORD: "_cloud.bundled.test",
    TASK_HANDOFF_CLOUD_DISCOVERY_FALLBACK_ORIGIN: "https://cloud.bundled.test",
  };
  fs.writeFileSync(bundledCloudEnvironmentPath, `module.exports = Object.freeze(${JSON.stringify(bundled)});\n`);
  try {
    assert.deepEqual(readBundledCloudEnvironment({ cloudEnvironmentModulePath: bundledCloudEnvironmentPath }), bundled);
    const env = buildDesktopChildProcessEnv({
      KEEP: "yes",
      TASK_HANDOFF_CLOUD_SERVICE_ORIGIN: "https://cloud.runtime.test",
      TASK_HANDOFF_CLOUD_RELAY_HOST_SUFFIXES: "runtime.test",
    }, {
      cloudEnvironmentModulePath: bundledCloudEnvironmentPath,
      packaged: true,
      platform: "darwin",
    });
    assert.equal(env.KEEP, "yes");
    assert.equal(env.TASK_HANDOFF_CLOUD_SERVICE_ORIGIN, bundled.TASK_HANDOFF_CLOUD_SERVICE_ORIGIN);
    assert.equal(env.TASK_HANDOFF_CLOUD_RELAY_HOST_SUFFIXES, bundled.TASK_HANDOFF_CLOUD_RELAY_HOST_SUFFIXES);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("desktop rejects incomplete bundled cloud environments", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "task-handoff-desktop-cloud-invalid-"));
  const cloudEnvironmentModulePath = path.join(dir, "desktop-cloud-environment.cjs");
  fs.writeFileSync(cloudEnvironmentModulePath, `module.exports = Object.freeze(${JSON.stringify({ TASK_HANDOFF_CLOUD_DISCOVERY_RECORD: "_cloud.example.test" })});\n`);
  try {
    assert.throws(() => readBundledCloudEnvironment({ cloudEnvironmentModulePath }), { code: "MISSING_CLOUD_ENVIRONMENT" });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("desktop config uses the Electron executable as Node in packaged builds", () => {
  assert.equal(resolveNodeCommand({}, { packaged: false, execPath: "/app/TaskHandoff" }), "node");
  assert.equal(resolveNodeCommand({}, { packaged: true, execPath: "/app/TaskHandoff" }), "/app/TaskHandoff");
  const packaged = { packaged: true, execPath: "/app/TaskHandoff" };
  const overrides = { TASK_HANDOFF_NODE: "/usr/local/bin/node", NODE: "/other/node" };
  assert.equal(resolveNodeCommand(overrides, packaged), packaged.execPath);
  assert.equal(resolveNodeCommand({ NODE: "/other/node" }, packaged), packaged.execPath);
  assert.equal(resolveNodeCommand(overrides, { packaged: false }), overrides.TASK_HANDOFF_NODE);
  const external = { ...overrides, TASK_HANDOFF_DESKTOP_CLI: "/external/cli.js" };
  assert.equal(resolveNodeCommand(external, packaged), overrides.TASK_HANDOFF_NODE);
  assert.equal(resolveNodeCommand(external, { ...packaged, servesUi: true }), packaged.execPath);
  assert.equal(resolveNodeCommand({ ...external, TASK_HANDOFF_CONTROL_PLANE_STATIC_DIR: "/ui" }, { ...packaged, servesUi: true }), overrides.TASK_HANDOFF_NODE);
});

test("desktop child processes use a real writable cwd in packaged builds", () => {
  assert.equal(resolveDesktopProcessCwd({}, { packaged: false, root: "/repo" }), path.resolve("/repo"));
  assert.equal(resolveDesktopProcessCwd({}, { packaged: true, dataDir: "/tmp/task-handoff-data" }), path.resolve("/tmp/task-handoff-data"));
  assert.equal(
    resolveDesktopProcessCwd({ TASK_HANDOFF_DESKTOP_PROCESS_CWD: "/tmp/custom-cwd" }, { packaged: true, dataDir: "/tmp/task-handoff-data" }),
    path.resolve("/tmp/custom-cwd"),
  );
});

test("desktop child process environment preserves inherited paths and adds macOS executable locations", () => {
  const env = resolveDesktopProcessEnv({ PATH: "/custom/bin:/usr/bin", TOKEN: "kept" }, { platform: "darwin" });
  assert.equal(env.TOKEN, "kept");
  assert.deepEqual(env.PATH.split(path.delimiter), [
    "/custom/bin",
    "/usr/bin",
    "/usr/local/bin",
    "/opt/homebrew/bin",
    "/bin",
    "/usr/sbin",
    "/sbin",
  ]);
});

test("desktop child process environment adds Linux executable locations without duplicates", () => {
  const env = resolveDesktopProcessEnv({ PATH: "/usr/bin:/custom/bin:/usr/local/bin" }, { platform: "linux" });
  assert.deepEqual(env.PATH.split(path.delimiter), [
    "/usr/bin",
    "/custom/bin",
    "/usr/local/bin",
    "/usr/local/sbin",
    "/usr/sbin",
    "/sbin",
    "/bin",
    "/snap/bin",
  ]);
});

test("desktop child process environment does not rewrite PATH on unsupported platforms", () => {
  const source = { Path: "C:\\custom", CUSTOM: "kept" };
  assert.deepEqual(resolveDesktopProcessEnv(source, { platform: "win32" }), source);
});

test("Windows desktop child processes receive the packaged application version", () => {
  const env = buildDesktopChildProcessEnv({
    Path: "C:\\custom",
    KEEP: "yes",
    TASK_HANDOFF_CLOUD_DEVICE_TRUST_AUTO_APPROVE: "1",
  }, {
    cloudEnvironmentModulePath: null,
    platform: "win32",
    packaged: true,
    version: "0.0.9",
  });
  assert.equal(env.Path, "C:\\custom");
  assert.equal(env.KEEP, "yes");
  assert.equal(env.ELECTRON_RUN_AS_NODE, "1");
  assert.equal(env.TASK_HANDOFF_VERSION, "0.0.9");
  assert.equal(env.TASK_HANDOFF_CLOUD_DEVICE_TRUST_AUTO_APPROVE, "1");
});

test("desktop child processes identify development and packaged runtimes", () => {
  const local = buildDesktopChildProcessEnv({ PATH: "/usr/bin", TASK_HANDOFF_DESKTOP_BUNDLED_RUNTIME: "1" }, {
    cloudEnvironmentModulePath: null,
    packaged: false,
  });
  assert.equal(local.TASK_HANDOFF_DESKTOP_BUNDLED_RUNTIME, "0");

  const packaged = buildDesktopChildProcessEnv({ PATH: "/usr/bin", TASK_HANDOFF_DESKTOP_BUNDLED_RUNTIME: "0" }, {
    cloudEnvironmentModulePath: null,
    packaged: true,
  });
  assert.equal(packaged.TASK_HANDOFF_DESKTOP_BUNDLED_RUNTIME, "1");
});

test("desktop child process environment materializes packaged runtime identity and structured overrides", () => {
  const env = buildDesktopChildProcessEnv({ PATH: "/custom/bin", KEEP: "yes" }, {
    cloudEnvironmentModulePath: null,
    platform: "darwin",
    packaged: true,
    version: "2.3.4",
    overrides: {
      TASK_HANDOFF_LOCAL_CONTROLLED_COMMAND_ARGV: JSON.stringify(["/app/TaskHandoff", "/runtime/bin/task-handoff.js", "web"]),
    },
  });
  assert.equal(env.KEEP, "yes");
  assert.equal(env.ELECTRON_RUN_AS_NODE, "1");
  assert.equal(env.TASK_HANDOFF_VERSION, "2.3.4");
  assert.deepEqual(JSON.parse(env.TASK_HANDOFF_LOCAL_CONTROLLED_COMMAND_ARGV), ["/app/TaskHandoff", "/runtime/bin/task-handoff.js", "web"]);
  assert.ok(env.PATH.includes("/opt/homebrew/bin"));
});

test("desktop service commands and UI use the archive while physical assets stay unpacked", () => {
  const repo = path.resolve("/repo");
  assert.deepEqual(resolveDesktopRuntimePaths({ root: repo }), { root: repo, assetsRoot: repo });
  const resourcesPath = path.resolve("/Applications/TaskHandoff.app/Contents/Resources");
  const { root, assetsRoot } = resolveDesktopRuntimePaths({ packaged: true, resourcesPath });
  assert.equal(root, path.join(resourcesPath, "app.asar"));
  assert.equal(assetsRoot, path.join(resourcesPath, "app.asar.unpacked"));
  const control = buildControlPlaneArgs({ root, env: {} });
  assert.equal(control[0], path.join(root, "bin", "task-handoff.js"));
  assert.equal(buildNodeAgentArgs({ root, env: {} })[0], control[0]);
  assert.equal(control[control.indexOf("--static-dir") + 1], path.join(root, "packages", "control-plane-ui", "dist"));
  assert.throws(() => resolveDesktopRuntimePaths({ packaged: true }), /resources path is required/);
});

test("desktop config builds control plane cli args", () => {
  const root = path.resolve("/repo");
  const args = buildControlPlaneArgs({
    root,
    env: {},
    cliEntry: "/repo/bin/task-handoff.js",
    dataDir: "/tmp/data",
    staticDir: "/repo/packages/control-plane-ui/dist",
  });
  assert.deepEqual(args, [
    "/repo/bin/task-handoff.js",
    "control-plane",
    "--host",
    "127.0.0.1",
    "--port",
    "18081",
    "--data-dir",
    "/tmp/data",
    "--static-dir",
    "/repo/packages/control-plane-ui/dist",
    "--auth-mode",
    "disabled",
  ]);
});

test("desktop readiness budget tolerates a cold first launch and stays env-tunable", () => {
  assert.equal(resolveDesktopServiceReadyTimeoutMs({}), 120_000);
  assert.equal(resolveDesktopServiceReadyTimeoutMs({ TASK_HANDOFF_DESKTOP_SERVICE_READY_TIMEOUT_MS: "300000" }), 300_000);
  assert.equal(resolveDesktopServiceReadyTimeoutMs({ TASK_HANDOFF_DESKTOP_SERVICE_READY_TIMEOUT_MS: "120" }), 120_000);
  assert.equal(resolveDesktopServiceReadyTimeoutMs({ TASK_HANDOFF_DESKTOP_SERVICE_READY_TIMEOUT_MS: "nope" }), 120_000);
});

test("desktop config builds node agent cli args", () => {
  const root = path.resolve("/repo");
  const args = buildNodeAgentArgs({
    root,
    env: {},
    cliEntry: "/repo/bin/task-handoff.js",
  });
  assert.deepEqual(args, [
    "/repo/bin/task-handoff.js",
    "node-agent",
    "--host",
    "127.0.0.1",
    "--port",
    "18091",
    "--data-dir",
    path.join(process.env.HOME, ".config", "task-handoff", "desktop-control-plane", "node-agent"),
    "--connection-mode",
    "local-ipc",
    "--ipc-path",
    resolveNodeAgentIpcPath({}),
  ]);
});

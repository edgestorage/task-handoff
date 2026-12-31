const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { CLOUD_ENVIRONMENT_VARIABLES, configuredCloudEnvironmentVariables } = require("../../../shared/cloud-environments.cjs");
const { INSTANCE_DETAIL_ROUTE_PREFIX, identityKeyFromPathname } = require("./control-plane-window-routes.cjs");

const DEFAULT_DESKTOP_CONTROL_PLANE_PORT = 18081;
const DEFAULT_DESKTOP_NODE_AGENT_PORT = 18091;
// A packaged Desktop launch that follows an install or update loads the whole
// Electron/Node module graph and the node-agent SQLite store from cold storage
// while antivirus scans the freshly written files. The first launch therefore
// takes far longer to open its listeners than any later launch, so readiness is
// bounded generously and the child process identity is what fails fast instead.
const DEFAULT_DESKTOP_SERVICE_READY_TIMEOUT_MS = 120_000;
const MINIMUM_DESKTOP_SERVICE_READY_TIMEOUT_MS = 10_000;
const MAXIMUM_DESKTOP_SERVICE_READY_TIMEOUT_MS = 900_000;
// Desktop releases pin the official image market signing key so the store
// works out of the box; operators can override or disable it through env.
const DEFAULT_MARKET_CATALOG_PUBLIC_KEY = "MCowBQYDK2VwAyEAy9WaQML4tkszTZJZJvIfMicxfckT9lmGCKRamZsnWbg=";
const NODE_AGENT_IPC_ENDPOINT_PREFIX = "ipc://";
const POSIX_DESKTOP_EXECUTABLE_PATHS = {
  darwin: ["/usr/local/bin", "/opt/homebrew/bin", "/usr/bin", "/bin", "/usr/sbin", "/sbin"],
  linux: ["/usr/local/sbin", "/usr/local/bin", "/usr/sbin", "/usr/bin", "/sbin", "/bin", "/snap/bin"],
};

function repoRoot() {
  return path.resolve(__dirname, "..", "..", "..");
}

function resolveDesktopRuntimePaths(options = {}) {
  if (!options.packaged) {
    const root = path.resolve(options.root || repoRoot());
    return { root, assetsRoot: root };
  }
  if (!options.resourcesPath) {
    throw new Error("Electron resources path is required in packaged builds.");
  }
  const root = path.join(options.resourcesPath, "app.asar");
  return { root, assetsRoot: `${root}.unpacked` };
}

function resolveControlPlanePort(env = process.env) {
  const value = Number(env.TASK_HANDOFF_DESKTOP_CONTROL_PLANE_PORT || env.TASK_HANDOFF_CONTROL_PLANE_PORT || DEFAULT_DESKTOP_CONTROL_PLANE_PORT);
  return Number.isInteger(value) && value > 0 && value <= 65535 ? value : DEFAULT_DESKTOP_CONTROL_PLANE_PORT;
}

function resolveControlPlaneHost(env = process.env) {
  return env.TASK_HANDOFF_DESKTOP_CONTROL_PLANE_HOST || env.TASK_HANDOFF_CONTROL_PLANE_HOST || "127.0.0.1";
}

function resolveNodeAgentPort(env = process.env) {
  const value = Number(env.TASK_HANDOFF_DESKTOP_NODE_AGENT_PORT || env.TASK_HANDOFF_NODE_AGENT_PORT || DEFAULT_DESKTOP_NODE_AGENT_PORT);
  return Number.isInteger(value) && value > 0 && value <= 65535 ? value : DEFAULT_DESKTOP_NODE_AGENT_PORT;
}

function resolveDesktopServiceReadyTimeoutMs(env = process.env) {
  const value = Number(env.TASK_HANDOFF_DESKTOP_SERVICE_READY_TIMEOUT_MS);
  return Number.isFinite(value)
    && value >= MINIMUM_DESKTOP_SERVICE_READY_TIMEOUT_MS
    && value <= MAXIMUM_DESKTOP_SERVICE_READY_TIMEOUT_MS
    ? value
    : DEFAULT_DESKTOP_SERVICE_READY_TIMEOUT_MS;
}

function resolveNodeAgentHost(env = process.env) {
  return env.TASK_HANDOFF_DESKTOP_NODE_AGENT_HOST || env.TASK_HANDOFF_NODE_AGENT_HOST || "127.0.0.1";
}

function resolveDataDir(env = process.env) {
  return path.resolve(env.TASK_HANDOFF_DESKTOP_DATA_DIR || env.TASK_HANDOFF_CONTROL_PLANE_DATA_DIR || path.join(os.homedir(), ".config", "task-handoff", "desktop-control-plane"));
}

function resolveNodeAgentDataDir(env = process.env) {
  return path.resolve(env.TASK_HANDOFF_DESKTOP_NODE_AGENT_DATA_DIR || env.TASK_HANDOFF_NODE_AGENT_DATA_DIR || path.join(resolveDataDir(env), "node-agent"));
}

function resolveAssistantWorkspaceDir(env = process.env) {
  return path.resolve(
    env.TASK_HANDOFF_ASSISTANT_WORKSPACE_DIR || path.join(os.homedir(), ".config", "task-handoff", "th-assistant"),
  );
}

function resolveNodeAgentIpcPath(env = process.env) {
  if (env.TASK_HANDOFF_DESKTOP_NODE_AGENT_IPC_PATH || env.TASK_HANDOFF_NODE_AGENT_IPC_PATH) {
    return path.resolve(env.TASK_HANDOFF_DESKTOP_NODE_AGENT_IPC_PATH || env.TASK_HANDOFF_NODE_AGENT_IPC_PATH);
  }
  const hash = require("node:crypto").createHash("sha256").update(resolveNodeAgentDataDir(env)).digest("hex").slice(0, 16);
  if (process.platform === "win32") {
    return `\\\\.\\pipe\\task-handoff-node-agent-${hash}`;
  }
  return path.join("/tmp", `task-handoff-node-agent-${process.getuid?.() ?? "user"}`, `${hash}.sock`);
}

function nodeAgentIpcEndpoint(socketPath) {
  return `${NODE_AGENT_IPC_ENDPOINT_PREFIX}${encodeURIComponent(socketPath)}`;
}

function resolveNodeAgentControlEndpoint(env = process.env) {
  return env.TASK_HANDOFF_DESKTOP_NODE_AGENT_CONTROL_ENDPOINT || env.TASK_HANDOFF_NODE_AGENT_CONTROL_ENDPOINT || nodeAgentIpcEndpoint(resolveNodeAgentIpcPath(env));
}

function resolveControlPlaneAuthMode(env = process.env) {
  const value = env.TASK_HANDOFF_DESKTOP_CONTROL_PLANE_AUTH_MODE || env.TASK_HANDOFF_CONTROL_PLANE_AUTH_MODE || "disabled";
  return value === "password" ? "password" : "disabled";
}

function resolveStaticDir(root = repoRoot(), env = process.env) {
  return path.resolve(env.TASK_HANDOFF_CONTROL_PLANE_STATIC_DIR || path.join(root, "packages", "control-plane-ui", "dist"));
}

function resolveCliEntry(root = repoRoot(), env = process.env) {
  return path.resolve(env.TASK_HANDOFF_DESKTOP_CLI || path.join(root, "bin", "task-handoff.js"));
}

function resolveNodeCommand(env = process.env, options = {}) {
  const defaultCommand = options.packaged ? options.execPath || process.execPath : "node";
  if (options.packaged && (!env.TASK_HANDOFF_DESKTOP_CLI || (options.servesUi && !env.TASK_HANDOFF_CONTROL_PLANE_STATIC_DIR))) {
    return defaultCommand;
  }
  return env.TASK_HANDOFF_NODE || env.NODE || defaultCommand;
}

function readBundledMarketCatalogPublicKey(options = {}) {
  if (options.filePath === null) return undefined;
  const filePath = options.filePath || (options.packaged && options.resourcesPath
    ? path.join(options.resourcesPath, "market-catalog-public-key.txt")
    : path.join(repoRoot(), "build", "market-catalog-public-key.txt"));
  try {
    return fs.readFileSync(filePath, "utf8").trim() || undefined;
  } catch {
    return undefined;
  }
}

function resolveMarketCatalogPublicKey(env = process.env, options = {}) {
  const override = env.TASK_HANDOFF_MARKET_CATALOG_PUBLIC_KEY?.trim();
  return override || readBundledMarketCatalogPublicKey(options) || DEFAULT_MARKET_CATALOG_PUBLIC_KEY;
}

function readBundledDesktopEnvironment(options) {
  if (options.cloudEnvironmentModulePath === null) return {};
  const modulePath = path.resolve(options.cloudEnvironmentModulePath || path.join(repoRoot(), "build", "desktop-cloud-environment.cjs"));

  let parsed;
  try {
    parsed = require(modulePath);
  } catch (error) {
    if (error?.code === "MODULE_NOT_FOUND") {
      if (options.packaged) throw new Error(`Packaged desktop cloud environment is missing: ${modulePath}`, { cause: error });
      return {};
    }
    throw new Error(`Bundled desktop cloud environment could not be loaded: ${modulePath}`, { cause: error });
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error(`Bundled desktop cloud environment must export an object: ${modulePath}`);
  }

  return parsed;
}

function bundledCloudVariables(parsed) {
  const environment = {};
  for (const name of Object.values(CLOUD_ENVIRONMENT_VARIABLES)) {
    const value = parsed[name];
    if (value === undefined) continue;
    if (typeof value !== "string") {
      throw new Error(`Bundled desktop cloud environment export must contain string values: ${name}`);
    }
    const trimmed = value.trim();
    if (trimmed) environment[name] = trimmed;
  }
  return configuredCloudEnvironmentVariables(environment);
}

function readBundledCloudEnvironment(options = {}) {
  return bundledCloudVariables(readBundledDesktopEnvironment(options));
}

function resolveDesktopProcessCwd(env = process.env, options = {}) {
  return path.resolve(
    env.TASK_HANDOFF_DESKTOP_PROCESS_CWD
      || (options.packaged ? options.dataDir || resolveDataDir(env) : options.root || repoRoot()),
  );
}

function resolveDesktopProcessEnv(env = process.env, options = {}) {
  const resolved = { ...env };
  const platformPaths = POSIX_DESKTOP_EXECUTABLE_PATHS[options.platform || process.platform];
  if (!platformPaths) {
    return resolved;
  }
  const inheritedPaths = typeof env.PATH === "string" ? env.PATH.split(path.delimiter) : [];
  resolved.PATH = [...new Set([...inheritedPaths, ...platformPaths].filter(Boolean))].join(path.delimiter);
  return resolved;
}

function buildDesktopChildProcessEnv(env = process.env, options = {}) {
  // Packaged cloud trust roots are build-time constants. Process environment
  // may configure an unpackaged development run, but it cannot replace the
  // trust boundary that shipped in the signed application.
  const bundled = readBundledDesktopEnvironment(options);
  const resolved = { ...env, ...bundledCloudVariables(bundled) };
  if (options.packaged && bundled.TASK_HANDOFF_TH_MINI_APPS_ENABLED !== undefined) {
    const flag = bundled.TASK_HANDOFF_TH_MINI_APPS_ENABLED;
    if (flag !== "0" && flag !== "1") throw new Error("Invalid bundled TASK_HANDOFF_TH_MINI_APPS_ENABLED");
    resolved.TASK_HANDOFF_TH_MINI_APPS_ENABLED ??= flag;
  }
  configuredCloudEnvironmentVariables(resolved);
  return {
    ...resolveDesktopProcessEnv(resolved, options),
    ...(options.packaged
      ? { ELECTRON_RUN_AS_NODE: "1", TASK_HANDOFF_DESKTOP_BUNDLED_RUNTIME: "1" }
      : { TASK_HANDOFF_DESKTOP_BUNDLED_RUNTIME: "0" }),
    ...(options.version ? { TASK_HANDOFF_VERSION: options.version } : {}),
    ...(options.overrides || {}),
  };
}

function controlPlaneUrl(options = {}) {
  const host = options.host || resolveControlPlaneHost(options.env);
  const port = options.port || resolveControlPlanePort(options.env);
  return `http://${host}:${port}`;
}

function resolveControlPlaneWindowUrl(url, options = {}) {
  const base = options.baseUrl || controlPlaneUrl(options);
  const parsedUrl = new URL(String(url || ""), base);
  if (parsedUrl.origin !== new URL(base).origin) throw new Error("Only same-origin control plane windows are supported.");
  if (parsedUrl.hash) throw new Error("Control plane child window fragments are not supported.");
  if (parsedUrl.pathname === "/repository-workspace") return parsedUrl;
  if (parsedUrl.search) throw new Error("Control plane child window query parameters are not supported.");
  const identityKey = identityKeyFromPathname(parsedUrl.pathname);
  if (!identityKey && /^\/instance-detail\/[^/]+$/.test(parsedUrl.pathname)) {
    throw new Error("Instance detail window id is invalid.");
  }
  if (!identityKey) throw new Error("Only approved control plane child window routes are supported.");
  return parsedUrl;
}

function nodeAgentUrl(options = {}) {
  const host = options.host || resolveNodeAgentHost(options.env);
  const port = options.port || resolveNodeAgentPort(options.env);
  return `http://${host}:${port}`;
}

function buildControlPlaneArgs(options = {}) {
  const root = options.root || repoRoot();
  const env = options.env || process.env;
  const host = options.host || resolveControlPlaneHost(env);
  const port = options.port || resolveControlPlanePort(env);
  const dataDir = options.dataDir || resolveDataDir(env);
  const staticDir = options.staticDir || resolveStaticDir(root, env);
  const cliEntry = options.cliEntry || resolveCliEntry(root, env);
  return [
    cliEntry,
    "control-plane",
    "--host",
    host,
    "--port",
    String(port),
    "--data-dir",
    dataDir,
    "--static-dir",
    staticDir,
    "--auth-mode",
    resolveControlPlaneAuthMode(env),
  ];
}

function buildNodeAgentArgs(options = {}) {
  const root = options.root || repoRoot();
  const env = options.env || process.env;
  const host = options.host || resolveNodeAgentHost(env);
  const port = options.port || resolveNodeAgentPort(env);
  const dataDir = options.dataDir || resolveNodeAgentDataDir(env);
  const ipcPath = options.ipcPath || resolveNodeAgentIpcPath(env);
  const cliEntry = options.cliEntry || resolveCliEntry(root, env);
  return [
    cliEntry,
    "node-agent",
    "--host",
    host,
    "--port",
    String(port),
    "--data-dir",
    dataDir,
    "--connection-mode",
    "local-ipc",
    "--ipc-path",
    ipcPath,
  ];
}

function validateDesktopInputs(options = {}) {
  const root = options.root || repoRoot();
  const staticDir = options.staticDir || resolveStaticDir(root, options.env || process.env);
  const cliEntry = options.cliEntry || resolveCliEntry(root, options.env || process.env);
  return {
    cliEntry,
    cliReady: fs.existsSync(cliEntry),
    staticDir,
    staticReady: fs.existsSync(path.join(staticDir, "index.html")),
  };
}

module.exports = {
  DEFAULT_DESKTOP_SERVICE_READY_TIMEOUT_MS,
  DEFAULT_MARKET_CATALOG_PUBLIC_KEY,
  buildControlPlaneArgs,
  buildDesktopChildProcessEnv,
  buildNodeAgentArgs,
  controlPlaneUrl,
  nodeAgentUrl,
  readBundledCloudEnvironment,
  repoRoot,
  resolveCliEntry,
  resolveAssistantWorkspaceDir,
  resolveControlPlaneAuthMode,
  resolveControlPlaneHost,
  resolveControlPlanePort,
  resolveControlPlaneWindowUrl,
  resolveDataDir,
  resolveMarketCatalogPublicKey,
  resolveDesktopProcessCwd,
  resolveDesktopProcessEnv,
  resolveDesktopRuntimePaths,
  resolveDesktopServiceReadyTimeoutMs,
  resolveNodeAgentControlEndpoint,
  resolveNodeAgentDataDir,
  resolveNodeAgentHost,
  resolveNodeAgentIpcPath,
  resolveNodeAgentPort,
  resolveNodeCommand,
  resolveStaticDir,
  validateDesktopInputs,
};

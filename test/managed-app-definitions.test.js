const assert = require("node:assert/strict");
const test = require("node:test");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { EventEmitter } = require("node:events");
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

const {
  detectFinalComputerCapabilities,
  detectManagedApp,
  detectManagedAppOwnership,
  detectManagedAppManagementSource,
  managedAppProjection,
  selectInstallRecipe,
} = require("../packages/app-runtime/src/managed-apps.ts");
const {
  builtinAppCatalog,
  builtinManagedAppDefinitions,
  publicManagedAppDefinitions,
} = require("../packages/app-runtime/src/catalog.ts");
const { ManagedApps, managedAppLauncherPath } = require("../packages/app-runtime/src/managed-node-apps.ts");
const {
  builtinManagedAppRegistry,
  createManagedAppRegistry,
} = require("../packages/app-runtime/src/managed-app-definitions/index.ts");
const {
  resolveExecutable,
} = require("../packages/core/src/core/executable-resolver.ts");
const {
  resolveApp,
  resolveAppExecutable,
} = require("../packages/app-runtime/src/catalog.ts");
const {
  createCodexRuntime,
  CODEX_APP_SERVER_READY_TIMEOUT_MS,
} = require("../packages/app-runtime/src/managed-app-definitions/codex/runtime.ts");
const {
  codexAppServerSocketPath,
  codexAppServerTransport,
} = require("../packages/app-runtime/src/runtime-utils.ts");

function executable(directory, name) {
  fs.mkdirSync(directory, { recursive: true });
  const filePath = path.join(directory, name);
  fs.writeFileSync(filePath, "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  return filePath;
}

test("Terminal checks the shell executable without running a version probe", () => {
  const terminal = builtinManagedAppDefinitions({ env: { SHELL: "cmd.exe" } }).find((app) => app.launcher.id === "terminal-tty");
  const version = () => assert.fail("an interactive shell must not be used as a version command");
  const installed = detectManagedApp(terminal, { executable: () => "cmd.exe", version });
  assert.equal(installed.state, "installed");
  assert.equal(installed.version, undefined);
  assert.equal(detectManagedApp(terminal, { executable: () => undefined, version }).state, "not-installed");
});

test("executable resolvers stop at PATH before NVM and Homebrew", (context) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "app-resolver-path-"));
  context.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const pathBin = path.join(root, "path-bin");
  const nvmDir = path.join(root, "nvm");
  const nvmBin = path.join(nvmDir, "versions", "node", "v24.1.0", "bin");
  const brewBin = path.join(root, "brew", "bin");
  const expected = executable(pathBin, "codex");
  executable(nvmBin, "codex");
  executable(brewBin, "codex");

  const resolution = resolveExecutable("codex", {
    env: { PATH: pathBin, NVM_DIR: nvmDir },
    platform: "darwin",
    homeDir: root,
    homebrewBinDirectories: [brewBin],
  });

  assert.equal(resolution.resolver, "path");
  assert.equal(resolution.executable, expected);
  assert.equal(resolution.env, undefined);
});

test("NVM resolver uses the default Node version and binds its bin directory to launch env", (context) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "app-resolver-nvm-"));
  context.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const nvmDir = path.join(root, "nvm");
  const olderBin = path.join(nvmDir, "versions", "node", "v20.1.0", "bin");
  const defaultBin = path.join(nvmDir, "versions", "node", "v22.2.0", "bin");
  executable(olderBin, "codex");
  const expected = executable(defaultBin, "codex");
  fs.mkdirSync(path.join(nvmDir, "alias"), { recursive: true });
  fs.writeFileSync(path.join(nvmDir, "alias", "default"), "22.2.0\n");

  const resolution = resolveExecutable("codex", {
    env: { PATH: "/missing", NVM_DIR: nvmDir },
    platform: "darwin",
    homeDir: root,
    homebrewBinDirectories: [],
  });

  assert.equal(resolution.resolver, "nvm");
  assert.equal(resolution.executable, expected);
  assert.equal(resolution.env.NVM_BIN, defaultBin);
  assert.equal(resolution.env.NVM_DIR, nvmDir);
  assert.equal(resolution.env.PATH, `${defaultBin}${path.delimiter}/missing`);
});

test("Homebrew resolver runs only after PATH and NVM miss", (context) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "app-resolver-brew-"));
  context.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const brewBin = path.join(root, "brew", "bin");
  const expected = executable(brewBin, "codex");

  const resolution = resolveExecutable("codex", {
    env: { PATH: "/missing", NVM_DIR: path.join(root, "missing-nvm") },
    platform: "darwin",
    homeDir: root,
    homebrewBinDirectories: [brewBin],
  });

  assert.equal(resolution.resolver, "homebrew");
  assert.equal(resolution.executable, expected);
  assert.equal(resolution.env.PATH, `${brewBin}${path.delimiter}/missing`);
});

test("catalog launchers retain the resolved executable environment", (context) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "app-resolver-launch-"));
  context.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const nvmDir = path.join(root, "nvm");
  const nvmBin = path.join(nvmDir, "versions", "node", "v24.1.0", "bin");
  const expected = executable(nvmBin, "codex");
  const app = resolveAppExecutable(
    { id: "codex", name: "Codex", kind: "tty", command: "codex", env: { NVM_DIR: nvmDir } },
    { PATH: "/missing" },
  );

  assert.equal(app.command, expected);
  assert.equal(app.env.NVM_BIN, nvmBin);
  assert.equal(app.env.PATH, `${nvmBin}${path.delimiter}/missing`);
});

test("Codex runtime removes a pre-existing fixed socket and only reuses its own child", (context) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "codex-owned-app-server-"));
  const socketRoot = path.join(root, "sockets");
  const runtimeDir = path.join(root, "runtime");
  const logDir = path.join(root, "logs");
  fs.mkdirSync(socketRoot, { recursive: true });
  const previousSocketDir = process.env.TASK_HANDOFF_CODEX_APP_SERVER_SOCKET_DIR;
  process.env.TASK_HANDOFF_CODEX_APP_SERVER_SOCKET_DIR = socketRoot;
  context.after(() => {
    if (previousSocketDir === undefined) delete process.env.TASK_HANDOFF_CODEX_APP_SERVER_SOCKET_DIR;
    else process.env.TASK_HANDOFF_CODEX_APP_SERVER_SOCKET_DIR = previousSocketDir;
    fs.rmSync(root, { recursive: true, force: true });
  });

  const socketPath = codexAppServerSocketPath(path.join(runtimeDir, "codex-app-server"));
  fs.mkdirSync(path.dirname(socketPath), { recursive: true });
  fs.writeFileSync(socketPath, "external-stale-socket");
  let spawnCount = 0;
  let staleSocketRemovedBeforeSpawn = false;
  const child = new EventEmitter();
  Object.assign(child, {
    pid: 4242,
    killed: false,
    exitCode: null,
    kill() {
      this.killed = true;
      this.exitCode = 0;
      return true;
    },
  });
  const runtime = createCodexRuntime({
    paths: { runtimeDir, logDir },
    allocatePort: () => 8101,
    hasCommand: () => true,
    spawnLogged: (_command, args) => {
      spawnCount += 1;
      assert.equal(args.at(-1), `unix://${socketPath}`);
      staleSocketRemovedBeforeSpawn = !fs.existsSync(socketPath);
      fs.writeFileSync(socketPath, "controlled-instance-socket");
      return child;
    },
    stopProcessTree: (candidate) => candidate.kill("SIGTERM"),
    waitForUnixSocket: (candidate) => assert.equal(fs.readFileSync(candidate, "utf8"), "controlled-instance-socket"),
    patchSession: () => {},
  });

  const first = runtime.sharedResource.acquire("codex", root, process.env, "consumer-one");
  const second = runtime.sharedResource.acquire("codex", root, process.env, "consumer-two");

  assert.equal(staleSocketRemovedBeforeSpawn, true);
  assert.equal(spawnCount, 1);
  assert.equal(second.details.pid, first.details.pid);
  assert.equal(second.details.socketPath, first.details.socketPath);
  runtime.stopAll();
});

test("the codex app-server transport stays on unix sockets except on Windows", () => {
  assert.equal(codexAppServerTransport({}, "darwin"), "unix");
  assert.equal(codexAppServerTransport({}, "linux"), "unix");
  assert.equal(codexAppServerTransport({}, "win32"), "ws");
  // The override keeps both paths exercisable from a single machine.
  assert.equal(codexAppServerTransport({ TASK_HANDOFF_CODEX_APP_SERVER_TRANSPORT: "ws" }, "linux"), "ws");
  assert.equal(codexAppServerTransport({ TASK_HANDOFF_CODEX_APP_SERVER_TRANSPORT: "unix" }, "win32"), "unix");
  assert.equal(codexAppServerTransport({ TASK_HANDOFF_CODEX_APP_SERVER_TRANSPORT: "  WS  " }, "linux"), "ws");
  assert.equal(codexAppServerTransport({ TASK_HANDOFF_CODEX_APP_SERVER_TRANSPORT: "nonsense" }, "linux"), "unix");
});

test("the websocket app-server transport listens on loopback behind a capability token", (context) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "codex-ws-app-server-"));
  const runtimeDir = path.join(root, "runtime");
  const logDir = path.join(root, "logs");
  const previousTransport = process.env.TASK_HANDOFF_CODEX_APP_SERVER_TRANSPORT;
  process.env.TASK_HANDOFF_CODEX_APP_SERVER_TRANSPORT = "ws";
  context.after(() => {
    if (previousTransport === undefined) delete process.env.TASK_HANDOFF_CODEX_APP_SERVER_TRANSPORT;
    else process.env.TASK_HANDOFF_CODEX_APP_SERVER_TRANSPORT = previousTransport;
    fs.rmSync(root, { recursive: true, force: true });
  });

  const child = new EventEmitter();
  Object.assign(child, {
    pid: 5150,
    killed: false,
    exitCode: null,
    kill() {
      this.killed = true;
      this.exitCode = 0;
      return true;
    },
  });
  let readyUrl;
  let tokenAtSpawn;
  let tokenFile;
  let logHeader;
  const runtime = createCodexRuntime({
    paths: { runtimeDir, logDir },
    allocatePort: () => 8107,
    hasCommand: () => true,
    spawnLogged: (_command, args, _env, _logDir, _logName, _cwd, header) => {
      logHeader = header;
      const listenIndex = args.indexOf("--listen");
      assert.equal(args[listenIndex + 1], "ws://127.0.0.1:8107");
      assert.equal(args[args.indexOf("--ws-auth") + 1], "capability-token");
      tokenFile = args[args.indexOf("--ws-token-file") + 1];
      assert.equal(path.dirname(tokenFile), path.join(runtimeDir, "codex-app-server"));
      tokenAtSpawn = fs.readFileSync(tokenFile, "utf8");
      assert.equal(tokenAtSpawn.length > 20, true);
      return child;
    },
    stopProcessTree: (candidate) => candidate.kill("SIGTERM"),
    waitForUnixSocket: () => { throw new Error("the websocket transport must not probe a unix socket"); },
    waitForHttp: (url, headers, timeoutMs) => {
      readyUrl = url;
      assert.deepEqual(headers, {});
      assert.equal(timeoutMs, CODEX_APP_SERVER_READY_TIMEOUT_MS);
    },
    patchSession: () => {},
  });

  const info = runtime.sharedResource.acquire("codex", root, process.env, "consumer-one");
  // The launch has to stay diagnosable from its own log when it never becomes
  // ready, which on win32 is the only signal a failed shim leaves behind.
  assert.equal(logHeader, "codex app-server");
  assert.equal(readyUrl, "http://127.0.0.1:8107/readyz");
  assert.equal(info.details.transport, "ws");
  assert.equal(info.details.endpoint, "ws://127.0.0.1:8107");
  assert.equal(info.details.socketPath, undefined);
  assert.equal(info.details.tokenFile, tokenFile);
  assert.equal(info.details.pid, 5150);

  runtime.stopAll();
  assert.equal(fs.existsSync(tokenFile), false);
});

test("managed AI providers own their resume arguments", () => {
  const codex = builtinManagedAppRegistry.provider("codex");
  const claude = builtinManagedAppRegistry.provider("claude");
  const terminal = builtinManagedAppRegistry.provider("terminal-tty");

  assert.equal(codex.capabilities.supportsAiSessionResume, true);
  assert.deepEqual(codex.aiSessionResumeArgs("codex-session"), ["resume", "codex-session"]);
  assert.equal(claude.capabilities.supportsAiSessionResume, true);
  assert.deepEqual(claude.aiSessionResumeArgs("claude-session"), ["--resume", "claude-session"]);
  assert.equal(Boolean(terminal.capabilities?.supportsAiSessionResume), false);
  assert.equal(terminal.aiSessionResumeArgs, undefined);
});

test("managed app providers own their program-specific runtime hooks", () => {
  const host = {
    paths: { dataDir: fs.mkdtempSync(path.join(os.tmpdir(), "task-handoff-app-runtime-paths-")) },
    allocatePort: () => 8101,
    hasCommand: () => true,
    spawnLogged: () => { throw new Error("not used"); },
    stopProcessTree: () => {},
    waitForUnixSocket: () => {},
    patchSession: () => {},
  };
  const runtimeFor = (id) => builtinManagedAppRegistry.provider(id).createRuntime?.(host);

  assert.equal(typeof runtimeFor("codex").prepareTtyLaunch, "function");
  assert.equal(typeof runtimeFor("codex").sharedResource.ensure, "function");
  assert.equal(typeof runtimeFor("claude").prepareTtyLaunch, "function");
  assert.equal(typeof runtimeFor("chromium").prepareGuiArgs, "function");
  assert.equal(typeof runtimeFor("terminal-gui").prepareGuiArgs, "function");
  assert.equal(typeof runtimeFor("vscode-web").prepareWebSession, "function");
  assert.equal(runtimeFor("terminal-tty"), undefined);
});

function definition(overrides = {}) {
  return {
    launcher: { id: "tool", name: "Tool", kind: "tty", command: "tool" },
    detection: [{ type: "launcher-executable", versionArgs: ["--version"] }],
    distribution: {
      recipes: [{ type: "system-package", platforms: ["linux"], arches: ["x64"], installer: "apt", packages: ["tool"], privilege: "passwordless-sudo" }],
    },
    ...overrides,
  };
}

test("final computer capabilities are normalized from the controlled computer", () => {
  assert.deepEqual(detectFinalComputerCapabilities({
    platform: "linux",
    arch: "x64",
    getuid: () => 1000,
    canPasswordlessSudo: () => true,
    executable: (command) => command === "apt" || command === "sudo" ? `/usr/bin/${command}` : undefined,
  }), { platform: "linux", arch: "x64", installers: ["apt"], privilege: "passwordless-sudo" });

  assert.deepEqual(detectFinalComputerCapabilities({
    platform: "linux",
    arch: "arm64",
    getuid: () => 1000,
    canPasswordlessSudo: () => false,
    npmGlobalWritable: () => true,
    executable: (command) => command === "npm" ? "/usr/bin/npm" : undefined,
  }), { platform: "linux", arch: "arm64", installers: ["npm"], privilege: "user", installerAccess: { npmGlobalWritable: true } });

  assert.deepEqual(detectFinalComputerCapabilities({
    platform: "haiku",
    arch: "mips",
    getuid: () => 0,
    executable: () => undefined,
  }), { platform: "unknown", arch: "unknown", installers: [], privilege: "root" });
});

test("recipe selection uses exact final-computer platform, arch, installer, and privilege", () => {
  const app = definition();
  const supported = { platform: "linux", arch: "x64", installers: ["apt"], privilege: "passwordless-sudo" };
  assert.equal(selectInstallRecipe(app, supported).recipe.type, "system-package");
  assert.equal(selectInstallRecipe(app, { ...supported, platform: "darwin" }).reason.code, "UNSUPPORTED_PLATFORM");
  assert.equal(selectInstallRecipe(app, { ...supported, arch: "arm64" }).reason.code, "UNSUPPORTED_PLATFORM");
  assert.equal(selectInstallRecipe(app, { ...supported, installers: [] }).reason.code, "INSTALLER_UNAVAILABLE");
  assert.equal(selectInstallRecipe(app, { ...supported, privilege: "user" }).reason.code, "INSUFFICIENT_PRIVILEGE");
  assert.equal(Object.hasOwn(supported, "runtime"), false);
});

test("detection, not launcher registration, determines installed and broken states", () => {
  const app = definition({
    detection: [
      { type: "launcher-executable", versionArgs: ["--version"] },
      { type: "executable", command: "tool-helper" },
    ],
  });
  assert.equal(detectManagedApp(app, { executable: () => undefined }).state, "not-installed");
  assert.equal(detectManagedApp(app, { executable: (command) => command === "tool" ? "/external/bin/tool" : undefined }).state, "broken");
  assert.deepEqual(detectManagedApp(app, {
    executable: (command) => `/external/bin/${command}`,
    version: () => "tool 1.2.3\n",
  }), { state: "installed", executablePaths: ["/external/bin/tool", "/external/bin/tool-helper"], version: "tool 1.2.3" });
});

test("installed launchers report their version without caller-provided probing", () => {
  const app = definition({ detection: [{ type: "launcher-executable", versionArgs: ["--version"] }] });
  const detected = detectManagedApp(app, {
    executable: (command) => command === "tool" ? process.execPath : undefined,
  });
  assert.equal(detected.state, "installed");
  assert.match(detected.version || "", /^v\d+\./);
});

test("version probing uses the supplied runtime environment", (context) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "managed-version-env-"));
  context.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const privateBin = path.join(root, "private-bin");
  const tool = path.join(root, "tool");
  fs.mkdirSync(privateBin, { recursive: true });
  fs.writeFileSync(path.join(privateBin, "node"), "#!/bin/sh\nprintf 'private-node 1.2.3\\n'\n", { mode: 0o755 });
  fs.writeFileSync(tool, "#!/usr/bin/env node\nconsole.log('host-node');\n", { mode: 0o755 });
  const app = definition({
    launcher: { id: "tool", name: "tool", kind: "tty", command: tool },
    detection: [{ type: "launcher-executable", versionArgs: ["--version"] }],
  });

  const detected = detectManagedApp(app, { env: { ...process.env, PATH: privateBin } });

  assert.equal(detected.state, "installed");
  assert.equal(detected.version, "private-node 1.2.3");
});

test("managed projection derives actions without exposing trusted recipe details", () => {
  const app = definition();
  const capabilities = { platform: "linux", arch: "x64", installers: ["apt"], privilege: "passwordless-sudo" };
  const projection = managedAppProjection(app, { state: "not-installed", executablePaths: [] }, capabilities);
  assert.equal(projection.state, "not-installed");
  assert.equal(projection.canInstall, true);
  assert.equal(projection.canUninstall, false);
  assert.equal(projection.canUpdate, false);
  assert.equal(projection.updateReason.code, "NOT_INSTALLED");
  assert.equal(JSON.stringify(projection).includes("packages"), false);
  assert.equal(JSON.stringify(projection).includes("command"), false);
});

test("managed projection exposes update capability only for recipe-managed installed apps", () => {
  const app = definition();
  const capabilities = { platform: "linux", arch: "x64", installers: ["apt"], privilege: "passwordless-sudo" };
  const installed = managedAppProjection(app, { state: "installed", executablePaths: ["/usr/bin/tool"] }, capabilities, "recipe");
  assert.equal(installed.canUpdate, true);
  assert.equal(installed.updateReason, undefined);
  const broken = managedAppProjection(app, { state: "broken", executablePaths: ["/usr/bin/tool"] }, capabilities, "recipe");
  assert.equal(broken.canUpdate, true);
  const bundled = definition({ distribution: { recipes: [{ type: "bundled", platforms: ["linux"] }] } });
  const bundledProjection = managedAppProjection(bundled, { state: "installed", executablePaths: ["/usr/bin/tool"] }, capabilities, "bundled");
  assert.equal(bundledProjection.canUpdate, false);
  assert.equal(bundledProjection.updateReason.code, "BUNDLED");
});

test("node-package ownership requires the detected executable to resolve into the managed package", async () => {
  const nodeApp = definition({
    distribution: { recipes: [{ type: "node-package", platforms: ["linux"], installer: "npm", packages: ["@vendor/tool"], privilege: "user" }] },
  });
  const detected = { state: "installed", executablePaths: ["/usr/local/bin/tool"] };
  const capabilities = { platform: "linux", arch: "x64", installers: ["npm"], privilege: "user", installerAccess: { npmGlobalWritable: true } };
  const baseOptions = {
    runCommand: async () => ({ exitCode: 0, stdout: "/usr/local/lib/node_modules\n", stderr: "" }),
    readFile: async () => JSON.stringify({ bin: { tool: "cli.js" } }),
  };
  assert.equal(await detectManagedAppManagementSource(nodeApp, detected, capabilities, {
    ...baseOptions,
    realpath: async (value) => value === "/usr/local/bin/tool" ? "/usr/local/lib/node_modules/@vendor/tool/cli.js" : value,
  }), "recipe");
  assert.equal(await detectManagedAppManagementSource(nodeApp, detected, capabilities, {
    ...baseOptions,
    realpath: async (value) => value === "/usr/local/bin/tool" ? "/opt/external/tool" : value,
  }), "external");
  const external = managedAppProjection(nodeApp, detected, capabilities, "external");
  assert.equal(external.canUninstall, false);
  assert.equal(external.uninstallReason.code, "EXTERNALLY_MANAGED");
  assert.equal(external.canUpdate, false);
  assert.equal(external.updateReason.code, "EXTERNALLY_MANAGED");
});

test("node-package ownership retains the recipe whose npm prefix owns the executable", async () => {
  const nodeApp = definition({
    distribution: { recipes: [
      { type: "node-package", platforms: ["linux"], installer: "npm", packages: ["@vendor/tool"], privilege: "user" },
      { type: "node-package", platforms: ["linux"], installer: "npm", packages: ["@vendor/tool"], privilege: "passwordless-sudo" },
    ] },
  });
  const detected = { state: "installed", executablePaths: ["/usr/local/bin/tool"] };
  const capabilities = { platform: "linux", arch: "x64", installers: ["npm"], privilege: "passwordless-sudo", installerAccess: { npmGlobalWritable: true } };
  const ownership = await detectManagedAppOwnership(nodeApp, detected, capabilities, {
    runCommand: async (executable) => ({ exitCode: 0, stdout: executable === "sudo" ? "/usr/local/lib/node_modules\n" : "/home/agent/lib/node_modules\n", stderr: "" }),
    readFile: async () => JSON.stringify({ bin: { tool: "cli.js" } }),
    realpath: async (value) => value === "/usr/local/bin/tool" ? "/usr/local/lib/node_modules/@vendor/tool/cli.js" : value,
  });
  assert.equal(ownership.source, "recipe");
  assert.equal(ownership.recipe.privilege, "passwordless-sudo");
});

test("system-package ownership is established by the package manager, not executable presence", async () => {
  const app = definition();
  const detected = { state: "installed", executablePaths: ["/usr/bin/tool"] };
  const capabilities = { platform: "linux", arch: "x64", installers: ["apt"], privilege: "passwordless-sudo" };
  const options = {
    realpath: async (value) => value,
    runCommand: async () => ({ exitCode: 0, stdout: "tool:amd64: /usr/bin/tool\n", stderr: "" }),
  };
  assert.equal(await detectManagedAppManagementSource(app, detected, capabilities, options), "recipe");
  assert.equal(await detectManagedAppManagementSource(app, detected, capabilities, {
    ...options,
    runCommand: async () => ({ exitCode: 0, stdout: "other-package: /usr/bin/tool\n", stderr: "" }),
  }), "external");
});

test("archive ownership requires a validated controlled-instance manifest", async () => {
  const app = definition({
    distribution: { recipes: [{ type: "archive", platforms: ["linux"], url: "https://example.test/tool.tar.gz", sha256: "a".repeat(64), format: "tar.gz", installRoot: "tool" }] },
  });
  const detected = { state: "installed", executablePaths: ["/managed/tool/bin/tool"] };
  const capabilities = { platform: "linux", arch: "x64", installers: [], privilege: "user" };
  assert.equal(await detectManagedAppManagementSource(app, detected, capabilities, { archiveManifestOwned: async () => true }), "recipe");
  assert.equal(await detectManagedAppManagementSource(app, detected, capabilities, { archiveManifestOwned: async () => false }), "external");
});

test("builtin definitions are the single launcher source and custom launchers are not managed", () => {
  const definitions = builtinManagedAppDefinitions({ includeOptional: true });
  const catalog = builtinAppCatalog({ includeOptional: true });
  assert.deepEqual(catalog, definitions.filter((entry) => entry.launchable !== false).map((entry) => entry.launcher));
  const thctl = definitions.find((entry) => entry.launcher.id === "thctl");
  assert.equal(thctl.launchable, false);
  assert.equal(thctl.launcher.kind, "tty");
  assert.equal(catalog.some((entry) => entry.id === "thctl"), false);
  assert.equal(thctl.distribution.recipes[0].type, "node-package");
  assert.equal(thctl.distribution.recipes[0].installer, "npm");
  assert.deepEqual(thctl.distribution.recipes[0].packages, ["@task-handoff/thctl"]);
  assert.equal(definitions.find((entry) => entry.launcher.id === "chromium").distribution.recipes[0].type, "system-package");
  const codex = definitions.find((entry) => entry.launcher.id === "codex");
  assert.equal(codex.distribution.recipes.every((recipe) => recipe.type === "native-package"), true);
  assert.equal(codex.distribution.recipes.every((recipe) => recipe.package === "@openai/codex"), true);
  assert.equal(codex.distribution.recipes[0].version, "0.165.0");
  assert.equal(codex.distribution.recipes.length, 6);
  assert.deepEqual(codex.distribution.recipes.map((recipe) => `${recipe.platforms[0]}-${recipe.arches[0]}`), [
    "linux-x64", "linux-arm64", "darwin-x64", "darwin-arm64", "win32-x64", "win32-arm64",
  ]);
  assert.equal(codex.distribution.recipes.every((recipe) => recipe.integrity.startsWith("sha512-")), true);
  assert.equal(codex.distribution.recipes.every((recipe) => recipe.launchPath.startsWith("vendor/") && recipe.launchPath.includes("/bin/codex")), true);
  assert.equal(codex.distribution.recipes.some((recipe) => Object.hasOwn(recipe, "installer") || Object.hasOwn(recipe, "managed")), false);
  const opencode = definitions.find((entry) => entry.launcher.id === "opencode");
  assert.equal(opencode.distribution.recipes.every((recipe) => recipe.type === "native-package"), true);
  assert.equal(opencode.distribution.recipes.length, 8);
  assert.equal(opencode.distribution.recipes[0].version, "1.18.30");
  assert.equal(opencode.distribution.recipes.filter((recipe) => recipe.libc === "musl").length, 2);
  assert.equal(opencode.distribution.recipes.some((recipe) => Object.hasOwn(recipe, "installer") || Object.hasOwn(recipe, "managed")), false);
  const claude = definitions.find((entry) => entry.launcher.id === "claude");
  assert.equal(claude.distribution.recipes.every((recipe) => recipe.type === "native-package"), true);
  assert.equal(claude.distribution.recipes.length, 8);
  assert.equal(claude.distribution.recipes[0].version, "2.1.286");
  assert.equal(claude.distribution.recipes.every((recipe) => recipe.package.startsWith("@anthropic-ai/claude-code-")), true);
  assert.equal(claude.distribution.recipes.filter((recipe) => recipe.libc === "musl").length, 2);
  assert.equal(claude.distribution.recipes.filter((recipe) => recipe.platforms[0] === "win32").every((recipe) => recipe.launchPath === "claude.exe"), true);
  assert.equal(claude.distribution.recipes.filter((recipe) => recipe.platforms[0] !== "win32").every((recipe) => recipe.launchPath === "claude"), true);
  assert.equal(claude.distribution.recipes.some((recipe) => Object.hasOwn(recipe, "installer") || Object.hasOwn(recipe, "managed")), false);
  assert.equal(selectInstallRecipe(claude, {
    platform: "linux", arch: "x64", installers: ["npm"], privilege: "passwordless-sudo", installerAccess: { npmGlobalWritable: true },
  }).recipe.privilege, "user");
  assert.equal(selectInstallRecipe(claude, {
    platform: "linux", arch: "x64", installers: [], privilege: "user",
  }, { libc: "musl" }).recipe.package, "@anthropic-ai/claude-code-linux-x64-musl");
  assert.equal(selectInstallRecipe(claude, {
    platform: "freebsd", arch: "x64", installers: ["npm"], privilege: "root",
  }).reason.code, "UNSUPPORTED_PLATFORM");
  assert.equal(selectInstallRecipe(claude, {
    platform: "linux", arch: "ppc64", installers: ["npm"], privilege: "root",
  }).reason.code, "UNSUPPORTED_PLATFORM");
  const codexProjection = managedAppProjection(codex, { state: "installed", executablePaths: ["/usr/local/bin/codex"] }, {
    platform: "linux", arch: "x64", installers: ["npm"], privilege: "passwordless-sudo",
  });
  assert.equal(codexProjection.canUninstall, true);
  const missingCodexProjection = managedAppProjection(codex, { state: "not-installed", executablePaths: [] }, {
    platform: "linux", arch: "arm64", installers: [], privilege: "user",
  });
  assert.equal(missingCodexProjection.canInstall, true);
  const readOnlyCodexProjection = managedAppProjection(codex, { state: "not-installed", executablePaths: [] }, {
    platform: "linux", arch: "arm64", installers: ["npm"], privilege: "user", installerAccess: { npmGlobalWritable: false },
  });
  assert.equal(readOnlyCodexProjection.canInstall, true);
  const readOnlyThctlProjection = managedAppProjection(thctl, { state: "not-installed", executablePaths: [] }, {
    platform: "linux", arch: "arm64", installers: ["npm"], privilege: "user", installerAccess: { npmGlobalWritable: false },
  });
  assert.equal(readOnlyThctlProjection.canInstall, true);
  assert.equal(readOnlyThctlProjection.installReason, undefined);
  const readOnlyNodePackageProjection = managedAppProjection(definition({
    distribution: { recipes: [{ type: "node-package", platforms: ["linux"], installer: "npm", packages: ["@vendor/tool"], privilege: "user" }] },
  }), { state: "not-installed", executablePaths: [] }, {
    platform: "linux", arch: "arm64", installers: ["npm"], privilege: "user", installerAccess: { npmGlobalWritable: false },
  });
  assert.equal(readOnlyNodePackageProjection.canInstall, false);
  assert.equal(readOnlyNodePackageProjection.installReason.code, "INSTALLER_NOT_WRITABLE");
  const publicDefinitions = publicManagedAppDefinitions({ includeOptional: true });
  assert.equal(publicDefinitions.some((entry) => entry.id === "custom-tool"), false);
  assert.equal(publicDefinitions.some((entry) => Object.hasOwn(entry, "command") || Object.hasOwn(entry, "args")), false);
  assert.equal(publicDefinitions.some((entry) => Object.hasOwn(entry, "distribution") || Object.hasOwn(entry, "packages")), false);
});

test("managed app providers isolate program definitions behind an extensible registry", () => {
  const provider = {
    id: "future-tool",
    optional: true,
    capabilities: { supportsCwdSelection: true },
    enabled: ({ env }) => env.ENABLE_FUTURE_TOOL === "1",
    definition: ({ env }) => definition({
      launcher: {
        id: "future-tool",
        name: "Future Tool",
        kind: "tty",
        command: env.FUTURE_TOOL_COMMAND || "future-tool",
      },
    }),
  };
  const registry = createManagedAppRegistry([provider]);

  assert.deepEqual(registry.definitions({ env: {} }), []);
  assert.equal(registry.definitions({ env: { ENABLE_FUTURE_TOOL: "1", FUTURE_TOOL_COMMAND: "future-bin" } })[0].launcher.command, "future-bin");
  assert.equal(registry.definitions({ includeOptional: true, env: {} })[0].launcher.id, "future-tool");
  assert.equal(registry.provider("future-tool").capabilities.supportsCwdSelection, true);
});

test("managed app registry rejects duplicate and inconsistent provider ids", () => {
  const provider = {
    id: "tool",
    definition: () => definition(),
  };
  assert.throws(() => createManagedAppRegistry([provider, provider]), /Duplicate managed app provider id/);

  const registry = createManagedAppRegistry([{
    id: "declared-tool",
    definition: () => definition(),
  }]);
  assert.throws(() => registry.definitions(), /returned launcher id tool/);
});

test("managed app registry rejects ambiguous runtime provider matches", () => {
  const matchingProvider = (id) => ({
    id,
    matchesRuntime: () => true,
    definition: () => definition({ launcher: { id, name: id, kind: "gui", command: id } }),
  });
  const registry = createManagedAppRegistry([matchingProvider("first"), matchingProvider("second")]);
  assert.throws(
    () => registry.runtimeProvider({ id: "custom", name: "Custom", kind: "gui", command: "custom" }),
    /Multiple managed app providers match runtime for custom/,
  );
});

test("built-in providers resolve commands and arguments from the supplied environment", () => {
  const definitions = builtinManagedAppDefinitions({
    includeOptional: true,
    env: {
      SHELL: "/bin/zsh",
      TASK_HANDOFF_CODEX_COMMAND: "custom-codex",
      TASK_HANDOFF_CODEX_MODEL: "gpt-custom",
      TASK_HANDOFF_CLAUDE_SKIP_PERMISSIONS: "1",
      TASK_HANDOFF_CLAUDE_MODEL: "claude-custom",
    },
  });
  assert.equal(definitions.find((entry) => entry.launcher.id === "terminal-tty").launcher.command, "/bin/zsh");
  assert.deepEqual(definitions.find((entry) => entry.launcher.id === "codex").launcher, {
    id: "codex",
    name: "Codex",
    kind: "tty",
    description: "OpenAI Codex CLI in the task workspace.",
    command: "custom-codex",
      args: ["-c", "check_for_update_on_startup=false", "--model", "gpt-custom"],
  });
  assert.deepEqual(definitions.find((entry) => entry.launcher.id === "claude").launcher.args, [
    "--dangerously-skip-permissions",
    "--model",
    "claude-custom",
  ]);
});

test("controlled Claude launch relies on materialized settings instead of a model argument", () => {
  const definitions = builtinManagedAppDefinitions({
    includeOptional: true,
    env: {
      TASK_HANDOFF_CONTROL_MODE: "controlled",
      TASK_HANDOFF_CLAUDE_MODEL: "claude-managed",
    },
  });
  assert.deepEqual(definitions.find((entry) => entry.launcher.id === "claude").launcher.args, []);
});


test("managed native and node apps resolve from the instance root and do not fall back to PATH", (context) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "managed-app-resolver-"));
  context.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const app = { id: "codex", name: "Codex", kind: "tty", command: "codex" };
  const managedAppRoot = path.join(root, "managed-apps");
  const definition = builtinManagedAppDefinitions().find((entry) => entry.launcher.id === "codex");
  const target = managedAppLauncherPath(managedAppRoot, definition);
  const staleBin = path.join(managedAppRoot, "node-package", "codex", "node_modules", ".bin");
  fs.mkdirSync(staleBin, { recursive: true });
  fs.writeFileSync(path.join(staleBin, "codex"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });

  const unprojected = resolveApp(app, { PATH: "" }, { managedAppRoot, managedAppIds: new Set(["codex"]) });
  assert.equal(unprojected.executable, undefined);
  assert.equal(unprojected.app.command, "codex");

  const options = { managedAppRoot, managedAppIds: new Set(["codex"]), managedAppTargets: new Map([["codex", target]]) };

  const missing = resolveApp(app, { PATH: "" }, options);
  assert.equal(missing.executable, undefined);
  assert.equal(missing.app.command, target);

  fs.mkdirSync(path.dirname(target), { recursive: true });
  const executable = target;
  fs.writeFileSync(executable, "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  const resolved = resolveApp(app, { PATH: "" }, options);
  assert.equal(resolved.executable, executable);
  assert.equal(resolved.app.command, executable);
});

test("ACP app IDs resolve to the pinned package binaries in independent private roots", () => {
  const definitions = builtinManagedAppDefinitions();
  for (const [id, binName, packageName, version] of [
    ["gemini", "gemini", "@google/gemini-cli", "0.71.1"],
    ["commandcode", "cmd", "command-code", "1.93.2"],
    ["dsh", "dsh", "@deepseek-ai/dsh", "0.2.2-rc.5"],
  ]) {
    const definition = definitions.find((entry) => entry.launcher.id === id);
    const [recipe] = definition.distribution.recipes;
    assert.equal(definition.launcher.name.length > 0, true);
    assert.match(definition.launcher.description, /ACP\.$/);
    assert.equal(recipe.type, "node-package");
    assert.equal(recipe.installer, "npm");
    assert.equal(recipe.binName, binName);
    assert.deepEqual(recipe.packages, [packageName]);
    assert.equal(recipe.version, version);
    assert.equal(recipe.managed, true);
    assert.equal(managedAppLauncherPath("/private/apps", definition), path.join("/private/apps", "node-package", id, "node_modules", ".bin", binName));
  }
});

test("ACP launchers inherit instance-private authentication without exposing secrets in public catalog metadata", (context) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "acp-auth-environment-"));
  context.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const apps = new ManagedApps(root, builtinManagedAppDefinitions());
  const env = apps.environment({
    PATH: process.env.PATH,
    HOME: root,
    DSH_HOME: path.join(root, ".dsh"),
    GEMINI_API_KEY: "gemini-test-secret",
    COMMAND_CODE_API_KEY: "command-code-test-secret",
    DEEPSEEK_API_KEY: "deepseek-test-secret",
  });

  assert.equal(env.GEMINI_API_KEY, "gemini-test-secret");
  assert.equal(env.COMMAND_CODE_API_KEY, "command-code-test-secret");
  assert.equal(env.DEEPSEEK_API_KEY, "deepseek-test-secret");
  assert.equal(env.DSH_HOME, path.join(root, ".dsh"));
  assert.equal(env.HOME, root);

  const catalog = builtinAppCatalog();
  for (const id of ["gemini", "commandcode", "dsh"]) {
    const item = catalog.find((entry) => entry.id === id);
    assert.equal(JSON.stringify(item).includes("test-secret"), false);
    assert.equal(item.env, undefined);
  }
});

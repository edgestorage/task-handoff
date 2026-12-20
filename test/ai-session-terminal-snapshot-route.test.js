const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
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

const { AppRuntimeManager } = require("../packages/app-runtime/src/runtime.ts");
const { TerminalScreenState } = require("../packages/app-runtime/src/terminal-screen-state.ts");
const { createWebApp } = require("../packages/controlled-instance/src/web/server.ts");
const { AiSessionTerminalSnapshotSchema } = require("../packages/protocol/src/ai-sessions.ts");

const instanceId = "inst_terminal_snapshot_route";
const registrationToken = "instance-registration-token";

function pathsFor(root) {
  return {
    configPath: path.join(root, "config.json"), dataDir: root, appCatalogDir: path.join(root, "app-catalog"),
    appSessionsDir: path.join(root, "app-sessions"), runtimeDir: path.join(root, "runtime"), eventsDir: path.join(root, "events"),
    artifactDir: path.join(root, "artifacts"), logDir: path.join(root, "logs"), webTokenPath: path.join(root, "web-token"),
  };
}

function setEnvironment(paths) {
  const gitSocketDirectory = fs.mkdtempSync(path.join(process.platform === "darwin" ? "/private/tmp" : os.tmpdir(), "th-git-"));
  const patch = {
    TASK_HANDOFF_CONFIG: paths.configPath,
    TASK_HANDOFF_DATA_DIR: paths.dataDir,
    TASK_HANDOFF_APP_CATALOG_DIR: paths.appCatalogDir,
    TASK_HANDOFF_APP_SESSION_DIR: paths.appSessionsDir,
    TASK_HANDOFF_RUNTIME_DIR: paths.runtimeDir,
    TASK_HANDOFF_EVENTS_DIR: paths.eventsDir,
    TASK_HANDOFF_ARTIFACT_DIR: paths.artifactDir,
    TASK_HANDOFF_LOG_DIR: paths.logDir,
    TASK_HANDOFF_WEB_TOKEN_FILE: paths.webTokenPath,
    TASK_HANDOFF_GIT_CREDENTIAL_SOCKET: path.join(gitSocketDirectory, "broker.sock"),
    TASK_HANDOFF_WEB_AUTH: "off",
    TASK_HANDOFF_WORKSPACE_ROOTS: paths.dataDir,
    TASK_HANDOFF_AI_SESSION_SCAN: "0",
    TASK_HANDOFF_AI_PROCESS_SCAN: "0",
    TASK_HANDOFF_CODEX_APP_SERVER: "0",
    TASK_HANDOFF_INSTANCE_ID: instanceId,
    TASK_HANDOFF_REGISTRATION_TOKEN: registrationToken,
    TASK_HANDOFF_PRIVATE_MODEL_CATALOG_JSON: undefined,
    TASK_HANDOFF_INSTANCE_PRIVATE_CONFIG_PATH: undefined,
    TASK_HANDOFF_RUNTIME_KIND: undefined,
  };
  const previous = Object.fromEntries(Object.keys(patch).map((key) => [key, process.env[key]]));
  for (const [key, value] of Object.entries(patch)) value === undefined ? delete process.env[key] : process.env[key] = value;
  return () => {
    for (const [key, value] of Object.entries(previous)) value === undefined ? delete process.env[key] : process.env[key] = value;
    fs.rmSync(gitSocketDirectory, { recursive: true, force: true });
  };
}

function fakePty() {
  const pty = new EventEmitter();
  pty.pid = 4242;
  pty.onData = (listener) => pty.on("data", listener);
  pty.onExit = (listener) => pty.on("exit", listener);
  pty.write = () => {};
  pty.resize = () => {};
  pty.kill = () => {};
  return pty;
}

async function createHarness() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "task-handoff-terminal-snapshot-route-"));
  const paths = pathsFor(root);
  const restore = setEnvironment(paths);
  const appRuntime = new AppRuntimeManager(paths);
  const app = await createWebApp({ staticDir: path.join(root, "missing-static"), logger: false, appRuntime });
  return { app, appRuntime, restore, root };
}

test("terminal input writes once without attaching, resizing, or echoing its payload", async (context) => {
  const { app, appRuntime, restore, root } = await createHarness();
  context.after(async () => {
    await app.close();
    restore();
    fs.rmSync(root, { recursive: true, force: true });
  });
  const pty = fakePty();
  const writes = [];
  pty.write = (data) => writes.push(data);
  pty.resize = () => assert.fail("unexpected resize");
  appRuntime.hasCommand = () => true;
  appRuntime.spawnTerminalPty = () => pty;
  const session = appRuntime.start("terminal-tty");
  const entry = appRuntime.sessions.get(session.id);
  const send = (data, id = session.id) => app.inject({ method: "POST", url: `/api/apps/sessions/${id}/terminal-input`, payload: { data, future: true } });
  for (const data of [undefined, 1, "", "界".repeat(5500)]) assert.equal((await send(data)).statusCode, 400);
  assert.equal((await send("hi", "missing")).statusCode, 404);
  const input = "  中文\r\x03";
  assert.deepEqual((await send(input)).json(), { data: { accepted: true } });
  assert.deepEqual(writes, [input]);
  assert.equal(entry.clients.size, 0);
  entry.metadata.kind = "web";
  assert.equal((await send(input)).statusCode, 409);
  entry.metadata.kind = "tty";
  pty.write = (data) => { writes.push(data); throw new Error(data); };
  const failure = await send("secret");
  assert.equal(failure.statusCode, 500);
  assert.doesNotMatch(failure.body, /secret/);
  const client = new EventEmitter();
  client.send = () => {};
  appRuntime.attachTty(session.id, client);
  client.emit("message", JSON.stringify({ type: "input", data: "ws" }));
  assert.deepEqual(writes, [input, "secret", "ws"]);
  appRuntime.stop(session.id);
  assert.equal((await send(input)).statusCode, 409);
});

test("terminal snapshot route returns bounded plain text without opening a TTY client", async () => {
  const { app, appRuntime, restore, root } = await createHarness();
  const pty = fakePty();
  let writes = 0;
  let resizes = 0;
  pty.write = () => { writes += 1; };
  pty.resize = () => { resizes += 1; };
  appRuntime.hasCommand = () => true;
  appRuntime.spawnTerminalPty = () => pty;
  const session = appRuntime.start("terminal-tty");
  const entry = appRuntime.sessions.get(session.id);
  pty.emit("data", "\x1b[31mone\x1b[0m\r\ntwo\r\nthree\r\nfour");

  try {
    const response = await app.inject({ method: "GET", url: `/api/apps/sessions/${session.id}/terminal-snapshot?tail=2` });
    assert.equal(response.statusCode, 200);
    assert.equal(response.headers["cache-control"], "no-store");
    const data = AiSessionTerminalSnapshotSchema.parse(response.json().data);
    assert.deepEqual({
      instanceId: data.instanceId,
      appSessionId: data.appSessionId,
      title: data.title,
      status: data.status,
      cwd: data.cwd,
      content: data.content,
      requestedLines: data.requestedLines,
      lineCount: data.lineCount,
      columnCount: data.columnCount,
      byteCount: data.byteCount,
      truncated: data.truncated,
    }, {
      instanceId,
      appSessionId: session.id,
      title: "Terminal",
      status: "running",
      cwd: session.workspace.cwd,
      content: "three\nfour",
      requestedLines: 2,
      lineCount: 4,
      columnCount: 120,
      byteCount: 10,
      truncated: true,
    });
    assert.doesNotMatch(data.content, /\x1b/);
    assert.ok(Number.isFinite(Date.parse(data.capturedAt)));
    assert.equal(entry.clients.size, 0);
    assert.equal(writes, 0);
    assert.equal(resizes, 0);

    for (const query of ["tail=0", "tail=2001", "tail=nope"]) {
      const invalid = await app.inject({ method: "GET", url: `/api/apps/sessions/${session.id}/terminal-snapshot?${query}` });
      assert.equal(invalid.statusCode, 400, query);
      assert.equal(invalid.json().error.code, "APP_TERMINAL_SNAPSHOT_INVALID", query);
    }
    const tolerant = await app.inject({ method: "GET", url: `/api/apps/sessions/${session.id}/terminal-snapshot?tail=1&extra=1` });
    assert.equal(tolerant.statusCode, 200);
    assert.equal(tolerant.json().data.requestedLines, 1);

    const missing = await app.inject({ method: "GET", url: "/api/apps/sessions/missing/terminal-snapshot" });
    assert.equal(missing.statusCode, 404);
    assert.equal(missing.json().error.code, "APP_SESSION_NOT_FOUND");

    appRuntime.sessions.set("app_non_tty_snapshot", {
      metadata: {
        id: "app_non_tty_snapshot",
        appId: "browser",
        title: "Browser",
        kind: "web",
        status: "running",
        createdAt: "2026-12-03T00:00:00.000Z",
        updatedAt: "2026-12-03T00:00:00.000Z",
        workspace: { cwd: root },
        paths: {
          sessionDir: path.join(root, "app-sessions", "app_non_tty_snapshot"),
          logDir: path.join(root, "logs", "app-sessions", "app_non_tty_snapshot"),
        },
      },
      processes: [],
      terminalScreen: new TerminalScreenState(80, 24),
      clients: new Set(),
    });
    const nonTty = await app.inject({ method: "GET", url: "/api/apps/sessions/app_non_tty_snapshot/terminal-snapshot" });
    assert.equal(nonTty.statusCode, 409);
    assert.equal(nonTty.json().error.code, "APP_TERMINAL_SNAPSHOT_UNAVAILABLE");

    appRuntime.stop(session.id);
    const stopped = await app.inject({ method: "GET", url: `/api/apps/sessions/${session.id}/terminal-snapshot` });
    assert.equal(stopped.statusCode, 409);
    assert.equal(stopped.json().error.code, "APP_TERMINAL_SNAPSHOT_UNAVAILABLE");
  } finally {
    await app.close();
    restore();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

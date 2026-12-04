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
  module._compile(output.outputText, filename);
};

const { AppRuntimeManager } = require("../packages/app-runtime/src/runtime.ts");
const { TerminalScreenState } = require("../packages/app-runtime/src/terminal-screen-state.ts");
const { SerializeAddon } = require("../packages/app-runtime/node_modules/@xterm/addon-serialize");
const { Terminal: HeadlessTerminal } = require("../packages/app-runtime/node_modules/@xterm/headless");

function writeHeadless(terminal, data) {
  terminal._core.writeSync(data);
}

function serializedTerminal(cols, rows, data, resizeAfterWrite) {
  const terminal = new HeadlessTerminal({ cols, rows, allowProposedApi: true, logLevel: "off" });
  const serializer = new SerializeAddon();
  terminal.loadAddon(serializer);
  writeHeadless(terminal, data);
  if (resizeAfterWrite) terminal.resize(resizeAfterWrite.cols, resizeAfterWrite.rows);
  const serialized = serializer.serialize();
  terminal.dispose();
  return serialized;
}

function pathsFor(root) {
  return {
    configPath: path.join(root, "config.json"),
    dataDir: root,
    appCatalogDir: path.join(root, "app-catalog"),
    appSessionsDir: path.join(root, "app-sessions"),
    runtimeDir: path.join(root, "runtime"),
    eventsDir: path.join(root, "events"),
    artifactDir: path.join(root, "artifacts"),
    logDir: path.join(root, "logs"),
    webTokenPath: path.join(root, "web-token"),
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

function withEnv(patch, run) {
  const previous = Object.fromEntries(Object.keys(patch).map((key) => [key, process.env[key]]));
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  try {
    return run();
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

test("port availability probes run packaged Electron executables in Node mode", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "task-handoff-port-probe-"));
  const electronShim = path.join(root, "TaskHandoff");
  const nodeExecutable = process.execPath;
  fs.writeFileSync(
    electronShim,
    `#!/bin/sh\n[ "$ELECTRON_RUN_AS_NODE" = "1" ] || exit 91\nexec "${nodeExecutable}" "$@"\n`,
    { mode: 0o755 },
  );

  const runtime = new AppRuntimeManager(pathsFor(root));
  const originalExecPath = process.execPath;
  try {
    process.execPath = electronShim;
    assert.equal(runtime.isPortAvailable(8198), true);
  } finally {
    process.execPath = originalExecPath;
  }
});

test("app runtime materializes the exact absolute spawn cwd for every cwd fallback", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "task-handoff-app-workspace-"));
  const explicit = path.join(root, "explicit");
  const catalog = path.join(root, "catalog");
  const environment = path.join(root, "environment");
  for (const directory of [explicit, catalog, environment]) fs.mkdirSync(directory);

  withEnv({ TASK_HANDOFF_WORKSPACE: environment, TASK_HANDOFF_CODEX_APP_SERVER_DISABLED: "1" }, () => {
    const runtime = new AppRuntimeManager(pathsFor(root));
    runtime.hasCommand = () => true;
    const spawns = [];
    runtime.spawnTerminalPty = (_shell, _args, cwd) => {
      spawns.push(cwd);
      return fakePty();
    };
    runtime.saveCustomCatalog([{ id: "catalog-terminal", name: "Catalog terminal", kind: "tty", command: "/bin/sh", cwd: catalog }]);
    runtime.saveCustomCatalog([
      { id: "catalog-terminal", name: "Catalog terminal", kind: "tty", command: "/bin/sh", cwd: catalog },
      { id: "fallback-terminal", name: "Fallback terminal", kind: "tty", command: "/bin/sh" },
    ]);

    const sessions = [
      runtime.start("terminal-tty", { cwd: path.relative(process.cwd(), explicit) }),
      runtime.start("catalog-terminal"),
      runtime.start("fallback-terminal"),
    ];
    assert.deepEqual(sessions.map((session) => session.workspace.cwd), [explicit, catalog, environment].map((value) => path.resolve(value)));
    assert.deepEqual(sessions.map((session) => session.launch.cwd), sessions.map((session) => session.workspace.cwd));
    assert.deepEqual(spawns, sessions.map((session) => session.workspace.cwd));
  });

  withEnv({ TASK_HANDOFF_WORKSPACE: undefined, TASK_HANDOFF_CODEX_APP_SERVER_DISABLED: "1" }, () => {
    const runtime = new AppRuntimeManager(pathsFor(path.join(root, "process-fallback")));
    runtime.hasCommand = () => true;
    let spawnedCwd;
    runtime.spawnTerminalPty = (_shell, _args, cwd) => {
      spawnedCwd = cwd;
      return fakePty();
    };
    const session = runtime.start("terminal-tty");
    assert.equal(session.workspace.cwd, path.resolve(process.cwd()));
    assert.equal(spawnedCwd, session.workspace.cwd);
  });
});

test("persisted app sessions migrate workspace cwd before recovery", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "task-handoff-app-workspace-migrate-"));
  const paths = pathsFor(root);
  const id = "app_legacy";
  const sessionDir = path.join(paths.appSessionsDir, id);
  const logDir = path.join(paths.logDir, "app-sessions", id);
  fs.mkdirSync(sessionDir, { recursive: true });
  fs.mkdirSync(logDir, { recursive: true });
  fs.writeFileSync(path.join(sessionDir, "metadata.json"), JSON.stringify({
    id,
    appId: "terminal-tty",
    title: "Legacy",
    kind: "tty",
    status: "running",
    createdAt: "2026-07-20T00:00:00.000Z",
    updatedAt: "2026-07-20T00:00:00.000Z",
    tty: { webPath: `/api/apps/sessions/${id}/tty`, shell: "/bin/sh", cwd: path.join(root, "legacy-cwd") },
    process: { command: "/bin/sh" },
    paths: { sessionDir, logDir },
    futureField: { ignoredByCurrentRuntime: true },
  }));

  withEnv({ TASK_HANDOFF_APP_SESSION_PERSIST: "1" }, () => {
    const runtime = new AppRuntimeManager(paths);
    const restored = runtime.getSession(id);
    assert.equal(restored.workspace.cwd, path.join(root, "legacy-cwd"));
    assert.equal(restored.status, "exited");
    const persisted = JSON.parse(fs.readFileSync(path.join(sessionDir, "metadata.json"), "utf8"));
    assert.deepEqual(persisted.workspace, { cwd: path.join(root, "legacy-cwd") });
  });
});

test("app runtime ignores duplicate tty resize messages", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "task-handoff-tty-resize-"));

  withEnv({ TASK_HANDOFF_CODEX_APP_SERVER_DISABLED: "1" }, () => {
    const runtime = new AppRuntimeManager(pathsFor(root));
    const pty = fakePty();
    const appliedSizes = [];
    pty.resize = (cols, rows) => appliedSizes.push({ cols, rows });
    runtime.hasCommand = () => true;
    runtime.spawnTerminalPty = () => pty;
    const session = runtime.start("terminal-tty");
    const client = new EventEmitter();
    const sent = [];
    client.send = (value) => sent.push(JSON.parse(value));
    client.close = () => {};

    runtime.attachTty(session.id, client);
    client.emit("message", JSON.stringify({ type: "resize", cols: 120, rows: 32 }));
    client.emit("message", JSON.stringify({ type: "resize", cols: 100, rows: 30 }));
    client.emit("message", JSON.stringify({ type: "resize", cols: 100, rows: 30 }));

    assert.deepEqual(appliedSizes, [{ cols: 100, rows: 30 }]);
    assert.deepEqual(sent.filter((message) => message.type === "snapshot").map(({ cols, rows }) => ({ cols, rows })), [
      { cols: 120, rows: 32 },
      { cols: 100, rows: 30 },
    ]);
  });
});

test("terminal screen snapshots preserve a control sequence split across PTY chunks", () => {
  const screen = new TerminalScreenState(40, 6);
  try {
    screen.write("\x1b[2");
    const partial = screen.snapshot();
    assert.equal(partial.pendingEscape, "\x1b[2");
    assert.doesNotMatch(partial.data, /\[2/);

    screen.write("mWorking\x1b[0m");
    const complete = screen.snapshot();
    assert.equal(complete.pendingEscape, "");
    assert.match(complete.data, /Working/);
  } finally {
    screen.dispose();
  }
});

test("a TUI snapshot must be parsed at its captured dimensions", () => {
  const cols = 120;
  const rows = 32;
  const source = new HeadlessTerminal({ cols, rows, allowProposedApi: true, logLevel: "off" });
  const serializer = new SerializeAddon();
  source.loadAddon(serializer);
  writeHeadless(source, `\x1b[?1049h\x1b[2J\x1b[1;1H${"header ".repeat(18)}\x1b[31;100Hstatus`);
  const snapshot = serializer.serialize();
  source.dispose();

  const restoredAtCapturedSize = serializedTerminal(cols, rows, snapshot);
  const restoredBeforeInitialFit = serializedTerminal(80, 24, snapshot, { cols, rows });

  assert.notEqual(restoredBeforeInitialFit, restoredAtCapturedSize);
  assert.match(restoredAtCapturedSize, /status/);
});

test("terminal screen snapshots restore the authoritative TUI cursor after a filled row", () => {
  const source = new TerminalScreenState(10, 4);
  source.write("\x1b[?1049h\x1b[2;1Habcdefghij\x1b[4;5H");
  const snapshot = source.snapshot();
  const restored = new HeadlessTerminal({ cols: 10, rows: 4, allowProposedApi: true, logLevel: "off" });
  restored.loadAddon(new SerializeAddon());
  writeHeadless(restored, snapshot.data);
  const restoredCursor = { x: restored.buffer.active.cursorX, y: restored.buffer.active.cursorY };
  source.dispose();
  restored.dispose();

  assert.deepEqual(restoredCursor, { x: 4, y: 3 });
});

test("terminal plain-text snapshots strip ANSI, join wrapped lines, and bound the tail", () => {
  const screen = new TerminalScreenState(5, 4);
  try {
    screen.write("\x1b[31mabcdefghij\x1b[0m\r\nplain\r\n\r\nlast");
    assert.deepEqual(screen.plainTextSnapshot({ tailLines: 200, maxBytes: 256 * 1024 }), {
      content: "abcdefghij\nplain\n\nlast",
      lineCount: 4,
      columnCount: 5,
      truncated: false,
    });
    assert.deepEqual(screen.plainTextSnapshot({ tailLines: 2, maxBytes: 256 * 1024 }), {
      content: "\nlast",
      lineCount: 4,
      columnCount: 5,
      truncated: true,
    });
    const byteLimited = screen.plainTextSnapshot({ tailLines: 200, maxBytes: 4 });
    assert.equal(byteLimited.content, "last");
    assert.equal(Buffer.byteLength(byteLimited.content, "utf8"), 4);
    assert.equal(byteLimited.truncated, true);
  } finally {
    screen.dispose();
  }
});

test("app runtime terminal snapshots are one-shot, read-only, and reject unavailable sessions", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "task-handoff-tty-snapshot-"));

  withEnv({ TASK_HANDOFF_CODEX_APP_SERVER_DISABLED: "1" }, () => {
    const runtime = new AppRuntimeManager(pathsFor(root));
    const pty = fakePty();
    let writes = 0;
    let resizes = 0;
    pty.write = () => { writes += 1; };
    pty.resize = () => { resizes += 1; };
    runtime.hasCommand = () => true;
    runtime.spawnTerminalPty = () => pty;
    const session = runtime.start("terminal-tty");
    const entry = runtime.sessions.get(session.id);
    pty.emit("data", "\x1b[32mone\x1b[0m\r\ntwo\r\nthree\r\nfour");

    assert.deepEqual(runtime.terminalSnapshot(session.id, { tailLines: 2, maxBytes: 256 * 1024 }), {
      title: "Terminal",
      status: "running",
      cwd: session.workspace.cwd,
      content: "three\nfour",
      lineCount: 4,
      columnCount: 120,
      truncated: true,
    });
    assert.equal(entry.clients.size, 0);
    assert.equal(writes, 0);
    assert.equal(resizes, 0);

    runtime.stop(session.id);
    assert.throws(
      () => runtime.terminalSnapshot(session.id, { tailLines: 200, maxBytes: 256 * 1024 }),
      (error) => error?.code === "APP_TERMINAL_SNAPSHOT_UNAVAILABLE",
    );
    assert.throws(
      () => runtime.terminalSnapshot("missing", { tailLines: 200, maxBytes: 256 * 1024 }),
      (error) => error?.code === "APP_SESSION_NOT_FOUND",
    );

    runtime.sessions.set("app_non_tty_snapshot", {
      metadata: {
        id: "app_non_tty_snapshot",
        appId: "browser",
        title: "Browser",
        kind: "web",
        status: "running",
        createdAt: "2026-12-03T00:00:00.000Z",
        updatedAt: "2026-12-03T00:00:00.000Z",
        workspace: { cwd: root },
      },
      processes: [],
      terminalScreen: new TerminalScreenState(80, 24),
      clients: new Set(),
    });
    assert.throws(
      () => runtime.terminalSnapshot("app_non_tty_snapshot", { tailLines: 200, maxBytes: 256 * 1024 }),
      (error) => error?.code === "APP_TERMINAL_SNAPSHOT_UNAVAILABLE",
    );
  });

  fs.rmSync(root, { recursive: true, force: true });
});

test("detaching a tty client keeps the PTY running and restores a screen snapshot on reattach", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "task-handoff-tty-reattach-"));

  withEnv({ TASK_HANDOFF_CODEX_APP_SERVER_DISABLED: "1" }, () => {
    const runtime = new AppRuntimeManager(pathsFor(root));
    const pty = fakePty();
    let killCount = 0;
    pty.kill = () => { killCount += 1; };
    runtime.hasCommand = () => true;
    runtime.spawnTerminalPty = () => pty;
    const session = runtime.start("terminal-tty");
    const firstClient = new EventEmitter();
    firstClient.send = () => {};
    firstClient.close = () => {};

    runtime.attachTty(session.id, firstClient);
    pty.emit("data", "terminal output\r\n");
    firstClient.emit("close");

    const replayed = [];
    const secondClient = new EventEmitter();
    secondClient.send = (message) => replayed.push(JSON.parse(message));
    secondClient.close = () => {};
    runtime.attachTty(session.id, secondClient);

    assert.equal(killCount, 0);
    assert.equal(runtime.getSession(session.id).status, "running");
    assert.equal(replayed[0].type, "connected");
    assert.equal(replayed[0].protocolVersion, "2026-08-11");
    assert.equal(replayed[1].type, "snapshot");
    assert.match(replayed[1].data, /terminal output/);
    assert.equal(replayed[1].pendingEscape, "");
    assert.deepEqual({ cols: replayed[1].cols, rows: replayed[1].rows }, { cols: 120, rows: 32 });
  });
});

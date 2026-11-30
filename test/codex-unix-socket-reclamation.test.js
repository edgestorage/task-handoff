const assert = require("node:assert/strict");
const { once } = require("node:events");
const { spawn } = require("node:child_process");
const { createHash } = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const ts = require("typescript");
const { registerWorkspaceRequire } = require("./workspace-require.js");

registerWorkspaceRequire();
require.extensions[".ts"] = (module, filename) => {
  const source = fs.readFileSync(filename, "utf8");
  const output = ts.transpileModule(source, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, esModuleInterop: true },
    fileName: filename,
  });
  module._compile(output.outputText, filename);
};

const { prepareCodexUnixSocket } = require("../packages/app-runtime/src/managed-app-definitions/codex/unix-listener.ts");

const unixOnly = { skip: process.platform !== "darwin" && process.platform !== "linux" };
const listenerScript = `
const net = require("node:net");
if (process.argv[2] === "ignore-term") process.on("SIGTERM", () => {});
const server = net.createServer((client) => client.destroy());
server.on("error", (error) => { console.error(error.stack); process.exit(1); });
server.listen(process.argv[1], () => process.stdout.write("READY\\n"));
`;

function socketDirectory(context) {
  const directory = fs.mkdtempSync(path.join(fs.realpathSync("/tmp"), "task-handoff-codex-reclaim-"));
  context.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  return directory;
}

function backingPath(alias) {
  return path.join(
    fs.realpathSync("/tmp"),
    `codex-daemon-${process.geteuid()}`,
    createHash("sha256").update(alias).digest("hex"),
  );
}

async function killAndWait(child) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const exited = once(child, "exit");
  child.kill("SIGKILL");
  await exited;
}

async function startListener(context, socketPath, mode = "default") {
  fs.mkdirSync(path.dirname(socketPath), { recursive: true, mode: 0o700 });
  const child = spawn(process.execPath, ["-e", listenerScript, socketPath, mode], {
    stdio: ["ignore", "pipe", "pipe"],
  });
  context.after(() => killAndWait(child));
  let output = "";
  await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error(`listener did not become ready: ${output}`)), 5_000);
    child.stdout.on("data", (chunk) => {
      output += chunk;
      if (output.includes("READY\n")) {
        clearTimeout(timeout);
        resolve();
      }
    });
    child.once("error", reject);
    child.once("exit", (code, signal) => {
      clearTimeout(timeout);
      reject(new Error(`listener exited before ready: code=${code} signal=${signal} ${output}`));
    });
  });
  return child;
}

test("reclaims a listener bound directly at the instance alias", unixOnly, async (context) => {
  const alias = path.join(socketDirectory(context), "app-server.sock");
  const listener = await startListener(context, alias);

  prepareCodexUnixSocket(alias);
  await once(listener, "exit");

  assert.equal(fs.existsSync(alias), false);
  const replacement = await startListener(context, alias);
  assert.equal(replacement.exitCode, null);
});

test("finds a backing listener after the advertised alias is removed", unixOnly, async (context) => {
  const directory = socketDirectory(context);
  const alias = path.join(directory, "app-server.sock");
  const backing = backingPath(alias);
  fs.mkdirSync(path.dirname(backing), { recursive: true, mode: 0o700 });
  context.after(() => fs.rmSync(backing, { force: true }));
  const listener = await startListener(context, backing);
  fs.symlinkSync(backing, alias);
  fs.unlinkSync(alias);

  prepareCodexUnixSocket(alias);
  await once(listener, "exit");

  assert.equal(fs.existsSync(backing), false);
  assert.equal(fs.existsSync(alias), false);
  const replacement = await startListener(context, backing);
  assert.equal(replacement.exitCode, null);
});

test("escalates to SIGKILL when the socket owner ignores SIGTERM", unixOnly, async (context) => {
  const alias = path.join(socketDirectory(context), "app-server.sock");
  const listener = await startListener(context, alias, "ignore-term");

  prepareCodexUnixSocket(alias);
  const [exitCode, signal] = await once(listener, "exit");

  assert.equal(exitCode, null);
  assert.equal(signal, "SIGKILL");
  assert.equal(fs.existsSync(alias), false);
});

test("leaves an adjacent Unix listener untouched", unixOnly, async (context) => {
  const directory = socketDirectory(context);
  const target = path.join(directory, "app-server.sock");
  const adjacent = path.join(directory, "other-app-server.sock");
  const targetListener = await startListener(context, target);
  const adjacentListener = await startListener(context, adjacent);

  prepareCodexUnixSocket(target);
  await once(targetListener, "exit");

  assert.equal(adjacentListener.exitCode, null);
  assert.equal(fs.existsSync(adjacent), true);
});

test("refuses a mismatched alias symlink without signaling its target", unixOnly, async (context) => {
  const directory = socketDirectory(context);
  const alias = path.join(directory, "app-server.sock");
  const listenerPath = path.join(directory, "unrelated.sock");
  const listener = await startListener(context, listenerPath);
  fs.symlinkSync(listenerPath, alias);

  assert.throws(() => prepareCodexUnixSocket(alias), /Unexpected Codex socket link/);
  assert.equal(listener.exitCode, null);
  assert.equal(fs.existsSync(listenerPath), true);
});

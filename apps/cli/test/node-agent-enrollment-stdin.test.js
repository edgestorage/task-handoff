const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const { once } = require("node:events");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");

const root = path.resolve(__dirname, "../../..");
const cli = path.join(root, "apps/cli/src/runtime/node-agent.ts");
const loader = path.join(root, "test/support/ts-esm-loader.mjs");

function run(args, input, { keepInputOpen = false } = {}) {
  const child = spawn(process.execPath, ["--import", loader, cli, ...args], {
    cwd: root,
    env: { ...process.env, NODE_NO_WARNINGS: "1" },
  });
  let stdout = "";
  let stderr = "";
  child.stdout.setEncoding("utf8").on("data", (chunk) => { stdout += chunk; });
  child.stderr.setEncoding("utf8").on("data", (chunk) => { stderr += chunk; });
  child.stdin.on("error", () => {}); // Argument validation can close the pipe before input is written.
  if (keepInputOpen) child.stdin.write(input);
  else child.stdin.end(input);
  const result = once(child, "close").then(([status]) => ({ status, stdout, stderr }));
  return { child, result };
}

async function withIpcAgent(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "th-enroll-"));
  const socket = path.join(dir, "agent.sock");
  const calls = [];
  const server = http.createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    calls.push({ url: request.url, body: JSON.parse(Buffer.concat(chunks).toString()) });
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify({ data: { nodeHandle: "nh_test", tunnel: { status: "connected" } } }));
  });
  await new Promise((resolve, reject) => { server.once("error", reject); server.listen(socket, resolve); });
  t.after(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return { socket, calls };
}

for (const flow of [
  { command: "connect", flag: "--join-token", field: "joinToken", args: ["--control-plane", "https://cp.example.invalid"], url: "/api/node-agent/control-plane-connections" },
  { command: "cloud-bind", flag: "--binding-token", field: "bindingToken", args: ["--cloud-origin", "https://cloud.example.invalid"], url: "/api/node-agent/cloud-relay/bind" },
]) {
  test(`${flow.command} sends stdin only through local IPC without waiting for EOF`, { timeout: 15_000 }, async (t) => {
    const { socket, calls } = await withIpcAgent(t);
    const token = "opaque-enrollment-secret";
    const { child, result } = run([flow.command, ...flow.args, `${flow.flag}-stdin`, "--ipc-path", socket, "--json"], `${token}\r\n`, { keepInputOpen: true });
    t.after(() => child.kill());
    const completed = await result;
    assert.equal(completed.status, 0, completed.stderr);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, flow.url);
    assert.equal(calls[0].body[flow.field], token);
    assert.ok(!child.spawnargs.join(" ").includes(token));
    assert.ok(!completed.stdout.includes(token));
    assert.ok(!completed.stderr.includes(token));
  });

  test(`${flow.command} retains v0.0.56 argv enrollment`, { timeout: 15_000 }, async (t) => {
    const { socket, calls } = await withIpcAgent(t);
    const { result } = run([flow.command, ...flow.args, flow.flag, "legacy-secret", "--ipc-path", socket], "");
    const completed = await result;
    assert.equal(completed.status, 0, completed.stderr);
    assert.equal(calls[0].body[flow.field], "legacy-secret");
  });

  test(`${flow.command} rejects missing, conflicting and empty input before any IPC request`, { timeout: 60_000 }, async (t) => {
    const { socket, calls } = await withIpcAgent(t);
    for (const [flags, input] of [
      [[], ""],
      [[flow.flag, "secret-do-not-echo", `${flow.flag}-stdin`], ""],
      [[`${flow.flag}-stdin`], ""],
      [[`${flow.flag}-stdin`], " \n"],
    ]) {
      const { result } = run([flow.command, ...flow.args, ...flags, "--ipc-path", socket], input);
      const completed = await result;
      assert.notEqual(completed.status, 0);
      assert.match(completed.stderr, /Specify|cannot be used|non-empty token/);
      assert.ok(!completed.stderr.includes("secret-do-not-echo"));
    }
    assert.deepEqual(calls, []);
  });
}

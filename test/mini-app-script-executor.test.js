const assert = require("node:assert/strict");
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

const { MiniAppScriptExecutor } = require("../packages/controlled-instance/src/mini-apps/script-executor.ts");

function workspace(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "task-handoff-mini-app-executor-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}

function script(packageRoot, source) {
  const entryPath = path.join(packageRoot, "script.mjs");
  fs.writeFileSync(entryPath, source);
  return entryPath;
}

test("mini-app script executor enforces process, filesystem, timeout, cancellation, and output limits", async (t) => {
  const executor = await MiniAppScriptExecutor.create();
  if (!executor.available) {
    t.skip(`script isolation unavailable: ${executor.isolation.reason || "no isolation primitive"}`);
    return;
  }
  const packageRoot = workspace(t);

  await t.test("runs a package-local script and returns structured output", async () => {
    const entryPath = script(packageRoot, "export async function run(input) { console.log('started'); return { ok: input.profile === 'strict' }; }");
    const result = await executor.run({ entryPath, packageRoot, input: { profile: "strict" } });
    assert.equal(result.status, "succeeded", JSON.stringify(result));
    assert.deepEqual(result.output, { ok: true });
    assert.match(result.stdout, /started/);
  });

  await t.test("denies reading outside the instance package", async () => {
    const outside = path.join(path.dirname(packageRoot), `outside-${path.basename(packageRoot)}.txt`);
    fs.writeFileSync(outside, "outside");
    t.after(() => fs.rmSync(outside, { force: true }));
    const entryPath = script(packageRoot, `
import fs from "node:fs";
export async function run() {
  try {
    fs.readFileSync(${JSON.stringify(outside)}, "utf8");
    return { denied: false };
  } catch (error) {
    return { denied: error?.code === "ERR_ACCESS_DENIED" || error?.code === "EACCES" || error?.code === "EPERM" };
  }
}`);
    const result = await executor.run({ entryPath, packageRoot, input: {} });
    assert.equal(result.status, "succeeded", JSON.stringify(result));
    assert.deepEqual(result.output, { denied: true });
  });

  await t.test("terminates timed out and cancelled scripts", async () => {
    const entryPath = script(packageRoot, "export async function run() { await new Promise((resolve) => setTimeout(resolve, 5000)); return { ok: true }; }");
    const timedOut = await executor.run({ entryPath, packageRoot, input: {}, timeoutMs: 100 });
    assert.equal(timedOut.status, "timed-out", JSON.stringify(timedOut));
    assert.equal(timedOut.error.code, "script_timeout");

    const abort = new AbortController();
    const pending = executor.run({ entryPath, packageRoot, input: {}, timeoutMs: 5_000, signal: abort.signal });
    setTimeout(() => abort.abort(), 50);
    const cancelled = await pending;
    assert.equal(cancelled.status, "cancelled", JSON.stringify(cancelled));
    assert.equal(cancelled.error.code, "script_cancelled");
  });

  await t.test("stops scripts that exceed their output budget", async () => {
    const entryPath = script(packageRoot, "export async function run() { process.stdout.write('x'.repeat(10000)); return { ok: true }; }");
    const result = await executor.run({ entryPath, packageRoot, input: {}, maxOutputBytes: 1024 });
    assert.equal(result.status, "output-too-large", JSON.stringify(result));
    assert.equal(result.error.code, "script_output_too_large");
    assert.equal(result.outputTruncated, true);
  });
});

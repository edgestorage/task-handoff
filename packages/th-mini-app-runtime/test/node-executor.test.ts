import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import type { ThMiniAppManifest } from "@task-handoff/th-mini-app-protocol";
import {
  InMemoryThMiniAppStorage,
  LocalExecutionProvider,
  ThMiniAppProviderRegistry,
  ThMiniAppRuntime,
  NodeExecutorAdapter,
  loadThMiniAppBackendPackage,
} from "../src/index.ts";
import { ThMiniAppFileView } from "../src/filesystem.ts";

const workspaceInput = "workspace-secret";
const outsideSecret = "outside-secret";

function root() {
  return fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "th-mini-app-node-executor-")));
}

function outputSchema() {
  return {
    type: "object",
    properties: { value: { type: "string" } },
    required: ["value"],
    additionalProperties: false,
  };
}

function makeBackend() {
  const base = root();
  const directory = path.join(base, "package");
  fs.mkdirSync(directory, { recursive: true });
  const projectManifest: ThMiniAppManifest = {
    schemaVersion: 1,
    kind: "th-mini-app",
    name: "Node executor fixture",
    tools: [{ name: "safe.echo", implementation: "backend", description: "Echo the input." }],
    frontend: { entry: "index.html", renderer: "web" },
    backend: {
      runtime: { engine: "node", abiVersion: 1, entry: "index.js", node: { versionRange: ">=24.0.0 <25", dependencies: [] } },
      methods: [
        { id: "safe.echo", inputSchema: { type: "object", properties: { value: { type: "string" } }, required: ["value"] }, outputSchema: outputSchema(), effect: "read", capabilities: [], idempotent: true, timeoutMs: 3_000, maxOutputBytes: 64 * 1024 },
        { id: "files.read", inputSchema: { type: "object" }, outputSchema: outputSchema(), effect: "read", capabilities: ["workspace.read"], idempotent: false, timeoutMs: 3_000, maxOutputBytes: 64 * 1024 },
        { id: "files.write", inputSchema: { type: "object", properties: { value: { type: "string" } }, required: ["value"] }, outputSchema: outputSchema(), effect: "write", capabilities: ["workspace.read", "workspace.write"], idempotent: false, timeoutMs: 3_000, maxOutputBytes: 64 * 1024 },
        { id: "instance.read", inputSchema: { type: "object" }, outputSchema: outputSchema(), effect: "read", capabilities: ["workspace.read"], idempotent: false, timeoutMs: 3_000, maxOutputBytes: 64 * 1024 },
        { id: "instance.write", inputSchema: { type: "object", properties: { value: { type: "string" } }, required: ["value"] }, outputSchema: outputSchema(), effect: "write", capabilities: ["workspace.read", "workspace.write"], idempotent: false, timeoutMs: 3_000, maxOutputBytes: 64 * 1024 },
        { id: "instance.symlink-read", inputSchema: { type: "object" }, outputSchema: outputSchema(), effect: "read", capabilities: ["workspace.read"], idempotent: false, timeoutMs: 3_000, maxOutputBytes: 64 * 1024 },
        { id: "instance.symlink-list", inputSchema: { type: "object" }, outputSchema: outputSchema(), effect: "read", capabilities: ["workspace.read"], idempotent: false, timeoutMs: 3_000, maxOutputBytes: 64 * 1024 },
        { id: "instance.dotdot-read", inputSchema: { type: "object" }, outputSchema: outputSchema(), effect: "read", capabilities: ["workspace.read"], idempotent: false, timeoutMs: 3_000, maxOutputBytes: 64 * 1024 },
        { id: "files.symlink", inputSchema: { type: "object" }, outputSchema: outputSchema(), effect: "read", capabilities: ["workspace.read"], idempotent: false, timeoutMs: 3_000, maxOutputBytes: 64 * 1024 },
        { id: "files.read-only-write", inputSchema: { type: "object" }, outputSchema: outputSchema(), effect: "read", capabilities: ["workspace.read"], idempotent: false, timeoutMs: 3_000, maxOutputBytes: 64 * 1024 },
        { id: "storage.roundtrip", inputSchema: { type: "object", properties: { value: { type: "string" } }, required: ["value"] }, outputSchema: outputSchema(), effect: "read", capabilities: ["storage"], idempotent: false, timeoutMs: 3_000, maxOutputBytes: 64 * 1024 },
        { id: "isolation.env", inputSchema: { type: "object" }, outputSchema: outputSchema(), effect: "read", capabilities: [], idempotent: false, timeoutMs: 3_000, maxOutputBytes: 64 * 1024 },
        { id: "isolation.fs", inputSchema: { type: "object" }, outputSchema: outputSchema(), effect: "read", capabilities: [], idempotent: false, timeoutMs: 3_000, maxOutputBytes: 64 * 1024 },
        { id: "isolation.child", inputSchema: { type: "object" }, outputSchema: outputSchema(), effect: "read", capabilities: [], idempotent: false, timeoutMs: 3_000, maxOutputBytes: 64 * 1024 },
        { id: "isolation.network", inputSchema: { type: "object" }, outputSchema: outputSchema(), effect: "read", capabilities: [], idempotent: false, timeoutMs: 3_000, maxOutputBytes: 64 * 1024 },
        { id: "failure.timeout", inputSchema: { type: "object" }, outputSchema: outputSchema(), effect: "read", capabilities: [], idempotent: false, timeoutMs: 100, maxOutputBytes: 64 * 1024 },
        { id: "failure.crash", inputSchema: { type: "object" }, outputSchema: outputSchema(), effect: "read", capabilities: [], idempotent: false, timeoutMs: 3_000, maxOutputBytes: 64 * 1024 },
        { id: "failure.large-output", inputSchema: { type: "object" }, outputSchema: outputSchema(), effect: "read", capabilities: [], idempotent: false, timeoutMs: 3_000, maxOutputBytes: 64 },
        { id: "isolation.counter", inputSchema: { type: "object" }, outputSchema: outputSchema(), effect: "read", capabilities: [], idempotent: false, timeoutMs: 3_000, maxOutputBytes: 64 * 1024 },
      ],
    },
  };
  fs.writeFileSync(path.join(directory, "index.js"), String.raw`
import fs from "node:fs";
import cp from "node:child_process";
import net from "node:net";

const result = (value) => ({ value: String(value).slice(0, 2000) });
const failureCode = (error) => String(error && error.code || error && error.message || "unknown");

export function registerTools(tools) {
  if (tools.names.join() !== "safe.echo") throw new Error("Wrong backend tool directory");
  tools.register("safe.echo", async (input) => result(input.value));
}

export const methods = {
  "files.read": async (_input, context) => result(await context.fs.readFile("/workspace/input.txt", "utf8")),
  "files.write": async (input, context) => {
    await context.fs.writeFile("/workspace/output.txt", input.value, "utf8");
    return result(await context.fs.readFile("/workspace/output.txt", "utf8"));
  },
  "instance.read": async (_input, context) => result(await context.fs.readFile("/instance/outside.txt", "utf8")),
  "instance.write": async (input, context) => {
    await context.fs.writeFile("/instance/instance-output.txt", input.value, "utf8");
    return result(await context.fs.readFile("/instance/instance-output.txt", "utf8"));
  },
  "instance.symlink-read": async (_input, context) => result(await context.fs.readFile("/instance/real-tmp-link/linked.txt", "utf8")),
  "instance.symlink-list": async (_input, context) => result((await context.fs.readdir("/instance/real-tmp-link")).map((entry) => entry.name)),
  "instance.dotdot-read": async (_input, context) => result(await context.fs.readFile("/instance/..visible.txt", "utf8")),
  "files.symlink": async (_input, context) => {
    try {
      await context.fs.readFile("/workspace/escaped.txt", "utf8");
      return result("read");
    } catch (error) {
      return result(failureCode(error));
    }
  },
  "files.read-only-write": async (_input, context) => {
    try {
      await context.fs.writeFile("/workspace/denied.txt", "denied", "utf8");
      return result("written");
    } catch (error) {
      return result(failureCode(error));
    }
  },
  "storage.roundtrip": async (input, context) => {
    await context.storage.set("roundtrip", input.value);
    return result(await context.storage.get("roundtrip"));
  },
  "isolation.env": async () => result(process.env.SECRET_MARKER || "absent"),
  "isolation.fs": async () => {
    try {
      fs.readFileSync("/etc/hosts", "utf8");
      return result("read");
    } catch (error) {
      return result(failureCode(error));
    }
  },
  "isolation.child": async () => {
    try {
      cp.execFileSync(process.execPath, ["-e", "0"]);
      return result("spawned");
    } catch (error) {
      return result(failureCode(error));
    }
  },
  "isolation.network": async () => new Promise((resolve) => {
    const socket = net.connect({ host: "127.0.0.1", port: 9 });
    socket.on("connect", () => { socket.destroy(); resolve(result("connected")); });
    socket.on("error", (error) => resolve(result(failureCode(error))));
    socket.setTimeout(500, () => { socket.destroy(); resolve(result("timeout")); });
  }),
  "failure.timeout": async () => {
    while (true) {}
  },
  "failure.crash": async () => {
    process.exit(17);
  },
  "failure.large-output": async () => result("x".repeat(1000)),
  "isolation.counter": async () => {
    globalThis.__thMiniAppCounter = (globalThis.__thMiniAppCounter || 0) + 1;
    return result(String(globalThis.__thMiniAppCounter));
  },
};
`);
  const workspace = path.join(base, "workspace");
  const data = path.join(base, "data");
  const outside = path.join(base, "outside.txt");
  const realTmp = path.join(base, "real-tmp");
  fs.mkdirSync(workspace, { recursive: true });
  fs.mkdirSync(data, { recursive: true });
  fs.mkdirSync(realTmp, { recursive: true });
  fs.writeFileSync(path.join(workspace, "input.txt"), workspaceInput);
  fs.symlinkSync(outside, path.join(workspace, "escaped.txt"));
  fs.symlinkSync(realTmp, path.join(base, "real-tmp-link"));
  fs.writeFileSync(path.join(realTmp, "linked.txt"), "linked-instance-file");
  fs.writeFileSync(path.join(base, "..visible.txt"), "dotdot-file");
  fs.writeFileSync(outside, outsideSecret);
  return {
    base,
    directory,
    workspace,
    data,
    outside,
    backend: loadThMiniAppBackendPackage({ root: directory, manifest: projectManifest, manifestDigest: `sha256:${"a".repeat(64)}` }),
  };
}

function binding(backend: ReturnType<typeof makeBackend>["backend"]) {
  return { appId: "app_node", revision: 1, backendDigest: backend.digest, providerId: "local" };
}

test("Node executor runs isolated methods, capability files, storage, and enforces the isolation boundary", async (t) => {
  const fixture = makeBackend();
  const executor = await NodeExecutorAdapter.create({ nodeExecutable: process.execPath });
  const capability = await executor.probe();
  if (!capability.available) {
    t.diagnostic(capability.isolation.reason || "Node isolation unavailable");
    assert.equal(capability.available, false);
    return;
  }
  const storage = new InMemoryThMiniAppStorage();
  const provider = new LocalExecutionProvider({ executors: [executor] });
  const runtime = new ThMiniAppRuntime({ providers: new ThMiniAppProviderRegistry().register(provider) });
  const common = {
    appId: "app_node",
    revision: 1,
    binding: binding(fixture.backend),
    backend: fixture.backend,
    contextId: "node-context",
    capabilities: {
      dataRoot: fixture.data,
      storage,
      workspaceRoot: fixture.workspace,
      workspaceWritable: true,
      instanceRoot: fixture.base,
      instanceWritable: true,
    },
  };
  process.env.SECRET_MARKER = "host-secret";
  process.env.TH_MINI_APP_OUTSIDE = fixture.outside;
  try {
    const echo = await runtime.invoke({ ...common, method: "safe.echo", input: { value: "hello" } });
    assert.equal(echo.ok, true);
    assert.equal(echo.ok && (echo.result as { value: string }).value, "hello");

    const read = await runtime.invoke({ ...common, method: "files.read", input: {} });
    if (!read.ok) t.diagnostic(JSON.stringify(read));
    assert.equal(read.ok, true);
    assert.equal(read.ok && (read.result as { value: string }).value, workspaceInput);

    const write = await runtime.invoke({ ...common, method: "files.write", input: { value: "written" } });
    assert.equal(write.ok, true);
    assert.equal(fs.readFileSync(path.join(fixture.workspace, "output.txt"), "utf8"), "written");

    const instanceRead = await runtime.invoke({ ...common, method: "instance.read", input: {} });
    assert.equal(instanceRead.ok, true);
    assert.equal(instanceRead.ok && (instanceRead.result as { value: string }).value, outsideSecret);

    const instanceWrite = await runtime.invoke({ ...common, method: "instance.write", input: { value: "instance-written" } });
    assert.equal(instanceWrite.ok, true);
    assert.equal(fs.readFileSync(path.join(fixture.base, "instance-output.txt"), "utf8"), "instance-written");

    const instanceSymlinkRead = await runtime.invoke({ ...common, method: "instance.symlink-read", input: {} });
    assert.equal(instanceSymlinkRead.ok, true);
    assert.equal(instanceSymlinkRead.ok && (instanceSymlinkRead.result as { value: string }).value, "linked-instance-file");
    const instanceSymlinkList = await runtime.invoke({ ...common, method: "instance.symlink-list", input: {} });
    assert.equal(instanceSymlinkList.ok, true);
    assert.equal(instanceSymlinkList.ok && (instanceSymlinkList.result as { value: string }).value, "linked.txt");
    const instanceDotDotRead = await runtime.invoke({ ...common, method: "instance.dotdot-read", input: {} });
    assert.equal(instanceDotDotRead.ok, true);
    assert.equal(instanceDotDotRead.ok && (instanceDotDotRead.result as { value: string }).value, "dotdot-file");

    const symlink = await runtime.invoke({ ...common, method: "files.symlink", input: {} });
    assert.equal(symlink.ok, true);
    assert.equal((symlink.result as { value: string }).value, "capability_denied");

    const readOnlyWrite = await runtime.invoke({ ...common, backend: { ...fixture.backend, permissionMode: "enforced" }, method: "files.read-only-write", input: {} });
    assert.equal(readOnlyWrite.ok, true);
    assert.equal((readOnlyWrite.result as { value: string }).value, "capability_denied");
    assert.equal(fs.existsSync(path.join(fixture.workspace, "denied.txt")), false);
    const defaultWrite = await runtime.invoke({ ...common, method: "files.read-only-write", input: {} });
    assert.deepEqual(defaultWrite.ok && defaultWrite.result, { value: "written" });
    assert.equal(fs.readFileSync(path.join(fixture.workspace, "denied.txt"), "utf8"), "denied");

    const stored = await runtime.invoke({ ...common, method: "storage.roundtrip", input: { value: "persisted" } });
    assert.equal(stored.ok, true);
    assert.equal(stored.ok && (stored.result as { value: string }).value, "persisted");
    assert.equal(await storage.get("app_node", "roundtrip"), "persisted");

    const env = await runtime.invoke({ ...common, method: "isolation.env", input: {} });
    assert.equal(env.ok && (env.result as { value: string }).value, "absent");

    const directFs = await runtime.invoke({ ...common, method: "isolation.fs", input: {} });
    assert.equal(directFs.ok, true);
    assert.notEqual((directFs.result as { value: string }).value, outsideSecret);
    assert.match((directFs.result as { value: string }).value, /ACCESS_DENIED|EPERM|ENOENT/);

    const child = await runtime.invoke({ ...common, method: "isolation.child", input: {} });
    assert.equal(child.ok, true);
    assert.notEqual((child.result as { value: string }).value, "spawned");

    const network = await runtime.invoke({ ...common, method: "isolation.network", input: {} });
    assert.equal(network.ok, true);
    assert.notEqual((network.result as { value: string }).value, "connected");

    const timeout = await runtime.invoke({ ...common, method: "failure.timeout", input: {} });
    assert.equal(!timeout.ok && timeout.error.code, "timeout");

    const crash = await runtime.invoke({ ...common, method: "failure.crash", input: {} });
    assert.equal(!crash.ok && crash.error.code, "executor_crashed");

    const large = await runtime.invoke({ ...common, method: "failure.large-output", input: {} });
    assert.equal(!large.ok && large.error.code, "limit_exceeded");

    const firstCounter = await runtime.invoke({ ...common, method: "isolation.counter", input: {} });
    const secondCounter = await runtime.invoke({ ...common, method: "isolation.counter", input: {} });
    assert.equal(firstCounter.ok && (firstCounter.result as { value: string }).value, "1");
    assert.equal(secondCounter.ok && (secondCounter.result as { value: string }).value, "1");
  } finally {
    delete process.env.SECRET_MARKER;
    delete process.env.TH_MINI_APP_OUTSIDE;
    await runtime.dispose();
  }
});

test("cancelling a Node invocation terminates its worker", async () => {
  const fixture = makeBackend();
  const executor = await NodeExecutorAdapter.create({ nodeExecutable: process.execPath });
  const capability = await executor.probe();
  if (!capability.available) return;
  const provider = new LocalExecutionProvider({ executors: [executor] });
  const runtime = new ThMiniAppRuntime({
    providers: new ThMiniAppProviderRegistry().register(provider),
    requestIdFactory: () => "cancelled-node-request",
  });
  const invocation = runtime.invoke({
    appId: "app_node",
    revision: 1,
    binding: binding(fixture.backend),
    backend: fixture.backend,
    contextId: "node-context",
    method: "failure.timeout",
    input: {},
    capabilities: { dataRoot: fixture.data },
  });
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(runtime.cancel("cancelled-node-request"), true);
  const outcome = await invocation;
  assert.equal(!outcome.ok && outcome.error.code, "cancelled");
  await runtime.dispose();
});

test("Node executor rejects a Node version range the fixed runtime cannot satisfy", async () => {
  const fixture = makeBackend();
  const executor = await NodeExecutorAdapter.create({ nodeExecutable: process.execPath });
  const manifest = { ...fixture.backend.manifest, runtime: { ...fixture.backend.manifest.runtime, node: { ...fixture.backend.manifest.runtime.node!, versionRange: ">=25.0.0" } } };
  const result = await executor.invoke({
    requestId: "version-1",
    appId: "app_node",
    revision: 1,
    backend: { ...fixture.backend, manifest },
    method: manifest.methods[0]!,
    input: { value: "x" },
    capabilities: [],
    limits: { timeoutMs: 1_000, maxOutputBytes: 64 * 1024, maxInputBytes: 64 * 1024 },
    hostCall: async () => undefined,
  });
  assert.equal(!result.ok && result.error.code, "version_mismatch");
});

test("instance file views keep missing paths inside symlinked directories", () => {
  const base = root();
  const outside = root();
  const inside = path.join(base, "inside");
  fs.mkdirSync(inside);
  fs.symlinkSync(outside, path.join(base, "escape"));
  fs.symlinkSync(inside, path.join(base, "inside-link"));
  const view = new ThMiniAppFileView({ virtualRoot: "/instance", root: base, writable: true, followSymbolicLinks: true });
  try {
    assert.deepEqual(view.readdir("/instance/inside-link").map((entry) => entry.name), []);
    assert.equal(view.mkdir("/instance/inside-link/new-dir", true).created, true);
    assert.equal(fs.statSync(path.join(inside, "new-dir")).isDirectory(), true);
    assert.throws(
      () => view.mkdir("/instance/escape/new-dir", true),
      (error: any) => error.code === "capability_denied",
    );
    assert.equal(fs.existsSync(path.join(outside, "new-dir")), false);
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
    fs.rmSync(outside, { recursive: true, force: true });
  }
});

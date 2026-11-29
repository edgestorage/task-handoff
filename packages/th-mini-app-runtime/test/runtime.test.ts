import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import type { ThMiniAppManifest } from "@task-handoff/th-mini-app-protocol";
import {
  InMemoryThMiniAppStorage,
  ThMiniAppProviderRegistry,
  ThMiniAppRuntime,
  loadThMiniAppBackendPackage,
} from "../src/index.ts";
import { TestingExecutionProvider } from "../src/testing.ts";

function tempRoot() {
  return fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "th-mini-app-runtime-")));
}

function backendFixture(options: { capabilities?: ("storage" | "workspace.read" | "workspace.write" | "http.fetch" | "ai")[]; idempotent?: boolean; timeoutMs?: number } = {}) {
  const root = tempRoot();
  fs.mkdirSync(path.join(root, "data"), { recursive: true });
  const manifest: ThMiniAppManifest = {
    schemaVersion: 1,
    kind: "th-mini-app",
    name: "Runtime fixture",
    frontend: { entry: "index.html", renderer: "web" },
    backend: {
      runtime: { engine: "node", abiVersion: 1, entry: "index.js", node: { versionRange: ">=24.0.0 <25", dependencies: [] } },
      methods: [
        {
          id: "items.echo",
          inputSchema: {
            type: "object",
            properties: { value: { type: "string" } },
            required: ["value"],
            additionalProperties: false,
          },
          outputSchema: {
            type: "object",
            properties: { value: { type: "string" } },
            required: ["value"],
            additionalProperties: false,
          },
          effect: "read",
          capabilities: options.capabilities || [],
          idempotent: options.idempotent === true,
          timeoutMs: options.timeoutMs ?? 5_000,
          maxOutputBytes: 64 * 1024,
        },
      ],
    },
  };
  fs.writeFileSync(path.join(root, "index.js"), "export const methods = { 'items.echo': async () => ({ value: 'unused' }) };\n");
  return {
    root,
    backend: loadThMiniAppBackendPackage({ root, manifest, manifestDigest: `sha256:${"a".repeat(64)}` }),
    manifest,
  };
}

function binding(backend: ReturnType<typeof backendFixture>["backend"], providerId = "remote-test") {
  return { appId: "app_test", revision: 1, backendDigest: backend.digest, providerId };
}

function runtimeOptions(provider: TestingExecutionProvider, overrides: Partial<ConstructorParameters<typeof ThMiniAppRuntime>[0]> = {}) {
  const registry = new ThMiniAppProviderRegistry().register(provider);
  return new ThMiniAppRuntime({ providers: registry, ...overrides });
}

function capabilityOptions(root: string, extra: Partial<Parameters<ThMiniAppRuntime["invoke"]>[0]["capabilities"]> = {}) {
  return {
    dataRoot: path.join(root, "data"),
    storage: new InMemoryThMiniAppStorage(),
    ...extra,
  };
}

test("runtime invokes a declared method through a provider and validates its output", async () => {
  const fixture = backendFixture();
  const provider = new TestingExecutionProvider({ handler: (request) => ({ ok: true, result: request.input }) });
  const runtime = runtimeOptions(provider);
  const outcome = await runtime.invoke({
    appId: "app_test",
    revision: 1,
    binding: binding(fixture.backend),
    backend: fixture.backend,
    contextId: "context-1",
    method: "items.echo",
    input: { value: "hello" },
    capabilities: capabilityOptions(fixture.root),
  });
  assert.equal(outcome.ok, true);
  assert.equal(outcome.ok && (outcome.result as { value: string }).value, "hello");
  assert.equal(provider.requests.length, 1);
  assert.equal(provider.requests[0]?.contextId, "context-1");
});

test("runtime rejects unknown methods, invalid input, and invalid output without calling another provider", async () => {
  const fixture = backendFixture();
  let calls = 0;
  const provider = new TestingExecutionProvider({
    handler: () => {
      calls += 1;
      return { ok: true, result: { wrong: true } };
    },
  });
  const runtime = runtimeOptions(provider);
  const base = {
    appId: "app_test",
    revision: 1,
    binding: binding(fixture.backend),
    backend: fixture.backend,
    contextId: "context-1",
    capabilities: capabilityOptions(fixture.root),
  };
  const unknown = await runtime.invoke({ ...base, method: "admin.deleteAll", input: {} });
  assert.equal(!unknown.ok && unknown.error.code, "method_not_found");
  assert.equal(calls, 0);
  const inputInvalid = await runtime.invoke({ ...base, method: "items.echo", input: { value: 1 } });
  assert.equal(!inputInvalid.ok && inputInvalid.error.code, "input_invalid");
  assert.equal(calls, 0);
  const outputInvalid = await runtime.invoke({ ...base, method: "items.echo", input: { value: "ok" } });
  assert.equal(!outputInvalid.ok && outputInvalid.error.code, "output_invalid");
  assert.equal(calls, 1);
});

test("runtime filters methods whose capabilities are unavailable", () => {
  const fixture = backendFixture({ capabilities: ["ai"] });
  const provider = new TestingExecutionProvider({ handler: () => ({ ok: true, result: {} }) });
  const runtime = runtimeOptions(provider);
  const catalog = runtime.methodCatalog({
    appId: "app_test",
    revision: 1,
    backend: fixture.backend,
    capabilities: capabilityOptions(fixture.root),
  });
  assert.equal(catalog.methods.length, 0);
  assert.equal(catalog.capabilities.find((entry) => entry.capability === "ai")?.available, false);
});

test("idempotent calls share an in-flight execution and replay its result", async () => {
  const fixture = backendFixture({ idempotent: true });
  let calls = 0;
  const provider = new TestingExecutionProvider({
    handler: async (request) => {
      calls += 1;
      await new Promise((resolve) => setTimeout(resolve, 20));
      return { ok: true, result: request.input };
    },
  });
  const runtime = runtimeOptions(provider);
  const base = {
    appId: "app_test",
    revision: 1,
    binding: binding(fixture.backend),
    backend: fixture.backend,
    contextId: "context-1",
    method: "items.echo",
    input: { value: "once" },
    clientRequestId: "retry-1",
    capabilities: capabilityOptions(fixture.root),
  };
  const [first, second] = await Promise.all([runtime.invoke(base), runtime.invoke(base)]);
  assert.equal(first.ok, true);
  assert.equal(second.ok, true);
  assert.equal(calls, 1);
  const third = await runtime.invoke(base);
  assert.equal(third.ok, true);
  assert.equal(calls, 1);
  const conflict = await runtime.invoke({ ...base, input: { value: "different" } });
  assert.equal(!conflict.ok && conflict.error.code, "idempotency_conflict");
});

test("runtime bounds concurrency and converts provider timeouts", async () => {
  const fixture = backendFixture({ timeoutMs: 20 });
  const provider = new TestingExecutionProvider({
    handler: async () => {
      await new Promise((resolve) => setTimeout(resolve, 100));
      return { ok: true, result: { value: "late" } };
    },
  });
  const runtime = runtimeOptions(provider, { maxConcurrentInvocations: 1 });
  const base = {
    appId: "app_test",
    revision: 1,
    binding: binding(fixture.backend),
    backend: fixture.backend,
    contextId: "context-1",
    method: "items.echo",
    input: { value: "x" },
    capabilities: capabilityOptions(fixture.root),
  };
  const first = runtime.invoke(base);
  const second = await runtime.invoke(base);
  assert.equal(!second.ok && second.error.code, "limit_exceeded");
  const firstOutcome = await first;
  assert.equal(!firstOutcome.ok && firstOutcome.error.code, "timeout");
});

test("the same method returns the same contract through local and remote provider names", async () => {
  const fixture = backendFixture();
  const local = new TestingExecutionProvider({ id: "local-test", handler: (request) => ({ ok: true, result: request.input }) });
  const remote = new TestingExecutionProvider({ id: "remote-test", handler: (request) => ({ ok: true, result: request.input }) });
  const localRuntime = runtimeOptions(local);
  const remoteRuntime = runtimeOptions(remote);
  const common = {
    appId: "app_test",
    revision: 1,
    backend: fixture.backend,
    contextId: "context-1",
    method: "items.echo",
    input: { value: "same" },
    capabilities: capabilityOptions(fixture.root),
  };
  const localOutcome = await localRuntime.invoke({ ...common, binding: binding(fixture.backend, "local-test") });
  const remoteOutcome = await remoteRuntime.invoke({ ...common, binding: binding(fixture.backend, "remote-test") });
  assert.equal(localOutcome.ok, true);
  assert.equal(remoteOutcome.ok, true);
  assert.deepEqual(localOutcome.ok ? localOutcome.result : undefined, remoteOutcome.ok ? remoteOutcome.result : undefined);
});

test("host capability calls are scoped to app, workspace, and data roots", async () => {
  const fixture = backendFixture({ capabilities: ["storage", "workspace.read", "workspace.write"] });
  const workspace = path.join(fixture.root, "workspace");
  fs.mkdirSync(workspace, { recursive: true });
  fs.writeFileSync(path.join(workspace, "input.txt"), "hello");
  const storage = new InMemoryThMiniAppStorage();
  const provider = new TestingExecutionProvider({
    handler: async (request) => {
      const read = await request.hostCall({
        type: "host-call",
        abiVersion: 1,
        requestId: request.requestId,
        callId: "read-1",
        capability: "workspace.read",
        operation: "fs.readFile",
        input: { path: "/workspace/input.txt", encoding: "utf8" },
      });
      const write = await request.hostCall({
        type: "host-call",
        abiVersion: 1,
        requestId: request.requestId,
        callId: "write-1",
        capability: "workspace.write",
        operation: "fs.writeFile",
        input: { path: "/workspace/output.txt", content: "written", encoding: "utf8" },
      });
      await request.hostCall({
        type: "host-call",
        abiVersion: 1,
        requestId: request.requestId,
        callId: "storage-1",
        capability: "storage",
        operation: "storage.set",
        input: { key: "counter", value: 2 },
      });
      return { ok: true, result: { value: `${(read as { content: string }).content}:${(write as { sizeBytes: number }).sizeBytes}` } };
    },
  });
  const runtime = runtimeOptions(provider);
  const outcome = await runtime.invoke({
    appId: "app_test",
    revision: 1,
    binding: binding(fixture.backend),
    backend: fixture.backend,
    contextId: "context-1",
    method: "items.echo",
    input: { value: "ignored" },
    capabilities: { dataRoot: path.join(fixture.root, "data"), storage, workspaceRoot: workspace, workspaceWritable: true },
  });
  assert.equal(outcome.ok, true);
  assert.equal(outcome.ok && (outcome.result as { value: string }).value, "hello:7");
  assert.equal(fs.readFileSync(path.join(workspace, "output.txt"), "utf8"), "written");
  assert.equal(await storage.get("app_test", "counter"), 2);
});

test("workspace escape and capability spoofing are denied before host filesystem access", async () => {
  const fixture = backendFixture({ capabilities: ["workspace.read"] });
  const workspace = path.join(fixture.root, "workspace");
  fs.mkdirSync(workspace, { recursive: true });
  fs.writeFileSync(path.join(fixture.root, "outside.txt"), "secret");
  const provider = new TestingExecutionProvider({
    handler: async (request) => {
      try {
        await request.hostCall({
          type: "host-call",
          abiVersion: 1,
          requestId: request.requestId,
          callId: "escape-1",
          capability: "workspace.read",
          operation: "fs.readFile",
          input: { path: "/workspace/../outside.txt", encoding: "utf8" },
        });
        return { ok: true, result: { value: "escaped" } };
      } catch (error) {
        return { ok: false, error: { code: "capability_denied", message: error instanceof Error ? error.message : String(error) } };
      }
    },
  });
  const runtime = runtimeOptions(provider);
  const outcome = await runtime.invoke({
    appId: "app_test",
    revision: 1,
    binding: binding(fixture.backend),
    backend: fixture.backend,
    contextId: "context-1",
    method: "items.echo",
    input: { value: "ignored" },
    capabilities: { dataRoot: path.join(fixture.root, "data"), workspaceRoot: workspace },
  });
  assert.equal(!outcome.ok && outcome.error.code, "capability_denied");
});

test("provider failures stay isolated and do not create an unsafe fallback", async () => {
  const fixture = backendFixture();
  const provider = new TestingExecutionProvider({ available: false, handler: () => ({ ok: true, result: {} }) });
  const runtime = runtimeOptions(provider);
  const outcome = await runtime.invoke({
    appId: "app_test",
    revision: 1,
    binding: binding(fixture.backend),
    backend: fixture.backend,
    contextId: "context-1",
    method: "items.echo",
    input: { value: "x" },
    capabilities: capabilityOptions(fixture.root),
  });
  assert.equal(!outcome.ok && outcome.error.code, "provider_unavailable");
  assert.equal(provider.requests.length, 0);
});

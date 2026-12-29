import assert from "node:assert/strict";
import test from "node:test";
import { ThMiniAppService } from "../src/th-mini-apps/service.ts";

const timestamp = "2026-11-26T00:00:00.000Z";
const frontendDigest = `sha256:${"1".repeat(64)}`;
const backendDigest = `sha256:${"2".repeat(64)}`;
const actorRef = "actor_0000000000000001";
const method = {
  id: "workspace.read",
  inputSchema: { type: "object", properties: { path: { type: "string" } }, required: ["path"] },
  outputSchema: { type: "object", properties: { path: { type: "string" }, content: { type: "string" } }, required: ["path", "content"] },
  effect: "read",
  capabilities: ["workspace.read"],
  idempotent: true,
  timeoutMs: 30_000,
  maxOutputBytes: 1_048_576,
};
const catalog = {
  available: true,
  methods: [method],
  capabilities: [
    { capability: "storage", available: true },
    { capability: "workspace.read", available: true },
    { capability: "workspace.write", available: true },
    { capability: "http.fetch", available: false },
    { capability: "ai", available: false },
  ],
};

function record(overrides: Record<string, unknown> = {}) {
  return {
    id: "th_mini_app_one",
    instanceId: "instance_one",
    storyId: "story_one",
    name: "Workspace panel",
    revision: 3,
    stateRevision: 7,
    retention: "temporary",
    status: "active",
    manifestDigest: `sha256:${"3".repeat(64)}`,
    frontend: { kind: "frontend", digest: frontendDigest, sizeBytes: 10, fileCount: 1 },
    backend: { kind: "backend", digest: backendDigest, sizeBytes: 10, fileCount: 1 },
    idleSinceAt: timestamp,
    createdAt: timestamp,
    updatedAt: timestamp,
    ...overrides,
  };
}

function fixture(initialRecord = record()) {
  let currentRecord = initialRecord;
  const requests: Array<{ url: string; init?: RequestInit }> = [];
  const service = new ThMiniAppService({
    state: {
      requireInstance(instanceId: string) {
        return { id: instanceId, registrationToken: "instance-token" };
      },
    } as never,
    repository: {
      async get(instanceId: string, appId: string) {
        return currentRecord.instanceId === instanceId && currentRecord.id === appId ? currentRecord : undefined;
      },
    } as never,
    fetchImpl: async (input, init) => {
      requests.push({ url: String(input), init });
      const url = String(input);
      if (url.endsWith("/bridge/sessions")) {
        const body = JSON.parse(String(init?.body));
        return Response.json({ data: {
          id: body.sessionId,
          instanceId: "instance_one",
          appId: body.appId,
          viewId: body.viewId,
          revision: body.revision,
          frontendDigest: body.frontendDigest,
          storyId: body.storyId,
          bridge: { invoke: true, cancel: true, catalog: true },
          backend: catalog,
          expiresAt: timestamp,
        } });
      }
      if (url.endsWith("/backend/invoke")) {
        const body = JSON.parse(String(init?.body));
        return Response.json({ data: {
          ok: true,
          requestId: body.input.requestId,
          method: body.input.method,
          result: { path: body.input.input.path, content: "hello" },
          replayed: false,
        } });
      }
      if (url.endsWith("/backend/debug-invoke")) {
        const body = JSON.parse(String(init?.body));
        return Response.json({ data: {
          outcome: {
            ok: true,
            requestId: body.input.requestId,
            method: body.input.method,
            result: { path: body.input.input.path, content: "hello" },
            replayed: false,
          },
          trace: {
            hostCalls: [{ at: timestamp, operation: "fs.readFile", capability: "workspace.read", outcome: "allowed" }],
            stderr: [],
            hostCallsTruncated: false,
            stderrTruncated: false,
          },
        } });
      }
      if (url.endsWith("/backend/cancel")) return Response.json({ data: { cancelled: true } });
      if (url.endsWith("/backend/catalog")) return Response.json({ data: catalog });
      if (init?.method === "DELETE") return Response.json({ data: { closed: true } });
      return Response.json({ data: {} });
    },
    resolveInstanceWeb: async () => "http://instance.test",
    publish: () => undefined,
  });
  return { service, requests, setRecord(next: Record<string, unknown>) { currentRecord = next; } };
}

function binding() {
  return {
    sessionId: "bridge_one",
    actorRef,
    appId: "th_mini_app_one",
    viewId: "view_one",
    revision: 3,
    manifestDigest: record().manifestDigest,
    frontendDigest,
    backendDigest,
    storyId: "story_one",
  };
}

test("node-agent derives every Bridge binding from the authoritative App revision", async () => {
  const { service, requests } = fixture();
  const created = await service.createBridgeSession("instance_one", "th_mini_app_one", {
    sessionId: "bridge_one",
    actorRef,
    viewId: "view_one",
    expectedRevision: 3,
    frontendDigest,
  });
  assert.equal(created.session.id, "bridge_one");
  assert.equal(created.session.storyId, "story_one");
  assert.deepEqual(created.session.bridge, { invoke: true, cancel: true, catalog: true });
  assert.equal(created.session.backend.available, true);
  assert.equal(JSON.stringify(created.session).includes(backendDigest), false);
  assert.equal(created.binding.manifestDigest, record().manifestDigest);
  assert.equal(requests[0]?.url, "http://instance.test/api/internal/node-agent/th-mini-apps/th_mini_app_one/bridge/sessions");
  const createBody = JSON.parse(String(requests[0]?.init?.body));
  assert.deepEqual(createBody, binding());
});

test("node-agent proxies backend invoke, cancel, and catalog with authoritative bindings", async () => {
  const { service, requests, setRecord } = fixture();
  const input = binding();

  const outcome = await service.invokeBridge("instance_one", "th_mini_app_one", input, {
    requestId: "req_invoke",
    method: "workspace.read",
    input: { path: "/workspace/hello.txt" },
  });
  assert.equal(outcome.ok, true);
  assert.deepEqual(outcome.result, { path: "/workspace/hello.txt", content: "hello" });
  assert.equal(requests[0]?.url, "http://instance.test/api/internal/node-agent/th-mini-apps/th_mini_app_one/bridge/sessions/bridge_one/backend/invoke");
  assert.deepEqual(JSON.parse(String(requests[0]?.init?.body)), {
    binding: input,
    input: { requestId: "req_invoke", method: "workspace.read", input: { path: "/workspace/hello.txt" } },
  });

  const cancelled = await service.cancelBridge("instance_one", "th_mini_app_one", input, { requestId: "req_invoke" });
  assert.deepEqual(cancelled, { cancelled: true });
  assert.equal(requests[1]?.url, "http://instance.test/api/internal/node-agent/th-mini-apps/th_mini_app_one/bridge/sessions/bridge_one/backend/cancel");
  assert.deepEqual(JSON.parse(String(requests[1]?.init?.body)), { binding: input, input: { requestId: "req_invoke" } });

  const status = await service.catalogBridge("instance_one", "th_mini_app_one", input);
  assert.deepEqual(status, catalog);
  assert.equal(requests[2]?.url, "http://instance.test/api/internal/node-agent/th-mini-apps/th_mini_app_one/bridge/sessions/bridge_one/backend/catalog");
  assert.deepEqual(JSON.parse(String(requests[2]?.init?.body)), { binding: input });

  setRecord(record({ revision: 4 }));
  await assert.rejects(
    () => service.invokeBridge("instance_one", "th_mini_app_one", input, {
      requestId: "req_stale",
      method: "workspace.read",
      input: { path: "/workspace/hello.txt" },
    }),
    (error: any) => error.code === "TH_MINI_APP_BRIDGE_BINDING_STALE" && error.statusCode === 409,
  );
  assert.equal(requests.length, 3);

  setRecord(record({ status: "archived" }));
  await assert.rejects(
    () => service.catalogBridge("instance_one", "th_mini_app_one", input),
    (error: any) => error.code === "TH_MINI_APP_ARCHIVED" && error.statusCode === 409,
  );
  assert.equal(requests.length, 3);
});

test("node-agent proxies debug invoke with the same authoritative binding and trace contract", async () => {
  const { service, requests } = fixture();
  const input = binding();
  const result = await service.invokeBridgeDebug("instance_one", "th_mini_app_one", input, {
    requestId: "req_debug_invoke",
    method: "workspace.read",
    input: { path: "/workspace/hello.txt" },
  });
  assert.equal(result.outcome.ok, true);
  assert.deepEqual(result.outcome.result, { path: "/workspace/hello.txt", content: "hello" });
  assert.equal(result.trace.hostCalls[0]?.operation, "fs.readFile");
  assert.equal(result.trace.hostCalls[0]?.outcome, "allowed");
  assert.equal(requests[0]?.url, "http://instance.test/api/internal/node-agent/th-mini-apps/th_mini_app_one/bridge/sessions/bridge_one/backend/debug-invoke");
  assert.deepEqual(JSON.parse(String(requests[0]?.init?.body)), {
    binding: input,
    input: { requestId: "req_debug_invoke", method: "workspace.read", input: { path: "/workspace/hello.txt" } },
  });
});

test("node-agent rejects a backend digest that does not match the authoritative revision", async () => {
  const { service, requests } = fixture();
  await assert.rejects(
    () => service.invokeBridge("instance_one", "th_mini_app_one", {
      ...binding(),
      backendDigest: `sha256:${"9".repeat(64)}`,
    }, {
      requestId: "req_wrong_backend",
      method: "workspace.read",
      input: { path: "/workspace/hello.txt" },
    }),
    (error: any) => error.code === "TH_MINI_APP_BRIDGE_BINDING_STALE" && error.statusCode === 409,
  );
  assert.equal(requests.length, 0);
});

test("node-agent closes a stale view without requiring the old App revision to remain current", async () => {
  const { service, requests, setRecord } = fixture();
  const input = binding();

  setRecord(record({ revision: 4, status: "archived" }));
  assert.deepEqual(await service.closeBridgeSession("instance_one", "th_mini_app_one", input), { closed: true });
  assert.equal(requests[0]?.url, "http://instance.test/api/internal/node-agent/th-mini-apps/th_mini_app_one/bridge/sessions/bridge_one");
  assert.deepEqual(JSON.parse(String(requests[0]?.init?.body)), { binding: input });

  await assert.rejects(
    () => service.closeBridgeSession("instance_one", "other_app", input),
    (error: any) => error.code === "TH_MINI_APP_BRIDGE_SESSION_MISMATCH" && error.statusCode === 404,
  );
  assert.equal(requests.length, 1);
});

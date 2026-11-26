import assert from "node:assert/strict";
import test from "node:test";
import { MiniAppService } from "../src/mini-apps/service.ts";

const timestamp = "2026-11-26T00:00:00.000Z";
const frontendDigest = `sha256:${"1".repeat(64)}`;
const instanceDigest = `sha256:${"2".repeat(64)}`;
const actorRef = "actor_0000000000000001";

function scriptRun(overrides: Record<string, unknown> = {}) {
  return {
    runId: "mini_app_run_0000000000001",
    clientRequestId: "execute_one",
    appId: "mini_app_one",
    revision: 3,
    frontendDigest,
    instanceDigest,
    scriptId: "summarize",
    status: "running",
    startedAt: timestamp,
    stdout: "",
    stderr: "",
    outputBytes: 0,
    outputTruncated: false,
    ...overrides,
  };
}

function record(overrides: Record<string, unknown> = {}) {
  return {
    id: "mini_app_one",
    instanceId: "instance_one",
    storyId: "story_one",
    name: "Workspace panel",
    revision: 3,
    stateRevision: 7,
    status: "active",
    frontend: { kind: "frontend", digest: frontendDigest, manifestDigest: `sha256:${"3".repeat(64)}`, sizeBytes: 10, fileCount: 1 },
    instance: { kind: "instance", digest: instanceDigest, manifestDigest: `sha256:${"4".repeat(64)}`, sizeBytes: 10, fileCount: 1 },
    idleSinceAt: timestamp,
    createdAt: timestamp,
    updatedAt: timestamp,
    ...overrides,
  };
}

function fixture(initialRecord = record()) {
  let currentRecord = initialRecord;
  const requests: Array<{ url: string; init?: RequestInit }> = [];
  const service = new MiniAppService({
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
          instanceDigest: body.instanceDigest,
          storyId: body.storyId,
          capabilities: { fileRead: true, aiSessionRead: true, aiSessionCreate: true, scriptExecute: false },
          workspaceId: "primary",
          expiresAt: timestamp,
        } });
      }
      if (url.endsWith("/files/read")) {
        return Response.json({ data: { path: "README.md", encoding: "utf8", content: "hello", sizeBytes: 5, digest: frontendDigest } });
      }
      if (url.endsWith("/ai-sessions/create")) {
        return Response.json({ data: { disposition: "created", aiSessionId: "ai_created_one" } });
      }
      if (url.endsWith("/scripts/execute")) return Response.json({ data: scriptRun() });
      if (url.endsWith("/scripts/runs/read")) {
        return Response.json({ data: scriptRun({ status: "succeeded", completedAt: timestamp, output: { summary: "ok" } }) });
      }
      if (url.endsWith("/scripts/runs/cancel")) {
        return Response.json({ data: scriptRun({ status: "cancelled", completedAt: timestamp }) });
      }
      if (init?.method === "DELETE") return Response.json({ data: { closed: true } });
      return Response.json({ data: {} });
    },
    resolveInstanceWeb: async () => "http://instance.test",
    publish: () => undefined,
  });
  return { service, requests, setRecord(next: Record<string, unknown>) { currentRecord = next; } };
}

test("node-agent derives every Bridge binding from the authoritative App revision", async () => {
  const { service, requests, setRecord } = fixture();
  const session = await service.createBridgeSession("instance_one", "mini_app_one", {
    sessionId: "bridge_one",
    actorRef,
    viewId: "view_one",
    expectedRevision: 3,
    frontendDigest,
  });
  assert.equal(session.id, "bridge_one");
  assert.equal(session.storyId, "story_one");
  assert.equal(session.instanceDigest, instanceDigest);
  assert.equal(requests[0]?.url, "http://instance.test/api/internal/node-agent/mini-apps/mini_app_one/bridge/sessions");
  const createBody = JSON.parse(String(requests[0]?.init?.body));
  assert.equal(createBody.actorRef, actorRef);
  assert.equal(createBody.revision, 3);
  assert.equal(createBody.frontendDigest, frontendDigest);
  assert.equal(createBody.instanceDigest, instanceDigest);
  assert.equal(createBody.storyId, "story_one");

  const binding = {
    sessionId: "bridge_one",
    actorRef,
    appId: "mini_app_one",
    viewId: "view_one",
    revision: 3,
    frontendDigest,
    instanceDigest,
    storyId: "story_one",
  };
  const file = await service.readBridgeFile("instance_one", "mini_app_one", binding, { path: "README.md" });
  assert.equal(file.content, "hello");
  assert.equal(requests[1]?.url, "http://instance.test/api/internal/node-agent/mini-apps/mini_app_one/bridge/sessions/bridge_one/files/read");
  assert.deepEqual(JSON.parse(String(requests[1]?.init?.body)).binding, binding);

  setRecord(record({ revision: 4 }));
  await assert.rejects(
    () => service.readBridgeFile("instance_one", "mini_app_one", binding, { path: "README.md" }),
    (error: any) => error.code === "MINI_APP_BRIDGE_BINDING_STALE" && error.statusCode === 409,
  );

  setRecord(record({ status: "archived" }));
  await assert.rejects(
    () => service.readBridgeFile("instance_one", "mini_app_one", binding, { path: "README.md" }),
    (error: any) => error.code === "MINI_APP_ARCHIVED" && error.statusCode === 409,
  );

  setRecord(record());
  const created = await service.createBridgeAiSession("instance_one", "mini_app_one", binding,
    { clientRequestId: "create_one", message: "hello", agent: "codex", permissionMode: "ask" });
  assert.deepEqual(created, { disposition: "created", aiSessionId: "ai_created_one" });
});

test("node-agent proxies script runs with authoritative bindings and structured inputs", async () => {
  const { service, requests, setRecord } = fixture();
  const binding = {
    sessionId: "bridge_one",
    actorRef,
    appId: "mini_app_one",
    viewId: "view_one",
    revision: 3,
    frontendDigest,
    instanceDigest,
    storyId: "story_one",
  };

  const started = await service.executeBridgeScript("instance_one", "mini_app_one", binding, {
    clientRequestId: "execute_one",
    scriptId: "summarize",
    input: { text: "hello" },
  });
  assert.equal(started.status, "running");
  assert.equal(requests[0]?.url, "http://instance.test/api/internal/node-agent/mini-apps/mini_app_one/bridge/sessions/bridge_one/scripts/execute");
  assert.deepEqual(JSON.parse(String(requests[0]?.init?.body)), {
    binding,
    input: { clientRequestId: "execute_one", scriptId: "summarize", input: { text: "hello" } },
  });

  const completed = await service.readBridgeScriptRun("instance_one", "mini_app_one", binding, { runId: started.runId });
  assert.equal(completed.status, "succeeded");
  assert.deepEqual(completed.output, { summary: "ok" });
  assert.equal(requests[1]?.url, "http://instance.test/api/internal/node-agent/mini-apps/mini_app_one/bridge/sessions/bridge_one/scripts/runs/read");
  assert.deepEqual(JSON.parse(String(requests[1]?.init?.body)), { binding, input: { runId: started.runId } });

  const cancelled = await service.cancelBridgeScriptRun("instance_one", "mini_app_one", binding, { runId: started.runId });
  assert.equal(cancelled.status, "cancelled");
  assert.equal(requests[2]?.url, "http://instance.test/api/internal/node-agent/mini-apps/mini_app_one/bridge/sessions/bridge_one/scripts/runs/cancel");
  assert.deepEqual(JSON.parse(String(requests[2]?.init?.body)), { binding, input: { runId: started.runId } });

  setRecord(record({ revision: 4 }));
  await assert.rejects(
    () => service.executeBridgeScript("instance_one", "mini_app_one", binding, {
      clientRequestId: "execute_stale",
      scriptId: "summarize",
      input: {},
    }),
    (error: any) => error.code === "MINI_APP_BRIDGE_BINDING_STALE" && error.statusCode === 409,
  );
  assert.equal(requests.length, 3);
});

test("node-agent closes a stale view without requiring the old App revision to remain current", async () => {
  const { service, requests, setRecord } = fixture();
  const binding = {
    sessionId: "bridge_one",
    actorRef,
    appId: "mini_app_one",
    viewId: "view_one",
    revision: 3,
    frontendDigest,
    instanceDigest,
    storyId: "story_one",
  };

  setRecord(record({ revision: 4, status: "archived" }));
  assert.deepEqual(await service.closeBridgeSession("instance_one", "mini_app_one", binding), { closed: true });
  assert.equal(requests[0]?.url, "http://instance.test/api/internal/node-agent/mini-apps/mini_app_one/bridge/sessions/bridge_one");
  assert.deepEqual(JSON.parse(String(requests[0]?.init?.body)), { binding });

  await assert.rejects(
    () => service.closeBridgeSession("instance_one", "other_app", binding),
    (error: any) => error.code === "MINI_APP_BRIDGE_SESSION_MISMATCH" && error.statusCode === 404,
  );
  assert.equal(requests.length, 1);
});

import assert from "node:assert/strict";
import test from "node:test";
import Fastify from "fastify";
import { registerMiniAppRoutes } from "../src/control-plane/http/mini-app-routes.ts";
import { routeAuthorization } from "../src/control-plane/http/cloud-relay-authorization.ts";
import { setControlPlaneRequestActor } from "../src/control-plane/http/request-actor.ts";
import type { ControlPlaneActor } from "../src/control-plane/auth/authorization.ts";

const digest = `sha256:${"a".repeat(64)}`;
const timestamp = "2026-11-26T00:00:00.000Z";

function scriptRun(overrides: Record<string, unknown> = {}) {
  return {
    runId: "mini_app_run_one",
    clientRequestId: "execute_one",
    appId: "mini_app_one",
    revision: 3,
    frontendDigest: digest,
    instanceDigest: digest,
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

function actor(userId: string, permissionIds: Array<"instances:interactive" | "instances:read"> = ["instances:interactive"]): ControlPlaneActor {
  return {
    type: "user",
    userId,
    identityId: `identity_${userId}`,
    roleIds: [],
    permissionIds,
    nodeScope: { kind: "all" },
    instanceScope: { kind: "inherit-node-scope" },
    authorizationRevision: 1,
    requiresPasswordChange: false,
  };
}

test("Control Plane Bridge routes bind actors server-side and reauthorize every request", async (t) => {
  let currentActor = actor("user_one");
  let createdActorRef: string | undefined;
  let staleRevision = false;
  const calls: Array<{ method: string; args: unknown[] }> = [];
  const session = {
    id: "mini_app_bridge_one",
    instanceId: "instance_one",
    appId: "mini_app_one",
    viewId: "view_one",
    revision: 3,
    frontendDigest: digest,
    storyId: "story_one",
    capabilities: { fileRead: true, aiSessionRead: true, aiSessionCreate: true, scriptExecute: false },
    workspaceId: "primary",
    expiresAt: timestamp,
  };
  const service = {
    async requireControlledInstance(instanceId: string) {
      return { id: instanceId, nodeId: "node_one" };
    },
    async createMiniAppBridgeSession(instanceId: string, appId: string, actorRef: string, input: unknown) {
      calls.push({ method: "create", args: [instanceId, appId, actorRef, input] });
      createdActorRef = actorRef;
      return session;
    },
    async readMiniAppBridgeFile(instanceId: string, appId: string, sessionId: string, actorRef: string, input: unknown) {
      calls.push({ method: "file", args: [instanceId, appId, sessionId, actorRef, input] });
      if (actorRef !== createdActorRef) throw Object.assign(new Error("Wrong actor."), { statusCode: 403, code: "MINI_APP_BRIDGE_SESSION_FORBIDDEN" });
      if (staleRevision) throw Object.assign(new Error("Stale revision."), { statusCode: 409, code: "MINI_APP_BRIDGE_REVISION_MISMATCH" });
      return { path: "README.md", encoding: "utf8", content: "hello", sizeBytes: 5, digest };
    },
    async listMiniAppBridgeAiSessions() {
      calls.push({ method: "list" });
      return { sessions: [], pagination: { page: 1, pageSize: 20, totalItems: 0, totalPages: 0, hasMore: false } };
    },
    async closeMiniAppBridgeSession(instanceId: string, appId: string, sessionId: string, actorRef: string) {
      calls.push({ method: "close", args: [instanceId, appId, sessionId, actorRef] });
      return { closed: true };
    },
    async executeMiniAppBridgeScript(instanceId: string, appId: string, sessionId: string, actorRef: string, input: unknown) {
      calls.push({ method: "executeScript", args: [instanceId, appId, sessionId, actorRef, input] });
      return scriptRun();
    },
    async readMiniAppBridgeScriptRun(instanceId: string, appId: string, sessionId: string, actorRef: string, input: unknown) {
      calls.push({ method: "readScriptRun", args: [instanceId, appId, sessionId, actorRef, input] });
      return scriptRun({ status: "succeeded", completedAt: timestamp, output: { summary: "ok" } });
    },
    async cancelMiniAppBridgeScriptRun(instanceId: string, appId: string, sessionId: string, actorRef: string, input: unknown) {
      calls.push({ method: "cancelScriptRun", args: [instanceId, appId, sessionId, actorRef, input] });
      return scriptRun({ status: "cancelled", completedAt: timestamp });
    },
  };
  const app = Fastify();
  app.addHook("onRequest", async (request) => {
    setControlPlaneRequestActor(request, currentActor);
  });
  app.setErrorHandler((error, _request, reply) => {
    const record = error as { statusCode?: number; code?: string; message?: string };
    const statusCode = record.statusCode || (error.name === "ZodError" ? 400 : 500);
    return reply.code(statusCode).send({ error: { code: record.code || (statusCode === 400 ? "INVALID_REQUEST" : "ERROR"), message: record.message || "error" } });
  });
  registerMiniAppRoutes(app, service as never);
  t.after(() => app.close());

  const created = await app.inject({
    method: "POST",
    url: "/api/controlled-instances/instance_one/mini-apps/mini_app_one/bridge/sessions",
    payload: { viewId: "view_one", expectedRevision: 3, frontendDigest: digest },
  });
  assert.equal(created.statusCode, 201, created.body);
  assert.equal(created.json().data.id, session.id);
  assert.match(createdActorRef || "", /^actor_[a-f0-9]{48}$/);
  assert.equal((calls[0]?.args[3] as { viewId?: string }).viewId, "view_one");

  const file = await app.inject({
    method: "POST",
    url: "/api/controlled-instances/instance_one/mini-apps/mini_app_one/bridge/sessions/mini_app_bridge_one/files/read",
    payload: { path: "README.md" },
  });
  assert.equal(file.statusCode, 200, file.body);
  assert.equal(file.json().data.content, "hello");

  const override = await app.inject({
    method: "POST",
    url: "/api/controlled-instances/instance_one/mini-apps/mini_app_one/bridge/sessions/mini_app_bridge_one/files/read",
    payload: { path: "README.md", binding: { appId: "other_app" }, instanceId: "other_instance" },
  });
  assert.equal(override.statusCode, 400, override.body);

  currentActor = actor("user_two");
  const otherActor = await app.inject({
    method: "POST",
    url: "/api/controlled-instances/instance_one/mini-apps/mini_app_one/bridge/sessions/mini_app_bridge_one/files/read",
    payload: { path: "README.md" },
  });
  assert.equal(otherActor.statusCode, 403, otherActor.body);
  assert.equal(otherActor.json().error.code, "MINI_APP_BRIDGE_SESSION_FORBIDDEN");

  currentActor = actor("user_one", []);
  const revoked = await app.inject({
    method: "POST",
    url: "/api/controlled-instances/instance_one/mini-apps/mini_app_one/bridge/sessions/mini_app_bridge_one/files/read",
    payload: { path: "README.md" },
  });
  assert.equal(revoked.statusCode, 403, revoked.body);
  assert.equal(revoked.json().error.code, "CONTROL_PLANE_FORBIDDEN");

  currentActor = actor("user_one");
  staleRevision = true;
  const stale = await app.inject({
    method: "POST",
    url: "/api/controlled-instances/instance_one/mini-apps/mini_app_one/bridge/sessions/mini_app_bridge_one/files/read",
    payload: { path: "README.md" },
  });
  assert.equal(stale.statusCode, 409, stale.body);
  assert.equal(stale.json().error.code, "MINI_APP_BRIDGE_REVISION_MISMATCH");

  const started = await app.inject({
    method: "POST",
    url: "/api/controlled-instances/instance_one/mini-apps/mini_app_one/bridge/sessions/mini_app_bridge_one/scripts/execute",
    payload: { clientRequestId: "execute_one", scriptId: "summarize", input: { text: "hello" } },
  });
  assert.equal(started.statusCode, 200, started.body);
  assert.equal(started.json().data.status, "running");
  const executeCall = calls.find((call) => call.method === "executeScript");
  assert.deepEqual(executeCall?.args.slice(0, 4), [
    "instance_one",
    "mini_app_one",
    "mini_app_bridge_one",
    createdActorRef,
  ]);
  assert.deepEqual(executeCall?.args[4], { clientRequestId: "execute_one", scriptId: "summarize", input: { text: "hello" } });

  const read = await app.inject({
    method: "POST",
    url: "/api/controlled-instances/instance_one/mini-apps/mini_app_one/bridge/sessions/mini_app_bridge_one/scripts/runs/read",
    payload: { runId: "mini_app_run_one" },
  });
  assert.equal(read.statusCode, 200, read.body);
  assert.deepEqual(read.json().data.output, { summary: "ok" });
  assert.deepEqual(calls.find((call) => call.method === "readScriptRun")?.args.slice(3), [createdActorRef, { runId: "mini_app_run_one" }]);

  const cancelled = await app.inject({
    method: "POST",
    url: "/api/controlled-instances/instance_one/mini-apps/mini_app_one/bridge/sessions/mini_app_bridge_one/scripts/runs/cancel",
    payload: { runId: "mini_app_run_one" },
  });
  assert.equal(cancelled.statusCode, 200, cancelled.body);
  assert.equal(cancelled.json().data.status, "cancelled");
  assert.deepEqual(calls.find((call) => call.method === "cancelScriptRun")?.args.slice(3), [createdActorRef, { runId: "mini_app_run_one" }]);

  const closed = await app.inject({
    method: "DELETE",
    url: "/api/controlled-instances/instance_one/mini-apps/mini_app_one/bridge/sessions/mini_app_bridge_one",
  });
  assert.equal(closed.statusCode, 200, closed.body);
  assert.deepEqual(closed.json().data, { closed: true });
});

test("Bridge routes require interactive access for local and cloud-relayed callers", () => {
  assert.deepEqual(routeAuthorization("POST", "/api/controlled-instances/instance_one/mini-apps/mini_app_one/bridge/sessions"), {
    action: "interactive-access",
    resource: { type: "instance" },
  });
  assert.deepEqual(routeAuthorization("POST", "/api/controlled-instances/instance_one/mini-apps/mini_app_one/bridge/sessions/session_one/files/read"), {
    action: "interactive-access",
    resource: { type: "instance" },
  });
  assert.deepEqual(routeAuthorization("DELETE", "/api/controlled-instances/instance_one/mini-apps/mini_app_one/bridge/sessions/session_one"), {
    action: "interactive-access",
    resource: { type: "instance" },
  });
});

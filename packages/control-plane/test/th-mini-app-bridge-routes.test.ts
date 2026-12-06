import assert from "node:assert/strict";
import { once } from "node:events";
import test from "node:test";
import Fastify from "fastify";
import websocket from "@fastify/websocket";
import type { WebSocket as WebSocketClient } from "ws";
import { registerThMiniAppRoutes } from "../src/control-plane/http/th-mini-app-routes.ts";
import { routeAuthorization } from "../src/control-plane/http/cloud-relay-authorization.ts";
import { setControlPlaneRequestActor } from "../src/control-plane/http/request-actor.ts";
import type { ControlPlaneActor } from "../src/control-plane/auth/authorization.ts";

const digest = (digit: string) => `sha256:${digit.repeat(64)}`;
const timestamp = "2026-11-26T00:00:00.000Z";
const catalog = {
  available: true,
  methods: [{
    id: "workspace.read",
    inputSchema: { type: "object", properties: { path: { type: "string" } }, required: ["path"] },
    outputSchema: { type: "object", properties: { path: { type: "string" }, content: { type: "string" } }, required: ["path", "content"] },
    effect: "read",
    capabilities: ["workspace.read"],
    idempotent: true,
    timeoutMs: 30_000,
    maxOutputBytes: 1_048_576,
  }],
  capabilities: [
    { capability: "storage", available: true },
    { capability: "workspace.read", available: true },
    { capability: "workspace.write", available: true },
    { capability: "http.fetch", available: false },
    { capability: "ai", available: false },
  ],
};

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

test("Control Plane Bridge routes bind actors server-side and reauthorize every backend operation", async (t) => {
  let currentActor = actor("user_one");
  let createdActorRef: string | undefined;
  let staleRevision = false;
  const calls: Array<{ method: string; args: unknown[] }> = [];
  const session = {
    id: "th_mini_app_bridge_one",
    instanceId: "instance_one",
    appId: "th_mini_app_one",
    viewId: "view_one",
    revision: 3,
    frontendDigest: digest("a"),
    storyId: "story_one",
    bridge: { invoke: true, cancel: true, catalog: true },
    backend: catalog,
    expiresAt: timestamp,
  };
  const requireActor = (actorRef: string) => {
    if (actorRef !== createdActorRef) throw Object.assign(new Error("Wrong actor."), { statusCode: 403, code: "TH_MINI_APP_BRIDGE_SESSION_FORBIDDEN" });
    if (staleRevision) throw Object.assign(new Error("Stale revision."), { statusCode: 409, code: "TH_MINI_APP_BRIDGE_REVISION_MISMATCH" });
  };
  const service = {
    async requireControlledInstance(instanceId: string) {
      return { id: instanceId, nodeId: "node_one" };
    },
    async createThMiniAppBridgeSession(instanceId: string, appId: string, actorRef: string, input: unknown) {
      calls.push({ method: "create", args: [instanceId, appId, actorRef, input] });
      createdActorRef = actorRef;
      return session;
    },
    async invokeThMiniAppBridge(instanceId: string, appId: string, sessionId: string, actorRef: string, input: unknown) {
      calls.push({ method: "invoke", args: [instanceId, appId, sessionId, actorRef, input] });
      requireActor(actorRef);
      const command = input as { requestId: string; method: string; input: { path: string } };
      return { ok: true, requestId: command.requestId, method: command.method, result: { path: command.input.path, content: "hello" }, replayed: false };
    },
    async cancelThMiniAppBridge(instanceId: string, appId: string, sessionId: string, actorRef: string, input: unknown) {
      calls.push({ method: "cancel", args: [instanceId, appId, sessionId, actorRef, input] });
      requireActor(actorRef);
      return { cancelled: true };
    },
    async catalogThMiniAppBridge(instanceId: string, appId: string, sessionId: string, actorRef: string) {
      calls.push({ method: "catalog", args: [instanceId, appId, sessionId, actorRef] });
      requireActor(actorRef);
      return catalog;
    },
    async closeThMiniAppBridgeSession(instanceId: string, appId: string, sessionId: string, actorRef: string) {
      calls.push({ method: "close", args: [instanceId, appId, sessionId, actorRef] });
      return { closed: true };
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
  registerThMiniAppRoutes(app, service as never);
  t.after(() => app.close());

  const created = await app.inject({
    method: "POST",
    url: "/api/controlled-instances/instance_one/th-mini-apps/th_mini_app_one/bridge/sessions",
    payload: { viewId: "view_one", expectedRevision: 3, frontendDigest: digest("a") },
  });
  assert.equal(created.statusCode, 201, created.body);
  assert.equal(created.json().data.id, session.id);
  assert.deepEqual(created.json().data.bridge, { invoke: true, cancel: true, catalog: true });
  assert.deepEqual(created.json().data.backend, catalog);
  assert.match(createdActorRef || "", /^actor_[a-f0-9]{48}$/);
  assert.equal((calls[0]?.args[3] as { viewId?: string }).viewId, "view_one");
  assert.equal(JSON.stringify(created.json()).includes("actorRef"), false);

  const invoked = await app.inject({
    method: "POST",
    url: "/api/controlled-instances/instance_one/th-mini-apps/th_mini_app_one/bridge/sessions/th_mini_app_bridge_one/backend/invoke",
    payload: { requestId: "req_one", method: "workspace.read", input: { path: "/workspace/README.md" } },
  });
  assert.equal(invoked.statusCode, 200, invoked.body);
  assert.equal(invoked.json().data.ok, true);
  assert.deepEqual(invoked.json().data.result, { path: "/workspace/README.md", content: "hello" });
  assert.equal(JSON.stringify(invoked.json()).includes(digest("a")), false);

  const override = await app.inject({
    method: "POST",
    url: "/api/controlled-instances/instance_one/th-mini-apps/th_mini_app_one/bridge/sessions/th_mini_app_bridge_one/backend/invoke",
    payload: { requestId: "req_override", method: "workspace.read", input: { path: "/workspace/README.md" }, binding: { appId: "other_app" }, instanceId: "other_instance" },
  });
  assert.equal(override.statusCode, 200, override.body);
  assert.equal(override.json().data.ok, true);
  assert.equal(JSON.stringify(override.json()).includes("other_app"), false);

  currentActor = actor("user_two");
  const otherActor = await app.inject({
    method: "POST",
    url: "/api/controlled-instances/instance_one/th-mini-apps/th_mini_app_one/bridge/sessions/th_mini_app_bridge_one/backend/invoke",
    payload: { requestId: "req_other", method: "workspace.read", input: { path: "/workspace/README.md" } },
  });
  assert.equal(otherActor.statusCode, 403, otherActor.body);
  assert.equal(otherActor.json().error.code, "TH_MINI_APP_BRIDGE_SESSION_FORBIDDEN");

  currentActor = actor("user_one", []);
  const revoked = await app.inject({
    method: "POST",
    url: "/api/controlled-instances/instance_one/th-mini-apps/th_mini_app_one/bridge/sessions/th_mini_app_bridge_one/backend/invoke",
    payload: { requestId: "req_revoked", method: "workspace.read", input: { path: "/workspace/README.md" } },
  });
  assert.equal(revoked.statusCode, 403, revoked.body);
  assert.equal(revoked.json().error.code, "CONTROL_PLANE_FORBIDDEN");

  currentActor = actor("user_one");
  staleRevision = true;
  const stale = await app.inject({
    method: "POST",
    url: "/api/controlled-instances/instance_one/th-mini-apps/th_mini_app_one/bridge/sessions/th_mini_app_bridge_one/backend/catalog",
  });
  assert.equal(stale.statusCode, 409, stale.body);
  assert.equal(stale.json().error.code, "TH_MINI_APP_BRIDGE_REVISION_MISMATCH");
  staleRevision = false;

  const catalogResponse = await app.inject({
    method: "POST",
    url: "/api/controlled-instances/instance_one/th-mini-apps/th_mini_app_one/bridge/sessions/th_mini_app_bridge_one/backend/catalog",
  });
  assert.equal(catalogResponse.statusCode, 200, catalogResponse.body);
  assert.deepEqual(catalogResponse.json().data, catalog);

  const cancelled = await app.inject({
    method: "POST",
    url: "/api/controlled-instances/instance_one/th-mini-apps/th_mini_app_one/bridge/sessions/th_mini_app_bridge_one/backend/cancel",
    payload: { requestId: "req_one" },
  });
  assert.equal(cancelled.statusCode, 200, cancelled.body);
  assert.deepEqual(cancelled.json().data, { cancelled: true });
  assert.deepEqual(calls.find((call) => call.method === "cancel")?.args.slice(3), [createdActorRef, { requestId: "req_one" }]);

  const closed = await app.inject({
    method: "DELETE",
    url: "/api/controlled-instances/instance_one/th-mini-apps/th_mini_app_one/bridge/sessions/th_mini_app_bridge_one",
  });
  assert.equal(closed.statusCode, 200, closed.body);
  assert.deepEqual(closed.json().data, { closed: true });
});

test("Bridge routes require interactive access for local and cloud-relayed callers", () => {
  for (const [method, url] of [
    ["POST", "/api/controlled-instances/instance_one/th-mini-apps/th_mini_app_one/bridge/sessions"],
    ["POST", "/api/controlled-instances/instance_one/th-mini-apps/th_mini_app_one/bridge/sessions/session_one/backend/invoke"],
    ["POST", "/api/controlled-instances/instance_one/th-mini-apps/th_mini_app_one/bridge/sessions/session_one/backend/cancel"],
    ["POST", "/api/controlled-instances/instance_one/th-mini-apps/th_mini_app_one/bridge/sessions/session_one/backend/catalog"],
    ["DELETE", "/api/controlled-instances/instance_one/th-mini-apps/th_mini_app_one/bridge/sessions/session_one"],
  ]) {
    assert.deepEqual(routeAuthorization(method, url), {
      action: "interactive-access",
      resource: { type: "instance" },
    });
  }
});

test("TH Mini App debug routes require interactive access for local and cloud-relayed callers", () => {
  for (const [method, url] of [
    ["GET", "/api/controlled-instances/instance_one/th-mini-apps/debug/requests"],
    ["POST", "/api/controlled-instances/instance_one/th-mini-apps/th_mini_app_one/debug/requests"],
    ["POST", "/api/controlled-instances/instance_one/th-mini-apps/th_mini_app_one/debug/requests/request_one/claim"],
    ["POST", "/api/controlled-instances/instance_one/th-mini-apps/th_mini_app_one/debug/requests/request_one/activate"],
    ["DELETE", "/api/controlled-instances/instance_one/th-mini-apps/th_mini_app_one/debug/sessions/debug_one"],
  ]) {
    assert.deepEqual(routeAuthorization(method, url), {
      action: "interactive-access",
      resource: { type: "instance" },
    });
  }
});

test("TH Mini App debug WebSocket routes forward opaque target tokens and close fail-closed", async (t) => {
  const app = Fastify({ logger: false });
  await app.register(websocket);
  const routes: string[] = [];
  let proxyFailure: Error | undefined;
  const service = {
    async proxyNodeAgentWebSocket(_instanceId: string, _socket: unknown, route: string) {
      routes.push(route);
      if (proxyFailure) throw proxyFailure;
    },
  };
  registerThMiniAppRoutes(app, service as never);
  await app.ready();
  t.after(async () => {
    for (const socket of (app as unknown as { websocketServer: { clients: Set<WebSocketClient> } }).websocketServer.clients) {
      socket.terminate();
    }
    await app.close();
  });
  const injectWS = (app as unknown as {
    injectWS: (url: string) => Promise<WebSocketClient>;
  }).injectWS.bind(app);

  const host = await injectWS("/api/controlled-instances/instance_one/th-mini-apps/th_mini_app_one/debug/host/target_one?token=host_token");
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(routes.at(-1), "/instances/instance_one/th-mini-apps/th_mini_app_one/debug/host/target_one?token=host_token");
  host.terminate();

  const cdp = await injectWS("/api/controlled-instances/instance_one/th-mini-apps/th_mini_app_one/debug/cdp/target_one?token=cdp_token");
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(routes.at(-1), "/instances/instance_one/th-mini-apps/th_mini_app_one/debug/cdp/target_one?token=cdp_token");
  cdp.terminate();

  const missingToken = await injectWS("/api/controlled-instances/instance_one/th-mini-apps/th_mini_app_one/debug/cdp/target_one");
  const [missingCode, missingReason] = await once(missingToken, "close");
  assert.equal(missingCode, 1008);
  assert.match(String(missingReason), /CDP target is unavailable/);

  proxyFailure = Object.assign(new Error("Instance is unreachable."), {
    statusCode: 409,
    code: "INSTANCE_UNREACHABLE",
  });
  const failed = await injectWS("/api/controlled-instances/instance_one/th-mini-apps/th_mini_app_one/debug/cdp/target_one?token=cdp_token");
  const [failedCode, failedReason] = await once(failed, "close");
  assert.equal(failedCode, 1008);
  assert.match(String(failedReason), /CDP target is unavailable/);
});

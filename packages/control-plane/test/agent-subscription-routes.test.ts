import assert from "node:assert/strict";
import test from "node:test";
import Fastify from "fastify";
import { registerAgentSubscriptionRoutes } from "../src/control-plane/http/agent-subscription-routes.ts";
import { setControlPlaneRequestActor } from "../src/control-plane/http/request-actor.ts";
import { assertCan } from "../src/control-plane/auth/authorization.ts";
import { cloudEventAllowed, routeAuthorization } from "../src/control-plane/http/cloud-relay-authorization.ts";
import { ControlPlaneEventBus } from "../src/control-plane/events/bus.ts";

function actor(permissionIds: string[], extra: Record<string, unknown> = {}) {
  return {
    type: "user",
    userId: "usr_agent_subscription",
    identityId: "identity_agent_subscription",
    roleIds: ["role_custom"],
    permissionIds,
    nodeScope: { kind: "all" },
    authorizationRevision: 1,
    requiresPasswordChange: false,
    ...extra,
  } as any;
}

function streamResponse(payload: unknown, status = 200) {
  return {
    status,
    headers: { "content-type": "application/json; charset=utf-8" },
    body: new Response(JSON.stringify(payload)).body,
  };
}

async function fixture(handler: (path: string, method: string, body?: string) => Promise<{ status: number; headers: Record<string, string>; body: ReadableStream<Uint8Array> | null }>) {
  const proxyCalls: Array<{ id: string; path: string; method: string; body?: string }> = [];
  const audits: any[] = [];
  const service = {
    async requireControlledInstance(id: string) {
      if (id === "inst_a") return { id, nodeId: "node_a", capabilities: {} };
      if (id === "inst_b") return { id, nodeId: "node_b", capabilities: {} };
      throw Object.assign(new Error("not found"), { statusCode: 404 });
    },
    async listControlledInstances() {
      return [{ id: "inst_a", nodeId: "node_a" }, { id: "inst_b", nodeId: "node_b" }];
    },
    async proxyInstanceHttp(id: string, path: string, init: { method?: string; body?: string } = {}) {
      proxyCalls.push({ id, path, method: init.method || "GET", ...(init.body === undefined ? {} : { body: init.body }) });
      return handler(path, init.method || "GET", init.body);
    },
  } as any;
  const auth = {
    users: {
      store: {
        audit: {
          async put(record: unknown) { audits.push(record); },
        },
      },
    },
  } as any;
  const app = Fastify({ logger: false });
  const actors = new Map<string, any>();
  app.addHook("preHandler", async (request) => {
    const selected = actors.get(String(request.headers["x-test-actor"] || ""));
    if (selected) setControlPlaneRequestActor(request, selected);
    const authorization = routeAuthorization(request.method, request.url);
    if (authorization) assertCan(selected, authorization.action, authorization.resource);
  });
  registerAgentSubscriptionRoutes({ app, service, auth });
  return { app, actors, proxyCalls, audits };
}

test("agent subscription routes map to instance read/manage and AI Session usage permissions", () => {
  const base = "/api/controlled-instances/inst_a/agent-subscriptions/codex";
  assert.deepEqual(routeAuthorization("GET", base), { action: "read", resource: { type: "instance" } });
  assert.deepEqual(routeAuthorization("GET", `${base}/models`), { action: "read", resource: { type: "ai-session" } });
  assert.deepEqual(routeAuthorization("GET", `${base}/models/diff`), { action: "read", resource: { type: "ai-session" } });
  assert.deepEqual(routeAuthorization("GET", `${base}/usage`), { action: "read", resource: { type: "ai-session" } });
  assert.deepEqual(routeAuthorization("POST", `${base}/login`), { action: "update", resource: { type: "instance" } });
  assert.deepEqual(routeAuthorization("POST", `${base}/login/cancel`), { action: "update", resource: { type: "instance" } });
  assert.deepEqual(routeAuthorization("POST", `${base}/logout`), { action: "update", resource: { type: "instance" } });
  assert.deepEqual(routeAuthorization("GET", "/instances/inst_a/api/agent-subscriptions/codex/models"), {
    action: "read", resource: { type: "ai-session", instanceId: "inst_a" },
  });
  assert.deepEqual(routeAuthorization("GET", "/instances/inst_a/api/agent-subscriptions/codex"), {
    action: "update", resource: { type: "instance", instanceId: "inst_a" },
  });
  const cloudActor = { permissionIds: ["ai-sessions:read"] } as any;
  assert.equal(cloudEventAllowed(cloudActor, { type: "agent-subscription.updated", topic: "agent.subscriptions" }), true);
  assert.equal(cloudEventAllowed({ permissionIds: ["instances:read"] } as any, { type: "agent-subscription.updated", topic: "agent.subscriptions" }), true);
  assert.equal(cloudEventAllowed({ permissionIds: [] } as any, { type: "agent-subscription.updated", topic: "agent.subscriptions" }), false);
});

test("agent subscription proxy enforces read/manage permissions, strips account details, and never logs device codes", async (t) => {
  const snapshot = {
    data: {
      streamId: "ags_inst_a_codex_stream",
      revision: 2,
      state: "authenticated",
      loginPending: false,
      reloadRequired: false,
      account: { email: "person@example.com", planType: "plus" },
      modelsRevision: 1,
      usageRevision: 1,
      updatedAt: "2026-12-22T00:00:00.000Z",
    },
  };
  const deviceCode = {
    data: { interaction: { kind: "device-code", verificationUrl: "https://chatgpt.com/device", userCode: "ABCD-EFGH" } },
  };
  const f = await fixture(async (path, method) => {
    if (method === "GET" && path.endsWith("/models")) {
      return streamResponse({ data: { streamId: "ags_inst_a_codex_stream", modelsRevision: 1, models: [{ modelName: "GPT-5", modelUpstreamName: "gpt-5", visible: true }], updatedAt: "2026-12-22T00:00:00.000Z" } });
    }
    if (method === "GET" && path.endsWith("/usage")) {
      return streamResponse({ data: { streamId: "ags_inst_a_codex_stream", usageRevision: 1, windows: [], updatedAt: "2026-12-22T00:00:00.000Z" } });
    }
    if (method === "POST" && path.endsWith("/login")) return streamResponse(deviceCode);
    if (method === "POST" && path.endsWith("/login/cancel")) return streamResponse({ data: { canceled: true } });
    if (method === "POST" && path.endsWith("/logout")) return streamResponse({ data: { snapshot: snapshot.data } });
    return streamResponse(snapshot);
  });
  t.after(() => f.app.close());

  const viewer = actor(["instances:read", "ai-sessions:read"]);
  const manager = actor(["instances:read", "instances:manage", "ai-sessions:read"]);
  const cloudManager = {
    type: "cloud-account",
    accountId: "acct_manual",
    ownerAccountId: "acct_owner",
    deviceSessionId: "dev_manual",
    bindingId: "bnd_manual",
    bindingRevision: 1,
    accessMode: "shared",
    accessRoleId: "role_custom",
    roleIds: ["role_custom"],
    permissionIds: ["instances:read", "instances:manage", "ai-sessions:read"],
    shareGrantId: "shr_manual",
    shareRevision: 1,
    nodeScope: { kind: "all" },
    authorizationRevision: 1,
  };
  const scopedAway = actor(["instances:read", "ai-sessions:read"], {
    userId: "usr_scoped",
    instanceScope: { kind: "selected", instanceIds: ["inst_b"] },
  });
  f.actors.set("viewer", viewer);
  f.actors.set("manager", manager);
  f.actors.set("cloud", cloudManager);
  f.actors.set("scoped", scopedAway);

  const hidden = await f.app.inject({
    method: "GET",
    url: "/api/controlled-instances/inst_a/agent-subscriptions/codex",
    headers: { "x-test-actor": "scoped" },
  });
  assert.equal(hidden.statusCode, 404);

  const stripped = await f.app.inject({
    method: "GET",
    url: "/api/controlled-instances/inst_a/agent-subscriptions/codex",
    headers: { "x-test-actor": "viewer" },
  });
  assert.equal(stripped.statusCode, 200, stripped.body);
  assert.equal(stripped.json().data.account, undefined);
  assert.equal(stripped.body.includes("person@example.com"), false);
  assert.match(stripped.headers["cache-control"], /no-store/);

  const detailed = await f.app.inject({
    method: "GET",
    url: "/api/controlled-instances/inst_a/agent-subscriptions/codex",
    headers: { "x-test-actor": "manager" },
  });
  assert.equal(detailed.statusCode, 200);
  assert.deepEqual(detailed.json().data.account, { email: "person@example.com", planType: "plus" });

  const models = await f.app.inject({
    method: "GET",
    url: "/api/controlled-instances/inst_a/agent-subscriptions/codex/models?streamId=ags_inst_a_codex_stream&modelsRevision=1&cursor=next",
    headers: { "x-test-actor": "viewer" },
  });
  assert.equal(models.statusCode, 200, models.body);
  assert.equal(f.proxyCalls.at(-1)?.path, "/api/agent-subscriptions/codex/models?streamId=ags_inst_a_codex_stream&modelsRevision=1&cursor=next");

  const deniedLogin = await f.app.inject({
    method: "POST",
    url: "/api/controlled-instances/inst_a/agent-subscriptions/codex/login",
    headers: { "x-test-actor": "viewer" },
    payload: {},
  });
  assert.equal(deniedLogin.statusCode, 403);
  assert.equal(f.audits.length, 0);

  const login = await f.app.inject({
    method: "POST",
    url: "/api/controlled-instances/inst_a/agent-subscriptions/codex/login",
    headers: { "x-test-actor": "manager" },
    payload: { interaction: "device-code" },
  });
  assert.equal(login.statusCode, 200, login.body);
  assert.equal(login.json().data.interaction.userCode, "ABCD-EFGH");
  assert.match(login.headers["cache-control"], /no-store/);
  assert.equal(f.audits.length, 1);
  assert.equal(f.audits[0].action, "agent-subscription.login-start");
  assert.equal(f.audits[0].actorUserId, "usr_agent_subscription");
  assert.equal(f.audits[0].targetType, "instance");
  assert.equal(f.audits[0].targetId, "inst_a");
  assert.equal(f.audits[0].details.agent, "codex");
  assert.equal(f.audits[0].details.result, "accepted");
  assert.equal(JSON.stringify(f.audits[0]).includes("ABCD-EFGH"), false);
  assert.equal(JSON.stringify(f.audits[0]).includes("chatgpt.com/device"), false);

  const cloudLogout = await f.app.inject({
    method: "POST",
    url: "/api/controlled-instances/inst_a/agent-subscriptions/codex/logout",
    headers: { "x-test-actor": "cloud" },
    payload: {},
  });
  assert.equal(cloudLogout.statusCode, 200, cloudLogout.body);
  assert.equal(f.audits[1].action, "agent-subscription.logout");
  assert.equal(f.audits[1].details.actorType, "cloud-account");
  assert.equal(f.audits[1].details.accountId, "acct_manual");
  assert.equal(f.audits[1].details.deviceSessionId, "dev_manual");

  const cancel = await f.app.inject({
    method: "POST",
    url: "/api/controlled-instances/inst_a/agent-subscriptions/codex/login/cancel",
    headers: { "x-test-actor": "manager" },
    payload: {},
  });
  assert.equal(cancel.statusCode, 200, cancel.body);
  assert.equal(f.audits[2].action, "agent-subscription.login-cancel");
  assert.equal(f.proxyCalls.some((call) => call.path === "/api/agent-subscriptions/codex/logout" && call.method === "POST"), true);
});

test("agent subscription events require instance or AI Session read permission and close on authorization revision change", () => {
  const bus = new ControlPlaneEventBus();
  const makeSocket = () => {
    const listeners = new Map<string, (value?: unknown) => void>();
    const frames: any[] = [];
    return {
      OPEN: 1,
      readyState: 1,
      bufferedAmount: 0,
      frames,
      closes: [] as Array<{ code?: number; reason?: string }>,
      send(value: string) { frames.push(JSON.parse(value)); },
      close(code?: number, reason?: string) { this.closes.push({ code, reason }); this.readyState = 3; },
      on(type: string, listener: (value?: unknown) => void) { listeners.set(type, listener); },
      emit(type: string, value: unknown) { listeners.get(type)?.(value); },
    };
  };
  const instanceReader = makeSocket();
  const sessionReader = makeSocket();
  const noRead = makeSocket();
  for (const [socket, permissionIds] of [
    [instanceReader, ["instances:read"]],
    [sessionReader, ["ai-sessions:read"]],
    [noRead, ["instances:manage"]],
  ] as const) {
    bus.connect(socket as any, {
      instanceIds: ["inst_a"],
      authorization: {
        userId: "usr_event_viewer",
        authorizationRevision: 1,
        permissionIds: [...permissionIds],
        allowedInstanceIds: new Set(["inst_a"]),
      },
    });
    socket.emit("message", JSON.stringify({ v: 1, type: "subscribe", topics: ["agent.subscriptions"] }));
  }
  bus.publish("agent-subscription.updated", { streamId: "ags_inst_a_codex_stream", revision: 1, state: "not-authenticated", loginPending: false, reloadRequired: false, updatedAt: "2026-12-22T00:00:00.000Z" }, {
    topic: "agent.subscriptions",
    scope: { instanceId: "inst_a", agent: "codex" },
  });
  assert.equal(instanceReader.frames.length, 1);
  assert.equal(sessionReader.frames.length, 1);
  assert.equal(noRead.frames.length, 0);

  bus.invalidateUserAuthorization("usr_event_viewer", 2);
  assert.equal(instanceReader.closes.length, 1);
  assert.equal(instanceReader.closes[0]?.code, 4001);
  assert.equal(sessionReader.closes.length, 1);
});

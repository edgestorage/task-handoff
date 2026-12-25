import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import { join } from "node:path";
import os from "node:os";
import Fastify from "fastify";
import { registerNotificationCenter } from "../src/control-plane/http/notification-center.ts";
import { setControlPlaneRequestActor } from "../src/control-plane/http/request-actor.ts";
import { NotificationReadChangedEvent } from "@task-handoff/protocol/notification-center";
import { createControlPlaneDatabase } from "../src/control-plane/persistence/database/index.ts";
import { controlPlaneStorePaths } from "../src/control-plane/persistence/paths.ts";
import { nodeAgentCapabilitiesFromPublicNode, supportsNodeNotifications, type Node } from "@task-handoff/protocol/control-plane";
import { NotificationChangedEvent, NotificationPolicyChangedEvent } from "@task-handoff/protocol/node-notifications";
import { ControlPlaneEventBus, type EventAuthorizationBinding } from "../src/control-plane/events/bus.ts";
import { routeAuthorization, cloudEventPermission } from "../src/control-plane/http/cloud-relay-authorization.ts";
import { ControlPlaneNodeAgentGateway } from "../src/control-plane/nodes/gateway.ts";
import { NodeTunnelEventRouter } from "../src/control-plane/nodes/tunnel-event-router.ts";
import { publicNodeAgentCapabilities } from "../src/control-plane/public-records.ts";

test("notification reads deduplicate concurrent writes and isolate users, nodes and instances across restart", async (context) => {
  const root = fs.mkdtempSync(join(os.tmpdir(), "notification-reads-"));
  const paths = controlPlaneStorePaths(root);
  let database = await createControlPlaneDatabase(paths);
  context.after(async () => { await database.close(); fs.rmSync(root, { recursive: true, force: true }); });
  const scope = { userId: "user", nodeId: "node", instanceId: "inst" };
  const insert = () => database.notificationReads.insert(scope, "ntf1");
  assert.deepEqual((await Promise.all([insert(), insert()])).sort(), [false, true]);
  await database.notificationReads.insert(scope, "ntf2");
  await database.close();
  database = await createControlPlaneDatabase(paths);
  assert.deepEqual(await database.notificationReads.snapshot(scope, ["ntf1", "ntf3"]), { readRevision: 2, readIds: new Set(["ntf1"]) });
  assert.equal((await database.notificationReads.snapshot(scope, [])).readRevision, 2);
  for (const key of Object.keys(scope)) {
    assert.deepEqual(await database.notificationReads.snapshot({ ...scope, [key]: "other" }, ["ntf1"]), { readRevision: 0, readIds: new Set() });
  }
});

test("HTTP recovery and personal read events never expose another user's notification state", async (context) => {
  const root = fs.mkdtempSync(join(os.tmpdir(), "notification-center-"));
  const database = await createControlPlaneDatabase(controlPlaneStorePaths(root));
  const app = Fastify();
  const events = new ControlPlaneEventBus();
  context.after(async () => { await app.close(); await database.close(); fs.rmSync(root, { recursive: true, force: true }); });
  const received: unknown[] = [];
  events.on((event) => received.push(event.payload), { principalUserId: "one" });
  events.on(() => received.push("wrong audience"), { audienceUserId: "one", principalUserId: "cloud-account:other" });
  events.connect({ OPEN: 1, readyState: 1, send: () => received.push("wrong owner"), on() {} }, {
    authorization: { userId: "cloud-account:other", ownerUserId: "one", authorizationRevision: 1, permissionIds: ["ai-sessions:read"] },
  });
  app.addHook("onRequest", async (request) => {
    setControlPlaneRequestActor(request, { type: "user", userId: String(request.headers.user), identityId: "identity", roleIds: [],
      authorizationRevision: 1, requiresPasswordChange: false, nodeScope: { kind: "all" },
      instanceScope: { kind: "selected", instanceIds: ["inst"] }, permissionIds: ["ai-sessions:read"] });
  });
  const instance = (id: string) => ({ id, nodeId: "node" }) as never;
  const items = [1, 2].map((revision) => ({ id: `ntf${revision}`, sessionId: "ses", instanceId: "inst", revision,
    createdAt: "2026-12-24T00:00:00.000Z", level: "info" as const, title: "Done", message: "Complete" }));
  registerNotificationCenter(app, {
    notificationReads: database.notificationReads,
    notificationDevice: async (input, action) => {
      assert.equal(input.principal, "one");
      assert.equal(input.authorityId, "actual-mobile-session");
      assert.equal("instanceIds" in input, false);
      assert.equal("token" in action, false);
      return { status: "recorded" as const };
    },
    requireControlledInstance: async (id) => instance(id), listControlledInstances: async () => [instance("inst"), instance("hidden")],
    notificationPage: async (_node, id, query) => {
      assert.equal(id, "inst");
      const matches = query.after !== undefined ? items.filter((item) => item.revision > query.after!)
        : items.filter((item) => !query.before || item.revision < query.before).reverse();
      return { revision: items.length, items: matches.slice(0, query.limit), hasMore: matches.length > query.limit };
    },
  }, events, async () => ({ id: "actual-mobile-session", userId: "one", expiresAt: new Date(Date.now() + 60_000).toISOString() }));
  const path = "/api/ai-sessions/notifications";
  const device = { action: "foreground", grantRevision: 1, sequence: 1, installationId: "a".repeat(43), signature: "a".repeat(86), token: "no" };
  const register = (scope: string) => app.inject({ method: "POST", url: `${path}/device`, headers: { user: "one" },
    payload: { scope, device, principal: "two", authorityId: "spoof", instanceIds: ["hidden"] } });
  assert.equal((await register("control-plane")).statusCode, 200);
  assert.equal((await register("other")).statusCode, 404);
  const read = (notificationId = "ntf2") => app.inject({ method: "POST", url: `${path}/read`, headers: { user: "one" },
    payload: { notificationId, revision: 2, instanceId: "inst", userId: "two" } });
  assert.equal((await read("ntf1")).statusCode, 404);
  assert.equal((await read()).statusCode, 200);
  assert.equal((await read()).statusCode, 200);
  assert.deepEqual(received, [{ notificationId: "ntf2", readRevision: 1 }]);
  assert.throws(() => events.publish(NotificationReadChangedEvent, {}), /principal/);
  for (const user of ["one", "two"]) {
    const page = (await app.inject({ url: path, headers: { user } })).json().data;
    assert.equal(page.shards.length, 1);
    assert.equal(page.shards[0].items[0].read, user === "one");
    assert.equal(page.shards[0].readRevision, user === "one" ? 1 : 0);
  }
  const delta = (await app.inject({ url: `${path}?instanceId=inst&after=1`, headers: { user: "one" } })).json().data;
  assert.deepEqual(delta.shards[0].items.map((item) => item.id), ["ntf2"]);
  assert.equal((await app.inject({ url: `${path}?instanceId=hidden`, headers: { user: "one" } })).statusCode, 404);
  for (let revision = 3; revision <= 104; revision++) items.push({ ...items[0], id: `ntf${revision}`, revision });
  const readAll = (instanceId = "inst", notificationId = "ntf103") => app.inject({ method: "POST", url: `${path}/read-all`,
    headers: { user: "one" }, payload: { instanceId, notificationId, revision: 103, userId: "two" } });
  assert.equal(routeAuthorization("POST", `${path}/read-all`)?.action, "read");
  assert.equal((await readAll("hidden")).statusCode, 404);
  assert.equal((await readAll("inst", "ntf104")).statusCode, 404);
  assert.equal((await readAll()).json().data.readRevision, 103);
  assert.equal((await readAll()).json().data.readRevision, 103);
  assert.equal(received.length, 2);
  const scope = { userId: "one", nodeId: "node", instanceId: "inst" };
  const ids = items.map((item) => item.id);
  assert.deepEqual((await database.notificationReads.snapshot(scope, ids)).readIds, new Set(ids.slice(0, 103)));
  assert.equal((await database.notificationReads.snapshot({ ...scope, userId: "two" }, ids)).readRevision, 0);
});

test("v0.0.80 without notification capability never receives policy requests", () => {
  const gateway = new ControlPlaneNodeAgentGateway({ requestSchema: () => assert.fail("unexpected request") } as never);
  const legacy = { id: "node", capabilities: { agent: { capabilities: {} } } } as Node;
  assert.throws(() => gateway.getNotificationPolicy(legacy), { code: "NODE_NOTIFICATIONS_UNSUPPORTED" });
  const agent = publicNodeAgentCapabilities({ capabilities: { notifications: true, futureSetting: true } });
  assert.equal(supportsNodeNotifications(nodeAgentCapabilitiesFromPublicNode({ agent })), true);
  for (const method of ["GET", "PATCH"]) {
    assert.equal(routeAuthorization(method, "/api/nodes/node/settings/notifications")?.action, "manage-node-auth");
  }
  assert.equal(cloudEventPermission({ type: NotificationPolicyChangedEvent }), "secrets:manage");
  assert.equal(cloudEventPermission({ type: NotificationChangedEvent }), "ai-sessions:read");
});

test("only authorized subscribers receive scoped, content-free notification revisions", async () => {
  const events = new ControlPlaneEventBus();
  const subscribe = (permissions: EventAuthorizationBinding["permissionIds"], instanceId: string) => {
    const received: Array<{ type: string; scope: unknown; payload: unknown }> = [];
    events.connect({ OPEN: 1, readyState: 1, send: (value) => received.push(JSON.parse(value)), on() {} }, {
      authorization: { userId: "user", authorizationRevision: 1, permissionIds: permissions,
        allowedNodeIds: new Set(["node"]), allowedInstanceIds: new Set([instanceId]) },
    });
    return received;
  };
  const reader = subscribe(["ai-sessions:read"], "inst");
  const other = subscribe(["ai-sessions:read"], "elsewhere");
  const manager = subscribe(["secrets:manage"], "inst");
  const router = new NodeTunnelEventRouter({ events, validateInstanceScope: () => true });
  const forward = (type: string, instanceId?: string, claimed?: string) => router.handle("node", {
    type: "node-agent.event.forwarded", instanceId: claimed,
    event: { type, scope: { instanceId, nodeId: "fake" }, payload: { revision: 2, message: "private", notificationId: "ntf" } },
  });
  forward(NotificationPolicyChangedEvent);
  forward(NotificationChangedEvent);
  forward(NotificationChangedEvent, "inst", "other");
  forward(NotificationChangedEvent, "inst");
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(other, []);
  assert.deepEqual(reader.map((event) => event.payload), [{ notificationId: "ntf", revision: 2 }]);
  assert.deepEqual(reader[0].scope, { nodeId: "node", instanceId: "inst" });
  assert.deepEqual(manager.map((event) => event.payload), [{ revision: 2 }]);
});

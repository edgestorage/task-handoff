import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import { join } from "node:path";
import os from "node:os";
import { DatabaseSync } from "node:sqlite";
import Fastify from "fastify";
import { registerNotificationCenter } from "../src/control-plane/http/notification-center.ts";
import { setControlPlaneRequestActor } from "../src/control-plane/http/request-actor.ts";
import { NotificationPreferencesChangedEvent, NotificationReadChangedEvent } from "@task-handoff/protocol/notification-center";
import { createControlPlaneDatabase } from "../src/control-plane/persistence/database/index.ts";
import { controlPlaneStorePaths } from "../src/control-plane/persistence/paths.ts";
import { nodeAgentCapabilitiesFromPublicNode, supportsNodeNotifications, supportsSessionCompletionNotifications, type Node } from "@task-handoff/protocol/control-plane";
import { NotificationChangedEvent, NotificationExpiredEvent, NotificationPolicyChangedEvent } from "@task-handoff/protocol/node-notifications";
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
  const read = (revision: number, all = false) => database.notificationReads.resolve(scope, { expiredThrough: 0, mark: { revision, all } });
  assert.deepEqual((await Promise.all([read(2), read(2)])).map(({ changed }) => changed).sort(), [false, true]);
  await Promise.all([read(1), read(5), read(7)]);
  await database.close();
  database = await createControlPlaneDatabase(paths);
  assert.deepEqual(await database.notificationReads.resolve(scope, { expiredThrough: 0 }),
    { through: 2, sparse: new Set([5, 7]), readRevision: 4, changed: false });
  assert.deepEqual(await read(4, true), { through: 5, sparse: new Set([7]), readRevision: 6, changed: true });
  assert.equal((await read(4, true)).changed, false);
  for (const key of Object.keys(scope)) {
    assert.equal((await database.notificationReads.resolve({ ...scope, [key]: "other" }, { expiredThrough: 0 })).readRevision, 0);
  }
  await database.notificationReads.prune(scope, 7);
  assert.deepEqual(await database.notificationReads.resolve(scope, { expiredThrough: 7 }),
    { through: 7, sparse: new Set(), readRevision: 7, changed: false });
  const client = new DatabaseSync(paths.databasePath);
  assert.equal(client.prepare("SELECT COUNT(*) AS total FROM cp_notification_sparse_reads").get()?.total, 0);
  assert.equal(client.prepare("SELECT COUNT(*) AS total FROM cp_notification_read_cursors").get()?.total, 1);
  client.close();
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
  const requests: unknown[] = [];
  let expiredThrough = 0;
  let supersededRevisions: number[] = [];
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
      requests.push(query);
      const skipped = query.view === "center" ? supersededRevisions : [];
      const retained = items.filter((item) => item.revision > expiredThrough && !skipped.includes(item.revision));
      const matches = query.after !== undefined ? retained.filter((item) => item.revision > query.after!)
        : retained.filter((item) => !query.before || item.revision < query.before).reverse();
      return { revision: items.length, expiredThrough, supersededRevisions: skipped, items: matches.slice(0, query.limit), hasMore: matches.length > query.limit };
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
  requests.length = 0;
  assert.equal((await readAll()).json().data.readRevision, 103);
  assert.deepEqual(requests, [{ view: "center", after: 102, limit: 1 }]);
  assert.equal((await readAll()).json().data.readRevision, 103);
  assert.equal(received.length, 2);
  const scope = { userId: "one", nodeId: "node", instanceId: "inst" };
  assert.deepEqual(received[1], { notificationId: "ntf103", readRevision: 103, throughRevision: 103 });
  assert.deepEqual(await database.notificationReads.resolve(scope, { expiredThrough }),
    { through: 103, sparse: new Set(), readRevision: 103, changed: false });
  const client = new DatabaseSync(controlPlaneStorePaths(root).databasePath);
  client.exec(`INSERT INTO cp_notification_reads VALUES ('two','node','inst','ntf1'),('two','node','inst','ntf104')`);
  client.close();
  const shard = async (user: string) => (await app.inject({ url: path, headers: { user } })).json().data.shards[0];
  assert.equal((await shard("one")).items[0].read, false);
  assert.equal((await shard("two")).readRevision, 2);
  assert.equal(await database.notificationReads.hasLegacy({ ...scope, userId: "two" }), false);
  expiredThrough = 102;
  const retained = await shard("two");
  assert.equal(retained.readRevision, 103);
  assert.deepEqual(retained.items.map((item: { read: boolean }) => item.read), [true, false]);
  assert.equal((await read()).statusCode, 404);
  expiredThrough = 104;
  assert.equal((await shard("one")).readRevision, 104);
  assert.deepEqual((await shard("two")).items, []);
  for (const revision of [105, 106]) items.push({ ...items[0], id: `ntf${revision}`, revision });
  const mark = (revision: number) => app.inject({ method: "POST", url: `${path}/read`, headers: { user: "one" },
    payload: { instanceId: "inst", notificationId: `ntf${revision}`, revision } });
  assert.equal((await mark(106)).json().data.readRevision, 105);
  items.push({ ...items[0], id: "ntf107", revision: 107 });
  supersededRevisions = [106];
  for (const user of ["one", "two"]) {
    const visible = await shard(user);
    assert.equal(visible.readRevision, 105);
    assert.deepEqual(visible.items.map((item: { revision: number }) => item.revision), [107, 105]);
    assert.equal("supersededRevisions" in visible, false);
  }
  assert.equal((await mark(106)).statusCode, 404);
  assert.equal((await mark(107)).json().data.readRevision, 106);
  assert.equal((await shard("two")).readRevision, 105);
  assert.equal((await mark(105)).json().data.readRevision, 107);
});

test("v0.0.83 single and bulk reads use the observed notification window while the node is offline", async context => {
  const root = fs.mkdtempSync(join(os.tmpdir(), "offline-notifications-"));
  const database = await createControlPlaneDatabase(controlPlaneStorePaths(root));
  const events = new ControlPlaneEventBus();
  const app = Fastify();
  context.after(async () => { await app.close(); await database.close(); fs.rmSync(root, { recursive: true, force: true }); });
  const scope = { nodeId: "node", instanceId: "inst" };
  const source = { id: scope.instanceId, nodeId: scope.nodeId } as never;
  const received: unknown[] = [];
  events.on(event => {
    if (event.type === NotificationReadChangedEvent) received.push(event.payload);
  }, { principalUserId: "one" });
  app.addHook("onRequest", async request => setControlPlaneRequestActor(request, {
    type: "user", userId: String(request.headers.user), identityId: "identity", roleIds: [], authorizationRevision: 1,
    requiresPasswordChange: false, nodeScope: { kind: "all" }, permissionIds: ["ai-sessions:read"],
    instanceScope: { kind: "selected", instanceIds: request.headers.denied ? [] : [scope.instanceId] },
  }));
  let online = true;
  let requests = 0;
  const items = [1, 2, 3, 4].map(revision => ({ id: `ntf${revision}`, revision, instanceId: scope.instanceId,
    sessionId: "session", level: "info" as const, createdAt: new Date().toISOString(), title: "Done", message: "Body" }));
  registerNotificationCenter(app, {
    notificationReads: database.notificationReads,
    notificationDevice: async () => { throw new Error("unexpected"); },
    requireControlledInstance: async () => source, listControlledInstances: async () => [source],
    async notificationPage(nodeId, instanceId, query) {
      requests++;
      assert.deepEqual({ nodeId, instanceId }, scope);
      if (!online) throw Object.assign(new Error("offline"), { statusCode: 503 });
      const visible = items.filter(item => item.revision !== 2);
      const matches = query.after === undefined ? visible.reverse().filter(item => !query.before || item.revision < query.before)
        : visible.filter(item => item.revision > query.after!);
      return { revision: items.length, supersededRevisions: [2], hasMore: matches.length > query.limit, items: matches.slice(0, query.limit) };
    },
  }, events, async () => undefined);
  const path = "/api/ai-sessions/notifications";
  const page = async (query = "") => (await app.inject({ url: path + query, headers: { user: "one" } })).json().data.shards[0];
  const mark = (action: string, revision: number, headers: Record<string, string> = {}, notificationId = `ntf${revision}`) =>
    app.inject({ method: "POST", url: `${path}/${action}`, headers: { user: "one", ...headers },
      payload: { instanceId: scope.instanceId, revision, notificationId } });
  assert.equal((await page("?limit=1")).items[0].revision, 4);
  assert.equal((await page("?instanceId=inst&before=4")).items[0].revision, 3);
  items.push({ ...items[0], id: "ntf5", revision: 5 });
  assert.equal((await page("?instanceId=inst&after=4")).revision, 5);
  online = false;
  events.publish("node.connection.updated", { connectionPhase: "offline" }, { scope: { nodeId: scope.nodeId } });
  const before = requests;
  const single = await mark("read", 3);
  const bulk = await mark("read-all", 4);
  assert.deepEqual([single.statusCode, bulk.statusCode, requests - before], [200, 200, 0]);
  assert.equal(single.json().data.readRevision, 2);
  assert.equal(bulk.json().data.throughRevision, 4);
  assert.equal((await mark("read-all", 4)).statusCode, 200);
  assert.equal((await mark("read", 5, { denied: "yes" })).statusCode, 404);
  assert.notEqual((await mark("read", 5, { user: "two" })).statusCode, 200);
  assert.notEqual((await mark("read-all", 5, {}, "ntf4")).statusCode, 200);
  assert.notEqual((await mark("read-all", 99)).statusCode, 200);
  assert.deepEqual(received, [single.json().data, bulk.json().data]);
  assert.equal((await database.notificationReads.resolve({ ...scope, userId: "one" }, { expiredThrough: 0 })).through, 4);
  online = true;
  assert.equal((await page()).items[0].read, false);
  events.publish(NotificationExpiredEvent, { expiredThrough: 4 }, { scope });
  online = false;
  assert.notEqual((await mark("read", 4)).statusCode, 200);
  assert.equal((await mark("read", 5)).json().data.readRevision, 5);
  events.publish("instance.deleted", { instanceId: scope.instanceId });
  assert.equal((await mark("read", 5)).statusCode, 503);
});

test("v0.0.83 personal preferences preserve earlier completions and suppress muted revisions across restart", async context => {
  const root = fs.mkdtempSync(join(os.tmpdir(), "personal-notifications-"));
  const paths = controlPlaneStorePaths(root);
  let database = await createControlPlaneDatabase(paths);
  const events = new ControlPlaneEventBus();
  const app = Fastify();
  context.after(async () => { await app.close(); await database.close(); fs.rmSync(root, { recursive: true, force: true }); });
  const received: unknown[] = [];
  events.on(event => received.push(event.payload), { principalUserId: 'one' });
  events.on(() => received.push('wrong principal'), { principalUserId: 'two' });
  assert.throws(() => events.publish(NotificationPreferencesChangedEvent, { revision: 1 }), /principal/);
  app.addHook('onRequest', async request => setControlPlaneRequestActor(request, {
    type: 'user', userId: String(request.headers.user), identityId: 'identity', roleIds: [], authorizationRevision: 1,
    requiresPasswordChange: false, nodeScope: { kind: 'all' }, instanceScope: { kind: 'inherit-node-scope' }, permissionIds: ['ai-sessions:read'],
  }));
  const source = { id: 'inst', nodeId: 'node' } as never;
  const items: import('@task-handoff/protocol/node-notifications').NodeNotificationPage['items'] = [];
  const add = (sessionCompletion: boolean) => {
    const revision = items.length + 1;
    items.push({ id: `ntf${revision}`, sessionCompletion, instanceId: 'inst', sessionId: 'session', revision,
      createdAt: new Date().toISOString(), level: 'info', title: 'Title', message: 'Body' });
  };
  registerNotificationCenter(app, {
    get notificationReads() { return database.notificationReads; },
    notificationDevice: async () => { throw new Error('unexpected'); },
    requireControlledInstance: async () => source, listControlledInstances: async () => [source],
    async notificationPage(_nodeId, _instance, query) {
      const matches = query.after === undefined ? [...items].reverse() : items.slice(query.after);
      return { items: matches.slice(0, query.limit), revision: items.length, hasMore: matches.length > query.limit };
    },
  }, events, async () => undefined);
  const path = '/api/ai-sessions/notifications';
  const url = `${path}/preferences`;
  const headers = { user: 'one' };
  const patch = (expectedRevision: number, sessionCompletion: boolean, agent: boolean) => app.inject({ method: 'PATCH', url, headers,
    payload: { expectedRevision, sessionCompletion, agent, userId: 'two' } });
  const get = async (user: string) => (await app.inject({ url, headers: { user } })).json().data;
  const page = async (query = '') => (await app.inject({ url: path + query, headers })).json().data.shards[0];
  assert.equal(routeAuthorization('PATCH', url)?.action, 'read');
  assert.deepEqual(await get('one'), { agent: true, sessionCompletion: true, revision: 0 });
  context.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  add(true);
  items[0].createdAt = new Date(Date.now() + 60_000).toISOString();
  await page();
  context.mock.timers.tick(100);
  assert.equal((await patch(0, false, true)).statusCode, 200);
  assert.equal((await patch(0, true, false)).statusCode, 409);
  assert.deepEqual(received, [{ revision: 1 }]);
  assert.deepEqual(await get('two'), { agent: true, sessionCompletion: true, revision: 0 });
  context.mock.timers.tick(100);
  add(true);
  items[1].createdAt = new Date(Date.now() - 60_000).toISOString();
  add(false);
  assert.deepEqual((await page()).items.map((item: { revision: number }) => item.revision), [3, 1]);
  context.mock.timers.tick(100);
  events.publish('node.connection.updated', { connectionPhase: 'healthy' }, { scope: { nodeId: 'node' } });
  assert.equal((await patch(1, true, false)).statusCode, 200);
  context.mock.timers.tick(100);
  add(false);
  await database.close();
  database = await createControlPlaneDatabase(paths);
  assert.deepEqual(await get('one'), { agent: false, sessionCompletion: true, revision: 2 });
  const result = await page('?instanceId=inst&limit=1');
  assert.equal(result.items[0].revision, 3);
  assert.equal(result.hasMore, true);
  assert.equal(result.revision, 3);
  assert.equal(result.readRevision, 1);
  assert.equal((await page('?instanceId=inst&before=3')).items[0].revision, 1);
  assert.equal((await app.inject({ method: 'POST', url: `${path}/read`, headers,
    payload: { instanceId: 'inst', notificationId: 'ntf4', revision: 4 } })).statusCode, 404);
  add(true);
  assert.deepEqual((await page()).items.map((item: { revision: number }) => item.revision), [5, 3]);
  assert.equal((await page()).readRevision, 3);
  events.publish('node.connection.updated', { connectionPhase: 'offline' }, { scope: { nodeId: 'node' } });
  context.mock.timers.tick(100);
  await patch(2, false, false);
  context.mock.timers.tick(100);
  add(true);
  context.mock.timers.tick(100);
  await patch(3, true, true);
  assert.deepEqual((await page()).items.map((item: { revision: number }) => item.revision), [5, 3]);
});

test("gateway only accepts declared center gaps and keeps delivery paging contiguous", async () => {
  const agent = publicNodeAgentCapabilities({ capabilities: { notifications: true, sessionCompletionNotifications: true } });
  const node = { id: "node", capabilities: { agent } } as Node;
  const page = { revision: 5, supersededRevisions: [1, 4], hasMore: true,
    items: [5, 3].map(revision => ({ instanceId: "inst", revision })) };
  const gateway = new ControlPlaneNodeAgentGateway({ requestSchema: async (_node: Node, path: string) => {
    assert.equal(path.includes("view=center"), !path.includes("after=0"));
    return page;
  } } as never);
  const query = { view: "center" as const, limit: 2 };
  assert.equal(await gateway.notificationPage(node, "inst", query), page);
  await assert.rejects(gateway.notificationPage(node, "inst", { after: 0, limit: 2 }), { code: "INVALID_NOTIFICATION_PAGE" });
  page.supersededRevisions = [1];
  await assert.rejects(gateway.notificationPage(node, "inst", query), { code: "INVALID_NOTIFICATION_PAGE" });
});

test("v0.0.80 without notification capability never receives policy requests", () => {
  const gateway = new ControlPlaneNodeAgentGateway({ requestSchema: () => assert.fail("unexpected request") } as never);
  const legacy = { id: "node", capabilities: { agent: { capabilities: {} } } } as Node;
  assert.throws(() => gateway.getNotificationPolicy(legacy), { code: "NODE_NOTIFICATIONS_UNSUPPORTED" });
  const agent = publicNodeAgentCapabilities({ capabilities: { notifications: true, futureSetting: true } });
  assert.equal(supportsNodeNotifications(nodeAgentCapabilitiesFromPublicNode({ agent })), true);
  assert.equal(supportsSessionCompletionNotifications(nodeAgentCapabilitiesFromPublicNode({ agent })), false);
  assert.throws(() => gateway.updateNotificationPolicy({ ...legacy, capabilities: { agent } } as Node,
    { enabled: true, sessionCompletion: true, expectedRevision: 1 }), { code: "SESSION_COMPLETION_NOTIFICATIONS_UNSUPPORTED" });
  const upgraded = publicNodeAgentCapabilities({ capabilities: { notifications: true, sessionCompletionNotifications: true } });
  assert.equal(supportsSessionCompletionNotifications(nodeAgentCapabilitiesFromPublicNode({ agent: upgraded })), true);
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
  router.handle("node", { type: "node-agent.event.forwarded", instanceId: "inst",
    event: { type: NotificationExpiredEvent, payload: { expiredThrough: 1, message: "private" } } });
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(other, []);
  assert.deepEqual(reader.map((event) => event.payload), [{ notificationId: "ntf", revision: 2 }, { expiredThrough: 1 }]);
  assert.deepEqual(reader[0].scope, { nodeId: "node", instanceId: "inst" });
  assert.deepEqual(manager.map((event) => event.payload), [{ revision: 2 }]);
});

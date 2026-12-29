import assert from "node:assert/strict";
import test from "node:test";
import Fastify from "fastify";
import { NotificationChangedEvent, NotificationPolicyChangedEvent } from "@task-handoff/protocol/node-notifications";
import { createNodeNotifications, registerNotificationRoutes } from "../src/notifications/routes.ts";
import { EventEmitter } from "node:events";
import WebSocket from "ws";
import { NodeAgentInstanceEventForwarder } from "../src/events.ts";
import { NodeNotificationStore } from "../src/notifications/store.ts";
import { createStoryDatabaseFixture } from "./story-database-fixture.ts";
import { nodeAgentMigrations } from "../src/persistence/migrations.ts";

const startedAt = "2026-12-01T01:02:03.000Z";
const session = { instanceId: "inst", sessionId: "session", startedAt };
const settings = "/api/node-agent/settings/notifications";
const sendPath = "/api/node-agent/instances/inst/ai-sessions/session/notifications";
const payload = { clientRequestId: "call", input: { title: "Title", message: "Message", instanceId: "other" } };

async function setup(context: import("node:test").TestContext) {
  const fixture = await createStoryDatabaseFixture("notification-routes-");
  const client = fixture.database.client;
  client.prepare("INSERT INTO na_node_identity (singleton_key, node_id, created_at, updated_at) VALUES (1, 'node', ?, ?)").run(startedAt, startedAt);
  client.prepare(`INSERT INTO na_runtimes (id, node_id, name, type, status, access_strategy, capabilities_json, labels_json, created_at, updated_at)
    VALUES ('runtime', 'node', 'Docker', 'docker', 'online', 'direct-port', '{}', '{}', ?, ?)`).run(startedAt, startedAt);
  client.prepare(`INSERT INTO na_instances (id, node_id, runtime_id, name, status, desired_json, created_at, updated_at)
    VALUES ('inst', 'node', 'runtime', 'Instance', 'created', '{}', ?, ?)`).run(startedAt, startedAt);
  const app = Fastify();
  const store = new NodeNotificationStore(fixture.database);
  const sessions = [{ id: session.sessionId, startedAt }];
  const events: unknown[] = [];
  const config = { notificationToolsEnabled: true };
  const notifications = createNodeNotifications({
    store, sessions: () => sessions,
    authenticate(id, headers) {
      if (id !== session.instanceId || headers.authorization !== "Bearer valid") {
        throw Object.assign(new Error("unauthorized"), { statusCode: 403 });
      }
      return { config };
    },
    publish: (...event) => events.push(event),
  });
  registerNotificationRoutes(app, notifications);
  context.after(async () => { await app.close(); await fixture.close(); });
  const send = (authorization = "Bearer valid") => app.inject({ method: "POST", url: sendPath, headers: { authorization }, payload });
  const patch = (expectedRevision: number, enabled: boolean, scope?: typeof session) => app.inject({
    method: "PATCH", url: settings, payload: { enabled, expectedRevision, session: scope },
  });
  return { send, patch, sessions, store, app, events, config, database: fixture.database, service: notifications.service };
}

test("instance notification switch rejects authenticated sends until re-enabled", async (context) => {
  const { send, config, events } = await setup(context);
  config.notificationToolsEnabled = false;
  const denied = await send();
  assert.equal(denied.statusCode, 403);
  assert.equal(denied.json().code, "AGENT_TOOL_DISABLED");
  assert.deepEqual(events, []);
  config.notificationToolsEnabled = true;
  assert.equal((await send()).statusCode, 200);
  assert.equal(events.length, 1);
});

test("untouched nodes accept authenticated notifications by default and reject scoped writes", async (context) => {
  const { send, patch, app, events } = await setup(context);
  assert.deepEqual((await app.inject(settings)).json().data, { enabled: true, sessionCompletion: true, revision: 1 });
  assert.equal((await patch(0, true, session)).statusCode, 400);
  assert.equal((await patch(0, false)).statusCode, 409);
  assert.equal((await patch(1, false, session)).statusCode, 400);
  assert.equal((await app.inject({ method: "POST", url: sendPath.replace("/inst/", "/foreign/"), headers: { authorization: "Bearer valid" }, payload })).statusCode, 403);
  assert.equal((await send("Bearer invalid")).statusCode, 403);
  const result = (await send()).json().data;
  assert.equal(result.status, "accepted");
  assert.deepEqual((await send()).json().data, result);
  assert.deepEqual(events, [
    [NotificationChangedEvent, { revision: 1, notificationId: result.notificationId }, "inst"],
  ]);
  const page = (await app.inject("/api/node-agent/instances/inst/notifications?after=0")).json().data;
  assert.equal(page.items.length, 1);
  assert.equal(page.items[0].instanceId, "inst");
  assert.equal(page.items[0].id, result.notificationId);
});

test("new primary sessions inherit node policy; missing sources and disabled nodes cannot send", async (context) => {
  const { send, patch, sessions, store, app, events } = await setup(context);
  assert.equal((await send()).statusCode, 200);
  assert.equal((await app.inject({ method: "POST", url: `${settings}/device`, payload: {} })).statusCode, 404);
  sessions.splice(0, 1, { id: "new", startedAt });
  assert.equal((await send()).statusCode, 403);
  const next = () => app.inject({ method: "POST", url: sendPath.replace("/session/", "/new/"), headers: { authorization: "Bearer valid" }, payload });
  for (const kind of ["subagent", "side-chat"]) {
    Object.assign(sessions[0], { lineage: { kind } });
    assert.equal((await next()).statusCode, 403);
  }
  sessions[0] = { id: "new", startedAt };
  assert.equal((await next()).statusCode, 200);
  assert.equal((await patch(1, false)).statusCode, 200);
  assert.deepEqual(events.at(-1), [NotificationPolicyChangedEvent, { revision: 2 }]);
  assert.equal((await next()).statusCode, 403);
  assert.equal(store.page({ instanceId: "inst" }).items.length, 2);
});

test("0037 restricted grants never migrate to node-wide consent or lose history", async (context) => {
  const { send, patch, store, database } = await setup(context);
  assert.equal((await patch(1, false)).statusCode, 200);
  const defaults = nodeAgentMigrations.find((migration) => migration.id === "0039_enable_unconfigured_notifications")!.sql;
  database.client.exec(defaults);
  assert.deepEqual(store.policy(), { enabled: false, sessionCompletion: true, revision: 2 });
  assert.equal((await patch(2, true)).statusCode, 200);
  database.client.prepare("INSERT INTO na_notification_sessions VALUES (?, ?, ?)").run("inst", "session", startedAt);
  assert.equal((await send()).statusCode, 200);
  database.client.exec(nodeAgentMigrations.find((migration) => migration.id === "0038_node_only_notification_policy")!.sql);
  database.client.exec(defaults);
  assert.deepEqual(store.policy(), { enabled: false, sessionCompletion: true, revision: 4 });
  assert.equal(database.client.prepare("SELECT * FROM na_notification_sessions").get(), undefined);
  assert.equal(store.page({ instanceId: "inst" }).items.length, 1);
  assert.equal((await send()).statusCode, 403);
});

test("authoritative live completion writes one notification per root turn, independent of agent permissions", async (context) => {
  const { app, events, service, store, patch, send, config } = await setup(context);
  config.notificationToolsEnabled = false;
  const input = Object.assign(new EventEmitter(), { readyState: WebSocket.OPEN, send() {}, close() {} });
  const instance = { id: "inst", registrationToken: "token", target: { api: "http://127.0.0.1:43123" } };
  const forwarder = new NodeAgentInstanceEventForwarder({ listInstances: () => [instance] } as never, undefined, {
    createSocket: () => input as unknown as WebSocket,
    instanceEventDemand: { wants: () => true },
    aiSessionChanged: (instanceId, before, current) => service.sessionChanged(instanceId, before, current),
  });
  context.after(() => forwarder.stop());
  forwarder.start();
  input.emit("open");
  function publish(revision: number, status: string, turn: string, options: { snapshot?: boolean; replay?: boolean; lineage?: object } = {}) {
    const current = { id: "session", agent: "codex", title: "Build check", startedAt, updatedAt: startedAt, status,
      activeTurnId: status === "running" || status === "waiting" ? turn : undefined,
      latestTurnRef: { id: turn, bodyRevision: String(revision) }, lineage: options.lineage, lastMessage: "Private response" };
    const meta = { instanceId: "inst", streamId: "stream", revision, previousRevision: revision - 1,
      traceId: `trace_${revision}`, generatedAt: startedAt, reason: "provider-event" };
    input.emit("message", JSON.stringify({ v: 1, id: `event_${revision}`, seq: revision, topic: "ai.sessions", createdAt: startedAt,
      type: options.snapshot ? "ai-session.snapshot" : "ai-session.patch", replay: options.replay,
      payload: options.snapshot ? { meta, snapshot: { sessions: [current], updatedAt: startedAt } } : { meta, upserted: [current], removed: [] } }));
  }
  publish(1, "running", "first", { snapshot: true });
  publish(2, "idle", "first");
  assert.equal(forwarder.aiSessionSummary("inst", "session")?.status, "idle");
  assert.equal(store.page(session).revision, 1);
  const update = await patch(1, false);
  assert.deepEqual(update.json().data, { enabled: false, sessionCompletion: true, revision: 2 });
  assert.equal((await send()).statusCode, 403);
  publish(3, "running", "second");
  publish(4, "waiting", "second");
  publish(5, "idle", "second");
  publish(5, "idle", "second");
  publish(6, "running", "second");
  publish(7, "idle", "second");
  publish(8, "running", "third");
  publish(9, "idle", "third", { replay: true });
  publish(10, "running", "fourth");
  publish(11, "idle", "fourth", { snapshot: true });
  publish(12, "running", "fifth");
  publish(13, "failed", "fifth");
  publish(14, "running", "sixth");
  publish(16, "idle", "sixth");
  assert.equal(forwarder.aiSessionSummary("inst", "session")?.status, "running");
  const page = (await app.inject("/api/node-agent/instances/inst/notifications?after=0")).json().data;
  assert.equal(page.revision, 2);
  assert.equal(page.items[0].sessionCompletion, true);
  assert.equal(page.items[0].title, "Build check");
  assert.equal(page.items[0].message, "Private response");
  assert.equal(page.items[0].sessionId, "session");
  assert.doesNotMatch(JSON.stringify(page), /invocationId/);
  assert.doesNotMatch(JSON.stringify(events), /Private response|Build check/);
  assert.deepEqual(events.at(-1), [NotificationChangedEvent, { notificationId: page.items[1].id, revision: 2 }, "inst"]);
  assert.deepEqual((await patch(2, true)).json().data, { enabled: true, sessionCompletion: true, revision: 3 });
  publish(15, "idle", "sixth");
  assert.equal(store.page(session).revision, 3);
  const center = (await app.inject("/api/node-agent/instances/inst/notifications?view=center")).json().data;
  assert.deepEqual(center.supersededRevisions, [1, 2]);
  assert.deepEqual(center.items.map((item: { revision: number }) => item.revision), [3]);
  for (const [revision, kind] of [[16, "subagent"], [18, "side-chat"]] as const) {
    const lineage = { kind, parentProviderSessionId: "parent" };
    publish(revision, "running", kind, { lineage });
    publish(revision + 1, "idle", kind, { lineage });
  }
  assert.equal(forwarder.aiSessionSummary("inst", "session")?.lineage?.kind, "side-chat");
  assert.equal(store.page(session).revision, 3);
  assert.equal((await app.inject({ method: "PATCH", url: settings, payload: { enabled: true, sessionCompletion: false, expectedRevision: 3 } })).statusCode, 409);
  publish(20, "running", "seventh");
  publish(21, "idle", "seventh");
  assert.equal(store.page(session).revision, 4);
  config.notificationToolsEnabled = true;
  assert.equal((await send()).statusCode, 200);
  assert.equal(store.page(session).revision, 5);
});

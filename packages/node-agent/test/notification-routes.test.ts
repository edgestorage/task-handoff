import assert from "node:assert/strict";
import test from "node:test";
import Fastify from "fastify";
import { NotificationChangedEvent, NotificationPolicyChangedEvent } from "@task-handoff/protocol/node-notifications";
import { registerNotificationRoutes } from "../src/notifications/routes.ts";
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
  registerNotificationRoutes(app, {
    store, sessions: () => sessions,
    authenticate(id, headers) {
      if (id !== session.instanceId || headers.authorization !== "Bearer valid") {
        throw Object.assign(new Error("unauthorized"), { statusCode: 403 });
      }
    },
    publish: (...event) => events.push(event),
  });
  context.after(async () => { await app.close(); await fixture.close(); });
  const send = (authorization = "Bearer valid") => app.inject({ method: "POST", url: sendPath, headers: { authorization }, payload });
  const patch = (expectedRevision: number, enabled: boolean, scope?: typeof session) => app.inject({
    method: "PATCH", url: settings, payload: { enabled, expectedRevision, session: scope },
  });
  return { send, patch, sessions, store, app, events, database: fixture.database };
}

test("untouched nodes accept authenticated notifications by default and reject scoped writes", async (context) => {
  const { send, patch, app, events } = await setup(context);
  assert.deepEqual((await app.inject(settings)).json().data, { enabled: true, revision: 1 });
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
  assert.deepEqual(store.policy(), { enabled: false, revision: 2 });
  assert.equal((await patch(2, true)).statusCode, 200);
  database.client.prepare("INSERT INTO na_notification_sessions VALUES (?, ?, ?)").run("inst", "session", startedAt);
  assert.equal((await send()).statusCode, 200);
  database.client.exec(nodeAgentMigrations.find((migration) => migration.id === "0038_node_only_notification_policy")!.sql);
  database.client.exec(defaults);
  assert.deepEqual(store.policy(), { enabled: false, revision: 4 });
  assert.equal(database.client.prepare("SELECT * FROM na_notification_sessions").get(), undefined);
  assert.equal(store.page({ instanceId: "inst" }).items.length, 1);
  assert.equal((await send()).statusCode, 403);
});

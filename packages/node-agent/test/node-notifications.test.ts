import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import test, { type TestContext } from "node:test";
import { NodeNotificationService } from "../src/notifications/service.ts";
import { NodeNotificationStore } from "../src/notifications/store.ts";
import { openNodeAgentDatabaseSync } from "../src/persistence/database.ts";
import { nodeAgentMigrations } from "../src/persistence/migrations.ts";
import { nodeAgentStorePaths } from "../src/persistence/paths.ts";

const source = { instanceId: "instance_a", sessionId: "session_a", invocationId: "call_one" };
const message = { title: "Done", message: "Tests passed" };

function fixture(context: TestContext, beforeMigration?: string) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "node-notifications-"));
  const paths = nodeAgentStorePaths(directory);
  if (beforeMigration) {
    const prior = new DatabaseSync(paths.databasePath);
    prior.exec(`CREATE TABLE na_migration_ledger (
      id TEXT PRIMARY KEY NOT NULL, checksum TEXT NOT NULL, applied_at TEXT NOT NULL, details TEXT NOT NULL
    )`);
    for (const migration of nodeAgentMigrations) {
      if (migration.id === beforeMigration) break;
      prior.exec(migration.sql);
      prior.prepare("INSERT INTO na_migration_ledger VALUES (?, ?, ?, ?)").run(migration.id, migration.checksum, new Date().toISOString(), "{}");
    }
    if (beforeMigration === "0042_completion_notification_titles") {
      const insert = prior.prepare(`INSERT INTO na_notifications VALUES (?, 'instance_a', 'session_a', ?, ?, ?, ?, 'success', ?)`);
      const createdAt = new Date(100).toISOString();
      insert.run("old", "\nsession-completion:one", 1, "Session completed", "Original", createdAt);
      insert.run("agent", "call_one", 2, "Agent title", "Agent body", createdAt);
      insert.run("latest", "\nsession-completion:two", 3, "Session completed", "😀".repeat(80), createdAt);
    }
    prior.close();
  }
  let database = openNodeAgentDatabaseSync(paths);
  let time = 100;
  context.after(async () => {
    await database.close();
    fs.rmSync(directory, { recursive: true, force: true });
  });
  const open = () => new NodeNotificationStore(database, () => time);
  return {
    store: open(),
    advance(ms: number) { time += ms; },
    async restart() {
      await database.close();
      database = openNodeAgentDatabaseSync(paths);
      return open();
    },
  };
}

test("v0.0.79 and v0.0.81 upgrade, offline acceptance, durable replay and conflicting invocation", async (context) => {
  const { store, restart } = fixture(context, "0035_node_notifications");
  assert.deepEqual(store.policy(), { enabled: true, sessionCompletion: true, revision: 1 });
  const first = store.accept(source, message);
  assert.equal(first.created, true);
  assert.equal(first.notification.revision, 1);
  assert.equal(first.notification.level, "info");
  assert.equal("invocationId" in first.notification, false);
  const reopened = await restart();
  assert.deepEqual(reopened.accept(source, message), { ...first, created: false });
  assert.throws(() => reopened.accept(source, { ...message, title: "Changed" }), { code: "NOTIFICATION_INVOCATION_CONFLICT" });
  assert.deepEqual(reopened.page(source).items, [first.notification]);
});

test("existing completion titles migrate once, leaving agent content and delivery IDs intact", async (context) => {
  const { store, restart } = fixture(context, "0042_completion_notification_titles");
  const query = { instanceId: source.instanceId, view: "center" as const };
  const page = store.page(query);
  assert.deepEqual(page.items.map(({ id, title, message }) => [id, title, message]), [
    ["latest", "😀".repeat(49) + "…", "Session completed"], ["agent", "Agent title", "Agent body"],
  ]);
  assert.deepEqual((await restart()).page(query), page);
});

test("completion policy and per-turn dedup survive restart without consuming agent quota or accepting spoofed origins", async (context) => {
  const { store, restart } = fixture(context);
  const complete = (target: NodeNotificationStore, title: string) => target.acceptCompletion(source.instanceId, source.sessionId, "turn", title);
  assert.throws(() => store.updatePolicy({ enabled: false, sessionCompletion: false, expectedRevision: 1 }), { statusCode: 409 });
  assert.equal(store.policy().enabled, true);
  const first = complete(store, "Original")!;
  const reopened = await restart();
  assert.equal(reopened.policy().sessionCompletion, true);
  assert.deepEqual(complete(reopened, "Renamed"), { ...first, created: false });
  const agent = reopened.accept({ ...source, invocationId: "\nsession-completion:turn" }, { ...message, sessionCompletion: true },
    { windowMs: 500, perNode: 1, perSession: 1 });
  assert.equal(agent.created, true);
  assert.equal(agent.notification.sessionCompletion, undefined);
  assert.equal(reopened.page(source).revision, 2);
});

test("center pages collapse only matching completions before paging without changing the delivery log", async (context) => {
  const { store, restart } = fixture(context);
  store.updatePolicy({ enabled: true, sessionCompletion: true, expectedRevision: 1 });
  const { instanceId, sessionId } = source;
  const first = store.acceptCompletion(instanceId, sessionId, "one", "Build", "First")!;
  store.accept(source, message);
  store.acceptCompletion(instanceId, "other", "one", "Build", "Other session");
  store.acceptCompletion(instanceId, sessionId, "two", "Build", "Second");
  store.acceptCompletion("other", sessionId, "one", "Build", "Other instance");
  store.acceptCompletion(instanceId, sessionId, "three", "文".repeat(98) + "😀ab", "回".repeat(498) + "😀ab");
  const reopened = await restart();
  const query = { instanceId, view: "center" as const, limit: 2 };
  const latest = reopened.page(query);
  assert.deepEqual(latest.supersededRevisions, [1, 4]);
  assert.deepEqual(latest.items.map(item => item.revision), [5, 3]);
  assert.equal(latest.items[0].title, "文".repeat(98) + "…");
  assert.equal(latest.items[0].message, "回".repeat(498) + "…");
  assert.equal(latest.hasMore, true);
  const earlier = reopened.page({ ...query, before: 3 });
  assert.deepEqual(earlier.items.map(item => item.revision), [2]);
  assert.equal(earlier.hasMore, false);
  assert.deepEqual(reopened.page({ ...query, after: 2 }).items.map(item => item.revision), [3, 5]);
  assert.equal(reopened.page({ ...query, instanceId: "other" }).items[0].message, "Other instance");
  assert.deepEqual(reopened.page({ instanceId, after: 0 }).items.map(item => item.revision), [1, 2, 3, 4, 5]);
  assert.deepEqual(reopened.acceptCompletion(instanceId, sessionId, "one", "Replay"), { ...first, created: false });
});

test("per-instance paging and catch-up are revision ordered even for identical timestamps", (context) => {
  const { store } = fixture(context);
  for (const invocationId of ["a", "b", "c"]) store.accept({ ...source, invocationId }, message);
  const other = store.accept({ ...source, instanceId: "other" }, message);
  assert.equal(other.notification.revision, 1);
  const page = store.page({ instanceId: source.instanceId, limit: 2 });
  assert.equal(page.revision, 3);
  assert.equal(page.hasMore, true);
  assert.deepEqual(page.items.map((item) => item.revision), [3, 2]);
  assert.deepEqual(store.page({ ...source, before: 2 }).items.map((item) => item.revision), [1]);
  assert.deepEqual(store.page({ ...source, after: 1 }).items.map((item) => item.revision), [2, 3]);
  assert.throws(() => store.page({ ...source, after: 1, before: 2 }));
  assert.deepEqual(store.page({ instanceId: "empty" }), { items: [], revision: 0, hasMore: false });
});

test("retention evicts only the oldest prefix per instance and never reuses expired revisions", async (context) => {
  const { store, advance, restart } = fixture(context);
  const events: [string, number][] = [];
  const stop = store.watchExpiry((...event) => events.push(event));
  store.accept({ ...source, instanceId: "other" }, message);
  for (let index = 1; index <= 1001; index++) store.accept({ ...source, invocationId: `call${index}` }, message);
  assert.deepEqual(events, [[source.instanceId, 1]]);
  assert.equal(store.page({ ...source, after: 0 }).items[0].revision, 2);
  assert.equal(store.page({ ...source, before: 2 }).items.length, 0);
  assert.equal(store.page({ instanceId: "other" }).items.length, 1);
  advance(72 * 3_600_000 - 1);
  assert.equal(store.page(source).items.length, 50);
  advance(1);
  assert.deepEqual(store.page(source), { revision: 1001, expiredThrough: 1001, items: [], hasMore: false });
  assert.ok(events.some(([instanceId, boundary]) => instanceId === source.instanceId && boundary === 1001));
  stop();
  const reopened = await restart();
  assert.equal(reopened.accept(source, message).notification.revision, 1002);
  advance(72 * 3_600_000);
  assert.equal((await restart()).page(source).expiredThrough, 1002);
});

test("idle inbox schedules expiry at 72 hours without a page request or a new notification", (context) => {
  const { store, advance } = fixture(context);
  context.mock.timers.enable({ apis: ["setTimeout"] });
  const events: unknown[] = [];
  const stop = store.watchExpiry((...event) => events.push(event));
  store.accept(source, message);
  const beforeExpiry = 72 * 3_600_000 - 1;
  advance(beforeExpiry);
  context.mock.timers.tick(beforeExpiry);
  assert.deepEqual(events, []);
  advance(1);
  context.mock.timers.tick(1);
  assert.deepEqual(events, [[source.instanceId, 1]]);
  stop();
});

test("offline node service publishes only a revision hint and charges quotas only for new calls", (context) => {
  const { store, advance } = fixture(context);
  const events: unknown[] = [];
  let allowed = false;
  const service = new NodeNotificationService({
    store, authorize: () => allowed, published: (event) => events.push(event),
    quota: { windowMs: 500, perNode: 2, perSession: 1 },
  });
  assert.throws(() => service.send(source, message), { code: "NOTIFICATION_FORBIDDEN" });
  assert.equal(store.page(source).revision, 0);
  allowed = true;
  const first = service.send(source, { ...message, sessionId: "other", deviceId: "fake" });
  assert.equal(first.status, "accepted");
  assert.deepEqual(service.send(source, message), first);
  assert.deepEqual(events, [{ notificationId: first.notificationId, instanceId: source.instanceId, revision: 1 }]);
  assert.throws(() => service.send({ ...source, invocationId: "new" }, message), { code: "NOTIFICATION_RATE_LIMITED" });
  service.send({ ...source, sessionId: "second" }, message);
  assert.throws(() => service.send({ ...source, instanceId: "other" }, message), { code: "NOTIFICATION_RATE_LIMITED" });
  advance(500);
  service.send({ ...source, invocationId: "new" }, message);
  assert.equal(events.length, 3);
  allowed = false;
  assert.throws(() => service.send(source, message), { code: "NOTIFICATION_FORBIDDEN" });
});

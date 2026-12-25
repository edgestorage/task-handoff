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

function fixture(context: TestContext, legacy = false) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "node-notifications-"));
  const paths = nodeAgentStorePaths(directory);
  if (legacy) {
    const prior = new DatabaseSync(paths.databasePath);
    prior.exec(`CREATE TABLE na_migration_ledger (
      id TEXT PRIMARY KEY NOT NULL, checksum TEXT NOT NULL, applied_at TEXT NOT NULL, details TEXT NOT NULL
    )`);
    for (const migration of nodeAgentMigrations) {
      if (migration.id === "0035_node_notifications") break;
      prior.exec(migration.sql);
      prior.prepare("INSERT INTO na_migration_ledger VALUES (?, ?, ?, ?)").run(migration.id, migration.checksum, new Date().toISOString(), "{}");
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

test("v0.0.79 upgrade, offline acceptance, durable replay and conflicting invocation", async (context) => {
  const { store, restart } = fixture(context, true);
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

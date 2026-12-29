import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { createStoryDatabaseFixture } from "./story-database-fixture.ts";
import { openNodeAgentDatabase } from "../src/persistence/database.ts";
import { nodeAgentMigrations } from "../src/persistence/migrations.ts";
import { nodeAgentStorePaths } from "../src/persistence/paths.ts";
import { createNodeAgentRepository } from "../src/persistence/repository.ts";
import { TH_MINI_APP_OPENING_LEASE_TTL_MS } from "@task-handoff/protocol/th-mini-app-internal";

const timestamp = "2026-11-26T00:00:00.000Z";
const contract = JSON.parse(fs.readFileSync(
  path.resolve(import.meta.dirname, "../../../test/fixtures/th-mini-app-contracts/private-boundary.json"),
  "utf8",
));

function frontend(digit: string) {
  return {
    kind: "frontend" as const,
    digest: `sha256:${digit.repeat(64)}`,
    sizeBytes: 100,
    fileCount: 4,
  };
}

function backend(digit: string) {
  return {
    kind: "backend" as const,
    digest: `sha256:${digit.repeat(64)}`,
    sizeBytes: 50,
    fileCount: 2,
  };
}

function manifestDigest(digit: string) {
  return `sha256:${digit.repeat(64)}`;
}

function seedInstance(client: import("node:sqlite").DatabaseSync, id = "ins_0000000000000") {
  client.prepare(`INSERT INTO na_node_identity (singleton_key, node_id, created_at, updated_at)
    VALUES (1, 'node_test', ?, ?) ON CONFLICT(singleton_key) DO NOTHING`).run(timestamp, timestamp);
  client.prepare(`INSERT INTO na_runtimes
    (id, node_id, name, type, status, access_strategy, capabilities_json, labels_json, created_at, updated_at)
    VALUES ('runtime_docker', 'node_test', 'Docker', 'docker', 'online', 'direct', '{}', '{}', ?, ?)`)
    .run(timestamp, timestamp);
  client.prepare(`INSERT INTO na_instances
    (id, node_id, runtime_id, source_local_folder_id, name, status, state_revision, process_incarnation_id,
     registration_credential, desired_json, created_at, updated_at)
    VALUES (?, 'node_test', 'runtime_docker', NULL, 'Instance', 'running', 1, NULL, NULL, '{}', ?, ?)`)
    .run(id, timestamp, timestamp);
  return id;
}

test("th-mini-app index atomically binds one App revision to one manifest and both package digests", async () => {
  const fixture = await createStoryDatabaseFixture("task-handoff-th-mini-app-index-");
  try {
    const instanceId = seedInstance(fixture.database.client);
    const created = await fixture.repository.thMiniApps.create({
      instanceId,
      name: "Workspace panel",
      description: "Read workspace state",
      metadata: { surfaces: ["tab"], agentTools: [], icon: "frontend/assets/icon.png" },
      manifestDigest: manifestDigest("9"),
      frontend: frontend("1"),
      backend: backend("2"),
    });
    assert.match(created.id, /^th_mini_app_[a-z0-9]{13}$/);
    assert.equal(created.revision, 1);
    assert.equal(created.icon, "frontend/assets/icon.png");
    assert.equal(created.stateRevision, 1);
    assert.equal(created.manifestDigest, manifestDigest("9"));
    assert.deepEqual((await fixture.repository.thMiniApps.getRevision(created.id, 1))?.frontend, frontend("1"));

    const updated = await fixture.repository.thMiniApps.commitRevision(instanceId, created.id, 1, {
      manifestDigest: manifestDigest("8"),
      name: "Workspace panel v2",
      description: "Updated metadata",
      frontend: frontend("1"),
      backend: backend("3"),
    });
    assert.equal(updated.revision, 2);
    assert.equal(updated.icon, undefined);
    assert.equal(updated.name, "Workspace panel v2");
    assert.equal(updated.description, "Updated metadata");
    assert.equal(updated.manifestDigest, manifestDigest("8"));
    assert.deepEqual(updated.frontend, frontend("1"));
    assert.deepEqual(updated.backend, backend("3"));

    await assert.rejects(
      () => fixture.repository.thMiniApps.commitRevision(instanceId, created.id, 1, {
        manifestDigest: manifestDigest("7"),
        name: "Stale",
        frontend: frontend("4"),
      }),
      (error: any) => error.code === "TH_MINI_APP_REVISION_CONFLICT" && error.details?.currentRevision === 2,
    );
    const frontendOnly = await fixture.repository.thMiniApps.commitRevision(instanceId, created.id, 2, {
      manifestDigest: manifestDigest("7"),
      name: "Workspace panel v3",
      frontend: frontend("4"),
    });
    assert.equal(frontendOnly.revision, 3);
    assert.deepEqual(frontendOnly.frontend, frontend("4"));
    assert.equal(frontendOnly.backend, undefined);

    const revisions = fixture.database.client.prepare(
      "SELECT revision FROM na_th_mini_app_revisions WHERE app_id = ? ORDER BY revision",
    ).all(created.id).map((row) => Number((row as Record<string, unknown>).revision));
    assert.deepEqual(revisions, [1, 2, 3]);
    const events = await fixture.repository.thMiniApps.listEventsAfter(instanceId);
    assert.deepEqual(events.map((entry) => entry.event.type), ["created", "updated", "updated"]);
    assert.deepEqual(events.map((entry) => entry.event.stateRevision), [1, 2, 3]);
  } finally {
    await fixture.close();
  }
});

test("Compatibility for v0.0.62: th-mini-app migrations preserve existing instance and Story rows", async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "task-handoff-v0-0-62-th-mini-app-upgrade-"));
  const paths = nodeAgentStorePaths(dataDir);
  const instanceId = "ins_0000000000001";
  try {
    fs.mkdirSync(path.dirname(paths.databasePath), { recursive: true });
    const legacy = new DatabaseSync(paths.databasePath);
    legacy.exec(`CREATE TABLE na_migration_ledger (
      id TEXT PRIMARY KEY NOT NULL, checksum TEXT NOT NULL, applied_at TEXT NOT NULL, details TEXT NOT NULL
    )`);
    const insertMigration = legacy.prepare("INSERT INTO na_migration_ledger (id, checksum, applied_at, details) VALUES (?, ?, ?, ?)");
    const thMiniAppMigrationIndex = nodeAgentMigrations.findIndex((migration) => migration.id === "0022_th_mini_app_domain");
    assert.ok(thMiniAppMigrationIndex > 0);
    for (const migration of nodeAgentMigrations.slice(0, thMiniAppMigrationIndex)) {
      legacy.exec(migration.sql);
      insertMigration.run(migration.id, migration.checksum, timestamp, JSON.stringify({ release: "v0.0.62" }));
    }
    seedInstance(legacy, instanceId);
    legacy.prepare(`INSERT INTO na_stories
      (id, title, created_at, updated_at, max_idle_ai_sessions, next_document_sequence)
      VALUES ('story_v062', 'Historical Story', ?, ?, 5, 1)`).run(timestamp, timestamp);
    legacy.close();

    const database = await openNodeAgentDatabase(paths);
    const repository = createNodeAgentRepository(database);
    try {
      assert.equal(
        database.client.prepare("SELECT name FROM na_instances WHERE id = ?").get(instanceId)?.name,
        "Instance",
      );
      assert.equal(
        database.client.prepare("SELECT title FROM na_stories WHERE id = ?").get("story_v062")?.title,
        "Historical Story",
      );
      assert.deepEqual(await repository.thMiniApps.list(instanceId), []);
      assert.deepEqual(await repository.thMiniApps.snapshot(instanceId), {
        instanceId,
        revision: 0,
        apps: [],
        settings: { maxTemporaryApps: 20, temporaryIdleAfterMs: 30 * 24 * 60 * 60 * 1_000 },
        temporaryAppCount: 0,
      });
      const applied = database.client.prepare("SELECT id FROM na_migration_ledger ORDER BY id").all().map((row) => row.id);
      assert.ok(applied.includes("0022_th_mini_app_domain"));
      assert.ok(applied.includes("0023_th_mini_app_lifecycle_domain"));
      assert.ok(applied.includes("0024_story_agent_th_mini_app_tools"));
      assert.ok(applied.includes("0025_th_mini_app_backend_packages"));
      assert.ok(applied.includes("0027_th_mini_app_single_manifest_revision"));
    } finally {
      await repository.close();
    }
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test("Compatibility for deployed th-mini-app ledgers: backend-package migration preserves existing Apps", async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "task-handoff-deployed-th-mini-app-upgrade-"));
  const paths = nodeAgentStorePaths(dataDir);
  const instanceId = "ins_0000000000002";
  const appId = "th_mini_app_legacy";
  try {
    fs.mkdirSync(path.dirname(paths.databasePath), { recursive: true });
    const legacy = new DatabaseSync(paths.databasePath);
    legacy.exec(`CREATE TABLE na_migration_ledger (
      id TEXT PRIMARY KEY NOT NULL, checksum TEXT NOT NULL, applied_at TEXT NOT NULL, details TEXT NOT NULL
    )`);
    const insertMigration = legacy.prepare("INSERT INTO na_migration_ledger (id, checksum, applied_at, details) VALUES (?, ?, ?, ?)");
    const backendMigrationIndex = nodeAgentMigrations.findIndex((migration) => migration.id === "0025_th_mini_app_backend_packages");
    assert.ok(backendMigrationIndex > 0);
    for (const migration of nodeAgentMigrations.slice(0, backendMigrationIndex)) {
      legacy.exec(migration.sql);
      insertMigration.run(migration.id, migration.checksum, timestamp, JSON.stringify({ release: "deployed-test-runtime" }));
    }
    seedInstance(legacy, instanceId);
    legacy.prepare(`INSERT INTO na_th_mini_apps
      (id, instance_id, story_id, name, description, revision, state_revision, status,
       idle_since_at, last_opened_at, archived_at, created_at, updated_at)
      VALUES (?, ?, NULL, 'Legacy App', NULL, 1, 1, 'active', ?, NULL, NULL, ?, ?)`)
      .run(appId, instanceId, timestamp, timestamp, timestamp);
    legacy.prepare(`INSERT INTO na_th_mini_app_revisions
      (app_id, revision, frontend_digest, frontend_manifest_digest, frontend_size_bytes, frontend_file_count,
       instance_digest, instance_manifest_digest, instance_size_bytes, instance_file_count, created_at)
      VALUES (?, 1, ?, ?, 100, 4, ?, ?, 50, 2, ?)`)
      .run(appId, frontend("1").digest, manifestDigest("1"), backend("2").digest, manifestDigest("2"), timestamp);
    legacy.close();

    const database = await openNodeAgentDatabase(paths);
    try {
      const columns = database.client.prepare("PRAGMA table_info(na_th_mini_app_revisions)").all().map((row: any) => row.name);
      assert.ok(columns.includes("backend_digest"));
      assert.ok(columns.includes("backend_size_bytes"));
      assert.ok(columns.includes("backend_file_count"));
      assert.ok(columns.includes("manifest_digest"));
      assert.equal(columns.includes("frontend_manifest_digest"), false);
      assert.equal(columns.includes("backend_manifest_digest"), false);
      assert.equal(columns.includes("instance_digest"), false);
      const revision = database.client.prepare("SELECT manifest_digest, backend_digest, backend_size_bytes, backend_file_count FROM na_th_mini_app_revisions WHERE app_id = ?").get(appId) as {
        manifest_digest: string;
        backend_digest: string;
        backend_size_bytes: number;
        backend_file_count: number;
      };
      assert.equal(revision.manifest_digest, manifestDigest("1"));
      assert.equal(revision.backend_digest, backend("2").digest);
      assert.equal(revision.backend_size_bytes, 50);
      assert.equal(revision.backend_file_count, 2);
      assert.equal(database.client.prepare("SELECT name FROM na_th_mini_apps WHERE id = ?").get(appId)?.name, "Legacy App");
    } finally {
      await database.close();
    }
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

for (const baseline of ["v0.0.84", "pre-consolidation"]) {
  test(`TH App migration from ${baseline} preserves settings, revisions and installation identity`, async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "th-app-upgrade-"));
    const paths = nodeAgentStorePaths(root);
    const released = baseline === "v0.0.84";
    try {
      const legacy = new DatabaseSync(paths.databasePath);
      legacy.exec(`CREATE TABLE na_migration_ledger (
        id TEXT PRIMARY KEY NOT NULL, checksum TEXT NOT NULL, applied_at TEXT NOT NULL, details TEXT NOT NULL
      )`);
      const insert = legacy.prepare("INSERT INTO na_migration_ledger VALUES (?, ?, ?, '{}')");
      for (const migration of nodeAgentMigrations) {
        if (migration.id === (released ? "0043_th_mini_app_store" : "0046_th_mini_app_consolidation")) break;
        legacy.exec(migration.sql);
        insert.run(migration.id, migration.checksum, timestamp);
      }
      const instanceId = seedInstance(legacy);
      legacy.prepare("INSERT INTO na_th_mini_app_state VALUES (?, 17, ?)").run(instanceId, timestamp);
      legacy.prepare("INSERT INTO na_th_mini_app_settings VALUES (?, 7, NULL, ?)").run(instanceId, timestamp);
      legacy.prepare(`INSERT INTO na_th_mini_apps
        (id, instance_id, name, revision, state_revision, status, idle_since_at, created_at, updated_at)
        VALUES ('app_old', ?, 'App', 1, 3, 'active', ?, ?, ?)`).run(instanceId, timestamp, timestamp, timestamp);
      legacy.prepare(`INSERT INTO na_th_mini_app_revisions
        (app_id, revision, manifest_digest, frontend_digest, frontend_size_bytes, frontend_file_count, created_at)
        VALUES ('app_old', 1, ?, ?, 100, 4, ?)`).run(manifestDigest("9"), frontend("1").digest, timestamp);
      if (!released) {
        legacy.prepare(`INSERT INTO na_th_mini_app_store_origins VALUES ('app_old', ?, 'catalog_app', '1.0.0', ?, 1, ?, ?)`)
          .run(instanceId, manifestDigest("2"), timestamp, timestamp);
      }
      legacy.close();
      for (const expectedRevision of [17, 18]) {
        const database = await openNodeAgentDatabase(paths);
        try {
          const apps = createNodeAgentRepository(database).thMiniApps;
          const snapshot = await apps.snapshot(instanceId);
          assert.equal(snapshot.revision, expectedRevision);
          assert.deepEqual(snapshot.settings, { maxTemporaryApps: 7, temporaryIdleAfterMs: null });
          assert.equal(snapshot.apps[0].retention, "saved");
          assert.deepEqual(snapshot.apps[0].storeOrigin, released ? undefined : {
            miniAppId: "catalog_app", version: "1.0.0", packageDigest: manifestDigest("2"), installedRevision: 1,
          });
          assert.equal(database.client.prepare("SELECT count(*) AS total FROM sqlite_master WHERE type='table' AND name GLOB 'na_th_mini_app*'").get()?.total, 8);
          assert.deepEqual(database.client.prepare("PRAGMA foreign_key_check").all(), []);
          if (expectedRevision === 17) await apps.archive(instanceId, "app_old");
        } finally {
          await database.close();
        }
      }
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
}

test("th-mini-app archive, restore, Story binding, and deletion keep one authoritative index", async () => {
  const fixture = await createStoryDatabaseFixture("task-handoff-th-mini-app-lifecycle-");
  try {
    const instanceId = seedInstance(fixture.database.client);
    fixture.database.client.prepare(`INSERT INTO na_stories
      (id, title, created_at, updated_at, max_idle_ai_sessions, next_document_sequence)
      VALUES ('story_live', 'Live', ?, ?, 5, 1), ('story_archived', 'Archived', ?, ?, 5, 1)`)
      .run(timestamp, timestamp, timestamp, timestamp);
    fixture.database.client.prepare("UPDATE na_stories SET archived_at = ? WHERE id = 'story_archived'").run(timestamp);
    const created = await fixture.repository.thMiniApps.create({
      instanceId,
      storyId: "story_live",
      name: "Workspace panel",
      manifestDigest: manifestDigest("4"),
      frontend: frontend("5"),
      backend: backend("6"),
    });

    await assert.rejects(
      () => fixture.repository.thMiniApps.setStory(instanceId, created.id, created.stateRevision, "story_archived"),
      (error: any) => error.code === "TH_MINI_APP_STORY_ARCHIVED",
    );
    const detached = await fixture.repository.thMiniApps.setStory(instanceId, created.id, created.stateRevision, null);
    assert.equal(detached.storyId, undefined);

    const archived = await fixture.repository.thMiniApps.archive(instanceId, created.id);
    assert.equal(archived.status, "archived");
    assert.equal(archived.revision, 1);
    assert.ok(archived.archivedAt);
    await assert.rejects(
      () => fixture.repository.thMiniApps.commitRevision(instanceId, created.id, 1, { frontend: frontend("7") }),
      (error: any) => error.code === "TH_MINI_APP_ARCHIVED",
    );

    const restored = await fixture.repository.thMiniApps.restore(instanceId, created.id);
    assert.equal(restored.status, "active");
    assert.equal(restored.revision, 1);
    assert.equal(restored.archivedAt, undefined);
    assert.ok(restored.idleSinceAt >= archived.archivedAt!);

    const deleted = await fixture.repository.thMiniApps.delete(instanceId, created.id);
    assert.equal((await fixture.repository.thMiniApps.get(instanceId, created.id)), undefined);
    assert.equal(await fixture.repository.thMiniApps.getRevision(created.id, deleted.revision), undefined);
    const events = await fixture.repository.thMiniApps.listEventsAfter(instanceId);
    assert.deepEqual(events.map((entry) => entry.event.type), ["created", "updated", "archived", "restored", "deleted"]);
    assert.equal(events.at(-1)?.event.appId, created.id);
    assert.equal(events.at(-1)?.event.app, undefined);
  } finally {
    await fixture.close();
  }
});

test("temporary history protects leases, busy apps and saved projects and deletes by idle order", async () => {
  const fixture = await createStoryDatabaseFixture("task-handoff-th-mini-app-retention-");
  try {
    const instanceId = seedInstance(fixture.database.client);
    await fixture.repository.thMiniApps.updateSettings(instanceId, { maxTemporaryApps: 1, temporaryIdleAfterMs: null });
    const first = await fixture.repository.thMiniApps.create({
      instanceId,
      name: "First",
      manifestDigest: manifestDigest("3"),
      frontend: frontend("1"),
      backend: backend("2"),
    });
    const lease = await fixture.repository.thMiniApps.acquireOpening(instanceId, first.id, {
      clientRequestId: "open-first",
      expectedRevision: first.revision,
      frontendDigest: first.frontend.digest,
    });
    assert.ok(lease.leaseId.startsWith("th_mini_app_open_"));
    assert.ok(lease.app.lastOpenedAt);

    const repository = fixture.repository.thMiniApps;
    const kept = await repository.create({ instanceId, name: "Keep", manifestDigest: manifestDigest("4"), frontend: frontend("3"), projectDigest: manifestDigest("8") });
    assert.equal(kept.retention, "temporary");
    assert.deepEqual(await repository.reconcileRetention(undefined, { busy: (id) => id === kept.id }), []);
    const saved = await repository.lifecycle(instanceId, kept.id, { action: "save", expectedRevision: 1 });
    assert.equal(saved.retention, "saved");
    assert.equal(saved.stateRevision, 2);
    assert.equal(saved.revision, 1);
    assert.deepEqual(await repository.lifecycle(instanceId, kept.id, { action: "save", expectedRevision: 1 }), saved);
    await assert.rejects(repository.lifecycle(instanceId, kept.id, { action: "fork", expectedRevision: 2 }), { code: "TH_MINI_APP_REVISION_CONFLICT" });
    const copy = await repository.lifecycle(instanceId, kept.id, { action: "fork", expectedRevision: 1 });
    assert.notEqual(copy.id, kept.id);
    assert.equal(await repository.projectDigest(instanceId, copy.id, 1), manifestDigest("8"));
    assert.equal(copy.retention, "saved");
    assert.equal((await fixture.repository.thMiniApps.get(instanceId, first.id))?.status, "active");

    await fixture.repository.thMiniApps.releaseOpening(instanceId, first.id, lease.leaseId);
    const second = await fixture.repository.thMiniApps.create({
      instanceId,
      name: "Second",
      manifestDigest: manifestDigest("5"),
      frontend: frontend("4"),
      backend: backend("5"),
    });
    assert.equal((await fixture.repository.thMiniApps.get(instanceId, second.id))?.status, "active");
    fixture.database.client.prepare("UPDATE na_th_mini_apps SET idle_since_at = ? WHERE id = ?").run(timestamp, first.id);
    assert.deepEqual((await repository.reconcileRetention()).map((record) => record.id), [first.id]);
    assert.equal(await repository.get(instanceId, first.id), undefined);

    const widened = await fixture.repository.thMiniApps.updateSettings(instanceId, { maxTemporaryApps: 2, temporaryIdleAfterMs: null });
    assert.deepEqual(widened, { maxTemporaryApps: 2, temporaryIdleAfterMs: null });
    assert.deepEqual(await fixture.repository.thMiniApps.settings(instanceId), { maxTemporaryApps: 2, temporaryIdleAfterMs: null });
    const third = await fixture.repository.thMiniApps.create({ instanceId, name: "Third", manifestDigest: manifestDigest("6"), frontend: frontend("6") });
    const afterThird = await fixture.repository.thMiniApps.list(instanceId);
    assert.equal(afterThird.filter((app) => app.retention === "temporary").length, 2);

    await fixture.repository.thMiniApps.updateSettings(instanceId, { maxTemporaryApps: 1, temporaryIdleAfterMs: 60_000 });
    const removed = await repository.reconcileRetention(new Date(Date.now() + 120_000).toISOString());
    assert.equal(removed.length, 2);
    assert.equal(await repository.get(instanceId, third.id), undefined);
    assert.deepEqual(await repository.get(instanceId, kept.id), saved);
    assert.equal((await repository.snapshot(instanceId)).temporaryAppCount, 0);

    const snapshot = await fixture.repository.thMiniApps.snapshot(instanceId);
    assert.ok(snapshot.revision > 0);
    const page = await fixture.repository.thMiniApps.eventsAfter(instanceId, snapshot.revision - 1);
    assert.equal(page.revision, snapshot.revision);
    assert.equal(page.events.at(-1)?.revision, snapshot.revision);
  } finally {
    await fixture.close();
  }
});

test("th-mini-app opening, conflict, and event semantics match the shared contract", async () => {
  assert.equal(contract.concurrency.openingLeaseTtlMs, TH_MINI_APP_OPENING_LEASE_TTL_MS);
  const fixture = await createStoryDatabaseFixture("task-handoff-th-mini-app-contract-");
  try {
    const instanceId = seedInstance(fixture.database.client);
    await fixture.repository.thMiniApps.updateSettings(instanceId, { maxTemporaryApps: 1, temporaryIdleAfterMs: null });
    const first = await fixture.repository.thMiniApps.create({
      instanceId,
      name: "First",
      manifestDigest: manifestDigest("3"),
      frontend: frontend("1"),
      backend: backend("2"),
    });
    const opening = {
      clientRequestId: "contract-open",
      expectedRevision: first.revision,
      frontendDigest: first.frontend.digest,
    };
    const lease = await fixture.repository.thMiniApps.acquireOpening(instanceId, first.id, opening);
    const repeated = await fixture.repository.thMiniApps.acquireOpening(instanceId, first.id, opening);
    assert.equal(repeated.leaseId, lease.leaseId);
    assert.deepEqual(await fixture.repository.thMiniApps.reconcileRetention(undefined, { instanceId, clear: true }), []);
    await assert.rejects(
      () => fixture.repository.thMiniApps.commitRevision(instanceId, first.id, first.revision + 1, { frontend: frontend("4") }),
      (error: any) => error.code === contract.concurrency.revisionConflictCode,
    );

    const page = await fixture.repository.thMiniApps.eventsAfter(instanceId, 0);
    assert.ok(page.events.length > 0);
    assert.ok(page.events.every((entry, index) => index === 0 || entry.revision > page.events[index - 1]!.revision));
    assert.equal(page.revision, page.events.at(-1)?.revision);
    assert.deepEqual(
      [...new Set(page.events.map((entry) => entry.type))].sort(),
      ["created", "updated"],
    );
    assert.equal(await fixture.repository.thMiniApps.releaseOpening(instanceId, first.id, lease.leaseId), true);
  } finally {
    await fixture.close();
  }
});

test("th-mini-app Story de-ownership emits a new state revision without deleting the App", async () => {
  const fixture = await createStoryDatabaseFixture("task-handoff-th-mini-app-story-detach-");
  try {
    const instanceId = seedInstance(fixture.database.client);
    fixture.database.client.prepare(`INSERT INTO na_stories
      (id, title, created_at, updated_at, max_idle_ai_sessions, next_document_sequence)
      VALUES ('story_detach', 'Detach', ?, ?, 5, 1)`)
      .run(timestamp, timestamp);
    const created = await fixture.repository.thMiniApps.create({
      instanceId,
      storyId: "story_detach",
      name: "Story panel",
      manifestDigest: manifestDigest("7"),
      frontend: frontend("7"),
      backend: backend("8"),
    });
    const [detached] = await fixture.repository.thMiniApps.detachStory("story_detach");
    assert.equal(detached?.id, created.id);
    assert.equal(detached?.storyId, undefined);
    assert.equal(detached?.revision, created.revision);
    assert.equal(detached?.stateRevision, created.stateRevision + 1);
    assert.equal((await fixture.repository.thMiniApps.getRevision(created.id, created.revision))?.revision, 1);
    const page = await fixture.repository.thMiniApps.eventsAfter(instanceId, 0);
    assert.deepEqual(page.events.map((event) => event.type), ["created", "updated"]);
    assert.equal(page.events[1]?.app?.storyId, undefined);
  } finally {
    await fixture.close();
  }
});

test("th-mini-app live artifact references include every revision of surviving Apps", async () => {
  const fixture = await createStoryDatabaseFixture("task-handoff-th-mini-app-gc-live-");
  try {
    const instanceId = seedInstance(fixture.database.client);
    const deleted = await fixture.repository.thMiniApps.create({
      instanceId,
      name: "Deleted",
      manifestDigest: manifestDigest("1"),
      frontend: frontend("1"),
      backend: backend("2"),
    });
    const surviving = await fixture.repository.thMiniApps.create({
      instanceId,
      name: "Surviving",
      manifestDigest: manifestDigest("3"),
      frontend: frontend("3"),
      backend: backend("4"),
    });
    await fixture.repository.thMiniApps.commitRevision(instanceId, surviving.id, surviving.revision, {
      manifestDigest: manifestDigest("5"),
      name: "Surviving",
      frontend: frontend("5"),
      backend: backend("6"),
    });
    await fixture.repository.thMiniApps.delete(instanceId, deleted.id);

    assert.deepEqual(await fixture.repository.thMiniApps.pendingCleanup(instanceId), [deleted.id]);
    await fixture.repository.thMiniApps.acknowledgeCleanup(instanceId, [surviving.id]);
    assert.deepEqual(await fixture.repository.thMiniApps.pendingCleanup(instanceId), [deleted.id]);
    await fixture.repository.thMiniApps.acknowledgeCleanup(instanceId, [deleted.id]);
    assert.deepEqual(await fixture.repository.thMiniApps.pendingCleanup(instanceId), []);
    assert.deepEqual(await fixture.repository.thMiniApps.liveArtifactDigests(instanceId), {
      projectDigests: [],
      manifestDigests: [manifestDigest("3"), manifestDigest("5")].sort(),
      frontendDigests: [frontend("3").digest, frontend("5").digest].sort(),
      backendDigests: [backend("4").digest, backend("6").digest].sort(),
    });
    assert.equal(
      fixture.database.client.prepare("SELECT COUNT(*) AS count FROM na_th_mini_app_revisions WHERE app_id = ?").get(deleted.id)?.count,
      0,
    );
  } finally {
    await fixture.close();
  }
});

test("th-mini-app openings, archive state, and events survive a node-agent restart", async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "task-handoff-th-mini-app-restart-"));
  const paths = nodeAgentStorePaths(dataDir);
  let reopened: ReturnType<typeof createNodeAgentRepository> | undefined;
  let reopenedDatabase: Awaited<ReturnType<typeof openNodeAgentDatabase>> | undefined;
  try {
    const firstDatabase = await openNodeAgentDatabase(paths);
    const first = createNodeAgentRepository(firstDatabase);
    const instanceId = seedInstance(firstDatabase.client);
    firstDatabase.client.prepare(`INSERT INTO na_stories
      (id, title, created_at, updated_at, max_idle_ai_sessions, next_document_sequence)
      VALUES ('story_restart', 'Restart', ?, ?, 5, 1)`).run(timestamp, timestamp);
    await first.thMiniApps.updateSettings(instanceId, { maxTemporaryApps: 2, temporaryIdleAfterMs: 60_000 });
    const opened = await first.thMiniApps.create({
      instanceId,
      storyId: "story_restart",
      name: "Open panel",
      manifestDigest: manifestDigest("1"),
      frontend: frontend("1"),
      backend: backend("2"),
    });
    const lease = await first.thMiniApps.acquireOpening(instanceId, opened.id, {
      clientRequestId: "restart-open",
      expectedRevision: opened.revision,
      frontendDigest: opened.frontend.digest,
    });
    const archived = await first.thMiniApps.create({
      instanceId,
      name: "Archived panel",
      retention: "saved",
      manifestDigest: manifestDigest("3"),
      frontend: frontend("3"),
      backend: backend("4"),
    });
    await first.thMiniApps.archive(instanceId, archived.id);
    firstDatabase.client.prepare("UPDATE na_th_mini_apps SET idle_since_at = ? WHERE id = ?")
      .run("2026-11-01T00:00:00.000Z", opened.id);
    await first.close();

    reopenedDatabase = await openNodeAgentDatabase(paths);
    reopened = createNodeAgentRepository(reopenedDatabase);
    reopenedDatabase.client.prepare("UPDATE na_th_mini_apps SET idle_since_at = ? WHERE id = ?")
      .run("2026-11-01T00:00:00.000Z", opened.id);
    const protectedByLease = await reopened.thMiniApps.reconcileRetention(new Date(Date.now() + 60_000).toISOString());
    assert.equal(protectedByLease.length, 0);
    assert.equal((await reopened.thMiniApps.get(instanceId, opened.id))?.status, "active");
    assert.equal((await reopened.thMiniApps.get(instanceId, opened.id))?.lastOpenedAt, lease.app.lastOpenedAt);
    assert.equal((await reopened.thMiniApps.get(instanceId, archived.id))?.status, "archived");

    await reopened.thMiniApps.releaseOpening(instanceId, opened.id, lease.leaseId);
    const archivedAfterLease = await reopened.thMiniApps.reconcileRetention(new Date(Date.now() + 5 * 60_000).toISOString());
    assert.deepEqual(archivedAfterLease.map((record) => record.id), [opened.id]);
    const page = await reopened.thMiniApps.eventsAfter(instanceId, 0);
    assert.deepEqual(page.events.map((event) => event.type), ["created", "updated", "created", "archived", "deleted"]);
    assert.equal(page.events.at(-1)?.revision, page.revision);
  } finally {
    await reopened?.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test("concurrent temporary creates and restores converge without deleting an open app", async () => {
  const fixture = await createStoryDatabaseFixture("task-handoff-th-mini-app-concurrent-");
  try {
    const instanceId = seedInstance(fixture.database.client);
    await fixture.repository.thMiniApps.updateSettings(instanceId, { maxTemporaryApps: 3, temporaryIdleAfterMs: null });
    const apps = await Promise.all([1, 2, 3].map((digit) => fixture.repository.thMiniApps.create({
      instanceId,
      name: `App ${digit}`,
      manifestDigest: manifestDigest(String(digit)),
      frontend: frontend(String(digit)),
      backend: backend(String(digit + 3)),
    })));
    for (const app of apps) await fixture.repository.thMiniApps.archive(instanceId, app.id);
    await fixture.repository.thMiniApps.updateSettings(instanceId, { maxTemporaryApps: 1 });

    const restored = await Promise.allSettled(apps.map((app) => fixture.repository.thMiniApps.restore(instanceId, app.id)));
    assert.equal(restored.every((result) => result.status === "fulfilled"), true, JSON.stringify(restored));
    await fixture.repository.thMiniApps.reconcileRetention();
    const afterRestore = await fixture.repository.thMiniApps.list(instanceId);
    assert.equal(afterRestore.filter((app) => app.status === "active").length, 1);

    const active = afterRestore.find((app) => app.status === "active")!;
    const lease = await fixture.repository.thMiniApps.acquireOpening(instanceId, active.id, {
      clientRequestId: "concurrent-open",
      expectedRevision: active.revision,
      frontendDigest: active.frontend.digest,
    });
    const created = await Promise.allSettled([4, 5].map((digit) => fixture.repository.thMiniApps.create({
      instanceId,
      name: `Concurrent ${digit}`,
      manifestDigest: manifestDigest(String(digit)),
      frontend: frontend(String(digit)),
      backend: backend(String(digit + 2)),
    })));
    assert.equal(created.filter((result) => result.status === "fulfilled").length, 2);
    assert.equal((await fixture.repository.thMiniApps.reconcileRetention()).length, 2);
    assert.equal((await fixture.repository.thMiniApps.get(instanceId, active.id))?.status, "active");
    assert.equal((await fixture.repository.thMiniApps.list(instanceId)).filter((app) => app.status === "active").length, 1);
    await fixture.repository.thMiniApps.releaseOpening(instanceId, active.id, lease.leaseId);
  } finally {
    await fixture.close();
  }
});

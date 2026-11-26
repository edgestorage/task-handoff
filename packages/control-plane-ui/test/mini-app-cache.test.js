import assert from "node:assert/strict";
import test from "node:test";

import { controlPlaneQueryKeys } from "../src/api/queryKeys.ts";
import {
  applyMiniAppChangeToSnapshot,
  applyMiniAppEventPage,
  applyMiniAppSettingsToSnapshot,
} from "../src/apps/control-plane/miniAppCache.ts";
import { createMiniAppSync } from "../src/apps/control-plane/miniAppSync.ts";

const frontend = {
  kind: "frontend",
  digest: `sha256:${"a".repeat(64)}`,
  manifestDigest: `sha256:${"b".repeat(64)}`,
  sizeBytes: 100,
  fileCount: 2,
};

function app(id, overrides = {}) {
  return {
    id,
    instanceId: "ins_1",
    name: id,
    revision: 1,
    stateRevision: 1,
    status: "active",
    frontend,
    idleSinceAt: "2026-11-26T00:00:00.000Z",
    createdAt: "2026-11-26T00:00:00.000Z",
    updatedAt: "2026-11-26T00:00:00.000Z",
    ...overrides,
  };
}

function snapshot(overrides = {}) {
  return {
    instanceId: "ins_1",
    revision: 1,
    apps: [app("mia_1")],
    settings: { maxActiveApps: 20, idleArchiveAfterMs: 60_000 },
    activeAppCount: 1,
    ...overrides,
  };
}

test("mini-app revisions apply contiguously and reject gaps", () => {
  const changed = app("mia_1", { name: "Renamed", updatedAt: "2026-11-26T00:01:00.000Z" });
  const applied = applyMiniAppChangeToSnapshot(snapshot(), {
    type: "updated",
    instanceId: "ins_1",
    appId: "mia_1",
    revision: 2,
    stateRevision: 2,
    app: changed,
  });
  assert.equal(applied.state, "applied");
  assert.equal(applied.snapshot.revision, 2);
  assert.equal(applied.snapshot.apps[0].name, "Renamed");

  assert.equal(applyMiniAppChangeToSnapshot(applied.snapshot, {
    type: "archived",
    instanceId: "ins_1",
    appId: "mia_1",
    revision: 2,
    stateRevision: 2,
    app: changed,
  }).state, "ignored");

  assert.equal(applyMiniAppChangeToSnapshot(applied.snapshot, {
    type: "deleted",
    instanceId: "ins_1",
    appId: "mia_1",
    revision: 4,
    stateRevision: 2,
  }).state, "gap");
});

test("mini-app event pages delete records and recompute active counts", () => {
  const applied = applyMiniAppEventPage(snapshot(), [
    {
      type: "created",
      instanceId: "ins_1",
      appId: "mia_2",
      revision: 2,
      stateRevision: 2,
      app: app("mia_2", { stateRevision: 2, updatedAt: "2026-11-26T00:01:00.000Z" }),
    },
    {
      type: "deleted",
      instanceId: "ins_1",
      appId: "mia_1",
      revision: 3,
      stateRevision: 2,
    },
  ]);
  assert.equal(applied.state, "applied");
  assert.deepEqual(applied.snapshot.apps.map((entry) => entry.id), ["mia_2"]);
  assert.equal(applied.snapshot.revision, 3);
  assert.equal(applied.snapshot.activeAppCount, 1);
});

test("mini-app settings updates merge into the authoritative snapshot", () => {
  assert.deepEqual(applyMiniAppSettingsToSnapshot(snapshot(), { maxActiveApps: 5 }).settings, {
    maxActiveApps: 5,
    idleArchiveAfterMs: 60_000,
  });
});

function memoryQueryStore(initial) {
  const values = new Map();
  if (initial) values.set(JSON.stringify(controlPlaneQueryKeys.miniApps(initial.instanceId)), initial);
  return {
    getQueryData(key) { return values.get(JSON.stringify(key)); },
    setQueryData(key, value) { values.set(JSON.stringify(key), value); },
  };
}

test("mini-app sync replays an HTTP revision gap and recovers snapshot signals", async () => {
  const initial = snapshot();
  const queryClient = memoryQueryStore(initial);
  const eventCalls = [];
  let snapshotCalls = 0;
  const api = {
    async snapshot() {
      snapshotCalls += 1;
      return snapshot({
        revision: 9,
        apps: [app("mia_1", { name: "Snapshot nine" })],
        settings: { maxActiveApps: 8, idleArchiveAfterMs: 120_000 },
      });
    },
    async events(_instanceId, after) {
      eventCalls.push(after);
      if (after >= 4) return { instanceId: "ins_1", revision: 9, resetRequired: false, events: [] };
      return {
        instanceId: "ins_1",
        revision: 4,
        resetRequired: false,
        events: [
          { type: "updated", instanceId: "ins_1", appId: "mia_1", revision: 2, stateRevision: 2, app: app("mia_1", { name: "Two", updatedAt: "2026-11-26T00:01:00.000Z" }) },
          { type: "updated", instanceId: "ins_1", appId: "mia_1", revision: 3, stateRevision: 3, app: app("mia_1", { name: "Three", updatedAt: "2026-11-26T00:02:00.000Z" }) },
          { type: "updated", instanceId: "ins_1", appId: "mia_1", revision: 4, stateRevision: 4, app: app("mia_1", { name: "Four", updatedAt: "2026-11-26T00:03:00.000Z" }) },
        ],
      };
    },
    async updateSettings() { return { maxActiveApps: 7, idleArchiveAfterMs: null }; },
  };
  const sync = createMiniAppSync({ queryClient, api });

  assert.equal(sync.applyEvent({
    type: "updated",
    instanceId: "ins_1",
    appId: "mia_1",
    revision: 3,
    stateRevision: 3,
    app: app("mia_1", { name: "Skipped", updatedAt: "2026-11-26T00:02:00.000Z" }),
  }), true);
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(eventCalls, [1]);
  assert.equal(queryClient.getQueryData(controlPlaneQueryKeys.miniApps("ins_1")).apps[0].name, "Four");

  assert.equal(sync.applyEvent({ type: "mini-app.snapshot-changed", instanceId: "ins_1", revision: 9 }), true);
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(eventCalls, [1]);
  assert.equal(snapshotCalls, 1);
  assert.equal(queryClient.getQueryData(controlPlaneQueryKeys.miniApps("ins_1")).apps[0].name, "Snapshot nine");

  await sync.updateSettings("ins_1", { maxActiveApps: 7 });
  const updated = queryClient.getQueryData(controlPlaneQueryKeys.miniApps("ins_1"));
  assert.equal(updated.settings.maxActiveApps, 7);
  assert.equal(updated.settings.idleArchiveAfterMs, null);
});

test("mini-app sync leaves unloaded instances to the query-domain fallback", () => {
  const sync = createMiniAppSync({
    queryClient: memoryQueryStore(),
    api: { snapshot: async () => snapshot(), events: async () => ({ instanceId: "ins_1", revision: 0, events: [], resetRequired: false }), updateSettings: async () => snapshot().settings },
  });
  assert.equal(sync.applyEvent({
    type: "updated",
    instanceId: "ins_1",
    appId: "mia_1",
    revision: 2,
    stateRevision: 2,
    app: app("mia_1"),
  }), false);
});

test("mini-app snapshot signals refresh even when the revision did not change", async () => {
  const initial = snapshot({ revision: 3 });
  const queryClient = memoryQueryStore(initial);
  let snapshotCalls = 0;
  const sync = createMiniAppSync({
    queryClient,
    api: {
      async snapshot() {
        snapshotCalls += 1;
        return snapshot({
          revision: 3,
          settings: { maxActiveApps: 9, idleArchiveAfterMs: null },
        });
      },
      async events() {
        throw new Error("events must not be requested for a forced snapshot");
      },
      async updateSettings() { return initial.settings; },
    },
  });

  assert.equal(sync.applyEvent({ type: "mini-app.snapshot-changed", instanceId: "ins_1", revision: 3 }), true);
  await new Promise((resolve) => setTimeout(resolve, 0));

  assert.equal(snapshotCalls, 1);
  const updated = queryClient.getQueryData(controlPlaneQueryKeys.miniApps("ins_1"));
  assert.equal(updated.revision, 3);
  assert.deepEqual(updated.settings, { maxActiveApps: 9, idleArchiveAfterMs: null });
});

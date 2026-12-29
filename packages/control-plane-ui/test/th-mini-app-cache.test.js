import assert from "node:assert/strict";
import test from "node:test";

import { controlPlaneQueryKeys } from "../src/api/queryKeys.ts";
import {
  applyThMiniAppChangeToSnapshot,
  applyThMiniAppEventPage,
  applyThMiniAppSettingsToSnapshot,
} from "@task-handoff/control-plane-client";
import { createThMiniAppSync } from "../src/apps/control-plane/thMiniAppSync.ts";

const frontend = {
  kind: "frontend",
  digest: `sha256:${"a".repeat(64)}`,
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
    retention: "temporary",
    status: "active",
    frontend,
    hasBackend: false,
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
    settings: { maxTemporaryApps: 20, temporaryIdleAfterMs: 60_000 },
    temporaryAppCount: 1,
    ...overrides,
  };
}

test("th-mini-app revisions apply contiguously and reject gaps", () => {
  const changed = app("mia_1", { name: "Renamed", updatedAt: "2026-11-26T00:01:00.000Z" });
  const applied = applyThMiniAppChangeToSnapshot(snapshot(), {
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

  assert.equal(applyThMiniAppChangeToSnapshot(applied.snapshot, {
    type: "archived",
    instanceId: "ins_1",
    appId: "mia_1",
    revision: 2,
    stateRevision: 2,
    app: changed,
  }).state, "ignored");

  assert.equal(applyThMiniAppChangeToSnapshot(applied.snapshot, {
    type: "deleted",
    instanceId: "ins_1",
    appId: "mia_1",
    revision: 4,
    stateRevision: 2,
  }).state, "gap");
});

test("th-mini-app event pages delete records and recompute active counts", () => {
  const applied = applyThMiniAppEventPage(snapshot(), [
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
  assert.equal(applied.snapshot.temporaryAppCount, 1);
});

test("th-mini-app settings updates merge into the authoritative snapshot", () => {
  assert.deepEqual(applyThMiniAppSettingsToSnapshot(snapshot(), { maxTemporaryApps: 5 }).settings, {
    maxTemporaryApps: 5,
    temporaryIdleAfterMs: 60_000,
  });
});

function memoryQueryStore(initial) {
  const values = new Map();
  if (initial) values.set(JSON.stringify(controlPlaneQueryKeys.thMiniApps(initial.instanceId)), initial);
  return {
    getQueryData(key) { return values.get(JSON.stringify(key)); },
    setQueryData(key, value) { values.set(JSON.stringify(key), value); },
  };
}

test("th-mini-app sync replays an HTTP revision gap and recovers snapshot signals", async () => {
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
        settings: { maxTemporaryApps: 8, temporaryIdleAfterMs: 120_000 },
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
    async updateSettings() { return { maxTemporaryApps: 7, temporaryIdleAfterMs: null }; },
  };
  const sync = createThMiniAppSync({ queryClient, api });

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
  assert.equal(queryClient.getQueryData(controlPlaneQueryKeys.thMiniApps("ins_1")).apps[0].name, "Four");

  assert.equal(sync.applyEvent({ type: "th-mini-app.snapshot-changed", instanceId: "ins_1", revision: 9 }), true);
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(eventCalls, [1]);
  assert.equal(snapshotCalls, 1);
  assert.equal(queryClient.getQueryData(controlPlaneQueryKeys.thMiniApps("ins_1")).apps[0].name, "Snapshot nine");

  await sync.updateSettings("ins_1", { maxTemporaryApps: 7 });
  const updated = queryClient.getQueryData(controlPlaneQueryKeys.thMiniApps("ins_1"));
  assert.equal(updated.settings.maxTemporaryApps, 7);
  assert.equal(updated.settings.temporaryIdleAfterMs, null);
});

test("th-mini-app sync leaves unloaded instances to the query-domain fallback", () => {
  const sync = createThMiniAppSync({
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

test("th-mini-app snapshot signals refresh even when the revision did not change", async () => {
  const initial = snapshot({ revision: 3 });
  const queryClient = memoryQueryStore(initial);
  let snapshotCalls = 0;
  const sync = createThMiniAppSync({
    queryClient,
    api: {
      async snapshot() {
        snapshotCalls += 1;
        return snapshot({
          revision: 3,
          settings: { maxTemporaryApps: 9, temporaryIdleAfterMs: null },
        });
      },
      async events() {
        throw new Error("events must not be requested for a forced snapshot");
      },
      async updateSettings() { return initial.settings; },
    },
  });

  assert.equal(sync.applyEvent({ type: "th-mini-app.snapshot-changed", instanceId: "ins_1", revision: 3 }), true);
  await new Promise((resolve) => setTimeout(resolve, 0));

  assert.equal(snapshotCalls, 1);
  const updated = queryClient.getQueryData(controlPlaneQueryKeys.thMiniApps("ins_1"));
  assert.equal(updated.revision, 3);
  assert.deepEqual(updated.settings, { maxTemporaryApps: 9, temporaryIdleAfterMs: null });
});

import assert from "node:assert/strict";
import test from "node:test";

import {
  createThMiniAppStoreSync,
  parseThMiniAppStoreChanged,
  shouldRefreshThMiniAppStoreSnapshot,
} from "../src/apps/control-plane/thMiniAppStoreSync.ts";

function snapshot(revision) {
  return {
    catalogRevision: revision,
    generatedAt: "2026-12-18T00:00:00.000Z",
    defaultLanguage: "en-US",
    sources: [],
    candidates: [],
  };
}

function changed(revision) {
  return { type: "th-mini-app-catalog.changed", catalogRevision: revision };
}

test("th-mini-app catalog events parse strictly by type and revision", () => {
  assert.deepEqual(parseThMiniAppStoreChanged(changed(7)), changed(7));
  assert.equal(parseThMiniAppStoreChanged({ type: "th-mini-app.changed", catalogRevision: 7 }), undefined);
  assert.equal(parseThMiniAppStoreChanged({ type: "th-mini-app-catalog.changed", catalogRevision: -1 }), undefined);
  assert.equal(shouldRefreshThMiniAppStoreSnapshot(undefined, 8), false);
  assert.equal(shouldRefreshThMiniAppStoreSnapshot(7, 8), true);
  assert.equal(shouldRefreshThMiniAppStoreSnapshot(8, 8), false);
});

test("th-mini-app catalog events wait for the first snapshot load and then verify over HTTP", async () => {
  const calls = [];
  const received = [];
  const sync = createThMiniAppStoreSync({
    api: {
      async storeCatalog() {
        calls.push("snapshot");
        return snapshot(calls.length === 1 ? 5 : 8);
      },
    },
    onSnapshot: (value) => received.push(value.catalogRevision),
  });

  assert.equal(sync.applyEvent(changed(5)), true);
  assert.equal(calls.length, 0);
  assert.equal(received.length, 0);

  const first = await sync.load();
  assert.equal(first.catalogRevision, 5);
  assert.deepEqual(calls, ["snapshot"]);
  assert.deepEqual(received, [5]);

  assert.equal(sync.applyEvent(changed(8)), true);
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(calls, ["snapshot", "snapshot"]);
  assert.equal(sync.snapshot().catalogRevision, 8);
  assert.deepEqual(received, [5, 8]);

  assert.equal(sync.applyEvent({ type: "th-mini-app-catalog.changed", catalogRevision: 8 }), true);
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(calls.length, 2);
  assert.equal(sync.applyEvent({ type: "unexpected", catalogRevision: 9 }), false);
});

test("th-mini-app catalog sync ignores stale snapshots and coalesces concurrent refreshes", async () => {
  let resolveSecond;
  let calls = 0;
  const received = [];
  const sync = createThMiniAppStoreSync({
    api: {
      async storeCatalog() {
        calls += 1;
        if (calls === 1) return snapshot(4);
        return new Promise((resolve) => { resolveSecond = resolve; });
      },
    },
    onSnapshot: (value) => received.push(value.catalogRevision),
  });

  await sync.load();
  const firstRefresh = sync.refresh();
  const secondRefresh = sync.refresh();
  assert.equal(firstRefresh, secondRefresh);
  assert.equal(calls, 2);

  const stale = sync.applySnapshot(snapshot(2));
  assert.equal(stale.catalogRevision, 4);
  assert.deepEqual(received, [4]);

  resolveSecond(snapshot(6));
  const refreshed = await firstRefresh;
  assert.equal(refreshed.catalogRevision, 6);
  assert.equal(sync.snapshot().catalogRevision, 6);
  assert.deepEqual(received, [4, 6]);
});

test("th-mini-app catalog reconnect recovery refreshes only loaded snapshots", async () => {
  let calls = 0;
  const sync = createThMiniAppStoreSync({
    api: {
      async storeCatalog() {
        calls += 1;
        return snapshot(calls);
      },
    },
  });

  await sync.recoverOpen();
  assert.equal(calls, 0);
  await sync.load();
  assert.equal(calls, 1);
  await sync.recoverOpen();
  assert.equal(calls, 2);
  assert.equal(sync.snapshot().catalogRevision, 2);
});

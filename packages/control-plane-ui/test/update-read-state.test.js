import assert from "node:assert/strict";
import { test } from "node:test";
import { effectScope, ref } from "vue";
import { useUpdateReadState } from "../src/apps/control-plane/updates/useUpdateReadState.ts";

const summary = (streamId, revision, available, availabilityRevision = revision) => ({
  streamId,
  revision,
  channel: "stable",
  available,
  availabilityRevision,
  active: 0,
  canCheck: true,
});

const desktop = (phase, availableVersion, currentVersion = "1.0") => ({
  phase,
  currentVersion,
  availableVersion,
  channel: "stable",
  silentDownload: false,
  capabilities: { check: true, download: true, install: true },
  releaseUrl: "https://example.test/releases",
});

function memoryStorage() {
  const values = new Map();
  return {
    values,
    storage: {
      getItem: (key) => values.get(key) ?? null,
      setItem: (key, value) => { values.set(key, value); },
    },
  };
}

function fixture(t, initialScope = "user:1", memory = memoryStorage()) {
  const scope = ref(initialScope);
  const summaryRef = ref();
  const open = ref(false);
  const desktopRef = ref();
  const effect = effectScope();
  t.after(() => effect.stop());
  const state = effect.run(() => useUpdateReadState({
    scope, summary: summaryRef, open, desktop: desktopRef, storage: memory.storage,
  }));
  return { scope, summaryRef, open, desktopRef, values: memory.values, storage: memory.storage, state };
}

test("opening the update center marks the current availability generation as read", (t) => {
  const { scope, summaryRef, open, state } = fixture(t);
  summaryRef.value = summary("view", 1, 3);
  assert.equal(state.unreadAvailable.value, 3);

  open.value = true;
  assert.equal(state.unreadAvailable.value, 0);
  open.value = false;
  summaryRef.value = summary("view", 1, 3);
  assert.equal(state.unreadAvailable.value, 0);

  summaryRef.value = summary("view", 2, 4, 2);
  assert.equal(state.unreadAvailable.value, 4);
  open.value = true;
  assert.equal(state.unreadAvailable.value, 0);

  scope.value = "user:2";
  assert.equal(state.unreadAvailable.value, 4);
});

test("the read watermark survives a new composable instance", (t) => {
  const memory = memoryStorage();
  const first = fixture(t, "user:1", memory);
  first.summaryRef.value = summary("view", 1, 3);
  first.open.value = true;
  assert.equal(first.state.unreadAvailable.value, 0);

  const second = fixture(t, "user:1", memory);
  second.summaryRef.value = summary("view", 1, 3);
  assert.equal(second.state.unreadAvailable.value, 0);
  second.summaryRef.value = summary("view", 2, 4, 2);
  assert.equal(second.state.unreadAvailable.value, 4);
});

test("older control planes without an availability watermark never hide updates", (t) => {
  const { summaryRef, open, state } = fixture(t);
  summaryRef.value = { ...summary("view", 1, 2), availabilityRevision: undefined };
  assert.equal(state.unreadAvailable.value, 2);
  open.value = true;
  assert.equal(state.unreadAvailable.value, 2);
});

test("malformed or unavailable local state fails open", (t) => {
  const { values, summaryRef, state } = fixture(t);
  values.set("task-handoff:update-center-read:v1:user:1", "{");
  summaryRef.value = summary("view", 1, 2);
  assert.equal(state.unreadAvailable.value, 2);
});

test("desktop availability is acknowledged separately from progressed updates", (t) => {
  const { desktopRef, open, state } = fixture(t);
  desktopRef.value = desktop("available", "2.0");
  assert.equal(state.unreadDesktopAvailable.value, 1);
  open.value = true;
  assert.equal(state.unreadDesktopAvailable.value, 0);

  open.value = false;
  desktopRef.value = desktop("available", "3.0");
  assert.equal(state.unreadDesktopAvailable.value, 1);
  desktopRef.value = desktop("downloaded", "3.0");
  assert.equal(state.unreadDesktopAvailable.value, 0);
});

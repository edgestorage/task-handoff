import assert from "node:assert/strict";
import test from "node:test";
import { ref } from "vue";
import { homeAppDockKey, useHomeAppDock } from "../src/apps/control-plane/ai-board/useHomeAppDock.ts";

function fixture(shared = new Map()) {
  const key = ref("app-a");
  const sessions = ref([{ id: "source" }, { id: "other" }, { id: "side", lineage: { kind: "side-chat" } }]);
  const dock = useHomeAppDock({
    key: () => key.value,
    sessions: () => sessions.value,
    source: () => "source",
    storage: () => ({ getItem: (name) => shared.get(name) ?? null, setItem: (name, id) => shared.set(name, id) }),
  });
  return { key, sessions, dock };
}

test("Story and folder creation defaults stay on their own App and reset on ordinary creation", () => {
  const { key, dock } = fixture();
  const defaults = { storyId: "story-a", cwdFolderId: "folder", agent: "agent" };
  dock.select("", defaults);
  assert.deepEqual(dock.creation.value, defaults);
  key.value = "app-b";
  assert.equal(dock.creation.value, undefined);
  key.value = "app-a";
  assert.deepEqual(dock.creation.value, defaults);
  dock.select("", {});
  assert.equal(dock.creation.value.storyId, undefined);
  dock.select("", defaults);
  dock.beginCreation()("other");
  assert.equal(dock.creation.value, undefined);
  assert.equal(dock.sessionId.value, "other");
});

test("App preferences follow browser pages rather than slots, scoped by owner and instance", () => {
  const page = (slot, pageKey) => ({ kind: "embedded-browser", key: slot, source: { pageKey } });
  const key = (tab) => homeAppDockKey("owner", "instance", tab);
  assert.equal(key(page("left", "page")), key(page("right", "page")));
  assert.notEqual(key(page("left", "page")), key(page("left", "another")));
  assert.equal(key(page("left", undefined)), undefined);
  const terminal = { kind: "terminal", key: "page" };
  assert.notEqual(key(terminal), key(page("left", "page")));
  assert.notEqual(key(terminal), homeAppDockKey("owner", "another", terminal));
  assert.notEqual(key(terminal), homeAppDockKey("another", "instance", terminal));
  for (const kind of ["ai", "status", "th-mini-app-catalog"]) assert.equal(key({ kind, key: "other" }), undefined);
});

test("main and standalone windows share explicit App choices without changing App ownership", () => {
  const shared = new Map();
  const main = fixture(shared);
  const standalone = fixture(shared);
  assert.equal(main.dock.sessionId.value, "source");
  main.dock.select("other");
  const [storageKey] = shared.keys();
  standalone.dock.onStorage({ key: storageKey });
  assert.equal(standalone.dock.sessionId.value, "other");
  standalone.dock.drawerOpen.value = true;
  standalone.key.value = "app-b";
  assert.equal(standalone.dock.drawerOpen.value, false);
  assert.equal(standalone.dock.sessionId.value, "source");
  standalone.dock.select("other");
  main.dock.select();
  standalone.dock.onStorage({ key: storageKey });
  assert.equal(standalone.dock.sessionId.value, "other");
  standalone.key.value = "app-a";
  assert.equal(standalone.dock.sessionId.value, undefined);
  assert.equal(fixture(shared).dock.sessionId.value, undefined);
});

test("only available sessions may be selected; missing snapshots never erase the preference", () => {
  const { sessions, dock } = fixture();
  dock.select("side");
  assert.equal(dock.sessionId.value, "source");
  dock.select("other");
  sessions.value = [{ id: "source" }];
  assert.equal(dock.sessionId.value, undefined);
  sessions.value.push({ id: "other" });
  assert.equal(dock.sessionId.value, "other");
});

test("creation belongs to its original App and only selects a session from the authoritative snapshot", () => {
  const { key, dock, sessions } = fixture();
  dock.select();
  const complete = dock.beginCreation();
  assert.equal(dock.pending.value, true);
  assert.equal(dock.beginCreation(), undefined);
  key.value = "app-b";
  assert.equal(dock.pending.value, false);
  complete("created");
  assert.equal(dock.sessionId.value, "source");
  key.value = "app-a";
  assert.equal(dock.sessionId.value, undefined);
  sessions.value.push({ id: "created" });
  assert.equal(dock.sessionId.value, "created");
});

test("creation failure permits retry and a later selection in another window wins", () => {
  const shared = new Map();
  const { dock } = fixture(shared);
  dock.select();
  dock.beginCreation()();
  assert.equal(dock.pending.value, false);
  const complete = dock.beginCreation();
  fixture(shared).dock.select("other");
  complete("created");
  assert.equal(dock.sessionId.value, "other");
});

test("returning to creation after selecting another chat supersedes the original request", () => {
  const { dock, sessions } = fixture();
  dock.select();
  const complete = dock.beginCreation();
  dock.select("other");
  dock.select();
  sessions.value.push({ id: "created" });
  complete("created");
  assert.equal(dock.pending.value, false);
  assert.equal(dock.sessionId.value, undefined);
});

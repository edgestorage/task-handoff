import assert from "node:assert/strict";
import test from "node:test";
import { computed, effectScope, nextTick, ref } from "vue";
import {
  activeStoryResourceKey,
  aiSessionResourceContextKey,
  closeStoryResourceTarget,
  instanceAppResourceRefs,
  parseStoryResourceKey,
  repositoryResource,
  storyBrowserSessionSelection,
  storyResourceKey,
  upsertAiSessionRepositoryResource,
} from "../src/apps/control-plane/story/storyResources.ts";
import { normalizeStoryResourceSidebarWidth, useStoryResourceSidebar } from "../src/apps/control-plane/story/useStoryResourceSidebar.ts";
import { storyResourceOverlayMaxWidth, storyResourcePanelWidth, storyResourceSidebarKeyboardWidth, storyResourceSidebarMaxWidth, storyResourceSidebarMode, storyResourceSidebarProportionalWidth } from "../src/apps/control-plane/story/storyResourceLayout.ts";

function instance(id, sessions = []) {
  return { id, apps: { sessions }, aiSessions: { sessions: [] } };
}

function tabState(context, compact = false) {
  const scope = effectScope();
  context.after(() => scope.stop());
  const aiSessionId = ref("ai-a");
  const instances = ref([instance("instance-a", ["first", "second", "third"].map((id) => ({ id })))]);
  const sidebar = scope.run(() => useStoryResourceSidebar({
    aiSessionId, instanceId: ref("instance-a"), instances, compactShellMode: ref(compact),
  }));
  const publish = (...keys) => { instances.value = [instance("instance-a", keys.map((id) => ({ id })))]; };
  const order = () => sidebar.resources.value.map((resource) => resource.sessionId ?? resource.kind);
  return { sidebar, aiSessionId, publish, order };
}

test("Story app changes keep drag order, select the next survivor and fall back to the last", (context) => {
  const { sidebar, publish, order } = tabState(context);
  const [first, second, third] = sidebar.resources.value;
  sidebar.reorder(storyResourceKey(third), storyResourceKey(second), "before");
  sidebar.select(third);
  publish("added", "second", "first", "third");
  assert.deepEqual(order(), ["first", "third", "second", "added"]);
  publish("first", "second", "added");
  assert.equal(sidebar.activeKey.value, storyResourceKey(second));
  publish("first", "second");
  assert.equal(sidebar.activeKey.value, storyResourceKey(second));
  publish("first");
  assert.equal(sidebar.activeKey.value, storyResourceKey(first));
});

test("Story appends mixed tabs opened in one turn and only direct closes return to the opener", (context) => {
  const { sidebar, order } = tabState(context);
  const [first, second, third] = sidebar.resources.value;
  sidebar.select(first);
  sidebar.openRemoteDesktop("instance-a", "ai-a");
  const desktop = sidebar.activeResource.value;
  sidebar.openThMiniApp("instance-a", "mini");
  assert.deepEqual(order(), ["first", "second", "third", "remote-desktop", "th-mini-app"]);
  sidebar.removeThMiniApp(sidebar.activeResource.value);
  assert.equal(sidebar.activeKey.value, storyResourceKey(desktop));
  sidebar.removeRemoteDesktop(desktop);
  assert.equal(sidebar.activeKey.value, storyResourceKey(first));
  sidebar.openRemoteDesktop("instance-a", "ai-a");
  sidebar.select(second);
  sidebar.select(desktop);
  sidebar.removeRemoteDesktop(desktop);
  assert.equal(sidebar.activeKey.value, storyResourceKey(third));
});

test("closing the Story new tab restores its own session's opener or the last surviving tab", (context) => {
  const { sidebar, aiSessionId, publish } = tabState(context);
  const [first, second, third] = sidebar.resources.value;
  sidebar.select(second);
  sidebar.activeKey.value = "";
  aiSessionId.value = "ai-b";
  sidebar.select(first);
  sidebar.activeKey.value = "";
  aiSessionId.value = "ai-a";
  sidebar.closeNewTab();
  assert.equal(sidebar.activeKey.value, storyResourceKey(second));
  sidebar.activeKey.value = "";
  publish("first", "third");
  assert.equal(sidebar.activeKey.value, "");
  sidebar.closeNewTab();
  assert.equal(sidebar.activeKey.value, storyResourceKey(third));
  aiSessionId.value = "ai-b";
  sidebar.closeNewTab();
  assert.equal(sidebar.activeKey.value, storyResourceKey(first));
});

test("the compact Story tab can open and dismiss a new tab without selecting a resource", (context) => {
  const { sidebar } = tabState(context, true);
  assert.equal(sidebar.storyTabActive.value, true);
  sidebar.activeKey.value = "";
  assert.equal(sidebar.storyTabActive.value, false);
  sidebar.closeNewTab();
  assert.equal(sidebar.storyTabActive.value, true);
});

test("a pending side chat keeps its position and return target when its key changes", (context) => {
  const { sidebar, order } = tabState(context);
  const [first] = sidebar.resources.value;
  const pending = sidebar.beginSideChat("instance-a", "ai-a");
  sidebar.openBrowser("instance-a");
  const browser = sidebar.activeResource.value;
  sidebar.completeSideChat(pending, "side-a");
  assert.deepEqual(order(), ["first", "second", "third", "side-chat", "embedded-browser"]);
  sidebar.removeBrowser(browser);
  assert.equal(sidebar.activeResource.value.sideChatSessionId, "side-a");
  sidebar.removeSideChat(sidebar.activeResource.value);
  assert.equal(sidebar.activeKey.value, storyResourceKey(first));
});

test("a launched app returns to the opener whether its snapshot or launch response arrives first", (context) => {
  const { sidebar, publish } = tabState(context);
  const [first] = sidebar.resources.value;
  for (const snapshotFirst of [true, false]) {
    sidebar.select(first);
    sidebar.activeKey.value = "";
    if (snapshotFirst) publish("terminal", "first", "second", "third");
    sidebar.focusApp("instance-a", "terminal", true);
    if (!snapshotFirst) {
      publish("first", "second", "third", "background");
      publish("terminal", "first", "second", "third", "background");
    }
    assert.equal(sidebar.activeResource.value.sessionId, "terminal");
    publish("first", "second", "third");
    assert.equal(sidebar.activeKey.value, storyResourceKey(first));
  }
});

function localStorageWindow() {
  const values = new Map();
  return {
    values,
    window: { localStorage: { getItem: (key) => values.get(key) ?? null, setItem: (key, value) => values.set(key, value) } },
  };
}

test("resource identity follows the authoritative owner for each resource kind", () => {
  const firstApp = { kind: "app-session", instanceId: "instance-a", sessionId: "same" };
  const secondApp = { ...firstApp, instanceId: "instance-b" };
  assert.notEqual(storyResourceKey(firstApp), storyResourceKey(secondApp));
  assert.deepEqual(parseStoryResourceKey(storyResourceKey(firstApp)), firstApp);

  const firstRepository = repositoryResource("ai-a", "instance-a", "ai-session", "repo", "files");
  const secondRepository = repositoryResource("ai-b", "instance-a", "ai-session", "repo", "files");
  assert.notEqual(storyResourceKey(firstRepository), storyResourceKey(secondRepository));

  const firstWorktree = repositoryResource("ai-a", "instance-a", "ai-session", "repo", "files", undefined, "worktree-a");
  const secondWorktree = repositoryResource("ai-a", "instance-a", "ai-session", "repo", "files", undefined, "worktree-b");
  assert.notEqual(storyResourceKey(firstRepository), storyResourceKey(firstWorktree));
  assert.notEqual(storyResourceKey(firstWorktree), storyResourceKey(secondWorktree));
  assert.deepEqual(parseStoryResourceKey(storyResourceKey(firstRepository)), firstRepository);
  assert.deepEqual(parseStoryResourceKey(storyResourceKey(firstWorktree)), firstWorktree);
  assert.deepEqual(parseStoryResourceKey(JSON.stringify(["ai-a", "instance-a", "repository", "ai-session", "repo", "files"])), firstRepository);

  const firstBrowser = { kind: "embedded-browser", aiSessionId: "ai-a", instanceId: "instance-a", browserTabId: "same" };
  const secondBrowser = { ...firstBrowser, aiSessionId: "ai-b" };
  assert.notEqual(storyResourceKey(firstBrowser), storyResourceKey(secondBrowser));
  assert.deepEqual(parseStoryResourceKey(storyResourceKey(firstBrowser)), firstBrowser);

  const firstThMiniApp = { kind: "th-mini-app", aiSessionId: "ai-a", instanceId: "instance-a", appId: "th-mini-app-a" };
  const secondThMiniApp = { ...firstThMiniApp, aiSessionId: "ai-b" };
  assert.notEqual(storyResourceKey(firstThMiniApp), storyResourceKey(secondThMiniApp));
  assert.deepEqual(parseStoryResourceKey(storyResourceKey(firstThMiniApp)), firstThMiniApp);

  const thMiniAppCatalog = { kind: "th-mini-app-catalog", aiSessionId: "ai-a", instanceId: "instance-a" };
  assert.deepEqual(parseStoryResourceKey(storyResourceKey(thMiniAppCatalog)), thMiniAppCatalog);
  assert.notEqual(storyResourceKey(thMiniAppCatalog), storyResourceKey(firstThMiniApp));
  assert.equal(parseStoryResourceKey("not-json"), undefined);
});
test("App resources project every authoritative session from only the current AI Session instance", () => {
  const instances = [
    instance("instance-a", [{ id: "a" }, { id: "shared" }]),
    instance("instance-b", [{ id: "b" }, { id: "shared" }]),
  ];
  assert.deepEqual(instanceAppResourceRefs("instance-a", instances), [
    { kind: "app-session", instanceId: "instance-a", sessionId: "a" },
    { kind: "app-session", instanceId: "instance-a", sessionId: "shared" },
  ]);
  assert.deepEqual(instanceAppResourceRefs("instance-b", instances), [
    { kind: "app-session", instanceId: "instance-b", sessionId: "b" },
    { kind: "app-session", instanceId: "instance-b", sessionId: "shared" },
  ]);
  assert.deepEqual(instanceAppResourceRefs("", instances), []);
});

test("repository pages coexist while file navigation updates one AI Session Files tab", () => {
  const files = repositoryResource("ai-a", "instance-a", "ai-session", "ai-a", "files", "first.ts");
  const review = repositoryResource("ai-a", "instance-a", "ai-session", "ai-a", "changes-review");
  const worktrees = repositoryResource("ai-a", "instance-a", "ai-session", "ai-a", "worktrees");
  let resources = upsertAiSessionRepositoryResource([], files);
  resources = upsertAiSessionRepositoryResource(resources, review);
  resources = upsertAiSessionRepositoryResource(resources, worktrees);
  resources = upsertAiSessionRepositoryResource(resources, repositoryResource("ai-a", "instance-a", "ai-session", "ai-a", "files", "second.ts"));
  assert.equal(resources.length, 3);
  assert.equal(resources[0].filePath, "second.ts");
  assert.equal(resources[0].fileRequestId, 2);
});

test("one AI Session keeps a separate repository tab per worktree", () => {
  const workspaceFiles = repositoryResource("ai-a", "instance-a", "ai-session", "ai-a", "files");
  const worktreeFiles = repositoryResource("ai-a", "instance-a", "ai-session", "ai-a", "files", "second.ts", "worktree-a");
  let resources = upsertAiSessionRepositoryResource([], workspaceFiles);
  resources = upsertAiSessionRepositoryResource(resources, worktreeFiles);
  assert.equal(resources.length, 2);
  resources = upsertAiSessionRepositoryResource(resources, repositoryResource("ai-a", "instance-a", "ai-session", "ai-a", "files", "workspace.ts"));
  assert.equal(resources.length, 2);
  assert.equal(resources[0].filePath, "workspace.ts");
  assert.equal(resources[1].filePath, "second.ts");
  assert.equal(resources[1].cwdFolderId, "worktree-a");
});

test("worktree tabs stay independent across selection and close", async () => {
  const storage = localStorageWindow();
  globalThis.window = storage.window;
  const scope = effectScope();
  const sidebar = scope.run(() => useStoryResourceSidebar({
    aiSessionId: computed(() => "ai-a"),
    instanceId: computed(() => "instance-a"),
    instances: computed(() => [instance("instance-a")]),
  }));
  assert.ok(sidebar);
  const workspaceFiles = repositoryResource("ai-a", "instance-a", "ai-session", "ai-a", "files");
  const worktreeFiles = repositoryResource("ai-a", "instance-a", "ai-session", "ai-a", "files", undefined, "worktree-a");
  sidebar.openRepository(workspaceFiles);
  sidebar.openRepository(worktreeFiles);
  await nextTick();
  assert.deepEqual(sidebar.resources.value.map(storyResourceKey), [storyResourceKey(workspaceFiles), storyResourceKey(worktreeFiles)]);
  assert.equal(sidebar.activeKey.value, storyResourceKey(worktreeFiles));

  sidebar.removeRepository(worktreeFiles);
  await nextTick();
  assert.deepEqual(sidebar.resources.value.map(storyResourceKey), [storyResourceKey(workspaceFiles)]);
  assert.equal(sidebar.activeKey.value, storyResourceKey(workspaceFiles));
  scope.stop();
  delete globalThis.window;
});

test("active selection falls back only within the current AI Session resource list", () => {
  const first = repositoryResource("ai-a", "instance-a", "ai-session", "ai-a", "files");
  const second = repositoryResource("ai-a", "instance-a", "ai-session", "ai-a", "worktrees");
  assert.equal(activeStoryResourceKey(storyResourceKey(second), [first, second]), storyResourceKey(second));
  assert.equal(activeStoryResourceKey(storyResourceKey({ kind: "app-session", instanceId: "instance-b", sessionId: "app" }), [first, second]), storyResourceKey(first));
  assert.equal(activeStoryResourceKey("", []), "");
  assert.equal(activeStoryResourceKey("", [first, second]), "");
});

test("explicitly opening the resource home preserves tabs and pending arrivals do not steal focus", async (context) => {
  globalThis.window = localStorageWindow().window;
  const scope = effectScope();
  context.after(() => { scope.stop(); delete globalThis.window; });
  const aiSessionId = ref("ai-a");
  const instances = ref([instance("instance-a", [{ id: "existing" }])]);
  const sidebar = scope.run(() => useStoryResourceSidebar({
    aiSessionId: computed(() => aiSessionId.value),
    instanceId: computed(() => "instance-a"),
    instances: computed(() => instances.value),
  }));
  const existingKey = sidebar.activeKey.value;
  sidebar.focusApp("instance-a", "pending");
  sidebar.activeKey.value = "";
  instances.value = [instance("instance-a", [{ id: "existing" }, { id: "pending" }])];
  await nextTick();
  assert.equal(sidebar.activeResource.value, undefined);
  assert.equal(sidebar.resources.value.length, 2);

  aiSessionId.value = "ai-b";
  await nextTick();
  assert.equal(sidebar.activeKey.value, existingKey);
  aiSessionId.value = "ai-a";
  await nextTick();
  assert.equal(sidebar.activeKey.value, "");
  sidebar.activeKey.value = existingKey;
  assert.equal(sidebar.activeResource.value.sessionId, "existing");
});

test("sidebar width preferences are sanitized", () => {
  assert.equal(normalizeStoryResourceSidebarWidth("bad"), 420);
  assert.equal(normalizeStoryResourceSidebarWidth(100), 320);
  assert.equal(normalizeStoryResourceSidebarWidth(900), 900);
  assert.equal(normalizeStoryResourceSidebarWidth(512), 512);
});

test("inline and overlay widths use separate layout bounds", () => {
  assert.equal(storyResourceOverlayMaxWidth(900), 860);
  assert.equal(storyResourceOverlayMaxWidth(300), 260);
  assert.equal(storyResourcePanelWidth("overlay", 700, 900), 700);
  assert.equal(storyResourcePanelWidth("overlay", 900, 900), 860);
  assert.equal(storyResourcePanelWidth("overlay", 420, 0), 420);
  assert.equal(storyResourcePanelWidth("inline", 420, 900), 380);
  assert.equal(storyResourcePanelWidth("inline", 420, 1400), 420);
});

test("inline and overlay sidebar widths persist independently", async () => {
  const storage = localStorageWindow();
  storage.values.set("task-handoff.control-plane.story-resources.width", "512");
  globalThis.window = storage.window;
  const scope = effectScope();
  const sidebar = scope.run(() => useStoryResourceSidebar({
    aiSessionId: computed(() => "ai-a"),
    instanceId: computed(() => "instance-a"),
    instances: computed(() => [instance("instance-a")]),
  }));
  assert.ok(sidebar);
  assert.equal(sidebar.width.value, 512);
  assert.equal(sidebar.overlayWidth.value, 512);

  sidebar.width.value = 600;
  await nextTick();
  assert.equal(storage.values.get("task-handoff.control-plane.story-resources.width"), "600");
  assert.equal(storage.values.has("task-handoff.control-plane.story-resources.overlay-width"), false);

  sidebar.overlayWidth.value = 700;
  await nextTick();
  assert.equal(storage.values.get("task-handoff.control-plane.story-resources.overlay-width"), "700");
  assert.equal(sidebar.width.value, 600);
  scope.stop();
  delete globalThis.window;
});

test("sidebar layout switches by container width and keyboard resize stays bounded", () => {
  assert.equal(storyResourceSidebarMode(1200), "inline");
  assert.equal(storyResourceSidebarMode(919), "overlay");
  assert.equal(storyResourceSidebarMode(0), "inline");
  assert.equal(storyResourceSidebarMaxWidth(1400), 880);
  assert.equal(storyResourceSidebarMaxWidth(1000), 480);
  assert.equal(storyResourceSidebarMaxWidth(700), 320);
  assert.equal(storyResourceSidebarKeyboardWidth(420, "ArrowLeft", 880), 444);
  assert.equal(storyResourceSidebarKeyboardWidth(420, "ArrowRight", 880), 396);
  assert.equal(storyResourceSidebarKeyboardWidth(870, "ArrowLeft", 880), 880);
  assert.equal(storyResourceSidebarKeyboardWidth(320, "ArrowRight", 880), 320);
  assert.equal(storyResourceSidebarKeyboardWidth(420, "Enter", 720), 420);
});

test("an open sidebar follows container width proportionally within layout bounds", () => {
  assert.equal(storyResourceSidebarProportionalWidth(420, 1200, 1400), 580);
  assert.equal(storyResourceSidebarProportionalWidth(420, 1200, 1000), 320);
  assert.equal(storyResourceSidebarProportionalWidth(600, 1000, 1400), 880);
  assert.equal(storyResourceSidebarProportionalWidth(420, 1200, 700), 320);
  assert.equal(storyResourceSidebarProportionalWidth(512, 0, 1200), 512);
});

test("compact Story keeps the chosen fullscreen mode across sessions and restores each sidebar independently", async (context) => {
  const storage = localStorageWindow();
  const preference = "task-handoff.control-plane.story-resources.visible-by-ai-session";
  const saved = JSON.stringify({
    [aiSessionResourceContextKey("instance-a", "ai-a")]: true,
    [aiSessionResourceContextKey("instance-a", "ai-b")]: false,
  });
  storage.values.set(preference, saved);
  globalThis.window = storage.window;
  const scope = effectScope();
  context.after(() => { scope.stop(); delete globalThis.window; });
  const aiSessionId = ref("ai-a");
  const compact = ref(true);
  const sidebar = scope.run(() => useStoryResourceSidebar({
    aiSessionId: computed(() => aiSessionId.value),
    instanceId: computed(() => "instance-a"),
    instances: computed(() => [instance("instance-a", [{ id: "shared" }])]),
    compactShellMode: computed(() => compact.value),
  }));
  assert.equal(sidebar.fullscreen.value, true);
  assert.equal(sidebar.storyTabActive.value, true);
  assert.equal(sidebar.displayedResource.value, undefined);
  sidebar.toggleFullscreen();
  assert.equal(sidebar.fullscreen.value, false);
  assert.equal(sidebar.displayedResource.value.sessionId, "shared");
  sidebar.toggleFullscreen();
  assert.equal(sidebar.displayedResource.value.sessionId, "shared");

  aiSessionId.value = "ai-b";
  await nextTick();
  assert.equal(sidebar.fullscreen.value, true);
  assert.equal(sidebar.storyTabActive.value, true);
  assert.equal(sidebar.panelVisible.value, true);
  assert.equal(sidebar.visible.value, false);
  sidebar.focusApp("instance-a", "shared");
  assert.equal(sidebar.displayedResource.value.sessionId, "shared");
  sidebar.showStory();
  assert.equal(sidebar.displayedResource.value, undefined);
  sidebar.openBrowser("instance-a");
  assert.equal(sidebar.displayedResource.value.kind, "embedded-browser");
  sidebar.toggleFullscreen();
  assert.equal(sidebar.panelVisible.value, false);
  assert.equal(sidebar.displayedResource.value, undefined);
  sidebar.toggleFullscreen();
  assert.equal(sidebar.storyTabActive.value, true);
  sidebar.toggleFullscreen();
  aiSessionId.value = "ai-a";
  await nextTick();
  assert.equal(sidebar.fullscreen.value, false);
  assert.equal(sidebar.storyTabActive.value, false);
  assert.equal(sidebar.visible.value, true);
  assert.equal(sidebar.displayedResource.value.sessionId, "shared");
  aiSessionId.value = "";
  await nextTick();
  assert.equal(sidebar.panelVisible.value, false);
  aiSessionId.value = "ai-b";
  await nextTick();
  assert.equal(sidebar.fullscreen.value, false);
  assert.equal(sidebar.panelVisible.value, false);
  sidebar.toggleFullscreen();
  aiSessionId.value = "ai-a";
  await nextTick();
  assert.equal(sidebar.fullscreen.value, true);
  assert.equal(sidebar.storyTabActive.value, true);
  assert.equal(storage.values.get(preference), saved);
  compact.value = false;
  assert.equal(sidebar.fullscreen.value, false);
  assert.equal(sidebar.panelVisible.value, true);
  aiSessionId.value = "";
  compact.value = true;
  assert.equal(sidebar.fullscreen.value, false);
  assert.equal(sidebar.panelVisible.value, false);
});

test("fullscreen distinguishes an explicit new tab from closing the last resource", async (context) => {
  const scope = effectScope();
  context.after(() => scope.stop());
  const instances = ref([instance("instance-a")]);
  const sidebar = scope.run(() => useStoryResourceSidebar({
    aiSessionId: computed(() => "ai-a"),
    instanceId: computed(() => "instance-a"),
    instances: computed(() => instances.value),
    compactShellMode: computed(() => true),
  }));
  sidebar.openBrowser("instance-a");
  const browser = sidebar.activeResource.value;
  sidebar.activeKey.value = "";
  await nextTick();
  assert.equal(sidebar.storyTabActive.value, false);
  sidebar.activeKey.value = storyResourceKey(browser);
  await nextTick();
  sidebar.removeBrowser(browser);
  await nextTick();
  assert.equal(sidebar.storyTabActive.value, true);
  sidebar.activeKey.value = "";
  assert.equal(sidebar.storyTabActive.value, false);
  sidebar.collapse();
  assert.equal(sidebar.storyTabActive.value, true);
  sidebar.focusApp("instance-a", "pending");
  instances.value = [instance("instance-a", [{ id: "pending" }])];
  await nextTick();
  assert.equal(sidebar.displayedResource.value.sessionId, "pending");
  assert.equal(sidebar.visible.value, false);
});

test("controller shares instance Apps while isolating non-App and expanded state by AI Session", async () => {
  const storage = localStorageWindow();
  globalThis.window = storage.window;
  const aiSessionId = ref("ai-a");
  const instanceId = ref("instance-a");
  const appSessions = [{ id: "app-a" }, { id: "app-b" }];
  const instances = ref([instance("instance-a", appSessions), instance("instance-b", [{ id: "app-c" }])]);
  const scope = effectScope();
  const sidebar = scope.run(() => useStoryResourceSidebar({
    aiSessionId: computed(() => aiSessionId.value),
    instanceId: computed(() => instanceId.value),
    instances: computed(() => instances.value),
  }));
  assert.ok(sidebar);

  sidebar.openRepository(repositoryResource("ai-a", "instance-a", "ai-session", "ai-a", "files"));
  sidebar.visible.value = true;
  sidebar.width.value = 536;
  assert.deepEqual(sidebar.resources.value.map((resource) => resource.kind === "app-session" ? resource.sessionId : resource.aiSessionId), ["app-a", "app-b", "ai-a"]);

  instanceId.value = "instance-b";
  await nextTick();
  assert.deepEqual(sidebar.resources.value.map((resource) => resource.sessionId), ["app-c"]);
  assert.equal(sidebar.visible.value, false);
  assert.equal(sidebar.width.value, 536);

  instanceId.value = "instance-a";
  await nextTick();
  assert.equal(sidebar.visible.value, true);
  assert.deepEqual(sidebar.resources.value.map((resource) => resource.kind === "app-session" ? resource.sessionId : resource.page), ["app-a", "app-b", "files"]);

  aiSessionId.value = "ai-b";
  await nextTick();
  assert.deepEqual(sidebar.resources.value.map((resource) => resource.sessionId), ["app-a", "app-b"]);
  assert.equal(sidebar.visible.value, false);
  assert.equal(sidebar.width.value, 536);
  sidebar.visible.value = true;
  sidebar.openRepository(repositoryResource("ai-b", "instance-a", "ai-session", "ai-b", "worktrees"));

  aiSessionId.value = "ai-a";
  await nextTick();
  assert.deepEqual(sidebar.resources.value.map((resource) => resource.kind === "app-session" ? resource.sessionId : resource.page), ["app-a", "app-b", "files"]);
  assert.equal(sidebar.visible.value, true);

  aiSessionId.value = "ai-c";
  instanceId.value = "instance-b";
  await nextTick();
  assert.deepEqual(sidebar.resources.value.map((resource) => resource.sessionId), ["app-c"]);
  assert.equal(sidebar.visible.value, false);

  scope.stop();
  delete globalThis.window;
});

test("authoritative App removal updates every same-instance AI Session without removing repository tabs", async () => {
  const storage = localStorageWindow();
  globalThis.window = storage.window;
  const aiSessionId = ref("ai-a");
  const instanceId = ref("instance-a");
  const instances = ref([instance("instance-a", [{ id: "app-a" }, { id: "app-b" }])]);
  const scope = effectScope();
  const sidebar = scope.run(() => useStoryResourceSidebar({
    aiSessionId: computed(() => aiSessionId.value),
    instanceId: computed(() => instanceId.value),
    instances: computed(() => instances.value),
  }));
  assert.ok(sidebar);
  sidebar.openRepository(repositoryResource("ai-a", "instance-a", "ai-session", "ai-a", "changes-review"));

  instances.value = [instance("instance-a", [{ id: "app-b" }])];
  await nextTick();
  assert.deepEqual(sidebar.resources.value.map((resource) => [resource.kind, resource.sessionId]), [
    ["app-session", "app-b"],
    ["repository", "ai-a"],
  ]);

  aiSessionId.value = "ai-b";
  await nextTick();
  assert.deepEqual(sidebar.resources.value.map((resource) => [resource.kind, resource.sessionId]), [["app-session", "app-b"]]);
  scope.stop();
  delete globalThis.window;
});

test("App focus waits for the authoritative session projection", async () => {
  const storage = localStorageWindow();
  globalThis.window = storage.window;
  const instances = ref([instance("instance-a", [{ id: "app-a" }])]);
  const scope = effectScope();
  const sidebar = scope.run(() => useStoryResourceSidebar({
    aiSessionId: computed(() => "ai-a"),
    instanceId: computed(() => "instance-a"),
    instances: computed(() => instances.value),
  }));
  assert.ok(sidebar);

  sidebar.focusApp("instance-a", "app-b");
  assert.equal(sidebar.visible.value, true);
  assert.equal(sidebar.activeKey.value, storyResourceKey({ kind: "app-session", instanceId: "instance-a", sessionId: "app-a" }));

  instances.value = [instance("instance-a", [{ id: "app-a" }, { id: "app-b" }])];
  await nextTick();
  assert.equal(sidebar.activeKey.value, storyResourceKey({ kind: "app-session", instanceId: "instance-a", sessionId: "app-b" }));

  scope.stop();
  delete globalThis.window;
});

test("closing the last resource returns to the new tab without hiding the sidebar", async (context) => {
  const storage = localStorageWindow();
  globalThis.window = storage.window;
  const scope = effectScope();
  context.after(() => {
    scope.stop();
    delete globalThis.window;
  });
  const aiSessionId = ref("ai-a");
  const instances = ref([instance("instance-a")]);
  const sidebar = scope.run(() => useStoryResourceSidebar({
    aiSessionId: computed(() => aiSessionId.value),
    instanceId: computed(() => "instance-a"),
    instances: computed(() => instances.value),
  }));

  sidebar.visible.value = true;
  await nextTick();
  assert.equal(sidebar.visible.value, true);

  sidebar.openThMiniApp("instance-a", "th-mini-app-a");
  sidebar.openBrowser("instance-a");
  await nextTick();
  const [thMiniApp, browser] = sidebar.resources.value;
  sidebar.activeKey.value = "";
  await nextTick();
  assert.equal(sidebar.visible.value, true);
  assert.equal(sidebar.resources.value.length, 2);

  sidebar.removeThMiniApp(thMiniApp);
  await nextTick();
  assert.equal(sidebar.visible.value, true);
  assert.deepEqual(sidebar.resources.value, [browser]);

  aiSessionId.value = "ai-b";
  sidebar.visible.value = true;
  await nextTick();
  assert.equal(sidebar.visible.value, true);
  aiSessionId.value = "ai-a";
  await nextTick();
  sidebar.removeBrowser(browser);
  await nextTick();
  assert.equal(sidebar.visible.value, true);
  assert.equal(sidebar.activeKey.value, "");
  assert.deepEqual(sidebar.resources.value, []);

  sidebar.visible.value = true;
  await nextTick();
  assert.equal(sidebar.activeKey.value, "");
  assert.equal(sidebar.visible.value, true);
  instances.value = [instance("instance-a", [{ id: "app-a" }])];
  await nextTick();
  instances.value = [instance("instance-a")];
  await nextTick();
  assert.equal(sidebar.visible.value, true);
  assert.equal(sidebar.activeKey.value, "");
});

test("only explicit App close routes to the owning instance runtime", async () => {
  const calls = [];
  const actions = {
    stopAppSession: async (instanceId, sessionId) => calls.push(["stop", instanceId, sessionId]),
    closeRepository: (resource) => calls.push(["close-repository", resource.instanceId, resource.sessionId, resource.page]),
    closeEmbeddedBrowser: (resource) => calls.push(["close-browser", resource.instanceId, resource.browserTabId]),
    closeThMiniApp: (resource) => calls.push(["close-th-mini-app", resource.instanceId, resource.appId]),
    closeThMiniAppCatalog: (resource) => calls.push(["close-th-mini-app-catalog", resource.instanceId, resource.aiSessionId]),
  };
  await closeStoryResourceTarget({ kind: "app-session", instanceId: "instance-b", sessionId: "same" }, actions);
  await closeStoryResourceTarget(repositoryResource("ai-a", "instance-a", "ai-session", "same", "worktrees"), actions);
  await closeStoryResourceTarget({ kind: "embedded-browser", aiSessionId: "ai-a", instanceId: "instance-a", browserTabId: "browser-a" }, actions);
  await closeStoryResourceTarget({ kind: "th-mini-app", aiSessionId: "ai-a", instanceId: "instance-a", appId: "th-mini-app-a" }, actions);
  await closeStoryResourceTarget({ kind: "th-mini-app-catalog", aiSessionId: "ai-a", instanceId: "instance-a" }, actions);
  assert.deepEqual(calls, [
    ["stop", "instance-b", "same"],
    ["close-repository", "instance-a", "same", "worktrees"],
    ["close-browser", "instance-a", "browser-a"],
    ["close-th-mini-app", "instance-a", "th-mini-app-a"],
    ["close-th-mini-app-catalog", "instance-a", "ai-a"],
  ]);
});

test("the TH Mini App catalog is one session-scoped Story resource tab", async () => {
  const storage = localStorageWindow();
  globalThis.window = storage.window;
  const aiSessionId = ref("ai-a");
  const scope = effectScope();
  const sidebar = scope.run(() => useStoryResourceSidebar({
    aiSessionId: computed(() => aiSessionId.value),
    instanceId: computed(() => "instance-a"),
    instances: computed(() => [instance("instance-a")]),
  }));
  assert.ok(sidebar);
  sidebar.openThMiniAppCatalog("instance-a", "ai-a");
  sidebar.openThMiniAppCatalog("instance-a", "ai-a");
  await nextTick();
  assert.deepEqual(sidebar.resources.value, [{
    kind: "th-mini-app-catalog",
    aiSessionId: "ai-a",
    instanceId: "instance-a",
  }]);
  assert.equal(sidebar.visible.value, true);
  const catalogKey = sidebar.activeKey.value;

  sidebar.openThMiniApp("instance-a", "th-mini-app-a");
  await nextTick();
  assert.equal(sidebar.resources.value.length, 2);
  assert.equal(sidebar.activeKey.value, storyResourceKey({ kind: "th-mini-app", aiSessionId: "ai-a", instanceId: "instance-a", appId: "th-mini-app-a" }));

  aiSessionId.value = "ai-b";
  await nextTick();
  assert.deepEqual(sidebar.resources.value, []);
  aiSessionId.value = "ai-a";
  await nextTick();
  assert.equal(sidebar.resources.value.some((resource) => storyResourceKey(resource) === catalogKey), true);

  const catalog = sidebar.resources.value.find((resource) => resource.kind === "th-mini-app-catalog");
  sidebar.removeThMiniAppCatalog(catalog);
  await nextTick();
  assert.equal(sidebar.resources.value.some((resource) => resource.kind === "th-mini-app-catalog"), false);
  scope.stop();
  delete globalThis.window;
});

test("TH Mini Apps are session-scoped tabs that do not stop an App Session", async () => {
  const storage = localStorageWindow();
  globalThis.window = storage.window;
  const aiSessionId = ref("ai-a");
  const scope = effectScope();
  const sidebar = scope.run(() => useStoryResourceSidebar({
    aiSessionId: computed(() => aiSessionId.value),
    instanceId: computed(() => "instance-a"),
    instances: computed(() => [instance("instance-a")]),
  }));
  assert.ok(sidebar);
  sidebar.openThMiniApp("instance-a", "th-mini-app-a");
  sidebar.openThMiniApp("instance-a", "th-mini-app-a");
  await nextTick();
  assert.deepEqual(sidebar.resources.value, [{
    kind: "th-mini-app",
    aiSessionId: "ai-a",
    instanceId: "instance-a",
    appId: "th-mini-app-a",
  }]);
  assert.equal(sidebar.visible.value, true);

  aiSessionId.value = "ai-b";
  await nextTick();
  assert.deepEqual(sidebar.resources.value, []);
  aiSessionId.value = "ai-a";
  await nextTick();
  assert.equal(sidebar.resources.value.length, 1);

  const calls = [];
  await closeStoryResourceTarget(sidebar.resources.value[0], {
    stopAppSession: () => assert.fail("closing a TH Mini App must not stop an app session"),
    closeThMiniApp: (resource) => { calls.push(resource.appId); sidebar.removeThMiniApp(resource); },
  });
  await nextTick();
  assert.deepEqual(calls, ["th-mini-app-a"]);
  assert.deepEqual(sidebar.resources.value, []);
  scope.stop();
  delete globalThis.window;
});

test("browser resources survive AI Session switches and remain session scoped", async () => {
  const storage = localStorageWindow();
  globalThis.window = storage.window;
  const aiSessionId = ref("ai-a");
  const instanceId = ref("instance-a");
  const instances = ref([instance("instance-a")]);
  const scope = effectScope();
  const sidebar = scope.run(() => useStoryResourceSidebar({
    aiSessionId: computed(() => aiSessionId.value),
    instanceId: computed(() => instanceId.value),
    instances: computed(() => instances.value),
  }));
  assert.ok(sidebar);
  sidebar.openBrowser("instance-a", "https://example.com");
  const browser = sidebar.resources.value.find((resource) => resource.kind === "embedded-browser");
  assert.ok(browser);
  assert.equal(browser.initialUrl, "https://example.com");
  assert.equal(sidebar.visible.value, true);

  aiSessionId.value = "ai-b";
  await nextTick();
  assert.equal(sidebar.resources.value.some((resource) => resource.kind === "embedded-browser"), false);
  assert.equal(sidebar.allBrowserResources.value.length, 1);

  aiSessionId.value = "ai-a";
  await nextTick();
  assert.equal(sidebar.resources.value.some((resource) => resource.kind === "embedded-browser"), true);
  sidebar.removeBrowser(browser);
  assert.equal(sidebar.allBrowserResources.value.length, 0);
  scope.stop();
  delete globalThis.window;
});

test("Story browser pages open in a new resource while reusing the live page host", async () => {
  const storage = localStorageWindow();
  globalThis.window = storage.window;
  const scope = effectScope();
  const sidebar = scope.run(() => useStoryResourceSidebar({
    aiSessionId: computed(() => "ai-a"),
    instanceId: computed(() => "instance-a"),
    instances: computed(() => [instance("instance-a")]),
  }));
  assert.ok(sidebar);
  sidebar.openBrowser("instance-a", "https://example.com/a");
  sidebar.openBrowser("instance-a", "https://example.com/b");
  await nextTick();
  const resources = sidebar.allBrowserResources.value;
  assert.equal(resources.length, 2);
  const target = resources.find((resource) => resource.initialUrl === "https://example.com/a");
  const source = resources.find((resource) => resource.initialUrl === "https://example.com/b");
  assert.ok(target && source);
  const sourceKey = storyResourceKey(source);
  const movedPageKey = sidebar.browserPageKeyOf(source);

  const opened = sidebar.openBrowserPageForAiSession("instance-a", "ai-a", movedPageKey, {
    title: "Moved page",
    currentUrl: "https://example.com/b",
    status: "ready",
  });
  assert.ok(opened);
  await nextTick();

  const openedKey = storyResourceKey(opened);
  assert.equal(sidebar.browserPageKeyOf(opened), movedPageKey);
  assert.equal(opened.title, "Moved page");
  assert.equal(opened.currentUrl, "https://example.com/b");
  sidebar.removeBrowser(source);
  await nextTick();
  assert.equal(sidebar.allBrowserResources.value.some((resource) => storyResourceKey(resource) === sourceKey), false);
  const moved = sidebar.allBrowserResources.value.find((resource) => storyResourceKey(resource) === openedKey);
  assert.ok(moved);
  assert.equal(sidebar.browserPageKeyOf(moved), movedPageKey);
  assert.deepEqual(
    sidebar.browserPageSurfaces.value["instance-a"]?.map((page) => page.key).sort(),
    sidebar.allBrowserResources.value.map((resource) => sidebar.browserPageKeyOf(resource)).sort(),
  );
  scope.stop();
  delete globalThis.window;
});

test("a page opened by another AI Session lands in that Session without switching the current view", async () => {
  const storage = localStorageWindow();
  globalThis.window = storage.window;
  const aiSessionId = ref("ai-a");
  const scope = effectScope();
  const sidebar = scope.run(() => useStoryResourceSidebar({
    aiSessionId: computed(() => aiSessionId.value),
    instanceId: computed(() => "instance-a"),
    instances: computed(() => [instance("instance-a")]),
  }));
  assert.ok(sidebar);
  sidebar.openBrowserForAiSession("instance-a", "ai-a", "https://example.com/current");
  const current = sidebar.resources.value.find((resource) => resource.kind === "embedded-browser");
  assert.ok(current);
  const currentKey = sidebar.activeKey.value;

  sidebar.openBrowserForAiSession("instance-a", "ai-b", "https://example.com/background", {
    title: "Background",
    creationRef: "bcr_background",
  });
  assert.equal(sidebar.activeKey.value, currentKey);
  assert.equal(sidebar.resources.value.some((resource) => resource.kind === "embedded-browser" && resource.aiSessionId === "ai-b"), false);
  const background = sidebar.allBrowserResources.value.find((resource) => resource.aiSessionId === "ai-b");
  assert.ok(background);
  assert.equal(background.initialUrl, "https://example.com/background");
  assert.equal(background.creationRef, "bcr_background");

  aiSessionId.value = "ai-b";
  await nextTick();
  assert.equal(sidebar.resources.value.some((resource) => resource.aiSessionId === "ai-b" && resource.kind === "embedded-browser"), true);
  assert.equal(sidebar.activeKey.value, storyResourceKey(background));
  scope.stop();
  delete globalThis.window;
});

test("activating a page from another AI Session resolves that Session's Story owner", () => {
  const resource = {
    kind: "embedded-browser",
    aiSessionId: "ai-b",
    instanceId: "instance-a",
    browserTabId: "browser-b",
  };
  const instances = [{
    id: "instance-a",
    nodeId: "node-a",
    aiSessions: { sessions: [
      { id: "ai-a", storyId: "story-a" },
      { id: "ai-b", storyId: "story-b" },
    ] },
  }];

  assert.deepEqual(storyBrowserSessionSelection(resource, instances), {
    kind: "session",
    ownerNodeId: "node-a",
    storyId: "story-b",
    instanceId: "instance-a",
    sessionId: "ai-b",
  });
  assert.equal(storyBrowserSessionSelection({ ...resource, aiSessionId: "missing" }, instances), undefined);
  assert.equal(storyBrowserSessionSelection(resource, [{
    id: "instance-a",
    nodeId: "node-a",
    aiSessions: { sessions: [{ id: "ai-b" }] },
  }]), undefined);
});

test("a cross-session page becomes selectable after activation moves the Story context", async () => {
  const storage = localStorageWindow();
  globalThis.window = storage.window;
  const aiSessionId = ref("ai-a");
  const scope = effectScope();
  const sidebar = scope.run(() => useStoryResourceSidebar({
    aiSessionId: computed(() => aiSessionId.value),
    instanceId: computed(() => "instance-a"),
    instances: computed(() => [instance("instance-a")]),
  }));
  assert.ok(sidebar);
  sidebar.openBrowser("instance-a", "https://example.com/a");
  const first = sidebar.allBrowserResources.value.find((resource) => resource.initialUrl === "https://example.com/a");
  assert.ok(first);

  aiSessionId.value = "ai-b";
  await nextTick();
  sidebar.openBrowser("instance-a", "https://example.com/b");
  const second = sidebar.allBrowserResources.value.find((resource) => resource.initialUrl === "https://example.com/b");
  assert.ok(second);

  aiSessionId.value = "ai-a";
  await nextTick();
  const selection = storyBrowserSessionSelection(second, [{
    id: "instance-a",
    nodeId: "node-a",
    aiSessions: { sessions: [{ id: "ai-b", storyId: "story-b" }] },
  }]);
  assert.ok(selection);
  aiSessionId.value = selection.sessionId;
  await nextTick();
  sidebar.select(second);
  await nextTick();
  assert.equal(sidebar.activeKey.value, storyResourceKey(second));
  assert.notEqual(sidebar.activeKey.value, storyResourceKey(first));
  scope.stop();
  delete globalThis.window;
});

test("remote desktop is one session-scoped tab, repeated open focuses it and close only removes presentation", async () => {
  const storage = localStorageWindow();
  globalThis.window = storage.window;
  const scope = effectScope(), sessionId = ref("ai-a");
  const sidebar = scope.run(() => useStoryResourceSidebar({
    aiSessionId: computed(() => sessionId.value),
    instanceId: computed(() => "instance-a"),
    instances: computed(() => [instance("instance-a")]),
  }));
  const first = { kind: "remote-desktop", instanceId: "instance-a", aiSessionId: "ai-a" };
  assert.deepEqual(parseStoryResourceKey(storyResourceKey(first)), first);
  sidebar.openRemoteDesktop("instance-a", "ai-a");
  sidebar.openRemoteDesktop("instance-a", "ai-a");
  await nextTick();
  assert.deepEqual(sidebar.resources.value, [first]);
  assert.equal(sidebar.activeKey.value, storyResourceKey(first));
  assert.equal(sidebar.visible.value, true);
  sessionId.value = "ai-b";
  await nextTick();
  assert.deepEqual(sidebar.resources.value, []);
  sidebar.openRemoteDesktop("instance-b", "ai-b");
  sidebar.openRemoteDesktop("instance-a", "ai-a");
  assert.deepEqual(sidebar.resources.value, []);
  sidebar.openRemoteDesktop("instance-a", "ai-b");
  await nextTick();
  assert.equal(sidebar.resources.value[0].aiSessionId, "ai-b");
  const calls = [];
  await closeStoryResourceTarget(sidebar.resources.value[0], {
    stopAppSession: () => assert.fail("closing a desktop tab must not stop an app"),
    closeRemoteDesktop: resource => { calls.push(resource.aiSessionId); sidebar.removeRemoteDesktop(resource); },
  });
  await nextTick();
  assert.deepEqual(calls, ["ai-b"]);
  assert.deepEqual(sidebar.resources.value, []);
  sessionId.value = "ai-a";
  await nextTick();
  assert.deepEqual(sidebar.resources.value, [first]);
  sidebar.visible.value = false;
  await nextTick();
  assert.deepEqual(sidebar.resources.value, [first]);
  assert.equal(sidebar.allRemoteDesktopResources.value.length, 1);
  scope.stop();
  delete globalThis.window;
});

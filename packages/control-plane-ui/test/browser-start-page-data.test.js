import assert from "node:assert/strict";
import test from "node:test";
import { effectScope, nextTick, ref } from "vue";

class MemoryStorage {
  values = new Map();
  getItem(key) { return this.values.get(key) ?? null; }
  setItem(key, value) { this.values.set(key, value); }
}

class MemoryStorageEvent extends Event {
  constructor(type, data) {
    super(type);
    Object.assign(this, data);
  }
}

test("browser surfaces share v0.0.63 history and shortcuts for the selected instance", async (context) => {
  const storage = new MemoryStorage();
  const window = Object.assign(new EventTarget(), { localStorage: storage });
  const globals = { window, document: {}, Storage: MemoryStorage, StorageEvent: MemoryStorageEvent };
  for (const [key, value] of Object.entries(globals)) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, value });
    context.after(() => previous ? Object.defineProperty(globalThis, key, previous) : Reflect.deleteProperty(globalThis, key));
  }
  const { useBrowserStartPageData } = await import("../src/apps/control-plane/instance-detail/useBrowserStartPageData.ts");
  const { favoriteWebsiteKey, useStoryResourceFavorites } = await import("../src/apps/control-plane/story/useStoryResourceFavorites.ts");
  const instanceId = ref("instance-one");
  const storageKey = "taskhandoff.browser.start.instance-one";
  const pinned = { id: "docs", name: "Docs", url: "https://docs.example.com/" };
  const firstVisit = { title: "Docs", url: pinned.url, visitedAt: 1 };
  const nextVisit = { title: "Example", url: "https://example.com/", visitedAt: 2 };
  storage.setItem(storageKey, JSON.stringify({ pinned: [pinned], recent: [firstVisit, { url: "file:///private" }], ignored: true }));
  storage.setItem("taskhandoff.browser.start.instance-two", "{malformed");

  const scope = effectScope();
  context.after(() => scope.stop());
  const [browserTab, resourceHome] = scope.run(() => [useBrowserStartPageData("instance-one"), useBrowserStartPageData(instanceId)]);
  assert.deepEqual(resourceHome.recent.value, [firstVisit]);
  assert.deepEqual(browserTab.pinned.value, [pinned]);

  browserTab.update({ recent: [firstVisit, nextVisit] });
  await nextTick();
  assert.deepEqual(resourceHome.recent.value, [nextVisit, firstVisit]);
  assert.deepEqual(JSON.parse(storage.getItem(storageKey)), { pinned: [pinned], recent: [nextVisit, firstVisit] });

  instanceId.value = "instance-two";
  assert.deepEqual(resourceHome.pinned.value, []);
  assert.deepEqual(resourceHome.recent.value, []);
  browserTab.update({ recent: [] });
  assert.deepEqual(resourceHome.recent.value, []);
  instanceId.value = "instance-one";
  assert.deepEqual(resourceHome.recent.value, []);
  assert.deepEqual(resourceHome.pinned.value, [pinned]);

  const ownerId = ref("owner-one");
  const favorites = scope.run(() => useStoryResourceFavorites(instanceId, ownerId));
  assert.deepEqual(favorites.websites.value, [pinned]);
  favorites.toggleWebsite("docs.example.com", "Docs");
  await nextTick();
  assert.deepEqual(browserTab.pinned.value, []);
  favorites.toggleWebsite(nextVisit.url, nextVisit.title);
  await nextTick();
  assert.deepEqual(resourceHome.pinned.value.map(({ url, name }) => ({ url, name })), [{ url: nextVisit.url, name: nextVisit.title }]);
  for (const key of ["app:terminal", "th-mini-app:weather", "repository:files", "remote-desktop"]) {
    favorites.toggleShortcut(key);
    await nextTick();
  }
  const websiteKey = favoriteWebsiteKey(nextVisit.url);
  const legacyOrder = [websiteKey, "app:terminal", "th-mini-app:weather", "repository:files", "remote-desktop"];
  assert.deepEqual(favorites.orderedFavoriteKeys.value, legacyOrder);
  const browserDataBeforeReorder = storage.getItem(storageKey);
  favorites.moveFavorite(websiteKey, "th-mini-app:weather");
  await nextTick();
  favorites.moveFavorite("remote-desktop", "app:terminal");
  await nextTick();
  favorites.moveFavorite("unavailable", "app:terminal");
  await nextTick();
  favorites.moveFavorite("app:terminal", "unavailable");
  await nextTick();
  const customOrder = ["remote-desktop", "app:terminal", "th-mini-app:weather", websiteKey, "repository:files"];
  assert.deepEqual(favorites.orderedFavoriteKeys.value, customOrder);
  assert.equal(storage.getItem(storageKey), browserDataBeforeReorder);
  const reopened = scope.run(() => useStoryResourceFavorites(instanceId, ownerId));
  assert.deepEqual(reopened.orderedFavoriteKeys.value, customOrder);
  assert.deepEqual(reopened.shortcutKeys.value, ["app:terminal", "th-mini-app:weather", "repository:files", "remote-desktop"]);
  ownerId.value = "owner-two";
  assert.deepEqual(favorites.shortcutKeys.value, []);
  assert.deepEqual(favorites.orderedFavoriteKeys.value, [websiteKey]);
  ownerId.value = "owner-one";
  instanceId.value = "instance-two";
  assert.deepEqual(favorites.shortcutKeys.value, []);
  assert.deepEqual(favorites.websites.value, []);
  assert.deepEqual(favorites.orderedFavoriteKeys.value, []);
  instanceId.value = "instance-one";
  await nextTick();
  favorites.toggleShortcut("th-mini-app:weather");
  await nextTick();
  assert.deepEqual(reopened.shortcutKeys.value, ["app:terminal", "repository:files", "remote-desktop"]);
  assert.deepEqual(reopened.orderedFavoriteKeys.value, ["remote-desktop", "app:terminal", websiteKey, "repository:files"]);
  favorites.toggleShortcut("th-mini-app:weather");
  await nextTick();
  assert.deepEqual(reopened.orderedFavoriteKeys.value, ["remote-desktop", "app:terminal", websiteKey, "repository:files", "th-mini-app:weather"]);
});

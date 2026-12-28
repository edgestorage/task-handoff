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
  const nextVisit = { title: "Example", url: "https://example.com/", visitedAt: 2, faviconDataUrl: "data:image/png;base64,AAAA" };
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
  await nextTick();
  assert.equal(browserTab.togglePinned(nextVisit.url, nextVisit.title), "added");
  await nextTick();
  assert.equal(favorites.websiteUrls.value.has(nextVisit.url), true);
  assert.equal(browserTab.addPinned(nextVisit.url, "Duplicate"), "duplicate");
  assert.equal(browserTab.pinned.value.length, 2);
  assert.equal(browserTab.togglePinned(nextVisit.url, nextVisit.title), "removed");
  const full = Array.from({ length: 6 }, (_, index) => ({ id: `${index}`, name: `Page ${index}`, url: `https://example.org/${index}` }));
  browserTab.update({ pinned: full });
  assert.equal(browserTab.togglePinned(nextVisit.url, nextVisit.title), "full");
  assert.deepEqual(browserTab.pinned.value, full);
  browserTab.update({ pinned: [pinned] });
  await nextTick();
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

test("favicon snapshots decode only local image data and store a 32px PNG", async context => {
  const { snapshotBrowserFavicon } = await import("../src/apps/control-plane/shared/browserFavicon.ts");
  const source = "data:image/x-icon;base64,AQID";
  const png = "data:image/png;base64,AAAA";
  const remote = "https://cdn.example.com/favicon.ico";
  const drawn = [];
  const canvas = {
    getContext: () => ({ drawImage: (image, ...bounds) => drawn.push([image.src, ...bounds]) }),
    toDataURL: mime => { assert.equal(mime, "image/png"); return png; },
  };
  class Image {
    naturalWidth = 64;
    naturalHeight = 32;
    async decode() { assert.equal(this.src, source); }
  }
  for (const [key, value] of Object.entries({ Image, document: { createElement: () => canvas } })) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, value });
    context.after(() => previous ? Object.defineProperty(globalThis, key, previous) : Reflect.deleteProperty(globalThis, key));
  }
  assert.equal(await snapshotBrowserFavicon(remote, async () => source), png);
  assert.equal(await snapshotBrowserFavicon(source, () => assert.fail("inline icons must not fetch")), png);
  assert.equal(await snapshotBrowserFavicon(remote, () => undefined), undefined);
  assert.equal(await snapshotBrowserFavicon(remote, async () => remote), undefined);
  assert.deepEqual([canvas.width, canvas.height], [32, 32]);
  assert.deepEqual(drawn, [[source, 0, 8, 32, 16], [source, 0, 8, 32, 16]]);
});

test("visit icons follow load order without refreshing, crossing or recreating history entries", async () => {
  const { createBrowserVisitRecorder } = await import("../src/apps/control-plane/instance-detail/useBrowserStartPageData.ts");
  const { sanitizeBrowserStartPageData } = await import("../src/apps/control-plane/instance-detail/browserAddressSuggestions.ts");
  const recent = ref([]);
  const history = { recent, update: patch => { recent.value = sanitizeBrowserStartPageData(patch).recent; } };
  const firstUrl = "https://example.com/";
  const nextUrl = "https://next.example.com/";
  const firstIcon = "data:image/png;base64,AAAA";
  const nextIcon = "data:image/png;base64,BBBB";
  let enabled = true;
  const captures = [];
  const visits = createBrowserVisitRecorder(history, () => enabled, url => new Promise(resolve => captures.push({ url, resolve })));
  const early = visits.favicon("https://cdn.example.com/first.ico");
  captures[0].resolve(firstIcon);
  await early;
  visits.record(firstUrl, "First");
  const first = { ...recent.value[0] };
  assert.equal(first.faviconDataUrl, firstIcon);
  visits.reset();
  visits.record(nextUrl, "Second");
  const second = { ...recent.value[0] };
  const late = visits.favicon("https://cdn.example.com/second.ico");
  await visits.favicon("https://cdn.example.com/second.ico");
  assert.equal(captures.length, 2);
  visits.record(nextUrl, "Updated");
  captures[1].resolve(nextIcon);
  await late;
  assert.deepEqual(recent.value, [{ ...second, title: "Updated", faviconDataUrl: nextIcon }, first]);

  const stale = visits.favicon("https://cdn.example.com/stale.ico");
  visits.reset();
  visits.record(firstUrl, "Revisited");
  captures[2].resolve(nextIcon);
  await stale;
  assert.equal(recent.value[0].faviconDataUrl, firstIcon);
  const cleared = visits.favicon("https://cdn.example.com/current.ico");
  history.update({ recent: [] });
  captures[3].resolve(nextIcon);
  await cleared;
  visits.record(firstUrl, "Duplicate finish");
  assert.deepEqual(recent.value, []);
  visits.reset();
  enabled = false;
  visits.record(firstUrl, "Private");
  await visits.favicon("https://cdn.example.com/private.ico");
  assert.equal(captures.length, 4);
  assert.deepEqual(recent.value, []);
});

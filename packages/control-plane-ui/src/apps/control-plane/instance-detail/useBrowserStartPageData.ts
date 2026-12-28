import { useStorage } from "@vueuse/core";
import { computed, toValue, type MaybeRefOrGetter } from "vue";
import { createBrowserUuid } from "../../../lib/random-id.ts";
import { MAX_PINNED, sanitizeBrowserStartPageData, type BrowserStartPageData, type RecentBrowserPage } from "./browserAddressSuggestions.ts";

export function useBrowserStartPageData(instanceId: MaybeRefOrGetter<string>) {
  const data = useStorage<BrowserStartPageData>(() => `taskhandoff.browser.start.${toValue(instanceId)}`, { pinned: [], recent: [] }, undefined, {
    writeDefaults: false,
    flush: "sync",
    shallow: true,
    onError: () => undefined,
    serializer: {
      read(raw) {
        try { return sanitizeBrowserStartPageData(JSON.parse(raw)); }
        catch { return { pinned: [], recent: [] }; }
      },
      write: JSON.stringify,
    },
  });

  function update(patch: Partial<BrowserStartPageData>) {
    data.value = sanitizeBrowserStartPageData({ ...data.value, ...patch });
  }

  function addPinned(url: string, title: string) {
    const { pinned } = data.value;
    if (pinned.some(item => item.url === url)) return "duplicate";
    if (pinned.length >= MAX_PINNED) return "full";
    update({ pinned: [...pinned, { id: createBrowserUuid(), name: title.trim() || url, url }] });
    return "added";
  }

  return {
    pinned: computed(() => data.value.pinned),
    recent: computed(() => data.value.recent),
    update,
    addPinned,
    togglePinned(url: string, title: string) {
      const result = addPinned(url, title);
      if (result !== "duplicate") return result;
      update({ pinned: data.value.pinned.filter(item => item.url !== url) });
      return "removed";
    },
  };
}

export function createBrowserVisitRecorder(
  history: ReturnType<typeof useBrowserStartPageData>,
  enabled: () => boolean,
  snapshot: (url: string) => Promise<string | undefined>,
) {
  let visit: RecentBrowserPage | undefined;
  let icon: { url: string; data?: string } | undefined;

  function currentEntry() {
    return history.recent.value.find(item => item.url === visit?.url && item.visitedAt === visit.visitedAt);
  }

  return {
    reset() {
      visit = undefined;
      icon = undefined;
    },
    record(url: string, title: string) {
      if (!enabled()) return;
      const recent = history.recent.value;
      if (visit?.url === url) {
        const entry = currentEntry();
        if (entry && entry.title !== title) history.update({ recent: recent.map(item => item === entry ? { ...item, title } : item) });
        return;
      }
      const previous = recent.find(item => item.url === url);
      visit = { url, title, visitedAt: Date.now(), faviconDataUrl: icon?.data ?? previous?.faviconDataUrl };
      history.update({ recent: [visit, ...recent.filter(item => item.url !== url)] });
    },
    async favicon(url: string) {
      if (!enabled() || icon?.url === url) return;
      if (!url) { icon = undefined; return; }
      if (visit && !currentEntry()) return;
      const pending = { url };
      icon = pending;
      const data = await snapshot(url).catch(() => undefined);
      if (!data || icon !== pending || !enabled()) return;
      icon.data = data;
      const entry = currentEntry();
      if (!entry || entry.faviconDataUrl === data) return;
      history.update({ recent: history.recent.value.map(item => item === entry ? { ...item, faviconDataUrl: data } : item) });
    },
  };
}

import { useStorage } from "@vueuse/core";
import { computed, toValue, type MaybeRefOrGetter } from "vue";
import { sanitizeBrowserStartPageData, type BrowserStartPageData } from "./browserAddressSuggestions.ts";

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

  return {
    pinned: computed(() => data.value.pinned),
    recent: computed(() => data.value.recent),
    update(patch: Partial<BrowserStartPageData>) {
      data.value = sanitizeBrowserStartPageData({ ...data.value, ...patch });
    },
  };
}

import { useStorage } from "@vueuse/core";
import { computed, toValue, type MaybeRefOrGetter } from "vue";
import { createBrowserUuid } from "../../../lib/random-id.ts";
import { MAX_PINNED, normalizeDesktopBrowserUrl } from "../instance-detail/browserAddressSuggestions.ts";
import { useBrowserStartPageData } from "../instance-detail/useBrowserStartPageData.ts";
import { reorderStoryResourceKeys } from "./storyResourceOrder.ts";

function useStoredFavoriteKeys(key: () => string) {
  return useStorage<string[]>(key, [], undefined, {
    writeDefaults: false,
    flush: "sync",
    shallow: true,
    serializer: {
      read(raw) {
        try {
          const value: unknown = JSON.parse(raw);
          return Array.isArray(value) ? [...new Set(value.filter((key): key is string => typeof key === "string" && Boolean(key)))] : [];
        } catch { return []; }
      },
      write: JSON.stringify,
    },
  });
}

export function useStoryResourceFavorites(instanceId: MaybeRefOrGetter<string>, ownerId: MaybeRefOrGetter<string>) {
  const { pinned, update } = useBrowserStartPageData(instanceId);
  const scope = () => JSON.stringify([toValue(ownerId), toValue(instanceId)]);
  const shortcutKeys = useStoredFavoriteKeys(() => `task-handoff.control-plane.story-resources.favorites.${scope()}`);
  const displayOrder = useStoredFavoriteKeys(() => `task-handoff.control-plane.story-resources.favorites-order.${scope()}`);
  const websites = computed(() => [...new Map(pinned.value.map((item) => [item.url, item])).values()]);
  const websiteUrls = computed(() => new Set(websites.value.map((item) => item.url)));
  const websiteLimitReached = computed(() => pinned.value.length >= MAX_PINNED);
  const orderedFavoriteKeys = computed(() => {
    const remaining = new Set([...websites.value.map((item) => favoriteWebsiteKey(item.url)), ...shortcutKeys.value]);
    return [...displayOrder.value.filter((key) => remaining.delete(key)), ...remaining];
  });

  function setFavoriteOrder(order: readonly string[]) {
    if (!toValue(instanceId)) return;
    const valid = new Set(orderedFavoriteKeys.value);
    const next = [...new Set(order.filter((key) => valid.has(key)))];
    if (next.length !== valid.size) return;
    if (next.some((key, index) => key !== orderedFavoriteKeys.value[index])) displayOrder.value = next;
  }

  function moveFavorite(sourceKey: string, targetKey: string) {
    const order = orderedFavoriteKeys.value;
    const sourceIndex = order.indexOf(sourceKey);
    const targetIndex = order.indexOf(targetKey);
    if (sourceIndex < 0 || targetIndex < 0 || sourceIndex === targetIndex) return;
    const placement = sourceIndex < targetIndex ? "after" : "before";
    setFavoriteOrder(reorderStoryResourceKeys(order, sourceKey, targetKey, placement));
  }

  function forgetOrder(key: string) {
    if (displayOrder.value.includes(key)) displayOrder.value = displayOrder.value.filter((item) => item !== key);
  }

  function toggleShortcut(key: string) {
    if (!toValue(instanceId) || !key) return;
    if (shortcutKeys.value.includes(key)) {
      shortcutKeys.value = shortcutKeys.value.filter((item) => item !== key);
      forgetOrder(key);
    } else shortcutKeys.value = [...shortcutKeys.value, key];
  }

  function toggleWebsite(input: string, title: string) {
    if (!toValue(instanceId)) return;
    const url = favoriteWebsiteUrl(input);
    if (!url) return;
    if (websiteUrls.value.has(url)) {
      update({ pinned: pinned.value.filter((item) => item.url !== url) });
      forgetOrder(favoriteWebsiteKey(url));
    } else if (!websiteLimitReached.value) update({ pinned: [...pinned.value, { id: createBrowserUuid(), name: title.trim() || url, url }] });
  }

  return { shortcutKeys, websites, websiteUrls, websiteLimitReached, orderedFavoriteKeys, setFavoriteOrder, moveFavorite, toggleShortcut, toggleWebsite };
}

export function favoriteWebsiteKey(url: string) {
  return `website:${url}`;
}

export function favoriteWebsiteUrl(value: string | undefined) {
  if (!value) return undefined;
  try { return normalizeDesktopBrowserUrl(value); }
  catch { return undefined; }
}

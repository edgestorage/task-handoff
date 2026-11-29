import { sharedControlPlaneClient } from "../../../api/sharedClient.ts";
import { desktopThMiniAppFrontendCacheBridge } from "../../../lib/desktopBridge.ts";
import { createNoopThMiniAppFrontendCache, createWebThMiniAppFrontendCache, type ThMiniAppFrontendCache } from "./thMiniAppFrontendCache.ts";
import { createDesktopThMiniAppFrontendCache } from "./thMiniAppFrontendCacheDesktop.ts";
import { createThMiniAppFrontendLoader } from "./thMiniAppFrontendLoader.ts";

function createHostCache(): ThMiniAppFrontendCache {
  const desktopBridge = desktopThMiniAppFrontendCacheBridge();
  if (
    desktopBridge
    && ["read", "readFile", "beginWrite", "writeFile", "commitWrite", "abortWrite", "remove", "clear"]
      .every((method) => typeof desktopBridge[method as keyof typeof desktopBridge] === "function")
  ) {
    return createDesktopThMiniAppFrontendCache(desktopBridge);
  }
  if (typeof indexedDB !== "undefined") return createWebThMiniAppFrontendCache();
  return createNoopThMiniAppFrontendCache();
}

const cache = createHostCache();
const loader = createThMiniAppFrontendLoader({
  api: sharedControlPlaneClient.thMiniApps,
  cache,
  onCacheError(error) {
    console.warn("TH Mini App frontend cache failed.", error);
  },
});

export function thMiniAppFrontendLoader() {
  return loader;
}

export async function clearThMiniAppFrontendCache() {
  await loader.clear();
  await cache.clear();
}

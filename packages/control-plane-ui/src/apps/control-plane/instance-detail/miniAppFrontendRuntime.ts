import { sharedControlPlaneClient } from "../../../api/sharedClient.ts";
import { desktopMiniAppFrontendCacheBridge } from "../../../lib/desktopBridge.ts";
import { createNoopMiniAppFrontendCache, createWebMiniAppFrontendCache, type MiniAppFrontendCache } from "./miniAppFrontendCache.ts";
import { createDesktopMiniAppFrontendCache } from "./miniAppFrontendCacheDesktop.ts";
import { createMiniAppFrontendLoader } from "./miniAppFrontendLoader.ts";

function createHostCache(): MiniAppFrontendCache {
  const desktopBridge = desktopMiniAppFrontendCacheBridge();
  if (
    desktopBridge
    && ["read", "readFile", "beginWrite", "writeFile", "commitWrite", "abortWrite", "remove", "clear"]
      .every((method) => typeof desktopBridge[method as keyof typeof desktopBridge] === "function")
  ) {
    return createDesktopMiniAppFrontendCache(desktopBridge);
  }
  if (typeof indexedDB !== "undefined") return createWebMiniAppFrontendCache();
  return createNoopMiniAppFrontendCache();
}

const cache = createHostCache();
const loader = createMiniAppFrontendLoader({
  api: sharedControlPlaneClient.miniApps,
  cache,
  onCacheError(error) {
    console.warn("Mini-app frontend cache failed.", error);
  },
});

export function miniAppFrontendLoader() {
  return loader;
}

export async function clearMiniAppFrontendCache() {
  await loader.clear();
  await cache.clear();
}

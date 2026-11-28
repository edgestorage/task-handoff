import { MiniAppFrontendDeliverySchema } from "@task-handoff/protocol/mini-apps";
import type { DesktopMiniAppFrontendCacheBridge } from "../../../lib/desktopBridge";
import type { MiniAppFrontendCache } from "./miniAppFrontendCache.ts";

export function createDesktopMiniAppFrontendCache(
  bridge: DesktopMiniAppFrontendCacheBridge,
): MiniAppFrontendCache {
  return {
    async read(key) {
      const value = await bridge.read(key);
      if (!value || typeof value !== "object" || !("delivery" in value)) return undefined;
      const delivery = MiniAppFrontendDeliverySchema.safeParse((value as { delivery?: unknown }).delivery);
      return delivery.success ? { delivery: delivery.data } : undefined;
    },
    async readFile(key, path) {
      return bridge.readFile(key, path);
    },
    beginWrite(key, delivery) {
      return bridge.beginWrite(key, delivery);
    },
    writeFile(token, path, bytes) {
      return bridge.writeFile(token, path, bytes);
    },
    commitWrite(token) {
      return bridge.commitWrite(token);
    },
    abortWrite(token) {
      return bridge.abortWrite(token);
    },
    remove(key) {
      return bridge.remove(key);
    },
    clear() {
      return bridge.clear();
    },
  };
}

import { reactive } from "vue";
import { useQueryClient } from "@tanstack/vue-query";
import type { MiniAppRecord, MiniAppSnapshot } from "@task-handoff/protocol/mini-apps";
import { sharedControlPlaneClient } from "../../api/sharedClient.ts";
import { createMiniAppSync } from "./miniAppSync.ts";

export function useMiniAppCatalog() {
  const queryClient = useQueryClient();
  const snapshots = reactive<Record<string, MiniAppSnapshot>>({});
  const loading = reactive<Record<string, boolean>>({});
  const sync = createMiniAppSync({
    queryClient,
    api: sharedControlPlaneClient.miniApps,
    onSnapshot: (snapshot) => { snapshots[snapshot.instanceId] = snapshot; },
    onError: (error, instanceId) => console.warn("MINI_APP_SYNC_RECOVERY_FAILED", {
      instanceId,
      error: error instanceof Error ? error.message : String(error),
    }),
  });

  async function ensure(instanceIds: readonly string[]) {
    await Promise.all([...new Set(instanceIds.filter(Boolean))].map(async (instanceId) => {
      if (snapshots[instanceId] || loading[instanceId]) return;
      loading[instanceId] = true;
      try {
        snapshots[instanceId] = await sync.load(instanceId);
      } catch (error) {
        console.warn("MINI_APP_SNAPSHOT_LOAD_FAILED", {
          instanceId,
          error: error instanceof Error ? error.message : String(error),
        });
      } finally {
        loading[instanceId] = false;
      }
    }));
  }

  /** Reconnect recovery: every loaded catalog must restart from an HTTP snapshot. */
  async function recoverOpen() {
    const instanceIds = Object.keys(snapshots).filter((instanceId) => Boolean(snapshots[instanceId]));
    await Promise.all(instanceIds.map(async (instanceId) => {
      try {
        await sync.recover(instanceId, { forceSnapshot: true });
      } catch {
        // The sync layer reports the failure; other loaded instances still recover.
      }
    }));
  }

  function apps(instanceId: string | undefined): MiniAppRecord[] {
    if (!instanceId) return [];
    return (snapshots[instanceId]?.apps || []).filter((app) => app.status === "active");
  }

  function app(instanceId: string | undefined, appId: string | undefined) {
    if (!instanceId || !appId) return undefined;
    return apps(instanceId).find((entry) => entry.id === appId);
  }

  return {
    apps,
    app,
    applyEvent: sync.applyEvent,
    ensure,
    loading,
    recoverOpen,
    snapshots,
    updateSettings: sync.updateSettings,
  };
}

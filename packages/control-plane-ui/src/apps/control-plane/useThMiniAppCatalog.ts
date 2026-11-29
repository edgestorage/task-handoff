import { reactive } from "vue";
import { useQueryClient } from "@tanstack/vue-query";
import type { ThMiniAppRecord, ThMiniAppSnapshot } from "@task-handoff/protocol/th-mini-apps";
import { sharedControlPlaneClient } from "../../api/sharedClient.ts";
import { isFeatureEnabled } from "../../lib/featureFlags";
import { createThMiniAppSync } from "./thMiniAppSync.ts";

export function useThMiniAppCatalog() {
  const enabled = isFeatureEnabled("thMiniApps");
  const queryClient = useQueryClient();
  const snapshots = reactive<Record<string, ThMiniAppSnapshot>>({});
  const loading = reactive<Record<string, boolean>>({});
  const errors = reactive<Record<string, string>>({});
  const sync = createThMiniAppSync({
    queryClient,
    api: sharedControlPlaneClient.thMiniApps,
    onSnapshot: (snapshot) => { snapshots[snapshot.instanceId] = snapshot; },
    onError: (error, instanceId) => console.warn("TH_MINI_APP_SYNC_RECOVERY_FAILED", {
      instanceId,
      error: error instanceof Error ? error.message : String(error),
    }),
  });

  async function ensure(instanceIds: readonly string[]) {
    if (!enabled) return;
    await Promise.all([...new Set(instanceIds.filter(Boolean))].map(async (instanceId) => {
      if (snapshots[instanceId] || loading[instanceId]) return;
      loading[instanceId] = true;
      errors[instanceId] = "";
      try {
        snapshots[instanceId] = await sync.load(instanceId);
      } catch (error) {
        errors[instanceId] = error instanceof Error ? error.message : String(error);
        console.warn("TH_MINI_APP_SNAPSHOT_LOAD_FAILED", {
          instanceId,
          error: errors[instanceId],
        });
      } finally {
        loading[instanceId] = false;
      }
    }));
  }

  async function refresh(instanceId: string) {
    if (!enabled || !instanceId) return undefined;
    loading[instanceId] = true;
    errors[instanceId] = "";
    try {
      return await sync.refresh(instanceId);
    } catch (error) {
      errors[instanceId] = error instanceof Error ? error.message : String(error);
      throw error;
    } finally {
      loading[instanceId] = false;
    }
  }

  /** Reconnect recovery: every loaded catalog must restart from an HTTP snapshot. */
  async function recoverOpen() {
    if (!enabled) return;
    const instanceIds = Object.keys(snapshots).filter((instanceId) => Boolean(snapshots[instanceId]));
    await Promise.all(instanceIds.map(async (instanceId) => {
      try {
        await sync.recover(instanceId, { forceSnapshot: true });
      } catch {
        // The sync layer reports the failure; other loaded instances still recover.
      }
    }));
  }

  function apps(instanceId: string | undefined): ThMiniAppRecord[] {
    if (!enabled || !instanceId) return [];
    return (snapshots[instanceId]?.apps || []).filter((app) => app.status === "active");
  }

  function app(instanceId: string | undefined, appId: string | undefined) {
    if (!instanceId || !appId) return undefined;
    return apps(instanceId).find((entry) => entry.id === appId);
  }

  return {
    apps,
    app,
    applyEvent: enabled ? sync.applyEvent : () => false,
    ensure,
    errors,
    loading,
    recoverOpen,
    refresh,
    snapshots,
    updateSettings: sync.updateSettings,
  };
}

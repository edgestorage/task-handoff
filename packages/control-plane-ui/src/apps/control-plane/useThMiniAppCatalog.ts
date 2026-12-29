import { reactive, ref, type InjectionKey } from "vue";
import { useQueryClient } from "@tanstack/vue-query";
import type { ThMiniAppRecord, ThMiniAppSnapshot } from "@task-handoff/protocol/th-mini-apps";
import type {
  ThMiniAppCatalogMutationResult,
  ThMiniAppCatalogSnapshot,
  ThMiniAppCatalogSourceCreateInput,
  ThMiniAppCatalogSourceUpdateInput,
  ThMiniAppStoreInstallInput,
  ThMiniAppStoreInstallResult,
} from "@task-handoff/protocol/th-mini-app-catalog";
import { sharedControlPlaneClient } from "../../api/sharedClient.ts";
import { isFeatureEnabled } from "../../lib/featureFlags";
import { createThMiniAppSync } from "./thMiniAppSync.ts";
import { createThMiniAppStoreSync } from "./thMiniAppStoreSync.ts";

export const thMiniAppCatalogKey: InjectionKey<ReturnType<typeof useThMiniAppCatalog>> = Symbol("th-mini-app-catalog");

export function useThMiniAppCatalog() {
  const enabled = isFeatureEnabled("thMiniApps");
  const queryClient = useQueryClient();
  const snapshots = reactive<Record<string, ThMiniAppSnapshot>>({});
  const loading = reactive<Record<string, boolean>>({});
  const errors = reactive<Record<string, string>>({});
  const storeSnapshot = ref<ThMiniAppCatalogSnapshot>();
  const storeLoading = ref(false);
  const storeError = ref("");
  const sync = createThMiniAppSync({
    queryClient,
    api: sharedControlPlaneClient.thMiniApps,
    onSnapshot: (snapshot) => { snapshots[snapshot.instanceId] = snapshot; },
    onError: (error, instanceId) => console.warn("TH_MINI_APP_SYNC_RECOVERY_FAILED", {
      instanceId,
      error: error instanceof Error ? error.message : String(error),
    }),
  });
  const storeSync = createThMiniAppStoreSync({
    api: sharedControlPlaneClient.thMiniApps,
    onSnapshot: (snapshot) => {
      storeSnapshot.value = snapshot;
      storeError.value = "";
    },
    onError: (error) => {
      storeError.value = error instanceof Error ? error.message : String(error);
    },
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

  async function ensureStore() {
    if (!enabled) return undefined;
    const current = storeSync.snapshot();
    if (current) return current;
    storeLoading.value = true;
    storeError.value = "";
    try {
      return await storeSync.load();
    } catch (error) {
      storeError.value = error instanceof Error ? error.message : String(error);
      return undefined;
    } finally {
      storeLoading.value = false;
    }
  }

  async function refreshStore() {
    if (!enabled) return undefined;
    storeLoading.value = true;
    storeError.value = "";
    try {
      return await storeSync.refresh();
    } catch (error) {
      storeError.value = error instanceof Error ? error.message : String(error);
      throw error;
    } finally {
      storeLoading.value = false;
    }
  }

  async function recoverStoreOpen() {
    if (!enabled) return;
    storeLoading.value = true;
    try {
      await storeSync.recoverOpen();
    } finally {
      storeLoading.value = false;
    }
  }

  function applyStoreSnapshot(snapshot: ThMiniAppCatalogSnapshot) {
    storeError.value = "";
    storeSync.applySnapshot(snapshot);
  }

  async function addStoreSource(input: ThMiniAppCatalogSourceCreateInput): Promise<ThMiniAppCatalogMutationResult> {
    const result = await sharedControlPlaneClient.thMiniApps.addStoreCatalogSource(input);
    applyStoreSnapshot(result.snapshot);
    return result;
  }

  async function updateStoreSource(sourceId: string, input: ThMiniAppCatalogSourceUpdateInput): Promise<ThMiniAppCatalogMutationResult> {
    const result = await sharedControlPlaneClient.thMiniApps.updateStoreCatalogSource(sourceId, input);
    applyStoreSnapshot(result.snapshot);
    return result;
  }

  async function refreshStoreSource(sourceId: string): Promise<ThMiniAppCatalogMutationResult> {
    const result = await sharedControlPlaneClient.thMiniApps.refreshStoreCatalogSource(sourceId);
    applyStoreSnapshot(result.snapshot);
    return result;
  }

  async function removeStoreSource(sourceId: string): Promise<ThMiniAppCatalogMutationResult> {
    const result = await sharedControlPlaneClient.thMiniApps.removeStoreCatalogSource(sourceId);
    applyStoreSnapshot(result.snapshot);
    return result;
  }

  async function installFromStore(instanceId: string, input: Omit<ThMiniAppStoreInstallInput, "instanceId">): Promise<ThMiniAppStoreInstallResult> {
    const result = await sharedControlPlaneClient.thMiniApps.installFromStore(instanceId, input);
    await sync.recover(instanceId, { forceSnapshot: true }).catch(() => undefined);
    return result;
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
    addStoreSource,
    applyStoreEvent: enabled ? storeSync.applyEvent : () => false,
    ensureStore,
    installFromStore,
    recoverStoreOpen,
    refreshStore,
    refreshStoreSource,
    removeStoreSource,
    snapshots,
    storeError,
    storeLoading,
    storeSnapshot,
    updateStoreSource,
    updateSettings: sync.updateSettings,
  };
}

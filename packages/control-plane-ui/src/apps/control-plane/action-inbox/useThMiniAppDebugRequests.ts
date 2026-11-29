import { computed, ref, watch } from "vue";
import { ThMiniAppDebugRequestChangedEventSchema } from "@task-handoff/protocol/th-mini-app-debug";
import { sharedControlPlaneClient } from "../../../api/sharedClient";
import {
  dropThMiniAppDebugRequestSnapshot,
  thMiniAppDebugRequestRecoveryKey,
  projectThMiniAppDebugRequestItems,
  supportsThMiniAppDebugRequestInstance,
  type ThMiniAppDebugRequestInstance,
  type ThMiniAppDebugRequestItem,
  type ThMiniAppDebugRequestSnapshots,
} from "./thMiniAppDebugRequestProjection";

export type { ThMiniAppDebugRequestInstance, ThMiniAppDebugRequestItem } from "./thMiniAppDebugRequestProjection";

export function useThMiniAppDebugRequests(
  instances: () => readonly ThMiniAppDebugRequestInstance[],
  enabled: () => boolean = () => true,
) {
  const snapshots = ref<ThMiniAppDebugRequestSnapshots>({});
  const refreshEpochs = new Map<string, number>();
  let recoveryEpoch = 0;

  function eligibleInstances() {
    return instances().filter(supportsThMiniAppDebugRequestInstance);
  }

  async function refresh(instanceId: string) {
    if (!enabled() || !eligibleInstances().some((instance) => instance.id === instanceId)) return undefined;
    const epoch = (refreshEpochs.get(instanceId) ?? 0) + 1;
    refreshEpochs.set(instanceId, epoch);
    try {
      const snapshot = await sharedControlPlaneClient.thMiniApps.debugRequests(instanceId);
      if (!enabled() || refreshEpochs.get(instanceId) !== epoch) return undefined;
      snapshots.value = { ...snapshots.value, [instanceId]: snapshot };
      return snapshot;
    } catch {
      if (enabled() && refreshEpochs.get(instanceId) === epoch) {
        snapshots.value = dropThMiniAppDebugRequestSnapshot(snapshots.value, instanceId);
      }
      return undefined;
    }
  }

  async function recover() {
    if (!enabled()) {
      snapshots.value = {};
      return;
    }
    const epoch = ++recoveryEpoch;
    const targets = eligibleInstances();
    await Promise.allSettled(targets.map((instance) => refresh(instance.id)));
    if (epoch !== recoveryEpoch) return;
    const known = new Set(targets.map((instance) => instance.id));
    snapshots.value = Object.fromEntries(
      Object.entries(snapshots.value).filter(([instanceId]) => known.has(instanceId)),
    );
  }

  function applyEvent(payload: unknown) {
    const parsed = ThMiniAppDebugRequestChangedEventSchema.safeParse(payload);
    if (!parsed.success) return false;
    void refresh(parsed.data.instanceId);
    return true;
  }

  function remove(item: ThMiniAppDebugRequestItem) {
    refreshEpochs.set(item.instanceId, (refreshEpochs.get(item.instanceId) ?? 0) + 1);
    const snapshot = snapshots.value[item.instanceId];
    if (!snapshot) return;
    snapshots.value = {
      ...snapshots.value,
      [item.instanceId]: {
        ...snapshot,
        requests: snapshot.requests.filter((request) => request.requestRef !== item.request.requestRef),
      },
    };
  }

  async function deny(item: ThMiniAppDebugRequestItem) {
    await sharedControlPlaneClient.thMiniApps.denyDebugRequest(
      item.instanceId,
      item.request.binding.appId,
      item.request.requestRef,
    );
    remove(item);
  }

  watch(
    () => thMiniAppDebugRequestRecoveryKey(instances(), enabled()),
    () => void recover(),
    { immediate: true },
  );

  const items = computed(() => projectThMiniAppDebugRequestItems(eligibleInstances(), snapshots.value));

  return { items, recover, refresh, applyEvent, remove, deny };
}

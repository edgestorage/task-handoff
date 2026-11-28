import { computed, inject, onBeforeUnmount, onMounted, ref, watch, type InjectionKey, type Ref } from "vue";
import {
  type ThctlInstanceConnectionsChangedEvent,
  type ThctlInstanceAuthorizedControlPlane,
  type ThctlInstanceConnectionSnapshot,
} from "@task-handoff/protocol/thctl-instance-connections";
import { sharedControlPlaneClient } from "../../../api/sharedClient";
import {
  dropThctlConnectionSnapshot,
  projectThctlInstanceConnectionRequestItems,
  supportsThctlConnectionInstance,
  thctlConnectionEventNeedsSnapshot,
  type ThctlConnectionInstance,
  type ThctlInstanceConnectionRequestItem,
} from "./thctlInstanceConnectionProjection";

export type { ThctlConnectionInstance, ThctlInstanceConnectionRequestItem } from "./thctlInstanceConnectionProjection";

export type ThctlInstanceConnectionsContext = {
  snapshots: Ref<Record<string, ThctlInstanceConnectionSnapshot>>;
  refresh: (instanceId: string) => Promise<ThctlInstanceConnectionSnapshot | undefined>;
  revoke: (
    instanceId: string,
    connection: Pick<ThctlInstanceAuthorizedControlPlane, "controlPlaneId" | "authorizationRevision">,
  ) => Promise<void>;
  setDefault: (instanceId: string) => Promise<void>;
  connect: (instanceId: string) => Promise<void>;
};

export const thctlInstanceConnectionsContextKey: InjectionKey<ThctlInstanceConnectionsContext> = Symbol(
  "thctl-instance-connections",
);

export function useThctlInstanceConnections(instances: () => readonly ThctlConnectionInstance[]) {
  const snapshots = ref<Record<string, ThctlInstanceConnectionSnapshot>>({});
  const refreshEpochs = new Map<string, number>();
  let refreshSequence = 0;
  let stopped = false;

  function eligibleInstances() {
    return instances().filter(supportsThctlConnectionInstance);
  }

  async function refresh(instanceId: string) {
    if (stopped || !eligibleInstances().some((instance) => instance.id === instanceId)) return undefined;
    const epoch = ++refreshSequence;
    refreshEpochs.set(instanceId, epoch);
    try {
      const snapshot = await sharedControlPlaneClient.thctlConnections.snapshot(instanceId);
      if (stopped || refreshEpochs.get(instanceId) !== epoch) return undefined;
      snapshots.value = { ...snapshots.value, [instanceId]: snapshot };
      return snapshot;
    } catch {
      // Visibility or capability can change between the board update and this
      // recovery. Drop only the failed instance so its old connection state
      // cannot survive an authorization or visibility change.
      if (!stopped && refreshEpochs.get(instanceId) === epoch && snapshots.value[instanceId]) {
        snapshots.value = { ...dropThctlConnectionSnapshot(snapshots.value, instanceId) };
      }
      return undefined;
    }
  }

  function applyEvent(event: ThctlInstanceConnectionsChangedEvent) {
    if (thctlConnectionEventNeedsSnapshot(snapshots.value[event.instanceId], event)) {
      void refresh(event.instanceId);
    }
  }

  async function recoverOpen() {
    await Promise.all(eligibleInstances().map((instance) => refresh(instance.id)));
  }

  function reconcile() {
    if (stopped) return;
    const targets = eligibleInstances();
    const targetIds = new Set(targets.map((instance) => instance.id));
    for (const instanceId of refreshEpochs.keys()) {
      if (!targetIds.has(instanceId)) refreshEpochs.delete(instanceId);
    }
    for (const instanceId of Object.keys(snapshots.value)) {
      if (targetIds.has(instanceId)) continue;
      snapshots.value = { ...dropThctlConnectionSnapshot(snapshots.value, instanceId) };
    }
    for (const instance of targets) {
      if (!refreshEpochs.has(instance.id)) void refresh(instance.id);
    }
  }

  const items = computed(() => projectThctlInstanceConnectionRequestItems(eligibleInstances(), snapshots.value));

  async function approve(item: ThctlInstanceConnectionRequestItem) {
    await sharedControlPlaneClient.thctlConnections.decide(item.instanceId, item.request.requestRef, {
      decision: "approve",
      expectedGeneration: item.generation,
      expectedRequestRevision: item.request.revision,
    });
    await refresh(item.instanceId);
  }

  async function deny(item: ThctlInstanceConnectionRequestItem) {
    await sharedControlPlaneClient.thctlConnections.decide(item.instanceId, item.request.requestRef, {
      decision: "deny",
      expectedGeneration: item.generation,
      expectedRequestRevision: item.request.revision,
    });
    await refresh(item.instanceId);
  }

  async function revoke(
    instanceId: string,
    connection: Pick<ThctlInstanceAuthorizedControlPlane, "controlPlaneId" | "authorizationRevision">,
  ) {
    const snapshot = snapshots.value[instanceId];
    if (!snapshot) {
      throw new Error("The instance connection snapshot is unavailable.");
    }
    await sharedControlPlaneClient.thctlConnections.revoke(instanceId, connection.controlPlaneId, {
      expectedGeneration: snapshot.generation,
      expectedAuthorizationRevision: connection.authorizationRevision,
    });
    await refresh(instanceId);
  }

  async function setDefault(instanceId: string) {
    const snapshot = snapshots.value[instanceId];
    if (!snapshot) {
      throw new Error("The instance connection snapshot is unavailable.");
    }
    await sharedControlPlaneClient.thctlConnections.setDefault(instanceId, {
      expectedGeneration: snapshot.generation,
      expectedDefaultRevision: snapshot.defaultControlPlaneRevision,
    });
    await refresh(instanceId);
  }

  async function connect(instanceId: string) {
    const snapshot = snapshots.value[instanceId];
    if (!snapshot) {
      throw new Error("The instance connection snapshot is unavailable.");
    }
    await sharedControlPlaneClient.thctlConnections.connect(instanceId, {
      expectedGeneration: snapshot.generation,
    });
    await refresh(instanceId);
  }

  onMounted(reconcile);
  onBeforeUnmount(() => {
    stopped = true;
    refreshEpochs.clear();
  });
  watch(
    () => instances().map((instance) => `${instance.id}:${supportsThctlConnectionInstance(instance) ? "1" : "0"}`).sort().join("|"),
    reconcile,
  );
  return { snapshots, items, refresh, approve, deny, revoke, setDefault, connect, applyEvent, recoverOpen };
}

export function useThctlInstanceConnectionsContext() {
  return inject(thctlInstanceConnectionsContextKey);
}

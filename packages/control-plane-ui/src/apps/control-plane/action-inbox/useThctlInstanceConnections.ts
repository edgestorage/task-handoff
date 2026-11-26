import { computed, inject, onBeforeUnmount, onMounted, ref, watch, type InjectionKey, type Ref } from "vue";
import { StandardReconnectBackoff } from "@task-handoff/core/core/reconnect";
import {
  ThctlInstanceConnectionsChangedEventSchema,
  type ThctlInstanceAuthorizedControlPlane,
  type ThctlInstanceConnectionSnapshot,
} from "@task-handoff/protocol/thctl-instance-connections";
import { sharedControlPlaneClient } from "../../../api/sharedClient";
import {
  dropThctlConnectionSnapshot,
  projectThctlInstanceConnectionRequestItems,
  supportsThctlConnectionInstance,
  thctlConnectionChannelsToClose,
  thctlConnectionEventNeedsSnapshot,
  type ThctlConnectionInstance,
  type ThctlInstanceConnectionRequestItem,
} from "./thctlInstanceConnectionProjection";

export type { ThctlConnectionInstance, ThctlInstanceConnectionRequestItem } from "./thctlInstanceConnectionProjection";

type InstanceChannel = {
  socket?: WebSocket;
  reconnect?: ReturnType<typeof setTimeout>;
  backoff: InstanceChannelBackoff;
  refreshPending: boolean;
  refreshAgain: boolean;
};

type InstanceChannelBackoff = ReturnType<typeof createBackoff>;

export type ThctlInstanceConnectionsContext = {
  snapshots: Ref<Record<string, ThctlInstanceConnectionSnapshot>>;
  refresh: (instanceId: string) => Promise<ThctlInstanceConnectionSnapshot | undefined>;
  revoke: (
    instanceId: string,
    connection: Pick<ThctlInstanceAuthorizedControlPlane, "controlPlaneId" | "authorizationRevision">,
  ) => Promise<void>;
};

export const thctlInstanceConnectionsContextKey: InjectionKey<ThctlInstanceConnectionsContext> = Symbol(
  "thctl-instance-connections",
);

function createBackoff() {
  return new StandardReconnectBackoff();
}

export function thctlConnectionEventsUrl(instanceId: string) {
  const path = `/api/controlled-instances/${encodeURIComponent(instanceId)}/thctl-instance-connections/events`;
  if (typeof window === "undefined") return path;
  const url = new URL(path, window.location.origin);
  url.protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
  return url.toString();
}

export function useThctlInstanceConnections(instances: () => readonly ThctlConnectionInstance[]) {
  const snapshots = ref<Record<string, ThctlInstanceConnectionSnapshot>>({});
  const channels = new Map<string, InstanceChannel>();
  const refreshEpochs = new Map<string, number>();
  let stopped = false;

  function eligibleInstances() {
    return instances().filter(supportsThctlConnectionInstance);
  }

  async function refresh(instanceId: string) {
    const epoch = (refreshEpochs.get(instanceId) || 0) + 1;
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

  async function refreshCoalesced(instanceId: string) {
    const channel = channels.get(instanceId);
    if (!channel) {
      await refresh(instanceId);
      return;
    }
    if (channel.refreshPending) {
      channel.refreshAgain = true;
      return;
    }
    channel.refreshPending = true;
    try {
      do {
        channel.refreshAgain = false;
        await refresh(instanceId);
      } while (channel.refreshAgain && !stopped);
    } finally {
      channel.refreshPending = false;
    }
  }

  function openSocket(instanceId: string) {
    const channel = channels.get(instanceId);
    if (!channel || stopped || channel.socket || typeof WebSocket === "undefined") return;
    const socket = new WebSocket(thctlConnectionEventsUrl(instanceId));
    channel.socket = socket;
    socket.addEventListener("open", () => {
      if (channel.socket !== socket || stopped) return;
      channel.backoff.reset();
      void refreshCoalesced(instanceId);
    });
    socket.addEventListener("message", (event) => {
      if (channel.socket !== socket || stopped) return;
      try {
        const parsed = ThctlInstanceConnectionsChangedEventSchema.safeParse(JSON.parse(String(event.data)));
        if (!parsed.success || parsed.data.instanceId !== instanceId) return;
        const current = snapshots.value[instanceId];
        if (!thctlConnectionEventNeedsSnapshot(current, parsed.data)) return;
        void refreshCoalesced(instanceId);
      } catch {
        // A malformed notice is not authoritative; the next reconnect recovers
        // the HTTP snapshot rather than deriving state from the frame.
      }
    });
    socket.addEventListener("close", () => {
      if (channel.socket !== socket) return;
      channel.socket = undefined;
      if (stopped) return;
      const { delay } = channel.backoff.next();
      channel.reconnect = setTimeout(() => {
        channel.reconnect = undefined;
        openSocket(instanceId);
      }, delay);
    });
    socket.addEventListener("error", () => socket.close());
  }

  function closeChannel(instanceId: string) {
    const channel = channels.get(instanceId);
    if (!channel) return;
    if (channel.reconnect) clearTimeout(channel.reconnect);
    channel.reconnect = undefined;
    const socket = channel.socket;
    channel.socket = undefined;
    socket?.close();
    channels.delete(instanceId);
  }

  function reconcile() {
    if (stopped) return;
    const targets = eligibleInstances();
    const targetIds = new Set(targets.map((instance) => instance.id));
    for (const instanceId of thctlConnectionChannelsToClose(channels.keys(), targetIds)) closeChannel(instanceId);
    for (const instanceId of Object.keys(snapshots.value)) {
      if (targetIds.has(instanceId)) continue;
      snapshots.value = { ...dropThctlConnectionSnapshot(snapshots.value, instanceId) };
    }
    for (const instance of targets) {
      if (!channels.has(instance.id)) {
        channels.set(instance.id, {
          backoff: createBackoff(),
          refreshPending: false,
          refreshAgain: false,
        });
        void refresh(instance.id);
      }
      openSocket(instance.id);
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

  onMounted(() => {
    reconcile();
    window.addEventListener("online", reconcile);
  });
  onBeforeUnmount(() => {
    stopped = true;
    window.removeEventListener("online", reconcile);
    for (const instanceId of [...channels.keys()]) closeChannel(instanceId);
  });
  watch(
    () => instances().map((instance) => `${instance.id}:${supportsThctlConnectionInstance(instance) ? "1" : "0"}`).sort().join("|"),
    reconcile,
  );
  return { snapshots, items, refresh, approve, deny, revoke, reconcile };
}

export function useThctlInstanceConnectionsContext() {
  return inject(thctlInstanceConnectionsContextKey);
}

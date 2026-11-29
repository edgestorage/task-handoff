import { supportsControlledInstanceMiniAppDebug, supportsControlledInstanceMiniApps } from "@task-handoff/protocol/control-plane";
import type { MiniAppDebugRequest, MiniAppDebugRequestSnapshot } from "@task-handoff/protocol/mini-app-debug";

export type MiniAppDebugRequestInstance = {
  id: string;
  name: string;
  capabilities?: unknown;
};

export type MiniAppDebugRequestItem = {
  type: "mini-app-debug-request";
  key: string;
  instanceId: string;
  instanceName: string;
  request: MiniAppDebugRequest;
  appName?: string;
};

export type MiniAppDebugRequestSnapshots = Readonly<Record<string, MiniAppDebugRequestSnapshot | undefined>>;

export function supportsMiniAppDebugRequestInstance(instance: MiniAppDebugRequestInstance) {
  return supportsControlledInstanceMiniApps(instance.capabilities)
    && supportsControlledInstanceMiniAppDebug(instance.capabilities);
}

export function miniAppDebugRequestRecoveryKey(
  instances: readonly MiniAppDebugRequestInstance[],
  enabled: boolean,
) {
  if (!enabled) return "disabled";
  return JSON.stringify(instances.filter(supportsMiniAppDebugRequestInstance).map((instance) => instance.id).sort());
}

export function dropMiniAppDebugRequestSnapshot(
  snapshots: MiniAppDebugRequestSnapshots,
  instanceId: string,
) {
  if (!snapshots[instanceId]) return snapshots;
  const next = { ...snapshots };
  delete next[instanceId];
  return next;
}

export function projectMiniAppDebugRequestItems(
  instances: readonly MiniAppDebugRequestInstance[],
  snapshots: MiniAppDebugRequestSnapshots,
) {
  return instances.filter(supportsMiniAppDebugRequestInstance).flatMap((instance) => {
    const snapshot = snapshots[instance.id];
    if (!snapshot) return [];
    return snapshot.requests
      .filter((request) => request.state === "pending")
      .map((request): MiniAppDebugRequestItem => ({
        type: "mini-app-debug-request",
        key: `mini-app-debug-request:${instance.id}:${request.requestRef}`,
        instanceId: instance.id,
        instanceName: instance.name,
        request,
      }));
  }).sort((left, right) => left.request.createdAt.localeCompare(right.request.createdAt) || left.key.localeCompare(right.key));
}

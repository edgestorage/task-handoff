import { supportsControlledInstanceThMiniAppDebug, supportsControlledInstanceThMiniApps } from "@task-handoff/protocol/control-plane";
import type { ThMiniAppDebugRequest, ThMiniAppDebugRequestSnapshot } from "@task-handoff/protocol/th-mini-app-debug";

export type ThMiniAppDebugRequestInstance = {
  id: string;
  name: string;
  capabilities?: unknown;
};

export type ThMiniAppDebugRequestItem = {
  type: "th-mini-app-debug-request";
  key: string;
  instanceId: string;
  instanceName: string;
  request: ThMiniAppDebugRequest;
  appName?: string;
};

export type ThMiniAppDebugRequestSnapshots = Readonly<Record<string, ThMiniAppDebugRequestSnapshot | undefined>>;

export function supportsThMiniAppDebugRequestInstance(instance: ThMiniAppDebugRequestInstance) {
  return supportsControlledInstanceThMiniApps(instance.capabilities)
    && supportsControlledInstanceThMiniAppDebug(instance.capabilities);
}

export function thMiniAppDebugRequestRecoveryKey(
  instances: readonly ThMiniAppDebugRequestInstance[],
  enabled: boolean,
) {
  if (!enabled) return "disabled";
  return JSON.stringify(instances.filter(supportsThMiniAppDebugRequestInstance).map((instance) => instance.id).sort());
}

export function dropThMiniAppDebugRequestSnapshot(
  snapshots: ThMiniAppDebugRequestSnapshots,
  instanceId: string,
) {
  if (!snapshots[instanceId]) return snapshots;
  const next = { ...snapshots };
  delete next[instanceId];
  return next;
}

export function projectThMiniAppDebugRequestItems(
  instances: readonly ThMiniAppDebugRequestInstance[],
  snapshots: ThMiniAppDebugRequestSnapshots,
) {
  return instances.filter(supportsThMiniAppDebugRequestInstance).flatMap((instance) => {
    const snapshot = snapshots[instance.id];
    if (!snapshot) return [];
    return snapshot.requests
      .filter((request) => request.state === "pending")
      .map((request): ThMiniAppDebugRequestItem => ({
        type: "th-mini-app-debug-request",
        key: `th-mini-app-debug-request:${instance.id}:${request.requestRef}`,
        instanceId: instance.id,
        instanceName: instance.name,
        request,
      }));
  }).sort((left, right) => left.request.createdAt.localeCompare(right.request.createdAt) || left.key.localeCompare(right.key));
}

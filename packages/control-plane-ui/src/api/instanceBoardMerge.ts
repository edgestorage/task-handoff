import { replaceEqualDeep } from "@tanstack/vue-query";
import type { InstanceBoardItem, InstanceBoardPayload } from "./types";

const authoritativeInstanceTriggerIds = new Set<string>();

export function markInstanceTriggerProjectionAuthoritative(instanceId: string) {
  authoritativeInstanceTriggerIds.add(instanceId);
}

export function mergeInstanceBoardItem(
  previous: InstanceBoardItem | undefined,
  incoming: InstanceBoardItem,
) {
  if (!previous) return incoming;
  const lifecycleMerged = (previous.stateRevision || 0) <= (incoming.stateRevision || 0)
    ? incoming
    : mergeNewerLifecycleProjection(incoming, previous);
  const appProjection = (previous.stateRevision || 0) > (incoming.stateRevision || 0)
    ? { ...lifecycleMerged, appInventory: previous.appInventory, capabilities: previous.capabilities }
    : lifecycleMerged;
  return preserveNewerTriggerProjection(previous, preserveProcessIncarnation(previous, appProjection));
}

function preserveProcessIncarnation(previous: InstanceBoardItem, incoming: InstanceBoardItem): InstanceBoardItem {
  if (incoming.processIncarnationId !== undefined || previous.processIncarnationId === undefined) return incoming;
  return { ...incoming, processIncarnationId: previous.processIncarnationId };
}

function preserveNewerTriggerProjection(previous: InstanceBoardItem, incoming: InstanceBoardItem): InstanceBoardItem {
  if (!previous.triggers || !authoritativeInstanceTriggerIds.has(previous.id)) return incoming;
  if (incoming.triggers && triggerSnapshotTimestamp(incoming.triggers.updatedAt) >= triggerSnapshotTimestamp(previous.triggers.updatedAt)) {
    return incoming;
  }
  return { ...incoming, triggers: previous.triggers };
}

function triggerSnapshotTimestamp(value: string | undefined) {
  const timestamp = value ? Date.parse(value) : Number.NaN;
  return Number.isFinite(timestamp) ? timestamp : 0;
}

/**
 * Keeps the HTTP board projection authoritative while preserving lifecycle
 * fields that were advanced by a newer WebSocket snapshot.
 */
export function mergeNewerLifecycleProjection(
  incoming: InstanceBoardItem,
  lifecycle: InstanceBoardItem,
): InstanceBoardItem {
  const nodeDisconnected = incoming.node?.connectionEnabled === false;
  return {
    ...incoming,
    processIncarnationId: lifecycle.processIncarnationId ?? incoming.processIncarnationId,
    stateRevision: lifecycle.stateRevision,
    updatedAt: lifecycle.updatedAt,
    status: lifecycle.status,
    health: lifecycle.health,
    connectionStatus: nodeDisconnected ? "offline" : lifecycle.connectionStatus,
    imageProvisioning: lifecycle.imageProvisioning,
    runtimeVersion: lifecycle.runtimeVersion,
    ready: nodeDisconnected ? false : lifecycle.ready,
    workspace: lifecycle.workspace,
    lastHeartbeatAt: lifecycle.lastHeartbeatAt,
    access: { ...incoming.access, status: nodeDisconnected ? "endpoint-unreachable" : lifecycle.access.status },
  };
}

export function mergeInstanceBoardPayload(
  previous: InstanceBoardPayload | undefined,
  incoming: InstanceBoardPayload,
): InstanceBoardPayload {
  if (!previous) return incoming;
  const previousById = new Map(previous.data.map((instance) => [instance.id, instance]));
  return replaceEqualDeep(previous, {
    ...incoming,
    data: incoming.data.map((instance) => mergeInstanceBoardItem(previousById.get(instance.id), instance)),
  });
}

/**
 * TanStack Query applies an observer's structural sharing function both to the
 * cached query value and to values returned by `select`. The instance-board
 * cache stores a payload, while its workbench observer selects the item array,
 * so the merger must preserve both shapes.
 */
export function mergeInstanceBoardQueryData(
  previous: InstanceBoardPayload | InstanceBoardItem[] | undefined,
  incoming: InstanceBoardPayload | InstanceBoardItem[],
): InstanceBoardPayload | InstanceBoardItem[] {
  if (Array.isArray(incoming)) {
    const previousItems = Array.isArray(previous) ? previous : undefined;
    if (!previousItems) return incoming;
    const previousById = new Map(previousItems.map((instance) => [instance.id, instance]));
    return replaceEqualDeep(previousItems, incoming.map((instance) => mergeInstanceBoardItem(previousById.get(instance.id), instance)));
  }
  return mergeInstanceBoardPayload(Array.isArray(previous) ? undefined : previous, incoming);
}

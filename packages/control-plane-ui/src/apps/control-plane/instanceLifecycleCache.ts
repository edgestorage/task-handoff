import type { QueryClient, QueryFilters } from "@tanstack/vue-query";
import { laterTimestamp, projectInstanceConnectionStatus, type InstanceAppInventorySnapshot, type InstanceLifecycleHeartbeat, type InstanceLifecycleSnapshot, type NodeStateProjectionEvent } from "@task-handoff/protocol/control-plane";
import type { ControlPlaneNodeFleetState } from "@task-handoff/protocol/control-plane-directory";
import type { InstanceBoardItem, InstanceBoardPayload } from "../../api/types";
import type { Node } from "../../api/types";
import type { ControlPlaneInstanceResourceEntry } from "@task-handoff/control-plane-client";
import { controlPlaneQueryKeys } from "../../api/queryKeys.ts";
import { mergeNewerLifecycleProjection } from "../../api/instanceBoardMerge.ts";
import { updateInstanceBoardData } from "./instanceBoardCache.ts";

export function applyInstanceLifecycle(queryClient: QueryClient, lifecycle: InstanceLifecycleSnapshot) {
  let matched = false;
  const patch = (instance: InstanceBoardItem): InstanceBoardItem => {
    if (instance.id !== lifecycle.instanceId) return instance;
    matched = true;
    if ((instance.stateRevision || 0) > lifecycle.revision) return instance;
    const imageProvisioning = lifecycle.imageProvisioning ? {
      phase: lifecycle.imageProvisioning.phase,
      requestedReference: lifecycle.imageProvisioning.requestedReference!,
      generation: lifecycle.imageProvisioning.generation,
      error: lifecycle.imageProvisioning.error,
      startedAt: lifecycle.imageProvisioning.startedAt,
      updatedAt: lifecycle.imageProvisioning.updatedAt,
    } : undefined;
    return mergeNewerLifecycleProjection(instance, {
      ...instance,
      processIncarnationId: lifecycle.processIncarnationId ?? instance.processIncarnationId,
      stateRevision: lifecycle.revision,
      updatedAt: lifecycle.updatedAt,
      status: lifecycle.status,
      health: lifecycle.health,
      connectionStatus: lifecycle.connectionStatus,
      ready: lifecycle.ready,
      imageProvisioning,
      runtimeVersion: lifecycle.runtimeVersion,
      workspace: lifecycle.workspace,
      lastHeartbeatAt: lifecycle.lastHeartbeatAt,
      access: { ...instance.access, status: lifecycle.accessStatus },
    });
  };
  updateInstanceBoardData(queryClient, (instances) => instances.map(patch));
  queryClient.setQueryData<ControlPlaneInstanceResourceEntry[]>(controlPlaneQueryKeys.instanceDirectory, (current) => current?.map((instance) => {
    if (instance.id !== lifecycle.instanceId) return instance;
    matched = true;
    // The directory entry carries no revision, so the observation clock is the
    // staleness guard: a replayed snapshot must not overwrite a newer board.
    if (instance.observedAt && lifecycle.updatedAt < instance.observedAt) return instance;
    return {
      ...instance,
      processIncarnationId: lifecycle.processIncarnationId ?? instance.processIncarnationId,
      status: lifecycle.status,
      health: lifecycle.health,
      connectionStatus: lifecycle.connectionStatus,
      ready: lifecycle.ready,
      lastHeartbeatAt: lifecycle.lastHeartbeatAt,
      observedAt: lifecycle.updatedAt,
      workspace: { ...instance.workspace, ...lifecycle.workspace },
    };
  }));
  return matched;
}

export function applyInstanceAppInventory(queryClient: QueryClient, inventory: InstanceAppInventorySnapshot) {
  let matched = false;
  updateInstanceBoardData(queryClient, (instances) => instances.map((instance) => {
    if (instance.id !== inventory.instanceId) return instance;
    matched = true;
    if ((instance.stateRevision || 0) > inventory.revision) return instance;
    return {
      ...instance,
      stateRevision: Math.max(instance.stateRevision || 0, inventory.revision),
      appInventory: inventory.appInventory,
      ...(inventory.capabilities ? { capabilities: inventory.capabilities } : {}),
    };
  }));
  return matched;
}

/**
 * A lifecycle heartbeat only moves the observation timestamps, so it refreshes the
 * heartbeat clock in place and never re-derives the fields a snapshot owns.
 */
export function applyInstanceLifecycleHeartbeat(queryClient: QueryClient, heartbeat: InstanceLifecycleHeartbeat) {
  let matched = false;
  updateInstanceBoardData(queryClient, (instances) => instances.map((instance) => {
    if (instance.id !== heartbeat.instanceId) return instance;
    matched = true;
    if (!acceptLifecycleHeartbeat(instance, heartbeat)) return instance;
    return {
      ...instance,
      stateRevision: heartbeat.revision,
      updatedAt: laterTimestamp(instance.updatedAt, heartbeat.updatedAt) || heartbeat.updatedAt,
      lastHeartbeatAt: laterTimestamp(instance.lastHeartbeatAt, heartbeat.lastHeartbeatAt),
      connectionStatus: projectInstanceConnectionStatus({
        current: instance.connectionStatus,
        nodeConnectionEnabled: instance.node?.connectionEnabled ?? nodeConnectionEnabledForInstance(queryClient, instance.nodeId),
        liveness: "fresh",
      }),
    };
  }));
  queryClient.setQueryData<ControlPlaneInstanceResourceEntry[]>(controlPlaneQueryKeys.instanceDirectory, (current) => current?.map((instance) => {
    if (instance.id !== heartbeat.instanceId) return instance;
    matched = true;
    if (!acceptDirectoryHeartbeat(instance, heartbeat)) return instance;
    return {
      ...instance,
      observedAt: laterTimestamp(instance.observedAt, heartbeat.updatedAt) || instance.observedAt,
      lastHeartbeatAt: laterTimestamp(instance.lastHeartbeatAt, heartbeat.lastHeartbeatAt),
      connectionStatus: projectInstanceConnectionStatus({
        current: instance.connectionStatus,
        nodeConnectionEnabled: nodeConnectionEnabledForInstance(queryClient, instance.nodeId),
        liveness: "fresh",
      }),
    };
  }));
  return matched;
}

function acceptLifecycleHeartbeat(instance: InstanceBoardItem, heartbeat: InstanceLifecycleHeartbeat) {
  const currentRevision = instance.stateRevision || 0;
  if (currentRevision > heartbeat.revision) return false;
  if (currentRevision < heartbeat.revision) return true;
  if (heartbeat.updatedAt > instance.updatedAt) return true;
  if (heartbeat.updatedAt < instance.updatedAt) return false;
  return (heartbeat.lastHeartbeatAt || "") > (instance.lastHeartbeatAt || "");
}

function acceptDirectoryHeartbeat(instance: ControlPlaneInstanceResourceEntry, heartbeat: InstanceLifecycleHeartbeat) {
  if (heartbeat.updatedAt > instance.observedAt) return true;
  if (heartbeat.updatedAt < instance.observedAt) return false;
  return (heartbeat.lastHeartbeatAt || "") > (instance.lastHeartbeatAt || "");
}

function nodeConnectionEnabledForInstance(queryClient: QueryClient, nodeId: string) {
  return queryClient.getQueryData<Node[]>(controlPlaneQueryKeys.nodes)?.find((node) => node.id === nodeId)?.connectionEnabled;
}

export function applyNodeFleetState(queryClient: QueryClient, state: ControlPlaneNodeFleetState) {
  let applied = false;
  queryClient.setQueriesData<InstanceBoardPayload>({ queryKey: controlPlaneQueryKeys.instanceBoard }, (current) => {
    if (!current?.meta) return current;
    const nodeStates = current.meta.nodeStates || [];
    const index = nodeStates.findIndex((candidate) => candidate.nodeId === state.nodeId && candidate.resource === state.resource);
    const previous = index >= 0 ? nodeStates[index] : undefined;
    if ((previous?.revision ?? -1) > (state.revision ?? -1)) return current;
    const nextNodeStates = [...nodeStates];
    if (index >= 0) nextNodeStates[index] = state;
    else nextNodeStates.push(state);
    const replacedRoutes = new Set([previous?.error?.route, state.error?.route].filter((route): route is string => Boolean(route)));
    const nodeErrors = (current.meta.nodeErrors || []).filter((error) => (
      error.nodeId !== state.nodeId || !replacedRoutes.has(error.route)
    ));
    if (state.error) nodeErrors.push(state.error);
    applied = true;
    return {
      ...current,
      meta: {
        ...current.meta,
        nodeStates: nextNodeStates,
        nodeErrors,
      },
    };
  });
  return applied;
}

export function applyNodeStateProjection(queryClient: QueryClient, state: NodeStateProjectionEvent) {
  let applied = false;
  let recovered = false;
  queryClient.setQueryData<Node[]>(controlPlaneQueryKeys.nodes, (current) => current?.map((node) => {
    if (node.id !== state.nodeId) return node;
    applied = true;
    // Compatibility for v0.0.47: an omitted switch must not overwrite a
    // configured pause already learned from the authoritative node snapshot.
    const connectionEnabled = state.connectionEnabled ?? node.connectionEnabled;
    recovered = connectionEnabled !== false && state.status === "online"
      && (node.connectionEnabled === false || node.status !== "online");
    return {
      ...node,
      connectionEnabled,
      status: state.status,
      health: state.health,
      lastSeenAt: state.lastSeenAt ?? undefined,
      connectionPhase: state.connectionPhase ?? undefined,
      connectionDiagnostics: state.connectionDiagnostics ?? undefined,
      proxyState: state.proxyState ?? undefined,
    };
  }));
  if (recovered) void recoverNodeStorySnapshots(queryClient, state.nodeId);
  return applied;
}

async function recoverNodeStorySnapshots(queryClient: QueryClient, nodeId: string) {
  // Story snapshots have infinite staleTime. Even a previously successful
  // snapshot can have missed changes while disconnected; recover its decisions
  // as well as its directory without refetching unrelated nodes.
  const filters = {
    predicate: ({ queryKey }) => queryKey[0] === controlPlaneQueryKeys.stories()[0]
      && (queryKey.length === 1 || (queryKey.length === 2 && queryKey[1] === nodeId)
        || (queryKey[1] === "decisions" && queryKey[2] === nodeId)),
  } satisfies QueryFilters;
  // invalidateQueries alone reuses an initial in-flight request without data.
  // Cancel first so an offline request cannot publish a late unavailable result
  // after this recovery. Disabled queries stay stale until their view enables them.
  await queryClient.cancelQueries(filters);
  await queryClient.invalidateQueries(filters);
}

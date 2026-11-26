import { controlledInstanceThctlInstanceConnectionsCapabilities } from "@task-handoff/protocol/control-plane";
import type {
  ThctlInstanceConnectionRequestView,
  ThctlInstanceConnectionSnapshot,
  ThctlInstanceConnectionsChangedEvent,
} from "@task-handoff/protocol/thctl-instance-connections";

export type ThctlConnectionInstance = {
  id: string;
  name: string;
  capabilities?: unknown;
  aiSessions?: {
    sessions?: Array<{ id: string; title?: string }>;
  };
};

export type ThctlInstanceConnectionRequestItem = {
  type: "thctl-instance-connection-request";
  key: string;
  instanceId: string;
  instanceName: string;
  generation: string;
  request: ThctlInstanceConnectionRequestView;
  sessionTitle?: string;
};

export function thctlConnectionInstancesForMode(
  instances: readonly ThctlConnectionInstance[],
  standaloneMode: boolean,
  standaloneInstanceId: string,
) {
  if (!standaloneMode) return instances;
  return standaloneInstanceId ? instances.filter((instance) => instance.id === standaloneInstanceId) : [];
}

export function supportsThctlConnectionInstance(instance: ThctlConnectionInstance) {
  const capabilities = controlledInstanceThctlInstanceConnectionsCapabilities(instance.capabilities);
  return capabilities.supported && capabilities.providers.length > 0;
}

/**
 * Events are invalidations, not state. A repeated or older revision inside the
 * same generation cannot replace a newer HTTP snapshot; a generation change
 * always requires recovery because instance-local authorization was reset.
 */
export function thctlConnectionEventNeedsSnapshot(
  current: ThctlInstanceConnectionSnapshot | undefined,
  event: ThctlInstanceConnectionsChangedEvent,
) {
  if (!current) return true;
  if (current.generation !== event.generation) return true;
  return event.revision > current.revision;
}

/** Remove only one instance's stale projection; callers keep the same map identity when absent. */
export function dropThctlConnectionSnapshot(
  snapshots: Readonly<Record<string, ThctlInstanceConnectionSnapshot>>,
  instanceId: string,
) {
  if (!snapshots[instanceId]) return snapshots;
  const next = { ...snapshots };
  delete next[instanceId];
  return next;
}

/** Removed or no-longer-eligible instances must lose both their snapshot and their event socket. */
export function thctlConnectionChannelsToClose(
  activeInstanceIds: Iterable<string>,
  targetInstanceIds: ReadonlySet<string>,
) {
  return [...activeInstanceIds].filter((instanceId) => !targetInstanceIds.has(instanceId));
}

export function projectThctlInstanceConnectionRequestItems(
  instances: readonly ThctlConnectionInstance[],
  snapshots: Readonly<Record<string, ThctlInstanceConnectionSnapshot>>,
) {
  return instances.flatMap((instance) => {
    const snapshot = snapshots[instance.id];
    if (!snapshot) return [];
    const sessions = instance.aiSessions?.sessions || [];
    return snapshot.pendingRequests.map((request): ThctlInstanceConnectionRequestItem => {
      const sessionTitle = sessions.find((session) => session.id === request.requesterSessionId)?.title;
      return {
        type: "thctl-instance-connection-request",
        key: `thctl-instance-connection-request:${instance.id}:${request.requestRef}`,
        instanceId: instance.id,
        instanceName: instance.name,
        generation: snapshot.generation,
        request,
        ...(sessionTitle ? { sessionTitle } : {}),
      };
    });
  }).sort((left, right) => left.request.createdAt.localeCompare(right.request.createdAt) || left.key.localeCompare(right.key));
}

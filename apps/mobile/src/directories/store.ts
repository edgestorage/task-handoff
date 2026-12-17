import type { ControlPlaneInstanceResourceEntry } from '@task-handoff/control-plane-client';
import { laterTimestamp, projectInstanceConnectionStatus, type NodeStateProjectionEvent } from '@task-handoff/protocol/control-plane';
import type {
  ControlPlaneInstanceLifecycleDirectoryEvent,
  ControlPlaneInstanceLifecycleHeartbeatDirectoryEvent,
  ControlPlaneNodeConnectionPhase,
  ControlPlaneNodeDirectoryEntry,
  ControlPlaneNodeFleetState,
} from '@task-handoff/protocol/control-plane-directory';
import { instanceDirectoryAvailableActions } from '@task-handoff/protocol/control-plane-directory';

export type MobileDirectoryProfileState = {
  controlPlaneId: string;
  nodes: readonly ControlPlaneNodeDirectoryEntry[];
  instances: readonly ControlPlaneInstanceResourceEntry[];
  nodeStates: readonly ControlPlaneNodeFleetState[];
  phase: 'idle' | 'loading' | 'ready' | 'stale' | 'offline' | 'error';
  updatedAt?: string;
  error?: string;
};

type Listener = () => void;
export class MobileDirectoryStore {
  private readonly profiles = new Map<string, MobileDirectoryProfileState>();
  private readonly listeners = new Map<string, Set<Listener>>();
  private readonly instanceListeners = new Map<string, Set<Listener>>();
  private readonly generations = new Map<string, number>();
  private readonly lifecycleRevisions = new Map<string, number>();
  private readonly nodeConnectionChangedAt = new Map<string, string>();
  generation(controlPlaneId: string) { return this.generations.get(controlPlaneId) ?? 0; }
  isGeneration(controlPlaneId: string, generation: number) { return this.generation(controlPlaneId) === generation; }
  hasProfile(controlPlaneId: string) { return this.profiles.has(controlPlaneId); }
  profile(controlPlaneId: string) {
    const existing = this.profiles.get(controlPlaneId);
    if (existing) return existing;
    const initial: MobileDirectoryProfileState = { controlPlaneId, nodes: [], instances: [], nodeStates: [], phase: 'idle' };
    this.profiles.set(controlPlaneId, initial);
    return initial;
  }
  set(controlPlaneId: string, patch: Partial<Omit<MobileDirectoryProfileState, 'controlPlaneId'>>) {
    const current = this.profile(controlPlaneId);
    const next = { ...current, ...patch, controlPlaneId };
    this.profiles.set(controlPlaneId, next);
    for (const listener of this.listeners.get(controlPlaneId) ?? []) listener();
    if (next.instances !== current.instances) {
      for (const listener of this.instanceListeners.get(controlPlaneId) ?? []) listener();
    }
    return next;
  }
  setInstanceDefaultPermissionMode(controlPlaneId: string, instanceId: string, defaultCodexPermissionMode: ControlPlaneInstanceResourceEntry['config']['defaultCodexPermissionMode']) {
    const current = this.profile(controlPlaneId);
    return this.set(controlPlaneId, {
      instances: current.instances.map((instance) => instance.id === instanceId
        ? { ...instance, config: { ...instance.config, defaultCodexPermissionMode } }
        : instance),
    });
  }
  setInstanceName(controlPlaneId: string, instanceId: string, name: string) {
    const current = this.profile(controlPlaneId);
    return this.set(controlPlaneId, {
      instances: current.instances.map((instance) => instance.id === instanceId ? { ...instance, name } : instance),
    });
  }
  setNodeName(controlPlaneId: string, nodeId: string, name: string) {
    const current = this.profile(controlPlaneId);
    return this.set(controlPlaneId, {
      nodes: current.nodes.map((node) => node.id === nodeId ? { ...node, name } : node),
    });
  }
  setNodeConnection(
    controlPlaneId: string,
    nodeId: string,
    connectionPhase: ControlPlaneNodeConnectionPhase,
    changedAt: string,
    lastSeenAt?: string,
    projection?: Pick<ControlPlaneNodeDirectoryEntry, 'status' | 'health'>,
  ) {
    const observationKey = `${controlPlaneId}\u0000${nodeId}`;
    const previousChangedAt = this.nodeConnectionChangedAt.get(observationKey);
    const current = this.profile(controlPlaneId);
    const target = current.nodes.find((node) => node.id === nodeId);
    if (!target || changedAt < target.observedAt || (previousChangedAt && changedAt <= previousChangedAt)) return false;
    this.nodeConnectionChangedAt.set(observationKey, changedAt);
    return this.set(controlPlaneId, {
      nodes: current.nodes.map((node) => node.id === nodeId
        ? {
          ...node,
          connectionPhase,
          ...(projection ?? {}),
          ...(lastSeenAt ? { lastSeenAt } : {}),
        }
        : node),
    });
  }
  applyInstanceLifecycle(controlPlaneId: string, snapshot: ControlPlaneInstanceLifecycleDirectoryEvent) {
    const revisionKey = `${controlPlaneId}\u0000${snapshot.instanceId}`;
    if ((this.lifecycleRevisions.get(revisionKey) ?? -1) >= snapshot.revision) return false;
    const current = this.profile(controlPlaneId);
    const target = current.instances.find((instance) => instance.id === snapshot.instanceId);
    if (!target || snapshot.updatedAt < target.observedAt) return false;
    this.lifecycleRevisions.set(revisionKey, snapshot.revision);
    this.set(controlPlaneId, {
      instances: current.instances.map((instance) => instance.id === snapshot.instanceId ? {
        ...instance,
        processIncarnationId: snapshot.processIncarnationId ?? instance.processIncarnationId,
        status: snapshot.status,
        health: snapshot.health,
        connectionStatus: snapshot.connectionStatus,
        ready: snapshot.ready,
        observedAt: snapshot.updatedAt,
        lastHeartbeatAt: snapshot.lastHeartbeatAt,
        // The snapshot carries the provisioning phases the action rule reads, so the
        // buttons stay correct without trading a directory re-fetch for every heartbeat.
        availableActions: instanceDirectoryAvailableActions({
          status: snapshot.status,
          connectionStatus: snapshot.connectionStatus,
          accessStatus: snapshot.accessStatus,
          imageProvisioningPhase: snapshot.imageProvisioning?.phase,
          gitProvisioningPhase: snapshot.workspace?.gitProvisioning?.phase,
        }),
      } : instance),
    });
    return true;
  }
  hasNode(controlPlaneId: string, nodeId: string) {
    return this.profile(controlPlaneId).nodes.some((node) => node.id === nodeId);
  }
  /**
   * Writes a Control Plane node state projection over the node the directory
   * already holds. The projection is a complete projection of the fields it
   * owns, so a client that has the node does not need to re-fetch the node
   * board to see the change. `connectionDiagnostics` and `proxyState` describe
   * the Control Plane proxy link and stay outside this client's node model.
   *
   * Ordering is the Control Plane's business: an event stream is single
   * ordered, and a node connection observation that disagrees is applied on
   * its own monotonic `changedAt` when it arrives.
   */
  applyNodeStateProjection(controlPlaneId: string, projection: Pick<
    NodeStateProjectionEvent,
    'nodeId' | 'connectionEnabled' | 'status' | 'health' | 'lastSeenAt' | 'connectionPhase'
  >) {
    const current = this.profile(controlPlaneId);
    const target = current.nodes.find((node) => node.id === projection.nodeId);
    if (!target) return false;
    const connectionEnabled = projection.connectionEnabled ?? target.connectionEnabled;
    const lastSeenAt = projection.lastSeenAt ?? undefined;
    const connectionPhase = projection.connectionPhase ?? undefined;
    if (target.connectionEnabled === connectionEnabled
      && target.status === projection.status
      && target.health === projection.health
      && (target.lastSeenAt ?? undefined) === lastSeenAt
      && (target.connectionPhase ?? undefined) === connectionPhase) return false;
    this.set(controlPlaneId, {
      nodes: current.nodes.map((node) => node.id === projection.nodeId
        ? {
          ...node,
          ...(connectionEnabled === undefined ? {} : { connectionEnabled }),
          status: projection.status,
          health: projection.health,
          lastSeenAt,
          connectionPhase,
        }
        : node),
    });
    return true;
  }
  hasInstance(controlPlaneId: string, instanceId: string) {
    return this.profile(controlPlaneId).instances.some((instance) => instance.id === instanceId);
  }
  /**
   * A lifecycle heartbeat only moves the observation timestamps. It refreshes the
   * heartbeat clock in place: the directory entry's own fields, including the
   * provisioning phases the available-action rule reads, stay owned by the snapshot.
   */
  applyInstanceLifecycleHeartbeat(controlPlaneId: string, heartbeat: ControlPlaneInstanceLifecycleHeartbeatDirectoryEvent) {
    const revisionKey = `${controlPlaneId}\u0000${heartbeat.instanceId}`;
    const currentRevision = this.lifecycleRevisions.get(revisionKey) ?? -1;
    if (currentRevision > heartbeat.revision) return false;
    const current = this.profile(controlPlaneId);
    const target = current.instances.find((instance) => instance.id === heartbeat.instanceId);
    if (!target) return false;
    if (currentRevision === heartbeat.revision) {
      if (heartbeat.updatedAt < target.observedAt) return false;
      if (heartbeat.updatedAt === target.observedAt && (heartbeat.lastHeartbeatAt || '') <= (target.lastHeartbeatAt || '')) return false;
    }
    this.lifecycleRevisions.set(revisionKey, heartbeat.revision);
    const nodeConnectionEnabled = current.nodes.find((node) => node.id === target.nodeId)?.connectionEnabled;
    this.set(controlPlaneId, {
      instances: current.instances.map((instance) => instance.id === heartbeat.instanceId ? {
        ...instance,
        observedAt: laterTimestamp(instance.observedAt, heartbeat.updatedAt) || instance.observedAt,
        lastHeartbeatAt: laterTimestamp(instance.lastHeartbeatAt, heartbeat.lastHeartbeatAt),
        connectionStatus: projectInstanceConnectionStatus({
          current: instance.connectionStatus,
          nodeConnectionEnabled,
          liveness: 'fresh',
        }),
      } : instance),
    });
    return true;
  }
  clearProfile(controlPlaneId: string) {
    const deleted = this.profiles.delete(controlPlaneId);
    this.generations.set(controlPlaneId, this.generation(controlPlaneId) + 1);
    for (const key of this.lifecycleRevisions.keys()) {
      if (key.startsWith(`${controlPlaneId}\u0000`)) this.lifecycleRevisions.delete(key);
    }
    for (const key of this.nodeConnectionChangedAt.keys()) {
      if (key.startsWith(`${controlPlaneId}\u0000`)) this.nodeConnectionChangedAt.delete(key);
    }
    if (deleted) {
      for (const listener of this.listeners.get(controlPlaneId) ?? []) listener();
      for (const listener of this.instanceListeners.get(controlPlaneId) ?? []) listener();
    }
    return deleted;
  }
  subscribe(controlPlaneId: string, listener: Listener) {
    const listeners = this.listeners.get(controlPlaneId) ?? new Set<Listener>();
    listeners.add(listener); this.listeners.set(controlPlaneId, listeners);
    return () => { listeners.delete(listener); };
  }
  subscribeInstances(controlPlaneId: string, listener: Listener) {
    const listeners = this.instanceListeners.get(controlPlaneId) ?? new Set<Listener>();
    listeners.add(listener); this.instanceListeners.set(controlPlaneId, listeners);
    return () => {
      listeners.delete(listener);
      if (!listeners.size) this.instanceListeners.delete(controlPlaneId);
    };
  }
}

export const mobileDirectoryStore = new MobileDirectoryStore();

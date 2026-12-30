import {
  ControlledInstanceSchema,
  type ControlledInstance,
} from "@task-handoff/protocol/control-plane";

export type RuntimeLifecycleObservation = {
  status?: ControlledInstance["status"];
  health?: ControlledInstance["health"];
  connectionStatus?: ControlledInstance["connectionStatus"];
  agentStatus?: ControlledInstance["agentStatus"];
  targetStatus?: ControlledInstance["targetStatus"];
  uiAccessStatus?: ControlledInstance["uiAccessStatus"];
  target?: Partial<ControlledInstance["target"]>;
  workspace?: Partial<ControlledInstance["workspace"]>;
  runtime?: Partial<ControlledInstance["runtime"]>;
};

export type InstanceLifecycleEvent =
  | { type: "start-requested" }
  | { type: "local-process-spawned" }
  | { type: "restart-requested" }
  | { type: "stop-requested" }
  | { type: "stop-failed"; baseline: ControlledInstance }
  | { type: "convergence-restart-requested" }
  | {
      type: "runtime-lifecycle-completed";
      baseline: ControlledInstance;
      observation: RuntimeLifecycleObservation;
    }
  | { type: "stop-completed" }
  | { type: "runtime-exited"; error: unknown }
  | { type: "start-failed"; error: unknown };

function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

function runtimeLifecycleCompleted(
  baseline: ControlledInstance,
  latest: ControlledInstance,
  observation: RuntimeLifecycleObservation,
  observedAt: string,
) {
  const supersededByTerminalLifecycle = latest.stateRevision > baseline.stateRevision
    && ["failed", "stopping", "stopped", "deleting"].includes(latest.status);
  if (supersededByTerminalLifecycle) return latest;
  const hasFreshProcessReport = latest.stateRevision > baseline.stateRevision
    && latest.lastHeartbeatAt !== baseline.lastHeartbeatAt
    && latest.agentStatus === "online";
  const kubernetes = latest.runtime.kind === "kubernetes";
  const localWorkspace = latest.runtime.kind === "local" && observation.workspace?.mode === "persistent-volume"
    ? observation.workspace.path : undefined;
  return ControlledInstanceSchema.parse({
    ...latest,
    ...observation,
    ...(hasFreshProcessReport ? {
      status: latest.status,
      health: latest.health,
      connectionStatus: latest.connectionStatus,
      agentStatus: latest.agentStatus,
      // A process report inherits targetStatus from the stored instance instead
      // of observing it. Keep the adapter's fresh probe result in observation;
      // otherwise a restart racing the first heartbeat restores the stale
      // "unknown" value and disables every endpoint-dependent live sync.
      ...(observation.targetStatus === undefined ? { targetStatus: latest.targetStatus } : {}),
      ...(observation.uiAccessStatus === undefined ? { uiAccessStatus: latest.uiAccessStatus } : {}),
    } : {}),
    ready: hasFreshProcessReport || (kubernetes && observation.status === undefined) ? latest.ready : false,
    // Runtime adapters own endpoint topology. A concurrent controlled-instance
    // report may win process health fields, but it must never replace a target
    // observed by the adapter completing this lifecycle operation.
    target: observation.target ? { ...latest.target, ...observation.target } : latest.target,
    workspace: localWorkspace ? observation.workspace : observation.workspace
      ? hasFreshProcessReport && !kubernetes
        ? {
            ...observation.workspace,
            ...latest.workspace,
            // A successful lifecycle observation explicitly clears workspace
            // errors. Do not let a stale heartbeat restore that error while
            // preserving the heartbeat's other workspace fields.
            ...(Object.prototype.hasOwnProperty.call(observation.workspace, "error")
              ? { error: observation.workspace.error }
              : {}),
          }
        : { ...latest.workspace, ...observation.workspace }
      : latest.workspace,
    runtime: observation.runtime ? { ...latest.runtime, ...observation.runtime } : latest.runtime,
    updatedAt: observedAt,
  });
}

export function reduceInstanceLifecycle(
  current: ControlledInstance,
  event: InstanceLifecycleEvent,
  observedAt = new Date().toISOString(),
) {
  switch (event.type) {
    case "local-process-spawned":
      if (current.runtime.kind !== "local") return current;
      return ControlledInstanceSchema.parse({
        ...current,
        status: "registering",
        ready: false,
        processIncarnationId: undefined,
        updatedAt: observedAt,
      });
    case "start-requested":
      return ControlledInstanceSchema.parse({
        ...current,
        status: "starting",
        ready: false,
        updatedAt: observedAt,
      });
    case "restart-requested":
      return ControlledInstanceSchema.parse({
        ...current,
        status: "stopping",
        ready: false,
        connectionStatus: "offline",
        agentStatus: "offline",
        targetStatus: "unknown",
        uiAccessStatus: "unknown",
        target: { ...current.target, status: "unknown" },
        updatedAt: observedAt,
      });
    case "stop-requested":
      return ControlledInstanceSchema.parse({
        ...current,
        status: "stopping",
        ready: false,
        updatedAt: observedAt,
      });
    case "stop-failed":
      // Failure is an observation, not permission to reverse an accepted stop.
      return current;
    case "convergence-restart-requested":
      return ControlledInstanceSchema.parse({
        ...current,
        build: undefined,
        instanceVersion: undefined,
        ready: false,
        updatedAt: observedAt,
      });
    case "runtime-lifecycle-completed":
      return runtimeLifecycleCompleted(event.baseline, current, event.observation, observedAt);
    case "stop-completed":
      return ControlledInstanceSchema.parse({
        ...current,
        status: "stopped",
        health: "unknown",
        connectionStatus: "offline",
        ready: false,
        agentStatus: "offline",
        targetStatus: "unknown",
        uiAccessStatus: "unknown",
        target: {
          ...current.target,
          status: "unknown",
        },
        updatedAt: observedAt,
      });
    case "runtime-exited":
    case "start-failed":
      return ControlledInstanceSchema.parse({
        ...current,
        status: "failed",
        ready: false,
        health: "failed",
        connectionStatus: "offline",
        agentStatus: "offline",
        targetStatus: "unknown",
        uiAccessStatus: "unknown",
        workspace: {
          ...current.workspace,
          error: errorMessage(event.error),
        },
        updatedAt: observedAt,
      });
  }
}

export function mergeRuntimeLifecycleResult(
  baseline: ControlledInstance,
  latest: ControlledInstance,
  observation: RuntimeLifecycleObservation,
) {
  return reduceInstanceLifecycle(latest, {
    type: "runtime-lifecycle-completed",
    baseline,
    observation,
  });
}

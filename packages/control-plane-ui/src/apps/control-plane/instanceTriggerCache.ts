import type { QueryClient } from "@tanstack/vue-query";
import type { InstanceBoardItem, InstanceTriggerIndex, InstanceTriggerMutationResult, TriggerDeployment } from "../../api/types";
import { markInstanceTriggerProjectionAuthoritative } from "../../api/instanceBoardMerge.ts";
import { updateInstanceBoardData } from "./instanceBoardCache.ts";

type InstanceTriggerSnapshot = NonNullable<InstanceBoardItem["triggers"]>;

export function isAiSessionTriggerDeployment(deployment: TriggerDeployment, sessionId: string) {
  return deployment.target.type === "ai-session" && deployment.target.aiSessionId === sessionId;
}

export function upsertInstanceTriggerBinding(
  queryClient: QueryClient,
  instanceId: string,
  result: InstanceTriggerMutationResult,
) {
  markInstanceTriggerProjectionAuthoritative(instanceId);
  updateInstanceBoardData(queryClient, (instances) => instances.map((instance) => {
    if (instance.id !== instanceId) return instance;
    const snapshot = instance.triggers || emptyTriggerSnapshot();
    const sessionId = result.deployment.target.type === "ai-session" ? result.deployment.target.aiSessionId : undefined;
    const currentConfig = snapshot.configs.find((entry) => entry.configHash === result.config.configHash);
    const deploymentId = result.deployment.deploymentId || result.deployment.configHash;
    const nextEntry = {
      configHash: result.config.configHash,
      config: result.config,
      deployments: [
        ...(currentConfig?.deployments || []).filter((deployment) => (deployment.deploymentId || deployment.configHash) !== deploymentId),
        result.deployment,
      ],
      runtime: result.runtime
        ? [...(currentConfig?.runtime || []).filter((runtime) => (runtime.deploymentId || runtime.configHash) !== deploymentId), result.runtime]
        : currentConfig?.runtime || [],
    };
    const configs = [
      ...snapshot.configs.filter((entry) => entry.configHash !== result.config.configHash),
      nextEntry,
    ];
    const activeSessionTriggerSessionIds = new Set(snapshot.activeSessionTriggerSessionIds || []);
    // A v1 deployment is only one source of session presence. Adding an
    // enabled deployment proves presence, but a missing or disabled deployment
    // cannot prove that no temporary SessionTrigger remains.
    if (sessionId && result.deployment.enabled) activeSessionTriggerSessionIds.add(sessionId);
    return withTriggerSnapshot(instance, {
      ...snapshot,
      configs,
      activeSessionTriggerSessionIds: [...activeSessionTriggerSessionIds].sort(),
      updatedAt: result.deployment.updatedAt,
    });
  }));
}

export function removeInstanceTriggerBinding(
  queryClient: QueryClient,
  instanceId: string,
  sessionId: string,
  configHash: string,
  observedAt = new Date().toISOString(),
) {
  markInstanceTriggerProjectionAuthoritative(instanceId);
  updateInstanceBoardData(queryClient, (instances) => instances.map((instance) => {
    if (instance.id !== instanceId || !instance.triggers) return instance;
    const configs = instance.triggers.configs.flatMap((entry) => {
      if (entry.configHash !== configHash) return [entry];
      const deployments = entry.deployments.filter((deployment) => !isAiSessionTriggerDeployment(deployment, sessionId));
      if (!deployments.length) return [];
      const deploymentIds = new Set(deployments.map((deployment) => deployment.deploymentId || deployment.configHash));
      return [{
        ...entry,
        deployments,
        runtime: entry.runtime.filter((runtime) => deploymentIds.has(runtime.deploymentId || runtime.configHash)),
      }];
    });
    return withTriggerSnapshot(instance, {
      ...instance.triggers,
      configs,
      updatedAt: observedAt,
    });
  }));
}

export function applyInstanceSessionTriggerChange(
  queryClient: QueryClient,
  change: {
    instanceId: string;
    sessionId: string;
    sessionTriggerId: string;
    kind: "created" | "updated" | "removed";
    state?: "active" | "paused" | "exhausted" | "expired" | "cancelled" | "error";
    sessionActive?: boolean;
  },
) {
  markInstanceTriggerProjectionAuthoritative(change.instanceId);
  updateInstanceBoardData(queryClient, (instances) => instances.map((instance) => {
    if (instance.id !== change.instanceId || !instance.triggers) return instance;
    let matchedDeployment = false;
    const configs = instance.triggers.configs.flatMap((entry) => {
      const hasDeployment = entry.deployments.some((deployment) => deployment.deploymentId === change.sessionTriggerId);
      if (!hasDeployment) return [entry];
      matchedDeployment = true;
      const deployments = entry.deployments.flatMap((deployment) => {
        if (deployment.deploymentId !== change.sessionTriggerId) return [deployment];
        return change.kind === "removed" ? [] : [{ ...deployment, enabled: change.state === "active" }];
      });
      if (!deployments.length) return [];
      return [{
        ...entry,
        deployments,
        runtime: entry.runtime.filter((runtime) => runtime.deploymentId !== change.sessionTriggerId),
      }];
    });
    const activeSessionTriggerSessionIds = new Set(instance.triggers.activeSessionTriggerSessionIds || []);
    if (change.sessionActive !== undefined) {
      if (change.sessionActive) activeSessionTriggerSessionIds.add(change.sessionId);
      else activeSessionTriggerSessionIds.delete(change.sessionId);
    } else {
      // Compatibility for v0.0.69: producers without aggregate presence only
      // exposed template deployments. A missing deployment therefore never
      // proves that another temporary SessionTrigger is absent.
      const sessionStillEnabled = hasEnabledSessionDeployment(configs, change.sessionId);
      const sessionTriggerEnabled = change.kind !== "removed"
        && change.state === "active"
        && (!matchedDeployment || sessionStillEnabled);
      if (sessionTriggerEnabled) activeSessionTriggerSessionIds.add(change.sessionId);
      else if (matchedDeployment && !sessionStillEnabled) activeSessionTriggerSessionIds.delete(change.sessionId);
    }
    return withTriggerSnapshot(instance, {
      ...instance.triggers,
      configs,
      activeSessionTriggerSessionIds: [...activeSessionTriggerSessionIds].sort(),
      updatedAt: new Date().toISOString(),
    });
  }));
}

function hasEnabledSessionDeployment(configs: InstanceTriggerSnapshot["configs"], sessionId: string) {
  return configs.some((entry) => entry.deployments.some((deployment) => (
    deployment.enabled && deployment.target.type === "ai-session" && deployment.target.aiSessionId === sessionId
  )));
}

export function replaceInstanceTriggerSnapshot(
  queryClient: QueryClient,
  instanceId: string,
  index: InstanceTriggerIndex,
  observedAt = new Date().toISOString(),
) {
  markInstanceTriggerProjectionAuthoritative(instanceId);
  updateInstanceBoardData(queryClient, (instances) => instances.map((instance) => {
    if (instance.id !== instanceId) return instance;
    if (index.revision !== undefined
      && instance.triggers?.revision !== undefined
      && index.revision < instance.triggers.revision) return instance;
    return withTriggerSnapshot(instance, {
      revision: index.revision ?? instance.triggers?.revision,
      activeSessionTriggerSessionIds: index.activeSessionTriggerSessionIds ?? instance.triggers?.activeSessionTriggerSessionIds ?? [],
      configs: index.configs.map((config) => ({
        configHash: config.configHash,
        config,
        deployments: index.deployments.filter((deployment) => deployment.configHash === config.configHash),
        runtime: index.runtime.filter((runtime) => runtime.configHash === config.configHash),
      })),
      recentRuns: index.recentRuns,
      updatedAt: observedAt,
    });
  }));
}

function withTriggerSnapshot(instance: InstanceBoardItem, triggers: InstanceTriggerSnapshot): InstanceBoardItem {
  return { ...instance, triggers };
}

function emptyTriggerSnapshot(): InstanceTriggerSnapshot {
  return { revision: 0, activeSessionTriggerSessionIds: [], configs: [], recentRuns: [], updatedAt: new Date(0).toISOString() };
}

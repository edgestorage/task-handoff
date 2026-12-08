import {
  TriggerConfigSchema,
  TriggerDeploymentSchema,
  TriggerIndexSchema,
  TriggerRunSchema,
  TriggerRuntimeStateSchema,
  type SessionTrigger,
  type SessionTriggerRun,
  type TriggerConfig,
  type TriggerIndex,
  type TriggerMutationResult,
  type TriggerTemplate,
  type TriggerV2Index,
} from "@task-handoff/protocol/triggers";

const TEMPLATE_LIFECYCLE = "template";

export function projectTriggerV1Index(index: TriggerV2Index, instanceId: string): TriggerIndex {
  const templateById = new Map(index.templates.map((template) => [template.templateId, template]));
  const templatesByHash = new Map<string, { template: TriggerTemplate; config: ReturnType<typeof v1ConfigFromTemplate> }>();
  for (const template of index.templates) {
    const config = v1ConfigFromTemplate(template);
    if (!config) continue;
    const current = templatesByHash.get(template.definitionHash);
    if (!current || Date.parse(template.updatedAt) >= Date.parse(current.template.updatedAt)) {
      templatesByHash.set(template.definitionHash, { template, config });
    }
  }
  const projected = index.sessionTriggers.flatMap((trigger): Array<{ trigger: SessionTrigger; configHash: string; config?: TriggerConfig }> => {
      if (trigger.lifecycle !== TEMPLATE_LIFECYCLE || !trigger.templateRef) return [];
      const template = templateById.get(trigger.templateRef.templateId);
      if (template) {
        const config = v1ConfigFromTemplate(template);
        return config ? [{ trigger, configHash: template.definitionHash }] : [];
      }
      const config = v1ConfigFromSessionTrigger(trigger);
      return config ? [{ trigger, configHash: trigger.templateRef.appliedHash, config }] : [];
    });
  const configsByHash = new Map<string, TriggerConfig>();
  for (const { config } of templatesByHash.values()) {
    configsByHash.set(config.configHash, config);
  }
  for (const entry of projected) {
    if (entry.config && !configsByHash.has(entry.configHash)) {
      configsByHash.set(entry.configHash, entry.config);
    }
  }
  const runByTrigger = new Map<string, SessionTriggerRun[]>();
  for (const run of index.runs) {
    const runs = runByTrigger.get(run.sessionTriggerId) ?? [];
    runs.push(run);
    runByTrigger.set(run.sessionTriggerId, runs);
  }
  const configHashByTrigger = new Map(projected.map((entry) => [entry.trigger.sessionTriggerId, entry.configHash]));
  return TriggerIndexSchema.parse({
    schemaVersion: 1,
    revision: index.revision,
    configs: [...configsByHash.values()],
    deployments: projected.map(({ trigger, configHash }) => TriggerDeploymentSchema.parse({
      configHash,
      deploymentId: trigger.sessionTriggerId,
      instanceId,
      origin: "controlled-instance",
      enabled: trigger.state === "active",
      target: trigger.target,
      localName: trigger.name,
      createdAt: trigger.createdAt,
      updatedAt: trigger.updatedAt,
    })),
    runtime: projected.map(({ trigger, configHash }) => TriggerRuntimeStateSchema.parse({
      configHash,
      deploymentId: trigger.sessionTriggerId,
      instanceId,
      status: v1RuntimeStatus(trigger),
      lastTriggeredAt: latest(runByTrigger.get(trigger.sessionTriggerId)?.map((run) => run.startedAt)),
      lastCompletedAt: latest(runByTrigger.get(trigger.sessionTriggerId)?.map((run) => run.completedAt).filter((value): value is string => Boolean(value))),
      lastSkippedAt: latest(runByTrigger.get(trigger.sessionTriggerId)?.filter((run) => run.status === "skipped").map((run) => run.completedAt).filter((value): value is string => Boolean(value))),
      lastError: runByTrigger.get(trigger.sessionTriggerId)?.find((run) => run.status === "failed" || run.status === "unknown")?.error,
      runCount: trigger.runsAccepted,
      skippedCount: trigger.runsSkipped,
    })),
    recentRuns: projected.flatMap(({ trigger }) => (runByTrigger.get(trigger.sessionTriggerId) ?? []).map((run) => v1Run(trigger, run, configHashByTrigger.get(trigger.sessionTriggerId)!)))
      .sort((left, right) => Date.parse(right.startedAt) - Date.parse(left.startedAt))
      .slice(0, 100),
    activeSessionTriggerSessionIds: [...new Set(index.sessionTriggers
      .filter((trigger) => trigger.state === "active")
      .map((trigger) => trigger.target.aiSessionId))].sort(),
  });
}

export function projectTriggerV1Entry(index: TriggerV2Index, instanceId: string, configHash: string): ReturnType<typeof projectTriggerV1Index> | undefined {
  const projected = projectTriggerV1Index(index, instanceId);
  return projected.configs.some((config) => config.configHash === configHash) ? projected : undefined;
}

export function projectTriggerV1ConfigEntry(index: TriggerV2Index, instanceId: string, configHash: string) {
  const projected = projectTriggerV1Entry(index, instanceId, configHash);
  if (!projected) return undefined;
  return {
    config: projected.configs.find((config) => config.configHash === configHash)!,
    deployments: projected.deployments.filter((deployment) => deployment.configHash === configHash),
    runtime: projected.runtime.filter((runtime) => runtime.configHash === configHash),
    recentRuns: projected.recentRuns.filter((run) => run.configHash === configHash),
  };
}

export function projectSessionTriggerV1Result(
  trigger: SessionTrigger,
  template: TriggerTemplate,
  instanceId: string,
): TriggerMutationResult {
  const index = projectTriggerV1Index({
    schemaVersion: 2,
    revision: 0,
    templates: [template],
    sessionTriggers: [trigger],
    runs: [],
    sessionTriggerChanges: [],
    requestReceipts: [],
    sourceReceipts: [],
  }, instanceId);
  const config = index.configs.find((entry) => entry.configHash === template.definitionHash)!;
  const deployment = index.deployments.find((entry) => entry.deploymentId === trigger.sessionTriggerId)!;
  const runtime = index.runtime.find((entry) => entry.deploymentId === trigger.sessionTriggerId)!;
  return { config, deployment, runtime };
}

function v1RuntimeStatus(trigger: SessionTrigger) {
  if (trigger.activeRunIds.length) return "running" as const;
  if (trigger.state === "error") return "error" as const;
  return trigger.state === "active" ? "idle" as const : "disabled" as const;
}

function v1ConfigFromTemplate(template: TriggerTemplate): TriggerConfig | undefined {
  const parsed = TriggerConfigSchema.safeParse({
    configHash: template.definitionHash,
    name: template.name,
    description: template.description,
    source: template.source,
    action: template.action,
    policy: template.policy,
    createdAt: template.createdAt,
    updatedAt: template.updatedAt,
  });
  return parsed.success ? parsed.data : undefined;
}

function v1ConfigFromSessionTrigger(trigger: SessionTrigger): TriggerConfig | undefined {
  const parsed = TriggerConfigSchema.safeParse({
    configHash: trigger.templateRef!.appliedHash,
    name: trigger.name,
    description: trigger.description,
    source: trigger.source,
    action: trigger.action,
    policy: trigger.policy,
    createdAt: trigger.createdAt,
    updatedAt: trigger.updatedAt,
  });
  return parsed.success ? parsed.data : undefined;
}

function v1Run(trigger: SessionTrigger, run: SessionTriggerRun, configHash: string) {
  return TriggerRunSchema.parse({
    id: run.runId,
    configHash,
    deploymentId: trigger.sessionTriggerId,
    instanceId: run.instanceId,
    eventType: run.eventType === "script" ? "manual" : run.eventType,
    status: run.status === "reserved" || run.status === "running"
      ? "started"
      : run.status === "unknown"
        ? "failed"
        : run.status,
    target: run.target,
    promptPreview: run.promptPreview,
    eventSummary: run.eventSummary,
    error: run.error,
    startedAt: run.startedAt,
    completedAt: run.completedAt,
  });
}

function latest(values: string[] | undefined) {
  return values?.sort((left, right) => Date.parse(right) - Date.parse(left))[0];
}

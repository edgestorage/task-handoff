import type { ControlledInstance } from "@task-handoff/protocol/control-plane";
import { controlledInstanceTriggerCapabilities, createEntityId } from "@task-handoff/protocol/control-plane";
import type { AiSessionSummary } from "@task-handoff/protocol/ai-sessions";
import {
  ControlPlaneTriggersSchema,
  ControlPlaneTriggerTemplatesSchema,
  ControlPlaneTriggerTemplateCandidatesSchema,
  ControlPlaneTriggerTemplatePropagationInputSchema,
  ControlPlaneTriggerTemplatePropagationResultSchema,
  ControlPlaneTriggerRunResultSchema,
  SessionTriggerCandidateListSchema,
  SessionTriggerApplyTemplateInputSchema,
  SessionTriggerCreateInputSchema,
  SessionTriggerDeleteResultSchema,
  SessionTriggerDeltaSchema,
  SessionTriggerMemberDirectorySnapshotSchema,
  SessionTriggerMutationResultSchema,
  SessionTriggerPropagationResultSchema,
  SessionTriggerRunAdmissionResultSchema,
  SessionTriggerRunRequestSchema,
  SessionTriggerRunSchema,
  SessionTriggerSourceBindingListSchema,
  SessionTriggerSchema,
  SessionTriggerSnapshotSchema,
  SessionTriggerUnbindResultSchema,
  SessionTriggerUpdateInputSchema,
  TriggerSourceEventSchema,
  TriggerConfigSchema,
  TriggerDeploymentSchema,
  TriggerMutationResultSchema,
  TriggerPolicySchema,
  TriggerPresenceDeltaSchema,
  TriggerPresenceSnapshotSchema,
  TriggerRuntimeStateSchema,
  TriggerIndexSchema,
  TriggerSessionChangedEventSchema,
  TriggerSourceSchema,
  TriggerTemplateCatalogDeltaSchema,
  TriggerTemplateCatalogSnapshotSchema,
  TriggerTemplateSchema,
  triggerDefinitionHash,
  triggerScriptLifetimeAvailable,
  type ControlPlaneTriggerMutationFailure,
  type SessionTrigger,
  type SessionTriggerSourceBindingList,
  type TriggerSourceEvent,
  type TriggerConfig,
  type TriggerTemplate,
} from "@task-handoff/protocol/triggers";
import type { ControlPlaneDatabase } from "../persistence/database/index.ts";
import type {
  ControlPlaneRecordCollection,
  ControlPlaneTriggerPresenceChange,
} from "../persistence/database/repository.ts";
import type {
  TriggerTemplateMemberRecord,
  TriggerTemplateSnapshotRecord,
} from "../persistence/database/trigger-catalog-records.ts";
import {
  ControlPlaneTriggerTemplateRecordSchema,
  normalizeTriggerTemplateRecord,
  type ControlPlaneTriggerTemplateRecord,
} from "../persistence/database/trigger-template-records.ts";
import {
  ApplyControlPlaneTriggerSchema,
  BindAiSessionTriggerSchema,
  CreateControlPlaneTriggerSchema,
  UpdateControlPlaneTriggerSchema,
} from "./inputs.ts";
import { now, throwNotFound } from "../common/helpers.ts";
import type { ControlPlaneActor } from "../auth/authorization.ts";
import { authorizeSessionTriggerSource } from "./source-authorization.ts";

const TRIGGER_FANOUT_CONCURRENCY = 8;

type ControlPlaneTriggerMutationDirectory = {
  items: ControlledInstance[];
  partialFailures: ControlPlaneTriggerMutationFailure[];
};

export type ControlPlaneTriggerEvent = {
  type: string;
  payload?: unknown;
  scope?: { instanceId?: unknown; [key: string]: unknown };
};

export type ControlPlaneTriggerServiceOptions = {
  triggers: ControlPlaneRecordCollection<ControlPlaneTriggerTemplateRecord>;
  database?: ControlPlaneDatabase;
  listInstances: () => Promise<ControlledInstance[]>;
  listAiSessions: (options?: { refresh?: boolean }) => Promise<{
    instances: Array<{
      instanceId: string;
      aiSessions: { sessions: AiSessionSummary[] };
    }>;
  }>;
  listMutationInstances?: (options?: { refresh?: boolean }) => Promise<ControlPlaneTriggerMutationDirectory>;
  requireInstance: (instanceId: string) => Promise<ControlledInstance>;
  refreshInstance?: (instanceId: string) => Promise<ControlledInstance>;
  instanceRequest: (instance: ControlledInstance, route: string, init?: RequestInit) => Promise<unknown>;
};

export class ControlPlaneTriggerService {
  private readonly triggers: ControlPlaneRecordCollection<ControlPlaneTriggerTemplateRecord>;
  private readonly database?: ControlPlaneDatabase;
  private readonly listInstances: ControlPlaneTriggerServiceOptions["listInstances"];
  private readonly listAiSessions: ControlPlaneTriggerServiceOptions["listAiSessions"];
  private readonly listMutationInstances: NonNullable<ControlPlaneTriggerServiceOptions["listMutationInstances"]>;
  private readonly requireInstance: ControlPlaneTriggerServiceOptions["requireInstance"];
  private readonly refreshInstance: NonNullable<ControlPlaneTriggerServiceOptions["refreshInstance"]>;
  private readonly instanceRequest: ControlPlaneTriggerServiceOptions["instanceRequest"];
  private presenceQueue: Promise<void> = Promise.resolve();
  private readonly presenceRevisions = new Map<string, number>();
  private readonly directoryPresenceRevisions = new Map<string, number>();
  private readonly revisionedPresenceDirectories = new Set<string>();
  private readonly presenceReconcileInFlight = new Map<string, Promise<void>>();

  constructor(options: ControlPlaneTriggerServiceOptions) {
    this.triggers = options.triggers;
    this.database = options.database;
    this.listInstances = options.listInstances;
    this.listAiSessions = options.listAiSessions;
    this.listMutationInstances = options.listMutationInstances
      ?? (async () => ({ items: await options.listInstances(), partialFailures: [] }));
    this.requireInstance = options.requireInstance;
    this.refreshInstance = options.refreshInstance ?? options.requireInstance;
    this.instanceRequest = options.instanceRequest;
  }

  async syncInstanceTriggerCatalog(instanceId: string, input: unknown) {
    const snapshot = SessionTriggerMemberDirectorySnapshotSchema.parse(input);
    await this.requireInstance(instanceId);
    const result = await this.requireTriggerCatalog().syncInstanceSnapshot(instanceId, snapshot);
    await this.persistTemplateSnapshots(snapshot.members.flatMap((member) => member.templateId ? [member.templateId] : []));
    return result;
  }

  async deleteInstanceTriggerCatalog(instanceId: string) {
    return this.enqueuePresence(async () => {
      const result = await this.requireTriggerCatalog().deleteInstance(instanceId);
      this.presenceRevisions.delete(instanceId);
      this.directoryPresenceRevisions.delete(instanceId);
      this.revisionedPresenceDirectories.delete(instanceId);
      return result;
    });
  }

  async syncInstanceTriggerPresence(
    instanceId: string,
    activeSessionIds: readonly string[],
    instanceRevision: number,
  ) {
    const revision = normalizeTriggerRevision(instanceRevision);
    return this.enqueuePresence(() => this.applyDirectoryPresence(instanceId, activeSessionIds, revision));
  }

  async reconcileInstanceTriggerPresence(instances: readonly ControlledInstance[]) {
    const snapshots = instances.flatMap((instance) => instance.triggers ? [{
      instanceId: instance.id,
      activeSessionIds: instance.triggers.activeSessionTriggerSessionIds ?? [],
      revision: normalizeTriggerRevision(instance.triggers.revision),
    }] : []);
    if (!snapshots.length) return;
    await this.enqueuePresence(async () => {
      for (const snapshot of snapshots) {
        await this.applyDirectoryPresence(snapshot.instanceId, snapshot.activeSessionIds, snapshot.revision);
      }
    });
  }

  async applyTriggerEvent(event: ControlPlaneTriggerEvent) {
    if (event.type === "instance.deleted") {
      const instanceId = eventInstanceId(event);
      if (!instanceId) return false;
      await this.deleteInstanceTriggerCatalog(instanceId);
      return true;
    }
    if (event.type === "trigger.session.changed") {
      return this.applyTriggerSessionChangedEvent(event);
    }
    if (event.type === "trigger.updated") {
      return this.applyTriggerIndexEvent(event);
    }
    return false;
  }

  async listTriggerTemplateCatalog(sinceRevision?: number) {
    const repository = this.requireTriggerCatalog();
    const revision = await repository.getRevision();
    const [members, snapshots] = await Promise.all([
      repository.listTemplateMembers(),
      repository.listTemplateSnapshots(),
    ]);
    const entries = await this.templateCatalogEntries(members, snapshots);
    if (sinceRevision === undefined || sinceRevision > revision) {
      return TriggerTemplateCatalogSnapshotSchema.parse({ revision, templates: entries });
    }
    const changes = await repository.listChangesSince(sinceRevision);
    const current = new Map(entries.map((entry) => [entry.templateId, entry] as const));
    const touched = new Set(changes
      .filter((change) => change.kind === "template" && change.templateId)
      .map((change) => change.templateId as string));
    return TriggerTemplateCatalogDeltaSchema.parse({
      revision,
      sinceRevision,
      templates: [...touched].flatMap((templateId) => current.has(templateId) ? [current.get(templateId)] : []),
      removedTemplateIds: [...touched].filter((templateId) => !current.has(templateId)),
    });
  }

  async listSessionTriggerPresence(sinceRevision?: number) {
    const repository = this.requireTriggerCatalog();
    const revision = await repository.getRevision();
    const presences = (await repository.listPresence()).map((presence) => ({
      instanceId: presence.instanceId,
      sessionId: presence.sessionId,
      active: presence.active,
      revision: presence.instanceRevision,
    })).sort((left, right) => left.instanceId.localeCompare(right.instanceId) || left.sessionId.localeCompare(right.sessionId));
    if (sinceRevision === undefined || sinceRevision > revision) {
      return TriggerPresenceSnapshotSchema.parse({ revision, presences });
    }
    const changes = await repository.listChangesSince(sinceRevision);
    const current = new Map(presences.map((presence) => [triggerSessionKey(presence.instanceId, presence.sessionId), presence] as const));
    const touched = new Map<string, { instanceId: string; sessionId: string }>();
    for (const change of changes) {
      if (change.kind !== "presence") continue;
      touched.set(triggerSessionKey(change.instanceId, change.sessionId), {
        instanceId: change.instanceId,
        sessionId: change.sessionId,
      });
    }
    return TriggerPresenceDeltaSchema.parse({
      revision,
      sinceRevision,
      upserts: [...touched].flatMap(([key]) => current.has(key) ? [current.get(key)] : []),
      removed: [...touched].flatMap(([key, ref]) => current.has(key) ? [] : [ref]),
    });
  }

  async listTriggers() {
    const instances = await this.listInstances();
    const groups = new Map<string, {
      templateId?: string;
      configHash: string;
      config: unknown;
      deploymentCount: number;
      enabledCount: number;
      runningCount: number;
      errorCount: number;
      ownedByControlPlane: boolean;
      controlPlaneDeploymentCount: number;
      deployments: unknown[];
      recentRuns: unknown[];
    }>();
    for (const record of await this.triggers.list()) {
      const config = publicTriggerConfig(record);
      if (!config) continue;
      const current = groups.get(record.configHash);
      if (current) {
        current.templateId ??= triggerRecordTemplateId(record);
        continue;
      }
      groups.set(record.configHash, {
        templateId: triggerRecordTemplateId(record),
        configHash: record.configHash,
        config,
        deploymentCount: 0,
        enabledCount: 0,
        runningCount: 0,
        errorCount: 0,
        ownedByControlPlane: true,
        controlPlaneDeploymentCount: 0,
        deployments: [],
        recentRuns: [],
      });
    }
    for (const instance of instances) {
      const triggerState = instance.triggers;
      for (const item of triggerState?.configs || []) {
        const current = groups.get(item.configHash) || {
          configHash: item.configHash,
          config: item.config,
          deploymentCount: 0,
          enabledCount: 0,
          runningCount: 0,
          errorCount: 0,
          ownedByControlPlane: false,
          controlPlaneDeploymentCount: 0,
          deployments: [],
          recentRuns: [],
        };
        const deployments = (item.deployments || []).map((deployment) => ({
          instanceId: instance.id,
          instanceName: instance.name,
          deployment,
          runtime: (item.runtime || []).find((runtime) => runtime.deploymentId
            ? runtime.deploymentId === deployment.deploymentId
            : runtime.configHash === deployment.configHash),
        }));
        current.deploymentCount += deployments.length;
        current.enabledCount += deployments.filter((entry) => Boolean((entry.deployment as { enabled?: boolean }).enabled)).length;
        current.controlPlaneDeploymentCount += deployments.filter((entry) => (entry.deployment as { origin?: string }).origin === "control-plane").length;
        current.runningCount += (item.runtime || []).filter((runtime) => runtime.status === "running").length;
        current.errorCount += (item.runtime || []).filter((runtime) => runtime.status === "error").length;
        current.deployments.push(...deployments);
        current.recentRuns.push(...(triggerState.recentRuns || []).filter((run) => run.configHash === item.configHash).map((run) => ({ ...run, instanceId: instance.id, instanceName: instance.name })));
        groups.set(item.configHash, current);
      }
    }
    return ControlPlaneTriggersSchema.parse({
      updatedAt: new Date().toISOString(),
      triggers: [...groups.values()].sort((a, b) => String((a.config as { name?: string }).name || a.configHash).localeCompare(String((b.config as { name?: string }).name || b.configHash))),
    });
  }

  async listTriggerTemplates() {
    return ControlPlaneTriggerTemplatesSchema.parse({
      updatedAt: new Date().toISOString(),
      templates: (await this.triggers.list())
        .map((record) => this.publicTemplate(record))
        .sort((left, right) => left.name.localeCompare(right.name)),
    });
  }

  async createTrigger(input: unknown) {
    const parsed = CreateControlPlaneTriggerSchema.parse(input || {});
    const timestamp = now();
    const policy = TriggerPolicySchema.parse(parsed.policy || {});
    const configHash = triggerDefinitionHash({ source: parsed.source, action: parsed.action, policy });
    const templateId = createEntityId("tpl");
    const record = ControlPlaneTriggerTemplateRecordSchema.parse({
      id: templateId,
      templateId,
      configHash,
      name: parsed.name,
      description: parsed.description,
      source: parsed.source,
      action: parsed.action,
      policy,
      createdAt: timestamp,
      updatedAt: timestamp,
    });
    return this.triggers.put(record);
  }

  async createTriggerTemplate(input: unknown) {
    return this.publicTemplate(await this.createTrigger(input));
  }

  async updateTrigger(reference: string, input: unknown) {
    const existing = await this.requireTrigger(reference);
    const parsed = UpdateControlPlaneTriggerSchema.parse(input || {});
    const timestamp = now();
    const policy = TriggerPolicySchema.parse({
      ...existing.policy,
      ...parsed.policy,
    });
    const source = parsed.source.type === "script" && existing.source.type === "script" && parsed.source.runWithInstance === undefined
      ? { ...parsed.source, runWithInstance: existing.source.runWithInstance }
      : parsed.source;
    const configHash = triggerDefinitionHash({ source, action: parsed.action, policy });
    const record = ControlPlaneTriggerTemplateRecordSchema.parse({
      id: existing.id,
      templateId: triggerRecordTemplateId(existing),
      configHash,
      name: parsed.name,
      description: parsed.description,
      source,
      action: parsed.action,
      policy,
      createdAt: existing.createdAt,
      updatedAt: timestamp,
    });
    await this.triggers.put(record);
    await this.persistTriggerTemplateSnapshot(record);
    await this.recordTriggerTemplateChange(triggerRecordTemplateId(record));
    return {
      previousDefinitionHash: existing.configHash,
      trigger: record,
      template: this.publicTemplate(record),
      results: [],
      partialFailures: [] as ControlPlaneTriggerMutationFailure[],
    };
  }

  async updateTriggerWithCandidates(reference: string, input: unknown) {
    const result = await this.updateTrigger(reference, input);
    let candidates: Array<{ instanceId: string; instanceName?: string; candidate: unknown }> = [];
    let candidatePartialFailures: ControlPlaneTriggerMutationFailure[] = [];
    try {
      const discovered = await this.listTemplateCandidates(result.template.templateId);
      candidates = discovered.candidates;
      candidatePartialFailures = discovered.partialFailures.map((failure) => ({
        scope: "instance" as const,
        instanceId: failure.instanceId,
        code: failure.code,
        message: failure.message,
      }));
    } catch (error) {
      candidatePartialFailures = [triggerDiscoveryFailure(error)];
    }
    return {
      previousDefinitionHash: result.previousDefinitionHash,
      template: result.template,
      candidates,
      candidatePartialFailures,
    };
  }

  async deleteTrigger(reference: string) {
    const existing = await this.requireTrigger(reference);
    const templateId = triggerRecordTemplateId(existing);
    const directory = await this.listMutationInstances();
    const partialFailures = [...directory.partialFailures];
    const results: Array<{ instanceId: string; deleted: boolean }> = [];
    await mapConcurrent(directory.items, TRIGGER_FANOUT_CONCURRENCY, async (instance) => {
      try {
        await this.trustedInstanceRequest(instance, `/trigger-templates/${encodeURIComponent(templateId)}`, { method: "DELETE" });
        results.push({ instanceId: instance.id, deleted: true });
      } catch (error) {
        if (isMissingTriggerTemplateError(error)) {
          results.push({ instanceId: instance.id, deleted: false });
          return;
        }
        partialFailures.push(triggerInstanceMutationFailure(instance, error));
      }
    });
    await this.triggers.delete(existing.id);
    await this.recordTriggerTemplateChange(templateId);
    return {
      templateId,
      configHash: existing.configHash,
      deletedTemplate: true,
      results,
      partialFailures,
    };
  }

  async applyTrigger(reference: string, input: unknown) {
    const record = await this.requireTrigger(reference);
    const parsed = ApplyControlPlaneTriggerSchema.parse(input || {});
    const results = await mapConcurrent(parsed.instanceIds, TRIGGER_FANOUT_CONCURRENCY, async (instanceId) => {
      const instance = await this.requireInstance(instanceId);
      const data = await this.applyTemplateToSession(instance, record, parsed.target.aiSessionId, {
        enabled: parsed.enabled,
        clientRequestId: `control-plane-apply-${triggerRecordTemplateId(record)}`,
      });
      return { instanceId, data };
    });
    return {
      templateId: triggerRecordTemplateId(record),
      configHash: record.configHash,
      results,
    };
  }

  async listInstanceTriggers(instanceId: string) {
    const instance = await this.requireInstance(instanceId);
    return this.trustedInstanceRequest(instance, "/triggers");
  }

  async listSessionTriggers(instanceId: string, sessionId: string) {
    const instance = await this.requireInstance(instanceId);
    return SessionTriggerSnapshotSchema.parse(await this.trustedInstanceRequest(
      instance,
      `/ai-sessions/${encodeURIComponent(sessionId)}/triggers`,
    ));
  }

  async syncSessionTriggers(instanceId: string, sessionId: string, sinceRevision: number) {
    const instance = await this.requireInstance(instanceId);
    return SessionTriggerDeltaSchema.parse(await this.trustedInstanceRequest(
      instance,
      `/ai-sessions/${encodeURIComponent(sessionId)}/triggers?sinceRevision=${encodeURIComponent(String(sinceRevision))}`,
    ));
  }

  async createSessionTrigger(instanceId: string, sessionId: string, input: unknown, actor?: ControlPlaneActor) {
    const parsed = SessionTriggerCreateInputSchema.parse(input || {});
    if (parsed.target.aiSessionId !== sessionId) {
      throw triggerError("TRIGGER_TARGET_MISMATCH", "The trigger target must match the receiving session.", 409);
    }
    await this.authorizeSource(parsed.source, parsed.sourceRef, instanceId, sessionId, actor);
    const instance = await this.requireInstance(instanceId);
    this.assertScriptLifetimeAvailable(instance, parsed.source);
    return SessionTriggerMutationResultSchema.parse(await this.trustedInstanceRequest(
      instance,
      `/ai-sessions/${encodeURIComponent(sessionId)}/triggers`,
      jsonRequest("POST", parsed),
    ));
  }

  async applySessionTriggerTemplate(instanceId: string, sessionId: string, input: unknown, actor?: ControlPlaneActor) {
    const parsed = SessionTriggerApplyTemplateInputSchema.parse(input || {});
    const templateId = (input as { templateId?: unknown } | undefined)?.templateId;
    const record = typeof templateId === "string" ? await this.findTrigger(templateId) : undefined;
    if (!record) throwNotFound("TRIGGER_TEMPLATE_NOT_FOUND", `Trigger template ${String(templateId)} was not found.`);
    if (parsed.target.aiSessionId !== sessionId) {
      throw triggerError("TRIGGER_TARGET_MISMATCH", "The trigger target must match the receiving session.", 409);
    }
    await this.authorizeSource(record.source, parsed.sourceRef, instanceId, sessionId, actor);
    const instance = await this.requireInstance(instanceId);
    await this.installTemplateOnInstance(instance, record);
    return SessionTriggerMutationResultSchema.parse(await this.trustedInstanceRequest(
      instance,
      `/ai-sessions/${encodeURIComponent(sessionId)}/triggers/apply`,
      jsonRequest("POST", {
        ...parsed,
        templateId,
      }),
    ));
  }

  async listSessionTriggerRuns(instanceId: string, sessionId: string) {
    const instance = await this.requireInstance(instanceId);
    return SessionTriggerRunSchema.array().parse(await this.trustedInstanceRequest(
      instance,
      `/ai-sessions/${encodeURIComponent(sessionId)}/triggers/runs`,
    ));
  }

  async updateSessionTrigger(instanceId: string, sessionId: string, sessionTriggerId: string, input: unknown, actor?: ControlPlaneActor) {
    const parsed = SessionTriggerUpdateInputSchema.parse(input || {});
    const snapshot = await this.listSessionTriggers(instanceId, sessionId);
    const current = snapshot.triggers.find((trigger) => trigger.sessionTriggerId === sessionTriggerId);
    if (!current) {
      throwNotFound("TRIGGER_SESSION_TRIGGER_NOT_FOUND", `Session trigger ${sessionTriggerId} was not found.`);
    }
    const source = parsed.source ?? current.source;
    const sourceRef = source.type === "ai-session" ? current.sourceRef : undefined;
    await this.authorizeSource(source, sourceRef, instanceId, sessionId, actor);
    const instance = await this.requireInstance(instanceId);
    if (parsed.source) this.assertScriptLifetimeAvailable(instance, source);
    return SessionTriggerSchema.parse(await this.trustedInstanceRequest(
      instance,
      `/ai-sessions/${encodeURIComponent(sessionId)}/triggers/${encodeURIComponent(sessionTriggerId)}`,
      jsonRequest("PATCH", parsed),
    ));
  }

  async removeSessionTrigger(instanceId: string, sessionId: string, sessionTriggerId: string) {
    const instance = await this.requireInstance(instanceId);
    return SessionTriggerDeleteResultSchema.parse(await this.trustedInstanceRequest(
      instance,
      `/ai-sessions/${encodeURIComponent(sessionId)}/triggers/${encodeURIComponent(sessionTriggerId)}`,
      { method: "DELETE" },
    ));
  }

  async cancelSessionTrigger(instanceId: string, sessionId: string, sessionTriggerId: string) {
    const instance = await this.requireInstance(instanceId);
    return SessionTriggerSchema.parse(await this.trustedInstanceRequest(
      instance,
      `/ai-sessions/${encodeURIComponent(sessionId)}/triggers/${encodeURIComponent(sessionTriggerId)}/cancel`,
      { method: "POST" },
    ));
  }

  async runSessionTrigger(instanceId: string, sessionId: string, sessionTriggerId: string, input: unknown) {
    const parsed = SessionTriggerRunRequestSchema.parse(input || {});
    const instance = await this.requireInstance(instanceId);
    return SessionTriggerRunAdmissionResultSchema.parse(await this.trustedInstanceRequest(
      instance,
      `/ai-sessions/${encodeURIComponent(sessionId)}/triggers/${encodeURIComponent(sessionTriggerId)}/run`,
      jsonRequest("POST", parsed),
    ));
  }

  async listSessionTriggerSourceBindings(instanceId: string): Promise<SessionTriggerSourceBindingList> {
    const instance = await this.requireInstance(instanceId);
    return SessionTriggerSourceBindingListSchema.parse(await this.trustedInstanceRequest(
      instance,
      "/internal/node-agent/session-trigger-sources",
    ));
  }

  async listSessionTriggerSourceBindingDirectory(options: { refresh?: boolean } = {}): Promise<{
    instances: ControlledInstance[];
    bindings: SessionTriggerSourceBindingList["bindings"];
    partialFailures: ControlPlaneTriggerMutationFailure[];
  }> {
    const directory = await this.listMutationInstances(options);
    const settled = await Promise.all(directory.items.map(async (instance) => {
      try {
        const list = await this.listSessionTriggerSourceBindings(instance.id);
        return { instanceId: instance.id, bindings: list.bindings };
      } catch (error) {
        const record = error && typeof error === "object" ? error as Record<string, unknown> : {};
        return {
          instanceId: instance.id,
          failure: {
            scope: "instance" as const,
            instanceId: instance.id,
            code: typeof record.code === "string" ? record.code : "TRIGGER_SOURCE_BINDINGS_UNAVAILABLE",
            message: error instanceof Error ? error.message : `Session trigger source bindings for ${instance.id} are unavailable.`,
          },
        };
      }
    }));
    return {
      instances: directory.items,
      bindings: settled.flatMap((entry) => "bindings" in entry ? entry.bindings : []),
      partialFailures: [
        ...directory.partialFailures,
        ...settled.flatMap((entry) => "failure" in entry ? [entry.failure] : []),
      ],
    };
  }

  async forwardSessionTriggerSourceEvent(instanceId: string, input: TriggerSourceEvent) {
    const instance = await this.requireInstance(instanceId);
    const event = TriggerSourceEventSchema.parse(input);
    return this.trustedInstanceRequest(instance, "/internal/node-agent/session-trigger-sources/events", jsonRequest("POST", event));
  }

  private trustedInstanceRequest(instance: ControlledInstance, route: string, init: RequestInit = {}) {
    if (!instance.registrationToken) {
      throw triggerError(
        "TRIGGER_INSTANCE_CREDENTIAL_MISSING",
        `Instance ${instance.id} has no registration credential for trusted trigger operations.`,
        503,
      );
    }
    const headers = new Headers(init.headers);
    headers.set("authorization", `Bearer ${instance.registrationToken}`);
    return this.instanceRequest(instance, route, { ...init, headers });
  }

  private async authorizeSource(
    source: SessionTrigger["source"],
    sourceRef: SessionTrigger["sourceRef"],
    targetInstanceId: string,
    targetSessionId: string,
    actor?: ControlPlaneActor,
  ) {
    await authorizeSessionTriggerSource({
      source,
      sourceRef,
      targetInstanceId,
      targetSessionId,
      actor,
      listAiSessions: this.listAiSessions,
      requireInstance: this.requireInstance,
    });
  }

  async listTemplateCandidates(reference: string) {
    const record = await this.requireTrigger(reference);
    const templateId = triggerRecordTemplateId(record);
    const directory = await this.listMutationInstances();
    const candidates: Array<{ instanceId: string; instanceName?: string; candidate: unknown }> = [];
    const partialFailures: Array<{ instanceId: string; code: string; message: string }> = directory.partialFailures.map((failure) => ({
      instanceId: failure.instanceId ?? failure.nodeId ?? "unavailable",
      code: failure.code,
      message: failure.message,
    }));
    await mapConcurrent(directory.items, TRIGGER_FANOUT_CONCURRENCY, async (instance) => {
      try {
        const data = SessionTriggerCandidateListSchema.parse(await this.trustedInstanceRequest(
          instance,
          `/trigger-templates/${encodeURIComponent(templateId)}/session-triggers`,
        ));
        candidates.push(...data.candidates.map((candidate) => ({
          instanceId: instance.id,
          instanceName: instance.name,
          candidate,
        })));
      } catch (error) {
        const failure = triggerInstanceMutationFailure(instance, error);
        partialFailures.push({ instanceId: instance.id, code: failure.code, message: failure.message });
      }
    });
    return ControlPlaneTriggerTemplateCandidatesSchema.parse({
      templateId,
      candidates,
      partialFailures,
    });
  }

  async propagateTemplate(reference: string, input: unknown) {
    const record = await this.requireTrigger(reference);
    const parsed = ControlPlaneTriggerTemplatePropagationInputSchema.parse(input || {});
    const templateId = triggerRecordTemplateId(record);
    if (parsed.definitionHash !== record.configHash) {
      const error = new Error("The trigger template changed before propagation.");
      Object.assign(error, { statusCode: 409, code: "TRIGGER_TEMPLATE_CHANGED" });
      throw error;
    }
    const directory = await this.listMutationInstances();
    const groups = new Map<string, typeof parsed.items>();
    for (const item of parsed.items) {
      const items = groups.get(item.instanceId) ?? [];
      items.push(item);
      groups.set(item.instanceId, items);
    }
    const partialFailures: ControlPlaneTriggerMutationFailure[] = [...directory.partialFailures];
    const results: Array<{
      instanceId: string;
      sessionId: string;
      sessionTriggerId: string;
      updated: boolean;
      forked: boolean;
      error?: { code: string; message: string };
    }> = [];
    await mapConcurrent([...groups.entries()], TRIGGER_FANOUT_CONCURRENCY, async ([instanceId, items]) => {
      let instance: ControlledInstance;
      try {
        instance = await this.requireInstance(instanceId);
      } catch (error) {
        const failure = triggerInstanceFailure(instanceId, error);
        partialFailures.push(failure);
        results.push(...items.map((item) => ({
          instanceId,
          sessionId: item.sessionId,
          sessionTriggerId: item.sessionTriggerId,
          updated: false,
          forked: false,
          error: { code: failure.code, message: failure.message },
        })));
        return;
      }
      try {
        await this.installTemplateOnInstance(instance, record);
        const data = await this.trustedInstanceRequest(instance, `/trigger-templates/${encodeURIComponent(templateId)}/propagate`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            source: record.source,
            action: record.action,
            policy: record.policy,
            definitionHash: record.configHash,
            templateName: record.name,
            includeForked: parsed.includeForked,
            items: items.map((item) => ({ sessionId: item.sessionId, sessionTriggerId: item.sessionTriggerId })),
          }),
        });
        const propagated = SessionTriggerPropagationResultSchema.parse(data);
        results.push(...propagated.results.map((item) => ({ ...item, instanceId })));
      } catch (error) {
        const failure = triggerInstanceMutationFailure(instance, error);
        partialFailures.push(failure);
        results.push(...items.map((item) => ({
          instanceId,
          sessionId: item.sessionId,
          sessionTriggerId: item.sessionTriggerId,
          updated: false,
          forked: false,
          error: { code: failure.code, message: failure.message },
        })));
      }
    });
    return ControlPlaneTriggerTemplatePropagationResultSchema.parse({
      templateId,
      definitionHash: record.configHash,
      results,
      partialFailures,
    });
  }

  async bindAiSessionTrigger(instanceId: string, sessionId: string, input: unknown) {
    const parsed = BindAiSessionTriggerSchema.parse(input || {});
    const record = await this.requireTrigger(parsed.configHash);
    const config = publicTriggerConfig(record);
    if (!config) {
      const error = new Error("Script triggers require the session trigger API.");
      Object.assign(error, { statusCode: 409, code: "TRIGGER_SCRIPT_REQUIRES_SESSION_API" });
      throw error;
    }
    const instance = await this.requireInstance(instanceId);
    const data = await this.applyTemplateToSession(instance, record, sessionId, {
      enabled: parsed.enabled,
      clientRequestId: `control-plane-bind-${triggerRecordTemplateId(record)}`,
    });
    const trigger = SessionTriggerMutationResultSchema.parse(data).trigger;
    return TriggerMutationResultSchema.parse({
      config,
      deployment: v1Deployment(trigger, instance.id),
      runtime: v1Runtime(trigger, instance.id),
    });
  }

  async unbindAiSessionTrigger(instanceId: string, sessionId: string, configHash: string) {
    const record = await this.findTrigger(configHash);
    const templateId = record ? triggerRecordTemplateId(record) : configHash;
    const instance = await this.requireInstance(instanceId);
    const snapshot = SessionTriggerSnapshotSchema.parse(await this.trustedInstanceRequest(
      instance,
      `/ai-sessions/${encodeURIComponent(sessionId)}/triggers`,
    ));
    const matches = snapshot.triggers.filter((trigger) => (
      trigger.templateRef
      && (trigger.templateRef.templateId === templateId || trigger.templateRef.appliedHash === configHash)
    ));
    if (!matches.length) {
      throwNotFound("TRIGGER_DEPLOYMENT_NOT_FOUND", `Trigger ${configHash} is not bound to session ${sessionId}.`);
    }
    for (const trigger of matches) {
      await this.trustedInstanceRequest(instance, `/ai-sessions/${encodeURIComponent(sessionId)}/triggers/${encodeURIComponent(trigger.sessionTriggerId)}`, {
        method: "DELETE",
      });
    }
    return SessionTriggerUnbindResultSchema.parse({
      deleted: true,
      sessionTriggerIds: matches.map((trigger) => trigger.sessionTriggerId),
    });
  }

  async runInstanceTrigger(instanceId: string, configHash: string, body: unknown = {}) {
    const instance = await this.requireInstance(instanceId);
    return ControlPlaneTriggerRunResultSchema.parse(await this.trustedInstanceRequest(instance, `/triggers/${encodeURIComponent(configHash)}/run`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body || {}),
    }));
  }

  private async applyTemplateToSession(
    instance: ControlledInstance,
    record: ControlPlaneTriggerTemplateRecord,
    sessionId: string,
    options: { enabled?: boolean; clientRequestId: string },
  ) {
    await this.installTemplateOnInstance(instance, record);
    const data = SessionTriggerMutationResultSchema.parse(await this.trustedInstanceRequest(
      instance,
      `/ai-sessions/${encodeURIComponent(sessionId)}/triggers/apply`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          templateId: triggerRecordTemplateId(record),
          target: { type: "ai-session", aiSessionId: sessionId },
          clientRequestId: options.clientRequestId,
        }),
      },
    ));
    if (options.enabled === false && data.trigger.state !== "paused") {
      const updated = SessionTriggerSchema.parse(await this.trustedInstanceRequest(
        instance,
        `/ai-sessions/${encodeURIComponent(sessionId)}/triggers/${encodeURIComponent(data.trigger.sessionTriggerId)}`,
        {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ state: "paused" }),
        },
      ));
      return { ...data, trigger: updated };
    }
    return data;
  }

  private async installTemplateOnInstance(instance: ControlledInstance, record: ControlPlaneTriggerTemplateRecord) {
    this.assertScriptLifetimeAvailable(instance, record.source);
    return this.trustedInstanceRequest(instance, `/trigger-templates/${encodeURIComponent(triggerRecordTemplateId(record))}`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name: record.name,
        description: record.description,
        source: record.source,
        action: record.action,
        policy: record.policy,
      }),
    });
  }

  private assertScriptLifetimeAvailable(instance: ControlledInstance, source: SessionTrigger["source"]) {
    if (!triggerScriptLifetimeAvailable(controlledInstanceTriggerCapabilities(instance.capabilities), source)) {
      throw triggerError("TRIGGER_SCRIPT_LIFETIME_UNSUPPORTED", "This instance does not support scripts that run with the instance. Update the instance or use a one-shot script.", 409);
    }
  }

  private publicTemplate(record: ControlPlaneTriggerTemplateRecord): TriggerTemplate {
    return TriggerTemplateSchema.parse({
      templateId: triggerRecordTemplateId(record),
      definitionHash: record.configHash,
      name: record.name,
      description: record.description,
      source: record.source,
      action: record.action,
      policy: record.policy,
      createdAt: record.createdAt,
      updatedAt: record.updatedAt,
    });
  }

  private async templateCatalogEntries(
    members: readonly TriggerTemplateMemberRecord[],
    snapshots: readonly TriggerTemplateSnapshotRecord[],
  ) {
    const recordsByTemplateId = new Map((await this.triggers.list()).map((record) => [triggerRecordTemplateId(record), record] as const));
    const snapshotsByTemplateId = new Map(snapshots.map((snapshot) => [snapshot.templateId, snapshot.template] as const));
    const membersByTemplateId = new Map<string, TriggerTemplateMemberRecord[]>();
    for (const member of members) {
      const current = membersByTemplateId.get(member.templateId) ?? [];
      current.push(member);
      membersByTemplateId.set(member.templateId, current);
    }
    // The catalog is the aggregate of applied template members. Editable
    // templates with no members belong to /api/trigger-templates; they must not
    // create catalog-only revisions or entries.
    const templateIds = new Set(membersByTemplateId.keys());
    return [...templateIds].flatMap((templateId) => {
      const record = recordsByTemplateId.get(templateId);
      const templateMembers = membersByTemplateId.get(templateId) ?? [];
      return {
        templateId,
        ...(record
          ? { template: this.publicTemplate(record) }
          : snapshotsByTemplateId.has(templateId) ? { template: snapshotsByTemplateId.get(templateId)! } : {}),
        members: templateMembers.map((member) => ({
          instanceId: member.instanceId,
          sessionId: member.sessionId,
          sessionTriggerId: member.sessionTriggerId,
          templateId: member.templateId,
          definitionHash: member.definitionHash,
          state: member.state,
          lifecycle: member.lifecycle,
          target: member.target,
          revision: member.instanceRevision,
        })),
      };
    }).sort((left, right) => {
      const leftName = left.template?.name ?? left.templateId;
      const rightName = right.template?.name ?? right.templateId;
      return leftName.localeCompare(rightName) || left.templateId.localeCompare(right.templateId);
    });
  }

  private async persistTemplateSnapshots(templateIds: readonly string[]) {
    const unique = new Set(templateIds);
    for (const record of await this.triggers.list()) {
      const templateId = triggerRecordTemplateId(record);
      if (!unique.has(templateId)) continue;
      await this.persistTriggerTemplateSnapshot(record);
    }
  }

  private async persistTriggerTemplateSnapshot(record: ControlPlaneTriggerTemplateRecord) {
    if (!this.database) return undefined;
    return this.database.triggerCatalog.putTemplateSnapshot(this.publicTemplate(record));
  }

  private requireTriggerCatalog() {
    const repository = this.database?.triggerCatalog;
    if (!repository) {
      throw Object.assign(new Error("Trigger catalog persistence is unavailable."), {
        code: "TRIGGER_CATALOG_UNAVAILABLE",
        statusCode: 503,
      });
    }
    return repository;
  }

  private enqueuePresence<T>(operation: () => Promise<T>): Promise<T> {
    const next = this.presenceQueue.then(operation, operation);
    this.presenceQueue = next.then(() => undefined, () => undefined);
    return next;
  }

  private async applyDirectoryPresence(
    instanceId: string,
    activeSessionIds: readonly string[],
    revision: number,
  ) {
    const repository = this.requireTriggerCatalog();
    if (revision > 0) this.revisionedPresenceDirectories.add(instanceId);
    if (!this.shouldApplyDirectoryPresence(instanceId, revision)) {
      return { applied: false, revision: await repository.getRevision() };
    }
    const result = await repository.syncInstancePresence(instanceId, {
      kind: "directory",
      activeSessionIds,
    }, revision);
    this.recordPresenceRevision(instanceId, revision);
    this.directoryPresenceRevisions.set(instanceId, Math.max(this.directoryPresenceRevisions.get(instanceId) ?? 0, revision));
    return result;
  }

  private async applySessionPresence(
    instanceId: string,
    sessionId: string,
    active: boolean,
    revision: number,
  ) {
    const repository = this.requireTriggerCatalog();
    if (!this.shouldApplyInstanceEvent(instanceId, revision)) {
      return { applied: false, revision: await repository.getRevision() };
    }
    const result = await repository.syncInstancePresence(instanceId, {
      kind: "session",
      sessionId,
      active,
    } satisfies ControlPlaneTriggerPresenceChange, revision);
    this.recordPresenceRevision(instanceId, revision);
    return result;
  }

  private async applyTriggerSessionChangedEvent(event: ControlPlaneTriggerEvent) {
    const parsed = TriggerSessionChangedEventSchema.safeParse(event.payload);
    if (!parsed.success) return false;
    const payload = parsed.data;
    const scopeInstanceId = normalizeOptionalIdentifier(event.scope?.instanceId);
    if (scopeInstanceId && scopeInstanceId !== payload.instanceId) return false;
    if (typeof payload.sessionActive !== "boolean") {
      await this.reconcileInstancePresenceFromDirectory(payload.instanceId);
      return true;
    }
    const sessionActive = payload.sessionActive;
    await this.enqueuePresence(() => this.applySessionPresence(
      payload.instanceId,
      payload.sessionId,
      sessionActive,
      payload.revision,
    ));
    return true;
  }

  private async applyTriggerIndexEvent(event: ControlPlaneTriggerEvent) {
    const instanceId = normalizeOptionalIdentifier(event.scope?.instanceId);
    if (!instanceId) return false;
    const payload = event.payload && typeof event.payload === "object" && !Array.isArray(event.payload)
      ? event.payload as Record<string, unknown>
      : undefined;
    if (!payload) return false;
    if (!Array.isArray(payload.activeSessionTriggerSessionIds)) {
      await this.reconcileInstancePresenceFromDirectory(instanceId);
      return true;
    }
    const parsed = TriggerIndexSchema.safeParse(payload);
    if (!parsed.success) return false;
    await this.enqueuePresence(async () => {
      if (!this.shouldApplyInstanceEvent(instanceId, parsed.data.revision)) return;
      const repository = this.requireTriggerCatalog();
      await repository.syncInstancePresence(instanceId, {
        kind: "directory",
        activeSessionIds: parsed.data.activeSessionTriggerSessionIds,
      } satisfies ControlPlaneTriggerPresenceChange, parsed.data.revision);
      this.recordPresenceRevision(instanceId, parsed.data.revision);
      this.directoryPresenceRevisions.set(instanceId, Math.max(this.directoryPresenceRevisions.get(instanceId) ?? 0, parsed.data.revision));
    });
    return true;
  }

  private reconcileInstancePresenceFromDirectory(instanceId: string) {
    const existing = this.presenceReconcileInFlight.get(instanceId);
    if (existing) return existing;
    const operation = (async () => {
      try {
        const instance = await this.refreshInstance(instanceId);
        if (!instance.triggers) return;
        await this.syncInstanceTriggerPresence(
          instance.id,
          instance.triggers.activeSessionTriggerSessionIds ?? [],
          normalizeTriggerRevision(instance.triggers.revision),
        );
      } finally {
        this.presenceReconcileInFlight.delete(instanceId);
      }
    })();
    this.presenceReconcileInFlight.set(instanceId, operation);
    return operation;
  }

  private shouldApplyDirectoryPresence(instanceId: string, revision: number) {
    const current = this.presenceRevisions.get(instanceId);
    if (revision === 0) {
      // Compatibility for v0.0.77: directory snapshots did not publish a
      // trigger revision, so the protocol normalizes it to 0. Keep accepting
      // those snapshots until the instance publishes a revisioned directory.
      return !this.revisionedPresenceDirectories.has(instanceId);
    }
    if (current === undefined || revision > current) return true;
    // A partial session event can advance the watermark before the first full
    // directory snapshot at the same revision arrives. Apply that full snapshot
    // once, then ignore duplicates at the same revision.
    return revision === current && this.directoryPresenceRevisions.get(instanceId) !== revision;
  }

  private shouldApplyInstanceEvent(instanceId: string, revision: number) {
    const current = this.presenceRevisions.get(instanceId);
    if (current === undefined) return true;
    if (revision < current) return false;
    return revision !== 0 || current === 0;
  }

  private recordPresenceRevision(instanceId: string, revision: number) {
    const current = this.presenceRevisions.get(instanceId);
    this.presenceRevisions.set(instanceId, Math.max(current ?? 0, revision));
  }

  private async recordTriggerTemplateChange(templateId: string) {
    if (!this.database) return undefined;
    return this.database.triggerCatalog.recordTemplateChange(templateId);
  }

  private async findTrigger(reference: string) {
    return (await this.triggers.list()).find((record) => (
      triggerRecordTemplateId(record) === reference || record.configHash === reference || record.id === reference
    ));
  }

  private async requireTrigger(reference: string) {
    const config = await this.findTrigger(reference);
    if (!config) {
      throwNotFound("TRIGGER_NOT_FOUND", `Trigger ${reference} was not found.`);
    }
    return config;
  }
}

async function mapConcurrent<T, R>(items: readonly T[], concurrency: number, worker: (item: T, index: number) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let nextIndex = 0;
  let failed = false;
  let failure: unknown;
  const run = async () => {
    while (!failed && nextIndex < items.length) {
      const index = nextIndex++;
      try {
        results[index] = await worker(items[index], index);
      } catch (error) {
        failed = true;
        failure = error;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, run));
  if (failed) throw failure;
  return results;
}

function triggerRecordTemplateId(record: ControlPlaneTriggerTemplateRecord) {
  return record.templateId ?? record.id;
}

function triggerSessionKey(instanceId: string, sessionId: string) {
  return `${instanceId}\u0000${sessionId}`;
}

function normalizeTriggerRevision(value: unknown) {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : 0;
}

function normalizeOptionalIdentifier(value: unknown) {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function eventInstanceId(event: ControlPlaneTriggerEvent) {
  const payload = event.payload && typeof event.payload === "object" ? event.payload as { instanceId?: unknown } : undefined;
  return normalizeOptionalIdentifier(event.scope?.instanceId) ?? normalizeOptionalIdentifier(payload?.instanceId);
}

function publicTriggerConfig(record: ControlPlaneTriggerTemplateRecord): TriggerConfig | undefined {
  const source = TriggerSourceSchema.safeParse(record.source);
  if (!source.success) return undefined;
  return TriggerConfigSchema.parse({
    configHash: record.configHash,
    name: record.name,
    description: record.description,
    source: source.data,
    action: record.action,
    policy: record.policy,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  });
}

function v1Deployment(trigger: SessionTrigger, instanceId: string) {
  return TriggerDeploymentSchema.parse({
    configHash: trigger.templateRef?.appliedHash ?? trigger.definitionHash,
    deploymentId: trigger.sessionTriggerId,
    instanceId,
    origin: "control-plane",
    enabled: trigger.state === "active",
    target: trigger.target,
    localName: trigger.name,
    createdAt: trigger.createdAt,
    updatedAt: trigger.updatedAt,
  });
}

function v1Runtime(trigger: SessionTrigger, instanceId: string) {
  return TriggerRuntimeStateSchema.parse({
    configHash: trigger.templateRef?.appliedHash ?? trigger.definitionHash,
    deploymentId: trigger.sessionTriggerId,
    instanceId,
    status: trigger.activeRunIds.length
      ? "running"
      : trigger.state === "error"
        ? "error"
        : trigger.state === "active"
          ? "idle"
          : "disabled",
    runCount: trigger.runsAccepted,
    skippedCount: trigger.runsSkipped,
  });
}

function triggerInstanceMutationFailure(
  instance: ControlledInstance,
  error: unknown,
): ControlPlaneTriggerMutationFailure {
  const record = error && typeof error === "object" ? error as { code?: unknown; message?: unknown } : undefined;
  const code = typeof record?.code === "string" && record.code ? record.code : "TRIGGER_INSTANCE_MUTATION_FAILED";
  const message = typeof record?.message === "string" && record.message ? record.message : String(error);
  return {
    scope: "instance",
    nodeId: instance.nodeId,
    instanceId: instance.id,
    code: code.slice(0, 160),
    message: message.slice(0, 4000),
  };
}

function isMissingTriggerTemplateError(error: unknown) {
  if (!error || typeof error !== "object") return false;
  const record = error as { statusCode?: unknown; code?: unknown };
  return record.statusCode === 404 || record.code === "TRIGGER_TEMPLATE_NOT_FOUND";
}

function triggerInstanceFailure(instanceId: string, error: unknown): ControlPlaneTriggerMutationFailure {
  const record = error && typeof error === "object" ? error as { code?: unknown; message?: unknown; nodeId?: unknown } : undefined;
  const code = typeof record?.code === "string" && record.code ? record.code : "TRIGGER_INSTANCE_MUTATION_FAILED";
  const message = typeof record?.message === "string" && record.message ? record.message : String(error);
  return {
    scope: "instance",
    ...(typeof record?.nodeId === "string" ? { nodeId: record.nodeId } : {}),
    instanceId,
    code: code.slice(0, 160),
    message: message.slice(0, 4000),
  };
}

function triggerDiscoveryFailure(error: unknown): ControlPlaneTriggerMutationFailure {
  const record = error && typeof error === "object" ? error as { code?: unknown; message?: unknown; nodeId?: unknown } : undefined;
  const code = typeof record?.code === "string" && record.code ? record.code : "TRIGGER_CANDIDATE_QUERY_FAILED";
  const message = typeof record?.message === "string" && record.message ? record.message : String(error);
  return {
    scope: "instance",
    ...(typeof record?.nodeId === "string" ? { nodeId: record.nodeId } : {}),
    code: code.slice(0, 160),
    message: message.slice(0, 4000),
  };
}

function jsonRequest(method: string, body: unknown): RequestInit {
  return {
    method,
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  };
}

function triggerError(code: string, message: string, statusCode: number) {
  return Object.assign(new Error(message), { code, statusCode });
}

import fs from "node:fs";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { createEntityId } from "@task-handoff/protocol/control-plane";
import {
  SessionTriggerSchema,
  TriggerTemplateSchema,
  TriggerV2IndexSchema,
  triggerDefinitionHash,
  type SessionTrigger,
  type SessionTriggerCandidate,
  type SessionTriggerChange,
  type SessionTriggerPropagationInput,
  type SessionTriggerRun,
  type SessionTriggerView,
  type TriggerTemplate,
  type TriggerV2Index,
  type TriggerIndex,
} from "@task-handoff/protocol/triggers";
import { DomainStore } from "@task-handoff/core/storage/domain-store";
import type { TaskHandoffStoragePaths } from "@task-handoff/core/storage/paths";
import { nowIso } from "@task-handoff/core/core/time";
import { normalizeScriptSource } from "./script-runner.ts";

const MAX_RUNS = 500;
const MAX_SESSION_TRIGGER_CHANGES = 2_000;
const MAX_REQUEST_RECEIPTS = 5_000;
const MAX_SOURCE_RECEIPTS = 5_000;

const PendingEventSchema = z.object({
  pendingId: z.string().min(1).max(160),
  since: z.string().min(1).max(80),
  updatedAt: z.string().min(1).max(80),
  definitionHash: z.string().min(1).max(80),
  targetSessionId: z.string().min(1).max(160),
  automatic: z.boolean().default(false),
  eventType: z.enum(["manual", "schedule", "file-change", "ai-session", "script"]),
  eventKey: z.string().min(1).max(600).optional(),
  sourceEventId: z.string().min(1).max(240).optional(),
  sourceCursor: z.string().min(1).max(500).optional(),
  eventSummary: z.string().max(1000).optional(),
  promptOverride: z.string().min(1).max(20_000).optional(),
  scriptFailure: z.string().max(4000).optional(),
  dedupeKeys: z.array(z.string().min(1).max(600)).max(MAX_SOURCE_RECEIPTS).default([]),
}).strip();

const SessionTriggerSchedulingSchema = z.object({
  pending: z.record(z.string(), PendingEventSchema).default({}),
  cooldownAnchors: z.record(z.string(), z.string().min(1).max(80)).default({}),
}).strip();

const StoredTriggerV2IndexSchema = TriggerV2IndexSchema.extend({
  scheduling: SessionTriggerSchedulingSchema.default({ pending: {}, cooldownAnchors: {} }),
});

export type SessionTriggerPendingEvent = z.infer<typeof PendingEventSchema>;
type StoredTriggerV2Index = z.infer<typeof StoredTriggerV2IndexSchema>;

function sessionTriggerView(
  trigger: SessionTrigger,
  pending: SessionTriggerPendingEvent | undefined,
): SessionTriggerView {
  return pending
    ? { ...trigger, pending: { since: pending.since, updatedAt: pending.updatedAt } }
    : trigger;
}

type TemplateInput = {
  templateId?: string;
  name: string;
  description?: string;
  source: TriggerTemplate["source"];
  action: TriggerTemplate["action"];
  policy?: Partial<TriggerTemplate["policy"]>;
};

type SessionTriggerStoreOptions = {
  instanceId?: string;
  legacyIndex?: () => TriggerIndex | TriggerV2Index;
  legacyPath?: string;
  workspaceRoot?: string;
};

type SessionTriggerInput = {
  name: string;
  description?: string;
  source: SessionTrigger["source"];
  action: SessionTrigger["action"];
  policy?: Partial<SessionTrigger["policy"]>;
  target: SessionTrigger["target"];
  sourceRef?: SessionTrigger["sourceRef"];
  maxRuns?: number;
  expiresAt?: string;
  templateRef?: SessionTrigger["templateRef"];
  lifecycle?: SessionTrigger["lifecycle"];
  scheduleAnchorAt?: string;
  nextRunAt?: string;
  state?: SessionTrigger["state"];
  clientRequestId?: string;
};

type SessionTriggerPatch = Partial<Pick<
  SessionTrigger,
  "name" | "description" | "source" | "action" | "sourceRef" | "maxRuns" | "expiresAt" | "state" | "scheduleAnchorAt" | "nextRunAt" | "templateRef"
>> & { policy?: Partial<SessionTrigger["policy"]> };

type ReserveRunInput = {
  sessionTriggerId: string;
  eventType: SessionTriggerRun["eventType"];
  eventKey?: string;
  sourceEventId?: string;
  sourceCursor?: string;
  eventSummary?: string;
  /** Automatically triggered starts advance the persisted cooldown anchor. */
  automatic?: boolean;
};

export type DispatchPendingRunResult = {
  trigger: SessionTrigger;
  run: SessionTriggerRun;
  pending: SessionTriggerPendingEvent;
};

type SchedulePendingInput = {
  sessionTriggerId: string;
  eventType: SessionTriggerRun["eventType"];
  eventKey?: string;
  sourceEventId?: string;
  sourceCursor?: string;
  eventSummary?: string;
  promptOverride?: string;
  scriptFailure?: string;
  automatic?: boolean;
};

export type PendingScheduleResult = {
  trigger: SessionTrigger;
  pending: SessionTriggerPendingEvent;
  merged: boolean;
  duplicate: boolean;
};

type SettleRunInput = {
  runId: string;
  status: "completed" | "failed" | "skipped" | "unknown";
  error?: string;
  delivery?: SessionTriggerRun["delivery"];
};

type DeliveryState = NonNullable<SessionTriggerRun["delivery"]>["state"];

type SessionTriggerUpdateResult = {
  trigger: SessionTrigger;
  updated: boolean;
};

export class SessionTriggerSourceChangedError extends Error {
  readonly code = "TRIGGER_CONFLICT";
  readonly statusCode = 409;

  constructor() {
    super("Session trigger source changed during authorization. Retry the patch.");
  }
}

type SkipRunInput = {
  sessionTriggerId: string;
  eventType: SessionTriggerRun["eventType"];
  eventKey?: string;
  sourceEventId?: string;
  sourceCursor?: string;
  eventSummary?: string;
  reason?: string;
};

export class SessionTriggerStore {
  private readonly indexStore: DomainStore<StoredTriggerV2Index>;
  private readonly instanceId: string;
  private readonly workspaceRoot: string;
  private cachedIndex?: { index: StoredTriggerV2Index; mtimeMs: number; size: number };

  constructor(paths: TaskHandoffStoragePaths, options: SessionTriggerStoreOptions = {}) {
    this.instanceId = options.instanceId ?? process.env.TASK_HANDOFF_INSTANCE_ID ?? "local";
    this.workspaceRoot = options.workspaceRoot ?? process.env.TASK_HANDOFF_WORKSPACE ?? process.env.WORKSPACE ?? "/workspace";
    this.indexStore = new DomainStore<StoredTriggerV2Index>(path.join(paths.triggersDir, "session-triggers.json"), {
      schema: StoredTriggerV2IndexSchema,
      defaultValue: emptyIndex,
    });
    if (!fs.existsSync(this.indexStore.path()) && options.legacyIndex) {
      const legacy = options.legacyIndex();
      const migrated = isV2Index(legacy)
        ? TriggerV2IndexSchema.parse(legacy)
        : migrateLegacyTriggerIndex(legacy, this.instanceId);
      this.commit({ ...migrated, revision: 0, scheduling: emptyScheduling() });
      if (options.legacyPath && fs.existsSync(options.legacyPath)) {
        const backupPath = path.join(path.dirname(options.legacyPath), "index.v1-migrated.json");
        fs.rmSync(backupPath, { force: true });
        // Keep the v1 index in place so a rollback to v0.0.68 can still read
        // its historical triggers. New SessionTriggers live in a separate file
        // and must not become executable under the old semantics.
        fs.copyFileSync(options.legacyPath, backupPath);
      }
    }
  }

  indexPath() {
    return this.indexStore.path();
  }

  list(): TriggerV2Index {
    const index = this.readIndex();
    return {
      schemaVersion: index.schemaVersion,
      revision: index.revision,
      templates: index.templates.map((template) => ({ ...template, source: normalizeStoredSource(template.source, this.workspaceRoot) })),
      sessionTriggers: index.sessionTriggers.map((trigger) => ({ ...trigger, source: normalizeStoredSource(trigger.source, this.workspaceRoot) })),
      runs: index.runs,
      sessionTriggerChanges: index.sessionTriggerChanges,
      requestReceipts: index.requestReceipts,
      sourceReceipts: index.sourceReceipts,
    };
  }

  private readIndex(): StoredTriggerV2Index {
    const index = this.loadIndex();
    return {
      ...index,
      templates: index.templates.map((template) => ({ ...template, source: normalizeStoredSource(template.source, this.workspaceRoot) })),
      sessionTriggers: index.sessionTriggers.map((trigger) => ({ ...trigger, source: normalizeStoredSource(trigger.source, this.workspaceRoot) })),
    };
  }

  instanceIdValue() {
    return this.instanceId;
  }

  revision() {
    return this.readIndex().revision;
  }

  private loadIndex() {
    let signature: Pick<NonNullable<SessionTriggerStore["cachedIndex"]>, "mtimeMs" | "size"> | undefined;
    try {
      const stat = fs.statSync(this.indexStore.path());
      signature = { mtimeMs: stat.mtimeMs, size: stat.size };
    } catch (error: unknown) {
      if (!(error && typeof error === "object" && "code" in error && error.code === "ENOENT")) throw error;
    }
    if (!signature) return normalizeStoredIndex(this.indexStore.load());
    if (this.cachedIndex
      && this.cachedIndex.mtimeMs === signature.mtimeMs
      && this.cachedIndex.size === signature.size) {
      return this.cachedIndex.index;
    }
    const index = normalizeStoredIndex(this.indexStore.load());
    this.cachedIndex = { index, ...signature };
    return index;
  }

  private saveIndex(index: StoredTriggerV2Index) {
    const parsed = StoredTriggerV2IndexSchema.parse(index);
    this.indexStore.save(parsed);
    try {
      const stat = fs.statSync(this.indexStore.path());
      this.cachedIndex = { index: parsed, mtimeMs: stat.mtimeMs, size: stat.size };
    } catch {
      this.cachedIndex = undefined;
    }
  }

  listTemplates() {
    return this.list().templates;
  }

  templateSnapshot() {
    const index = this.readIndex();
    return { revision: index.revision, templates: index.templates };
  }

  sessionSnapshot(sessionId: string) {
    const index = this.readIndex();
    return {
      revision: index.revision,
      sessionId,
      triggers: index.sessionTriggers
        .filter((trigger) => trigger.target.aiSessionId === sessionId)
        .map((trigger) => sessionTriggerView(trigger, index.scheduling.pending[trigger.sessionTriggerId])),
    };
  }

  sessionDelta(sessionId: string, sinceRevision: number) {
    const index = this.readIndex();
    const revision = index.revision;
    const snapshot = () => ({
      revision,
      sessionId,
      sinceRevision,
      syncRequired: true,
      upserts: index.sessionTriggers
        .filter((trigger) => trigger.target.aiSessionId === sessionId)
        .map((trigger) => sessionTriggerView(trigger, index.scheduling.pending[trigger.sessionTriggerId])),
      removedSessionTriggerIds: [] as string[],
    });
    if (sinceRevision > revision) return snapshot();
    if (sinceRevision === revision) {
      return {
        revision,
        sessionId,
        sinceRevision,
        syncRequired: false,
        upserts: [] as SessionTriggerView[],
        removedSessionTriggerIds: [] as string[],
      };
    }
    const oldestRevision = index.sessionTriggerChanges[0]?.revision;
    if (oldestRevision === undefined || sinceRevision < oldestRevision - 1) return snapshot();
    const latest = new Map<string, SessionTriggerChange>();
    for (const change of index.sessionTriggerChanges) {
      if (change.sessionId !== sessionId || change.revision <= sinceRevision || change.revision > revision) continue;
      latest.set(change.sessionTriggerId, change);
    }
    const upserts: SessionTriggerView[] = [];
    const removedSessionTriggerIds: string[] = [];
    for (const [sessionTriggerId, change] of latest) {
      if (change.change === "remove") {
        removedSessionTriggerIds.push(sessionTriggerId);
        continue;
      }
      const trigger = index.sessionTriggers.find((entry) => entry.sessionTriggerId === sessionTriggerId);
      if (trigger?.target.aiSessionId === sessionId) {
        upserts.push(sessionTriggerView(trigger, index.scheduling.pending[trigger.sessionTriggerId]));
      }
    }
    return {
      revision,
      sessionId,
      sinceRevision,
      syncRequired: false,
      upserts,
      removedSessionTriggerIds,
    };
  }

  getTemplate(templateId: string) {
    return this.list().templates.find((template) => template.templateId === templateId);
  }

  findTemplatesByDefinitionHash(definitionHash: string) {
    return this.list().templates.filter((template) => template.definitionHash === definitionHash);
  }

  templateCandidates(templateId: string, includeForked = true): SessionTriggerCandidate[] {
    return this.readIndex().sessionTriggers
      .filter((trigger) => trigger.templateRef?.templateId === templateId)
      .filter((trigger) => includeForked || !isForked(trigger))
      .map((trigger) => candidateSummary(trigger));
  }

  saveTemplate(input: TemplateInput) {
    const index = this.readIndex();
    const timestamp = nowIso();
    const existing = input.templateId
      ? index.templates.find((template) => template.templateId === input.templateId)
      : undefined;
    const policy = normalizePolicy(input.policy, existing?.policy);
    const source = normalizeStoredSource(input.source, this.workspaceRoot, existing?.source);
    const template = TriggerTemplateSchema.parse({
      templateId: existing?.templateId ?? input.templateId ?? createEntityId("tpl"),
      definitionHash: triggerDefinitionHash({ source, action: input.action, policy }),
      name: input.name,
      description: input.description,
      source,
      action: input.action,
      policy,
      createdAt: existing?.createdAt ?? timestamp,
      updatedAt: timestamp,
    });
    this.commit({
      ...index,
      templates: [
        ...index.templates.filter((entry) => entry.templateId !== template.templateId),
        template,
      ],
    });
    return { template, created: !existing };
  }

  deleteTemplate(templateId: string) {
    const index = this.readIndex();
    if (!index.templates.some((template) => template.templateId === templateId)) {
      return false;
    }
    this.commit({
      ...index,
      templates: index.templates.filter((template) => template.templateId !== templateId),
    });
    return true;
  }

  listSessionTriggers(sessionId: string) {
    return this.list().sessionTriggers.filter((trigger) => trigger.target.aiSessionId === sessionId);
  }

  hasActiveSessionTriggers(sessionId: string) {
    return this.listSessionTriggers(sessionId).some((trigger) => trigger.state === "active");
  }

  getSessionTrigger(sessionTriggerId: string) {
    return this.list().sessionTriggers.find((trigger) => trigger.sessionTriggerId === sessionTriggerId);
  }

  applyTemplate(input: {
    templateId: string;
    target: SessionTrigger["target"];
    sourceRef?: SessionTrigger["sourceRef"];
    maxRuns?: number;
    expiresAt?: string;
    name?: string;
    description?: string;
    clientRequestId?: string;
  }) {
    const template = this.getTemplate(input.templateId);
    if (!template) {
      throw storeError("TRIGGER_TEMPLATE_NOT_FOUND", `Trigger template ${input.templateId} was not found.`, 404);
    }
    return this.createSessionTrigger({
      name: input.name ?? template.name,
      description: input.description ?? template.description,
      source: template.source,
      action: template.action,
      policy: template.policy,
      target: input.target,
      sourceRef: input.sourceRef,
      maxRuns: input.maxRuns,
      expiresAt: input.expiresAt,
      lifecycle: "template",
      templateRef: {
        templateId: template.templateId,
        appliedHash: template.definitionHash,
        templateName: template.name,
      },
      clientRequestId: input.clientRequestId,
    });
  }

  createSessionTrigger(input: SessionTriggerInput) {
    const index = this.readIndex();
    if (input.clientRequestId) {
      const existing = index.sessionTriggers.find((trigger) => trigger.target.aiSessionId === input.target.aiSessionId
        && trigger.clientRequestId === input.clientRequestId);
      if (existing) {
        if (!requestReceipt(index, input.target.aiSessionId, input.clientRequestId)) {
          this.commit({
            ...index,
            requestReceipts: [...index.requestReceipts, {
              sessionId: input.target.aiSessionId,
              clientRequestId: input.clientRequestId,
              sessionTriggerId: existing.sessionTriggerId,
              createdAt: existing.createdAt,
            }],
          });
        }
        return { trigger: existing, created: false };
      }
      if (requestReceipt(index, input.target.aiSessionId, input.clientRequestId)) {
        throw storeError(
          "TRIGGER_REQUEST_ALREADY_SETTLED",
          "This tool request already created a SessionTrigger that has since been cleaned up.",
          409,
        );
      }
    }
    const timestamp = nowIso();
    const policy = normalizePolicy(input.policy);
    const source = normalizeStoredSource(input.source, this.workspaceRoot);
    const definitionHash = triggerDefinitionHash({ source, action: input.action, policy });
    const lifecycle = input.lifecycle ?? (input.templateRef ? "template" : "temporary");
    const scheduleAnchorAt = input.scheduleAnchorAt ?? initialScheduleAnchor(source, timestamp);
    const candidate = SessionTriggerSchema.parse({
      sessionTriggerId: createEntityId("stg"),
      clientRequestId: input.clientRequestId,
      templateRef: input.templateRef,
      definitionHash,
      name: input.name,
      description: input.description,
      source,
      action: input.action,
      policy,
      target: input.target,
      sourceRef: input.sourceRef,
      lifecycle,
      state: input.state ?? "active",
      maxRuns: input.maxRuns,
      runsAccepted: 0,
      runsSkipped: 0,
      activeRunIds: [],
      expiresAt: input.expiresAt,
      scheduleAnchorAt,
      nextRunAt: input.nextRunAt ?? initialScheduleNextRun(source),
      createdAt: timestamp,
      updatedAt: timestamp,
    });
    this.commit({
      ...index,
      sessionTriggers: [...index.sessionTriggers, candidate],
    });
    return { trigger: candidate, created: true };
  }

  updateSessionTrigger(sessionTriggerId: string, patch: SessionTriggerPatch) {
    return this.applySessionTriggerPatch(sessionTriggerId, patch, true)?.trigger;
  }

  patchSessionTrigger(sessionTriggerId: string, patch: SessionTriggerPatch): SessionTriggerUpdateResult | undefined {
    return this.applySessionTriggerPatch(sessionTriggerId, patch, false);
  }

  patchSessionTriggerIfUnchanged(expected: SessionTrigger, patch: SessionTriggerPatch): SessionTriggerUpdateResult | undefined {
    return this.applySessionTriggerPatch(expected.sessionTriggerId, patch, false, expected);
  }

  private applySessionTriggerPatch(
    sessionTriggerId: string,
    patch: SessionTriggerPatch,
    commitUnchanged: boolean,
    expected?: SessionTrigger,
  ): SessionTriggerUpdateResult | undefined {
    const index = this.readIndex();
    const existing = index.sessionTriggers.find((trigger) => trigger.sessionTriggerId === sessionTriggerId);
    if (!existing || (expected && existing.target.aiSessionId !== expected.target.aiSessionId)) {
      return undefined;
    }
    if (expected && (!isDeepStrictEqual(existing.source, expected.source)
      || !isDeepStrictEqual(existing.sourceRef, expected.sourceRef))) {
      throw new SessionTriggerSourceChangedError();
    }
    const timestamp = nowIso();
    const source = normalizeStoredSource(patch.source ?? existing.source, this.workspaceRoot, existing.source);
    const action = patch.action ?? existing.action;
    const policy = normalizePolicy(patch.policy, existing.policy);
    const sourceChanged = JSON.stringify(source) !== JSON.stringify(existing.source);
    const description = patch.description === null ? undefined : patch.description ?? existing.description;
    const updated = SessionTriggerSchema.parse({
      ...existing,
      ...patch,
      source,
      action,
      policy,
      sourceRef: source.type === "ai-session" ? patch.sourceRef ?? existing.sourceRef : undefined,
      description,
      definitionHash: triggerDefinitionHash({ source, action, policy }),
      scheduleAnchorAt: sourceChanged ? initialScheduleAnchor(source, timestamp) : patch.scheduleAnchorAt ?? existing.scheduleAnchorAt,
      nextRunAt: sourceChanged ? initialScheduleNextRun(source) : patch.nextRunAt ?? existing.nextRunAt,
      updatedAt: timestamp,
    });
    const changed = !isDeepStrictEqual(comparableSessionTrigger(existing), comparableSessionTrigger(updated));
    if (!changed && !commitUnchanged) {
      return { trigger: existing, updated: false };
    }
    this.commit({
      ...index,
      sessionTriggers: index.sessionTriggers.map((trigger) => trigger.sessionTriggerId === sessionTriggerId ? updated : trigger),
    });
    return { trigger: updated, updated: changed };
  }

  cancelSessionTrigger(sessionTriggerId: string) {
    return this.updateSessionTrigger(sessionTriggerId, { state: "cancelled" });
  }

  removeSessionTrigger(sessionTriggerId: string) {
    const index = this.readIndex();
    if (!index.sessionTriggers.some((trigger) => trigger.sessionTriggerId === sessionTriggerId)) {
      return false;
    }
    this.commit({
      ...index,
      sessionTriggers: index.sessionTriggers.filter((trigger) => trigger.sessionTriggerId !== sessionTriggerId),
      runs: index.runs.filter((run) => run.sessionTriggerId !== sessionTriggerId),
    });
    return true;
  }

  interruptSessionRuns(sessionId: string) {
    const index = this.readIndex();
    const triggers = index.sessionTriggers.filter((trigger) => trigger.target.aiSessionId === sessionId);
    if (!triggers.length) return [];
    const timestamp = nowIso();
    const active = new Set(triggers.flatMap((trigger) => trigger.activeRunIds));
    const interrupted = index.runs
      .filter((run) => active.has(run.runId) && (run.status === "reserved" || run.status === "running"))
      .map((run) => ({
        ...run,
        status: "unknown" as const,
        error: "Receiving AI session was deleted before the run settled.",
        delivery: run.delivery ? { ...run.delivery, state: "unknown" as const } : undefined,
        quotaConsumed: true,
        completedAt: timestamp,
      }));
    if (!interrupted.length) return [];
    const interruptedById = new Map(interrupted.map((run) => [run.runId, run]));
    const remainingTriggers = triggers.map((trigger) => ({
      ...trigger,
      activeRunIds: trigger.activeRunIds.filter((runId) => !interruptedById.has(runId)),
      updatedAt: timestamp,
    }));
    this.commit({
      ...index,
      sessionTriggers: index.sessionTriggers.map((trigger) => remainingTriggers.find((entry) => entry.sessionTriggerId === trigger.sessionTriggerId) ?? trigger),
      runs: index.runs.map((run) => interruptedById.get(run.runId) ?? run),
    });
    const triggersById = new Map(remainingTriggers.map((trigger) => [trigger.sessionTriggerId, trigger]));
    return interrupted.flatMap((run) => {
      const trigger = triggersById.get(run.sessionTriggerId);
      return trigger ? [{ trigger, run }] : [];
    });
  }

  sessionRemoved(sessionId: string) {
    const index = this.readIndex();
    const removedIds = new Set(index.sessionTriggers
      .filter((trigger) => trigger.target.aiSessionId === sessionId)
      .map((trigger) => trigger.sessionTriggerId));
    if (!removedIds.size) {
      return [];
    }
    this.commit({
      ...index,
      sessionTriggers: index.sessionTriggers.filter((trigger) => !removedIds.has(trigger.sessionTriggerId)),
      runs: index.runs.filter((run) => !removedIds.has(run.sessionTriggerId)),
    });
    return [...removedIds];
  }

  reconcile() {
    const index = this.readIndex();
    const timestamp = nowIso();
    const expires = new Set(index.sessionTriggers
      .filter((trigger) => trigger.expiresAt && Date.parse(trigger.expiresAt) <= Date.parse(timestamp))
      .filter((trigger) => trigger.state !== "expired" && trigger.state !== "cancelled")
      .map((trigger) => trigger.sessionTriggerId));
    const exhausted = new Set(index.sessionTriggers
      .filter((trigger) => trigger.state === "active" && trigger.maxRuns !== undefined
        && trigger.runsAccepted >= trigger.maxRuns && trigger.activeRunIds.length === 0)
      .map((trigger) => trigger.sessionTriggerId));
    const completedOneShot = new Set(index.sessionTriggers
      .filter((trigger) => trigger.state === "active" && isOneShotSchedule(trigger.source)
        && trigger.runsAccepted > 0 && trigger.activeRunIds.length === 0)
      .map((trigger) => trigger.sessionTriggerId));
    if (!expires.size && !exhausted.size && !completedOneShot.size) return [];
    const changed = index.sessionTriggers.map((trigger) => {
      if (expires.has(trigger.sessionTriggerId)) return { ...trigger, state: "expired" as const, updatedAt: timestamp };
      if (exhausted.has(trigger.sessionTriggerId) || completedOneShot.has(trigger.sessionTriggerId)) return { ...trigger, state: "exhausted" as const, updatedAt: timestamp };
      return trigger;
    });
    this.commit({ ...index, sessionTriggers: changed });
    return [...new Set([...expires, ...exhausted, ...completedOneShot])];
  }

  cleanupTemporary(sessionId?: string) {
    const index = this.readIndex();
    const removed = index.sessionTriggers.filter((trigger) => trigger.lifecycle === "temporary"
      && (sessionId === undefined || trigger.target.aiSessionId === sessionId)
      && terminal(trigger)
      && trigger.activeRunIds.length === 0);
    if (!removed.length) return [];
    const removedIds = new Set(removed.map((trigger) => trigger.sessionTriggerId));
    this.commit({
      ...index,
      sessionTriggers: index.sessionTriggers.filter((trigger) => !removedIds.has(trigger.sessionTriggerId)),
      runs: index.runs.filter((run) => !removedIds.has(run.sessionTriggerId)),
    });
    return [...removedIds];
  }

  recoverInterruptedRuns() {
    const interrupted = this.list().runs.filter((run) => run.status === "reserved" || run.status === "running");
    for (const run of interrupted) {
      this.settleRun({
        runId: run.runId,
        status: "unknown",
        error: "Controlled instance restarted before the run was settled.",
        delivery: run.delivery ? { ...run.delivery, state: "unknown" } : undefined,
      });
    }
    return interrupted.map((run) => run.runId);
  }

  uncertainDeliveries() {
    return this.list().runs.filter((run) => run.status === "unknown"
      && run.delivery?.messageId
      && run.delivery.state !== "written");
  }

  reconcileDelivery(runId: string, state: Extract<DeliveryState, "queued" | "written">) {
    const index = this.readIndex();
    const run = index.runs.find((entry) => entry.runId === runId);
    if (!run?.delivery?.messageId || run.status !== "unknown") return undefined;
    const trigger = index.sessionTriggers.find((entry) => entry.sessionTriggerId === run.sessionTriggerId);
    if (run.delivery.state === state) return { run, trigger };
    const updatedRun: SessionTriggerRun = {
      ...run,
      delivery: { ...run.delivery, state },
    };
    this.commit({
      ...index,
      runs: index.runs.map((entry) => entry.runId === runId ? updatedRun : entry),
    });
    return { run: updatedRun, trigger };
  }

  getPending(sessionTriggerId: string) {
    return this.readIndex().scheduling.pending[sessionTriggerId];
  }

  hasPending(sessionTriggerId: string) {
    return this.getPending(sessionTriggerId) !== undefined;
  }

  cooldownAnchor(sessionTriggerId: string) {
    return this.readIndex().scheduling.cooldownAnchors[sessionTriggerId];
  }

  pendingSessionTriggerIds() {
    return Object.keys(this.readIndex().scheduling.pending);
  }

  requireAdmissibleTrigger(sessionTriggerId: string) {
    const index = this.readIndex();
    const trigger = index.sessionTriggers.find((entry) => entry.sessionTriggerId === sessionTriggerId);
    if (!trigger) {
      throw storeError("TRIGGER_SESSION_TRIGGER_NOT_FOUND", `Session trigger ${sessionTriggerId} was not found.`, 404);
    }
    const timestamp = nowIso();
    if (trigger.expiresAt && Date.parse(trigger.expiresAt) <= Date.parse(timestamp)) {
      if (trigger.state !== "expired" && trigger.state !== "cancelled") {
        this.commit({
          ...index,
          sessionTriggers: index.sessionTriggers.map((entry) => entry.sessionTriggerId === trigger.sessionTriggerId
            ? { ...entry, state: "expired", updatedAt: timestamp }
            : entry),
        });
      }
      throw storeError("TRIGGER_SESSION_TRIGGER_EXPIRED", `Session trigger ${sessionTriggerId} has expired.`, 409);
    }
    if (!isActive(trigger)) {
      throw storeError("TRIGGER_SESSION_TRIGGER_INACTIVE", `Session trigger ${sessionTriggerId} is ${trigger.state}.`, 409);
    }
    if (trigger.maxRuns !== undefined && trigger.runsAccepted >= trigger.maxRuns) {
      if (!trigger.activeRunIds.length) {
        this.commit({
          ...index,
          sessionTriggers: index.sessionTriggers.map((entry) => entry.sessionTriggerId === trigger.sessionTriggerId
            ? { ...entry, state: "exhausted", updatedAt: timestamp }
            : entry),
        });
      }
      throw storeError("TRIGGER_SESSION_TRIGGER_EXHAUSTED", `Session trigger ${sessionTriggerId} has no remaining runs.`, 409);
    }
    return trigger;
  }

  schedulePending(input: SchedulePendingInput): PendingScheduleResult {
    const index = this.readIndex();
    const trigger = index.sessionTriggers.find((entry) => entry.sessionTriggerId === input.sessionTriggerId);
    if (!trigger) {
      throw storeError("TRIGGER_SESSION_TRIGGER_NOT_FOUND", `Session trigger ${input.sessionTriggerId} was not found.`, 404);
    }
    const existingPending = index.scheduling.pending[trigger.sessionTriggerId];
    const dedupeKey = sourceDedupeKey(input);
    if (dedupeKey && (existingPending?.dedupeKeys.includes(dedupeKey)
      || hasSourceReceipt(index, trigger.sessionTriggerId, dedupeKey))) {
      if (existingPending) {
        return { trigger, pending: existingPending, merged: false, duplicate: true };
      }
      throw storeError(
        "TRIGGER_SOURCE_EVENT_DUPLICATE",
        "This source event already produced a run for the SessionTrigger.",
        409,
      );
    }
    const timestamp = nowIso();
    if (trigger.expiresAt && Date.parse(trigger.expiresAt) <= Date.parse(timestamp)) {
      const scheduling = withoutPending(index.scheduling, trigger.sessionTriggerId);
      this.commit({
        ...index,
        sessionTriggers: index.sessionTriggers.map((entry) => entry.sessionTriggerId === trigger.sessionTriggerId
          ? { ...entry, state: "expired", updatedAt: timestamp }
          : entry),
        scheduling,
      });
      throw storeError("TRIGGER_SESSION_TRIGGER_EXPIRED", `Session trigger ${input.sessionTriggerId} has expired.`, 409);
    }
    if (!isActive(trigger)) {
      throw storeError("TRIGGER_SESSION_TRIGGER_INACTIVE", `Session trigger ${input.sessionTriggerId} is ${trigger.state}.`, 409);
    }
    if (trigger.maxRuns !== undefined && trigger.runsAccepted >= trigger.maxRuns) {
      const scheduling = withoutPending(index.scheduling, trigger.sessionTriggerId);
      if (!trigger.activeRunIds.length) {
        this.commit({
          ...index,
          sessionTriggers: index.sessionTriggers.map((entry) => entry.sessionTriggerId === trigger.sessionTriggerId
            ? { ...entry, state: "exhausted", updatedAt: timestamp }
            : entry),
          scheduling,
        });
      } else if (scheduling !== index.scheduling) {
        this.commit({ ...index, scheduling });
      }
      throw storeError("TRIGGER_SESSION_TRIGGER_EXHAUSTED", `Session trigger ${input.sessionTriggerId} has no remaining runs.`, 409);
    }
    const compatible = existingPending
      && existingPending.definitionHash === trigger.definitionHash
      && existingPending.targetSessionId === trigger.target.aiSessionId;
    const pending: SessionTriggerPendingEvent = compatible
      ? {
          ...existingPending,
          updatedAt: timestamp,
          automatic: existingPending.automatic || input.automatic === true,
          eventType: input.eventType,
          eventKey: input.eventKey,
          sourceEventId: input.sourceEventId,
          sourceCursor: input.sourceCursor,
          eventSummary: input.eventSummary,
          promptOverride: input.promptOverride,
          scriptFailure: input.scriptFailure,
          dedupeKeys: dedupeKey && !existingPending.dedupeKeys.includes(dedupeKey)
            ? [...existingPending.dedupeKeys, dedupeKey]
            : existingPending.dedupeKeys,
        }
      : {
          pendingId: createEntityId("pend"),
          since: timestamp,
          updatedAt: timestamp,
          definitionHash: trigger.definitionHash,
          targetSessionId: trigger.target.aiSessionId,
          automatic: input.automatic === true,
          eventType: input.eventType,
          eventKey: input.eventKey,
          sourceEventId: input.sourceEventId,
          sourceCursor: input.sourceCursor,
          eventSummary: input.eventSummary,
          promptOverride: input.promptOverride,
          scriptFailure: input.scriptFailure,
          dedupeKeys: dedupeKey ? [dedupeKey] : [],
        };
    this.commit({
      ...index,
      scheduling: {
        ...index.scheduling,
        pending: { ...index.scheduling.pending, [trigger.sessionTriggerId]: pending },
      },
      sourceReceipts: rememberSourceReceipt(index, trigger.sessionTriggerId, dedupeKey, timestamp),
    });
    return { trigger, pending, merged: compatible === true, duplicate: false };
  }

  dispatchPendingToRun(sessionTriggerId: string): DispatchPendingRunResult | undefined {
    const index = this.readIndex();
    const pending = index.scheduling.pending[sessionTriggerId];
    if (!pending) return undefined;
    const trigger = index.sessionTriggers.find((entry) => entry.sessionTriggerId === sessionTriggerId);
    const timestamp = nowIso();
    const expired = Boolean(trigger?.expiresAt && Date.parse(trigger.expiresAt) <= Date.parse(timestamp));
    const exhausted = trigger !== undefined && trigger.maxRuns !== undefined && trigger.runsAccepted >= trigger.maxRuns;
    if (!trigger || !isActive(trigger) || expired || exhausted
      || trigger.definitionHash !== pending.definitionHash
      || trigger.target.aiSessionId !== pending.targetSessionId) {
      this.commit({
        ...index,
        sessionTriggers: trigger && (expired || exhausted)
          ? index.sessionTriggers.map((entry) => entry.sessionTriggerId === trigger.sessionTriggerId
            ? { ...entry, state: expired ? "expired" : "exhausted", updatedAt: timestamp }
            : entry)
          : index.sessionTriggers,
        scheduling: withoutPending(index.scheduling, sessionTriggerId),
      });
      return undefined;
    }
    const run: SessionTriggerRun = {
      runId: createEntityId("run"),
      sessionTriggerId: trigger.sessionTriggerId,
      instanceId: this.instanceId,
      eventType: pending.eventType,
      status: "reserved",
      eventKey: pending.eventKey,
      sourceEventId: pending.sourceEventId,
      sourceCursor: pending.sourceCursor,
      target: trigger.target,
      promptPreview: promptPreview(trigger.action.promptTemplate),
      eventSummary: pending.eventSummary,
      delivery: { requestId: createEntityId("trq"), messageId: createEntityId("msg"), state: "none" },
      quotaConsumed: false,
      startedAt: timestamp,
    };
    const updated = SessionTriggerSchema.parse({
      ...trigger,
      runsAccepted: trigger.runsAccepted + 1,
      activeRunIds: [...trigger.activeRunIds, run.runId],
      updatedAt: timestamp,
    });
    const scheduling = withoutPending(index.scheduling, sessionTriggerId);
    this.commit({
      ...index,
      sessionTriggers: index.sessionTriggers.map((entry) => entry.sessionTriggerId === trigger.sessionTriggerId ? updated : entry),
      runs: [run, ...index.runs].slice(0, MAX_RUNS),
      scheduling: pending.automatic
        ? {
            ...scheduling,
            cooldownAnchors: { ...scheduling.cooldownAnchors, [sessionTriggerId]: timestamp },
          }
        : scheduling,
    });
    return { trigger: updated, run, pending };
  }

  startRun(runId: string) {
    const index = this.readIndex();
    const run = index.runs.find((entry) => entry.runId === runId);
    if (!run) {
      throw storeError("TRIGGER_RUN_NOT_FOUND", `Trigger run ${runId} was not found.`, 404);
    }
    if (run.status !== "reserved") return run;
    const started: SessionTriggerRun = {
      ...run,
      status: "running",
      delivery: run.delivery
        ? { ...run.delivery, state: "none" }
        : { requestId: createEntityId("trq"), messageId: createEntityId("msg"), state: "none" },
    };
    this.commit({
      ...index,
      runs: index.runs.map((entry) => entry.runId === runId ? started : entry),
    });
    return started;
  }

  reserveRun(input: ReserveRunInput) {
    const index = this.readIndex();
    const trigger = index.sessionTriggers.find((entry) => entry.sessionTriggerId === input.sessionTriggerId);
    if (!trigger) {
      throw storeError("TRIGGER_SESSION_TRIGGER_NOT_FOUND", `Session trigger ${input.sessionTriggerId} was not found.`, 404);
    }
    const dedupeKey = sourceDedupeKey(input);
    if (dedupeKey && hasSourceReceipt(index, input.sessionTriggerId, dedupeKey)) {
      throw storeError(
        "TRIGGER_SOURCE_EVENT_DUPLICATE",
        "This source event already produced a run for the SessionTrigger.",
        409,
      );
    }
    const timestamp = nowIso();
    if (trigger.expiresAt && Date.parse(trigger.expiresAt) <= Date.parse(timestamp)) {
      this.commit({
        ...index,
        sessionTriggers: index.sessionTriggers.map((entry) => entry.sessionTriggerId === trigger.sessionTriggerId ? { ...entry, state: "expired", updatedAt: timestamp } : entry),
      });
      throw storeError("TRIGGER_SESSION_TRIGGER_EXPIRED", `Session trigger ${input.sessionTriggerId} has expired.`, 409);
    }
    if (!isActive(trigger)) {
      throw storeError("TRIGGER_SESSION_TRIGGER_INACTIVE", `Session trigger ${input.sessionTriggerId} is ${trigger.state}.`, 409);
    }
    if (trigger.maxRuns !== undefined && trigger.runsAccepted >= trigger.maxRuns) {
      if (!trigger.activeRunIds.length) {
        this.commit({
          ...index,
          sessionTriggers: index.sessionTriggers.map((entry) => entry.sessionTriggerId === trigger.sessionTriggerId ? { ...entry, state: "exhausted", updatedAt: timestamp } : entry),
        });
      }
      throw storeError("TRIGGER_SESSION_TRIGGER_EXHAUSTED", `Session trigger ${input.sessionTriggerId} has no remaining runs.`, 409);
    }
    const run: SessionTriggerRun = {
      runId: createEntityId("run"),
      sessionTriggerId: trigger.sessionTriggerId,
      instanceId: this.instanceId,
      eventType: input.eventType,
      status: "reserved",
      eventKey: input.eventKey,
      sourceEventId: input.sourceEventId,
      sourceCursor: input.sourceCursor,
      target: trigger.target,
      promptPreview: promptPreview(trigger.action.promptTemplate),
      eventSummary: input.eventSummary,
      delivery: { requestId: createEntityId("trq"), messageId: createEntityId("msg"), state: "none" },
      quotaConsumed: false,
      startedAt: timestamp,
    };
    const updated = SessionTriggerSchema.parse({
      ...trigger,
      runsAccepted: trigger.runsAccepted + 1,
      activeRunIds: [...trigger.activeRunIds, run.runId],
      updatedAt: timestamp,
    });
    this.commit({
      ...index,
      sessionTriggers: index.sessionTriggers.map((entry) => entry.sessionTriggerId === trigger.sessionTriggerId ? updated : entry),
      runs: [run, ...index.runs].slice(0, MAX_RUNS),
      sourceReceipts: rememberSourceReceipt(index, trigger.sessionTriggerId, dedupeKey, timestamp),
      scheduling: input.automatic
        ? {
            ...index.scheduling,
            cooldownAnchors: { ...index.scheduling.cooldownAnchors, [trigger.sessionTriggerId]: timestamp },
          }
        : index.scheduling,
    });
    return { run, trigger: updated };
  }

  settleRun(input: SettleRunInput) {
    const index = this.readIndex();
    const run = index.runs.find((entry) => entry.runId === input.runId);
    if (!run) {
      throw storeError("TRIGGER_RUN_NOT_FOUND", `Trigger run ${input.runId} was not found.`, 404);
    }
    const timestamp = nowIso();
    const settledRun: SessionTriggerRun = {
      ...run,
      status: input.status,
      error: input.error,
      delivery: input.delivery ?? run.delivery,
      quotaConsumed: true,
      completedAt: timestamp,
    };
    const trigger = index.sessionTriggers.find((entry) => entry.sessionTriggerId === run.sessionTriggerId);
    const activeRunIds = trigger?.activeRunIds.filter((runId) => runId !== input.runId);
    const exhaustedAfterSettlement = trigger !== undefined
      && activeRunIds?.length === 0
      && (
        (trigger.maxRuns !== undefined && trigger.runsAccepted >= trigger.maxRuns)
        || (isOneShotSchedule(trigger.source) && trigger.runsAccepted > 0)
      );
    const updatedTrigger = trigger
      ? SessionTriggerSchema.parse({
          ...trigger,
          activeRunIds,
          state: exhaustedAfterSettlement ? "exhausted" : trigger.state,
          updatedAt: timestamp,
        })
      : undefined;
    this.commit({
      ...index,
      sessionTriggers: updatedTrigger
        ? index.sessionTriggers.map((entry) => entry.sessionTriggerId === updatedTrigger.sessionTriggerId ? updatedTrigger : entry)
        : index.sessionTriggers,
      runs: index.runs.map((entry) => entry.runId === input.runId ? settledRun : entry),
    });
    return { run: settledRun, trigger: updatedTrigger };
  }

  skipRun(input: SkipRunInput) {
    const index = this.readIndex();
    const trigger = index.sessionTriggers.find((entry) => entry.sessionTriggerId === input.sessionTriggerId);
    if (!trigger) {
      throw storeError("TRIGGER_SESSION_TRIGGER_NOT_FOUND", `Session trigger ${input.sessionTriggerId} was not found.`, 404);
    }
    const dedupeKey = sourceDedupeKey(input);
    if (dedupeKey && hasSourceReceipt(index, input.sessionTriggerId, dedupeKey)) {
      throw storeError(
        "TRIGGER_SOURCE_EVENT_DUPLICATE",
        "This source event already produced a run for the SessionTrigger.",
        409,
      );
    }
    const timestamp = nowIso();
    const run: SessionTriggerRun = {
      runId: createEntityId("run"),
      sessionTriggerId: trigger.sessionTriggerId,
      instanceId: this.instanceId,
      eventType: input.eventType,
      status: "skipped",
      eventKey: input.eventKey,
      sourceEventId: input.sourceEventId,
      sourceCursor: input.sourceCursor,
      target: trigger.target,
      promptPreview: promptPreview(trigger.action.promptTemplate),
      eventSummary: input.eventSummary,
      error: input.reason,
      quotaConsumed: false,
      startedAt: timestamp,
      completedAt: timestamp,
    };
    const updated = SessionTriggerSchema.parse({
      ...trigger,
      runsSkipped: trigger.runsSkipped + 1,
      updatedAt: timestamp,
    });
    this.commit({
      ...index,
      sessionTriggers: index.sessionTriggers.map((entry) => entry.sessionTriggerId === trigger.sessionTriggerId ? updated : entry),
      runs: [run, ...index.runs].slice(0, MAX_RUNS),
      sourceReceipts: rememberSourceReceipt(index, trigger.sessionTriggerId, dedupeKey, timestamp),
    });
    return { run, trigger: updated };
  }

  propagateTemplate(templateId: string, input: SessionTriggerPropagationInput) {
    const index = this.readIndex();
    const timestamp = nowIso();
    const results = input.items.map((item) => {
      const trigger = index.sessionTriggers.find((entry) => entry.sessionTriggerId === item.sessionTriggerId);
      if (!trigger || trigger.target.aiSessionId !== item.sessionId || trigger.templateRef?.templateId !== templateId) {
        return {
          sessionId: item.sessionId,
          sessionTriggerId: item.sessionTriggerId,
          updated: false,
          forked: false,
          error: { code: "TRIGGER_SESSION_TRIGGER_NOT_FOUND", message: "The session trigger is not associated with this template." },
        };
      }
      const forked = isForked(trigger);
      if (forked && !input.includeForked) {
        return {
          sessionId: item.sessionId,
          sessionTriggerId: item.sessionTriggerId,
          updated: false,
          forked: true,
          error: { code: "TRIGGER_SESSION_TRIGGER_FORKED", message: "The session trigger was edited after it was applied." },
        };
      }
      return { trigger, item, forked };
    });
    const updates = new Map<string, SessionTrigger>();
    for (const result of results) {
      if (!("trigger" in result) || !result.trigger) continue;
      const { trigger } = result;
      const policy = normalizePolicy(input.policy, trigger.policy);
      const source = normalizeStoredSource(input.source, this.workspaceRoot);
      const sourceChanged = JSON.stringify(source) !== JSON.stringify(trigger.source);
      updates.set(trigger.sessionTriggerId, SessionTriggerSchema.parse({
        ...trigger,
        source,
        sourceRef: source.type === "ai-session" ? trigger.sourceRef : undefined,
        action: input.action,
        policy,
        definitionHash: triggerDefinitionHash({ source, action: input.action, policy }),
        templateRef: {
          templateId,
          appliedHash: input.definitionHash,
          templateName: input.templateName ?? trigger.templateRef?.templateName,
        },
        scheduleAnchorAt: sourceChanged ? initialScheduleAnchor(source, timestamp) : trigger.scheduleAnchorAt,
        nextRunAt: sourceChanged ? initialScheduleNextRun(source) : trigger.nextRunAt,
        updatedAt: timestamp,
      }));
    }
    if (updates.size) {
      this.commit({
        ...index,
        sessionTriggers: index.sessionTriggers.map((trigger) => updates.get(trigger.sessionTriggerId) ?? trigger),
      });
    }
    return {
      templateId,
      definitionHash: input.definitionHash,
      revision: updates.size ? this.revision() : index.revision,
      results: results.map((result) => "updated" in result
        ? result
        : {
            sessionId: result.item.sessionId,
            sessionTriggerId: result.item.sessionTriggerId,
            updated: true,
            forked: result.forked,
          }),
    };
  }

  private commit(index: TriggerV2Index & Partial<Pick<StoredTriggerV2Index, "scheduling">>) {
    const previous = this.readIndex();
    const revision = index.revision + 1;
    const previousById = new Map(previous.sessionTriggers.map((trigger) => [trigger.sessionTriggerId, trigger]));
    const nextById = new Map(index.sessionTriggers.map((trigger) => [trigger.sessionTriggerId, trigger]));
    const changes: SessionTriggerChange[] = [];
    for (const [sessionTriggerId, trigger] of nextById) {
      const before = previousById.get(sessionTriggerId);
      if (!before || !isDeepStrictEqual(before, trigger)) {
        changes.push({
          revision,
          sessionId: trigger.target.aiSessionId,
          sessionTriggerId,
          change: "upsert",
        });
      }
    }
    for (const [sessionTriggerId, trigger] of previousById) {
      if (nextById.has(sessionTriggerId)) continue;
      changes.push({
        revision,
        sessionId: trigger.target.aiSessionId,
        sessionTriggerId,
        change: "remove",
      });
    }
    const requestReceipts = [...index.requestReceipts];
    const receiptKeys = new Set(requestReceipts.map((receipt) => `${receipt.sessionId}\0${receipt.clientRequestId}`));
    const rememberRequest = (trigger: SessionTrigger) => {
      if (!trigger.clientRequestId) return;
      const key = `${trigger.target.aiSessionId}\0${trigger.clientRequestId}`;
      if (receiptKeys.has(key)) return;
      receiptKeys.add(key);
      requestReceipts.push({
        sessionId: trigger.target.aiSessionId,
        clientRequestId: trigger.clientRequestId,
        sessionTriggerId: trigger.sessionTriggerId,
        createdAt: trigger.createdAt,
      });
    };
    for (const trigger of nextById.values()) rememberRequest(trigger);
    for (const trigger of previousById.values()) {
      if (!nextById.has(trigger.sessionTriggerId)) rememberRequest(trigger);
    }
    const scheduling = reconcileScheduling(index.scheduling ?? previous.scheduling, nextById);
    const changedIds = new Set(changes.map((change) => change.sessionTriggerId));
    for (const sessionTriggerId of new Set([
      ...Object.keys(previous.scheduling.pending),
      ...Object.keys(scheduling.pending),
    ])) {
      if (changedIds.has(sessionTriggerId)
        || isDeepStrictEqual(previous.scheduling.pending[sessionTriggerId], scheduling.pending[sessionTriggerId])) {
        continue;
      }
      const trigger = nextById.get(sessionTriggerId);
      if (!trigger) continue;
      changes.push({
        revision,
        sessionId: trigger.target.aiSessionId,
        sessionTriggerId,
        change: "upsert",
      });
      changedIds.add(sessionTriggerId);
    }
    const protectedDedupeKeys = new Set(Object.values(scheduling.pending).flatMap((pending) => pending.dedupeKeys));
    this.saveIndex({
      schemaVersion: index.schemaVersion,
      revision,
      templates: index.templates,
      sessionTriggers: index.sessionTriggers,
      runs: index.runs,
      sessionTriggerChanges: [...index.sessionTriggerChanges, ...changes].slice(-MAX_SESSION_TRIGGER_CHANGES),
      requestReceipts: requestReceipts.slice(-MAX_REQUEST_RECEIPTS),
      sourceReceipts: trimSourceReceipts(index.sourceReceipts, protectedDedupeKeys),
      scheduling,
    });
  }
}

function emptyScheduling(): StoredTriggerV2Index["scheduling"] {
  return { pending: {}, cooldownAnchors: {} };
}

function withoutPending(
  scheduling: StoredTriggerV2Index["scheduling"],
  sessionTriggerId: string,
): StoredTriggerV2Index["scheduling"] {
  if (!(sessionTriggerId in scheduling.pending)) return scheduling;
  const pending = { ...scheduling.pending };
  delete pending[sessionTriggerId];
  return { ...scheduling, pending };
}

function reconcileScheduling(
  scheduling: StoredTriggerV2Index["scheduling"],
  triggers: ReadonlyMap<string, SessionTrigger>,
): StoredTriggerV2Index["scheduling"] {
  const now = Date.parse(nowIso());
  const pending: StoredTriggerV2Index["scheduling"]["pending"] = {};
  for (const [sessionTriggerId, event] of Object.entries(scheduling.pending)) {
    const trigger = triggers.get(sessionTriggerId);
    if (!trigger || !isActive(trigger)) continue;
    if (event.definitionHash !== trigger.definitionHash) continue;
    if (event.targetSessionId !== trigger.target.aiSessionId) continue;
    if (trigger.expiresAt && Date.parse(trigger.expiresAt) <= now) continue;
    if (trigger.maxRuns !== undefined && trigger.runsAccepted >= trigger.maxRuns) continue;
    pending[sessionTriggerId] = event;
  }
  const cooldownAnchors: StoredTriggerV2Index["scheduling"]["cooldownAnchors"] = {};
  for (const [sessionTriggerId, anchor] of Object.entries(scheduling.cooldownAnchors)) {
    if (triggers.has(sessionTriggerId)) cooldownAnchors[sessionTriggerId] = anchor;
  }
  return { pending, cooldownAnchors };
}

function emptyIndex(): StoredTriggerV2Index {
  return {
    schemaVersion: 2,
    revision: 0,
    templates: [],
    sessionTriggers: [],
    runs: [],
    sessionTriggerChanges: [],
    requestReceipts: [],
    sourceReceipts: [],
    scheduling: emptyScheduling(),
  };
}

function normalizeStoredIndex(index: unknown): StoredTriggerV2Index {
  return StoredTriggerV2IndexSchema.parse(index);
}

function sourceDedupeKey(input: Pick<ReserveRunInput, "eventKey" | "sourceEventId">) {
  if (input.sourceEventId) return `source:${input.sourceEventId}`;
  if (input.eventKey) return `event:${input.eventKey}`;
  return undefined;
}

function hasSourceReceipt(index: TriggerV2Index, sessionTriggerId: string, dedupeKey: string) {
  return index.sourceReceipts.some((receipt) => receipt.sessionTriggerId === sessionTriggerId
    && receipt.dedupeKey === dedupeKey);
}

function rememberSourceReceipt(
  index: TriggerV2Index,
  sessionTriggerId: string,
  dedupeKey: string | undefined,
  createdAt: string,
) {
  if (!dedupeKey || hasSourceReceipt(index, sessionTriggerId, dedupeKey)) return index.sourceReceipts;
  return [...index.sourceReceipts, { sessionTriggerId, dedupeKey, createdAt }];
}

function trimSourceReceipts<T extends TriggerV2Index["sourceReceipts"][number]>(
  receipts: readonly T[],
  protectedDedupeKeys: ReadonlySet<string>,
): T[] {
  let remaining = MAX_SOURCE_RECEIPTS;
  const kept: T[] = [];
  for (let index = receipts.length - 1; index >= 0; index -= 1) {
    const receipt = receipts[index];
    if (!protectedDedupeKeys.has(receipt.dedupeKey)) {
      if (remaining <= 0) continue;
      remaining -= 1;
    }
    kept.push(receipt);
  }
  return kept.reverse();
}

function requestReceipt(index: TriggerV2Index, sessionId: string, clientRequestId: string) {
  return index.requestReceipts.find((receipt) => receipt.sessionId === sessionId
    && receipt.clientRequestId === clientRequestId);
}

function normalizePolicy(policy?: Partial<SessionTrigger["policy"]>, existing?: SessionTrigger["policy"]): SessionTrigger["policy"] {
  return {
    maxConcurrentRuns: policy?.maxConcurrentRuns ?? existing?.maxConcurrentRuns ?? 1,
    whenBusy: policy?.whenBusy ?? existing?.whenBusy ?? "skip",
    cooldownMs: policy?.cooldownMs ?? existing?.cooldownMs,
  };
}

function isActive(trigger: SessionTrigger) {
  return trigger.state === "active";
}

function isOneShotSchedule(source: SessionTrigger["source"]): source is Extract<SessionTrigger["source"], { type: "schedule"; scheduleKind: "once" }> {
  return source.type === "schedule" && source.scheduleKind === "once";
}

function initialScheduleAnchor(source: SessionTrigger["source"], timestamp: string) {
  if (source.type !== "schedule") return undefined;
  return isOneShotSchedule(source) ? source.at : timestamp;
}

function initialScheduleNextRun(source: SessionTrigger["source"]) {
  return isOneShotSchedule(source) ? source.at : undefined;
}

function terminal(trigger: SessionTrigger) {
  return trigger.state === "exhausted"
    || trigger.state === "expired"
    || trigger.state === "cancelled"
    || trigger.state === "error";
}

function isForked(trigger: SessionTrigger) {
  return Boolean(trigger.templateRef && trigger.definitionHash !== trigger.templateRef.appliedHash);
}

function candidateSummary(trigger: SessionTrigger): SessionTriggerCandidate {
  return {
    sessionId: trigger.target.aiSessionId,
    sessionTriggerId: trigger.sessionTriggerId,
    templateId: trigger.templateRef!.templateId,
    templateName: trigger.templateRef?.templateName,
    appliedHash: trigger.templateRef!.appliedHash,
    definitionHash: trigger.definitionHash,
    forked: isForked(trigger),
    lifecycle: trigger.lifecycle,
    state: trigger.state,
    maxRuns: trigger.maxRuns,
    runsAccepted: trigger.runsAccepted,
    expiresAt: trigger.expiresAt,
  };
}

function comparableSessionTrigger(trigger: SessionTrigger) {
  const comparable = JSON.parse(JSON.stringify(trigger)) as Record<string, unknown>;
  delete comparable.updatedAt;
  return comparable;
}

function normalizeStoredSource(source: SessionTrigger["source"], workspaceRoot: string, previous?: SessionTrigger["source"]) {
  if (source.type !== "script") return source;
  if (source.runWithInstance === undefined && previous?.type === "script" && previous.runWithInstance !== undefined) {
    source = { ...source, runWithInstance: previous.runWithInstance };
  }
  try {
    return normalizeScriptSource(source, workspaceRoot);
  } catch {
    return source;
  }
}

function promptPreview(value: string) {
  return value.trim().slice(0, 500);
}

function storeError(code: string, message: string, statusCode: number) {
  return Object.assign(new Error(message), { code, statusCode });
}

function isV2Index(index: TriggerIndex | TriggerV2Index): index is TriggerV2Index {
  return "schemaVersion" in index && index.schemaVersion === 2;
}

export function migrateLegacyTriggerIndex(index: TriggerIndex, instanceId: string): TriggerV2Index {
  const templates = index.configs.map((config) => TriggerTemplateSchema.parse({
    ...config,
    templateId: createEntityId("tpl"),
    definitionHash: config.configHash,
  }));
  const templateByHash = new Map(templates.map((template) => [template.definitionHash, template]));
  const sessionTriggers: SessionTrigger[] = [];
  const legacyKeyToTrigger = new Map<string, SessionTrigger>();
  for (const deployment of index.deployments) {
    const template = templateByHash.get(deployment.configHash);
    if (!template) continue;
    const runtime = index.runtime.find((entry) => (entry.deploymentId || entry.configHash) === (deployment.deploymentId || deployment.configHash));
    const state: SessionTrigger["state"] = deployment.enabled ? "active" : "paused";
    const trigger = SessionTriggerSchema.parse({
      sessionTriggerId: createEntityId("stg"),
      templateRef: {
        templateId: template.templateId,
        appliedHash: template.definitionHash,
        templateName: template.name,
      },
      definitionHash: template.definitionHash,
      name: template.name,
      description: template.description,
      source: template.source,
      action: template.action,
      policy: template.policy,
      target: deployment.target,
      lifecycle: "template",
      state,
      runsAccepted: runtime?.runCount ?? 0,
      runsSkipped: runtime?.skippedCount ?? 0,
      activeRunIds: [],
      scheduleAnchorAt: template.source.type === "schedule" ? deployment.createdAt : undefined,
      createdAt: deployment.createdAt,
      updatedAt: deployment.updatedAt,
    });
    sessionTriggers.push(trigger);
    legacyKeyToTrigger.set(deployment.deploymentId || deployment.configHash, trigger);
  }
  const runs: SessionTriggerRun[] = [];
  for (const run of index.recentRuns) {
    const trigger = legacyKeyToTrigger.get(run.deploymentId || run.configHash)
      ?? sessionTriggers.find((entry) => entry.definitionHash === run.configHash && entry.target.aiSessionId === run.target.aiSessionId);
    if (!trigger) continue;
    const status: SessionTriggerRun["status"] = run.status === "started" ? "running" : run.status;
    runs.push({
      runId: createEntityId("run"),
      sessionTriggerId: trigger.sessionTriggerId,
      instanceId,
      eventType: run.eventType,
      status,
      target: run.target,
      promptPreview: run.promptPreview,
      eventSummary: run.eventSummary,
      error: run.error,
      quotaConsumed: status === "completed" || status === "failed",
      startedAt: run.startedAt,
      completedAt: run.completedAt,
    });
  }
  return {
    schemaVersion: 2,
    revision: 1,
    templates,
    sessionTriggers,
    runs: runs.slice(0, MAX_RUNS),
    sessionTriggerChanges: [],
    requestReceipts: [],
    sourceReceipts: [],
  };
}

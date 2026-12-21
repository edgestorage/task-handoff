import { z } from "zod";
import { DateTimeStringSchema, NonEmptyTrimmedTextSchema, TrimmedTextSchema } from "./internal/text-schemas.ts";
import { AiSessionLifecycleSchema, AiSessionPhaseSchema } from "./ai-sessions.ts";

export const ScheduleSourceSchema = z.union([
  z.object({
    type: z.literal("schedule"),
    scheduleKind: z.literal("interval").default("interval"),
    intervalMs: z.number().int().min(1_000).describe("Interval in milliseconds (minimum 1000). The first run happens after this interval; it does not fire immediately."),
  }).describe("Recurring interval schedule."),
  z.object({
    type: z.literal("schedule"),
    scheduleKind: z.literal("daily"),
    timeOfDay: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).describe("Local wall-clock time in HH:mm, from 00:00 through 23:59."),
    timezone: NonEmptyTrimmedTextSchema.max(120).describe("IANA timezone such as Asia/Shanghai. Required so the server does not depend on its own timezone."),
  }).describe("Daily wall-clock schedule."),
  z.object({
    type: z.literal("schedule"),
    scheduleKind: z.literal("weekly"),
    weekdays: z.array(z.number().int().min(0).max(6)).min(1).max(7).describe("Weekdays to fire: 0=Sunday through 6=Saturday."),
    timeOfDay: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).describe("Local wall-clock time in HH:mm, from 00:00 through 23:59."),
    timezone: NonEmptyTrimmedTextSchema.max(120).describe("IANA timezone such as Asia/Shanghai. Required so the server does not depend on its own timezone."),
  }).describe("Weekly wall-clock schedule."),
]);

export const OnceScheduleSourceSchema = z.object({
  type: z.literal("schedule"),
  scheduleKind: z.literal("once"),
  at: DateTimeStringSchema.describe("Absolute ISO 8601 time. A past time fires shortly after creation. The rule accepts at most one run."),
}).describe("One-shot absolute schedule.");

export const AiSessionTriggerEventSchema = z.enum(["status", "message"]);
export type AiSessionTriggerEvent = z.infer<typeof AiSessionTriggerEventSchema>;

export const TriggerSourceSchema = z.union([
  ScheduleSourceSchema,
  z.object({
    type: z.literal("file-change"),
    roots: z.array(NonEmptyTrimmedTextSchema.max(4096)).min(1).max(50).describe("Workspace-relative directories to watch recursively. Create the root before arming the rule."),
    globs: z.array(NonEmptyTrimmedTextSchema.max(500)).min(1).max(100).describe("Workspace-relative glob patterns to match, for example **/result.json."),
    ignore: z.array(NonEmptyTrimmedTextSchema.max(500)).max(100).optional().describe("Optional workspace-relative glob patterns to ignore."),
    debounceMs: z.number().int().min(100).max(60_000).default(1_500).describe("Debounce window in milliseconds, 100-60000. Default 1500. The event summary lists changed files."),
  }).describe("Watch workspace files and fire when matching files change."),
  z.object({
    type: z.literal("ai-session"),
    agent: NonEmptyTrimmedTextSchema.max(80).optional().describe("Optional source agent filter, for example codex or claude."),
    statuses: z.array(z.enum(["running", "waiting", "idle", "failed"])).max(20).optional().describe("Optional source lifecycle filters."),
    phases: z.array(z.enum(["thinking", "tool", "editing", "approval", "responding", "unknown"])).max(20).optional().describe("Optional source phase filters."),
    events: z.array(AiSessionTriggerEventSchema).min(1).max(2).optional().describe("Events to observe. Omit to observe status changes. message events require a source agent with live message support."),
  }).describe("Watch an authorized AI Session, including this Session."),
]);

export const TriggerActionSchema = z.object({
  promptTemplate: NonEmptyTrimmedTextSchema.max(20_000).describe("Prompt delivered as a user message. Supports {{trigger.sessionTriggerId}}, {{trigger.name}}, {{trigger.configHash}}, {{event.type}}, and {{event.summary}}. Make it idempotent and state whether the agent should reply or stay quiet."),
}).describe("Action prompt for the receiving Session.");

// Compatibility window from the first stable release containing target-session
// busy semantics (V, v0.0.78): the UI and new requests stop reading or sending
// maxConcurrentRuns immediately, while protocol/storage/hash readers keep the
// field through at least V+1 to avoid drifting old definitions. Remove it no
// earlier than V+2 (v0.0.80), or the first stable release after the support
// matrix drops the last legacy-semantics instance/client, together with a
// one-time definition-hash migration for stored templates and applied triggers.
// It remains part of triggerDefinitionHash until that explicit migration.
const TriggerMaxConcurrentRunsSchema = z.number().int().min(1).max(20).describe("Deprecated compatibility field, 1-20. Default 1. It no longer affects execution or busy detection. Clients stop displaying and submitting it immediately; protocol retention ends no earlier than V+2 (v0.0.80) and requires a definition-hash migration.");
const TriggerWhenBusySchema = z.enum(["skip", "queue", "steer"]).describe("Policy when the target AI Session is busy (status running or waiting). skip records a session-busy skip without consuming maxRuns or queueing; queue keeps one merged pending event on the trigger side and starts one new turn after the target and higher-priority user queue are idle, and never writes to the AI Session message queue; steer injects into the active turn when the provider truly supports steer, or starts a new turn when idle, and fails without queueing or fallback when steering is unsupported. Default skip.");

export const TRIGGER_SKIP_REASON_SESSION_BUSY = "session-busy" as const;
export const TRIGGER_SESSION_RUN_BUSY = "TRIGGER_SESSION_RUN_BUSY" as const;
export const TRIGGER_SESSION_QUEUE_FORBIDDEN = "TRIGGER_SESSION_QUEUE_FORBIDDEN" as const;

export const TriggerPolicyInputSchema = z.object({
  cooldownMs: z.number().int().min(0).max(86_400_000).optional().describe("Minimum interval between automatically started runs in milliseconds, up to 86400000. Cooldown is inbound admission before whenBusy; it is not a wait timer."),
  maxConcurrentRuns: TriggerMaxConcurrentRunsSchema.optional(),
  whenBusy: TriggerWhenBusySchema.optional(),
}).describe("Run gating and delivery policy.");

export const TriggerPolicySchema = TriggerPolicyInputSchema.extend({
  maxConcurrentRuns: TriggerMaxConcurrentRunsSchema.default(1),
  whenBusy: TriggerWhenBusySchema.default("skip"),
});

export const TriggerConfigSchema = z.object({
  configHash: TrimmedTextSchema.min(8).max(80),
  name: NonEmptyTrimmedTextSchema.max(160),
  description: TrimmedTextSchema.max(1000).optional(),
  source: TriggerSourceSchema,
  action: TriggerActionSchema,
  policy: TriggerPolicySchema.default({ maxConcurrentRuns: 1, whenBusy: "skip" }),
  createdAt: DateTimeStringSchema,
  updatedAt: DateTimeStringSchema,
});

export const ScriptTriggerSourceSchema = z.object({
  type: z.literal("script"),
  path: NonEmptyTrimmedTextSchema.max(4096).describe("Workspace-relative path to an existing executable script."),
  args: z.array(z.string().max(4096)).max(100).default([]).describe("Arguments passed to the script."),
  runWithInstance: z.boolean().optional().describe("Defaults to true for new inline MCP rules. Start once when the enabled rule is created and once per subsequent instance start while the rule is active. Instance stop, pause, expiry, or removal stops the script without sending a prompt or using a run. An exit does not restart the script during the same instance run. Set false for a one-shot script. Templates retain their saved setting; rules saved without this field run once."),
  timeoutMs: z.number().int().min(1_000).optional().describe("Optional maximum script runtime in milliseconds (minimum 1000). If omitted, an instance-lifetime script has no runtime timeout; a one-shot script defaults to 600000."),
  maxOutputBytes: z.number().int().min(1_024).max(10_000_000).optional().describe("Maximum captured stdout/stderr bytes, 1024-10000000. Default 65536. Exit 0 fires with output in {{event.summary}}; exit 2 settles silently as skipped."),
}).strip().describe("Run a workspace script; its exit code controls whether the action fires. Use runWithInstance for long-lived listeners that should start again when the instance starts.");

export const TriggerSourceV2Schema = z.union([
  TriggerSourceSchema,
  OnceScheduleSourceSchema,
  ScriptTriggerSourceSchema,
]);

// Content identity for execution definitions. It is deliberately not a global
// trigger identity: only a template's stable templateId may aggregate members
// across instances and nodes.
export const TriggerDefinitionHashSchema = TrimmedTextSchema.min(8).max(80);

export const TriggerTemplateSchema = z.object({
  templateId: NonEmptyTrimmedTextSchema.max(160),
  definitionHash: TriggerDefinitionHashSchema,
  name: NonEmptyTrimmedTextSchema.max(160),
  description: TrimmedTextSchema.max(1000).optional(),
  source: TriggerSourceV2Schema,
  action: TriggerActionSchema,
  policy: TriggerPolicySchema.default({ maxConcurrentRuns: 1, whenBusy: "skip" }),
  createdAt: DateTimeStringSchema,
  updatedAt: DateTimeStringSchema,
}).strip();

export const TriggerTemplateRefSchema = z.object({
  templateId: NonEmptyTrimmedTextSchema.max(160),
  appliedHash: TriggerDefinitionHashSchema,
  templateName: NonEmptyTrimmedTextSchema.max(160).optional(),
}).strip();

export const TriggerCapabilitiesSchema = z.object({
  templates: z.boolean().default(false),
  sessionTriggers: z.boolean().default(false),
  sessionBusyPolicy: z.boolean().default(false),
  maxRuns: z.boolean().default(false),
  expiry: z.boolean().default(false),
  sourceSession: z.boolean().default(false),
  messageEvents: z.boolean().default(false),
  script: z.boolean().default(false),
  scriptRunWithInstance: z.boolean().optional(),
  scriptRuntime: z.boolean().default(false),
  templatePropagation: z.boolean().default(false),
  crossInstance: z.boolean().default(false),
  revisionedEvents: z.boolean().default(false),
  memberCatalog: z.boolean().default(false),
  sessionPresence: z.boolean().default(false),
}).passthrough();

export function triggerTemplateSourceAvailable(
  capabilities: TriggerCapabilities,
  source: TriggerSourceV2,
) {
  if (!capabilities.templates || !capabilities.sessionTriggers) return false;
  if (source.type === "script" && (!capabilities.script || !triggerScriptLifetimeAvailable(capabilities, source))) return false;
  if (source.type === "ai-session") {
    if (!capabilities.sourceSession) return false;
    if (source.events?.length && !capabilities.messageEvents) return false;
  }
  return true;
}

export function triggerScriptLifetimeAvailable(capabilities: TriggerCapabilities, source: TriggerSourceV2) {
  return source.type !== "script" || source.runWithInstance !== true || capabilities.scriptRunWithInstance === true;
}

export function emptyTriggerCapabilities(): z.infer<typeof TriggerCapabilitiesSchema> {
  return TriggerCapabilitiesSchema.parse({});
}

export const TriggerTargetSchema = z
  .object({
    type: z.literal("ai-session"),
    aiSessionId: NonEmptyTrimmedTextSchema.max(160),
  });

export const TriggerSourceRefSchema = z.object({
  instanceId: NonEmptyTrimmedTextSchema.max(160),
  sessionId: NonEmptyTrimmedTextSchema.max(160),
}).strip();

export const SessionTriggerSourceBindingSchema = z.object({
  instanceId: NonEmptyTrimmedTextSchema.max(160),
  sessionTriggerId: NonEmptyTrimmedTextSchema.max(160),
  targetSessionId: NonEmptyTrimmedTextSchema.max(160),
  sourceRef: TriggerSourceRefSchema,
  state: z.literal("active"),
  revision: z.number().int().min(0),
}).strip();

export const SessionTriggerSourceBindingListSchema = z.object({
  revision: z.number().int().min(0).default(0),
  bindings: z.array(SessionTriggerSourceBindingSchema).default([]),
}).strip();

export const TriggerSourceEventSchema = z.object({
  sourceRef: TriggerSourceRefSchema,
  eventKind: z.enum(["status", "message", "unavailable"]),
  eventId: NonEmptyTrimmedTextSchema.max(240),
  generatedAt: DateTimeStringSchema,
  sourceStoryId: NonEmptyTrimmedTextSchema.max(160).optional(),
  sourceAgent: NonEmptyTrimmedTextSchema.max(80).optional(),
  cursor: NonEmptyTrimmedTextSchema.max(500).optional(),
  previousStatus: AiSessionLifecycleSchema.optional(),
  previousPhase: AiSessionPhaseSchema.optional(),
  status: AiSessionLifecycleSchema.optional(),
  phase: AiSessionPhaseSchema.optional(),
  turnId: NonEmptyTrimmedTextSchema.max(240).optional(),
  itemId: NonEmptyTrimmedTextSchema.max(240).optional(),
  reason: NonEmptyTrimmedTextSchema.max(160).optional(),
}).strip();

export const SessionTriggerLifecycleSchema = z.enum(["template", "temporary"]);
export const SessionTriggerStateSchema = z.enum([
  "active",
  "paused",
  "exhausted",
  "expired",
  "cancelled",
  "error",
]);
export const TriggerDeliveryStateSchema = z.enum(["none", "queued", "written", "unknown"]);

// Minimal membership reported by a controlled instance. A temporary trigger
// keeps its definitionHash only as a content version; it never enters the
// Control Plane template catalog.
export const SessionTriggerMemberSchema = z.object({
  sessionId: NonEmptyTrimmedTextSchema.max(160),
  sessionTriggerId: NonEmptyTrimmedTextSchema.max(160),
  templateId: NonEmptyTrimmedTextSchema.max(160).optional(),
  definitionHash: TriggerDefinitionHashSchema,
  state: SessionTriggerStateSchema,
  lifecycle: SessionTriggerLifecycleSchema,
  target: TriggerTargetSchema,
}).strip();

export const SessionTriggerMemberDirectorySnapshotSchema = z.object({
  revision: z.number().int().min(0),
  members: z.array(SessionTriggerMemberSchema).default([]),
}).strip();

export const SessionTriggerMemberRefSchema = z.object({
  sessionId: NonEmptyTrimmedTextSchema.max(160),
  sessionTriggerId: NonEmptyTrimmedTextSchema.max(160),
}).strip();

export const SessionTriggerMemberDirectoryDeltaSchema = z.object({
  revision: z.number().int().min(0),
  sinceRevision: z.number().int().min(0),
  syncRequired: z.boolean().default(false),
  upserts: z.array(SessionTriggerMemberSchema).default([]),
  removed: z.array(SessionTriggerMemberRefSchema).default([]),
}).strip();

export const TriggerTemplateMemberSchema = SessionTriggerMemberSchema.extend({
  instanceId: NonEmptyTrimmedTextSchema.max(160),
  templateId: NonEmptyTrimmedTextSchema.max(160),
  lifecycle: z.literal("template"),
  revision: z.number().int().min(0),
}).strip();

export const TriggerTemplateCatalogEntrySchema = z.object({
  templateId: NonEmptyTrimmedTextSchema.max(160),
  // The catalog only contains templateIds with applied members. A deleted
  // template keeps its last known definition while members still reference it.
  template: TriggerTemplateSchema.optional(),
  members: z.array(TriggerTemplateMemberSchema).default([]),
}).strip();

export const TriggerTemplateCatalogSnapshotSchema = z.object({
  revision: z.number().int().min(0).default(0),
  templates: z.array(TriggerTemplateCatalogEntrySchema).default([]),
}).strip();

export const TriggerTemplateCatalogDeltaSchema = z.object({
  revision: z.number().int().min(0),
  sinceRevision: z.number().int().min(0),
  syncRequired: z.boolean().default(false),
  templates: z.array(TriggerTemplateCatalogEntrySchema).default([]),
  removedTemplateIds: z.array(NonEmptyTrimmedTextSchema.max(160)).default([]),
}).strip();

export const SessionTriggerPresenceSchema = z.object({
  instanceId: NonEmptyTrimmedTextSchema.max(160),
  sessionId: NonEmptyTrimmedTextSchema.max(160),
  active: z.boolean(),
  revision: z.number().int().min(0),
}).strip();

export const TriggerPresenceSnapshotSchema = z.object({
  revision: z.number().int().min(0).default(0),
  presences: z.array(SessionTriggerPresenceSchema).default([]),
}).strip();

export const TriggerSessionRefSchema = z.object({
  instanceId: NonEmptyTrimmedTextSchema.max(160),
  sessionId: NonEmptyTrimmedTextSchema.max(160),
}).strip();

export const TriggerPresenceDeltaSchema = z.object({
  revision: z.number().int().min(0),
  sinceRevision: z.number().int().min(0),
  syncRequired: z.boolean().default(false),
  upserts: z.array(SessionTriggerPresenceSchema).default([]),
  removed: z.array(TriggerSessionRefSchema).default([]),
}).strip();

export const TriggerChangedEventSchema = z.object({
  scope: z.enum(["control-plane", "instance"]),
  resourceKind: z.enum(["template", "session-trigger", "run"]),
  change: z.enum(["upsert", "remove"]),
  revision: z.number().int().min(0),
  templateId: NonEmptyTrimmedTextSchema.max(160).optional(),
  definitionHash: TriggerDefinitionHashSchema.optional(),
  instanceId: NonEmptyTrimmedTextSchema.max(160).optional(),
  sessionId: NonEmptyTrimmedTextSchema.max(160).optional(),
  sessionTriggerId: NonEmptyTrimmedTextSchema.max(160).optional(),
  runId: NonEmptyTrimmedTextSchema.max(160).optional(),
}).strip();

export const SessionTriggerSchema = z.object({
  sessionTriggerId: NonEmptyTrimmedTextSchema.max(160),
  // Caller-supplied idempotency key for retry-safe session trigger creation.
  clientRequestId: NonEmptyTrimmedTextSchema.max(160).optional(),
  templateRef: TriggerTemplateRefSchema.optional(),
  definitionHash: TriggerDefinitionHashSchema,
  name: NonEmptyTrimmedTextSchema.max(160),
  description: TrimmedTextSchema.max(1000).optional(),
  source: TriggerSourceV2Schema,
  action: TriggerActionSchema,
  policy: TriggerPolicySchema,
  target: TriggerTargetSchema,
  sourceRef: TriggerSourceRefSchema.optional(),
  lifecycle: SessionTriggerLifecycleSchema,
  state: SessionTriggerStateSchema.default("active"),
  maxRuns: z.number().int().min(1).max(1_000_000).optional(),
  runsAccepted: z.number().int().min(0).default(0),
  runsSkipped: z.number().int().min(0).default(0),
  activeRunIds: z.array(NonEmptyTrimmedTextSchema.max(160)).max(100).default([]),
  expiresAt: DateTimeStringSchema.optional(),
  scheduleAnchorAt: DateTimeStringSchema.optional(),
  nextRunAt: DateTimeStringSchema.optional(),
  createdAt: DateTimeStringSchema,
  updatedAt: DateTimeStringSchema,
}).strip();

export const ScriptTriggerRuntimeStatusSchema = z.enum([
  "starting",
  "running",
  "stopped",
  "error",
]);

export const ScriptTriggerRuntimeSchema = z.object({
  revision: z.number().int().min(0).default(0),
  status: ScriptTriggerRuntimeStatusSchema,
  lastOutputLine: NonEmptyTrimmedTextSchema.max(500).optional(),
}).strip();

// Read-only admission state owned by the controlled-instance scheduler. It is
// present only while a queue-policy event waits for the target Session and its
// user queue to become idle. The internal pending event stays instance-private.
export const SessionTriggerPendingSchema = z.object({
  since: DateTimeStringSchema,
  updatedAt: DateTimeStringSchema,
}).strip();

// Read-only session trigger projection returned by snapshots and deltas. Script
// runtime state is owned by the controlled instance process table and is never
// persisted into the SessionTrigger record.
export const SessionTriggerViewSchema = SessionTriggerSchema.extend({
  scriptRuntime: ScriptTriggerRuntimeSchema.optional(),
  pending: SessionTriggerPendingSchema.optional(),
}).strip();

export const TriggerDeploymentSchema = z.object({
  configHash: TrimmedTextSchema.min(8).max(80),
  deploymentId: NonEmptyTrimmedTextSchema.max(240).optional(),
  instanceId: NonEmptyTrimmedTextSchema.max(160),
  origin: z.enum(["control-plane", "controlled-instance"]).default("controlled-instance"),
  enabled: z.boolean().default(true),
  target: TriggerTargetSchema,
  localName: NonEmptyTrimmedTextSchema.max(160).optional(),
  createdAt: DateTimeStringSchema,
  updatedAt: DateTimeStringSchema,
});

export const TriggerRuntimeStateSchema = z.object({
  configHash: TrimmedTextSchema.min(8).max(80),
  deploymentId: NonEmptyTrimmedTextSchema.max(240).optional(),
  instanceId: NonEmptyTrimmedTextSchema.max(160),
  status: z.enum(["idle", "running", "disabled", "error"]).default("idle"),
  lastTriggeredAt: DateTimeStringSchema.optional(),
  lastCompletedAt: DateTimeStringSchema.optional(),
  lastSkippedAt: DateTimeStringSchema.optional(),
  lastError: TrimmedTextSchema.max(4000).optional(),
  runCount: z.number().int().min(0).default(0),
  skippedCount: z.number().int().min(0).default(0),
});

export const TriggerRunSchema = z.object({
  id: NonEmptyTrimmedTextSchema.max(160),
  configHash: TrimmedTextSchema.min(8).max(80),
  deploymentId: NonEmptyTrimmedTextSchema.max(240).optional(),
  instanceId: NonEmptyTrimmedTextSchema.max(160),
  eventType: z.enum(["manual", "schedule", "file-change", "ai-session"]),
  status: z.enum(["started", "completed", "failed", "skipped"]),
  target: TriggerTargetSchema,
  promptPreview: TrimmedTextSchema.max(500),
  eventSummary: TrimmedTextSchema.max(1000).optional(),
  error: TrimmedTextSchema.max(4000).optional(),
  startedAt: DateTimeStringSchema,
  completedAt: DateTimeStringSchema.optional(),
});

export const SessionTriggerRunSchema = z.object({
  runId: NonEmptyTrimmedTextSchema.max(160),
  sessionTriggerId: NonEmptyTrimmedTextSchema.max(160),
  instanceId: NonEmptyTrimmedTextSchema.max(160),
  eventType: z.enum(["manual", "schedule", "file-change", "ai-session", "script"]),
  status: z.enum(["reserved", "running", "completed", "failed", "skipped", "unknown"]),
  eventKey: NonEmptyTrimmedTextSchema.max(240).optional(),
  sourceEventId: NonEmptyTrimmedTextSchema.max(240).optional(),
  sourceCursor: NonEmptyTrimmedTextSchema.max(500).optional(),
  target: TriggerTargetSchema,
  promptPreview: TrimmedTextSchema.max(500),
  eventSummary: TrimmedTextSchema.max(1000).optional(),
  error: TrimmedTextSchema.max(4000).optional(),
  delivery: z.object({
    requestId: NonEmptyTrimmedTextSchema.max(160),
    messageId: NonEmptyTrimmedTextSchema.max(160).optional(),
    state: TriggerDeliveryStateSchema.default("none"),
  }).strip().optional(),
  quotaConsumed: z.boolean().default(false),
  startedAt: DateTimeStringSchema,
  completedAt: DateTimeStringSchema.optional(),
}).strip();

export const TriggerTemplateSnapshotSchema = z.object({
  revision: z.number().int().min(0).default(0),
  templates: z.array(TriggerTemplateSchema).default([]),
}).strip();

export const SessionTriggerChangeSchema = z.object({
  revision: z.number().int().min(0),
  sessionId: NonEmptyTrimmedTextSchema.max(160),
  sessionTriggerId: NonEmptyTrimmedTextSchema.max(160),
  change: z.enum(["upsert", "remove"]),
}).strip();

// Persisted only for retry-safe SessionTrigger creation. It intentionally
// stores no prompt, source body, or target session data beyond the owning
// session identity needed for idempotency scoping.
export const SessionTriggerRequestReceiptSchema = z.object({
  sessionId: NonEmptyTrimmedTextSchema.max(160),
  clientRequestId: NonEmptyTrimmedTextSchema.max(160),
  sessionTriggerId: NonEmptyTrimmedTextSchema.max(160),
  createdAt: DateTimeStringSchema,
}).strip();

// Compact source-event dedupe ledger. It is independent from the bounded run
// history so replaying an old source event cannot execute twice merely because
// the corresponding run fell out of the 500-run projection.
export const SessionTriggerSourceReceiptSchema = z.object({
  sessionTriggerId: NonEmptyTrimmedTextSchema.max(160),
  dedupeKey: NonEmptyTrimmedTextSchema.max(600),
  createdAt: DateTimeStringSchema,
}).strip();

export const TriggerV2IndexSchema = z.object({
  schemaVersion: z.literal(2).default(2),
  revision: z.number().int().min(0).default(0),
  templates: z.array(TriggerTemplateSchema).default([]),
  sessionTriggers: z.array(SessionTriggerSchema).default([]),
  runs: z.array(SessionTriggerRunSchema).default([]),
  sessionTriggerChanges: z.array(SessionTriggerChangeSchema).default([]),
  requestReceipts: z.array(SessionTriggerRequestReceiptSchema).default([]),
  sourceReceipts: z.array(SessionTriggerSourceReceiptSchema).default([]),
}).strip();

export const SessionTriggerSnapshotSchema = z.object({
  revision: z.number().int().min(0).default(0),
  sessionId: NonEmptyTrimmedTextSchema.max(160),
  triggers: z.array(SessionTriggerViewSchema).default([]),
}).strip();

export const SessionTriggerDeltaSchema = z.object({
  revision: z.number().int().min(0),
  sessionId: NonEmptyTrimmedTextSchema.max(160),
  sinceRevision: z.number().int().min(0),
  syncRequired: z.boolean().default(false),
  upserts: z.array(SessionTriggerViewSchema).default([]),
  removedSessionTriggerIds: z.array(NonEmptyTrimmedTextSchema.max(160)).default([]),
}).strip();

export const TriggerTemplateInputSchema = z.object({
  name: TriggerConfigSchema.shape.name,
  description: TriggerConfigSchema.shape.description,
  source: TriggerSourceV2Schema,
  action: TriggerActionSchema,
  policy: TriggerPolicyInputSchema.optional(),
}).strip();

export const SessionTriggerCreateInputSchema = z.object({
  name: TriggerConfigSchema.shape.name.describe("Human-readable rule name, at most 160 characters."),
  description: TriggerConfigSchema.shape.description.describe("Optional rule description, at most 1000 characters."),
  source: TriggerSourceV2Schema.describe("What event fires the rule. Provide exactly one source."),
  action: TriggerActionSchema,
  policy: TriggerPolicyInputSchema.optional().describe("Run gating and delivery policy. whenBusy applies to the target AI Session: skip on a busy target, merge one pending event on the trigger side for queue, or steer into the active turn when truly supported."),
  target: TriggerTargetSchema,
  sourceRef: TriggerSourceRefSchema.optional().describe("Only valid for ai-session sources. Omit to observe this Session, or select another Session in the same Story that this Session may read."),
  maxRuns: SessionTriggerSchema.shape.maxRuns.describe("Optional cap on accepted runs, 1-1000000. Busy, cooldown, and terminal skips do not consume it."),
  expiresAt: SessionTriggerSchema.shape.expiresAt.describe("Optional absolute ISO 8601 deadline. Expired rules stop firing and are omitted from list_session_triggers."),
  clientRequestId: SessionTriggerSchema.shape.clientRequestId,
}).strip();

export const SessionTriggerApplyTemplateInputSchema = z.object({
  target: TriggerTargetSchema,
  sourceRef: TriggerSourceRefSchema.optional(),
  maxRuns: SessionTriggerSchema.shape.maxRuns,
  expiresAt: SessionTriggerSchema.shape.expiresAt,
  clientRequestId: SessionTriggerSchema.shape.clientRequestId,
}).strip();

export const SessionTriggerUpdateInputSchema = z.object({
  name: TriggerConfigSchema.shape.name.optional(),
  description: TriggerConfigSchema.shape.description.nullable().optional(),
  source: TriggerSourceV2Schema.optional(),
  action: TriggerActionSchema.optional(),
  policy: TriggerPolicyInputSchema.optional(),
  state: SessionTriggerStateSchema.optional(),
  maxRuns: SessionTriggerSchema.shape.maxRuns,
  expiresAt: SessionTriggerSchema.shape.expiresAt,
  scheduleAnchorAt: SessionTriggerSchema.shape.scheduleAnchorAt,
  nextRunAt: SessionTriggerSchema.shape.nextRunAt,
}).strip();

export const SessionTriggerRunRequestSchema = z.object({
  promptOverride: NonEmptyTrimmedTextSchema.max(20_000).optional(),
  eventSummary: TrimmedTextSchema.max(1000).optional(),
  sourceEventId: NonEmptyTrimmedTextSchema.max(240).optional(),
  sourceCursor: NonEmptyTrimmedTextSchema.max(500).optional(),
  deferWhileBusy: z.boolean().optional().describe("Explicit opt-in for a queue-policy manual run to merge into the trigger's private pending event when the target AI Session is busy. Return a deferred acknowledgement instead of a synchronous run. Only send after confirming instance capability sessionBusyPolicy=true."),
}).strip();

export const SessionTriggerMutationResultSchema = z.object({
  trigger: SessionTriggerSchema,
  created: z.boolean().default(false),
}).strip();

export const SessionTriggerDeleteResultSchema = z.object({
  deleted: z.literal(true),
  sessionTriggerId: NonEmptyTrimmedTextSchema.max(160),
}).strip();

export const SessionTriggerUnbindResultSchema = z.object({
  deleted: z.literal(true),
  // Compatibility for v0.0.69: the legacy deployment DELETE returned only
  // `{ deleted: true }`; current Control Plates also report the removed IDs.
  sessionTriggerIds: z.array(NonEmptyTrimmedTextSchema.max(160)).default([]),
}).strip();

// The instance also returns the provider action payload. Consumers of this
// boundary only need the authoritative trigger/run projection and ignore the
// implementation-specific result field.
export const SessionTriggerRunResultSchema = z.object({
  trigger: SessionTriggerSchema,
  run: SessionTriggerRunSchema,
}).strip();

// Deferred admission is additive and only returned when the caller explicitly
// requests deferWhileBusy against a sessionBusyPolicy-capable instance. The
// pending event and its identifiers remain instance-private; this wire result
// exposes only the authoritative trigger projection and its merge timestamps.
export const SessionTriggerRunDeferredResultSchema = z.object({
  trigger: SessionTriggerSchema,
  deferred: z.object({
    since: DateTimeStringSchema,
    updatedAt: DateTimeStringSchema,
  }).strip(),
}).strip();

export const SessionTriggerRunAdmissionResultSchema = z.union([
  SessionTriggerRunResultSchema,
  SessionTriggerRunDeferredResultSchema,
]);

// Compatibility for v0.0.69: instance-level manual runs projected the legacy
// TriggerRun and did not include a SessionTrigger. New instances return the
// SessionTrigger result above; keeping the legacy branch here lets newer
// clients operate an older Control Plane without weakening the session route.
export const InstanceTriggerRunResultSchema = z.object({
  run: TriggerRunSchema,
}).strip();

export const ControlPlaneTriggerRunResultSchema = z.union([
  SessionTriggerRunResultSchema,
  InstanceTriggerRunResultSchema,
]);

export const TriggerTemplateMutationResultSchema = z.object({
  template: TriggerTemplateSchema,
  created: z.boolean().default(false),
}).strip();

export const SessionTriggerCandidateSchema = z.object({
  sessionId: NonEmptyTrimmedTextSchema.max(160),
  sessionTriggerId: NonEmptyTrimmedTextSchema.max(160),
  templateId: NonEmptyTrimmedTextSchema.max(160),
  templateName: NonEmptyTrimmedTextSchema.max(160).optional(),
  appliedHash: TriggerDefinitionHashSchema,
  definitionHash: TriggerDefinitionHashSchema,
  forked: z.boolean(),
  lifecycle: SessionTriggerLifecycleSchema,
  state: SessionTriggerStateSchema,
  maxRuns: SessionTriggerSchema.shape.maxRuns,
  runsAccepted: z.number().int().min(0),
  expiresAt: SessionTriggerSchema.shape.expiresAt,
}).strip();

export const SessionTriggerCandidateListSchema = z.object({
  revision: z.number().int().min(0),
  templateId: NonEmptyTrimmedTextSchema.max(160),
  candidates: z.array(SessionTriggerCandidateSchema).default([]),
}).strip();

export const SessionTriggerPropagationItemSchema = z.object({
  sessionId: NonEmptyTrimmedTextSchema.max(160),
  sessionTriggerId: NonEmptyTrimmedTextSchema.max(160),
}).strip();

export const SessionTriggerPropagationInputSchema = z.object({
  source: TriggerSourceV2Schema,
  action: TriggerActionSchema,
  policy: TriggerPolicyInputSchema.optional(),
  definitionHash: TriggerDefinitionHashSchema,
  templateName: NonEmptyTrimmedTextSchema.max(160).optional(),
  items: z.array(SessionTriggerPropagationItemSchema).min(1).max(500),
  includeForked: z.boolean().default(false),
}).strip();

export const SessionTriggerPropagationItemResultSchema = z.object({
  sessionId: NonEmptyTrimmedTextSchema.max(160),
  sessionTriggerId: NonEmptyTrimmedTextSchema.max(160),
  updated: z.boolean(),
  forked: z.boolean().default(false),
  error: z.object({
    code: NonEmptyTrimmedTextSchema.max(160),
    message: NonEmptyTrimmedTextSchema.max(4000),
  }).strip().optional(),
}).strip();

export const SessionTriggerPropagationResultSchema = z.object({
  templateId: NonEmptyTrimmedTextSchema.max(160),
  definitionHash: TriggerDefinitionHashSchema,
  revision: z.number().int().min(0),
  results: z.array(SessionTriggerPropagationItemResultSchema).default([]),
}).strip();

export const TriggerTemplateChangedEventSchema = z.object({
  instanceId: NonEmptyTrimmedTextSchema.max(160).optional(),
  templateId: NonEmptyTrimmedTextSchema.max(160),
  definitionHash: TriggerDefinitionHashSchema,
  revision: z.number().int().min(0),
  change: z.enum(["created", "updated", "deleted"]),
}).strip();

export const TriggerSessionChangedEventSchema = z.object({
  instanceId: NonEmptyTrimmedTextSchema.max(160),
  sessionId: NonEmptyTrimmedTextSchema.max(160),
  sessionTriggerId: NonEmptyTrimmedTextSchema.max(160),
  templateId: NonEmptyTrimmedTextSchema.max(160).optional(),
  sourceRef: TriggerSourceRefSchema.optional(),
  revision: z.number().int().min(0),
  change: z.enum(["created", "updated", "removed"]),
  state: SessionTriggerStateSchema.optional(),
  lifecycle: SessionTriggerLifecycleSchema.optional(),
  // Compatibility for v0.0.69: older producers did not report aggregate
  // presence. Current producers compute this from all triggers targeting the
  // session so one removal cannot hide another active trigger's marker.
  sessionActive: z.boolean().optional(),
  maxRuns: z.number().int().min(1).max(1_000_000).optional(),
  runsAccepted: z.number().int().min(0).optional(),
  expiresAt: DateTimeStringSchema.optional(),
}).strip();

export const TriggerRunChangedEventSchema = z.object({
  instanceId: NonEmptyTrimmedTextSchema.max(160),
  sessionId: NonEmptyTrimmedTextSchema.max(160),
  sessionTriggerId: NonEmptyTrimmedTextSchema.max(160),
  runId: NonEmptyTrimmedTextSchema.max(160),
  revision: z.number().int().min(0),
  status: z.enum(["reserved", "running", "completed", "failed", "skipped", "unknown"]),
  deliveryState: TriggerDeliveryStateSchema.optional(),
}).strip();

export const TriggerScriptRuntimeChangedEventSchema = z.object({
  instanceId: NonEmptyTrimmedTextSchema.max(160),
  sessionId: NonEmptyTrimmedTextSchema.max(160),
  sessionTriggerId: NonEmptyTrimmedTextSchema.max(160),
  scriptRuntime: ScriptTriggerRuntimeSchema,
}).strip();

export const TriggerIndexSchema = z.object({
  schemaVersion: z.literal(1).default(1),
  // Additive recovery cursor for clients that consume the legacy projection.
  // v1-only readers ignore it; current clients use it to reject stale snapshots.
  revision: z.number().int().min(0).default(0),
  configs: z.array(TriggerConfigSchema).default([]),
  deployments: z.array(TriggerDeploymentSchema).default([]),
  runtime: z.array(TriggerRuntimeStateSchema).default([]),
  recentRuns: z.array(TriggerRunSchema).default([]),
  // Presence-only projection for list markers. It includes temporary
  // SessionTriggers that intentionally do not enter the v1 config/deployment
  // projection, so clients can mark a session without loading its full trigger
  // snapshot. This is derived from the authoritative SessionTrigger store.
  activeSessionTriggerSessionIds: z.array(NonEmptyTrimmedTextSchema.max(160)).default([]),
});

export const TriggerMutationResultSchema = z.object({
  config: TriggerConfigSchema,
  deployment: TriggerDeploymentSchema,
  runtime: TriggerRuntimeStateSchema.optional(),
});

export const ControlPlaneAiSessionTriggerBoundEventSchema = z.object({
  instanceId: NonEmptyTrimmedTextSchema.max(160),
  sessionId: NonEmptyTrimmedTextSchema.max(160),
  // Compatibility for v0.0.23: deployment events did not carry the
  // authoritative mutation result. Current consumers recover via GET.
  mutation: TriggerMutationResultSchema.optional(),
}).strip();

export const ControlPlaneAiSessionTriggerUnboundEventSchema = z.object({
  instanceId: NonEmptyTrimmedTextSchema.max(160),
  sessionId: NonEmptyTrimmedTextSchema.max(160),
  configHash: TriggerConfigSchema.shape.configHash,
}).strip();

export const ControlPlaneTriggerDeploymentEntrySchema = z.object({
  instanceId: NonEmptyTrimmedTextSchema.max(160),
  instanceName: NonEmptyTrimmedTextSchema.max(160),
  deployment: TriggerDeploymentSchema,
  runtime: TriggerRuntimeStateSchema.optional(),
}).strip();

export const ControlPlaneTriggerRunSchema = TriggerRunSchema.extend({
  instanceName: NonEmptyTrimmedTextSchema.max(160).optional(),
}).strip();

export const ControlPlaneTriggerSchema = z.object({
  templateId: NonEmptyTrimmedTextSchema.max(160).optional(),
  configHash: TrimmedTextSchema.min(8).max(80),
  config: TriggerConfigSchema,
  deploymentCount: z.number().int().min(0),
  enabledCount: z.number().int().min(0),
  runningCount: z.number().int().min(0),
  errorCount: z.number().int().min(0),
  ownedByControlPlane: z.boolean(),
  controlPlaneDeploymentCount: z.number().int().min(0),
  deployments: z.array(ControlPlaneTriggerDeploymentEntrySchema),
  recentRuns: z.array(ControlPlaneTriggerRunSchema),
}).strip();

export const ControlPlaneTriggersSchema = z.object({
  updatedAt: DateTimeStringSchema,
  triggers: z.array(ControlPlaneTriggerSchema),
}).strip();

export const ControlPlaneTriggerTemplateSchema = TriggerTemplateSchema.extend({
  ownedByControlPlane: z.boolean().default(true),
}).strip();

export const ControlPlaneTriggerTemplatesSchema = z.object({
  updatedAt: DateTimeStringSchema,
  templates: z.array(ControlPlaneTriggerTemplateSchema).default([]),
}).strip();

export const ControlPlaneTriggerTemplateInputSchema = z.object({
  name: TriggerConfigSchema.shape.name,
  description: TriggerConfigSchema.shape.description,
  source: TriggerSourceV2Schema,
  action: TriggerActionSchema,
  policy: TriggerPolicyInputSchema.optional(),
});

export const ControlPlaneTriggerTemplateCandidateSchema = z.object({
  instanceId: NonEmptyTrimmedTextSchema.max(160),
  instanceName: NonEmptyTrimmedTextSchema.max(160).optional(),
  candidate: SessionTriggerCandidateSchema,
}).strip();

export const ControlPlaneTriggerTemplateCandidatesSchema = z.object({
  templateId: NonEmptyTrimmedTextSchema.max(160),
  candidates: z.array(ControlPlaneTriggerTemplateCandidateSchema).default([]),
  partialFailures: z.array(z.object({
    instanceId: NonEmptyTrimmedTextSchema.max(160),
    code: NonEmptyTrimmedTextSchema.max(160),
    message: NonEmptyTrimmedTextSchema.max(4000),
  }).strip()).default([]),
}).strip();

export const ControlPlaneTriggerTemplatePropagationItemSchema = z.object({
  instanceId: NonEmptyTrimmedTextSchema.max(160),
  sessionId: NonEmptyTrimmedTextSchema.max(160),
  sessionTriggerId: NonEmptyTrimmedTextSchema.max(160),
}).strip();

export const ControlPlaneTriggerTemplatePropagationInputSchema = z.object({
  definitionHash: TriggerDefinitionHashSchema,
  items: z.array(ControlPlaneTriggerTemplatePropagationItemSchema).min(1).max(500),
  includeForked: z.boolean().default(false),
}).strip();

export const ControlPlaneTriggerTemplatePropagationResultSchema = z.object({
  templateId: NonEmptyTrimmedTextSchema.max(160),
  definitionHash: TriggerDefinitionHashSchema,
  results: z.array(z.object({
    instanceId: NonEmptyTrimmedTextSchema.max(160),
    sessionId: NonEmptyTrimmedTextSchema.max(160),
    sessionTriggerId: NonEmptyTrimmedTextSchema.max(160),
    updated: z.boolean(),
    forked: z.boolean().default(false),
    error: z.object({
      code: NonEmptyTrimmedTextSchema.max(160),
      message: NonEmptyTrimmedTextSchema.max(4000),
    }).strip().optional(),
  }).strip()).default([]),
  partialFailures: z.array(z.object({
    scope: z.enum(["node", "instance"]),
    nodeId: NonEmptyTrimmedTextSchema.max(160).optional(),
    instanceId: NonEmptyTrimmedTextSchema.max(160).optional(),
    code: NonEmptyTrimmedTextSchema.max(160),
    message: NonEmptyTrimmedTextSchema.max(4000),
  }).strip()).default([]),
}).strip();

// Additive mutation diagnostics. Compatibility for v0.0.21: older control
// planes omit this field, so clients normalize it to an empty list.
export const ControlPlaneTriggerMutationFailureSchema = z.object({
  scope: z.enum(["node", "instance"]),
  nodeId: NonEmptyTrimmedTextSchema.max(160).optional(),
  instanceId: NonEmptyTrimmedTextSchema.max(160).optional(),
  code: NonEmptyTrimmedTextSchema.max(160),
  message: NonEmptyTrimmedTextSchema.max(4000),
}).strip();

export const ControlPlaneTriggerTemplateUpdateResultSchema = z.object({
  previousDefinitionHash: TriggerDefinitionHashSchema.optional(),
  template: ControlPlaneTriggerTemplateSchema,
  candidates: z.array(ControlPlaneTriggerTemplateCandidateSchema).default([]),
  candidatePartialFailures: z.array(ControlPlaneTriggerMutationFailureSchema).default([]),
}).strip();

export type TriggerSource = z.infer<typeof TriggerSourceSchema>;
export type TriggerAction = z.infer<typeof TriggerActionSchema>;
export type TriggerPolicy = z.infer<typeof TriggerPolicySchema>;
export type TriggerConfig = z.infer<typeof TriggerConfigSchema>;
export type TriggerTarget = z.infer<typeof TriggerTargetSchema>;
export type TriggerDeployment = z.infer<typeof TriggerDeploymentSchema>;
export type TriggerRuntimeState = z.infer<typeof TriggerRuntimeStateSchema>;
export type TriggerRun = z.infer<typeof TriggerRunSchema>;
export type TriggerIndex = z.infer<typeof TriggerIndexSchema>;
export type TriggerMutationResult = z.infer<typeof TriggerMutationResultSchema>;
export type ControlPlaneTrigger = z.infer<typeof ControlPlaneTriggerSchema>;
export type ControlPlaneTriggers = z.infer<typeof ControlPlaneTriggersSchema>;
export type ControlPlaneTriggerTemplate = z.infer<typeof ControlPlaneTriggerTemplateSchema>;
export type ControlPlaneTriggerTemplates = z.infer<typeof ControlPlaneTriggerTemplatesSchema>;
export type ControlPlaneTriggerTemplateInput = z.infer<typeof ControlPlaneTriggerTemplateInputSchema>;
export type ControlPlaneTriggerMutationFailure = z.infer<typeof ControlPlaneTriggerMutationFailureSchema>;
export type ControlPlaneTriggerTemplateUpdateResult = z.infer<typeof ControlPlaneTriggerTemplateUpdateResultSchema>;
export type ScriptTriggerSource = z.infer<typeof ScriptTriggerSourceSchema>;
export type TriggerSourceV2 = z.infer<typeof TriggerSourceV2Schema>;
export type TriggerTemplate = z.infer<typeof TriggerTemplateSchema>;
export type TriggerTemplateRef = z.infer<typeof TriggerTemplateRefSchema>;
export type TriggerCapabilities = z.infer<typeof TriggerCapabilitiesSchema>;
export type TriggerSourceRef = z.infer<typeof TriggerSourceRefSchema>;
export type SessionTriggerSourceBinding = z.infer<typeof SessionTriggerSourceBindingSchema>;
export type SessionTriggerSourceBindingList = z.infer<typeof SessionTriggerSourceBindingListSchema>;
export type TriggerSourceEvent = z.infer<typeof TriggerSourceEventSchema>;
export type SessionTriggerLifecycle = z.infer<typeof SessionTriggerLifecycleSchema>;
export type SessionTriggerState = z.infer<typeof SessionTriggerStateSchema>;
export type TriggerDeliveryState = z.infer<typeof TriggerDeliveryStateSchema>;
export type SessionTriggerMember = z.infer<typeof SessionTriggerMemberSchema>;
export type SessionTriggerMemberDirectorySnapshot = z.infer<typeof SessionTriggerMemberDirectorySnapshotSchema>;
export type SessionTriggerMemberDirectoryDelta = z.infer<typeof SessionTriggerMemberDirectoryDeltaSchema>;
export type TriggerTemplateMember = z.infer<typeof TriggerTemplateMemberSchema>;
export type TriggerTemplateCatalogEntry = z.infer<typeof TriggerTemplateCatalogEntrySchema>;
export type TriggerTemplateCatalogSnapshot = z.infer<typeof TriggerTemplateCatalogSnapshotSchema>;
export type TriggerTemplateCatalogDelta = z.infer<typeof TriggerTemplateCatalogDeltaSchema>;
export type SessionTriggerPresence = z.infer<typeof SessionTriggerPresenceSchema>;
export type TriggerPresenceSnapshot = z.infer<typeof TriggerPresenceSnapshotSchema>;
export type TriggerPresenceDelta = z.infer<typeof TriggerPresenceDeltaSchema>;
export type TriggerChangedEvent = z.infer<typeof TriggerChangedEventSchema>;
export type SessionTrigger = z.infer<typeof SessionTriggerSchema>;
export type ScriptTriggerRuntimeStatus = z.infer<typeof ScriptTriggerRuntimeStatusSchema>;
export type ScriptTriggerRuntime = z.infer<typeof ScriptTriggerRuntimeSchema>;
export type SessionTriggerView = z.infer<typeof SessionTriggerViewSchema>;
export type SessionTriggerRun = z.infer<typeof SessionTriggerRunSchema>;
export type SessionTriggerRequestReceipt = z.infer<typeof SessionTriggerRequestReceiptSchema>;
export type SessionTriggerSourceReceipt = z.infer<typeof SessionTriggerSourceReceiptSchema>;
export type TriggerTemplateSnapshot = z.infer<typeof TriggerTemplateSnapshotSchema>;
export type TriggerV2Index = z.infer<typeof TriggerV2IndexSchema>;
export type SessionTriggerSnapshot = z.infer<typeof SessionTriggerSnapshotSchema>;
export type SessionTriggerChange = z.infer<typeof SessionTriggerChangeSchema>;
export type SessionTriggerDelta = z.infer<typeof SessionTriggerDeltaSchema>;
export type TriggerTemplateChangedEvent = z.infer<typeof TriggerTemplateChangedEventSchema>;
export type TriggerSessionChangedEvent = z.infer<typeof TriggerSessionChangedEventSchema>;
export type TriggerRunChangedEvent = z.infer<typeof TriggerRunChangedEventSchema>;
export type TriggerScriptRuntimeChangedEvent = z.infer<typeof TriggerScriptRuntimeChangedEventSchema>;
export type TriggerTemplateInput = z.infer<typeof TriggerTemplateInputSchema>;
export type SessionTriggerCreateInput = z.infer<typeof SessionTriggerCreateInputSchema>;
export type SessionTriggerApplyTemplateInput = z.infer<typeof SessionTriggerApplyTemplateInputSchema>;
export type SessionTriggerUpdateInput = z.infer<typeof SessionTriggerUpdateInputSchema>;
export type SessionTriggerRunRequest = z.infer<typeof SessionTriggerRunRequestSchema>;
export type SessionTriggerMutationResult = z.infer<typeof SessionTriggerMutationResultSchema>;
export type SessionTriggerDeleteResult = z.infer<typeof SessionTriggerDeleteResultSchema>;
export type SessionTriggerUnbindResult = z.infer<typeof SessionTriggerUnbindResultSchema>;
export type SessionTriggerRunResult = z.infer<typeof SessionTriggerRunResultSchema>;
export type SessionTriggerRunDeferredResult = z.infer<typeof SessionTriggerRunDeferredResultSchema>;
export type SessionTriggerRunAdmissionResult = z.infer<typeof SessionTriggerRunAdmissionResultSchema>;
export type InstanceTriggerRunResult = z.infer<typeof InstanceTriggerRunResultSchema>;
export type ControlPlaneTriggerRunResult = z.infer<typeof ControlPlaneTriggerRunResultSchema>;
export type TriggerTemplateMutationResult = z.infer<typeof TriggerTemplateMutationResultSchema>;
export type SessionTriggerCandidate = z.infer<typeof SessionTriggerCandidateSchema>;
export type SessionTriggerCandidateList = z.infer<typeof SessionTriggerCandidateListSchema>;
export type SessionTriggerPropagationInput = z.infer<typeof SessionTriggerPropagationInputSchema>;
export type SessionTriggerPropagationResult = z.infer<typeof SessionTriggerPropagationResultSchema>;
export type ControlPlaneTriggerTemplateCandidate = z.infer<typeof ControlPlaneTriggerTemplateCandidateSchema>;
export type ControlPlaneTriggerTemplateCandidates = z.infer<typeof ControlPlaneTriggerTemplateCandidatesSchema>;
export type ControlPlaneTriggerTemplatePropagationInput = z.infer<typeof ControlPlaneTriggerTemplatePropagationInputSchema>;
export type ControlPlaneTriggerTemplatePropagationResult = z.infer<typeof ControlPlaneTriggerTemplatePropagationResultSchema>;

type HashInput = Pick<TriggerConfig, "action" | "policy"> & { source: TriggerSourceV2 };

export function triggerDefinitionHash(input: HashInput) {
  const canonical = canonicalize({
    source: input.source,
    action: input.action,
    policy: TriggerPolicySchema.parse(input.policy || {}),
  });
  return `trg_${sha256Hex(JSON.stringify(canonical)).slice(0, 24)}`;
}

// v1 adapter only. v2 wire models use definitionHash.
export const triggerConfigHash = triggerDefinitionHash;

const SHA256_CONSTANTS = [
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
] as const;

function sha256Hex(value: string) {
  const input = new TextEncoder().encode(value);
  const paddedLength = Math.ceil((input.length + 9) / 64) * 64;
  const padded = new Uint8Array(paddedLength);
  padded.set(input);
  padded[input.length] = 0x80;
  const view = new DataView(padded.buffer);
  const bitLength = input.length * 8;
  view.setUint32(paddedLength - 8, Math.floor(bitLength / 0x1_0000_0000));
  view.setUint32(paddedLength - 4, bitLength >>> 0);
  const hash = new Uint32Array([0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19]);
  const words = new Uint32Array(64);
  for (let offset = 0; offset < paddedLength; offset += 64) {
    for (let index = 0; index < 16; index += 1) words[index] = view.getUint32(offset + index * 4);
    for (let index = 16; index < 64; index += 1) {
      const previous15 = words[index - 15];
      const previous2 = words[index - 2];
      const sigma0 = rotateRight(previous15, 7) ^ rotateRight(previous15, 18) ^ (previous15 >>> 3);
      const sigma1 = rotateRight(previous2, 17) ^ rotateRight(previous2, 19) ^ (previous2 >>> 10);
      words[index] = (words[index - 16] + sigma0 + words[index - 7] + sigma1) >>> 0;
    }
    let [a, b, c, d, e, f, g, h] = hash;
    for (let index = 0; index < 64; index += 1) {
      const sum1 = rotateRight(e, 6) ^ rotateRight(e, 11) ^ rotateRight(e, 25);
      const choice = (e & f) ^ (~e & g);
      const temporary1 = (h + sum1 + choice + SHA256_CONSTANTS[index] + words[index]) >>> 0;
      const sum0 = rotateRight(a, 2) ^ rotateRight(a, 13) ^ rotateRight(a, 22);
      const majority = (a & b) ^ (a & c) ^ (b & c);
      const temporary2 = (sum0 + majority) >>> 0;
      h = g; g = f; f = e; e = (d + temporary1) >>> 0; d = c; c = b; b = a; a = (temporary1 + temporary2) >>> 0;
    }
    hash[0] = (hash[0] + a) >>> 0; hash[1] = (hash[1] + b) >>> 0; hash[2] = (hash[2] + c) >>> 0; hash[3] = (hash[3] + d) >>> 0;
    hash[4] = (hash[4] + e) >>> 0; hash[5] = (hash[5] + f) >>> 0; hash[6] = (hash[6] + g) >>> 0; hash[7] = (hash[7] + h) >>> 0;
  }
  return [...hash].map((word) => word.toString(16).padStart(8, "0")).join("");
}

function rotateRight(value: number, amount: number) {
  return (value >>> amount) | (value << (32 - amount));
}

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(canonicalize);
  }
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .filter(([, entry]) => entry !== undefined)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([key, entry]) => [key, canonicalize(entry)]),
    );
  }
  return value;
}

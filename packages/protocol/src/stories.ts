import { z } from "zod";
import {
  AiAgentKindSchema,
  AiSessionCreateWorkspaceSelectionSchema,
  AiSessionGitSelectionSchema,
  AiSessionEntityModelSelectionSchema,
  AiSessionPermissionModeSchema,
  AiSessionReasoningEffortSchema,
  AiSessionSendModeSchema,
} from "./ai-sessions.ts";
import { StoryIdSchema } from "./story-id.ts";
import { ClientRequestIdSchema } from "./client-request-id.ts";

export { StoryIdSchema } from "./story-id.ts";

export const STORY_PROTOCOL_VERSION = "2026-09-28";
export const STORY_DEFAULT_MAX_FILE_BYTES = 32 * 1024 * 1024;
export const STORY_DEFAULT_MAX_BATCH_PATHS = 20;
export const STORY_TEXT_PREVIEW_MAX_BYTES = 1024 * 1024;
export const STORY_MIN_IDLE_AI_SESSIONS = 1;
export const STORY_DEFAULT_MAX_IDLE_AI_SESSIONS = 5;
export const STORY_MAX_IDLE_AI_SESSIONS = 50;
export const STORY_DEFAULT_MAX_VISIBLE_DOCUMENTS = 5;
export const STORY_MAX_DOCUMENTS = 500;
export const StoryMaxVisibleDocumentsSchema = z.number().int().min(1).max(STORY_MAX_DOCUMENTS);

export const StorySessionRetentionSettingsSchema = z.object({
  maxIdleAiSessions: z.number().int().min(STORY_MIN_IDLE_AI_SESSIONS).max(STORY_MAX_IDLE_AI_SESSIONS).default(STORY_DEFAULT_MAX_IDLE_AI_SESSIONS),
});

export const StoryPathSchema = z.string().trim().min(1).max(1024).refine((value) => {
  if (value.startsWith("/") || value.includes("\\")) return false;
  const segments = value.split("/");
  return segments.every((segment) => segment.length > 0 && segment !== "." && segment !== "..");
}, "Story paths must be normalized relative POSIX paths.");

export const StoryRevisionSchema = z.string().regex(/^[a-f0-9]{64}$/);

export const StoryDocumentSchema = z.object({
  title: z.string().trim().min(1).max(240),
  storyPath: StoryPathSchema,
  revision: StoryRevisionSchema,
});

export const StorySessionPresetSchema = z.object({
  agent: AiAgentKindSchema.optional(),
  mode: AiSessionSendModeSchema.optional(),
  permissionMode: AiSessionPermissionModeSchema.optional(),
  modelSelection: AiSessionEntityModelSelectionSchema.optional(),
  reasoningEffort: AiSessionReasoningEffortSchema.optional(),
  cwdFolderId: z.string().trim().min(1).max(120).optional(),
  gitSelection: AiSessionGitSelectionSchema.optional(),
  workspaceSelection: AiSessionCreateWorkspaceSelectionSchema.optional(),
}).refine((value) => !(value.gitSelection && value.workspaceSelection), {
  message: "gitSelection and workspaceSelection are mutually exclusive.",
  path: ["workspaceSelection"],
});

export const StoryActionSchema = z.object({
  id: z.string().trim().min(1).max(120),
  title: z.string().trim().min(1).max(120),
  promptTemplate: z.string().trim().min(1).max(32_000),
  targetInstanceId: z.string().trim().min(1).max(120).optional(),
  sessionPreset: StorySessionPresetSchema.optional(),
});

// Story Actions owned by the Node-local assistant derive their target from the
// assistant binding. Ordinary Story command handling still requires an explicit
// target before persisting an Action.
export const StoryActionInputSchema = StoryActionSchema.omit({ id: true });

export const StoryActionUpdateInputSchema = StoryActionInputSchema.extend({
  id: StoryActionSchema.shape.id.optional(),
});

export const StoryActionRunResultSchema = z.object({
  targetInstanceId: z.string().trim().min(1).max(120),
  aiSessionId: z.string().trim().min(1).max(120),
});

const storyAutomationClock = {
  timeOfDay: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).describe("Local HH:mm, 00:00-23:59."),
  timezone: z.string().trim().min(1).max(120).describe("IANA timezone, e.g. Asia/Shanghai."),
};

export const StoryAutomationScheduleSchema = z.discriminatedUnion("scheduleKind", [
  z.object({
    scheduleKind: z.literal("interval"),
    intervalMs: z.number().int().min(60_000).describe("At least 60000 ms between scheduled runs."),
  }),
  z.object({
    scheduleKind: z.literal("daily"),
    ...storyAutomationClock,
  }),
  z.object({
    scheduleKind: z.literal("weekly"),
    weekdays: z.array(z.number().int().min(0).max(6)).min(1).max(7).refine((value) => new Set(value).size === value.length, "Weekdays must be unique.").describe("Unique days: 0=Sunday through 6=Saturday."),
    ...storyAutomationClock,
  }),
  z.object({
    scheduleKind: z.literal("monthly"),
    dayOfMonth: z.number().int().min(-3).max(31).refine((value) => value !== 0, "Day of month must not be zero.").describe("1-31, or count back from month end: -1 last, -2 second last, -3 third last."),
    ...storyAutomationClock,
  }),
]);

export const StoryAutomationPolicySchema = z.object({
  sessionMode: z.enum(["reuse", "new"]).optional().describe("Reuse this Automation's Session, creating one if needed (default), or start a new Session for every run. Reuse runs serially."),
  cooldownMs: z.number().int().min(0).max(86_400_000).optional().describe("Skip submissions within this many ms of the last start, even in queue mode."),
  maxConcurrentRuns: z.number().int().min(1).max(20).default(1).describe("Concurrent runs of this Automation: 1-20, default 1."),
  whenBusy: z.enum(["skip", "queue"]).default("skip").describe("At the concurrency limit, skip (default) or queue until a slot opens. A full queue skips new runs."),
});

export function storyAutomationPolicy(policy: StoryAutomationPolicy, fallback: NonNullable<StoryAutomationPolicy["sessionMode"]> = "reuse") {
  const sessionMode = policy.sessionMode ?? fallback;
  return { ...policy, sessionMode, maxConcurrentRuns: sessionMode === "reuse" ? 1 : policy.maxConcurrentRuns };
}

export const StoryAutomationSchema = z.object({
  id: z.string().trim().min(1).max(120),
  storyId: StoryIdSchema,
  actionId: StoryActionSchema.shape.id,
  schedule: StoryAutomationScheduleSchema,
  enabled: z.boolean().default(true),
  policy: StoryAutomationPolicySchema.default({ maxConcurrentRuns: 1, whenBusy: "skip" }),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});
export const StoryAutomationInputSchema = StoryAutomationSchema.omit({ id: true, createdAt: true, updatedAt: true });
export const StoryAutomationWithActionInputSchema = z.object({
  action: StoryActionSchema,
  automation: StoryAutomationInputSchema.omit({ storyId: true, actionId: true }),
});
export const StoryAutomationUpdateInputSchema = z.object({
  actionId: StoryAutomationSchema.shape.actionId.optional(),
  schedule: StoryAutomationScheduleSchema.optional(),
  enabled: z.boolean().optional(),
  policy: StoryAutomationPolicySchema.optional(),
})
  .refine((value) => Object.keys(value).length > 0, "At least one Automation field is required.");

export const StoryAutomationErrorSchema = z.object({
  code: z.string().trim().min(1).max(120),
  message: z.string().trim().min(1).max(2000),
});

export const StoryAutomationRunStatusSchema = z.enum(["queued", "dispatching", "running", "completed", "failed", "skipped"]);
export const StoryAutomationRunSchema = z.object({
  id: z.string().trim().min(1).max(160),
  automationId: StoryAutomationSchema.shape.id,
  eventType: z.enum(["manual", "schedule"]),
  status: StoryAutomationRunStatusSchema,
  scheduledFor: z.string().datetime(),
  targetInstanceId: z.string().trim().min(1).max(120),
  aiSessionId: z.string().trim().min(1).max(120).optional(),
  error: StoryAutomationErrorSchema.optional(),
  queuedAt: z.string().datetime(),
  startedAt: z.string().datetime().optional(),
  completedAt: z.string().datetime().optional(),
});

export const StoryAutomationEffectiveStatusSchema = z.enum(["disabled", "blocked", "scheduled", "running", "error"]);
export const StoryAutomationStatusSchema = z.object({
  automation: StoryAutomationSchema,
  effectiveStatus: StoryAutomationEffectiveStatusSchema,
  blockedReason: StoryAutomationErrorSchema.optional(),
  nextRunAt: z.string().datetime().optional(),
  currentRuns: z.array(StoryAutomationRunSchema).max(20).default([]),
  lastRun: StoryAutomationRunSchema.optional(),
});

export const StoryAutomationListSchema = z.object({
  automations: z.array(StoryAutomationStatusSchema).default([]),
});

export const StoryAutomationRunsSchema = z.object({
  runs: z.array(StoryAutomationRunSchema).max(120).default([]),
});

export const StoryAutomationManualRunInputSchema = z.object({
  clientRequestId: ClientRequestIdSchema,
});

export const StoryAutomationChangedEventType = "story.automation.changed";
export const StoryAutomationChangedEventSchema = z.object({
  storyId: StoryIdSchema,
  automationId: StoryAutomationSchema.shape.id,
  change: z.enum(["created", "updated", "deleted", "status", "run"]),
  status: StoryAutomationStatusSchema.optional(),
  run: StoryAutomationRunSchema.optional(),
});

export const STORY_DECISION_MAX_OPTIONS = 20;
export const STORY_DECISION_QUESTION_MAX_CHARS = 32_000;
export const STORY_DECISION_RESPONSE_MAX_CHARS = 20_000;

export const StoryDecisionStatusSchema = z.enum(["pending", "decided", "cancelled", "expired"]);
export type StoryDecisionStatus = z.infer<typeof StoryDecisionStatusSchema>;

export const StoryDecisionOptionSchema = z.object({
  id: z.string().trim().min(1).max(120),
  label: z.string().trim().min(1).max(240),
  description: z.string().trim().max(2000).optional(),
});

export const StoryDecisionExpiredReasonSchema = z.object({
  code: z.string().trim().min(1).max(120),
  message: z.string().trim().min(1).max(2000),
});

// 权威模型只保存标识与业务内容，不物化会话状态、标题等可推导的投影数据。
export const StoryDecisionSchema = z.object({
  id: z.string().trim().min(1).max(160),
  storyId: StoryIdSchema,
  sessionId: z.string().trim().min(1).max(120),
  turnId: z.string().trim().min(1).max(240).optional(),
  question: z.string().trim().min(1).max(STORY_DECISION_QUESTION_MAX_CHARS),
  options: z.array(StoryDecisionOptionSchema).max(STORY_DECISION_MAX_OPTIONS).default([]),
  allowFreeText: z.boolean().default(true),
  context: z.string().trim().max(8000).optional(),
  status: StoryDecisionStatusSchema,
  revision: z.number().int().min(1),
  response: z.string().trim().max(STORY_DECISION_RESPONSE_MAX_CHARS).optional(),
  selectedOptionId: z.string().trim().min(1).max(120).optional(),
  decidedTurnId: z.string().trim().min(1).max(240).optional(),
  expiredReason: StoryDecisionExpiredReasonSchema.optional(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
  decidedAt: z.string().datetime().optional(),
});

// 登记入参：由调用上下文推导 storyId/sessionId/turnId，因此这里不接受这些字段。
export const StoryDecisionCreateInputSchema = z.object({
  question: z.string().trim().min(1).max(STORY_DECISION_QUESTION_MAX_CHARS),
  options: z.array(StoryDecisionOptionSchema).max(STORY_DECISION_MAX_OPTIONS).optional().describe("Up to 20 choices with unique ids and human-readable labels."),
  allowFreeText: z.boolean().optional().describe("Default true. If false, provide at least one option."),
  context: z.string().trim().max(8000).optional().describe("Background and tradeoffs needed to decide."),
}).superRefine((value, context) => {
  const options = value.options || [];
  if (new Set(options.map((option) => option.id)).size !== options.length) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["options"], message: "Decision option ids must be unique." });
  }
  if (value.allowFreeText === false && options.length === 0) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["allowFreeText"], message: "A decision without free text requires at least one option." });
  }
});

export const StoryDecisionDecideInputSchema = z.object({
  optionId: z.string().trim().min(1).max(120).optional(),
  response: z.string().trim().min(1).max(STORY_DECISION_RESPONSE_MAX_CHARS).optional(),
  expectedRevision: z.number().int().min(1),
  // 旧实例不支持发送幂等键时，处于 `resuming` 的决策必须由调用方显式确认后才能重发。
  retry: z.boolean().optional(),
}).refine((value) => Boolean(value.optionId) || Boolean(value.response), {
  message: "A decision requires a selected option or a free-text response.",
  path: ["response"],
});

export const StoryDecisionCancelInputSchema = z.object({
  expectedRevision: z.number().int().min(1),
});

export const StoryDecisionListSchema = z.object({
  decisions: z.array(StoryDecisionSchema).default([]),
});

const StoryDecisionConsumerSchema = StoryDecisionSchema.strip();
export const StoryDecisionListConsumerSchema = z.object({
  decisions: z.array(z.unknown()).default([]),
}).strip();

export function sanitizeStoryDecision(input: unknown) {
  return StoryDecisionSchema.parse(StoryDecisionConsumerSchema.parse(input));
}

export function sanitizeStoryDecisionList(input: unknown) {
  const parsed = StoryDecisionListConsumerSchema.parse(input);
  return StoryDecisionListSchema.parse({
    decisions: parsed.decisions
      .map((decision) => StoryDecisionConsumerSchema.safeParse(decision))
      .filter((result) => result.success)
      .map((result) => StoryDecisionSchema.parse(result.data)),
  });
}

export const StoryDecisionChangedEventType = "story.decision.changed";
export const StoryDecisionChangedEventSchema = z.object({
  storyId: StoryIdSchema,
  decisionId: StoryDecisionSchema.shape.id,
  revision: z.number().int().min(1),
  change: z.enum(["created", "decided", "cancelled", "expired"]),
  decision: StoryDecisionSchema.optional(),
});

export const StorySchema = z.object({
  id: StoryIdSchema,
  ownerNodeId: z.string().trim().min(1).max(120),
  title: z.string().trim().min(1).max(240),
  description: z.string().trim().max(4000).optional(),
  documents: z.array(StoryDocumentSchema).max(STORY_MAX_DOCUMENTS).default([]),
  maxVisibleDocuments: StoryMaxVisibleDocumentsSchema.optional(),
  actions: z.array(StoryActionSchema).max(50).default([]),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
  archivedAt: z.string().datetime().optional(),
});

export const StoryListSchema = z.object({
  stories: z.array(StorySchema).default([]),
});

export const StoryCreateInputSchema = z.object({
  title: StorySchema.shape.title,
  description: StorySchema.shape.description,
  actions: z.array(StoryActionInputSchema).max(50).optional(),
  maxVisibleDocuments: StorySchema.shape.maxVisibleDocuments,
  maxIdleAiSessions: StorySessionRetentionSettingsSchema.shape.maxIdleAiSessions.optional(),
});

export const StoryUpdateInputSchema = z.object({
  title: StorySchema.shape.title.optional(),
  description: StorySchema.shape.description.nullable().optional(),
  actions: z.array(StoryActionUpdateInputSchema).max(50).optional(),
  maxVisibleDocuments: StorySchema.shape.maxVisibleDocuments,
  maxIdleAiSessions: StorySessionRetentionSettingsSchema.shape.maxIdleAiSessions.optional(),
}).refine((value) => Object.keys(value).length > 0, "At least one Story field is required.");

export const StoryDocumentUpdateInputSchema = z.object({
  title: StoryDocumentSchema.shape.title.optional(),
  storyPath: StoryPathSchema.optional(),
}).refine((value) => Object.keys(value).length > 0, "At least one document field is required.");

export const StoryDocumentOrderInputSchema = z.object({
  storyPaths: z.array(StoryPathSchema).max(STORY_MAX_DOCUMENTS),
});

export const StoryManagementContentSetInputSchema = z.object({
  storyPath: StoryPathSchema,
  title: StoryDocumentSchema.shape.title.optional(),
  expectedRevision: StoryRevisionSchema.optional(),
});

export const StoryContentListSchema = z.object({
  documents: z.array(StoryDocumentSchema).max(STORY_MAX_DOCUMENTS),
});

const StoryContentPageIntegerSchema = z.union([
  z.number(),
  z.string().regex(/^\d+$/).transform(Number),
]);

export const StoryContentPageInputSchema = z.object({
  page: StoryContentPageIntegerSchema.pipe(z.number().int().min(1).max(500)).default(1),
  pageSize: StoryContentPageIntegerSchema.pipe(z.number().int().min(1).max(100)).default(20),
});

export const StoryContentIndexEntrySchema = z.object({
  title: StoryDocumentSchema.shape.title,
  storyPath: StoryPathSchema,
});

export const StoryContentPaginationSchema = z.object({
  page: z.number().int().min(1).max(500),
  pageSize: z.number().int().min(1).max(100),
  totalItems: z.number().int().nonnegative(),
  totalPages: z.number().int().nonnegative(),
  hasMore: z.boolean(),
});

export const StoryContentPageResultSchema = z.object({
  storyCreatedAt: StorySchema.shape.createdAt,
  documents: z.array(StoryContentIndexEntrySchema).max(100),
  pagination: StoryContentPaginationSchema,
});

const StoryContentPageConsumerSchema = z.object({
  storyCreatedAt: StorySchema.shape.createdAt,
  documents: z.array(StoryContentIndexEntrySchema.strip()).max(100),
  pagination: StoryContentPaginationSchema.strip(),
}).strip();

export function sanitizeStoryContentPageResult(input: unknown) {
  return StoryContentPageConsumerSchema.parse(input);
}

export const StoryContentPreviewSchema = z.object({
  storyPath: StoryPathSchema,
  revision: StoryRevisionSchema,
  content: z.string(),
  size: z.number().int().nonnegative(),
});

export const StoryContentGetInputSchema = z.object({
  storyPaths: z.array(StoryPathSchema).min(1).max(STORY_DEFAULT_MAX_BATCH_PATHS),
  destinationPath: z.string().trim().min(1).max(4096),
});

export const StoryContentSetInputSchema = z.object({
  storyPath: StoryPathSchema,
  title: StoryDocumentSchema.shape.title.optional(),
  sourcePath: z.string().trim().min(1).max(4096),
  expectedRevision: StoryRevisionSchema.optional(),
});

export const StoryContentDeleteInputSchema = z.object({
  storyPath: StoryPathSchema,
  expectedRevision: StoryRevisionSchema.optional(),
});

export const StoryContentTransferItemSchema = z.object({
  storyPath: StoryPathSchema,
  path: z.string().trim().min(1).max(4096).optional(),
  revision: StoryRevisionSchema.optional(),
  error: z.object({
    code: z.string().trim().min(1).max(120),
    message: z.string().trim().min(1).max(2000),
  }).optional(),
});

export const StoryContentGetResultSchema = z.object({
  items: z.array(StoryContentTransferItemSchema).min(1).max(STORY_DEFAULT_MAX_BATCH_PATHS),
});

export const StoryChangedEventType = "story.changed";

export const StoryChangedEventSchema = z.object({
  storyId: StoryIdSchema,
  nodeId: z.string().trim().min(1).max(120),
  change: z.enum([
    "created",
    "updated",
    "archived",
    "restored",
    "deleted",
    "content.written",
    "document.updated",
    "document.reordered",
    "document.deleted",
  ]).optional(),
  storyPath: StoryPathSchema.optional(),
});

export type Story = z.infer<typeof StorySchema>;
export type StoryAction = z.infer<typeof StoryActionSchema>;
export type StoryActionInput = z.infer<typeof StoryActionInputSchema>;
export type StoryAutomation = z.infer<typeof StoryAutomationSchema>;
export type StoryAutomationInput = z.infer<typeof StoryAutomationInputSchema>;
export type StoryAutomationWithActionInput = z.infer<typeof StoryAutomationWithActionInputSchema>;
export type StoryAutomationUpdateInput = z.infer<typeof StoryAutomationUpdateInputSchema>;
export type StoryAutomationSchedule = z.infer<typeof StoryAutomationScheduleSchema>;
export type StoryAutomationPolicy = z.infer<typeof StoryAutomationPolicySchema>;
export type StoryAutomationRun = z.infer<typeof StoryAutomationRunSchema>;
export type StoryAutomationStatus = z.infer<typeof StoryAutomationStatusSchema>;
export type StoryAutomationChangedEvent = z.infer<typeof StoryAutomationChangedEventSchema>;
export type StoryAutomationManualRunInput = z.infer<typeof StoryAutomationManualRunInputSchema>;
export type StorySessionPreset = z.infer<typeof StorySessionPresetSchema>;
export type StoryCreateInput = z.infer<typeof StoryCreateInputSchema>;
export type StoryDocument = z.infer<typeof StoryDocumentSchema>;
export type StoryContentPreview = z.infer<typeof StoryContentPreviewSchema>;
export type StoryContentIndexEntry = z.infer<typeof StoryContentIndexEntrySchema>;
export type StoryContentPageInput = z.infer<typeof StoryContentPageInputSchema>;
export type StoryContentPageResult = z.infer<typeof StoryContentPageResultSchema>;
export type StoryUpdateInput = z.infer<typeof StoryUpdateInputSchema>;
export type StoryChangedEvent = z.infer<typeof StoryChangedEventSchema>;
export type StorySessionRetentionSettings = z.infer<typeof StorySessionRetentionSettingsSchema>;
export type StoryDecision = z.infer<typeof StoryDecisionSchema>;
export type StoryDecisionOption = z.infer<typeof StoryDecisionOptionSchema>;
export type StoryDecisionExpiredReason = z.infer<typeof StoryDecisionExpiredReasonSchema>;
export type StoryDecisionCreateInput = z.infer<typeof StoryDecisionCreateInputSchema>;
export type StoryDecisionDecideInput = z.infer<typeof StoryDecisionDecideInputSchema>;
export type StoryDecisionCancelInput = z.infer<typeof StoryDecisionCancelInputSchema>;
export type StoryDecisionChangedEvent = z.infer<typeof StoryDecisionChangedEventSchema>;

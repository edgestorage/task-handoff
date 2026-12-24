import { z } from "zod";
import {
  AiSessionConversationAttachmentSchema,
  AiSessionDetailSchema,
  AiSessionHistoryTurnSchema,
  AiSessionTurnBodySchema,
  AiSessionTurnIndexSchema,
  AiSessionTurnTimelineSchema,
} from "./ai-sessions.ts";
import { StoryIdSchema } from "./story-id.ts";
import { ClientRequestIdSchema } from "./client-request-id.ts";
import {
  AgentInvocationToolGrantSchema,
  sanitizeAgentInvocationToolGrant,
} from "./agent-invocation-tools.ts";
import { supportsNodeStoryDecisionTools } from "./node-agent-capabilities.ts";
import {
  StoryActionSchema,
  StoryAutomationEffectiveStatusSchema,
  StoryAutomationErrorSchema,
  StoryAutomationPolicySchema,
  StoryAutomationRunStatusSchema,
  StoryAutomationScheduleSchema,
  StoryContentDeleteInputSchema,
  StoryContentGetInputSchema,
  StoryContentSetInputSchema,
  StoryDocumentSchema,
  StoryPathSchema,
  StoryRevisionSchema,
  StoryDecisionCreateInputSchema,
  StoryDecisionStatusSchema,
} from "./stories.ts";

export const STORY_AGENT_TOOL_POLICY_VERSION = "2026-11-26";

export const StoryAgentToolCategorySchema = z.enum(["content", "actions", "automations", "aiSessions", "decisions"]);
export type StoryAgentToolCategory = z.infer<typeof StoryAgentToolCategorySchema>;

export const StoryAgentToolPolicySchema = z.object({
  content: z.boolean(),
  actions: z.boolean(),
  automations: z.boolean(),
  aiSessions: z.boolean(),
  decisions: z.boolean(),
});
export type StoryAgentToolPolicy = z.infer<typeof StoryAgentToolPolicySchema>;

/** 新建 Story 的默认策略：只默认开启 Content 与决策。 */
export const DEFAULT_STORY_AGENT_TOOL_POLICY: StoryAgentToolPolicy = Object.freeze({
  content: true,
  actions: false,
  automations: false,
  aiSessions: false,
  decisions: true,
});

/**
 * 读方归一基线：producer 缺失的类别表示其版本还没有这个功能域，只能按“不支持”关闭。
 * 它与新建 Story 的默认策略语义不同，不能复用 DEFAULT_STORY_AGENT_TOOL_POLICY。
 */
const UNSUPPORTED_STORY_AGENT_TOOL_POLICY: StoryAgentToolPolicy = Object.freeze({
  content: false,
  actions: false,
  automations: false,
  aiSessions: false,
  decisions: false,
});

const StoryAgentToolPolicyConsumerSchema = StoryAgentToolPolicySchema.strip().partial();

export function normalizeStoryAgentToolPolicy(input: unknown): StoryAgentToolPolicy {
  const parsed = StoryAgentToolPolicyConsumerSchema.safeParse(input);
  return StoryAgentToolPolicySchema.parse({
    ...UNSUPPORTED_STORY_AGENT_TOOL_POLICY,
    ...(parsed.success ? parsed.data : {}),
  });
}

export function storyAgentToolPolicyRevisionSource(policy: StoryAgentToolPolicy) {
  const value = StoryAgentToolPolicySchema.parse(policy);
  return `${STORY_AGENT_TOOL_POLICY_VERSION}:${Number(value.content)}${Number(value.actions)}${Number(value.automations)}${Number(value.aiSessions)}${Number(value.decisions)}`;
}

export const STORY_AGENT_TOOL_NAMES = [
  "story_list_content",
  "story_get_content",
  "story_set_content",
  "story_delete_content",
  "story_list_actions",
  "story_run_action",
  "story_list_automations",
  "story_set_automation",
  "story_delete_automation",
  "story_run_automation",
  "story_list_automation_runs",
  "story_list_ai_sessions",
  "story_get_ai_session",
  "story_get_ai_session_turn",
  "story_request_decision",
] as const;

export const StoryAgentToolNameSchema = z.enum(STORY_AGENT_TOOL_NAMES);
export type StoryAgentToolName = z.infer<typeof StoryAgentToolNameSchema>;

export const STORY_AGENT_TOOL_NAMES_BY_CATEGORY = Object.freeze({
  content: ["story_list_content", "story_get_content", "story_set_content", "story_delete_content"],
  actions: ["story_list_actions", "story_run_action"],
  automations: [
    "story_list_automations",
    "story_set_automation",
    "story_delete_automation",
    "story_run_automation",
    "story_list_automation_runs",
  ],
  aiSessions: ["story_list_ai_sessions", "story_get_ai_session", "story_get_ai_session_turn"],
  decisions: ["story_request_decision"],
} satisfies Record<StoryAgentToolCategory, readonly StoryAgentToolName[]>);

export const STORY_AGENT_TOOL_DESCRIPTIONS: Record<StoryAgentToolName, string> = {
  story_list_content: "List titles and paths in this Story, ordered newest to oldest from page 1. Use story_get_content for files and revisions.",
  story_get_content: "Copy files from story_list_content to the runtime, replacing matching files. Check each item for path and revision or error.",
  story_set_content: "Create or replace one Story document from a runtime file. Use expectedRevision for safe edits. Returns the stored revision.",
  story_delete_content: "Delete one Story document. Use expectedRevision to avoid deleting a newer version.",
  story_list_actions: "List this Story's preset Actions, prompt previews and execution availability. Check executable before running.",
  story_run_action: "Start a preset Action on its configured target. Returns the new Session reference, not the final answer.",
  story_list_automations: "List this Story's recurring Automations, effective status, last run and updatedAt for edits.",
  story_set_automation: "Create a recurring Story Action with actionId and schedule, or patch one with automationId, expectedUpdatedAt and at least one change. Re-read on version conflict.",
  story_delete_automation: "Delete a Story Automation at the specified version. To pause it instead, update enabled to false.",
  story_run_automation: "Submit a manual run under the Automation's policy. Check status with story_list_automation_runs.",
  story_list_automation_runs: "Inspect recent manual and scheduled runs, including status, Session references and errors when available.",
  story_list_ai_sessions: "List other active root AI Sessions in this Story. Use a returned instanceId and sessionId together.",
  story_get_ai_session: "Read another active root Session's details and turn summaries in this Story. Use story_get_ai_session_turn for messages.",
  story_get_ai_session_turn: "Read a turn's messages and tool activity in this Story. Check truncatedFields for shortened content.",
  story_request_decision: "Ask for a human ruling only when work requires one. This ends the current turn and returns a decisionId immediately. The answer starts a new turn in this Session.",
};

export const STORY_AGENT_TOOL_QUERY_NAMES = new Set<StoryAgentToolName>([
  "story_list_content",
  "story_get_content",
  "story_list_actions",
  "story_list_automations",
  "story_list_automation_runs",
  "story_list_ai_sessions",
  "story_get_ai_session",
  "story_get_ai_session_turn",
]);

export function resolveStoryAgentToolNames(policy: StoryAgentToolPolicy, options: { archived?: boolean } = {}) {
  const normalized = StoryAgentToolPolicySchema.parse(policy);
  const names = (Object.keys(STORY_AGENT_TOOL_NAMES_BY_CATEGORY) as StoryAgentToolCategory[])
    .filter((category) => normalized[category])
    .flatMap((category) => STORY_AGENT_TOOL_NAMES_BY_CATEGORY[category]);
  return options.archived ? names.filter((name) => STORY_AGENT_TOOL_QUERY_NAMES.has(name)) : names;
}

export const StoryAgentToolPolicySettingsSchema = z.object({
  policy: StoryAgentToolPolicySchema,
  revision: z.string().regex(/^[a-f0-9]{64}$/),
});
export const StoryAgentToolPolicyUpdateInputSchema = z.object({ policy: StoryAgentToolPolicySchema });
export const StoryAgentToolResolutionSchema = StoryAgentToolPolicySettingsSchema.extend({
  storyId: StoryIdSchema,
  enabledTools: z.array(StoryAgentToolNameSchema).max(STORY_AGENT_TOOL_NAMES.length),
  agentInvocation: AgentInvocationToolGrantSchema,
});
export type StoryAgentToolResolution = z.infer<typeof StoryAgentToolResolutionSchema>;
export const StoryAgentToolPolicyInvalidatedSchema = z.object({
  storyId: StoryIdSchema,
  revision: StoryAgentToolPolicySettingsSchema.shape.revision,
});
export type StoryAgentToolPolicyInvalidated = z.infer<typeof StoryAgentToolPolicyInvalidatedSchema>;

// Compatibility for v0.0.35: 旧 producer 的策略没有 decisions 类别，缺失即不支持；
// 其余类别在 baseline 版本里已存在，仍按必填校验，避免半截 payload 静默关掉整个策略。
const StoryAgentToolPolicySettingsConsumerSchema = z.object({
  policy: StoryAgentToolPolicySchema.extend({
    // Compatibility for v0.0.35 / v0.0.62: older producers do not know these
    // categories. They remain closed, while the previously published fields
    // stay required so a truncated payload cannot silently disable the policy.
    decisions: z.boolean().default(false),
  }).strip(),
  revision: StoryAgentToolPolicySettingsSchema.shape.revision,
}).strip();
const StoryAgentToolResolutionConsumerSchema = StoryAgentToolPolicySettingsConsumerSchema.extend({
  storyId: StoryIdSchema,
  enabledTools: z.array(z.string()).max(100),
  agentInvocation: z.unknown().optional(),
}).strip();

export function sanitizeStoryAgentToolPolicySettings(input: unknown) {
  return StoryAgentToolPolicySettingsSchema.parse(StoryAgentToolPolicySettingsConsumerSchema.parse(input));
}

export function sanitizeStoryAgentToolResolution(input: unknown) {
  const parsed = StoryAgentToolResolutionConsumerSchema.parse(input);
  return StoryAgentToolResolutionSchema.parse({
    ...parsed,
    enabledTools: parsed.enabledTools.filter((name): name is StoryAgentToolName => StoryAgentToolNameSchema.safeParse(name).success),
    agentInvocation: sanitizeAgentInvocationToolGrant(parsed.agentInvocation),
  });
}

/**
 * 写方投影：v0.0.35 及更早的 node-agent 用 strict 请求模型校验策略更新，
 * 不认识 decisions 字段；缺少该能力时按“不支持”剥离，避免整个策略更新被旧 schema 拒绝。
 */
export function projectStoryAgentToolPolicyForNodeAgent(
  policy: StoryAgentToolPolicy,
  capabilities: unknown,
): Partial<StoryAgentToolPolicy> {
  const parsed = StoryAgentToolPolicySchema.parse(policy);
  const { decisions, ...legacy } = parsed;
  return {
    ...legacy,
    ...(supportsNodeStoryDecisionTools(capabilities) ? { decisions } : {}),
  };
}

export const StoryAgentPageInputSchema = z.object({
  page: z.number().int().min(1).max(500).default(1).describe("Start at 1; follow pagination.nextPage until absent."),
  pageSize: z.number().int().min(1).max(100).default(20).describe("1-100 items, default 20. Keep fixed across pages."),
});
export const StoryAgentPaginationSchema = z.object({
  totalItems: z.number().int().nonnegative(),
  nextPage: z.number().int().min(2).max(500).optional(),
});

export function storyAgentPagination(totalItems: number, page: number, pageSize: number) {
  return StoryAgentPaginationSchema.parse({
    totalItems,
    ...(page < 500 && page * pageSize < totalItems ? { nextPage: page + 1 } : {}),
  });
}

export const StoryAgentContentListInputSchema = StoryAgentPageInputSchema;
const StoryAgentPathSchema = StoryPathSchema.describe("Relative Story path, e.g. notes/plan.md. No dot segments or backslashes.");
const StoryAgentExpectedRevisionSchema = StoryRevisionSchema.optional().describe("Pass the revision from get or set to reject stale writes. Omit for no version check.");
const StoryAgentContentGetInputSchema = StoryContentGetInputSchema.extend({
  storyPaths: StoryContentGetInputSchema.shape.storyPaths.describe("1-20 storyPath values from the document list."),
  destinationPath: StoryContentGetInputSchema.shape.destinationPath.describe("Directory, relative to Session cwd or absolute. Files retain their Story subpaths."),
});
const StoryAgentContentSetInputSchema = StoryContentSetInputSchema.extend({
  storyPath: StoryAgentPathSchema,
  sourcePath: StoryContentSetInputSchema.shape.sourcePath.describe("Regular runtime file, relative to Session cwd or absolute."),
  expectedRevision: StoryAgentExpectedRevisionSchema,
});
const StoryAgentContentDeleteInputSchema = StoryContentDeleteInputSchema.extend({
  storyPath: StoryAgentPathSchema,
  expectedRevision: StoryAgentExpectedRevisionSchema,
});
export const StoryAgentContentListResultSchema = z.object({
  documents: z.array(z.object({
    title: StoryDocumentSchema.shape.title,
    storyPath: StoryPathSchema,
  })).max(100),
  pagination: StoryAgentPaginationSchema,
});
export const StoryAgentContentGetResultSchema = z.object({
  items: z.array(z.object({
    storyPath: StoryPathSchema,
    path: z.string().trim().min(1).max(4096).optional(),
    revision: StoryRevisionSchema.optional(),
    error: z.object({
      code: z.string().trim().min(1).max(120),
      message: z.string().trim().min(1).max(2000),
    }).optional(),
  })).min(1).max(20),
});
export const StoryAgentContentSetResultSchema = z.object({
  title: StoryDocumentSchema.shape.title,
  storyPath: StoryPathSchema,
  revision: StoryRevisionSchema,
  size: z.number().int().nonnegative(),
});

export const STORY_AGENT_ACTION_PROMPT_PREVIEW_CHARS = 500;
export const StoryAgentActionUnavailableReasonSchema = z.enum([
  "STORY_ARCHIVED",
  "STORY_ACTION_TARGET_REQUIRED",
  "STORY_ACTION_TARGET_UNAVAILABLE",
]);
export const StoryAgentActionListInputSchema = StoryAgentPageInputSchema;
export const StoryAgentActionListResultSchema = z.object({
  actions: z.array(z.object({
    id: StoryActionSchema.shape.id,
    title: StoryActionSchema.shape.title,
    promptPreview: z.string().max(STORY_AGENT_ACTION_PROMPT_PREVIEW_CHARS),
    promptTruncated: z.boolean(),
    executable: z.boolean(),
    unavailableReason: StoryAgentActionUnavailableReasonSchema.optional(),
  })).max(100),
  pagination: StoryAgentPaginationSchema,
});
const StoryAgentActionIdSchema = StoryActionSchema.shape.id.describe("Action id from story_list_actions.");
const StoryAgentRunRequestIdSchema = ClientRequestIdSchema.describe("Choose a new id per run; reuse it only when retrying the same request.");
export const StoryAgentActionRunInputSchema = z.object({
  actionId: StoryAgentActionIdSchema,
  clientRequestId: StoryAgentRunRequestIdSchema,
});
export const StoryAgentActionRunResultSchema = z.object({
  session: z.object({
    instanceId: z.string().trim().min(1).max(120),
    sessionId: z.string().trim().min(1).max(120),
  }),
});
export type StoryAgentActionRunResult = z.infer<typeof StoryAgentActionRunResultSchema>;

export const StoryAgentAutomationListInputSchema = StoryAgentPageInputSchema;
const StoryAgentAutomationIdSchema = z.string().trim().min(1).max(120).describe("Automation id from story_list_automations, not the Action id.");
const StoryAgentExpectedUpdatedAtSchema = z.string().datetime().describe("Copy the exact updatedAt from the Automation you read.");
export const StoryAgentAutomationCreateInputSchema = z.object({
  actionId: StoryAgentActionIdSchema,
  schedule: StoryAutomationScheduleSchema,
  enabled: z.boolean().default(true).describe("Defaults to true. Set false to create paused."),
  policy: StoryAutomationPolicySchema.default({ maxConcurrentRuns: 1, whenBusy: "skip" }),
});
export const StoryAgentAutomationSetInputSchema = z.object({
  automationId: StoryAgentAutomationIdSchema.optional().describe("Omit to create. To edit, use the id from story_list_automations."),
  expectedUpdatedAt: StoryAgentExpectedUpdatedAtSchema.optional().describe("Edits only: copy the exact updatedAt from that Automation."),
  actionId: StoryAgentActionIdSchema.optional().describe("Action id from story_list_actions. Required on create."),
  schedule: StoryAutomationScheduleSchema.optional().describe("Required on create. On edit, replaces the entire schedule."),
  enabled: z.boolean().optional().describe("False pauses scheduling. Defaults to true on create; omit on edit to keep unchanged."),
  policy: StoryAutomationPolicySchema.optional().describe("Replaces the policy. Default on create: one concurrent run, skip when busy."),
}).superRefine(({ automationId, expectedUpdatedAt, actionId, schedule, enabled, policy }, context) => {
  if (automationId === undefined && expectedUpdatedAt === undefined) {
    if (!actionId || !schedule) context.addIssue({ code: "custom", message: "Creating an Automation requires actionId and schedule." });
  } else if (automationId === undefined || expectedUpdatedAt === undefined) {
    context.addIssue({ code: "custom", message: "Editing an Automation requires both automationId and expectedUpdatedAt." });
  } else if ([actionId, schedule, enabled, policy].every((value) => value === undefined)) {
    context.addIssue({ code: "custom", message: "At least one Automation field is required." });
  }
});
export const StoryAgentAutomationDeleteInputSchema = z.object({
  automationId: StoryAgentAutomationIdSchema,
  expectedUpdatedAt: StoryAgentExpectedUpdatedAtSchema,
});
export const StoryAgentAutomationRunInputSchema = z.object({
  automationId: StoryAgentAutomationIdSchema,
  clientRequestId: StoryAgentRunRequestIdSchema,
});
export const StoryAgentAutomationRunsInputSchema = z.object({
  automationId: StoryAgentAutomationIdSchema,
  page: StoryAgentPageInputSchema.shape.page,
  pageSize: StoryAgentPageInputSchema.shape.pageSize,
});
export const StoryAgentDeleteResultSchema = z.object({ deleted: z.boolean() });

export const StoryAgentAutomationRunSchema = z.object({
  id: z.string().trim().min(1).max(160),
  eventType: z.enum(["manual", "schedule"]),
  status: StoryAutomationRunStatusSchema,
  scheduledFor: z.string().datetime(),
  session: z.object({
    instanceId: z.string().trim().min(1).max(120),
    sessionId: z.string().trim().min(1).max(120),
  }).optional(),
  error: StoryAutomationErrorSchema.optional(),
  startedAt: z.string().datetime().optional(),
  completedAt: z.string().datetime().optional(),
});
export const StoryAgentAutomationStatusSchema = z.object({
  id: z.string().trim().min(1).max(120),
  actionId: StoryActionSchema.shape.id,
  schedule: StoryAutomationScheduleSchema,
  enabled: z.boolean(),
  policy: StoryAutomationPolicySchema,
  updatedAt: z.string().datetime(),
  effectiveStatus: StoryAutomationEffectiveStatusSchema,
  blockedReason: StoryAutomationErrorSchema.optional(),
  nextRunAt: z.string().datetime().optional(),
  activeRunCount: z.number().int().nonnegative(),
  lastRun: StoryAgentAutomationRunSchema.optional(),
});
export const StoryAgentAutomationListResultSchema = z.object({
  automations: z.array(StoryAgentAutomationStatusSchema).max(100),
  pagination: StoryAgentPaginationSchema,
});
export const StoryAgentAutomationRunsResultSchema = z.object({
  runs: z.array(StoryAgentAutomationRunSchema).max(100),
  pagination: StoryAgentPaginationSchema,
});

export const StoryAgentAiSessionRefSchema = z.object({
  instanceId: z.string().trim().min(1).max(120),
  sessionId: z.string().trim().min(1).max(120),
});
export const StoryAgentAiSessionListInputSchema = StoryAgentPageInputSchema;
export const StoryAgentAiSessionSummarySchema = StoryAgentAiSessionRefSchema.extend({
  title: z.string().trim().max(240).optional(),
  agent: z.string().trim().min(1).max(120),
  status: z.enum(["running", "waiting", "idle"]),
  updatedAt: z.string().datetime(),
});
export const StoryAgentAiSessionListResultSchema = z.object({
  sessions: z.array(StoryAgentAiSessionSummarySchema).max(100),
  pagination: StoryAgentPaginationSchema,
});
const StoryAgentAiSessionTargetSchema = StoryAgentAiSessionRefSchema.extend({
  instanceId: StoryAgentAiSessionRefSchema.shape.instanceId.describe("Target instance from story_list_ai_sessions."),
  sessionId: StoryAgentAiSessionRefSchema.shape.sessionId.describe("Session on that instance, not the provider thread id."),
});
export const StoryAgentAiSessionGetInputSchema = StoryAgentAiSessionTargetSchema.extend({
  page: StoryAgentPageInputSchema.shape.page,
  pageSize: z.number().int().min(1).max(50).default(10).describe("1-50 turns, default 10."),
});
export const StoryAgentAiSessionInstanceReadResultSchema = z.object({
  detail: AiSessionDetailSchema,
  turnIndex: AiSessionTurnIndexSchema,
});
export const StoryAgentAiSessionDetailSchema = z.object({
  cwd: AiSessionDetailSchema.shape.cwd,
  modelName: z.string().trim().min(1).max(240).optional(),
  reasoningEffort: AiSessionDetailSchema.shape.reasoningEffort,
  error: AiSessionDetailSchema.shape.error,
});
export const StoryAgentAiSessionTurnSummarySchema = AiSessionHistoryTurnSchema.pick({
  id: true,
  status: true,
  phase: true,
  updatedAt: true,
  completedAt: true,
});
export const StoryAgentAiSessionTurnSchema = AiSessionHistoryTurnSchema.pick({
  id: true,
  status: true,
  phase: true,
  contextCompactions: true,
  startedAt: true,
  updatedAt: true,
  completedAt: true,
});
export const StoryAgentAiSessionGetResultSchema = z.object({
  ref: StoryAgentAiSessionRefSchema,
  session: StoryAgentAiSessionDetailSchema,
  turns: z.array(StoryAgentAiSessionTurnSummarySchema).max(50),
  pagination: StoryAgentPaginationSchema,
});
export const StoryAgentAiSessionTurnInputSchema = StoryAgentAiSessionTargetSchema.extend({
  turnId: z.string().trim().min(1).max(240).describe("A turns[].id from story_get_ai_session."),
  page: StoryAgentPageInputSchema.shape.page,
  pageSize: z.number().int().min(1).max(50).default(20).describe("1-50 timeline items, default 20."),
  maxTextChars: z.number().int().min(256).max(32_000).default(8_000).describe("Per text field: 256-32000 characters, default 8000."),
});
const StoryAgentTruncatedTextFieldsSchema = z.array(z.enum(["text", "summary", "input", "output", "paths"])).max(5).optional();
const StoryAgentAiSessionItemBaseSchema = z.object({
  id: z.string().trim().min(1).max(240),
  truncatedFields: StoryAgentTruncatedTextFieldsSchema,
});
export const StoryAgentAiSessionUserMessageSchema = StoryAgentAiSessionItemBaseSchema.extend({
  type: z.literal("user-message"),
  text: z.string().max(32_000),
  attachments: z.array(AiSessionConversationAttachmentSchema).max(6).optional(),
});
export const StoryAgentAiSessionAgentMessageSchema = StoryAgentAiSessionItemBaseSchema.extend({
  type: z.literal("ai-message"),
  text: z.string().max(32_000),
});
export const StoryAgentAiSessionActivitySchema = StoryAgentAiSessionItemBaseSchema.extend({
  type: z.literal("activity"),
  activityKind: z.string().trim().min(1).max(120),
  title: z.string().trim().min(1).max(240),
  status: z.enum(["running", "completed", "failed", "waiting"]).optional(),
  summary: z.string().max(32_000).optional(),
  input: z.string().max(32_000).optional(),
  output: z.string().max(32_000).optional(),
  paths: z.array(z.string().trim().min(1).max(4096)).max(100).optional(),
  exitCode: z.number().int().optional(),
  durationMs: z.number().int().nonnegative().optional(),
});
export const StoryAgentAiSessionItemSchema = z.discriminatedUnion("type", [
  StoryAgentAiSessionUserMessageSchema,
  StoryAgentAiSessionAgentMessageSchema,
  StoryAgentAiSessionActivitySchema,
]);
export const StoryAgentAiSessionTurnResultSchema = z.object({
  ref: StoryAgentAiSessionRefSchema,
  turn: StoryAgentAiSessionTurnSchema,
  items: z.array(StoryAgentAiSessionItemSchema).max(50),
  pagination: StoryAgentPaginationSchema,
});
export const StoryAgentAiSessionInstanceTurnResultSchema = z.object({
  body: AiSessionTurnBodySchema,
  timeline: AiSessionTurnTimelineSchema,
});

const StoryAgentAiSessionInstanceReadConsumerSchema = z.object({
  detail: AiSessionDetailSchema.strip(),
  turnIndex: AiSessionTurnIndexSchema.strip(),
}).strip();
const StoryAgentAiSessionInstanceTurnConsumerSchema = z.object({
  body: AiSessionTurnBodySchema.strip(),
  timeline: AiSessionTurnTimelineSchema.strip(),
}).strip();

export function sanitizeStoryAgentAiSessionInstanceReadResult(input: unknown) {
  return StoryAgentAiSessionInstanceReadResultSchema.parse(StoryAgentAiSessionInstanceReadConsumerSchema.parse(input));
}

export function sanitizeStoryAgentAiSessionInstanceTurnResult(input: unknown) {
  return StoryAgentAiSessionInstanceTurnResultSchema.parse(StoryAgentAiSessionInstanceTurnConsumerSchema.parse(input));
}

export const StoryAgentDecisionRequestInputSchema = StoryDecisionCreateInputSchema;
export const StoryAgentDecisionRequestResultSchema = z.object({
  decisionId: z.string().trim().min(1).max(160),
  status: StoryDecisionStatusSchema,
});
export type StoryAgentDecisionRequestInput = z.infer<typeof StoryAgentDecisionRequestInputSchema>;
export type StoryAgentDecisionRequestResult = z.infer<typeof StoryAgentDecisionRequestResultSchema>;

export const STORY_AGENT_TOOL_SCHEMAS = {
  story_list_content: { input: StoryAgentContentListInputSchema, output: StoryAgentContentListResultSchema },
  story_get_content: { input: StoryAgentContentGetInputSchema, output: StoryAgentContentGetResultSchema },
  story_set_content: { input: StoryAgentContentSetInputSchema, output: StoryAgentContentSetResultSchema },
  story_delete_content: { input: StoryAgentContentDeleteInputSchema, output: StoryAgentDeleteResultSchema },
  story_list_actions: { input: StoryAgentActionListInputSchema, output: StoryAgentActionListResultSchema },
  story_run_action: { input: StoryAgentActionRunInputSchema, output: StoryAgentActionRunResultSchema },
  story_list_automations: { input: StoryAgentAutomationListInputSchema, output: StoryAgentAutomationListResultSchema },
  story_set_automation: { input: StoryAgentAutomationSetInputSchema, output: StoryAgentAutomationStatusSchema },
  story_delete_automation: { input: StoryAgentAutomationDeleteInputSchema, output: StoryAgentDeleteResultSchema },
  story_run_automation: { input: StoryAgentAutomationRunInputSchema, output: StoryAgentAutomationRunSchema },
  story_list_automation_runs: { input: StoryAgentAutomationRunsInputSchema, output: StoryAgentAutomationRunsResultSchema },
  story_list_ai_sessions: { input: StoryAgentAiSessionListInputSchema, output: StoryAgentAiSessionListResultSchema },
  story_get_ai_session: { input: StoryAgentAiSessionGetInputSchema, output: StoryAgentAiSessionGetResultSchema },
  story_get_ai_session_turn: { input: StoryAgentAiSessionTurnInputSchema, output: StoryAgentAiSessionTurnResultSchema },
  story_request_decision: { input: StoryAgentDecisionRequestInputSchema, output: StoryAgentDecisionRequestResultSchema },
} satisfies Record<StoryAgentToolName, { input: z.ZodType; output: z.ZodType }>;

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
import {
  supportsNodeStoryDecisionTools,
  supportsNodeStoryMiniAppTools,
} from "./node-agent-capabilities.ts";
import {
  MiniAppArtifactDigestSchema,
  MiniAppIdSchema,
  MiniAppRecordSchema,
  MiniAppStatusSchema,
} from "./mini-apps.ts";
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

export const StoryAgentToolCategorySchema = z.enum(["content", "actions", "automations", "aiSessions", "decisions", "miniApps"]);
export type StoryAgentToolCategory = z.infer<typeof StoryAgentToolCategorySchema>;

export const StoryAgentToolPolicySchema = z.object({
  content: z.boolean(),
  actions: z.boolean(),
  automations: z.boolean(),
  aiSessions: z.boolean(),
  decisions: z.boolean(),
  // Compatibility for v0.0.62: 旧 Control Plane 的严格写模型没有该字段。
  // 缺省按关闭处理；新写方投影到不支持该域的旧 node-agent 时也必须剥离。
  miniApps: z.boolean().default(false),
}).strict();
export type StoryAgentToolPolicy = z.infer<typeof StoryAgentToolPolicySchema>;

/** 新建 Story 的默认策略：只默认开启 Content 与决策。 */
export const DEFAULT_STORY_AGENT_TOOL_POLICY: StoryAgentToolPolicy = Object.freeze({
  content: true,
  actions: false,
  automations: false,
  aiSessions: false,
  decisions: true,
  miniApps: false,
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
  miniApps: false,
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
  return `${STORY_AGENT_TOOL_POLICY_VERSION}:${Number(value.content)}${Number(value.actions)}${Number(value.automations)}${Number(value.aiSessions)}${Number(value.decisions)}${Number(value.miniApps)}`;
}

export const STORY_AGENT_TOOL_NAMES = [
  "story_list_content",
  "story_get_content",
  "story_set_content",
  "story_delete_content",
  "story_list_actions",
  "story_run_action",
  "story_list_automations",
  "story_create_automation",
  "story_update_automation",
  "story_delete_automation",
  "story_run_automation",
  "story_list_automation_runs",
  "story_list_ai_sessions",
  "story_get_ai_session",
  "story_get_ai_session_turn",
  "story_request_decision",
  "mini_app_list",
  "mini_app_create",
  "mini_app_update",
] as const;

export const StoryAgentToolNameSchema = z.enum(STORY_AGENT_TOOL_NAMES);
export type StoryAgentToolName = z.infer<typeof StoryAgentToolNameSchema>;

export const STORY_AGENT_TOOL_NAMES_BY_CATEGORY = Object.freeze({
  content: ["story_list_content", "story_get_content", "story_set_content", "story_delete_content"],
  actions: ["story_list_actions", "story_run_action"],
  automations: [
    "story_list_automations",
    "story_create_automation",
    "story_update_automation",
    "story_delete_automation",
    "story_run_automation",
    "story_list_automation_runs",
  ],
  aiSessions: ["story_list_ai_sessions", "story_get_ai_session", "story_get_ai_session_turn"],
  decisions: ["story_request_decision"],
  miniApps: ["mini_app_list", "mini_app_create", "mini_app_update"],
} satisfies Record<StoryAgentToolCategory, readonly StoryAgentToolName[]>);

export const STORY_AGENT_MINI_APP_TOOL_NAMES = ["mini_app_list", "mini_app_create", "mini_app_update"] as const;
export type StoryAgentMiniAppToolName = typeof STORY_AGENT_MINI_APP_TOOL_NAMES[number];
export const STORY_AGENT_MINI_APP_TOOL_NAME_SET = new Set<StoryAgentMiniAppToolName>(STORY_AGENT_MINI_APP_TOOL_NAMES);

export function isStoryAgentMiniAppToolName(tool: string): tool is StoryAgentMiniAppToolName {
  return STORY_AGENT_MINI_APP_TOOL_NAME_SET.has(tool as StoryAgentMiniAppToolName);
}

export const STORY_AGENT_TOOL_DESCRIPTIONS: Record<StoryAgentToolName, string> = {
  story_list_content: "List indexed documents in the current Story, ordered newest to oldest. Start with page 1 and continue with pagination.nextPage when present.",
  story_get_content: "Copy documents selected from story_list_content into the current AI Session workspace.",
  story_set_content: "Create or replace one indexed Story document from a workspace file; use expectedRevision to prevent overwriting a newer version.",
  story_delete_content: "Delete one indexed Story document; use expectedRevision to prevent deleting content that changed after it was read.",
  story_list_actions: "List preset Actions in the Story assigned to the current AI Session.",
  story_run_action: "Run one preset Story Action using its configured target instance and session preset.",
  story_list_automations: "List Automations and their effective status for the current Story.",
  story_create_automation: "Create a long-lived Automation using an existing preset Action in the current Story.",
  story_update_automation: "Update or enable an Automation in the current Story with optimistic concurrency.",
  story_delete_automation: "Delete an Automation in the current Story with optimistic concurrency.",
  story_run_automation: "Run an Automation in the current Story immediately.",
  story_list_automation_runs: "List recent runs for an Automation in the current Story.",
  story_list_ai_sessions: "List other active root AI Sessions assigned to the current Story.",
  story_get_ai_session: "Read compact session details and Turn summaries for another active root AI Session in the current Story.",
  story_get_ai_session_turn: "Read one Turn's conversation and tool items from another active root AI Session in the current Story.",
  story_request_decision: "Register a Story decision that requires a human ruling. Calling this tool ends the current turn: it returns immediately with a decisionId and the human's response arrives later as a new turn in this same AI Session. Use it when a genuine human judgment is required, not for ordinary questions that can be answered by continuing work.",
  mini_app_list: "List mini apps in the current authorized scope. A Story session sees Apps owned by its Story; a session without a Story sees only unassigned Apps on the same instance.",
  mini_app_create: "Create an instance mini app from a built frontend package directory and an optional instance script package directory inside the current AI Session workspace. Story sessions bind the App to their current Story.",
  mini_app_update: "Replace one or both package sources of an active mini app in the current authorized scope. expectedRevision must match the current App revision.",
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
  "mini_app_list",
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
}).strict();
export const StoryAgentToolPolicyUpdateInputSchema = z.object({ policy: StoryAgentToolPolicySchema }).strict();
export const StoryAgentToolResolutionSchema = StoryAgentToolPolicySettingsSchema.extend({
  storyId: StoryIdSchema,
  enabledTools: z.array(StoryAgentToolNameSchema).max(STORY_AGENT_TOOL_NAMES.length),
  agentInvocation: AgentInvocationToolGrantSchema,
}).strict();
export type StoryAgentToolResolution = z.infer<typeof StoryAgentToolResolutionSchema>;
export const StoryAgentToolPolicyInvalidatedSchema = z.object({
  storyId: StoryIdSchema,
  revision: StoryAgentToolPolicySettingsSchema.shape.revision,
}).strict();
export type StoryAgentToolPolicyInvalidated = z.infer<typeof StoryAgentToolPolicyInvalidatedSchema>;

// Compatibility for v0.0.35: 旧 producer 的策略没有 decisions 类别，缺失即不支持；
// 其余类别在 baseline 版本里已存在，仍按必填校验，避免半截 payload 静默关掉整个策略。
const StoryAgentToolPolicySettingsConsumerSchema = z.object({
  policy: StoryAgentToolPolicySchema.extend({
    // Compatibility for v0.0.35 / v0.0.62: older producers do not know these
    // categories. They remain closed, while the previously published fields
    // stay required so a truncated payload cannot silently disable the policy.
    decisions: z.boolean().default(false),
    miniApps: z.boolean().default(false),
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
  const { decisions, miniApps, ...legacy } = parsed;
  return {
    ...legacy,
    ...(supportsNodeStoryDecisionTools(capabilities) ? { decisions } : {}),
    ...(supportsNodeStoryMiniAppTools(capabilities) ? { miniApps } : {}),
  };
}

export const StoryAgentPageInputSchema = z.object({
  page: z.number().int().min(1).max(500).default(1),
  pageSize: z.number().int().min(1).max(100).default(20),
}).strict();
export const StoryAgentPaginationSchema = z.object({
  totalItems: z.number().int().nonnegative(),
  nextPage: z.number().int().min(2).max(500).optional(),
}).strict();

export function storyAgentPagination(totalItems: number, page: number, pageSize: number) {
  return StoryAgentPaginationSchema.parse({
    totalItems,
    ...(page < 500 && page * pageSize < totalItems ? { nextPage: page + 1 } : {}),
  });
}

export const StoryAgentContentListInputSchema = StoryAgentPageInputSchema;
export const StoryAgentContentListResultSchema = z.object({
  documents: z.array(z.object({
    title: StoryDocumentSchema.shape.title,
    storyPath: StoryPathSchema,
  }).strict()).max(100),
  pagination: StoryAgentPaginationSchema,
}).strict();
export const StoryAgentContentGetResultSchema = z.object({
  items: z.array(z.object({
    storyPath: StoryPathSchema,
    path: z.string().trim().min(1).max(4096).optional(),
    revision: StoryRevisionSchema.optional(),
    error: z.object({
      code: z.string().trim().min(1).max(120),
      message: z.string().trim().min(1).max(2000),
    }).strict().optional(),
  }).strict()).min(1).max(20),
}).strict();
export const StoryAgentContentSetResultSchema = z.object({
  title: StoryDocumentSchema.shape.title,
  storyPath: StoryPathSchema,
  revision: StoryRevisionSchema,
  size: z.number().int().nonnegative(),
}).strict();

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
  }).strict()).max(100),
  pagination: StoryAgentPaginationSchema,
}).strict();
export const StoryAgentActionRunInputSchema = z.object({
  actionId: StoryActionSchema.shape.id,
  clientRequestId: ClientRequestIdSchema,
}).strict();
export const StoryAgentActionRunResultSchema = z.object({
  session: z.object({
    instanceId: z.string().trim().min(1).max(120),
    sessionId: z.string().trim().min(1).max(120),
  }).strict(),
}).strict();
export type StoryAgentActionRunResult = z.infer<typeof StoryAgentActionRunResultSchema>;

export const StoryAgentAutomationListInputSchema = StoryAgentPageInputSchema;
export const StoryAgentAutomationCreateInputSchema = z.object({
  actionId: StoryActionSchema.shape.id,
  schedule: StoryAutomationScheduleSchema,
  enabled: z.boolean().default(true),
  policy: StoryAutomationPolicySchema.default({ maxConcurrentRuns: 1, whenBusy: "skip" }),
}).strict();
export const StoryAgentAutomationUpdateInputSchema = z.object({
  automationId: z.string().trim().min(1).max(120),
  expectedUpdatedAt: z.string().datetime(),
  actionId: StoryActionSchema.shape.id.optional(),
  schedule: StoryAutomationScheduleSchema.optional(),
  enabled: z.boolean().optional(),
  policy: StoryAutomationPolicySchema.optional(),
}).strict().refine((value) => Object.keys(value).some((key) => !["automationId", "expectedUpdatedAt"].includes(key)), "At least one Automation field is required.");
export const StoryAgentAutomationDeleteInputSchema = z.object({
  automationId: z.string().trim().min(1).max(120),
  expectedUpdatedAt: z.string().datetime(),
}).strict();
export const StoryAgentAutomationRunInputSchema = z.object({
  automationId: z.string().trim().min(1).max(120),
  clientRequestId: ClientRequestIdSchema,
}).strict();
export const StoryAgentAutomationRunsInputSchema = z.object({
  automationId: z.string().trim().min(1).max(120),
  page: StoryAgentPageInputSchema.shape.page,
  pageSize: StoryAgentPageInputSchema.shape.pageSize,
}).strict();
export const StoryAgentDeleteResultSchema = z.object({ deleted: z.boolean() }).strict();

export const StoryAgentAutomationRunSchema = z.object({
  id: z.string().trim().min(1).max(160),
  eventType: z.enum(["manual", "schedule"]),
  status: StoryAutomationRunStatusSchema,
  scheduledFor: z.string().datetime(),
  session: z.object({
    instanceId: z.string().trim().min(1).max(120),
    sessionId: z.string().trim().min(1).max(120),
  }).strict().optional(),
  error: StoryAutomationErrorSchema.optional(),
  startedAt: z.string().datetime().optional(),
  completedAt: z.string().datetime().optional(),
}).strict();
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
}).strict();
export const StoryAgentAutomationListResultSchema = z.object({
  automations: z.array(StoryAgentAutomationStatusSchema).max(100),
  pagination: StoryAgentPaginationSchema,
}).strict();
export const StoryAgentAutomationRunsResultSchema = z.object({
  runs: z.array(StoryAgentAutomationRunSchema).max(100),
  pagination: StoryAgentPaginationSchema,
}).strict();

export const StoryAgentAiSessionRefSchema = z.object({
  instanceId: z.string().trim().min(1).max(120),
  sessionId: z.string().trim().min(1).max(120),
}).strict();
export const StoryAgentAiSessionListInputSchema = StoryAgentPageInputSchema;
export const StoryAgentAiSessionSummarySchema = StoryAgentAiSessionRefSchema.extend({
  title: z.string().trim().max(240).optional(),
  agent: z.string().trim().min(1).max(120),
  status: z.enum(["running", "waiting", "idle"]),
  updatedAt: z.string().datetime(),
}).strict();
export const StoryAgentAiSessionListResultSchema = z.object({
  sessions: z.array(StoryAgentAiSessionSummarySchema).max(100),
  pagination: StoryAgentPaginationSchema,
}).strict();
export const StoryAgentAiSessionGetInputSchema = StoryAgentAiSessionRefSchema.extend({
  page: StoryAgentPageInputSchema.shape.page,
  pageSize: z.number().int().min(1).max(50).default(10),
}).strict();
export const StoryAgentAiSessionInstanceReadResultSchema = z.object({
  detail: AiSessionDetailSchema,
  turnIndex: AiSessionTurnIndexSchema,
}).strict();
export const StoryAgentAiSessionDetailSchema = z.object({
  cwd: AiSessionDetailSchema.shape.cwd,
  modelName: z.string().trim().min(1).max(240).optional(),
  reasoningEffort: AiSessionDetailSchema.shape.reasoningEffort,
  error: AiSessionDetailSchema.shape.error,
}).strict();
export const StoryAgentAiSessionTurnSummarySchema = AiSessionHistoryTurnSchema.pick({
  id: true,
  status: true,
  phase: true,
  updatedAt: true,
  completedAt: true,
}).strict();
export const StoryAgentAiSessionTurnSchema = AiSessionHistoryTurnSchema.pick({
  id: true,
  status: true,
  phase: true,
  contextCompactions: true,
  startedAt: true,
  updatedAt: true,
  completedAt: true,
}).strict();
export const StoryAgentAiSessionGetResultSchema = z.object({
  ref: StoryAgentAiSessionRefSchema,
  session: StoryAgentAiSessionDetailSchema,
  turns: z.array(StoryAgentAiSessionTurnSummarySchema).max(50),
  pagination: StoryAgentPaginationSchema,
}).strict();
export const StoryAgentAiSessionTurnInputSchema = StoryAgentAiSessionRefSchema.extend({
  turnId: z.string().trim().min(1).max(240),
  page: StoryAgentPageInputSchema.shape.page,
  pageSize: z.number().int().min(1).max(50).default(20),
  maxTextChars: z.number().int().min(256).max(32_000).default(8_000),
}).strict();
const StoryAgentTruncatedTextFieldsSchema = z.array(z.enum(["text", "summary", "input", "output", "paths"])).max(5).optional();
const StoryAgentAiSessionItemBaseSchema = z.object({
  id: z.string().trim().min(1).max(240),
  truncatedFields: StoryAgentTruncatedTextFieldsSchema,
}).strict();
export const StoryAgentAiSessionUserMessageSchema = StoryAgentAiSessionItemBaseSchema.extend({
  type: z.literal("user-message"),
  text: z.string().max(32_000),
  attachments: z.array(AiSessionConversationAttachmentSchema).max(6).optional(),
}).strict();
export const StoryAgentAiSessionAgentMessageSchema = StoryAgentAiSessionItemBaseSchema.extend({
  type: z.literal("ai-message"),
  text: z.string().max(32_000),
}).strict();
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
}).strict();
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
}).strict();
export const StoryAgentAiSessionInstanceTurnResultSchema = z.object({
  body: AiSessionTurnBodySchema,
  timeline: AiSessionTurnTimelineSchema,
}).strict();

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
}).strict();
export type StoryAgentDecisionRequestInput = z.infer<typeof StoryAgentDecisionRequestInputSchema>;
export type StoryAgentDecisionRequestResult = z.infer<typeof StoryAgentDecisionRequestResultSchema>;

export const StoryAgentMiniAppToolNameSchema = z.enum(STORY_AGENT_MINI_APP_TOOL_NAMES);
const StoryAgentMiniAppToolResolutionConsumerSchema = z.object({
  enabledTools: z.array(z.string()).max(100),
}).strip();
export const StoryAgentMiniAppToolResolutionSchema = z.object({
  enabledTools: z.array(StoryAgentMiniAppToolNameSchema).max(STORY_AGENT_MINI_APP_TOOL_NAMES.length),
}).strict();
export type StoryAgentMiniAppToolResolution = z.infer<typeof StoryAgentMiniAppToolResolutionSchema>;

export function sanitizeStoryAgentMiniAppToolResolution(input: unknown): StoryAgentMiniAppToolResolution {
  const parsed = StoryAgentMiniAppToolResolutionConsumerSchema.parse(input);
  return StoryAgentMiniAppToolResolutionSchema.parse({
    enabledTools: [...new Set(parsed.enabledTools)].filter(
      (name): name is StoryAgentMiniAppToolName => StoryAgentMiniAppToolNameSchema.safeParse(name).success,
    ),
  });
}

export const StoryAgentMiniAppListInputSchema = StoryAgentPageInputSchema;
export const StoryAgentMiniAppCreateInputSchema = z.object({
  name: MiniAppRecordSchema.shape.name,
  description: MiniAppRecordSchema.shape.description.optional(),
  frontendPath: z.string().trim().min(1).max(4096),
  instancePath: z.string().trim().min(1).max(4096).optional(),
}).strict();
export const StoryAgentMiniAppUpdateInputSchema = z.object({
  appId: MiniAppIdSchema,
  expectedRevision: z.number().int().positive(),
  frontendPath: z.string().trim().min(1).max(4096).optional(),
  instancePath: z.string().trim().min(1).max(4096).nullable().optional(),
}).strict();

export function storyAgentMiniAppUpdateHasSource(input: z.infer<typeof StoryAgentMiniAppUpdateInputSchema>) {
  return input.frontendPath !== undefined || input.instancePath !== undefined;
}
const StoryAgentMiniAppSummaryBaseSchema = z.object({
  instanceId: z.string().trim().min(1).max(160),
  appId: MiniAppIdSchema,
  storyId: z.string().trim().min(1).max(160).optional(),
  name: MiniAppRecordSchema.shape.name,
  description: MiniAppRecordSchema.shape.description.optional(),
  revision: z.number().int().positive(),
  status: MiniAppStatusSchema,
  frontendDigest: MiniAppArtifactDigestSchema,
  instanceDigest: MiniAppArtifactDigestSchema.optional(),
  updatedAt: z.string().datetime({ offset: true }),
}).strict();
export const StoryAgentMiniAppSummarySchema = StoryAgentMiniAppSummaryBaseSchema;
export const StoryAgentMiniAppListResultSchema = z.object({
  apps: z.array(StoryAgentMiniAppSummarySchema).max(100),
  pagination: StoryAgentPaginationSchema,
}).strict();
export const StoryAgentMiniAppResultSchema = StoryAgentMiniAppSummarySchema;
export type StoryAgentMiniAppListResult = z.infer<typeof StoryAgentMiniAppListResultSchema>;
export type StoryAgentMiniAppResult = z.infer<typeof StoryAgentMiniAppResultSchema>;

export const STORY_AGENT_TOOL_SCHEMAS = {
  story_list_content: { input: StoryAgentContentListInputSchema, output: StoryAgentContentListResultSchema },
  story_get_content: { input: StoryContentGetInputSchema, output: StoryAgentContentGetResultSchema },
  story_set_content: { input: StoryContentSetInputSchema, output: StoryAgentContentSetResultSchema },
  story_delete_content: { input: StoryContentDeleteInputSchema, output: StoryAgentDeleteResultSchema },
  story_list_actions: { input: StoryAgentActionListInputSchema, output: StoryAgentActionListResultSchema },
  story_run_action: { input: StoryAgentActionRunInputSchema, output: StoryAgentActionRunResultSchema },
  story_list_automations: { input: StoryAgentAutomationListInputSchema, output: StoryAgentAutomationListResultSchema },
  story_create_automation: { input: StoryAgentAutomationCreateInputSchema, output: StoryAgentAutomationStatusSchema },
  story_update_automation: { input: StoryAgentAutomationUpdateInputSchema, output: StoryAgentAutomationStatusSchema },
  story_delete_automation: { input: StoryAgentAutomationDeleteInputSchema, output: StoryAgentDeleteResultSchema },
  story_run_automation: { input: StoryAgentAutomationRunInputSchema, output: StoryAgentAutomationRunSchema },
  story_list_automation_runs: { input: StoryAgentAutomationRunsInputSchema, output: StoryAgentAutomationRunsResultSchema },
  story_list_ai_sessions: { input: StoryAgentAiSessionListInputSchema, output: StoryAgentAiSessionListResultSchema },
  story_get_ai_session: { input: StoryAgentAiSessionGetInputSchema, output: StoryAgentAiSessionGetResultSchema },
  story_get_ai_session_turn: { input: StoryAgentAiSessionTurnInputSchema, output: StoryAgentAiSessionTurnResultSchema },
  story_request_decision: { input: StoryAgentDecisionRequestInputSchema, output: StoryAgentDecisionRequestResultSchema },
  mini_app_list: { input: StoryAgentMiniAppListInputSchema, output: StoryAgentMiniAppListResultSchema },
  mini_app_create: { input: StoryAgentMiniAppCreateInputSchema, output: StoryAgentMiniAppResultSchema },
  mini_app_update: { input: StoryAgentMiniAppUpdateInputSchema, output: StoryAgentMiniAppResultSchema },
} satisfies Record<StoryAgentToolName, { input: z.ZodType; output: z.ZodType }>;

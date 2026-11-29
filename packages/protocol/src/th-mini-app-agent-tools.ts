import { z } from "zod";
import {
  ThMiniAppArtifactDigestSchema,
  ThMiniAppIdSchema,
  ThMiniAppRecordSchema,
  ThMiniAppStatusSchema,
} from "./th-mini-app-internal.ts";
import {
  ThMiniAppDebugAccessInputSchema,
  ThMiniAppDebugAccessToolOutputSchema,
} from "./th-mini-app-debug.ts";
import { StoryIdSchema } from "./story-id.ts";
import {
  StoryAgentPageInputSchema,
  StoryAgentPaginationSchema,
} from "./story-agent-tools.ts";

/** Instance-scoped th-mini-app tools; they do not depend on a Story assignment. */
export const TH_MINI_APP_AGENT_TOOL_NAMES = [
  "th_mini_app_list",
  "th_mini_app_create",
  "th_mini_app_update",
  "th_mini_app_debug_access",
] as const;

export const ThMiniAppAgentToolNameSchema = z.enum(TH_MINI_APP_AGENT_TOOL_NAMES);
export type ThMiniAppAgentToolName = z.infer<typeof ThMiniAppAgentToolNameSchema>;

export const TH_MINI_APP_AGENT_TOOL_NAME_SET = new Set<ThMiniAppAgentToolName>(TH_MINI_APP_AGENT_TOOL_NAMES);

export function isThMiniAppAgentToolName(tool: string): tool is ThMiniAppAgentToolName {
  return TH_MINI_APP_AGENT_TOOL_NAME_SET.has(tool as ThMiniAppAgentToolName);
}

export const TH_MINI_APP_AGENT_READ_ONLY_TOOLS = new Set<ThMiniAppAgentToolName>([
  "th_mini_app_list",
]);

export const TH_MINI_APP_AGENT_TOOL_DESCRIPTIONS: Record<ThMiniAppAgentToolName, string> = {
  th_mini_app_list: "List every TH Mini App owned by the current controlled instance, including Apps bound to a Story.",
  th_mini_app_create: "Create an instance TH Mini App from a project directory containing th-mini-app.json, frontend/, and an optional backend/ inside the current AI Session workspace. Pass storyId only when the App should be bound to that Story.",
  th_mini_app_update: "Replace an active TH Mini App from a project directory containing th-mini-app.json, frontend/, and an optional backend/. expectedRevision must match the current App revision. Pass storyId to bind it, null to detach it, or omit it to keep the current binding.",
  th_mini_app_debug_access: "Open or reuse the current TH Mini App in an Electron debugging webview and return a controlled CDP WebSocket access for that exact App revision. Start with appId and expectedRevision, or pass requestRef from a pending response to check the same request. Calls fail explicitly when no capable Electron host is available; they never fall back to iframe or browser debugging. The ready result contains requestRef, debugSessionRef, targetRef, appId, revision, cdpWebSocketUrl, token, expiresAt, protocolVersion, and profile. Pending returns requestRef, expiresAt, and message; failures return status, code, message, and optional requestRef/retryable.",
};

const ThMiniAppAgentToolResolutionConsumerSchema = z.object({
  enabledTools: z.array(z.string()).max(100),
}).strip();

export const ThMiniAppAgentToolResolutionSchema = z.object({
  enabledTools: z.array(ThMiniAppAgentToolNameSchema).max(TH_MINI_APP_AGENT_TOOL_NAMES.length),
}).strict();
export type ThMiniAppAgentToolResolution = z.infer<typeof ThMiniAppAgentToolResolutionSchema>;

export function sanitizeThMiniAppAgentToolResolution(input: unknown): ThMiniAppAgentToolResolution {
  const parsed = ThMiniAppAgentToolResolutionConsumerSchema.parse(input);
  return ThMiniAppAgentToolResolutionSchema.parse({
    enabledTools: [...new Set(parsed.enabledTools)].filter(
      (name): name is ThMiniAppAgentToolName => ThMiniAppAgentToolNameSchema.safeParse(name).success,
    ),
  });
}

export const ThMiniAppAgentListInputSchema = StoryAgentPageInputSchema;
export const ThMiniAppAgentCreateInputSchema = z.object({
  projectPath: z.string().trim().min(1).max(4096),
  storyId: StoryIdSchema.optional(),
}).strict();
export const ThMiniAppAgentUpdateInputSchema = z.object({
  appId: ThMiniAppIdSchema,
  expectedRevision: z.number().int().positive(),
  projectPath: z.string().trim().min(1).max(4096),
  storyId: StoryIdSchema.nullable().optional(),
}).strict();

export const ThMiniAppAgentSummarySchema = z.object({
  instanceId: z.string().trim().min(1).max(160),
  appId: ThMiniAppIdSchema,
  storyId: z.string().trim().min(1).max(160).optional(),
  name: ThMiniAppRecordSchema.shape.name,
  description: ThMiniAppRecordSchema.shape.description.optional(),
  revision: z.number().int().positive(),
  status: ThMiniAppStatusSchema,
  frontendDigest: ThMiniAppArtifactDigestSchema,
  backendDigest: ThMiniAppArtifactDigestSchema.optional(),
  updatedAt: z.string().datetime({ offset: true }),
}).strict();

export const ThMiniAppAgentListResultSchema = z.object({
  apps: z.array(ThMiniAppAgentSummarySchema).max(100),
  pagination: StoryAgentPaginationSchema,
}).strict();
export const ThMiniAppAgentResultSchema = ThMiniAppAgentSummarySchema;

export type ThMiniAppAgentListResult = z.infer<typeof ThMiniAppAgentListResultSchema>;
export type ThMiniAppAgentResult = z.infer<typeof ThMiniAppAgentResultSchema>;

export const TH_MINI_APP_AGENT_TOOL_SCHEMAS = {
  th_mini_app_list: { input: ThMiniAppAgentListInputSchema, output: ThMiniAppAgentListResultSchema },
  th_mini_app_create: { input: ThMiniAppAgentCreateInputSchema, output: ThMiniAppAgentResultSchema },
  th_mini_app_update: { input: ThMiniAppAgentUpdateInputSchema, output: ThMiniAppAgentResultSchema },
  th_mini_app_debug_access: { input: ThMiniAppDebugAccessInputSchema, output: ThMiniAppDebugAccessToolOutputSchema },
} satisfies Record<ThMiniAppAgentToolName, { input: z.ZodType; output: z.ZodType }>;

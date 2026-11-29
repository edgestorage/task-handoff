import { z } from "zod";
import {
  MiniAppArtifactDigestSchema,
  MiniAppIdSchema,
  MiniAppRecordSchema,
  MiniAppStatusSchema,
} from "./mini-app-internal.ts";
import {
  MiniAppDebugAccessInputSchema,
  MiniAppDebugAccessToolOutputSchema,
} from "./mini-app-debug.ts";
import { StoryIdSchema } from "./story-id.ts";
import {
  StoryAgentPageInputSchema,
  StoryAgentPaginationSchema,
} from "./story-agent-tools.ts";

/** Instance-scoped mini-app tools; they do not depend on a Story assignment. */
export const MINI_APP_AGENT_TOOL_NAMES = [
  "mini_app_list",
  "mini_app_create",
  "mini_app_update",
  "mini_app_debug_access",
] as const;

export const MiniAppAgentToolNameSchema = z.enum(MINI_APP_AGENT_TOOL_NAMES);
export type MiniAppAgentToolName = z.infer<typeof MiniAppAgentToolNameSchema>;

export const MINI_APP_AGENT_TOOL_NAME_SET = new Set<MiniAppAgentToolName>(MINI_APP_AGENT_TOOL_NAMES);

export function isMiniAppAgentToolName(tool: string): tool is MiniAppAgentToolName {
  return MINI_APP_AGENT_TOOL_NAME_SET.has(tool as MiniAppAgentToolName);
}

export const MINI_APP_AGENT_READ_ONLY_TOOLS = new Set<MiniAppAgentToolName>([
  "mini_app_list",
]);

export const MINI_APP_AGENT_TOOL_DESCRIPTIONS: Record<MiniAppAgentToolName, string> = {
  mini_app_list: "List every mini app owned by the current controlled instance, including Apps bound to a Story.",
  mini_app_create: "Create an instance mini app from a project directory containing mini-app.json, frontend/, and an optional backend/ inside the current AI Session workspace. Pass storyId only when the App should be bound to that Story.",
  mini_app_update: "Replace an active mini app from a project directory containing mini-app.json, frontend/, and an optional backend/. expectedRevision must match the current App revision. Pass storyId to bind it, null to detach it, or omit it to keep the current binding.",
  mini_app_debug_access: "Open or reuse the current mini app in an Electron debugging webview and return a controlled CDP WebSocket access for that exact App revision. Start with appId and expectedRevision, or pass requestRef from a pending response to check the same request. Calls fail explicitly when no capable Electron host is available; they never fall back to iframe or browser debugging. The ready result contains requestRef, debugSessionRef, targetRef, appId, revision, cdpWebSocketUrl, token, expiresAt, protocolVersion, and profile. Pending returns requestRef, expiresAt, and message; failures return status, code, message, and optional requestRef/retryable.",
};

const MiniAppAgentToolResolutionConsumerSchema = z.object({
  enabledTools: z.array(z.string()).max(100),
}).strip();

export const MiniAppAgentToolResolutionSchema = z.object({
  enabledTools: z.array(MiniAppAgentToolNameSchema).max(MINI_APP_AGENT_TOOL_NAMES.length),
}).strict();
export type MiniAppAgentToolResolution = z.infer<typeof MiniAppAgentToolResolutionSchema>;

export function sanitizeMiniAppAgentToolResolution(input: unknown): MiniAppAgentToolResolution {
  const parsed = MiniAppAgentToolResolutionConsumerSchema.parse(input);
  return MiniAppAgentToolResolutionSchema.parse({
    enabledTools: [...new Set(parsed.enabledTools)].filter(
      (name): name is MiniAppAgentToolName => MiniAppAgentToolNameSchema.safeParse(name).success,
    ),
  });
}

export const MiniAppAgentListInputSchema = StoryAgentPageInputSchema;
export const MiniAppAgentCreateInputSchema = z.object({
  projectPath: z.string().trim().min(1).max(4096),
  storyId: StoryIdSchema.optional(),
}).strict();
export const MiniAppAgentUpdateInputSchema = z.object({
  appId: MiniAppIdSchema,
  expectedRevision: z.number().int().positive(),
  projectPath: z.string().trim().min(1).max(4096),
  storyId: StoryIdSchema.nullable().optional(),
}).strict();

export const MiniAppAgentSummarySchema = z.object({
  instanceId: z.string().trim().min(1).max(160),
  appId: MiniAppIdSchema,
  storyId: z.string().trim().min(1).max(160).optional(),
  name: MiniAppRecordSchema.shape.name,
  description: MiniAppRecordSchema.shape.description.optional(),
  revision: z.number().int().positive(),
  status: MiniAppStatusSchema,
  frontendDigest: MiniAppArtifactDigestSchema,
  backendDigest: MiniAppArtifactDigestSchema.optional(),
  updatedAt: z.string().datetime({ offset: true }),
}).strict();

export const MiniAppAgentListResultSchema = z.object({
  apps: z.array(MiniAppAgentSummarySchema).max(100),
  pagination: StoryAgentPaginationSchema,
}).strict();
export const MiniAppAgentResultSchema = MiniAppAgentSummarySchema;

export type MiniAppAgentListResult = z.infer<typeof MiniAppAgentListResultSchema>;
export type MiniAppAgentResult = z.infer<typeof MiniAppAgentResultSchema>;

export const MINI_APP_AGENT_TOOL_SCHEMAS = {
  mini_app_list: { input: MiniAppAgentListInputSchema, output: MiniAppAgentListResultSchema },
  mini_app_create: { input: MiniAppAgentCreateInputSchema, output: MiniAppAgentResultSchema },
  mini_app_update: { input: MiniAppAgentUpdateInputSchema, output: MiniAppAgentResultSchema },
  mini_app_debug_access: { input: MiniAppDebugAccessInputSchema, output: MiniAppDebugAccessToolOutputSchema },
} satisfies Record<MiniAppAgentToolName, { input: z.ZodType; output: z.ZodType }>;

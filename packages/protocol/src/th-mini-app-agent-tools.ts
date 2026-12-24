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
import {
  ThMiniAppAgentCallInputSchema,
  ThMiniAppAgentCloseInputSchema,
  ThMiniAppAgentCloseResultSchema,
  ThMiniAppAgentDescribeInputSchema,
  ThMiniAppAgentDescribeResultSchema,
  ThMiniAppAgentPresentInputSchema,
  ThMiniAppAgentPresentResultSchema,
  ThMiniAppToolCallResultSchema,
} from "./th-mini-app-widget.ts";
import { StoryIdSchema } from "./story-id.ts";
import {
  StoryAgentPageInputSchema,
  StoryAgentPaginationSchema,
} from "./story-agent-tools.ts";

/** Instance-scoped th-mini-app tools; they do not depend on a Story assignment. */
export const TH_MINI_APP_AGENT_TOOL_NAMES = [
  "th_mini_app_list",
  "th_mini_app_describe",
  "th_mini_app_present",
  "th_mini_app_call",
  "th_mini_app_close",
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
  "th_mini_app_describe",
]);

export const TH_MINI_APP_AGENT_TOOL_DESCRIPTIONS: Record<ThMiniAppAgentToolName, string> = {
  th_mini_app_list: "Find existing TH Mini Apps on this instance, including apps bound to a Story. Browse pages for the appId, current revision and supported surfaces (tab or widget) without opening an app.",
  th_mini_app_describe: "Inspect a TH Mini App by appId without opening it. Returns the current revision and declared tools with exact names, inputSchema and annotations.readOnlyHint. Use these to prepare th_mini_app_call.",
  th_mini_app_present: "Open a TH Mini App as an interactive Widget in this AI Session without running an app tool. Requires the widget surface and replaces any current Widget. Tab-only apps cannot be presented here.",
  th_mini_app_call: "Run a TH Mini App's declared frontend or backend tool. Pass the name and arguments from th_mini_app_describe. The host derives read/write mode from the current revision and shows the Widget when supported, even for reads. Check isError before using structuredContent.",
  th_mini_app_close: "Dismiss the active TH Mini App Widget in this AI Session. No appId is needed. This does not delete the app or close Widgets in other sessions.",
  th_mini_app_create: "Create a new TH Mini App from a runtime project directory containing th-mini-app.json, frontend/ and optional backend/. Story binding is optional. Returns appId and revision; use th_mini_app_update for later changes.",
  th_mini_app_update: "Replace an active TH Mini App from a complete runtime project directory, not a patch. Pass its current revision as expectedRevision. On conflict, inspect the latest revision before retrying. Omit storyId to preserve the binding or pass null to detach.",
  th_mini_app_debug_access: "Debug a TH Mini App in an Electron webview via CDP. Start with appId and expectedRevision; if pending, continue with requestRef alone. Ready returns cdpWebSocketUrl, token and expiresAt for that revision. No browser tab or iframe fallback.",
};

const ThMiniAppAgentToolResolutionConsumerSchema = z.object({
  enabledTools: z.array(z.string()).max(100),
}).strip();

export const ThMiniAppAgentToolResolutionSchema = z.object({
  enabledTools: z.array(ThMiniAppAgentToolNameSchema).max(TH_MINI_APP_AGENT_TOOL_NAMES.length),
});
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
const ThMiniAppProjectPathSchema = z.string().trim().min(1).max(4096).describe("Runtime directory with th-mini-app.json, frontend/ and optional backend/. Relative to Session cwd unless absolute.");
export const ThMiniAppAgentCreateInputSchema = z.object({
  projectPath: ThMiniAppProjectPathSchema,
  storyId: StoryIdSchema.optional().describe("Omit to create without a Story binding."),
});
export const ThMiniAppAgentUpdateInputSchema = z.object({
  appId: ThMiniAppIdSchema,
  expectedRevision: z.number().int().positive().describe("Current revision from the app list or last write."),
  projectPath: ThMiniAppProjectPathSchema,
  storyId: StoryIdSchema.nullable().optional().describe("Omit to keep the binding, pass null to detach, or provide a Story id to bind."),
});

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
  surfaces: z.array(z.enum(["tab", "widget"])).min(1).max(2).optional(),
  agentToolCount: z.number().int().nonnegative().optional(),
});

export const ThMiniAppAgentListResultSchema = z.object({
  apps: z.array(ThMiniAppAgentSummarySchema).max(100),
  pagination: StoryAgentPaginationSchema,
});
export const ThMiniAppAgentResultSchema = ThMiniAppAgentSummarySchema;

export type ThMiniAppAgentListResult = z.infer<typeof ThMiniAppAgentListResultSchema>;
export type ThMiniAppAgentResult = z.infer<typeof ThMiniAppAgentResultSchema>;

export const TH_MINI_APP_AGENT_TOOL_SCHEMAS = {
  th_mini_app_list: { input: ThMiniAppAgentListInputSchema, output: ThMiniAppAgentListResultSchema },
  th_mini_app_describe: { input: ThMiniAppAgentDescribeInputSchema, output: ThMiniAppAgentDescribeResultSchema },
  th_mini_app_present: { input: ThMiniAppAgentPresentInputSchema, output: ThMiniAppAgentPresentResultSchema },
  th_mini_app_call: { input: ThMiniAppAgentCallInputSchema, output: ThMiniAppToolCallResultSchema },
  th_mini_app_close: { input: ThMiniAppAgentCloseInputSchema, output: ThMiniAppAgentCloseResultSchema },
  th_mini_app_create: { input: ThMiniAppAgentCreateInputSchema, output: ThMiniAppAgentResultSchema },
  th_mini_app_update: { input: ThMiniAppAgentUpdateInputSchema, output: ThMiniAppAgentResultSchema },
  th_mini_app_debug_access: { input: ThMiniAppDebugAccessInputSchema, output: ThMiniAppDebugAccessToolOutputSchema },
} satisfies Record<ThMiniAppAgentToolName, { input: z.ZodType; output: z.ZodType }>;

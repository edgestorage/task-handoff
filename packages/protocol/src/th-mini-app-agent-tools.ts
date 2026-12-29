import { z } from "zod";
import {
  ThMiniAppArtifactDigestSchema,
  ThMiniAppIdSchema,
  ThMiniAppRecordSchema,
  ThMiniAppStatusSchema,
  ThMiniAppRetentionSchema,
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
  "th_mini_app_save",
  "th_mini_app_checkout",
  "th_mini_app_fork",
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
  th_mini_app_list: "Find existing TH Apps on this instance, including apps bound to a Story. Browse pages for the appId, current revision and supported surfaces (tab or widget) without opening an app.",
  th_mini_app_describe: "Inspect a TH App by appId without opening it. Returns the current revision and declared tools with exact names, inputSchema and annotations.readOnlyHint. Use these to prepare th_mini_app_call.",
  th_mini_app_present: "Open a TH App as an interactive Widget in this AI Session without running an app tool. Requires the widget surface and replaces any current Widget. Tab-only apps cannot be presented here.",
  th_mini_app_call: "Run a TH App's declared frontend or backend tool. Pass the name and arguments from th_mini_app_describe. The host derives read/write mode from the current revision and shows the Widget when supported, even for reads. Check isError before using structuredContent.",
  th_mini_app_close: "Dismiss the active TH App Widget in this AI Session. No appId is needed. This does not delete the app or close Widgets in other sessions.",
  th_mini_app_create: "Create a TH App from a project with thapp.json, frontend/ and optional backend/. Defaults to temporary history. Use saved for tools the user wants to keep.",
  th_mini_app_save: "Keep a temporary app and its project files without changing its identity or content revision.",
  th_mini_app_checkout: "Copy a managed project into a new directory under the session working directory. Edit the copy, then use th_mini_app_update.",
  th_mini_app_fork: "Create an independent saved local copy without private data or store ownership. Prefer this for customizing store apps.",
  th_mini_app_update: "Replace an active TH App from a complete runtime project directory, not a patch. Pass its current revision as expectedRevision. On conflict, inspect the latest revision before retrying. Omit storyId to preserve the binding or pass null to detach.",
  th_mini_app_debug_access: "Debug a TH App in an Electron webview via CDP. Start with appId and expectedRevision; if pending, continue with requestRef alone. Ready returns cdpWebSocketUrl, token and expiresAt for that revision. No browser tab or iframe fallback.",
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

export const ThMiniAppAgentListInputSchema = StoryAgentPageInputSchema.extend({
  retention: ThMiniAppRetentionSchema.optional(),
  source: z.enum(["local", "store"]).optional(),
});
export const ThMiniAppAgentRevisionInputSchema = z.object({
  appId: ThMiniAppIdSchema,
  expectedRevision: z.number().int().positive(),
});
export const ThMiniAppAgentCheckoutResultSchema = z.object({ projectPath: z.string().min(1) });
const ThMiniAppProjectPathSchema = z.string().trim().min(1).max(4096).describe("Runtime directory with thapp.json, frontend/ and optional backend/. Relative to Session cwd unless absolute. Optional icon: frontend/assets/icon.png. Declare top-level tools with implementation frontend (Widget: window.thapp.tools.register) or backend (same-name backend.methods entry; export registerTools(tools) and call tools.register). window.thapp exposes app, backend, tools and session. Declare host.permissions for session.read, session.send and additionally session.steer for steering. Sending requires user confirmation.");
export const ThMiniAppAgentCreateInputSchema = z.object({
  retention: ThMiniAppRetentionSchema.optional(),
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
  retention: ThMiniAppRetentionSchema,
  source: z.enum(["local", "store"]),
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
  th_mini_app_save: { input: ThMiniAppAgentRevisionInputSchema, output: ThMiniAppAgentResultSchema },
  th_mini_app_checkout: { input: ThMiniAppAgentRevisionInputSchema, output: ThMiniAppAgentCheckoutResultSchema },
  th_mini_app_fork: { input: ThMiniAppAgentRevisionInputSchema, output: ThMiniAppAgentResultSchema },
  th_mini_app_debug_access: { input: ThMiniAppDebugAccessInputSchema, output: ThMiniAppDebugAccessToolOutputSchema },
} satisfies Record<ThMiniAppAgentToolName, { input: z.ZodType; output: z.ZodType }>;

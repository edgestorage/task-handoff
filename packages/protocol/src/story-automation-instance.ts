import { z } from "zod";
import {
  AiAgentKindSchema,
  AiSessionCreateWorkspaceSelectionSchema,
  AiSessionGitSelectionSchema,
  AiSessionEntityModelSelectionSchema,
  AiSessionPermissionModeSchema,
  AiSessionReasoningEffortSchema,
  AiSessionRuntimePathSchema,
} from "./ai-sessions.ts";
import { StoryIdSchema } from "./story-id.ts";
import { ClientRequestIdSchema } from "./client-request-id.ts";

/** Private Node Agent -> controlled instance wire model for Story Automation dispatch. */
export const StoryAutomationInstanceCreateInputSchema = z.object({
  agent: AiAgentKindSchema,
  cwd: AiSessionRuntimePathSchema,
  cwdFolderId: z.string().trim().min(1).max(120).optional(),
  gitSelection: AiSessionGitSelectionSchema.optional(),
  workspaceSelection: AiSessionCreateWorkspaceSelectionSchema.optional(),
  message: z.string().trim().min(1).max(32_000),
  permissionMode: AiSessionPermissionModeSchema.optional(),
  clientRequestId: ClientRequestIdSchema,
  modelSelection: AiSessionEntityModelSelectionSchema.optional(),
  reasoningEffort: AiSessionReasoningEffortSchema.optional(),
  storyId: StoryIdSchema,
  reuseSession: z.object({
    id: z.string().trim().min(1).max(120),
    whenBusy: z.enum(["skip", "queue"]),
  }).optional(),
}).refine((value) => !(value.gitSelection && value.workspaceSelection), {
  message: "gitSelection and workspaceSelection are mutually exclusive.",
  path: ["workspaceSelection"],
});

export const StoryAutomationInstanceCreateResultSchema = z.object({
  disposition: z.enum(["created", "already-created", "reused"]),
  aiSessionId: z.string().trim().min(1).max(120),
});

export type StoryAutomationInstanceCreateInput = z.infer<typeof StoryAutomationInstanceCreateInputSchema>;
export type StoryAutomationInstanceCreateResult = z.infer<typeof StoryAutomationInstanceCreateResultSchema>;

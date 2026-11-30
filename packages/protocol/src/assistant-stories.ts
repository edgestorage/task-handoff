import { z } from "zod";
import { StoryIdSchema } from "./story-id.ts";
import { StorySchema } from "./stories.ts";

/**
 * Version of the Node Agent <-> Control Plane assistant Story boundary.
 * Assistant state is deliberately additive to the base Story model so N-1
 * consumers continue parsing the Story as an ordinary Story.
 */
export const ASSISTANT_STORY_PROTOCOL_VERSION = "2026-11-29";

/** Persisted English title owned by the product; clients localize the assistant label independently. */
export const ASSISTANT_STORY_TITLE = "TH Assistant";

const NodeIdSchema = z.string().trim().min(1).max(120);
const InstanceIdSchema = z.string().trim().min(1).max(120);
const FolderIdSchema = z.string().trim().min(1).max(120);
const TimestampSchema = z.string().datetime();

export const AssistantStoryRevisionSchema = z.number().int().min(1);

export const AssistantStoryWorkspaceSchema = z.object({
  targetInstanceId: InstanceIdSchema,
  cwdFolderId: FolderIdSchema,
}).strict();

export const AssistantStorySchema = z.object({
  storyId: StoryIdSchema,
  targetInstanceId: InstanceIdSchema,
  cwdFolderId: FolderIdSchema,
  hiddenAt: TimestampSchema.optional(),
  revision: AssistantStoryRevisionSchema,
  createdAt: TimestampSchema,
  updatedAt: TimestampSchema,
}).strict();

export const AssistantStorySnapshotSchema = z.object({
  protocolVersion: z.literal(ASSISTANT_STORY_PROTOCOL_VERSION),
  nodeId: NodeIdSchema,
  story: StorySchema,
  assistant: AssistantStorySchema,
}).strict();

export const AssistantStoryWorkspaceUpdateInputSchema = z.object({
  expectedRevision: AssistantStoryRevisionSchema,
  targetInstanceId: InstanceIdSchema,
  /** The dedicated assistant folder is immutable; this identifies the existing binding. */
  cwdFolderId: FolderIdSchema,
}).strict();

export const AssistantStoryVisibilityInputSchema = z.object({
  expectedRevision: AssistantStoryRevisionSchema,
}).strict();

export const AssistantStoryChangedEventType = "assistant-story.changed";

export const AssistantStoryChangedEventSchema = z.object({
  storyId: StoryIdSchema,
  nodeId: NodeIdSchema,
  change: z.enum(["created", "workspace-updated", "hidden", "shown"]),
  revision: AssistantStoryRevisionSchema,
}).strict();

export const AssistantStoryExecutionPolicySchema = z.discriminatedUnion("assistant", [
  z.object({
    assistant: z.literal(false),
  }).strict(),
  z.object({
    assistant: z.literal(true),
    protocolVersion: z.literal(ASSISTANT_STORY_PROTOCOL_VERSION),
    storyId: StoryIdSchema,
    nodeId: NodeIdSchema,
    targetInstanceId: InstanceIdSchema,
    cwdFolderId: FolderIdSchema,
    runtimeCwd: z.string().trim().min(1).max(4096),
    revision: AssistantStoryRevisionSchema,
  }).strict(),
]);

const AssistantStoryExecutionPolicyConsumerSchema = z.discriminatedUnion("assistant", [
  z.object({
    assistant: z.literal(false),
  }).strip(),
  z.object({
    assistant: z.literal(true),
    protocolVersion: z.literal(ASSISTANT_STORY_PROTOCOL_VERSION),
    storyId: StoryIdSchema,
    nodeId: NodeIdSchema,
    targetInstanceId: InstanceIdSchema,
    cwdFolderId: FolderIdSchema,
    runtimeCwd: z.string().trim().min(1).max(4096),
    revision: AssistantStoryRevisionSchema,
  }).strip(),
]);

export type AssistantStoryRevision = z.infer<typeof AssistantStoryRevisionSchema>;
export type AssistantStoryWorkspace = z.infer<typeof AssistantStoryWorkspaceSchema>;
export type AssistantStory = z.infer<typeof AssistantStorySchema>;
export type AssistantStorySnapshot = z.infer<typeof AssistantStorySnapshotSchema>;
export type AssistantStoryWorkspaceUpdateInput = z.infer<typeof AssistantStoryWorkspaceUpdateInputSchema>;
export type AssistantStoryVisibilityInput = z.infer<typeof AssistantStoryVisibilityInputSchema>;
export type AssistantStoryChangedEvent = z.infer<typeof AssistantStoryChangedEventSchema>;
export type AssistantStoryExecutionPolicy = z.infer<typeof AssistantStoryExecutionPolicySchema>;

const AssistantStoryConsumerSchema = AssistantStorySchema.strip();
const AssistantStorySnapshotConsumerSchema = z.object({
  protocolVersion: z.literal(ASSISTANT_STORY_PROTOCOL_VERSION),
  nodeId: NodeIdSchema,
  story: StorySchema.strip(),
  assistant: AssistantStoryConsumerSchema,
}).strip();

export function sanitizeAssistantStory(input: unknown) {
  return AssistantStoryConsumerSchema.parse(input);
}

export function sanitizeAssistantStorySnapshot(input: unknown) {
  return AssistantStorySnapshotConsumerSchema.parse(input);
}

export function sanitizeAssistantStoryChangedEvent(input: unknown) {
  return AssistantStoryChangedEventSchema.strip().parse(input);
}

export function sanitizeAssistantStoryExecutionPolicy(input: unknown) {
  return AssistantStoryExecutionPolicyConsumerSchema.parse(input);
}

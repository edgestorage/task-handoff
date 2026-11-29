import { z } from "zod";
import {
  AssistantStorySnapshotSchema,
  sanitizeAssistantStorySnapshot,
} from "./assistant-stories.ts";

/**
 * Control Plane projection of its own Node Agent's default assistant.
 * Remote assistants are intentionally not representable here.
 */
export const LocalAssistantStoryUnavailableReasonSchema = z.enum([
  "local-node-missing",
  "local-node-offline",
  "unsupported",
  "request-failed",
]);

export const LocalAssistantStoryEntrySchema = z.discriminatedUnion("status", [
  z.object({
    status: z.literal("available"),
    snapshot: AssistantStorySnapshotSchema,
  }).strict(),
  z.object({
    status: z.literal("unavailable"),
    reason: LocalAssistantStoryUnavailableReasonSchema,
    nodeId: z.string().trim().min(1).max(120).optional(),
  }).strict(),
]);

const LocalAssistantStoryEntryConsumerSchema = z.discriminatedUnion("status", [
  z.object({
    status: z.literal("available"),
    snapshot: z.unknown(),
  }).strip(),
  z.object({
    status: z.literal("unavailable"),
    reason: LocalAssistantStoryUnavailableReasonSchema,
    nodeId: z.string().trim().min(1).max(120).optional(),
  }).strip(),
]);

/** Control Plane clients ignore additive fields while retaining the declared local-entry contract. */
export function sanitizeLocalAssistantStoryEntry(input: unknown): LocalAssistantStoryEntry {
  const entry = LocalAssistantStoryEntryConsumerSchema.parse(input);
  if (entry.status === "available") {
    return {
      status: "available",
      snapshot: sanitizeAssistantStorySnapshot(entry.snapshot),
    };
  }
  return entry.nodeId === undefined
    ? { status: "unavailable", reason: entry.reason }
    : { status: "unavailable", reason: entry.reason, nodeId: entry.nodeId };
}

export const LocalAssistantStoryWorkspaceUpdateInputSchema = z.object({
  expectedRevision: z.number().int().min(1),
  targetInstanceId: z.string().trim().min(1).max(120),
  cwdFolderId: z.string().trim().min(1).max(120),
}).strict();

export const LocalAssistantStoryVisibilityInputSchema = z.object({
  expectedRevision: z.number().int().min(1),
}).strict();

export type LocalAssistantStoryUnavailableReason = z.infer<typeof LocalAssistantStoryUnavailableReasonSchema>;
export type LocalAssistantStoryEntry = z.infer<typeof LocalAssistantStoryEntrySchema>;
export type LocalAssistantStoryWorkspaceUpdateInput = z.infer<typeof LocalAssistantStoryWorkspaceUpdateInputSchema>;
export type LocalAssistantStoryVisibilityInput = z.infer<typeof LocalAssistantStoryVisibilityInputSchema>;

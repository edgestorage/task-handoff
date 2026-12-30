import { z } from "zod";
import { DateTimeStringSchema, NonEmptyTrimmedTextSchema, TrimmedTextSchema } from "./internal/text-schemas.ts";
import { ClientRequestIdSchema, OptionalClientRequestIdSchema } from "./client-request-id.ts";
import { StoryIdSchema } from "./story-id.ts";
import { EmbeddedBrowserPageHostSchema } from "./embedded-browser-control.ts";

export const AI_SESSION_MAX_MESSAGE_ATTACHMENTS = 6;
export const AI_SESSION_MAX_REFERENCES = 20;
export const AI_SESSION_MAX_MENTION_SPANS = 100;
export const AI_SESSION_MESSAGE_TRIGGER_NAME_MAX_LENGTH = 160;
export const AI_SESSION_MESSAGE_TRIGGER_EVENT_SUMMARY_MAX_LENGTH = 1000;
// Compatibility for v0.0.65 and mobile-v0.0.24: their strict user message readers only accept the legacy shape.
export const AI_SESSION_MENTIONS_HEADER = "x-task-handoff-ai-session-mentions";
export const AI_SESSION_RESOURCE_MENTIONS_HEADER = "x-task-handoff-ai-session-resource-mentions";
export const AI_SESSION_RESOURCE_MENTIONS_QUERY_PARAM = "resourceMentions";
export const AI_SESSION_BROWSER_TARGET_MENTIONS_HEADER = "x-task-handoff-ai-session-browser-target-mentions";
export const AI_SESSION_BROWSER_TARGET_MENTIONS_QUERY_PARAM = "browserTargetMentions";
// Compatibility for v0.0.80: resource-aware clients still reject instance references.
export const AI_SESSION_INSTANCE_MENTIONS_HEADER = "x-task-handoff-ai-session-instance-mentions";
export const AI_SESSION_RESOURCE_MENTION_MAX_CANDIDATES = 100;
export const AI_SESSION_BROWSER_TARGET_MENTION_MAX_CANDIDATES = 100;
export const AI_SESSION_BROWSER_TARGET_MENTION_DESCRIPTION_MAX_LENGTH = 1000;
export const AI_SESSION_RESOURCE_MENTION_DESCRIPTION_MAX_LENGTH = 1000;
export const AI_SESSION_RESOURCE_MENTION_SUMMARY_MAX_LENGTH = 1000;
export const AI_SESSION_TERMINAL_SNAPSHOT_DEFAULT_TAIL_LINES = 200;
export const AI_SESSION_TERMINAL_SNAPSHOT_MAX_TAIL_LINES = 2000;
export const AI_SESSION_TERMINAL_SNAPSHOT_MAX_BYTES = 256 * 1024;
export const AI_SESSION_MAX_ATTACHMENT_BYTES = 20 * 1024 * 1024;
export const AI_SESSION_MAX_INLINE_FILE_BYTES = 500 * 1024;
export const AI_SESSION_DEFAULT_MAX_FILE_ATTACHMENT_BYTES = AI_SESSION_MAX_INLINE_FILE_BYTES;
export const AI_SESSION_MAX_CONFIGURABLE_FILE_ATTACHMENT_BYTES = AI_SESSION_MAX_ATTACHMENT_BYTES;
export const AI_SESSION_MAX_MESSAGE_ATTACHMENT_BYTES = 40 * 1024 * 1024;
export const AI_SESSION_ATTACHMENT_UPLOAD_BODY_LIMIT = AI_SESSION_MAX_ATTACHMENT_BYTES + 1024 * 1024;
export const AI_SESSION_ATTACHMENT_DRAFT_STREAM_CHUNK_BYTES = 256 * 1024;
export const AI_SESSION_ATTACHMENT_DRAFT_STREAM_BODY_LIMIT = 2 * AI_SESSION_ATTACHMENT_DRAFT_STREAM_CHUNK_BYTES;
export const AI_SESSION_ATTACHMENT_DRAFT_STREAM_TTL_MS = 10 * 60 * 1000;
export const AiSessionEventTopic = "ai.sessions";
export const AiSessionEventType = {
  Snapshot: "ai-session.snapshot",
  Patch: "ai-session.patch",
  Removed: "ai-session.removed",
  MessageDelta: "ai-session.message-delta",
  TimelineItem: "ai-session.timeline-item",
  TimelineItemDelta: "ai-session.timeline-item-delta",
  SyncRequired: "ai-session.sync-required",
} as const;
export const AI_SESSION_TOMBSTONE_RETENTION_MS = 60 * 60 * 1000;
export const AI_SESSION_DELTA_RETENTION_MS = AI_SESSION_TOMBSTONE_RETENTION_MS;

export const AiAgentKindSchema = NonEmptyTrimmedTextSchema.max(80);

export const AiSessionCreationSourceSchema = z.enum(["app-session", "ai-session"]);

export const AiSessionAttachmentKindSchema = z.enum(["image", "file"]);

const AiSessionAttachmentDraftFields = {
  scopeType: z.enum(["session", "create-request"]),
  scopeId: NonEmptyTrimmedTextSchema.max(160),
  kind: AiSessionAttachmentKindSchema,
  name: NonEmptyTrimmedTextSchema.max(240),
  mime: NonEmptyTrimmedTextSchema.max(120),
};

export const AiSessionAttachmentDraftUploadQuerySchema = z.object({
  ...AiSessionAttachmentDraftFields,
  size: z.coerce.number().int().positive().max(AI_SESSION_MAX_ATTACHMENT_BYTES),
});

export const AiSessionAttachmentDraftStreamIdSchema = z.string().regex(/^cia_[a-f0-9]{24}$/);

export const AiSessionAttachmentDraftStreamCreateInputSchema = z.object({
  attachmentId: AiSessionAttachmentDraftStreamIdSchema,
  ...AiSessionAttachmentDraftFields,
  size: z.number().int().positive().max(AI_SESSION_MAX_ATTACHMENT_BYTES),
});

export const AiSessionAttachmentDraftStreamOffsetQuerySchema = z.object({
  offset: z.coerce.number().int().nonnegative(),
});

export const AiSessionAttachmentDraftStreamOffsetSchema = z.object({
  attachmentId: AiSessionAttachmentDraftStreamIdSchema,
  offset: z.number().int().nonnegative(),
});

export const AiSessionAttachmentDraftSchema = z.object({
  id: AiSessionAttachmentDraftStreamIdSchema,
  kind: AiSessionAttachmentKindSchema,
  name: NonEmptyTrimmedTextSchema.max(240),
  mime: NonEmptyTrimmedTextSchema.max(120),
  size: z.number().int().positive().max(AI_SESSION_MAX_ATTACHMENT_BYTES),
  expiresAt: DateTimeStringSchema,
});

export function isAiSessionInlineImageMime(mime: string) {
  return ["image/bmp", "image/gif", "image/jpeg", "image/png", "image/webp"].includes(mime.split(";", 1)[0]!.trim().toLowerCase());
}

const AiSessionMessageAttachmentBaseSchema = z.object({
  id: NonEmptyTrimmedTextSchema.max(120),
  kind: AiSessionAttachmentKindSchema,
  name: NonEmptyTrimmedTextSchema.max(240),
  mime: NonEmptyTrimmedTextSchema.max(120),
  size: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
});

export const AiSessionConversationAttachmentContentStateSchema = z.enum(["available", "expired", "missing"]);

export const AiSessionConversationAttachmentSchema = AiSessionMessageAttachmentBaseSchema.extend({
  contentState: AiSessionConversationAttachmentContentStateSchema.default("available"),
});

export const AiSessionLifecycleSchema = z.enum([
  "running",
  "waiting",
  "idle",
  "failed",
]);

export const AiSessionPhaseSchema = z.enum([
  "thinking",
  "tool",
  "editing",
  "approval",
  "responding",
  "unknown",
]);

export const AiSessionToolSchema = z
  .object({
    id: NonEmptyTrimmedTextSchema.max(240).optional(),
    kind: NonEmptyTrimmedTextSchema.max(80).optional(),
    name: NonEmptyTrimmedTextSchema.max(120),
    inputPreview: TrimmedTextSchema.max(500).optional(),
    startedAt: DateTimeStringSchema.optional(),
  });

export const AiSessionTimelineActivityStatusSchema = z.enum([
  "running",
  "completed",
  "failed",
  "waiting",
]);

const AiSessionTimelineItemBaseSchema = z.object({
  id: NonEmptyTrimmedTextSchema.max(240),
  turnId: NonEmptyTrimmedTextSchema.max(240),
});

export const AiSessionTimelineUserMessageSchema = AiSessionTimelineItemBaseSchema.extend({
  type: z.literal("user-message"),
  text: z.string(),
  attachments: z.array(AiSessionConversationAttachmentSchema).max(AI_SESSION_MAX_MESSAGE_ATTACHMENTS).optional(),
});

export const AiSessionTimelineAgentMessageSchema = AiSessionTimelineItemBaseSchema.extend({
  type: z.literal("ai-message"),
  text: z.string(),
});

const AiSessionFileChangeTotalsSchema = z.object({
  additions: z.number().int().nonnegative(),
  deletions: z.number().int().nonnegative(),
});

export type AiSessionFileChangeTotals = z.infer<typeof AiSessionFileChangeTotalsSchema>;

export function aiSessionDiffLineCounts(diff: string): AiSessionFileChangeTotals {
  let additions = 0;
  let deletions = 0;
  let inHunk = false;
  for (const line of diff.split("\n")) {
    if (line.startsWith("@@ ")) inHunk = true;
    else if (line.startsWith("diff --git ")) inHunk = false;
    else if (line.startsWith("+") && (inHunk || !line.startsWith("+++ "))) additions++;
    else if (line.startsWith("-") && (inHunk || !line.startsWith("--- "))) deletions++;
  }
  return { additions, deletions };
}

export const AiSessionTimelineActivitySchema = AiSessionTimelineItemBaseSchema.extend({
  type: z.literal("activity"),
  activityKind: NonEmptyTrimmedTextSchema.max(120),
  title: NonEmptyTrimmedTextSchema.max(240),
  status: AiSessionTimelineActivityStatusSchema.optional(),
  summary: z.string().max(4_000).optional(),
  input: z.string().max(100_000).optional(),
  output: z.string().max(1_000_000).optional(),
  outputTruncated: z.boolean().optional(),
  fileChangeTotals: AiSessionFileChangeTotalsSchema.optional(),
  paths: z.array(NonEmptyTrimmedTextSchema.max(4096)).max(500).optional(),
  exitCode: z.number().int().optional(),
  durationMs: z.number().int().nonnegative().optional(),
});

export const AiSessionTimelineItemSchema = z.discriminatedUnion("type", [
  AiSessionTimelineUserMessageSchema,
  AiSessionTimelineAgentMessageSchema,
  AiSessionTimelineActivitySchema,
]);

export const AiSessionTimelineSchema = z.object({
  sessionId: NonEmptyTrimmedTextSchema.max(120),
  providerSessionId: NonEmptyTrimmedTextSchema.max(240),
  items: z.array(AiSessionTimelineItemSchema),
  generatedAt: DateTimeStringSchema,
});

export const AiSessionTurnTimelineSchema = z.object({
  sessionId: NonEmptyTrimmedTextSchema.max(120),
  turnId: NonEmptyTrimmedTextSchema.max(240),
  items: z.array(AiSessionTimelineItemSchema),
  generatedAt: DateTimeStringSchema,
});

export const AI_SESSION_TOOL_ACTIVITY_WINDOW_MAX_ITEMS = 50;

/**
 * Bounded projection for the live tool activity disclosure. The full Turn
 * Timeline remains the authority for "处理过程"; this window only carries the
 * activities after the latest assistant message that the collapsed tool
 * activity count describes.
 */
export const AiSessionToolActivityWindowSchema = z.object({
  sessionId: NonEmptyTrimmedTextSchema.max(120),
  turnId: NonEmptyTrimmedTextSchema.max(240),
  revision: NonEmptyTrimmedTextSchema.max(64),
  boundaryItemId: NonEmptyTrimmedTextSchema.max(240).optional(),
  items: z.array(AiSessionTimelineActivitySchema).max(AI_SESSION_TOOL_ACTIVITY_WINDOW_MAX_ITEMS),
  total: z.number().int().min(0),
  truncated: z.boolean(),
  generatedAt: DateTimeStringSchema,
});

export const AiSessionSubAgentStatusSchema = z.enum([
  "pending-init",
  "running",
  "interrupted",
  "completed",
  "errored",
  "shutdown",
  "not-found",
]);

export const AiSessionSubAgentActivitySchema = z.enum([
  "started",
  "interacted",
  "interrupted",
]);

export const AiSessionSubAgentSchema = z
  .object({
    threadId: NonEmptyTrimmedTextSchema.max(240),
    path: TrimmedTextSchema.max(4096).optional(),
    status: AiSessionSubAgentStatusSchema,
    activity: AiSessionSubAgentActivitySchema.optional(),
    message: TrimmedTextSchema.max(1000).optional(),
    updatedAt: DateTimeStringSchema,
  });

export function isCurrentAiSessionSubAgent(
  subAgent: Pick<z.infer<typeof AiSessionSubAgentSchema>, "status">,
) {
  return subAgent.status === "pending-init" || subAgent.status === "running";
}

// Compatibility for v0.0.81 and earlier: accept terminal states, but only publish live work.
export const AiSessionCurrentSubAgentsSchema = z.array(AiSessionSubAgentSchema)
  .max(50)
  .transform((subAgents) => subAgents.filter(isCurrentAiSessionSubAgent));

export const AiSessionCountersSchema = z
  .object({
    toolCalls: z.number().int().min(0).default(0),
    edits: z.number().int().min(0).default(0),
    approvals: z.number().int().min(0).default(0),
  })
  .default({ toolCalls: 0, edits: 0, approvals: 0 });

export const AiSessionGoalStatusSchema = z.enum([
  "active",
  "paused",
  "blocked",
  "usageLimited",
  "budgetLimited",
  "complete",
]);

export const AiSessionGoalSchema = z.object({
  objective: NonEmptyTrimmedTextSchema.max(4000),
  status: AiSessionGoalStatusSchema,
  tokenBudget: z.number().int().positive().max(Number.MAX_SAFE_INTEGER).nullable(),
  tokensUsed: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
  timeUsedSeconds: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
});

export const AiSessionApprovalDecisionSchema = z.enum(["allow", "deny", "skip"]);
export const AiSessionApprovalRequestSchema = z.object({
  id: NonEmptyTrimmedTextSchema.max(120),
  decisions: z.array(AiSessionApprovalDecisionSchema).min(1).max(3),
});

export const AiSessionSideChatCapabilitiesSchema = z.object({
  // Only transient side chats exist in this version. The flag is additive so a
  // consumer that does not understand the field keeps the action unavailable.
  ephemeral: z.boolean().default(false),
}).strip();

export type AiSessionSideChatCapabilities = z.infer<typeof AiSessionSideChatCapabilitiesSchema>;

/** Missing or malformed capability documents disable only the side-chat action. */
export function normalizeAiSessionSideChatCapabilities(value: unknown): AiSessionSideChatCapabilities | undefined {
  if (value === undefined) return undefined;
  const parsed = AiSessionSideChatCapabilitiesSchema.safeParse(value);
  return parsed.success ? parsed.data : undefined;
}

export function supportsAiSessionSideChatEphemeral(value: unknown): boolean {
  return normalizeAiSessionSideChatCapabilities(value)?.ephemeral === true;
}

const AiSessionSideChatCapabilityReadSchema = z.preprocess(
  (value) => normalizeAiSessionSideChatCapabilities(value),
  AiSessionSideChatCapabilitiesSchema.optional(),
);

export const AI_SESSION_TAG_COLORS = ["red", "orange", "yellow", "green", "purple", "gray"] as const;
export const AiSessionTagColorSchema = z.enum(AI_SESSION_TAG_COLORS);
export type AiSessionTagColor = z.infer<typeof AiSessionTagColorSchema>;

export function normalizeAiSessionColorTags(value: unknown): AiSessionTagColor[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const entries = new Set(value);
  return AI_SESSION_TAG_COLORS.filter((color) => entries.has(color));
}

const AiSessionColorTagsReadSchema = z.preprocess(normalizeAiSessionColorTags, z.array(AiSessionTagColorSchema).optional());
export const AiSessionSetColorTagInputSchema = z.object({ selected: z.boolean() });
export const AiSessionSetColorTagResultSchema = z.object({
  sessionId: NonEmptyTrimmedTextSchema.max(120),
  disposition: z.enum(["updated", "unchanged"]),
});
export type AiSessionSetColorTagInput = z.infer<typeof AiSessionSetColorTagInputSchema>;

export function supportsAiSessionColorTags(actions: unknown): boolean {
  return AiSessionActionsSchema.safeParse(actions).data?.setColorTag === true;
}

export const AiSessionSetPinnedInputSchema = z.object({ pinned: z.boolean() });
export const AiSessionSetPinnedResultSchema = z.object({
  sessionId: NonEmptyTrimmedTextSchema.max(120),
  disposition: z.enum(["updated", "unchanged"]),
});
export type AiSessionSetPinnedInput = z.infer<typeof AiSessionSetPinnedInputSchema>;

export function supportsAiSessionPinned(actions: unknown): boolean {
  return AiSessionActionsSchema.safeParse(actions).data?.setPinned === true;
}

export const AiSessionActionsSchema = z
  .object({
    send: z.boolean().optional(),
    interrupt: z.boolean().optional(),
    approval: z.boolean().optional(),
    approvalRequest: AiSessionApprovalRequestSchema.optional(),
    fork: z.boolean().optional(),
    rename: z.boolean().optional(),
    setColorTag: z.preprocess((value) => typeof value === "boolean" ? value : undefined, z.boolean().optional()),
    setPinned: z.preprocess((value) => typeof value === "boolean" ? value : undefined, z.boolean().optional()),
    openApp: z.boolean().optional(),
    close: z.boolean().optional(),
    // Compatibility for v0.0.67: absence disables only the Story side-chat
    // entry; every existing action remains unchanged.
    sideChat: AiSessionSideChatCapabilityReadSchema,
  });

const AiSessionParentProviderSessionIdSchema = NonEmptyTrimmedTextSchema.max(240);

export const AiSessionLineageSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("fork"),
    parentProviderSessionId: AiSessionParentProviderSessionIdSchema,
    throughTurnId: NonEmptyTrimmedTextSchema.max(240).optional(),
  }),
  z.object({
    kind: z.literal("subagent"),
    parentProviderSessionId: AiSessionParentProviderSessionIdSchema,
  }),
  z.object({
    // Ephemeral side chats have no mode field: this version only supports the
    // provider-native temporary fork.
    kind: z.literal("side-chat"),
    parentProviderSessionId: AiSessionParentProviderSessionIdSchema,
  }),
]);

export function isAiSessionSideChatLineage(lineage: Pick<z.infer<typeof AiSessionLineageSchema>, "kind"> | undefined) {
  return lineage?.kind === "side-chat";
}

export function isAiSessionSideChat(session: { lineage?: Pick<z.infer<typeof AiSessionLineageSchema>, "kind"> }) {
  return isAiSessionSideChatLineage(session.lineage);
}

export function isAiSessionRootSession(session: { lineage?: Pick<z.infer<typeof AiSessionLineageSchema>, "kind"> }) {
  return session.lineage?.kind !== "subagent" && session.lineage?.kind !== "side-chat";
}

export function aiSessionSideChatParentProviderSessionId(
  session: { lineage?: z.infer<typeof AiSessionLineageSchema> },
) {
  return session.lineage?.kind === "side-chat" ? session.lineage.parentProviderSessionId : undefined;
}

/** Sanitize lineage read from another version before applying the strict current schema. */
export function normalizeAiSessionLineage(value: unknown): z.infer<typeof AiSessionLineageSchema> | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const record = value as Record<string, unknown>;
  if (record.kind === "fork") {
    const parsed = AiSessionLineageSchema.safeParse({
      kind: "fork",
      parentProviderSessionId: record.parentProviderSessionId,
      ...(typeof record.throughTurnId === "string" ? { throughTurnId: record.throughTurnId } : {}),
    });
    return parsed.success ? parsed.data : undefined;
  }
  if (record.kind === "subagent") {
    const parsed = AiSessionLineageSchema.safeParse({
      kind: "subagent",
      parentProviderSessionId: record.parentProviderSessionId,
    });
    return parsed.success ? parsed.data : undefined;
  }
  if (record.kind === "side-chat") {
    const parsed = AiSessionLineageSchema.safeParse({
      kind: "side-chat",
      parentProviderSessionId: record.parentProviderSessionId,
    });
    return parsed.success ? parsed.data : undefined;
  }
  return undefined;
}

// Cross-version records sanitize the optional relation before the containing
// strict Session schema runs. Unknown future kinds therefore flatten only the
// affected Session instead of invalidating the complete snapshot or history.
export const AiSessionLineageReadSchema = z.preprocess(
  normalizeAiSessionLineage,
  AiSessionLineageSchema.optional(),
);

export const AiSessionMessageAttachmentSchema = z.union([
  AiSessionMessageAttachmentBaseSchema.extend({
    // A runtime path is an absolute path in the target controlled instance's
    // filesystem namespace. It is never a browser or node-host path by implication.
    source: z.object({
      type: z.literal("inline"),
      encoding: z.literal("base64"),
      data: z.string().min(1).max(30 * 1024 * 1024),
    }),
  }).superRefine((attachment, context) => {
    const maxBytes = attachment.kind === "image" ? AI_SESSION_MAX_ATTACHMENT_BYTES : AI_SESSION_MAX_INLINE_FILE_BYTES;
    if (attachment.size <= 0 || (attachment.kind === "file" ? attachment.size >= maxBytes : attachment.size > maxBytes)) {
      context.addIssue({ code: z.ZodIssueCode.custom, path: ["size"], message: `Inline ${attachment.kind} must be between 1 byte and ${maxBytes} bytes.` });
    }
  }),
  AiSessionMessageAttachmentBaseSchema.extend({
    source: z.object({
      type: z.literal("runtime-path"),
      path: NonEmptyTrimmedTextSchema.max(4096),
    }),
  }),
]);

export const AiSessionMessageAttachmentMetaSchema = AiSessionMessageAttachmentBaseSchema.extend({
  sourceType: z.enum(["inline", "runtime-path"]),
});

export const AiSessionMessageAttachmentRefSchema = z.union([
  z.object({
    id: NonEmptyTrimmedTextSchema.max(120),
    kind: AiSessionAttachmentKindSchema.optional(),
    source: z.object({ type: z.literal("upload-ref") }).default({ type: "upload-ref" }),
  }),
  z.object({
    id: NonEmptyTrimmedTextSchema.max(120),
    kind: AiSessionAttachmentKindSchema,
    name: NonEmptyTrimmedTextSchema.max(240),
    mime: NonEmptyTrimmedTextSchema.max(120),
    size: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
    // Server-side file pickers resolve their selection to this same instance path form.
    source: z.object({
      type: z.literal("runtime-path"),
      path: NonEmptyTrimmedTextSchema.max(4096),
    }),
  }),
]);

export const AiSessionSendModeSchema = z.enum(["auto", "queue", "steer", "immediate"]);

export const AiSessionPermissionModeSchema = z.enum(["ask", "auto-review", "full-access"]);

// Compatibility for v0.0.59: older controlled instances reject attachment-only
// messages, so clients and the chat gateway keep a text prompt for those peers.
export const AI_SESSION_LEGACY_ATTACHMENT_ONLY_MESSAGE = "Please review the attached files.";

export function aiSessionMessageHasContent(message: {
  message: string;
  attachments?: readonly unknown[];
  references?: readonly unknown[];
}) {
  return Boolean(message.message.trim() || message.attachments?.length || message.references?.length);
}

export const AiSessionCommandNameSchema = z.enum(["review", "rename", "goal", "compact"]);

export const AiSessionCommandInputSchema = z.object({
  command: AiSessionCommandNameSchema,
  argument: TrimmedTextSchema.max(4000).optional(),
}).superRefine((input, context) => {
  if (input.command === "rename" && !input.argument) {
    context.addIssue({ code: "custom", path: ["argument"], message: "Rename requires a thread name." });
  }
  if ((input.command === "review" || input.command === "compact") && input.argument) {
    context.addIssue({ code: "custom", path: ["argument"], message: `${input.command} does not accept an argument.` });
  }
});

export const AiSessionCommandResultSchema = z.object({
  command: AiSessionCommandNameSchema,
  value: z.string().max(4000).optional(),
  turnId: NonEmptyTrimmedTextSchema.max(240).optional(),
});

export const AiSessionRenameInputSchema = z.object({
  title: TrimmedTextSchema.max(120),
  expectedTitle: TrimmedTextSchema.max(240).optional(),
  clientRequestId: ClientRequestIdSchema,
});

export const AiSessionRenameResultSchema = z.object({
  disposition: z.enum(["renamed", "already-named"]),
  aiSessionId: NonEmptyTrimmedTextSchema.max(120),
  appSessionId: NonEmptyTrimmedTextSchema.max(120).optional(),
  title: TrimmedTextSchema.max(120),
});

export const AiSessionLegacyReferenceKindSchema = z.enum(["skill", "app", "plugin", "file", "directory"]);
export const AiSessionResourceMentionKindSchema = z.enum(["terminal", "ai-session"]);
export const AiSessionBrowserTargetMentionKindSchema = z.literal("browser-tab");
export const AiSessionReferenceKindSchema = z.enum(["skill", "app", "plugin", "file", "directory", "terminal", "instance", "ai-session", "browser-tab"]);

export type AiSessionResourceMentionKind = z.infer<typeof AiSessionResourceMentionKindSchema>;
export type AiSessionBrowserTargetMentionKind = z.infer<typeof AiSessionBrowserTargetMentionKindSchema>;
export type AiSessionResourceReferenceKind = AiSessionResourceMentionKind | AiSessionBrowserTargetMentionKind | "instance";

const AI_SESSION_RESOURCE_MENTION_SCHEMES: Record<AiSessionResourceMentionKind, string> = {
  terminal: "terminal",
  "ai-session": "session",
};

function isAiSessionResourceId(value: string) {
  return value.length > 0
    && Array.from(value).length <= 240
    && !/[\s/\\?#\0]/u.test(value);
}

export function parseAiSessionInstanceMentionPath(value: string) {
  const instanceId = value.startsWith("instance://") ? value.slice("instance://".length) : "";
  return isAiSessionResourceId(instanceId) && Array.from(instanceId).length <= 160 ? instanceId : undefined;
}

export function createAiSessionInstanceMentionPath(instanceId: string) {
  const path = `instance://${instanceId}`;
  if (!parseAiSessionInstanceMentionPath(path)) throw new Error("Invalid instance reference ID.");
  return path;
}

export function parseAiSessionResourceMentionPath(
  kind: AiSessionResourceMentionKind,
  value: string,
): { instanceId: string; resourceId: string } | undefined {
  return parseAiSessionMentionPath(AI_SESSION_RESOURCE_MENTION_SCHEMES[kind], value);
}

function parseAiSessionMentionPath(
  scheme: string,
  value: string,
): { instanceId: string; resourceId: string } | undefined {
  const prefix = `${scheme}://`;
  if (!value.startsWith(prefix)) return undefined;
  const segments = value.slice(prefix.length).split("/");
  if (segments.length !== 2) return undefined;
  const [instanceId, resourceId] = segments;
  if (!instanceId || !resourceId || Array.from(instanceId).length > 160) return undefined;
  if (!isAiSessionResourceId(instanceId) || !isAiSessionResourceId(resourceId)) return undefined;
  return { instanceId, resourceId };
}

export function createAiSessionResourceMentionPath(
  kind: AiSessionResourceMentionKind,
  instanceId: string,
  resourceId: string,
) {
  return createAiSessionMentionPath(AI_SESSION_RESOURCE_MENTION_SCHEMES[kind], instanceId, resourceId);
}

function createAiSessionMentionPath(scheme: string, instanceId: string, resourceId: string) {
  if (!isAiSessionResourceId(instanceId) || !isAiSessionResourceId(resourceId) || Array.from(instanceId).length > 160) {
    throw new Error("AI Session resource IDs must be non-empty and contain no whitespace, slashes, query, or fragment characters.");
  }
  return `${scheme}://${instanceId}/${resourceId}`;
}

export function isAiSessionResourceMentionPath(kind: AiSessionResourceMentionKind, value: string) {
  return parseAiSessionResourceMentionPath(kind, value) !== undefined;
}

export function aiSessionResourceReferenceMatchesInstance(
  reference: Pick<AiSessionReference, "kind" | "path">,
  instanceId: string,
) {
  if (reference.kind === "instance") return parseAiSessionInstanceMentionPath(reference.path) === instanceId;
  if (reference.kind === "browser-tab") {
    return parseAiSessionBrowserTargetMentionPath(reference.path)?.instanceId === instanceId;
  }
  if (!isAiSessionResourceMentionKind(reference.kind)) return false;
  return parseAiSessionResourceMentionPath(reference.kind, reference.path)?.instanceId === instanceId;
}

export function isAiSessionResourceMentionKind(kind: string): kind is AiSessionResourceReferenceKind {
  return kind === "terminal" || kind === "ai-session" || kind === "browser-tab" || kind === "instance";
}

export function isAiSessionBrowserTargetMentionKind(kind: string): kind is "browser-tab" {
  return kind === "browser-tab";
}

export function createAiSessionBrowserTargetMentionPath(instanceId: string, targetId: string) {
  return createAiSessionMentionPath("browser-tab", instanceId, targetId);
}

export function parseAiSessionBrowserTargetMentionPath(value: string) {
  return parseAiSessionMentionPath("browser-tab", value);
}

export function isAiSessionBrowserTargetMentionPath(value: string) {
  return parseAiSessionBrowserTargetMentionPath(value) !== undefined;
}

// Skill paths name a file on the target runtime host, which may be POSIX or
// Windows. Accept POSIX absolute paths, drive-letter paths (C:\... or C:/...) and
// UNC shares (\\server\share\...) so a Windows-hosted instance can report and
// consume its own absolute skill locations.
export function isAiSessionAbsoluteSkillPath(value: string) {
  if (!value || value.includes("\0")) return false;
  if (value.startsWith("/")) return true;
  if (/^[A-Za-z]:[\\/]/.test(value)) return true;
  return /^\\\\[^\\/]+[\\/][^\\/]+/.test(value);
}

export function isAiSessionWorkspaceReferencePath(value: string) {
  if (!value || value.includes("\\") || value.includes("\0")) return false;
  if (value.startsWith("/") || /^[A-Za-z]:/.test(value)) return false;
  return value.split("/").every((segment) => segment !== "" && segment !== "." && segment !== "..");
}

const AiSessionWorkspaceReferencePathSchema = NonEmptyTrimmedTextSchema
  .max(4096)
  .refine(isAiSessionWorkspaceReferencePath, "File and directory paths must be relative to the session cwd.");

const AiSessionReferenceBaseSchema = z.object({
  name: NonEmptyTrimmedTextSchema.max(240),
  path: NonEmptyTrimmedTextSchema.max(4096),
});

export const AiSessionReferenceSchema = z.discriminatedUnion("kind", [
  AiSessionReferenceBaseSchema.extend({
    kind: z.literal("skill"),
    path: NonEmptyTrimmedTextSchema.max(4096).refine(isAiSessionAbsoluteSkillPath, "Skill paths must be absolute."),
  }),
  AiSessionReferenceBaseSchema.extend({
    kind: z.literal("app"),
    path: TrimmedTextSchema.min(7).max(4096).regex(/^app:\/\/[^\s/]+$/, "App paths must use app://<id>."),
  }),
  AiSessionReferenceBaseSchema.extend({
    kind: z.literal("plugin"),
    path: TrimmedTextSchema.min(10).max(4096).regex(/^plugin:\/\/[^\s/]+$/, "Plugin paths must use plugin://<id>."),
  }),
  AiSessionReferenceBaseSchema.extend({
    kind: z.literal("file"),
    path: AiSessionWorkspaceReferencePathSchema,
  }),
  AiSessionReferenceBaseSchema.extend({
    kind: z.literal("directory"),
    path: AiSessionWorkspaceReferencePathSchema,
  }),
  AiSessionReferenceBaseSchema.extend({
    kind: z.literal("terminal"),
    path: NonEmptyTrimmedTextSchema.max(4096).refine(
      (value) => isAiSessionResourceMentionPath("terminal", value),
      "Terminal paths must use terminal://<instanceId>/<appSessionId>.",
    ),
  }),
  AiSessionReferenceBaseSchema.extend({
    kind: z.literal("instance"),
    path: NonEmptyTrimmedTextSchema.refine(parseAiSessionInstanceMentionPath, "Instance paths must use instance://<instanceId>."),
  }),
  AiSessionReferenceBaseSchema.extend({
    kind: z.literal("ai-session"),
    path: NonEmptyTrimmedTextSchema.max(4096).refine(
      (value) => isAiSessionResourceMentionPath("ai-session", value),
      "AI Session paths must use session://<instanceId>/<aiSessionId>.",
    ),
  }),
  AiSessionReferenceBaseSchema.extend({
    kind: z.literal("browser-tab"),
    path: NonEmptyTrimmedTextSchema.max(4096).refine(
      (value) => isAiSessionBrowserTargetMentionPath(value),
      "Browser tab paths must use browser-tab://<instanceId>/<targetId>.",
    ),
  }),
]);

export const AiSessionReferencesSchema = z.array(AiSessionReferenceSchema).max(AI_SESSION_MAX_REFERENCES).default([]);

export const AiSessionMentionSpanSchema = z.object({
  start: z.number().int().nonnegative(),
  end: z.number().int().positive(),
  reference: AiSessionReferenceSchema,
});

export const AiSessionMentionSpansSchema = z.array(AiSessionMentionSpanSchema).max(AI_SESSION_MAX_MENTION_SPANS);

export type AiSessionMentionSpan = z.infer<typeof AiSessionMentionSpanSchema>;

function splitsSurrogatePair(text: string, offset: number) {
  const before = text.charCodeAt(offset - 1);
  const after = text.charCodeAt(offset);
  return before >= 0xd800 && before <= 0xdbff && after >= 0xdc00 && after <= 0xdfff;
}

function truncateUtf16(value: string, maxLength: number) {
  if (value.length <= maxLength) return value;
  let end = maxLength;
  if (end > 0 && splitsSurrogatePair(value, end)) end -= 1;
  return value.slice(0, end);
}

export function aiSessionMentionSpansFitText(text: string, spans: readonly Pick<AiSessionMentionSpan, "start" | "end">[]) {
  if (spans.length > AI_SESSION_MAX_MENTION_SPANS) return false;
  let previousEnd = 0;
  for (const { start, end } of spans) {
    if (!Number.isInteger(start) || !Number.isInteger(end) || start < previousEnd || end <= start || end > text.length
      || splitsSurrogatePair(text, start) || splitsSurrogatePair(text, end)) return false;
    const label = text.slice(start, end);
    if (!label.trim() || /[\r\n]/.test(label)) return false;
    previousEnd = end;
  }
  return true;
}

export function aiSessionReferencesForMentions(spans: readonly AiSessionMentionSpan[]) {
  const references: AiSessionReference[] = [];
  const seen = new Set<string>();
  for (const { reference } of spans) {
    const key = `${reference.kind}\u0000${reference.path}`;
    if (seen.has(key)) continue;
    seen.add(key);
    references.push(reference);
  }
  return references;
}

export function readAiSessionMentionSpans(text: string, value: unknown) {
  const spans = AiSessionMentionSpansSchema.safeParse(value);
  return spans.success && spans.data.length && aiSessionMentionSpansFitText(text, spans.data) ? spans.data : undefined;
}

export function aiSessionMessageForMentionSpans(text: string, spans: readonly AiSessionMentionSpan[]) {
  const message = text.trim();
  const leading = text.length - text.trimStart().length;
  const mentions = spans.flatMap(({ start, end, reference }) => (
    start >= leading && end <= leading + message.length ? [{ start: start - leading, end: end - leading, reference }] : []
  ));
  return { message, mentions, references: aiSessionReferencesForMentions(mentions) };
}

export const AiSessionMessageTriggerSourceTypeSchema = z.enum([
  "manual",
  "schedule",
  "file-change",
  "ai-session",
  "script",
]);

export const AiSessionMessageTriggerSchema = z.object({
  name: z.string().trim().min(1).max(AI_SESSION_MESSAGE_TRIGGER_NAME_MAX_LENGTH),
  triggerId: z.string().optional(),
  sourceType: AiSessionMessageTriggerSourceTypeSchema,
  eventSummary: z.string().optional(),
}).transform(({ name, triggerId, sourceType, eventSummary }) => {
  const id = triggerId?.trim();
  const summary = eventSummary?.trim();
  return {
    name,
    ...(id ? { triggerId: id } : {}),
    sourceType,
    ...(summary ? { eventSummary: truncateUtf16(summary, AI_SESSION_MESSAGE_TRIGGER_EVENT_SUMMARY_MAX_LENGTH) } : {}),
  };
});

export type AiSessionMessageTriggerSourceType = z.infer<typeof AiSessionMessageTriggerSourceTypeSchema>;
export type AiSessionMessageTrigger = z.infer<typeof AiSessionMessageTriggerSchema>;

export function readAiSessionMessageTrigger(value: unknown): AiSessionMessageTrigger | undefined {
  const parsed = AiSessionMessageTriggerSchema.safeParse(value);
  return parsed.success ? parsed.data : undefined;
}

export const AiSessionUserMessageDetailSchema = z.object({
  id: NonEmptyTrimmedTextSchema.max(240),
  text: z.string(),
  attachments: z.array(AiSessionConversationAttachmentSchema).max(AI_SESSION_MAX_MESSAGE_ATTACHMENTS).default([]),
  mentions: z.unknown().optional(),
  trigger: z.unknown().optional(),
}).transform(({ mentions, trigger, ...message }) => {
  const spans = readAiSessionMentionSpans(message.text, mentions);
  const parsedTrigger = readAiSessionMessageTrigger(trigger);
  return { ...message, ...(spans ? { mentions: spans } : {}), ...(parsedTrigger ? { trigger: parsedTrigger } : {}) };
});

export function projectAiSessionTurnMentions<Turn extends { userMessages?: AiSessionUserMessageDetail[] }>(
  turn: Turn,
  includeLegacyMentions: boolean,
  includeResourceMentions = false,
  includeBrowserTargetMentions = false,
  includeInstanceMentions = false,
): Turn {
  if (!turn.userMessages?.some((message) => message.mentions)) return turn;
  if (includeResourceMentions && includeBrowserTargetMentions && includeInstanceMentions) return turn;
  let changed = false;
  const userMessages = turn.userMessages.map((message) => {
    if (!message.mentions) return message;
    const mentions = message.mentions.filter((span) => includeMentionKind(
      span.reference.kind,
      includeLegacyMentions,
      includeResourceMentions,
      includeBrowserTargetMentions,
      includeInstanceMentions,
    ));
    if (mentions.length) {
      if (mentions.length === message.mentions.length) return message;
      changed = true;
      return { ...message, mentions };
    }
    changed = true;
    const { mentions: _mentions, ...withoutMentions } = message;
    return withoutMentions as AiSessionUserMessageDetail;
  });
  return changed ? { ...turn, userMessages } : turn;
}

function includeMentionKind(
  kind: AiSessionReferenceKind,
  includeLegacyMentions: boolean,
  includeResourceMentions: boolean,
  includeBrowserTargetMentions: boolean,
  includeInstanceMentions: boolean,
) {
  if (kind === "instance") return includeInstanceMentions;
  if (isAiSessionBrowserTargetMentionKind(kind)) return includeBrowserTargetMentions;
  if (isAiSessionResourceMentionKind(kind)) return includeResourceMentions;
  return includeLegacyMentions || includeResourceMentions;
}

const checkMentionInput = (input: { message: string; mentions?: AiSessionMentionSpan[]; references: AiSessionReference[] }, context: z.RefinementCtx) => {
  if (!input.mentions?.length) return;
  const references = new Set(input.references.map((reference) => `${reference.kind}\0${reference.path}`));
  const targets = aiSessionReferencesForMentions(input.mentions);
  if (!aiSessionMentionSpansFitText(input.message, input.mentions)
    || targets.length !== references.size || targets.some((target) => !references.has(`${target.kind}\0${target.path}`))) {
    context.addIssue({ code: "custom", path: ["mentions"], message: "Mention ranges must match the message and its references." });
  }
};

export const AiSessionMentionKindSchema = z.enum(["plugin", "skill", "file", "directory", "app"]);
export const AI_SESSION_MENTION_DESCRIPTION_MAX_LENGTH = 1000;
export const AiSessionResourceMentionStatusSchema = z.enum([
  "created",
  "starting",
  "running",
  "waiting",
  "idle",
  "stopping",
  "stopped",
  "exited",
  "failed",
  "closed",
  "terminated",
  "unknown",
]);

export const AiSessionMentionCandidateSchema = z.object({
  kind: AiSessionMentionKindSchema,
  name: NonEmptyTrimmedTextSchema.max(240),
  description: TrimmedTextSchema.max(AI_SESSION_MENTION_DESCRIPTION_MAX_LENGTH).optional(),
  path: NonEmptyTrimmedTextSchema.max(4096),
  icon: TrimmedTextSchema.max(4096).optional(),
}).superRefine((candidate, context) => {
  if (candidate.kind === "skill" && !isAiSessionAbsoluteSkillPath(candidate.path)) {
    context.addIssue({ code: "custom", path: ["path"], message: "Skill paths must be absolute." });
  }
  if (candidate.kind === "app" && !/^app:\/\/[^\s/]+$/.test(candidate.path)) {
    context.addIssue({ code: "custom", path: ["path"], message: "App paths must use app://<id>." });
  }
  if (candidate.kind === "plugin" && !/^plugin:\/\/[^\s/]+$/.test(candidate.path)) {
    context.addIssue({ code: "custom", path: ["path"], message: "Plugin paths must use plugin://<id>." });
  }
  if ((candidate.kind === "file" || candidate.kind === "directory") && !isAiSessionWorkspaceReferencePath(candidate.path)) {
    context.addIssue({ code: "custom", path: ["path"], message: "File and directory paths must be relative to the session cwd." });
  }
});

export const AiSessionMentionDiagnosticSchema = z.object({
  category: z.enum(["skills", "plugins", "apps", "files"]),
  code: NonEmptyTrimmedTextSchema.max(160),
  message: NonEmptyTrimmedTextSchema.max(2000),
});

export const AiSessionMentionCatalogSchema = z.object({
  sessionId: NonEmptyTrimmedTextSchema.max(120),
  providerSessionId: NonEmptyTrimmedTextSchema.max(240),
  cwd: NonEmptyTrimmedTextSchema.max(4096),
  candidates: z.array(AiSessionMentionCandidateSchema).max(1000).default([]),
  diagnostics: z.array(AiSessionMentionDiagnosticSchema).max(20).default([]),
});

export const AiSessionResourceMentionCandidateSchema = z.object({
  kind: AiSessionResourceMentionKindSchema,
  name: NonEmptyTrimmedTextSchema.max(240),
  description: TrimmedTextSchema.max(AI_SESSION_RESOURCE_MENTION_DESCRIPTION_MAX_LENGTH).optional(),
  path: NonEmptyTrimmedTextSchema.max(4096),
  status: AiSessionResourceMentionStatusSchema,
  cwd: NonEmptyTrimmedTextSchema.max(4096),
  summary: TrimmedTextSchema.max(AI_SESSION_RESOURCE_MENTION_SUMMARY_MAX_LENGTH).optional(),
}).superRefine((candidate, context) => {
  if (!isAiSessionResourceMentionPath(candidate.kind, candidate.path)) {
    context.addIssue({
      code: "custom",
      path: ["path"],
      message: candidate.kind === "terminal"
        ? "Terminal paths must use terminal://<instanceId>/<appSessionId>."
        : "AI Session paths must use session://<instanceId>/<aiSessionId>.",
    });
  }
});

export const AiSessionResourceMentionCatalogSchema = z.object({
  sessionId: NonEmptyTrimmedTextSchema.max(120),
  cwd: NonEmptyTrimmedTextSchema.max(4096),
  query: TrimmedTextSchema.max(240),
  candidates: z.array(AiSessionResourceMentionCandidateSchema).max(AI_SESSION_RESOURCE_MENTION_MAX_CANDIDATES).default([]),
});

export const AiSessionResourceMentionQuerySchema = z.object({
  query: TrimmedTextSchema.max(240).default(""),
});

export const AiSessionBrowserTargetMentionStatusSchema = z.enum(["ready", "unavailable"]);

export const AiSessionBrowserTargetMentionCandidateSchema = z.object({
  kind: z.literal("browser-tab"),
  name: NonEmptyTrimmedTextSchema.max(240),
  description: TrimmedTextSchema.max(AI_SESSION_BROWSER_TARGET_MENTION_DESCRIPTION_MAX_LENGTH).optional(),
  path: NonEmptyTrimmedTextSchema.max(4096),
  targetId: NonEmptyTrimmedTextSchema.max(240),
  url: NonEmptyTrimmedTextSchema.max(4096),
  status: AiSessionBrowserTargetMentionStatusSchema,
  pageHost: EmbeddedBrowserPageHostSchema,
}).superRefine((candidate, context) => {
  const parsed = parseAiSessionBrowserTargetMentionPath(candidate.path);
  if (!parsed) {
    context.addIssue({
      code: "custom",
      path: ["path"],
      message: "Browser tab paths must use browser-tab://<instanceId>/<targetId>.",
    });
    return;
  }
  if (parsed.resourceId !== candidate.targetId) {
    context.addIssue({
      code: "custom",
      path: ["targetId"],
      message: "Browser tab targetId must match the canonical path.",
    });
  }
});

export type AiSessionBrowserTargetMentionCandidate = z.infer<typeof AiSessionBrowserTargetMentionCandidateSchema>;

export const AiSessionBrowserTargetMentionCatalogSchema = z.object({
  sessionId: NonEmptyTrimmedTextSchema.max(120),
  query: TrimmedTextSchema.max(240),
  candidates: z.array(AiSessionBrowserTargetMentionCandidateSchema).max(AI_SESSION_BROWSER_TARGET_MENTION_MAX_CANDIDATES).default([]),
});

export type AiSessionBrowserTargetMentionCatalog = z.infer<typeof AiSessionBrowserTargetMentionCatalogSchema>;

export const AiSessionBrowserTargetMentionQuerySchema = z.object({
  query: TrimmedTextSchema.max(240).default(""),
});

export const AiSessionTerminalSnapshotQuerySchema = z.object({
  tail: z.coerce.number().int().positive().max(AI_SESSION_TERMINAL_SNAPSHOT_MAX_TAIL_LINES).default(AI_SESSION_TERMINAL_SNAPSHOT_DEFAULT_TAIL_LINES),
});

function utf8ByteLength(value: string) {
  return new TextEncoder().encode(value).length;
}

export const AiSessionTerminalSnapshotSchema = z.object({
  instanceId: NonEmptyTrimmedTextSchema.max(160),
  appSessionId: NonEmptyTrimmedTextSchema.max(160),
  title: NonEmptyTrimmedTextSchema.max(240),
  status: AiSessionResourceMentionStatusSchema,
  cwd: TrimmedTextSchema.max(4096).optional(),
  content: z.string().max(AI_SESSION_TERMINAL_SNAPSHOT_MAX_BYTES).refine(
    (value) => utf8ByteLength(value) <= AI_SESSION_TERMINAL_SNAPSHOT_MAX_BYTES,
    `Terminal snapshots must be ${AI_SESSION_TERMINAL_SNAPSHOT_MAX_BYTES} bytes or less.`,
  ),
  requestedLines: z.number().int().positive().max(AI_SESSION_TERMINAL_SNAPSHOT_MAX_TAIL_LINES),
  lineCount: z.number().int().nonnegative(),
  columnCount: z.number().int().positive(),
  byteCount: z.number().int().nonnegative().max(AI_SESSION_TERMINAL_SNAPSHOT_MAX_BYTES),
  truncated: z.boolean(),
  capturedAt: DateTimeStringSchema,
}).superRefine((snapshot, context) => {
  if (snapshot.byteCount !== utf8ByteLength(snapshot.content)) {
    context.addIssue({ code: "custom", path: ["byteCount"], message: "Terminal snapshot byteCount must match content." });
  }
  if (snapshot.lineCount < (snapshot.content ? snapshot.content.split("\n").length : 0)) {
    context.addIssue({ code: "custom", path: ["lineCount"], message: "Terminal snapshot lineCount cannot be less than content lines." });
  }
});

export const AiSessionMentionFileSearchInputSchema = z.object({
  query: TrimmedTextSchema.max(240).default(""),
});

export const AiSessionMentionFileSearchSchema = z.object({
  sessionId: NonEmptyTrimmedTextSchema.max(120),
  cwd: NonEmptyTrimmedTextSchema.max(4096),
  query: TrimmedTextSchema.max(240),
  requestId: NonEmptyTrimmedTextSchema.max(160),
  candidates: z.array(AiSessionMentionCandidateSchema.refine((candidate) => candidate.kind === "file" || candidate.kind === "directory", "File search only returns files and directories.")).max(200).default([]),
  complete: z.boolean().default(false),
});

// Creation-scoped mention search has no AI Session yet. Keep it independent from
// the session catalog/search models so callers never need a synthetic session id.
export const AiSessionCreationMentionFileSearchSchema = z.object({
  cwd: NonEmptyTrimmedTextSchema.max(4096),
  query: TrimmedTextSchema.max(240),
  requestId: NonEmptyTrimmedTextSchema.max(160),
  candidates: z.array(AiSessionMentionCandidateSchema.refine((candidate) => candidate.kind === "file" || candidate.kind === "directory", "File search only returns files and directories.")).max(200).default([]),
  complete: z.boolean().default(false),
});

const AiSessionMessageBaseSchema = z.object({
  message: TrimmedTextSchema.max(20000),
  mentions: AiSessionMentionSpansSchema.optional(),
  mode: AiSessionSendModeSchema.optional(),
  permissionMode: AiSessionPermissionModeSchema.optional(),
  // Compatibility for v0.0.33: 旧实例的 strict 入参不接受该增量字段，只有声明发送幂等能力的实例才据它去重。
  clientRequestId: OptionalClientRequestIdSchema,
});

export const AiSessionMessageInputSchema = AiSessionMessageBaseSchema.extend({
  attachments: z.array(AiSessionMessageAttachmentSchema).max(AI_SESSION_MAX_MESSAGE_ATTACHMENTS).default([]),
  references: AiSessionReferencesSchema,
}).superRefine((message, context) => {
  checkMentionInput(message, context);
  if (!aiSessionMessageHasContent(message)) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["message"],
      message: "A message, attachment, or reference is required.",
    });
  }
  const totalBytes = message.attachments.reduce((sum, attachment) => sum + (attachment.source.type === "inline" ? attachment.size : 0), 0);
  if (totalBytes > AI_SESSION_MAX_MESSAGE_ATTACHMENT_BYTES) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["attachments"],
      message: `Inline attachments must be ${AI_SESSION_MAX_MESSAGE_ATTACHMENT_BYTES} bytes or less in total.`,
    });
  }
});

export const AiSessionMessageRefInputSchema = AiSessionMessageBaseSchema.extend({
  attachments: z.array(AiSessionMessageAttachmentRefSchema).max(AI_SESSION_MAX_MESSAGE_ATTACHMENTS).default([]),
  references: AiSessionReferencesSchema,
}).superRefine((message, context) => {
  checkMentionInput(message, context);
  if (!aiSessionMessageHasContent(message)) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["message"],
      message: "A message, attachment, or reference is required.",
    });
  }
});

export const AiSessionRuntimePathSchema = z.object({
  type: z.literal("runtime-path"),
  path: NonEmptyTrimmedTextSchema.max(4096).refine(
    (value) => value.startsWith("/") || /^[A-Za-z]:[\\/]/.test(value),
    "Runtime paths must be absolute in the target controlled instance.",
  ),
});

// Public wire identity only. Endpoint, protocol and credentials remain in the
// controlled instance's private model catalog.
//
// `modelUpstreamName` is the stable model identity: it is the name the provider
// (or the node relay in front of it) actually receives, so renaming the
// user-facing `modelName` never breaks an existing session. `modelName` stays
// the display label and is refreshed from the catalog whenever the selection is
// resolved. Records written before this field existed fall back to matching by
// `modelName`.
export const AiSessionEntityModelSelectionSchema = z.object({
  modelEntityId: NonEmptyTrimmedTextSchema.max(120),
  modelName: NonEmptyTrimmedTextSchema.max(240),
  modelUpstreamName: NonEmptyTrimmedTextSchema.max(240).optional(),
});

export const AI_SESSION_BUILTIN_PROVIDERS = ["openai"] as const;
export const AiSessionBuiltinProviderSchema = z.enum(AI_SESSION_BUILTIN_PROVIDERS);

/**
 * Normalize the additive built-in provider list from either a capability
 * document or the query/WebSocket negotiation fields. Unknown or malformed
 * entries close only that built-in source; they never disable entity
 * selections or unrelated capabilities.
 */
export function normalizeAiSessionBuiltinProviders(value: unknown): AiSessionBuiltinProvider[] {
  const raw = Array.isArray(value)
    ? value
    : typeof value === "string"
      ? value.split(",")
      : [];
  const providers: AiSessionBuiltinProvider[] = [];
  const seen = new Set<AiSessionBuiltinProvider>();
  for (const entry of raw) {
    if (typeof entry !== "string") continue;
    const parsed = AiSessionBuiltinProviderSchema.safeParse(entry.trim());
    if (!parsed.success || seen.has(parsed.data)) continue;
    seen.add(parsed.data);
    providers.push(parsed.data);
  }
  return providers;
}

// A built-in selection has no assigned entity id. Its stable name is the
// executable model name reported by the agent catalog, never a display-only
// alias or the process default.
export const AiSessionBuiltinModelSelectionSchema = z.object({
  builtinProvider: AiSessionBuiltinProviderSchema,
  modelName: NonEmptyTrimmedTextSchema.max(240),
  modelUpstreamName: NonEmptyTrimmedTextSchema.max(240),
});

export type AiSessionEntityModelSelection = z.infer<typeof AiSessionEntityModelSelectionSchema>;
export type AiSessionBuiltinProvider = z.infer<typeof AiSessionBuiltinProviderSchema>;
export type AiSessionBuiltinModelSelection = z.infer<typeof AiSessionBuiltinModelSelectionSchema>;

function isExclusiveAiSessionModelSelectionInput(value: unknown) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return value;
  const record = value as Record<string, unknown>;
  if (record.modelEntityId !== undefined && record.builtinProvider !== undefined) {
    return { __invalidAiSessionModelSelection: "dual-source" };
  }
  return value;
}

export const AiSessionModelSelectionSchema = z.preprocess(
  isExclusiveAiSessionModelSelectionInput,
  z.union([AiSessionEntityModelSelectionSchema, AiSessionBuiltinModelSelectionSchema]),
);

export function isAiSessionEntityModelSelection(
  selection: AiSessionModelSelection,
): selection is AiSessionEntityModelSelection {
  return "modelEntityId" in selection;
}

export function isAiSessionBuiltinModelSelection(
  selection: AiSessionModelSelection,
): selection is AiSessionBuiltinModelSelection {
  return "builtinProvider" in selection;
}

export function aiSessionModelSelectionSource(selection: AiSessionModelSelection) {
  return isAiSessionBuiltinModelSelection(selection) ? "builtin" as const : "entity" as const;
}

export function aiSessionModelSelectionProviderIdentity(selection: AiSessionModelSelection) {
  return isAiSessionBuiltinModelSelection(selection)
    ? `builtin:${selection.builtinProvider}`
    : `entity:${selection.modelEntityId}`;
}

export function sameAiSessionModelSelectionProvider(left: AiSessionModelSelection, right: AiSessionModelSelection) {
  return aiSessionModelSelectionProviderIdentity(left) === aiSessionModelSelectionProviderIdentity(right);
}

/** Stable model identity including its source; `modelName` is only the display label. */
export function aiSessionModelSelectionIdentity(selection: AiSessionModelSelection) {
  if (isAiSessionBuiltinModelSelection(selection)) {
    return `builtin:${selection.builtinProvider}:${selection.modelUpstreamName}`;
  }
  return `entity:${selection.modelEntityId}:${selection.modelUpstreamName || selection.modelName}`;
}

/**
 * True when two selections refer to the same model from the same source.
 * Entity comparisons keep accepting the legacy display-label fallback so
 * records written before `modelUpstreamName` existed still match.
 */
export function sameAiSessionModelSelection(left: AiSessionModelSelection, right: AiSessionModelSelection) {
  if (aiSessionModelSelectionSource(left) !== aiSessionModelSelectionSource(right)) return false;
  if (isAiSessionBuiltinModelSelection(left) && isAiSessionBuiltinModelSelection(right)) {
    return left.builtinProvider === right.builtinProvider
      && left.modelUpstreamName === right.modelUpstreamName;
  }
  if (!isAiSessionEntityModelSelection(left) || !isAiSessionEntityModelSelection(right)) return false;
  if (left.modelEntityId !== right.modelEntityId) return false;
  if (left.modelUpstreamName !== undefined && right.modelUpstreamName !== undefined) {
    return left.modelUpstreamName === right.modelUpstreamName;
  }
  return aiSessionModelSelectionIdentity(left) === aiSessionModelSelectionIdentity(right)
    || left.modelName === right.modelName;
}

export function isAiSessionModelSelectionAllowedForAgent(selection: AiSessionModelSelection, agent: AiAgentKind) {
  if (isAiSessionEntityModelSelection(selection)) return true;
  return agent === "codex" && selection.builtinProvider === "openai";
}

export const AI_SESSION_REASONING_EFFORTS = [
  "none",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
  "ultra",
] as const;
export const AiSessionReasoningEffortSchema = z.enum(AI_SESSION_REASONING_EFFORTS);
export const AI_SESSION_DEFAULT_REASONING_EFFORT = "medium" as const;

/**
 * Reasoning mode used only for the ephemeral next-input suggestion request.
 * `session` follows the AI Session selection; every other value overrides it.
 * The explicit `none` default is intentional: omitting effort would let the
 * provider apply its own default instead.
 */
export const AiSessionNextInputSuggestionReasoningEffortSchema = z.enum([
  "session",
  ...AI_SESSION_REASONING_EFFORTS,
]);
export const AI_SESSION_NEXT_INPUT_SUGGESTION_DEFAULT_REASONING_EFFORT = "none" as const;

export function resolveAiSessionNextInputSuggestionReasoningEffort(
  mode: AiSessionNextInputSuggestionReasoningEffort,
  sessionReasoningEffort: AiSessionReasoningEffort | undefined,
): AiSessionReasoningEffort | undefined {
  return mode === "session" ? sessionReasoningEffort : mode;
}

export const AiSessionCreateWorkspaceSelectionSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("current-folder"),
    branch: NonEmptyTrimmedTextSchema.max(1024),
  }),
  z.object({
    type: z.literal("existing-worktree"),
    repositoryContextId: NonEmptyTrimmedTextSchema.max(160),
    worktreeId: NonEmptyTrimmedTextSchema.max(160),
  }),
  z.object({
    type: z.literal("new-worktree"),
    branchName: NonEmptyTrimmedTextSchema.max(255),
    startRef: NonEmptyTrimmedTextSchema.max(2048),
    expectedSnapshotId: NonEmptyTrimmedTextSchema.max(160),
  }),
]);

export const AiSessionGitSelectionSchema = z.object({
  mode: z.enum(["current-folder", "worktree"]),
  branch: NonEmptyTrimmedTextSchema.max(1024),
});

export const AiSessionCreateInputSchema = AiSessionMessageInputSchema.safeExtend({
  agent: AiAgentKindSchema,
  cwd: AiSessionRuntimePathSchema,
  cwdFolderId: NonEmptyTrimmedTextSchema.max(120).optional(),
  gitSelection: AiSessionGitSelectionSchema.optional(),
  workspaceSelection: AiSessionCreateWorkspaceSelectionSchema.optional(),
  clientRequestId: ClientRequestIdSchema,
  modelSelection: AiSessionModelSelectionSchema.optional(),
  reasoningEffort: AiSessionReasoningEffortSchema.optional(),
  storyId: StoryIdSchema.optional(),
});

export const AiSessionCreateRefInputSchema = AiSessionMessageRefInputSchema.safeExtend({
  agent: AiAgentKindSchema,
  cwdFolderId: NonEmptyTrimmedTextSchema.max(120).optional(),
  gitSelection: AiSessionGitSelectionSchema.optional(),
  workspaceSelection: AiSessionCreateWorkspaceSelectionSchema.optional(),
  clientRequestId: ClientRequestIdSchema,
  modelSelection: AiSessionModelSelectionSchema.optional(),
  reasoningEffort: AiSessionReasoningEffortSchema.optional(),
  storyId: StoryIdSchema.optional(),
});

export const AiSessionModelSelectionInputSchema = z.object({
  clientRequestId: ClientRequestIdSchema,
  modelSelection: AiSessionModelSelectionSchema,
});

export const AiSessionModelSelectionActionResponseSchema = z.object({
  sessionId: NonEmptyTrimmedTextSchema.max(120),
  accepted: z.literal(true),
});

export const AiSessionReasoningEffortInputSchema = z.object({
  clientRequestId: ClientRequestIdSchema,
  reasoningEffort: AiSessionReasoningEffortSchema,
});

export const AiSessionWorkspaceCheckoutInputSchema = z.object({
  cwdFolderId: NonEmptyTrimmedTextSchema.max(120).optional(),
  branch: NonEmptyTrimmedTextSchema.max(1024),
});

export const AiSessionReasoningEffortActionResponseSchema = z.object({
  sessionId: NonEmptyTrimmedTextSchema.max(120),
  accepted: z.literal(true),
});

export const AiSessionStoryInputSchema = z.object({
  storyId: StoryIdSchema.nullable(),
});

export const AiSessionStoryActionResponseSchema = z.object({
  sessionId: NonEmptyTrimmedTextSchema.max(120),
  storyId: StoryIdSchema.optional(),
});

export const AiSessionReadResultSchema = z.object({
  sessionId: NonEmptyTrimmedTextSchema.max(120),
  unread: z.boolean(),
});

export const AiSessionTranscriptSchema = z.object({
  path: NonEmptyTrimmedTextSchema.max(4096),
  lineCount: z.number().int().nonnegative(),
  tail: z.string(),
});

export const AiSessionCreateResultSchema = z.object({
  disposition: z.enum(["created", "already-created"]),
  aiSessionId: NonEmptyTrimmedTextSchema.max(120),
  providerSessionId: NonEmptyTrimmedTextSchema.max(240),
  creationSource: z.literal("ai-session"),
});

export const AiSessionForkWorkspaceSchema = z.object({
  mode: z.enum(["current", "managed-worktree"]).default("current"),
}).default({ mode: "current" });

export const AiSessionForkInputSchema = z.object({
  clientRequestId: ClientRequestIdSchema,
  throughTurnId: NonEmptyTrimmedTextSchema.max(240).optional(),
  workspace: AiSessionForkWorkspaceSchema.optional().default({ mode: "current" }),
});

export const AiSessionForkResultSchema = z.object({
  disposition: z.enum(["created", "already-created"]),
  aiSessionId: NonEmptyTrimmedTextSchema.max(120),
  providerSessionId: NonEmptyTrimmedTextSchema.max(240),
  creationSource: z.literal("ai-session"),
});

export const AiSessionSideChatCreateInputSchema = z.object({
  clientRequestId: ClientRequestIdSchema,
});

export const AiSessionSideChatCreateResultSchema = z.object({
  disposition: z.enum(["created", "already-created"]),
  aiSessionId: NonEmptyTrimmedTextSchema.max(120),
  providerSessionId: NonEmptyTrimmedTextSchema.max(240),
  parentAiSessionId: NonEmptyTrimmedTextSchema.max(120),
});

export const AiSessionSideChatSummarySchema = z.object({
  aiSessionId: NonEmptyTrimmedTextSchema.max(120),
  providerSessionId: NonEmptyTrimmedTextSchema.max(240),
  parentAiSessionId: NonEmptyTrimmedTextSchema.max(120),
  title: TrimmedTextSchema.max(240).optional(),
  status: AiSessionLifecycleSchema,
  updatedAt: DateTimeStringSchema,
});

export const AiSessionSideChatListSchema = z.object({
  items: z.array(AiSessionSideChatSummarySchema).max(50).default([]),
});

export const AiSessionSideChatDeleteResultSchema = z.object({
  disposition: z.enum(["deleted", "already-deleted"]),
  aiSessionId: NonEmptyTrimmedTextSchema.max(120),
  parentAiSessionId: NonEmptyTrimmedTextSchema.max(120),
});

export const AiSessionSideChatErrorCodeSchema = z.enum([
  "AI_SESSION_SIDE_CHAT_UNSUPPORTED",
  "AI_SESSION_SIDE_CHAT_PARENT_INVALID",
  "AI_SESSION_SIDE_CHAT_NOT_FOUND",
  "AI_SESSION_SIDE_CHAT_IDEMPOTENCY_CONFLICT",
  "AI_SESSION_SIDE_CHAT_PROVIDER_UNAVAILABLE",
  "AI_SESSION_SIDE_CHAT_BOUNDARY_FAILED",
  "AI_SESSION_SIDE_CHAT_PROJECTION_FAILED",
  "AI_SESSION_SIDE_CHAT_DELETE_FAILED",
]);

export const AiSessionSideChatErrorSchema = z.object({
  code: AiSessionSideChatErrorCodeSchema,
  message: NonEmptyTrimmedTextSchema.max(4000),
  retryable: z.boolean().default(false),
});

export const AiSessionOpenAppInputSchema = z.object({
  clientRequestId: ClientRequestIdSchema,
});

export const AiSessionOpenAppResultSchema = z.object({
  disposition: z.enum(["opened", "already-open"]),
  aiSessionId: NonEmptyTrimmedTextSchema.max(120),
  providerSessionId: NonEmptyTrimmedTextSchema.max(240),
  appSessionId: NonEmptyTrimmedTextSchema.max(120),
  creationSource: AiSessionCreationSourceSchema,
});

export const AiSessionCloseInputSchema = z.object({
  clientRequestId: ClientRequestIdSchema,
});

export const AiSessionCloseResultSchema = z.object({
  disposition: z.enum(["closed", "already-closed"]),
  aiSessionId: NonEmptyTrimmedTextSchema.max(120),
  providerSessionId: NonEmptyTrimmedTextSchema.max(240),
  creationSource: AiSessionCreationSourceSchema,
});

export const AiSessionClearResultSchema = z.object({
  disposition: z.enum(["cleared", "already-cleared"]),
  aiSessionId: NonEmptyTrimmedTextSchema.max(120),
  clearedSessionIds: z.array(NonEmptyTrimmedTextSchema.max(120)),
});

export const AiSessionActionErrorSchema = z.object({
  code: z.enum([
    "invalid-request",
    "not-found",
    "unsupported",
    "provider-unavailable",
    "materialization-failed",
    "open-app-failed",
    "close-failed",
    "conflict",
  ]),
  message: NonEmptyTrimmedTextSchema.max(4000),
  retryable: z.boolean().default(false),
  aiSessionId: NonEmptyTrimmedTextSchema.max(120).optional(),
  providerSessionId: NonEmptyTrimmedTextSchema.max(240).optional(),
});

export const AiSessionApprovalInputSchema = z.object({
  decision: AiSessionApprovalDecisionSchema,
  approvalRequestId: NonEmptyTrimmedTextSchema.max(120).optional(),
});

export const AiSessionQueueReorderInputSchema = z.object({
  expectedRevision: z.number().int().min(0),
  queueIds: z.array(NonEmptyTrimmedTextSchema.max(120)).max(100),
});

export const AiSessionQueuePauseInputSchema = z.object({
  paused: z.boolean(),
});

export const AiSessionQueueEditInputSchema = z.object({
  expectedRevision: z.number().int().min(0),
  message: TrimmedTextSchema.max(20000),
  attachments: z.array(z.union([
    z.object({
      id: NonEmptyTrimmedTextSchema.max(120),
      source: z.object({ type: z.literal("retained") }),
    }),
    AiSessionMessageAttachmentRefSchema,
  ])).max(AI_SESSION_MAX_MESSAGE_ATTACHMENTS).optional(),
});

export const AiSessionControlErrorSchema = z.object({
  code: NonEmptyTrimmedTextSchema.max(160),
  message: z.string(),
  instanceId: NonEmptyTrimmedTextSchema.max(160).optional(),
  nodeId: NonEmptyTrimmedTextSchema.max(160).optional(),
  route: NonEmptyTrimmedTextSchema.max(4096).optional(),
});

const AiSessionQueuedMessageBaseSchema = z
  .object({
    id: NonEmptyTrimmedTextSchema.max(120),
    messageId: NonEmptyTrimmedTextSchema.max(240).optional(),
    message: TrimmedTextSchema.max(20000),
    attachments: z.array(AiSessionMessageAttachmentMetaSchema).max(AI_SESSION_MAX_MESSAGE_ATTACHMENTS).default([]),
    references: AiSessionReferencesSchema,
    mentions: AiSessionMentionSpansSchema.optional(),
    trigger: z.unknown().optional(),
    permissionMode: AiSessionPermissionModeSchema.optional(),
    status: z.enum(["queued", "sending", "failed"]).default("queued"),
    createdAt: DateTimeStringSchema,
    updatedAt: DateTimeStringSchema,
    error: TrimmedTextSchema.max(4000).optional(),
    /** Internal dispatch provenance. Never accepted from or returned to public callers. */
    senderControlPlaneId: NonEmptyTrimmedTextSchema.max(160).optional(),
  })
  .superRefine((message, context) => {
    if (!aiSessionMessageHasContent(message)) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["message"],
        message: "A message, attachment, or reference is required.",
      });
    }
  });

type AiSessionQueuedMessageBase = Omit<z.infer<typeof AiSessionQueuedMessageBaseSchema>, "trigger">;
export type AiSessionQueuedMessage = AiSessionQueuedMessageBase & { trigger?: AiSessionMessageTrigger };

export const AiSessionQueuedMessageSchema = AiSessionQueuedMessageBaseSchema.transform(({ trigger, ...message }): AiSessionQueuedMessage => {
  const parsedTrigger = readAiSessionMessageTrigger(trigger);
  return parsedTrigger ? { ...message, trigger: parsedTrigger } : message;
});

/** Internal trusted hop header. Node-agent replaces it from the HMAC pairing. */
export const AI_SESSION_SENDER_CONTROL_PLANE_HEADER = "x-task-handoff-ai-session-sender-control-plane-id";

/** Paths whose request body can create or accept an AI Session provider message. */
export function isAiSessionSenderControlPlanePath(value: string) {
  const path = value.split("?")[0]!.replace(/^\/+/, "/");
  return path === "/api/ai-sessions"
    || path === "/api/repository/ai-session-workspace/create"
    || /^\/api\/ai-sessions\/[^/]+\/messages$/.test(path)
    || /^\/api\/internal\/node-agent\/ai-sessions\/[^/]+\/messages$/.test(path)
    || path === "/api/internal/node-agent/story-automation/ai-sessions"
    || /^\/api\/ai-sessions\/[^/]+\/repository\/ai-sessions$/.test(path)
    || /^\/api\/ai-sessions\/[^/]+\/repository\/worktrees\/ai-sessions$/.test(path);
}

export const AiSessionQueueSchema = z
  .object({
    revision: z.number().int().min(0).default(0),
    pendingCount: z.number().int().min(0).default(0),
    // Compatibility for v0.0.35: pause is additive and absent on older
    // controlled instances; absence normalizes to "not paused".
    paused: z.boolean().optional(),
    items: z.array(AiSessionQueuedMessageSchema).max(100).default([]),
  })
  .default({ revision: 0, pendingCount: 0, items: [] });

export function projectAiSessionQueueMentions(
  queue: z.infer<typeof AiSessionQueueSchema>,
  includeLegacyMentions = false,
  includeResourceMentions = false,
  includeBrowserTargetMentions = false,
  includeInstanceMentions = false,
) {
  if (includeResourceMentions && includeBrowserTargetMentions && includeInstanceMentions) return queue;
  if (!queue.items.some((item) => (
    item.references.some((reference) => !includeMentionKind(
      reference.kind,
      true,
      includeResourceMentions,
      includeBrowserTargetMentions,
      includeInstanceMentions,
    ))
    || item.mentions?.some((span) => !includeMentionKind(
      span.reference.kind,
      includeLegacyMentions,
      includeResourceMentions,
      includeBrowserTargetMentions,
      includeInstanceMentions,
    ))
  ))) return queue;
  return {
    ...queue,
    items: queue.items.map((item) => {
      const references = item.references.filter((reference) => includeMentionKind(
        reference.kind,
        true,
        includeResourceMentions,
        includeBrowserTargetMentions,
        includeInstanceMentions,
      ));
      if (!item.mentions) return references === item.references ? item : { ...item, references };
      const mentions = item.mentions.filter((span) => includeMentionKind(
        span.reference.kind,
        includeLegacyMentions,
        includeResourceMentions,
        includeBrowserTargetMentions,
        includeInstanceMentions,
      ));
      if (mentions.length) return references === item.references && mentions === item.mentions ? item : { ...item, references, mentions };
      const { mentions: _mentions, ...withoutMentions } = item;
      return { ...withoutMentions, references };
    }),
  };
}

function stripAiSessionQueueSenderProvenance(queue: z.infer<typeof AiSessionQueueSchema>) {
  if (!queue.items.some((item) => item.senderControlPlaneId)) return queue;
  return {
    ...queue,
    items: queue.items.map(({ senderControlPlaneId: _senderControlPlaneId, ...item }) => item),
  };
}

export function projectAiSessionQueueForPublicRead(queue: z.infer<typeof AiSessionQueueSchema>) {
  return stripAiSessionQueueSenderProvenance(projectAiSessionQueueMentions(queue, false, false));
}

function projectAiSessionRoutingForPublicRead<T extends {
  lastMessageControlPlaneId?: string;
}>(session: T): T {
  if (session.lastMessageControlPlaneId === undefined) return session;
  const { lastMessageControlPlaneId: _lastMessageControlPlaneId, ...publicSession } = session;
  return publicSession as T;
}

/** Removes trusted-routing metadata that must never cross the public session boundary. */
export function projectAiSessionForPublicRead<T extends {
  lastMessageControlPlaneId?: string;
  queue?: z.infer<typeof AiSessionQueueSchema>;
}>(session: T): T {
  if (session.lastMessageControlPlaneId === undefined && session.queue === undefined) return session;
  const { lastMessageControlPlaneId: _lastMessageControlPlaneId, queue, ...publicSession } = session;
  return {
    ...publicSession,
    ...(queue ? { queue: projectAiSessionQueueForPublicRead(queue) } : {}),
  } as T;
}

export const AiSessionSourceSchema = z.enum([
  "control",
  "realtime",
  "adapter-snapshot",
  "transcript-tail",
  "transcript-scan",
  "process-scan",
  "app-session",
]);

export const AiSessionContextCompactionSchema = z
  .object({
    id: NonEmptyTrimmedTextSchema.max(240),
    status: z.enum(["running", "completed"]),
    startedAt: DateTimeStringSchema.optional(),
    completedAt: DateTimeStringSchema.optional(),
  });

export const AiSessionTurnSchema = z
  .object({
    id: NonEmptyTrimmedTextSchema.max(240),
    providerTurnId: TrimmedTextSchema.max(240).optional(),
    source: AiSessionSourceSchema.optional(),
    goalTriggerObjective: AiSessionGoalSchema.shape.objective.optional(),
    userPrompt: TrimmedTextSchema.optional(),
    userMessages: z.array(AiSessionUserMessageDetailSchema).max(100).optional(),
    status: z.enum(["queued", "running", "waiting", "completed", "failed"]).default("running"),
    phase: AiSessionPhaseSchema.optional(),
    summary: TrimmedTextSchema.max(1000).optional(),
    lastMessage: TrimmedTextSchema.optional(),
    lastMessageItemId: TrimmedTextSchema.max(240).optional(),
    contextCompactions: z.array(AiSessionContextCompactionSchema).max(20).optional(),
    revision: z.number().int().min(0).default(0),
    sourcePriority: z.number().int().min(0).max(100).optional(),
    snapshotVersion: z.number().int().min(0).optional(),
    observedAt: DateTimeStringSchema.optional(),
    startedAt: DateTimeStringSchema.optional(),
    updatedAt: DateTimeStringSchema.optional(),
    completedAt: DateTimeStringSchema.optional(),
  });

export const AI_SESSION_NEXT_INPUT_SUGGESTION_MAX_CHARS = 160;
export const AI_SESSION_NEXT_INPUT_SUGGESTION_ERROR_MAX_CHARS = 1_000;

export const AiSessionNextInputSuggestionSchema = z
  .object({
    text: TrimmedTextSchema
      .min(1)
      .refine((value) => !/[\r\n]/u.test(value), "Next input suggestion must be a single line")
      .refine(
        (value) => Array.from(value).length <= AI_SESSION_NEXT_INPUT_SUGGESTION_MAX_CHARS,
        `Next input suggestion must be at most ${AI_SESSION_NEXT_INPUT_SUGGESTION_MAX_CHARS} characters`,
      ),
    turnId: AiSessionTurnSchema.shape.id,
    generatedAt: DateTimeStringSchema,
  });

export const AiSessionNextInputSuggestionErrorSchema = z
  .object({
    code: TrimmedTextSchema.max(120).optional(),
    message: NonEmptyTrimmedTextSchema.max(AI_SESSION_NEXT_INPUT_SUGGESTION_ERROR_MAX_CHARS),
    turnId: AiSessionTurnSchema.shape.id,
    generatedAt: DateTimeStringSchema,
  });

export const AiSessionHistoryTurnSchema = AiSessionTurnSchema.pick({
  id: true,
  providerTurnId: true,
  goalTriggerObjective: true,
  userPrompt: true,
  userMessages: true,
  status: true,
  phase: true,
  summary: true,
  lastMessage: true,
  contextCompactions: true,
  startedAt: true,
  updatedAt: true,
  completedAt: true,
});

export const AiSessionStatusSchema = z
  .object({
    id: NonEmptyTrimmedTextSchema.max(120),
    agent: AiAgentKindSchema,
    creationSource: AiSessionCreationSourceSchema.default("app-session"),
    appSessionId: TrimmedTextSchema.max(120).optional(),
    appId: TrimmedTextSchema.max(120).optional(),
    providerSessionId: TrimmedTextSchema.max(240).optional(),
    lineage: AiSessionLineageReadSchema,
    providerMeta: z.record(z.string(), z.unknown()).optional(),
    modelSelection: AiSessionModelSelectionSchema.optional(),
    reasoningEffort: AiSessionReasoningEffortSchema.optional(),
    storyId: StoryIdSchema.optional(),
    appBindingKeys: z.array(NonEmptyTrimmedTextSchema.max(240)).max(20).optional(),
    actions: AiSessionActionsSchema.optional(),
    activeTurnId: TrimmedTextSchema.max(240).optional(),
    title: TrimmedTextSchema.max(240).optional(),
    colorTags: AiSessionColorTagsReadSchema,
    pinned: z.boolean().optional(),
    cwd: TrimmedTextSchema.max(4096).optional(),
    cwdFolderId: NonEmptyTrimmedTextSchema.max(120).optional(),
    userPrompt: TrimmedTextSchema.optional(),
    turns: z.array(AiSessionTurnSchema).max(50).optional(),
    status: AiSessionLifecycleSchema.default("running"),
    phase: AiSessionPhaseSchema.default("unknown"),
    summary: TrimmedTextSchema.max(1000).optional(),
    lastMessage: TrimmedTextSchema.optional(),
    lastMessageItemId: TrimmedTextSchema.max(240).optional(),
    currentTool: AiSessionToolSchema.optional(),
    toolCallsSinceLastMessage: z.number().int().min(0).default(0),
    subAgents: AiSessionCurrentSubAgentsSchema.default([]),
    // Codex app-server owns goal state. This is its latest projected snapshot;
    // an omitted goal means the provider has not reported one yet.
    goal: AiSessionGoalSchema.optional(),
    transcriptPath: TrimmedTextSchema.max(4096).optional(),
    transcriptSize: z.number().int().min(0).optional(),
    startedAt: DateTimeStringSchema,
    updatedAt: DateTimeStringSchema,
    completedAt: DateTimeStringSchema.optional(),
    error: TrimmedTextSchema.max(4000).optional(),
    counters: AiSessionCountersSchema,
    queue: AiSessionQueueSchema,
    /** Internal provenance for approvals initiated by this session's latest accepted message. */
    lastMessageControlPlaneId: NonEmptyTrimmedTextSchema.max(160).optional(),
    nextInputSuggestion: AiSessionNextInputSuggestionSchema.optional(),
    nextInputSuggestionError: AiSessionNextInputSuggestionErrorSchema.optional(),
    // Owned by the controlled-instance AI session runtime: set when a turn
    // settles without a reader and cleared by the explicit read action.
    unread: z.boolean().default(false),
  });

// Current detail metadata intentionally excludes Turn bodies. Compatibility
// for v0.0.23 remains at the client boundary, where a legacy AiSessionStatus
// response can be projected into this model and its Turns seeded into cache.
export const AiSessionDetailSchema = AiSessionStatusSchema.pick({
  id: true,
  appBindingKeys: true,
  cwd: true,
  error: true,
  providerMeta: true,
  modelSelection: true,
  reasoningEffort: true,
  queue: true,
  subAgents: true,
});

export const AiSessionTurnIndexEntrySchema = AiSessionTurnSchema.pick({
  id: true,
  providerTurnId: true,
  status: true,
  phase: true,
  revision: true,
  startedAt: true,
  updatedAt: true,
  completedAt: true,
}).extend({
  bodyRevision: NonEmptyTrimmedTextSchema.max(64),
});

export const AiSessionTurnIndexSchema = z.object({
  sessionId: NonEmptyTrimmedTextSchema.max(120),
  revision: NonEmptyTrimmedTextSchema.max(64),
  turns: z.array(AiSessionTurnIndexEntrySchema).max(50),
});

export const AiSessionTurnBodySchema = z.object({
  sessionId: NonEmptyTrimmedTextSchema.max(120),
  revision: NonEmptyTrimmedTextSchema.max(64),
  turn: AiSessionTurnSchema,
});

const AiSessionProjectionRevisionSchema = NonEmptyTrimmedTextSchema.max(64);
const AiSessionProjectionNotModifiedSchema = z.object({
  kind: z.literal("not-modified"),
  revision: AiSessionProjectionRevisionSchema,
});

export const AiSessionDetailReadSchema = z.discriminatedUnion("kind", [
  AiSessionProjectionNotModifiedSchema,
  z.object({
    kind: z.literal("updated"),
    revision: AiSessionProjectionRevisionSchema,
    detail: AiSessionDetailSchema,
  }),
]);

export const AiSessionTurnIndexReadSchema = z.discriminatedUnion("kind", [
  AiSessionProjectionNotModifiedSchema,
  z.object({
    kind: z.literal("updated"),
    revision: AiSessionProjectionRevisionSchema,
    index: AiSessionTurnIndexSchema,
  }),
]);

export const AiSessionTurnBodyReadSchema = z.discriminatedUnion("kind", [
  AiSessionProjectionNotModifiedSchema,
  z.object({
    kind: z.literal("updated"),
    revision: AiSessionProjectionRevisionSchema,
    body: AiSessionTurnBodySchema,
  }),
]);

export const AiSessionTimelineReadSchema = z.discriminatedUnion("kind", [
  AiSessionProjectionNotModifiedSchema,
  z.object({
    kind: z.literal("updated"),
    revision: AiSessionProjectionRevisionSchema,
    timeline: AiSessionTimelineSchema,
  }),
]);

export const AiSessionTurnTimelineReadSchema = z.discriminatedUnion("kind", [
  AiSessionProjectionNotModifiedSchema,
  z.object({
    kind: z.literal("updated"),
    revision: AiSessionProjectionRevisionSchema,
    timeline: AiSessionTurnTimelineSchema,
  }),
]);

export const AiSessionTimelineItemRevisionSchema = z.object({
  id: NonEmptyTrimmedTextSchema.max(240),
  revision: AiSessionProjectionRevisionSchema,
});

export const AiSessionTimelineVersionedItemSchema = z.object({
  revision: AiSessionProjectionRevisionSchema,
  item: AiSessionTimelineItemSchema,
});

// Timeline sync is deliberately stateless on the server: the client sends the
// revisions it already holds and receives only items that moved. This avoids a
// server-side replay window without forcing clients to refetch the full body.
export const AiSessionTimelineSyncInputSchema = z.object({
  knownItems: z.array(AiSessionTimelineItemRevisionSchema).max(10_000).default([]),
});

export const AiSessionTimelineSyncReadSchema = z.discriminatedUnion("kind", [
  AiSessionProjectionNotModifiedSchema,
  z.object({
    kind: z.literal("snapshot"),
    revision: AiSessionProjectionRevisionSchema,
    items: z.array(AiSessionTimelineVersionedItemSchema),
  }),
  z.object({
    kind: z.literal("delta"),
    revision: AiSessionProjectionRevisionSchema,
    upserted: z.array(AiSessionTimelineVersionedItemSchema),
    removed: z.array(NonEmptyTrimmedTextSchema.max(240)),
    // The client already holds the previous order. Servers omit this field
    // when removed items and tail-appended upserts fully determine the next
    // order; a full ID list is only needed for middle insertion or reordering.
    order: z.array(NonEmptyTrimmedTextSchema.max(240)).optional(),
  }),
]);

export const AiSessionActionResultSchema = z.object({
  session: AiSessionStatusSchema,
  provider: NonEmptyTrimmedTextSchema.max(80),
  action: z.enum(["send", "queue", "steer", "interrupt", "approval"]),
  decision: z.enum(["allow", "deny", "skip"]).optional(),
  turnId: NonEmptyTrimmedTextSchema.max(240).optional(),
  providerTurnId: NonEmptyTrimmedTextSchema.max(240).optional(),
  queueId: NonEmptyTrimmedTextSchema.max(120).optional(),
});

// Public action acknowledgement. The runtime-owned full session remains an
// internal reducer result and must not cross HTTP/reverse-proxy boundaries.
export const AiSessionActionResponseSchema = AiSessionActionResultSchema.omit({ session: true }).extend({
  sessionId: NonEmptyTrimmedTextSchema.max(120),
  messageId: NonEmptyTrimmedTextSchema.max(240).optional(),
});

export const AiSessionQueueMutationResponseSchema = z.object({
  sessionId: NonEmptyTrimmedTextSchema.max(120),
  queueRevision: z.number().int().min(0),
  action: z.enum(["retry", "remove", "edit", "reorder", "pause"]),
  queueId: NonEmptyTrimmedTextSchema.max(120).optional(),
});

export function projectAiSessionActionResponse(result: z.infer<typeof AiSessionActionResultSchema>) {
  const latestTurn = result.session.turns?.at(-1);
  const queuedMessageId = result.queueId
    ? result.session.queue?.items.find((item) => item.id === result.queueId)?.messageId
    : undefined;
  const messageId = queuedMessageId || (
    result.action === "send" || result.action === "queue" || result.action === "steer"
      ? latestTurn?.userMessages?.at(-1)?.id
      : undefined
  );
  return AiSessionActionResponseSchema.parse({
    sessionId: result.session.id,
    provider: result.provider,
    action: result.action,
    ...(result.decision ? { decision: result.decision } : {}),
    ...(result.turnId || result.session.activeTurnId || latestTurn?.id
      ? { turnId: result.turnId || result.session.activeTurnId || latestTurn?.id }
      : {}),
    ...(result.providerTurnId || latestTurn?.providerTurnId
      ? { providerTurnId: result.providerTurnId || latestTurn?.providerTurnId }
      : {}),
    ...(result.queueId ? { queueId: result.queueId } : {}),
    ...(messageId ? { messageId } : {}),
  });
}

// Compatibility for v0.0.23: normalize the former full-session response at
// the HTTP consumer boundary while current producers send only the ack.
export const AiSessionActionCompatibleResponseSchema = z.union([
  AiSessionActionResponseSchema,
  AiSessionActionResultSchema.transform(projectAiSessionActionResponse),
]);

export const AI_SESSION_HISTORY_DEFAULT_LIMIT = 50;
export const AI_SESSION_HISTORY_SEARCH_QUERY_MAX = 120;
export const AI_SESSION_HISTORY_SEARCH_INSTANCE_LIMIT = 20;
export const AI_SESSION_HISTORY_SEARCH_RESULT_LIMIT = 50;
export const AiSessionHistorySearchInputSchema = z.object({
  query: z.string().trim().min(1).max(AI_SESSION_HISTORY_SEARCH_QUERY_MAX),
});
const AiSessionHistorySearchLocationSchema = z.object({
  sessionId: NonEmptyTrimmedTextSchema,
  turnId: NonEmptyTrimmedTextSchema,
  archived: z.boolean(),
  updatedAt: z.iso.datetime(),
  title: z.string().max(240).optional(),
  snippet: z.string().min(1).max(320),
});
export const InstanceAiSessionHistorySearchResultSchema = z.object({
  hits: z.array(AiSessionHistorySearchLocationSchema).max(AI_SESSION_HISTORY_SEARCH_INSTANCE_LIMIT),
  limited: z.boolean(),
});
export const ControlPlaneAiSessionHistorySearchInputSchema = z.object({
  query: AiSessionHistorySearchInputSchema.shape.query,
});
export const ControlPlaneAiSessionHistorySearchResultSchema = z.object({
  hits: z.array(AiSessionHistorySearchLocationSchema.extend({ instanceId: NonEmptyTrimmedTextSchema })).max(AI_SESSION_HISTORY_SEARCH_RESULT_LIMIT),
  coverage: z.object({
    searched: z.number().int().nonnegative(),
    offline: z.number().int().nonnegative(),
    unsupported: z.number().int().nonnegative(),
    timedOut: z.number().int().nonnegative(),
    failed: z.number().int().nonnegative(),
    limited: z.boolean(),
  }),
});
export type InstanceAiSessionHistorySearchResult = z.infer<typeof InstanceAiSessionHistorySearchResultSchema>;
export type ControlPlaneAiSessionHistorySearchResult = z.infer<typeof ControlPlaneAiSessionHistorySearchResultSchema>;
export const AI_SESSION_HISTORY_MAX_LIMIT = 500;
export const AI_SESSION_HISTORY_MAX_ITEMS = 10_000;
export const AI_SESSION_ATTACHMENT_RETENTION_DEFAULT_DAYS = 30;
export const AI_SESSION_ATTACHMENT_RETENTION_MAX_DAYS = 365;
// Compatibility alias for consumers that used the original fixed default.
export const AI_SESSION_HISTORY_LIMIT = AI_SESSION_HISTORY_DEFAULT_LIMIT;

export const AiSessionHistoryItemSchema = z.object({
  id: NonEmptyTrimmedTextSchema.max(120),
  agent: AiAgentKindSchema,
  creationSource: AiSessionCreationSourceSchema,
  providerSessionId: NonEmptyTrimmedTextSchema.max(240),
  lineage: AiSessionLineageReadSchema,
  modelSelection: AiSessionModelSelectionSchema.optional(),
  reasoningEffort: AiSessionReasoningEffortSchema.optional(),
  storyId: StoryIdSchema.optional(),
  title: TrimmedTextSchema.max(240).optional(),
  colorTags: AiSessionColorTagsReadSchema,
  pinned: z.boolean().optional(),
  userPrompt: TrimmedTextSchema.optional(),
  lastMessage: TrimmedTextSchema.optional(),
  cwd: NonEmptyTrimmedTextSchema.max(4096),
  cwdFolderId: NonEmptyTrimmedTextSchema.max(120).optional(),
  lastActiveAt: DateTimeStringSchema,
  archivedAt: DateTimeStringSchema,
});

export const AiSessionHistoryIndexSchema = z.object({
  schemaVersion: z.literal(1).default(1),
  items: z.array(AiSessionHistoryItemSchema).max(AI_SESSION_HISTORY_MAX_ITEMS).default([]),
});

export const AiSessionHistoryListSchema = z.object({
  items: z.array(AiSessionHistoryItemSchema).max(AI_SESSION_HISTORY_MAX_ITEMS).default([]),
});

export const AiSessionHistoryDetailSchema = z.object({
  item: AiSessionHistoryItemSchema,
  turns: z.array(AiSessionHistoryTurnSchema).max(50).default([]),
});

export const AiSessionResumeInputSchema = z.object({
  modelSelection: AiSessionModelSelectionSchema.optional(),
  reasoningEffort: AiSessionReasoningEffortSchema.optional(),
});

export const AiSessionResumeResultSchema = z.object({
  disposition: z.enum(["resumed", "already-open"]),
  aiSessionId: NonEmptyTrimmedTextSchema.max(120),
  providerSessionId: NonEmptyTrimmedTextSchema.max(240),
  appSessionId: NonEmptyTrimmedTextSchema.max(120).optional(),
  creationSource: AiSessionCreationSourceSchema,
});

export const AiSessionSummaryTurnSchema = AiSessionTurnSchema.omit({ userMessages: true });

export const AiSessionSummarySchema = AiSessionStatusSchema.pick({
  id: true,
  agent: true,
  creationSource: true,
  appSessionId: true,
  appId: true,
  providerSessionId: true,
  lineage: true,
  providerMeta: true,
  modelSelection: true,
  reasoningEffort: true,
  storyId: true,
  appBindingKeys: true,
  actions: true,
  activeTurnId: true,
  title: true,
  colorTags: true,
  pinned: true,
  cwd: true,
  cwdFolderId: true,
  userPrompt: true,
  turns: true,
  status: true,
  phase: true,
  summary: true,
  lastMessage: true,
  lastMessageItemId: true,
  currentTool: true,
  toolCallsSinceLastMessage: true,
  subAgents: true,
  goal: true,
  queue: true,
  startedAt: true,
  updatedAt: true,
  error: true,
  unread: true,
  nextInputSuggestion: true,
  nextInputSuggestionError: true,
}).extend({
  // Compatibility for v0.0.21: list snapshots retain the bounded turn summary
  // shape when reading an older producer. Current producers omit turns and use
  // the bounded count/timestamp projection below.
  turns: z.array(AiSessionSummaryTurnSchema).max(50).optional(),
  // Version of the fields intentionally omitted or compacted by the list
  // projection. Detail consumers bind an HTTP response to this value instead
  // of treating updatedAt as a reason to reload the complete conversation.
  // Compatibility for v0.0.23: older producers omit it and consumers retain
  // the list projection as authoritative while only enriching Turn metadata.
  detailRevision: NonEmptyTrimmedTextSchema.max(64).optional(),
  // Independent version for the Turn index/body domain. It is not a display
  // key and must not remount or fade the owning session.
  turnsRevision: NonEmptyTrimmedTextSchema.max(64).optional(),
  // Minimal pointer used to refresh the live Turn body without reloading the
  // complete Turn index. The index revision only describes list structure.
  latestTurnRef: z.object({
    id: AiSessionTurnSchema.shape.id,
    bodyRevision: NonEmptyTrimmedTextSchema.max(64),
  }).optional(),
  turnCount: z.number().int().min(0).optional(),
  subAgentCount: z.number().int().min(0).optional(),
  lastUserMessageAt: DateTimeStringSchema.optional(),
});

export const AiSessionsSnapshotSchema = z
  .object({
    runningCount: z.number().int().min(0).default(0),
    waitingCount: z.number().int().min(0).default(0),
    staleCount: z.number().int().min(0).default(0),
    sessions: z.array(AiSessionSummarySchema).default([]),
    updatedAt: DateTimeStringSchema,
  });

export const AiSessionsStateSchema = z
  .object({
    streamId: NonEmptyTrimmedTextSchema.max(240),
    revision: z.number().int().min(0),
    lastEventAt: DateTimeStringSchema,
    snapshot: AiSessionsSnapshotSchema,
  });

export const InstanceBoardAiSummarySchema = AiSessionsSnapshotSchema.pick({
  runningCount: true,
  waitingCount: true,
  staleCount: true,
  updatedAt: true,
}).extend({
  idleCount: z.number().int().min(0).default(0),
  problemCount: z.number().int().min(0).default(0),
  revision: z.number().int().min(0).optional(),
});

export function aiSessionsBoardSummary(snapshot: AiSessionsSnapshot, options: { revision?: number } = {}) {
  const idleCount = snapshot.sessions.filter((session) => session.status === "idle").length;
  const problemCount = snapshot.sessions.filter((session) => session.status === "failed").length;
  return InstanceBoardAiSummarySchema.parse({
    runningCount: snapshot.runningCount,
    waitingCount: snapshot.waitingCount,
    staleCount: snapshot.staleCount,
    idleCount,
    problemCount,
    updatedAt: snapshot.updatedAt,
    revision: options.revision,
  });
}

export const AiSessionEventReasonSchema = z.enum([
  "provider-event",
  "app-session-created",
  "app-session-updated",
  "app-session-deleted",
  "discovery-scan",
  "control-action",
  "heartbeat-sync",
  "next-input-suggestion",
  "startup",
]);

export const AiSessionEventMetaSchema = z
  .object({
    streamId: NonEmptyTrimmedTextSchema.max(240),
    instanceId: NonEmptyTrimmedTextSchema.max(160),
    nodeId: NonEmptyTrimmedTextSchema.max(160).optional(),
    revision: z.number().int().min(0),
    previousRevision: z.number().int().min(0).optional(),
    traceId: NonEmptyTrimmedTextSchema.max(160),
    generatedAt: DateTimeStringSchema,
    reason: AiSessionEventReasonSchema,
  });

export const AiSessionSnapshotEventSchema = z
  .object({
    meta: AiSessionEventMetaSchema,
    snapshot: AiSessionsSnapshotSchema,
  });

export const AiSessionPatchEventSchema = z
  .object({
    meta: AiSessionEventMetaSchema,
    upserted: z.array(AiSessionSummarySchema).default([]),
    removed: z.array(NonEmptyTrimmedTextSchema.max(120)).default([]),
  });

export const AiSessionRemovedEventSchema = z
  .object({
    meta: AiSessionEventMetaSchema,
    sessionIds: z.array(NonEmptyTrimmedTextSchema.max(120)).default([]),
    expiresAt: DateTimeStringSchema,
  });

export const AiSessionMessageDeltaEventSchema = z
  .object({
    instanceId: NonEmptyTrimmedTextSchema.max(160),
    nodeId: NonEmptyTrimmedTextSchema.max(160).optional(),
    sessionId: NonEmptyTrimmedTextSchema.max(120),
    // Compatibility for v0.0.23: compact delta producers omit the provider
    // identity after resolving the authoritative AI Session id.
    providerSessionId: NonEmptyTrimmedTextSchema.max(240).optional(),
    turnId: NonEmptyTrimmedTextSchema.max(240),
    itemId: NonEmptyTrimmedTextSchema.max(240),
    delta: z.string().min(1),
    generatedAt: DateTimeStringSchema,
  });

export const AiSessionMessagePositionSchema = z.object({
  streamId: NonEmptyTrimmedTextSchema.max(240),
  itemSequence: z.number().int().positive(),
  offset: z.number().int().nonnegative(),
});

export const AiSessionActiveMessageReadSchema = z.object({
  message: z.object({
    turnId: NonEmptyTrimmedTextSchema.max(240),
    itemId: NonEmptyTrimmedTextSchema.max(240),
    text: z.string(),
    position: AiSessionMessagePositionSchema,
  }).nullable(),
});

export type AiSessionMessagePosition = z.infer<typeof AiSessionMessagePositionSchema>;
export type AiSessionActiveMessageRead = z.infer<typeof AiSessionActiveMessageReadSchema>;

export const AiSessionMessageDeltaCompactEventSchema = AiSessionMessageDeltaEventSchema
  .omit({ instanceId: true, nodeId: true, providerSessionId: true });

export function compactAiSessionMessageDeltaEvent(input: AiSessionMessageDeltaEvent) {
  return AiSessionMessageDeltaCompactEventSchema.parse({
    sessionId: input.sessionId,
    turnId: input.turnId,
    itemId: input.itemId,
    delta: input.delta,
    generatedAt: input.generatedAt,
  });
}

export function normalizeAiSessionMessageDeltaEvent(input: unknown, instanceId: string) {
  const compact = AiSessionMessageDeltaCompactEventSchema.safeParse(input);
  if (compact.success) {
    return AiSessionMessageDeltaEventSchema.parse({ instanceId, ...compact.data });
  }
  return AiSessionMessageDeltaEventSchema.parse(input);
}

export const AiSessionTimelineItemEventSchema = z.object({
  instanceId: NonEmptyTrimmedTextSchema.max(160),
  nodeId: NonEmptyTrimmedTextSchema.max(160).optional(),
  sessionId: NonEmptyTrimmedTextSchema.max(120),
  providerSessionId: NonEmptyTrimmedTextSchema.max(240),
  item: AiSessionTimelineItemSchema,
  generatedAt: DateTimeStringSchema,
});

export const AiSessionTimelineItemDeltaEventSchema = z.object({
  // Compatibility for v0.0.28: this remains a separate additive transient
  // event so older strict consumers can ignore it and recover the final item.
  instanceId: NonEmptyTrimmedTextSchema.max(160),
  nodeId: NonEmptyTrimmedTextSchema.max(160).optional(),
  sessionId: NonEmptyTrimmedTextSchema.max(120),
  providerSessionId: NonEmptyTrimmedTextSchema.max(240).optional(),
  turnId: NonEmptyTrimmedTextSchema.max(240),
  itemId: NonEmptyTrimmedTextSchema.max(240),
  field: z.literal("output"),
  delta: z.string().min(1),
  generatedAt: DateTimeStringSchema,
});

export const AiSessionTimelineItemDeltaCompactEventSchema = AiSessionTimelineItemDeltaEventSchema
  .omit({ instanceId: true, nodeId: true, providerSessionId: true });

export function compactAiSessionTimelineItemDeltaEvent(input: AiSessionTimelineItemDeltaEvent) {
  return AiSessionTimelineItemDeltaCompactEventSchema.parse({
    sessionId: input.sessionId,
    turnId: input.turnId,
    itemId: input.itemId,
    field: input.field,
    delta: input.delta,
    generatedAt: input.generatedAt,
  });
}

export function normalizeAiSessionTimelineItemDeltaEvent(input: unknown, instanceId: string) {
  const compact = AiSessionTimelineItemDeltaCompactEventSchema.safeParse(input);
  if (compact.success) {
    return AiSessionTimelineItemDeltaEventSchema.parse({ instanceId, ...compact.data });
  }
  return AiSessionTimelineItemDeltaEventSchema.parse(input);
}

// Compatibility for v0.0.21: keep this additive live event outside the retained
// revision delta union so older control-plane UIs can ignore it and continue syncing.

export const AiSessionDeltaResponseSchema = z
  .object({
    streamId: NonEmptyTrimmedTextSchema.max(240),
    instanceId: NonEmptyTrimmedTextSchema.max(160),
    sinceRevision: z.number().int().min(0),
    latestRevision: z.number().int().min(0),
    earliestRetainedRevision: z.number().int().min(0),
    syncRequired: z.boolean().default(false),
    events: z.array(z.discriminatedUnion("type", [
      z.object({ type: z.literal(AiSessionEventType.Snapshot), payload: AiSessionSnapshotEventSchema }),
      z.object({ type: z.literal(AiSessionEventType.Patch), payload: AiSessionPatchEventSchema }),
      z.object({ type: z.literal(AiSessionEventType.Removed), payload: AiSessionRemovedEventSchema }),
    ])).default([]),
  });

export const AiSessionInstanceSnapshotSchema = z
  .object({
    instanceId: NonEmptyTrimmedTextSchema.max(160),
    streamId: NonEmptyTrimmedTextSchema.max(240),
    aiSessions: AiSessionsSnapshotSchema,
    revision: z.number().int().min(0),
    lastEventAt: DateTimeStringSchema,
  });

// Reconnect sync: the client states the stream it already holds per instance and the
// server answers with only what moved. Instances the client never mentions come back
// as full snapshots; unchanged instances are omitted entirely, so an idle reconnect is
// a few dozen bytes instead of the whole snapshot tree.
export const AiSessionsSyncRequestSchema = z
  .object({
    instances: z
      .array(
        z
          .object({
            instanceId: NonEmptyTrimmedTextSchema.max(160),
            streamId: NonEmptyTrimmedTextSchema.max(240),
            revision: z.number().int().min(0),
          }),
      )
      .max(200)
      .default([]),
  });

export const AiSessionsSyncResponseSchema = z
  .object({
    updatedAt: DateTimeStringSchema,
    instances: z
      .array(
        z.union([
          AiSessionInstanceSnapshotSchema,
          z
            .object({
              instanceId: NonEmptyTrimmedTextSchema.max(160),
              streamId: NonEmptyTrimmedTextSchema.max(240),
              delta: AiSessionDeltaResponseSchema,
            }),
        ]),
      )
      .default([]),
    removedInstanceIds: z.array(NonEmptyTrimmedTextSchema.max(160)).default([]),
  });

export type AiSessionHierarchyConsumer = {
  subagents?: boolean;
  nextInputSuggestion?: boolean;
  resourceMentions?: boolean;
  browserTargetMentions?: boolean;
  instanceMentions?: boolean;
  /**
   * Compatibility for v0.0.67: side chats are transient Story resources, not
   * ordinary sessions. Consumers that do not opt in never receive them.
   */
  sideChats?: boolean;
  /**
   * Compatibility for v0.0.78: absence keeps the entity-only selection shape.
   * A consumer opts into each built-in source it can parse and safely use.
   */
  builtinProviders?: readonly AiSessionBuiltinProvider[];
} | undefined;

export type AiSessionConsumerProjectionContext = {
  /**
   * Compatibility for v0.0.78: a consumer without built-in provider support
   * cannot parse a patch that carries an unsupported selection. Replace that
   * patch with the complete authority snapshot for the same revision instead
   * of dropping a numbered event from the stream.
   */
  authoritySnapshot?: AiSessionsSnapshot;
};

export type AiSessionDeltaConsumerProjectionContext = {
  authoritySnapshotsByRevision?:
    | ReadonlyMap<number, AiSessionsSnapshot>
    | ((revision: number) => AiSessionsSnapshot | undefined);
};

function consumerRetainsAllAiSessionFields(consumer: AiSessionHierarchyConsumer) {
  return consumer?.subagents === true
    && consumer.nextInputSuggestion === true
    && consumer.resourceMentions === true
    && consumer.browserTargetMentions === true
    && consumer.instanceMentions === true
    && consumer.sideChats === true
    && AI_SESSION_BUILTIN_PROVIDERS.every((provider) => consumer.builtinProviders?.includes(provider) === true);
}

function consumerSupportsBuiltinProvider(
  consumer: AiSessionHierarchyConsumer,
  provider: AiSessionBuiltinProvider,
) {
  return consumer?.builtinProviders?.includes(provider) === true;
}

function sessionHasHiddenBuiltinModelSelection(session: {
  modelSelection?: AiSessionModelSelection;
}, consumer: AiSessionHierarchyConsumer) {
  return session.modelSelection !== undefined
    && isAiSessionBuiltinModelSelection(session.modelSelection)
    && !consumerSupportsBuiltinProvider(consumer, session.modelSelection.builtinProvider);
}

function sessionNeedsConsumerProjection(session: {
  lastMessageControlPlaneId?: string;
  queue?: z.infer<typeof AiSessionQueueSchema>;
  modelSelection?: AiSessionModelSelection;
}, consumer: AiSessionHierarchyConsumer) {
  return session.lastMessageControlPlaneId !== undefined
    || session.queue?.items.some((item) => item.senderControlPlaneId !== undefined) === true
    || sessionHasHiddenBuiltinModelSelection(session, consumer);
}

function projectSessionForConsumer<T extends {
  lineage?: z.infer<typeof AiSessionLineageSchema>;
  nextInputSuggestion?: z.infer<typeof AiSessionNextInputSuggestionSchema>;
  nextInputSuggestionError?: z.infer<typeof AiSessionNextInputSuggestionErrorSchema>;
  lastMessageControlPlaneId?: string;
  queue?: z.infer<typeof AiSessionQueueSchema>;
  modelSelection?: AiSessionModelSelection;
}>(
  session: T,
  consumer: AiSessionHierarchyConsumer,
): T {
  let projected: T = projectAiSessionRoutingForPublicRead(session);
  // Compatibility for v0.0.28: preserve child records but flatten their relation.
  if (!consumer?.subagents && session.lineage?.kind === "subagent") {
    const { lineage: _lineage, ...flatSession } = projected;
    projected = flatSession as T;
  }
  // nextInputSuggestion is a separate additive capability. Do not let a truthy
  // subagents bit bypass stripping it for consumers that did not opt in.
  if (!consumer?.nextInputSuggestion && (
    projected.nextInputSuggestion !== undefined || projected.nextInputSuggestionError !== undefined
  )) {
    const {
      nextInputSuggestion: _nextInputSuggestion,
      nextInputSuggestionError: _nextInputSuggestionError,
      ...withoutSuggestion
    } = projected;
    projected = withoutSuggestion as T;
  }
  if (projected.queue) {
    const queue = stripAiSessionQueueSenderProvenance(
      projectAiSessionQueueMentions(
        projected.queue,
        true,
        consumer?.resourceMentions === true,
        consumer?.browserTargetMentions === true,
        consumer?.instanceMentions === true,
      ),
    );
    if (queue !== projected.queue) projected = { ...projected, queue } as T;
  }
  if (sessionHasHiddenBuiltinModelSelection(projected, consumer)) {
    const { modelSelection: _modelSelection, ...withoutSelection } = projected;
    projected = withoutSelection as T;
  }
  return projected;
}

function visibleSessionsForConsumer<T extends {
  lineage?: z.infer<typeof AiSessionLineageSchema>;
  modelSelection?: AiSessionModelSelection;
}>(
  sessions: readonly T[],
  consumer: AiSessionHierarchyConsumer,
) {
  return consumer?.sideChats
    ? sessions
    : sessions.filter((session) => session.lineage?.kind !== "side-chat");
}

/** Compatibility for v0.0.28 and v0.0.67: hide side chats unless opted in. */
export function projectAiSessionsSnapshotForConsumer<T extends AiSessionsSnapshot>(
  snapshot: T,
  consumer: AiSessionHierarchyConsumer,
): T {
  if (consumerRetainsAllAiSessionFields(consumer) && !snapshot.sessions.some((session) => sessionNeedsConsumerProjection(session, consumer))) {
    return snapshot;
  }
  return {
    ...snapshot,
    sessions: visibleSessionsForConsumer(snapshot.sessions, consumer)
      .map((session) => projectSessionForConsumer(session, consumer)),
  } as T;
}

/** Compatibility for v0.0.28 and v0.0.67 retained snapshot/patch responses. */
export function projectAiSessionDeltaForConsumer(
  delta: z.infer<typeof AiSessionDeltaResponseSchema>,
  consumer: AiSessionHierarchyConsumer,
  context?: AiSessionDeltaConsumerProjectionContext,
): z.infer<typeof AiSessionDeltaResponseSchema> {
  if (consumerRetainsAllAiSessionFields(consumer) && !delta.events.some((event) => {
    if (event.type === AiSessionEventType.Removed) return false;
    if (event.type === AiSessionEventType.Snapshot) {
      return event.payload.snapshot.sessions.some((session) => sessionNeedsConsumerProjection(session, consumer));
    }
    return event.payload.upserted.some((session) => sessionNeedsConsumerProjection(session, consumer));
  })) {
    return delta;
  }
  return AiSessionDeltaResponseSchema.parse({
    ...delta,
    events: delta.events.map((event) => {
      if (event.type === AiSessionEventType.Removed) return event;
      const resolver = context?.authoritySnapshotsByRevision;
      const authoritySnapshot = typeof resolver === "function"
        ? resolver(event.payload.meta.revision)
        : resolver?.get(event.payload.meta.revision);
      return projectAiSessionStreamEventForConsumer(
        event as AiSessionStreamEvent,
        consumer,
        { authoritySnapshot },
      );
    }),
  });
}

/** Compatibility for v0.0.28 connection-scoped authority event projection. */
export function projectAiSessionStreamEventForConsumer(
  event: AiSessionStreamEvent,
  consumer: AiSessionHierarchyConsumer,
  context?: AiSessionConsumerProjectionContext,
): AiSessionStreamEvent {
  if (event.type === AiSessionEventType.Removed) return event;
  if (event.type === AiSessionEventType.Patch
    && event.payload.upserted.some((session) => sessionHasHiddenBuiltinModelSelection(session, consumer))
    && context?.authoritySnapshot) {
    return {
      type: AiSessionEventType.Snapshot,
      payload: {
        meta: event.payload.meta,
        snapshot: projectAiSessionsSnapshotForConsumer(context.authoritySnapshot, consumer),
      },
    };
  }
  if (consumerRetainsAllAiSessionFields(consumer)) {
    if (event.type === AiSessionEventType.Snapshot && !event.payload.snapshot.sessions.some((session) => sessionNeedsConsumerProjection(session, consumer))) {
      return event;
    }
    if (event.type === AiSessionEventType.Patch && !event.payload.upserted.some((session) => sessionNeedsConsumerProjection(session, consumer))) {
      return event;
    }
  }
  if (event.type === AiSessionEventType.Snapshot) {
    return {
      ...event,
      payload: {
        ...event.payload,
        snapshot: projectAiSessionsSnapshotForConsumer(event.payload.snapshot, consumer),
      },
    };
  }
  return {
    ...event,
    payload: {
      ...event.payload,
      upserted: visibleSessionsForConsumer(event.payload.upserted, consumer)
        .map((session) => projectSessionForConsumer(session, consumer)),
    },
  };
}

/** Compatibility for v0.0.28 history list/detail responses. */
export function projectAiSessionHistoryItemForConsumer(
  item: AiSessionHistoryItem,
  consumer: AiSessionHierarchyConsumer,
): AiSessionHistoryItem {
  return AiSessionHistoryItemSchema.parse(projectSessionForConsumer(item, consumer));
}

/**
 * History is a durable root-session catalog. Ephemeral side chats must never be
 * restored from it; filter defensively for records written by a newer version.
 */
export function projectAiSessionHistoryListForConsumer(
  list: AiSessionHistoryList,
  consumer: AiSessionHierarchyConsumer,
): AiSessionHistoryList {
  return AiSessionHistoryListSchema.parse({
    ...list,
    items: visibleSessionsForConsumer(list.items, consumer)
      .map((item) => projectSessionForConsumer(item, consumer)),
  });
}

export type AiSessionStreamEvent =
  | { type: typeof AiSessionEventType.Snapshot; payload: AiSessionSnapshotEvent }
  | { type: typeof AiSessionEventType.Patch; payload: AiSessionPatchEvent }
  | { type: typeof AiSessionEventType.Removed; payload: AiSessionRemovedEvent };

export type AiSessionStreamApplyResult =
  | { kind: "applied"; projection: AiSessionsState }
  | { kind: "duplicate"; projection: AiSessionsState }
  | { kind: "stale"; projection: AiSessionsState }
  | { kind: "gap"; projection: AiSessionsState; expectedRevision: number; receivedRevision: number }
  | { kind: "snapshot-required"; projection?: AiSessionsState; streamId: string };

export function applyAiSessionStreamEvent(
  current: AiSessionsState | undefined,
  event: AiSessionStreamEvent,
): AiSessionStreamApplyResult {
  const { meta } = event.payload;
  if (event.type === AiSessionEventType.Snapshot) {
    if (current?.streamId === meta.streamId && meta.revision === current.revision) return { kind: "duplicate", projection: current };
    if (current?.streamId === meta.streamId && meta.revision < current.revision) return { kind: "stale", projection: current };
    return {
      kind: "applied",
      projection: AiSessionsStateSchema.parse({ streamId: meta.streamId, revision: meta.revision, lastEventAt: meta.generatedAt, snapshot: event.payload.snapshot }),
    };
  }
  if (!current || current.streamId !== meta.streamId) {
    return { kind: "snapshot-required", projection: current, streamId: meta.streamId };
  }
  if (meta.revision === current.revision) return { kind: "duplicate", projection: current };
  if (meta.revision < current.revision) return { kind: "stale", projection: current };
  if (meta.revision !== current.revision + 1 || meta.previousRevision !== current.revision) {
    return { kind: "gap", projection: current, expectedRevision: current.revision + 1, receivedRevision: meta.revision };
  }
  const sessions = new Map(current.snapshot.sessions.map((session) => [session.id, session]));
  if (event.type === AiSessionEventType.Patch) {
    for (const session of event.payload.upserted) sessions.set(session.id, session);
    for (const sessionId of event.payload.removed) sessions.delete(sessionId);
  } else {
    for (const sessionId of event.payload.sessionIds) sessions.delete(sessionId);
  }
  const values = [...sessions.values()];
  const snapshot = AiSessionsSnapshotSchema.parse({
    runningCount: values.filter((session) => session.status === "running").length,
    waitingCount: values.filter((session) => session.status === "waiting").length,
    staleCount: current.snapshot.staleCount,
    sessions: values,
    updatedAt: meta.generatedAt,
  });
  return {
    kind: "applied",
    projection: AiSessionsStateSchema.parse({ streamId: meta.streamId, revision: meta.revision, lastEventAt: meta.generatedAt, snapshot }),
  };
}

export function emptyAiSessionsSnapshot(now = new Date().toISOString()) {
  return AiSessionsSnapshotSchema.parse({
    runningCount: 0,
    waitingCount: 0,
    staleCount: 0,
    sessions: [],
    updatedAt: now,
  });
}

export const AiSessionInputBaseSchema = z
  .object({
    source: AiSessionSourceSchema,
    sourcePriority: z.number().int().min(0).max(100).optional(),
    observedAt: DateTimeStringSchema.optional(),
    snapshotVersion: z.number().int().min(0).optional(),
  });

export const AiSessionSnapshotInputSchema = AiSessionInputBaseSchema.extend({
  type: z.literal("snapshot"),
  agent: NonEmptyTrimmedTextSchema.max(80),
  creationSource: AiSessionCreationSourceSchema.optional(),
  appSessionId: TrimmedTextSchema.max(120).optional(),
  appId: TrimmedTextSchema.max(120).optional(),
  providerSessionId: TrimmedTextSchema.max(240).optional(),
  lineage: AiSessionLineageSchema.optional(),
  providerMeta: z.record(z.string(), z.unknown()).optional(),
  modelSelection: AiSessionModelSelectionSchema.optional(),
  reasoningEffort: AiSessionReasoningEffortSchema.optional(),
  storyId: StoryIdSchema.optional(),
  appBindingKeys: z.array(NonEmptyTrimmedTextSchema.max(240)).max(20).optional(),
  actions: AiSessionActionsSchema.optional(),
  title: TrimmedTextSchema.max(240).optional(),
  cwd: TrimmedTextSchema.max(4096).optional(),
  cwdFolderId: NonEmptyTrimmedTextSchema.max(120).optional(),
  activeTurnId: TrimmedTextSchema.max(240).optional(),
  userPrompt: TrimmedTextSchema.optional(),
  turns: z.array(AiSessionTurnSchema).max(50).optional(),
  status: AiSessionLifecycleSchema.optional(),
  phase: AiSessionPhaseSchema.optional(),
  summary: TrimmedTextSchema.max(1000).optional(),
  lastMessage: TrimmedTextSchema.optional(),
  lastMessageItemId: TrimmedTextSchema.max(240).optional(),
  error: TrimmedTextSchema.max(4000).optional(),
  currentTool: AiSessionToolSchema.optional(),
  toolCallsSinceLastMessage: z.number().int().min(0).optional(),
  subAgents: AiSessionCurrentSubAgentsSchema.optional(),
  goal: AiSessionGoalSchema.nullable().optional(),
  transcriptPath: TrimmedTextSchema.max(4096).optional(),
  transcriptSize: z.number().int().min(0).optional(),
  replaceActivity: z.boolean().optional(),
});

export const AiSessionRealtimeInputSchema = AiSessionInputBaseSchema.extend({
  type: z.literal("event"),
  sessionId: NonEmptyTrimmedTextSchema.max(120),
  kind: z.enum(["lifecycle", "send-ack", "turn-started", "user-message", "assistant-message", "approval-requested", "turn-completed", "session-error", "tool-activity", "sub-agent-activity", "context-compaction", "model-selection", "reasoning-effort", "goal", "next-input-suggestion"]),
  approvalRequest: AiSessionApprovalRequestSchema.optional(),
  modelSelection: AiSessionModelSelectionSchema.optional(),
  reasoningEffort: AiSessionReasoningEffortSchema.optional(),
  activeTurnId: TrimmedTextSchema.max(240).optional(),
  providerTurnId: TrimmedTextSchema.max(240).optional(),
  userPrompt: TrimmedTextSchema.optional(),
  userMessage: AiSessionUserMessageDetailSchema.optional(),
  text: z.string().optional(),
  itemId: TrimmedTextSchema.max(240).optional(),
  status: AiSessionLifecycleSchema.optional(),
  phase: AiSessionPhaseSchema.optional(),
  summary: TrimmedTextSchema.max(1000).optional(),
  error: TrimmedTextSchema.max(4000).optional(),
  currentTool: AiSessionToolSchema.nullable().optional(),
  toolCallsSinceLastMessage: z.number().int().min(0).optional(),
  subAgents: AiSessionCurrentSubAgentsSchema.optional(),
  contextCompaction: AiSessionContextCompactionSchema.optional(),
  goal: AiSessionGoalSchema.nullable().optional(),
  suggestion: AiSessionNextInputSuggestionSchema.nullable().optional(),
  suggestionError: AiSessionNextInputSuggestionErrorSchema.nullable().optional(),
  counters: z.object({
    toolCalls: z.number().int().min(0).optional(),
    edits: z.number().int().min(0).optional(),
    approvals: z.number().int().min(0).optional(),
  }).optional(),
}).superRefine((input, context) => {
  if (input.kind === "model-selection") {
    if (!input.modelSelection) {
      context.addIssue({ code: "custom", path: ["modelSelection"], message: "model-selection events require modelSelection" });
    }
  } else if (input.modelSelection !== undefined) {
    context.addIssue({ code: "custom", path: ["modelSelection"], message: "modelSelection is only valid for model-selection events" });
  }
  if (input.kind === "reasoning-effort") {
    if (!input.reasoningEffort) {
      context.addIssue({ code: "custom", path: ["reasoningEffort"], message: "reasoning-effort events require reasoningEffort" });
    }
  } else if (input.reasoningEffort !== undefined) {
    context.addIssue({ code: "custom", path: ["reasoningEffort"], message: "reasoningEffort is only valid for reasoning-effort events" });
  }
  if (input.kind === "session-error" && !input.error) {
    context.addIssue({ code: "custom", path: ["error"], message: "session-error events require error" });
  }
  if (input.kind === "goal") {
    if (!Object.prototype.hasOwnProperty.call(input, "goal")) {
      context.addIssue({ code: "custom", path: ["goal"], message: "goal events require goal (use null when cleared)" });
    }
  } else if (input.goal !== undefined) {
    context.addIssue({ code: "custom", path: ["goal"], message: "goal is only valid for goal events" });
  }
  if (input.kind === "next-input-suggestion") {
    const hasSuggestion = Object.prototype.hasOwnProperty.call(input, "suggestion");
    const hasSuggestionError = Object.prototype.hasOwnProperty.call(input, "suggestionError");
    if (!hasSuggestion && !hasSuggestionError) {
      context.addIssue({ code: "custom", path: ["suggestion"], message: "next-input-suggestion events require suggestion or suggestionError (use null when cleared)" });
    }
    if (input.suggestion && input.suggestionError) {
      context.addIssue({ code: "custom", path: ["suggestionError"], message: "suggestion and suggestionError are mutually exclusive" });
    }
  } else if (input.suggestion !== undefined || input.suggestionError !== undefined) {
    context.addIssue({ code: "custom", path: ["suggestion"], message: "suggestion is only valid for next-input-suggestion events" });
  }
  if (input.kind === "context-compaction") {
    if (!input.contextCompaction) {
      context.addIssue({ code: "custom", path: ["contextCompaction"], message: "context-compaction events require contextCompaction" });
    }
  } else if (input.contextCompaction !== undefined) {
    context.addIssue({ code: "custom", path: ["contextCompaction"], message: "contextCompaction is only valid for context-compaction events" });
  }
  if (input.kind !== "send-ack" && input.kind !== "user-message" && input.userMessage !== undefined) {
    context.addIssue({ code: "custom", path: ["userMessage"], message: "userMessage is only valid for send-ack and user-message events" });
  }
  if (input.kind === "sub-agent-activity") {
    if (!input.subAgents) {
      context.addIssue({ code: "custom", path: ["subAgents"], message: "sub-agent-activity events require subAgents" });
    }
  } else if (input.subAgents !== undefined) {
    context.addIssue({ code: "custom", path: ["subAgents"], message: "subAgents is only valid for sub-agent-activity events" });
  }
  if (input.kind !== "tool-activity") {
    if (input.currentTool !== undefined) {
      context.addIssue({ code: "custom", path: ["currentTool"], message: "currentTool is only valid for tool-activity events" });
    }
    if (input.toolCallsSinceLastMessage !== undefined) {
      context.addIssue({ code: "custom", path: ["toolCallsSinceLastMessage"], message: "toolCallsSinceLastMessage is only valid for tool-activity events" });
    }
    return;
  }
  if (!("currentTool" in input)) {
    context.addIssue({ code: "custom", path: ["currentTool"], message: "tool-activity events require currentTool" });
  }
  if (input.toolCallsSinceLastMessage === undefined) {
    context.addIssue({ code: "custom", path: ["toolCallsSinceLastMessage"], message: "tool-activity events require toolCallsSinceLastMessage" });
  }
});

export const AiSessionReducerInputSchema = z.discriminatedUnion("type", [
  AiSessionSnapshotInputSchema,
  AiSessionRealtimeInputSchema,
]);

export type AiAgentKind = z.infer<typeof AiAgentKindSchema>;
export type AiSessionCreationSource = z.infer<typeof AiSessionCreationSourceSchema>;
export type AiSessionLifecycle = z.infer<typeof AiSessionLifecycleSchema>;
export type AiSessionPhase = z.infer<typeof AiSessionPhaseSchema>;
export type AiSessionTool = z.infer<typeof AiSessionToolSchema>;
export type AiSessionGoalStatus = z.infer<typeof AiSessionGoalStatusSchema>;
export type AiSessionGoal = z.infer<typeof AiSessionGoalSchema>;
export type AiSessionTimelineActivityStatus = z.infer<typeof AiSessionTimelineActivityStatusSchema>;
export type AiSessionTimelineUserMessage = z.infer<typeof AiSessionTimelineUserMessageSchema>;
export type AiSessionTimelineAgentMessage = z.infer<typeof AiSessionTimelineAgentMessageSchema>;
export type AiSessionTimelineActivity = z.infer<typeof AiSessionTimelineActivitySchema>;
export type AiSessionTimelineItem = z.infer<typeof AiSessionTimelineItemSchema>;
export type AiSessionTimeline = z.infer<typeof AiSessionTimelineSchema>;
export type AiSessionTurnTimeline = z.infer<typeof AiSessionTurnTimelineSchema>;
export type AiSessionToolActivityWindow = z.infer<typeof AiSessionToolActivityWindowSchema>;
export type AiSessionTimelineRead = z.infer<typeof AiSessionTimelineReadSchema>;
export type AiSessionTurnTimelineRead = z.infer<typeof AiSessionTurnTimelineReadSchema>;
export type AiSessionTimelineItemRevision = z.infer<typeof AiSessionTimelineItemRevisionSchema>;
export type AiSessionTimelineVersionedItem = z.infer<typeof AiSessionTimelineVersionedItemSchema>;
export type AiSessionTimelineSyncInput = z.infer<typeof AiSessionTimelineSyncInputSchema>;
export type AiSessionTimelineSyncRead = z.infer<typeof AiSessionTimelineSyncReadSchema>;
export type AiSessionSubAgentStatus = z.infer<typeof AiSessionSubAgentStatusSchema>;
export type AiSessionSubAgentActivity = z.infer<typeof AiSessionSubAgentActivitySchema>;
export type AiSessionSubAgent = z.infer<typeof AiSessionSubAgentSchema>;
export type AiSessionSource = z.infer<typeof AiSessionSourceSchema>;
export type AiSessionContextCompaction = z.infer<typeof AiSessionContextCompactionSchema>;
export type AiSessionConversationAttachmentContentState = z.infer<typeof AiSessionConversationAttachmentContentStateSchema>;
export type AiSessionConversationAttachment = z.infer<typeof AiSessionConversationAttachmentSchema>;
export type AiSessionUserMessageDetail = z.infer<typeof AiSessionUserMessageDetailSchema>;
export type AiSessionMessageAttachment = z.infer<typeof AiSessionMessageAttachmentSchema>;
export type AiSessionAttachmentDraftUploadQuery = z.infer<typeof AiSessionAttachmentDraftUploadQuerySchema>;
export type AiSessionAttachmentDraftStreamCreateInput = z.infer<typeof AiSessionAttachmentDraftStreamCreateInputSchema>;
export type AiSessionAttachmentDraft = z.infer<typeof AiSessionAttachmentDraftSchema>;
export type AiSessionMessageAttachmentMeta = z.infer<typeof AiSessionMessageAttachmentMetaSchema>;
export type AiSessionMessageAttachmentRef = z.infer<typeof AiSessionMessageAttachmentRefSchema>;
export type AiSessionSendMode = z.infer<typeof AiSessionSendModeSchema>;
export type AiSessionPermissionMode = z.infer<typeof AiSessionPermissionModeSchema>;
export type AiSessionCommandName = z.infer<typeof AiSessionCommandNameSchema>;
export type AiSessionCommandInput = z.infer<typeof AiSessionCommandInputSchema>;
export type AiSessionCommandResult = z.infer<typeof AiSessionCommandResultSchema>;
export type AiSessionRenameInput = z.infer<typeof AiSessionRenameInputSchema>;
export type AiSessionRenameResult = z.infer<typeof AiSessionRenameResultSchema>;
export type AiSessionReferenceKind = z.infer<typeof AiSessionReferenceKindSchema>;
export type AiSessionReference = z.infer<typeof AiSessionReferenceSchema>;
export type AiSessionMentionKind = z.infer<typeof AiSessionMentionKindSchema>;
export type AiSessionMentionCandidate = z.infer<typeof AiSessionMentionCandidateSchema>;
export type AiSessionMentionDiagnostic = z.infer<typeof AiSessionMentionDiagnosticSchema>;
export type AiSessionMentionCatalog = z.infer<typeof AiSessionMentionCatalogSchema>;
export type AiSessionResourceMentionCandidate = z.infer<typeof AiSessionResourceMentionCandidateSchema>;
export type AiSessionResourceMentionCatalog = z.infer<typeof AiSessionResourceMentionCatalogSchema>;
export type AiSessionResourceMentionQuery = z.infer<typeof AiSessionResourceMentionQuerySchema>;
export type AiSessionResourceMentionStatus = z.infer<typeof AiSessionResourceMentionStatusSchema>;
export type AiSessionTerminalSnapshotQuery = z.infer<typeof AiSessionTerminalSnapshotQuerySchema>;
export type AiSessionTerminalSnapshot = z.infer<typeof AiSessionTerminalSnapshotSchema>;
export type AiSessionMentionFileSearchInput = z.infer<typeof AiSessionMentionFileSearchInputSchema>;
export type AiSessionMentionFileSearch = z.infer<typeof AiSessionMentionFileSearchSchema>;
export type AiSessionCreationMentionFileSearch = z.infer<typeof AiSessionCreationMentionFileSearchSchema>;
export type AiSessionMessageInput = z.infer<typeof AiSessionMessageInputSchema>;
export type AiSessionMessageRefInput = z.infer<typeof AiSessionMessageRefInputSchema>;
export type AiSessionRuntimePath = z.infer<typeof AiSessionRuntimePathSchema>;
export type AiSessionModelSelection = z.infer<typeof AiSessionModelSelectionSchema>;
export type AiSessionReasoningEffort = z.infer<typeof AiSessionReasoningEffortSchema>;
export type AiSessionNextInputSuggestionReasoningEffort = z.infer<typeof AiSessionNextInputSuggestionReasoningEffortSchema>;
export type AiSessionCreateInput = z.infer<typeof AiSessionCreateInputSchema>;
export type AiSessionCreateRefInput = z.infer<typeof AiSessionCreateRefInputSchema>;
export type AiSessionModelSelectionInput = z.infer<typeof AiSessionModelSelectionInputSchema>;
export type AiSessionModelSelectionActionResponse = z.infer<typeof AiSessionModelSelectionActionResponseSchema>;
export type AiSessionReasoningEffortInput = z.infer<typeof AiSessionReasoningEffortInputSchema>;
export type AiSessionReasoningEffortActionResponse = z.infer<typeof AiSessionReasoningEffortActionResponseSchema>;
export type AiSessionReadResult = z.infer<typeof AiSessionReadResultSchema>;
export type AiSessionTranscript = z.infer<typeof AiSessionTranscriptSchema>;
export type AiSessionResumeInput = z.infer<typeof AiSessionResumeInputSchema>;
export type AiSessionGitSelection = z.infer<typeof AiSessionGitSelectionSchema>;
export type AiSessionCreateWorkspaceSelection = z.infer<typeof AiSessionCreateWorkspaceSelectionSchema>;
export type AiSessionCreateResult = z.infer<typeof AiSessionCreateResultSchema>;
export type AiSessionForkWorkspace = z.infer<typeof AiSessionForkWorkspaceSchema>;
export type AiSessionForkInput = z.infer<typeof AiSessionForkInputSchema>;
export type AiSessionForkResult = z.infer<typeof AiSessionForkResultSchema>;
export type AiSessionLineage = z.infer<typeof AiSessionLineageSchema>;
export type AiSessionSideChatCreateInput = z.infer<typeof AiSessionSideChatCreateInputSchema>;
export type AiSessionSideChatCreateResult = z.infer<typeof AiSessionSideChatCreateResultSchema>;
export type AiSessionSideChatSummary = z.infer<typeof AiSessionSideChatSummarySchema>;
export type AiSessionSideChatList = z.infer<typeof AiSessionSideChatListSchema>;
export type AiSessionSideChatDeleteResult = z.infer<typeof AiSessionSideChatDeleteResultSchema>;
export type AiSessionSideChatErrorCode = z.infer<typeof AiSessionSideChatErrorCodeSchema>;
export type AiSessionSideChatError = z.infer<typeof AiSessionSideChatErrorSchema>;
export type AiSessionOpenAppInput = z.infer<typeof AiSessionOpenAppInputSchema>;
export type AiSessionOpenAppResult = z.infer<typeof AiSessionOpenAppResultSchema>;
export type AiSessionCloseInput = z.infer<typeof AiSessionCloseInputSchema>;
export type AiSessionCloseResult = z.infer<typeof AiSessionCloseResultSchema>;
export type AiSessionClearResult = z.infer<typeof AiSessionClearResultSchema>;
export type AiSessionActionError = z.infer<typeof AiSessionActionErrorSchema>;
export type AiSessionApprovalInput = z.infer<typeof AiSessionApprovalInputSchema>;
export type AiSessionQueueEditInput = z.infer<typeof AiSessionQueueEditInputSchema>;
export type AiSessionQueueReorderInput = z.infer<typeof AiSessionQueueReorderInputSchema>;
export type AiSessionControlError = z.infer<typeof AiSessionControlErrorSchema>;
export type AiSessionQueue = z.infer<typeof AiSessionQueueSchema>;
export type AiSessionTurn = z.infer<typeof AiSessionTurnSchema>;
export type AiSessionDetail = z.infer<typeof AiSessionDetailSchema>;
export type AiSessionTurnIndexEntry = z.infer<typeof AiSessionTurnIndexEntrySchema>;
export type AiSessionTurnIndex = z.infer<typeof AiSessionTurnIndexSchema>;
export type AiSessionTurnBody = z.infer<typeof AiSessionTurnBodySchema>;
export type AiSessionDetailRead = z.infer<typeof AiSessionDetailReadSchema>;
export type AiSessionTurnIndexRead = z.infer<typeof AiSessionTurnIndexReadSchema>;
export type AiSessionTurnBodyRead = z.infer<typeof AiSessionTurnBodyReadSchema>;
export type AiSessionSummaryTurn = z.infer<typeof AiSessionSummaryTurnSchema>;
export type AiSessionNextInputSuggestion = z.infer<typeof AiSessionNextInputSuggestionSchema>;
export type AiSessionNextInputSuggestionError = z.infer<typeof AiSessionNextInputSuggestionErrorSchema>;
export type AiSessionStatus = z.infer<typeof AiSessionStatusSchema>;
export type AiSessionActionResult = z.infer<typeof AiSessionActionResultSchema>;
export type AiSessionActionResponse = z.infer<typeof AiSessionActionResponseSchema>;
export type AiSessionQueueMutationResponse = z.infer<typeof AiSessionQueueMutationResponseSchema>;
export type AiSessionHistoryItem = z.infer<typeof AiSessionHistoryItemSchema>;
export type AiSessionHistoryIndex = z.infer<typeof AiSessionHistoryIndexSchema>;
export type AiSessionHistoryList = z.infer<typeof AiSessionHistoryListSchema>;
export type AiSessionHistoryTurn = z.infer<typeof AiSessionHistoryTurnSchema>;
export type AiSessionHistoryDetail = z.infer<typeof AiSessionHistoryDetailSchema>;
export type AiSessionResumeResult = z.infer<typeof AiSessionResumeResultSchema>;
export type AiSessionSummary = z.infer<typeof AiSessionSummarySchema>;
export type AiSessionsSnapshot = z.infer<typeof AiSessionsSnapshotSchema>;
export type AiSessionsState = z.infer<typeof AiSessionsStateSchema>;
export type InstanceBoardAiSummary = z.infer<typeof InstanceBoardAiSummarySchema>;
export type AiSessionEventType = (typeof AiSessionEventType)[keyof typeof AiSessionEventType];
export type AiSessionEventReason = z.infer<typeof AiSessionEventReasonSchema>;
export type AiSessionEventMeta = z.infer<typeof AiSessionEventMetaSchema>;
export type AiSessionSnapshotEvent = z.infer<typeof AiSessionSnapshotEventSchema>;
export type AiSessionPatchEvent = z.infer<typeof AiSessionPatchEventSchema>;
export type AiSessionRemovedEvent = z.infer<typeof AiSessionRemovedEventSchema>;
export type AiSessionMessageDeltaEvent = z.infer<typeof AiSessionMessageDeltaEventSchema>;
export type AiSessionMessageDeltaCompactEvent = z.infer<typeof AiSessionMessageDeltaCompactEventSchema>;
export type AiSessionTimelineItemEvent = z.infer<typeof AiSessionTimelineItemEventSchema>;
export type AiSessionTimelineItemDeltaEvent = z.infer<typeof AiSessionTimelineItemDeltaEventSchema>;
export type AiSessionTimelineItemDeltaCompactEvent = z.infer<typeof AiSessionTimelineItemDeltaCompactEventSchema>;
export type AiSessionDeltaResponse = z.infer<typeof AiSessionDeltaResponseSchema>;
export type AiSessionInstanceSnapshot = z.infer<typeof AiSessionInstanceSnapshotSchema>;
export type AiSessionsSyncRequest = z.infer<typeof AiSessionsSyncRequestSchema>;
export type AiSessionsSyncResponse = z.infer<typeof AiSessionsSyncResponseSchema>;
export type AiSessionSnapshotInput = z.infer<typeof AiSessionSnapshotInputSchema>;
export type AiSessionRealtimeInput = z.infer<typeof AiSessionRealtimeInputSchema>;
export type AiSessionReducerInput = z.infer<typeof AiSessionReducerInputSchema>;

export function isAiSessionRetryActivity(
  item: AiSessionTimelineItem,
): item is AiSessionTimelineActivity & { activityKind: "retry" | "codexRetry" } {
  // Compatibility for v0.0.28 and earlier: Codex retry notices used the
  // provider-specific `codexRetry` kind before retry became provider-neutral.
  return item.type === "activity" && (item.activityKind === "retry" || item.activityKind === "codexRetry");
}

/** Merge a partial live item stream into a snapshot while preserving both streams' order constraints. */
export function mergeAiSessionTimelineItems(
  snapshot: readonly AiSessionTimelineItem[],
  liveItems: readonly AiSessionTimelineItem[],
): AiSessionTimelineItem[] {
  if (!liveItems.length) return [...snapshot];
  const liveById = new Map<string, AiSessionTimelineItem>();
  for (const item of liveItems) liveById.set(item.id, item);
  const snapshotIds = new Set(snapshot.map((item) => item.id));
  const insertBefore = new Map<string, AiSessionTimelineItem[]>();
  let pending: AiSessionTimelineItem[] = [];
  for (const item of liveById.values()) {
    if (!snapshotIds.has(item.id)) {
      pending.push(item);
      continue;
    }
    if (pending.length) insertBefore.set(item.id, pending);
    pending = [];
  }
  const merged: AiSessionTimelineItem[] = [];
  for (const item of snapshot) {
    merged.push(...(insertBefore.get(item.id) || []));
    merged.push(liveById.get(item.id) || item);
  }
  merged.push(...pending);
  return merged;
}

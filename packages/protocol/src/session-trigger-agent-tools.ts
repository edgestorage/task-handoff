import { z } from "zod";
import {
  SessionTriggerCreateInputSchema,
  SessionTriggerSchema,
  SessionTriggerSnapshotSchema,
  TriggerSourceV2Schema,
  TriggerSourceRefSchema,
} from "./triggers.ts";

export const SESSION_TRIGGER_AGENT_TOOL_NAMES = [
  "list_session_triggers",
  "set_session_trigger",
  "remove_session_trigger",
] as const;

export const SessionTriggerAgentToolNameSchema = z.enum(SESSION_TRIGGER_AGENT_TOOL_NAMES);
export type SessionTriggerAgentToolName = z.infer<typeof SessionTriggerAgentToolNameSchema>;

export const ListSessionTriggersInputSchema = z.object({}).strip();
export const ListSessionTriggersResultSchema = SessionTriggerSnapshotSchema;

const createFields = SessionTriggerCreateInputSchema.omit({
  target: true,
  clientRequestId: true,
}).partial();

/**
 * The current Session is always the action target and is resolved from trusted
 * provider context. `templateId` selects a stored template; otherwise the
 * inline definition fields create a temporary SessionTrigger.
 */
export const SetSessionTriggerInputSchema = createFields.extend({
  templateId: z.string().trim().min(1).max(160).optional().describe("Apply a stored template. May include maxRuns, expiresAt and, for ai-session sources, sourceRef. Omit sessionTriggerId and inline definition fields."),
  sessionTriggerId: z.string().trim().min(1).max(160).optional().describe("Patch an owned rule. Include at least one change; the target is fixed."),
}).strip();

export const SessionTriggerSetResultSchema = z.object({
  created: z.boolean().default(false),
  updated: z.boolean().default(false),
  settled: z.boolean().default(false),
  sessionTriggerId: SessionTriggerSchema.shape.sessionTriggerId.optional(),
  revision: SessionTriggerSnapshotSchema.shape.revision.removeDefault(),
}).strip();

/**
 * Internal Node Agent authorization boundary for a cross-instance source
 * selected by an in-instance Agent tool. Only identifiers and source metadata
 * cross the boundary; message bodies never do.
 */
export const SessionTriggerSourceAuthorizationInputSchema = z.object({
  sessionId: z.string().trim().min(1).max(160),
  source: TriggerSourceV2Schema,
  sourceRef: TriggerSourceRefSchema,
}).strip();

export const SessionTriggerSourceAuthorizationResultSchema = z.object({
  authorized: z.literal(true),
}).strip();

export const RemoveSessionTriggerInputSchema = z.object({
  sessionTriggerId: SessionTriggerSchema.shape.sessionTriggerId.describe("Rule id from list_session_triggers, not a template or Session id."),
}).strip();

export const SessionTriggerRemoveResultSchema = z.object({
  removed: z.boolean().default(false),
  absent: z.boolean().default(false),
  sessionTriggerId: SessionTriggerSchema.shape.sessionTriggerId,
  revision: SessionTriggerSnapshotSchema.shape.revision.removeDefault(),
}).strip();

export const SESSION_TRIGGER_AGENT_TOOL_DESCRIPTIONS: Record<SessionTriggerAgentToolName, string> = {
  list_session_triggers: "List this Session's active rules and revision. Check before creating duplicates or editing. Excludes exhausted, expired, cancelled and error rules. scriptRuntime shows process status and last output, not persisted history. After restart, interrupted runs become unknown; active runWithInstance scripts start fresh.",
  set_session_trigger: "Create with name, source and action, apply a templateId, or patch by sessionTriggerId. A rule listens after this turn ends and starts a new turn in this Session without user input. For follow-up while busy, set policy.whenBusy to queue; skip is the default. Retries are idempotent: unchanged patches return updated=false and settled tasks stay settled. Use list_session_triggers for details.",
  remove_session_trigger: "Remove one rule and silently cancel its script. Missing or unowned ids return absent. Templates, other Sessions and delivered messages are unaffected.",
};

export const SESSION_TRIGGER_AGENT_TOOL_SCHEMAS = {
  list_session_triggers: {
    input: ListSessionTriggersInputSchema,
    output: ListSessionTriggersResultSchema,
  },
  set_session_trigger: {
    input: SetSessionTriggerInputSchema,
    output: SessionTriggerSetResultSchema,
  },
  remove_session_trigger: {
    input: RemoveSessionTriggerInputSchema,
    output: SessionTriggerRemoveResultSchema,
  },
} satisfies Record<SessionTriggerAgentToolName, { input: z.ZodObject; output: z.ZodObject }>;

export const SESSION_TRIGGER_AGENT_READ_ONLY_TOOLS = new Set<SessionTriggerAgentToolName>([
  "list_session_triggers",
]);

export type ListSessionTriggersInput = z.infer<typeof ListSessionTriggersInputSchema>;
export type ListSessionTriggersResult = z.infer<typeof ListSessionTriggersResultSchema>;
export type SetSessionTriggerInput = z.infer<typeof SetSessionTriggerInputSchema>;
export type SessionTriggerSetResult = z.infer<typeof SessionTriggerSetResultSchema>;
export type SessionTriggerSourceAuthorizationInput = z.infer<typeof SessionTriggerSourceAuthorizationInputSchema>;
export type SessionTriggerSourceAuthorizationResult = z.infer<typeof SessionTriggerSourceAuthorizationResultSchema>;
export type RemoveSessionTriggerInput = z.infer<typeof RemoveSessionTriggerInputSchema>;
export type SessionTriggerRemoveResult = z.infer<typeof SessionTriggerRemoveResultSchema>;

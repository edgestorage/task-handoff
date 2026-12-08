import { z } from "zod";
import {
  SessionTriggerApplyTemplateInputSchema,
  SessionTriggerCreateInputSchema,
  SessionTriggerSchema,
  SessionTriggerSnapshotSchema,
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
  templateId: z.string().trim().min(1).max(160).optional(),
  sessionTriggerId: z.string().trim().min(1).max(160).optional(),
}).strip();

export const SessionTriggerSetResultSchema = z.object({
  created: z.boolean().default(false),
  updated: z.boolean().default(false),
  settled: z.boolean().default(false),
  sessionTriggerId: SessionTriggerSchema.shape.sessionTriggerId.optional(),
  snapshot: SessionTriggerSnapshotSchema,
}).strip();

export const RemoveSessionTriggerInputSchema = z.object({
  sessionTriggerId: SessionTriggerSchema.shape.sessionTriggerId,
}).strip();

export const SessionTriggerRemoveResultSchema = z.object({
  removed: z.boolean().default(false),
  absent: z.boolean().default(false),
  sessionTriggerId: SessionTriggerSchema.shape.sessionTriggerId,
  snapshot: SessionTriggerSnapshotSchema,
}).strip();

export const SESSION_TRIGGER_AGENT_TOOL_DESCRIPTIONS: Record<SessionTriggerAgentToolName, string> = {
  list_session_triggers: "Show the automation rules still attached to the current AI Session: what event fires each rule, which prompt it will send, whether it is active or paused, and how many times it has run. Use this to confirm existing rules, avoid duplicates, and find the sessionTriggerId before editing or removing one. The Session identity and scope come only from the trusted provider runtime context.",
  set_session_trigger: "Create or change an automation rule for the current AI Session. The rule watches one source and, when it fires, sends the configured prompt into this session so the agent continues the work automatically. Omit sessionTriggerId to create a temporary task from inline fields or apply a reusable template with templateId; provide sessionTriggerId to change only that concrete rule. A template copy is independent: editing it never changes the template or other copies, and templateId cannot be combined with sessionTriggerId or an inline definition. The action target is always the trusted current Session. For an ai-session source, sourceRef may select the current Session or another Session in the same Story that this Session is authorized to read; omit it to observe the current Session (or preserve an existing ai-session binding when editing). For a script source, exit code 0 triggers the action with the result, exit code 2 is a silent no-trigger, and any other exit, start failure, or timeout triggers the action with a failure summary. Use maxRuns for a finite task and expiresAt for its deadline. Tool-call retries are idempotent, an unchanged patch reports updated=false, and a cleaned temporary task is not recreated.",
  remove_session_trigger: "Stop and remove one automation rule from the current AI Session by sessionTriggerId. This removes only that rule; the reusable template and other sessions' copies are untouched. For a script rule, removal cancels the running script without sending a failure notification, while messages already delivered to the Session remain. Removing a missing rule, or one owned by another Session, returns the same idempotent absent result. Never provide a target Session id.",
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
export type RemoveSessionTriggerInput = z.infer<typeof RemoveSessionTriggerInputSchema>;
export type SessionTriggerRemoveResult = z.infer<typeof SessionTriggerRemoveResultSchema>;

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
  templateId: z.string().trim().min(1).max(160).optional().describe("Apply a stored trigger template. Cannot be combined with inline definition fields or sessionTriggerId."),
  sessionTriggerId: z.string().trim().min(1).max(160).optional().describe("Patch an existing rule owned by this Session. Provide at least one editable field; target identity cannot be changed."),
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
  list_session_triggers: "Show the automation rules still attached to the current AI Session. Each entry includes the source, action prompt, policy, lifecycle, state, maxRuns, runsAccepted, runsSkipped, activeRunIds, nextRunAt, and expiresAt. Terminal triggers (exhausted, expired, cancelled, error) are omitted. Use this to confirm existing rules, avoid duplicates, and find the sessionTriggerId before patching or removing one. The Session identity and scope come only from the trusted provider runtime context.",
  set_session_trigger: "Create, apply, or patch an automation rule that sends a prompt back into the current AI Session when its source fires. Omit templateId and sessionTriggerId to create an inline temporary rule with name, source, and action. templateId applies a stored template and cannot be combined with inline fields. sessionTriggerId patches an existing rule; provide at least one editable field, and the target cannot change. target, providerSessionId, sessionId, instanceId, and clientRequestId are model-owned and rejected. The prompt is delivered as a user message and supports the placeholders documented on action.promptTemplate; make it idempotent and state whether the agent should reply or stay quiet. Source timing, path, payload, policy, and run-limit constraints are documented on the input fields. Tool-call retries are idempotent; an unchanged patch reports updated=false, and a settled temporary task is not recreated.",
  remove_session_trigger: "Stop and remove one automation rule from the current AI Session by sessionTriggerId. This removes only that rule; the reusable template and other Sessions' copies are untouched. For an active script rule, removal cancels the running process without sending a failure notification; already delivered messages and other rules remain. Removing a missing rule, or one owned by another Session, returns the same idempotent absent result. Never provide a target Session id.",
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

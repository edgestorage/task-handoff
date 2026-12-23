import {
  AiSessionModelSelectionSchema,
  AiSessionReasoningEffortSchema,
  type AiSessionModelSelection,
  type AiSessionReasoningEffort,
} from "@task-handoff/protocol/ai-sessions";

/**
 * Local composer defaults shared by the Web and mobile clients. This is client
 * preference state rather than a wire model, so it never belongs in the
 * Control Plane protocol.
 */
export type AiSessionCreationPreferences = {
  modelSelection?: AiSessionModelSelection;
  reasoningEffort?: AiSessionReasoningEffort;
};

export function sanitizeAiSessionCreationPreferences(input: unknown): AiSessionCreationPreferences {
  if (!input || typeof input !== "object" || Array.isArray(input)) return {};
  const record = input as Record<string, unknown>;
  const modelSelection = AiSessionModelSelectionSchema.safeParse(record.modelSelection);
  const reasoningEffort = AiSessionReasoningEffortSchema.safeParse(record.reasoningEffort);
  return {
    ...(modelSelection.success ? { modelSelection: modelSelection.data } : {}),
    ...(reasoningEffort.success ? { reasoningEffort: reasoningEffort.data } : {}),
  };
}

export function mergeAiSessionCreationPreferences(
  current: AiSessionCreationPreferences,
  patch: AiSessionCreationPreferences,
): AiSessionCreationPreferences {
  return { ...current, ...patch };
}

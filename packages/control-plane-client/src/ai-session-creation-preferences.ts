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

/**
 * Creation defaults shared by every client: an explicit Story/preset agent
 * wins, then the remembered creation agent, then the first launchable agent.
 */
export function selectPreferredAiSessionCreationAgent(
  requestedAgent: string | undefined,
  rememberedAgent: string | undefined,
  availableAgentIds: readonly string[],
): string {
  for (const agent of [requestedAgent, rememberedAgent]) {
    const normalized = agent?.trim();
    if (normalized && availableAgentIds.includes(normalized)) return normalized;
  }
  return availableAgentIds[0] || "";
}

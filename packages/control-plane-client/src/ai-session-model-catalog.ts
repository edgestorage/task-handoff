import { isAiSessionEntityModelSelection, sameAiSessionModelSelection, type AiSessionBuiltinModelSelection, type AiSessionEntityModelSelection, type AiSessionModelSelection } from "@task-handoff/protocol/ai-sessions";
import type { AiSessionModelSelectionCapabilities } from "@task-handoff/protocol/ai-session-provider-capabilities";

export type AiSessionCatalogAgent = "codex" | "claude" | "opencode" | string;

export type AiSessionCatalogModelEntity = {
  id: string;
  name: string;
  model: string;
  enabled: boolean;
  order: number;
  app?: string;
  protocols?: string[];
  modelNames?: Array<{ name: string; upstreamName?: string; order: number }>;
  locations?: Array<{ type: "control-plane" | "node"; nodeId?: string; enabled: boolean }>;
};

export type AiSessionCatalogAssignment = {
  modelEntityIds?: string[];
  codexModelHash?: string | null;
  claudeModelHash?: string | null;
  opencodeModelHash?: string | null;
};

export type AiSessionModelOption = AiSessionEntityModelSelection & {
  providerName: string;
};

export type AiSessionModelGroup = {
  modelEntityId: string;
  providerName: string;
  models: AiSessionModelOption[];
};

const agentProtocols: Record<string, readonly string[]> = {
  codex: ["openai-responses"],
  claude: ["anthropic-messages"],
  opencode: ["openai-chat-completions"],
  gemini: ["google-generative-ai"],
  commandcode: ["openai-chat-completions", "openai-responses", "anthropic-messages"],
  dsh: ["openai-chat-completions", "openai-responses", "anthropic-messages", "google-generative-ai"],
};

export function assignedModelEntityIds(assignment: AiSessionCatalogAssignment): string[] {
  const current = assignment.modelEntityIds?.length
    ? assignment.modelEntityIds
    : [assignment.codexModelHash, assignment.claudeModelHash, assignment.opencodeModelHash];
  return [...new Set(current.filter((id): id is string => typeof id === "string" && id.length > 0))];
}

/**
 * Whether the provider advertises model selection for this catalog mode. The
 * composer renders "no model configured" only when selection is available and
 * the assignment is empty; an unsupported mode keeps the current model visible
 * instead of hiding it behind a misleading empty state.
 */
export function aiSessionModelSelectionAllowed(
  capability: Partial<AiSessionModelSelectionCapabilities> | undefined,
  mode: "create" | "existing" | "resume",
): boolean {
  if (mode === "create") return capability?.selectModelAtCreate === true;
  if (mode === "resume") return capability?.selectModelAtResume === true;
  return capability?.switchModelWithinProvider === true;
}

/** Provider counterpart of {@link aiSessionModelSelectionAllowed}. */
export function aiSessionProviderSelectionAllowed(
  capability: Partial<AiSessionModelSelectionCapabilities> | undefined,
  mode: "create" | "existing" | "resume",
): boolean {
  if (mode === "create") return capability?.selectProviderAtCreate === true;
  if (mode === "resume") return capability?.selectProviderAtResume === true;
  return capability?.switchProviderDuringSession === true;
}

export function deriveAiSessionModelGroups(input: {
  entities: AiSessionCatalogModelEntity[];
  assignment: AiSessionCatalogAssignment;
  agent: AiSessionCatalogAgent;
  nodeId: string;
  mode: "create" | "existing" | "resume";
  currentSelection?: AiSessionModelSelection;
  capability?: Partial<AiSessionModelSelectionCapabilities>;
}): AiSessionModelGroup[] {
  const ids = assignedModelEntityIds(input.assignment);
  const entityById = new Map(input.entities.map((entity) => [entity.id, entity]));
  const capability = input.capability || {};
  const providerSelectionAllowed = aiSessionProviderSelectionAllowed(capability, input.mode);
  const modelSelectionAllowed = aiSessionModelSelectionAllowed(capability, input.mode);
  if (!modelSelectionAllowed) return [];
  const currentEntityId = input.currentSelection && isAiSessionEntityModelSelection(input.currentSelection)
    ? input.currentSelection.modelEntityId
    : undefined;

  return ids.flatMap((id) => {
    if (!providerSelectionAllowed && currentEntityId !== id) return [];
    const entity = entityById.get(id);
    if (!entity || !entityAvailable(entity, input.nodeId) || !entitySupportsAgent(entity, input.agent)) return [];
    const names = [...(entity.modelNames?.length ? entity.modelNames : [{ name: entity.model, order: 0 }])]
      .filter((entry) => entry.name.trim().length > 0)
      .sort((a, b) => a.order - b.order || a.name.localeCompare(b.name));
    if (!names.length) return [];
    return [{
      modelEntityId: entity.id,
      providerName: entity.name,
      models: names.map((entry) => ({
        modelEntityId: entity.id,
        modelName: entry.name,
        // Stable identity: renamed display labels must not change which model
        // an existing session or agent refers to.
        modelUpstreamName: entry.upstreamName ?? entry.name,
        providerName: entity.name,
      })),
    }];
  });
}

export function defaultAiSessionModelSelection(groups: AiSessionModelGroup[]): AiSessionEntityModelSelection | undefined {
  const first = groups[0]?.models[0];
  return first
    ? { modelEntityId: first.modelEntityId, modelName: first.modelName, modelUpstreamName: first.modelUpstreamName }
    : undefined;
}

function entityAvailable(entity: AiSessionCatalogModelEntity, nodeId: string) {
  return entity.enabled && entity.locations?.some((location) => location.enabled
    && (location.type === "control-plane" || location.nodeId === nodeId)) === true;
}

function entitySupportsAgent(entity: AiSessionCatalogModelEntity, agent: string) {
  const protocols = agentProtocols[agent];
  if (!protocols?.length) return false;
  if (entity.protocols?.length) return protocols.some((protocol) => entity.protocols!.includes(protocol));
  // Compatibility for v0.0.23 model records: app was the only compatibility marker.
  return entity.app === agent;
}

export type AiSessionBuiltinCatalogModel = {
  modelName: string;
  modelUpstreamName: string;
  isDefault?: boolean;
  visible?: boolean;
};

export type AiSessionBuiltinModelOption = AiSessionBuiltinModelSelection & {
  providerName: string;
  isDefault: boolean;
};

export type AiSessionBuiltinModelGroup = {
  builtinProvider: "openai";
  providerName: string;
  models: AiSessionBuiltinModelOption[];
};

/**
 * Build the built-in Codex group from the instance's authoritative native
 * catalog. It is only available for Codex, only when the negotiated capability
 * advertises the source, and never replaces custom entity groups.
 */
export function deriveAiSessionBuiltinModelGroup(input: {
  agent: AiSessionCatalogAgent;
  models: readonly AiSessionBuiltinCatalogModel[];
  mode: "create" | "existing" | "resume";
  providerName?: string;
  capability?: Partial<AiSessionModelSelectionCapabilities>;
  currentSelection?: AiSessionModelSelection;
}): AiSessionBuiltinModelGroup | undefined {
  if (input.agent !== "codex") return undefined;
  const capability = input.capability || {};
  if (!capability.builtinProviders?.includes("openai")) return undefined;
  if (!aiSessionModelSelectionAllowed(capability, input.mode)) return undefined;
  const models = input.models
    .filter((model) => model.visible !== false && model.modelUpstreamName.trim().length > 0)
    .map((model) => ({
      builtinProvider: "openai" as const,
      modelName: model.modelName.trim() || model.modelUpstreamName,
      modelUpstreamName: model.modelUpstreamName,
      providerName: input.providerName || "Codex",
      isDefault: model.isDefault === true,
    }))
    .sort((left, right) => Number(right.isDefault) - Number(left.isDefault) || left.modelName.localeCompare(right.modelName));
  if (!models.length) return undefined;
  return { builtinProvider: "openai", providerName: input.providerName || "Codex", models };
}

export function defaultAiSessionBuiltinModelSelection(
  group: AiSessionBuiltinModelGroup | undefined,
): AiSessionBuiltinModelSelection | undefined {
  const first = group?.models[0];
  return first
    ? { builtinProvider: first.builtinProvider, modelName: first.modelName, modelUpstreamName: first.modelUpstreamName }
    : undefined;
}

export function resolveAiSessionModelSelection(
  current: AiSessionModelSelection | undefined,
  groups: AiSessionModelGroup[],
  builtin: AiSessionBuiltinModelGroup | undefined,
  builtinLoading: boolean,
): AiSessionModelSelection | undefined {
  if (current) {
    const matches = (model: AiSessionModelSelection) => sameAiSessionModelSelection(model, current);
    if (isAiSessionEntityModelSelection(current)
      ? groups.some((group) => group.models.some(matches))
      : builtinLoading || builtin?.models.some(matches)) return current;
  }
  return defaultAiSessionModelSelection(groups) ?? defaultAiSessionBuiltinModelSelection(builtin);
}

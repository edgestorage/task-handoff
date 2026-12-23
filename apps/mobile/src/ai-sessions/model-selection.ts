import { isAiSessionBuiltinModelSelection, sameAiSessionModelSelection, type AiSessionModelSelection } from '@task-handoff/protocol/ai-sessions';
import { type AiSessionBuiltinModelGroup, type AiSessionCreationPreferences, type AiSessionModelGroup } from '@task-handoff/control-plane-client';

export type MobileModelGroup = AiSessionModelGroup | (AiSessionBuiltinModelGroup & { quota?: string; hint?: string });
export type MobileModelOption = MobileModelGroup['models'][number];

/**
 * `modelName` may be renamed by an operator at any time; the upstream name is the
 * stable identity. Options and stored selections are compared by identity, with
 * the display label kept as a fallback for records written before the split.
 */
export function sameModelSelection(left: AiSessionModelSelection, right: AiSessionModelSelection) {
  return sameAiSessionModelSelection(left, right);
}

export function modelSelectionFromOption(option: MobileModelOption): AiSessionModelSelection {
  if ('builtinProvider' in option) {
    return { builtinProvider: option.builtinProvider, modelName: option.modelName, modelUpstreamName: option.modelUpstreamName };
  }
  return {
    modelEntityId: option.modelEntityId,
    modelName: option.modelName,
    ...(option.modelUpstreamName ? { modelUpstreamName: option.modelUpstreamName } : {}),
  };
}

export function findModelOption(groups: readonly MobileModelGroup[], selection?: AiSessionModelSelection) {
  if (!selection) return undefined;
  for (const group of groups) {
    const option = group.models.find((candidate) => sameAiSessionModelSelection(candidate, selection));
    if (option) return option;
  }
  return undefined;
}

/**
 * Relabel a stored selection with the catalog entry's current display label while
 * keeping its stable identity. Returns undefined when the catalog no longer holds
 * the model, so callers can fall back to a default.
 */
export function resolveModelSelection(groups: readonly MobileModelGroup[], selection?: AiSessionModelSelection) {
  const option = findModelOption(groups, selection);
  return option ? modelSelectionFromOption(option) : undefined;
}

/** Display label for a selection: the entry's current label, else the stored one. */
export function modelSelectionLabel(groups: readonly MobileModelGroup[], selection?: AiSessionModelSelection) {
  return resolveModelSelection(groups, selection)?.modelName ?? selection?.modelName;
}

export function resolveAiSessionCreationModelSelection(
  groups: readonly MobileModelGroup[],
  preferences: AiSessionCreationPreferences,
  builtinLoading = true,
) {
  const stored = preferences.modelSelection;
  const resolved = resolveModelSelection(groups, stored);
  if (resolved) return resolved;
  if (builtinLoading && stored && isAiSessionBuiltinModelSelection(stored)) return stored;
  const first = groups.find((group) => 'modelEntityId' in group)?.models[0] ?? groups[0]?.models[0];
  return first && modelSelectionFromOption(first);
}

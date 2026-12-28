import type { ModelApp, ModelConfig, ModelSelection } from "../../../api/types";

export type InstanceSettingsTab = "general" | "ai" | "browser" | "codex" | "opencode" | "models" | "subscriptions" | "git-credentials" | "remote-desktop" | "apps" | "th-mini-apps";

export function instanceSelectionIds(selection: ModelSelection) {
  const ids = selection.modelEntityIds ?? [selection.codexModelHash, selection.claudeModelHash, selection.opencodeModelHash]
    .filter((id): id is string => typeof id === "string" && id.length > 0);
  return [...new Set(ids)];
}

export function canAssignInstanceModel(model: ModelConfig, nodeId: string) {
  return model.enabled && model.locations?.some((location) => location.enabled && (location.type === "control-plane" || location.nodeId === nodeId)) === true;
}

function modelOrder(a: ModelConfig, b: ModelConfig) {
  return a.order - b.order || a.name.localeCompare(b.name) || a.id.localeCompare(b.id);
}

export function selectableInstanceModels(models: ModelConfig[], app: ModelApp, nodeId: string) {
  return models
    .filter((model) => modelSupportsApp(model, app) && model.locations?.some((location) => location.enabled && (location.type === "control-plane" || location.nodeId === nodeId)))
    .sort(modelOrder);
}

export function modelSupportsApp(model: ModelConfig, app: ModelApp) {
  const protocol = app === "claude" ? "anthropic-messages" : app === "opencode" ? "openai-chat-completions" : "openai-responses";
  return model.protocols?.includes(protocol) || (!model.protocols?.length && model.app === app);
}

export function invalidInstanceModelSelection(models: ModelConfig[], app: ModelApp, nodeId: string, modelId?: string | null) {
  if (!modelId) return false;
  return !selectableInstanceModels(models, app, nodeId).some((model) => instanceModelIdMatches(model, modelId));
}

export function effectiveInstanceModel(models: ModelConfig[], app: ModelApp, nodeId: string, modelId?: string | null) {
  if (modelId === null) return undefined;
  const selectable = selectableInstanceModels(models, app, nodeId);
  if (modelId) return selectable.find((model) => instanceModelIdMatches(model, modelId));
  return selectable.find((model) => model.locations?.some((location) => location.type === "control-plane" && location.enabled));
}

export function instanceModelIdMatches(model: ModelConfig, modelId: string) {
  return model.id === modelId;
}

/** Id under which the target instance resolves the model. */
export function instanceModelEntityId(model: ModelConfig) {
  return model.id;
}

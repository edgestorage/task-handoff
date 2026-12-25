import { isModelEntityId, migratedModelEntityId, ModelSelectionSchema } from "@task-handoff/protocol/control-plane";
import type { ControlledInstance, ModelConfig, ModelSelection } from "../../../api/types";
import { canAssignInstanceModel, instanceSelectionIds } from "../instance-settings/instanceSettingsState.ts";

export type ModelBatchAction = "add" | "remove";
type Target = Pick<ControlledInstance, "id" | "nodeId" | "modelSelection" | "config">;

export function modelReferenceId(id: string) {
  return isModelEntityId(id) ? id : migratedModelEntityId(id);
}

export function planModelChange(instance: Target, models: ModelConfig[], action: ModelBatchAction) {
  const current = instanceSelectionIds(instance.modelSelection);
  const assigned = new Set(current.map(modelReferenceId));
  const changes = models.filter((model) => action === "add"
    ? canAssignInstanceModel(model, instance.nodeId) && !assigned.has(modelReferenceId(model.id))
    : assigned.has(modelReferenceId(model.id)));
  const removed = new Set(changes.map((model) => modelReferenceId(model.id)));
  const modelEntityIds = action === "add"
    ? [...current, ...changes.map((model) => model.id)]
    : current.filter((id) => !removed.has(modelReferenceId(id)));
  return { changes, modelEntityIds };
}

export async function applyModelBatch(
  targets: { instance: Target; changes: ModelConfig[] }[], action: ModelBatchAction,
  api: {
    read: (id: string, signal: AbortSignal) => Promise<Target>;
    update: (id: string, input: { modelSelection: ModelSelection }) => Promise<unknown>;
    unavailable: string;
    signal: AbortSignal;
    progress: (done: number) => void;
  },
) {
  const failures = new Map<string, unknown>();
  let done = 0;
  for (const { instance, changes } of targets) {
    if (api.signal.aborted) break;
    try {
      const latest = await api.read(instance.id, api.signal);
      if (api.signal.aborted) break;
      if (latest.id !== instance.id || latest.nodeId !== instance.nodeId || !latest.config.codexConfigEnabled || !latest.modelSelection) {
        throw new Error(api.unavailable);
      }
      const plan = planModelChange(latest, changes, action);
      if (plan.changes.length) {
        const modelSelection = ModelSelectionSchema.parse({ modelEntityIds: plan.modelEntityIds });
        await api.update(instance.id, { modelSelection });
      }
    } catch (error) {
      failures.set(instance.id, error);
    }
    api.progress(++done);
  }
  return failures;
}

import { isAiSessionEntityModelSelection, type AiSessionModelSelection, type AiSessionReasoningEffort } from '@task-handoff/protocol/ai-sessions';
import { sameModelSelection, type MobileModelGroup } from './model-selection';

export type FormatModelGroupSummary = (modelName: string, count: number) => string;

/**
 * 移动端不提供模型设置：目录为空且没有已选模型时，菜单顶部提示回控制面板配置。
 */
export type ModelSettingsMenuHint = {
  label: string;
  description: string;
  dismissLabel: string;
};

export const reasoningEfforts: AiSessionReasoningEffort[] = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'];

export function modelGroupSubtitle(
  group: MobileModelGroup,
  selection: AiSessionModelSelection | undefined,
  formatSummary: FormatModelGroupSummary,
) {
  // Show the entry's current label after a rename while the identity still matches.
  const selected = selection ? group.models.find((model) => sameModelSelection(model, selection)) : undefined;
  if ('builtinProvider' in group) {
    if (group.hint) return group.hint;
    const name = selected?.modelName ?? (group.models.length === 1 ? group.models[0].modelName : undefined);
    return [name, group.quota].filter(Boolean).join(' · ') || undefined;
  }
  if (selected) return selected.modelName;
  if (selection && isAiSessionEntityModelSelection(selection) && selection.modelEntityId === group.modelEntityId) return selection.modelName;
  const first = group.models[0]?.modelName || '';
  return group.models.length > 1 ? formatSummary(first, group.models.length) : first;
}

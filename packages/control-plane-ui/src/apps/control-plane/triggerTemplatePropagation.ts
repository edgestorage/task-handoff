import type {
  ControlPlaneTriggerTemplateCandidate,
  ControlPlaneTriggerTemplatePropagationResult,
} from "@task-handoff/protocol/triggers";

export type TriggerTemplatePropagationSummary = {
  success: number;
  failed: number;
  failedItems: ControlPlaneTriggerTemplatePropagationResult["results"];
  orphanFailures: ControlPlaneTriggerTemplatePropagationResult["partialFailures"];
};

export function triggerTemplateCandidateKey(entry: ControlPlaneTriggerTemplateCandidate) {
  return `${entry.instanceId}:${entry.candidate.sessionId}:${entry.candidate.sessionTriggerId}`;
}

export function defaultTriggerTemplatePropagationSelection(candidates: readonly ControlPlaneTriggerTemplateCandidate[]) {
  return candidates.filter((entry) => !entry.candidate.forked).map(triggerTemplateCandidateKey);
}

export function buildTriggerTemplatePropagationRequest(
  definitionHash: string,
  selected: readonly ControlPlaneTriggerTemplateCandidate[],
) {
  return {
    definitionHash,
    items: selected.map((entry) => ({
      instanceId: entry.instanceId,
      sessionId: entry.candidate.sessionId,
      sessionTriggerId: entry.candidate.sessionTriggerId,
    })),
    includeForked: selected.some((entry) => entry.candidate.forked),
  };
}

export function summarizeTriggerTemplatePropagation(
  result: ControlPlaneTriggerTemplatePropagationResult,
): TriggerTemplatePropagationSummary {
  const failedItems = result.results.filter((entry) => !entry.updated);
  const failedInstanceIds = new Set(failedItems.map((entry) => entry.instanceId));
  const orphanFailures = result.partialFailures.filter((failure) => !failure.instanceId || !failedInstanceIds.has(failure.instanceId));
  return {
    success: result.results.filter((entry) => entry.updated).length,
    failed: failedItems.length + orphanFailures.length,
    failedItems,
    orphanFailures,
  };
}

import type {
  SessionTrigger,
  SessionTriggerRun,
  TriggerRunChangedEvent,
  TriggerSessionChangedEvent,
  TriggerTemplate,
  TriggerTemplateChangedEvent,
} from "@task-handoff/protocol/triggers";

export function templateChangedEvent(
  template: Pick<TriggerTemplate, "templateId" | "definitionHash">,
  revision: number,
  change: TriggerTemplateChangedEvent["change"],
  instanceId?: string,
): TriggerTemplateChangedEvent {
  return {
    ...(instanceId ? { instanceId } : {}),
    templateId: template.templateId,
    definitionHash: template.definitionHash,
    revision,
    change,
  };
}

export function sessionChangedEvent(
  trigger: SessionTrigger,
  revision: number,
  change: TriggerSessionChangedEvent["change"],
  instanceId: string,
  sessionActive: boolean,
): TriggerSessionChangedEvent {
  return {
    instanceId,
    sessionId: trigger.target.aiSessionId,
    sessionTriggerId: trigger.sessionTriggerId,
    ...(trigger.templateRef?.templateId ? { templateId: trigger.templateRef.templateId } : {}),
    ...(trigger.sourceRef ? { sourceRef: trigger.sourceRef } : {}),
    revision,
    change,
    state: trigger.state,
    lifecycle: trigger.lifecycle,
    sessionActive,
    ...(trigger.maxRuns !== undefined ? { maxRuns: trigger.maxRuns } : {}),
    runsAccepted: trigger.runsAccepted,
    ...(trigger.expiresAt ? { expiresAt: trigger.expiresAt } : {}),
  };
}

export function runChangedEvent(
  trigger: SessionTrigger,
  run: SessionTriggerRun,
  revision: number,
): TriggerRunChangedEvent {
  return {
    instanceId: run.instanceId,
    sessionId: trigger.target.aiSessionId,
    sessionTriggerId: trigger.sessionTriggerId,
    runId: run.runId,
    revision,
    status: run.status,
    ...(run.delivery?.state ? { deliveryState: run.delivery.state } : {}),
  };
}

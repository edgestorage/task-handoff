import type { AiSessionMessageTrigger } from "@task-handoff/protocol/ai-sessions";

const TRIGGER_CONTEXT_HEADER = "[Trigger context - application metadata]";
const TRIGGER_CONTEXT_FOOTER = "[/Trigger context]";

function singleLineField(value: string) {
  return value.replace(/[\r\n]+/g, " ").trim();
}

export function buildTriggerDispatchContext(trigger: AiSessionMessageTrigger): string {
  const name = singleLineField(trigger.name);
  const triggerId = trigger.triggerId ? singleLineField(trigger.triggerId) : "";
  const eventSummary = trigger.eventSummary?.replace(/\r\n?/g, "\n").trim() || "";
  return [
    TRIGGER_CONTEXT_HEADER,
    "This message was sent automatically by a TaskHandoff trigger.",
    `name: ${name}`,
    ...(triggerId ? [`trigger_id: ${triggerId}`] : []),
    `source: ${trigger.sourceType}`,
    ...(eventSummary
      ? ["event_summary: |", ...eventSummary.split("\n").map((line) => `  ${line}`)]
      : []),
    TRIGGER_CONTEXT_FOOTER,
  ].join("\n");
}

import type { ControlledInstance } from "@task-handoff/protocol/control-plane";

type InstanceConfigPatch = Partial<Omit<ControlledInstance["config"], "aiSessionNextInputSuggestionModelSelection">> & {
  aiSessionNextInputSuggestionModelSelection?: ControlledInstance["config"]["aiSessionNextInputSuggestionModelSelection"] | null;
};

export function mergeControlledInstanceConfig(
  current: ControlledInstance["config"],
  patch: InstanceConfigPatch | undefined,
) {
  const next = patch ? { ...current, ...patch } : current;
  if (patch?.aiSessionNextInputSuggestionModelSelection === null) {
    delete (next as { aiSessionNextInputSuggestionModelSelection?: unknown }).aiSessionNextInputSuggestionModelSelection;
  }
  return next;
}

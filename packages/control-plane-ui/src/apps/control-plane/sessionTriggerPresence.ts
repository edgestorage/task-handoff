import type { InstanceBoardItem } from "../../api/types";

export function hasActiveSessionTrigger(
  instance: Pick<InstanceBoardItem, "triggers">,
  sessionId: string,
) {
  return instance.triggers?.activeSessionTriggerSessionIds?.includes(sessionId) === true;
}

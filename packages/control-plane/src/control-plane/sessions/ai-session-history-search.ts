import { AI_SESSION_HISTORY_SEARCH_RESULT_LIMIT, InstanceAiSessionHistorySearchResultSchema, type ControlPlaneAiSessionHistorySearchResult } from "@task-handoff/protocol/ai-sessions";
import { controlledInstanceAcceptsTraffic, controlledInstanceSupportsAiSessionHistorySearch, type ControlledInstance } from "@task-handoff/protocol/control-plane";

const CONCURRENCY = 4;
const INSTANCE_TIMEOUT_MS = 2_000;
const TOTAL_TIMEOUT_MS = 4_500;

export async function searchControlPlaneAiSessionHistory(
  visibleInstances: readonly ControlledInstance[],
  search: (instance: ControlledInstance, signal: AbortSignal) => Promise<unknown>,
  signal: AbortSignal,
): Promise<ControlPlaneAiSessionHistorySearchResult> {
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(TOTAL_TIMEOUT_MS)]);
  const hits: ControlPlaneAiSessionHistorySearchResult["hits"] = [];
  const coverage = { searched: 0, offline: 0, unsupported: 0, timedOut: 0, failed: 0, limited: false };
  const targets = visibleInstances.filter((instance) => {
    if (!instance.target.web || (instance.connectionStatus !== "online" && instance.agentStatus !== "online") || !controlledInstanceAcceptsTraffic(instance)) {
      coverage.offline += 1;
      return false;
    }
    if (!controlledInstanceSupportsAiSessionHistorySearch(instance.capabilities)) {
      coverage.unsupported += 1;
      return false;
    }
    return true;
  });
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, targets.length) }, async () => {
    while (!deadline.aborted && next < targets.length) {
      const instance = targets[next++]!;
      const budget = AbortSignal.any([deadline, AbortSignal.timeout(INSTANCE_TIMEOUT_MS)]);
      try {
        const payload = InstanceAiSessionHistorySearchResultSchema.parse(await search(instance, budget));
        budget.throwIfAborted();
        coverage.searched += 1;
        coverage.limited ||= payload.limited;
        for (const hit of payload.hits) hits.push({ ...hit, instanceId: instance.id });
      } catch {
        if (budget.aborted) coverage.timedOut += 1;
        else coverage.failed += 1;
      }
    }
  }));
  coverage.timedOut += targets.length - next;
  hits.sort((left, right) => Date.parse(right.updatedAt) - Date.parse(left.updatedAt)
    || left.instanceId.localeCompare(right.instanceId) || left.sessionId.localeCompare(right.sessionId) || left.turnId.localeCompare(right.turnId));
  coverage.limited ||= hits.length > AI_SESSION_HISTORY_SEARCH_RESULT_LIMIT;
  return { hits: hits.slice(0, AI_SESSION_HISTORY_SEARCH_RESULT_LIMIT), coverage };
}

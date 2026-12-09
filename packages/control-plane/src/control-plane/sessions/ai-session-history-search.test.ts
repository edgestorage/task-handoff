import assert from "node:assert/strict";
import test from "node:test";
import { searchControlPlaneAiSessionHistory } from "./ai-session-history-search.ts";

function instance(id: string, overrides: Record<string, unknown> = {}) {
  return {
    id,
    connectionStatus: "online",
    agentStatus: "online",
    ready: true,
    target: { web: true },
    capabilities: { features: { aiSessionHistorySearch: true } },
    ...overrides,
  } as never;
}

test("history search aggregates visible results and preserves partial coverage", async () => {
  const result = await searchControlPlaneAiSessionHistory([
    instance("online"),
    instance("offline", { connectionStatus: "offline", agentStatus: "offline" }),
    instance("old", { capabilities: { features: { aiSessionHistorySearch: false } } }),
    instance("failed"),
  ], async (target) => {
    if (target.id === "failed") throw new Error("search failed");
    return { limited: true, hits: [{ sessionId: "session", turnId: "turn", archived: false, updatedAt: "2026-12-09T00:00:00.000Z", snippet: "matched" }] };
  }, new AbortController().signal);
  assert.equal(result.coverage.searched, 1);
  assert.equal(result.coverage.offline, 1);
  assert.equal(result.coverage.unsupported, 1);
  assert.equal(result.coverage.failed, 1);
  assert.equal(result.coverage.limited, true);
  assert.deepEqual(result.hits.map((hit) => [hit.instanceId, hit.sessionId, hit.turnId]), [["online", "session", "turn"]]);
});

test("history search does not turn cancellation into an empty complete result", async () => {
  const controller = new AbortController();
  controller.abort();
  const result = await searchControlPlaneAiSessionHistory([instance("online")], async () => {
    throw new Error("must not run");
  }, controller.signal);
  assert.equal(result.hits.length, 0);
  assert.equal(result.coverage.timedOut, 1);
});

test("history search bounds concurrent instance requests", async () => {
  let active = 0;
  let maximum = 0;
  const instances = Array.from({ length: 6 }, (_, index) => instance(`online-${index}`));
  const result = await searchControlPlaneAiSessionHistory(instances, async (target) => {
    active += 1;
    maximum = Math.max(maximum, active);
    await new Promise((resolve) => setImmediate(resolve));
    active -= 1;
    return { limited: false, hits: [{ sessionId: target.id, turnId: "turn", archived: false, updatedAt: "2026-12-09T00:00:00.000Z", snippet: "matched" }] };
  }, new AbortController().signal);
  assert.equal(result.coverage.searched, 6);
  assert.equal(result.hits.length, 6);
  assert.equal(maximum, 4);
});

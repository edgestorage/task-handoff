import assert from "node:assert/strict";
import test from "node:test";
import { SessionTriggerSchema } from "@task-handoff/protocol/triggers";
import { applySessionTriggerDelta, parseSessionTriggerRuntimeEvent, sessionTriggerProjection, sessionTriggerRevisionGap } from "../src/session-trigger-state.ts";

function trigger(id: string, name = id) {
  return SessionTriggerSchema.parse({
    sessionTriggerId: id,
    definitionHash: "trg_0123456789abcdef",
    name,
    source: { type: "schedule", scheduleKind: "interval", intervalMs: 60_000 },
    action: { promptTemplate: "Continue" },
    policy: { maxConcurrentRuns: 1, whenBusy: "skip" },
    target: { type: "ai-session", aiSessionId: "session-a" },
    lifecycle: "temporary",
    state: "active",
    runsAccepted: 0,
    runsSkipped: 0,
    activeRunIds: [],
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  });
}

test("session trigger deltas apply upserts and removals without a full refresh", () => {
  const projection = sessionTriggerProjection({ revision: 4, sessionId: "session-a", triggers: [trigger("stg_a"), trigger("stg_b")] });
  const next = applySessionTriggerDelta(projection, {
    revision: 6,
    sessionId: "session-a",
    sinceRevision: 4,
    syncRequired: false,
    upserts: [trigger("stg_a", "Updated"), trigger("stg_c")],
    removedSessionTriggerIds: ["stg_b"],
  });
  assert.deepEqual(next.triggers.map((entry) => [entry.sessionTriggerId, entry.name]), [["stg_a", "Updated"], ["stg_c", "stg_c"]]);
  assert.equal(next.revision, 6);
  assert.equal(sessionTriggerRevisionGap(projection, 5), false);
  assert.equal(sessionTriggerRevisionGap(projection, 6), true);
});

test("session trigger syncRequired replaces the projection with the authoritative snapshot", () => {
  const projection = sessionTriggerProjection({ revision: 2, sessionId: "session-a", triggers: [trigger("stg_stale")] });
  const next = applySessionTriggerDelta(projection, {
    revision: 9,
    sessionId: "session-a",
    sinceRevision: 2,
    syncRequired: true,
    upserts: [trigger("stg_current")],
    removedSessionTriggerIds: [],
  });
  assert.deepEqual(next.triggers.map((entry) => entry.sessionTriggerId), ["stg_current"]);
  assert.equal(next.revision, 9);
  assert.equal(applySessionTriggerDelta(next, {
    revision: 8,
    sessionId: "session-a",
    sinceRevision: 7,
    syncRequired: false,
    upserts: [trigger("stg_old")],
    removedSessionTriggerIds: [],
  }), next);
});

test("session trigger runtime events are parsed through one boundary", () => {
  assert.deepEqual(parseSessionTriggerRuntimeEvent({
    instanceId: "inst_1",
    sessionId: "session-a",
    sessionTriggerId: "stg_a",
    revision: 3,
    change: "updated",
    state: "active",
    sessionActive: true,
  }), {
    kind: "session",
    payload: {
      instanceId: "inst_1",
      sessionId: "session-a",
      sessionTriggerId: "stg_a",
      revision: 3,
      change: "updated",
      state: "active",
      sessionActive: true,
    },
  });
  assert.equal(parseSessionTriggerRuntimeEvent({
    instanceId: "inst_1",
    sessionId: "session-a",
    sessionTriggerId: "stg_a",
    runId: "run_1",
    revision: 4,
    status: "completed",
  })?.kind, "run");
  assert.equal(parseSessionTriggerRuntimeEvent({ type: "trigger.updated" }), undefined);
});

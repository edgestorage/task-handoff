import assert from "node:assert/strict";
import test from "node:test";
import { SessionTriggerSchema } from "@task-handoff/protocol/triggers";
import {
  applyScriptTriggerRuntimeEvent,
  applySessionTriggerDelta,
  parseSessionTriggerRuntimeEvent,
  scriptTriggerRuntimeRevisionGap,
  sessionTriggerProjection,
  sessionTriggerRevisionGap,
} from "../src/session-trigger-state.ts";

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

function scriptTrigger(id: string, revision: number, status: "starting" | "running" | "stopped" | "error" = "running", lastOutputLine?: string) {
  return {
    ...trigger(id),
    source: { type: "script" as const, path: "scripts/check.sh", args: [], runWithInstance: true },
    scriptRuntime: { revision, status, ...(lastOutputLine ? { lastOutputLine } : {}) },
  };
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
  assert.equal(parseSessionTriggerRuntimeEvent({
    instanceId: "inst_1",
    sessionId: "session-a",
    sessionTriggerId: "stg_a",
    scriptRuntime: { revision: 2, status: "running", lastOutputLine: "working" },
  })?.kind, "script-runtime");
  assert.equal(parseSessionTriggerRuntimeEvent({ type: "trigger.updated" }), undefined);
});

test("script runtime events apply contiguous revisions and expose gaps", () => {
  const projection = sessionTriggerProjection({
    revision: 5,
    sessionId: "session-a",
    triggers: [scriptTrigger("stg_script", 1, "starting"), trigger("stg_other")],
  });
  const next = applyScriptTriggerRuntimeEvent(projection, {
    instanceId: "inst_1",
    sessionId: "session-a",
    sessionTriggerId: "stg_script",
    scriptRuntime: { revision: 2, status: "running", lastOutputLine: "step 2" },
  });
  assert.deepEqual(next.triggers[0].scriptRuntime, { revision: 2, status: "running", lastOutputLine: "step 2" });
  assert.equal(next.triggers[0].state, "active");
  assert.equal(next.triggers[1].scriptRuntime, undefined);

  const stale = applyScriptTriggerRuntimeEvent(next, {
    instanceId: "inst_1",
    sessionId: "session-a",
    sessionTriggerId: "stg_script",
    scriptRuntime: { revision: 2, status: "error", lastOutputLine: "stale" },
  });
  assert.equal(stale, next);
  assert.equal(scriptTriggerRuntimeRevisionGap(projection.triggers[0], 2), false);
  assert.equal(scriptTriggerRuntimeRevisionGap(projection.triggers[0], 3), true);
  assert.equal(scriptTriggerRuntimeRevisionGap(undefined, 1), false);
  assert.equal(scriptTriggerRuntimeRevisionGap(undefined, 2), true);
  assert.throws(() => applyScriptTriggerRuntimeEvent(projection, {
    instanceId: "inst_1",
    sessionId: "session-b",
    sessionTriggerId: "stg_script",
    scriptRuntime: { revision: 2, status: "running" },
  }), /belongs to session-b/);
});

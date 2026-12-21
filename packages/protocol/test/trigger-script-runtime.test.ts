import assert from "node:assert/strict";
import test from "node:test";
import {
  emptyTriggerCapabilities,
  SessionTriggerSnapshotSchema,
  TriggerCapabilitiesSchema,
  TriggerScriptRuntimeChangedEventSchema,
} from "../src/triggers.ts";

const now = "2026-12-17T00:00:00.000Z";

function scriptTrigger() {
  return {
    sessionTriggerId: "stg_runtime_0001",
    definitionHash: "trg_0123456789abcdef",
    name: "Watcher",
    source: { type: "script", path: "scripts/watch.sh", args: ["--watch"], runWithInstance: true },
    action: { promptTemplate: "Continue" },
    policy: { maxConcurrentRuns: 1, whenBusy: "skip" },
    target: { type: "ai-session", aiSessionId: "session-a" },
    lifecycle: "temporary",
    state: "active",
    runsAccepted: 0,
    runsSkipped: 0,
    activeRunIds: [],
    createdAt: now,
    updatedAt: now,
  };
}

test("session trigger snapshots carry an additive script runtime view", () => {
  const snapshot = SessionTriggerSnapshotSchema.parse({
    revision: 3,
    sessionId: "session-a",
    futureSnapshotField: true,
    triggers: [{
      ...scriptTrigger(),
      futureTriggerField: true,
      scriptRuntime: {
        revision: 4,
        status: "running",
        lastOutputLine: "watching for changes",
        futureRuntimeField: true,
      },
    }],
  });

  assert.equal(snapshot.triggers[0].scriptRuntime?.status, "running");
  assert.deepEqual(snapshot.triggers[0].scriptRuntime, {
    revision: 4,
    status: "running",
    lastOutputLine: "watching for changes",
  });
});

test("session trigger snapshots expose only the pending admission timestamps", () => {
  const snapshot = SessionTriggerSnapshotSchema.parse({
    revision: 5,
    sessionId: "session-a",
    triggers: [{
      ...scriptTrigger(),
      pending: {
        since: now,
        updatedAt: now,
        pendingId: "pend_private",
        eventSummary: "private event body",
      },
    }],
  });

  assert.deepEqual(snapshot.triggers[0].pending, { since: now, updatedAt: now });
});

test("script runtime events parse independently from session and run changes", () => {
  const event = TriggerScriptRuntimeChangedEventSchema.parse({
    instanceId: "inst_1",
    sessionId: "session-a",
    sessionTriggerId: "stg_runtime_0001",
    scriptRuntime: { revision: 2, status: "error", lastOutputLine: "permission denied" },
    futureEventField: true,
  });
  assert.deepEqual(event, {
    instanceId: "inst_1",
    sessionId: "session-a",
    sessionTriggerId: "stg_runtime_0001",
    scriptRuntime: { revision: 2, status: "error", lastOutputLine: "permission denied" },
  });
  assert.equal(TriggerScriptRuntimeChangedEventSchema.safeParse({
    instanceId: "inst_1",
    sessionId: "session-a",
    sessionTriggerId: "stg_runtime_0001",
    scriptRuntime: { status: "unknown" },
  }).success, false);
});

test("script runtime capability remains additive and defaults off", () => {
  assert.equal(emptyTriggerCapabilities().scriptRuntime, false);
  assert.equal(TriggerCapabilitiesSchema.parse({ scriptRuntime: true }).scriptRuntime, true);
});

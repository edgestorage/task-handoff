import assert from "node:assert/strict";
import test from "node:test";
import { SessionTriggerSchema } from "@task-handoff/protocol/triggers";
import { SessionTriggerStateStore } from "../src/apps/control-plane/sessionTriggerState.ts";

function trigger(id, name = id) {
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

function fakeClient({ snapshots = [], deltas = [] } = {}) {
  const calls = [];
  return {
    calls,
    triggers: {
      async listSessionTriggers(instanceId, sessionId) {
        calls.push(["snapshot", instanceId, sessionId]);
        return snapshots.shift() || { revision: 0, sessionId, triggers: [] };
      },
      async syncSessionTriggers(instanceId, sessionId, sinceRevision) {
        calls.push(["delta", instanceId, sessionId, sinceRevision]);
        return deltas.shift() || {
          revision: sinceRevision,
          sessionId,
          sinceRevision,
          syncRequired: false,
          upserts: [],
          removedSessionTriggerIds: [],
        };
      },
    },
  };
}

test("session trigger state loads a snapshot and applies event deltas", async () => {
  const store = new SessionTriggerStateStore();
  const client = fakeClient({
    snapshots: [{ revision: 3, sessionId: "session-a", triggers: [trigger("stg_a")] }],
    deltas: [{
      revision: 5,
      sessionId: "session-a",
      sinceRevision: 3,
      syncRequired: false,
      upserts: [trigger("stg_a", "Updated"), trigger("stg_b")],
      removedSessionTriggerIds: [],
    }],
  });
  store.track("instance-a", "session-a");
  await store.recover("instance-a", "session-a", client);
  assert.equal(store.get("instance-a", "session-a").projection.revision, 3);
  assert.equal(store.get("instance-a", "session-a").projection.triggers.length, 1);

  assert.equal(store.applyEvent({
    instanceId: "instance-a",
    sessionId: "session-a",
    sessionTriggerId: "stg_a",
    revision: 5,
    change: "updated",
  }, client), true);
  await new Promise((resolve) => setTimeout(resolve, 0));
  await new Promise((resolve) => setTimeout(resolve, 0));
  const state = store.get("instance-a", "session-a");
  assert.equal(state.projection.revision, 5);
  assert.deepEqual(state.projection.triggers.map((entry) => [entry.sessionTriggerId, entry.name]), [["stg_a", "Updated"], ["stg_b", "stg_b"]]);
  assert.deepEqual(client.calls, [["snapshot", "instance-a", "session-a"], ["delta", "instance-a", "session-a", 3]]);
});

test("session trigger state ignores duplicate events and uses syncRequired snapshots", async () => {
  const store = new SessionTriggerStateStore();
  const client = fakeClient({
    snapshots: [{ revision: 2, sessionId: "session-a", triggers: [trigger("stg_stale")] }],
    deltas: [{
      revision: 8,
      sessionId: "session-a",
      sinceRevision: 2,
      syncRequired: true,
      upserts: [trigger("stg_current")],
      removedSessionTriggerIds: [],
    }],
  });
  store.track("instance-a", "session-a");
  await store.recover("instance-a", "session-a", client);
  store.applyEvent({ instanceId: "instance-a", sessionId: "session-a", sessionTriggerId: "stg_current", revision: 2, change: "created" }, client);
  assert.equal(client.calls.length, 1);
  store.applyEvent({ instanceId: "instance-a", sessionId: "session-a", sessionTriggerId: "stg_current", revision: 8, change: "created" }, client);
  await new Promise((resolve) => setTimeout(resolve, 0));
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(store.get("instance-a", "session-a").projection.triggers.map((entry) => entry.sessionTriggerId), ["stg_current"]);
  assert.equal(store.get("instance-a", "session-a").projection.revision, 8);
});

test("session trigger state only tracks open sessions and recovers them on reconnect", async () => {
  const store = new SessionTriggerStateStore();
  const client = fakeClient({
    snapshots: [
      { revision: 4, sessionId: "session-a", triggers: [trigger("stg_a")] },
    ],
  });
  assert.equal(store.applyEvent({ instanceId: "instance-a", sessionId: "session-a", sessionTriggerId: "stg_a", revision: 4, change: "created" }, client), true);
  assert.equal(client.calls.length, 0);
  store.track("instance-a", "session-a");
  await store.recoverOpen(client);
  assert.equal(store.get("instance-a", "session-a").projection.revision, 4);
  assert.deepEqual(client.calls, [["snapshot", "instance-a", "session-a"]]);
});

test("a reset session trigger entry still recovers from the next socket generation", async () => {
  const store = new SessionTriggerStateStore();
  const client = fakeClient({
    snapshots: [
      { revision: 4, sessionId: "session-a", triggers: [trigger("stg_a")] },
      { revision: 6, sessionId: "session-a", triggers: [trigger("stg_a", "Recovered")] },
    ],
  });
  store.track("instance-a", "session-a");
  await store.recover("instance-a", "session-a", client);

  store.reset();
  assert.equal(store.get("instance-a", "session-a").phase, "stale");
  await store.recoverOpen(client);

  const state = store.get("instance-a", "session-a");
  assert.equal(state.phase, "ready");
  assert.equal(state.projection.revision, 6);
  assert.equal(state.projection.triggers[0].name, "Recovered");
});

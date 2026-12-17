import assert from "node:assert/strict";
import test from "node:test";
import { SessionTriggerSchema, SessionTriggerViewSchema } from "@task-handoff/protocol/triggers";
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

function scriptTrigger(id, scriptRuntime) {
  return SessionTriggerViewSchema.parse({
    ...trigger(id),
    source: { type: "script", path: "scripts/check.sh", args: [], runWithInstance: true },
    scriptRuntime,
  });
}

async function settle() {
  await new Promise((resolve) => setTimeout(resolve, 0));
  await new Promise((resolve) => setTimeout(resolve, 0));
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

test("session trigger state applies contiguous script runtime events and ignores stale ones", async () => {
  const store = new SessionTriggerStateStore();
  const client = fakeClient({
    snapshots: [{
      revision: 3,
      sessionId: "session-a",
      triggers: [scriptTrigger("stg_script", { revision: 1, status: "starting" })],
    }],
  });
  store.track("instance-a", "session-a");
  await store.recover("instance-a", "session-a", client);

  assert.equal(store.applyEvent({
    instanceId: "instance-a",
    sessionId: "session-a",
    sessionTriggerId: "stg_script",
    scriptRuntime: { revision: 2, status: "running", lastOutputLine: "watching files" },
  }, client), true);
  let projection = store.get("instance-a", "session-a").projection;
  assert.deepEqual(projection.triggers[0].scriptRuntime, {
    revision: 2,
    status: "running",
    lastOutputLine: "watching files",
  });
  assert.equal(projection.revision, 3);

  assert.equal(store.applyEvent({
    instanceId: "instance-a",
    sessionId: "session-a",
    sessionTriggerId: "stg_script",
    scriptRuntime: { revision: 2, status: "error", lastOutputLine: "stale" },
  }, client), true);
  projection = store.get("instance-a", "session-a").projection;
  assert.deepEqual(projection.triggers[0].scriptRuntime, {
    revision: 2,
    status: "running",
    lastOutputLine: "watching files",
  });
  assert.deepEqual(client.calls, [["snapshot", "instance-a", "session-a"]]);
});

test("session trigger state recovers authoritatively when a script runtime revision gaps", async () => {
  const store = new SessionTriggerStateStore();
  const client = fakeClient({
    snapshots: [
      {
        revision: 3,
        sessionId: "session-a",
        triggers: [scriptTrigger("stg_script", { revision: 1, status: "starting" })],
      },
      {
        revision: 4,
        sessionId: "session-a",
        triggers: [scriptTrigger("stg_script", { revision: 4, status: "stopped", lastOutputLine: "done" })],
      },
    ],
  });
  store.track("instance-a", "session-a");
  await store.recover("instance-a", "session-a", client);

  assert.equal(store.applyEvent({
    instanceId: "instance-a",
    sessionId: "session-a",
    sessionTriggerId: "stg_script",
    scriptRuntime: { revision: 4, status: "stopped", lastOutputLine: "done" },
  }, client), true);
  await settle();

  const projection = store.get("instance-a", "session-a").projection;
  assert.equal(projection.revision, 4);
  assert.deepEqual(projection.triggers[0].scriptRuntime, {
    revision: 4,
    status: "stopped",
    lastOutputLine: "done",
  });
  assert.deepEqual(client.calls, [
    ["snapshot", "instance-a", "session-a"],
    ["snapshot", "instance-a", "session-a"],
  ]);
});

test("session trigger state recovers after a script runtime event arrives during an in-flight sync", async () => {
  const store = new SessionTriggerStateStore();
  let releaseDelta;
  const deltaGate = new Promise((resolve) => { releaseDelta = resolve; });
  const calls = [];
  const client = {
    triggers: {
      async listSessionTriggers(instanceId, sessionId) {
        calls.push(["snapshot", instanceId, sessionId]);
        const recovered = calls.filter((call) => call[0] === "snapshot").length > 1;
        return {
          revision: recovered ? 4 : 3,
          sessionId,
          triggers: [scriptTrigger("stg_script", recovered
            ? { revision: 2, status: "running", lastOutputLine: "watching files" }
            : { revision: 1, status: "starting" })],
        };
      },
      async syncSessionTriggers(instanceId, sessionId, sinceRevision) {
        calls.push(["delta", instanceId, sessionId, sinceRevision]);
        await deltaGate;
        return {
          revision: 4,
          sessionId,
          sinceRevision,
          syncRequired: false,
          upserts: [scriptTrigger("stg_script", { revision: 1, status: "starting" })],
          removedSessionTriggerIds: [],
        };
      },
    },
  };
  store.track("instance-a", "session-a");
  await store.recover("instance-a", "session-a", client);

  const pending = store.recover("instance-a", "session-a", client);
  assert.deepEqual(calls, [
    ["snapshot", "instance-a", "session-a"],
    ["delta", "instance-a", "session-a", 3],
  ]);
  assert.equal(store.applyEvent({
    instanceId: "instance-a",
    sessionId: "session-a",
    sessionTriggerId: "stg_script",
    scriptRuntime: { revision: 2, status: "running", lastOutputLine: "watching files" },
  }, client), true);
  releaseDelta();
  await pending;
  await settle();

  const projection = store.get("instance-a", "session-a").projection;
  assert.equal(projection.revision, 4);
  assert.deepEqual(projection.triggers[0].scriptRuntime, {
    revision: 2,
    status: "running",
    lastOutputLine: "watching files",
  });
  assert.deepEqual(calls, [
    ["snapshot", "instance-a", "session-a"],
    ["delta", "instance-a", "session-a", 3],
    ["snapshot", "instance-a", "session-a"],
  ]);
});

test("session trigger state recovers only tracked sessions for one instance", async () => {
  const store = new SessionTriggerStateStore();
  const client = fakeClient({
    snapshots: [
      { revision: 1, sessionId: "session-a", triggers: [] },
      { revision: 1, sessionId: "session-b", triggers: [] },
      { revision: 1, sessionId: "session-c", triggers: [] },
      { revision: 2, sessionId: "session-a", triggers: [trigger("stg_a")] },
      { revision: 2, sessionId: "session-b", triggers: [trigger("stg_b")] },
    ],
  });
  store.track("instance-a", "session-a");
  store.track("instance-a", "session-b");
  store.track("instance-b", "session-c");
  await Promise.all([
    store.recover("instance-a", "session-a", client),
    store.recover("instance-a", "session-b", client),
    store.recover("instance-b", "session-c", client),
  ]);
  client.calls.length = 0;

  assert.equal(await store.recoverInstance("instance-a", client), true);
  assert.deepEqual(client.calls, [
    ["snapshot", "instance-a", "session-a"],
    ["snapshot", "instance-a", "session-b"],
  ]);
  assert.equal(store.get("instance-a", "session-a").projection.revision, 2);
  assert.equal(store.get("instance-a", "session-b").projection.revision, 2);
  assert.equal(store.get("instance-b", "session-c").projection.revision, 1);

  assert.equal(await store.recoverInstance("instance-missing", client), false);
  assert.equal(client.calls.length, 2);
});

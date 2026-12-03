import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import ts from "typescript";
import * as vue from "vue";
import * as client from "@task-handoff/control-plane-client";
import { AiSessionEventType } from "@task-handoff/protocol/ai-sessions";
import { createSessionStreamRecovery } from "../src/apps/control-plane/sessionStreamRecovery.ts";
import { createStreamingMessagesStore, streamingSessionKey } from "../src/apps/control-plane/useStreamingMessagesStore.ts";

const source = fs.readFileSync(new URL("../src/apps/control-plane/useAiSessionStore.ts", import.meta.url), "utf8");
const eventSource = fs.readFileSync(new URL("../src/apps/control-plane/useControlPlaneEvents.ts", import.meta.url), "utf8");
const compiled = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;

const instanceId = "instance";
const sessionId = "session";
const turnId = "turn";
const itemId = "item";
const streamId = "stream";
const updatedAt = "2026-12-03T08:00:00.000Z";
const position = (offset, itemSequence = 1, generation = streamId) => ({ offset, itemSequence, streamId: generation });
const message = { turnId, itemId, text: "prefix", position: position(6) };
const idle = { id: sessionId, status: "idle", latestTurnRef: { id: "previous-turn", bodyRevision: "previous-body" } };
const running = { id: sessionId, status: "running", activeTurnId: turnId };

function setup(t, initial, initialStream = streamId) {
  const snapshot = (session) => ({ sessions: [{ agent: "codex", startedAt: updatedAt, updatedAt, ...session }], updatedAt });
  const data = vue.shallowRef({ instances: [{ instanceId, streamId: initialStream, revision: 1, aiSessions: snapshot(initial) }] });
  const streaming = createStreamingMessagesStore();
  const controller = new AbortController();
  const scope = vue.effectScope();
  const reads = [];
  t.after(() => { controller.abort(); scope.stop(); });
  const modules = {
    vue,
    "@tanstack/vue-query": { useQueryClient: () => ({
      getQueryData: () => data.value,
      setQueryData: (_key, update) => { data.value = update(data.value); },
    }) },
    "@task-handoff/control-plane-client": client,
    "../../api/sharedClient": { sharedAiSessionsApi: {
      activeMessage: () => new Promise(resolve => reads.push(resolve)),
    } },
    "../../api/types": { AiSessionEventType },
    "./sessionStreamRecovery.ts": { createSessionStreamRecovery },
    "./useStreamingMessagesStore.ts": { streamingSessionKey, useStreamingMessagesStore: () => streaming },
    "./useAiSessionTimelineStore.ts": { useAiSessionTimelineStore: () => ({}) },
  };
  const exports = {};
  new Function("require", "exports", compiled)((name) => {
    assert.ok(name in modules, `unexpected import ${name}`);
    return modules[name];
  }, exports);
  const store = scope.run(() => exports.useAiSessionStore({
    boardInstances: () => [], aiSessions: () => data.value, queryKey: () => ["sessions", "*"],
  }));
  return {
    begin: () => store.recoverActiveMessage(instanceId, sessionId, controller.signal),
    resolve: (snapshot = message) => reads.shift()({ message: snapshot }),
    publish: (session, generation = streamId) => {
      const entry = data.value.instances[0];
      const revision = generation === entry.streamId ? entry.revision + 1 : 1;
      assert.ok(store.applyEvent({ type: AiSessionEventType.Snapshot, payload: {
        meta: { instanceId, streamId: generation, revision, traceId: "snapshot", generatedAt: updatedAt, reason: "provider-event" },
        snapshot: { ...snapshot(session), runningCount: 0, waitingCount: 0, staleCount: 0 },
      } }));
      return vue.nextTick();
    },
    push: (delta, offset, sequence = 1, item = itemId) => store.applyMessageDelta({ instanceId, sessionId, turnId, itemId: item, delta, generatedAt: updatedAt }, { position: position(offset, sequence) }),
    abort: () => controller.abort(),
    visible: () => streaming.activeMessage(instanceId, sessionId).value?.value.receivedText,
    needsRecovery: () => store.activeMessageNeedsRecovery(instanceId, sessionId),
  };
}

test("an early active-message read joins a buffered suffix when running authority arrives", async (t) => {
  const harness = setup(t, idle);
  harness.push(" suffix", 6);
  assert.equal(harness.needsRecovery(), true);
  const read = harness.begin();
  harness.resolve();
  await read;
  assert.equal(harness.visible(), undefined);
  await harness.publish(idle);
  assert.equal(harness.needsRecovery(), false);
  await harness.publish(running);
  assert.equal(harness.visible(), "prefix suffix");
  assert.equal(harness.needsRecovery(), false);
  harness.push(" suffix", 6);
  assert.equal(harness.visible(), "prefix suffix");
});

test("a deferred prefix prevents redundant reads but does not conceal a later gap", async (t) => {
  const harness = setup(t, idle);
  const read = harness.begin();
  harness.resolve();
  await read;
  harness.push(" suffix", 6);
  assert.equal(harness.needsRecovery(), false);
  harness.push(" tail", 16);
  assert.equal(harness.needsRecovery(), true);
  harness.push("new item suffix", 6, 2, "new-item");
  assert.equal(harness.needsRecovery(), true);
});

test("a deferred prefix is not applied after the subscription is aborted", async (t) => {
  const harness = setup(t, idle);
  const read = harness.begin();
  harness.resolve();
  await read;
  harness.abort();
  await harness.publish(running);
  assert.equal(harness.visible(), undefined);
});

test("a deferred prefix does not cross an instance generation change", async (t) => {
  const harness = setup(t, idle);
  const read = harness.begin();
  harness.resolve();
  await read;
  await harness.publish(running, "replacement-stream");
  assert.equal(harness.visible(), undefined);
});

test("a prefix from a replacement instance waits for the same generation's snapshot", async (t) => {
  const harness = setup(t, running);
  const read = harness.begin();
  harness.resolve({ ...message, position: position(6, 1, "replacement-stream") });
  await read;
  assert.equal(harness.visible(), undefined);
  await harness.publish(running, "replacement-stream");
  assert.equal(harness.visible(), "prefix");
});

test("a newer positioned item stays active when an older prefix arrives", async (t) => {
  const harness = setup(t, running);
  const read = harness.begin();
  harness.push("new item", 0, 2, "new-item");
  harness.resolve();
  await read;
  assert.equal(harness.visible(), "new item");
});

test("a deferred reply is not reactivated once the same turn is complete", async (t) => {
  const harness = setup(t, idle);
  harness.push(" suffix", 6);
  const read = harness.begin();
  harness.resolve();
  await read;
  await harness.publish({ id: sessionId, status: "idle", latestTurnRef: { id: turnId, bodyRevision: "completed" }, lastMessageItemId: itemId });
  assert.equal(harness.visible(), undefined);
  assert.equal(harness.needsRecovery(), false);
});

test("message subscription readiness skips recovery only when the producer reports no active message", () => {
  assert.match(eventSource, /sessionId: entry\.sessionId/);
  assert.match(eventSource, /ready\.data\.hasActiveMessage !== false\) recoverActiveMessage/);
});

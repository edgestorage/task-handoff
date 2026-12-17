import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import { NodeAgentState } from "../src/state.ts";
import { nodeAgentStorePaths } from "../src/persistence/paths.ts";

function fixture(t: test.TestContext) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "th-operation-intent-"));
  const paths = nodeAgentStorePaths(directory);
  const state = new NodeAgentState(paths, "node_intent", undefined, undefined, 8091, "linux");
  state.init();
  const instance = state.createInstance({
    id: "inst_intent", runtimeId: "runtime_local_host", name: "intent",
    source: { type: "local-folder", path: directory }, sourceSnapshot: {}, modelSelection: {},
  });
  t.after(async () => { await state.persistence.close(); fs.rmSync(directory, { recursive: true, force: true }); });
  return { state, instance, paths };
}

test("duplicate creation and WSL retention rejection preserve instance and intent", (context) => {
  const { state, instance } = fixture(context);
  const runtime = state.nodeRuntimes.put({ ...state.requireRuntime(instance.runtimeId), type: "wsl", id: "runtime_windows" });
  const input = { id: instance.id, runtimeId: runtime.id, source: { type: "managed" as const }, sourceSnapshot: {}, modelSelection: {} };
  assert.throws(() => state.createInstance(input), { code: "INSTANCE_ALREADY_EXISTS" });
  assert.deepEqual(state.requireInstance(instance.id), instance);
  const created = state.createInstance({ ...input, id: "inst_windows" });
  const intent = state.instanceOperationIntent(created.id);
  assert.throws(() => state.requestInstanceOperation(created.id, { action: "delete", deleteVolumes: false }), { code: "WSL_STORAGE_RETENTION_UNSUPPORTED" });
  assert.deepEqual(state.requireInstance(created.id), created);
  assert.deepEqual(state.instanceOperationIntent(created.id), intent);
  assert.equal(state.requestInstanceOperation(created.id, { action: "delete", deleteVolumes: true }).status, "deleting");
});

test("accepted intent and status commit together; rolled-back writes publish no event", (t) => {
  const { state, instance, paths } = fixture(t);
  const events: unknown[] = [];
  state.controlledInstances.setOnStored((value) => {
    events.push({ status: value.status, intent: state.instanceOperationIntent(value.id) });
  });
  const inject = new DatabaseSync(paths.databasePath);
  inject.exec(`CREATE TRIGGER fail_intent BEFORE INSERT ON na_instance_operation_intents
    BEGIN SELECT RAISE(ABORT, 'injected intent failure'); END`);
  assert.throws(() => state.requestInstanceOperation(instance.id, { action: "stop" }), /injected intent failure/);
  assert.equal(state.requireInstance(instance.id).status, "created");
  assert.deepEqual(state.instanceOperationIntent(instance.id), { action: "stop", requestRevision: instance.stateRevision });
  assert.deepEqual(events, []);
  inject.exec("DROP TRIGGER fail_intent");
  inject.close();
  const stopping = state.requestInstanceOperation(instance.id, { action: "stop" });
  assert.deepEqual(events, [{ status: "stopping", intent: { action: "stop", requestRevision: stopping.stateRevision } }]);
});

test("stop authority survives newer process observations and stale lifecycle completions", (t) => {
  const { state, instance } = fixture(t);
  state.requestInstanceOperation(instance.id, { action: "start" });
  const baseline = state.requireInstance(instance.id);
  const stopping = state.requestInstanceOperation(instance.id, { action: "stop" });
  const report = state.controlledInstances.putObservation({ ...baseline, status: "running", ready: true });
  assert.equal(report.status, "stopping");
  assert.equal(report.ready, false);
  const failed = state.applyInstanceLifecycle(instance.id, { type: "start-failed", error: new Error("old start cancelled") });
  assert.equal(failed.status, "stopping");
  assert.deepEqual(state.instanceOperationIntent(instance.id), { action: "stop", requestRevision: stopping.stateRevision });
  state.applyInstanceLifecycle(instance.id, { type: "stop-completed" });
  assert.equal(state.controlledInstances.putObservation({ ...baseline, status: "running", ready: true }).status, "stopped");
  state.requestInstanceOperation(instance.id, { action: "start" });
  assert.equal(state.controlledInstances.putObservation({ ...baseline, status: "running", ready: true }).status, "running");
});

test("delete policy and request revision survive restart; observations cannot overwrite them", (t) => {
  const { state, instance, paths } = fixture(t);
  const accepted = state.requestInstanceOperation(instance.id, { action: "delete", deleteVolumes: false });
  state.controlledInstances.putObservation({ ...instance, status: "running", ready: true });
  const reopened = new NodeAgentState(paths, "node_intent", undefined, undefined, 8091, "linux");
  t.after(() => reopened.persistence.close());
  assert.deepEqual(reopened.instanceOperationIntent(instance.id), { action: "delete", deleteVolumes: false, requestRevision: accepted.stateRevision });
  assert.equal(reopened.requireInstance(instance.id).status, "deleting");
  assert.equal("operationIntent" in reopened.requireInstance(instance.id), false);
  reopened.controlledInstances.delete(instance.id);
  assert.equal(reopened.instanceOperationIntent(instance.id), undefined);
});

test("each explicit HTTP-equivalent request captures a fresh revision; internal reads do not", (t) => {
  const { state, instance } = fixture(t);
  const first = state.requestInstanceOperation(instance.id, { action: "restart" });
  const captured = state.instanceOperationIntent(instance.id);
  state.controlledInstances.putObservation({ ...first, status: "running" });
  assert.deepEqual(state.instanceOperationIntent(instance.id), captured);
  const second = state.requestInstanceOperation(instance.id, { action: "restart" });
  assert.ok(second.stateRevision > first.stateRevision);
  assert.equal(state.instanceOperationIntent(instance.id)?.requestRevision, second.stateRevision);
});

test("intent events remain deferred through an enclosing asynchronous transaction", async (t) => {
  const { state, instance } = fixture(t);
  const events: unknown[] = [];
  state.controlledInstances.setOnStored((value) => events.push(value.status));
  await state.persistence.transaction(async () => {
    state.requestInstanceOperation(instance.id, { action: "stop" });
    await Promise.resolve();
    assert.deepEqual(events, []);
  });
  assert.deepEqual(events, ["stopping"]);
});

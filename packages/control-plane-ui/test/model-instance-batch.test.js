import assert from "node:assert/strict";
import test from "node:test";
import { migratedModelEntityId } from "@task-handoff/protocol/control-plane";
import { applyModelBatch, planModelChange } from "../src/apps/control-plane/settings/modelInstanceBatch.ts";

const model = (id, nodeId) => ({
  id, enabled: true, locations: [{ type: nodeId ? "node" : "control-plane", nodeId, enabled: true }],
});
const instance = (id, modelEntityIds) => ({
  id, nodeId: "east", config: { codexConfigEnabled: true }, modelSelection: { modelEntityIds },
});

test("adding multiple models appends only enabled, eligible and missing models in registry order", () => {
  const current = instance("one", ["third", "first"]);
  const models = [model("first"), model("second"), model("local", "east"), model("remote", "west"),
    { ...model("off"), enabled: false }, { ...model("disabled"), locations: [{ type: "control-plane", enabled: false }] }];
  const plan = planModelChange(current, models, "add");
  assert.deepEqual(plan.modelEntityIds, ["third", "first", "second", "local"]);
  assert.deepEqual(plan.changes.map((item) => item.id), ["second", "local"]);
  assert.deepEqual(current.modelSelection.modelEntityIds, ["third", "first"]);
});

test("legacy assignments resolve to their migrated identity, never to another model with the same content", () => {
  const current = instance("one");
  current.modelSelection = { codexModelHash: "old", claudeModelHash: "old", opencodeModelHash: "other" };
  const migrated = model(migratedModelEntityId("old"));
  const copy = { ...model("copy"), revision: "old" };
  assert.deepEqual(planModelChange(current, [migrated], "add").changes, []);
  assert.deepEqual(planModelChange(current, [copy], "remove").changes, []);
  assert.deepEqual(planModelChange(current, [migrated], "remove").modelEntityIds, ["other"]);
  current.modelSelection.modelEntityIds = [];
  assert.deepEqual(planModelChange(current, [migrated], "add").modelEntityIds, [migrated.id]);
});

test("removing the last assignment sends an explicit empty list even for a disabled model", async () => {
  const current = instance("one", ["off"]);
  const writes = [];
  const failures = await applyModelBatch([{ instance: current, changes: [{ ...model("off"), enabled: false }] }], "remove", {
    signal: new AbortController().signal, read: async () => current, update: async (...args) => writes.push(args), progress() {},
  });
  assert.equal(failures.size, 0);
  assert.deepEqual(writes, [["one", { modelSelection: { modelEntityIds: [] } }]]);
});

test("submission rechecks each instance, preserves concurrent changes and continues after read or write failures", async () => {
  const targets = ["offline", "already", "moved", "disabled", "denied", "ok"].map((id) => ({
    instance: instance(id, ["old"]), changes: [model("new")],
  }));
  const writes = [];
  const progress = [];
  const failures = await applyModelBatch(targets, "add", {
    signal: new AbortController().signal, unavailable: "unavailable", progress: (count) => progress.push(count),
    async read(id) {
      if (id === "offline") throw new Error("offline");
      if (id === "already") return instance(id, ["new"]);
      if (id === "moved") return { ...instance(id, []), nodeId: "west" };
      if (id === "disabled") return { ...instance(id, []), config: { codexConfigEnabled: false } };
      return instance(id, ["concurrent", "old"]);
    },
    async update(id, input) {
      if (id === "denied") throw new Error("denied");
      writes.push([id, input]);
    },
  });
  assert.deepEqual([...failures.keys()], ["offline", "moved", "disabled", "denied"]);
  assert.deepEqual(progress, [1, 2, 3, 4, 5, 6]);
  assert.deepEqual(writes, [["ok", { modelSelection: { modelEntityIds: ["concurrent", "old", "new"] } }]]);
});

test("closing during a read prevents subsequent writes and reads", async () => {
  const controller = new AbortController();
  const reads = [];
  const writes = [];
  await applyModelBatch(["one", "two"].map((id) => ({ instance: instance(id, []), changes: [model("new")] })), "add", {
    signal: controller.signal, progress() {}, update: async (id) => writes.push(id),
    async read(id) { reads.push(id); controller.abort(); return instance(id, []); },
  });
  assert.deepEqual(reads, ["one"]);
  assert.deepEqual(writes, []);
});

import assert from "node:assert/strict";
import test from "node:test";
import { ControlledInstanceCreator } from "../src/control-plane/instances/creator.ts";

const timestamp = "2026-12-22T00:00:00.000Z";

function fixture() {
  const calls = [];
  const createdInputs = [];
  let modelSelectionSeen;
  const instance = {
    id: "inst_one",
    registrationToken: "registration-token",
    connectionStatus: "offline",
    agentStatus: "offline",
    modelSelection: {},
    config: {},
  };
  const gateway = {
    createInstance: async (_node, input) => {
      calls.push("create");
      createdInputs.push(input);
      instance.id = input.id;
      instance.modelSelection = input.modelSelection;
      instance.config = { ...instance.config, ...(input.config || {}) };
      return instance;
    },
    assignInstanceModels: async (_node, _id, prepared) => {
      calls.push("models");
      modelSelectionSeen = prepared;
      return { instance };
    },
    updateInstance: async (_node, _id, input) => {
      calls.push("update");
      createdInputs.push(input);
      if (input.config) instance.config = { ...instance.config, ...input.config };
      return instance;
    },
    deleteInstance: async () => { calls.push("delete"); return { completed: true }; },
  };
  const creator = new ControlledInstanceCreator({
    gateway,
    defaultNodeId: () => "node_one",
    requireProject: () => { throw new Error("not used"); },
    requireNode: () => ({
      id: "node_one",
      capabilities: {
        agent: {
          capabilities: {
            codexManagedSettings: true,
          },
        },
      },
    }),
    requireRuntime: async () => ({
      id: "runtime_one",
      name: "Local Runtime",
      type: "local",
      capabilities: { workspaceProvisioning: { managed: true, localFolder: true, git: false } },
    }),
    requireLocalFolder: async () => ({
      id: "folder_one",
      nodeId: "node_one",
      name: "Workspace",
      path: "/workspace",
      origin: "user",
      labels: {},
      createdAt: timestamp,
      updatedAt: timestamp,
    }),
    resolveImageSelection: () => { throw new Error("not used"); },
    prepareModels: async () => ({ assignment: { instanceId: "inst_one", modelEntityIds: [] } }),
    gitCredentials: {},
  });
  return {
    calls,
    createdInputs,
    gateway,
    modelSelectionSeen: () => modelSelectionSeen,
    create: (overrides = {}) => creator.create({
      id: "inst_one",
      nodeId: "node_one",
      runtimeId: "runtime_one",
      source: { type: "local-folder", localFolderId: "folder_one", path: "/workspace" },
      config: { codexBuiltinProviderEnabled: true },
      modelSelection: {},
      start: false,
      ...overrides,
    }),
  };
}

test("creating a subscription-only instance needs no model assignment or switch", async () => {
  const state = fixture();
  const created = await state.create();
  assert.equal("codexBuiltinProviderEnabled" in created.config, false);
  assert.deepEqual(state.createdInputs[0].modelSelection, {});
  assert.deepEqual(state.modelSelectionSeen(), { assignment: { instanceId: "inst_one", modelEntityIds: [] } });
  assert.deepEqual(state.calls, ["create", "models"]);
});

test("a later model-assignment failure does not compensate the instance", async () => {
  const state = fixture();
  state.gateway.assignInstanceModels = async () => { state.calls.push("models:failed"); throw new Error("model assignment failed"); };
  await assert.rejects(state.create({ config: { codexBuiltinProviderEnabled: true, codexSettings: { multiAgent: { enabled: true } } } }), /model assignment failed/);
  assert.equal("codexBuiltinProviderEnabled" in (state.createdInputs[0].config || {}), false);
  assert.equal("codexSettings" in (state.createdInputs[0].config || {}), false);
  assert.deepEqual(state.calls, ["create", "models:failed"]);
});

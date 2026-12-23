import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { nodeAgentStorePaths } from "../src/persistence/paths.ts";
import { NodeAgentState } from "../src/state.ts";

function fixture(t: test.TestContext) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "task-handoff-codex-builtin-config-"));
  const paths = nodeAgentStorePaths(directory);
  const open = () => {
    const state = new NodeAgentState(paths, "node_codex_builtin", undefined, undefined, 8091, "linux");
    state.init();
    return state;
  };
  const state = open();
  t.after(async () => {
    await state.persistence.close();
    fs.rmSync(directory, { recursive: true, force: true });
  });
  return { directory, paths, state, open };
}

function createInstance(state: NodeAgentState, config?: Record<string, unknown>) {
  return state.createInstance({
    id: "inst_codex_builtin",
    runtimeId: "runtime_local_host",
    name: "codex-builtin",
    source: { type: "local-folder", path: "/workspace" },
    sourceSnapshot: {},
    modelSelection: {},
    ...(config ? { config } : {}),
  });
}

test("a private Codex home supports sign-in without an assigned model or a user setting", (t) => {
  const { state, paths } = fixture(t);
  const instance = createInstance(state);

  assert.equal("codexBuiltinProviderEnabled" in instance.config, false);
  assert.equal(state.modelRegistry.assignment(instance.id), undefined);
  assert.equal(state.modelRegistry.assignedInstanceIds().includes(instance.id), false);
  assert.deepEqual(state.modelRegistry.privateCatalog(instance.id).entities, []);

  const privateConfig = JSON.parse(fs.readFileSync(state.instancePrivateConfigs.filePath(instance.id), "utf8")) as {
    codexBuiltinProviderEnabled?: boolean;
  };
  assert.equal(privateConfig.codexBuiltinProviderEnabled, true);
  assert.equal(paths.databasePath.endsWith("node-agent.sqlite"), true);
});

test("a shared Codex home never prepares subscription sign-in", (t) => {
  const { state } = fixture(t);
  const instance = createInstance(state, { codexHomeMode: "default" });
  assert.equal(state.instancePrivateConfigs.inspectMaterialized(instance.id)?.codexBuiltinProviderEnabled, false);
});

test("private home sign-in support survives a node-agent restart without a persisted preference", (t) => {
  const { state, paths, open } = fixture(t);
  createInstance(state);
  const reopened = open();
  t.after(() => reopened.persistence.close());

  const restored = reopened.requireInstance("inst_codex_builtin");
  assert.equal("codexBuiltinProviderEnabled" in restored.config, false);
  assert.equal(reopened.modelRegistry.assignment(restored.id), undefined);
  assert.equal(reopened.modelRegistry.assignedInstanceIds().includes(restored.id), false);
  assert.equal(reopened.instancePrivateConfigs.inspectMaterialized(restored.id)?.codexBuiltinProviderEnabled, true);
});

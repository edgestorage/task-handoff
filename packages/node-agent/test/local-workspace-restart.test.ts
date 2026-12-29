import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { instanceProjectFolderSource } from "@task-handoff/protocol/control-plane";
import { nodeAgentStorePaths } from "../src/persistence/paths.ts";
import { LocalhostRuntimeAdapter } from "../src/runtimes/local-adapter.ts";
import { NodeAgentState } from "../src/state.ts";
import { managedLocalWorkspacePath } from "../src/runtimes/managed-local-workspace.ts";
import { resolveInstanceFolder } from "../src/instances/instance-folder.ts";

test("v0.0.84 local instance restarts after its registered project moves", async (context) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "th-local-restart-"));
  const paths = nodeAgentStorePaths(path.join(root, "data"));
  const project = path.join(root, "project");
  const moved = path.join(root, "moved");
  fs.mkdirSync(project);
  fs.writeFileSync(path.join(project, "sentinel"), "original");
  const state = new NodeAgentState(paths, "node_test", undefined, undefined, 8091, "linux");
  state.init();
  const folder = state.createLocalFolder({ name: "project", path: project, labels: {} });
  const created = state.createInstance({
    runtimeId: "runtime_local_host", modelSelection: {},
    source: { type: "local-folder", path: project, localFolderId: folder.id },
    sourceSnapshot: { path: project, name: folder.name },
  });
  assert.equal(created.workspace.path, managedLocalWorkspacePath(paths, created.id));
  const instance = state.controlledInstances.put({
    ...created,
    workspace: { mode: "local-bind", status: "ready", path: project },
    runtime: { ...created.runtime, workspacePath: project },
  });
  const adapter = new LocalhostRuntimeAdapter(async () => { throw new Error("unexpected command"); }, paths, () => "", [
    process.execPath, "-e", "setInterval(() => {}, 1000)", "--",
  ], path.join(root, "test.lock"));
  const supervisor = adapter["processSupervisor"];
  context.mock.method(supervisor, "waitUntilHealthy", async () => true);
  context.after(async () => {
    await supervisor.stopAll();
    await state.persistence.close();
    fs.rmSync(root, { recursive: true, force: true });
  });
  const execution = state.context(instance);
  const cleared = { ...instance, ...state.primaryFolderPatch(instance, null) };
  assert.equal(instanceProjectFolderSource(cleared), undefined);
  assert.throws(() => state.configSyncRoot(cleared), { code: "CONFIG_SYNC_PRIMARY_FOLDER_REQUIRED" });
  assert.equal(cleared.workspace.path, project);
  const first = await adapter.start(execution);
  await adapter.stop(execution);
  fs.renameSync(project, moved);
  const restarting = state.requestInstanceOperation(instance.id, { action: "restart" });
  const restarted = await adapter.restart(state.context(restarting));
  const migrated = state.applyInstanceLifecycle(instance.id, {
    type: "runtime-lifecycle-completed", baseline: restarting, observation: restarted,
  });
  assert.equal(migrated.workspace.mode, "persistent-volume");
  assert.deepEqual(migrated.source, instance.source);
  assert.deepEqual(migrated.sourceSnapshot, instance.sourceSnapshot);
  assert.equal(state.resolveLocalFolder(folder.id)?.path, project);
  const newFolder = state.createLocalFolder({ name: "moved", path: moved, labels: {} });
  const resolved = resolveInstanceFolder(state, state.requireInstance(instance.id), newFolder.id);
  assert.equal(resolved.status, "resolved");
  assert.equal(resolved.runtimePath, moved);
  const changed = state.controlledInstances.put({ ...migrated, ...state.primaryFolderPatch(migrated, newFolder.id) });
  assert.deepEqual(state.requireInstance(instance.id).source, { type: "local-folder", localFolderId: newFolder.id, path: moved });
  assert.deepEqual(changed.workspace, migrated.workspace);
  assert.equal(state.context(changed).project.id, execution.project.id);
  assert.throws(() => state.primaryFolderPatch(changed, "missing"), { code: "NODE_LOCAL_FOLDER_NOT_FOUND" });
  assert.throws(() => state.primaryFolderPatch({ ...changed, runtimeId: state.nodeRuntimes.list().find((runtime) => runtime.type === "docker")!.id }, null), { code: "INSTANCE_PRIMARY_FOLDER_UNSUPPORTED" });
  assert.deepEqual(state.primaryFolderPatch(changed, null).source, { type: "local-folder", path: changed.workspace.path });
  state.deleteLocalFolder(newFolder.id);
  assert.deepEqual(state.requireInstance(instance.id).source, { type: "local-folder", path: changed.workspace.path });
  assert.equal(restarted.runtime?.workspacePath, managedLocalWorkspacePath(paths, instance.id));
  assert.equal(restarted.workspace?.path, restarted.runtime?.workspacePath);
  assert.equal(fs.existsSync(project), false);
  assert.equal(fs.readFileSync(path.join(moved, "sentinel"), "utf8"), "original");
  assert.equal(first.runtime?.workspacePath, restarted.runtime?.workspacePath);
});

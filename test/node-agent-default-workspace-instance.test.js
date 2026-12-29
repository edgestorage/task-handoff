const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { createNodeAgentApp } = require("../packages/node-agent/src/app.ts");
const {
  DEFAULT_WORKSPACE_HOSTNAME_MAX_LENGTH,
  DEFAULT_WORKSPACE_INSTANCE_INITIALIZATION_KEY,
  defaultWorkspaceInstanceName,
} = require("../packages/node-agent/src/default-workspace.ts");
const { managedLocalWorkspacePath } = require("../packages/node-agent/src/runtimes/managed-local-workspace.ts");

function tempDir(t, prefix) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  return directory;
}

test("default workspace instance name includes a bounded hostname", () => {
  assert.equal(defaultWorkspaceInstanceName("  studio-mac.local  "), "studio-mac.local Workspace");
  const longHostname = "h".repeat(DEFAULT_WORKSPACE_HOSTNAME_MAX_LENGTH + 20);
  assert.equal(
    defaultWorkspaceInstanceName(longHostname),
    `${"h".repeat(DEFAULT_WORKSPACE_HOSTNAME_MAX_LENGTH)} Workspace`,
  );
  assert.equal(defaultWorkspaceInstanceName("   "), "Workspace");
});

test("node agent creates the default workspace instance once with no model and starts recovery", async (t) => {
  const dataDir = tempDir(t, "task-handoff-default-workspace-data-");
  const app = await createNodeAgentApp({
    dataDir,
    logger: false,
    token: "agent-secret",
    nodeId: "node_default_local",
    platform: process.platform,
  });
  t.after(() => app.close());

  const folders = app.nodeAgentState.listLocalFolders();
  const initialized = app.nodeAgentEnsureDefaultWorkspaceInstance();
  assert.equal(initialized.status, "created");
  assert.deepEqual(app.nodeAgentState.listLocalFolders(), folders);

  const instances = app.nodeAgentState.listInstances();
  assert.equal(instances.length, 1);
  const [instance] = instances;
  assert.equal(instance.id, initialized.instanceId);
  assert.equal(instance.name, defaultWorkspaceInstanceName(app.nodeAgentState.node.name));
  assert.equal(instance.runtimeId, "runtime_local_host");
  assert.equal(instance.status, "starting");
  assert.equal(instance.workspace.mode, "persistent-volume");
  assert.equal(instance.workspace.path, managedLocalWorkspacePath({ dataDir }, instance.id));
  assert.equal(instance.source.localFolderId, undefined);
  assert.deepEqual(instance.modelSelection, {});

  const marker = app.nodeAgentState.initializationMarkers.get(DEFAULT_WORKSPACE_INSTANCE_INITIALIZATION_KEY);
  assert.equal(marker.instanceId, instance.id);
});

test("default workspace instance initialization is idempotent across restarts", async (t) => {
  const dataDir = tempDir(t, "task-handoff-default-workspace-restart-");
  const options = {
    dataDir,
    logger: false,
    token: "agent-secret",
    nodeId: "node_default_local_restart",
    platform: process.platform,
  };

  const first = await createNodeAgentApp(options);
  const created = first.nodeAgentEnsureDefaultWorkspaceInstance();
  assert.equal(created.status, "created");
  await first.close();

  const second = await createNodeAgentApp(options);
  t.after(() => second.close());
  const restarted = second.nodeAgentEnsureDefaultWorkspaceInstance();
  assert.equal(restarted.status, "already-initialized");
  assert.equal(restarted.instanceId, created.instanceId);
  assert.equal(second.nodeAgentState.listInstances().length, 1);
});

test("deleting the default workspace instance does not recreate it on restart", async (t) => {
  const dataDir = tempDir(t, "task-handoff-default-workspace-delete-");
  const options = {
    dataDir,
    logger: false,
    token: "agent-secret",
    nodeId: "node_default_local_delete",
    platform: process.platform,
  };

  const first = await createNodeAgentApp(options);
  const created = first.nodeAgentEnsureDefaultWorkspaceInstance();
  assert.equal(first.nodeAgentState.controlledInstances.delete(created.instanceId), true);
  await first.close();

  const second = await createNodeAgentApp(options);
  t.after(() => second.close());
  const restarted = second.nodeAgentEnsureDefaultWorkspaceInstance();
  assert.equal(restarted.status, "already-initialized");
  assert.equal(restarted.instanceId, undefined);
  assert.equal(second.nodeAgentState.listInstances().length, 0);
});

test("an existing Local Runtime satisfies default workspace initialization without starting or duplicating it", async (t) => {
  const dataDir = tempDir(t, "task-handoff-default-workspace-existing-");
  const app = await createNodeAgentApp({
    dataDir,
    logger: false,
    token: "agent-secret",
    nodeId: "node_default_local_existing",
    platform: process.platform,
  });
  t.after(() => app.close());

  const existingWorkspace = tempDir(t, "task-handoff-existing-local-workspace-");
  const folder = app.nodeAgentState.createLocalFolder({
    name: "Existing workspace",
    path: existingWorkspace,
    labels: {},
  });
  const existing = app.nodeAgentState.createInstance({
    runtimeId: "runtime_local_host",
    name: "Existing Local Runtime",
    source: { type: "local-folder", localFolderId: folder.id, path: folder.path, ownerNodeId: app.nodeAgentState.nodeId },
    sourceSnapshot: { localFolderId: folder.id, path: folder.path },
    modelSelection: {},
  });

  const initialized = app.nodeAgentEnsureDefaultWorkspaceInstance();
  assert.equal(initialized.status, "existing-local-runtime");
  assert.equal(initialized.instanceId, existing.id);
  assert.equal(app.nodeAgentState.listInstances().length, 1);
  assert.equal(app.nodeAgentState.requireInstance(existing.id).status, "created");
  assert.equal(app.nodeAgentState.resolveLocalFolder(folder.id).path, existingWorkspace);
});

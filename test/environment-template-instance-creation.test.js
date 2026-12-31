const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");

const { CONTROL_PLANE_PROTOCOL_VERSION } = require("../packages/protocol/src/control-plane.ts");
const { nodeAgentStorePaths } = require("../packages/node-agent/src/persistence/paths.ts");
const { dockerRunArgs } = require("../packages/node-agent/src/runtimes/docker.ts");
const { NodeAgentState } = require("../packages/node-agent/src/state.ts");

const imageId = `sha256:${"d".repeat(64)}`;
const timestamp = "2026-08-04T00:00:00.000Z";

function fixture() {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "task-handoff-template-instance-"));
  const state = new NodeAgentState(nodeAgentStorePaths(dataDir), "node_one", "http://127.0.0.1:8091", "http://host.docker.internal:8091", 8091);
  state.init();
  state.environmentTemplates.put({
    id: "template_ready",
    name: "Configured tools",
    sourceInstanceId: "inst_source",
    nodeId: "node_one",
    imageId,
    internalTag: "task-handoff/environment-template:template_ready",
    platform: "linux",
    architecture: "x64",
    sizeBytes: 4096,
    status: "ready",
    createdAt: timestamp,
    updatedAt: timestamp,
  });
  return { dataDir, state };
}

function createInput(id, source) {
  return {
    id,
    runtimeId: "runtime_local_docker",
    environmentSource: { type: "template", environmentTemplateId: "template_ready" },
    source,
  };
}

test("template-derived instances combine with independent Git and local workspaces", (t) => {
  const { dataDir, state } = fixture();
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));

  const git = state.createInstance(createInput("inst_git", {
    type: "git-repository",
    repositoryId: "repo_one",
    url: "https://example.com/one.git",
    auth: { type: "none" },
    clone: { depth: 1, submodules: false, lfs: false },
  }));
  const local = state.createInstance(createInput("inst_local", { type: "local-folder", path: "/tmp/local-project" }));

  assert.equal(git.environmentTemplateOrigin.templateId, "template_ready");
  assert.equal(git.environmentTemplateOrigin.imageId, imageId);
  assert.equal(git.imageSnapshot.resolvedDigest, imageId);
  assert.equal(git.status, "created");
  assert.equal(git.imageProvisioning, undefined);
  assert.equal("managedVolumes" in git.runtime, false);
  assert.equal("managedVolumes" in local.runtime, false);
  assert.notEqual(git.registrationToken, local.registrationToken);
  assert.equal(state.instancePrivateConfigs.inspectMaterialized(git.id).instanceCredential, git.registrationToken);
  assert.equal(state.instancePrivateConfigs.inspectMaterialized(local.id).instanceCredential, local.registrationToken);
  assert.equal(fs.existsSync(state.paths.controlledInstancesDir), false);

  const gitRunArgs = dockerRunArgs(state.context(git), "task-handoff-inst_git");
  const localRunArgs = dockerRunArgs(state.context(local), "task-handoff-inst_local");
  assert.equal(gitRunArgs.at(-4), imageId);
  assert.equal(localRunArgs.at(-4), imageId);
  assert.ok(gitRunArgs.includes("type=volume,src=task-handoff-inst_git-workspace,dst=/workspace"));
  assert.ok(localRunArgs.includes("/tmp/local-project:/workspace:rw"));
});

test("instance private config projects the authoritative runtime kind", (t) => {
  const { dataDir, state } = fixture();
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));

  const docker = state.createInstance(createInput("inst_private_docker", { type: "local-folder", path: "/tmp/docker-project" }));
  assert.equal(state.instancePrivateConfigs.inspectMaterialized(docker.id).environment.TASK_HANDOFF_RUNTIME_KIND, "docker");
  assert.equal(dockerRunArgs(state.context(docker), "task-handoff-inst_private_docker").includes("TASK_HANDOFF_RUNTIME_KIND=docker"), false);

  state.materializeInstancePrivateConfig(docker, {
    OPENAI_API_KEY: "synced-secret",
    TASK_HANDOFF_RUNTIME_KIND: "local",
  });
  let materialized = state.instancePrivateConfigs.inspectMaterialized(docker.id);
  assert.equal(materialized.environment.OPENAI_API_KEY, "synced-secret");
  assert.equal(materialized.environment.TASK_HANDOFF_RUNTIME_KIND, "docker");

  state.context(docker, {});
  materialized = state.instancePrivateConfigs.inspectMaterialized(docker.id);
  assert.equal("OPENAI_API_KEY" in materialized.environment, false);
  assert.equal(materialized.environment.TASK_HANDOFF_RUNTIME_KIND, "docker");

  const localRuntime = state.nodeRuntimes.list().find((runtime) => runtime.type === "local");
  const local = state.createInstance({ id: "inst_private_local", runtimeId: localRuntime.id, source: { type: "local-folder", path: "/tmp/local-project" } });
  assert.equal(state.instancePrivateConfigs.inspectMaterialized(local.id).environment.TASK_HANDOFF_RUNTIME_KIND, "local");
});

test("template instance creation rejects missing, non-ready, cross-node, and non-Docker templates", (t) => {
  const { dataDir, state } = fixture();
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const localSource = { type: "local-folder", path: "/tmp/local-project" };

  assert.throws(
    () => state.createInstance({ ...createInput("inst_missing", localSource), environmentSource: { type: "template", environmentTemplateId: "template_missing" } }),
    (error) => error.code === "ENVIRONMENT_TEMPLATE_NOT_FOUND",
  );

  state.environmentTemplates.put({
    id: "template_failed", name: "Failed", sourceInstanceId: "inst_source", nodeId: "node_one", status: "failed",
    error: { code: "COMMIT_FAILED", message: "commit failed", phase: "commit" }, createdAt: timestamp, updatedAt: timestamp,
  });
  assert.throws(
    () => state.createInstance({ ...createInput("inst_failed", localSource), environmentSource: { type: "template", environmentTemplateId: "template_failed" } }),
    (error) => error.code === "ENVIRONMENT_TEMPLATE_NOT_READY",
  );

  state.environmentTemplates.put({
    ...state.environmentTemplates.get("template_ready"), id: "template_foreign", nodeId: "node_other",
  });
  assert.throws(
    () => state.createInstance({ ...createInput("inst_foreign", localSource), environmentSource: { type: "template", environmentTemplateId: "template_foreign" } }),
    (error) => error.code === "ENVIRONMENT_TEMPLATE_NODE_MISMATCH",
  );

  const localRuntimeId = state.nodeRuntimes.list().find((runtime) => runtime.type === "local").id;
  assert.throws(
    () => state.createInstance({ ...createInput("inst_local_runtime", localSource), runtimeId: localRuntimeId }),
    (error) => error.code === "ENVIRONMENT_TEMPLATE_RUNTIME_UNSUPPORTED",
  );
});

test("template instances register with their template image identity and process workspace report", (t) => {
  const { dataDir, state } = fixture();
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const instance = state.createInstance(createInput("inst_template_registration", { type: "managed" }));
  const report = {
    instanceId: instance.id,
    protocolVersion: CONTROL_PLANE_PROTOCOL_VERSION,
    appInventory: { items: [], observedAt: timestamp, issues: [] },
    imageSelection: { imageId: instance.imageSnapshot.id, tag: instance.imageSnapshot.tag },
    workspace: {
      mode: "persistent-volume",
      status: "ready",
      path: "/workspace",
      exists: true,
      git: {},
      storage: { dataDir: "/data/task-handoff", logDir: "/data/logs" },
    },
  };

  const registered = state.registerInstance(instance.id, report, instance.registrationToken);
  assert.equal(registered.id, instance.id);
  assert.equal(registered.workspace.mode, "persistent-volume");
  assert.equal(registered.workspace.path, "/workspace");
  assert.equal(registered.workspace.status, "ready");
  assert.equal(registered.workspace.exists, true);

  const heartbeat = state.heartbeatInstance(instance.id, {
    protocolVersion: CONTROL_PLANE_PROTOCOL_VERSION,
    appInventory: report.appInventory,
    status: "running",
    health: "ok",
    workspace: { ...report.workspace, exists: true },
  }, instance.registrationToken);
  assert.equal(heartbeat.workspace.status, "ready");
  assert.equal(heartbeat.workspace.mode, "persistent-volume");
  assert.equal(heartbeat.workspace.path, "/workspace");

  assert.throws(
    () => state.registerInstance(instance.id, {
      ...report,
      imageSelection: { imageId: "img_other" },
    }, instance.registrationToken),
    (error) => error.code === "INSTANCE_IMAGE_MISMATCH" && error.message.includes(instance.imageSnapshot.id),
  );
});

test("managed Docker heartbeat replaces adapter pending state without losing node-owned workspace fields", (t) => {
  const { dataDir, state } = fixture();
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const instance = state.createInstance({
    id: "inst_managed_heartbeat",
    runtimeId: "runtime_local_docker",
    imageSelection: { imageId: "img_managed" },
    image: {
      id: "img_managed",
      origin: "custom",
      name: "Managed",
      repository: "example/managed",
      tag: "latest",
      requestedReference: "example/managed:latest",
      pullPolicy: "if-not-present",
      capabilities: [],
      optionalApps: [],
      defaultEnv: {},
      labels: {},
      createdAt: timestamp,
      updatedAt: timestamp,
    },
    source: { type: "managed" },
  });
  const pending = state.controlledInstances.put({
    ...instance,
    workspace: { mode: "persistent-volume", status: "pending", path: "/workspace", gitProvisioning: instance.workspace.gitProvisioning },
  });
  assert.equal(pending.workspace.status, "pending");

  const heartbeat = state.heartbeatInstance(instance.id, {
    protocolVersion: CONTROL_PLANE_PROTOCOL_VERSION,
    appInventory: { items: [], observedAt: timestamp, issues: [] },
    status: "running",
    health: "ok",
    workspace: { status: "ready", exists: true, path: "/container/workspace" },
  }, instance.registrationToken);
  assert.equal(heartbeat.workspace.status, "ready");
  assert.equal(heartbeat.workspace.exists, true);
  assert.equal(heartbeat.workspace.mode, "persistent-volume");
  assert.equal(heartbeat.workspace.path, "/workspace");
});

test("SQLite instance credentials rebuild a missing private config", (t) => {
  const first = fixture();
  t.after(() => fs.rmSync(first.dataDir, { recursive: true, force: true }));
  const created = first.state.createInstance(createInput("inst_legacy_credential", { type: "local-folder", path: "/tmp/local-project" }));
  first.state.instancePrivateConfigs.delete(created.id);

  const restored = new NodeAgentState(first.state.paths, "node_one", "http://127.0.0.1:8091", "http://host.docker.internal:8091", 8091);
  restored.init();

  assert.equal(restored.requireInstance(created.id).registrationToken, created.registrationToken);
  assert.equal(restored.instancePrivateConfigs.inspectMaterialized(created.id), undefined);
  restored.context(restored.requireInstance(created.id));
  assert.equal(restored.instancePrivateConfigs.inspectMaterialized(created.id).instanceCredential, created.registrationToken);
  assert.equal(fs.existsSync(first.state.paths.controlledInstancesDir), false);
});

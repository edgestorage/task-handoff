import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { nodeAgentStorePaths } from "../src/persistence/paths.ts";
import { NodeAgentState } from "../src/state.ts";
import { LocalhostRuntimeAdapter } from "../src/runtimes/local-adapter.ts";
import { CreateNodeInstanceSchema } from "../src/schemas.ts";
import { NodeRuntimeSchema, ProjectSourceSchema, runtimeWorkspaceCapabilities } from "@task-handoff/protocol/control-plane";
import { projectRuntimeWorkspaces } from "../src/runtime-capabilities.ts";
import { DockerRuntimeAdapter } from "../src/runtimes/adapters.ts";
import { LocalDockerExecutor } from "../src/runtimes/docker.ts";

test("Docker execution endpoint gates all workspace choices including managed storage", async () => {
  const timestamp = new Date().toISOString();
  const runtime = NodeRuntimeSchema.parse({ id: "runtime_test", name: "Docker", nodeId: "node_test", type: "docker", createdAt: timestamp, updatedAt: timestamp });
  assert.deepEqual(runtimeWorkspaceCapabilities(runtime), { managed: false, localFolder: true, git: true });
  assert.deepEqual(runtimeWorkspaceCapabilities(projectRuntimeWorkspaces({ ...runtime, type: "kubernetes" })), { managed: true, localFolder: false, git: true });
  assert.deepEqual(runtimeWorkspaceCapabilities(projectRuntimeWorkspaces(runtime, false)), { managed: false, localFolder: false, git: false });
  const previous = process.env.DOCKER_HOST;
  const previousContext = process.env.DOCKER_CONTEXT;
  let endpoint = "ssh://remote.example.test";
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mount-test-'));
  const roots = ['configs', 'bootstrap', 'ipc'].map((name) => path.join(root, name));
  let mounts: string[] = [];
  let mismatch = false;
  let imageAvailable = false;
  let removals = 0;
  const adapter = new DockerRuntimeAdapter(new LocalDockerExecutor(), async (_command, args) => {
    let stdout = '28.0.0';
    if (args[0] === 'context') stdout = endpoint;
    if (args[0] === 'image') stdout = imageAvailable ? `sha256:${'a'.repeat(64)}` : '';
    if (args[0] === 'create') {
      mounts = args.filter((arg) => arg.startsWith('type=bind')).map((arg) => arg.split(',')[1].slice(4));
      assert.deepEqual(mounts.map((source) => path.dirname(source)), roots);
      stdout = 'c'.repeat(64);
    }
    if (args[0] === 'cp') {
      const index = Number(args[1].split('/').at(-2)) - 1;
      if (mismatch && index === 2) fs.writeFileSync(args[2], 'wrong');
      else fs.copyFileSync(path.join(mounts[index], 'check'), args[2]);
    }
    if (args[0] === 'rm') removals++;
    return { stdout, stderr: '' };
  }, 'linux', 'x64', roots);
  try {
    delete process.env.DOCKER_CONTEXT;
    delete process.env.DOCKER_HOST;
    await assert.rejects(adapter.assertCreateAvailable(), { code: "DOCKER_LOCAL_DAEMON_REQUIRED" });
    const offline = await adapter.check(runtime);
    assert.deepEqual(runtimeWorkspaceCapabilities(projectRuntimeWorkspaces({ ...runtime, ...offline })), { managed: false, localFolder: false, git: false });
    endpoint = "unix:///var/run/docker.sock";
    assert.equal((await adapter.check(runtime)).status, "online");
    await assert.rejects(adapter.assertCreateAvailable(), { code: 'DOCKER_MOUNT_PROBE_UNAVAILABLE' });
    await adapter.assertCreateAvailable({ deferWithoutLocalImage: true });
    imageAvailable = true;
    assert.equal(removals, 0);
    await adapter.assertCreateAvailable();
    mismatch = true;
    await assert.rejects(adapter.assertCreateAvailable(), { code: 'DOCKER_MOUNTS_UNAVAILABLE' });
    assert.equal(removals, 2);
    assert.ok(roots.every((directory) => !fs.readdirSync(directory).length));
    mismatch = false;
    process.env.DOCKER_HOST = "ssh://remote.example.test";
    await assert.rejects(adapter.assertCreateAvailable(), { code: "DOCKER_LOCAL_DAEMON_REQUIRED" });
    process.env.DOCKER_CONTEXT = "desktop-linux";
    await adapter.assertCreateAvailable();
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    if (previousContext === undefined) delete process.env.DOCKER_CONTEXT;
    else process.env.DOCKER_CONTEXT = previousContext;
    if (previous === undefined) delete process.env.DOCKER_HOST;
    else process.env.DOCKER_HOST = previous;
  }
});

test("Local workspace ownership survives restart and never authorizes deleting an external path", async (context) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "th-workspace-"));
  const paths = nodeAgentStorePaths(directory);
  const open = () => {
    const agent = new NodeAgentState(paths, "node_test", undefined, undefined, 8091, "linux");
    agent.init();
    return agent;
  };
  let state = open();
  context.after(async () => {
    await state.persistence.close();
    fs.rmSync(directory, { recursive: true, force: true });
  });
  const input = CreateNodeInstanceSchema.parse({ runtimeId: "runtime_local_host", source: { type: "managed" }, modelSelection: {} });
  const folders = state.listLocalFolders();
  const instance = state.createInstance(input);
  assert.deepEqual(state.listLocalFolders(), folders);
  assert.throws(() => state.createInstance(input), { code: "LOCAL_RUNTIME_INSTANCE_EXISTS" });
  assert.equal(instance.workspace.gitProvisioning, undefined);
  assert.equal(ProjectSourceSchema.parse(instance.source).type, "local-folder");
  const workspace = instance.workspace.path!;
  fs.mkdirSync(workspace, { recursive: true });
  const file = path.join(workspace, "work.txt");
  fs.writeFileSync(file, "saved");
  await state.persistence.close();
  state = open();
  const execution = state.context(state.requireInstance(instance.id));
  assert.equal(execution.project.workspacePolicy.mode, "persistent-volume");
  const adapter = new LocalhostRuntimeAdapter(async () => { throw new Error("unexpected command"); }, paths, () => "");
  context.mock.method(adapter, "stop", async () => ({}));
  await adapter.delete(execution, { deleteVolumes: false });
  assert.equal(fs.readFileSync(file, "utf8"), "saved");
  const external = path.join(directory, "external");
  fs.mkdirSync(external);
  execution.project.source = { type: "local-folder", path: external };
  await adapter.delete(execution, { deleteVolumes: true });
  assert.equal(fs.existsSync(workspace), false);
  assert.ok(fs.existsSync(external));
  execution.project.workspacePolicy.mode = "local-bind";
  await adapter.delete(execution, { deleteVolumes: true });
  assert.ok(fs.existsSync(external));
});

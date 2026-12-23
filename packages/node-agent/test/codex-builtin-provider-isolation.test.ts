import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { ControlledInstanceSchema } from "@task-handoff/protocol/control-plane";
import { nodeAgentStorePaths } from "../src/persistence/paths.ts";
import { NodeAgentState } from "../src/state.ts";
import { LocalhostRuntimeAdapter } from "../src/runtimes/local-adapter.ts";
import { LocalDockerExecutor, agentRunRuntimeVolume, dockerRunArgs } from "../src/runtimes/docker.ts";
import {
  assertCodexBuiltinProviderTransition,
  assertDockerAgentHomeMounts,
  assertLocalCodexHomeForLaunch,
  localInstanceCodexHomePath,
  removeLocalCodexHome,
} from "../src/instances/codex-builtin-provider.ts";

const timestamp = "2026-12-22T00:00:00.000Z";

function localFixture(t: test.TestContext) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "task-handoff-codex-builtin-isolation-"));
  const paths = nodeAgentStorePaths(directory);
  const state = new NodeAgentState(paths, "node_codex_builtin_isolation", undefined, undefined, 8091, "linux");
  state.init();
  t.after(async () => {
    await state.persistence.close();
    fs.rmSync(directory, { recursive: true, force: true });
  });
  return { directory, paths, state };
}

function createLocalInstance(state: NodeAgentState, config?: Record<string, unknown>) {
  return state.createInstance({
    id: "inst_codex_builtin_isolation",
    runtimeId: "runtime_local_host",
    name: "codex-builtin-isolation",
    source: { type: "managed" },
    sourceSnapshot: {},
    modelSelection: {},
    ...(config ? { config } : {}),
  });
}

test("local official provider requires the private home and refuses unsafe or linked credential storage", (t) => {
  const { directory, paths, state } = localFixture(t);

  const instance = createLocalInstance(state);
  const home = localInstanceCodexHomePath(paths, instance.id);
  fs.mkdirSync(home, { recursive: true, mode: 0o700 });
  fs.chmodSync(path.join(paths.dataDir, "local-instances", instance.id), 0o700);
  fs.chmodSync(home, 0o700);
  const authPath = path.join(home, "auth.json");
  fs.writeFileSync(authPath, JSON.stringify({ auth_mode: "chatgpt", marker: "invalid-auth-marker" }), { mode: 0o600 });
  if (process.platform !== "win32") fs.chmodSync(authPath, 0o600);

  assert.throws(
    () => assertCodexBuiltinProviderTransition({
      paths,
      runtimeType: "local",
      instanceId: instance.id,
      current: instance.config,
      next: { ...instance.config, codexHomeMode: "default" },
    }),
    (error: any) => error.code === "CODEX_BUILTIN_PROVIDER_AUTH_MATERIAL_PRESENT",
  );
  assert.throws(
    () => assertLocalCodexHomeForLaunch(paths, instance.id, { codexHomeMode: "default" }),
    (error: any) => error.code === "CODEX_BUILTIN_PROVIDER_AUTH_MATERIAL_PRESENT",
  );
  assert.doesNotThrow(() => assertCodexBuiltinProviderTransition({
    paths,
    runtimeType: "local",
    instanceId: instance.id,
    current: instance.config,
    next: instance.config,
  }));

  if (process.platform !== "win32") {
    fs.chmodSync(authPath, 0o644);
    assert.throws(
      () => assertCodexBuiltinProviderTransition({
        paths,
        runtimeType: "local",
        instanceId: instance.id,
        current: instance.config,
        next: instance.config,
      }),
      (error: any) => error.code === "CODEX_BUILTIN_PROVIDER_AUTH_STORE_UNSAFE",
    );
    fs.chmodSync(authPath, 0o600);
  }

  const externalAuth = path.join(directory, "external-auth.json");
  fs.writeFileSync(externalAuth, "external-marker", { mode: 0o600 });
  fs.rmSync(authPath);
  fs.symlinkSync(externalAuth, authPath);
  assert.throws(
    () => assertCodexBuiltinProviderTransition({
      paths,
      runtimeType: "local",
      instanceId: instance.id,
      current: instance.config,
      next: instance.config,
    }),
    (error: any) => error.code === "CODEX_BUILTIN_PROVIDER_AUTH_STORE_UNSAFE",
  );

  fs.rmSync(home, { recursive: true, force: true });
  const externalHome = path.join(directory, "external-codex-home");
  fs.mkdirSync(externalHome, { mode: 0o700 });
  fs.symlinkSync(externalHome, home);
  assert.throws(
    () => assertCodexBuiltinProviderTransition({
      paths,
      runtimeType: "local",
      instanceId: instance.id,
      current: instance.config,
      next: instance.config,
    }),
    (error: any) => error.code === "CODEX_BUILTIN_PROVIDER_HOME_UNSAFE",
  );

  removeLocalCodexHome(paths, instance.id);
  assert.equal(fs.existsSync(home), false);
  assert.equal(fs.existsSync(externalHome), true);
});

test("local instance deletion clears its private Codex home even when the workspace is retained", async (t) => {
  const { paths, state } = localFixture(t);
  const instance = createLocalInstance(state);
  const home = localInstanceCodexHomePath(paths, instance.id);
  fs.mkdirSync(home, { recursive: true, mode: 0o700 });
  fs.writeFileSync(path.join(home, "auth.json"), "invalid-auth-marker", { mode: 0o600 });
  const execution = state.context(instance);
  const adapter = new LocalhostRuntimeAdapter(async () => { throw new Error("unexpected command"); }, paths, () => "");
  t.mock.method(adapter, "stop", async () => ({}));

  await adapter.delete(execution, { deleteVolumes: false });

  assert.equal(fs.existsSync(home), false);
});

function dockerContext(config?: Record<string, unknown>) {
  const instanceId = "inst_one";
  return {
    privateConfigPath: "/private/inst_one/private-config.json",
    nodeAgentUrl: "http://host.docker.internal:8091",
    modelEnv: { OPENAI_API_KEY: "model-secret" },
    node: {
      id: "node_one", name: "Node", connectionMode: "direct-http", status: "online", health: "ok",
      capabilities: {}, labels: {}, createdAt: timestamp, updatedAt: timestamp,
    },
    runtime: {
      id: "runtime_local_docker", nodeId: "node_one", name: "Docker", type: "docker", status: "online",
      accessStrategy: "direct-port", capabilities: {}, labels: {}, createdAt: timestamp, updatedAt: timestamp,
    },
    project: {
      id: "proj_one", name: "Project", source: { type: "local-folder", path: "/tmp/workspace" },
      workspacePolicy: { mode: "local-bind", path: "/workspace", readOnly: false },
      labels: {}, createdAt: timestamp, updatedAt: timestamp,
    },
    image: {
      id: "img_one", origin: "custom", name: "Image", repository: "task-handoff-web", tag: "latest",
      requestedReference: "task-handoff-web:latest", pullPolicy: "if-not-present", capabilities: [], optionalApps: [],
      defaultEnv: {}, labels: {}, createdAt: timestamp, updatedAt: timestamp,
    },
    instance: ControlledInstanceSchema.parse({
      id: instanceId, name: "Instance", projectId: "proj_one", source: { type: "local-folder", path: "/tmp/workspace" },
      sourceSnapshot: {}, modelSelection: {}, nodeId: "node_one", runtimeId: "runtime_local_docker",
      imageSelection: { imageId: "img_one" }, access: { strategy: "control-plane-proxy", status: "unknown" },
      runtime: { labels: {} }, registrationToken: "registration-secret",
      config: { ...(config || {}) },
      createdAt: timestamp, updatedAt: timestamp,
    }),
  };
}

function dockerPersistentVolumes(value: ReturnType<typeof dockerContext>) {
  const instanceId = value.instance.id;
  return [
    { role: "data", name: `task-handoff-${instanceId}-data`, mountPath: "/data" },
    { role: "agent-home", name: `task-handoff-${instanceId}-agent-home`, mountPath: "/home/agent" },
  ].map((volume) => ({
    ...volume,
    labels: {
      "task-handoff.owner": "task-handoff",
      "task-handoff.instance-id": instanceId,
      "task-handoff.node-id": "node_one",
      "task-handoff.volume-role": volume.role,
    },
  }));
}

function dockerVolumeLabels(value: ReturnType<typeof dockerContext>, name: string) {
  const volumes = [
    ...dockerPersistentVolumes(value),
    {
      role: "runtime",
      name: `task-handoff-${value.instance.id}-runtime`,
      mountPath: "/opt/task-handoff/instance-runtime",
      labels: {
        "task-handoff.owner": "task-handoff",
        "task-handoff.instance-id": value.instance.id,
        "task-handoff.node-id": "node_one",
        "task-handoff.volume-role": "runtime",
      },
    },
    agentRunRuntimeVolume("node_one", "runtime_local_docker"),
  ];
  return volumes.find((volume) => volume.name === name);
}

test("Docker pins Codex to the private agent home while preserving other image defaults", () => {
  const value = dockerContext();
  value.image.defaultEnv = {
    CODEX_HOME: "/tmp/unsafe-codex-home",
    HOME: "/root",
    CUSTOM_FLAG: "keep-me",
  };
  const args = dockerRunArgs(value, "task-handoff-inst_one");
  assert.ok(args.includes("HOME=/home/agent"));
  assert.ok(args.includes("CODEX_HOME=/home/agent/.codex"));
  assert.ok(args.includes("CUSTOM_FLAG=keep-me"));
  assert.equal(args.includes("CODEX_HOME=/tmp/unsafe-codex-home"), false);
  assert.equal(args.includes("HOME=/root"), false);
});

test("Docker mount validation rejects shadowed, aliased or non-volume Codex homes", () => {
  const value = dockerContext();
  const agentHome = dockerPersistentVolumes(value).find((volume) => volume.role === "agent-home")!;
  assert.doesNotThrow(() => assertDockerAgentHomeMounts([
    { type: "volume", destination: "/data", name: "task-handoff-inst_one-data" },
    { type: "volume", destination: "/home/agent", name: agentHome.name },
  ], agentHome.name));
  for (const mounts of [
    [{ type: "bind", destination: "/home/agent/.codex", source: "/tmp/shared" }],
    [
      { type: "volume", destination: "/home/agent", name: agentHome.name },
      { type: "bind", destination: "/home/agent/.codex", source: "/tmp/shared" },
    ],
  ]) {
    assert.throws(
      () => assertDockerAgentHomeMounts(mounts, agentHome.name),
      (error: any) => error.code === "INSTANCE_CODEX_HOME_MOUNT_UNSAFE",
    );
  }
  assert.throws(
    () => assertDockerAgentHomeMounts([
      { type: "volume", destination: "/home/agent", name: agentHome.name },
      { type: "tmpfs", destination: "/home/agent/.codex" },
    ], agentHome.name),
    (error: any) => error.code === "INSTANCE_CODEX_HOME_MOUNT_UNSAFE",
  );
  assert.throws(
    () => assertDockerAgentHomeMounts([
      { type: "volume", destination: "/home", name: "host-home" },
      { type: "volume", destination: "/home/agent", name: agentHome.name },
    ], agentHome.name),
    (error: any) => error.code === "INSTANCE_CODEX_HOME_MOUNT_UNSAFE",
  );
  assert.throws(
    () => assertDockerAgentHomeMounts([
      { type: "volume", destination: "/home/agent", name: agentHome.name },
      { type: "volume", destination: "/mnt/codex-alias", name: agentHome.name },
    ], agentHome.name),
    (error: any) => error.code === "INSTANCE_CODEX_HOME_MOUNT_UNSAFE",
  );
});

test("Docker start rejects an existing container that shadows the Codex home", async () => {
  const value = dockerContext();
  const containerName = "task-handoff-inst_one";
  const containerId = "existing-container-id";
  const runtimeVolume = dockerVolumeLabels(value, `task-handoff-${value.instance.id}-runtime`)!;
  const executor = new LocalDockerExecutor(async (_command, args) => {
    if (args[0] === "inspect" && args.includes("{{json .}}")) {
      return {
        stdout: JSON.stringify({
          Id: containerId,
          State: { Running: false },
          Config: {
            Entrypoint: ["/usr/local/bin/legacy-entrypoint"],
            Cmd: ["/run/task-handoff/bootstrap/entrypoint.sh", "task-handoff", "web"],
            Labels: { "task-handoff.bootstrap-abi": "0", "task-handoff.instance-id": value.instance.id },
          },
          Mounts: [
            ...dockerPersistentVolumes(value).map((volume) => ({ Type: "volume", Name: volume.name, Destination: volume.mountPath })),
            { Type: "volume", Name: runtimeVolume.name, Destination: runtimeVolume.mountPath },
            { Type: "volume", Name: agentRunRuntimeVolume("node_one", "runtime_local_docker").name, Destination: agentRunRuntimeVolume("node_one", "runtime_local_docker").mountPath },
            { Type: "bind", Source: path.resolve("docker"), Destination: "/run/task-handoff/bootstrap" },
            { Type: "bind", Source: "/run/task-handoff/container", Destination: "/run/task-handoff/node-agent-transport" },
            { Type: "bind", Source: path.resolve(value.project.source.path), Destination: value.project.workspacePolicy.path },
            { Type: "bind", Source: "/tmp/shared-codex", Destination: "/home/agent/.codex" },
          ],
        }),
        stderr: "",
      };
    }
    if (args[0] === "volume" && args[1] === "inspect") {
      const volume = dockerVolumeLabels(value, args.at(-1));
      return { stdout: JSON.stringify({ Name: volume!.name, Labels: volume!.labels }), stderr: "" };
    }
    if (args[0] === "port") return { stdout: "127.0.0.1:19090", stderr: "" };
    return { stdout: "", stderr: "" };
  }, {
    launcherAssetsDir: path.resolve("docker"),
    nodeAgentContainerIpcPath: "/run/task-handoff/container/node-agent.sock",
  });

  await assert.rejects(
    () => executor.start({
      ...value,
      instance: {
        ...value.instance,
        runtime: { ...value.instance.runtime, containerName, containerId },
      },
    }),
    (error: any) => error.code === "INSTANCE_CODEX_HOME_MOUNT_UNSAFE",
  );
});

test("Docker deletion clears retained agent-home credentials and reports retryable failures", async () => {
  const value = dockerContext();
  const calls: string[][] = [];
  let failCleanup = false;
  const executor = new LocalDockerExecutor(async (_command, args) => {
    calls.push(args);
    if (args[0] === "inspect" && args.includes("{{json .}}")) {
      throw Object.assign(new Error("No such container"), { details: { stderr: "No such container" } });
    }
    if (args[0] === "volume" && args[1] === "inspect") {
      const name = args.at(-1)!;
      const volume = name.endsWith("-runtime") ? undefined : dockerVolumeLabels(value, name);
      if (!volume) throw Object.assign(new Error("No such volume"), { details: { stderr: "No such volume" } });
      return { stdout: JSON.stringify({ Name: volume.name, Labels: volume.labels }), stderr: "" };
    }
    if (args[0] === "run" && failCleanup) throw new Error("codex auth cleanup failed");
    return { stdout: "", stderr: "" };
  });

  const result = await executor.delete(value, { deleteVolumes: false });
  assert.equal(result.completed, true);
  assert.deepEqual(result.retainedVolumes.map((volume) => volume.role).sort(), ["agent-home", "data"]);
  const cleanup = calls.find((args) => args[0] === "run");
  assert.ok(cleanup);
  assert.ok(cleanup.includes("type=volume,src=task-handoff-inst_one-agent-home,dst=/home/agent"));
  assert.ok(cleanup.includes("--entrypoint"));
  assert.ok(cleanup.includes("/bin/sh"));
  assert.ok(cleanup.some((item) => item.includes("auth.json")));
  assert.equal(cleanup.some((item) => item.includes("registration-secret")), false);

  const callsBeforeFailure = calls.length;
  failCleanup = true;
  const failed = await executor.delete(value, { deleteVolumes: false });
  assert.equal(failed.completed, false);
  const agentHome = failed.volumeResults.find((volume) => volume.role === "agent-home");
  assert.equal(agentHome?.status, "failed");
  assert.equal(agentHome?.status === "failed" ? agentHome.error.code : undefined, "INSTANCE_CODEX_AUTH_CLEANUP_FAILED");
  assert.ok(calls.slice(callsBeforeFailure).some((args) => args[0] === "run"));
});

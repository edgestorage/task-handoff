import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { nodeAgentStorePaths } from "../src/persistence/paths.ts";
import { NodeAgentState } from "../src/state.ts";
import { dockerRunArgs } from "../src/runtimes/docker.ts";
import type { ExecutorContext } from "../src/runtimes/contracts.ts";

function dockerContext() {
  return {
    instance: {
      id: "inst_docker",
      name: "Docker Instance",
      runtime: { containerName: "task-handoff-inst_docker" },
    },
    project: {
      id: "project_docker",
      source: { type: "local-folder", path: "/workspace" },
      workspacePolicy: { path: "/workspace", mode: "local-bind", readOnly: false },
    },
    image: {
      id: "img_docker",
      tag: "latest",
      requestedReference: "example/image:latest",
      labels: {},
      capabilities: [],
      defaultEnv: {},
    },
    node: { id: "node_docker" },
    runtime: { id: "runtime_docker" },
    privateConfigPath: "/var/lib/task-handoff/private/inst_docker/private-config.json",
  } as unknown as ExecutorContext;
}

function envArg(args: string[], name: string) {
  const index = args.findIndex((arg, position) => arg === "-e" && args[position + 1]?.startsWith(`${name}=`));
  return index < 0 ? undefined : args[index + 1].slice(name.length + 1);
}

test("managed Docker workspaces use a persistent volume without a bind or Git inputs", () => {
  const context = dockerContext();
  context.project.workspacePolicy.mode = "persistent-volume";
  const args = dockerRunArgs(context, "task-handoff-inst_docker");
  assert.ok(args.some((arg) => /^type=volume,src=.+-workspace,dst=\/workspace$/.test(arg)));
  assert.equal(args.some((arg) => arg.includes(":/workspace:")), false);
  assert.equal(envArg(args, "TASK_HANDOFF_WORKSPACE_MODE"), "persistent-volume");
  assert.equal(envArg(args, "TASK_HANDOFF_PROJECT_SOURCE"), undefined);
  assert.equal(envArg(args, "TASK_HANDOFF_SKIP_WORKSPACE_BOOTSTRAP"), "true");
});

test("Docker instances explicitly inherit the th-mini-app feature flag", () => {
  const previous = process.env.TASK_HANDOFF_TH_MINI_APPS_ENABLED;
  try {
    process.env.TASK_HANDOFF_TH_MINI_APPS_ENABLED = "1";
    assert.equal(envArg(dockerRunArgs(dockerContext(), "task-handoff-inst_docker"), "TASK_HANDOFF_TH_MINI_APPS_ENABLED"), "1");

    delete process.env.TASK_HANDOFF_TH_MINI_APPS_ENABLED;
    assert.equal(envArg(dockerRunArgs(dockerContext(), "task-handoff-inst_docker"), "TASK_HANDOFF_TH_MINI_APPS_ENABLED"), "0");
  } finally {
    if (previous === undefined) delete process.env.TASK_HANDOFF_TH_MINI_APPS_ENABLED;
    else process.env.TASK_HANDOFF_TH_MINI_APPS_ENABLED = previous;
  }
});

test("Docker startup private config refreshes the th-mini-app feature flag without recreating the container", () => {
  const previous = process.env.TASK_HANDOFF_TH_MINI_APPS_ENABLED;
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "task-handoff-th-mini-app-private-config-"));
  try {
    const state = new NodeAgentState(nodeAgentStorePaths(dataDir), "node_docker", "http://127.0.0.1:8091", undefined, 8091);
    state.init();
    const instance = state.createInstance({
      id: "inst_docker",
      runtimeId: "runtime_local_docker",
      imageSelection: { imageId: "img_docker" },
      image: {
        id: "img_docker",
        origin: "custom",
        name: "Image",
        repository: "image",
        tag: "latest",
        requestedReference: "image:latest",
        pullPolicy: "if-not-present",
        capabilities: [],
        optionalApps: [],
        defaultEnv: {},
        labels: {},
        createdAt: "2026-11-28T00:00:00.000Z",
        updatedAt: "2026-11-28T00:00:00.000Z",
      },
      source: { type: "local-folder", path: "/tmp/workspace" },
      sourceSnapshot: {},
      modelSelection: {},
    });

    process.env.TASK_HANDOFF_TH_MINI_APPS_ENABLED = "1";
    assert.equal(state.materializeInstancePrivateConfig(instance).environment.TASK_HANDOFF_TH_MINI_APPS_ENABLED, "1");

    process.env.TASK_HANDOFF_TH_MINI_APPS_ENABLED = "true";
    assert.equal(state.materializeInstancePrivateConfig(instance).environment.TASK_HANDOFF_TH_MINI_APPS_ENABLED, "0");
  } finally {
    if (previous === undefined) delete process.env.TASK_HANDOFF_TH_MINI_APPS_ENABLED;
    else process.env.TASK_HANDOFF_TH_MINI_APPS_ENABLED = previous;
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

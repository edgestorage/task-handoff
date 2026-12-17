import assert from "node:assert/strict";
import test from "node:test";
import { runtimeDisplayName } from "../src/apps/control-plane/shared/runtimeDisplay.ts";
import { createControlPlaneI18nForTest } from "../src/i18n/testing.ts";

const english = createControlPlaneI18nForTest("en-US").global.t;
const chinese = createControlPlaneI18nForTest("zh-CN").global.t;

test("built-in runtime names follow the active locale", () => {
  const localDocker = { id: "runtime_local_docker", name: "Local Docker", type: "docker", labels: {} };
  const localRuntime = { id: "runtime_local_host", name: "Local Runtime", type: "local", labels: { "task-handoff.node-agent.builtin": "true" } };
  const wslRuntime = { id: "runtime_wsl_host", name: "WSL", type: "wsl", labels: { "task-handoff.node-agent.builtin": "true" } };
  const kubernetesRuntime = { id: "runtime_cluster", name: "Kubernetes", type: "kubernetes", labels: {} };

  assert.equal(runtimeDisplayName(localDocker, chinese), "本地 Docker");
  assert.equal(runtimeDisplayName(localDocker, english), "Local Docker");
  assert.equal(runtimeDisplayName(localRuntime, chinese), "本地运行时");
  assert.equal(runtimeDisplayName(localRuntime, english), "Local Runtime");
  assert.equal(runtimeDisplayName(wslRuntime, chinese), "WSL");
  assert.equal(runtimeDisplayName(kubernetesRuntime, chinese), "Kubernetes");
});

test("custom runtime names stay unchanged", () => {
  const customDocker = { id: "runtime_custom", name: "Local Docker", type: "docker", labels: {} };
  const customWsl = { id: "runtime_custom_wsl", name: "Ubuntu 24.04", type: "wsl", labels: {} };

  assert.equal(runtimeDisplayName(customDocker, chinese), "Local Docker");
  assert.equal(runtimeDisplayName({ id: "runtime_remote", name: "Production Docker", type: "docker" }, chinese), "Production Docker");
  assert.equal(runtimeDisplayName(customWsl, chinese), "Ubuntu 24.04");
});

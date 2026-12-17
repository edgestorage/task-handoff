import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createControlPlaneApp } from "../src/control-plane/http/server.ts";

const ENV_NAME = "TASK_HANDOFF_KUBERNETES_INSTALLATION_PATH";

function descriptor(version: string, digestCharacter = "a") {
  return {
    chart: {
      reference: "oci://registry.example/charts/taskhandoff-node-agent",
      version,
    },
    image: {
      repository: "registry.example/task-handoff-node-agent",
      digest: `sha256:${digestCharacter.repeat(64)}`,
    },
    architectures: ["amd64", "arm64"],
  };
}

function writeDescriptor(directory: string, name: string, value: unknown) {
  const filePath = path.join(directory, name);
  fs.writeFileSync(filePath, JSON.stringify(value));
  return filePath;
}

test("control plane resolves the Kubernetes installation descriptor from options, environment, and the bundled package", async (t) => {
  const previous = process.env[ENV_NAME];
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "control-plane-kubernetes-installation-"));
  const bundled = writeDescriptor(directory, "bundled.json", descriptor("1.2.3", "a"));
  const environment = writeDescriptor(directory, "environment.json", descriptor("2.0.0", "b"));
  const explicit = writeDescriptor(directory, "explicit.json", descriptor("3.0.0", "c"));
  const dataDir = path.join(directory, "data");

  delete process.env[ENV_NAME];
  const app = await createControlPlaneApp({
    dataDir,
    logger: false,
    staticDir: path.join(directory, "missing-ui"),
    auth: { mode: "disabled" },
    cloudConnectivityEnabled: false,
    defaultKubernetesInstallationPath: bundled,
  });
  let explicitApp: Awaited<ReturnType<typeof createControlPlaneApp>> | undefined;
  t.after(async () => {
    if (previous === undefined) delete process.env[ENV_NAME];
    else process.env[ENV_NAME] = previous;
    await explicitApp?.close();
    await app.close();
    fs.rmSync(directory, { recursive: true, force: true });
  });

  const read = async () => {
    const response = await app.inject({ method: "GET", url: "/api/node-agent-kubernetes-installation" });
    return { statusCode: response.statusCode, body: response.json() };
  };

  assert.equal((await read()).body.data.chart.version, "1.2.3");

  process.env[ENV_NAME] = environment;
  assert.equal((await read()).body.data.chart.version, "2.0.0");

  explicitApp = await createControlPlaneApp({
    dataDir: path.join(directory, "explicit-data"),
    logger: false,
    staticDir: path.join(directory, "missing-ui"),
    auth: { mode: "disabled" },
    cloudConnectivityEnabled: false,
    kubernetesInstallationPath: explicit,
    defaultKubernetesInstallationPath: bundled,
  });
  const explicitResponse = await explicitApp.inject({ method: "GET", url: "/api/node-agent-kubernetes-installation" });
  assert.equal(explicitResponse.statusCode, 200, explicitResponse.body);
  assert.equal(explicitResponse.json().data.chart.version, "3.0.0");

  const invalid = writeDescriptor(directory, "invalid.json", { ...descriptor("4.0.0"), future: true });
  process.env[ENV_NAME] = invalid;
  const invalidResponse = await read();
  assert.equal(invalidResponse.statusCode, 200, JSON.stringify(invalidResponse.body));
  assert.equal("future" in invalidResponse.body.data, false);

  process.env[ENV_NAME] = writeDescriptor(directory, "broken.json", { chart: { reference: "latest", version: "4.0.0" } });
  assert.equal((await read()).statusCode, 400);
});

test("control plane reports no Kubernetes installation descriptor when no source is configured", async (t) => {
  const previous = process.env[ENV_NAME];
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "control-plane-kubernetes-installation-empty-"));
  delete process.env[ENV_NAME];
  const app = await createControlPlaneApp({
    dataDir: path.join(directory, "data"),
    logger: false,
    staticDir: path.join(directory, "missing-ui"),
    auth: { mode: "disabled" },
    cloudConnectivityEnabled: false,
  });
  t.after(async () => {
    if (previous === undefined) delete process.env[ENV_NAME];
    else process.env[ENV_NAME] = previous;
    await app.close();
    fs.rmSync(directory, { recursive: true, force: true });
  });

  const response = await app.inject({ method: "GET", url: "/api/node-agent-kubernetes-installation" });
  assert.equal(response.statusCode, 200, response.body);
  assert.equal(response.json().data, null);
});

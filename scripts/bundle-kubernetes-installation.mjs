import fs from "node:fs";
import path from "node:path";
import { NodeAgentKubernetesInstallationSchema } from "../packages/protocol/src/node-agent-kubernetes-installation.ts";

const root = path.resolve(import.meta.dirname, "..");

export function bundleKubernetesInstallation(directory, source, version) {
  const target = path.join(directory, "installation.json");
  if (!source?.trim()) {
    fs.rmSync(target, { force: true });
    return;
  }
  const sourcePath = path.resolve(root, source.trim());
  const descriptor = NodeAgentKubernetesInstallationSchema.parse(JSON.parse(fs.readFileSync(sourcePath, "utf8")));
  if (descriptor.chart.version !== version) {
    throw new Error(`Kubernetes Chart version ${descriptor.chart.version} does not match release ${version}.`);
  }
  fs.mkdirSync(directory, { recursive: true });
  fs.writeFileSync(target, `${JSON.stringify(descriptor, null, 2)}\n`);
}

if (import.meta.main) {
  bundleKubernetesInstallation(path.join(root, "build"), process.env.TASK_HANDOFF_KUBERNETES_INSTALLATION_FILE, process.env.TASK_HANDOFF_VERSION);
}

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const test = require("node:test");

const root = path.resolve(__dirname, "..");

test("Kubernetes Chart publication requires an OCI repository reference", () => {
  const script = path.join(root, "scripts", "publish-node-agent-chart.sh");
  const environment = {
    ...process.env,
    TASK_HANDOFF_CHART_VERSION: "1.2.3",
    TASK_HANDOFF_VERSION: "1.2.3",
    TASK_HANDOFF_NODE_AGENT_IMAGE_REPOSITORY: "ghcr.io/edgestorage/task-handoff-node-agent",
    TASK_HANDOFF_NODE_AGENT_IMAGE_DIGEST: `sha256:${"a".repeat(64)}`,
    TASK_HANDOFF_CHART_OCI_REPOSITORY: "ghcr.io/edgestorage/charts",
    TASK_HANDOFF_KUBERNETES_STORAGE_CLASS: "taskhandoff-rwop",
  };
  const invalid = spawnSync("bash", [script], { encoding: "utf8", env: environment });
  assert.equal(invalid.status, 1);
  assert.match(invalid.stderr, /must start with oci:\/\//);
  const trailingSlash = spawnSync("bash", [script], {
    encoding: "utf8",
    env: { ...environment, TASK_HANDOFF_CHART_OCI_REPOSITORY: "oci://ghcr.io/edgestorage/charts/" },
  });
  assert.equal(trailingSlash.status, 1);
  assert.match(trailingSlash.stderr, /must not end with a slash/);
});

test("Control Plane runtime resolves the bundled Kubernetes installation descriptor", async () => {
  const { runtimePackages } = await import("../runtime-packages.config.mjs");
  assert.equal(runtimePackages["control-plane"].bundledKubernetesInstallation, true);

  const runtimeCli = fs.readFileSync(path.join(root, "apps", "cli", "src", "runtime", "control-plane.ts"), "utf8");
  assert.match(runtimeCli, /defaultKubernetesInstallationPath: path\.resolve\(__dirname, "\.\.", "installation\.json"\)/);

  const prepare = fs.readFileSync(path.join(root, "scripts", "prepare-runtime-packages.mjs"), "utf8");
  assert.match(prepare, /TASK_HANDOFF_KUBERNETES_INSTALLATION_FILE/);
  assert.match(prepare, /NodeAgentKubernetesInstallationSchema\.parse/);
  assert.match(prepare, /definition\.bundledKubernetesInstallation && fs\.existsSync\(path\.join\(packageDir, "installation\.json"\)\)/);

  const checker = fs.readFileSync(path.join(root, "scripts", "check-runtime-packages.mjs"), "utf8");
  assert.match(checker, /assertNodeAgentKubernetesInstallation/);
  assert.match(checker, /control-plane package manifest must include installation\.json/);
  assert.match(checker, /if \(definition\.bundledKubernetesInstallation\)/);
  assert.match(checker, /control-plane bundled Kubernetes installation endpoint does not match installation\.json/);

  const builder = fs.readFileSync(path.join(root, "scripts", "build-runtime-packages.mjs"), "utf8");
  assert.match(builder, /definition\.bundledKubernetesInstallation && fs\.existsSync\(path\.join\(root, "release", "npm", name, "installation\.json"\)\)/);
});

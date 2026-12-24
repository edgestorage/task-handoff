const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const test = require("node:test");

const root = path.resolve(__dirname, "..");

function chartFixture(context) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "th-chart-"));
  context.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const scripts = path.join(directory, "scripts");
  fs.mkdirSync(scripts);
  for (const name of ["publish-node-agent-chart.sh", "validate-kubernetes-release.mjs"]) {
    const source = path.join(root, "scripts", name);
    fs.copyFileSync(source, path.join(scripts, name));
  }
  fs.cpSync(path.join(root, "charts/taskhandoff-node-agent"), path.join(directory, "charts/taskhandoff-node-agent"), { recursive: true });
  const digest = `sha256:${"c".repeat(64)}`;
  const manifests = ["amd64", "arm64"].map((architecture, index) => ({
    platform: { os: "linux", architecture }, digest: `sha256:${String(index).repeat(64)}`,
  }));
  fs.writeFileSync(path.join(scripts, "docker"), `#!/bin/bash
set -eu
echo inspect >> calls
[[ "$*" == "buildx imagetools inspect --raw $TASK_HANDOFF_NODE_AGENT_IMAGE_REPOSITORY@$TASK_HANDOFF_NODE_AGENT_IMAGE_DIGEST" ]]
printf '%s' "$TEST_IMAGE_INDEX"
`, { mode: 0o755 });
  fs.writeFileSync(path.join(scripts, "helm"), `#!/bin/bash
set -eu
echo "$1" >> calls
case "$1" in
  push) [[ "$3" == "$TASK_HANDOFF_CHART_OCI_REPOSITORY" && "$TEST_PUSH" != fail ]] || exit 1
    cp "$2" registry.tgz ;;
  pull) [[ "$2" == "$TASK_HANDOFF_CHART_OCI_REPOSITORY/taskhandoff-node-agent" && "$3" == --version && "$4" == "$TASK_HANDOFF_CHART_VERSION" && "$5" == --destination ]] || exit 1
    file="$6/taskhandoff-node-agent-$4.tgz"
    cp registry.tgz "$file"
    if [[ "$TEST_PUSH" == mismatch ]]; then printf changed >> "$file"; fi ;;
  lint|package) PATH="$TEST_ORIGINAL_PATH" exec helm "$@" ;;
  *) exit 1 ;;
esac
`, { mode: 0o755 });
  const env = {
    ...process.env, PATH: `${scripts}:${process.env.PATH}`, TEST_ORIGINAL_PATH: process.env.PATH, TEST_PUSH: "ok",
    TEST_IMAGE_INDEX: JSON.stringify({ manifests }), TASK_HANDOFF_CHART_VERSION: "1.2.3-beta.4", TASK_HANDOFF_VERSION: "1.2.3-beta.4",
    TASK_HANDOFF_NODE_AGENT_IMAGE_REPOSITORY: "localhost:5000/test/agent", TASK_HANDOFF_NODE_AGENT_IMAGE_DIGEST: digest,
    TASK_HANDOFF_CHART_OCI_REPOSITORY: "oci://localhost:5000/test/charts", TASK_HANDOFF_KUBERNETES_STORAGE_CLASS: "test-rwop",
    TASK_HANDOFF_VERIFIED_DIRECT_INSTALL_DIGEST: "", TASK_HANDOFF_VERIFIED_CLOUD_INSTALL_DIGEST: "",
  };
  const run = (overrides, ...args) => spawnSync("bash", [path.join(scripts, "publish-node-agent-chart.sh"), ...args], {
    encoding: "utf8", cwd: directory, env: { ...env, ...overrides },
  });
  return { directory, manifests, digest, run, descriptor: path.join(directory, "release/kubernetes/installation.json") };
}

test("invalid release inputs fail before registry access or descriptor creation", context => {
  const { run, directory, descriptor } = chartFixture(context);
  for (const overrides of [
    { TASK_HANDOFF_CHART_OCI_REPOSITORY: "oci://private:secret@example.test/charts" },
    { TASK_HANDOFF_CHART_OCI_REPOSITORY: "oci://example.test/charts?token=secret" },
    { TASK_HANDOFF_CHART_OCI_REPOSITORY: "oci://example.test/charts:latest" },
    { TASK_HANDOFF_NODE_AGENT_IMAGE_REPOSITORY: "example.test/agent:latest" },
    { TASK_HANDOFF_NODE_AGENT_IMAGE_REPOSITORY: "example.test:70000/agent" },
    { TASK_HANDOFF_VERSION: "1.2.3-rc..2" }, { TASK_HANDOFF_CHART_VERSION: "1.2.03" },
  ]) {
    const result = run(overrides);
    assert.notEqual(result.status, 0);
    assert.doesNotMatch(result.stderr, /secret/);
    assert.equal(fs.existsSync(path.join(directory, "calls")), false);
  }
  assert.notEqual(run({}, "--push", "unexpected").status, 0);
  assert.equal(fs.existsSync(path.join(directory, "calls")), false);
  assert.equal(fs.existsSync(descriptor), false);
});

test("a release requires distinct unambiguous Linux platform images", context => {
  const { manifests, descriptor, run } = chartFixture(context);
  const [amd64, arm64] = manifests;
  for (const images of [[amd64], [amd64, arm64, arm64], [amd64, { ...arm64, digest: amd64.digest }]]) {
    const result = run({ TEST_IMAGE_INDEX: JSON.stringify({ manifests: images }) });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /exactly one Linux|distinct image/);
    assert.equal(fs.existsSync(descriptor), false);
  }
});

test("Chart delivery verifies the exact uploaded bytes and gates enrollment paths independently", async context => {
  if (spawnSync("helm", ["version"]).error?.code === "ENOENT") return context.skip("requires Helm");
  const { digest, run, descriptor, directory } = chartFixture(context);
  const { NodeAgentKubernetesInstallationSchema } = await import("../packages/protocol/src/node-agent-kubernetes-installation.ts");
  for (const mode of ["fail", "mismatch"]) {
    const result = run({ TEST_PUSH: mode }, "--push");
    assert.notEqual(result.status, 0, mode);
    assert.equal(fs.existsSync(descriptor), false);
  }
  for (const target of ["direct", "cloud"]) {
    const result = run({ TASK_HANDOFF_VERIFIED_DIRECT_INSTALL_DIGEST: target === "direct" ? digest : "",
      TASK_HANDOFF_VERIFIED_CLOUD_INSTALL_DIGEST: target === "cloud" ? digest : `sha256:${"f".repeat(64)}` }, "--push");
    assert.equal(result.status, 0, result.stderr);
    const release = NodeAgentKubernetesInstallationSchema.parse(JSON.parse(fs.readFileSync(descriptor, "utf8")));
    assert.deepEqual(release.chart, { reference: "oci://localhost:5000/test/charts/taskhandoff-node-agent", version: "1.2.3-beta.4",
      imagePinned: true, managedDeployment: true, [`${target}InstallClaim`]: true });
    assert.deepEqual(release.architectures, ["amd64", "arm64"]);
    const render = spawnSync("helm", ["template", "check", path.join(directory, "registry.tgz"), "--namespace", "system",
      "--set-string", "storageClassName=test-rwop"], { encoding: "utf8" });
    assert.equal(render.status, 0, render.stderr);
    assert.ok(render.stdout.includes(`localhost:5000/test/agent@${digest}`));
  }
});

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

test("desktop and npm bundle only the matching public Kubernetes descriptor", async context => {
  const { bundleKubernetesInstallation } = await import("../scripts/bundle-kubernetes-installation.mjs");
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "kubernetes-bundle-"));
  context.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const source = path.join(directory, "source.json");
  const target = path.join(directory, "installation.json");
  const version = "1.2.3-beta.4";
  const descriptor = {
    chart: { reference: "oci://example.test/charts/agent", version, imagePinned: true, managedDeployment: true, cloudInstallClaim: true },
    image: { repository: "example.test/agent", digest: `sha256:${"f".repeat(64)}` },
    architectures: ["amd64", "arm64"],
  };
  assert.throws(() => bundleKubernetesInstallation(directory, source, version), /ENOENT/);
  fs.writeFileSync(source, JSON.stringify({ ...descriptor, image: {} }));
  assert.throws(() => bundleKubernetesInstallation(directory, source, version), /digest/);
  fs.writeFileSync(source, JSON.stringify({ ...descriptor, future: true }));
  assert.throws(() => bundleKubernetesInstallation(directory, source, "1.2.3"), /does not match release/);
  assert.equal(fs.existsSync(target), false);
  bundleKubernetesInstallation(directory, source, version);
  assert.deepEqual(JSON.parse(fs.readFileSync(target, "utf8")), descriptor);
  bundleKubernetesInstallation(directory, undefined, undefined);
  assert.equal(fs.existsSync(target), false);
});

test("Control Plane runtime resolves the bundled Kubernetes installation descriptor", async () => {
  const { runtimePackages } = await import("../runtime-packages.config.mjs");
  assert.equal(runtimePackages["control-plane"].bundledKubernetesInstallation, true);

  const runtimeCli = fs.readFileSync(path.join(root, "apps", "cli", "src", "runtime", "control-plane.ts"), "utf8");
  assert.match(runtimeCli, /defaultKubernetesInstallationPath: path\.resolve\(__dirname, "\.\.", "installation\.json"\)/);

  const prepare = fs.readFileSync(path.join(root, "scripts", "prepare-runtime-packages.mjs"), "utf8");
  assert.match(prepare, /TASK_HANDOFF_KUBERNETES_INSTALLATION_FILE/);
  assert.match(prepare, /bundleKubernetesInstallation\(packageDir,/);
  assert.match(prepare, /definition\.bundledKubernetesInstallation && fs\.existsSync\(path\.join\(packageDir, "installation\.json"\)\)/);

  const checker = fs.readFileSync(path.join(root, "scripts", "check-runtime-packages.mjs"), "utf8");
  assert.match(checker, /assertNodeAgentKubernetesInstallation/);
  assert.match(checker, /control-plane package manifest must include installation\.json/);
  assert.match(checker, /if \(definition\.bundledKubernetesInstallation\)/);
  assert.match(checker, /control-plane bundled Kubernetes installation endpoint does not match installation\.json/);

  const builder = fs.readFileSync(path.join(root, "scripts", "build-runtime-packages.mjs"), "utf8");
  assert.match(builder, /definition\.bundledKubernetesInstallation && fs\.existsSync\(path\.join\(root, "release", "npm", name, "installation\.json"\)\)/);
});

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { spawnSync } = require("node:child_process");
const test = require("node:test");

const root = path.resolve(__dirname, "..");
const {
  isTrustedCloudRelayUrl,
  isTrustedCloudServiceOrigin,
  resolveCloudEnvironment,
} = require("../shared/cloud-environments.cjs");

function workflowCloudEnvironment(source) {
  const environment = {};
  for (const line of source.split(/\r?\n/)) {
    const match = line.match(/^  (TASK_HANDOFF_CLOUD_[A-Z_]+):\s*(.+)$/);
    if (!match) continue;
    environment[match[1]] = match[2].trim().replace(/^(['"])(.*)\1$/, "$2");
  }
  return environment;
}

test("runtime releases bake the production cloud identity into published packages", () => {
  const workflow = fs.readFileSync(path.join(root, ".github", "workflows", "runtime-release.yml"), "utf8");
  const environment = workflowCloudEnvironment(workflow);
  const expectedNames = [
    "TASK_HANDOFF_CLOUD_ENV",
    "TASK_HANDOFF_CLOUD_SERVICE_ORIGIN",
    "TASK_HANDOFF_CLOUD_COORDINATOR_HOST_SUFFIXES",
    "TASK_HANDOFF_CLOUD_RELAY_HOST_SUFFIXES",
    "TASK_HANDOFF_CLOUD_ALLOW_INSECURE_RELAY",
    "TASK_HANDOFF_CLOUD_DISCOVERY_RECORD",
    "TASK_HANDOFF_CLOUD_DISCOVERY_FALLBACK_ORIGIN",
  ];
  assert.deepEqual(Object.keys(environment).sort(), [...expectedNames].sort());
  for (const name of expectedNames) assert.ok(environment[name], `runtime release must define ${name}`);

  const production = resolveCloudEnvironment("production", undefined, environment);
  assert.equal(isTrustedCloudServiceOrigin(production, production.serviceOrigin), true);
  assert.equal(isTrustedCloudRelayUrl(production, `wss://edge.${production.relayHostSuffixes[0]}/connect`), true);
  assert.match(workflow, /pnpm runtime:pack/);
});

test("all release workflows use the same cloud identity", () => {
  const environments = ["mobile-release.yml", "desktop-release.yml", "runtime-release.yml"].map((name) => {
    const source = fs.readFileSync(path.join(root, ".github", "workflows", name), "utf8");
    return [name, workflowCloudEnvironment(source)];
  });
  for (const [name, environment] of environments.slice(1)) {
    assert.deepEqual(environment, environments[0][1], `${name} cloud environment drifted from mobile-release.yml`);
  }
});

test("runtime releases map stable to latest and isolate prerelease dist-tags", () => {
  const workflow = fs.readFileSync(path.join(root, ".github", "workflows", "runtime-release.yml"), "utf8");

  // The node agent's built-in project is materialized at build time, so the
  // release workflow owns the rollout switch alongside the other build flags.
  assert.match(workflow, /TASK_HANDOFF_BUILTIN_PROJECTS_ENABLED: \$\{\{ vars\.TASK_HANDOFF_BUILTIN_PROJECTS_ENABLED \|\| '0' \}\}/);
  assert.match(workflow, /npm_tag="latest"/);
  assert.match(workflow, /npm_tag="\$\{prerelease%%\.\*\}"/);
  assert.match(workflow, /"\$npm_tag" != "alpha" && "\$npm_tag" != "beta"/);
  assert.match(workflow, /NPM_DIST_TAG: \$\{\{ needs\.runtime-packages\.outputs\.npm_tag \}\}/);
  assert.match(workflow, /publish_or_verify\(\)/);
  assert.equal((workflow.match(/publish_or_verify release\/npm\/[a-z-]+ "release\/npm\/artifacts\//g) || []).length, 5);
  assert.match(workflow, /Published \$package@\$version integrity does not match/);
  assert.match(workflow, /npm publish "\$archive" --access public --tag "\$NPM_DIST_TAG"/);
  assert.doesNotMatch(workflow, /remote-desktop|remote desktop/i);
  assert.doesNotMatch(workflow, /npm pack "\$directory"/);
  assert.match(workflow, /Keep prereleases out of the latest dist-tag/);
  assert.match(workflow, /if \[\[ "\$latest" == "\$RELEASE_VERSION" \]\]/);
  assert.match(workflow, /npm dist-tag rm "\$package" latest/);
  assert.doesNotMatch(workflow, /npm_tag="stable"/);
  assert.doesNotMatch(workflow, /npm dist-tag add .* latest/);
});

test("runtime releases inject the release version into managed thctl builds and publish thctl first", () => {
  const workflow = fs.readFileSync(path.join(root, ".github", "workflows", "runtime-release.yml"), "utf8");
  assert.match(workflow, /-e TASK_HANDOFF_THCTL_MANAGED_VERSION="\$RELEASE_VERSION"/);
  const verifications = workflow.match(
    /- name: Verify managed thctl version matches release\n\s+shell: bash\n\s+env:\n\s+TASK_HANDOFF_THCTL_MANAGED_VERSION: \$\{\{ steps\.version\.outputs\.value \}\}\n\s+run: node scripts\/check-managed-app-versions\.mjs --expected "\$TASK_HANDOFF_THCTL_MANAGED_VERSION"/g,
  ) || [];
  assert.equal(
    verifications.length,
    3,
    "runtime release jobs must verify the managed thctl version with Bash",
  );
  const publish = workflow.slice(workflow.indexOf("Publish or verify immutable npm packages"));
  const thctl = publish.indexOf("publish_or_verify release/npm/thctl");
  const nodeAgent = publish.indexOf("publish_or_verify release/npm/node-agent");
  assert.ok(thctl >= 0 && nodeAgent > thctl, "thctl must be published before node-agent");
});

test("remote desktop components publish independently from runtime releases", () => {
  const runtime = fs.readFileSync(path.join(root, ".github", "workflows", "runtime-release.yml"), "utf8");
  const workflow = fs.readFileSync(path.join(root, ".github", "workflows", "remote-desktop-release.yml"), "utf8");
  assert.doesNotMatch(runtime, /remote-desktop|remote desktop/i);
  assert.match(workflow, /- "remote-desktop-v\*"/);
  assert.match(workflow, /^\s+needs: \[verify, packages\]$/m);
  assert.match(workflow, /^\s+needs: \[verify, complete-set\]$/m);
  assert.match(workflow, /metadata --complete/);
  assert.match(workflow, /packages\.length !== 5/);
  assert.match(workflow, /--tag remote-desktop-staging/);
  assert.match(workflow, /npm dist-tag add "\$package@\$version" latest/);
  assert.match(workflow, /gh release create "\$RELEASE_TAG"/);
  assert.match(workflow, /node scripts\/sync-npmmirror\.mjs/);
  assert.match(workflow, /runner: macos-26-intel\s+platform: darwin\s+arch: x64/);
  assert.match(workflow, /runner: macos-26\s+platform: darwin\s+arch: arm64/);
  assert.match(workflow, /runner: windows-latest\s+platform: win32\s+arch: x64/);
  assert.match(workflow, /RUSTFLAGS: "-C target-feature=\+crt-static"/);
  assert.match(workflow, /CFLAGS_x86_64_pc_windows_msvc: "\/MT"/);
  assert.match(workflow, /CXXFLAGS_x86_64_pc_windows_msvc: "\/MT"/);
  assert.match(workflow, /Verify Windows component uses the static CRT/);
  assert.match(workflow, /VCRUNTIME\\d\*\|MSVCP\\d\*\|CONCRT\\d\*\|UCRTBASE/);
  assert.doesNotMatch(workflow, /runner: macos-15(?:-intel)?\s/);
  const normalized = workflow.toLowerCase();
  assert.ok(normalized.indexOf("publish all five packages") < normalized.indexOf("promote latest only after every target is published"));
  assert.ok(normalized.indexOf("promote latest only after every target is published") < normalized.indexOf("publish the independent github release"));
});

test("runtime release builds and publishes only the selected controlled instance implementation", () => {
  const workflow = fs.readFileSync(path.join(root, ".github", "workflows", "runtime-release.yml"), "utf8");
  assert.match(workflow, /resolveControlledInstanceImplementation/);
  assert.match(workflow, /controlled-instance-rust-binaries:\n\s+needs: \[runtime-selection\]\n\s+if: \$\{\{ needs\.runtime-selection\.outputs\.implementation == 'rust' \}\}/);
  assert.match(workflow, /controlled-instance-artifact:\n[\s\S]*?needs: \[runtime-selection, node-pty-prebuilds, controlled-instance-rust-binaries\]/);
  assert.match(workflow, /needs\.controlled-instance-rust-binaries\.result == 'skipped'/);
  assert.match(workflow, /runtime-packages:\n\s+needs: controlled-instance-artifact/);
  assert.match(workflow, /TASK_HANDOFF_CONTROLLED_INSTANCE_IMPLEMENTATION: \$\{\{ needs\.controlled-instance-artifact\.outputs\.implementation \}\}/);
  const downloads = workflow.match(/- uses: actions\/download-artifact@v7\n[\s\S]*?merge-multiple: true/g) || [];
  for (const step of downloads.filter((step) => step.includes("pattern: rust-controlled-instance-linux-*"))) {
    assert.match(step, /if: env\.TASK_HANDOFF_CONTROLLED_INSTANCE_IMPLEMENTATION == 'rust'/);
  }
  assert.match(workflow, /pnpm runtime:build -- --target controlled-instance/);
  assert.match(workflow, /pnpm runtime:artifact --/);
  assert.match(workflow, /needs: \[controlled-instance-artifact, runtime-packages, wsl-base-template, control-plane-package\]/);
  assert.doesNotMatch(workflow, /controlled-instance-rust-artifact:|rust-controlled-instance-artifacts|node-rollback-artifacts|stem-rust|stem-node/);
  assert.match(workflow, /gh release create[\s\S]*release\/runtime-artifacts\/\*/);
  assert.match(workflow, /name: wsl-base-template-\$\{\{ needs\.runtime-packages\.outputs\.version \}\}/);
});

test("runtime release publishes the Node Agent image, Helm Chart, and Control Plane installation descriptor", () => {
  const workflow = fs.readFileSync(path.join(root, ".github", "workflows", "runtime-release.yml"), "utf8");
  assert.match(workflow, /^  kubernetes-release:/m);
  assert.match(workflow, /^  kubernetes-release:[\s\S]*?permissions:\n\s+contents: read\n\s+packages: write/m);
  assert.match(workflow, /docker\/setup-qemu-action@v3/);
  assert.match(workflow, /docker\/setup-buildx-action@v3/);
  assert.match(workflow, /azure\/setup-helm@v4/);
  assert.match(workflow, /TASK_HANDOFF_NODE_BASE_IMAGE:.*node:24-bookworm-slim@sha256:[a-f0-9]{64}/);
  assert.doesNotMatch(workflow, /toLower\(/);
  assert.match(workflow, /name: Resolve registry repositories/);
  assert.match(workflow, /\| tr '\[:upper:\]' '\[:lower:\]'/);
  assert.match(workflow, /TASK_HANDOFF_NODE_AGENT_IMAGE_REPOSITORY=\$\{CONFIGURED_IMAGE_REPOSITORY:-ghcr\.io\/\$owner\/task-handoff-node-agent\}/);
  assert.match(workflow, /TASK_HANDOFF_CHART_OCI_REPOSITORY=\$\{CONFIGURED_CHART_REPOSITORY:-oci:\/\/ghcr\.io\/\$owner\/charts\}/);
  assert.match(workflow, /scripts\/build-node-agent-image\.sh --push/);
  assert.match(workflow, /docker buildx imagetools inspect "\$TASK_HANDOFF_NODE_AGENT_IMAGE" --format '\{\{\.Manifest\.Digest\}\}'/);
  assert.match(workflow, /scripts\/publish-node-agent-chart\.sh --push/);
  const validate = workflow.indexOf("node scripts/validate-kubernetes-release.mjs");
  assert.ok(validate > 0 && validate < workflow.indexOf('docker login "$image_registry"'));
  assert.match(workflow, /TASK_HANDOFF_VERIFIED_DIRECT_INSTALL_DIGEST: \$\{\{ vars\.TASK_HANDOFF_VERIFIED_DIRECT_INSTALL_DIGEST \}\}/);
  assert.match(workflow, /TASK_HANDOFF_VERIFIED_CLOUD_INSTALL_DIGEST: \$\{\{ vars\.TASK_HANDOFF_VERIFIED_CLOUD_INSTALL_DIGEST \}\}/);
  assert.match(workflow, /name: task-handoff-kubernetes-installation-\$\{\{ needs\.runtime-packages\.outputs\.version \}\}/);
  assert.match(workflow, /TASK_HANDOFF_RUNTIME_PACKAGE_EXCLUDES: \$\{\{ \(github\.event_name == 'push' \|\| inputs\.publish_npm\) && 'control-plane' \|\| '' \}\}/);
  assert.match(workflow, /^  control-plane-package:/m);
  const controlPlanePackage = workflow.slice(workflow.indexOf("  control-plane-package:"), workflow.indexOf("  wsl-base-template:"));
  assert.match(controlPlanePackage, /needs: \[runtime-packages, kubernetes-release\]/);
  assert.match(controlPlanePackage, /pattern: node-pty-prebuild-\*/);
  assert.match(controlPlanePackage, /path: release\/node-pty-prebuilds/);
  assert.match(controlPlanePackage, /merge-multiple: true/);
  assert.match(workflow, /TASK_HANDOFF_KUBERNETES_INSTALLATION_FILE: release\/kubernetes\/installation\.json/);
  assert.match(workflow, /pnpm run runtime:pack --target control-plane/);
  assert.match(workflow, /name: task-handoff-control-plane-package-\$\{\{ needs\.runtime-packages\.outputs\.version \}\}/);
  assert.match(workflow, /cp -R release\/control-plane-package\/control-plane release\/npm\/control-plane/);
  assert.match(workflow, /tar -xOf "release\/npm\/artifacts\/task-handoff-control-plane-\$RELEASE_VERSION\.tgz" package\/installation\.json/);
  assert.ok(workflow.indexOf("Publish the Helm Chart and generate installation.json") < workflow.indexOf("Build Control Plane package with installation.json"));
  assert.ok(workflow.indexOf("Build Control Plane package with installation.json") < workflow.indexOf("Publish or verify immutable npm packages"));
});

test("detached node update worker does not overwrite rollout completion after service restart", () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "node-update-worker-race-"));
  const jobFile = path.join(directory, "job.json");
  const targetVersion = require(path.join(root, "package.json")).version;
  const timestamp = new Date().toISOString();
  fs.writeFileSync(jobFile, `${JSON.stringify({
    id: "update_race",
    nodeId: "node_1",
    source: "npm",
    channel: "stable",
    toVersion: targetVersion,
    artifactRef: `npm:@task-handoff/node-agent@${targetVersion}#sha512-d29ya2VyLXRlc3Q=`,
    runtimeArtifacts: [],
    impact: {
      runningInstanceCount: 0,
      stoppedInstanceCount: 0,
      activeInstanceCount: 0,
      restartInstanceCount: 0,
      runningInstanceIds: [],
      stoppedInstanceIds: [],
      activeInstanceIds: [],
    },
    status: "queued",
    rollout: {
      phase: "queued",
      desiredVersion: targetVersion,
      expectedInstanceIds: [],
      expectedInstanceCount: 0,
      matchedInstanceCount: 0,
      pendingInstanceCount: 0,
      failedInstanceCount: 0,
      deferredInstanceCount: 0,
    },
    createdAt: timestamp,
    updatedAt: timestamp,
  }, null, 2)}\n`);
  const controlledInstanceRoot = path.join(directory, "lib/node_modules/@task-handoff/controlled-instance");
  fs.mkdirSync(controlledInstanceRoot, { recursive: true });
  fs.writeFileSync(path.join(controlledInstanceRoot, "package.json"), JSON.stringify({ name: "@task-handoff/controlled-instance", version: "0.0.0" }));
  const npm = path.join(directory, "npm");
  const npmLog = path.join(directory, "npm.log");
  fs.writeFileSync(npm, `#!/bin/sh\nprintf '%s\\n' "$*" >> "${npmLog}"\nif [ "$1" = "view" ]; then\n  echo '"sha512-d29ya2VyLXRlc3Q="'\nelif [ "$1" = "prefix" ]; then\n  echo "${directory}"\nelif [ "$1" = "root" ]; then\n  echo "${directory}/lib/node_modules"\nelif [ "$1" = "install" ]; then\n  mkdir -p "${directory}/lib/node_modules/@task-handoff/node-agent"\n  mkdir -p "${directory}/lib/node_modules/@task-handoff/controlled-instance"\n  printf '{"version":"${targetVersion}"}\\n' > "${directory}/lib/node_modules/@task-handoff/node-agent/package.json"\n  printf '{"version":"${targetVersion}"}\\n' > "${directory}/lib/node_modules/@task-handoff/controlled-instance/package.json"\nfi\nexit 0\n`, { mode: 0o755 });
  const systemctl = path.join(directory, "systemctl");
  fs.writeFileSync(systemctl, `#!/bin/sh\n"${process.execPath}" -e 'const fs=require("fs");const p=process.env.JOB_FILE;const j=JSON.parse(fs.readFileSync(p,"utf8"));j.status="succeeded";j.rollout={...j.rollout,phase:"succeeded",nodeVersion:j.toVersion};j.completedAt=new Date().toISOString();fs.writeFileSync(p,JSON.stringify(j));'\n`, { mode: 0o755 });

  const result = spawnSync(process.execPath, [
    path.join(root, "scripts", "node-update-worker.cts"),
    "--job-file", jobFile,
    "--target-version", targetVersion,
    "--npm-command", npm,
  ], {
    encoding: "utf8",
    env: {
      ...process.env,
      PATH: `${directory}:${process.env.PATH}`,
      JOB_FILE: jobFile,
      TASK_HANDOFF_SERVER_UPDATE_LOCK_PATH: path.join(directory, "update.lock"),
    },
  });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(fs.existsSync(path.join(directory, "update.lock")), false);
  assert.equal(JSON.parse(fs.readFileSync(jobFile, "utf8")).status, "succeeded");
  const npmCalls = fs.readFileSync(npmLog, "utf8");
  assert.match(npmCalls, new RegExp(`view @task-handoff/node-agent@${targetVersion.replaceAll(".", "\\.")} dist\\.integrity --json`));
  assert.match(npmCalls, new RegExp(`view @task-handoff/controlled-instance@${targetVersion.replaceAll(".", "\\.")} dist\\.integrity --json`));
  assert.match(npmCalls, new RegExp(`install --global --prefix .* @task-handoff/node-agent@${targetVersion.replaceAll(".", "\\.")}`));
  assert.match(npmCalls, new RegExp(`install --global --prefix .* @task-handoff/controlled-instance@${targetVersion.replaceAll(".", "\\.")}`));
});

test("detached node update worker installs into the prefix that owns the running worker", () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "node-update-worker-owned-prefix-"));
  const activePrefix = path.join(directory, "active");
  const ambientPrefix = path.join(directory, "ambient");
  const packagedWorker = path.join(activePrefix, "lib/node_modules/@task-handoff/node-agent/dist/node-update-worker.cts");
  fs.mkdirSync(path.dirname(packagedWorker), { recursive: true });
  fs.symlinkSync(path.join(root, "scripts", "node-update-worker.cts"), packagedWorker);
  const jobFile = path.join(directory, "job.json");
  const targetVersion = require(path.join(root, "package.json")).version;
  const timestamp = new Date().toISOString();
  fs.writeFileSync(jobFile, `${JSON.stringify({
    id: "update_owned_prefix",
    nodeId: "node_1",
    source: "npm",
    channel: "stable",
    toVersion: targetVersion,
    artifactRef: `npm:@task-handoff/node-agent@${targetVersion}#sha512-d29ya2VyLXRlc3Q=`,
    runtimeArtifacts: [],
    impact: {
      runningInstanceCount: 0,
      stoppedInstanceCount: 0,
      activeInstanceCount: 0,
      restartInstanceCount: 0,
      runningInstanceIds: [],
      stoppedInstanceIds: [],
      activeInstanceIds: [],
    },
    status: "queued",
    rollout: {
      phase: "queued",
      desiredVersion: targetVersion,
      expectedInstanceIds: [],
      expectedInstanceCount: 0,
      matchedInstanceCount: 0,
      pendingInstanceCount: 0,
      failedInstanceCount: 0,
      deferredInstanceCount: 0,
    },
    createdAt: timestamp,
    updatedAt: timestamp,
  }, null, 2)}\n`);
  const npm = path.join(directory, "npm");
  const npmLog = path.join(directory, "npm.log");
  fs.writeFileSync(npm, `#!/bin/sh
printf '%s\\n' "$*" >> "${npmLog}"
if [ "$1" = "view" ]; then
  echo '"sha512-d29ya2VyLXRlc3Q="'
elif [ "$1" = "prefix" ]; then
  echo "${ambientPrefix}"
elif [ "$1" = "root" ]; then
  shift
  prefix="${ambientPrefix}"
  while [ "$#" -gt 0 ]; do
    if [ "$1" = "--prefix" ]; then prefix="$2"; break; fi
    shift
  done
  echo "$prefix/lib/node_modules"
elif [ "$1" = "install" ]; then
  shift
  prefix="${ambientPrefix}"
  while [ "$#" -gt 0 ]; do
    if [ "$1" = "--prefix" ]; then prefix="$2"; shift 2; continue; fi
    shift
  done
  mkdir -p "$prefix/lib/node_modules/@task-handoff/node-agent"
  printf '{"version":"${targetVersion}"}\\n' > "$prefix/lib/node_modules/@task-handoff/node-agent/package.json"
fi
exit 0
`, { mode: 0o755 });
  fs.writeFileSync(path.join(directory, "systemctl"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });

  const result = spawnSync(process.execPath, [
    packagedWorker,
    "--job-file", jobFile,
    "--target-version", targetVersion,
    "--npm-command", npm,
  ], {
    encoding: "utf8",
    env: {
      ...process.env,
      PATH: `${directory}:${process.env.PATH}`,
      TASK_HANDOFF_SERVER_UPDATE_LOCK_PATH: path.join(directory, "update.lock"),
    },
  });

  assert.equal(result.status, 0, result.stderr);
  assert.equal(JSON.parse(fs.readFileSync(path.join(activePrefix, "lib/node_modules/@task-handoff/node-agent/package.json"), "utf8")).version, targetVersion);
  assert.equal(fs.existsSync(path.join(ambientPrefix, "lib/node_modules/@task-handoff/node-agent/package.json")), false);
  const npmCalls = fs.readFileSync(npmLog, "utf8");
  assert.doesNotMatch(npmCalls, /^prefix --global$/m);
  assert.ok(npmCalls.includes(`root --global --prefix ${activePrefix}`));
  assert.ok(npmCalls.includes(`install --global --prefix ${activePrefix} @task-handoff/node-agent@${targetVersion}`));
});

test("detached node update worker updates both co-installed distributions even when the standalone package already has the target version", () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "server-node-update-worker-"));
  const jobFile = path.join(directory, "job.json");
  const targetVersion = require(path.join(root, "package.json")).version;
  const timestamp = new Date().toISOString();
  fs.writeFileSync(jobFile, `${JSON.stringify({
    id: "update_server",
    nodeId: "node_1",
    source: "npm",
    channel: "stable",
    toVersion: targetVersion,
    artifactRef: `npm:@task-handoff/server@${targetVersion}#sha512-d29ya2VyLXRlc3Q=`,
    runtimeArtifacts: [],
    impact: {
      runningInstanceCount: 0,
      stoppedInstanceCount: 0,
      activeInstanceCount: 0,
      restartInstanceCount: 0,
      runningInstanceIds: [],
      stoppedInstanceIds: [],
      activeInstanceIds: [],
    },
    status: "queued",
    rollout: {
      phase: "queued",
      desiredVersion: targetVersion,
      expectedInstanceIds: [],
      expectedInstanceCount: 0,
      matchedInstanceCount: 0,
      pendingInstanceCount: 0,
      failedInstanceCount: 0,
      deferredInstanceCount: 0,
    },
    createdAt: timestamp,
    updatedAt: timestamp,
  }, null, 2)}\n`);
  const npm = path.join(directory, "npm");
  const npmLog = path.join(directory, "npm.log");
  const healthFile = path.join(directory, "control-plane-health.json");
  fs.writeFileSync(healthFile, JSON.stringify({
    data: {
      ok: true,
      build: { packageVersion: "0.0.0" },
    },
  }));
  fs.mkdirSync(path.join(directory, "lib/node_modules/@task-handoff/node-agent"), { recursive: true });
  fs.writeFileSync(path.join(directory, "lib/node_modules/@task-handoff/node-agent/package.json"), `{"version":"${targetVersion}"}\n`);
  fs.writeFileSync(npm, `#!/bin/sh\nprintf '%s\\n' "$*" >> "${npmLog}"\nif [ "$1" = "view" ]; then\n  echo '"sha512-d29ya2VyLXRlc3Q="'\nelif [ "$1" = "prefix" ]; then\n  echo "${directory}"\nelif [ "$1" = "root" ]; then\n  echo "${directory}/lib/node_modules"\nelif [ "$1" = "install" ]; then\n  case "$*" in\n    *'@task-handoff/server@'*)\n      mkdir -p "${directory}/lib/node_modules/@task-handoff/server/node_modules/@task-handoff/control-plane"\n      mkdir -p "${directory}/lib/node_modules/@task-handoff/server/node_modules/@task-handoff/node-agent"\n      mkdir -p "${directory}/lib/node_modules/@task-handoff/server/node_modules/@task-handoff/controlled-instance"\n      printf '{"version":"${targetVersion}"}\\n' > "${directory}/lib/node_modules/@task-handoff/server/package.json"\n      printf '{"version":"${targetVersion}"}\\n' > "${directory}/lib/node_modules/@task-handoff/server/node_modules/@task-handoff/control-plane/package.json"\n      printf '{"version":"${targetVersion}"}\\n' > "${directory}/lib/node_modules/@task-handoff/server/node_modules/@task-handoff/node-agent/package.json"\n      printf '{"version":"${targetVersion}"}\\n' > "${directory}/lib/node_modules/@task-handoff/server/node_modules/@task-handoff/controlled-instance/package.json"\n      ;;\n    *'@task-handoff/node-agent@'*)\n      mkdir -p "${directory}/lib/node_modules/@task-handoff/node-agent"\n      printf '{"version":"${targetVersion}"}\\n' > "${directory}/lib/node_modules/@task-handoff/node-agent/package.json"\n      ;;\n  esac\nfi\nexit 0\n`, { mode: 0o755 });
  const taskHandoffLog = path.join(directory, "task-handoff.log");
  fs.mkdirSync(path.join(directory, "bin"), { recursive: true });
  fs.writeFileSync(path.join(directory, "bin", "task-handoff"), `#!/bin/sh\nprintf '%s\\n' "$*" >> "${taskHandoffLog}"\nif [ "\${FAIL_MATERIALIZE:-}" = "1" ]; then\n  printf 'changed\\n' > "$CONFIG_FILE"\n  exit 1\nfi\nexit 0\n`, { mode: 0o755 });
  const systemctl = path.join(directory, "systemctl");
  const systemctlLog = path.join(directory, "systemctl.log");
  fs.writeFileSync(systemctl, `#!/bin/sh\nprintf '%s\\n' "$*" >> "${systemctlLog}"\nif [ "$*" = "restart task-handoff-control-plane.service" ]; then\n  printf '{"data":{"ok":true,"role":"control-plane","protocolVersion":"2026-07-01","build":{"component":"control-plane","packageVersion":"${targetVersion}"},"serverTime":"2026-08-12T00:00:00.000Z"}}\\n' > "${healthFile}"\nfi\nexit 0\n`, { mode: 0o755 });

  const result = spawnSync(process.execPath, [
    path.join(root, "scripts", "node-update-worker.cts"),
    "--job-file", jobFile,
    "--target-version", targetVersion,
    "--npm-command", npm,
    "--control-plane-health-url", "http://127.0.0.1:8081/api/health",
  ], {
    encoding: "utf8",
    env: {
      ...process.env,
      PATH: `${directory}:${process.env.PATH}`,
      TASK_HANDOFF_UPDATE_WORKER_TEST_HEALTH_FILE: healthFile,
      TASK_HANDOFF_SERVER_UPDATE_LOCK_PATH: path.join(directory, "update.lock"),
    },
  });

  assert.equal(result.status, 0, result.stderr);
  assert.equal(JSON.parse(fs.readFileSync(jobFile, "utf8")).status, "restarting-node");
  const npmCalls = fs.readFileSync(npmLog, "utf8");
  assert.match(npmCalls, new RegExp(`install --global --prefix .* @task-handoff/server@${targetVersion.replaceAll(".", "\\.")}`));
  assert.match(npmCalls, new RegExp(`install --global --prefix .* @task-handoff/node-agent@${targetVersion.replaceAll(".", "\\.")}`));
  assert.ok(
    npmCalls.indexOf(`view @task-handoff/node-agent@${targetVersion} dist.integrity --json`)
      < npmCalls.indexOf(`install --global --prefix ${directory} @task-handoff/server@${targetVersion}`),
    "all installed package artifacts must be verified before either distribution is changed",
  );
  assert.deepEqual(fs.readFileSync(systemctlLog, "utf8").trim().split("\n"), [
    "restart task-handoff-control-plane.service",
    "restart task-handoff-node-agent.service",
  ]);
  assert.equal(fs.readFileSync(taskHandoffLog, "utf8").trim(), "install --preserve-current --materialize-only");

  const configurationRoot = path.join(directory, "configuration-root");
  const controlPlaneEnv = path.join(configurationRoot, "etc/task-handoff/control-plane.env");
  fs.mkdirSync(path.dirname(controlPlaneEnv), { recursive: true });
  fs.writeFileSync(controlPlaneEnv, "preserved\n");
  const retry = JSON.parse(fs.readFileSync(jobFile, "utf8"));
  fs.writeFileSync(jobFile, `${JSON.stringify({
    ...retry,
    id: "update_server_rollback",
    status: "queued",
    rollout: { ...retry.rollout, phase: "queued" },
    completedAt: undefined,
  }, null, 2)}\n`);
  const rollbackResult = spawnSync(process.execPath, [
    path.join(root, "scripts", "node-update-worker.cts"),
    "--job-file", jobFile,
    "--target-version", targetVersion,
    "--npm-command", npm,
    "--control-plane-health-url", "http://127.0.0.1:8081/api/health",
  ], {
    encoding: "utf8",
    env: {
      ...process.env,
      PATH: `${directory}:${process.env.PATH}`,
      CONFIG_FILE: controlPlaneEnv,
      FAIL_MATERIALIZE: "1",
      TASK_HANDOFF_UPDATE_WORKER_TEST_CONFIGURATION_ROOT: configurationRoot,
      TASK_HANDOFF_UPDATE_WORKER_TEST_HEALTH_FILE: healthFile,
      TASK_HANDOFF_SERVER_UPDATE_LOCK_PATH: path.join(directory, "update.lock"),
    },
  });
  assert.equal(rollbackResult.status, 1);
  assert.equal(fs.existsSync(path.join(directory, "update.lock")), false);
  assert.equal(fs.readFileSync(controlPlaneEnv, "utf8"), "preserved\n");
  assert.equal(JSON.parse(fs.readFileSync(jobFile, "utf8")).status, "failed");
  assert.match(fs.readFileSync(systemctlLog, "utf8"), /daemon-reload/);
});

test("detached node update worker CAS preserves a terminal write between observation and commit", () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "node-update-worker-cas-"));
  const jobFile = path.join(directory, "job.json");
  const targetVersion = require(path.join(root, "package.json")).version;
  const timestamp = new Date().toISOString();
  fs.writeFileSync(jobFile, `${JSON.stringify({
    id: "update_cas",
    nodeId: "node_1",
    source: "npm",
    channel: "stable",
    toVersion: targetVersion,
    artifactRef: `npm:@task-handoff/node-agent@${targetVersion}#sha512-d29ya2VyLXRlc3Q=`,
    runtimeArtifacts: [],
    impact: {
      runningInstanceCount: 0,
      stoppedInstanceCount: 0,
      activeInstanceCount: 0,
      restartInstanceCount: 0,
      runningInstanceIds: [],
      stoppedInstanceIds: [],
      activeInstanceIds: [],
    },
    status: "queued",
    rollout: {
      phase: "queued",
      desiredVersion: targetVersion,
      expectedInstanceIds: [],
      expectedInstanceCount: 0,
      matchedInstanceCount: 0,
      pendingInstanceCount: 0,
      failedInstanceCount: 0,
      deferredInstanceCount: 0,
    },
    createdAt: timestamp,
    updatedAt: timestamp,
  }, null, 2)}\n`);
  const npm = path.join(directory, "npm");
  fs.writeFileSync(npm, `#!/bin/sh\nif [ "$1" = "view" ]; then\n  echo '"sha512-d29ya2VyLXRlc3Q="'\nelif [ "$1" = "prefix" ]; then\n  echo "${directory}"\nelif [ "$1" = "root" ]; then\n  echo "${directory}/lib/node_modules"\nelif [ "$1" = "install" ]; then\n  mkdir -p "${directory}/lib/node_modules/@task-handoff/node-agent"\n  printf '{"version":"${targetVersion}"}\\n' > "${directory}/lib/node_modules/@task-handoff/node-agent/package.json"\nfi\nexit 0\n`, { mode: 0o755 });
  const systemctlMarker = path.join(directory, "systemctl-called");
  const systemctl = path.join(directory, "systemctl");
  fs.writeFileSync(systemctl, `#!/bin/sh\ntouch "${systemctlMarker}"\nexit 0\n`, { mode: 0o755 });
  const hook = path.join(directory, "cas-hook.cjs");
  fs.writeFileSync(hook, `const fs=require("node:fs");module.exports=({jobFile,observed})=>{if(observed.status!=="updating-node")return;const current=JSON.parse(fs.readFileSync(jobFile,"utf8"));current.status="succeeded";current.rollout={...current.rollout,phase:"succeeded",nodeVersion:current.toVersion};current.completedAt=new Date().toISOString();fs.writeFileSync(jobFile,JSON.stringify(current));};\n`);

  const result = spawnSync(process.execPath, [
    path.join(root, "scripts", "node-update-worker.cts"),
    "--job-file", jobFile,
    "--target-version", targetVersion,
    "--npm-command", npm,
  ], {
    encoding: "utf8",
    env: {
      ...process.env,
      PATH: `${directory}:${process.env.PATH}`,
      TASK_HANDOFF_UPDATE_WORKER_TEST_CAS_HOOK: hook,
      TASK_HANDOFF_SERVER_UPDATE_LOCK_PATH: path.join(directory, "update.lock"),
    },
  });

  assert.equal(result.status, 0, result.stderr);
  assert.equal(fs.existsSync(path.join(directory, "update.lock")), false);
  assert.equal(JSON.parse(fs.readFileSync(jobFile, "utf8")).status, "succeeded");
  assert.equal(fs.existsSync(systemctlMarker), false, "a superseded worker must stop before restarting the service");
});

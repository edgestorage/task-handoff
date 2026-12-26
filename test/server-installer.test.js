const assert = require("node:assert/strict");
const { spawn, spawnSync } = require("node:child_process");
const { once } = require("node:events");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const test = require("node:test");
const { currentServerInstallArgs } = require("../packages/core/src/core/server-update-installation.ts");

const root = path.resolve(__dirname, "..");
const nodeAgentInstallerPath = path.join(root, "scripts", "install-node-agent.sh");

test("server update installation arguments preserve the authoritative service configuration", () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "task-handoff-install-args-"));
  const controlPlaneEnvFile = path.join(directory, "control-plane.env");
  const nodeAgentEnvFile = path.join(directory, "node-agent.env");
  const nodeAgentUnitFile = path.join(directory, "node-agent.service");
  fs.writeFileSync(controlPlaneEnvFile, [
    "TASK_HANDOFF_CONTROL_PLANE_DATA_DIR=/srv/control-plane",
    "TASK_HANDOFF_CONTROL_PLANE_HOST=10.0.0.4",
    "TASK_HANDOFF_CONTROL_PLANE_PORT=9443",
    "TASK_HANDOFF_CONTROL_PLANE_AUTH_MODE=disabled",
    "TASK_HANDOFF_CONTROL_PLANE_STATIC_DIR=/srv/task-handoff/ui",
  ].join("\n"));
  fs.writeFileSync(nodeAgentEnvFile, [
    "TASK_HANDOFF_NODE_AGENT_DATA_DIR=/srv/node-agent",
    "TASK_HANDOFF_NODE_AGENT_HOST=10.0.0.5",
    "TASK_HANDOFF_NODE_AGENT_PORT=9555",
    "TASK_HANDOFF_NODE_AGENT_IPC_PATH=/srv/run/node-agent.sock",
    "TASK_HANDOFF_JS_RUNTIME=bun",
    "NPM_CONFIG_REGISTRY=https://registry.npmmirror.com",
  ].join("\n"));
  fs.writeFileSync(nodeAgentUnitFile, "[Service]\nUser=task-handoff\n");

  assert.deepEqual(currentServerInstallArgs({ controlPlaneEnvFile, nodeAgentEnvFile, nodeAgentUnitFile }), [
    "--service-user", "task-handoff",
    "--control-plane-data-dir", "/srv/control-plane",
    "--node-agent-data-dir", "/srv/node-agent",
    "--control-plane-host", "10.0.0.4",
    "--control-plane-port", "9443",
    "--node-agent-host", "10.0.0.5",
    "--node-agent-port", "9555",
    "--node-agent-ipc-path", "/srv/run/node-agent.sock",
    "--auth-mode", "disabled",
    "--js-runtime", "bun",
    "--npm-registry", "https://registry.npmmirror.com",
    "--static-dir", "/srv/task-handoff/ui",
  ]);

  fs.writeFileSync(nodeAgentEnvFile, fs.readFileSync(nodeAgentEnvFile, "utf8").replace(
    "TASK_HANDOFF_JS_RUNTIME=bun",
    "TASK_HANDOFF_JS_RUNTIME=auto",
  ));
  assert.equal(currentServerInstallArgs({ controlPlaneEnvFile, nodeAgentEnvFile, nodeAgentUnitFile }).includes("--js-runtime"), false);
  fs.rmSync(directory, { recursive: true, force: true });
});

test("runtime detection is not persisted as default installer configuration", () => {
  for (const filename of ["install-node-agent.sh", "install-server-services.sh", "install-server.sh"]) {
    const source = fs.readFileSync(path.join(root, "scripts", filename), "utf8");
    assert.match(source, /JS_RUNTIME="\$\{TASK_HANDOFF_JS_RUNTIME:-\}"/, filename);
    assert.doesNotMatch(source, /JS_RUNTIME="\$\{TASK_HANDOFF_JS_RUNTIME:-auto\}"/, filename);
  }
  for (const filename of ["install-node-agent.sh", "install-server-services.sh"]) {
    const source = fs.readFileSync(path.join(root, "scripts", filename), "utf8");
    assert.match(source, /\$\{JS_RUNTIME:\+TASK_HANDOFF_JS_RUNTIME=\$JS_RUNTIME\}/, filename);
    assert.doesNotMatch(source, /^TASK_HANDOFF_JS_RUNTIME=\$JS_RUNTIME$/m, filename);
  }
  assert.match(fs.readFileSync(path.join(root, "scripts", "install-server.sh"), "utf8"), /if \[ -n "\$JS_RUNTIME" \]; then set -- "\$@" --js-runtime "\$JS_RUNTIME"; fi/);
});

function typescriptSources(directory) {
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const filename = path.join(directory, entry.name);
    if (entry.isDirectory()) return typescriptSources(filename);
    return entry.isFile() && entry.name.endsWith(".ts")
      ? [{ filename, source: fs.readFileSync(filename, "utf8") }]
      : [];
  });
}

test("server bootstrap owns Debian, Ubuntu, RHEL, and CentOS install paths without target-host native builds", () => {
  const bootstrap = fs.readFileSync(path.join(root, "scripts", "install-server.sh"), "utf8");

  assert.match(bootstrap, /MIN_NODE_VERSION="24\.15\.0"/);
  assert.match(bootstrap, /CHANNEL="stable"/);
  assert.match(bootstrap, /\[ "\$CHANNEL" = "stable" \]/);
  assert.match(bootstrap, /PACKAGE_TARGET="latest"/);
  assert.match(bootstrap, /INSTALL_SOURCE="\$\{TASK_HANDOFF_INSTALL_SOURCE:-auto\}"/);
  assert.match(bootstrap, /https:\/\/nodejs\.org\/dist/);
  assert.match(bootstrap, /https:\/\/mirrors\.cloud\.tencent\.com\/nodejs-release/);
  assert.match(bootstrap, /--connect-timeout 10 --max-time 600 --retry 2/);
  assert.match(bootstrap, /Node\.js archive checksum verification failed/);
  assert.doesNotMatch(bootstrap, /g\+\+|gcc-c\+\+|make python3/);
  assert.match(bootstrap, /apt_get install -y docker\.io/);
  assert.match(bootstrap, /mirrors\.tuna\.tsinghua\.edu\.cn\/debian/);
  assert.match(bootstrap, /dnf install -y ca-certificates curl tar xz/);
  assert.match(bootstrap, /download\.docker\.com\/linux\/\$docker_repo_os\/docker-ce\.repo/);
  assert.match(bootstrap, /dnf install -y docker-ce docker-ce-cli containerd\.io/);
  assert.doesNotMatch(bootstrap, /dpkg --compare-versions/);
  assert.match(bootstrap, /npm install -g/);
  assert.match(bootstrap, /@task-handoff\/server@\$PACKAGE_TARGET/);
  assert.match(bootstrap, /task-handoff-server-\$VERSION\.tgz/);
  assert.match(bootstrap, /command -v task-handoff\)" install/);
  assert.match(bootstrap, /--artifacts-dir/);
});

test("remote node-agent bootstrap installs Node.js portably without a native build environment", () => {
  const installer = fs.readFileSync(nodeAgentInstallerPath, "utf8");

  assert.match(installer, /MIN_NODE_VERSION="24\.15\.0"/);
  assert.match(installer, /ensure_node_environment/);
  assert.match(installer, /if node_is_compatible && command -v npm/);
  assert.match(installer, /apt_get install -y ca-certificates curl xz-utils/);
  assert.match(installer, /dnf install -y ca-certificates curl tar xz/);
  assert.match(installer, /https:\/\/nodejs\.org\/dist/);
  assert.match(installer, /https:\/\/mirrors\.cloud\.tencent\.com\/nodejs-release/);
  assert.match(installer, /--connect-timeout 10 --max-time 600 --retry 2/);
  assert.match(installer, /Node\.js archive checksum verification failed/);
  assert.doesNotMatch(installer, /g\+\+|gcc-c\+\+|make python3/);
  assert.doesNotMatch(installer, /dpkg --compare-versions/);
  assert.match(installer, /node_version_is_compatible\(\) \{\n\s+version_is_at_least "\$1" "\$MIN_NODE_VERSION"\n\}/);
});

test("the repository installer is the same script served by the Control Plane", async () => {
  const { nodeAgentInstallScript } = await import("../packages/control-plane/src/control-plane/nodes/install-script.ts");
  assert.equal(nodeAgentInstallScript(), fs.readFileSync(nodeAgentInstallerPath, "utf8"));
  assert.notEqual(fs.statSync(nodeAgentInstallerPath).mode & 0o111, 0);

  const workflow = fs.readFileSync(path.join(root, ".github", "workflows", "runtime-release.yml"), "utf8");
  assert.doesNotMatch(workflow, /release\/npm\/artifacts\/install-node-agent\.sh/);
});

for (const filename of ["install-node-agent.sh", "install-server.sh"]) {
  const source = fs.readFileSync(path.join(root, "scripts", filename), "utf8");
  const functions = source.match(/^[a-z_]+\(\) \{\n[\s\S]*?^\}/gm).join("\n");

  test(`${filename} selects Tencent for China and preserves explicit source overrides`, () => {
    for (const [profile, nodeOverride, npmOverride, expectedNode, expectedNpm] of [
      ["china", "", "", "https://mirrors.cloud.tencent.com/nodejs-release", "https://registry.npmmirror.com"],
      ["official", "", "", "https://nodejs.org/dist", ""],
      ["china", "https://custom.example/node", "https://custom.example/npm", "https://custom.example/node", "https://custom.example/npm"],
    ]) {
      const result = spawnSync("/bin/sh", ["-s", "--", profile, nodeOverride, npmOverride], {
        input: `set -eu\n${functions}\nINSTALL_SOURCE="$1"\nNODE_DIST_URL_OVERRIDE="$2"\nNPM_REGISTRY_OVERRIDE="$3"\nselect_install_source\nprintf '%s\\n' "$NODE_DIST_URL" "$NPM_REGISTRY"\n`,
        encoding: "utf8",
      });
      assert.equal(result.status, 0, result.stderr);
      assert.deepEqual(result.stdout.trimEnd().split("\n").slice(1), expectedNpm ? [expectedNode, expectedNpm] : [expectedNode]);
    }
  });

  test(`${filename} rejects stale manifests before downloading or replacing Node.js`, () => {
    const start = source.indexOf('  node_tmp="$(mktemp -d)"');
    const end = source.indexOf("  trap - EXIT HUP INT TERM", start);
    assert.ok(start >= 0 && end > start);
    const download = source.slice(start, end);
    for (const arch of ["x64", "arm64"]) {
      for (const version of ["24.9.0", "24.14.9", "24.15.0", "24.22.2", "25.0.0", "26.3.0"]) {
        // Run the actual download block with an in-memory manifest. Stop at the archive
        // request so this regression test cannot install anything on the host.
        const result = spawnSync("/bin/sh", ["-s", "--", version, arch], {
          input: `set -eu
${functions}
MIN_NODE_VERSION="24.15.0"
NODE_DIST_URL="https://mirror.example/node"
fixture_version="$1"
node_arch="$2"
curl() {
  case "$*" in
    *SHASUMS256.txt*)
      for output; do :; done
      printf 'checksum  node-v%s-linux-%s.tar.xz\\n' "$fixture_version" "$node_arch" > "$output"
      ;;
    *) echo archive-requested; exit 77 ;;
  esac
}
tar() { echo unexpected-install >&2; exit 78; }
${download}
`,
          encoding: "utf8",
        });
        const [major, minor] = version.split(".").map(Number);
        const supported = major > 24 || (major === 24 && minor >= 15);
        assert.equal(result.status, supported ? 77 : 1, `${filename} ${arch} ${version}: ${result.stderr}`);
        if (supported) {
          assert.match(result.stdout, /archive-requested/);
        } else {
          assert.match(result.stderr, /Choose another mirror with --node-dist-url/);
          assert.ok(result.stderr.includes(`provides Node.js ${version}`));
          assert.doesNotMatch(result.stdout, /archive-requested/);
        }
        assert.doesNotMatch(result.stderr, /unexpected-install/);
      }
    }
  });

  test(`${filename} repairs npm's stale minipass dependency before installing packages`, () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "task-handoff-npm-repair-"));
    const bin = path.join(directory, "bin");
    const npmRoot = path.join(directory, "lib", "node_modules");
    const staleMinipass = path.join(npmRoot, "npm", "node_modules", "minipass-flush", "node_modules");
    fs.mkdirSync(path.join(staleMinipass, "minipass"), { recursive: true });
    fs.mkdirSync(bin);
    fs.writeFileSync(path.join(bin, "npm"), `#!/bin/sh
if [ "$1" = "root" ] && [ "$2" = "-g" ]; then
  printf '%s\\n' '${npmRoot}'
  exit 0
fi
if [ "$1" = "ls" ]; then
  if [ -d '${staleMinipass}' ]; then
    echo 'npm error Class extends value undefined is not a constructor or null' >&2
    exit 1
  fi
  exit 0
fi
exit 2
`, { mode: 0o755 });

    const result = spawnSync("/bin/sh", ["-s"], {
      input: `set -eu\n${functions}\nensure_npm_runtime\nprintf 'npm-ready\\n'\n`,
      encoding: "utf8",
      env: { ...process.env, PATH: `${bin}:/usr/bin:/bin` },
    });
    try {
      assert.equal(result.status, 0, result.stderr);
      assert.match(result.stdout, /npm-ready/);
      assert.match(result.stderr, /Repairing npm's stale minipass dependency/);
      assert.equal(fs.existsSync(staleMinipass), false);
    } finally {
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });

  test(`${filename} rebuilds npm when targeted repair cannot restore it`, () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "task-handoff-npm-rebuild-"));
    const bin = path.join(directory, "bin");
    const npmRoot = path.join(directory, "lib", "node_modules");
    const brokenNpm = path.join(npmRoot, "npm");
    fs.mkdirSync(brokenNpm, { recursive: true });
    fs.writeFileSync(path.join(brokenNpm, "package.json"), '{"name":"npm","broken":true}\n');
    fs.mkdirSync(bin);

    fs.writeFileSync(path.join(bin, "node"), `#!/bin/sh
if [ "$1" = "-p" ]; then
  printf '%s\\n' 24.22.2
  exit 0
fi
exit 2
`, { mode: 0o755 });
    fs.writeFileSync(path.join(bin, "npm"), `#!/bin/sh
if [ "$1" = "root" ] && [ "$2" = "-g" ]; then
  printf '%s\\n' '${npmRoot}'
  exit 0
fi
if [ "$1" = "--version" ]; then
  printf '%s\\n' 11.19.1
  exit 0
fi
if [ "$1" = "ls" ]; then
  if grep -q '"clean":true' '${brokenNpm}/package.json' 2>/dev/null; then
    exit 0
  fi
  echo 'npm error Class extends value undefined is not a constructor or null' >&2
  exit 1
fi
exit 2
`, { mode: 0o755 });
    fs.writeFileSync(path.join(bin, "curl"), `#!/bin/sh
for output do :; done
case "$*" in
  *SHASUMS256.txt*)
    printf '%s\\n' 'checksum  node-v24.22.2-linux-x64.tar.gz' > "$output"
    ;;
  *)
    printf '%s\\n' archive > "$output"
    ;;
esac
`, { mode: 0o755 });
    fs.writeFileSync(path.join(bin, "sha256sum"), `#!/bin/sh
printf 'checksum  %s\\n' "$1"
`, { mode: 0o755 });
    fs.writeFileSync(path.join(bin, "tar"), `#!/bin/sh
target=""
previous=""
for argument in "$@"; do
  if [ "$previous" = "-C" ]; then target="$argument"; fi
  previous="$argument"
done
[ -n "$target" ] || exit 3
mkdir -p "$target/npm"
printf '%s\\n' '{"name":"npm","clean":true}' > "$target/npm/package.json"
`, { mode: 0o755 });

    const result = spawnSync("/bin/sh", ["-s"], {
      input: `set -eu\n${functions}\nnode_arch=x64\nNODE_DIST_URL=https://mirror.example/node\nensure_npm_runtime\nprintf 'npm-rebuilt\\n'\n`,
      encoding: "utf8",
      env: { ...process.env, PATH: `${bin}:/usr/bin:/bin` },
    });
    try {
      assert.equal(result.status, 0, result.stderr);
      assert.match(result.stdout, /npm-rebuilt/);
      assert.match(result.stderr, /Rebuilding npm from Node\.js 24\.22\.2/);
      assert.match(fs.readFileSync(path.join(brokenNpm, "package.json"), "utf8"), /"clean":true/);
      assert.ok(fs.readdirSync(npmRoot).some((entry) => entry.startsWith("npm.broken-")));
    } finally {
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });

  test(`${filename} rejects missing or malformed runtime versions`, () => {
    const result = spawnSync("/bin/sh", ["-s"], {
      input: `set -eu
${functions}
if version_is_at_least "" "1.4.4"; then exit 40; fi
if version_is_at_least "bun-1.4.4" "1.4.4"; then exit 41; fi
version_is_at_least "1.4.4" "1.4.4"
version_is_at_least "2.28" "2.28"
version_is_at_least "26.3.0" "24.15.0"
`,
      encoding: "utf8",
    });
    assert.equal(result.status, 0, result.stderr);
  });
}

test("service installer rejects missing or malformed runtime versions", () => {
  const source = fs.readFileSync(path.join(root, "scripts/install-server-services.sh"), "utf8");
  const functions = source.match(/^[a-z_]+\(\) \{\n[\s\S]*?^\}/gm).join("\n");
  const result = spawnSync("/bin/sh", ["-s"], {
    input: `set -eu
${functions}
if version_is_at_least "" "1.4.4"; then exit 40; fi
if version_is_at_least "bun-1.4.4" "1.4.4"; then exit 41; fi
version_is_at_least "1.4.4" "1.4.4"
version_is_at_least "2.28" "2.28"
version_is_at_least "26.3.0" "24.15.0"
`,
    encoding: "utf8",
  });
  assert.equal(result.status, 0, result.stderr);
});

test("remote node-agent bootstrap accepts a compatible preinstalled Node without a distro package manager", async () => {
  const { nodeAgentInstallScript } = await import("../packages/control-plane/src/control-plane/nodes/install-script.ts");
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "task-handoff-node-installer-"));
  const bin = path.join(directory, "bin");
  fs.mkdirSync(bin);
  fs.symlinkSync(process.execPath, path.join(bin, "node"));
  const npmPath = spawnSync("/usr/bin/which", ["npm"], { encoding: "utf8" }).stdout.trim();
  assert.ok(npmPath);
  fs.symlinkSync(npmPath, path.join(bin, "npm"));
  const commands = {
    id: "#!/bin/sh\necho 0\n",
    systemctl: "#!/bin/sh\nexit 0\n",
    uname: "#!/bin/sh\n[ \"$1\" = \"-s\" ] && echo Linux || echo x86_64\n",
    getconf: "#!/bin/sh\necho 'glibc 2.28'\n",
  };
  for (const [command, contents] of Object.entries(commands)) {
    fs.writeFileSync(path.join(bin, command), contents, { mode: 0o755 });
  }
  const installer = nodeAgentInstallScript().replace("\nensure_node_environment\n", "\nensure_node_environment\nexit 0\n");
  const result = spawnSync("/bin/sh", [
    "-s", "--",
    "--control-plane", "https://control.example.com",
    "--install-source", "china",
  ], {
    input: installer,
    encoding: "utf8",
    env: { ...process.env, PATH: `${bin}:/usr/bin:/bin` },
  });
  try {
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /Using china install sources \(Node\.js: https:\/\/mirrors\.cloud\.tencent\.com\/nodejs-release, npm: https:\/\/registry\.npmmirror\.com\)/);
    assert.match(result.stdout, /Using existing Node\.js/);
    assert.doesNotMatch(result.stdout, /package metadata|prerequisites with dnf/);

    fs.writeFileSync(path.join(bin, "curl"), "#!/bin/sh\nexit 28\n", { mode: 0o755 });
    const fallback = spawnSync("/bin/sh", ["-s", "--", "--control-plane", "https://control.example.com"], {
      input: installer,
      encoding: "utf8",
      env: { ...process.env, PATH: `${bin}:/usr/bin:/bin`, TZ: "UTC", LANG: "C", LC_ALL: "C" },
    });
    assert.equal(fallback.status, 0, fallback.stderr);
    assert.match(fallback.stdout, /Using china install sources/);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test("remote node-agent bootstrap restarts and verifies the installed service through IPC", () => {
  const installer = fs.readFileSync(nodeAgentInstallerPath, "utf8");
  const enable = installer.indexOf("systemctl enable task-handoff-node-agent.service");
  const restart = installer.indexOf("systemctl restart task-handoff-node-agent.service");
  const readiness = installer.indexOf('curl --unix-socket "$IPC_PATH" -fsS "http://localhost/api/node-agent/health"');
  const pairing = installer.indexOf('"http://localhost/api/node-agent/control-plane-connections"');

  assert.ok(enable >= 0);
  assert.ok(restart > enable);
  assert.ok(readiness > restart);
  assert.ok(pairing > readiness);
  assert.doesNotMatch(installer, /systemctl enable --now task-handoff-node-agent\.service/);
  assert.match(installer, /Compatibility for v0\.0\.24:/);
});

test("global server package pins and resolves all three runtime packages", async () => {
  const { runtimePackages } = await import("../runtime-packages.config.mjs");
  const server = runtimePackages.server;
  const wrapper = fs.readFileSync(path.join(root, "scripts", "install-server-package.cjs"), "utf8");

  assert.deepEqual(server.aggregateDependencies, [
    "@task-handoff/control-plane",
    "@task-handoff/node-agent",
    "@task-handoff/controlled-instance",
  ]);
  assert.match(wrapper, /packageBin\("@task-handoff\/control-plane", "task-handoff-control-plane"\)/);
  assert.match(wrapper, /packageBin\("@task-handoff\/node-agent", "task-handoff-node-agent"\)/);
  assert.match(wrapper, /packageBin\("@task-handoff\/controlled-instance", "task-handoff-controlled-instance"\)/);
});

test("server services default to root for host workspace and runtime ownership", () => {
  const installer = fs.readFileSync(path.join(root, "scripts", "install-server-services.sh"), "utf8");
  const remoteInstaller = fs.readFileSync(nodeAgentInstallerPath, "utf8");

  assert.match(installer, /SERVICE_USER="root"/);
  assert.match(installer, /systemd service user, default root/);
  assert.match(remoteInstaller, /SERVICE_USER="root"/);
});

test("server services use writable data directories as working directories", () => {
  const installer = fs.readFileSync(path.join(root, "scripts", "install-server-services.sh"), "utf8");

  assert.match(installer, /WorkingDirectory=\$NODE_AGENT_DATA_DIR/);
  assert.match(installer, /WorkingDirectory=\$CONTROL_PLANE_DATA_DIR/);
  assert.doesNotMatch(installer, /WorkingDirectory=\$REPO_DIR/);
});

test("password-auth installation initializes random administrator credentials before service exposure", () => {
  const installer = fs.readFileSync(path.join(root, "scripts", "install-server-services.sh"), "utf8");
  const initialize = installer.search(/credentials \\\n\s+--initialize-if-needed/);
  const startControlPlane = installer.indexOf("systemctl enable --now task-handoff-control-plane.service");

  assert.match(installer, /randomBytes\(6\)/);
  assert.match(installer, /randomBytes\(24\)/);
  assert.match(installer, /printf '%s\\n' "\$ADMIN_PASSWORD" \|/);
  assert.doesNotMatch(installer, /TASK_HANDOFF_CONTROL_PLANE_(?:ADMIN_)?PASSWORD=/);
  assert.doesNotMatch(installer, /has_control_plane_admin/);
  assert.match(installer, /if \[ "\$AUTH_MODE" = "password" \]; then/);
  assert.ok(initialize >= 0);
  assert.ok(initialize < startControlPlane);
  assert.match(installer, /Compatibility for v0\.0\.21:/);
  assert.match(installer, /credentials \(shown once\)/);
});

test("credential initialization uses the authoritative Control Plane data directory", () => {
  const installer = fs.readFileSync(path.join(root, "scripts", "install-server-services.sh"), "utf8");
  const controlPlaneCli = fs.readFileSync(path.join(root, "apps", "cli", "src", "runtime", "control-plane.ts"), "utf8");

  assert.match(controlPlaneCli, /Compatibility for v0\.0\.31:/);
  assert.match(controlPlaneCli, /const dataDir = options\.dataDir \?\? program\.opts<\{ dataDir\?: string \}>\(\)\.dataDir/);
  assert.match(installer, /TASK_HANDOFF_CONTROL_PLANE_DATA_DIR="\$CONTROL_PLANE_DATA_DIR"/);
  assert.match(installer, /\$CONTROL_PLANE_COMMAND --data-dir "\$CONTROL_PLANE_DATA_DIR" credentials \\\n\s+--initialize-if-needed/);
  assert.doesNotMatch(installer, /credentials --initialize-if-needed[^\n]*--data-dir/);
});

test("server services use a private IPC socket for local control", () => {
  const installer = fs.readFileSync(path.join(root, "scripts", "install-server-services.sh"), "utf8");
  const readinessCheck = installer.split("ExecStartPre=")[1]?.split("\n", 1)[0] || "";

  assert.match(installer, /TASK_HANDOFF_NODE_AGENT_CONNECTION_MODE=local-ipc/);
  assert.match(installer, /TASK_HANDOFF_NODE_AGENT_CONTROL_ENDPOINT=\$NODE_AGENT_IPC_ENDPOINT/);
  assert.match(installer, /RuntimeDirectory=task-handoff/);
  assert.match(installer, /--connection-mode local-ipc --ipc-path \$NODE_AGENT_IPC_PATH/);
  assert.match(readinessCheck, /\[ -S "\$NODE_AGENT_IPC_PATH" \]/);
  assert.doesNotMatch(readinessCheck, /curl/);
});

test("installer rejects runtime commands inaccessible to the service user", () => {
  const installer = fs.readFileSync(path.join(root, "scripts", "install-server-services.sh"), "utf8");

  assert.match(installer, /runuser -u "\$SERVICE_USER" -- test -x "\$executable"/);
  assert.match(installer, /system-wide prefix such as \/usr\/local/);
});

test("node agent services persist the absolute npm command for managed updates", () => {
  const installer = fs.readFileSync(path.join(root, "scripts", "install-server-services.sh"), "utf8");
  const remoteInstaller = fs.readFileSync(nodeAgentInstallerPath, "utf8");
  const worker = fs.readFileSync(path.join(root, "scripts", "node-update-worker.cts"), "utf8");
  const updater = fs.readFileSync(path.join(root, "apps", "cli", "src", "runtime", "server.ts"), "utf8");

  assert.match(installer, /NPM_COMMAND="\$\(command -v npm\)"/);
  assert.match(installer, /TASK_HANDOFF_NPM_COMMAND=\$NPM_COMMAND/);
  assert.match(installer, /NPM_CONFIG_REGISTRY=\$NPM_REGISTRY/);
  assert.match(installer, /TASK_HANDOFF_CONTROL_PLANE_HEALTH_URL=http:\/\/127\.0\.0\.1:\$CONTROL_PLANE_PORT\/api\/health/);
  assert.match(remoteInstaller, /NPM_COMMAND="\$\(command -v npm\)"/);
  assert.match(remoteInstaller, /TASK_HANDOFF_NPM_COMMAND=\$NPM_COMMAND/);
  assert.match(remoteInstaller, /NPM_CONFIG_REGISTRY=\$NPM_REGISTRY/);
  assert.match(worker, /process\.env\.TASK_HANDOFF_NPM_COMMAND \|\| "npm"/);
  assert.match(updater, /process\.env\.TASK_HANDOFF_NPM_COMMAND \|\| "npm"/);
});

test("node agent updates discover the package that owns their launcher", () => {
  const installer = fs.readFileSync(path.join(root, "scripts", "install-server-services.sh"), "utf8");
  const remoteInstaller = fs.readFileSync(nodeAgentInstallerPath, "utf8");
  const updater = fs.readFileSync(path.join(root, "packages", "node-agent", "src", "updates.ts"), "utf8");

  assert.doesNotMatch(installer, /TASK_HANDOFF_NODE_UPDATE_PACKAGE/);
  assert.doesNotMatch(remoteInstaller, /TASK_HANDOFF_NODE_UPDATE_PACKAGE/);
  assert.match(updater, /installedPackageManifest\(globalRoot, "@task-handoff\/server"\)/);
  assert.match(updater, /relatedCurrentVersions/);
});

test("installed server services use independent runtime commands", () => {
  const installer = fs.readFileSync(path.join(root, "scripts", "install-server-services.sh"), "utf8");

  assert.match(installer, /CONTROL_PLANE_BIN="\$INSTALLER_BIN_DIR\/task-handoff-control-plane"/);
  assert.match(installer, /NODE_AGENT_BIN="\$INSTALLER_BIN_DIR\/task-handoff-node-agent"/);
  assert.match(installer, /CONTROLLED_INSTANCE_BIN="\$INSTALLER_BIN_DIR\/task-handoff-controlled-instance"/);
});

test("server package owns the unified management command and runtimes stay independent", async () => {
  const { runtimePackages } = await import("../runtime-packages.config.mjs");
  const prepare = fs.readFileSync(path.join(root, "scripts", "prepare-runtime-packages.mjs"), "utf8");
  const runtimeCli = fs.readFileSync(path.join(root, "apps", "cli", "src", "runtime", "server.ts"), "utf8");

  assert.equal(runtimePackages.server.binName, "task-handoff");
  assert.equal(runtimePackages["control-plane"].binName, "task-handoff-control-plane");
  assert.deepEqual(runtimePackages["control-plane"].bundledDependencies, ["@fastify/compress"]);
  assert.equal(runtimePackages["control-plane"].dependencies["@fastify/compress"], undefined);
  assert.equal(runtimePackages["control-plane"].dependencies["drizzle-orm"], "1.0.0-rc.4");
  assert.equal(runtimePackages["control-plane"].dependencies.pg, "8.16.3");
  assert.equal(runtimePackages["node-agent"].binName, "task-handoff-node-agent");
  assert.equal(runtimePackages["node-agent"].bundledDependencies, undefined);
  assert.equal(runtimePackages["node-agent"].dependencies["@fastify/compress"], undefined);
  assert.equal(runtimePackages["node-agent"].dependencies["drizzle-orm"], "1.0.0-rc.4");
  assert.equal(runtimePackages["node-agent"].dependencies.pg, undefined);
  assert.equal(runtimePackages["controlled-instance"].binName, "task-handoff-controlled-instance");
  assert.equal(runtimePackages["controlled-instance"].implementation, "node");
  assert.equal(runtimePackages["controlled-instance"].rustPackageDir, "release/rust-controlled-instance");
  // Rust remains available as an explicit alternative build.
  assert.deepEqual(runtimePackages["controlled-instance"].dependencies, { "node-pty": "^1.1.0" });
  for (const name of ["control-plane", "node-agent"]) {
    assert.deepEqual(runtimePackages[name].bundledNativeDependencies, ["node-pty"]);
  }
  assert.deepEqual(runtimePackages["controlled-instance"].bundledNativeDependencies, ["node-pty"]);
  assert.match(prepare, /resolveControlledInstanceImplementation/);
  assert.match(prepare, /Rust controlled-instance package is missing/);
  assert.equal(runtimePackages.server.input, "apps/cli/src/runtime/server.ts");
  assert.deepEqual(runtimePackages["control-plane"].assets, [{ source: "scripts/install-node-agent.sh", target: "dist/install-node-agent.sh", executable: true }]);
  assert.doesNotMatch(prepare, /task-handoff-server-install/);
  assert.doesNotMatch(prepare, /name === "control-plane"/);
  assert.match(prepare, /task-handoff-install-server-services/);
  assert.match(runtimeCli, /program\.command\("control-plane"[\s\S]*task-handoff-control-plane/);
  assert.match(runtimeCli, /program\.command\("node-agent"[\s\S]*task-handoff-node-agent/);
  assert.match(runtimeCli, /program\.command\("controlled-instance"[\s\S]*task-handoff-controlled-instance/);
  assert.match(runtimeCli, /new Command\(\)/);
});

test("runtime package archives verify every directly executed helper", () => {
  const builder = fs.readFileSync(path.join(root, "scripts", "build-runtime-packages.mjs"), "utf8");
  for (const executable of [
    "bin/task-handoff-install-server",
    "bin/task-handoff-install-server-services",
    "bin/task-handoff-node-update-worker",
    "docker/entrypoint.sh",
    "docker/instance-launcher.mjs",
    "docker/node-agent-unix-proxy.mjs",
    "docker/instance-launcher.sh",
    "docker/js-runtime.sh",
    "docker/private-config.mjs",
    "docker/runtime-installer.mjs",
  ]) {
    assert.ok(builder.includes(executable), `missing archive executable assertion for ${executable}`);
  }
  assert.match(builder, /\(entry\.mode & 0o555\) !== 0o555/);
  assert.match(builder, /\(entry\.mode & 0o100\) === 0/);
  assert.match(builder, /verifyArchiveExecutables/);
});

test("runtime package builds transform and execute CommonJS TypeScript workers", () => {
  const rollup = fs.readFileSync(path.join(root, "rollup.config.mjs"), "utf8");
  const checker = fs.readFileSync(path.join(root, "scripts", "check-runtime-packages.mjs"), "utf8");

  assert.match(rollup, /extensions: \["\.cjs", "\.cts", "\.js", "\.ts"\]/);
  assert.match(rollup, /id\.startsWith\("node:"\)/);
  assert.match(checker, /runtime output references repository source/);
  assert.match(checker, /update worker smoke test failed/);
  assert.match(checker, /workerPath, "--help"/);
  assert.match(checker, /assertNoControlPlaneDatabasePayload/);
  assert.match(checker, /checkEmbeddedControlledInstance/);
});

test("standalone node-agent CLI can create pairing invites over local IPC", () => {
  const runtimeCli = fs.readFileSync(path.join(root, "apps", "cli", "src", "runtime", "node-agent.ts"), "utf8");
  const remoteInstaller = fs.readFileSync(nodeAgentInstallerPath, "utf8");

  assert.match(runtimeCli, /\.command\("invite"\)/);
  assert.match(runtimeCli, /fetchNodeAgentIpc/);
  assert.match(runtimeCli, /options\.endpoint\s*\? undefined\s*:\s*resolveNodeAgentIpcPath\(explicitIpcPath, dataDir\)/);
  assert.match(runtimeCli, /Join token:/);
  assert.match(runtimeCli, /\.option\("--json"/);
  assert.match(remoteInstaller, /TASK_HANDOFF_NODE_AGENT_CONNECTION_MODE=local-ipc/);
  assert.match(remoteInstaller, /TASK_HANDOFF_NODE_AGENT_IPC_PATH=\$IPC_PATH/);
  assert.match(remoteInstaller, /invite --ipc-path \$IPC_PATH/);
});

test("standalone node-agent CLI can connect an existing service to a control plane over local IPC", () => {
  const runtimeCli = fs.readFileSync(path.join(root, "apps", "cli", "src", "runtime", "node-agent.ts"), "utf8");
  assert.match(runtimeCli, /\.command\("connect"\)/);
  assert.match(runtimeCli, /\.requiredOption\("--control-plane <url>"/);
  assert.match(runtimeCli, /new Option\("--join-token <token>"/);
  assert.match(runtimeCli, /\.option\("--join-token-stdin"/);
  assert.match(runtimeCli, /readOneTimeToken\(options\.joinToken, options\.joinTokenStdin, "--join-token"\)/);
  assert.match(runtimeCli, /fetchNodeAgentIpc\(options\.ipcPath!, "\/control-plane-connections"/);
  assert.match(runtimeCli, /activate: true/);
});

test("standalone node-agent CLI can uninstall while preserving data by default", () => {
  const runtimeCli = fs.readFileSync(path.join(root, "apps", "cli", "src", "runtime", "node-agent.ts"), "utf8");
  const uninstaller = fs.readFileSync(path.join(root, "packages", "node-agent", "src", "uninstall.ts"), "utf8");
  assert.match(runtimeCli, /\.command\("uninstall"\)/);
  assert.match(runtimeCli, /\.option\("--delete-data"/);
  assert.match(runtimeCli, /\.option\("--keep-data"/);
  assert.match(uninstaller, /\["disable", "--now", NODE_AGENT_SERVICE\]/);
  assert.match(uninstaller, /await dependencies\.confirmDeleteData\(dataDir\)/);
  assert.match(uninstaller, /Docker volumes are preserved\. \[y\/N\]/);
});

test("node-agent installer binds the machine to a cloud account after install", async () => {
  const { nodeAgentInstallScript } = await import("../packages/control-plane/src/control-plane/nodes/install-script.ts");
  const installer = nodeAgentInstallScript();

  assert.match(installer, /--cloud-relay-origin <url>/);
  assert.match(installer, /--cloud-relay-bind-token <token>/);
  assert.match(installer, /--cloud-relay-origin\) CLOUD_RELAY_ORIGIN="\$\{2:-\}"/);
  assert.match(installer, /--cloud-relay-bind-token\) CLOUD_RELAY_BIND_TOKEN="\$\{2:-\}"/);
  assert.match(installer, /Either --control-plane or --cloud-relay-bind-token is required\./);
  assert.match(installer, /--cloud-relay-bind-token is required with --cloud-relay-origin\./);
  // The post-install step talks to the local node agent over its IPC socket,
  // never to the cloud with the token on the command line.
  assert.match(installer, /--unix-socket "\$IPC_PATH"/);
  assert.match(installer, /"http:\/\/localhost\/api\/node-agent\/cloud-relay\/bind"/);
  assert.match(installer, /retry with: sudo task-handoff-node-agent cloud-bind --binding-token <token>/);
  assert.match(installer, /bind_request="\{\\"bindingToken\\":\\"\$CLOUD_RELAY_BIND_TOKEN\\"\}"/);
  assert.match(installer, /Node agent bound to the cloud platform account; waiting for the first claim\./);

  // Argument validation runs before any installation step, so a mixed-up pair
  // fails fast on a real host without touching the machine.
  const guarded = installer
    .replace(/^need_root$/m, "true")
    .replace("\nif ! command -v systemctl", "\nexit 0\nif ! command -v systemctl");
  for (const [args, expected] of [
    [["--cloud-relay-origin", "https://cloud.example.com"], /--cloud-relay-bind-token is required/],
    [[], /Either --control-plane or --cloud-relay-bind-token is required/],
  ]) {
    const result = spawnSync("/bin/sh", ["-s", "--", ...args], { input: guarded, encoding: "utf8" });
    assert.notEqual(result.status, 0, args.join(" "));
    assert.match(result.stderr, expected);
  }
  const discoveryOnly = spawnSync("/bin/sh", ["-s", "--", "--cloud-relay-bind-token", "thnb_test"], { input: guarded, encoding: "utf8" });
  assert.equal(discoveryOnly.status, 0, discoveryOnly.stderr);
});

test("standalone node-agent CLI can bind and unbind the cloud relay over local IPC", () => {
  const runtimeCli = fs.readFileSync(path.join(root, "apps", "cli", "src", "runtime", "node-agent.ts"), "utf8");
  assert.match(runtimeCli, /\.command\("cloud-bind"\)/);
  assert.match(runtimeCli, /\.option\("--cloud-origin <url>"/);
  assert.match(runtimeCli, /new Option\("--binding-token <token>"/);
  assert.match(runtimeCli, /\.option\("--binding-token-stdin"/);
  assert.match(runtimeCli, /readOneTimeToken\(options\.bindingToken, options\.bindingTokenStdin, "--binding-token"\)/);
  assert.match(runtimeCli, /INSTALLED_NODE_AGENT_IPC_PATH = "\/run\/task-handoff\/node-agent\.sock"/);
  assert.match(runtimeCli, /statSync\(INSTALLED_NODE_AGENT_IPC_PATH\)\.isSocket\(\)/);
  assert.match(runtimeCli, /requestNodeAgent\(options, current \? "\/cloud-relay\/replace" : "\/cloud-relay\/bind", "POST", body\)/);
  assert.match(runtimeCli, /fetchNodeAgentIpc\(options\.ipcPath!, requestPath, \{/);
  assert.match(runtimeCli, /\.command\("cloud-unbind"\)/);
  assert.match(runtimeCli, /fetchNodeAgentIpc\(options\.ipcPath!, "\/cloud-relay", \{ method: "DELETE"/);
  const unbind = runtimeCli.slice(runtimeCli.indexOf("async function unbindCloudRelay"), runtimeCli.indexOf("async function main"));
  assert.doesNotMatch(unbind, /"content-type": "application\/json"/, "bodyless DELETE must not advertise a JSON body");
});

test("test deployment switches the global command symlinks with the server runtime", () => {
  const deployment = fs.readFileSync(path.join(root, "scripts", "update-test-control-plane.sh"), "utf8");
  assert.match(deployment, /NODE_AGENT_LINK="\$BIN_DIR\/task-handoff-node-agent"/);
  assert.match(deployment, /CONTROL_PLANE_LINK="\$BIN_DIR\/task-handoff-control-plane"/);
  assert.match(deployment, /atomic_command_link "\$NODE_AGENT_LINK"/);
  assert.match(deployment, /atomic_command_link "\$CONTROL_PLANE_LINK"/);
  assert.match(deployment, /install_command_links\n(?:.*\n)*?systemctl start task-handoff-node-agent\.service/);
  assert.match(deployment, /test "\$\(\/usr\/local\/bin\/task-handoff-node-agent --version\)" = "\$VERSION"/);
});

test("test deployment requires and verifies an explicit cloud identity", () => {
  const deployment = fs.readFileSync(path.join(root, "scripts", "update-test-control-plane.sh"), "utf8");
  assert.match(deployment, /CLOUD_ENV_VARIABLES=\(\n  TASK_HANDOFF_CLOUD_ENV\n  TASK_HANDOFF_CLOUD_SERVICE_ORIGIN\n  TASK_HANDOFF_CLOUD_COORDINATOR_HOST_SUFFIXES\n  TASK_HANDOFF_CLOUD_RELAY_HOST_SUFFIXES\n  TASK_HANDOFF_CLOUD_ALLOW_INSECURE_RELAY\n\)/);
  assert.match(deployment, /Required cloud environment variable is unset/);
  assert.match(deployment, /for name in control-plane node-agent; do\n  CLOUD_BUNDLE=\$\(mktemp -t task-handoff-cloud-bundle\)/);
  assert.match(deployment, /bundle_has_cloud_setting\(\)/);
  assert.match(deployment, /"TASK_HANDOFF_CLOUD_RELAY_HOST_SUFFIXES:\$TASK_HANDOFF_CLOUD_RELAY_HOST_SUFFIXES"/);
  assert.doesNotMatch(deployment, /^TASK_HANDOFF_CLOUD_ENV=/m);
});

test("node-agent installer honors an explicit npm package before an ambient binary", () => {
  const installer = fs.readFileSync(nodeAgentInstallerPath, "utf8");
  const explicitPackage = installer.indexOf('elif [ -n "$NPM_PACKAGE" ]; then');
  const ambientBinary = installer.indexOf("elif command -v task-handoff-node-agent");

  assert.ok(explicitPackage >= 0);
  assert.ok(ambientBinary > explicitPackage);
});

test("server update CLI delegates configuration, installation, rollback, and restart ordering to the shared worker", () => {
  const updater = fs.readFileSync(path.join(root, "apps", "cli", "src", "runtime", "server.ts"), "utf8");
  const updateLock = fs.readFileSync(path.join(root, "apps", "cli", "src", "runtime", "update-lock.mjs"), "utf8");
  const installation = fs.readFileSync(path.join(root, "packages", "core", "src", "core", "server-update-installation.ts"), "utf8");
  const worker = fs.readFileSync(path.join(root, "scripts", "node-update-worker.cts"), "utf8");
  const updateCommand = updater.slice(updater.indexOf('program.command("update")'));
  const materialize = worker.indexOf("materializeServerServices(prefix)");
  const controlPlaneRestart = worker.indexOf('run("systemctl", ["restart", "task-handoff-control-plane.service"])', materialize);
  const healthReady = worker.indexOf("await waitForControlPlaneHealth(controlPlaneHealthUrl)", controlPlaneRestart);
  const nodeRestart = worker.indexOf('run("systemctl", ["restart", service])', healthReady);

  assert.match(updater, /npmVersion\(target, options\.registry\)/);
  assert.match(updater, /channel === "stable" \? "latest" : channel/);
  assert.match(updater, /\.choices\(\["stable", "beta", "alpha"\]\)/);
  assert.match(updater, /\.conflicts\("to"\)/);
  assert.doesNotMatch(updater, /process\.argv\.includes\("--channel"\)/);
  assert.match(updater, /updateChannelForVersion\(manifest\.version\)/);
  assert.match(updater, /\.default\(defaultUpdateChannel\)/);
  assert.match(updater, /currentInstallOptions\(\)/);
  assert.match(updateLock, /acquireServerUpdateLock/);
  assert.match(installation, /task-handoff-server-update\.lock/);
  assert.match(updateCommand, /task-handoff-node-update-worker/);
  assert.match(updateCommand, /--install-prefix/);
  assert.match(worker, /--preserve-current/);
  assert.match(worker, /rollback = async/);
  assert.ok(materialize < controlPlaneRestart);
  assert.ok(controlPlaneRestart < healthReady);
  assert.ok(healthReady < nodeRestart);
});

test("runtime package versions use one resolver for explicit, bundled, and workspace builds", async () => {
  const { controlledInstancePackageVersionResolver, executablePackageVersionResolver, packageVersionResolver, resolvePackageVersion } = await import("../packages/core/src/core/package-version.ts");
  const sourceRoot = path.join(root, "packages", "node-agent", "src");
  const nodeAgentSources = typescriptSources(sourceRoot);
  const resolverSources = nodeAgentSources.filter(({ source }) => /\bpackageVersionResolver\b/.test(source));
  assert.deepEqual(resolverSources.map(({ filename }) => path.relative(sourceRoot, filename)), ["runtime-version-state.ts"]);
  const runtimeVersionState = resolverSources[0].source;
  assert.equal(runtimeVersionState.match(/\bpackageVersionResolver\s*\(/g)?.length, 1);
  assert.match(runtimeVersionState, /packageVersionResolver\([\s\S]*?"@task-handoff\/node-agent"[\s\S]*?"@task-handoff\/control-plane"[\s\S]*?\);/);
  const appSource = nodeAgentSources.find(({ filename }) => path.relative(sourceRoot, filename) === "app.ts")?.source || "";
  assert.match(appSource, /import\s*\{[^}]*\bdesiredControlledInstanceVersion\b[^}]*\}\s*from\s*"\.\/runtime-version-state\.ts"/);
  assert.match(appSource, /desiredControlledInstanceVersion\(\)/);
  assert.equal(resolvePackageVersion("@task-handoff/cli", { TASK_HANDOFF_VERSION: " 9.8.7 " }), "9.8.7");
  assert.equal(resolvePackageVersion("@task-handoff/cli", {}), "0.0.1");
  assert.equal(resolvePackageVersion("@task-handoff/controlled-instance", {}), "1.0.0");
  assert.equal(resolvePackageVersion("@task-handoff/node-agent", {}, "@task-handoff/control-plane"), "1.0.0");
  const resolverEnv = {};
  const cachedResolver = packageVersionResolver("@task-handoff/cli", resolverEnv);
  assert.equal(cachedResolver(), "0.0.1");
  resolverEnv.TASK_HANDOFF_VERSION = " 9.8.7 ";
  assert.equal(cachedResolver(), "9.8.7");
  delete resolverEnv.TASK_HANDOFF_VERSION;
  assert.equal(cachedResolver(), "0.0.1");

  const packagedRoot = fs.mkdtempSync(path.join(os.tmpdir(), "task-handoff-package-version-"));
  const packagedBin = path.join(packagedRoot, "bin", "task-handoff-control-plane");
  fs.mkdirSync(path.dirname(packagedBin), { recursive: true });
  fs.writeFileSync(path.join(packagedRoot, "package.json"), JSON.stringify({
    name: "@task-handoff/control-plane",
    version: "2.3.4-alpha.1",
  }));
  fs.writeFileSync(packagedBin, "#!/usr/bin/env node\n");
  const linkedBin = path.join(packagedRoot, "global-bin", "task-handoff-controlled-instance");
  const controlledPackageRoot = path.join(packagedRoot, "global-packages", "controlled-instance");
  const controlledPackageBin = path.join(controlledPackageRoot, "bin", "task-handoff-controlled-instance");
  fs.mkdirSync(path.dirname(controlledPackageBin), { recursive: true });
  fs.mkdirSync(path.dirname(linkedBin), { recursive: true });
  fs.writeFileSync(path.join(controlledPackageRoot, "package.json"), JSON.stringify({
    name: "@task-handoff/controlled-instance",
    version: "3.4.5",
  }));
  fs.writeFileSync(controlledPackageBin, "#!/usr/bin/env node\n");
  fs.symlinkSync(controlledPackageBin, linkedBin);
  const previousEntry = process.argv[1];
  try {
    process.argv[1] = packagedBin;
    assert.equal(resolvePackageVersion("@task-handoff/control-plane", {}), "2.3.4-alpha.1");
    assert.equal(executablePackageVersionResolver("@task-handoff/control-plane", { TASK_HANDOFF_VERSION: "1.0.0" })(), "2.3.4-alpha.1");
    assert.equal(controlledInstancePackageVersionResolver({
      TASK_HANDOFF_VERSION: "1.0.0",
      TASK_HANDOFF_CONTROLLED_INSTANCE_VERSION: " 2.3.4-alpha.1 ",
    })(), "2.3.4-alpha.1");
    process.argv[1] = linkedBin;
    assert.equal(
      controlledInstancePackageVersionResolver({ TASK_HANDOFF_VERSION: "1.0.0" })(),
      "3.4.5",
      "the executable package behind a global-bin symlink is authoritative over the base image version",
    );
  } finally {
    process.argv[1] = previousEntry;
    fs.rmSync(packagedRoot, { recursive: true, force: true });
  }
});

test("server update lock rejects a live owner and recovers after it exits", async () => {
  const { acquireUpdateLock } = await import("../apps/cli/src/runtime/update-lock.mjs");
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "task-handoff-update-lock-"));
  const lockPath = path.join(temp, "update.lock");
  const release = acquireUpdateLock(lockPath);

  assert.throws(() => acquireUpdateLock(lockPath), /already running/);
  release();

  fs.mkdirSync(lockPath);
  fs.writeFileSync(path.join(lockPath, "owner.json"), JSON.stringify({ pid: 2147483647, startTime: "missing" }));
  const releaseRecovered = acquireUpdateLock(lockPath);
  assert.equal(JSON.parse(fs.readFileSync(path.join(lockPath, "owner.json"), "utf8")).pid, process.pid);
  releaseRecovered();

  fs.mkdirSync(lockPath);
  fs.utimesSync(lockPath, new Date(0), new Date(0));
  const releaseLegacy = acquireUpdateLock(lockPath);
  assert.equal(JSON.parse(fs.readFileSync(path.join(lockPath, "owner.json"), "utf8")).pid, process.pid);
  releaseLegacy();
  fs.rmSync(temp, { recursive: true, force: true });
});

test("server update lock does not steal a slow live initializer", async () => {
  const { acquireUpdateLock } = await import("../apps/cli/src/runtime/update-lock.mjs");
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "task-handoff-update-initializing-"));
  const lockPath = path.join(temp, "update.lock");
  fs.mkdirSync(lockPath);
  fs.writeFileSync(path.join(lockPath, "initializing.json"), JSON.stringify({
    token: "still-initializing",
    pid: process.pid,
    startedAt: new Date(0).toISOString(),
  }));
  assert.throws(() => acquireUpdateLock(lockPath, { legacyGraceMs: 0 }), /already running/);
  fs.rmSync(temp, { recursive: true, force: true });
});

test("concurrent server updaters have exactly one lock owner", async () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "task-handoff-update-race-"));
  const lockPath = path.join(temp, "update.lock");
  const modulePath = path.join(root, "apps", "cli", "src", "runtime", "update-lock.mjs");
  const script = [
    `import { acquireUpdateLock } from ${JSON.stringify(pathToFileURL(modulePath).href)};`,
    "process.stdin.once('data', () => {",
    `  try { const release = acquireUpdateLock(${JSON.stringify(lockPath)}); console.log('acquired'); process.stdin.once('data', () => { release(); process.exit(0); }); }`,
    "  catch { console.log('rejected'); process.exit(0); }",
    "});",
  ].join("\n");
  const children = [0, 1].map(() => spawn(process.execPath, ["--input-type=module", "--eval", script], {
    stdio: ["pipe", "pipe", "inherit"],
  }));
  const outcomes = children.map((child) => once(child.stdout, "data").then(([chunk]) => String(chunk).trim()));
  for (const child of children) child.stdin.write("go\n");
  const result = await Promise.all(outcomes);
  assert.deepEqual([...result].sort(), ["acquired", "rejected"]);
  const owner = result.indexOf("acquired");
  children[owner].stdin.write("release\n");
  await Promise.all(children.map((child) => child.exitCode === null ? once(child, "exit") : undefined));
  assert.equal(fs.existsSync(lockPath), false);
  fs.rmSync(temp, { recursive: true, force: true });
});

test("server update lock cleans up when interrupted", async () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "task-handoff-update-signal-"));
  const lockPath = path.join(temp, "update.lock");
  const modulePath = path.join(root, "apps", "cli", "src", "runtime", "update-lock.mjs");
  const script = [
    `import { acquireUpdateLock, cleanUpLockOnSignals } from ${JSON.stringify(pathToFileURL(modulePath).href)};`,
    `const release = acquireUpdateLock(${JSON.stringify(lockPath)});`,
    "cleanUpLockOnSignals(release);",
    "console.log('ready');",
    "setInterval(() => {}, 1000);",
  ].join("\n");
  const child = spawn(process.execPath, ["--input-type=module", "--eval", script], { stdio: ["ignore", "pipe", "inherit"] });
  await once(child.stdout, "data");
  child.kill("SIGINT");
  const [code, signal] = await once(child, "exit");

  assert.equal(code, null);
  assert.equal(signal, "SIGINT");
  assert.equal(fs.existsSync(lockPath), false);
  fs.rmSync(temp, { recursive: true, force: true });
});

test("server management CLI supports ordered start, stop, and restart", () => {
  const cli = fs.readFileSync(path.join(root, "apps", "cli", "src", "runtime", "server.ts"), "utf8");
  const stateChange = cli.slice(cli.indexOf("async function changeServerState"), cli.indexOf("function npmTarget"));
  const stopControlPlane = stateChange.indexOf('["stop", "task-handoff-control-plane.service"]');
  const stopNodeAgent = stateChange.indexOf('["stop", "task-handoff-node-agent.service"]');
  const nodeAction = stateChange.indexOf('[action, "task-handoff-node-agent.service"]');
  const socketReady = stateChange.indexOf("waitForSocket(nodeSocket)");
  const controlPlaneAction = stateChange.indexOf('[action, "task-handoff-control-plane.service"]');
  const httpReady = stateChange.indexOf("await waitForHttp(controlPlanePort)");

  assert.match(cli, /program\.command\("start"\)/);
  assert.match(cli, /program\.command\("stop"\)/);
  assert.match(cli, /program\.command\("restart"\)/);
  assert.match(stateChange, /requireRoot\(\)/);
  assert.ok(stopControlPlane < stopNodeAgent);
  assert.ok(nodeAction < socketReady);
  assert.ok(socketReady < controlPlaneAction);
  assert.ok(controlPlaneAction < httpReady);
});

test("server update CLI defaults to the installed release channel", async () => {
  const { isExactSemanticVersion, updateChannelForVersion } = await import("../apps/cli/src/runtime/update-channel.mjs");

  assert.equal(updateChannelForVersion("1.2.3"), "stable");
  assert.equal(updateChannelForVersion("1.2.3-alpha.4"), "alpha");
  assert.equal(updateChannelForVersion("1.2.3-beta.2"), "beta");
  assert.equal(updateChannelForVersion("1.2.3-rc.1"), "stable");
  assert.equal(updateChannelForVersion("1.2.3-alpha.4+build.7"), "alpha");
  assert.equal(isExactSemanticVersion("1.2.3-beta.2+build.7"), true);
  assert.equal(isExactSemanticVersion("v1.2.3"), false);
  assert.equal(isExactSemanticVersion("=1.2.3"), false);
  assert.equal(isExactSemanticVersion("1.2"), false);
  assert.equal(isExactSemanticVersion(" 1.2.3"), false);
  assert.equal(isExactSemanticVersion("1.2.3 "), false);
});

test("node update worker uses Commander for required and validated options", () => {
  const worker = path.join(root, "scripts", "node-update-worker.cts");
  const source = fs.readFileSync(worker, "utf8");
  const help = spawnSync(process.execPath, [worker, "--help"], { encoding: "utf8" });
  assert.equal(help.status, 0);
  assert.match(help.stdout, /--job-file <path>/);
  assert.match(help.stdout, /--target-version <version>/);

  const invalid = spawnSync(process.execPath, [worker, "--job-file", "/tmp/unused-job.json", "--target-version", "not-semver"], { encoding: "utf8" });
  assert.notEqual(invalid.status, 0);
  assert.match(invalid.stderr, /must be an exact semantic version/);
  assert.match(source, /verifyInstalledVersion\(packageName, globalRoot\)/);
  assert.match(source, /expected \$\{targetVersion\}, found/);
});

test("runtime package scripts use Commander for validated target selection", () => {
  for (const name of ["build-runtime-packages.mjs", "prepare-runtime-packages.mjs", "check-runtime-packages.mjs"]) {
    const source = fs.readFileSync(path.join(root, "scripts", name), "utf8");
    assert.match(source, /from "commander"/);
    assert.match(source, /\.choices\(Object\.keys\(runtimePackages\)\)|\.choices\(targetNames\)/);
    assert.doesNotMatch(source, /process\.argv\.(?:indexOf|includes)/);
  }

  const buildScript = path.join(root, "scripts", "build-runtime-packages.mjs");
  const forwardedHelp = spawnSync(process.execPath, [buildScript, "--", "--help"], { encoding: "utf8" });
  assert.equal(forwardedHelp.status, 0);
  assert.match(forwardedHelp.stdout, /--target <target>/);
});

test("runtime releases map stable to latest and isolate beta and alpha", () => {
  const workflow = fs.readFileSync(path.join(root, ".github", "workflows", "runtime-release.yml"), "utf8");

  assert.match(workflow, /npm_tag="latest"/);
  assert.match(workflow, /"alpha" && "\$npm_tag" != "beta"/);
  assert.match(workflow, /publish_or_verify release\/npm\/server/);
  assert.doesNotMatch(workflow, /npm_tag="stable"/);
  assert.doesNotMatch(workflow, /npm dist-tag add .* latest/);
});

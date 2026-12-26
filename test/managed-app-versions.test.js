const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");

const root = path.resolve(__dirname, "..");

function temporaryVersions(source) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "task-handoff-managed-versions-"));
  const filePath = path.join(directory, "managed-app-versions.json");
  fs.writeFileSync(filePath, source);
  return { directory, filePath };
}

test("shared managed app versions use explicit overrides without inheriting unrelated release variables", async () => {
  const { resolveManagedAppVersions } = await import("../scripts/managed-app-versions.mjs");
  const { directory, filePath } = temporaryVersions(JSON.stringify({ thctl: "1.2.3" }));
  try {
    assert.deepEqual(resolveManagedAppVersions({}, { versionsPath: filePath }), { thctl: "1.2.3" });
    assert.deepEqual(
      resolveManagedAppVersions({ TASK_HANDOFF_VERSION: "2.3.4" }, { versionsPath: filePath }),
      { thctl: "1.2.3" },
    );
    assert.deepEqual(
      resolveManagedAppVersions({
        TASK_HANDOFF_VERSION: "2.3.4",
        TASK_HANDOFF_THCTL_MANAGED_VERSION: " 3.4.5 ",
      }, { versionsPath: filePath }),
      { thctl: "3.4.5" },
    );
    assert.deepEqual(
      resolveManagedAppVersions({
        TASK_HANDOFF_THCTL_MANAGED_VERSION: " ",
      }, { versionsPath: filePath }),
      { thctl: "1.2.3" },
    );
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test("shared managed app versions reject malformed configuration and versions", async () => {
  const {
    assertManagedAppVersionsMatch,
    parseManagedAppVersions,
    resolveManagedAppVersions,
  } = await import("../scripts/managed-app-versions.mjs");
  assert.deepEqual(parseManagedAppVersions('{"thctl":"1.2.3"}'), { thctl: "1.2.3" });
  for (const source of [
    "",
    "[]",
    "{}",
    '{"thctl":"1.2"}',
    '{"thctl":"v1.2.3"}',
    '{"thctl":"1.2.3+build"}',
    '{"thctl":"01.2.3"}',
    '{"thctl":"1.2.3-01"}',
    '{"other":"1.2.3"}',
    '{"thctl":"1.2.3","toString":"1.2.3"}',
    '{"thctl":"1.2.3","__proto__":"1.2.3"}',
  ]) {
    assert.throws(() => parseManagedAppVersions(source), /managed app|semantic version|JSON/i, source);
  }

  const { directory, filePath } = temporaryVersions(JSON.stringify({ thctl: "1.2.3" }));
  try {
    for (const value of ["v1.2.3", "1.2", "01.2.3", "1.2.3+build", "1.2.3-01", "latest"]) {
      assert.throws(
        () => resolveManagedAppVersions({ TASK_HANDOFF_THCTL_MANAGED_VERSION: value }, { versionsPath: filePath }),
        /TASK_HANDOFF_THCTL_MANAGED_VERSION must be an exact semantic version/,
      );
    }
    assert.throws(
      () => assertManagedAppVersionsMatch({ thctl: "1.2.3" }, "1.2.4", "release version"),
      /does not match release version 1\.2\.4/,
    );
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test("Rollup inlines the resolved managed thctl version into runtime bundles", async () => {
  const { rollup } = await import("rollup");
  const { MANAGED_APP_VERSIONS_PATH } = await import("../scripts/managed-app-versions.mjs");
  const { managedAppVersionsBuildPlugin } = await import("../scripts/rollup-managed-app-versions.mjs");
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "task-handoff-managed-versions-rollup-"));
  const entry = path.join(directory, "entry.js");
  let relativeVersionsPath = path.relative(directory, MANAGED_APP_VERSIONS_PATH).split(path.sep).join("/");
  if (!relativeVersionsPath.startsWith(".")) relativeVersionsPath = `./${relativeVersionsPath}`;
  fs.writeFileSync(entry, `import versions from ${JSON.stringify(relativeVersionsPath)};\nexport default versions.thctl;\n`);
  try {
    const bundle = await rollup({
      input: entry,
      plugins: [managedAppVersionsBuildPlugin({
        TASK_HANDOFF_VERSION: "1.0.0",
        TASK_HANDOFF_THCTL_MANAGED_VERSION: "9.8.7",
      })],
    });
    try {
      const { output } = await bundle.generate({ format: "cjs", exports: "default" });
      const loaded = { exports: {} };
      Function("module", "exports", output[0].code)(loaded, loaded.exports);
      assert.equal(loaded.exports, "9.8.7");
    } finally {
      await bundle.close();
    }

    const plugin = managedAppVersionsBuildPlugin({
      TASK_HANDOFF_VERSION: "1.0.0",
      TASK_HANDOFF_THCTL_MANAGED_VERSION: "9.8.8",
    });
    const importer = path.join(root, "packages", "protocol", "src", "internal", "thctl-instance-cli.ts");
    const moduleId = plugin.resolveId("../../../../shared/managed-app-versions.json", importer);
    assert.ok(moduleId);
    assert.match(plugin.load(moduleId).code, /"thctl":"9\.8\.8"/);
    assert.equal(plugin.resolveId("../../../../shared/cloud-environments.json", importer), null);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test("TypeScript and Rust consume the shared managed thctl configuration", async () => {
  const { THCTL_INSTANCE_CLI_MANAGED_VERSION } = await import("../packages/protocol/src/internal/thctl-instance-cli.ts");
  const { readManagedAppVersions } = await import("../scripts/managed-app-versions.mjs");
  assert.equal(THCTL_INSTANCE_CLI_MANAGED_VERSION, readManagedAppVersions().thctl);

  const rollupConfig = fs.readFileSync(path.join(root, "rollup.config.mjs"), "utf8");
  assert.match(rollupConfig, /const plugins = \[\n\s+managedAppVersionsBuildPlugin\(\),/);

  const rustBuild = fs.readFileSync(path.join(root, "controlled-instance-rs", "crates", "protocol", "build.rs"), "utf8");
  assert.match(rustBuild, /TASK_HANDOFF_THCTL_MANAGED_VERSION/);
  assert.doesNotMatch(rustBuild, /TASK_HANDOFF_VERSION/);
  assert.match(rustBuild, /managed-app-versions\.json/);
  assert.match(rustBuild, /cargo:rustc-env=THCTL_INSTANCE_CLI_MANAGED_VERSION=\{resolved\}/);

  const rustProtocol = fs.readFileSync(
    path.join(root, "controlled-instance-rs", "crates", "protocol", "src", "thctl_instance_control.rs"),
    "utf8",
  );
  assert.match(rustProtocol, /pub const THCTL_INSTANCE_CLI_MANAGED_VERSION: &str = env!\("THCTL_INSTANCE_CLI_MANAGED_VERSION"\);/);

  const localRustBuild = fs.readFileSync(path.join(root, "scripts", "build-rust-controlled-instance-linux.sh"), "utf8");
  assert.match(localRustBuild, /TASK_HANDOFF_THCTL_MANAGED_VERSION/);
  assert.doesNotMatch(localRustBuild, /TASK_HANDOFF_VERSION/);
});
test("local builds do not pin managed thctl to an unpublished runtime version", () => {
  for (const script of ["update-test-control-plane.sh", "build-desktop-macos-test.sh"]) {
    assert.doesNotMatch(fs.readFileSync(path.join(root, "scripts", script), "utf8"), /TASK_HANDOFF_THCTL_MANAGED_VERSION="\$VERSION"/);
  }
});

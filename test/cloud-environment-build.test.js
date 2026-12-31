const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const test = require("node:test");
const { buildDesktopChildProcessEnv } = require("../apps/desktop-shell/src/config.cjs");
const { resolveFeatureFlags } = require("../shared/feature-flags.cjs");

const root = path.resolve(__dirname, "..");
const cloudEnvironmentModule = path.join(root, "shared", "cloud-environments.cjs");
const cloudEnvironmentBuildModule = path.join(root, "shared", "cloud-environment-build.cjs");
const bundledEnvironment = Object.freeze({
  TASK_HANDOFF_CLOUD_ENV: "production",
  TASK_HANDOFF_CLOUD_SERVICE_ORIGIN: "https://cloud.bundled.test",
  TASK_HANDOFF_CLOUD_COORDINATOR_HOST_SUFFIXES: "bundled.test",
  TASK_HANDOFF_CLOUD_RELAY_HOST_SUFFIXES: "bundled.test",
  TASK_HANDOFF_CLOUD_ALLOW_INSECURE_RELAY: "0",
});

test("Rollup cloud builds inline the validated build environment", async () => {
  const { cloudEnvironmentBuildPlugin } = await import("../scripts/rollup-cloud-environment.mjs");
  const plugin = cloudEnvironmentBuildPlugin(bundledEnvironment);
  const transformed = plugin.transform("module.exports = Object.freeze({});", cloudEnvironmentBuildModule);
  assert.ok(transformed);
  const loaded = { exports: {} };
  Function("module", "exports", transformed.code)(loaded, loaded.exports);
  assert.deepEqual(loaded.exports, bundledEnvironment);
});

test("desktop builds materialize the cloud environment and TH Apps default for packaged services", (context) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "task-handoff-desktop-cloud-build-"));
  context.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const environment = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("TASK_HANDOFF_")));
  const flag = "TASK_HANDOFF_TH_MINI_APPS_ENABLED";
  for (const value of ["1", "0", undefined]) {
    const output = path.join(directory, `desktop-cloud-environment-${value}.cjs`);
    const buildEnv = { ...environment, ...bundledEnvironment, ...(value === undefined ? {} : { [flag]: value }) };
    const expected = resolveFeatureFlags(buildEnv).thMiniApps ? "1" : "0";
    const result = spawnSync(process.execPath, ["scripts/prepare-cloud-environment.mjs", "--out", output], {
      cwd: root,
      encoding: "utf8",
      env: buildEnv,
    });
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(require(output), { ...bundledEnvironment, [flag]: expected });
    assert.match(fs.readFileSync(output, "utf8"), /^"use strict";\nmodule\.exports = Object\.freeze\(/);
    const options = { packaged: true, platform: "win32", cloudEnvironmentModulePath: output };
    assert.equal(buildDesktopChildProcessEnv({}, options)[flag], expected);
    assert.equal(buildDesktopChildProcessEnv({}, { ...options, packaged: false })[flag], undefined);
    const override = expected === "1" ? "0" : "1";
    assert.equal(buildDesktopChildProcessEnv({ [flag]: override }, options)[flag], override);
  }
});

test("bundled cloud environments cannot be overridden by process settings", () => {
  const script = `
    const buildPath = ${JSON.stringify(cloudEnvironmentBuildModule)};
    require.cache[buildPath] = { id: buildPath, filename: buildPath, loaded: true, exports: ${JSON.stringify(bundledEnvironment)} };
    const { resolveCloudEnvironment } = require(${JSON.stringify(cloudEnvironmentModule)});
    const environment = resolveCloudEnvironment(undefined, undefined, {
      TASK_HANDOFF_CLOUD_ENV: "staging",
      TASK_HANDOFF_CLOUD_SERVICE_ORIGIN: "https://cloud.runtime.test",
      TASK_HANDOFF_CLOUD_COORDINATOR_HOST_SUFFIXES: "runtime.test",
      TASK_HANDOFF_CLOUD_RELAY_HOST_SUFFIXES: "runtime.test"
    });
    process.stdout.write(JSON.stringify(environment));
  `;
  const result = spawnSync(process.execPath, ["-e", script], { cwd: root, encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), {
    id: "production",
    serviceOrigin: "https://cloud.bundled.test",
    coordinatorHostSuffixes: ["bundled.test"],
    relayHostSuffixes: ["bundled.test"],
    allowInsecureRelay: false,
  });
});

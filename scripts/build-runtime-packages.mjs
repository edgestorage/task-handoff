#!/usr/bin/env node

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Command, Option } from "commander";
import { list } from "tar";
import { gitHelperAssets } from "./runtime-git-helper.mjs";
import { runtimePackages, resolveControlledInstanceImplementation, selectRuntimePackages } from "../runtime-packages.config.mjs";
import { resolveManagedAppVersions } from "./managed-app-versions.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const { resolveFeatureFlags } = createRequire(import.meta.url)("../shared/feature-flags.cjs");
const builtinProjects = await import(pathToFileURL(path.join(root, "packages/node-agent/src/builtin-projects/assets.ts")).href);
const npmCache = path.join(os.tmpdir(), "task-handoff-npm-cache");
const targetNames = Object.keys(runtimePackages);
const cliArgv = process.argv[2] === "--" ? [...process.argv.slice(0, 2), ...process.argv.slice(3)] : process.argv;
const options = new Command()
  .name("build-runtime-packages")
  .description("Build and optionally pack TaskHandoff runtime packages.")
  .addOption(new Option("--target <target>", "build one runtime package").choices(targetNames))
  .option("--pack", "create npm package archives")
  .parse(cliArgv)
  .opts();
const target = options.target;
const shouldPack = options.pack;
const selected = selectRuntimePackages(target);
const controlledInstanceImplementation = resolveControlledInstanceImplementation();
const buildEnvironment = {
  ...process.env,
  TASK_HANDOFF_CONTROLLED_INSTANCE_IMPLEMENTATION: controlledInstanceImplementation,
};
resolveManagedAppVersions(buildEnvironment);

function run(command, args, options = {}) {
  const result = spawnSync(command, args, { cwd: root, stdio: "inherit", env: buildEnvironment, ...options });
  if (result.status !== 0) {
    process.exit(result.status || 1);
  }
}

function requiredExecutablePaths(name, definition) {
  if (name === "controlled-instance" && controlledInstanceImplementation === "rust") {
    const packageManifest = JSON.parse(fs.readFileSync(path.join(root, "release", "npm", name, "package.json"), "utf8"));
    return [
      "bin/task-handoff-controlled-instance",
      "dist/controlled-instance-cli.js",
      ...packageManifest.taskHandoffRuntime.binaries.map((binary) => binary.path),
    ];
  }
  return [
    `bin/${definition.binName}`,
    ...(definition.assets || []).filter((asset) => asset.executable).map((asset) => asset.target),
    ...(name === "server" ? ["bin/task-handoff-install-server", "bin/task-handoff-install-server-services"] : []),
    ...(definition.updateWorkerInput ? ["bin/task-handoff-node-update-worker"] : []),
    ...(name === "node-agent" ? [
      "docker/entrypoint.sh",
      "docker/instance-launcher.sh",
      "docker/instance-launcher.mjs",
      "docker/js-runtime.sh",
      "docker/node-agent-unix-proxy.mjs",
      "docker/private-config.mjs",
      "docker/runtime-installer.mjs",
      "docker/git-provision.sh",
      ...gitHelperAssets(controlledInstanceImplementation).map((asset) => `docker/${asset}`),
    ] : []),
  ];
}

/**
 * Non-executable files that must ship with a runtime package. The built-in
 * project catalog only ships when the `builtinProjects` feature flag enabled
 * this build, so the required manifests are derived from what the build
 * materialized instead of naming one specific project.
 */
function requiredAssetPaths(name) {
  const definition = runtimePackages[name];
  const assets = (definition.assets || []).filter((asset) => !asset.executable).map((asset) => asset.target);
  if (name === "node-agent") assets.push("assistant-profile/profile.json");
  if (definition.bundledKubernetesInstallation && fs.existsSync(path.join(root, "release", "npm", name, "installation.json"))) assets.push("installation.json");
  if (name !== "node-agent" || !resolveFeatureFlags().builtinProjects) return assets;
  const source = path.join(root, "builtin-projects");
  const manifests = fs.existsSync(source)
    ? fs.readdirSync(source, { withFileTypes: true })
      .filter((entry) => entry.isDirectory()
        && fs.existsSync(path.join(source, entry.name, builtinProjects.BUILTIN_PROJECT_MANIFEST_FILE)))
      .map((entry) => `builtin-projects/${entry.name}/${builtinProjects.BUILTIN_PROJECT_MANIFEST_FILE}`)
    : [];
  if (!manifests.length) throw new Error("Built-in projects are enabled but no project was materialized; run node scripts/sync-builtin-projects.mjs first.");
  return [...assets, ...manifests];
}

async function verifyArchiveExecutables(name, definition, archivePath) {
  const requiredNativeFiles = definition.bundledNativeDependencies?.includes("node-pty")
    && !(name === "controlled-instance" && controlledInstanceImplementation === "rust")
    ? [
        "node_modules/node-pty/prebuilds/linux-x64/pty.node",
        "node_modules/node-pty/prebuilds/linux-arm64/pty.node",
      ]
    : [];
  const executables = new Set(requiredExecutablePaths(name, definition));
  const missing = new Set([...executables, ...requiredAssetPaths(name), ...requiredNativeFiles]);
  await list({
    file: archivePath,
    strict: true,
    onReadEntry(entry) {
      const relativePath = entry.path.replace(/^package\//, "");
      if (!missing.has(relativePath)) return;
      const dockerBootstrap = name === "node-agent" && relativePath.startsWith("docker/");
      if (executables.has(relativePath) && (dockerBootstrap ? (entry.mode & 0o555) !== 0o555 : (entry.mode & 0o100) === 0)) {
        throw new Error(`Runtime package ${name} archive entry is not executable: ${relativePath}`);
      }
      missing.delete(relativePath);
    },
  });
  if (missing.size) throw new Error(`Runtime package ${name} archive is missing required files: ${[...missing].join(", ")}`);
}

for (const name of selected) {
  fs.rmSync(path.join(root, "release", "npm", name), { recursive: true, force: true });
}

// Built-in projects are pulled from the published skill release at build time,
// so the packaged catalog always follows the product source instead of a
// committed snapshot.
if (selected.includes("node-agent")) {
  run(process.execPath, ["scripts/sync-builtin-projects.mjs"]);
  // Refresh the bundled profile digests from the authored prompt/skills before
  // the runtime package is assembled. Remote releases reuse this same builder.
  run(process.execPath, ["scripts/build-assistant-profile.mjs"]);
}

if (selected.includes("control-plane")) {
  run("pnpm", ["run", "control-plane-ui:build"]);
}
if (selected.includes("controlled-instance")) {
  run("pnpm", ["run", "controlled-instance-ui:build"]);
}

if (selected.some((name) => runtimePackages[name].input)) {
  run("pnpm", ["exec", "rollup", "-c"], {
    env: {
      ...buildEnvironment,
      TASK_HANDOFF_ROLLUP_TARGET: "runtime-packages",
      ...(target ? { TASK_HANDOFF_RUNTIME_PACKAGE: target } : {}),
    },
  });
}
if (selected.includes("controlled-instance") && controlledInstanceImplementation === "rust") {
  const version = process.env.TASK_HANDOFF_VERSION || JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8")).version;
  const plugin = path.join(root, "dist", "runtime-packages", "controlled-instance", "opencode-story-plugin.mjs");
  run(process.execPath, [
    "scripts/rust-controlled-instance-artifact.mjs",
    "build",
    "--version", version,
    "--platform", "linux",
    "--archs", "x64,arm64",
    "--plugin", plugin,
    "--package-dir", path.join(root, "release", "rust-controlled-instance"),
    "--binaries-dir", path.join(root, "release", "rust-controlled-instance-binaries"),
    "--static-dir", path.join(root, "packages", "controlled-instance-ui", "dist"),
    "--output", path.join(root, "release", "runtime-artifacts"),
  ]);
}
run(process.execPath, ["scripts/prepare-runtime-packages.mjs", ...(target ? [target] : [])]);
run(process.execPath, ["scripts/check-runtime-packages.mjs", ...(target ? [target] : [])]);

if (shouldPack) {
  const artifactDir = path.join(root, "release", "npm", "artifacts");
  fs.mkdirSync(artifactDir, { recursive: true });
  for (const name of selected) {
    const prefix = runtimePackages[name].packageName.replace(/^@/, "").replace("/", "-");
    for (const entry of fs.readdirSync(artifactDir)) {
      if (entry.startsWith(`${prefix}-`) && entry.endsWith(".tgz")) {
        fs.rmSync(path.join(artifactDir, entry));
      }
    }
    run("npm", ["pack", "--pack-destination", artifactDir, path.join(root, "release", "npm", name)], {
      env: { ...process.env, npm_config_cache: npmCache },
    });
    const version = JSON.parse(fs.readFileSync(path.join(root, "release", "npm", name, "package.json"), "utf8")).version;
    await verifyArchiveExecutables(name, runtimePackages[name], path.join(artifactDir, `${prefix}-${version}.tgz`));
  }
}

#!/usr/bin/env node

import crypto from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Argument, Command } from "commander";
import { checkGitHelper } from "./runtime-git-helper.mjs";
import { runtimePackages, resolveControlledInstanceImplementation, selectRuntimePackages } from "../runtime-packages.config.mjs";
import { installedDependencyManifests, materializeInstalledDependencies } from "./runtime-dependency-versions.mjs";
import { checkControlledInstanceArtifact } from "./controlled-instance-artifact-check.mjs";
import { resolveManagedAppVersions } from "./managed-app-versions.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const rootPackage = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
const managedAppVersions = resolveManagedAppVersions(process.env);
const program = new Command()
  .name("check-runtime-packages")
  .description("Validate assembled TaskHandoff runtime npm packages.")
  .addArgument(new Argument("[target]", "check one runtime package").choices(Object.keys(runtimePackages)))
  .parse(process.argv);
const [requestedTarget] = program.processedArgs;
const selectedNames = new Set(selectRuntimePackages(requestedTarget));
const selected = Object.entries(runtimePackages).filter(([name]) => selectedNames.has(name));
const controlPlaneDatabaseDependencies = ["drizzle-orm", "pg"];
const controlPlaneDatabasePayloadPatterns = [
  /require\(["']pg["']\)/,
  /require\(["']node:sqlite["']\)/,
  /cp_migration_ledger/,
];

function assertNoControlPlaneDatabasePayload(label, manifest, outputs) {
  for (const dependency of controlPlaneDatabaseDependencies) {
    if (manifest.dependencies?.[dependency] || manifest.optionalDependencies?.[dependency]) {
      throw new Error(`${label} must not depend on Control Plane database package ${dependency}.`);
    }
  }
  for (const [filename, content] of outputs) {
    if (controlPlaneDatabasePayloadPatterns.some((pattern) => pattern.test(content))) {
      throw new Error(`${label} contains Control Plane database code in ${filename}.`);
    }
  }
}

function nativeAddonPaths(directory, relative = "") {
  const addons = [];
  for (const entry of fs.readdirSync(path.join(directory, relative), { withFileTypes: true })) {
    const entryRelative = path.join(relative, entry.name);
    if (entry.isDirectory()) addons.push(...nativeAddonPaths(directory, entryRelative));
    else if (entry.isFile() && entry.name.endsWith(".node")) addons.push(entryRelative);
  }
  return addons;
}

function assertNodeAgentDatabaseBoundary(packageDir, manifest, outputs) {
  if (!manifest.dependencies?.["drizzle-orm"] && !manifest.optionalDependencies?.["drizzle-orm"]) {
    throw new Error("node-agent runtime package must depend on drizzle-orm.");
  }
  for (const dependency of ["pg", "better-sqlite3", "sqlite3", "node-gyp"]) {
    if (manifest.dependencies?.[dependency] || manifest.optionalDependencies?.[dependency]) {
      throw new Error(`node-agent runtime package must not depend on ${dependency}.`);
    }
  }
  if (!outputs.some(([, content]) => /node:sqlite/.test(content))) {
    throw new Error("node-agent runtime package is missing its builtin node:sqlite integration.");
  }
  const unexpectedAddons = nativeAddonPaths(packageDir).filter((entry) =>
    !entry.split(path.sep).includes("node-pty"));
  if (unexpectedAddons.length) {
    throw new Error(`node-agent runtime package contains unexpected native addons: ${unexpectedAddons.join(", ")}.`);
  }
}

function assertNodeAgentGitProvisioningBoundary(packageDir) {
  checkGitHelper(path.join(packageDir, "docker"), resolveControlledInstanceImplementation());
}

function assertNodeAgentAssistantProfile(packageDir) {
  const profileDir = path.join(packageDir, "assistant-profile");
  const manifestPath = path.join(profileDir, "profile.json");
  if (!fs.existsSync(manifestPath)) throw new Error("node-agent package is missing its bundled assistant profile.");
  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  if (manifest.schemaVersion !== 1 || manifest.profileId !== "th-assistant") {
    throw new Error("node-agent bundled assistant profile has an invalid identity.");
  }
  const sha256 = (value) => crypto.createHash("sha256").update(value).digest("hex");
  const prompt = manifest.promptFiles.map((relative) => fs.readFileSync(path.join(profileDir, ...relative.split("/")), "utf8").replace(/\s+$/, "")).join("\n\n") + "\n";
  if (sha256(prompt) !== manifest.promptSha256) throw new Error("node-agent bundled assistant profile prompt digest is invalid.");
  for (const skill of manifest.skills) {
    const skillRoot = path.join(profileDir, ...skill.path.split("/"));
    if (!fs.existsSync(path.join(skillRoot, "SKILL.md"))) throw new Error(`node-agent bundled assistant skill is missing SKILL.md: ${skill.name}`);
    const walk = (directory, current = directory) => fs.readdirSync(current, { withFileTypes: true }).flatMap((entry) => {
      const absolute = path.join(current, entry.name);
      const stat = fs.lstatSync(absolute);
      if (stat.isSymbolicLink()) throw new Error(`node-agent bundled assistant skill contains a symbolic link: ${absolute}`);
      if (stat.isDirectory()) return walk(directory, absolute);
      if (!stat.isFile()) throw new Error(`node-agent bundled assistant skill contains an unsupported file: ${absolute}`);
      return [{ path: path.relative(directory, absolute).split(path.sep).join("/"), sha256: sha256(fs.readFileSync(absolute)) }];
    }).sort((left, right) => left.path < right.path ? -1 : left.path > right.path ? 1 : 0);
    if (sha256(JSON.stringify(walk(skillRoot))) !== skill.sha256) {
      throw new Error(`node-agent bundled assistant skill digest is invalid: ${skill.name}`);
    }
  }
}

async function assertNodeAgentKubernetesInstallation(packageDir, manifest) {
  const filePath = path.join(packageDir, "installation.json");
  if (!fs.existsSync(filePath)) {
    if (process.env.TASK_HANDOFF_KUBERNETES_INSTALLATION_FILE?.trim()) {
      throw new Error("control-plane package is missing its bundled Kubernetes installation descriptor.");
    }
    return;
  }
  if (!manifest.files?.includes("installation.json")) {
    throw new Error("control-plane package manifest must include installation.json.");
  }
  const { NodeAgentKubernetesInstallationSchema } = await import(
    pathToFileURL(path.join(root, "packages/protocol/src/node-agent-kubernetes-installation.ts")).href
  );
  const raw = JSON.parse(fs.readFileSync(filePath, "utf8"));
  const parsed = NodeAgentKubernetesInstallationSchema.parse(raw);
  if (JSON.stringify(raw) !== JSON.stringify(parsed)) {
    throw new Error("control-plane package installation descriptor contains fields outside the public schema.");
  }
}

async function checkEmbeddedControlledInstance(packageDir, name) {
  if (name !== "node-agent") return;
  const manifest = JSON.parse(fs.readFileSync(path.join(packageDir, "package.json"), "utf8"));
  await checkControlledInstanceArtifact(path.join(packageDir, "runtime-artifacts"), {
    version: manifest.version,
    implementation: resolveControlledInstanceImplementation(),
  });
}

async function availablePort() {
  const server = net.createServer();
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : undefined;
  await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  if (!port) throw new Error("Could not reserve a runtime smoke-test port.");
  return port;
}

async function waitForRuntimeHealth(child, url, name) {
  let output = "";
  child.stdout.on("data", (chunk) => { output += chunk; });
  child.stderr.on("data", (chunk) => { output += chunk; });
  let exited = false;
  child.once("exit", () => { exited = true; });
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline && !exited) {
    try {
      const response = await fetch(url);
      if (response.ok) return response.json();
    } catch {
      // The bundled runtime is still starting.
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`${name} bundled runtime health check failed:\n${output}`);
}

async function waitForChildExit(child, timeoutMs) {
  if (child.exitCode !== null || child.signalCode !== null) return true;
  return Promise.race([
    new Promise((resolve) => child.once("exit", () => resolve(true))),
    new Promise((resolve) => setTimeout(() => resolve(false), timeoutMs)),
  ]);
}

async function checkBundledRuntime(packageDir, manifest, name, definition) {
  if (name !== "control-plane" && name !== "node-agent") return;
  const port = await availablePort();
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), `task-handoff-${name}-runtime-check-`));
  const binPath = path.join(packageDir, manifest.bin[definition.binName]);
  const args = name === "control-plane"
    ? [binPath, "--host", "127.0.0.1", "--port", String(port), "--data-dir", tempDir, "--auth-mode", "disabled"]
    : [binPath, "--host", "127.0.0.1", "--port", String(port), "--data-dir", tempDir, "--connection-mode", "local-loopback"];
  const childEnv = { ...process.env, TMPDIR: tempDir };
  if (name === "control-plane") delete childEnv.TASK_HANDOFF_KUBERNETES_INSTALLATION_PATH;
  const child = spawn(process.execPath, args, {
    cwd: packageDir,
    env: childEnv,
    stdio: ["ignore", "pipe", "pipe"],
  });
  try {
    const route = name === "control-plane" ? "/api/health" : "/api/node-agent/health";
    const payload = await waitForRuntimeHealth(child, `http://127.0.0.1:${port}${route}`, name);
    const packageVersion = payload?.data?.build?.packageVersion;
    if (!packageVersion || packageVersion === "unknown" || packageVersion !== manifest.version) {
      throw new Error(`${name} bundled runtime reported package version ${JSON.stringify(packageVersion)}; expected ${manifest.version}.`);
    }
    if (name === "control-plane") {
      const installationFile = path.join(packageDir, "installation.json");
      if (fs.existsSync(installationFile)) {
        const response = await fetch(`http://127.0.0.1:${port}/api/node-agent-kubernetes-installation`);
        if (!response.ok) {
          throw new Error(`control-plane bundled Kubernetes installation endpoint failed (HTTP ${response.status}).`);
        }
        const payload = await response.json();
        const expected = JSON.parse(fs.readFileSync(installationFile, "utf8"));
        if (JSON.stringify(payload?.data) !== JSON.stringify(expected)) {
          throw new Error("control-plane bundled Kubernetes installation endpoint does not match installation.json.");
        }
      }
    }
    if (name === "node-agent") {
      const invite = spawnSync(process.execPath, [binPath, "invite", "--data-dir", tempDir, "--json"], {
        cwd: packageDir,
        encoding: "utf8",
      });
      if (invite.status !== 0) {
        throw new Error(`node-agent bundled invite command failed:\n${invite.stderr || invite.stdout}`);
      }
      const invitePayload = JSON.parse(invite.stdout);
      if (!invitePayload.nodeId || !invitePayload.joinToken || !invitePayload.expiresAt) {
        throw new Error(`node-agent bundled invite command returned an invalid payload: ${invite.stdout}`);
      }
    }
  } finally {
    child.kill("SIGTERM");
    if (!await waitForChildExit(child, 2_000)) {
      child.kill("SIGKILL");
      await waitForChildExit(child, 2_000);
    }
    // Node can still be flushing its compile cache when the child exits. Cleanup
    // is diagnostic support, not part of the runtime check, so retry briefly and
    // never turn a successful health check into a failed package build.
    try {
      fs.rmSync(tempDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    } catch (error) {
      console.warn(`Could not remove runtime check directory ${tempDir}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
}

function materializeHostNodePtyPrebuild(packageDir, manifest) {
  if (!manifest.bundledDependencies?.includes("node-pty")) return () => {};
  const targetName = `${process.platform}-${process.arch}`;
  const targetDir = path.join(packageDir, "node_modules", "node-pty", "prebuilds", targetName);
  if (fs.existsSync(targetDir)) return () => {};
  const manifestPath = installedDependencyManifests(root, { "node-pty": manifest.dependencies["node-pty"] })["node-pty"];
  const sourceDir = path.join(path.dirname(manifestPath), "prebuilds", targetName);
  if (!fs.existsSync(sourceDir)) throw new Error(`Installed node-pty does not provide the host smoke-test prebuild ${targetName}.`);
  fs.cpSync(sourceDir, targetDir, { recursive: true });
  return () => fs.rmSync(targetDir, { recursive: true, force: true });
}

for (const [name, definition] of selected) {
  const packageDir = path.join(root, "release", "npm", name);
  const manifest = JSON.parse(fs.readFileSync(path.join(packageDir, "package.json"), "utf8"));
  const isRustControlledInstance = name === "controlled-instance"
    && manifest.taskHandoffRuntime?.implementation === "rust";
  if (name === "controlled-instance"
    && isRustControlledInstance !== (resolveControlledInstanceImplementation() === "rust")) {
    throw new Error("Controlled-instance npm package does not match the selected implementation.");
  }
  if (manifest.name !== definition.packageName) {
    throw new Error(`${name} package name does not match its runtime definition.`);
  }
  if (manifest.license !== rootPackage.license) {
    throw new Error(`${name} package license must match the root package license.`);
  }
  if (manifest.homepage !== rootPackage.homepage) {
    throw new Error(`${name} package homepage must match the root package homepage.`);
  }
  if (JSON.stringify(manifest.repository) !== JSON.stringify(rootPackage.repository)) {
    throw new Error(`${name} package repository must match the root package repository.`);
  }
  if (!Array.isArray(manifest.keywords) || manifest.keywords.length === 0) {
    throw new Error(`${name} package must declare search keywords.`);
  }
  for (const legalFile of ["LICENSE", "NOTICE"]) {
    if (!fs.existsSync(path.join(packageDir, legalFile))) {
      throw new Error(`${name} package is missing ${legalFile}.`);
    }
  }
  const bundledNativeDependencies = isRustControlledInstance ? [] : (definition.bundledNativeDependencies || []);
  for (const dependency of bundledNativeDependencies) {
    if (!manifest.bundledDependencies?.includes(dependency)) {
      throw new Error(`${name} package must declare bundled native dependency ${dependency}.`);
    }
    if (dependency === "node-pty") {
      const bundledRoot = path.join(packageDir, "node_modules", "node-pty");
      const bundledManifest = JSON.parse(fs.readFileSync(path.join(bundledRoot, "package.json"), "utf8"));
      if (bundledManifest.scripts || bundledManifest.dependencies) {
        throw new Error(`${name} bundled node-pty must not retain install-time scripts or dependencies.`);
      }
      for (const target of ["linux-x64", "linux-arm64"]) {
        if (!fs.existsSync(path.join(bundledRoot, "prebuilds", target, "pty.node"))) {
          throw new Error(`${name} package is missing bundled node-pty prebuild ${target}.`);
        }
      }
    }
  }
  if (fs.existsSync(path.join(packageDir, "src"))) {
    throw new Error(`${name} package contains a source directory.`);
  }
  if (definition.uiDir && !fs.existsSync(path.join(packageDir, "ui", "index.html"))) {
    throw new Error(`${name} package is missing its built UI.`);
  }
  if (isRustControlledInstance) {
    if (Object.keys(manifest.dependencies || {}).length || Object.keys(manifest.optionalDependencies || {}).length) {
      throw new Error("Rust controlled-instance package must not declare Node dependencies.");
    }
    if (fs.existsSync(path.join(packageDir, "node_modules"))) {
      throw new Error("Rust controlled-instance package must not contain node_modules.");
    }
    if (!Array.isArray(manifest.taskHandoffRuntime.binaries) || !manifest.taskHandoffRuntime.binaries.length) {
      throw new Error("Rust controlled-instance package must declare its native binaries.");
    }
    for (const binary of manifest.taskHandoffRuntime.binaries) {
      const binaryPath = path.join(packageDir, binary.path);
      const stats = fs.statSync(binaryPath);
      if (!stats.isFile() || (stats.mode & 0o111) === 0) {
        throw new Error(`Rust controlled-instance binary is missing or not executable: ${binary.path}.`);
      }
    }
    const scripts = fs.readdirSync(path.join(packageDir, "dist"))
      .filter((entry) => /\.(?:c?js|mjs)$/.test(entry))
      .sort();
    const binScript = path.join(packageDir, "bin", "task-handoff-controlled-instance");
    if (!fs.existsSync(binScript)) {
      throw new Error("Rust controlled-instance package is missing its launcher ABI bin entrypoint.");
    }
    if (JSON.stringify(scripts) !== JSON.stringify(["controlled-instance-cli.js", "opencode-story-plugin.mjs"])) {
      throw new Error(`Rust controlled-instance package contains unapproved JavaScript: ${scripts.join(", ")}.`);
    }
  } else if (definition.input) {
    const runtimeOutputs = [];
    for (const entry of fs.readdirSync(path.join(packageDir, "dist"))) {
      if (!entry.endsWith(".js") && !entry.endsWith(".mjs")) continue;
      const content = fs.readFileSync(path.join(packageDir, "dist", entry), "utf8");
      runtimeOutputs.push([entry, content]);
      const lineCount = content.split("\n").length;
      if (content.length / lineCount < 500) {
        throw new Error(`${name} runtime output is not minified: dist/${entry}`);
      }
      const repositoryRequire = content.match(/require\(["'](?:\.\.\/)+(?:apps|packages|scripts)\//);
      if (repositoryRequire) {
        throw new Error(`${name} runtime output references repository source in dist/${entry}: ${repositoryRequire[0]}`);
      }
    }
    for (const dependency of definition.bundledDependencies || []) {
      if (manifest.dependencies?.[dependency]) {
        throw new Error(`${name} bundled dependency ${dependency} must not be declared as an external package dependency.`);
      }
      const escaped = dependency.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const externalRequire = new RegExp(`require\\(["']${escaped}(?:["'/])`);
      const externalOutput = runtimeOutputs.find(([, content]) => externalRequire.test(content));
      if (externalOutput) {
        throw new Error(`${name} runtime output keeps bundled dependency ${dependency} external in dist/${externalOutput[0]}.`);
      }
    }
    if (name === "controlled-instance") {
      assertNoControlPlaneDatabasePayload(`${name} runtime package`, manifest, runtimeOutputs);
    }
    if (name === "node-agent" || name === "controlled-instance") {
      const expectedVersion = managedAppVersions.thctl;
      const embedded = runtimeOutputs.some(([, content]) =>
        content.includes(JSON.stringify(expectedVersion)) || content.includes(`'${expectedVersion}'`));
      if (!embedded) {
        throw new Error(`${name} runtime output does not embed the managed thctl target version ${expectedVersion}.`);
      }
    }
    if (name === "node-agent") assertNodeAgentDatabaseBoundary(packageDir, manifest, runtimeOutputs);
  }
  await checkEmbeddedControlledInstance(packageDir, name);
  if (name === "node-agent") assertNodeAgentGitProvisioningBoundary(packageDir);
  if (name === "node-agent") assertNodeAgentAssistantProfile(packageDir);
  if (definition.bundledKubernetesInstallation) await assertNodeAgentKubernetesInstallation(packageDir, manifest);
  const binNames = Object.keys(manifest.bin);
  if (binNames.length !== 1 || binNames[0] !== definition.binName) {
    throw new Error(`${name} package must expose only the ${definition.binName} executable.`);
  }
  const binPath = path.join(packageDir, manifest.bin[definition.binName]);
  if (definition.updateWorkerInput) {
    const workerPath = path.join(packageDir, "bin", "task-handoff-node-update-worker");
    const workerSyntax = spawnSync(process.execPath, ["--check", workerPath], { cwd: root, encoding: "utf8" });
    if (workerSyntax.status !== 0) {
      throw new Error(`${name} update worker syntax check failed:\n${workerSyntax.stderr || workerSyntax.stdout}`);
    }
  }
  if (definition.aggregateDependencies) {
    const syntax = spawnSync(process.execPath, ["--check", binPath], { cwd: root, encoding: "utf8" });
    if (syntax.status !== 0) {
      throw new Error(`${name} package installer syntax check failed:\n${syntax.stderr || syntax.stdout}`);
    }
    const serverCliHelp = spawnSync(process.execPath, [binPath, "--help"], { cwd: root, encoding: "utf8" });
    if (serverCliHelp.status !== 0 || !serverCliHelp.stdout.includes("update")) {
      throw new Error(`${name} package CLI smoke test failed:\n${serverCliHelp.stderr || serverCliHelp.stdout}`);
    }
    if (definition.updateWorkerInput) {
      const workerPath = path.join(packageDir, "bin", "task-handoff-node-update-worker");
      const workerHelp = spawnSync(process.execPath, [workerPath, "--help"], { cwd: packageDir, encoding: "utf8" });
      if (workerHelp.status !== 0 || !workerHelp.stdout.includes("--job-file")) {
        throw new Error(`${name} update worker smoke test failed:\n${workerHelp.stderr || workerHelp.stdout}`);
      }
    }
    for (const dependency of definition.aggregateDependencies) {
      if (manifest.dependencies[dependency] !== manifest.version) {
        throw new Error(`${name} must depend on ${dependency} at the same version.`);
      }
    }
    continue;
  }
  const externalDependencies = Object.fromEntries(Object.entries(manifest.dependencies || {})
    .filter(([dependency]) => !manifest.bundledDependencies?.includes(dependency)));
  const removeInstalledDependencies = materializeInstalledDependencies(packageDir, root, externalDependencies);
  const removeHostNodePtyPrebuild = materializeHostNodePtyPrebuild(packageDir, manifest);
  try {
    const hostBinaryAvailable = !isRustControlledInstance
      || manifest.taskHandoffRuntime.binaries.some((binary) => binary.platform === process.platform && binary.arch === process.arch);
    if (hostBinaryAvailable) {
      const help = spawnSync(process.execPath, [binPath, "--help"], { cwd: packageDir, encoding: "utf8" });
      if (help.status !== 0 || !help.stdout.includes(definition.binName)) {
        throw new Error(`${name} package CLI smoke test failed:\n${help.stderr || help.stdout}`);
      }
    }
    if (definition.updateWorkerInput) {
      const workerPath = path.join(packageDir, "bin", "task-handoff-node-update-worker");
      const workerHelp = spawnSync(process.execPath, [workerPath, "--help"], { cwd: packageDir, encoding: "utf8" });
      if (workerHelp.status !== 0 || !workerHelp.stdout.includes("--job-file")) {
        throw new Error(`${name} update worker smoke test failed:\n${workerHelp.stderr || workerHelp.stdout}`);
      }
    }
    await checkBundledRuntime(packageDir, manifest, name, definition);
  } finally {
    removeHostNodePtyPrebuild();
    removeInstalledDependencies();
  }
}

console.log(`Checked ${selected.length} runtime package${selected.length === 1 ? "" : "s"}.`);

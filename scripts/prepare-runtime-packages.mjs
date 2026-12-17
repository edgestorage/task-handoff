#!/usr/bin/env node

import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Argument, Command } from "commander";
import { runtimePackages, resolveControlledInstanceImplementation, selectRuntimePackages } from "../runtime-packages.config.mjs";
import { prepareGitHelper } from "./runtime-git-helper.mjs";
import { exactInstalledDependencies } from "./runtime-dependency-versions.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(import.meta.url);
const { resolveFeatureFlags } = require("../shared/feature-flags.cjs");
const builtinProjects = await import(pathToFileURL(path.join(root, "packages/node-agent/src/builtin-projects/assets.ts")).href);
const rootPackage = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
// Published runtime packages mirror the product entry points, so the root
// manifest is the single source for the homepage, repository, and issues URL.
for (const field of ["homepage", "repository", "bugs"]) {
  if (!rootPackage[field]) throw new Error(`Root package.json must define "${field}" so published runtime packages expose it.`);
}
const repositoryUrl = rootPackage.repository.url.replace(/^git\+/, "").replace(/\.git$/, "");
const readmeLinks = [
  "## Links",
  "",
  `- Documentation: ${rootPackage.homepage}`,
  `- Repository: ${repositoryUrl}`,
  `- Issues: ${rootPackage.bugs.url}`,
  "",
].join("\n");
const program = new Command()
  .name("prepare-runtime-packages")
  .description("Assemble built TaskHandoff runtime npm package directories.")
  .addArgument(new Argument("[target]", "prepare one runtime package").choices(Object.keys(runtimePackages)))
  .parse(process.argv);
const [requestedTarget] = program.processedArgs;
const selectedNames = new Set(selectRuntimePackages(requestedTarget));
const selected = Object.entries(runtimePackages).filter(([name]) => selectedNames.has(name));
const controlledInstanceImplementation = resolveControlledInstanceImplementation();

async function bundleNodeAgentKubernetesInstallation(packageDir) {
  const source = process.env.TASK_HANDOFF_KUBERNETES_INSTALLATION_FILE?.trim();
  if (!source) return;
  const sourcePath = path.resolve(root, source);
  if (!fs.existsSync(sourcePath) || !fs.statSync(sourcePath).isFile()) {
    throw new Error(`Kubernetes installation descriptor was not found: ${path.relative(root, sourcePath)}`);
  }
  const { NodeAgentKubernetesInstallationSchema } = await import(
    pathToFileURL(path.join(root, "packages/protocol/src/node-agent-kubernetes-installation.ts")).href
  );
  const descriptor = NodeAgentKubernetesInstallationSchema.parse(JSON.parse(fs.readFileSync(sourcePath, "utf8")));
  fs.writeFileSync(path.join(packageDir, "installation.json"), `${JSON.stringify(descriptor, null, 2)}\n`);
}

function copyBundledNodePty(packageDir) {
  const sourceDir = path.dirname(require.resolve("node-pty/package.json"));
  const sourceManifest = JSON.parse(fs.readFileSync(path.join(sourceDir, "package.json"), "utf8"));
  const targetDir = path.join(packageDir, "node_modules", "node-pty");
  const prebuildsDir = path.join(root, "release", "node-pty-prebuilds");
  const targets = ["linux-x64", "linux-arm64"];
  fs.mkdirSync(targetDir, { recursive: true });
  fs.cpSync(path.join(sourceDir, "lib"), path.join(targetDir, "lib"), { recursive: true });
  fs.copyFileSync(path.join(sourceDir, "LICENSE"), path.join(targetDir, "LICENSE"));
  for (const target of targets) {
    const nativeModule = path.join(prebuildsDir, target, "pty.node");
    if (!fs.existsSync(nativeModule)) throw new Error(`Bundled node-pty prebuild is missing: ${target}/pty.node`);
    const targetPrebuildDir = path.join(targetDir, "prebuilds", target);
    fs.mkdirSync(targetPrebuildDir, { recursive: true });
    fs.copyFileSync(nativeModule, path.join(targetPrebuildDir, "pty.node"));
  }
  fs.writeFileSync(path.join(targetDir, "package.json"), `${JSON.stringify({
    name: sourceManifest.name,
    version: sourceManifest.version,
    license: sourceManifest.license,
    main: sourceManifest.main,
  }, null, 2)}\n`);
}

function copyLinuxExecutable(source, destination) {
  const contents = fs.readFileSync(source, "utf8").replace(/\r\n?/g, "\n");
  fs.writeFileSync(destination, contents, { mode: 0o755 });
  fs.chmodSync(destination, 0o755);
}

for (const [name, definition] of selected) {
  const packageDir = path.join(root, "release", "npm", name);
  fs.rmSync(packageDir, { recursive: true, force: true });
  fs.mkdirSync(packageDir, { recursive: true });
  if (name === "controlled-instance" && controlledInstanceImplementation === "rust") {
    const sourceDir = path.resolve(root, definition.rustPackageDir);
    const sourceManifestPath = path.join(sourceDir, "package.json");
    if (!fs.existsSync(sourceManifestPath)) {
      throw new Error("Rust controlled-instance package is missing; build the Rust artifact first.");
    }
    const sourceManifest = JSON.parse(fs.readFileSync(sourceManifestPath, "utf8"));
    const version = process.env.TASK_HANDOFF_VERSION || rootPackage.version;
    if (sourceManifest.name !== definition.packageName || sourceManifest.version !== version) {
      throw new Error(`Rust controlled-instance package identity does not match ${definition.packageName}@${version}.`);
    }
    if (sourceManifest.taskHandoffRuntime?.implementation !== "rust") {
      throw new Error("Rust controlled-instance package is missing its runtime implementation marker.");
    }
    fs.cpSync(sourceDir, packageDir, { recursive: true });
    const readmePath = path.join(packageDir, "README.md");
    const readmeBody = fs.existsSync(readmePath)
      ? fs.readFileSync(readmePath, "utf8").replace(/\s+$/, "")
      : `# ${definition.packageName}\n\n${definition.description}`;
    fs.writeFileSync(readmePath, `${readmeBody}\n\n${readmeLinks}`);
    fs.copyFileSync(path.join(root, "LICENSE"), path.join(packageDir, "LICENSE"));
    fs.copyFileSync(path.join(root, "NOTICE"), path.join(packageDir, "NOTICE"));
    continue;
  }
  if (definition.input) {
    const builtDist = path.join(root, "dist", "runtime-packages", name);
    fs.cpSync(builtDist, path.join(packageDir, "dist"), { recursive: true });
    const entryPath = path.join(packageDir, "dist", definition.entryFile);
    if (!fs.existsSync(entryPath)) {
      throw new Error(`Runtime entry was not built: ${path.relative(root, entryPath)}`);
    }
  }

  if (definition.uiDir) {
    const uiSource = path.join(root, definition.uiDir);
    if (!fs.existsSync(path.join(uiSource, "index.html"))) {
      throw new Error(`Runtime UI was not built: ${definition.uiDir}`);
    }
    fs.cpSync(uiSource, path.join(packageDir, "ui"), { recursive: true });
  }

  for (const asset of definition.assets || []) {
    const destination = path.join(packageDir, asset.target);
    fs.mkdirSync(path.dirname(destination), { recursive: true });
    if (asset.executable) copyLinuxExecutable(path.join(root, asset.source), destination);
    else fs.copyFileSync(path.join(root, asset.source), destination);
  }
  if (definition.bundledKubernetesInstallation) await bundleNodeAgentKubernetesInstallation(packageDir);

  const binDir = path.join(packageDir, "bin");
  fs.mkdirSync(binDir, { recursive: true });
  const bin = {};
  if (definition.aggregateDependencies) {
    const runtimeCliPath = path.join(binDir, definition.binName);
    fs.writeFileSync(runtimeCliPath, `#!/usr/bin/env node\nrequire("../dist/${definition.entryFile}");\n`, { mode: 0o755 });
    bin[definition.binName] = `bin/${definition.binName}`;
    const wrapperPath = path.join(binDir, "task-handoff-install-server");
    copyLinuxExecutable(path.join(root, "scripts", "install-server-package.cjs"), wrapperPath);
    const serviceInstallerPath = path.join(binDir, "task-handoff-install-server-services");
    copyLinuxExecutable(path.join(root, "scripts", "install-server-services.sh"), serviceInstallerPath);
  } else {
    const wrapperPath = path.join(binDir, definition.binName);
    const bundledRuntimeBootstrap = name === "node-agent"
      ? 'process.env.TASK_HANDOFF_BUNDLED_RUNTIME_DIR ||= require("node:path").join(__dirname, "..", "runtime-artifacts");\nprocess.env.TASK_HANDOFF_ASSISTANT_PROFILE_DIR ||= require("node:path").join(__dirname, "..", "assistant-profile");\n'
      : "";
    fs.writeFileSync(wrapperPath, `#!/usr/bin/env node\n${bundledRuntimeBootstrap}require("../dist/${definition.entryFile}");\n`, { mode: 0o755 });
    bin[definition.binName] = `bin/${definition.binName}`;
  }
  if (definition.updateWorkerInput) {
    const updateWorkerPath = path.join(binDir, "task-handoff-node-update-worker");
    fs.writeFileSync(updateWorkerPath, `#!/usr/bin/env node\nrequire("../dist/${definition.updateWorkerEntryFile}");\n`, { mode: 0o755 });
  }
  if (name === "node-agent") {
    const dockerAssetsDir = path.join(packageDir, "docker");
    fs.mkdirSync(dockerAssetsDir, { recursive: true });
    for (const asset of ["entrypoint.sh", "instance-launcher.sh", "instance-launcher.mjs", "js-runtime.sh", "node-agent-unix-proxy.mjs", "private-config.mjs", "runtime-installer.mjs", "git-provision.sh"]) {
      copyLinuxExecutable(path.join(root, "docker", asset), path.join(dockerAssetsDir, asset));
    }
    prepareGitHelper({
      implementation: controlledInstanceImplementation,
      dockerDir: dockerAssetsDir,
      nodeHelper: path.join(packageDir, "dist", "git-provisioning-helper.js"),
      binariesDir: path.join(root, "release", "rust-controlled-instance-binaries"),
    });
    fs.rmSync(path.join(packageDir, "dist", "git-provisioning-helper.js"), { force: true });
    // Built-in project content is materialized on the host, so it ships with the
    // node agent package and is verified at startup against its manifest digest.
    // The `builtinProjects` feature flag owns whether the feature ships at all:
    // without it the package carries no catalog and the node agent offers no
    // built-in folder.
    const builtinProjectsDir = path.join(packageDir, "builtin-projects");
    fs.rmSync(builtinProjectsDir, { recursive: true, force: true });
    if (resolveFeatureFlags().builtinProjects) {
      const builtinProjectsSource = path.join(root, "builtin-projects");
      if (!builtinProjects.holdsBuiltinProjects(builtinProjectsSource)) {
        throw new Error("Built-in projects are enabled but no project was materialized; run node scripts/sync-builtin-projects.mjs first.");
      }
      fs.cpSync(builtinProjectsSource, builtinProjectsDir, { recursive: true });
    }
    const assistantProfileDir = path.join(packageDir, "assistant-profile");
    fs.rmSync(assistantProfileDir, { recursive: true, force: true });
    fs.cpSync(path.join(root, "packages", "node-agent", "assistant-profile"), assistantProfileDir, { recursive: true });
    // The bundled profile is the offline baseline. Remote profile releases never
    // replace this directory; the node agent installs verified updates into the
    // assistant workspace and keeps the package copy as rollback/fallback.
    const bundledRuntimeDir = path.join(packageDir, "runtime-artifacts");
    fs.rmSync(bundledRuntimeDir, { recursive: true, force: true });
    const runtimeArtifactSource = path.join(root, "release", "runtime-artifacts");
    const runtimeVersion = process.env.TASK_HANDOFF_VERSION || rootPackage.version;
    const runtimeStem = `controlled-instance-runtime-${runtimeVersion}-linux-universal`;
    const runtimeFiles = [`${runtimeStem}.tar.gz`, `${runtimeStem}.manifest.json`, `${runtimeStem}.tar.gz.sha256`];
    if (runtimeFiles.every((file) => fs.existsSync(path.join(runtimeArtifactSource, file)))) {
      fs.mkdirSync(bundledRuntimeDir, { recursive: true });
      for (const file of runtimeFiles) fs.copyFileSync(path.join(runtimeArtifactSource, file), path.join(bundledRuntimeDir, file));
    }
  }
  const manifest = {
    name: definition.packageName,
    version: process.env.TASK_HANDOFF_VERSION || rootPackage.version,
    description: definition.description,
    repository: rootPackage.repository,
    license: rootPackage.license,
    homepage: rootPackage.homepage,
    repository: rootPackage.repository,
    bugs: rootPackage.bugs,
    keywords: definition.keywords,
    type: "commonjs",
    bin,
    files: [
      "bin",
      ...(definition.input ? ["dist"] : []),
      ...(definition.uiDir ? ["ui"] : []),
      ...new Set((definition.assets || []).map((asset) => asset.target.split("/")[0])),
      ...(definition.bundledKubernetesInstallation && fs.existsSync(path.join(packageDir, "installation.json")) ? ["installation.json"] : []),
      ...(name === "node-agent" ? ["docker"] : []),
      ...(name === "node-agent" && fs.existsSync(path.join(packageDir, "builtin-projects")) ? ["builtin-projects"] : []),
      ...(name === "node-agent" && fs.existsSync(path.join(packageDir, "runtime-artifacts")) ? ["runtime-artifacts"] : []),
      ...(name === "node-agent" && fs.existsSync(path.join(packageDir, "assistant-profile")) ? ["assistant-profile"] : []),
      "README.md",
      "LICENSE",
      "NOTICE",
    ],
    engines: rootPackage.engines,
    dependencies: definition.aggregateDependencies
      ? Object.fromEntries(definition.aggregateDependencies.map((dependency) => [dependency, process.env.TASK_HANDOFF_VERSION || rootPackage.version]))
      : exactInstalledDependencies(root, definition.dependencies),
    ...(definition.bundledNativeDependencies?.length ? { bundledDependencies: definition.bundledNativeDependencies } : {}),
    publishConfig: { access: "public" },
  };
  fs.writeFileSync(path.join(packageDir, "package.json"), `${JSON.stringify(manifest, null, 2)}\n`);
  if (definition.bundledNativeDependencies?.includes("node-pty")) copyBundledNodePty(packageDir);
  const readmeBody = definition.readmeFile
    ? fs.readFileSync(path.join(root, definition.readmeFile), "utf8")
    : definition.aggregateDependencies
      ? `# ${definition.packageName}\n\n${definition.description} Installing it installs the control plane, node agent, and controlled instance runtimes at the same version. Run \`task-handoff install\` as root to create and start the systemd services.\n`
      : `# ${definition.packageName}\n\n${definition.description} This package contains compiled JavaScript${definition.uiDir ? " and built Web UI assets" : ""}; it does not contain monorepo source code.\n`;
  // Every npm page carries the product entry points, including the readme views
  // that render before the manifest metadata.
  const readme = `${readmeBody.replace(/\s+$/, "")}\n\n${readmeLinks}`;
  fs.writeFileSync(path.join(packageDir, "README.md"), readme);
  fs.copyFileSync(path.join(root, "LICENSE"), path.join(packageDir, "LICENSE"));
  fs.copyFileSync(path.join(root, "NOTICE"), path.join(packageDir, "NOTICE"));
}

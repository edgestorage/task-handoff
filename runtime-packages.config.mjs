import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.dirname(fileURLToPath(import.meta.url));
const rootPackage = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8"));
const workspacePackages = new Map();

for (const workspaceDir of ["apps", "packages"]) {
  for (const entry of readdirSync(path.join(root, workspaceDir), { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const manifestPath = path.join(root, workspaceDir, entry.name, "package.json");
    try {
      const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
      workspacePackages.set(manifest.name, manifest);
    } catch (error) {
      if (error?.code !== "ENOENT") throw error;
    }
  }
}

function runtimeDependencies(workspaceRoots, extraNames = [], bundledNames = [], excludedNames = []) {
  const dependencies = new Map();
  const pending = [...workspaceRoots];
  const visited = new Set();
  while (pending.length) {
    const name = pending.pop();
    if (visited.has(name)) continue;
    visited.add(name);
    const manifest = workspacePackages.get(name);
    if (!manifest) throw new Error(`Unknown runtime workspace dependency: ${name}`);
    for (const [dependency, version] of Object.entries(manifest.dependencies || {})) {
      if (workspacePackages.has(dependency)) {
        pending.push(dependency);
      } else {
        dependencies.set(dependency, version);
      }
    }
  }
  for (const name of extraNames) {
    const version = rootPackage.dependencies[name];
    if (!version) throw new Error(`Runtime dependency ${name} is not declared in the root package.json.`);
    dependencies.set(name, version);
  }
  for (const name of bundledNames) {
    if (!dependencies.delete(name)) {
      throw new Error(`Bundled runtime dependency ${name} is not reachable from the runtime workspace dependencies.`);
    }
  }
  for (const name of excludedNames) dependencies.delete(name);
  return Object.fromEntries([...dependencies].sort(([left], [right]) => left.localeCompare(right)));
}

const bundledControlPlaneDependencies = ["@fastify/compress"];

export function resolveControlledInstanceImplementation(environment = process.env) {
  const implementation = environment.TASK_HANDOFF_CONTROLLED_INSTANCE_IMPLEMENTATION
    ?? runtimePackages["controlled-instance"].implementation;
  if (!["node", "rust"].includes(implementation)) {
    throw new Error("TASK_HANDOFF_CONTROLLED_INSTANCE_IMPLEMENTATION must be rust or node.");
  }
  return implementation;
}

export const runtimePackages = {
  server: {
    packageName: "@task-handoff/server",
    description: "Complete TaskHandoff server package.",
    keywords: ["task-handoff", "server", "self-hosted", "installer", "systemd", "control-plane", "ai-agents", "agent-orchestration"],
    input: "apps/cli/src/runtime/server.ts",
    entryFile: "server-cli.js",
    updateWorkerInput: "scripts/node-update-worker.cts",
    updateWorkerEntryFile: "node-update-worker.js",
    binName: "task-handoff",
    dependencies: {},
    aggregateDependencies: [
      "@task-handoff/control-plane",
      "@task-handoff/node-agent",
      "@task-handoff/controlled-instance",
    ],
  },
  "control-plane": {
    packageName: "@task-handoff/control-plane",
    description: "Prebuilt TaskHandoff control plane runtime.",
    keywords: ["task-handoff", "control-plane", "server", "web-ui", "ai-agents", "agent-orchestration"],
    input: "apps/cli/src/runtime/control-plane.ts",
    entryFile: "cli.js",
    binName: "task-handoff-control-plane",
    bundledKubernetesInstallation: true,
    uiDir: "packages/control-plane-ui/dist",
    assets: [{ source: "scripts/install-node-agent.sh", target: "dist/install-node-agent.sh", executable: true }],
    // Pure JavaScript compression support belongs in the portable runtime bundle.
    // Keeping it out of the external dependency set lets Control Plane-only updates
    // reuse an existing installation even when compression is introduced.
    bundledDependencies: bundledControlPlaneDependencies,
    bundledNativeDependencies: ["node-pty"],
    dependencies: runtimeDependencies(
      ["@task-handoff/control-plane"],
      ["commander", "drizzle-orm", "pg"],
      bundledControlPlaneDependencies,
    ),
  },
  "node-agent": {
    packageName: "@task-handoff/node-agent",
    description: "Prebuilt TaskHandoff node agent runtime.",
    keywords: ["task-handoff", "node-agent", "docker", "runtime", "ai-agents", "agent-orchestration"],
    input: "apps/cli/src/runtime/node-agent.ts",
    entryFile: "cli.js",
    updateWorkerInput: "scripts/node-update-worker.cts",
    updateWorkerEntryFile: "node-update-worker.js",
    binName: "task-handoff-node-agent",
    standaloneInputs: [{
      input: "apps/cli/src/runtime/kubernetes-init.ts",
      entryFile: "kubernetes-init.js",
      implementation: "node",
    }, {
      input: "apps/cli/src/runtime/git-provisioning-helper.ts",
      entryFile: "git-provisioning-helper.js",
      implementation: "node",
    }],
    // Docker execution streams through the PTY command runner, so node-pty is
    // part of the runtime payload rather than a separately installed package.
    bundledNativeDependencies: ["node-pty"],
    dependencies: runtimeDependencies(
      ["@task-handoff/node-agent"],
      ["commander"],
      [],
      ["telegramify-markdown"],
    ),
  },
  thctl: {
    packageName: "@task-handoff/thctl",
    description: "TaskHandoff Control Plane command line client.",
    keywords: ["task-handoff", "thctl", "cli", "command-line", "control-plane", "ai-agents"],
    input: "apps/thctl/src/bin.ts",
    entryFile: "thctl.js",
    binName: "thctl",
    readmeFile: "apps/thctl/README.md",
    // The workspace client/protocol/core modules are inlined into the minified
    // CLI bundle; only the CLI runtime libraries stay external. Deriving the
    // external set from the whole workspace closure would declare unrelated core
    // libraries (cron parsing, chat rendering, atomic writes) as CLI dependencies.
    dependencies: runtimeDependencies(["@task-handoff/control-plane-client"], ["commander", "semver", "ws"]),
  },
  "controlled-instance": {
    packageName: "@task-handoff/controlled-instance",
    description: "Prebuilt TaskHandoff controlled instance runtime.",
    keywords: ["task-handoff", "controlled-instance", "sandbox", "runtime", "ai-agents", "agent-orchestration"],
    // Node remains the deployable runtime by default. Set
    // TASK_HANDOFF_CONTROLLED_INSTANCE_IMPLEMENTATION=rust to select the Rust
    // implementation for runtime builds and packages.
    implementation: "node",
    rustPackageDir: "release/rust-controlled-instance",
    input: "apps/controlled-instance-image/src/cli.ts",
    entryFile: "controlled-instance-cli.js",
    standaloneInputs: [{
      input: "packages/controlled-instance/src/opencode-story-plugin.ts",
      entryFile: "opencode-story-plugin.mjs",
      format: "es",
    }],
    binName: "task-handoff-controlled-instance",
    uiDir: "packages/controlled-instance-ui/dist",
    bundledNativeDependencies: ["node-pty"],
    // The controlled-instance application is shipped by node-agent as one
    // portable bundle. Rollup owns the JavaScript graph and the release package
    // carries node-pty prebuilds for the supported Linux targets, so the artifact
    // does not carry a workspace-wide pnpm virtual store.
    dependencies: {
      "node-pty": rootPackage.dependencies["node-pty"],
    },
  },
};

export function selectRuntimePackages(target, environment = process.env) {
  const excludedNames = new Set(
    String(environment.TASK_HANDOFF_RUNTIME_PACKAGE_EXCLUDES || "")
      .split(",")
      .map((name) => name.trim())
      .filter(Boolean),
  );
  for (const name of excludedNames) {
    if (!runtimePackages[name]) throw new Error(`Unknown excluded runtime package: ${name}`);
  }
  if (target) {
    if (!runtimePackages[target]) throw new Error(`Unknown runtime package: ${target}`);
    if (excludedNames.has(target)) throw new Error(`Cannot build excluded runtime package: ${target}`);
    return [target];
  }
  const selected = Object.keys(runtimePackages).filter((name) => !excludedNames.has(name));
  if (!selected.length) throw new Error("No runtime packages were selected for build.");
  return selected;
}

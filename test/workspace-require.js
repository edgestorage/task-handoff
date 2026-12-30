const Module = require("node:module");
const fs = require("node:fs");
const path = require("node:path");

if (process.env.NODE_TEST_CONTEXT) require("./isolated-runtime-environment.js");

let registered = false;

function registerWorkspaceRequire(rootDir = path.resolve(__dirname, "..")) {
  if (registered) {
    return;
  }
  registered = true;
  const originalResolveFilename = Module._resolveFilename;
  const workspacePackageAliases = new Map([
    ["@task-handoff/ai-session-runtime", path.join(rootDir, "packages/ai-session-runtime")],
    ["@task-handoff/cloud-contracts", path.join(rootDir, "packages/cloud-contracts")],
    ["@task-handoff/core", path.join(rootDir, "packages/core")],
    ["@task-handoff/th-mini-app-protocol", path.join(rootDir, "packages/th-mini-app-protocol")],
    ["@task-handoff/th-mini-app-runtime", path.join(rootDir, "packages/th-mini-app-runtime")],
    ["@task-handoff/th-mini-app-sdk", path.join(rootDir, "packages/th-mini-app-sdk")],
    ["@task-handoff/protocol", path.join(rootDir, "packages/protocol")],
  ]);
  const exportsCache = new Map();
  const packageExports = (packageDir) => {
    if (!exportsCache.has(packageDir)) {
      const manifest = JSON.parse(fs.readFileSync(path.join(packageDir, "package.json"), "utf8"));
      exportsCache.set(packageDir, manifest.exports || {});
    }
    return exportsCache.get(packageDir);
  };
  const resolveExport = (packageDir, subpath) => {
    const entry = packageExports(packageDir)[subpath === "" ? "." : `./${subpath}`];
    const target = typeof entry === "string"
      ? entry
      : entry && typeof entry === "object"
        ? entry.default || entry.types
        : undefined;
    return typeof target === "string" ? path.join(packageDir, target) : undefined;
  };
  Module._resolveFilename = function resolveWorkspacePackage(request, parent, isMain, options) {
    for (const [packageName, packageDir] of workspacePackageAliases) {
      if (request !== packageName && !request.startsWith(`${packageName}/`)) continue;
      const subpath = request === packageName ? "" : request.slice(packageName.length + 1);
      const exported = resolveExport(packageDir, subpath);
      if (exported) return exported;
      return path.join(packageDir, "src", `${subpath || "index"}.ts`);
    }
    return originalResolveFilename.call(this, request, parent, isMain, options);
  };
}

module.exports = { registerWorkspaceRequire };

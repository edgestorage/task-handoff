const fs = require("node:fs");
const ts = require("typescript");
const Fastify = require("fastify");
const { registerWorkspaceRequire } = require("../workspace-require.js");

registerWorkspaceRequire();
require.extensions[".ts"] = (module, filename) => {
  const output = ts.transpileModule(fs.readFileSync(filename, "utf8"), {
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.CommonJS,
      esModuleInterop: true,
      allowSyntheticDefaultImports: true,
    },
    fileName: filename,
  });
  module._compile(output.outputText, filename);
};

const { MiniAppPackageStore } = require("../../packages/controlled-instance/src/mini-apps/package-store.ts");
const { registerMiniAppRoutes } = require("../../packages/controlled-instance/src/web/mini-app-routes.ts");

function createMiniAppInstanceApp(options) {
  const store = new MiniAppPackageStore(options.packageRoot);
  const app = Fastify({ logger: false });
  registerMiniAppRoutes(app, store, {
    workspaceRoots: [options.workspaceRoot],
    bridge: {
      ...options.bridge,
      instanceId: options.instanceId,
      workspaceRoot: options.workspaceRoot,
    },
  });
  return { app, store };
}

module.exports = { createMiniAppInstanceApp };

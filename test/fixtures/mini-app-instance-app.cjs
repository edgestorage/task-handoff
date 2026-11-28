const fs = require("node:fs");
const path = require("node:path");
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
const { MiniAppBridgeController } = require("../../packages/controlled-instance/src/mini-apps/bridge.ts");
const { registerMiniAppRoutes } = require("../../packages/controlled-instance/src/web/mini-app-routes.ts");
const {
  LocalExecutionProvider,
  MiniAppProviderRegistry,
  MiniAppRuntime,
  NodeExecutorAdapter,
} = require("../../packages/mini-app-runtime/src/index.ts");

async function createMiniAppInstanceApp(options) {
  const store = new MiniAppPackageStore(options.packageRoot);
  const executor = await NodeExecutorAdapter.create({ nodeExecutable: process.execPath });
  const runtime = new MiniAppRuntime({
    providers: new MiniAppProviderRegistry().register(new LocalExecutionProvider({ executors: [executor] })),
  });
  const bridge = new MiniAppBridgeController({
    ...options.bridge,
    instanceId: options.instanceId,
    store,
    runtime,
    workspaceRoot: options.workspaceRoot,
    dataRoot: options.dataRoot || path.join(path.dirname(options.packageRoot), "mini-app-data"),
  });
  const app = Fastify({ logger: false });
  registerMiniAppRoutes(app, store, {
    enabled: true,
    workspaceRoots: [options.workspaceRoot],
    bridge,
  });
  return { app, store, runtime, bridge };
}

module.exports = { createMiniAppInstanceApp };

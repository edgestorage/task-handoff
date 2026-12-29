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

const { ThMiniAppPackageStore } = require("../../packages/controlled-instance/src/th-mini-apps/package-store.ts");
const { ThMiniAppBridgeController } = require("../../packages/controlled-instance/src/th-mini-apps/bridge.ts");
const { registerThMiniAppRoutes } = require("../../packages/controlled-instance/src/web/th-mini-app-routes.ts");
const {
  LocalExecutionProvider,
  ThMiniAppProviderRegistry,
  ThMiniAppRuntime,
  NodeExecutorAdapter,
} = require("../../packages/th-mini-app-runtime/src/index.ts");

async function createThMiniAppInstanceApp(options) {
  const store = new ThMiniAppPackageStore(options.packageRoot);
  const executor = await NodeExecutorAdapter.create({ nodeExecutable: process.execPath });
  const runtime = new ThMiniAppRuntime({
    providers: new ThMiniAppProviderRegistry().register(new LocalExecutionProvider({ executors: [executor] })),
  });
  const bridge = new ThMiniAppBridgeController({
    ...options.bridge,
    instanceId: options.instanceId,
    store,
    runtime,
    workspaceRoot: options.workspaceRoot,
    dataRoot: options.dataRoot || path.join(path.dirname(options.packageRoot), "th-mini-app-data"),
  });
  const app = Fastify({ logger: false });
  registerThMiniAppRoutes(app, store, {
    enabled: true,
    workspaceRoots: [options.workspaceRoot],
    bridge,
  });
  return { app, store, runtime, bridge };
}

async function createThMiniAppStoreIngestApp(options) {
  const store = new ThMiniAppPackageStore(options.packageRoot);
  const app = Fastify({ logger: false });
  app.addContentTypeParser("application/gzip", (_request, payload, done) => done(null, payload));
  registerThMiniAppRoutes(app, store, {
    enabled: true,
    workspaceRoots: [],
  });
  return { app, store };
}

module.exports = { createThMiniAppInstanceApp, createThMiniAppStoreIngestApp };

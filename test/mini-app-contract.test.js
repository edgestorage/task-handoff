const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const ts = require("typescript");
const { registerWorkspaceRequire } = require("./workspace-require.js");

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

const { normalizeControlledInstanceCapabilities, supportsControlledInstanceMiniApps } = require("@task-handoff/protocol/control-plane");
const {
  MINI_APP_BRIDGE_CAPABILITY,
  MINI_APP_BRIDGE_FILE_MAX_BYTES,
  MINI_APP_BRIDGE_SESSION_TTL_MS,
  MINI_APP_OPENING_LEASE_TTL_MS,
  MINI_APP_SCRIPT_DEFAULT_MAX_OUTPUT_BYTES,
  MINI_APP_SCRIPT_DEFAULT_TIMEOUT_MS,
  MINI_APP_SCRIPT_MAX_CONCURRENT_RUNS,
  MINI_APP_SCRIPT_MAX_OUTPUT_BYTES,
  MINI_APP_SCRIPT_MAX_TIMEOUT_MS,
  MINI_APP_SCRIPT_RUN_RETENTION_MS,
  MiniAppChangeTypeSchema,
  MiniAppEventType,
  MiniAppPackageErrorCodeSchema,
  MiniAppSnapshotChangedEventSchema,
  MiniAppScriptRunErrorCodeSchema,
  MiniAppScriptRunStatusSchema,
  unsupportedMiniAppCapabilities,
} = require("@task-handoff/protocol/mini-app-internal");
const { eventTopic, normalizeEventEnvelope } = require("@task-handoff/protocol/events");
const { nodeAgentMigrations } = require("../packages/node-agent/src/persistence/migrations.ts");
const { MiniAppPackageStore } = require("../packages/controlled-instance/src/mini-apps/package-store.ts");

const root = path.resolve(__dirname, "..");
const contract = JSON.parse(fs.readFileSync(path.join(__dirname, "fixtures/mini-app-contracts/private-boundary.json"), "utf8"));

function sourceRoutes(relativePath) {
  const source = fs.readFileSync(path.join(root, relativePath), "utf8");
  const sourceFile = ts.createSourceFile(relativePath, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const routes = [];
  const visit = (node) => {
    if (ts.isCallExpression(node)
      && ts.isPropertyAccessExpression(node.expression)
      && ts.isIdentifier(node.expression.expression)
      && node.expression.expression.text === "app"
      && ["get", "post", "put", "patch", "delete"].includes(node.expression.name.text)
      && node.arguments[0]
      && ts.isStringLiteral(node.arguments[0])) {
      routes.push(`${node.expression.name.text.toUpperCase()} ${node.arguments[0].text}`);
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return routes.sort();
}

test("private mini-app route surfaces match the shared contract", () => {
  assert.deepEqual(
    sourceRoutes("packages/node-agent/src/mini-apps/routes.ts"),
    [...contract.routes.nodeAgentPrivate].sort(),
  );
  assert.deepEqual(
    sourceRoutes("packages/control-plane/src/control-plane/http/mini-app-routes.ts"),
    [...contract.routes.controlPlanePublic].sort(),
  );
  assert.deepEqual(
    sourceRoutes("packages/controlled-instance/src/web/mini-app-routes.ts"),
    [...contract.routes.controlledInstancePrivate].sort(),
  );
});

test("controlled-instance package storage keeps both artifacts private and content addressed", (t) => {
  const storageRoot = fs.mkdtempSync(path.join(os.tmpdir(), "task-handoff-mini-app-contract-"));
  t.after(() => fs.rmSync(storageRoot, { recursive: true, force: true }));
  const store = new MiniAppPackageStore(storageRoot);
  const fixtureRoot = path.join(__dirname, "fixtures/mini-app-packages");
  const prepared = store.prepareRevision({
    revision: 1,
    frontendDir: path.join(fixtureRoot, "frontend"),
    instanceDir: path.join(fixtureRoot, "instance"),
  });
  const frontendHash = prepared.frontend.ref.digest.slice("sha256:".length);
  const instanceHash = prepared.instance.ref.digest.slice("sha256:".length);
  const expectedPaths = [
    path.join(storageRoot, contract.storage.frontend.replace("<sha256-hex>", frontendHash)),
    path.join(storageRoot, contract.storage.instance.replace("<sha256-hex>", instanceHash)),
    path.join(storageRoot, contract.storage.frontendIndex.replace("<sha256-hex>", frontendHash)),
    path.join(storageRoot, contract.storage.instanceIndex.replace("<sha256-hex>", instanceHash)),
    path.join(storageRoot, contract.storage.staging),
  ];
  for (const expected of expectedPaths) assert.equal(fs.existsSync(expected), true, expected);
  assert.equal(JSON.stringify(prepared.appRevision).includes(storageRoot), false);
  assert.equal(fs.existsSync(path.join(storageRoot, "instance", frontendHash)), false);
  assert.equal(fs.existsSync(path.join(storageRoot, "frontend", instanceHash)), false);
});

test("v0.0.62 compatibility contract preserves unrelated capability and migration behavior", () => {
  const oldCapabilities = contract.compatibility.oldCapabilities;
  const normalized = normalizeControlledInstanceCapabilities(oldCapabilities);
  assert.equal(normalized.features.tty, true);
  assert.equal(normalized.features.aiSessionNextInputSuggestion, true);
  assert.deepEqual(normalized.features.miniApps, unsupportedMiniAppCapabilities());
  assert.equal(supportsControlledInstanceMiniApps(oldCapabilities), false);
  assert.deepEqual(normalized.features.futureCapability, { enabled: true });
  const futureEvent = normalizeEventEnvelope(contract.compatibility.futureEvent);
  assert.equal(futureEvent.type, contract.compatibility.futureEvent.type);
  assert.equal(eventTopic(futureEvent.type), "system");
  const miniAppMigrations = nodeAgentMigrations.slice(-contract.compatibility.nodeAgentMigrations.length).map((migration) => migration.id);
  assert.deepEqual(miniAppMigrations, contract.compatibility.nodeAgentMigrations);
});

test("Bridge limits, opening leases, and event semantics stay frozen by the contract", () => {
  assert.equal(contract.bridge.sessionTtlMs, MINI_APP_BRIDGE_SESSION_TTL_MS);
  assert.equal(contract.bridge.fileMaxBytes, MINI_APP_BRIDGE_FILE_MAX_BYTES);
  assert.equal(contract.scripts.capability, MINI_APP_BRIDGE_CAPABILITY.ScriptExecute);
  assert.equal(contract.scripts.defaultTimeoutMs, MINI_APP_SCRIPT_DEFAULT_TIMEOUT_MS);
  assert.equal(contract.scripts.maxTimeoutMs, MINI_APP_SCRIPT_MAX_TIMEOUT_MS);
  assert.equal(contract.scripts.defaultMaxOutputBytes, MINI_APP_SCRIPT_DEFAULT_MAX_OUTPUT_BYTES);
  assert.equal(contract.scripts.maxOutputBytes, MINI_APP_SCRIPT_MAX_OUTPUT_BYTES);
  assert.equal(contract.scripts.maxConcurrentRuns, MINI_APP_SCRIPT_MAX_CONCURRENT_RUNS);
  assert.equal(contract.scripts.runRetentionMs, MINI_APP_SCRIPT_RUN_RETENTION_MS);
  assert.deepEqual(contract.scripts.statuses, MiniAppScriptRunStatusSchema.options);
  assert.deepEqual(contract.scripts.errorCodes, MiniAppScriptRunErrorCodeSchema.options);
  assert.equal(contract.concurrency.openingLeaseTtlMs, MINI_APP_OPENING_LEASE_TTL_MS);
  assert.equal(contract.notifications.changeEvent, MiniAppEventType.Changed);
  assert.deepEqual([...contract.errors.package].sort(), [...MiniAppPackageErrorCodeSchema.options].sort());
  assert.equal(eventTopic(contract.notifications.changeEvent), contract.notifications.topic);
  assert.equal(eventTopic(contract.notifications.snapshotEvent), contract.notifications.topic);
  assert.deepEqual(contract.notifications.changeTypes, MiniAppChangeTypeSchema.options);
  assert.deepEqual(
    MiniAppSnapshotChangedEventSchema.parse({
      type: contract.notifications.snapshotEvent,
      instanceId: "ins_0000000000000",
      revision: 7,
    }),
    {
      type: "mini-app.snapshot-changed",
      instanceId: "ins_0000000000000",
      revision: 7,
    },
  );
});

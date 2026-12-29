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

const { normalizeControlledInstanceCapabilities, supportsControlledInstanceThMiniApps } = require("@task-handoff/protocol/control-plane");
const {
  TH_MINI_APP_BRIDGE_SESSION_TTL_MS,
  TH_MINI_APP_OPENING_LEASE_TTL_MS,
  ThMiniAppBridgeCapabilitiesSchema,
  ThMiniAppChangeTypeSchema,
  ThMiniAppEventType,
  ThMiniAppPackageErrorCodeSchema,
  ThMiniAppSnapshotChangedEventSchema,
  unsupportedThMiniAppCapabilities,
} = require("@task-handoff/protocol/th-mini-app-internal");
const { eventTopic, normalizeEventEnvelope } = require("@task-handoff/protocol/events");
const { nodeAgentMigrations } = require("../packages/node-agent/src/persistence/migrations.ts");
const { ThMiniAppPackageStore } = require("../packages/controlled-instance/src/th-mini-apps/package-store.ts");

const root = path.resolve(__dirname, "..");
const contract = JSON.parse(fs.readFileSync(path.join(__dirname, "fixtures/th-mini-app-contracts/private-boundary.json"), "utf8"));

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

test("private th-mini-app route surfaces match the backend-only Bridge contract", () => {
  const nodeAgentPrivateRoutes = [
    ...sourceRoutes("packages/node-agent/src/th-mini-apps/routes.ts"),
    ...sourceRoutes("packages/node-agent/src/stories/routes.ts").filter((route) => route.includes("th-mini-app") || route.endsWith("/instance-agent-tools")),
  ].sort();
  assert.deepEqual(
    nodeAgentPrivateRoutes,
    [...contract.routes.nodeAgentPrivate].sort(),
  );
  assert.deepEqual(
    sourceRoutes("packages/control-plane/src/control-plane/http/th-mini-app-routes.ts"),
    [...contract.routes.controlPlanePublic].sort(),
  );
  assert.deepEqual(
    sourceRoutes("packages/controlled-instance/src/web/th-mini-app-routes.ts"),
    [...contract.routes.controlledInstancePrivate].sort(),
  );
});

test("controlled-instance package storage keeps frontend and backend artifacts private and content addressed", (t) => {
  const storageRoot = fs.mkdtempSync(path.join(os.tmpdir(), "task-handoff-th-mini-app-contract-"));
  t.after(() => fs.rmSync(storageRoot, { recursive: true, force: true }));
  const store = new ThMiniAppPackageStore(storageRoot);
  const fixtureRoot = path.join(__dirname, "fixtures/th-mini-app-packages");
  const prepared = store.prepareRevision({
    revision: 1,
    projectDir: fixtureRoot,
  });
  const manifestHash = prepared.manifestDigest.slice("sha256:".length);
  const frontendHash = prepared.frontend.ref.digest.slice("sha256:".length);
  const backendHash = prepared.backend.ref.digest.slice("sha256:".length);
  const expectedPaths = [
    path.join(storageRoot, contract.storage.manifests.replace("<sha256-hex>", manifestHash)),
    path.join(storageRoot, contract.storage.manifestIndex.replace("<sha256-hex>", manifestHash)),
    path.join(storageRoot, contract.storage.frontend.replace("<sha256-hex>", frontendHash)),
    path.join(storageRoot, contract.storage.backend.replace("<sha256-hex>", backendHash)),
    path.join(storageRoot, contract.storage.frontendIndex.replace("<sha256-hex>", frontendHash)),
    path.join(storageRoot, contract.storage.backendIndex.replace("<sha256-hex>", backendHash)),
    path.join(storageRoot, contract.storage.staging),
  ];
  for (const expected of expectedPaths) assert.equal(fs.existsSync(expected), true, expected);
  assert.equal(JSON.stringify(prepared.appRevision).includes(storageRoot), false);
  assert.equal(fs.existsSync(path.join(storageRoot, "backend", frontendHash)), false);
  assert.equal(fs.existsSync(path.join(storageRoot, "frontend", backendHash)), false);
  assert.deepEqual(prepared.appRevision.backend, prepared.backend.ref);
});

test("v0.0.62 compatibility contract preserves unrelated capability and migration behavior", () => {
  const oldCapabilities = contract.compatibility.oldCapabilities;
  const normalized = normalizeControlledInstanceCapabilities(oldCapabilities);
  assert.equal(normalized.features.tty, true);
  assert.equal(normalized.features.aiSessionNextInputSuggestion, true);
  assert.deepEqual(normalized.features.thMiniApps, unsupportedThMiniAppCapabilities());
  assert.equal(supportsControlledInstanceThMiniApps(oldCapabilities), false);
  assert.deepEqual(normalized.features.futureCapability, { enabled: true });
  const futureEvent = normalizeEventEnvelope(contract.compatibility.futureEvent);
  assert.equal(futureEvent.type, contract.compatibility.futureEvent.type);
  assert.equal(eventTopic(futureEvent.type), "system");
  const expectedMigrations = contract.compatibility.nodeAgentMigrations;
  const migrationIds = nodeAgentMigrations.map((migration) => migration.id);
  const firstMigration = migrationIds.indexOf(expectedMigrations[0]);
  assert.notEqual(firstMigration, -1);
  assert.deepEqual(migrationIds.slice(firstMigration, firstMigration + expectedMigrations.length), expectedMigrations);
});

test("Bridge limits, execution binding, opening leases, and event semantics stay frozen by the contract", () => {
  assert.equal(contract.bridge.sessionTtlMs, TH_MINI_APP_BRIDGE_SESSION_TTL_MS);
  assert.deepEqual(contract.bridge.capabilities, ThMiniAppBridgeCapabilitiesSchema.keyof().options);
  assert.equal(contract.bridge.backend.methodApi, "invoke(method, input)");
  assert.equal(contract.bridge.backend.artifactExposure, "none");
  assert.equal(contract.bridge.backend.providerResolution, "server-side");
  assert.equal(contract.bridge.backend.frontendFileAccess, "worker capability only");
  assert.deepEqual(contract.authorization.executionBinding, ["appId", "revision", "backendDigest", "providerId", "providerRef"]);
  assert.equal(contract.concurrency.openingLeaseTtlMs, TH_MINI_APP_OPENING_LEASE_TTL_MS);
  assert.equal(contract.notifications.changeEvent, ThMiniAppEventType.Changed);
  assert.deepEqual([...contract.errors.package].sort(), [...ThMiniAppPackageErrorCodeSchema.options].sort());
  assert.equal(eventTopic(contract.notifications.changeEvent), contract.notifications.topic);
  assert.equal(eventTopic(contract.notifications.snapshotEvent), contract.notifications.topic);
  assert.deepEqual(contract.notifications.changeTypes, ThMiniAppChangeTypeSchema.options);
  assert.deepEqual(
    ThMiniAppSnapshotChangedEventSchema.parse({
      type: contract.notifications.snapshotEvent,
      instanceId: "ins_0000000000000",
      revision: 7,
    }),
    {
      type: "th-mini-app.snapshot-changed",
      instanceId: "ins_0000000000000",
      revision: 7,
    },
  );
});

test("Bridge authorization cases cover only actor, revision, and session boundaries", () => {
  const expectedIds = [
    "actor-changed",
    "view-changed",
    "revision-changed",
    "frontend-digest-changed",
    "backend-digest-changed",
    "app-changed",
    "session-rebind",
    "session-expired",
  ];
  assert.deepEqual(contract.bridge.authorizationCases.map((entry) => entry.id), expectedIds);
  for (const entry of contract.bridge.authorizationCases) {
    assert.equal("filePath" in entry, false);
    assert.equal("aiSessionId" in entry, false);
  }
});

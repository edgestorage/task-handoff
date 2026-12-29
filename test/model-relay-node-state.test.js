const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");

const { createNodeAgentApp } = require("../packages/node-agent/src/index.ts");
const {
  NodeModelRelayResolver,
  deriveModelRelayRouteId,
  modelRelayRouteBaseUrl,
  modelRelayRoutePath,
  parseModelRelayRoutePathname,
} = require("../packages/node-agent/src/models/relay-routes.ts");
const { modelContentRevision } = require("../packages/protocol/src/control-plane.ts");

function tempDataDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "task-handoff-node-relay-"));
}

const DEFAULT_IMAGE_PRUNING = {
  enabled: false,
  triggerBodyBytes: 4 * 1024 * 1024,
  keepLatestImages: 4,
  maxInspectBytes: 32 * 1024 * 1024,
  onTooLarge: "reject",
};

function effectiveRelay(overrides = {}) {
  return {
    enabled: true,
    unknownModelPolicy: "passthrough",
    imagePruning: { ...DEFAULT_IMAGE_PRUNING },
    concurrency: { maxConcurrentRequests: 256, maxConcurrentRequestsPerInstance: 48 },
    source: "default",
    ...overrides,
  };
}

function persistedRelay(overrides = {}) {
  const relay = effectiveRelay(overrides);
  delete relay.source;
  if (!overrides.concurrency) delete relay.concurrency;
  return relay;
}

function request(app, method, url, payload) {
  return app.inject({
    method,
    url,
    headers: { authorization: "Bearer agent-secret" },
    ...(payload === undefined ? {} : { payload }),
  });
}

function modelInput(overrides = {}) {
  return {
    name: "Local Codex",
    endpoint: "https://example.test/v1",
    key: "local-secret-key",
    model: "gpt-test",
    app: "codex",
    enabled: true,
    order: 100,
    labels: {},
    ...overrides,
  };
}

function instancePayload(id, timestamp) {
  return {
    id,
    name: id,
    runtimeId: "runtime_local_docker",
    imageSelection: { imageId: "img_relay" },
    image: {
      id: "img_relay", origin: "custom", name: "Relay image", repository: "example/relay", tag: "latest",
      requestedReference: "example/relay:latest", pullPolicy: "if-not-present",
      capabilities: [], optionalApps: [], defaultEnv: {}, labels: {}, createdAt: timestamp, updatedAt: timestamp,
    },
    source: { type: "local-folder", path: "/tmp/relay" },
    sourceSnapshot: {},
    modelSelection: {},
  };
}

async function createInstance(app, id) {
  const timestamp = new Date().toISOString();
  const created = await request(app, "POST", "/api/node-agent/instances", instancePayload(id, timestamp));
  assert.equal(created.statusCode, 201);
  return app.nodeAgentState.requireInstance(id);
}

function markRelayCapable(app, id, protocols = ["openai-responses"]) {
  const instance = app.nodeAgentState.requireInstance(id);
  return app.nodeAgentState.controlledInstances.put({
    ...instance,
    capabilities: { features: { modelRelay: { protocols, streaming: true } } },
  });
}

function relaySettingsPayload(app, method, payload) {
  return request(app, method, "/api/node-agent/settings/model-relay", payload);
}

function assignPayload(modelEntityId, modelApp) {
  const legacy = modelApp === "claude" ? "claudeModelHash" : modelApp === "opencode" ? "opencodeModelHash" : "codexModelHash";
  return {
    modelSelection: { modelEntityIds: [modelEntityId], [legacy]: modelEntityId },
    modelEntityIds: [modelEntityId],
    [legacy]: modelEntityId,
  };
}

test("node relay settings default to on, persist across restart, and validate known writes", async (t) => {
  const dataDir = tempDataDir();
  let app = await createNodeAgentApp({ dataDir, logger: false, token: "agent-secret", nodeId: "node_relay_settings" });
  t.after(async () => app.close());

  const initial = await relaySettingsPayload(app, "GET");
  assert.equal(initial.statusCode, 200);
  assert.deepEqual(initial.json().data, effectiveRelay());
  const health = await request(app, "GET", "/api/node-agent/health");
  assert.equal(health.statusCode, 200, health.body);
  assert.equal(health.json().data.capabilities.managedModels.modelRelay.imagePruning, true);
  assert.equal(health.json().data.capabilities.managedModels.modelRelay.concurrency, true);
  assert.equal(fs.existsSync(path.join(dataDir, "runtime-settings.json")), true);

  for (const invalid of [{ enabled: "yes" }, { enabled: "true" }, {}]) {
    const rejected = await relaySettingsPayload(app, "PATCH", invalid);
    assert.equal(rejected.statusCode, 400, JSON.stringify(invalid));
    assert.equal(rejected.json().error.code, "VALIDATION_ERROR");
  }
  assert.deepEqual((await relaySettingsPayload(app, "GET")).json().data, effectiveRelay());

  const enabled = await relaySettingsPayload(app, "PATCH", { enabled: true, extra: 1 });
  assert.equal(enabled.statusCode, 200);
  assert.deepEqual(enabled.json().data, effectiveRelay({ source: "persisted" }));
  const stored = JSON.parse(fs.readFileSync(path.join(dataDir, "runtime-settings.json"), "utf8"));
  assert.deepEqual(stored.modelRelay, persistedRelay());
  assert.equal(typeof stored.externalListener.port, "number");
  assert.equal(app.nodeAgentState.modelRegistry.modelRelayEnabled(), true);

  await app.close();
  app = await createNodeAgentApp({ dataDir, logger: false, token: "agent-secret", nodeId: "node_relay_settings" });
  assert.deepEqual((await relaySettingsPayload(app, "GET")).json().data, effectiveRelay({ source: "persisted" }));
  assert.equal(app.nodeAgentState.modelRegistry.modelRelayEnabled(), true);

  const disabled = await relaySettingsPayload(app, "PATCH", { enabled: false });
  assert.deepEqual(disabled.json().data, effectiveRelay({ enabled: false, source: "persisted" }));
  assert.equal(app.nodeAgentState.modelRegistry.modelRelayEnabled(), false);
});

test("image pruning settings persist across restart and partial updates preserve the nested config", async (t) => {
  const dataDir = tempDataDir();
  const imagePruning = {
    enabled: true,
    triggerBodyBytes: 1024,
    keepLatestImages: 2,
    maxInspectBytes: 4096,
    onTooLarge: "passthrough",
  };
  let app = await createNodeAgentApp({ dataDir, logger: false, token: "agent-secret", nodeId: "node_image_pruning_settings" });
  t.after(async () => { if (!app.closed) await app.close(); });

  const configured = await relaySettingsPayload(app, "PATCH", { enabled: true, imagePruning });
  assert.equal(configured.statusCode, 200, configured.body);
  assert.deepEqual(configured.json().data, effectiveRelay({ source: "persisted", imagePruning }));
  assert.deepEqual(app.nodeAgentState.modelRelaySwitch.imagePruning(), imagePruning);

  await app.close();
  app = await createNodeAgentApp({ dataDir, logger: false, token: "agent-secret", nodeId: "node_image_pruning_settings" });
  assert.deepEqual((await relaySettingsPayload(app, "GET")).json().data, effectiveRelay({ source: "persisted", imagePruning }));

  const updatedWithoutImagePruning = await relaySettingsPayload(app, "PATCH", { enabled: true, unknownModelPolicy: "reject" });
  assert.equal(updatedWithoutImagePruning.statusCode, 200, updatedWithoutImagePruning.body);
  assert.deepEqual(
    updatedWithoutImagePruning.json().data,
    effectiveRelay({ source: "persisted", unknownModelPolicy: "reject", imagePruning }),
  );

  const invalid = await relaySettingsPayload(app, "PATCH", {
    enabled: true,
    imagePruning: { ...imagePruning, maxInspectBytes: imagePruning.triggerBodyBytes - 1 },
  });
  assert.equal(invalid.statusCode, 400, invalid.body);
  assert.equal(invalid.json().error.code, "VALIDATION_ERROR");
  assert.deepEqual(
    (await relaySettingsPayload(app, "GET")).json().data,
    effectiveRelay({ source: "persisted", unknownModelPolicy: "reject", imagePruning }),
  );
  const stored = JSON.parse(fs.readFileSync(path.join(dataDir, "runtime-settings.json"), "utf8"));
  assert.deepEqual(stored.modelRelay, persistedRelay({ unknownModelPolicy: "reject", imagePruning }));
});

test("node relay gate keeps mapped records writable and pins the switch only for relay consumers", async (t) => {
  const dataDir = tempDataDir();
  const app = await createNodeAgentApp({ dataDir, logger: false, token: "agent-secret", nodeId: "node_relay_gate" });
  t.after(async () => app.close());

  await createInstance(app, "inst_relay_plain");
  await createInstance(app, "inst_relay_ready");
  markRelayCapable(app, "inst_relay_ready");

  const mapped = await request(app, "POST", "/api/node-agent/models", modelInput({
    name: "Mapped Codex",
    key: "mapped-secret",
    modelNames: [{ name: "public-model", upstreamName: "upstream-model", order: 100 }],
    mappings: [{ name: "alias-model", upstreamName: "upstream-model", order: 200 }],
  }));
  assert.equal(mapped.statusCode, 201);
  const mappedId = mapped.json().data.id;
  assert.equal(mapped.json().data.modelNames[0].upstreamName, "upstream-model");
  assert.equal(mapped.json().data.revision, modelContentRevision({
    ...modelInput({ name: "Mapped Codex", key: "mapped-secret" }),
    model: "public-model",
    modelNames: [{ name: "public-model", upstreamName: "upstream-model", order: 100 }],
    mappings: [{ name: "alias-model", upstreamName: "upstream-model", order: 200 }],
    protocols: ["openai-responses"],
  }));

  // Neither the switch nor the instance relay capability gates a write: with
  // the relay off the assignment still stores and projects the direct catalog.
  // A display label that differs from the upstream identity is not a mapping,
  // so the direct projection still carries the entity and its upstream name.
  assert.equal((await relaySettingsPayload(app, "PATCH", { enabled: false })).statusCode, 200);
  const offAssignment = await request(app, "PUT", "/api/node-agent/instances/inst_relay_ready/model-assignment", assignPayload(mappedId, "codex"));
  assert.equal(offAssignment.statusCode, 200);
  const offCatalog = app.nodeAgentState.modelRegistry.privateCatalog("inst_relay_ready");
  assert.equal(offCatalog.protocolVersion, "2026-08-27");
  assert.deepEqual(offCatalog.entities.map((entity) => entity.id), [mappedId]);
  assert.equal(offCatalog.entities[0].modelNames[0].upstreamName, "upstream-model");

  assert.equal((await relaySettingsPayload(app, "PATCH", { enabled: true })).statusCode, 200);
  assert.equal(app.nodeAgentState.modelRegistry.privateCatalog("inst_relay_ready").entities.length, 1);
  // Instance relay support is not a write-time gate: a plain instance accepts
  // the assignment and projects the direct catalog without relay routes.
  const plainGate = await request(app, "PUT", "/api/node-agent/instances/inst_relay_plain/model-assignment", assignPayload(mappedId, "codex"));
  assert.equal(plainGate.statusCode, 200);
  assert.equal(app.nodeAgentState.modelRegistry.resolvedEnvironment("inst_relay_plain").TASK_HANDOFF_CODEX_MODEL, "upstream-model");
  assert.deepEqual(app.nodeAgentState.modelRegistry.privateCatalog("inst_relay_plain").entities.map((entity) => entity.id), [mappedId]);

  const assigned = await request(app, "PUT", "/api/node-agent/instances/inst_relay_ready/model-assignment", assignPayload(mappedId, "codex"));
  assert.equal(assigned.statusCode, 200);

  const refused = await relaySettingsPayload(app, "PATCH", { enabled: false });
  assert.equal(refused.statusCode, 409);
  assert.equal(refused.json().error.code, "NODE_MODEL_RELAY_IN_USE");
  // Only instances that actually consume relay routes and hold a request-name
  // rewrite pin the switch.
  assert.deepEqual(refused.json().error.details.instanceIds, ["inst_relay_ready"]);
  assert.deepEqual((await relaySettingsPayload(app, "GET")).json().data, effectiveRelay({ source: "persisted" }));

  // Editing an already assigned same-name entity into a distinct upstream
  // identity applies directly; the plain consumer still projects the catalog.
  const sameName = await request(app, "POST", "/api/node-agent/models", modelInput({ name: "Same name", key: "same-secret", model: "same-model" }));
  const sameNameId = sameName.json().data.id;
  assert.equal((await request(app, "PUT", "/api/node-agent/instances/inst_relay_plain/model-assignment", assignPayload(sameNameId, "codex"))).statusCode, 200);
  const promoted = await request(app, "PATCH", `/api/node-agent/models/${sameNameId}`, {
    modelNames: [{ name: "same-model", upstreamName: "elsewhere", order: 100 }],
  });
  assert.equal(promoted.statusCode, 200);
  assert.equal(app.nodeAgentState.modelRegistry.resolvedEnvironment("inst_relay_plain").TASK_HANDOFF_CODEX_MODEL, "elsewhere");

  // Same-name assignment stays allowed on a plain instance while relay is on.
  assert.equal((await request(app, "PUT", "/api/node-agent/instances/inst_relay_ready/model-assignment", { modelSelection: {} })).statusCode, 200);
  const closed = await relaySettingsPayload(app, "PATCH", { enabled: false });
  assert.equal(closed.statusCode, 200);
  assert.deepEqual(closed.json().data, effectiveRelay({ enabled: false, source: "persisted" }));
});

test("node relay routes are derived, fail closed, and resolve after restart without control-plane", async (t) => {
  const dataDir = tempDataDir();
  let app = await createNodeAgentApp({ dataDir, logger: false, token: "agent-secret", nodeId: "node_relay_routes" });
  t.after(async () => app.close());

  const instanceId = "inst_relay_routes";
  await createInstance(app, instanceId);
  markRelayCapable(app, instanceId);

  const mapped = await request(app, "POST", "/api/node-agent/models", modelInput({
    name: "Routed Codex",
    key: "routed-secret",
    modelNames: [{ name: "public-routed", upstreamName: "upstream-routed", order: 100 }],
  }));
  const mappedId = mapped.json().data.id;
  const routeId = deriveModelRelayRouteId(instanceId, mappedId, "openai-responses");
  assert.notEqual(routeId, deriveModelRelayRouteId(instanceId, mappedId, "anthropic-messages"));
  assert.notEqual(routeId, deriveModelRelayRouteId("inst_other", mappedId, "openai-responses"));
  assert.equal(
    modelRelayRoutePath(instanceId, mappedId, "openai-responses"),
    `/api/node-agent/model-relay/instances/${instanceId}/routes/${routeId}/v1`,
  );
  assert.equal(
    modelRelayRouteBaseUrl("http://host.docker.internal:8091/", instanceId, mappedId, "openai-responses"),
    `http://host.docker.internal:8091/api/node-agent/model-relay/instances/${instanceId}/routes/${routeId}/v1`,
  );
  assert.deepEqual(
    parseModelRelayRoutePathname(`${modelRelayRoutePath(instanceId, mappedId, "openai-responses")}/responses`),
    { instanceId, routeId, operationPath: "/responses" },
  );
  assert.equal(parseModelRelayRoutePathname("/api/node-agent/models"), undefined);
  // Malformed percent-encoding is not a relay route: it must not throw out of
  // the node-agent auth hook (an unhandled URIError would surface as a 500).
  assert.equal(parseModelRelayRoutePathname("/api/node-agent/model-relay/instances/%E0%A4%A/routes/rly_bad/v1/responses"), undefined);
  // The operation path stays encoded so adapters only ever see their allowlist.
  assert.equal(
    parseModelRelayRoutePathname(`${modelRelayRoutePath(instanceId, mappedId, "openai-responses")}/%2e%2e%2fadmin`)?.operationPath,
    "/%2e%2e%2fadmin",
  );

  const resolver = new NodeModelRelayResolver(app.nodeAgentState.modelRegistry);
  // The switch ships enabled, so turn it off to prove the resolver fails closed.
  assert.equal((await relaySettingsPayload(app, "PATCH", { enabled: false })).statusCode, 200);
  assert.throws(
    () => resolver.resolveRoute(instanceId, routeId),
    (error) => error.code === "MODEL_RELAY_DISABLED" && error.statusCode === 503,
  );

  assert.equal((await relaySettingsPayload(app, "PATCH", { enabled: true })).statusCode, 200);
  assert.equal((await request(app, "PUT", `/api/node-agent/instances/${instanceId}/model-assignment`, assignPayload(mappedId, "codex"))).statusCode, 200);

  const resolved = resolver.resolveRoute(instanceId, routeId);
  assert.equal(resolved.model.id, mappedId);
  assert.equal(resolved.protocol, "openai-responses");
  assert.equal(resolver.resolveUpstreamModelName(resolved.model, "public-routed"), "upstream-routed");
  // Default policy forwards an unmatched name verbatim.
  assert.equal(resolver.resolveUpstreamModelName(resolved.model, "gpt-test"), "gpt-test");
  assert.equal((await relaySettingsPayload(app, "PATCH", { enabled: true, unknownModelPolicy: "reject" })).statusCode, 200);
  assert.throws(
    () => resolver.resolveUpstreamModelName(resolved.model, "gpt-test"),
    (error) => error.code === "MODEL_RELAY_UNKNOWN_MODEL_NAME" && error.statusCode === 400,
  );
  assert.throws(
    () => resolver.resolveRoute(instanceId, deriveModelRelayRouteId(instanceId, "mdl_unknown", "openai-responses")),
    (error) => error.code === "MODEL_RELAY_ROUTE_NOT_FOUND" && error.statusCode === 404,
  );

  await app.close();
  // Restart without any control-plane contact: SQLite and runtime settings are
  // the only inputs for switch state, assignment and route resolution.
  app = await createNodeAgentApp({ dataDir, logger: false, token: "agent-secret", nodeId: "node_relay_routes" });
  const offlineResolver = new NodeModelRelayResolver(app.nodeAgentState.modelRegistry);
  assert.equal(offlineResolver.resolveRoute(instanceId, routeId).model.id, mappedId);
  // The explicit reject policy set above also survives the restart.
  assert.deepEqual((await relaySettingsPayload(app, "GET")).json().data, effectiveRelay({ unknownModelPolicy: "reject", source: "persisted" }));

  // Assignment removal invalidates the derived route immediately.
  assert.equal((await request(app, "PUT", `/api/node-agent/instances/${instanceId}/model-assignment`, { modelSelection: {} })).statusCode, 200);
  assert.throws(
    () => offlineResolver.resolveRoute(instanceId, routeId),
    (error) => error.code === "MODEL_RELAY_ROUTE_NOT_FOUND",
  );
});

test("stored runtime settings sanitize unknown and malformed relay values to the default on", async (t) => {
  const dataDir = tempDataDir();
  fs.mkdirSync(dataDir, { recursive: true });
  fs.writeFileSync(path.join(dataDir, "runtime-settings.json"), `${JSON.stringify({
    version: 1,
    externalListener: { bindScope: "loopback", port: 8091 },
    modelRelay: { enabled: "yes" },
    futureDomain: { enabled: true },
  })}\n`);

  const warnings = [];
  const originalWarn = console.warn;
  console.warn = (...args) => warnings.push(args.map(String).join(" "));
  let app;
  try {
    app = await createNodeAgentApp({ dataDir, logger: false, token: "agent-secret", nodeId: "node_relay_sanitize" });
    assert.deepEqual((await relaySettingsPayload(app, "GET")).json().data, effectiveRelay());

    const enabled = await relaySettingsPayload(app, "PATCH", { enabled: true });
    assert.deepEqual(enabled.json().data, effectiveRelay({ source: "persisted" }));
  } finally {
    console.warn = originalWarn;
  }
  t.after(async () => app.close());
  assert.equal(app.nodeAgentState.modelRegistry.modelRelayEnabled(), true);
  assert.ok(warnings.some((warning) => warning.includes("modelRelay.enabled")), warnings.join("\n"));
  assert.ok(warnings.some((warning) => warning.includes("futureDomain")), warnings.join("\n"));

  // The persisted file is rewritten from the sanitized model, so the unknown
  // domain disappears on the next write.
  const stored = JSON.parse(fs.readFileSync(path.join(dataDir, "runtime-settings.json"), "utf8"));
  assert.deepEqual((await relaySettingsPayload(app, "GET")).json().data, effectiveRelay({ source: "persisted" }));
  assert.deepEqual(stored.modelRelay, persistedRelay());
  assert.equal("futureDomain" in stored, false);
});

test("stored runtime settings normalize an invalid relay policy to the passthrough default", async (t) => {
  const dataDir = tempDataDir();
  fs.mkdirSync(dataDir, { recursive: true });
  fs.writeFileSync(path.join(dataDir, "runtime-settings.json"), `${JSON.stringify({
    version: 1,
    externalListener: { bindScope: "loopback", port: 8091 },
    modelRelay: { enabled: true, unknownModelPolicy: "bogus" },
  })}\n`);

  const warnings = [];
  const originalWarn = console.warn;
  console.warn = (...args) => warnings.push(args.map(String).join(" "));
  let app;
  try {
    app = await createNodeAgentApp({ dataDir, logger: false, token: "agent-secret", nodeId: "node_relay_sanitize_policy" });
    // Only the policy is dropped; the switch itself stays persisted and on.
    assert.deepEqual((await relaySettingsPayload(app, "GET")).json().data, effectiveRelay({ source: "persisted" }));
  } finally {
    console.warn = originalWarn;
  }
  t.after(async () => app.close());
  assert.ok(warnings.some((warning) => warning.includes("modelRelay.unknownModelPolicy")), warnings.join("\n"));

  await relaySettingsPayload(app, "PATCH", { enabled: true, unknownModelPolicy: "reject" });
  assert.deepEqual((await relaySettingsPayload(app, "GET")).json().data, effectiveRelay({ unknownModelPolicy: "reject", source: "persisted" }));
  const stored = JSON.parse(fs.readFileSync(path.join(dataDir, "runtime-settings.json"), "utf8"));
  assert.deepEqual(stored.modelRelay, { enabled: true, unknownModelPolicy: "reject", imagePruning: DEFAULT_IMAGE_PRUNING });
});

test("relay concurrency survives v0.0.84 switch writes and restart, and rejects invalid limits atomically", async (t) => {
  const options = { dataDir: tempDataDir(), logger: false, token: "agent-secret", nodeId: "node_relay_limits" };
  let app = await createNodeAgentApp(options);
  t.after(async () => app.close());
  const concurrency = { maxConcurrentRequests: 512, maxConcurrentRequestsPerInstance: 96 };
  const saved = await relaySettingsPayload(app, "PATCH", { enabled: true, concurrency: { ...concurrency, future: true } });
  assert.equal(saved.statusCode, 200, saved.body);
  assert.deepEqual(saved.json().data.concurrency, concurrency);
  for (const invalid of [null, {}, { ...concurrency, maxConcurrentRequests: 0 }, { ...concurrency, maxConcurrentRequestsPerInstance: 0 },
    { ...concurrency, maxConcurrentRequestsPerInstance: 1.5 }, { ...concurrency, maxConcurrentRequests: 95 }]) {
    const rejected = await relaySettingsPayload(app, "PATCH", { enabled: false, concurrency: invalid });
    assert.equal(rejected.statusCode, 400, rejected.body);
  }
  assert.deepEqual((await relaySettingsPayload(app, "GET")).json().data, effectiveRelay({ source: "persisted", concurrency }));
  const legacy = await relaySettingsPayload(app, "PATCH", { enabled: false, unknownModelPolicy: "reject" });
  assert.deepEqual(legacy.json().data.concurrency, concurrency);
  await app.close();
  app = await createNodeAgentApp(options);
  assert.deepEqual(app.nodeAgentState.modelRelaySwitch.concurrency(), concurrency);
  assert.deepEqual((await relaySettingsPayload(app, "GET")).json().data,
    effectiveRelay({ enabled: false, source: "persisted", unknownModelPolicy: "reject", concurrency }));
});

test("stored runtime settings drop invalid image pruning and concurrency without disturbing the relay switch", async (t) => {
  const dataDir = tempDataDir();
  fs.mkdirSync(dataDir, { recursive: true });
  fs.writeFileSync(path.join(dataDir, "runtime-settings.json"), `${JSON.stringify({
    version: 1,
    externalListener: { bindScope: "loopback", port: 8091 },
    modelRelay: {
      enabled: true,
      unknownModelPolicy: "reject",
      concurrency: { maxConcurrentRequests: 0, maxConcurrentRequestsPerInstance: 1 },
      imagePruning: {
        enabled: true,
        triggerBodyBytes: 4096,
        keepLatestImages: 2,
        maxInspectBytes: 1024,
        onTooLarge: "reject",
      },
    },
  })}\n`);

  const warnings = [];
  const originalWarn = console.warn;
  console.warn = (...args) => warnings.push(args.map(String).join(" "));
  let app;
  try {
    app = await createNodeAgentApp({ dataDir, logger: false, token: "agent-secret", nodeId: "node_relay_sanitize_image_pruning" });
    assert.deepEqual(
      (await relaySettingsPayload(app, "GET")).json().data,
      effectiveRelay({ source: "persisted", unknownModelPolicy: "reject" }),
    );
  } finally {
    console.warn = originalWarn;
  }
  t.after(async () => app.close());
  assert.ok(warnings.some((warning) => warning.includes("modelRelay.imagePruning")), warnings.join("\n"));
  assert.ok(warnings.some((warning) => warning.includes("modelRelay.concurrency")), warnings.join("\n"));
});

test("mapping edits keep entity identity, advance revision, and store the private mapping only in SQLite", async (t) => {
  const { DatabaseSync } = require("node:sqlite");
  const dataDir = tempDataDir();
  const app = await createNodeAgentApp({ dataDir, logger: false, token: "agent-secret", nodeId: "node_relay_identity" });
  t.after(async () => app.close());

  const created = await request(app, "POST", "/api/node-agent/models", modelInput({ name: "Identity Codex", key: "identity-secret", model: "gpt-identity" }));
  assert.equal(created.statusCode, 201);
  const entityId = created.json().data.id;
  const originalRevision = created.json().data.revision;
  assert.deepEqual(created.json().data.modelNames, [{ name: "gpt-identity", order: 100 }]);

  const mapped = await request(app, "PATCH", `/api/node-agent/models/${entityId}`, {
    modelNames: [{ name: "public-identity", upstreamName: "upstream-identity", order: 100 }],
  });
  assert.equal(mapped.statusCode, 200);
  assert.equal(mapped.json().data.id, entityId);
  assert.notEqual(mapped.json().data.revision, originalRevision);
  assert.deepEqual(mapped.json().data.modelNames, [{ name: "public-identity", upstreamName: "upstream-identity", order: 100 }]);

  const renamed = await request(app, "PATCH", `/api/node-agent/models/${entityId}`, { name: "Identity Codex renamed" });
  assert.equal(renamed.statusCode, 200);
  assert.equal(renamed.json().data.id, entityId);
  // Display-level entity metadata stays out of the content revision.
  assert.equal(renamed.json().data.revision, mapped.json().data.revision);

  const database = new DatabaseSync(path.join(dataDir, "node-agent.sqlite"), { readOnly: true });
  const row = database.prepare("SELECT model_names_json FROM na_models WHERE id = ?").get(entityId);
  database.close();
  assert.deepEqual(JSON.parse(row.model_names_json), [{ name: "public-identity", upstreamName: "upstream-identity", order: 100 }]);

  const duplicateNames = await request(app, "POST", "/api/node-agent/models", modelInput({
    key: "duplicate-secret",
    modelNames: [{ name: "dup", order: 100 }, { name: "dup", order: 200 }],
  }));
  assert.equal(duplicateNames.statusCode, 400);
  assert.equal(duplicateNames.json().error.code, "VALIDATION_ERROR");

  // Different entities may expose the same external name; only within-entity
  // duplicates are ambiguous.
  const twin = await request(app, "POST", "/api/node-agent/models", modelInput({
    name: "Identity twin",
    key: "twin-secret",
    model: "gpt-twin",
    modelNames: [{ name: "public-identity", upstreamName: "upstream-twin", order: 100 }],
  }));
  assert.equal(twin.statusCode, 201);
  assert.notEqual(twin.json().data.id, entityId);
});

test("relay switch changes converge assigned instances without restarting them", async (t) => {
  const { ControlledInstanceSchema } = require("../packages/protocol/src/control-plane.ts");
  const dataDir = tempDataDir();
  const calls = [];
  const app = await createNodeAgentApp({
    dataDir,
    logger: false,
    token: "agent-secret",
    nodeId: "node_relay_converge",
    fetchImpl: async (url, init) => {
      calls.push({ url: String(url), method: init?.method });
      return new Response(JSON.stringify({ data: {} }), { status: 200, headers: { "content-type": "application/json" } });
    },
  });
  t.after(async () => app.close());

  const timestamp = new Date().toISOString();
  app.nodeAgentState.controlledInstances.put(ControlledInstanceSchema.parse({
    id: "inst_relay_converge",
    name: "Relay convergence",
    source: { type: "local-folder", path: "/workspace" },
    sourceSnapshot: {},
    modelSelection: {},
    nodeId: "node_relay_converge",
    runtimeId: "runtime_local_host",
    status: "running",
    health: "ok",
    connectionStatus: "online",
    agentStatus: "online",
    targetStatus: "reachable",
    uiAccessStatus: "reachable",
    controlMode: "controlled",
    ready: true,
    capabilities: {},
    config: {},
    workspace: { status: "ready", path: "/workspace" },
    target: { strategy: "node-proxy", status: "reachable", web: "http://127.0.0.1:32123" },
    apps: { runningCount: 0, problemCount: 0 },
    aiSessions: { runningCount: 0, waitingCount: 0, sessions: [], updatedAt: timestamp },
    runtime: { kind: "local", port: 32123, labels: {} },
    registrationToken: "instance-registration-secret",
    createdAt: timestamp,
    updatedAt: timestamp,
  }));
  const model = await request(app, "POST", "/api/node-agent/models", modelInput({ key: "converge-secret" }));
  const modelId = model.json().data.id;
  assert.equal((await request(app, "PUT", "/api/node-agent/instances/inst_relay_converge/model-assignment", assignPayload(modelId, "codex"))).statusCode, 200);

  calls.length = 0;
  assert.equal((await relaySettingsPayload(app, "PATCH", { enabled: false })).statusCode, 200);
  assert.ok(calls.some((call) => call.url === "http://127.0.0.1:32123/api/internal/model-environment" && call.method === "PUT"), JSON.stringify(calls));

  calls.length = 0;
  assert.equal((await relaySettingsPayload(app, "PATCH", { enabled: true })).statusCode, 200);
  assert.ok(calls.some((call) => call.url === "http://127.0.0.1:32123/api/internal/model-environment" && call.method === "PUT"), JSON.stringify(calls));
});

test("v0.0.34 name rows stay readable without a migration rewrite", async (t) => {
  const { DatabaseSync } = require("node:sqlite");
  const dataDir = tempDataDir();
  let app = await createNodeAgentApp({ dataDir, logger: false, token: "agent-secret", nodeId: "node_relay_legacy_rows" });
  t.after(async () => app.close());
  const created = await request(app, "POST", "/api/node-agent/models", modelInput({ key: "legacy-row-secret", model: "gpt-legacy-row" }));
  const entityId = created.json().data.id;

  const database = new DatabaseSync(path.join(dataDir, "node-agent.sqlite"));
  // Simulate a v0.0.34 row: { name, order } with no upstreamName field.
  database.prepare("UPDATE na_models SET model_names_json = ? WHERE id = ?")
    .run(JSON.stringify([{ name: "gpt-legacy-row", order: 100 }]), entityId);
  database.close();
  await app.close();

  app = await createNodeAgentApp({ dataDir, logger: false, token: "agent-secret", nodeId: "node_relay_legacy_rows" });
  const model = app.nodeAgentState.modelRegistry.getModel(entityId);
  const resolver = new NodeModelRelayResolver(app.nodeAgentState.modelRegistry);
  // Missing upstreamName normalizes to the external name without contacting or
  // rewriting the stored record.
  assert.equal(resolver.resolveUpstreamModelName(model, "gpt-legacy-row"), "gpt-legacy-row");
  assert.deepEqual(
    (await request(app, "GET", "/api/node-agent/models")).json().data.find((entry) => entry.id === entityId).modelNames,
    [{ name: "gpt-legacy-row", order: 100 }],
  );

  const verify = new DatabaseSync(path.join(dataDir, "node-agent.sqlite"), { readOnly: true });
  const row = verify.prepare("SELECT model_names_json FROM na_models WHERE id = ?").get(entityId);
  verify.close();
  assert.deepEqual(JSON.parse(row.model_names_json), [{ name: "gpt-legacy-row", order: 100 }]);
});

test("the stable upstream identity wins over a colliding display label", () => {
  const resolver = new NodeModelRelayResolver({ modelRelayUnknownModelPolicy: () => "passthrough" });
  const model = {
    id: "mdl_collision",
    model: "shared",
    modelNames: [
      { name: "shared", upstreamName: "upstream-a", order: 100 },
      { name: "upstream-a", upstreamName: "shared", order: 200 },
    ],
  };
  // "shared" is the second entry's stable identity, not the first entry's label.
  assert.equal(resolver.resolveUpstreamModelName(model, "shared"), "shared");
  // "upstream-a" is the first entry's identity, not the second entry's label.
  assert.equal(resolver.resolveUpstreamModelName(model, "upstream-a"), "upstream-a");
});

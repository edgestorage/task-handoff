const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { DatabaseSync } = require("node:sqlite");
const test = require("node:test");

const { createNodeAgentApp } = require("../packages/node-agent/src/index.ts");
const { createModelEntityId, migratedModelEntityId, modelContentRevision } = require("../packages/protocol/src/control-plane.ts");

const openCodeReasoningVariants = Object.fromEntries(
  ["none", "minimal", "low", "medium", "high", "xhigh", "max", "ultra"]
    .map((effort) => [effort, { reasoningEffort: effort }]),
);

function tempDataDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "task-handoff-node-models-"));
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
    imageSelection: { imageId: "img_models" },
    image: {
      id: "img_models", origin: "custom", name: "Models image", repository: "example/models", tag: "latest",
      requestedReference: "example/models:latest", pullPolicy: "if-not-present",
      capabilities: [], optionalApps: [], defaultEnv: {}, labels: {}, createdAt: timestamp, updatedAt: timestamp,
    },
    source: { type: "local-folder", path: "/tmp/models" },
    sourceSnapshot: {},
    modelSelection: {},
  };
}

test("an instance without model assignments has a stable empty catalog and private config across observations", async (t) => {
  const dataDir = tempDataDir();
  const app = await createNodeAgentApp({ dataDir, logger: false, token: "agent-secret", nodeId: "node_empty_catalog" });
  t.after(async () => { await app.close(); fs.rmSync(dataDir, { recursive: true, force: true }); });
  const state = app.nodeAgentState;
  const instance = state.createInstance(instancePayload("inst_no_assignment", new Date().toISOString()));
  const context = state.context(instance);
  const before = fs.readFileSync(context.privateConfigPath, "utf8");
  let writes = 0;
  state.instancePrivateConfigs.setOnChanged(() => { writes++; });
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() + 10000 });
  for (let n = 0; n < 10; n++) {
    t.mock.timers.tick(1000);
    const catalog = state.modelRegistry.privateCatalog(instance.id);
    assert.equal(catalog.updatedAt, instance.createdAt);
    assert.deepEqual(catalog.entities, []);
    state.context(instance);
  }
  assert.equal(writes, 0);
  assert.equal(fs.readFileSync(context.privateConfigPath, "utf8"), before);
});

test("node model registry keeps entity ids stable across edits and protects referenced models", async (t) => {
  const dataDir = tempDataDir();
  let app = await createNodeAgentApp({ dataDir, logger: false, token: "agent-secret", nodeId: "node_a" });
  t.after(async () => app.close());

  const codexInput = modelInput();
  const created = await request(app, "POST", "/api/node-agent/models", codexInput);
  assert.equal(created.statusCode, 201);
  const codexId = created.json().data.id;
  assert.match(codexId, /^mdl_[0-9abcdefghjkmnpqrstvwxyz]{13}$/);
  assert.equal(created.json().data.revision, modelContentRevision({
    ...codexInput,
    modelNames: [{ name: codexInput.model, order: 100 }],
    protocols: ["openai-responses"],
  }));
  assert.deepEqual(created.json().data.modelNames, [{ name: codexInput.model, order: 100 }]);
  assert.equal("key" in created.json().data, false);

  const storedDatabase = new DatabaseSync(path.join(dataDir, "node-agent.sqlite"), { readOnly: true });
  const storedCodex = storedDatabase.prepare("SELECT key, model_names_json, protocols_json FROM na_models WHERE id = ?").get(codexId);
  assert.equal(storedCodex.key, codexInput.key);
  assert.deepEqual(JSON.parse(storedCodex.model_names_json), [{ name: codexInput.model, order: 100 }]);
  assert.deepEqual(JSON.parse(storedCodex.protocols_json), ["openai-responses"]);
  storedDatabase.close();
  assert.equal(fs.existsSync(path.join(dataDir, "models")), false);

  const upgradedLegacy = await request(app, "PATCH", `/api/node-agent/models/${codexId}`, { name: "Saved legacy model" });
  assert.equal(upgradedLegacy.statusCode, 200);
  assert.equal(upgradedLegacy.json().data.id, codexId);

  const duplicate = await request(app, "POST", "/api/node-agent/models", { ...codexInput, name: "Same content" });
  assert.equal(duplicate.statusCode, 201);
  assert.notEqual(duplicate.json().data.id, codexId);
  assert.equal(duplicate.json().data.revision, created.json().data.revision);
  assert.equal((await request(app, "GET", "/api/node-agent/models")).json().data.length, 2);

  const claudeInput = modelInput({ name: "Local Claude", key: "claude-secret", model: "claude-test", app: "claude", order: 200 });
  const claudeId = (await request(app, "POST", "/api/node-agent/models", claudeInput)).json().data.id;
  const opencodeInput = modelInput({ name: "Local OpenCode", key: "opencode-secret", model: "openai-compatible-test", app: "opencode", order: 300 });
  const opencodeId = (await request(app, "POST", "/api/node-agent/models", opencodeInput)).json().data.id;

  const timestamp = new Date().toISOString();
  const deployInput = modelInput({ name: "Deployed Codex", key: "deployed-secret" });
  // Compatibility for v0.0.35: that release deploys under the content hash, so
  // the node upgrades the write onto the derived entity identity instead of
  // rejecting it or keeping the retired shape.
  const legacyDeployId = `mdl_${crypto.createHash("sha256").update(JSON.stringify({
    app: deployInput.app, endpoint: deployInput.endpoint, key: deployInput.key, model: deployInput.model,
  })).digest("hex")}`;
  const migratedDeployId = migratedModelEntityId(legacyDeployId);
  const deployedPayload = { ...deployInput, id: legacyDeployId, createdAt: timestamp, updatedAt: timestamp };
  const deployed = await request(app, "PUT", `/api/node-agent/models/${legacyDeployId}/deploy`, deployedPayload);
  assert.equal(deployed.statusCode, 200);
  assert.equal(deployed.json().data.id, migratedDeployId);
  const revised = await request(app, "PUT", `/api/node-agent/models/${legacyDeployId}/deploy`, { ...deployedPayload, key: "deployed-secret-2" });
  assert.equal(revised.statusCode, 200);
  assert.equal(revised.json().data.id, migratedDeployId);
  assert.equal(revised.json().data.revision, modelContentRevision({
    ...deployInput,
    key: "deployed-secret-2",
    modelNames: [{ name: deployInput.model, order: 100 }],
    protocols: ["openai-responses"],
  }));
  // A current writer deploys the entity id as-is and keeps one record.
  const stableDeployId = createModelEntityId();
  const stableDeploy = await request(app, "PUT", `/api/node-agent/models/${stableDeployId}/deploy`, {
    ...modelInput({ name: "Stable deploy", key: "stable-deploy-secret", model: "gpt-stable" }),
    id: stableDeployId,
    createdAt: timestamp,
    updatedAt: timestamp,
  });
  assert.equal(stableDeploy.statusCode, 200);
  assert.equal(stableDeploy.json().data.id, stableDeployId);
  const afterDeploys = (await request(app, "GET", "/api/node-agent/models")).json().data;
  assert.equal(afterDeploys.some((model) => model.id === migratedDeployId), true);
  assert.equal(afterDeploys.some((model) => model.id === legacyDeployId), false);

  assert.equal((await request(app, "POST", "/api/node-agent/instances", instancePayload("inst_models", timestamp))).statusCode, 201);
  const wrongApp = await request(app, "PUT", "/api/node-agent/instances/inst_models/model-assignment", {
    modelSelection: { claudeModelHash: codexId }, claudeModelHash: codexId,
  });
  assert.equal(wrongApp.statusCode, 400);
  assert.equal(wrongApp.json().error.code, "NODE_MODEL_APP_MISMATCH");

  const assigned = await request(app, "PUT", "/api/node-agent/instances/inst_models/model-assignment", {
    modelSelection: { codexModelHash: codexId, claudeModelHash: claudeId, opencodeModelHash: opencodeId },
    codexModelHash: codexId,
    claudeModelHash: claudeId,
    opencodeModelHash: opencodeId,
  });
  assert.equal(assigned.statusCode, 200);
  assert.deepEqual(assigned.json().data.instance.modelSelection, {
    modelEntityIds: [codexId, claudeId, opencodeId],
    codexModelHash: codexId, claudeModelHash: claudeId, opencodeModelHash: opencodeId,
  });
  const assignedEnvironment = app.nodeAgentState.resolvedAssignedModelEnvironment("inst_models");
  assert.deepEqual({ ...assignedEnvironment, TASK_HANDOFF_OPENCODE_CONFIG_CONTENT: undefined }, {
    OPENAI_API_KEY: codexInput.key,
    OPENAI_BASE_URL: codexInput.endpoint,
    TASK_HANDOFF_CODEX_BASE_URL: codexInput.endpoint,
    TASK_HANDOFF_CODEX_MODEL: codexInput.model,
    ANTHROPIC_API_KEY: claudeInput.key,
    ANTHROPIC_BASE_URL: claudeInput.endpoint,
    TASK_HANDOFF_CLAUDE_MODEL: claudeInput.model,
    TASK_HANDOFF_OPENCODE_CONFIG_CONTENT: undefined,
  });
  assert.deepEqual(JSON.parse(assignedEnvironment.TASK_HANDOFF_OPENCODE_CONFIG_CONTENT), {
    $schema: "https://opencode.ai/config.json",
    model: `task-handoff-${opencodeId}/${opencodeInput.model}`,
    provider: {
      [`task-handoff-${opencodeId}`]: {
        npm: "@ai-sdk/openai-compatible",
        name: opencodeInput.name,
        options: { baseURL: opencodeInput.endpoint, apiKey: opencodeInput.key },
        models: { [opencodeInput.model]: { name: opencodeInput.name, variants: openCodeReasoningVariants } },
      },
      "task-handoff": {
        npm: "@ai-sdk/openai-compatible",
        name: opencodeInput.name,
        options: { baseURL: opencodeInput.endpoint, apiKey: opencodeInput.key },
        models: { [opencodeInput.model]: { name: opencodeInput.name, variants: openCodeReasoningVariants } },
      },
    },
  });

  const rotated = await request(app, "PATCH", `/api/node-agent/models/${codexId}`, { key: "rotated-secret" });
  const rotatedHash = modelContentRevision({
    ...codexInput,
    key: "rotated-secret",
    modelNames: [{ name: codexInput.model, order: 100 }],
    protocols: ["openai-responses"],
  });
  assert.equal(rotated.statusCode, 200);
  // The entity keeps its identity: only the content revision advances.
  assert.equal(rotated.json().data.id, codexId);
  assert.equal(rotated.json().data.revision, rotatedHash);
  assert.equal(app.nodeAgentState.resolvedAssignedModelEnvironment("inst_models").OPENAI_API_KEY, "rotated-secret");
  assert.equal((await request(app, "GET", "/api/node-agent/models")).json().data.some((model) => model.id === codexId), true);
  assert.equal((await request(app, "GET", "/api/node-agent/models")).json().data.length, 6);

  assert.equal((await request(app, "DELETE", `/api/node-agent/models/${codexId}`)).statusCode, 409);
  assert.equal((await request(app, "PUT", "/api/node-agent/instances/inst_models/model-assignment", {
    modelSelection: {},
  })).statusCode, 200);
  assert.equal((await request(app, "DELETE", `/api/node-agent/models/${codexId}`)).statusCode, 200);

  assert.equal(fs.existsSync(path.join(dataDir, "model-assignments")), false);

  await app.close();
  app = await createNodeAgentApp({ dataDir, logger: false, token: "agent-secret", nodeId: "node_a" });
  assert.equal((await request(app, "GET", "/api/node-agent/models")).json().data.some((model) => model.id === codexId), false);
});

test("node deploy retains separate identities with matching content until an explicit merge", async (t) => {
  const dataDir = tempDataDir();
  const app = await createNodeAgentApp({ dataDir, logger: false, token: "agent-secret", nodeId: "node_same_content" });
  t.after(async () => app.close());

  const input = modelInput();
  const original = await request(app, "POST", "/api/node-agent/models", input);
  const second = await request(app, "POST", "/api/node-agent/models", { ...input, name: "Another name" });
  assert.equal(original.statusCode, 201);
  assert.equal(second.statusCode, 201);
  const originalId = original.json().data.id;
  const secondId = second.json().data.id;
  assert.notEqual(originalId, secondId);
  assert.equal(original.json().data.revision, second.json().data.revision);

  const timestamp = new Date().toISOString();
  assert.equal((await request(app, "POST", "/api/node-agent/instances", instancePayload("inst_same_content", timestamp))).statusCode, 201);
  assert.equal((await request(app, "PUT", "/api/node-agent/instances/inst_same_content/model-assignment", {
    modelSelection: { modelEntityIds: [originalId], codexModelHash: originalId },
    modelEntityIds: [originalId],
    codexModelHash: originalId,
  })).statusCode, 200);

  const deployedId = createModelEntityId();
  const deployed = await request(app, "PUT", `/api/node-agent/models/${deployedId}/deploy`, {
    ...input,
    id: deployedId,
    createdAt: timestamp,
    updatedAt: timestamp,
  });
  assert.equal(deployed.statusCode, 200);
  assert.equal(deployed.json().data.id, deployedId);
  assert.equal(deployed.json().data.revision, original.json().data.revision);
  const beforeMerge = (await request(app, "GET", "/api/node-agent/models")).json().data;
  assert.deepEqual(new Set(beforeMerge.map((model) => model.id)), new Set([originalId, secondId, deployedId]));
  assert.equal(app.nodeAgentState.requireInstance("inst_same_content").modelSelection.codexModelHash, originalId);

  const merged = await request(app, "POST", `/api/node-agent/models/${originalId}/merge`, { targetModelId: secondId });
  assert.equal(merged.statusCode, 200);
  assert.deepEqual(merged.json().data.reassignedInstances, ["inst_same_content"]);
  const afterMerge = (await request(app, "GET", "/api/node-agent/models")).json().data;
  assert.deepEqual(new Set(afterMerge.map((model) => model.id)), new Set([secondId, deployedId]));
  assert.equal(app.nodeAgentState.requireInstance("inst_same_content").modelSelection.codexModelHash, secondId);
});

test("node model registry merges a superseded entity into its successor", async (t) => {
  const dataDir = tempDataDir();
  const app = await createNodeAgentApp({ dataDir, logger: false, token: "agent-secret", nodeId: "node_merge" });
  t.after(async () => app.close());

  const ghostInput = modelInput({ name: "Legacy copy", key: "legacy-secret", model: "gpt-legacy" });
  const ghostCreated = await request(app, "POST", "/api/node-agent/models", ghostInput);
  assert.equal(ghostCreated.statusCode, 201);
  const ghostId = ghostCreated.json().data.id;
  const targetInput = modelInput({ name: "Legacy copy", key: "legacy-secret", model: "gpt-successor" });
  const targetCreated = await request(app, "POST", "/api/node-agent/models", targetInput);
  assert.equal(targetCreated.statusCode, 201);
  const targetId = targetCreated.json().data.id;

  const timestamp = new Date().toISOString();
  assert.equal((await request(app, "POST", "/api/node-agent/instances", instancePayload("inst_merge", timestamp))).statusCode, 201);
  assert.equal((await request(app, "PUT", "/api/node-agent/instances/inst_merge/model-assignment", {
    modelSelection: { modelEntityIds: [ghostId], codexModelHash: ghostId },
    modelEntityIds: [ghostId],
    codexModelHash: ghostId,
  })).statusCode, 200);

  const merged = await request(app, "POST", `/api/node-agent/models/${ghostId}/merge`, { targetModelId: targetId });
  assert.equal(merged.statusCode, 200);
  assert.deepEqual(merged.json().data.reassignedInstances, ["inst_merge"]);

  const models = (await request(app, "GET", "/api/node-agent/models")).json().data;
  assert.equal(models.some((model) => model.id === ghostId), false);
  assert.equal(models.find((model) => model.id === targetId).referenceCount, 1);
  const selection = app.nodeAgentState.requireInstance("inst_merge").modelSelection;
  assert.deepEqual(selection.modelEntityIds, [targetId]);
  assert.equal(selection.codexModelHash, targetId);
  assert.equal(selection.claudeModelHash ?? null, null);
  assert.equal(selection.opencodeModelHash ?? null, null);
  assert.equal(app.nodeAgentState.resolvedAssignedModelEnvironment("inst_merge").TASK_HANDOFF_CODEX_MODEL, "gpt-successor");
});

test("node model assignment persists private config when live environment sync cannot connect", async (t) => {
  const dataDir = tempDataDir();
  let fetchCalls = 0;
  const app = await createNodeAgentApp({
    dataDir,
    logger: false,
    token: "agent-secret",
    nodeId: "node_offline_assignment",
    fetchImpl: async () => {
      fetchCalls += 1;
      throw new TypeError("fetch failed");
    },
  });
  t.after(async () => app.close());

  const timestamp = new Date().toISOString();
  assert.equal((await request(app, "POST", "/api/node-agent/instances", instancePayload("inst_offline_assignment", timestamp))).statusCode, 201);
  const current = app.nodeAgentState.requireInstance("inst_offline_assignment");
  app.nodeAgentState.controlledInstances.put({
    ...current,
    status: "running",
    connectionStatus: "online",
    targetStatus: "reachable",
    uiAccessStatus: "reachable",
    target: {
      strategy: "direct-port",
      status: "reachable",
      web: "http://127.0.0.1:18080",
      api: "http://127.0.0.1:18080/api",
    },
    updatedAt: timestamp,
  });

  const model = modelInput({ key: "offline-instance-secret" });
  const created = await request(app, "POST", "/api/node-agent/models", model);
  assert.equal(created.statusCode, 201);
  const assigned = await request(app, "PUT", "/api/node-agent/instances/inst_offline_assignment/model-assignment", {
    modelSelection: { codexModelHash: created.json().data.id },
    codexModelHash: created.json().data.id,
  });

  assert.equal(assigned.statusCode, 200);
  assert.equal(
    app.nodeAgentState.instancePrivateConfigs.inspectMaterialized("inst_offline_assignment").environment.OPENAI_API_KEY,
    "offline-instance-secret",
  );
  assert.equal(
    app.nodeAgentState.instancePrivateConfigs.inspectMaterialized("inst_offline_assignment").environment.TASK_HANDOFF_RUNTIME_KIND,
    "docker",
  );
  assert.equal(fetchCalls, 0, "v0.0.23 controlled instances must not receive the private catalog endpoint call");
});

test("ordered model entities resolve defaults by protocol and preserve provider identity", async (t) => {
  const dataDir = tempDataDir();
  const app = await createNodeAgentApp({ dataDir, logger: false, token: "agent-secret", nodeId: "node_multi_models" });
  t.after(async () => app.close());
  const timestamp = new Date().toISOString();
  assert.equal((await request(app, "POST", "/api/node-agent/instances", instancePayload("inst_multi_models", timestamp))).statusCode, 201);

  const shared = await request(app, "POST", "/api/node-agent/models", modelInput({
    name: "Shared endpoint",
    app: "opencode",
    protocols: ["openai-chat-completions", "openai-responses"],
    model: "shared-default",
    modelNames: [{ name: "same-name", order: 200 }, { name: "shared-first", order: 100 }],
    key: "shared-secret",
  }));
  const responses = await request(app, "POST", "/api/node-agent/models", modelInput({
    name: "Second Responses endpoint",
    endpoint: "https://second.example/v1",
    protocols: ["openai-responses", "openai-chat-completions"],
    model: "same-name",
    modelNames: [{ name: "same-name", order: 100 }, { name: "second-later", order: 200 }],
    key: "second-secret",
  }));
  const disabled = await request(app, "POST", "/api/node-agent/models", modelInput({
    name: "Disabled endpoint",
    endpoint: "https://disabled.example/v1",
    key: "disabled-secret",
    enabled: false,
  }));
  const sharedId = shared.json().data.id;
  const responsesId = responses.json().data.id;

  const assigned = await request(app, "PUT", "/api/node-agent/instances/inst_multi_models/model-assignment", {
    modelSelection: { modelEntityIds: [sharedId, responsesId, sharedId], opencodeModelHash: sharedId },
    modelEntityIds: [sharedId, responsesId, sharedId],
    opencodeModelHash: sharedId,
  });
  assert.equal(assigned.statusCode, 200);
  assert.deepEqual(assigned.json().data.assignment.modelEntityIds, [sharedId, responsesId]);
  assert.equal(assigned.json().data.instance.modelSelection.codexModelHash, undefined);
  const environment = app.nodeAgentState.resolvedAssignedModelEnvironment("inst_multi_models");
  assert.equal(environment.TASK_HANDOFF_CODEX_MODEL, "shared-first");
  const openCodeConfig = JSON.parse(environment.TASK_HANDOFF_OPENCODE_CONFIG_CONTENT);
  assert.equal(openCodeConfig.model, `task-handoff-${sharedId}/shared-first`);
  assert.deepEqual(Object.keys(openCodeConfig.provider), [`task-handoff-${sharedId}`, `task-handoff-${responsesId}`, "task-handoff"]);
  assert.deepEqual(Object.keys(openCodeConfig.provider[`task-handoff-${sharedId}`].models), ["shared-first", "same-name"]);
  assert.ok(openCodeConfig.provider[`task-handoff-${sharedId}`].models["same-name"], "selected non-default model must be registered");
  assert.deepEqual(openCodeConfig.provider[`task-handoff-${sharedId}`].models["shared-first"].variants, openCodeReasoningVariants);
  // The v0.0.23 compatibility alias mirrors the authoritative entity catalog, so it carries every
  // request identity of the aliased entity instead of only its default name.
  assert.deepEqual(Object.keys(openCodeConfig.provider["task-handoff"].models), ["shared-first", "same-name"]);
  const catalog = app.nodeAgentState.modelRegistry.privateCatalog("inst_multi_models");
  assert.deepEqual(catalog.entities.map((entity) => entity.id), [sharedId, responsesId]);
  assert.deepEqual(catalog.entities[0].modelNames.map((entry) => entry.name), ["shared-first", "same-name"]);
  assert.equal(catalog.entities[1].modelNames[0].name, "same-name");

  const reordered = await request(app, "PUT", "/api/node-agent/instances/inst_multi_models/model-assignment", {
    modelSelection: { modelEntityIds: [responsesId, sharedId] },
    modelEntityIds: [responsesId, sharedId],
  });
  assert.equal(reordered.statusCode, 200);
  assert.equal(app.nodeAgentState.resolvedAssignedModelEnvironment("inst_multi_models").TASK_HANDOFF_CODEX_MODEL, "same-name");

  const cleared = await request(app, "PUT", "/api/node-agent/instances/inst_multi_models/model-assignment", {
    modelSelection: { modelEntityIds: [] },
    modelEntityIds: [],
  });
  assert.equal(cleared.statusCode, 200);
  assert.deepEqual(cleared.json().data.instance.modelSelection, { modelEntityIds: [] });
  assert.equal(app.nodeAgentState.resolvedAssignedModelEnvironment("inst_multi_models").OPENAI_API_KEY, undefined);

  const rejected = await request(app, "PUT", "/api/node-agent/instances/inst_multi_models/model-assignment", {
    modelSelection: { modelEntityIds: [disabled.json().data.id] },
    modelEntityIds: [disabled.json().data.id],
  });
  assert.equal(rejected.statusCode, 409);
  assert.equal(rejected.json().error.code, "NODE_MODEL_DISABLED");
});

test("node agent never treats model sidecars created after SQLite migration as a fallback", async (t) => {
  const dataDir = tempDataDir();
  let app = await createNodeAgentApp({ dataDir, logger: false, token: "agent-secret", nodeId: "node_migration" });
  t.after(async () => app.close());
  const timestamp = new Date().toISOString();
  assert.equal((await request(app, "POST", "/api/node-agent/instances", instancePayload("inst_mappable", timestamp))).statusCode, 201);
  assert.equal((await request(app, "POST", "/api/node-agent/instances", instancePayload("inst_unmappable", timestamp))).statusCode, 201);
  await app.close();

  const legacyDir = path.join(dataDir, "model-environments");
  fs.mkdirSync(legacyDir, { recursive: true, mode: 0o700 });
  fs.writeFileSync(path.join(legacyDir, "inst_mappable.json"), JSON.stringify({
    OPENAI_API_KEY: "legacy-secret-key",
    OPENAI_BASE_URL: "https://legacy.example/v1",
    TASK_HANDOFF_CODEX_MODEL: "gpt-legacy",
  }), { mode: 0o600 });
  fs.writeFileSync(path.join(legacyDir, "inst_unmappable.json"), JSON.stringify({ OPENAI_API_KEY: "incomplete-secret-key" }), { mode: 0o600 });

  app = await createNodeAgentApp({ dataDir, logger: false, token: "agent-secret", nodeId: "node_migration" });
  assert.deepEqual(app.nodeAgentState.modelRegistry.list(), []);
  assert.deepEqual(app.nodeAgentState.requireInstance("inst_mappable").modelSelection, {});
  assert.equal(fs.existsSync(legacyDir), false);
  assert.equal(fs.existsSync(`${legacyDir}.migrated-v0.0.28/inst_mappable.json`), true);
  assert.equal(fs.existsSync(`${legacyDir}.migrated-v0.0.28/inst_unmappable.json`), true);
});

test("node model request mappings persist, keep absent patches untouched and clear explicitly", async (t) => {
  const dataDir = tempDataDir();
  let app = await createNodeAgentApp({ dataDir, logger: false, token: "agent-secret", nodeId: "node_mappings" });
  t.after(async () => { if (!app.closed) await app.close(); });

  const created = await request(app, "POST", "/api/node-agent/models", modelInput({
    mappings: [{ name: " gpt-5.6-luna ", upstreamName: " upstream-a ", order: 300 }],
  }));
  assert.equal(created.statusCode, 201, created.body);
  const model = created.json().data;
  assert.deepEqual(model.mappings, [{ name: "gpt-5.6-luna", upstreamName: "upstream-a", order: 100 }]);

  const database = new DatabaseSync(path.join(dataDir, "node-agent.sqlite"), { readOnly: true });
  const row = database.prepare("SELECT mappings_json FROM na_models WHERE id = ?").get(model.id);
  assert.deepEqual(JSON.parse(row.mappings_json), [{ name: "gpt-5.6-luna", upstreamName: "upstream-a", order: 100 }]);
  database.close();

  // A patch that does not mention mappings never clears them.
  const renamed = await request(app, "PATCH", `/api/node-agent/models/${model.id}`, { name: "Renamed" });
  assert.equal(renamed.statusCode, 200, renamed.body);
  assert.deepEqual(renamed.json().data.mappings, [{ name: "gpt-5.6-luna", upstreamName: "upstream-a", order: 100 }]);

  // Survives a restart from SQLite without a sidecar.
  await app.close();
  app = await createNodeAgentApp({ dataDir, logger: false, token: "agent-secret", nodeId: "node_mappings" });
  const reread = (await request(app, "GET", "/api/node-agent/models")).json().data.find((entry) => entry.id === model.id);
  assert.deepEqual(reread.mappings, [{ name: "gpt-5.6-luna", upstreamName: "upstream-a", order: 100 }]);

  // An explicit empty list is the only way to clear mappings.
  const cleared = await request(app, "PATCH", `/api/node-agent/models/${model.id}`, { mappings: [] });
  assert.equal(cleared.statusCode, 200, cleared.body);
  assert.deepEqual(cleared.json().data.mappings, []);

  // Records created without mappings store and project an empty list.
  const plain = await request(app, "POST", "/api/node-agent/models", modelInput({ name: "Plain", model: "gpt-plain", key: "plain-key" }));
  assert.equal(plain.statusCode, 201, plain.body);
  assert.deepEqual(plain.json().data.mappings, []);
});

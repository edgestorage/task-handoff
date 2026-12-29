import assert from "node:assert/strict";
import test from "node:test";

import {
  ModelSelectionSchema,
  NodeModelAssignmentSchema,
  normalizeNodeAgentCapabilities,
  sanitizeStoredControlledInstance,
  supportsNodeMultiEntityModelAssignment,
  supportsNodePrivateModelCatalog,
  supportsNodeStableModelIdentity,
} from "../src/control-plane.ts";
import {
  AiSessionCreateInputSchema,
  AiSessionHistoryItemSchema,
  AiSessionModelSelectionInputSchema,
  AiSessionRealtimeInputSchema,
  AiSessionStatusSchema,
  AiSessionSummarySchema,
} from "../src/ai-sessions.ts";
import {
  normalizeAiSessionHierarchyCapabilities,
  normalizeAiSessionModelSelectionCapabilities,
  normalizeAiSessionReasoningEffortCapabilities,
  supportsAiSessionSubagentHierarchy,
} from "../src/ai-session-provider-capabilities.ts";

const now = "2026-08-27T00:00:00.000Z";
const selection = { modelEntityId: "mdl_entity_one", modelName: "gpt-5.6" };

test("v0.0.23 model assignments normalize to an ordered entity list without losing legacy hashes", () => {
  assert.deepEqual(ModelSelectionSchema.parse({
    modelEntityIds: ["mdl_one", "mdl_two", "mdl_one"],
    codexModelHash: "mdl_hash_one",
  }), {
    modelEntityIds: ["mdl_one", "mdl_two"],
    codexModelHash: "mdl_hash_one",
  });
  assert.deepEqual(NodeModelAssignmentSchema.parse({
    instanceId: "inst_one",
    codexModelHash: "mdl_hash_one",
    updatedAt: now,
  }), {
    instanceId: "inst_one",
    modelEntityIds: ["mdl_hash_one"],
    codexModelHash: "mdl_hash_one",
    updatedAt: now,
  });
  assert.deepEqual(NodeModelAssignmentSchema.parse({
    instanceId: "inst_empty",
    modelEntityIds: [],
    codexModelHash: "mdl_legacy_default",
    updatedAt: now,
  }), {
    instanceId: "inst_empty",
    modelEntityIds: [],
    codexModelHash: "mdl_legacy_default",
    updatedAt: now,
  });
});

test("unreleased active model overlay fields are removed at the stored instance boundary", () => {
  const sanitized = sanitizeStoredControlledInstance({
    id: "inst_one",
    modelSelection: {
      modelEntityIds: ["mdl_one", "mdl_one"],
      activeModelEntityId: "mdl_one",
      activeModelName: "gpt-5.6",
    },
  }) as Record<string, unknown>;
  assert.deepEqual(sanitized.modelSelection, { modelEntityIds: ["mdl_one"] });
});

test("model capabilities default to unsupported for v0.0.23 peers and ignore future fields", () => {
  assert.equal(supportsNodeMultiEntityModelAssignment({}), false);
  assert.equal(supportsNodePrivateModelCatalog({ folderPlaces: true }), false);
  const node = normalizeNodeAgentCapabilities({
    managedModels: { multiEntityAssignment: true, privateModelCatalog: true, future: true },
    future: true,
  });
  // stableModelIdentity is additive: peers that predate it normalize to false.
  // modelRelay is additive too: absence keeps the relay feature domain closed,
  // which also defaults the additive unknown-model policy to its safe base.
  // requestMappings is additive as well: peers without it cannot receive
  // request-mapping edits from the control plane.
  assert.deepEqual(node.managedModels, {
    multiEntityAssignment: true,
    privateModelCatalog: true,
    stableModelIdentity: false,
    modelRelay: { protocols: [], streaming: false, unknownModelPolicy: false, imagePruning: false, concurrency: false },
    requestMappings: false,
    providerCapabilities: false,
  });
  assert.equal(supportsNodeStableModelIdentity({ managedModels: { stableModelIdentity: true } }), true);
  assert.equal(supportsNodeStableModelIdentity({ managedModels: { multiEntityAssignment: true } }), false);

  assert.deepEqual(normalizeAiSessionModelSelectionCapabilities({
    agent: "codex",
    actions: {},
    timeline: {},
  }), {
    selectModelAtCreate: false,
    selectProviderAtCreate: false,
    selectModelAtResume: false,
    selectProviderAtResume: false,
    switchModelWithinProvider: false,
    switchProviderDuringSession: false,
    // stableIdentity is additive as well: absence means the peer rejects the
    // newer `modelUpstreamName` field.
    stableIdentity: false,
    builtinProviders: [],
  });
  assert.deepEqual(normalizeAiSessionModelSelectionCapabilities({
    agent: "codex",
    actions: {},
    timeline: {},
    modelSelection: {
      selectModelAtCreate: true,
      selectProviderAtCreate: true,
      switchModelWithinProvider: true,
      switchProviderDuringSession: false,
      future: true,
    },
  }), {
    selectModelAtCreate: true,
    selectProviderAtCreate: true,
    selectModelAtResume: false,
    selectProviderAtResume: false,
    switchModelWithinProvider: true,
    switchProviderDuringSession: false,
    stableIdentity: false,
    builtinProviders: [],
  });
  assert.equal(normalizeAiSessionModelSelectionCapabilities({
    agent: "codex",
    actions: {},
    timeline: {},
    modelSelection: { stableIdentity: true },
  }).stableIdentity, true);
  assert.deepEqual(normalizeAiSessionReasoningEffortCapabilities({
    agent: "codex",
    actions: {},
    timeline: {},
  }), {
    selectAtCreate: false,
    updateDuringSession: false,
  });
  assert.deepEqual(normalizeAiSessionReasoningEffortCapabilities({
    agent: "codex",
    actions: {},
    timeline: {},
    reasoningEffort: { selectAtCreate: true, updateDuringSession: true, future: true },
  }), {
    selectAtCreate: true,
    updateDuringSession: true,
  });
});

test("AI Session hierarchy capability defaults to flat v0.0.28 behavior", () => {
  const legacy = { agent: "codex", actions: {}, timeline: {} };
  assert.deepEqual(normalizeAiSessionHierarchyCapabilities(legacy), { subagents: false, nextInputSuggestion: false, resourceMentions: false, browserTargetMentions: false });
  assert.equal(supportsAiSessionSubagentHierarchy(legacy), false);
  assert.deepEqual(normalizeAiSessionHierarchyCapabilities({
    ...legacy,
    hierarchy: { subagents: true, future: true },
  }), { subagents: true, nextInputSuggestion: false, resourceMentions: false, browserTargetMentions: false });
  assert.equal(supportsAiSessionSubagentHierarchy({
    ...legacy,
    hierarchy: { subagents: true },
  }), true);
});

test("AI Session model selection is a strict minimal public identity across create, state, history and events", () => {
  const create = AiSessionCreateInputSchema.parse({
    agent: "codex",
    cwd: { type: "runtime-path", path: "/workspace" },
    clientRequestId: "request_one",
    message: "hello",
    attachments: [],
    references: [],
    modelSelection: selection,
  });
  assert.deepEqual(create.modelSelection, selection);
  assert.deepEqual(AiSessionModelSelectionInputSchema.parse({
    clientRequestId: "request_two",
    modelSelection: selection,
  }).modelSelection, selection);
  assert.equal("endpoint" in AiSessionModelSelectionInputSchema.parse({
    clientRequestId: "request_two",
    modelSelection: { ...selection, endpoint: "https://must-not-cross.example" },
  }).modelSelection, false);

  const status = AiSessionStatusSchema.parse({
    id: "session_one",
    agent: "codex",
    startedAt: now,
    updatedAt: now,
    modelSelection: selection,
  });
  assert.deepEqual(status.modelSelection, selection);
  assert.deepEqual(AiSessionSummarySchema.parse({
    id: status.id,
    agent: status.agent,
    creationSource: status.creationSource,
    status: status.status,
    phase: status.phase,
    startedAt: status.startedAt,
    updatedAt: status.updatedAt,
    modelSelection: status.modelSelection,
  }).modelSelection, selection);
  assert.deepEqual(AiSessionHistoryItemSchema.parse({
    id: "session_one",
    agent: "codex",
    creationSource: "ai-session",
    providerSessionId: "thread_one",
    cwd: "/workspace",
    lastActiveAt: now,
    archivedAt: now,
    modelSelection: selection,
  }).modelSelection, selection);

  assert.deepEqual(AiSessionRealtimeInputSchema.parse({
    type: "event",
    source: "realtime",
    sessionId: "session_one",
    kind: "model-selection",
    modelSelection: selection,
  }).modelSelection, selection);
  assert.equal(AiSessionRealtimeInputSchema.safeParse({
    type: "event",
    source: "realtime",
    sessionId: "session_one",
    kind: "model-selection",
  }).success, false);
});

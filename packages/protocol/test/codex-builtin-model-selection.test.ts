import assert from "node:assert/strict";
import test from "node:test";

import {
  AiSessionCreateInputSchema,
  AiSessionEntityModelSelectionSchema,
  AiSessionHistoryItemSchema,
  AiSessionModelSelectionSchema,
  AiSessionRealtimeInputSchema,
  AiSessionStatusSchema,
  aiSessionModelSelectionIdentity,
  aiSessionModelSelectionProviderIdentity,
  aiSessionModelSelectionSource,
  isAiSessionBuiltinModelSelection,
  isAiSessionEntityModelSelection,
  isAiSessionModelSelectionAllowedForAgent,
  sameAiSessionModelSelection,
  sameAiSessionModelSelectionProvider,
} from "../src/ai-sessions.ts";
import { CodexInstanceSettingsSchema, InstanceConfigInputSchema } from "../src/control-plane.ts";
import { StorySessionPresetSchema } from "../src/stories.ts";

const now = "2026-12-22T00:00:00.000Z";
const entitySelection = {
  modelEntityId: "mdl_one",
  modelName: "shared-model",
  modelUpstreamName: "shared-upstream",
};
const builtinSelection = {
  builtinProvider: "openai",
  modelName: "shared-model",
  modelUpstreamName: "shared-upstream",
};

test("entity and built-in selections are mutually exclusive public source shapes", () => {
  assert.deepEqual(AiSessionModelSelectionSchema.parse({
    ...entitySelection,
    endpoint: "https://must-not-cross.example",
  }), entitySelection);
  assert.deepEqual(AiSessionModelSelectionSchema.parse({
    ...builtinSelection,
    accountId: "must-not-cross",
  }), builtinSelection);

  assert.equal(AiSessionModelSelectionSchema.safeParse({
    modelEntityId: "mdl_one",
    ...builtinSelection,
  }).success, false);
  assert.equal(AiSessionModelSelectionSchema.safeParse({ modelName: "shared-model" }).success, false);
  assert.equal(AiSessionModelSelectionSchema.safeParse({
    ...builtinSelection,
    builtinProvider: "other-provider",
  }).success, false);
  assert.equal(AiSessionModelSelectionSchema.safeParse({
    builtinProvider: "openai",
    modelName: "shared-model",
  }).success, false);
});

test("source-aware identity and comparison keep equal names from different providers distinct", () => {
  assert.equal(aiSessionModelSelectionSource(entitySelection), "entity");
  assert.equal(aiSessionModelSelectionSource(builtinSelection), "builtin");
  assert.equal(isAiSessionEntityModelSelection(entitySelection), true);
  assert.equal(isAiSessionBuiltinModelSelection(entitySelection), false);
  assert.equal(isAiSessionEntityModelSelection(builtinSelection), false);
  assert.equal(isAiSessionBuiltinModelSelection(builtinSelection), true);

  assert.equal(sameAiSessionModelSelection(entitySelection, builtinSelection), false);
  assert.equal(sameAiSessionModelSelectionProvider(entitySelection, builtinSelection), false);
  assert.notEqual(aiSessionModelSelectionIdentity(entitySelection), aiSessionModelSelectionIdentity(builtinSelection));
  assert.notEqual(aiSessionModelSelectionProviderIdentity(entitySelection), aiSessionModelSelectionProviderIdentity(builtinSelection));

  assert.equal(sameAiSessionModelSelection(entitySelection, { ...entitySelection }), true);
  assert.equal(sameAiSessionModelSelection(builtinSelection, { ...builtinSelection }), true);
  assert.equal(sameAiSessionModelSelection(builtinSelection, {
    ...builtinSelection,
    modelName: "renamed-display-label",
  }), true);
  assert.equal(sameAiSessionModelSelection(builtinSelection, {
    ...builtinSelection,
    modelUpstreamName: "other-upstream",
  }), false);
  assert.equal(sameAiSessionModelSelection(entitySelection, {
    modelEntityId: "mdl_one",
    modelName: "shared-upstream",
  }), true);
  assert.equal(sameAiSessionModelSelection(entitySelection, {
    modelEntityId: "mdl_one",
    modelName: "shared-model",
    modelUpstreamName: "other-upstream",
  }), false);
});

test("built-in sources are limited to Codex while assigned entities stay agent-neutral", () => {
  assert.equal(isAiSessionModelSelectionAllowedForAgent(entitySelection, "opencode"), true);
  assert.equal(isAiSessionModelSelectionAllowedForAgent(builtinSelection, "codex"), true);
  assert.equal(isAiSessionModelSelectionAllowedForAgent(builtinSelection, "opencode"), false);
  assert.equal(isAiSessionModelSelectionAllowedForAgent(builtinSelection, "gemini"), false);
});

test("entity-only configuration, Story and background paths reject built-in selections", () => {
  assert.equal(AiSessionEntityModelSelectionSchema.safeParse(entitySelection).success, true);
  assert.equal(AiSessionEntityModelSelectionSchema.safeParse(builtinSelection).success, false);
  assert.equal(InstanceConfigInputSchema.safeParse({
    aiSessionNextInputSuggestionModelSelection: builtinSelection,
  }).success, false);
  assert.equal(CodexInstanceSettingsSchema.safeParse({
    multiAgent: { enabled: true, defaultModel: builtinSelection },
  }).success, false);
  assert.equal(StorySessionPresetSchema.safeParse({ modelSelection: builtinSelection }).success, false);
});

test("session creation, history, status and realtime events retain the selected source", () => {
  const created = AiSessionCreateInputSchema.parse({
    agent: "codex",
    cwd: { type: "runtime-path", path: "/workspace" },
    clientRequestId: "request_one",
    message: "hello",
    modelSelection: builtinSelection,
  });
  assert.deepEqual(created.modelSelection, builtinSelection);

  const status = AiSessionStatusSchema.parse({
    id: "session_one",
    agent: "codex",
    startedAt: now,
    updatedAt: now,
    modelSelection: builtinSelection,
  });
  assert.deepEqual(status.modelSelection, builtinSelection);

  const history = AiSessionHistoryItemSchema.parse({
    id: "session_one",
    agent: "codex",
    creationSource: "ai-session",
    providerSessionId: "thread_one",
    cwd: "/workspace",
    lastActiveAt: now,
    archivedAt: now,
    modelSelection: builtinSelection,
  });
  assert.deepEqual(history.modelSelection, builtinSelection);

  const event = AiSessionRealtimeInputSchema.parse({
    type: "event",
    source: "realtime",
    sessionId: "session_one",
    kind: "model-selection",
    modelSelection: builtinSelection,
  });
  assert.deepEqual(event.modelSelection, builtinSelection);
});

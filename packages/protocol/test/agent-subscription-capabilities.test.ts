import assert from "node:assert/strict";
import test from "node:test";

import {
  AiSessionProviderCapabilitySchema,
  normalizeAiSessionConsumerHierarchyCapabilities,
  normalizeAiSessionModelSelectionCapabilities,
  normalizeAiSessionSubscriptionCapabilities,
  supportsAiSessionBuiltinModelProvider,
  supportsAiSessionSubscriptionLoginInteraction,
  supportsAiSessionSubscriptionOperation,
} from "../src/ai-session-provider-capabilities.ts";

const baseCapability = { agent: "codex", actions: {}, timeline: {} };

test("missing or malformed subscription capabilities close only the subscription domain", () => {
  assert.deepEqual(normalizeAiSessionSubscriptionCapabilities(baseCapability), {
    status: false,
    loginInteractions: [],
    cancelLogin: false,
    logout: false,
    models: false,
    usage: false,
    notifications: false,
  });
  for (const malformed of ["device-code", null, [], { status: "yes", logout: 1 }]) {
    assert.deepEqual(normalizeAiSessionSubscriptionCapabilities({ ...baseCapability, subscription: malformed }), {
      status: false,
      loginInteractions: [],
      cancelLogin: false,
      logout: false,
      models: false,
      usage: false,
      notifications: false,
    });
  }
  const parsed = AiSessionProviderCapabilitySchema.parse({
    ...baseCapability,
    actions: { create: true },
    modelSelection: { selectModelAtCreate: true, builtinProviders: ["openai"] },
    subscription: "malformed",
  });
  assert.equal(parsed.actions.create, true);
  assert.equal(parsed.modelSelection?.selectModelAtCreate, true);
  assert.deepEqual(parsed.subscription, {
    status: false,
    loginInteractions: [],
    cancelLogin: false,
    logout: false,
    models: false,
    usage: false,
    notifications: false,
  });
  assert.equal(AiSessionProviderCapabilitySchema.parse(baseCapability).subscription, undefined);

  const degraded = AiSessionProviderCapabilitySchema.parse({
    ...baseCapability,
    subscription: { status: "malformed", logout: 1, future: true },
  });
  assert.deepEqual(degraded.subscription, {
    status: false,
    loginInteractions: [],
    cancelLogin: false,
    logout: false,
    models: false,
    usage: false,
    notifications: false,
  });
  assert.equal(supportsAiSessionSubscriptionOperation(degraded, "status"), false);
  assert.equal(supportsAiSessionSubscriptionOperation(degraded, "logout"), false);
});

test("subscription operations and login interactions are negotiated independently", () => {
  const capability = {
    ...baseCapability,
    subscription: {
      status: true,
      loginInteractions: ["browser", "unknown", "browser", 42, "device-code"],
      cancelLogin: true,
      logout: true,
      models: true,
      usage: false,
      notifications: true,
      future: "ignored",
    },
  };
  assert.deepEqual(normalizeAiSessionSubscriptionCapabilities(capability), {
    status: true,
    loginInteractions: ["browser", "device-code"],
    cancelLogin: true,
    logout: true,
    models: true,
    usage: false,
    notifications: true,
  });
  assert.equal(supportsAiSessionSubscriptionOperation(capability, "status"), true);
  assert.equal(supportsAiSessionSubscriptionOperation(capability, "login"), true);
  assert.equal(supportsAiSessionSubscriptionOperation(capability, "cancelLogin"), true);
  assert.equal(supportsAiSessionSubscriptionOperation(capability, "logout"), true);
  assert.equal(supportsAiSessionSubscriptionOperation(capability, "models"), true);
  assert.equal(supportsAiSessionSubscriptionOperation(capability, "usage"), false);
  assert.equal(supportsAiSessionSubscriptionOperation(capability, "notifications"), true);
  assert.equal(supportsAiSessionSubscriptionLoginInteraction(capability, "browser"), true);
  assert.equal(supportsAiSessionSubscriptionLoginInteraction(capability, "device-code"), true);

  const browserOnly = { ...baseCapability, subscription: { status: true, loginInteractions: ["browser"] } };
  assert.equal(supportsAiSessionSubscriptionOperation(browserOnly, "login"), true);
  assert.equal(supportsAiSessionSubscriptionLoginInteraction(browserOnly, "device-code"), false);
  assert.equal(supportsAiSessionSubscriptionOperation(browserOnly, "cancelLogin"), false);
  assert.equal(supportsAiSessionSubscriptionOperation(browserOnly, "logout"), false);
  assert.equal(supportsAiSessionSubscriptionOperation(browserOnly, "models"), false);
  assert.equal(supportsAiSessionSubscriptionOperation(browserOnly, "notifications"), false);
});

test("built-in provider capability negotiation only closes unknown or malformed sources", () => {
  assert.deepEqual(normalizeAiSessionModelSelectionCapabilities(baseCapability).builtinProviders, []);
  assert.equal(supportsAiSessionBuiltinModelProvider(baseCapability, "openai"), false);

  const parsed = AiSessionProviderCapabilitySchema.parse({
    ...baseCapability,
    modelSelection: {
      selectModelAtCreate: true,
      builtinProviders: ["unknown", "openai", "openai", 42, "other"],
    },
  });
  assert.equal(parsed.modelSelection?.selectModelAtCreate, true);
  assert.deepEqual(parsed.modelSelection?.builtinProviders, ["openai"]);
  assert.equal(supportsAiSessionBuiltinModelProvider(parsed, "openai"), true);

  const malformed = AiSessionProviderCapabilitySchema.parse({
    ...baseCapability,
    modelSelection: { selectModelAtCreate: true, builtinProviders: 42 },
  });
  assert.equal(malformed.modelSelection?.selectModelAtCreate, true);
  assert.deepEqual(malformed.modelSelection?.builtinProviders, []);

  const stringQuery = AiSessionProviderCapabilitySchema.parse({
    ...baseCapability,
    modelSelection: { builtinProviders: "openai,unknown,openai" },
  });
  assert.deepEqual(stringQuery.modelSelection?.builtinProviders, ["openai"]);
});

test("consumer hierarchy carries built-in provider opt-in independently from provider capabilities", () => {
  assert.deepEqual(normalizeAiSessionConsumerHierarchyCapabilities(undefined), {
    subagents: false,
    nextInputSuggestion: false,
    resourceMentions: false,
    browserTargetMentions: false,
    sideChats: false,
    builtinProviders: [],
  });
  assert.deepEqual(normalizeAiSessionConsumerHierarchyCapabilities({
    sideChats: true,
    builtinProviders: ["unknown", "openai", "openai", 42],
    future: true,
  }), {
    subagents: false,
    nextInputSuggestion: false,
    resourceMentions: false,
    browserTargetMentions: false,
    sideChats: true,
    builtinProviders: ["openai"],
  });
  assert.deepEqual(
    normalizeAiSessionConsumerHierarchyCapabilities({ builtinProviders: "openai,unknown" }).builtinProviders,
    ["openai"],
  );
  assert.deepEqual(
    normalizeAiSessionConsumerHierarchyCapabilities({ builtinProviders: { openai: true } }).builtinProviders,
    [],
  );
});

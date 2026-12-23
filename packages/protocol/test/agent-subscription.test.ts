import assert from "node:assert/strict";
import test from "node:test";
import { z } from "zod";

import {
  AgentSubscriptionCatalogPageSchema,
  AgentSubscriptionCatalogQuerySchema,
  AgentSubscriptionEventPayloadSchema,
  AgentSubscriptionEventTopic,
  AgentSubscriptionEventType,
  AgentSubscriptionLoginStartInputSchema,
  AgentSubscriptionLoginStartResultSchema,
  AgentSubscriptionSnapshotSchema,
  AgentSubscriptionUsageSnapshotSchema,
  agentSubscriptionEventRevisionDisposition,
} from "../src/agent-subscription.ts";
import { EventScopeSchema, eventTopic } from "../src/events.ts";
import {
  AiSessionProviderCapabilitySchema,
  normalizeAiSessionSubscriptionCapabilities,
  supportsAiSessionBuiltinModelProvider,
  supportsAiSessionSubscriptionLoginInteraction,
  supportsAiSessionSubscriptionOperation,
} from "../src/ai-session-provider-capabilities.ts";

const now = "2026-12-22T00:00:00.000Z";

test("subscription snapshot exposes only public state and normalizes malformed fields", () => {
  const parsed = AgentSubscriptionSnapshotSchema.parse({
    streamId: " sub_stream ",
    revision: 2,
    state: "future-state",
    loginPending: "yes",
    reloadRequired: true,
    account: {
      email: "  user@example.com  ",
      planType: 42,
      future: true,
    },
    modelsRevision: "bad",
    usageRevision: 4,
    updatedAt: now,
    loginId: "native-login-id",
    verificationUrl: "https://must-not-cross.example",
    userCode: "must-not-cross",
    future: true,
  });

  assert.deepEqual(parsed, {
    streamId: "sub_stream",
    revision: 2,
    state: "unavailable",
    loginPending: false,
    reloadRequired: true,
    account: { email: "user@example.com", planType: undefined },
    modelsRevision: undefined,
    usageRevision: 4,
    updatedAt: now,
  });
  assert.equal("loginId" in parsed, false);
  assert.equal("verificationUrl" in parsed, false);
  assert.equal("userCode" in parsed, false);

  const missingState = AgentSubscriptionSnapshotSchema.parse({
    streamId: "sub_stream",
    revision: 0,
    updatedAt: now,
  });
  assert.equal(missingState.state, "unavailable");
  assert.equal(missingState.loginPending, false);
  assert.equal(missingState.reloadRequired, false);
});

test("login exchange results only expose short-lived HTTPS interactions", () => {
  const result = AgentSubscriptionLoginStartResultSchema.parse({
    interaction: {
      kind: "device-code",
      verificationUrl: "https://auth.openai.com/device",
      userCode: "ABCD-EFGH",
      expiresAt: now,
      loginId: "native-login-id",
    },
    future: true,
  });
  assert.deepEqual(result, {
    interaction: {
      kind: "device-code",
      verificationUrl: "https://auth.openai.com/device",
      userCode: "ABCD-EFGH",
      expiresAt: now,
    },
  });
  assert.equal("loginId" in result.interaction, false);

  assert.equal(AgentSubscriptionLoginStartResultSchema.safeParse({
    interaction: {
      kind: "device-code",
      verificationUrl: "http://auth.openai.com/device",
      userCode: "ABCD-EFGH",
    },
  }).success, false);
  assert.equal(AgentSubscriptionLoginStartResultSchema.safeParse({
    interaction: { kind: "future-login", verificationUrl: "https://auth.openai.com" },
  }).success, false);

  const input = AgentSubscriptionLoginStartInputSchema.parse({
    interaction: "device-code",
    confirmReauthorize: "yes",
    nativeLoginId: "must-not-be-an-input",
  });
  assert.deepEqual(input, { interaction: "device-code", confirmReauthorize: false });
});

test("catalog and usage models preserve stable execution names and visibility", () => {
  const page = AgentSubscriptionCatalogPageSchema.parse({
    streamId: "sub_stream",
    modelsRevision: 3,
    models: [
      {
        modelName: "GPT-5 Display",
        modelUpstreamName: "gpt-5",
        visible: true,
        future: true,
      },
      {
        modelName: "Hidden",
        modelUpstreamName: "gpt-hidden",
        isDefault: "bad",
        visible: "bad",
      },
    ],
    nextCursor: "cursor-2",
    updatedAt: now,
  });
  assert.equal(page.models[0].modelUpstreamName, "gpt-5");
  assert.equal(page.models[0].visible, true);
  assert.equal("future" in page.models[0], false);
  assert.equal(page.models[1].isDefault, undefined);
  assert.equal(page.models[1].visible, false);

  const query = AgentSubscriptionCatalogQuerySchema.parse({
    cursor: " cursor-2 ",
    streamId: " sub_stream ",
    modelsRevision: "3",
    future: true,
  });
  assert.deepEqual(query, {
    cursor: "cursor-2",
    streamId: "sub_stream",
    modelsRevision: 3,
  });

  const usage = AgentSubscriptionUsageSnapshotSchema.parse({
    streamId: "sub_stream",
    usageRevision: 5,
    windows: [{
      id: "primary",
      usedPercent: 12.5,
      windowDurationMinutes: 300,
      resetsAt: now,
      future: true,
    }, {
      id: "secondary",
      resetsAt: "not-a-date",
    }],
    updatedAt: now,
    future: true,
  });
  assert.equal(usage.windows[0].usedPercent, 12.5);
  assert.equal(usage.windows[0].windowDurationMinutes, 300);
  assert.equal(usage.windows[1].resetsAt, undefined);
});

test("event revision disposition detects stream changes, stale events and gaps", () => {
  const payload = AgentSubscriptionEventPayloadSchema.parse({
    streamId: "sub_stream",
    revision: 3,
    state: "authenticated",
    loginPending: false,
    reloadRequired: false,
    modelsRevision: 2,
    usageRevision: 4,
    updatedAt: now,
    loginId: "must-not-cross",
    verificationUrl: "https://must-not-cross.example",
  });
  assert.equal("loginId" in payload, false);
  assert.equal("verificationUrl" in payload, false);
  assert.equal(payload.modelsRevision, 2);
  assert.equal(payload.usageRevision, 4);

  assert.equal(eventTopic(AgentSubscriptionEventType.Updated), AgentSubscriptionEventTopic);
  assert.deepEqual(EventScopeSchema.parse({ instanceId: "ins_one", agent: "codex" }), {
    instanceId: "ins_one",
    agent: "codex",
  });

  assert.equal(agentSubscriptionEventRevisionDisposition(undefined, payload), "gap");
  assert.equal(agentSubscriptionEventRevisionDisposition(
    { streamId: "sub_stream", revision: 2 },
    payload,
  ), "apply");
  assert.equal(agentSubscriptionEventRevisionDisposition(
    { streamId: "sub_stream", revision: 3 },
    payload,
  ), "stale");
  assert.equal(agentSubscriptionEventRevisionDisposition(
    { streamId: "other_stream", revision: 2 },
    payload,
  ), "gap");
  assert.equal(agentSubscriptionEventRevisionDisposition(
    { streamId: "sub_stream", revision: 1 },
    payload,
  ), "gap");
});

test("v0.0.78 provider capabilities ignore additive subscription and built-in fields", () => {
  // Compatibility for v0.0.78: these validators copy the released provider and
  // selection shapes. Old consumers ignore or strip additive fields and retain
  // the entity-only selection contract.
  const v0078SelectionSchema = z.object({
    selectModelAtCreate: z.boolean().default(false),
    selectProviderAtCreate: z.boolean().default(false),
    selectModelAtResume: z.boolean().default(false),
    selectProviderAtResume: z.boolean().default(false),
    switchModelWithinProvider: z.boolean().default(false),
    switchProviderDuringSession: z.boolean().default(false),
    stableIdentity: z.boolean().default(false),
  }).strip();
  const v0078ProviderSchema = z.object({
    agent: z.string().trim().min(1).max(120),
    actions: z.object({
      create: z.boolean().default(false),
      send: z.boolean().default(false),
      queue: z.boolean().default(false),
      steer: z.boolean().default(false),
      interrupt: z.boolean().default(false),
      archive: z.boolean().default(false),
      delete: z.boolean().default(false),
      fork: z.boolean().default(false),
      rename: z.boolean().default(false),
      approvalDecisions: z.array(z.enum(["allow", "deny", "skip"])).default([]),
    }).passthrough(),
    permissionModes: z.array(z.string()).optional(),
    timeline: z.object({
      sessionRead: z.boolean().default(false),
      turnRead: z.boolean().default(false),
      liveItems: z.boolean().default(false),
    }).passthrough(),
    modelSelection: v0078SelectionSchema.optional(),
  }).passthrough();

  const currentCapability = AiSessionProviderCapabilitySchema.parse({
    agent: "codex",
    actions: {
      create: true,
      send: true,
      queue: true,
      steer: true,
      interrupt: true,
      archive: true,
      delete: true,
      fork: true,
      rename: true,
      approvalDecisions: [],
    },
    permissionModes: [],
    timeline: { sessionRead: true, turnRead: true, liveItems: true },
    modelSelection: {
      selectModelAtCreate: true,
      builtinProviders: ["openai"],
    },
    subscription: {
      status: true,
      loginInteractions: ["device-code"],
      cancelLogin: true,
      logout: true,
      models: true,
      usage: true,
      notifications: true,
    },
  });
  const oldView = v0078ProviderSchema.parse(currentCapability);
  assert.equal(oldView.agent, "codex");
  assert.equal(oldView.modelSelection?.selectModelAtCreate, true);
  assert.equal("builtinProviders" in (oldView.modelSelection || {}), false);
  assert.equal(oldView.modelSelection?.stableIdentity, false);

  const legacyCapability = AiSessionProviderCapabilitySchema.parse({
    agent: "codex",
    actions: {
      create: true,
      send: true,
      queue: true,
      steer: true,
      interrupt: true,
      archive: true,
      delete: true,
      fork: true,
      rename: true,
      approvalDecisions: [],
    },
    permissionModes: [],
    timeline: { sessionRead: true, turnRead: true, liveItems: true },
    modelSelection: { selectModelAtCreate: true },
  });
  assert.deepEqual(normalizeAiSessionSubscriptionCapabilities(legacyCapability), {
    status: false,
    loginInteractions: [],
    cancelLogin: false,
    logout: false,
    models: false,
    usage: false,
    notifications: false,
  });
  assert.equal(supportsAiSessionSubscriptionOperation(legacyCapability, "login"), false);
  assert.equal(supportsAiSessionBuiltinModelProvider(legacyCapability, "openai"), false);

  assert.equal(supportsAiSessionSubscriptionOperation(currentCapability, "status"), true);
  assert.equal(supportsAiSessionSubscriptionOperation(currentCapability, "login"), true);
  assert.equal(supportsAiSessionSubscriptionOperation(currentCapability, "cancelLogin"), true);
  assert.equal(supportsAiSessionSubscriptionOperation(currentCapability, "logout"), true);
  assert.equal(supportsAiSessionSubscriptionOperation(currentCapability, "models"), true);
  assert.equal(supportsAiSessionSubscriptionOperation(currentCapability, "usage"), true);
  assert.equal(supportsAiSessionSubscriptionOperation(currentCapability, "notifications"), true);
  assert.equal(supportsAiSessionSubscriptionLoginInteraction(currentCapability, "device-code"), true);
  assert.equal(supportsAiSessionSubscriptionLoginInteraction(currentCapability, "browser"), false);
  assert.equal(supportsAiSessionBuiltinModelProvider(currentCapability, "openai"), true);
});

test("v0.0.78 event envelopes accept additive subscription notifications without dropping their scope", () => {
  // Compatibility for v0.0.78: the released stream parsed these envelope and
  // scope shapes with passthrough. It ignored the unknown event type later, but
  // the transport frame itself must remain valid and preserve routing scope.
  const v0078ScopeSchema = z.object({
    nodeId: z.string().optional(),
    instanceId: z.string().optional(),
  }).passthrough();
  const v0078EventEnvelopeSchema = z.object({
    v: z.literal(1),
    id: z.string().min(1),
    seq: z.number().finite(),
    type: z.string().min(1),
    topic: z.string().min(1),
    createdAt: z.string().datetime(),
    payload: z.unknown(),
    scope: v0078ScopeSchema.optional(),
  }).passthrough();
  const envelope = {
    v: 1 as const,
    id: "event_agent_subscription",
    seq: 1,
    type: AgentSubscriptionEventType.Updated,
    topic: AgentSubscriptionEventTopic,
    createdAt: now,
    payload: {
      streamId: "ags_instance_codex",
      revision: 1,
      state: "not-authenticated",
      loginPending: false,
      reloadRequired: false,
      updatedAt: now,
    },
    scope: { nodeId: "node_one", instanceId: "instance_one", agent: "codex" },
  };

  const parsed = v0078EventEnvelopeSchema.parse(envelope);
  assert.equal(parsed.type, AgentSubscriptionEventType.Updated);
  assert.equal(parsed.topic, AgentSubscriptionEventTopic);
  assert.equal(parsed.scope.agent, "codex");
  assert.equal(eventTopic(AgentSubscriptionEventType.Updated), AgentSubscriptionEventTopic);
});

import assert from "node:assert/strict";
import test from "node:test";

import {
  AiSessionEventType,
  AiSessionHistoryItemSchema,
  AiSessionHistoryListSchema,
  AiSessionLineageSchema,
  AiSessionSideChatCreateInputSchema,
  AiSessionSideChatCreateResultSchema,
  AiSessionSideChatDeleteResultSchema,
  AiSessionSideChatListSchema,
  AiSessionSideChatSummarySchema,
  AiSessionSummarySchema,
  aiSessionSideChatParentProviderSessionId,
  emptyAiSessionsSnapshot,
  isAiSessionRootSession,
  isAiSessionSideChat,
  isAiSessionSideChatLineage,
  normalizeAiSessionLineage,
  projectAiSessionDeltaForConsumer,
  projectAiSessionHistoryListForConsumer,
  projectAiSessionStreamEventForConsumer,
  projectAiSessionsSnapshotForConsumer,
  supportsAiSessionSideChatEphemeral,
} from "../src/ai-sessions.ts";
import {
  AiSessionConsumerHierarchyCapabilitiesSchema,
  AiSessionProviderCapabilitySchema,
  normalizeAiSessionConsumerHierarchyCapabilities,
} from "../src/ai-session-provider-capabilities.ts";
import { deriveAiSessionForest } from "../src/ai-session-hierarchy.ts";

const now = "2026-12-05T00:00:00.000Z";
const meta = {
  streamId: "stream",
  instanceId: "instance",
  revision: 2,
  previousRevision: 1,
  traceId: "trace",
  generatedAt: now,
  reason: "provider-event",
};

function rootSession(id = "ais_root") {
  return AiSessionSummarySchema.parse({
    id,
    agent: "codex",
    providerSessionId: "thread-root",
    status: "idle",
    phase: "unknown",
    startedAt: now,
    updatedAt: now,
  });
}

function sideChatSession(id = "ais_side") {
  return AiSessionSummarySchema.parse({
    id,
    agent: "codex",
    providerSessionId: "thread-side",
    lineage: { kind: "side-chat", parentProviderSessionId: "thread-root" },
    status: "idle",
    phase: "unknown",
    startedAt: now,
    updatedAt: now,
  });
}

test("ephemeral side-chat capability degrades independently from older provider actions", () => {
  const base = { agent: "codex", actions: {}, timeline: {} };
  assert.equal(supportsAiSessionSideChatEphemeral(base.actions), false);
  assert.equal(AiSessionProviderCapabilitySchema.parse(base).actions.sideChat, undefined);

  const supported = AiSessionProviderCapabilitySchema.parse({
    ...base,
    actions: { sideChat: { ephemeral: true, futureMode: "persistent" } },
  });
  assert.equal(supportsAiSessionSideChatEphemeral(supported.actions.sideChat), true);
  const parsedActions = AiSessionProviderCapabilitySchema.parse({
    ...base,
    actions: { sideChat: { ephemeral: true }, fork: true },
  }).actions;
  assert.deepEqual(parsedActions.sideChat, { ephemeral: true });
  assert.equal(parsedActions.fork, true);

  assert.equal(supportsAiSessionSideChatEphemeral({ ephemeral: "yes" }), false);
  assert.equal(supportsAiSessionSideChatEphemeral(true), false);
  assert.equal(supportsAiSessionSideChatEphemeral({ future: true }), false);
});

test("consumer hierarchy opt-in defaults off for v0.0.67 and preserves provider capabilities", () => {
  assert.deepEqual(normalizeAiSessionConsumerHierarchyCapabilities(undefined), {
    subagents: false,
    nextInputSuggestion: false,
    resourceMentions: false,
    browserTargetMentions: false,
    sideChats: false,
    builtinProviders: [],
  });
  assert.deepEqual(AiSessionConsumerHierarchyCapabilitiesSchema.parse({
    subagents: true,
    nextInputSuggestion: true,
    future: true,
  }), {
    subagents: true,
    nextInputSuggestion: true,
    resourceMentions: false,
    browserTargetMentions: false,
    sideChats: false,
    builtinProviders: [],
  });
  assert.equal(AiSessionConsumerHierarchyCapabilitiesSchema.parse({ sideChats: true }).sideChats, true);
});

test("side-chat lineage has no mode and survives additive older-version sanitization", () => {
  const sideChat = { kind: "side-chat", parentProviderSessionId: "thread-root" };
  const fork = { kind: "fork", parentProviderSessionId: "thread-root", throughTurnId: "turn-1" };
  assert.deepEqual(AiSessionLineageSchema.parse(sideChat), sideChat);
  assert.deepEqual(normalizeAiSessionLineage({ ...sideChat, futureField: true }), sideChat);
  assert.deepEqual(normalizeAiSessionLineage({ ...sideChat, mode: "persistent" }), sideChat);
  assert.deepEqual(AiSessionLineageSchema.parse({ ...sideChat, mode: "ephemeral" }), sideChat);
  assert.deepEqual(AiSessionLineageSchema.parse({ ...sideChat, parentSessionId: "derived" }), sideChat);
  assert.deepEqual(normalizeAiSessionLineage({ ...fork, futureField: true }), fork);

  assert.equal(isAiSessionSideChatLineage(sideChat), true);
  assert.equal(isAiSessionSideChat({ lineage: sideChat }), true);
  assert.equal(isAiSessionRootSession({ lineage: sideChat }), false);
  assert.equal(isAiSessionRootSession({ lineage: fork }), true);
  assert.equal(aiSessionSideChatParentProviderSessionId({ lineage: sideChat }), "thread-root");
});

test("side-chat wire models do not accept a persistence mode", () => {
  assert.deepEqual(AiSessionSideChatCreateInputSchema.parse({ clientRequestId: "request_side" }), {
    clientRequestId: "request_side",
  });
  assert.deepEqual(AiSessionSideChatCreateInputSchema.parse({
    clientRequestId: "request_side",
    mode: "ephemeral",
  }), { clientRequestId: "request_side" });
  assert.equal(AiSessionSideChatCreateInputSchema.safeParse({ clientRequestId: "" }).success, false);

  const created = {
    disposition: "created",
    aiSessionId: "ais_side",
    providerSessionId: "thread-side",
    parentAiSessionId: "ais_root",
  };
  assert.deepEqual(AiSessionSideChatCreateResultSchema.parse(created), created);
  assert.equal("mode" in AiSessionSideChatCreateResultSchema.parse({ ...created, mode: "ephemeral" }), false);

  const summary = {
    aiSessionId: "ais_side",
    providerSessionId: "thread-side",
    parentAiSessionId: "ais_root",
    status: "running",
    updatedAt: now,
  };
  assert.deepEqual(AiSessionSideChatSummarySchema.parse(summary), summary);
  assert.deepEqual(AiSessionSideChatListSchema.parse({ items: [summary] }), { items: [summary] });
  assert.equal("mode" in AiSessionSideChatSummarySchema.parse({ ...summary, mode: "persistent" }), false);

  assert.deepEqual(AiSessionSideChatDeleteResultSchema.parse({
    disposition: "already-deleted",
    aiSessionId: "ais_side",
    parentAiSessionId: "ais_root",
  }), {
    disposition: "already-deleted",
    aiSessionId: "ais_side",
    parentAiSessionId: "ais_root",
  });
});

test("authority projections hide side chats unless the consumer explicitly opts in", () => {
  const parent = rootSession();
  const side = sideChatSession();
  const snapshot = { ...emptyAiSessionsSnapshot(now), sessions: [parent, side] };

  assert.deepEqual(projectAiSessionsSnapshotForConsumer(snapshot, undefined).sessions.map((session) => session.id), ["ais_root"]);
  assert.deepEqual(projectAiSessionsSnapshotForConsumer(snapshot, { subagents: true, nextInputSuggestion: true })
    .sessions.map((session) => session.id), ["ais_root"]);
  assert.deepEqual(projectAiSessionsSnapshotForConsumer(snapshot, { sideChats: true })
    .sessions.map((session) => session.id), ["ais_root", "ais_side"]);

  const delta = {
    streamId: "stream",
    instanceId: "instance",
    sinceRevision: 1,
    latestRevision: 2,
    earliestRetainedRevision: 1,
    events: [{
      type: AiSessionEventType.Patch,
      payload: { meta, upserted: [parent, side], removed: [] },
    }],
  };
  assert.deepEqual(projectAiSessionDeltaForConsumer(delta as never, undefined)
    .events[0].type === AiSessionEventType.Patch
    ? projectAiSessionDeltaForConsumer(delta as never, undefined).events[0].payload.upserted.map((session) => session.id)
    : [], ["ais_root"]);
  assert.deepEqual(projectAiSessionDeltaForConsumer(delta as never, { sideChats: true })
    .events[0].type === AiSessionEventType.Patch
    ? projectAiSessionDeltaForConsumer(delta as never, { sideChats: true }).events[0].payload.upserted.map((session) => session.id)
    : [], ["ais_root", "ais_side"]);

  const stream = { type: AiSessionEventType.Patch, payload: delta.events[0].payload } as const;
  const projected = projectAiSessionStreamEventForConsumer(stream, undefined);
  assert.deepEqual(projected.type === AiSessionEventType.Patch
    ? projected.payload.upserted.map((session) => session.id)
    : [], ["ais_root"]);
  const retained = projectAiSessionStreamEventForConsumer(stream, { sideChats: true });
  assert.deepEqual(retained.type === AiSessionEventType.Patch
    ? retained.payload.upserted.map((session) => session.id)
    : [], ["ais_root", "ais_side"]);
});

test("history never restores an ephemeral side chat into the durable catalog", () => {
  const item = AiSessionHistoryItemSchema.parse({
    id: "ais_side",
    agent: "codex",
    creationSource: "ai-session",
    providerSessionId: "thread-side",
    lineage: { kind: "side-chat", parentProviderSessionId: "thread-root" },
    cwd: "/workspace",
    lastActiveAt: now,
    archivedAt: now,
  });
  const list = AiSessionHistoryListSchema.parse({ items: [item] });
  assert.deepEqual(projectAiSessionHistoryListForConsumer(list, undefined), { items: [] });
  assert.deepEqual(projectAiSessionHistoryListForConsumer(list, { subagents: true }), { items: [] });
  assert.equal(projectAiSessionHistoryListForConsumer(list, { sideChats: true }).items[0].lineage?.kind, "side-chat");
});

test("side-chat hierarchy is parent-scoped and an orphan is never promoted to a root", () => {
  const parent = {
    id: "ais_root",
    instanceId: "instance",
    agent: "codex",
    providerSessionId: "thread-root",
    updatedAt: now,
  };
  const side = {
    id: "ais_side",
    instanceId: "instance",
    agent: "codex",
    providerSessionId: "thread-side",
    lineage: { kind: "side-chat" as const, parentProviderSessionId: "thread-root" },
    updatedAt: now,
  };
  const forest = deriveAiSessionForest([parent, side]);
  assert.deepEqual(forest.roots.map((node) => node.session.id), ["ais_root"]);
  assert.deepEqual(forest.roots[0].children.map((node) => node.session.id), ["ais_side"]);

  const orphan = deriveAiSessionForest([{ ...side, lineage: { kind: "side-chat", parentProviderSessionId: "missing" } }]);
  assert.deepEqual(orphan.roots, []);
  assert.equal(orphan.nodesById.has("ais_side"), true);
  assert.equal(orphan.diagnostics.some((diagnostic) => diagnostic.code === "orphan-parent"), true);
});

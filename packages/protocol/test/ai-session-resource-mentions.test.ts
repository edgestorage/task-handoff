import assert from "node:assert/strict";
import test from "node:test";
import {
  AI_SESSION_RESOURCE_MENTION_MAX_CANDIDATES,
  AI_SESSION_TERMINAL_SNAPSHOT_MAX_BYTES,
  AiSessionReferenceSchema,
  AiSessionQueueSchema,
  AiSessionResourceMentionCandidateSchema,
  AiSessionResourceMentionCatalogSchema,
  AiSessionResourceMentionQuerySchema,
  AiSessionTerminalSnapshotSchema,
  AiSessionUserMessageDetailSchema,
  aiSessionReferencesForMentions,
  aiSessionResourceReferenceMatchesInstance,
  createAiSessionResourceMentionPath,
  parseAiSessionResourceMentionPath,
  projectAiSessionQueueMentions,
  projectAiSessionTurnMentions,
  projectAiSessionsSnapshotForConsumer,
} from "../src/ai-sessions.ts";
import {
  normalizeAiSessionHierarchyCapabilities,
  normalizeAiSessionMentionCapabilities,
  supportsAiSessionComposerMentionKind,
  supportsAiSessionMentionKind,
  supportsAiSessionMentionReferenceKind,
} from "../src/ai-session-provider-capabilities.ts";
import {
  ControlPlaneInstanceDirectoryCapabilitiesSchema,
  directoryAiSessionComposerMentionCapabilities,
  supportsDirectoryAiSessionResourceMentions,
} from "../src/control-plane-directory.ts";
import { supportsAiSessionResourceMentions, supportsAiSessionTerminalSnapshot } from "../src/control-plane.ts";

const terminalReference = {
  kind: "terminal" as const,
  name: "Build terminal",
  path: "terminal://ins_0000000000001/app_0000000000001",
};
const aiSessionReference = {
  kind: "ai-session" as const,
  name: "Planner",
  path: "session://ins_0000000000001/ses_0000000000001",
};
const skillReference = {
  kind: "skill" as const,
  name: "docs",
  path: "/workspace/.agents/skills/docs/SKILL.md",
};

test("resource references use strict canonical instance-scoped URIs", () => {
  assert.deepEqual(AiSessionReferenceSchema.parse(terminalReference), terminalReference);
  assert.deepEqual(AiSessionReferenceSchema.parse(aiSessionReference), aiSessionReference);
  assert.deepEqual(parseAiSessionResourceMentionPath("terminal", terminalReference.path), {
    instanceId: "ins_0000000000001",
    resourceId: "app_0000000000001",
  });
  assert.equal(aiSessionResourceReferenceMatchesInstance(terminalReference, "ins_0000000000001"), true);
  assert.equal(aiSessionResourceReferenceMatchesInstance(terminalReference, "ins_0000000000002"), false);
  assert.equal(createAiSessionResourceMentionPath("ai-session", "ins_0000000000001", "ses_0000000000001"), aiSessionReference.path);

  for (const path of [
    "terminal://ins_0000000000001",
    "terminal://ins_0000000000001/app_1/extra",
    "terminal://ins_0000000000001/app 1",
    "terminal://ins_0000000000001/app?1",
    "terminal://ins_0000000000001/app#1",
    "terminal://ins_0000000000001/app\\1",
    "terminal://ins_0000000000001/app\uFEFF1",
    "terminal://ins\uFEFF0000000000001/app_1",
    "session://ins_0000000000001/ses_1",
    "terminal:///app_1",
  ]) {
    assert.equal(AiSessionReferenceSchema.safeParse({ ...terminalReference, path }).success, false, path);
  }
  assert.equal(AiSessionReferenceSchema.safeParse({ ...terminalReference, kind: "unknown" }).success, false);
  assert.equal(AiSessionReferenceSchema.safeParse({ ...terminalReference, path: `terminal://ins/${"x".repeat(4096)}` }).success, false);
});

test("resource candidates and terminal snapshots are bounded wire models", () => {
  const candidate = {
    kind: "terminal",
    name: "Build terminal",
    description: "Running tests",
    path: terminalReference.path,
    status: "running",
    cwd: "/workspace",
    summary: "tests are running",
  };
  assert.deepEqual(AiSessionResourceMentionCandidateSchema.parse(candidate), candidate);
  assert.equal(AiSessionResourceMentionCandidateSchema.safeParse({ ...candidate, path: aiSessionReference.path }).success, false);
  assert.equal(AiSessionResourceMentionCandidateSchema.safeParse({ ...candidate, kind: "ai-session", path: aiSessionReference.path, summary: "x".repeat(1001) }).success, false);
  assert.equal(AiSessionResourceMentionCatalogSchema.safeParse({
    sessionId: "ses_0000000000001",
    cwd: "/workspace",
    query: "build",
    candidates: Array.from({ length: AI_SESSION_RESOURCE_MENTION_MAX_CANDIDATES + 1 }, () => candidate),
  }).success, false);
  assert.deepEqual(AiSessionResourceMentionQuerySchema.parse({}), { query: "" });
  assert.deepEqual(AiSessionResourceMentionQuerySchema.parse({ query: "  build  " }), { query: "build" });
  assert.equal(AiSessionResourceMentionQuerySchema.safeParse({ query: "x".repeat(241) }).success, false);
  assert.equal(AiSessionResourceMentionQuerySchema.safeParse({ query: "build", extra: true }).success, false);

  const snapshot = {
    instanceId: "ins_0000000000001",
    appSessionId: "app_0000000000001",
    title: "Build terminal",
    status: "running",
    cwd: "/workspace",
    content: "one\ntwo",
    requestedLines: 200,
    lineCount: 2,
    columnCount: 80,
    byteCount: 7,
    truncated: false,
    capturedAt: "2026-12-03T00:00:00.000Z",
  };
  assert.deepEqual(AiSessionTerminalSnapshotSchema.parse(snapshot), snapshot);
  assert.equal(AiSessionTerminalSnapshotSchema.safeParse({ ...snapshot, byteCount: 8 }).success, false);
  assert.equal(AiSessionTerminalSnapshotSchema.safeParse({ ...snapshot, lineCount: 1 }).success, false);
  assert.equal(AiSessionTerminalSnapshotSchema.safeParse({ ...snapshot, content: "x".repeat(AI_SESSION_TERMINAL_SNAPSHOT_MAX_BYTES + 1) }).success, false);
});

test("resource capability fields default off and malformed values do not disable legacy mentions", () => {
  const legacy = { agent: "codex", actions: {}, timeline: {} };
  const absent = normalizeAiSessionMentionCapabilities(legacy);
  assert.equal(absent.terminal, false);
  assert.equal(absent.aiSessions, false);
  assert.equal(absent.references.terminal, false);
  assert.equal(absent.references.aiSessions, false);

  const malformed = normalizeAiSessionMentionCapabilities({
    ...legacy,
    mentions: {
      files: true,
      terminal: "yes",
      aiSessions: true,
      references: { files: true, terminal: "yes", aiSessions: true },
    },
  });
  assert.equal(malformed.files, true);
  assert.equal(malformed.terminal, false);
  assert.equal(malformed.aiSessions, true);
  assert.equal(malformed.references.files, true);
  assert.equal(malformed.references.terminal, false);
  assert.equal(malformed.references.aiSessions, true);
  assert.equal(supportsAiSessionMentionKind(malformed, "terminal"), false);
  assert.equal(supportsAiSessionMentionKind(malformed, "ai-session"), true);
  assert.equal(supportsAiSessionMentionReferenceKind(malformed, "terminal"), false);
  assert.equal(supportsAiSessionMentionReferenceKind(malformed, "ai-session"), true);

  const hierarchy = normalizeAiSessionHierarchyCapabilities({
    agent: "codex",
    actions: {},
    timeline: {},
    hierarchy: {
      subagents: true,
      nextInputSuggestion: true,
      resourceMentions: "yes",
    },
  });
  assert.equal(hierarchy.subagents, true);
  assert.equal(hierarchy.nextInputSuggestion, true);
  assert.equal(hierarchy.resourceMentions, false);

  assert.equal(supportsAiSessionResourceMentions({ features: { aiSessionResourceMentions: true } }), true);
  assert.equal(supportsAiSessionResourceMentions({ features: { aiSessionResourceMentions: "yes" } }), false);
  assert.equal(supportsAiSessionTerminalSnapshot({ features: { aiSessionResourceMentions: true } }), true);
  assert.equal(supportsAiSessionTerminalSnapshot({ features: { aiSessionResourceMentions: false } }), false);
  assert.equal(supportsAiSessionTerminalSnapshot({ features: {} }), false);
  assert.equal(supportsDirectoryAiSessionResourceMentions(ControlPlaneInstanceDirectoryCapabilitiesSchema.parse({
    aiSessionResourceMentions: true,
  })), true);
});

test("composer resource categories require instance discovery and provider reference binding", () => {
  const provider = {
    agent: "codex",
    actions: {},
    timeline: {},
    mentions: {
      files: true,
      terminal: true,
      aiSessions: true,
      references: { files: true, terminal: true, aiSessions: true },
    },
  };
  const enabled = ControlPlaneInstanceDirectoryCapabilitiesSchema.parse({
    aiSessionResourceMentions: true,
    aiSessionProviders: [provider],
  });
  const mentions = directoryAiSessionComposerMentionCapabilities(enabled, "codex");
  assert.equal(mentions.terminal, true);
  assert.equal(mentions.aiSessions, true);
  assert.equal(supportsAiSessionComposerMentionKind(mentions, "terminal"), true);
  assert.equal(supportsAiSessionComposerMentionKind(mentions, "ai-session"), true);
  assert.equal(supportsAiSessionComposerMentionKind(mentions, "file"), true);

  const instanceDisabled = ControlPlaneInstanceDirectoryCapabilitiesSchema.parse({
    aiSessionResourceMentions: false,
    aiSessionProviders: [provider],
  });
  const disabledMentions = directoryAiSessionComposerMentionCapabilities(instanceDisabled, "codex");
  assert.equal(disabledMentions.terminal, false);
  assert.equal(disabledMentions.aiSessions, false);
  assert.equal(disabledMentions.references.terminal, false);
  assert.equal(disabledMentions.references.aiSessions, false);

  const candidateOnly = ControlPlaneInstanceDirectoryCapabilitiesSchema.parse({
    aiSessionResourceMentions: true,
    aiSessionProviders: [{
      ...provider,
      mentions: { terminal: true, aiSessions: true, references: { terminal: false, aiSessions: true } },
    }],
  });
  const candidateOnlyMentions = directoryAiSessionComposerMentionCapabilities(candidateOnly, "codex");
  assert.equal(supportsAiSessionMentionKind(candidateOnlyMentions, "terminal"), false);
  assert.equal(supportsAiSessionMentionReferenceKind(candidateOnlyMentions, "terminal"), false);
  assert.equal(supportsAiSessionComposerMentionKind(candidateOnlyMentions, "terminal"), false);
  assert.equal(supportsAiSessionComposerMentionKind(candidateOnlyMentions, "ai-session"), true);
});

test("legacy projections strip resource spans and references unless explicitly opted in", () => {
  const text = "@docs @term @planner";
  const mentions = [
    { start: 0, end: 5, reference: skillReference },
    { start: 6, end: 11, reference: terminalReference },
    { start: 12, end: 20, reference: aiSessionReference },
  ];
  assert.equal(aiSessionReferencesForMentions([mentions[1]!, mentions[1]!, mentions[2]!]).length, 2);
  const message = AiSessionUserMessageDetailSchema.parse({ id: "message", text, attachments: [], mentions });
  const turn = { userMessages: [message] };
  assert.deepEqual(projectAiSessionTurnMentions(turn, true, false).userMessages?.[0]?.mentions, [mentions[0]]);
  assert.deepEqual(projectAiSessionTurnMentions(turn, true, true).userMessages?.[0]?.mentions, mentions);
  assert.equal(projectAiSessionTurnMentions(turn, false, false).userMessages?.[0]?.mentions, undefined);
  assert.deepEqual(projectAiSessionTurnMentions(turn, false, true).userMessages?.[0]?.mentions, mentions);

  const queue = AiSessionQueueSchema.parse({
    revision: 3,
    pendingCount: 1,
    items: [{
      id: "queue_1",
      message: text,
      references: [skillReference, terminalReference, aiSessionReference],
      mentions,
      createdAt: "2026-12-03T00:00:00.000Z",
      updatedAt: "2026-12-03T00:00:00.000Z",
    }],
  });
  const legacyQueue = projectAiSessionQueueMentions(queue, true, false);
  assert.deepEqual(legacyQueue.items[0]?.references, [skillReference]);
  assert.deepEqual(legacyQueue.items[0]?.mentions, [mentions[0]]);
  assert.deepEqual(projectAiSessionQueueMentions(queue, true, true), queue);
  const unannotated = projectAiSessionQueueMentions(queue, false, false);
  assert.deepEqual(unannotated.items[0]?.references, [skillReference]);
  assert.equal(unannotated.items[0]?.mentions, undefined);

  const snapshot = {
    runningCount: 1,
    waitingCount: 0,
    staleCount: 0,
    updatedAt: "2026-12-03T00:00:00.000Z",
    sessions: [{
      id: "ses_0000000000002",
      agent: "codex",
      creationSource: "ai-session",
      providerSessionId: "thread_2",
      cwd: "/workspace",
      status: "running",
      phase: "unknown",
      startedAt: "2026-12-03T00:00:00.000Z",
      updatedAt: "2026-12-03T00:00:00.000Z",
      queue,
    }],
  };
  const projected = projectAiSessionsSnapshotForConsumer(snapshot, {
    subagents: true,
    nextInputSuggestion: true,
    resourceMentions: false,
  });
  assert.deepEqual(projected.sessions[0]?.queue.items[0]?.references, [skillReference]);
  assert.deepEqual(projected.sessions[0]?.queue.items[0]?.mentions, [mentions[0]]);
  const retained = projectAiSessionsSnapshotForConsumer(snapshot, {
    subagents: true,
    nextInputSuggestion: true,
    resourceMentions: true,
  });
  assert.equal(retained, snapshot);
});

test("resource claim models round-trip through JSON without hidden fields", () => {
  const candidate = AiSessionResourceMentionCandidateSchema.parse({
    kind: "ai-session",
    name: "Planner",
    path: aiSessionReference.path,
    status: "waiting",
    cwd: "/workspace",
    summary: "waiting for review",
  });
  assert.deepEqual(AiSessionResourceMentionCandidateSchema.parse(JSON.parse(JSON.stringify(candidate))), candidate);
});

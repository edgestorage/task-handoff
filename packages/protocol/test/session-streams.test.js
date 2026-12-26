import assert from "node:assert/strict";
import test from "node:test";

import {
  AiSessionEventMetaSchema,
  AiSessionCreateInputSchema,
  AiSessionCreateRefInputSchema,
  AiSessionCreateResultSchema,
  AiSessionActionCompatibleResponseSchema,
  projectAiSessionActionResponse,
  AiSessionForkInputSchema,
  AiSessionForkResultSchema,
  AiSessionCloseInputSchema,
  AiSessionCloseResultSchema,
  AiSessionEventType,
  AiSessionDeltaResponseSchema,
  AiSessionHistoryIndexSchema,
  AiSessionHistoryDetailSchema,
  AiSessionHistoryItemSchema,
  AiSessionHistoryListSchema,
  AiSessionLineageSchema,
  AI_SESSION_HISTORY_MAX_LIMIT,
  AI_SESSION_HISTORY_MAX_ITEMS,
  AiSessionMessageDeltaEventSchema,
  compactAiSessionMessageDeltaEvent,
  isAiSessionSenderControlPlanePath,
  projectAiSessionQueueForPublicRead,
  normalizeAiSessionMessageDeltaEvent,
  AiSessionTimelineItemDeltaEventSchema,
  compactAiSessionTimelineItemDeltaEvent,
  normalizeAiSessionTimelineItemDeltaEvent,
  AiSessionMentionCandidateSchema,
  AiSessionMentionFileSearchSchema,
  AiSessionMessageInputSchema,
  AiSessionMessageRefInputSchema,
  AiSessionOpenAppInputSchema,
  AiSessionOpenAppResultSchema,
  AiSessionQueueEditInputSchema,
  AiSessionQueueMutationResponseSchema,
  AiSessionQueueReorderInputSchema,
  AiSessionReferenceSchema,
  AiSessionRealtimeInputSchema,
  isAiSessionAbsoluteSkillPath,
  AiSessionStatusSchema,
  AiSessionDetailSchema,
  AiSessionDetailReadSchema,
  AiSessionTurnBodySchema,
  AiSessionTurnBodyReadSchema,
  AiSessionTurnIndexSchema,
  AiSessionTurnIndexReadSchema,
  AiSessionSummarySchema,
  AiSessionResumeInputSchema,
  AiSessionResumeResultSchema,
  AiSessionSubAgentSchema,
  AiSessionToolSchema,
  applyAiSessionStreamEvent,
  emptyAiSessionsSnapshot,
  normalizeAiSessionLineage,
  projectAiSessionDeltaForConsumer,
  projectAiSessionHistoryItemForConsumer,
  projectAiSessionStreamEventForConsumer,
  projectAiSessionsSnapshotForConsumer,
} from "../src/ai-sessions.ts";
import {
  AppSessionEventType,
  activeAppSessionsSnapshotFromRecords,
  appSessionAccessMode,
  applyAppSessionStreamEvent,
  emptyAppSessionsSnapshot,
} from "../src/app-sessions.ts";
import {
  AiSessionMessageSubscriptionReadyEventType,
  AiSessionMessageSubscriptionReadySchema,
  AiSessionTransientSubscriptionSchema,
  aiSessionTransientSubscriptionAccepts,
  SESSION_STREAM_PROTOCOL_VERSION,
  SessionStreamsHelloSchema,
  COMPACT_EVENT_ENVELOPE_VERSION,
  EventWireEnvelopeSchema,
  normalizeEventEnvelope,
  projectEventEnvelope,
} from "../src/events.ts";

const now = "2026-07-13T00:00:00.000Z";

test("app session access mode is derived from the authoritative session kind", () => {
  assert.equal(appSessionAccessMode({ kind: "tty" }), "tty");
  assert.equal(appSessionAccessMode({ kind: "gui" }), "vnc");
  assert.equal(appSessionAccessMode({ kind: "web" }), "web");
  assert.equal(appSessionAccessMode({ kind: "future-kind", appId: "terminal-tty" }), undefined);
});

test("AI session queue schemas expose revisioned edit and reorder inputs", () => {
  const session = AiSessionStatusSchema.parse({
    id: "session-a", agent: "codex", status: "idle", phase: "unknown", startedAt: now, updatedAt: now,
  });
  assert.deepEqual(session.queue, { revision: 0, pendingCount: 0, items: [] });
  assert.deepEqual(AiSessionQueueEditInputSchema.parse({ expectedRevision: 2, message: "  updated  " }), { expectedRevision: 2, message: "updated" });
  assert.deepEqual(AiSessionQueueEditInputSchema.parse({
    expectedRevision: 2,
    message: "updated",
    attachments: [{ id: "att-existing", source: { type: "retained" } }, { id: "cia_0123456789abcdef01234567", source: { type: "upload-ref" } }],
  }).attachments.map((attachment) => attachment.source.type), ["retained", "upload-ref"]);
  assert.deepEqual(AiSessionQueueReorderInputSchema.parse({ expectedRevision: 2, queueIds: ["q-2", "q-1"] }), { expectedRevision: 2, queueIds: ["q-2", "q-1"] });
  assert.equal(AiSessionQueueEditInputSchema.safeParse({ message: "missing revision" }).success, false);
  assert.deepEqual(AiSessionQueueReorderInputSchema.parse({ expectedRevision: 2, queueIds: [], extra: true }), { expectedRevision: 2, queueIds: [] });
});

test("AI session lineage distinguishes user forks from subagents and sanitizes future versions", () => {
  const fork = { kind: "fork", parentProviderSessionId: "thread-parent", throughTurnId: "turn-2" };
  const subagent = { kind: "subagent", parentProviderSessionId: "thread-parent" };
  assert.deepEqual(AiSessionLineageSchema.parse(fork), fork);
  assert.deepEqual(AiSessionLineageSchema.parse(subagent), subagent);
  assert.deepEqual(AiSessionLineageSchema.parse({ ...subagent, throughTurnId: "turn-invalid" }), subagent);
  assert.deepEqual(AiSessionLineageSchema.parse({ ...subagent, parentSessionId: "derived" }), subagent);
  assert.deepEqual(normalizeAiSessionLineage({ ...subagent, parentSessionId: "legacy-derived" }), subagent);
  assert.deepEqual(normalizeAiSessionLineage({ ...fork, futureField: true }), fork);
  assert.equal(normalizeAiSessionLineage({ kind: "future", parentProviderSessionId: "thread-parent" }), undefined);
  assert.equal(normalizeAiSessionLineage({ kind: "subagent", parentProviderSessionId: "" }), undefined);
});

test("AI session response boundaries flatten unknown lineage without dropping sessions", () => {
  const session = {
    id: "session-child",
    agent: "codex",
    providerSessionId: "thread-child",
    lineage: { kind: "future-relation", parentProviderSessionId: "thread-parent" },
    startedAt: now,
    updatedAt: now,
  };
  const snapshot = AiSessionDeltaResponseSchema.parse({
    streamId: "stream-a",
    instanceId: "instance-a",
    sinceRevision: 0,
    latestRevision: 1,
    earliestRetainedRevision: 1,
    events: [{
      type: AiSessionEventType.Snapshot,
      payload: {
        meta: {
          streamId: "stream-a",
          instanceId: "instance-a",
          revision: 1,
          traceId: "trace-a",
          generatedAt: now,
          reason: "startup",
        },
        snapshot: { sessions: [session], updatedAt: now },
      },
    }],
  });
  assert.equal(snapshot.events[0].payload.snapshot.sessions.length, 1);
  assert.equal(snapshot.events[0].payload.snapshot.sessions[0].lineage, undefined);
});

test("v0.0.28 projection preserves child records while omitting subagent lineage", () => {
  const parent = AiSessionSummarySchema.parse({ id: "parent", agent: "codex", providerSessionId: "thread-parent", startedAt: now, updatedAt: now });
  const child = AiSessionSummarySchema.parse({
    id: "child",
    agent: "codex",
    providerSessionId: "thread-child",
    lineage: { kind: "subagent", parentProviderSessionId: "thread-parent" },
    startedAt: now,
    updatedAt: now,
  });
  const snapshot = emptyAiSessionsSnapshot(now);
  snapshot.sessions = [parent, child];
  const legacySnapshot = projectAiSessionsSnapshotForConsumer(snapshot, undefined);
  assert.deepEqual(legacySnapshot.sessions.map((session) => session.id), ["parent", "child"]);
  assert.equal(legacySnapshot.sessions[1].lineage, undefined);
  assert.equal(projectAiSessionsSnapshotForConsumer(snapshot, { subagents: true }).sessions[1].lineage?.kind, "subagent");

  const unreadSnapshot = {
    ...snapshot,
    sessions: snapshot.sessions.map((entry) => ({ ...entry, unread: entry.id === "child" })),
  };
  const projectedUnreadSnapshot = projectAiSessionsSnapshotForConsumer(unreadSnapshot, undefined);
  assert.deepEqual(projectedUnreadSnapshot.sessions.map((entry) => entry.unread), [false, true]);
  assert.equal(projectedUnreadSnapshot.sessions[1].lineage, undefined);

  const delta = AiSessionDeltaResponseSchema.parse({
    streamId: "stream-a",
    instanceId: "instance-a",
    sinceRevision: 1,
    latestRevision: 2,
    earliestRetainedRevision: 1,
    events: [{
      type: AiSessionEventType.Patch,
      payload: {
        meta: { streamId: "stream-a", instanceId: "instance-a", revision: 2, previousRevision: 1, traceId: "trace-a", generatedAt: now, reason: "provider-event" },
        upserted: [child],
        removed: [],
      },
    }],
  });
  const projectedDelta = projectAiSessionDeltaForConsumer(delta, undefined);
  assert.equal(projectedDelta.events[0].payload.upserted[0].lineage, undefined);
  assert.equal(projectedDelta.events[0].payload.upserted[0].unread, false);

  const history = AiSessionHistoryItemSchema.parse({
    id: child.id,
    agent: child.agent,
    creationSource: "ai-session",
    providerSessionId: child.providerSessionId,
    lineage: child.lineage,
    cwd: "/workspace",
    lastActiveAt: now,
    archivedAt: now,
  });
  assert.equal(projectAiSessionHistoryItemForConsumer(history, undefined).lineage, undefined);
  assert.equal(projectAiSessionHistoryItemForConsumer(history, { subagents: true }).lineage?.kind, "subagent");
});

test("AI session detail, Turn index, and Turn body are independent wire models", () => {
  const detail = AiSessionDetailSchema.parse({
    id: "session-a",
    queue: { revision: 0, pendingCount: 0, items: [] },
    subAgents: [],
  });
  assert.equal("turns" in detail, false);
  assert.equal("turns" in AiSessionDetailSchema.parse({ ...detail, turns: [] }), false);

  const indexTurn = { id: "turn-a", status: "completed", phase: "responding", revision: 2, bodyRevision: "body-v2", startedAt: now, updatedAt: now };
  const index = AiSessionTurnIndexSchema.parse({ sessionId: detail.id, revision: "turns-v2", turns: [indexTurn] });
  assert.deepEqual(index.turns, [indexTurn]);
  assert.equal("lastMessage" in AiSessionTurnIndexSchema.parse({ ...index, turns: [{ ...indexTurn, lastMessage: "must stay in the body" }] }).turns[0], false);

  const { bodyRevision: _bodyRevision, ...turn } = indexTurn;
  const body = AiSessionTurnBodySchema.parse({ sessionId: detail.id, revision: indexTurn.bodyRevision, turn: { ...turn, lastMessage: "complete response" } });
  assert.equal(body.turn.lastMessage, "complete response");

  assert.deepEqual(AiSessionDetailReadSchema.parse({ kind: "not-modified", revision: "detail-v1" }), { kind: "not-modified", revision: "detail-v1" });
  assert.deepEqual(AiSessionTurnIndexReadSchema.parse({ kind: "updated", revision: index.revision, index }).index, index);
  assert.deepEqual(AiSessionTurnBodyReadSchema.parse({ kind: "updated", revision: body.revision, body }).body, body);
  assert.equal("detail" in AiSessionDetailReadSchema.parse({ kind: "not-modified", revision: "detail-v1", detail }), false);
});

test("AI session queue mutations return a minimal revision acknowledgement", () => {
  const receipt = { sessionId: "session-a", queueRevision: 3, action: "edit", queueId: "queue-a" };
  assert.deepEqual(AiSessionQueueMutationResponseSchema.parse(receipt), receipt);
  assert.deepEqual(AiSessionQueueMutationResponseSchema.parse({ ...receipt, session: { id: "session-a" } }), receipt);
});

test("AI session HTTP action acknowledgement omits the full session and normalizes v0.0.23", () => {
  const session = AiSessionStatusSchema.parse({
    id: "session-a",
    agent: "codex",
    status: "running",
    phase: "responding",
    startedAt: now,
    updatedAt: now,
    turns: [{ id: "turn-a", status: "running", phase: "responding", revision: 1, startedAt: now, updatedAt: now, userMessages: [{ id: "message-a", text: "hello", attachments: [] }] }],
  });
  const legacy = { session, provider: "codex", action: "send", turnId: "turn-a" };
  const expected = { sessionId: session.id, provider: "codex", action: "send", turnId: "turn-a", messageId: "message-a" };
  assert.deepEqual(projectAiSessionActionResponse(legacy), expected);
  assert.deepEqual(AiSessionActionCompatibleResponseSchema.parse(legacy), expected);
  assert.equal("session" in expected, false);
});

test("AI session history schemas expose bounded summaries and resume results", () => {
  const item = {
    id: "ai-history-1",
    agent: "codex",
    creationSource: "app-session",
    providerSessionId: "11111111-1111-4111-8111-111111111111",
    title: "Continue the implementation",
    userPrompt: "Build AI session history",
    lastMessage: "The design is ready.",
    cwd: "/workspace",
    lastActiveAt: now,
    archivedAt: now,
  };
  assert.deepEqual(AiSessionHistoryItemSchema.parse(item), item);
  assert.equal("transcriptPath" in AiSessionHistoryItemSchema.parse({ ...item, transcriptPath: "/home/agent/.codex/session.jsonl" }), false);
  assert.equal(AiSessionHistoryItemSchema.safeParse({ ...item, agent: "" }).success, false);
  assert.equal(AiSessionHistoryIndexSchema.safeParse({ schemaVersion: 1, items: Array.from({ length: AI_SESSION_HISTORY_MAX_ITEMS + 1 }, () => item) }).success, false);
  assert.deepEqual(AiSessionHistoryListSchema.parse({ items: [item], extra: true }), { items: [item] });
  assert.deepEqual(AiSessionHistoryDetailSchema.parse({
    item,
    turns: [{ id: "turn-history-1", userPrompt: "Build it", lastMessage: "Done", status: "completed", startedAt: now }],
  }).turns[0], {
    id: "turn-history-1",
    userPrompt: "Build it",
    lastMessage: "Done",
    status: "completed",
    startedAt: now,
  });
  assert.equal("currentTool" in AiSessionHistoryDetailSchema.parse({ item, turns: [{ id: "turn-history-1", status: "completed", currentTool: {} }] }).turns[0], false);
  assert.equal(AiSessionHistoryDetailSchema.safeParse({ item, turns: Array.from({ length: 51 }, (_, index) => ({ id: `turn-${index}`, status: "completed" })) }).success, false);
  assert.deepEqual(AiSessionResumeInputSchema.parse({ reasoningEffort: "high" }), { reasoningEffort: "high" });
  assert.equal(AiSessionResumeInputSchema.safeParse({ reasoningEffort: "invalid" }).success, false);
  assert.deepEqual(AiSessionResumeResultSchema.parse({
    disposition: "resumed",
    aiSessionId: item.id,
    providerSessionId: item.providerSessionId,
    appSessionId: "app-1",
    creationSource: "app-session",
  }), {
    disposition: "resumed",
    aiSessionId: item.id,
    providerSessionId: item.providerSessionId,
    appSessionId: "app-1",
    creationSource: "app-session",
  });
});

test("AI session create, open-app, and close schemas keep trusted identities server-side", () => {
  const create = {
    agent: "codex",
    cwd: { type: "runtime-path", path: "/workspace/project" },
    cwdFolderId: "folder-1",
    message: "Implement the change",
    attachments: [],
    references: [],
    permissionMode: "auto-review",
    clientRequestId: "request-create-1",
  };
  assert.deepEqual(AiSessionCreateInputSchema.parse(create), create);
  assert.equal(AiSessionCreateInputSchema.safeParse({ ...create, cwd: { type: "runtime-path", path: "relative/path" } }).success, false);
  assert.equal("providerSessionId" in AiSessionCreateInputSchema.parse({ ...create, providerSessionId: "client-controlled" }), false);
  const { cwd: _cwd, ...createWithoutCwd } = create;
  assert.deepEqual(AiSessionCreateRefInputSchema.parse(createWithoutCwd), createWithoutCwd);
  assert.equal("cwd" in AiSessionCreateRefInputSchema.parse(create), false);
  assert.deepEqual(AiSessionCreateResultSchema.parse({
    disposition: "created",
    aiSessionId: "ai-1",
    providerSessionId: "thread-1",
    creationSource: "ai-session",
  }).creationSource, "ai-session");

  const action = { clientRequestId: "request-action-1" };
  assert.deepEqual(AiSessionOpenAppInputSchema.parse(action), action);
  assert.deepEqual(AiSessionCloseInputSchema.parse(action), action);
  assert.equal("cwd" in AiSessionOpenAppInputSchema.parse({ ...action, cwd: "/tmp" }), false);
  assert.equal("providerSessionId" in AiSessionCloseInputSchema.parse({ ...action, providerSessionId: "thread-1" }), false);
  assert.equal(AiSessionOpenAppResultSchema.parse({
    disposition: "opened",
    aiSessionId: "ai-1",
    providerSessionId: "thread-1",
    appSessionId: "app-1",
    creationSource: "ai-session",
  }).appSessionId, "app-1");
  assert.equal(AiSessionCloseResultSchema.parse({
    disposition: "closed",
    aiSessionId: "ai-1",
    providerSessionId: "thread-1",
    creationSource: "ai-session",
  }).disposition, "closed");
});

test("AI session Fork schemas are minimal and N-1 tolerant", () => {
  assert.deepEqual(AiSessionForkInputSchema.parse({ clientRequestId: "fork-request-1" }), {
    clientRequestId: "fork-request-1",
    workspace: { mode: "current" },
  });
  assert.deepEqual(AiSessionForkInputSchema.parse({
    clientRequestId: "fork-request-2",
    throughTurnId: "turn-2",
    workspace: { mode: "managed-worktree" },
  }), {
    clientRequestId: "fork-request-2",
    throughTurnId: "turn-2",
    workspace: { mode: "managed-worktree" },
  });
  assert.equal("cwd" in AiSessionForkInputSchema.parse({ clientRequestId: "fork-request-3", cwd: "/workspace" }), false);
  assert.equal("worktreeId" in AiSessionForkInputSchema.parse({ clientRequestId: "fork-request-3", workspace: { mode: "current", worktreeId: "private" } }).workspace, false);
  const result = { disposition: "created", aiSessionId: "ai-fork", providerSessionId: "thread-fork", creationSource: "ai-session" };
  assert.deepEqual(AiSessionForkResultSchema.parse(result), result);
  assert.equal("lineage" in AiSessionForkResultSchema.parse({ ...result, lineage: { kind: "fork", parentProviderSessionId: "thread-source" } }), false);
  const projectedFork = AiSessionForkResultSchema.parse({ ...result, cwd: "/workspace", worktreeId: "private" });
  assert.equal("cwd" in projectedFork, false);
  assert.equal("worktreeId" in projectedFork, false);

  const status = AiSessionStatusSchema.parse({
    id: "ai-n-1",
    agent: "codex",
    status: "idle",
    phase: "unknown",
    actions: { send: true },
    startedAt: now,
    updatedAt: now,
  });
  assert.equal(status.actions?.fork, undefined);
});

test("AI session mention schemas enforce canonical references and safe file results", () => {
  const references = [
    { kind: "skill", name: "Docs", path: "/workspace/.agents/skills/docs/SKILL.md" },
    { kind: "app", name: "GitHub", path: "app://github" },
    { kind: "plugin", name: "Review", path: "plugin://review@curated" },
    { kind: "file", name: "index.ts", path: "src/index.ts" },
    { kind: "directory", name: "src", path: "src" },
  ];
  assert.deepEqual(AiSessionMessageInputSchema.parse({ message: "Use mentions" }).references, []);
  assert.deepEqual(AiSessionMessageRefInputSchema.parse({ message: "Use mentions", references }).references, references);
  assert.equal(AiSessionReferenceSchema.safeParse({ kind: "app", name: "GitHub", path: "plugin://github" }).success, false);
  assert.equal(AiSessionReferenceSchema.safeParse({ kind: "skill", name: "Docs", path: "relative/SKILL.md" }).success, false);
  for (const path of [
    "C:\\Users\\me\\.agents\\skills\\docs\\SKILL.md",
    "C:/Users/me/.agents/skills/docs/SKILL.md",
    "\\\\server\\share\\skills\\docs\\SKILL.md",
    "\\\\server/share/skills/docs/SKILL.md",
  ]) {
    assert.equal(AiSessionReferenceSchema.safeParse({ kind: "skill", name: "Docs", path }).success, true, path);
    assert.equal(AiSessionMentionCandidateSchema.safeParse({ kind: "skill", name: "Docs", path }).success, true, path);
  }
  for (const path of ["docs/SKILL.md", "C:relative", "\\\\server", "\\server\\share\\SKILL.md"]) {
    assert.equal(isAiSessionAbsoluteSkillPath(path), false, path);
  }
  assert.equal(AiSessionReferenceSchema.safeParse({ kind: "file", name: "secret", path: "../secret" }).success, false);
  assert.equal(AiSessionReferenceSchema.safeParse({ kind: "directory", name: "src", path: "/workspace/src" }).success, false);
  assert.equal(AiSessionReferenceSchema.safeParse({ kind: "file", name: "main", path: "src\\main.ts" }).success, false);
  assert.equal("extra" in AiSessionReferenceSchema.parse({ ...references[0], extra: true }), false);
  assert.equal(AiSessionMessageInputSchema.safeParse({ message: "Too many", references: Array.from({ length: 21 }, (_, index) => ({ kind: "app", name: `App ${index}`, path: `app://app-${index}` })) }).success, false);

  assert.equal(AiSessionMentionCandidateSchema.safeParse({ kind: "file", name: "index.ts", path: "src/index.ts" }).success, true);
  assert.equal(AiSessionMentionCandidateSchema.safeParse({ kind: "file", name: "secret", path: "../secret" }).success, false);
  assert.equal(AiSessionMentionFileSearchSchema.safeParse({ sessionId: "s", cwd: "/workspace", query: "src", requestId: "r", candidates: [{ kind: "skill", name: "Bad", path: "/tmp/SKILL.md" }] }).success, false);
});

function session(overrides = {}) {
  return {
    id: "session-a",
    agent: "codex",
    creationSource: "app-session",
    startedAt: now,
    updatedAt: now,
    counters: {},
    queue: {},
    ...overrides,
  };
}

test("AI session tool activity schemas default and project the window count", () => {
  const status = AiSessionStatusSchema.parse(session());
  assert.equal(status.toolCallsSinceLastMessage, 0);
  const summary = { ...status };
  delete summary.counters;
  assert.equal(AiSessionSummarySchema.parse(summary).toolCallsSinceLastMessage, 0);
  assert.equal(AiSessionSummarySchema.parse(summary).detailRevision, undefined);
  assert.equal(AiSessionSummarySchema.parse({ ...summary, detailRevision: "detail-v2" }).detailRevision, "detail-v2");
  assert.deepEqual(AiSessionSummarySchema.parse({
    ...summary,
    latestTurnRef: { id: "turn-1", bodyRevision: "body-v2" },
  }).latestTurnRef, { id: "turn-1", bodyRevision: "body-v2" });

  const projected = AiSessionSummarySchema.parse({ ...summary,
    currentTool: { id: "item-1", kind: "commandExecution", name: "Command", inputPreview: "pnpm test" },
    toolCallsSinceLastMessage: 3,
  });
  assert.deepEqual(projected.currentTool, {
    id: "item-1",
    kind: "commandExecution",
    name: "Command",
    inputPreview: "pnpm test",
  });
  assert.equal(projected.toolCallsSinceLastMessage, 3);
});

test("AI session tool activity schemas require atomic realtime values", () => {
  assert.equal("providerOutput" in AiSessionToolSchema.parse({ name: "Command", providerOutput: "secret" }), false);
  assert.equal("unknownField" in AiSessionStatusSchema.parse(session({ unknownField: true })), false);

  const baseEvent = { type: "event", source: "realtime", sessionId: "session-a", kind: "tool-activity" };
  assert.equal(AiSessionRealtimeInputSchema.safeParse({ ...baseEvent, currentTool: null, toolCallsSinceLastMessage: 2 }).success, true);
  assert.equal(AiSessionRealtimeInputSchema.safeParse({ ...baseEvent, currentTool: null }).success, false);
  assert.equal(AiSessionRealtimeInputSchema.safeParse({ ...baseEvent, toolCallsSinceLastMessage: 2 }).success, false);
  assert.equal(AiSessionRealtimeInputSchema.safeParse({
    type: "event",
    source: "realtime",
    sessionId: "session-a",
    kind: "turn-started",
    currentTool: null,
    toolCallsSinceLastMessage: 0,
  }).success, false);
  assert.equal(AiSessionRealtimeInputSchema.safeParse({
    type: "event",
    source: "realtime",
    sessionId: "session-a",
    kind: "session-error",
    error: "Realtime transport failed.",
  }).success, true);
  assert.equal(AiSessionRealtimeInputSchema.safeParse({
    type: "event",
    source: "realtime",
    sessionId: "session-a",
    kind: "session-error",
  }).success, false);
});

test("AI session sub-agent state normalizes v0.0.81 snapshots and events to live work", () => {
  const status = AiSessionStatusSchema.parse(session());
  assert.deepEqual(status.subAgents, []);
  const closed = Array.from({ length: 32 }, (_, index) => ({ threadId: `child-${index}`, status: "shutdown", updatedAt: now }));
  const terminal = [...closed, ...["completed", "interrupted", "errored", "not-found"].map((state) => ({
    threadId: `thread-${state}`, status: state, updatedAt: now,
  }))];
  const restored = AiSessionStatusSchema.parse({
    ...session(),
    subAgents: [
      { threadId: "thread-running", status: "running", updatedAt: now },
      ...terminal,
      { threadId: "thread-pending", status: "pending-init", updatedAt: now },
    ],
  });
  assert.deepEqual(restored.subAgents.map((agent) => agent.threadId), ["thread-running", "thread-pending"]);
  assert.equal(AiSessionSubAgentSchema.safeParse({
    threadId: "thread-child",
    path: "agent-a",
    status: "running",
    activity: "interacted",
    updatedAt: now,
  }).success, true);
  assert.equal("toolCount" in AiSessionSubAgentSchema.parse({
    threadId: "thread-child",
    status: "running",
    updatedAt: now,
    toolCount: 1,
  }), false);

  const event = {
    type: "event",
    source: "realtime",
    sessionId: "session-a",
    kind: "sub-agent-activity",
    subAgents: terminal,
  };
  const parsedEvent = AiSessionRealtimeInputSchema.safeParse(event);
  assert.equal(parsedEvent.success, true);
  assert.deepEqual(parsedEvent.data.subAgents, []);
  assert.equal(AiSessionRealtimeInputSchema.safeParse({ ...event, subAgents: undefined }).success, false);
  assert.equal(AiSessionRealtimeInputSchema.safeParse({ ...event, kind: "turn-started" }).success, false);
});

test("AI session context compaction events are structured and turn-scoped", () => {
  const event = {
    type: "event",
    source: "realtime",
    sessionId: "session-a",
    kind: "context-compaction",
    activeTurnId: "turn-a",
    contextCompaction: { id: "compact-a", status: "completed", completedAt: now },
  };
  assert.equal(AiSessionRealtimeInputSchema.safeParse(event).success, true);
  assert.equal(AiSessionRealtimeInputSchema.safeParse({ ...event, contextCompaction: undefined }).success, false);
  assert.equal(AiSessionRealtimeInputSchema.safeParse({ ...event, kind: "turn-started" }).success, false);
  assert.equal("providerOutput" in AiSessionRealtimeInputSchema.parse({
    ...event,
    contextCompaction: { ...event.contextCompaction, providerOutput: "not allowed" },
  }).contextCompaction, false);
});

function meta(overrides = {}) {
  return {
    streamId: "stream-a",
    instanceId: "instance-a",
    revision: 1,
    traceId: "trace-a",
    generatedAt: now,
    reason: "startup",
    ...overrides,
  };
}

test("AI session reducer applies snapshots, continuous patches, duplicates, and gaps", () => {
  const snapshot = { type: AiSessionEventType.Snapshot, payload: { meta: meta(), snapshot: emptyAiSessionsSnapshot(now) } };
  const initial = applyAiSessionStreamEvent(undefined, snapshot);
  assert.equal(initial.kind, "applied");
  assert.equal(initial.projection.streamId, "stream-a");

  const patch = {
    type: AiSessionEventType.Patch,
    payload: { meta: meta({ revision: 2, previousRevision: 1, reason: "provider-event" }), upserted: [], removed: [] },
  };
  const applied = applyAiSessionStreamEvent(initial.projection, patch);
  assert.equal(applied.kind, "applied");
  assert.equal(applied.projection.revision, 2);
  assert.equal(applyAiSessionStreamEvent(applied.projection, patch).kind, "duplicate");

  const gap = applyAiSessionStreamEvent(applied.projection, {
    ...patch,
    payload: { ...patch.payload, meta: meta({ revision: 4, previousRevision: 3, reason: "provider-event" }) },
  });
  assert.deepEqual({ kind: gap.kind, expected: gap.expectedRevision, received: gap.receivedRevision }, { kind: "gap", expected: 3, received: 4 });
});

test("AI session reducer requires a snapshot for an unknown stream and accepts its snapshot epoch", () => {
  const currentResult = applyAiSessionStreamEvent(undefined, {
    type: AiSessionEventType.Snapshot,
    payload: { meta: meta({ revision: 50 }), snapshot: emptyAiSessionsSnapshot(now) },
  });
  assert.equal(currentResult.kind, "applied");
  const unknownPatch = applyAiSessionStreamEvent(currentResult.projection, {
    type: AiSessionEventType.Patch,
    payload: { meta: meta({ streamId: "stream-b", revision: 1, reason: "provider-event" }), upserted: [], removed: [] },
  });
  assert.equal(unknownPatch.kind, "snapshot-required");
  const replacement = applyAiSessionStreamEvent(currentResult.projection, {
    type: AiSessionEventType.Snapshot,
    payload: { meta: meta({ streamId: "stream-b", revision: 1 }), snapshot: emptyAiSessionsSnapshot(now) },
  });
  assert.equal(replacement.kind, "applied");
  assert.equal(replacement.projection.streamId, "stream-b");
  assert.equal(replacement.projection.revision, 1);
});

test("app session reducer applies a strict continuous patch", () => {
  const initial = applyAppSessionStreamEvent(undefined, {
    type: AppSessionEventType.Snapshot,
    payload: { meta: meta(), snapshot: emptyAppSessionsSnapshot(now) },
  });
  assert.equal(initial.kind, "applied");
  const applied = applyAppSessionStreamEvent(initial.projection, {
    type: AppSessionEventType.Patch,
    payload: {
      meta: meta({ revision: 2, previousRevision: 1, reason: "app-session-created" }),
      session: { id: "app-1", status: "running", bindings: [] },
    },
  });
  assert.equal(applied.kind, "applied");
  assert.equal(applied.projection.snapshot.runningCount, 1);
});

test("app session authority removes terminal states and never restores event tombstones to the active snapshot", () => {
  const snapshot = activeAppSessionsSnapshotFromRecords([
    { id: "running", status: "running" },
    { id: "stopped", status: "stopped" },
    { id: "closed", status: "closed" },
  ], now);
  assert.deepEqual(snapshot.sessions.map((session) => session.id), ["running"]);

  const normalizedSnapshotEvent = applyAppSessionStreamEvent(undefined, {
    type: AppSessionEventType.Snapshot,
    payload: {
      meta: meta(),
      snapshot: {
        runningCount: 1,
        problemCount: 0,
        sessions: [{ id: "running", status: "running" }, { id: "stopped", status: "stopped" }],
        updatedAt: now,
      },
    },
  });
  assert.equal(normalizedSnapshotEvent.kind, "applied");
  assert.deepEqual(normalizedSnapshotEvent.projection.snapshot.sessions.map((session) => session.id), ["running"]);

  const initial = applyAppSessionStreamEvent(undefined, {
    type: AppSessionEventType.Snapshot,
    payload: { meta: meta(), snapshot },
  });
  assert.equal(initial.kind, "applied");
  const removed = applyAppSessionStreamEvent(initial.projection, {
    type: AppSessionEventType.Removed,
    payload: {
      meta: meta({ revision: 2, previousRevision: 1, reason: "app-session-updated" }),
      sessionId: "running",
      tombstone: { id: "running", status: "stopped", bindings: [] },
    },
  });
  assert.equal(removed.kind, "applied");
  assert.deepEqual(removed.projection.snapshot.sessions, []);

  const legacyStoppedPatch = applyAppSessionStreamEvent(initial.projection, {
    type: AppSessionEventType.Patch,
    payload: {
      meta: meta({ revision: 2, previousRevision: 1, reason: "app-session-updated" }),
      session: { id: "running", status: "stopped", bindings: [] },
    },
  });
  assert.equal(legacyStoppedPatch.kind, "applied");
  assert.deepEqual(legacyStoppedPatch.projection.snapshot.sessions, []);
});

test("stream schemas reject legacy metadata and describe retained recovery history", () => {
  assert.equal(AiSessionEventMetaSchema.safeParse({
    instanceId: "instance-a",
    snapshotRevision: 1,
    eventSeq: 1,
    traceId: "trace-a",
    generatedAt: now,
    reason: "startup",
  }).success, false);

  const hello = SessionStreamsHelloSchema.parse({
    protocolVersion: SESSION_STREAM_PROTOCOL_VERSION,
    streams: [{ topic: "ai.sessions", instanceId: "instance-a", streamId: "stream-a", latestRevision: 3, earliestRetainedRevision: 2 }],
  });
  assert.equal(hello.streams[0].earliestRetainedRevision, 2);

  assert.equal(AiSessionDeltaResponseSchema.safeParse({
    instanceId: "instance-a",
    sinceRevision: 1,
    latestRevision: 1,
    syncRequired: false,
    events: [],
  }).success, false);
});

test("AI session message delta is an ephemeral event outside revision recovery", () => {
  const payload = AiSessionMessageDeltaEventSchema.parse({
    instanceId: "instance-a",
    sessionId: "session-a",
    providerSessionId: "thread-a",
    turnId: "turn-a",
    itemId: "item-a",
    delta: "hello",
    generatedAt: now,
  });
  assert.equal(AiSessionEventType.MessageDelta, "ai-session.message-delta");
  assert.equal(payload.delta, "hello");
  assert.equal(AiSessionMessageDeltaEventSchema.safeParse({
    instanceId: "instance-a",
    sessionId: "session-a",
    providerSessionId: "thread-a",
    delta: "without identity",
    generatedAt: now,
  }).success, false);
  assert.equal(AiSessionDeltaResponseSchema.safeParse({
    streamId: "stream-a",
    instanceId: "instance-a",
    sinceRevision: 1,
    latestRevision: 1,
    earliestRetainedRevision: 1,
    syncRequired: false,
    events: [{ type: AiSessionEventType.MessageDelta, payload }],
  }).success, false);
});

test("compact event projection removes only connection-derived message delta fields", () => {
  const payload = AiSessionMessageDeltaEventSchema.parse({
    instanceId: "instance-a",
    nodeId: "node-a",
    sessionId: "session-a",
    providerSessionId: "thread-a",
    turnId: "turn-a",
    itemId: "item-a",
    delta: "hello",
    generatedAt: now,
  });
  const event = {
    v: 1,
    id: "event-a",
    seq: 42,
    type: AiSessionEventType.MessageDelta,
    topic: "ai.sessions",
    createdAt: now,
    payload,
    scope: { nodeId: "node-a", instanceId: "instance-a" },
  };
  const projected = projectEventEnvelope(event, COMPACT_EVENT_ENVELOPE_VERSION, {
    payload: compactAiSessionMessageDeltaEvent(payload),
    publicScope: true,
  });

  assert.deepEqual(projected, {
    v: "2026-08-25",
    id: "event-a",
    type: AiSessionEventType.MessageDelta,
    createdAt: now,
    payload: {
      sessionId: "session-a",
      turnId: "turn-a",
      itemId: "item-a",
      delta: "hello",
      generatedAt: now,
    },
    scope: { instanceId: "instance-a" },
  });
  const normalized = normalizeEventEnvelope(projected);
  assert.equal(normalized.seq, 0);
  assert.equal(normalized.topic, "ai.sessions");
  assert.deepEqual(normalizeAiSessionMessageDeltaEvent(normalized.payload, normalized.scope.instanceId), {
    instanceId: "instance-a",
    sessionId: "session-a",
    turnId: "turn-a",
    itemId: "item-a",
    delta: "hello",
    generatedAt: now,
  });
  assert.equal(projectEventEnvelope(event, 1), event);
});

test("v0.0.28 clients can ignore additive timeline item output deltas", () => {
  const payload = AiSessionTimelineItemDeltaEventSchema.parse({
    instanceId: "instance-a",
    nodeId: "node-a",
    sessionId: "session-a",
    providerSessionId: "thread-a",
    turnId: "turn-a",
    itemId: "reasoning-a",
    field: "output",
    delta: "thinking",
    generatedAt: now,
  });
  assert.equal(AiSessionEventType.TimelineItemDelta, "ai-session.timeline-item-delta");
  assert.deepEqual(normalizeAiSessionTimelineItemDeltaEvent(compactAiSessionTimelineItemDeltaEvent(payload), "instance-a"), {
    instanceId: "instance-a",
    sessionId: "session-a",
    turnId: "turn-a",
    itemId: "reasoning-a",
    field: "output",
    delta: "thinking",
    generatedAt: now,
  });
  assert.equal(AiSessionDeltaResponseSchema.safeParse({
    streamId: "stream-a",
    instanceId: "instance-a",
    sinceRevision: 1,
    latestRevision: 1,
    earliestRetainedRevision: 1,
    syncRequired: false,
    events: [{ type: AiSessionEventType.TimelineItemDelta, payload }],
  }).success, false);
});

test("event wire envelopes require declared fields while allowing additive fields", () => {
  const compact = {
    v: COMPACT_EVENT_ENVELOPE_VERSION,
    id: "event-a",
    type: "instance.updated",
    createdAt: now,
    payload: {},
    futureField: true,
  };
  assert.equal(EventWireEnvelopeSchema.safeParse(compact).success, true);
  for (const field of ["id", "type", "createdAt", "payload"]) {
    const malformed = { ...compact };
    delete malformed[field];
    assert.equal(EventWireEnvelopeSchema.safeParse(malformed).success, false, `missing compact ${field}`);
  }
  assert.equal(EventWireEnvelopeSchema.safeParse({
    v: 1,
    id: "event-b",
    seq: 1,
    type: "instance.updated",
    topic: "instances",
    createdAt: now,
    payload: {},
  }).success, true);
  assert.equal(EventWireEnvelopeSchema.safeParse({
    v: 1,
    id: "event-b",
    type: "instance.updated",
    topic: "instances",
    createdAt: now,
    payload: {},
  }).success, false);
});

test("AI transient subscriptions separate list deltas from session detail timeline demand", () => {
  assert.deepEqual(AiSessionTransientSubscriptionSchema.parse({}), {
    messageDeltas: { allInstances: false, instanceIds: [] },
    timelineAllSessions: false,
    timelineSessions: [],
  });
  assert.deepEqual(AiSessionTransientSubscriptionSchema.parse({
    messageDeltas: { allInstances: false, instanceIds: ["instance-a"] },
    timelineSessions: [{ instanceId: "instance-a", sessionId: "session-a" }],
  }), {
    messageDeltas: { allInstances: false, instanceIds: ["instance-a"] },
    timelineAllSessions: false,
    timelineSessions: [{ instanceId: "instance-a", sessionId: "session-a" }],
  });
  assert.deepEqual(AiSessionTransientSubscriptionSchema.parse({
    futureField: true,
    messageDeltas: { allInstances: false, futureMode: "batched" },
  }), {
    messageDeltas: { allInstances: false, instanceIds: [] },
    timelineAllSessions: false,
    timelineSessions: [],
  });
  assert.equal(AiSessionTransientSubscriptionSchema.safeParse({ messageDeltas: { allInstances: "yes" } }).success, false);
  const subscription = AiSessionTransientSubscriptionSchema.parse({
    replaySince: "2026-08-21T00:00:00.000Z",
    messageDeltas: { instanceIds: ["instance-a"] },
    timelineSessions: [{ instanceId: "instance-a", sessionId: "session-a" }],
  });
  assert.equal(aiSessionTransientSubscriptionAccepts(subscription, {
    type: AiSessionEventType.MessageDelta,
    payload: { instanceId: "instance-a", sessionId: "session-other" },
  }), true);
  assert.equal(aiSessionTransientSubscriptionAccepts(subscription, {
    type: AiSessionEventType.TimelineItem,
    payload: { instanceId: "instance-a", sessionId: "session-other" },
  }), false);
  assert.equal(aiSessionTransientSubscriptionAccepts(subscription, {
    type: AiSessionEventType.TimelineItem,
    payload: { instanceId: "instance-a", sessionId: "session-a" },
  }), true);
});

test("AI message subscription confirmations carry an additive active-message signal", () => {
  const request = {
    instanceId: "instance-a",
    sessionId: "session-a",
    requestId: "a".repeat(32),
  };
  assert.deepEqual(AiSessionMessageSubscriptionReadySchema.parse({
    ...request,
    hasActiveMessage: false,
  }), {
    ...request,
    hasActiveMessage: false,
  });
  assert.equal(AiSessionMessageSubscriptionReadySchema.parse({
    instanceId: "instance-a",
    requestId: "a".repeat(32),
  }).hasActiveMessage, undefined);

  const subscription = AiSessionTransientSubscriptionSchema.parse({
    messageDeltas: { instanceIds: ["instance-a"] },
    messageSubscriptionRequests: [request],
  });
  assert.equal(aiSessionTransientSubscriptionAccepts(subscription, {
    type: AiSessionMessageSubscriptionReadyEventType,
    payload: { ...request, hasActiveMessage: true },
  }), true);
  assert.equal(aiSessionTransientSubscriptionAccepts(subscription, {
    type: AiSessionMessageSubscriptionReadyEventType,
    payload: { ...request, requestId: "b".repeat(32), hasActiveMessage: true },
  }), false);
});

test("AI session sender provenance stays internal to queue reads", () => {
  const queue = {
    revision: 2,
    pendingCount: 1,
    items: [{
      id: "queue_1",
      message: "hello",
      attachments: [],
      references: [],
      status: "queued",
      createdAt: "2026-12-05T00:00:00.000Z",
      updatedAt: "2026-12-05T00:00:00.000Z",
      mentions: [{ start: 0, end: 5, reference: { kind: "file", name: "a.ts", path: "a.ts" } }],
      senderControlPlaneId: "cpl_private",
    }],
  };
  const projected = projectAiSessionQueueForPublicRead(queue);
  assert.equal(projected.items[0].senderControlPlaneId, undefined);
  assert.equal(projected.items[0].mentions, undefined);
  assert.equal(queue.items[0].senderControlPlaneId, "cpl_private");

  const session = AiSessionStatusSchema.parse({
    id: "session-a",
    agent: "codex",
    status: "idle",
    phase: "unknown",
    startedAt: now,
    updatedAt: now,
    queue,
    lastMessageControlPlaneId: "cpl_private",
  });
  const consumer = { subagents: true, nextInputSuggestion: true };
  const snapshot = projectAiSessionsSnapshotForConsumer({
    runningCount: 0,
    waitingCount: 0,
    staleCount: 0,
    sessions: [session],
    updatedAt: now,
  }, consumer);
  assert.equal(snapshot.sessions[0].lastMessageControlPlaneId, undefined);
  assert.equal(snapshot.sessions[0].queue.items[0].senderControlPlaneId, undefined);
  assert.deepEqual(snapshot.sessions[0].queue.items[0].mentions, queue.items[0].mentions);

  const stream = projectAiSessionStreamEventForConsumer({
    type: AiSessionEventType.Patch,
    payload: {
      meta: { streamId: "stream-a", instanceId: "instance-a", revision: 2, previousRevision: 1, traceId: "trace-a", generatedAt: now, reason: "provider-event" },
      upserted: [session],
      removed: [],
    },
  }, consumer);
  assert.equal(stream.payload.upserted[0].lastMessageControlPlaneId, undefined);
  assert.equal(stream.payload.upserted[0].queue.items[0].senderControlPlaneId, undefined);
});

test("only message-accepting instance paths carry sender provenance", () => {
  for (const path of [
    "/api/ai-sessions",
    "/api/ai-sessions/ses_1/messages",
    "/api/internal/node-agent/ai-sessions/ses_1/messages",
    "/api/internal/node-agent/story-automation/ai-sessions",
    "/api/repository/ai-session-workspace/create",
    "/api/ai-sessions/ses_1/repository/ai-sessions",
    "/api/ai-sessions/ses_1/repository/worktrees/ai-sessions",
  ]) assert.equal(isAiSessionSenderControlPlanePath(path), true, path);
  for (const path of ["/api/ai-sessions/ses_1/read", "/api/events", "/api/browser-control/access"]) {
    assert.equal(isAiSessionSenderControlPlanePath(path), false, path);
  }
});

const assert = require("node:assert/strict");
const test = require("node:test");

const {
  appendAiSessionMessageDelta,
  AI_SESSION_ATTACHMENT_ONLY_MESSAGE,
  AI_SESSION_LONG_PASTE_CODE_POINT_THRESHOLD,
  aiSessionMessageText,
  aiSessionPastedTextSummary,
  aiSessionTextCodePointLength,
  classifyAiSessionPastedText,
  aiSessionElapsedSeconds,
  applyControlPlaneAiSessionStreamEvent,
  aiSessionMentionTargetSessionId,
  aiSessionConversationBoundaryReady,
  AiSessionConversationCache,
  createControlPlaneClient,
  isAiSessionApprovalPending,
  mentionCandidateKey,
  mergeMentionCandidates,
  mergeAiSessionSummaryWithDetail,
  mergeAiSessionSummaryTurnsWithDetail,
  sortMentionCandidates,
  sortedAiSessions,
  sortedAiSessionInboxEntries,
} = require("../src/index.ts");
const { jsonRequest } = require("../src/json-request.ts");

test("shared AI Session elapsed time requires a terminal timestamp once inactive", () => {
  const startedAt = "2026-08-17T00:00:00.000Z";
  assert.equal(aiSessionElapsedSeconds(startedAt, undefined, false, Date.parse("2026-08-21T00:00:00.000Z")), undefined);
  assert.equal(aiSessionElapsedSeconds(startedAt, undefined, true, Date.parse("2026-08-17T00:00:09.900Z")), 9);
  assert.equal(aiSessionElapsedSeconds(startedAt, "2026-08-17T00:00:07.500Z", false), 7);
});

test("AI Session realtime turns override retained detail fields without dropping history", () => {
  const detailTurns = [
    { id: "turn_stale", status: "completed", revision: 1, userMessages: [{ id: "message_stale", text: "stale" }] },
    { id: "turn_current", status: "running", revision: 1, lastMessage: "old", userMessages: [{ id: "message_current", text: "prompt" }] },
  ];
  const summaryTurns = [
    { id: "turn_current", status: "completed", revision: 2, lastMessage: "new" },
    { id: "turn_new", status: "running", revision: 1 },
  ];

  assert.deepEqual(mergeAiSessionSummaryTurnsWithDetail(summaryTurns, detailTurns), [
    detailTurns[0],
    { ...summaryTurns[0], userMessages: detailTurns[1].userMessages },
    summaryTurns[1],
  ]);
  assert.deepEqual(mergeAiSessionSummaryTurnsWithDetail([], detailTurns), []);
});

test("AI Session detail enriches only metadata and cannot overwrite live summary text", () => {
  const summary = {
    id: "session-1",
    detailRevision: "detail-2",
    summary: "current summary",
    lastMessage: "current compact response",
    queue: { revision: 2, pendingCount: 0, items: [] },
    subAgents: [],
  };
  const detail = {
    id: "session-1",
    summary: "full summary",
    lastMessage: "full response",
    turns: [{ id: "turn-1", status: "completed", revision: 2, lastMessage: "full response", userMessages: [{ id: "message-1", text: "prompt" }] }],
    queue: { revision: 2, pendingCount: 1, items: [{ id: "queued-1" }] },
    subAgents: [{ threadId: "sub-1" }],
  };

  assert.deepEqual(mergeAiSessionSummaryWithDetail(summary, detail), {
    ...summary,
    turns: detail.turns,
    queue: detail.queue,
    subAgents: detail.subAgents,
    appBindingKeys: undefined,
    cwd: undefined,
    error: undefined,
    providerMeta: undefined,
  });

  const legacySummary = {
    ...summary,
    detailRevision: undefined,
    turns: [{ id: "turn-1", status: "completed", revision: 2, lastMessage: "current response" }],
  };
  const legacyMerged = mergeAiSessionSummaryWithDetail(legacySummary, detail);
  assert.equal(legacyMerged.summary, "current summary");
  assert.equal(legacyMerged.lastMessage, "current compact response");
  assert.equal(legacyMerged.queue, legacySummary.queue);
  assert.equal(legacyMerged.subAgents, legacySummary.subAgents);
  assert.deepEqual(legacyMerged.turns[0].userMessages, detail.turns[0].userMessages);
});

test("conversation cache keeps the last projection visible while independently converging revisions", () => {
  const cache = new AiSessionConversationCache(2);
  const summary = {
    id: "session-1",
    detailRevision: "detail-1",
    turnsRevision: "turns-1",
    updatedAt: "2026-08-26T00:00:00.000Z",
    queue: { revision: 1, pendingCount: 1, items: [] },
    subAgents: [],
  };
  const firstQueue = { revision: 1, pendingCount: 1, items: [{ id: "queue-1", message: "first" }] };
  const firstSubAgents = [{ threadId: "sub-1" }];
  cache.setDetail("instance-1", summary.detailRevision, { id: summary.id, queue: firstQueue, subAgents: firstSubAgents });
  cache.setTurnIndex("instance-1", summary.turnsRevision, {
    sessionId: summary.id,
    revision: "turns-1",
    turns: [{ id: "turn-1", status: "running", phase: "responding", revision: 1, bodyRevision: "body-1", startedAt: summary.updatedAt, updatedAt: summary.updatedAt }],
  });
  assert.equal(cache.hasRenderableTurn("instance-1", summary.id, "turn-1"), false);
  assert.equal(cache.hasCurrentTurn("instance-1", summary.id, "turn-1"), false);
  assert.equal(cache.setTurn("instance-1", summary.id, "body-1", { id: "turn-1", status: "running", phase: "responding", revision: 1, lastMessage: "visible", startedAt: summary.updatedAt, updatedAt: summary.updatedAt }), true);
  assert.equal(cache.hasRenderableTurn("instance-1", summary.id, "turn-1"), true);
  assert.equal(cache.hasCurrentTurn("instance-1", summary.id, "turn-1"), true);

  const changed = {
    ...summary,
    detailRevision: "detail-2",
    turnsRevision: "turns-2",
    lastMessage: "live",
    queue: { revision: 2, pendingCount: 2, items: [] },
  };
  assert.equal(cache.hasProjection("instance-1", summary), true);
  assert.equal(cache.hasDetail("instance-1", changed), false);
  assert.equal(cache.hasTurnIndex("instance-1", changed), false);
  assert.equal(cache.hasRenderableProjection("instance-1", changed.id), true);
  assert.equal(cache.projection("instance-1", changed).turns[0].lastMessage, "visible");
  assert.equal(cache.projection("instance-1", changed).lastMessage, "live");
  // The list projection ships empty queue items, so a stale detail keeps the
  // cached items rendered while the live summary owns the revision metadata.
  assert.deepEqual(cache.projection("instance-1", changed).queue, {
    revision: 2,
    pendingCount: 2,
    items: firstQueue.items,
  });
  // Sub-agent rows are also detail-only, so the stale detail keeps them mounted
  // until the matching detail revision lands.
  assert.deepEqual(cache.projection("instance-1", changed).subAgents, firstSubAgents);
  assert.deepEqual(cache.projection("instance-1", { ...changed, subAgentCount: 0 }).subAgents, []);
  const secondQueue = {
    revision: 2,
    pendingCount: 2,
    items: [{ id: "queue-1", message: "first" }, { id: "queue-2", message: "second" }],
  };
  cache.setDetail("instance-1", changed.detailRevision, { id: summary.id, queue: secondQueue, subAgents: [] });
  assert.equal(cache.hasDetail("instance-1", changed), true);
  assert.equal(cache.projection("instance-1", changed).queue, secondQueue);
  cache.setTurnIndex("instance-1", changed.turnsRevision, {
    sessionId: summary.id,
    revision: "turns-2",
    turns: [{ id: "turn-1", status: "running", phase: "responding", revision: 1, bodyRevision: "body-2", startedAt: summary.updatedAt, updatedAt: summary.updatedAt }],
  });
  assert.equal(cache.hasRenderableTurn("instance-1", summary.id, "turn-1"), true);
  assert.equal(cache.hasCurrentTurn("instance-1", summary.id, "turn-1"), false);
  assert.equal(cache.needsTurn("instance-1", summary.id, "turn-1")?.bodyRevision, "body-2");
  assert.equal(cache.projection("instance-1", changed).turns[0].lastMessage, "visible");
  assert.equal(cache.setTurn("instance-1", summary.id, "body-late", { id: "turn-1", status: "completed", phase: "responding", revision: 2, lastMessage: "late", startedAt: summary.updatedAt, updatedAt: summary.updatedAt }), false);
  assert.equal(cache.turnEntry("instance-1", summary.id, "turn-1")?.bodyRevision, "body-2");
  assert.equal(cache.projection("instance-1", changed).turns[0].lastMessage, "visible");
  assert.equal(cache.setTurn("instance-1", summary.id, "body-2", { id: "turn-1", status: "completed", phase: "responding", revision: 2, lastMessage: "fresh", startedAt: summary.updatedAt, updatedAt: summary.updatedAt }), true);
  assert.equal(cache.hasCurrentTurn("instance-1", summary.id, "turn-1"), true);
  assert.equal(cache.turnEntry("instance-1", summary.id, "turn-1")?.bodyRevision, "body-2");
  assert.equal(cache.needsTurn("instance-1", summary.id, "turn-1"), undefined);
  assert.equal(cache.projection("instance-1", changed).turns[0].lastMessage, "fresh");
  assert.equal(cache.setTurn("instance-1", summary.id, "body-3", { id: "turn-1", status: "completed", phase: "responding", revision: 3, lastMessage: "live refresh", startedAt: summary.updatedAt, updatedAt: summary.updatedAt }, "body-3"), true);
  assert.equal(cache.turnEntry("instance-1", summary.id, "turn-1")?.bodyRevision, "body-3");
  assert.equal(cache.turnEntry("instance-1", summary.id, "turn-1")?.status, "completed");
  assert.equal(cache.turnEntry("instance-1", summary.id, "turn-1")?.revision, 3);
  assert.equal(cache.projection("instance-1", changed).turns[0].lastMessage, "live refresh");
});

test("conversation cache projects terminal index state over a cached running Turn body", () => {
  const cache = new AiSessionConversationCache();
  const startedAt = "2026-08-26T00:00:00.000Z";
  const completedAt = "2026-08-26T00:01:00.000Z";
  const summary = {
    id: "session-terminal-index",
    detailRevision: "detail-1",
    turnsRevision: "turns-running",
    updatedAt: startedAt,
    queue: { revision: 0, pendingCount: 0, items: [] },
    subAgents: [],
  };
  cache.setDetail("instance-1", summary.detailRevision, { id: summary.id, queue: summary.queue, subAgents: [] });
  cache.setTurnIndex("instance-1", summary.turnsRevision, {
    sessionId: summary.id,
    revision: summary.turnsRevision,
    turns: [{ id: "turn-1", status: "running", phase: "responding", revision: 1, bodyRevision: "body-1", startedAt, updatedAt: startedAt }],
  });
  cache.setTurn("instance-1", summary.id, "body-1", {
    id: "turn-1",
    status: "running",
    phase: "responding",
    revision: 1,
    userPrompt: "Question",
    lastMessage: "Answer",
    startedAt,
    updatedAt: startedAt,
  });

  const settled = { ...summary, turnsRevision: "turns-completed", updatedAt: completedAt };
  cache.setTurnIndex("instance-1", settled.turnsRevision, {
    sessionId: summary.id,
    revision: settled.turnsRevision,
    turns: [{ id: "turn-1", status: "completed", phase: "responding", revision: 2, bodyRevision: "body-1", startedAt, updatedAt: completedAt, completedAt }],
  });

  const turn = cache.projection("instance-1", settled).turns[0];
  assert.equal(turn.status, "completed");
  assert.equal(turn.completedAt, completedAt);
  assert.equal(turn.lastMessage, "Answer");
  assert.equal(cache.needsTurn("instance-1", summary.id, "turn-1"), undefined);
});

test("conversation boundary rejects the previous Turn when a new active Turn has not reached the index", () => {
  const summary = {
    id: "session-boundary",
    activeTurnId: "turn-new",
    latestTurnRef: { id: "turn-new", bodyRevision: "body-new" },
  };
  const previousIndex = {
    sessionId: summary.id,
    revision: "index-old",
    turns: [
      { id: "turn-old", providerTurnId: "provider-turn-old", status: "completed", revision: 1, bodyRevision: "body-old" },
    ],
  };

  assert.equal(aiSessionConversationBoundaryReady(previousIndex, summary), false);
  assert.equal(aiSessionConversationBoundaryReady({
    ...previousIndex,
    revision: "index-new",
    turns: [
      ...previousIndex.turns,
      { id: "turn-new", providerTurnId: "provider-turn-new", status: "running", revision: 1, bodyRevision: "body-new" },
    ],
  }, summary), true);
  assert.equal(aiSessionConversationBoundaryReady(previousIndex, { ...summary, activeTurnId: undefined }), false);
  assert.equal(aiSessionConversationBoundaryReady(previousIndex, {
    ...summary,
    activeTurnId: undefined,
    latestTurnRef: { id: "turn-old", bodyRevision: "body-old" },
  }), true);
  assert.equal(aiSessionConversationBoundaryReady({
    ...previousIndex,
    turns: [
      previousIndex.turns[0],
      { id: "turn-new", providerTurnId: "provider-turn-new", status: "running", revision: 1, bodyRevision: "body-new" },
    ],
  }, {
    ...summary,
    latestTurnRef: { id: "turn-old", bodyRevision: "body-old" },
  }), false);
  assert.equal(aiSessionConversationBoundaryReady({
    ...previousIndex,
    turns: [
      { id: "turn-new", providerTurnId: "provider-turn-new", status: "running", revision: 1, bodyRevision: "body-new" },
    ],
  }, {
    ...summary,
    activeTurnId: "turn-old",
  }), false);
});

test("shared AI Session client owns route encoding, request input, and response schema", async () => {
  const requests = [];
  const transport = {
    async request(path, schema, init) {
      requests.push({ path, init });
      return schema.parse({
        data: {
          runningCount: 0,
          waitingCount: 0,
          staleCount: 0,
          sessions: [],
          updatedAt: "2026-08-05T00:00:00.000Z",
        },
      });
    },
  };
  const api = createControlPlaneClient(transport);

  assert.throws(() => api.aiSessions.sendMessage("instance/unsafe", "session unsafe", { message: " " }));
  transport.request = async (path, schema, init) => {
    requests.push({ path, init });
    return schema.parse({ data: {
      session: {
        id: "session two", agent: "codex", status: "idle", phase: "unknown",
        startedAt: "2026-08-05T00:00:00.000Z", updatedAt: "2026-08-05T00:00:00.000Z",
      },
      provider: "codex", action: "interrupt",
    } });
  };
  await api.aiSessions.interrupt("instance/one", "session two");

  assert.equal(requests[0].path, "/api/controlled-instances/instance%2Fone/ai-sessions/session%20two/interrupt");
  assert.equal(requests[0].init.method, "POST");
});

test("shared AI Session client sends the optional idempotency key on message send", async () => {
  const requests = [];
  const transport = {
    async request(path, schema, init) {
      requests.push({ path, init });
      return schema.parse({ data: { sessionId: "session-1", provider: "codex", action: "send" } });
    },
  };
  const api = createControlPlaneClient(transport);

  await api.aiSessions.sendMessage("instance-1", "session-1", {
    message: "hello",
    clientRequestId: "send-request-1",
  });

  assert.equal(requests[0].path, "/api/controlled-instances/instance-1/ai-sessions/session-1/messages");
  assert.equal(JSON.parse(requests[0].init.body).clientRequestId, "send-request-1");
});

test("shared AI Session client routes the unread action through the authoritative result schema", async () => {
  const requests = [];
  const transport = {
    async request(path, schema, init) {
      requests.push({ path, init });
      return schema.parse({ data: { sessionId: "session-1", unread: true } });
    },
  };
  const api = createControlPlaneClient(transport);

  const result = await api.aiSessions.markUnread("instance-1", "session-1");

  assert.deepEqual(result, { sessionId: "session-1", unread: true });
  assert.equal(requests[0].path, "/api/controlled-instances/instance-1/ai-sessions/session-1/unread");
  assert.equal(requests[0].init.method, "POST");
});

test("shared AI Session client reads the bounded tool activity route", async () => {
  const requests = [];
  const transport = {
    async request(path, schema, init) {
      requests.push({ path, init });
      return schema.parse({ data: {
        sessionId: "session two",
        turnId: "turn/three",
        revision: "revision-1",
        boundaryItemId: "message-1",
        items: [{ id: "command-1", turnId: "turn/three", type: "activity", activityKind: "commandExecution", title: "Command", status: "completed" }],
        total: 1,
        truncated: false,
        generatedAt: "2026-11-06T00:00:00.000Z",
      } });
    },
  };
  const api = createControlPlaneClient(transport);
  const window = await api.aiSessions.toolActivity("instance/one", "session two", "turn/three");
  assert.equal(window.boundaryItemId, "message-1");
  assert.deepEqual(window.items.map((item) => item.id), ["command-1"]);
  assert.equal(
    requests[0].path,
    "/api/controlled-instances/instance%2Fone/ai-sessions/session%20two/turns/turn%2Fthree/tool-activity",
  );
});

test("shared Browser client owns access route encoding and strict handshake parsing", async () => {
  const requests = [];
  const transport = {
    async request(path, schema, init) {
      requests.push({ path, init });
      return schema.parse({ data: {
        accessId: "browser_access_1",
        token: "t".repeat(32),
        expiresAt: "2026-08-29T10:00:00.000Z",
        relayPath: "/browser-relay",
        future: "ignored",
      } });
    },
  };
  const api = createControlPlaneClient(transport);
  const access = await api.browser.access("instance/one");
  assert.equal(access.accessId, "browser_access_1");
  assert.deepEqual(requests, [{
    path: "/api/controlled-instances/instance%2Fone/browser-access",
    init: { method: "POST", headers: { "content-type": "application/json" }, body: "{}" },
  }]);
});

test("shared AI Session client sends an optional resume model selection", async () => {
  const requests = [];
  const transport = {
    async request(path, schema, init) {
      requests.push({ path, init });
      return schema.parse({ data: {
        disposition: "resumed",
        aiSessionId: "session resume",
        providerSessionId: "thread-resume",
        creationSource: "ai-session",
      } });
    },
  };
  const api = createControlPlaneClient(transport);
  await api.aiSessions.resume("instance/one", "session resume", {
    modelSelection: { modelEntityId: "provider-two", modelName: "model-two" },
  });
  assert.deepEqual(requests, [{
    path: "/api/controlled-instances/instance%2Fone/ai-sessions/session%20resume/resume",
    init: {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ modelSelection: { modelEntityId: "provider-two", modelName: "model-two" } }),
    },
  }]);
});

test("shared AI Session client sends strict reasoning effort actions", async () => {
  const requests = [];
  const transport = {
    async request(path, schema, init) {
      requests.push({ path, init });
      return schema.parse({ data: { sessionId: "session reasoning", accepted: true } });
    },
  };
  const api = createControlPlaneClient(transport);

  await api.aiSessions.updateReasoningEffort("instance/one", "session reasoning", "req_reasoning", "ultra");
  assert.deepEqual(requests.map(({ path, init }) => ({ path, method: init.method, body: JSON.parse(init.body) })), [{
    path: "/api/controlled-instances/instance%2Fone/ai-sessions/session%20reasoning/reasoning-effort",
    method: "PUT",
    body: { clientRequestId: "req_reasoning", reasoningEffort: "ultra" },
  }]);
  assert.throws(() => api.aiSessions.updateReasoningEffort("instance", "session", "req", "custom"));
});

test("shared AI Session projection reads send the cached revision", async () => {
  const requests = [];
  const transport = {
    async request(path, schema) {
      requests.push(path);
      return schema.parse({ data: { kind: "not-modified", revision: "revision/value" } });
    },
  };
  const api = createControlPlaneClient(transport);

  await api.aiSessions.detail("instance/one", "session two", "revision/value");
  await api.aiSessions.turnIndex("instance/one", "session two", "revision/value");
  await api.aiSessions.turnBody("instance/one", "session two", "turn three", "revision/value");

  assert.deepEqual(requests, [
    "/api/controlled-instances/instance%2Fone/ai-sessions/session%20two?revision=revision%2Fvalue",
    "/api/controlled-instances/instance%2Fone/ai-sessions/session%20two/turns?revision=revision%2Fvalue",
    "/api/controlled-instances/instance%2Fone/ai-sessions/session%20two/turns/turn%20three?revision=revision%2Fvalue",
  ]);
});

test("shared AI Session resource mention reads trim and encode the catalog query", async () => {
  const requests = [];
  const transport = {
    async request(path, schema) {
      requests.push(path);
      return schema.parse({ data: {
        sessionId: "session two",
        cwd: "/workspace/build",
        query: "Build shell",
        candidates: [{
          kind: "terminal",
          name: "Build shell",
          description: "terminal-tty",
          path: "terminal://instance%2Fone/app_build",
          status: "running",
          cwd: "/workspace/build",
        }],
      } });
    },
  };
  const api = createControlPlaneClient(transport);

  const catalog = await api.aiSessions.resourceMentionCatalog("instance/one", "session two", "  Build shell  ");

  assert.equal(catalog.query, "Build shell");
  assert.deepEqual(requests, [
    "/api/controlled-instances/instance%2Fone/ai-sessions/session%20two/mentions/resources?query=Build%20shell",
  ]);
  assert.throws(() => api.aiSessions.resourceMentionCatalog("instance", "session", "x".repeat(241)));
});

test("shared AI Session browser target reads trim and encode the catalog query", async () => {
  const requests = [];
  const transport = {
    async request(path, schema) {
      requests.push(path);
      return schema.parse({ data: {
        sessionId: "session two",
        query: "API docs",
        candidates: [{
          kind: "browser-tab",
          name: "API docs",
          description: "main-page-pool · https://example.com/docs",
          path: "browser-tab://ins_0000000000001/browser_tab_0000000000001",
          targetId: "browser_tab_0000000000001",
          url: "https://example.com/docs",
          status: "ready",
          pageHost: "main-page-pool",
        }],
      } });
    },
  };
  const api = createControlPlaneClient(transport);

  const catalog = await api.aiSessions.browserTargetMentionCatalog("instance/one", "session two", "  API docs  ");

  assert.equal(catalog.query, "API docs");
  assert.equal(catalog.candidates[0].targetId, "browser_tab_0000000000001");
  assert.deepEqual(requests, [
    "/api/controlled-instances/instance%2Fone/ai-sessions/session%20two/mentions/browser-targets?query=API%20docs",
  ]);
  assert.throws(() => api.aiSessions.browserTargetMentionCatalog("instance", "session", "x".repeat(241)));
});

test("shared composer mention merge deduplicates resource and legacy candidates behind one capability filter", () => {
  const plugin = { kind: "plugin", name: "Plugin", path: "plugin://plugin" };
  const skill = { kind: "skill", name: "Docs", path: "/workspace/docs/SKILL.md" };
  const file = { kind: "file", name: "index.ts", path: "src/index.ts" };
  const directory = { kind: "directory", name: "src", path: "src" };
  const app = { kind: "app", name: "App", path: "app://app" };
  const terminal = {
    kind: "terminal",
    name: "Build shell",
    path: "terminal://ins_0000000000001/app_0000000000001",
    status: "running",
    cwd: "/workspace",
  };
  const aiSession = {
    kind: "ai-session",
    name: "Planner",
    path: "session://ins_0000000000001/ses_0000000000001",
    status: "waiting",
    cwd: "/workspace",
  };

  assert.deepEqual(
    sortMentionCandidates([aiSession, terminal, app, directory, file, skill, plugin], "").map((item) => item.kind),
    ["plugin", "skill", "file", "directory", "app", "terminal", "ai-session"],
  );
  const olderAiSession = { ...aiSession, name: "Alpha", path: "session://ins_0000000000001/ses_0000000000002" };
  const newerAiSession = { ...aiSession, name: "Zeta", path: "session://ins_0000000000001/ses_0000000000003" };
  assert.deepEqual(
    sortMentionCandidates([newerAiSession, olderAiSession], "").map((item) => item.path),
    [newerAiSession.path, olderAiSession.path],
  );

  const merged = mergeMentionCandidates(
    [[aiSession, terminal, app], [plugin, skill, file, directory], [terminal]],
    "",
    (kind) => kind !== "ai-session",
  );
  assert.deepEqual(merged.map((item) => item.kind), ["plugin", "skill", "file", "directory", "app", "terminal"]);
  assert.equal(new Set(merged.map(mentionCandidateKey)).size, merged.length);
  assert.deepEqual(
    mergeMentionCandidates([[aiSession, terminal]], "build", () => true).map((item) => item.path),
    [terminal.path],
  );
  const summaryMatch = { ...aiSession, name: "Planner", summary: "Release review" };
  assert.deepEqual(
    mergeMentionCandidates([[], [summaryMatch]], "review", () => true, { serverFilteredSourceIndexes: [1] }).map((item) => item.path),
    [summaryMatch.path],
  );
  assert.deepEqual(
    mergeMentionCandidates([[], [summaryMatch]], "review", () => true),
    [],
  );
});

test("sent AI Session mentions resolve only through the canonical current-instance path", () => {
  const aiSessions = [{ id: "ses_0000000000001", title: "Planner" }];
  assert.equal(aiSessionMentionTargetSessionId("ins_0000000000001", aiSessions, {
    kind: "ai-session",
    path: "session://ins_0000000000001/ses_0000000000001",
  }), "ses_0000000000001");
  assert.equal(aiSessionMentionTargetSessionId("ins_0000000000002", aiSessions, {
    kind: "ai-session",
    path: "session://ins_0000000000001/ses_0000000000001",
  }), undefined);
  assert.equal(aiSessionMentionTargetSessionId("ins_0000000000001", aiSessions, {
    kind: "ai-session",
    path: "session://ins_0000000000001/missing",
  }), undefined);
  assert.equal(aiSessionMentionTargetSessionId("ins_0000000000001", aiSessions, {
    kind: "ai-session",
    path: "session://ins_0000000000001/not a session",
  }), undefined);
  assert.equal(aiSessionMentionTargetSessionId("ins_0000000000001", aiSessions, {
    kind: "terminal",
    path: "session://ins_0000000000001/ses_0000000000001",
  }), undefined);
});

test("recovering a newer turn revision fetches and caches the accepted mention positions", async () => {
  const cache = new AiSessionConversationCache();
  const instanceId = "instance-1";
  const sessionId = "session-1";
  const turnId = "turn-1";
  const text = "😀 @docs @docs";
  const plain = { id: "message-1", text, attachments: [] };
  const annotated = { ...plain, mentions: [{ start: 9, end: 14, reference: { kind: "directory", name: "docs", path: "work/docs" } }] };
  const turn = { id: turnId, status: "running", phase: "responding", revision: 1 };
  cache.setTurnIndex(instanceId, "index-1", { sessionId, revision: "index-1", turns: [{ ...turn, bodyRevision: "body-1" }] });
  assert.equal(cache.setTurn(instanceId, sessionId, "body-1", { ...turn, userMessages: [plain] }), true);

  const updated = { ...turn, revision: 2 };
  cache.setTurnIndex(instanceId, "index-2", { sessionId, revision: "index-2", turns: [{ ...updated, bodyRevision: "body-2" }] });
  const next = cache.needsTurn(instanceId, sessionId, turnId);
  assert.equal(next.bodyRevision, "body-2");
  const api = createControlPlaneClient({
    async request(path, schema, init) {
      assert.equal(path, "/api/controlled-instances/instance-1/ai-sessions/session-1/turns/turn-1?revision=body-1");
      assert.equal(init.headers["x-task-handoff-ai-session-mentions"], "1");
      return schema.parse({ data: { kind: "updated", revision: "body-2", body: { sessionId, revision: "body-2", turn: { ...updated, userMessages: [annotated] } } } });
    },
  });
  const read = await api.aiSessions.turnBody(instanceId, sessionId, turnId, "body-1", undefined, true);
  assert.equal(cache.setTurn(instanceId, sessionId, read.revision, read.body.turn, next.bodyRevision), true);
  assert.equal(cache.hasCurrentTurn(instanceId, sessionId, turnId), true);
  assert.deepEqual(cache.projection(instanceId, { id: sessionId }).turns[0].userMessages, [annotated]);
});

test("shared users client owns strict authorization responses and encoded management routes", async () => {
  const requests = [];
  const transport = {
    async request(path, schema, init) {
      requests.push({ path, init });
      if (path === "/api/access/me") return schema.parse({ data: {
        userId: "user_operator",
        identityId: "identity_operator",
        roleIds: ["role_operator"],
        permissionIds: ["nodes:read"],
        nodeScope: { kind: "selected", nodeIds: ["node_1"], futureScope: true },
        authorizationRevision: 2,
        futureAccess: true,
      } });
      if (path.endsWith("/session%2F1")) return schema.parse({ data: { revoked: true } });
      throw new Error(`Unexpected path ${path}`);
    },
  };
  const api = createControlPlaneClient(transport);
  const access = await api.users.currentAuthorization();
  assert.deepEqual(access, {
    userId: "user_operator",
    identityId: "identity_operator",
    roleIds: ["role_operator"],
    permissionIds: ["nodes:read"],
    nodeScope: { kind: "selected", nodeIds: ["node_1"] },
    instanceScope: { kind: "inherit-node-scope" },
    authorizationRevision: 2,
  });
  const revoked = await api.users.revokeSession("user/operator", "session/1");
  assert.equal(revoked.revoked, true);
  assert.equal(requests[1].path, "/api/users/user%2Foperator/sessions/session%2F1");
  assert.equal(requests[1].init.method, "DELETE");
});

test("shared users client owns role, provider, identity, and approval mutations", async () => {
  const requests = [];
  const timestamp = "2026-08-23T00:00:00.000Z";
  const transport = {
    async request(path, schema, init) {
      requests.push({ path, init });
      if (path.endsWith("/identities/identity%2Fone")) return schema.parse({ data: { unbound: true } });
      if (path === "/api/roles/role%2Fone") return schema.parse({ data: { id: "role/one", name: "Reviewer", system: false, status: "active", permissionIds: ["nodes:read"], createdAt: timestamp, updatedAt: timestamp } });
      if (path === "/api/identity-providers/provider%2Fone") return schema.parse({ data: { deleted: true } });
      if (path.endsWith("/reject")) return schema.parse({ data: { rejected: true } });
      throw new Error(`Unexpected path ${path}`);
    },
  };
  const api = createControlPlaneClient(transport);
  assert.deepEqual(await api.users.unbindExternalIdentity("user/one", "identity/one"), { unbound: true });
  assert.equal((await api.users.updateRole("role/one", { name: "Reviewer" })).name, "Reviewer");
  assert.deepEqual(await api.users.removeProvider("provider/one"), { deleted: true });
  assert.deepEqual(await api.users.rejectIdentity("approval/one"), { rejected: true });
  assert.deepEqual(requests.map(({ path }) => path), [
    "/api/users/user%2Fone/identities/identity%2Fone",
    "/api/roles/role%2Fone",
    "/api/identity-providers/provider%2Fone",
    "/api/external-identity-approvals/approval%2Fone/reject",
  ]);
  assert.equal(requests[1].init.method, "PATCH");
  assert.equal(requests[3].init.method, "POST");
});

test("shared AI Session attachment upload forwards transport progress", async () => {
  const progress = [];
  const transport = {
    async request(path, schema, init, onUploadProgress) {
      assert.equal(path, "/api/controlled-instances/instance-1/ai-session-attachments/drafts?scopeType=session&scopeId=session-1&kind=image&name=pasted.png&mime=image%2Fpng&size=1");
      assert.equal(init.method, "POST");
      assert.equal(init.headers["content-type"], "application/octet-stream");
      assert.equal(init.body.byteLength, 1);
      assert.equal(init.body instanceof ArrayBuffer, true);
      onUploadProgress?.(0.4);
      return schema.parse({ data: {
        id: "attachment-1",
        kind: "image",
        name: "pasted.png",
        mime: "image/png",
        size: 12,
        futureField: true,
      } });
    },
  };
  const api = createControlPlaneClient(transport);
  const uploaded = await api.aiSessions.uploadAttachment({
    instanceId: "instance-1",
    sessionId: "session-1",
    kind: "image",
    name: "pasted.png",
    mime: "image/png",
    bytes: new Uint8Array([120]),
  }, (value) => progress.push(value));

  assert.deepEqual(progress, [0, 0.4, 1]);
  assert.equal("futureField" in uploaded, false);
});

test("shared AI Session attachment upload scopes a create request", async () => {
  const transport = {
    async request(path, schema, init) {
      assert.equal(path, "/api/controlled-instances/instance-1/ai-session-attachments/drafts?scopeType=create-request&scopeId=create-request-1&kind=file&name=note.txt&mime=text%2Fplain&size=5");
      assert.equal(init.method, "POST");
      assert.equal(init.headers["content-type"], "application/octet-stream");
      assert.equal(init.body.byteLength, 5);
      return schema.parse({ data: {
        id: "attachment-1",
        kind: "file",
        name: "note.txt",
        mime: "text/plain",
        size: 5,
      } });
    },
  };
  const api = createControlPlaneClient(transport);
  const uploaded = await api.aiSessions.uploadAttachment({
    instanceId: "instance-1",
    sessionId: "create-request-1",
    scopeType: "create-request",
    kind: "file",
    name: "note.txt",
    mime: "text/plain",
    bytes: new Uint8Array([104, 101, 108, 108, 111]),
  });

  assert.equal(uploaded.id, "attachment-1");
});

test("shared AI Session attachment chunk upload streams bounded PUTs", async () => {
  const attachmentId = `cia_${"a".repeat(24)}`;
  const requests = [];
  const transport = {
    async request(path, schema, init) {
      requests.push({ path, init });
      if (path.startsWith("/api/controlled-instances/instance-1/ai-session-attachments/draft-streams?")) {
        return schema.parse({ data: { attachmentId, offset: 0 } });
      }
      if (path.endsWith("/complete")) {
        return schema.parse({ data: { id: attachmentId, kind: "file", name: "note.txt", mime: "text/plain", size: 11, expiresAt: "2026-08-21T00:00:00.000Z" } });
      }
      if (init.method === "PUT") {
        const offset = Number(new URL(path, "https://control-plane.test").searchParams.get("offset"));
        return schema.parse({ data: { attachmentId, offset: offset + init.body.byteLength } });
      }
      return schema.parse({ data: { removed: true } });
    },
  };
  const progress = [];
  const first = new Uint8Array([104, 101, 108, 108, 111, 32]);
  const second = new Uint8Array([119, 111, 114, 108, 100]);
  const api = createControlPlaneClient(transport);
  const uploaded = await api.aiSessions.uploadAttachment({
    instanceId: "instance-1",
    sessionId: "session-1",
    kind: "file",
    name: "note.txt",
    mime: "text/plain",
    size: 11,
    chunks: (async function* () { yield first; yield second; })(),
  }, (value) => progress.push(value));

  assert.equal(uploaded.id, attachmentId);
  assert.equal(requests.length, 4);
  assert.match(requests[0].path, /^\/api\/controlled-instances\/instance-1\/ai-session-attachments\/draft-streams\?/);
  assert.equal(requests[1].init.body.buffer, first.buffer, "bounded chunks are forwarded without another full-file copy");
  assert.equal(requests[2].init.body.buffer, second.buffer, "bounded chunks are forwarded without another full-file copy");
  assert.equal(requests[3].path, `/api/controlled-instances/instance-1/ai-session-attachments/draft-streams/${attachmentId}/complete`);
  assert.deepEqual(progress, [0, 6 / 11, 1]);
});

test("shared AI Session chunk upload cancels the draft after a failed chunk", async () => {
  const attachmentId = `cia_${"b".repeat(24)}`;
  const calls = [];
  const transport = {
    async request(path, schema, init) {
      calls.push(`${init?.method || "GET"} ${path}`);
      if (path.includes("?") && init?.method === "POST" && !path.endsWith("/complete")) {
        return schema.parse({ data: { attachmentId, offset: 0 } });
      }
      if (init?.method === "PUT") throw Object.assign(new Error("connection reset"), { status: 503, retryable: true });
      return schema.parse({ data: { removed: true } });
    },
  };
  const api = createControlPlaneClient(transport);
  await assert.rejects(api.aiSessions.uploadAttachment({
    instanceId: "instance-1",
    sessionId: "session-1",
    kind: "file",
    name: "note.txt",
    mime: "text/plain",
    size: 3,
    chunks: (async function* () { yield new Uint8Array([1, 2, 3]); })(),
  }), /connection reset/);

  assert.equal(calls.at(-1), `DELETE /api/controlled-instances/instance-1/ai-session-attachments/draft-streams/${attachmentId}`);
});

test("shared AI Session attachment upload falls back to the v0.0.21 endpoint", async () => {
  const requests = [];
  const transport = {
    async request(path, schema, init) {
      requests.push({ path, init });
      if (requests.length === 1) throw Object.assign(new Error("missing route"), { status: 404 });
      return schema.parse({ data: {
        id: "attachment-legacy",
        kind: "file",
        name: "note.txt",
        mime: "text/plain",
        size: 5,
      } });
    },
  };
  const api = createControlPlaneClient(transport);
  const uploaded = await api.aiSessions.uploadAttachment({
    instanceId: "instance-1",
    sessionId: "create-request-1",
    scopeType: "create-request",
    kind: "file",
    name: "note.txt",
    mime: "text/plain",
    data: "data:text/plain;base64,aGVsbG8=",
  });

  assert.equal(uploaded.id, "attachment-legacy");
  assert.equal(requests[1].path, "/api/ai-session-attachments");
  assert.deepEqual(JSON.parse(requests[1].init.body), {
    instanceId: "instance-1",
    sessionId: "create-request-1",
    kind: "file",
    name: "note.txt",
    mime: "text/plain",
    data: "data:text/plain;base64,aGVsbG8=",
  });
});

test("shared long-paste classifier normalizes text and preserves the 10000 boundary", () => {
  assert.equal(AI_SESSION_LONG_PASTE_CODE_POINT_THRESHOLD, 10_000);
  assert.deepEqual(classifyAiSessionPastedText("中".repeat(10_000)), { disposition: "inline" });
  const decision = classifyAiSessionPastedText(`  first   line\r\n${"😀".repeat(9_991)}`, 2);
  assert.equal(decision.disposition, "attachment");
  assert.equal(decision.file.name, "pasted-text-2.txt");
  assert.equal(decision.file.text.includes("\r"), false);
  assert.equal(decision.file.presentation.codePointLength, 10_006);
  assert.equal(decision.file.presentation.summary, "first line");
  assert.equal(decision.file.size, new TextEncoder().encode(decision.file.text).byteLength);
});

test("shared long-paste summary truncates by code point and rejects the existing file limit", () => {
  const longLine = "😀".repeat(81);
  const decision = classifyAiSessionPastedText(`${longLine}\n${"a".repeat(10_000)}`);
  assert.equal(decision.disposition, "attachment");
  assert.equal([...decision.file.presentation.summary.slice(0, -1)].length, 80);
  assert.equal(decision.file.presentation.summary.endsWith("…"), true);
  assert.equal(classifyAiSessionPastedText(" ".repeat(10_001)).disposition, "attachment");
  assert.equal(classifyAiSessionPastedText("😀".repeat(128_000)).disposition, "rejected");
});

test("shared long-paste fixtures cover unicode, blank summaries, and exact UTF-8 byte limits", () => {
  assert.equal(aiSessionTextCodePointLength("中文😀e\u0301"), 5);
  assert.equal(aiSessionPastedTextSummary("\r\n \t\r最后一行   摘要"), "最后一行 摘要");
  assert.equal(aiSessionPastedTextSummary("\n\t \n"), "");

  const belowLimit = classifyAiSessionPastedText("a".repeat(500 * 1024 - 1));
  assert.equal(belowLimit.disposition, "attachment");
  assert.equal(belowLimit.file.size, 500 * 1024 - 1);

  const exactLimit = classifyAiSessionPastedText("a".repeat(500 * 1024));
  assert.deepEqual(exactLimit, {
    disposition: "rejected",
    code: "AI_SESSION_PASTED_TEXT_TOO_LARGE",
    size: 500 * 1024,
  });
});

test("shared long-paste classifier accepts an instance-specific file limit", () => {
  const text = "a".repeat(700 * 1024);
  assert.equal(classifyAiSessionPastedText(text).disposition, "rejected");
  assert.equal(classifyAiSessionPastedText(text, 1, 1024 * 1024).disposition, "attachment");
  assert.equal(classifyAiSessionPastedText("a".repeat(1024 * 1024), 1, 1024 * 1024).disposition, "rejected");
});

test("attachment-only message helper remains locale neutral", () => {
  assert.equal(aiSessionMessageText("", true), "");
  assert.equal(aiSessionMessageText("", false), AI_SESSION_ATTACHMENT_ONLY_MESSAGE);
  assert.equal(aiSessionMessageText("hello", true), "hello");
});

test("shared AI Session client sends a node folder identity for server-side runtime path resolution", async () => {
  const requests = [];
  const transport = {
    async request(path, schema, init) {
      requests.push({ path, init });
      return schema.parse({ data: {
        disposition: "created",
        aiSessionId: "session-1",
        providerSessionId: "thread-1",
        creationSource: "ai-session",
      } });
    },
  };
  const api = createControlPlaneClient(transport);
  await api.aiSessions.create("instance/1", {
    agent: "codex",
    cwdFolderId: "folder/1",
    message: "Implement it",
    clientRequestId: "request-1",
  });
  assert.equal(requests[0].path, "/api/controlled-instances/instance%2F1/ai-sessions");
  assert.deepEqual(JSON.parse(requests[0].init.body), {
    agent: "codex",
    cwdFolderId: "folder/1",
    message: "Implement it",
    attachments: [],
    references: [],
    clientRequestId: "request-1",
  });
});

test("shared AI Session client inspects either a node folder or the instance runtime workspace", async () => {
  const requests = [];
  const transport = {
    async request(path, schema, init) {
      requests.push({ path, init });
      return schema.parse({ data: { availability: "not-worktree", dirty: false, branches: [] } });
    },
  };
  const api = createControlPlaneClient(transport);

  await api.aiSessions.workspace("instance/1", "folder/1");
  await api.aiSessions.workspace("instance/1");
  await api.aiSessions.checkoutWorkspaceBranch("instance/1", { cwdFolderId: "folder/1", branch: "feature/direct" });

  assert.deepEqual(requests.map((request) => request.path), [
    "/api/controlled-instances/instance%2F1/ai-sessions/workspace?cwdFolderId=folder%2F1",
    "/api/controlled-instances/instance%2F1/ai-sessions/workspace",
    "/api/controlled-instances/instance%2F1/ai-sessions/workspace/checkout",
  ]);
  assert.deepEqual(JSON.parse(requests[2].init.body), { cwdFolderId: "folder/1", branch: "feature/direct" });
});

test("v0.0.84 managed local nodes keep the workspace-only selection", async () => {
  const api = createControlPlaneClient({
    async request(_path, schema) {
      return schema.parse({ data: {
        runtime: { kind: "local" },
        source: { type: "local-folder", path: "/private/workspaces/instance" },
        workspace: { mode: "persistent-volume" },
      } });
    },
  });
  assert.deepEqual(await api.resources.instanceWorkspaceSource("local"), { type: "managed" });
});

test("current managed local nodes allow projects without defaulting to private storage", async () => {
  const api = createControlPlaneClient({
    request: async () => ({ data: { runtime: { kind: "local" }, workspace: { path: "/private" }, source: { type: "local-folder", path: "/private" } } }),
  });
  assert.deepEqual(await api.resources.instanceWorkspaceSource("local"), { type: "local-folder" });
});

test("local primary project survives private storage and v0.0.84 projections", async () => {
  const source = { type: "local-folder", localFolderId: "folder_1", path: "/projects/demo" };
  for (const mode of [undefined, "local-bind"]) {
    const api = createControlPlaneClient({
      request: async () => ({ data: { source, runtime: { kind: "local" }, workspace: { mode, path: "/private" } } }),
    });
    assert.deepEqual(await api.resources.instanceWorkspaceSource("local"), source);
  }
});

test("managed workspace mode takes precedence over the local-folder snapshot source", async () => {
  const api = createControlPlaneClient({
    async request(_path, schema) {
      return schema.parse({ data: {
        source: { type: "local-folder", path: "/workspace" },
        workspace: { mode: "persistent-volume" },
      } });
    },
  });
  assert.deepEqual(await api.resources.instanceWorkspaceSource("managed"), { type: "managed" });
});

test("shared resource client reads the instance workspace source used for default project selection", async () => {
  const requests = [];
  const transport = {
    async request(path, schema, init) {
      requests.push({ path, init });
      return schema.parse({ data: {
        source: { type: "local-folder", localFolderId: "folder/1", path: "/workspace/project" },
      } });
    },
  };
  const api = createControlPlaneClient(transport);
  assert.deepEqual(await api.resources.instanceWorkspaceSource("instance/1"), {
    type: "local-folder",
    localFolderId: "folder/1",
    path: "/workspace/project",
  });
  assert.equal(requests[0].path, "/api/controlled-instances/instance%2F1");
  assert.equal(requests[0].init.method, undefined);
});

test("shared AI Session client owns revisioned queue edit and reorder routes", async () => {
  const requests = [];
  const transport = {
    async request(path, schema, init) {
      requests.push({ path, init });
      return schema.parse({ data: {
        sessionId: "session-1",
        queueRevision: 4,
        action: path.endsWith("/reorder") ? "reorder" : path.endsWith("/pause") ? "pause" : "edit",
        ...(path.endsWith("/reorder") || path.endsWith("/pause") ? {} : { queueId: "queue-1" }),
      } });
    },
  };
  const api = createControlPlaneClient(transport);
  await api.aiSessions.editQueue("instance/1", "session/1", "queue/1", { expectedRevision: 3, message: "  revised  " });
  await api.aiSessions.reorderQueue("instance/1", "session/1", { expectedRevision: 4, queueIds: ["queue-2", "queue-1"] });
  await api.aiSessions.pauseQueue("instance/1", "session/1", { paused: true });
  assert.deepEqual(requests.map((request) => request.path), [
    "/api/controlled-instances/instance%2F1/ai-sessions/session%2F1/queue/queue%2F1",
    "/api/controlled-instances/instance%2F1/ai-sessions/session%2F1/queue/reorder",
    "/api/controlled-instances/instance%2F1/ai-sessions/session%2F1/queue/pause",
  ]);
  assert.deepEqual(requests.map((request) => request.init.method), ["PATCH", "PATCH", "POST"]);
  assert.deepEqual(JSON.parse(requests[0].init.body), { expectedRevision: 3, message: "revised" });
  assert.deepEqual(JSON.parse(requests[1].init.body), { expectedRevision: 4, queueIds: ["queue-2", "queue-1"] });
  assert.deepEqual(JSON.parse(requests[2].init.body), { paused: true });
});

test("shared App Session client owns aggregate, launch, stop, restart, rename, access, and delta routes", async () => {
  const requests = [];
  const transport = {
    async request(path, schema, init) {
      requests.push({ path, init });
      if (path.includes("sinceRevision")) return schema.parse({ data: { streamId: "stream-1", instanceId: "instance-1", sinceRevision: 4, latestRevision: 4, earliestRetainedRevision: 0, syncRequired: false, events: [] } });
      if (path.endsWith("/access")) return schema.parse({ data: init.method === "DELETE" ? { revoked: true } : { mode: "vnc", url: "/apps/access/vnc?token=lease", token: "lease", expiresAt: "2026-08-07T00:15:00.000Z" } });
      if (path.endsWith("/terminal-snapshot?tail=2")) return schema.parse({ data: {
        instanceId: "instance-1",
        appSessionId: "session-1",
        title: "Terminal",
        status: "running",
        cwd: "/workspace",
        content: "one\ntwo",
        requestedLines: 2,
        lineCount: 2,
        columnCount: 80,
        byteCount: 7,
        truncated: false,
        capturedAt: "2026-08-07T00:00:00.000Z",
      } });
      if (path.includes("/apps/sessions")) return schema.parse({ data: { id: "app-session-1", appId: "terminal-tty", kind: "tty", status: "running", bindings: [] } });
      return schema.parse({ data: { updatedAt: "2026-08-07T00:00:00.000Z", instances: [] } });
    },
  };
  const api = createControlPlaneClient(transport);
  await api.appSessions.list();
  await api.appSessions.launch("instance/1", { appId: "terminal-tty", cwdFolderId: "folder/1" });
  await api.appSessions.stop("instance/1", "session/1");
  await api.appSessions.restart("instance/1", "session/1");
  await api.appSessions.rename("instance/1", "session/1", "  Terminal  ");
  const snapshot = await api.appSessions.terminalSnapshot("instance/1", "session/1", 2);
  const access = await api.appSessions.access("instance/1", "session/1");
  await api.appSessions.revokeAccess("instance/1", "session/1", access.token);
  await api.appSessions.delta("instance/1", "stream/1", 4);
  assert.deepEqual(requests.map((request) => request.path), [
    "/api/app-sessions",
    "/api/controlled-instances/instance%2F1/apps/sessions",
    "/api/controlled-instances/instance%2F1/apps/sessions/session%2F1/stop",
    "/api/controlled-instances/instance%2F1/apps/sessions/session%2F1/restart",
    "/api/controlled-instances/instance%2F1/apps/sessions/session%2F1",
    "/api/controlled-instances/instance%2F1/apps/sessions/session%2F1/terminal-snapshot?tail=2",
    "/api/controlled-instances/instance%2F1/apps/sessions/session%2F1/access",
    "/api/controlled-instances/instance%2F1/apps/sessions/session%2F1/access",
    "/api/app-sessions?instanceId=instance%2F1&streamId=stream%2F1&sinceRevision=4",
  ]);
  assert.equal(requests[1].init.method, "POST");
  assert.deepEqual(JSON.parse(requests[1].init.body), { appId: "terminal-tty", cwdFolderId: "folder/1" });
  assert.equal(requests[2].init.method, "POST");
  assert.deepEqual(JSON.parse(requests[2].init.body), {});
  assert.equal(requests[3].init.method, "POST");
  assert.deepEqual(JSON.parse(requests[3].init.body), {});
  assert.equal(requests[4].init.method, "PATCH");
  assert.deepEqual(JSON.parse(requests[4].init.body), { title: "Terminal" });
  assert.equal(snapshot.content, "one\ntwo");
  assert.equal(requests[5].init.signal, undefined);
  assert.equal(requests[6].init.method, "POST");
  assert.deepEqual(JSON.parse(requests[6].init.body), {});
  assert.equal(requests[7].init.method, "DELETE");
  assert.deepEqual(JSON.parse(requests[7].init.body), { token: "lease" });
  assert.throws(() => api.appSessions.terminalSnapshot("instance/1", "session/1", 0));
});

test("shared auth client owns Web and mobile authentication contracts", async () => {
  const requests = [];
  const transport = {
    async request(path, schema, init) {
      requests.push({ path, init });
      if (path === "/api/auth/session") {
        return schema.parse({
          data: {
            mode: "password",
            enabled: true,
            requiresBootstrap: false,
            authenticated: true,
            user: {
              id: "user-1",
              displayName: "Administrator",
              primaryUsername: "admin",
              status: "active",
              createdAt: "2026-08-05T00:00:00.000Z",
              updatedAt: "2026-08-05T00:00:00.000Z",
            },
          },
        });
      }
      if (path === "/api/auth/mobile/logout") return schema.parse({ data: { ok: true } });
      if (path === "/api/auth/mobile/renew") return schema.parse({ data: { expiresAt: "2026-09-12T00:00:00.000Z" } });
      if (path === "/api/auth/password") {
        return schema.parse({ data: { user: {
          id: "user-1",
          displayName: "Administrator",
          primaryUsername: "admin",
          status: "active",
          createdAt: "2026-08-05T00:00:00.000Z",
          updatedAt: "2026-08-05T00:00:00.000Z",
        } } });
      }
      return schema.parse({
        data: {
          sessionToken: "mobile-token-that-is-at-least-32-characters",
          session: {
            id: "mobile-session-1",
            userId: "user-1",
            identityId: "identity-1",
            clientType: "mobile",
            expiresAt: "2026-09-05T00:00:00.000Z",
            createdAt: "2026-08-05T00:00:00.000Z",
            lastSeenAt: "2026-08-05T00:00:00.000Z",
            device: { id: "device-0001", name: "Phone", platform: "ios" },
            user: {
              id: "user-1",
              displayName: "Administrator",
              primaryUsername: "admin",
              status: "active",
              createdAt: "2026-08-05T00:00:00.000Z",
              updatedAt: "2026-08-05T00:00:00.000Z",
            },
          },
          authorization: {
            userId: "user-1",
            identityId: "identity-1",
            roleIds: ["role_admin"],
            permissionIds: ["users:manage"],
            nodeScope: { kind: "all" },
            authorizationRevision: 1,
          },
        },
      });
    },
  };
  const api = createControlPlaneClient(transport);

  await api.auth.session();
  await api.auth.changePassword({ currentPassword: "password123", newPassword: "password456" });
  await api.auth.loginMobile({
    username: "admin",
    password: "secret",
    device: { id: "device-0001", name: "Phone", platform: "ios" },
  });
  await api.auth.logoutMobile();
  await api.auth.renewMobileSession();

  assert.equal(requests[0].path, "/api/auth/session");
  assert.equal(requests[1].path, "/api/auth/password");
  assert.equal(requests[1].init.method, "PATCH");
  assert.deepEqual(JSON.parse(requests[1].init.body), {
    currentPassword: "password123",
    newPassword: "password456",
  });
  assert.equal(requests[2].path, "/api/auth/mobile/login");
  assert.equal(requests[2].init.method, "POST");
  assert.deepEqual(JSON.parse(requests[2].init.body), {
    username: "admin",
    password: "secret",
    device: { id: "device-0001", name: "Phone", platform: "ios" },
  });
  assert.equal(requests[3].path, "/api/auth/mobile/logout");
  assert.equal(requests[3].init.method, "POST");
  assert.equal(requests[4].path, "/api/auth/mobile/renew");
  assert.equal(requests[4].init.method, "POST");
});

test("shared client owns recovery, desktop lifecycle, and command routes used by Web", async () => {
  const requests = [];
  const transport = {
    async request(path, schema, init) {
      requests.push({ path, init });
      if (path.startsWith("/api/ai-sessions?refresh=true")) return schema.parse({ data: { updatedAt: "2026-08-05T00:00:00.000Z", instances: [] } });
      if (path.endsWith("/open-app")) return schema.parse({ data: { disposition: "opened", aiSessionId: "session", providerSessionId: "provider", appSessionId: "app", creationSource: "ai-session" } });
      if (path.endsWith("/close")) return schema.parse({ data: { disposition: "closed", aiSessionId: "session", providerSessionId: "provider", creationSource: "ai-session" } });
      if (path.endsWith("/title")) return schema.parse({ data: { disposition: "renamed", aiSessionId: "session", appSessionId: "app", title: "Renamed" } });
      return schema.parse({ data: { command: "rename", value: "Renamed" } });
    },
  };
  const api = createControlPlaneClient(transport);
  await api.aiSessions.refresh();
  await api.aiSessions.refresh(undefined, "instance/1");
  await api.aiSessions.openApp("instance/1", "session 1", "request-open");
  await api.aiSessions.close("instance/1", "session 1", "request-close");
  await api.aiSessions.rename("instance/1", "session 1", { title: " Renamed ", expectedTitle: "Original", clientRequestId: "request-rename" });
  await api.aiSessions.executeCommand("instance/1", "session 1", { command: "rename", argument: "Renamed" });
  assert.deepEqual(requests.map((request) => request.path), [
    "/api/ai-sessions?refresh=true&hierarchy=subagents&nextInputSuggestion=1&resourceMentions=1&instanceMentions=1&builtinProviders=openai",
    "/api/ai-sessions?refresh=true&hierarchy=subagents&nextInputSuggestion=1&resourceMentions=1&instanceMentions=1&builtinProviders=openai&instanceId=instance%2F1",
    "/api/controlled-instances/instance%2F1/ai-sessions/session%201/open-app",
    "/api/controlled-instances/instance%2F1/ai-sessions/session%201/close",
    "/api/controlled-instances/instance%2F1/ai-sessions/session%201/title",
    "/api/controlled-instances/instance%2F1/ai-sessions/session%201/commands",
  ]);
  assert.equal(requests[4].init.method, "PUT");
  assert.deepEqual(JSON.parse(requests[4].init.body), { title: "Renamed", expectedTitle: "Original", clientRequestId: "request-rename" });
});

test("shared resource client validates declared fields and drops unknown response fields", async () => {
  const requests = [];
  const transport = {
    async request(path, schema, init) {
      requests.push({ path, init });
      if (path === "/api/nodes/node%2F1") {
        return schema.parse({ data: {
          id: "node/1",
          capabilities: { agent: { capabilities: { stories: { agentToolCapabilities: { policy: true } } } } },
          ignored: true,
        } });
      }
      if (path.startsWith("/api/nodes")) {
        if (init?.method === "PATCH") return schema.parse({ data: { id: "node-1", name: "Renamed Node", ignored: true } });
        return schema.parse({ data: [{
          id: "node-1",
          name: "Node",
          status: "online",
          health: "ok",
          connectionMode: "direct-http",
          observedAt: "2026-08-05T00:00:00.000Z",
          capabilities: ["agent"],
        }] });
      }
      if (path === "/api/controlled-instances/instance%2F1") {
        if (JSON.parse(init.body).name) return schema.parse({ data: { id: "instance-1", name: "Renamed Instance", ignored: true } });
        return schema.parse({ data: { config: { defaultCodexPermissionMode: "auto-review" } } });
      }
      if (path === "/api/controlled-instances/instance%2F1/restart") {
        return schema.parse({ data: { id: "instance-1", status: "starting", ignored: true } });
      }
      return schema.parse({ data: [{
        id: "instance-1",
        name: "Instance",
        nodeId: "node-1",
        status: "running",
        health: "ok",
        connectionStatus: "online",
        ready: true,
        config: { defaultCodexPermissionMode: "full-access" },
        observedAt: "2026-08-05T00:00:00.000Z",
        runtime: { id: "runtime-1", name: "Docker", type: "docker" },
        workspace: { status: "ready", path: "/workspace" },
        protocol: { version: "2026-08-01", compatible: true },
        aiSessions: {
          runningCount: 0,
          waitingCount: 0,
          staleCount: 0,
          idleCount: 0,
          problemCount: 0,
          updatedAt: "2026-08-05T00:00:00.000Z",
        },
        availableApps: [{ id: "terminal-tty", name: "Terminal", kind: "tty", supportsCwdSelection: true }],
        availableAgents: [],
      }] });
    },
  };
  const api = createControlPlaneClient(transport);

  await api.resources.nodes();
  const node = await api.resources.node("node/1");
  const instances = await api.resources.instanceBoard();
  const savedPermission = await api.resources.updateInstanceDefaultPermissionMode("instance/1", "auto-review");
  const renamedInstance = await api.resources.updateInstanceName("instance/1", "Renamed Instance");
  const renamedNode = await api.resources.updateNodeName("node-1", "Renamed Node");
  const restarted = await api.resources.instanceAction("instance/1", "restart");

  assert.equal(instances[0].config.defaultCodexPermissionMode, "full-access");
  assert.equal(node.id, "node/1");
  assert.equal(node.capabilities.agent.capabilities.stories.agentToolCapabilities.policy, true);
  assert.equal(instances[0].availableApps[0].id, "terminal-tty");
  assert.equal(savedPermission, "auto-review");
  assert.deepEqual(renamedInstance, { id: "instance-1", name: "Renamed Instance" });
  assert.deepEqual(renamedNode, { id: "node-1", name: "Renamed Node" });
  assert.deepEqual(restarted, { id: "instance-1", status: "starting" });

  assert.deepEqual(requests.map((request) => request.path), [
    "/api/nodes?projection=directory",
    "/api/nodes/node%2F1",
    "/api/instance-board?projection=directory",
    "/api/controlled-instances/instance%2F1",
    "/api/controlled-instances/instance%2F1",
    "/api/nodes/node-1",
    "/api/controlled-instances/instance%2F1/restart",
  ]);
  assert.equal(requests[3].init.method, "PATCH");
  assert.deepEqual(JSON.parse(requests[3].init.body), { config: { defaultCodexPermissionMode: "auto-review" } });
  assert.deepEqual(JSON.parse(requests[4].init.body), { name: "Renamed Instance" });
  assert.deepEqual(JSON.parse(requests[5].init.body), { name: "Renamed Node" });
  assert.equal(requests[6].init.method, "POST");

  const compatibleApi = createControlPlaneClient({
    request(path, schema) {
      return Promise.resolve(schema.parse({ data: [{
        id: "node-1",
        name: "Node",
        status: "online",
        health: "ok",
        connectionMode: "direct-http",
        observedAt: "2026-08-05T00:00:00.000Z",
        capabilities: [],
        endpoint: "https://node.internal",
      }] }));
    },
  });
  const compatibleNodes = await compatibleApi.resources.nodes();
  assert.equal(compatibleNodes[0].id, "node-1");
  assert.equal("endpoint" in compatibleNodes[0], false);

  const invalidApi = createControlPlaneClient({
    request(path, schema) {
      return Promise.resolve(schema.parse({ data: [{
        id: "node-1",
        name: "Node",
        status: 123,
        health: "ok",
        connectionMode: "direct-http",
        observedAt: "2026-08-05T00:00:00.000Z",
        capabilities: [],
      }] }));
    },
  });
  await assert.rejects(() => invalidApi.resources.nodes());
});

test("shared resource client creates and deletes controlled instances", async () => {
  const requests = [];
  const createdAt = "2026-10-02T00:00:00.000Z";
  const transport = {
    async request(path, schema, init) {
      requests.push({ path, init });
      if (init?.method === "POST") {
        return schema.parse({ data: {
          id: "inst_created0001",
          name: "Created Instance",
          source: { type: "local-folder", path: "/workspace/demo" },
          sourceSnapshot: {},
          nodeId: "node-1",
          runtimeId: "runtime_local_docker",
          status: "starting",
          access: {
            strategy: "control-plane-proxy",
            web: "/instances/inst_created0001/",
            api: "/instances/inst_created0001/api",
            ws: "/instances/inst_created0001/api",
            status: "endpoint-unreachable",
          },
          createdAt,
          updatedAt: createdAt,
          registrationToken: "registration-secret",
          startOutcome: { status: "started" },
          futureField: true,
        } });
      }
      return schema.parse({ data: {
        instanceId: "inst_deleted0001",
        containerDeleted: true,
        completed: false,
        deletedVolumes: [],
        retainedVolumes: [{ role: "workspace", name: "fake-workspace", mountPath: "/workspace", status: "retained" }],
        volumeResults: [{
          role: "data",
          name: "fake-data",
          mountPath: "/data",
          status: "failed",
          error: { code: "INSTANCE_VOLUME_IDENTITY_MISMATCH", message: "volume identity mismatch" },
        }],
        futureField: true,
      } });
    },
  };
  const api = createControlPlaneClient(transport);

  const created = await api.resources.createInstance({
    nodeId: "node-1",
    source: { type: "local-folder", path: "/workspace/demo" },
    start: true,
  });
  const deleted = await api.resources.deleteInstance("instance/1", { deleteVolumes: true });

  assert.equal(created.id, "inst_created0001");
  assert.equal(created.startOutcome.status, "started");
  assert.equal("registrationToken" in created, false);
  assert.equal(created.futureField, undefined);
  assert.equal(deleted.completed, false);
  assert.deepEqual(deleted.retainedVolumes.map((volume) => volume.role), ["workspace"]);
  assert.equal(deleted.volumeResults[0].status, "failed");
  assert.equal(deleted.futureField, undefined);

  assert.deepEqual(requests.map((request) => request.path), [
    "/api/controlled-instances",
    "/api/controlled-instances/instance%2F1",
  ]);
  assert.equal(requests[0].init.method, "POST");
  assert.equal(requests[0].init.headers["content-type"], "application/json");
  assert.deepEqual(JSON.parse(requests[0].init.body), {
    nodeId: "node-1",
    source: { type: "local-folder", path: "/workspace/demo" },
    start: true,
  });
  assert.equal(requests[1].init.method, "DELETE");
  assert.equal(requests[1].init.headers["content-type"], "application/json");
  assert.deepEqual(JSON.parse(requests[1].init.body), { deleteVolumes: true });
});

test("shared trigger client owns template, binding, and run routes", async () => {
  const requests = [];
  const timestamp = "2026-08-09T00:00:00.000Z";
  const config = {
    configHash: "trg_1234567890abcdef12345678",
    name: "Hourly",
    source: { type: "schedule", scheduleKind: "interval", intervalMs: 3_600_000 },
    action: { promptTemplate: "Continue" },
    policy: { maxConcurrentRuns: 1, whenBusy: "skip" },
    createdAt: timestamp,
    updatedAt: timestamp,
  };
  const deployment = {
    configHash: config.configHash,
    deploymentId: `session:session/1:${config.configHash}`,
    instanceId: "instance/1",
    origin: "control-plane",
    enabled: true,
    target: { type: "ai-session", aiSessionId: "session/1" },
    createdAt: timestamp,
    updatedAt: timestamp,
  };
  const sessionTriggerId = "stg_1234567890abcdef";
  const sessionTrigger = {
    sessionTriggerId,
    definitionHash: config.configHash,
    name: config.name,
    source: config.source,
    action: config.action,
    policy: config.policy,
    target: deployment.target,
    lifecycle: "template",
    state: "active",
    runsAccepted: 1,
    runsSkipped: 0,
    activeRunIds: [],
    createdAt: timestamp,
    updatedAt: timestamp,
  };
  const sessionTriggerRun = {
    runId: "run_1234567890abcdef",
    sessionTriggerId,
    instanceId: deployment.instanceId,
    eventType: "manual",
    status: "completed",
    target: deployment.target,
    promptPreview: config.action.promptTemplate,
    startedAt: timestamp,
    completedAt: timestamp,
  };
  const legacyRun = {
    id: "run_legacy_1234567890",
    configHash: config.configHash,
    deploymentId: deployment.deploymentId,
    instanceId: deployment.instanceId,
    eventType: "manual",
    status: "completed",
    target: deployment.target,
    promptPreview: config.action.promptTemplate,
    startedAt: timestamp,
    completedAt: timestamp,
  };
  const transport = {
    async request(path, schema, init) {
      requests.push({ path, init });
      if (path === "/api/triggers" && !init?.method) return schema.parse({ data: { updatedAt: timestamp, triggers: [{ configHash: config.configHash, config, deploymentCount: 0, enabledCount: 0, runningCount: 0, errorCount: 0, ownedByControlPlane: true, controlPlaneDeploymentCount: 0, deployments: [], recentRuns: [], futureField: true }] } });
      if (path === "/api/triggers" && init.method === "POST") return schema.parse({ data: { ...config, id: config.configHash } });
      if (path.endsWith("/run") && path.includes("/ai-sessions/")) return schema.parse({ data: { trigger: sessionTrigger, run: sessionTriggerRun, result: { futureField: true } } });
      // Compatibility for v0.0.69: the instance run route returned only the
      // legacy TriggerRun and provider result.
      if (path.endsWith("/run")) return schema.parse({ data: { run: legacyRun, result: { futureField: true } } });
      if (path.includes("/ai-sessions/") && init.method === "POST") return schema.parse({ data: { config, deployment } });
      if (path.includes("/session-triggers/") && init.method === "DELETE") return schema.parse({ data: { deleted: true, sessionTriggerId } });
      if (path.includes("/ai-sessions/") && init.method === "DELETE") return schema.parse({ data: { deleted: true } });
      if (path.endsWith("/apply")) return schema.parse({ data: { configHash: config.configHash, results: [{ instanceId: "instance/1" }] } });
      return schema.parse({ data: init.method === "PUT" ? {
        previousConfigHash: config.configHash,
        trigger: { ...config, id: config.configHash },
        results: [],
        partialFailures: [{ scope: "node", nodeId: "node-offline", code: "ECONNREFUSED", message: "offline" }],
      } : { configHash: config.configHash, deletedTemplate: true, results: [] } });
    },
  };
  const api = createControlPlaneClient(transport);
  const input = { name: config.name, source: config.source, action: config.action, policy: config.policy };
  const listed = await api.triggers.list();
  await api.triggers.create(input);
  const updated = await api.triggers.update(config.configHash, input);
  const applied = await api.triggers.apply(config.configHash, { instanceIds: ["instance/1"], target: { type: "ai-session", aiSessionId: "session/1" } });
  await api.triggers.bindSession("instance/1", "session/1", config.configHash);
  const instanceRun = await api.triggers.run("instance/1", config.configHash, deployment.deploymentId);
  const sessionRun = await api.triggers.runSessionTrigger("instance/1", "session/1", sessionTriggerId, { promptOverride: "Continue" });
  const removedSessionTrigger = await api.triggers.removeSessionTrigger("instance/1", "session/1", sessionTriggerId);
  const unbound = await api.triggers.unbindSession("instance/1", "session/1", config.configHash);
  const removed = await api.triggers.remove(config.configHash);

  assert.equal("futureField" in listed.triggers[0], false);
  assert.deepEqual(updated.partialFailures, [{ scope: "node", nodeId: "node-offline", code: "ECONNREFUSED", message: "offline" }]);
  assert.deepEqual(removed.partialFailures, []);
  assert.deepEqual(requests.map((request) => request.path), [
    "/api/triggers",
    "/api/triggers",
    `/api/triggers/${config.configHash}`,
    `/api/triggers/${config.configHash}/apply`,
    `/api/controlled-instances/instance%2F1/ai-sessions/session%2F1/triggers`,
    `/api/controlled-instances/instance%2F1/triggers/${config.configHash}/run`,
    `/api/controlled-instances/instance%2F1/ai-sessions/session%2F1/triggers/${sessionTriggerId}/run`,
    `/api/controlled-instances/instance%2F1/ai-sessions/session%2F1/session-triggers/${sessionTriggerId}`,
    `/api/controlled-instances/instance%2F1/ai-sessions/session%2F1/triggers/${config.configHash}`,
    `/api/triggers/${config.configHash}`,
  ]);
  assert.equal(applied.configHash, config.configHash);
  assert.deepEqual(JSON.parse(requests[5].init.body), { deploymentId: deployment.deploymentId });
  assert.equal(instanceRun.run.status, "completed");
  assert.equal(instanceRun.run.id, legacyRun.id);
  assert.equal("trigger" in instanceRun, false);
  assert.equal(sessionRun.trigger.sessionTriggerId, sessionTriggerId);
  assert.equal("result" in instanceRun, false);
  assert.equal("result" in sessionRun, false);
  assert.deepEqual(removedSessionTrigger, { deleted: true, sessionTriggerId });
  // Compatibility for v0.0.69: the legacy unbind route returned only deleted.
  assert.deepEqual(unbound, { deleted: true, sessionTriggerIds: [] });
});

test("shared AI Session state preserves Web sorting, approval, and delta behavior", () => {
  const idle = { id: "idle", status: "idle", phase: "ready", updatedAt: "2026-08-05T00:00:00.000Z", unread: true };
  const running = { id: "running", status: "running", phase: "responding", updatedAt: "2026-08-05T00:01:00.000Z", unread: true };
  const approval = { id: "approval", status: "waiting", phase: "approval", updatedAt: "2026-08-05T00:02:00.000Z", unread: true };

  assert.deepEqual(sortedAiSessions([idle, running, approval]).map((session) => session.id), ["approval", "running", "idle"]);
  assert.equal(isAiSessionApprovalPending(approval), true);

  assert.deepEqual(appendAiSessionMessageDelta({
    receivedText: "hel",
    status: "waiting",
    receivedAt: "old",
    settledAt: "old",
    updatedAt: "old",
  }, "lo", "new"), {
    receivedText: "hello",
    status: "streaming",
    receivedAt: "new",
    settledAt: undefined,
    updatedAt: "new",
  });
});

test("Control Plane AI Session patches carry the controlled-instance unread state", () => {
  const current = {
    instanceId: "instance-1",
    streamId: "stream-1",
    revision: 1,
    lastEventAt: "2026-08-05T00:00:00.000Z",
    aiSessions: {
      runningCount: 0,
      waitingCount: 0,
      staleCount: 0,
      updatedAt: "2026-08-05T00:00:00.000Z",
      sessions: [
        { id: "changed", agent: "codex", status: "idle", phase: "unknown", startedAt: "2026-08-05T00:00:00.000Z", updatedAt: "2026-08-05T00:00:00.000Z", unread: true },
        { id: "unchanged", agent: "codex", status: "idle", phase: "unknown", startedAt: "2026-08-05T00:00:00.000Z", updatedAt: "2026-08-05T00:00:00.000Z", unread: true },
      ],
    },
  };
  const event = {
    type: "ai-session.patch",
    payload: {
      meta: {
        streamId: "stream-1",
        instanceId: "instance-1",
        revision: 2,
        previousRevision: 1,
        traceId: "trace-2",
        generatedAt: "2026-08-05T00:01:00.000Z",
        reason: "provider-event",
      },
      upserted: [
        { id: "changed", agent: "codex", status: "running", phase: "responding", startedAt: "2026-08-05T00:00:00.000Z", updatedAt: "2026-08-05T00:01:00.000Z", unread: false },
      ],
      removed: [],
    },
  };

  const applied = applyControlPlaneAiSessionStreamEvent(current, event);

  assert.equal(applied.result.kind, "applied");
  assert.equal(applied.entry.revision, 2);
  assert.equal(applied.entry.aiSessions.sessions.find((session) => session.id === "changed").unread, false);
  assert.equal(applied.entry.aiSessions.sessions.find((session) => session.id === "unchanged").unread, true);
});

test("AI Session inbox sorts by the latest user message instead of status or assistant activity", () => {
  const recentIdle = {
    id: "recent-idle",
    agent: "codex",
    status: "idle",
    phase: "ready",
    startedAt: "2026-08-05T00:00:00.000Z",
    updatedAt: "2026-08-05T00:03:00.000Z",
    turns: [
      { id: "recent-turn", userPrompt: "Recent", startedAt: "2026-08-05T00:02:00.000Z" },
      { id: "older-turn-returned-last", userPrompt: "Older in an unordered snapshot", startedAt: "2026-08-05T00:00:30.000Z" },
    ],
  };
  const activeWithLaterAssistantUpdate = {
    id: "old-active",
    agent: "codex",
    status: "running",
    phase: "responding",
    startedAt: "2026-08-05T00:00:00.000Z",
    updatedAt: "2026-08-05T00:10:00.000Z",
    turns: [{ id: "old-turn", userPrompt: "Older", startedAt: "2026-08-05T00:01:00.000Z", updatedAt: "2026-08-05T00:10:00.000Z" }],
  };

  assert.deepEqual(sortedAiSessionInboxEntries([
    { instanceId: "instance-1", session: activeWithLaterAssistantUpdate },
    { instanceId: "instance-1", session: recentIdle },
  ]).map((entry) => entry.session.id), ["recent-idle", "old-active"]);
});

test("shared JSON request init omits body and content type unless a body is provided", () => {
  assert.deepEqual(jsonRequest("DELETE"), { method: "DELETE" });
  const controller = new AbortController();
  assert.deepEqual(jsonRequest("GET", undefined, controller.signal), { method: "GET", signal: controller.signal });
  assert.deepEqual(jsonRequest("POST", {}), { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
});

test("shared Story client removes a story without a bodyless JSON content type", async () => {
  const requests = [];
  const transport = {
    async request(path, schema, init) {
      requests.push({ path, init });
      return schema.parse({ data: { deleted: true } });
    },
  };
  const api = createControlPlaneClient(transport);
  assert.deepEqual(await api.stories.remove("story/1", "node/1"), { deleted: true });
  assert.deepEqual(requests, [{ path: "/api/stories/story%2F1?nodeId=node%2F1", init: { method: "DELETE" } }]);
});

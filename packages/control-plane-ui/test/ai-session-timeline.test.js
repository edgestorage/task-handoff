import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import ts from "typescript";
import * as vue from "vue";
import { supportsAiSessionTimelineCapability } from "@task-handoff/protocol/control-plane";
import { compactTimelineForTurn, conversationTimelineTurns, groupTimelineTurns, turnElapsedEnd, turnElapsedSeconds } from "../src/components/ai-session/timelineActivities.ts";
import { useAiSessionTimelineStore } from "../src/apps/control-plane/useAiSessionTimelineStore.ts";
import { streamingMessageMatchesTurn, useStreamingMessagesStore } from "../src/apps/control-plane/useStreamingMessagesStore.ts";

const panelUrl = new URL("../src/apps/control-plane/instance-detail/AiSessionPanel.vue", import.meta.url);
const presentationSource = fs.readFileSync(new URL("../src/apps/control-plane/useAiSessionTimelinePresentation.ts", import.meta.url), "utf8");
const toolActivityWindowSource = fs.readFileSync(new URL("../src/apps/control-plane/useAiSessionToolActivityWindow.ts", import.meta.url), "utf8");

function loadTimelinePresentation(readTimeline, readTurnTimeline, syncTimeline, syncTurnTimeline, readWindow) {
  const compiled = ts.transpileModule(presentationSource, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      esModuleInterop: true,
    },
  }).outputText;
  const module = { exports: {} };
  const modules = {
    vue,
    "vue-i18n": { useI18n: () => ({ t: (key) => key }) },
    "@task-handoff/protocol/control-plane": { supportsAiSessionTimelineCapability },
    "../../api/queries": {
      getAiSessionTimeline: readTimeline,
      getAiSessionToolActivityWindow: async () => { throw new Error("tool activity is not expected"); },
      getAiSessionTurnTimeline: readTurnTimeline,
      syncAiSessionTimeline: syncTimeline,
      syncAiSessionTurnTimeline: syncTurnTimeline,
    },
    "../../i18n/apiError": { translateApiError: (error) => error instanceof Error ? error.message : String(error) },
    "../../components/ai-session/timelineActivities": { compactTimelineForTurn },
    "./useInstanceSessions": { aiSessionTurns: (session) => session?.turns || [] },
    "./useAiSessionTimelineStore": { useAiSessionTimelineStore },
    "./useStreamingMessagesStore": { streamingMessageMatchesTurn, useStreamingMessagesStore },
    "./useAiSessionToolActivityWindow": {
      useAiSessionToolActivityWindow: readWindow ? loadToolActivityWindow(readWindow) : () => ({
        conversationToolActivityWindows: vue.ref({}),
        loadToolActivityWindow: async () => undefined,
        selectedToolActivityWindow: vue.ref({ status: "idle", items: [], total: 0, truncated: false }),
        supportsToolActivity: vue.ref(false),
      }),
    },
  };
  new Function("require", "exports", "module", compiled)((name) => {
    if (name in modules) return modules[name];
    throw new Error(`Unexpected Timeline presentation import: ${name}`);
  }, module.exports, module);
  return module.exports.useAiSessionTimelinePresentation;
}

function loadToolActivityWindow(readWindow, timelineStore = useAiSessionTimelineStore()) {
  const compiled = ts.transpileModule(toolActivityWindowSource, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      esModuleInterop: true,
    },
  }).outputText;
  const module = { exports: {} };
  const modules = {
    vue,
    "vue-i18n": { useI18n: () => ({ t: (key) => key }) },
    "@task-handoff/protocol/control-plane": { supportsAiSessionTimelineCapability },
    "@task-handoff/protocol/ai-sessions": { AI_SESSION_TOOL_ACTIVITY_WINDOW_MAX_ITEMS: 50 },
    "../../api/queries": { getAiSessionToolActivityWindow: readWindow },
    "../../i18n/apiError": { translateApiError: (error) => error instanceof Error ? error.message : String(error) },
    "./useInstanceSessions": { aiSessionTurns: (session) => session?.turns || [] },
    "./useAiSessionTimelineStore": { useAiSessionTimelineStore: () => timelineStore },
  };
  new Function("require", "exports", "module", compiled)((name) => {
    if (name in modules) return modules[name];
    throw new Error(`Unexpected tool activity window import: ${name}`);
  }, module.exports, module);
  return (options) => module.exports.useAiSessionToolActivityWindow({
    turnTimelineState: (turn) => timelineStore.turnState(vue.toValue(options.instance).id, vue.toValue(options.session).id, turn),
    ...options,
  });
}

test("bounded tool activity hydrates only on demand and refetches after returning to a session", async () => {
  const instanceId = "instance-tool-window";
  const instance = {
    id: instanceId,
    capabilities: { features: { aiSessionTimeline: {
      sessionReadAgents: ["codex"],
      turnReadAgents: ["codex"],
      liveItemAgents: ["codex"],
      toolActivityAgents: ["codex"],
    } } },
  };
  const sessionA = { id: "session-a", agent: "codex", turns: [{ id: "turn-a", providerTurnId: "provider-turn-a", status: "running", revision: 1 }] };
  const sessionB = { id: "session-b", agent: "codex", turns: [{ id: "turn-b", providerTurnId: "provider-turn-b", status: "running", revision: 1 }] };
  const currentSession = vue.ref(sessionA);
  const timelineStore = useAiSessionTimelineStore();
  const reads = [];
  const useToolActivityWindow = loadToolActivityWindow(async (readInstanceId, readSessionId, readTurnId) => {
    reads.push({ readInstanceId, readSessionId, readTurnId });
    return {
      sessionId: readSessionId,
      turnId: readTurnId,
      revision: `revision-${reads.length}`,
      boundaryItemId: "message-1",
      items: [{ id: `command-${reads.length}`, turnId: readTurnId, type: "activity", activityKind: "commandExecution", title: "Command", status: "completed" }],
      total: 1,
      truncated: false,
      generatedAt: "2026-11-06T00:00:00.000Z",
    };
  }, timelineStore);
  timelineStore.cleanupInstance(instanceId);
  const scope = vue.effectScope();
  let presentation;
  scope.run(() => {
    presentation = useToolActivityWindow({
      instance: () => instance,
      promptIndex: () => 0,
      session: currentSession,
    });
  });

  try {
    assert.equal(presentation.supportsToolActivity.value, true);
    assert.equal(presentation.selectedToolActivityWindow.value.status, "idle");
    assert.equal(reads.length, 0);

    await presentation.loadToolActivityWindow("turn-a");
    assert.deepEqual(reads, [{ readInstanceId: instanceId, readSessionId: "session-a", readTurnId: "turn-a" }]);
    assert.deepEqual(presentation.selectedToolActivityWindow.value.items.map((item) => item.id), ["command-1"]);

    await presentation.loadToolActivityWindow("turn-a");
    assert.equal(reads.length, 1);

    currentSession.value = sessionB;
    await vue.nextTick();
    assert.equal(presentation.selectedToolActivityWindow.value.status, "idle");
    currentSession.value = sessionA;
    await vue.nextTick();
    assert.equal(presentation.selectedToolActivityWindow.value.status, "idle");
    await presentation.loadToolActivityWindow("turn-a");
    assert.equal(reads.length, 2);
  } finally {
    scope.stop();
    timelineStore.cleanupInstance(instanceId);
  }
});

test("bounded tool activity keeps later live events without another HTTP read", async () => {
  const instanceId = "instance-tool-window-live";
  const instance = {
    id: instanceId,
    capabilities: { features: { aiSessionTimeline: {
      sessionReadAgents: ["codex"],
      turnReadAgents: ["codex"],
      liveItemAgents: ["codex"],
      toolActivityAgents: ["codex"],
    } } },
  };
  const session = { id: "session-live", agent: "codex", turns: [{ id: "turn-live", providerTurnId: "provider-turn-live", status: "running", revision: 1 }] };
  const timelineStore = useAiSessionTimelineStore();
  let reads = 0;
  const useToolActivityWindow = loadToolActivityWindow(async (_instanceId, readSessionId, readTurnId) => {
    reads += 1;
    return {
      sessionId: readSessionId,
      turnId: readTurnId,
      revision: "revision-live",
      boundaryItemId: "message-live",
      items: [{ id: "command-before", turnId: "provider-turn-live", type: "activity", activityKind: "commandExecution", title: "Before", status: "completed" }],
      total: 1,
      truncated: false,
      generatedAt: "2026-11-06T00:00:00.000Z",
    };
  }, timelineStore);
  timelineStore.cleanupInstance(instanceId);
  const scope = vue.effectScope();
  let presentation;
  scope.run(() => {
    presentation = useToolActivityWindow({ instance: () => instance, promptIndex: () => 0, session: () => session });
  });

  try {
    await presentation.loadToolActivityWindow("turn-live");
    timelineStore.apply({
      instanceId,
      sessionId: "session-live",
      providerSessionId: "provider-session-live",
      generatedAt: "2026-11-06T00:00:01.000Z",
      item: { id: "command-live", turnId: "provider-turn-live", type: "activity", activityKind: "commandExecution", title: "Live", status: "running" },
    });
    await vue.nextTick();
    assert.deepEqual(presentation.selectedToolActivityWindow.value.items.map((item) => item.id), ["command-before", "command-live"]);
    assert.equal(presentation.selectedToolActivityWindow.value.total, 2);
    assert.equal(reads, 1);
  } finally {
    scope.stop();
    timelineStore.cleanupInstance(instanceId);
  }
});

test("the first response delta archives the previous message and tools before the timeline item completes", async () => {
  const instanceId = "instance-response-boundary";
  const sessionId = "session-response-boundary";
  const turn = { id: "turn", providerTurnId: "provider", status: "running", revision: 1, lastMessageItemId: "msg-1", lastMessage: "previous" };
  const instance = { id: instanceId, capabilities: { features: { aiSessionTimeline: {
    turnReadAgents: ["codex"], liveItemAgents: ["codex"], toolActivityAgents: ["codex"],
  } } } };
  const session = { id: sessionId, agent: "codex", turns: [turn] };
  const messages = useStreamingMessagesStore();
  const timeline = useAiSessionTimelineStore();
  const identity = { instanceId, sessionId, turnId: turn.providerTurnId };
  const message = (id) => ({ id, turnId: turn.providerTurnId, type: "ai-message", text: id });
  const activity = (id) => ({ id, turnId: turn.providerTurnId, type: "activity", activityKind: "commandExecution", status: "completed" });
  const append = (itemId, delta) => messages.appendDelta({ identity: { ...identity, itemId }, streamId: "stream", delta });
  const initial = [message("msg-1"), activity("cmd-1")];
  let reads = 0;
  const usePresentation = loadTimelinePresentation(undefined, undefined, undefined, undefined, async () => {
    reads += 1;
    return { boundaryItemId: "msg-1", items: [initial[1]], total: 1, truncated: false, revision: "r1" };
  });
  const scope = vue.effectScope();
  try {
    append("msg-1", "previous");
    const view = scope.run(() => usePresentation({ instance, session, promptIndex: 0 }));
    await vue.nextTick();
    timeline.resolveTurn(instanceId, sessionId, turn, initial, "r1");
    await view.loadToolActivityWindow(turn.id);
    const check = (history, boundary, live) => {
      assert.deepEqual(view.selectedTurnTimeline.value.history.map((node) => node.id), history);
      const full = view.conversationTurnTimelines.value[turn.id];
      assert.deepEqual(compactTimelineForTurn(full.items, turn, full.pendingResponseId).history.map((node) => node.id), history);
      for (const window of [view.selectedToolActivityWindow.value, view.conversationToolActivityWindows.value[turn.id]]) {
        assert.equal(window.boundaryItemId, boundary);
        assert.deepEqual(window.items.map((item) => item.id), live);
        assert.equal(window.total, live.length);
        assert.equal(window.truncated, false);
      }
    };
    check([], "msg-1", ["cmd-1"]);
    append("msg-2", "n");
    const archived = ["msg-1", "activities:cmd-1"];
    check(archived, "msg-2", []);
    append("msg-2", "ext");
    assert.deepEqual(timeline.authoritativeTurnItemIds(instanceId, sessionId, turn.id), ["msg-1", "cmd-1"]);
    timeline.apply({ instanceId, sessionId, item: message("msg-2") });
    check(archived, "msg-2", []);
    timeline.apply({ instanceId, sessionId, item: activity("cmd-2") });
    check(archived, "msg-2", ["cmd-2"]);
    timeline.resolveTurn(instanceId, sessionId, turn, [...initial, message("msg-2"), activity("cmd-2")], "r2");
    check(archived, "msg-2", ["cmd-2"]);
    assert.equal(reads, 1);
  } finally {
    scope.stop();
    timeline.cleanupInstance(instanceId);
    messages.cleanupInstance(instanceId);
  }
});

test("an open tool window follows the stream without loading history, including a late HTTP response", async () => {
  const instanceId = "instance-late-window";
  const sessionId = "session-late-window";
  const turn = { id: "turn", providerTurnId: "provider", status: "running" };
  const instance = { id: instanceId, capabilities: { features: { aiSessionTimeline: {
    liveItemAgents: ["codex"], toolActivityAgents: ["codex"],
  } } } };
  const session = { id: sessionId, agent: "codex", turns: [turn] };
  const messages = useStreamingMessagesStore();
  const timeline = useAiSessionTimelineStore();
  const window = Promise.withResolvers();
  const usePresentation = loadTimelinePresentation(undefined, undefined, undefined, undefined, () => window.promise);
  const scope = vue.effectScope();
  const append = (itemId) => messages.appendDelta({
    identity: { instanceId, sessionId, turnId: turn.id, itemId }, streamId: "stream", delta: "text",
  });
  try {
    const view = scope.run(() => usePresentation({ instance, session, promptIndex: 0 }));
    const load = view.loadToolActivityWindow(turn.id);
    append("msg-1");
    window.resolve({ boundaryItemId: "msg-1", items: [], total: 0, truncated: false });
    await load;
    timeline.apply({ instanceId, sessionId, item: { id: "cmd-1", turnId: turn.providerTurnId, type: "activity" } });
    assert.deepEqual(view.selectedToolActivityWindow.value.items.map((item) => item.id), ["cmd-1"]);
    append("msg-2");
    assert.deepEqual(view.selectedToolActivityWindow.value.items, []);
    assert.equal(view.selectedToolActivityWindow.value.boundaryItemId, "msg-2");
    assert.equal(timeline.turnState(instanceId, sessionId, turn).status, "idle");
  } finally {
    scope.stop();
    timeline.cleanupInstance(instanceId);
    messages.cleanupInstance(instanceId);
  }
});

test("bounded tool activity isolates in-flight reads across recovery epochs", async () => {
  const instanceId = "instance-tool-window-recovery";
  const instance = {
    id: instanceId,
    capabilities: { features: { aiSessionTimeline: {
      sessionReadAgents: ["codex"],
      turnReadAgents: ["codex"],
      liveItemAgents: ["codex"],
      toolActivityAgents: ["codex"],
    } } },
  };
  const session = { id: "session-recovery", agent: "codex", turns: [{ id: "turn-recovery", providerTurnId: "provider-turn-recovery", status: "running", revision: 1 }] };
  const timelineStore = useAiSessionTimelineStore();
  let reads = 0;
  let resolveFirstRead;
  const firstRead = new Promise((resolve) => { resolveFirstRead = resolve; });
  const useToolActivityWindow = loadToolActivityWindow(async (_instanceId, readSessionId, readTurnId) => {
    reads += 1;
    if (reads === 1) return firstRead;
    return {
      sessionId: readSessionId,
      turnId: readTurnId,
      revision: "revision-after-recovery",
      boundaryItemId: "message-after-recovery",
      items: [{ id: "command-after-recovery", turnId: readTurnId, type: "activity", activityKind: "commandExecution", title: "After recovery", status: "completed" }],
      total: 1,
      truncated: false,
      generatedAt: "2026-11-06T00:00:02.000Z",
    };
  }, timelineStore);
  timelineStore.cleanupInstance(instanceId);
  const scope = vue.effectScope();
  let presentation;
  scope.run(() => {
    presentation = useToolActivityWindow({ instance: () => instance, promptIndex: () => 0, session: () => session });
  });

  try {
    const staleLoad = presentation.loadToolActivityWindow("turn-recovery");
    assert.equal(reads, 1);
    assert.equal(presentation.selectedToolActivityWindow.value.status, "loading");

    timelineStore.recoverConnection();
    const freshLoad = presentation.loadToolActivityWindow("turn-recovery");
    await freshLoad;
    assert.equal(reads, 2);
    assert.deepEqual(presentation.selectedToolActivityWindow.value.items.map((item) => item.id), ["command-after-recovery"]);

    resolveFirstRead({
      sessionId: "session-recovery",
      turnId: "turn-recovery",
      revision: "revision-before-recovery",
      boundaryItemId: "message-before-recovery",
      items: [{ id: "command-before-recovery", turnId: "turn-recovery", type: "activity", activityKind: "commandExecution", title: "Before recovery", status: "completed" }],
      total: 1,
      truncated: false,
      generatedAt: "2026-11-06T00:00:01.000Z",
    });
    await staleLoad;
    assert.deepEqual(presentation.selectedToolActivityWindow.value.items.map((item) => item.id), ["command-after-recovery"]);
  } finally {
    scope.stop();
    timelineStore.cleanupInstance(instanceId);
  }
});

test("live Timeline store replaces item lifecycle updates in place", () => {
  const store = useAiSessionTimelineStore();
  store.recoverConnection();
  const base = {
    instanceId: "instance-live",
    sessionId: "session-live",
    providerSessionId: "thread-live",
    generatedAt: "2026-08-15T00:00:00.000Z",
  };
  store.apply({ ...base, item: { id: "cmd-live", turnId: "turn-live", type: "activity", activityKind: "commandExecution", title: "Command", status: "running" } });
  store.apply({ ...base, generatedAt: "2026-08-15T00:00:01.000Z", item: { id: "cmd-live", turnId: "turn-live", type: "activity", activityKind: "commandExecution", title: "Command", status: "completed", output: "passed" } });
  assert.deepEqual(store.items("instance-live", "session-live"), [{
    id: "cmd-live",
    turnId: "turn-live",
    type: "activity",
    activityKind: "commandExecution",
    title: "Command",
    status: "completed",
    output: "passed",
  }]);
});

test("live Timeline store appends activity output deltas before and after item creation", () => {
  const store = useAiSessionTimelineStore();
  store.recoverConnection();
  const base = {
    instanceId: "instance-reasoning",
    sessionId: "session-reasoning",
    turnId: "turn-reasoning",
    itemId: "reasoning-live",
    field: "output",
    generatedAt: "2026-09-08T00:00:00.000Z",
  };
  assert.equal(store.applyDelta({ ...base, delta: "Think " }), true);
  store.apply({
    instanceId: base.instanceId,
    sessionId: base.sessionId,
    providerSessionId: "thread-reasoning",
    generatedAt: base.generatedAt,
    item: { id: base.itemId, turnId: base.turnId, type: "activity", activityKind: "reasoning", title: "Reasoning", status: "running" },
  });
  assert.equal(store.applyDelta({ ...base, generatedAt: "2026-09-08T00:00:01.000Z", delta: "carefully" }), true);
  assert.equal(store.items(base.instanceId, base.sessionId)[0].output, "Think carefully");
});

test("activity output deltas extend an authoritative item loaded after subscription", () => {
  const store = useAiSessionTimelineStore();
  store.recoverConnection();
  const turn = { id: "turn-loaded", providerTurnId: "provider-turn-loaded", status: "running" };
  store.resolveTurn("instance-loaded", "session-loaded", turn, [{
    id: "reasoning-loaded",
    turnId: "provider-turn-loaded",
    type: "activity",
    activityKind: "reasoning",
    title: "Reasoning",
    status: "running",
    output: "Loaded ",
  }]);
  assert.equal(store.applyDelta({
    instanceId: "instance-loaded",
    sessionId: "session-loaded",
    turnId: "provider-turn-loaded",
    itemId: "reasoning-loaded",
    field: "output",
    delta: "live",
    generatedAt: "2026-09-08T00:00:01.000Z",
  }), true);
  assert.equal(store.turnState("instance-loaded", "session-loaded", turn).items[0].output, "Loaded live");
});

test("turn Timeline cache merges authoritative snapshots with live item upserts", () => {
  const store = useAiSessionTimelineStore();
  const turn = { id: "turn-public", providerTurnId: "turn-provider" };
  store.beginTurnLoad("instance-cache", "session-cache", turn);
  assert.equal(store.turnState("instance-cache", "session-cache", turn).status, "loading");
  store.resolveTurn("instance-cache", "session-cache", turn, [{
    id: "cmd-cache",
    turnId: "turn-provider",
    type: "activity",
    activityKind: "commandExecution",
    title: "Command",
    status: "running",
  }]);
  store.apply({
    instanceId: "instance-cache",
    sessionId: "session-cache",
    providerSessionId: "thread-cache",
    generatedAt: "2026-08-15T00:00:01.000Z",
    item: {
      id: "cmd-cache",
      turnId: "turn-provider",
      type: "activity",
      activityKind: "commandExecution",
      title: "Command",
      status: "completed",
      output: "ok",
    },
  });
  assert.deepEqual(store.turnState("instance-cache", "session-cache", turn), {
    status: "ready",
    items: [{
      id: "cmd-cache",
      turnId: "turn-provider",
      type: "activity",
      activityKind: "commandExecution",
      title: "Command",
      status: "completed",
      output: "ok",
    }],
  });
});

test("turn Timeline delta derives a tail append without the full order payload", () => {
  const store = useAiSessionTimelineStore();
  const instanceId = "instance-turn-delta-order";
  const sessionId = "session-turn-delta-order";
  const turn = { id: "turn-delta-order", providerTurnId: "provider-turn-delta-order" };
  store.cleanupInstance(instanceId);
  store.resolveTurn(instanceId, sessionId, turn, [
    { id: "message-1", turnId: "provider-turn-delta-order", type: "ai-message", text: "One" },
    { id: "message-2", turnId: "provider-turn-delta-order", type: "ai-message", text: "Two" },
  ], "timeline-turn-r1");

  store.applyTurnSyncDelta(instanceId, sessionId, turn, {
    kind: "delta",
    revision: "timeline-turn-r2",
    upserted: [{
      revision: "revision-message-3",
      item: { id: "message-3", turnId: "provider-turn-delta-order", type: "ai-message", text: "Three" },
    }],
    removed: ["message-1"],
  });

  assert.deepEqual(
    store.turnState(instanceId, sessionId, turn).items.map((item) => item.id),
    ["message-2", "message-3"],
  );
  store.cleanupInstance(instanceId);
});

test("turn Timeline deltas cannot promote live-only items into the authoritative order", () => {
  const store = useAiSessionTimelineStore();
  const instanceId = "instance-ordered-history";
  const sessionId = "session-ordered-history";
  const turn = { id: "turn-ordered-history", status: "running" };
  const item = (id) => ({ id, turnId: turn.id, type: "ai-message", text: id });
  try {
    store.apply({ instanceId, sessionId, item: item("live-only") });
    store.resolveTurnSyncSnapshot(instanceId, sessionId, turn, [{ item: item("old"), revision: "old-r1" }], "timeline-r1");
    store.applyTurnSyncDelta(instanceId, sessionId, turn, {
      kind: "delta", revision: "timeline-r2", removed: [], upserted: [{ item: item("new"), revision: "new-r2" }],
    });

    assert.deepEqual(store.authoritativeTurnItemIds(instanceId, sessionId, turn.id), ["old", "new"]);
    assert.equal(store.turnState(instanceId, sessionId, turn).items.some((entry) => entry.id === "live-only"), true);
  } finally {
    store.cleanupInstance(instanceId);
  }
});

test("not-modified Timeline reads preserve cached items and keep the revision", () => {
  const store = useAiSessionTimelineStore();
  const instanceId = "instance-not-modified";
  const sessionId = "session-not-modified";
  const turn = { id: "turn-not-modified", revision: 1 };
  store.cleanupInstance(instanceId);
  store.resolveTurn(instanceId, sessionId, turn, [{
    id: "command-not-modified",
    turnId: turn.id,
    type: "activity",
    activityKind: "commandExecution",
    title: "Command",
    status: "completed",
  }], "timeline-r1");
  store.recoverConnection();
  assert.equal(store.turnState(instanceId, sessionId, turn).status, "stale");

  store.resolveTurnNotModified(instanceId, sessionId, turn, "timeline-r1");
  const state = store.turnState(instanceId, sessionId, turn);
  assert.equal(state.status, "ready");
  assert.equal(state.revision, "timeline-r1");
  assert.deepEqual(state.items.map((item) => item.id), ["command-not-modified"]);

  store.resolveTurn(instanceId, sessionId, turn, [{
    id: "command-after-resume",
    turnId: turn.id,
    type: "activity",
    activityKind: "commandExecution",
    title: "After resume",
    status: "completed",
  }], "timeline-r2");
  assert.equal(store.turnState(instanceId, sessionId, turn).revision, "timeline-r2");
  store.cleanupInstance(instanceId);
});

for (const receivesNewDelta of [false, true]) {
  test(`returning to a session ${receivesNewDelta ? "keeps a newer stream during recovery" : "restores a missed message from the Turn body"}`, async () => {
    const timelineStore = useAiSessionTimelineStore();
    const messages = useStreamingMessagesStore();
    const instanceId = `instance-message-recovery-${receivesNewDelta}`;
    const instance = {
      id: instanceId,
      capabilities: { features: { aiSessionTimeline: { turnReadAgents: ["codex"] } } },
    };
    const sessionId = "session-return";
    const turn = { id: "local-turn", providerTurnId: "provider-turn", status: "running", revision: 1 };
    const oldItem = { id: "msg-old", turnId: turn.providerTurnId, type: "ai-message", text: "previous message" };
    const restoredItem = { id: "msg-restored", turnId: turn.providerTurnId, type: "ai-message", text: "message missed while away" };
    const liveItem = { id: "msg-live", turnId: turn.providerTurnId, type: "ai-message", text: "new message still streaming" };
    const identity = { instanceId, sessionId, turnId: turn.providerTurnId };
    const append = (item) => messages.appendDelta({ identity: { ...identity, itemId: item.id }, streamId: "stream", delta: item.text });
    const currentSession = vue.ref({ id: sessionId, agent: "codex", turns: [turn] });
    const reads = [];
    const recovery = Promise.withResolvers();
    const usePresentation = loadTimelinePresentation(undefined, undefined, undefined, async (readInstanceId, readSessionId, turnId, knownItems) => {
      reads.push({ readInstanceId, readSessionId, turnId, knownItems });
      return recovery.promise;
    });
    const scope = vue.effectScope();
    try {
      append(oldItem);
      scope.run(() => usePresentation({ instance, session: currentSession, promptIndex: 0 }));
      await vue.nextTick();
      assert.deepEqual(reads, []);

      currentSession.value = { id: "session-away", agent: "codex", turns: [] };
      await vue.nextTick();
      const body = { ...turn, revision: 2, lastMessageItemId: restoredItem.id, lastMessage: restoredItem.text };
      assert.equal(messages.applyAuthoritativeTurnBody(instanceId, sessionId, body), false);
      currentSession.value = { id: sessionId, agent: "codex", turns: [body] };
      await vue.nextTick();
      assert.deepEqual(reads, [{ readInstanceId: instanceId, readSessionId: sessionId, turnId: turn.id, knownItems: [] }]);
      if (receivesNewDelta) append(liveItem);
      recovery.resolve({ kind: "snapshot", revision: "timeline-revision", items: [
        { item: oldItem, revision: "old" }, { item: restoredItem, revision: "restored" },
      ] });
      await new Promise((resolve) => setImmediate(resolve));

      const active = messages.activeMessage(instanceId, sessionId).value.value;
      const expected = receivesNewDelta ? liveItem : restoredItem;
      assert.equal(active.itemId, expected.id);
      assert.equal(active.receivedText, expected.text);
      assert.equal(reads.length, 1);
    } finally {
      scope.stop();
      timelineStore.cleanupInstance(instanceId);
      messages.cleanupInstance(instanceId);
    }
  });
}

test("returning to a session refreshes its cached Timeline through the HTTP revision read", async () => {
  const timelineStore = useAiSessionTimelineStore();
  const instanceId = "instance-session-switch";
  const instance = {
    id: instanceId,
    capabilities: { features: { aiSessionTimeline: {
      sessionReadAgents: ["codex"],
      turnReadAgents: [],
      liveItemAgents: [],
    } } },
  };
  const turns = [{ id: "turn-a", providerTurnId: "provider-turn-a", revision: 1 }];
  const sessionA = { id: "session-a", agent: "codex", turns };
  const sessionB = { id: "session-b", agent: "codex", turns: [{ id: "turn-b", providerTurnId: "provider-turn-b", revision: 1 }] };
  const currentSession = vue.ref(sessionA);
  const reads = [];
  const useAiSessionTimelinePresentation = loadTimelinePresentation(async (_instanceId, sessionId, revision) => {
    reads.push({ sessionId, revision });
    if (sessionId === "session-b") {
      return {
        kind: "updated",
        revision: "revision-b1",
        timeline: {
          sessionId,
          providerSessionId: "provider-session-b",
          items: [{ id: "message-b", turnId: "provider-turn-b", type: "ai-message", text: "Session B" }],
          generatedAt: "2026-10-24T00:00:00.000Z",
        },
      };
    }
    const changed = revision === "revision-a1";
    return {
      kind: "updated",
      revision: changed ? "revision-a2" : "revision-a1",
      timeline: {
        sessionId,
        providerSessionId: "provider-session-a",
        items: [
          { id: "message-a1", turnId: "provider-turn-a", type: "ai-message", text: "Before switching" },
          ...(changed ? [{ id: "message-a2", turnId: "provider-turn-a", type: "ai-message", text: "During session B" }] : []),
        ],
        generatedAt: "2026-10-24T00:00:00.000Z",
      },
    };
  }, async () => { throw new Error("Turn Timeline reads are not expected"); });

  timelineStore.cleanupInstance(instanceId);
  const scope = vue.effectScope();
  let presentation;
  scope.run(() => {
    presentation = useAiSessionTimelinePresentation({
      instance: () => instance,
      promptIndex: () => 0,
      session: currentSession,
    });
  });

  try {
    await presentation.loadFullTimeline(sessionA);
    assert.deepEqual(reads, [{ sessionId: "session-a", revision: undefined }]);

    currentSession.value = sessionB;
    await vue.nextTick();
    await presentation.loadFullTimeline(sessionB);

    currentSession.value = sessionA;
    await vue.nextTick();
    await vue.nextTick();
    await new Promise((resolve) => setImmediate(resolve));

    assert.deepEqual(reads.at(-1), { sessionId: "session-a", revision: "revision-a1" });
    assert.deepEqual(
      timelineStore.turnState(instanceId, "session-a", turns[0]).items.map((item) => item.id),
      ["message-a1", "message-a2"],
    );
  } finally {
    scope.stop();
    timelineStore.cleanupInstance(instanceId);
  }
});

test("returning to a session applies only changed Timeline items and leaves untouched Turns intact", async () => {
  const timelineStore = useAiSessionTimelineStore();
  const instanceId = "instance-session-delta";
  const instance = {
    id: instanceId,
    capabilities: { features: { aiSessionTimeline: {
      sessionReadAgents: ["codex"],
      turnReadAgents: [],
      liveItemAgents: [],
    } } },
  };
  const turns = [
    { id: "turn-a1", providerTurnId: "provider-turn-a1", revision: 1 },
    { id: "turn-a2", providerTurnId: "provider-turn-a2", revision: 1 },
  ];
  const sessionA = { id: "session-a-delta", agent: "codex", turns };
  const sessionB = { id: "session-b-delta", agent: "codex", turns: [{ id: "turn-b", providerTurnId: "provider-turn-b", revision: 1 }] };
  const currentSession = vue.ref(sessionA);
  const syncCalls = [];
  const useAiSessionTimelinePresentation = loadTimelinePresentation(
    async () => { throw new Error("The full Timeline read must not be used when sync is available"); },
    async () => { throw new Error("Turn Timeline reads are not expected"); },
    async (_instanceId, sessionId, knownItems) => {
      syncCalls.push({ sessionId, knownItems: knownItems.map((entry) => ({ ...entry })) });
      if (sessionId === sessionB.id) {
        return {
          kind: "snapshot",
          revision: "revision-b1",
          items: [{
            revision: "revision-b-message",
            item: { id: "message-b", turnId: "provider-turn-b", type: "ai-message", text: "Session B" },
          }],
        };
      }
      if (!knownItems.length) {
        return {
          kind: "snapshot",
          revision: "revision-a1",
          items: [
            {
              revision: "revision-a1-message",
              item: { id: "message-a1", turnId: "provider-turn-a1", type: "ai-message", text: "Before switching" },
            },
            {
              revision: "revision-a2-message",
              item: { id: "message-a2", turnId: "provider-turn-a2", type: "ai-message", text: "Earlier answer" },
            },
          ],
        };
      }
      return {
        kind: "delta",
        revision: "revision-a2",
        upserted: [{
          revision: "revision-a3-message",
          item: { id: "message-a3", turnId: "provider-turn-a2", type: "ai-message", text: "During session B" },
        }],
        removed: [],
      };
    },
    async () => { throw new Error("Turn Timeline sync is not expected"); },
  );

  timelineStore.cleanupInstance(instanceId);
  const scope = vue.effectScope();
  let presentation;
  scope.run(() => {
    presentation = useAiSessionTimelinePresentation({
      instance: () => instance,
      promptIndex: () => 0,
      session: currentSession,
    });
  });

  try {
    await presentation.loadFullTimeline(sessionA);
    const untouchedBefore = timelineStore.turnState(instanceId, sessionA.id, turns[0]).items[0];
    assert.deepEqual(
      timelineStore.turnState(instanceId, sessionA.id, turns[1]).items.map((item) => item.id),
      ["message-a2"],
    );

    currentSession.value = sessionB;
    await vue.nextTick();
    await presentation.loadFullTimeline(sessionB);

    currentSession.value = sessionA;
    await vue.nextTick();
    await vue.nextTick();
    await new Promise((resolve) => setImmediate(resolve));

    const sessionACalls = syncCalls.filter((call) => call.sessionId === sessionA.id);
    assert.deepEqual(sessionACalls.at(-1).knownItems, [
      { id: "message-a1", revision: "revision-a1-message" },
      { id: "message-a2", revision: "revision-a2-message" },
    ]);
    assert.deepEqual(
      timelineStore.turnState(instanceId, sessionA.id, turns[1]).items.map((item) => item.id),
      ["message-a2", "message-a3"],
    );
    assert.equal(timelineStore.turnState(instanceId, sessionA.id, turns[0]).items[0], untouchedBefore);
  } finally {
    scope.stop();
    timelineStore.cleanupInstance(instanceId);
  }
});

test("session Timeline delta reconciles unchanged Turn revisions without replacing cached items", () => {
  const store = useAiSessionTimelineStore();
  const instanceId = "instance-session-delta-metadata";
  const sessionId = "session-session-delta-metadata";
  const initialTurns = [
    { id: "turn-delta-a", providerTurnId: "provider-turn-delta-a", revision: 1 },
    { id: "turn-delta-b", providerTurnId: "provider-turn-delta-b", revision: 1 },
  ];
  const itemA = { id: "item-delta-a", turnId: "provider-turn-delta-a", type: "ai-message", text: "A" };
  const itemB = { id: "item-delta-b", turnId: "provider-turn-delta-b", type: "ai-message", text: "B" };

  store.cleanupInstance(instanceId);
  store.resolveSessionSyncSnapshot(instanceId, sessionId, initialTurns, [
    { revision: "revision-item-a", item: itemA },
    { revision: "revision-item-b", item: itemB },
  ], "timeline-delta-r1");
  const untouchedItem = store.turnState(instanceId, sessionId, initialTurns[1]).items[0];

  const reconciledTurns = [
    { ...initialTurns[0], revision: 2 },
    { ...initialTurns[1], revision: 2 },
  ];
  store.applySessionSyncDelta(instanceId, sessionId, reconciledTurns, {
    kind: "delta",
    revision: "timeline-delta-r2",
    upserted: [{
      revision: "revision-item-a2",
      item: { id: "item-delta-a2", turnId: "provider-turn-delta-a", type: "ai-message", text: "A2" },
    }],
    removed: [],
    order: ["item-delta-a", "item-delta-a2", "item-delta-b"],
  });

  const changed = store.turnState(instanceId, sessionId, reconciledTurns[0]);
  assert.deepEqual(changed.items.map((item) => item.id), ["item-delta-a", "item-delta-a2"]);
  assert.equal(changed.revision, "timeline-delta-r2");
  const untouched = store.turnState(instanceId, sessionId, reconciledTurns[1]);
  assert.equal(untouched.status, "ready");
  assert.equal(untouched.revision, "timeline-delta-r2");
  assert.equal(untouched.items[0], untouchedItem);
  store.cleanupInstance(instanceId);
});

test("Turn Timeline cache becomes stale when the authoritative Turn revision advances", () => {
  const store = useAiSessionTimelineStore();
  const instanceId = "instance-revision";
  const sessionId = "session-revision";
  const loadedTurn = { id: "turn-revision", providerTurnId: "provider-turn-revision", revision: 1 };
  store.cleanupInstance(instanceId);
  store.resolveTurn(instanceId, sessionId, loadedTurn, [{
    id: "command-revision",
    turnId: "provider-turn-revision",
    type: "activity",
    activityKind: "commandExecution",
    title: "Command",
    status: "running",
  }]);

  assert.equal(store.turnState(instanceId, sessionId, loadedTurn).status, "ready");
  const advancedTurn = { ...loadedTurn, revision: 2, status: "completed" };
  assert.deepEqual(store.turnState(instanceId, sessionId, advancedTurn), {
    status: "stale",
    items: [{
      id: "command-revision",
      turnId: "provider-turn-revision",
      type: "activity",
      activityKind: "commandExecution",
      title: "Command",
      status: "running",
    }],
  });
  store.cleanupInstance(instanceId);
});

test("active Turn revision advances stay on the live timeline without forcing a history reload", () => {
  const store = useAiSessionTimelineStore();
  const instanceId = "instance-active-revision";
  const sessionId = "session-active-revision";
  const loadedTurn = { id: "turn-active-revision", providerTurnId: "provider-turn-active-revision", revision: 1, status: "running" };
  store.cleanupInstance(instanceId);
  store.resolveTurn(instanceId, sessionId, loadedTurn, []);

  const advancedTurn = { ...loadedTurn, revision: 2 };
  assert.equal(store.turnState(instanceId, sessionId, advancedTurn).status, "ready");
  store.cleanupInstance(instanceId);
});

test("an older Timeline response remains stale for a newer Turn revision", () => {
  const store = useAiSessionTimelineStore();
  const instanceId = "instance-response-race";
  const sessionId = "session-response-race";
  const requestedTurn = { id: "turn-response-race", revision: 4 };
  const currentTurn = { ...requestedTurn, revision: 5 };
  store.cleanupInstance(instanceId);
  store.beginTurnLoad(instanceId, sessionId, requestedTurn);
  store.resolveTurn(instanceId, sessionId, requestedTurn, []);

  assert.equal(store.turnState(instanceId, sessionId, currentTurn).status, "stale");
  store.cleanupInstance(instanceId);
});

test("an older Timeline response cannot overwrite a newer resolved revision", () => {
  const store = useAiSessionTimelineStore();
  const instanceId = "instance-response-order";
  const sessionId = "session-response-order";
  const olderTurn = { id: "turn-response-order", revision: 4 };
  const newerTurn = { ...olderTurn, revision: 5 };
  store.cleanupInstance(instanceId);
  store.beginTurnLoad(instanceId, sessionId, olderTurn);
  store.beginTurnLoad(instanceId, sessionId, newerTurn);
  store.resolveTurn(instanceId, sessionId, newerTurn, [{
    id: "newer-item",
    turnId: newerTurn.id,
    type: "activity",
    activityKind: "commandExecution",
    title: "Newer",
    status: "completed",
  }]);
  store.apply({
    instanceId,
    sessionId,
    providerSessionId: "thread-response-order",
    generatedAt: "2026-08-16T00:00:06.000Z",
    item: {
      id: "live-after-newer",
      turnId: newerTurn.id,
      type: "activity",
      activityKind: "commandExecution",
      title: "Live after newer",
      status: "completed",
    },
  });
  store.resolveTurn(instanceId, sessionId, olderTurn, [{
    id: "older-item",
    turnId: olderTurn.id,
    type: "activity",
    activityKind: "commandExecution",
    title: "Older",
    status: "running",
  }]);

  const state = store.turnState(instanceId, sessionId, newerTurn);
  assert.equal(state.status, "ready");
  assert.deepEqual(state.items.map((item) => item.id), ["newer-item", "live-after-newer"]);
  store.cleanupInstance(instanceId);
});

test("realtime Turn state excludes unavailable history snapshots and read errors", () => {
  const store = useAiSessionTimelineStore();
  const instanceId = "instance-realtime-only";
  const sessionId = "session-realtime-only";
  const turn = { id: "turn-public", providerTurnId: "turn-provider" };
  store.cleanupInstance(instanceId);
  store.resolveTurn(instanceId, sessionId, turn, [{
    id: "old-command",
    turnId: "turn-provider",
    type: "activity",
    activityKind: "commandExecution",
    title: "Old command",
    status: "completed",
  }]);
  store.rejectTurn(instanceId, sessionId, turn, "Timeline unsupported");
  store.apply({
    instanceId,
    sessionId,
    providerSessionId: "thread-realtime-only",
    generatedAt: "2026-08-16T00:00:00.000Z",
    item: {
      id: "live-command",
      turnId: "turn-provider",
      type: "activity",
      activityKind: "commandExecution",
      title: "Live command",
      status: "running",
    },
  });

  assert.deepEqual(store.realtimeTurnState(instanceId, sessionId, turn), {
    status: "ready",
    items: [{
      id: "live-command",
      turnId: "turn-provider",
      type: "activity",
      activityKind: "commandExecution",
      title: "Live command",
      status: "running",
    }],
  });
  assert.equal(store.turnState(instanceId, sessionId, turn).status, "error");
  assert.deepEqual(
    store.turnState(instanceId, sessionId, turn).items.map((item) => item.id),
    ["old-command", "live-command"],
  );
  store.cleanupInstance(instanceId);
});

test("live Timeline buckets are bounded and snapshots compact live events into the Turn cache", () => {
  const store = useAiSessionTimelineStore();
  store.recoverConnection();
  const base = {
    instanceId: "instance-bounded",
    sessionId: "session-bounded",
    providerSessionId: "thread-bounded",
    generatedAt: "2026-08-15T00:00:00.000Z",
  };
  for (let index = 0; index <= 500; index += 1) {
    store.apply({
      ...base,
      item: {
        id: `cmd-${index}`,
        turnId: `turn-${index}`,
        type: "activity",
        activityKind: "commandExecution",
        title: "Command",
        status: "completed",
      },
    });
  }
  assert.equal(store.items(base.instanceId, base.sessionId).length, 500);
  assert.equal(store.items(base.instanceId, base.sessionId).some((item) => item.id === "cmd-0"), false);
  const latestTurn = { id: "turn-public-500", providerTurnId: "turn-500" };
  store.resolveTurn(base.instanceId, base.sessionId, latestTurn, [{
    id: "cmd-500",
    turnId: "turn-500",
    type: "activity",
    activityKind: "commandExecution",
    title: "Command",
    status: "running",
  }]);
  assert.equal(store.items(base.instanceId, base.sessionId).some((item) => item.id === "cmd-500"), false);
  assert.equal(store.turnState(base.instanceId, base.sessionId, latestTurn).items[0]?.id, "cmd-500");
  assert.equal(store.turnState(base.instanceId, base.sessionId, latestTurn).items[0]?.status, "completed");
});

test("a single live Turn retains only its newest bounded item window", () => {
  const store = useAiSessionTimelineStore();
  const instanceId = "instance-single-turn-bound";
  const sessionId = "session-single-turn-bound";
  store.cleanupInstance(instanceId);
  for (let index = 0; index <= 500; index += 1) {
    store.apply({
      instanceId,
      sessionId,
      providerSessionId: "thread-single-turn-bound",
      generatedAt: "2026-08-16T00:00:00.000Z",
      item: {
        id: `cmd-${index}`,
        turnId: "turn-single",
        type: "activity",
        activityKind: "commandExecution",
        title: "Command",
        status: "completed",
      },
    });
  }
  const items = store.items(instanceId, sessionId);
  assert.equal(items.length, 500);
  assert.equal(items.some((item) => item.id === "cmd-0"), false);
  assert.equal(items.some((item) => item.id === "cmd-500"), true);
  store.apply({
    instanceId,
    sessionId,
    providerSessionId: "thread-single-turn-bound",
    generatedAt: "2026-08-16T00:00:01.000Z",
    item: {
      id: "cmd-0",
      turnId: "turn-single",
      type: "activity",
      activityKind: "commandExecution",
      title: "Command",
      status: "completed",
      output: "late lifecycle update",
    },
  });
  assert.equal(store.items(instanceId, sessionId).some((item) => item.id === "cmd-0"), false);
  store.cleanupInstance(instanceId);
});

test("snapshot cache eviction does not delete a newer live Turn bucket", () => {
  const store = useAiSessionTimelineStore();
  const instanceId = "instance-independent-lru";
  const sessionId = "session-independent-lru";
  const activeTurn = { id: "turn-active", providerTurnId: "provider-turn-active" };
  store.cleanupInstance(instanceId);
  store.resolveTurn(instanceId, sessionId, activeTurn, []);
  store.apply({
    instanceId,
    sessionId,
    providerSessionId: "thread-independent-lru",
    generatedAt: "2026-08-16T00:00:00.000Z",
    item: {
      id: "cmd-active",
      turnId: "provider-turn-active",
      type: "activity",
      activityKind: "commandExecution",
      title: "Command",
      status: "running",
    },
  });
  for (let index = 0; index < 500; index += 1) {
    store.beginTurnLoad(instanceId, sessionId, { id: `other-${index}` });
  }
  assert.equal(
    store.turnState(instanceId, sessionId, activeTurn).items.some((item) => item.id === "cmd-active"),
    true,
  );
  store.cleanupInstance(instanceId);
});

test("Turn elapsed time ends only at an authoritative terminal timestamp", () => {
  assert.equal(turnElapsedEnd({ status: "running", updatedAt: "2026-08-17T00:00:05.000Z" }), undefined);
  assert.equal(turnElapsedEnd({ status: "waiting", updatedAt: "2026-08-17T00:00:05.000Z" }), undefined);
  assert.equal(turnElapsedEnd({ status: "completed", completedAt: "2026-08-17T00:00:09.000Z", updatedAt: "2026-08-17T00:00:08.000Z" }), "2026-08-17T00:00:09.000Z");
  assert.equal(turnElapsedEnd({ status: "failed" }), undefined);
});

test("Turn elapsed time is unavailable when an inactive Turn has no terminal timestamp", () => {
  const startedAt = "2026-08-17T00:00:00.000Z";
  assert.equal(turnElapsedSeconds(startedAt, undefined, false, Date.parse("2026-08-21T00:00:00.000Z")), undefined);
  assert.equal(turnElapsedSeconds(startedAt, undefined, true, Date.parse("2026-08-17T00:00:09.900Z")), 9);
  assert.equal(turnElapsedSeconds(startedAt, "2026-08-17T00:00:07.500Z", false, Date.parse("2026-08-21T00:00:00.000Z")), 7);
});

test("Timeline capabilities are provider-scoped, independent, and queried through the protocol model", () => {
  const current = { features: { aiSessionTimeline: {
    sessionReadAgents: ["claude"],
    turnReadAgents: ["turn-only"],
    liveItemAgents: ["live-only"],
  } } };
  assert.equal(supportsAiSessionTimelineCapability(current, "claude", "session-read"), true);
  assert.equal(supportsAiSessionTimelineCapability(current, "turn-only", "turn-read"), true);
  assert.equal(supportsAiSessionTimelineCapability(current, "live-only", "live-items"), true);
  assert.equal(supportsAiSessionTimelineCapability(current, "codex", "session-read"), false);
  assert.equal(supportsAiSessionTimelineCapability({ features: {} }, "codex", "session-read"), false);
  assert.equal(supportsAiSessionTimelineCapability({ features: { aiSessionTimeline: true } }, "codex", "session-read"), false);
});

test("AI session turns render immediately while Timeline loads per turn", () => {
  const panel = fs.readFileSync(panelUrl, "utf8");
  const result = fs.readFileSync(new URL("../src/components/ai-session/AiSessionResult.vue", import.meta.url), "utf8");
  const presentation = fs.readFileSync(new URL("../src/apps/control-plane/useAiSessionTimelinePresentation.ts", import.meta.url), "utf8");
  const conversation = fs.readFileSync(new URL("../src/components/ai-session/AiSessionConversationContent.vue", import.meta.url), "utf8");
  const board = fs.readFileSync(new URL("../src/apps/control-plane/ai-board/AiSessionCard.vue", import.meta.url), "utf8");
  assert.match(panel, /:turn-timelines="conversationTurnTimelines"/);
  assert.match(panel, /@load-turn-timeline="loadTurnTimeline"/);
  assert.match(conversation, /<AiSessionTimelineView/);
  assert.match(presentation, /getAiSessionTurnTimeline\(instanceId, current\.id, turn\.id, cachedRevision\)/);
  assert.doesNotMatch(presentation, /shouldDeferTurnTimelineLoad/);
  assert.match(presentation, /if \(!supportsTurnRead\.value\)[\s\S]*state\.status === "ready" \|\| state\.status === "loading"[\s\S]*loadFullTimeline\(current, true\)/);
  assert.match(panel, /selectedTimelineTurn\.value\.id}:\$\{selectedTimelineTurn\.value\.status}/);
  assert.match(panel, /class="session-ai-detail-actions-view-mode"[\s\S]*:model-value="effectiveTimelineViewMode"/);
  assert.match(presentation, /supportsAiSessionTimelineCapability/);
  assert.doesNotMatch(panel, /supportsAiSessionTimeline && selectedSession\.agent === 'codex'/);
  const panelStyles = fs.readFileSync(new URL("../src/apps/control-plane/instance-detail/AiSessionPanel.css", import.meta.url), "utf8");
  assert.doesNotMatch(panelStyles, /\.session-ai-detail-head-actions \.session-ai-timeline-mode/);
  assert.match(panelStyles, /\.session-ai-detail-actions-view-mode/);
  assert.doesNotMatch(panel, /request-activity-timeline/);
  assert.doesNotMatch(result, /requestActivityTimeline/);
  assert.match(panel, /:selected-turn-state="selectedTurnTimelineState"/);
  assert.match(presentation, /timelineStore\.turnState\(currentInstance\.id, current\.id, turn\)/);
  assert.match(presentation, /supportsTimelineReads\.value[\s\S]*timelineStore\.realtimeTurnState/);
  assert.doesNotMatch(board, /AiSessionTimelineView|getAiSessionTimeline/);
});

test("board floating detail consumes the same Timeline presentation as instance detail", () => {
  const panel = fs.readFileSync(panelUrl, "utf8");
  const board = fs.readFileSync(new URL("../src/apps/control-plane/ai-board/AiSessionBoardView.vue", import.meta.url), "utf8");
  const dock = fs.readFileSync(new URL("../src/apps/control-plane/ai-board/AiSessionFloatingDock.vue", import.meta.url), "utf8");
  const conversation = fs.readFileSync(new URL("../src/components/ai-session/AiSessionConversationContent.vue", import.meta.url), "utf8");
  for (const source of [panel, board]) {
    assert.match(source, /useAiSessionConversationProjection/);
    assert.match(source, /useAiSessionTimelinePresentation/);
    assert.match(source, /useAiSessionTimelineDemand/);
    assert.match(source, /conversationTurnTimelines/);
    assert.match(source, /selectedTurnTimelineState/);
  }
  for (const source of [panel, dock]) assert.match(source, /<AiSessionConversationContent/);
  assert.match(dock, /:mode="timelineMode"/);
  assert.match(conversation, /v-if="mode === 'full'"[\s\S]*<AiSessionTimelineView[\s\S]*<AiSessionResult/);
  assert.match(board, /@continue-from-turn="forkCardSession\(selectedCard, 'current', \$event\)"/);
  assert.doesNotMatch(dock, /<AiSessionResult/);
});

test("Timeline history reads are disclosure-driven, including v0.0.28 session-read fallback", () => {
  const presentation = fs.readFileSync(new URL("../src/apps/control-plane/useAiSessionTimelinePresentation.ts", import.meta.url), "utf8");
  const panel = fs.readFileSync(panelUrl, "utf8");
  const board = fs.readFileSync(new URL("../src/apps/control-plane/ai-board/AiSessionBoardView.vue", import.meta.url), "utf8");
  const history = fs.readFileSync(new URL("../src/components/ai-session/AiSessionTurnHistory.vue", import.meta.url), "utf8");
  const result = fs.readFileSync(new URL("../src/components/ai-session/AiSessionResult.vue", import.meta.url), "utf8");
  assert.doesNotMatch(presentation, /loadSelectedTurnTimeline/);
  assert.match(presentation, /timelineStore\.sessionState\(currentInstance\.id, current\.id\)[\s\S]*state\.status !== "idle"/);
  for (const source of [panel, board]) assert.doesNotMatch(source, /loadSelectedTurnTimeline/);
  assert.match(history, /const historyOpen = ref\(false\)/);
  assert.match(history, /watch\(\(\) => historyOpen\.value && props\.loadable, \(load\) => \{\s*if \(load\) emit\("load"\);\s*\}\);/);
  assert.match(history, /function retryHistory\(\) \{\s*historyOpen\.value = true;\s*emit\("retry"\);/);
  assert.match(result, /<AiSessionTurnHistory\s+:key="turnId"/);
  assert.match(presentation, /if \(!supportsTurnRead\.value\) \{[\s\S]*state\.status === "ready" \|\| state\.status === "loading"[\s\S]*return loadFullTimeline\(current, true\)/);
  assert.match(presentation, /const existing = activeTurnTimelineLoads\.get\(key\);\s*if \(existing\) return existing;/);
});

test("live and historical image tools share the attachment preview on demand", () => {
  const component = (name) => fs.readFileSync(new URL(`../src/components/ai-session/${name}.vue`, import.meta.url), "utf8");
  for (const name of ["AiSessionToolActivity", "AiSessionTurnHistory"]) {
    assert.match(component(name), /<AiSessionActivityGroup[^>]+:instance-id="instanceId" :session-id="sessionId"/);
  }
  const group = component("AiSessionActivityGroup");
  assert.match(group, /<AiSessionToolImagePreview[\s\S]*?<button[^>]+aria-haspopup="dialog" @click="openPreview"/);
  assert.match(group, /activity\.activityKind !== "imageView"/);
  assert.match(group, /turns\/\$\{encodeURIComponent\(activity\.turnId\)\}\/tool-activity\/\$\{encodeURIComponent\(activity\.id\)\}\/image/);
  const toolImage = component("AiSessionToolImagePreview");
  assert.match(toolImage, /@update:open="setHovering"/);
  assert.match(toolImage, /if \(hovering\.value\) load\(\)/);
  assert.match(toolImage, /<AiSessionImageHoverContent :src="image\?\.src"/);
  assert.match(toolImage, /<AiSessionImagePreview v-if="open" :open="open" :src="image\?\.src"[^>]+@update:open="closePreview"/);
  assert.match(toolImage, /trigger\?\.focus\(\{ preventScroll: true \}\)/);
  assert.match(toolImage, /sessions\.timeline\.attachmentMissing/);
});

test("selected Turn watchers trust the authoritative index revision before issuing a body read", () => {
  const panel = fs.readFileSync(panelUrl, "utf8");
  const board = fs.readFileSync(new URL("../src/apps/control-plane/ai-board/AiSessionBoardView.vue", import.meta.url), "utf8");
  assert.match(panel, /loadSelectedSessionTurn\(selectedTimelineTurn\.value\.id, false, undefined, "selected-turn-watcher"\)/);
  assert.match(board, /loadSelectedCardTurn\(selectedTimelineTurn\.value\.id, false, undefined, "selected-turn-watcher"\)/);
  for (const source of [panel, board]) {
    assert.doesNotMatch(source, /loadSelected(?:Session|Card)Turn\([^\n]+true, undefined, "selected-turn-watcher"\)/);
  }
});

test("conversation Timeline composes every turn from the same compact result component", () => {
  const panel = fs.readFileSync(panelUrl, "utf8");
  const styles = fs.readFileSync(new URL("../src/apps/control-plane/instance-detail/AiSessionPanel.css", import.meta.url), "utf8");
  const timeline = fs.readFileSync(new URL("../src/components/ai-session/AiSessionTimelineView.vue", import.meta.url), "utf8");
  const projection = fs.readFileSync(new URL("../src/apps/control-plane/useAiSessionConversationProjection.ts", import.meta.url), "utf8");
  const group = fs.readFileSync(new URL("../src/components/ai-session/AiSessionActivityGroup.vue", import.meta.url), "utf8");
  const history = fs.readFileSync(new URL("../src/components/ai-session/AiSessionTurnHistory.vue", import.meta.url), "utf8");
  const disclosureTransition = fs.readFileSync(new URL("../src/components/ai-session/disclosureTransition.ts", import.meta.url), "utf8");
  const result = fs.readFileSync(new URL("../src/components/ai-session/AiSessionResult.vue", import.meta.url), "utf8");
  const toolActivity = fs.readFileSync(new URL("../src/components/ai-session/AiSessionToolActivity.vue", import.meta.url), "utf8");
  const appStyles = fs.readFileSync(new URL("../src/styles/app.css", import.meta.url), "utf8");
  const turnActions = fs.readFileSync(new URL("../src/components/ai-session/AiSessionTurnActions.vue", import.meta.url), "utf8");
  const conversation = fs.readFileSync(new URL("../src/components/ai-session/AiSessionConversationContent.vue", import.meta.url), "utf8");
  const compactPrompt = fs.readFileSync(new URL("../src/components/ai-session/AiSessionCompactPrompt.vue", import.meta.url), "utf8");
  const streamingMarkdown = fs.readFileSync(new URL("../src/components/ai-session/AiSessionStreamingMarkdown.vue", import.meta.url), "utf8");
  const markdownContent = fs.readFileSync(new URL("../../web-theme/MarkdownContent.vue", import.meta.url), "utf8");
  const english = fs.readFileSync(new URL("../src/i18n/locales/en-US/sessions.ts", import.meta.url), "utf8");
  const chinese = fs.readFileSync(new URL("../src/i18n/locales/zh-CN/sessions.ts", import.meta.url), "utf8");
  assert.match(timeline, /sourceTurns = computed\(\(\) => props\.session\?\.turns \|\| props\.storedTurns\)/);
  assert.match(timeline, /compactTimelineForTurn\(state\.items, turn, state\.pendingResponseId\)/);
  assert.match(timeline, /turn\.lastMessage\?\.trim\(\)/);
  assert.doesNotMatch(timeline, /projected\?\.latestResponse|projected\?\.userMessages/);
  assert.doesNotMatch(timeline, /loadVisibleTurnTimelines|scheduleVisibleTurnTimelines|timelineScrollIntent/);
  assert.match(panel, /loadAllSelectedSessionTurns/);
  assert.match(timeline, /function handleViewportScroll\(\) \{\s*scheduleStickyUserMessageUpdate\(\);\s*\}/);
  assert.match(projection, /const allTurnsReady = computed\([\s\S]*index\.turns\.every\(\(turn\) => conversations\.hasCurrentTurn/);
  assert.match(panel, /:turn-bodies-ready="selectedSessionTurnsReady"/);
  assert.match(timeline, /@load-activity-history="\$emit\('loadTurnTimeline'/);
  assert.match(timeline, /watch\(\(\) => props\.turnTimelines,[\s\S]*scheduleStickyUserMessageUpdate/);
  assert.doesNotMatch(timeline, /shouldDeferTurnTimelineLoad/);
  assert.match(timeline, /\.ai-session-timeline-turn \{[\s\S]*gap: 24px;/);
  assert.match(timeline, /@click\.capture="handleDisclosureClick"/);
  assert.match(timeline, /const VIRTUALIZER_ANCHOR = "end" as const/);
  assert.match(timeline, /anchorTo: scrollAdjustmentSuppressed\.value \? "start" : VIRTUALIZER_ANCHOR/);
  assert.match(timeline, /const scrollAdjustmentSuppressed = computed\(\(\) => disclosureAnimationActive\.value \|\| layoutAnimationCount\.value > 0\)/);
  assert.match(timeline, /watch\(scrollAdjustmentSuppressed, \(active\) => \{[\s\S]*shouldAdjustScrollPositionOnItemSizeChange = active \? \(\) => false : undefined/);
  assert.match(timeline, /function handleDisclosureClick[\s\S]*target\.closest\("button\[aria-expanded\]"\)[\s\S]*}, 240\)/);
  assert.match(timeline, /\.ai-session-timeline\.is-disclosure-animating[\s\S]*overflow-anchor: none !important;/);
  assert.match(disclosureTransition, /closest<HTMLElement>\("\[data-task-handoff-scroll-viewport\]"\)/);
  assert.match(disclosureTransition, /viewport\.style\.overflowAnchor = "none"/);
  assert.match(disclosureTransition, /viewport\.style\.overflowAnchor = lock\.previous/);
  assert.match(disclosureTransition, /export function beginDisclosureTransition[\s\S]*pendingScrollAnchorLocks\.set/);
  assert.match(disclosureTransition, /function adoptScrollAnchorLock[\s\S]*transitionViewports\.set/);
  assert.match(disclosureTransition, /function scheduleTransitionFrame[\s\S]*cancelAnimationFrame/);
  assert.match(disclosureTransition, /export function cancelDisclosureTransition[\s\S]*pendingScrollAnchorLocks\.set\(viewport, pending - 1\)/);
  assert.match(history, /\.ai-session-turn-history-summary \{[\s\S]*user-select: none;/);
  for (const [source, block] of [
    [compactPrompt, "\\.ai-session-user-prompt-content"],
    [timeline, "\\.ai-session-timeline-message"],
    [timeline, "\\.ai-session-timeline-stored-response"],
    [history, "\\.ai-session-turn-history-message"],
    [result, "\\.ai-session-detail-response"],
  ]) {
    assert.match(source, new RegExp(`${block} \\{[^}]*user-select: text;`));
  }
  assert.match(history, /v-else-if="nodes\.length \|\| loadable \|\| loading"[\s\S]*:aria-expanded="historyRevealed"[\s\S]*@click="toggleHistory"[\s\S]*<span>\{\{ elapsedLabel \}\}<\/span>/);
  assert.match(history, /watch\(\(\) => historyOpen\.value && props\.loadable, \(load\) => \{\s*if \(load\) emit\("load"\);/);
  assert.match(history, /<Transition[\s\S]*name="turn-history-disclosure"[\s\S]*@before-enter="prepareDisclosureEnter"[\s\S]*@after-leave="finishDisclosureLeave"/);
  assert.match(result, /:loadable="activityHistoryStatus === 'idle' \|\| activityHistoryStatus === 'stale'"/);
  assert.match(result, /@load="\$emit\('loadActivityHistory'\)"/);
  assert.match(timeline, /@load-activity-history="\$emit\('loadTurnTimeline', turns\[virtualTurn\.index\]\.id\)"/);
  assert.match(history, /v-else class="ai-session-turn-history-status ai-session-turn-history-empty"[\s\S]*<Timer[\s\S]*<span>\{\{ elapsedLabel \}\}<\/span>/);
  assert.match(history, /elapsedSeconds[\s\S]*sessions\.timeline\.processedSeconds[\s\S]*sessions\.timeline\.processedMinutes[\s\S]*sessions\.timeline\.processedHours[\s\S]*sessions\.timeline\.processedDays/);
  assert.doesNotMatch(history, /runningElapsed|elapsedUnavailable|elapsedSeconds"|elapsedMinutes|elapsedHours|elapsedDays/);
  assert.match(english, /processedSeconds: "Processed in \{seconds\}s"/);
  assert.match(chinese, /processedSeconds: "已处理 \{seconds\}秒"/);
  assert.match(english, /processedUnavailable: "-"/);
  assert.match(chinese, /processedUnavailable: "-"/);
  assert.match(timeline, /\.ai-session-timeline-user-message \{[\s\S]*justify-self: end;[\s\S]*width: fit-content;[\s\S]*max-width: min\(78%, 620px\);/);
  assert.match(timeline, /\.ai-session-timeline-message \{[\s\S]*border-radius: 14px;[\s\S]*background: var\(--ai-session-user-message-bg, var\(--surface-hover\)\);[\s\S]*padding: 12px 14px;/);
  assert.doesNotMatch(timeline, /\.ai-session-timeline-message\[data-role="ai-message"\] \{[\s\S]*padding-(?:top|bottom):/);
  assert.match(result, /\.ai-session-result \{[\s\S]*--detail-activity-gap: 16px;/);
  assert.match(result, /\.ai-session-result-detail \.ai-session-result-content \{[\s\S]*gap: 0;/);
  assert.match(result, /\.ai-session-result-detail > \.ai-session-result-content > \* \{[\s\S]*margin-top: 0;/);
  assert.match(result, /\.ai-session-result-detail > \.ai-session-result-content > \* \+ \* \{[\s\S]*margin-top: var\(--detail-activity-gap\);/);
  assert.match(result, /ref="turnContentElement" class="ai-session-result-content"/);
  assert.match(result, /ref="turnContentElement" class="ai-session-result-content"[\s\S]*<slot name="turn-footer" \/>/);
  assert.match(result, /turnHeightBuffer\.update\(content\.getBoundingClientRect\(\)\.height, enabled\)/);
  assert.match(streamingMarkdown, /\.ai-session-streaming-markdown :deep\(\.markstream-vue > \.node-slot:first-child > \.node-content > :first-child\) \{\s*margin-top: 0;/);
  assert.match(streamingMarkdown, /\.ai-session-streaming-markdown :deep\(\.markstream-vue > \.node-slot:last-child > \.node-content > :last-child\) \{\s*margin-bottom: 0;/);
  assert.match(markdownContent, /\.markdown-content :deep\(> :first-child\) \{\s*margin-top: 0 !important;/);
  assert.match(markdownContent, /\.markdown-content :deep\(> :last-child\) \{\s*margin-bottom: 0 !important;/);
  assert.doesNotMatch(markdownContent, /:where\(\.markdown-content\) :deep\(> :(?:first|last)-child\)/);
  assert.match(timeline, /<AiSessionResult[\s\S]*:is-latest="isLatestTurn\(virtualTurn\.index\)"[\s\S]*:response-content="turns\[virtualTurn\.index\]\.latestResponse\?\.text \|\| ''"[\s\S]*:session="session"[\s\S]*:activities="turns\[virtualTurn\.index\]\.toolActivityWindow\.items"[\s\S]*:activity-loaded="turns\[virtualTurn\.index\]\.toolActivityWindow\.status === 'ready'"[\s\S]*:activity-loading="turns\[virtualTurn\.index\]\.toolActivityWindow\.status === 'loading'"[\s\S]*:activity-unavailable="!supportsToolActivity"[\s\S]*:activity-history="turns\[virtualTurn\.index\]\.history"[\s\S]*activity-interactive[\s\S]*@load-tool-activity="\$emit\('loadToolActivityWindow', turns\[virtualTurn\.index\]\.id\)"/);
  assert.doesNotMatch(timeline, /<AiSessionTurnHistory|<AiSessionActivityGroup/);
  assert.match(timeline, /if \(index !== turns\.value\.length - 1\) return false;/);
  assert.match(timeline, /const currentId = props\.session\?\.activeTurnId \|\| props\.session\?\.latestTurnRef\?\.id;/);
  assert.match(timeline, /return !currentId \|\| turn\?\.id === currentId \|\| turn\?\.providerTurnId === currentId;/);
  assert.match(timeline, /import \{ elementScroll, useVirtualizer \} from "@tanstack\/vue-virtual"/);
  assert.match(timeline, /v-for="virtualTurn in virtualTurns"[\s\S]*:ref="measureVirtualTurn"[\s\S]*:data-index="virtualTurn\.index"[\s\S]*virtualTurn\.start - scrollMargin/);
  assert.match(timeline, /const timelineOverscan = ref\(1\)/);
  assert.match(timeline, /useVirtualizer\(computed\(\(\) => \(\{[\s\S]*count: turns\.value\.length,[\s\S]*gap: conversationMotion \? 0 : 24,[\s\S]*initialOffset: \(\) => \{[\s\S]*return overflow > viewportHeight \? overflow : 0;[\s\S]*getItemKey:[\s\S]*getScrollElement:[\s\S]*overscan: timelineOverscan\.value,[\s\S]*scrollMargin: scrollMargin\.value/);
  assert.match(timeline, /\.ai-session-timeline-turn-content\.has-turn-spacing \{ padding-top: 24px; \}/);
  assert.match(timeline, /scrollToFn:[\s\S]*?\(timelineElement\.value \?\? scrollElement\.value\)\?\.closest\("\.ai-session-conversation-stage"\)[\s\S]*?querySelectorAll\(":scope > \.ai-session-conversation-layer:not\(\.is-outgoing-overlay\)"\)\.length > 1\) return/);
  assert.match(panel, /classList\.toggle\("is-user-layout-changing", active\)/);
  assert.match(timeline, /anchorTo: scrollAdjustmentSuppressed\.value \? "start" : VIRTUALIZER_ANCHOR/);
  assert.match(timeline, /scrollToFn:[\s\S]*options\.adjustments[\s\S]*disclosureAnimationActive\.value[\s\S]*closest\("\.is-user-layout-changing"\)[\s\S]*return/);
  assert.match(timeline, /scrollEndThreshold: 48/);
  assert.match(timeline, /overscanRestoreTimer = setTimeout\(\(\) => \{[\s\S]*timelineOverscan\.value = 3;[\s\S]*\}, 360\)/);
  assert.match(timeline, /onBeforeUnmount\(\(\) => \{[\s\S]*clearTimeout\(overscanRestoreTimer\)/);
  assert.match(timeline, /measureElement: \(element\) => Math\.ceil\(element\.getBoundingClientRect\(\)\.height\)/);
  assert.match(timeline, /function measureVirtualTurn\(element: unknown\) \{[\s\S]*turnVirtualizer\.value\.measureElement\(element\)[\s\S]*turnVirtualizer\.value\.resizeItem\(index, Math\.ceil\(element\.getBoundingClientRect\(\)\.height\)\)/);
  assert.doesNotMatch(timeline, /pendingVirtualRangeAnchor|beginVirtualRangeAnchor|commitVirtualRangeAnchor/);
  assert.match(timeline, /\.ai-session-timeline-turn :deep\(\.markdown-renderer\) \{\s*content-visibility: visible;\s*contain-intrinsic-size: none;/);
  assert.match(timeline, /@layout-will-change="\$emit\('layoutWillChange'\)"/);
  assert.match(timeline, /@layout-committed="commitVirtualTurnLayout\(virtualTurn\.index, \$event\)"/);
  assert.match(timeline, /turnVirtualizer\.value\.resizeItem\(index, Math\.ceil\(turn\.getBoundingClientRect\(\)\.height\)\)/);
  assert.match(timeline, /closest<HTMLElement>\("\[data-task-handoff-scroll-viewport\]"\)/);
  assert.match(timeline, /turnVirtualizer\.value\.measureElement\(element\)/);
  assert.match(timeline, /:data-message-id="promptTurns\[virtualTurn\.index\]\.id"/);
  assert.match(timeline, /v-if="promptTurns\[virtualTurn\.index\]\.firstMessage"/);
  assert.match(timeline, /v-for="message in promptTurns\[virtualTurn\.index\]\.middleAdjustments"/);
  assert.match(timeline, /<\/Transition>[\s\S]*?v-if="promptTurns\[virtualTurn\.index\]\.lastAdjustment"/);
  assert.match(timeline, /class="ai-session-timeline-prompt-history-toggle"[\s\S]*?:aria-expanded="promptTurns\[virtualTurn\.index\]\.historyExpanded"[\s\S]*?@click="togglePromptHistory\(\$event, promptTurns\[virtualTurn\.index\]\.id\)"/);
  assert.match(timeline, /middleAdjustments: adjustments\.slice\(0, -1\)/);
  assert.match(timeline, /lastAdjustment: adjustments\[adjustments\.length - 1\]/);
  assert.match(timeline, /<Transition\s+name="prompt-history-disclosure"[\s\S]*?@before-enter="prepareDisclosureEnter"[\s\S]*?@after-leave="finishDisclosureLeave"/);
  assert.match(timeline, /\.ai-session-timeline-prompt-history \{[\s\S]*?padding-left: 7px;/);
  assert.match(timeline, /\.ai-session-timeline-prompt-history-content \{[\s\S]*?padding: 0 0 0 12px;[\s\S]*?border-left: 1px solid var\(--line-subtle\);/);
  assert.match(timeline, /\.prompt-history-disclosure-enter-active,[\s\S]*?transition: height 180ms ease, opacity 180ms ease;/);
  assert.match(timeline, /<AiSessionResult[\s\S]*<template #turn-footer>[\s\S]*<AiSessionTurnActions[\s\S]*<\/AiSessionResult>/);
  assert.doesNotMatch(timeline, /<\/AiSessionResult>\s*<footer[^>]*class="ai-session-turn-actions"/);
  assert.match(result, /\.ai-session-result-detail :slotted\(\.ai-session-turn-actions\) \{[\s\S]*margin-top: 8px;/);
  assert.match(timeline, /latestResponse && completedTurn\(turns\[virtualTurn\.index\]\.id\)/);
  assert.match(timeline, /class="ai-session-user-message-copy"[\s\S]*@click="copyTurnPrompt\(promptTurns\[virtualTurn\.index\]\)"/);
  assert.match(timeline, /class="ai-session-user-message-actions"[\s\S]*v-if="promptTurns\[virtualTurn\.index\]\.startedAt"[\s\S]*formatTurnTime\(promptTurns\[virtualTurn\.index\]\.startedAt \|\| ''\)/);
  assert.match(timeline, /class="ai-session-user-message-actions"[\s\S]*class="ai-session-turn-time"[\s\S]*class="ai-session-user-message-copy"/);
  assert.match(timeline, /startedAt: turn\.startedAt/);
  assert.match(timeline, /:content="turns\[virtualTurn\.index\]\.latestResponse\?\.text \|\| ''"/);
  assert.match(timeline, /copiedPromptId === promptTurns\[virtualTurn\.index\]\.id/);
  assert.match(timeline, /joinAiSessionUserMessageText\(turn\.userMessages\)/);
  assert.match(timeline, /\.ai-session-timeline-user-message:hover \.ai-session-user-message-actions,[\s\S]*\.ai-session-timeline-user-message:focus-within \.ai-session-user-message-actions \{[\s\S]*opacity: 1;[\s\S]*pointer-events: auto;/);
  assert.match(timeline, /\.ai-session-user-message-actions \{[\s\S]*margin-top: 8px;/);
  assert.match(timeline, /\.ai-session-user-message-actions :deep\(\.ai-session-user-message-copy svg\) \{[\s\S]*width: 13px;[\s\S]*height: 13px;/);
  assert.match(timeline, /@continue="continueFromTurn\(turns\[virtualTurn\.index\]\.id\)"/);
  assert.match(timeline, /turn\.id === turnId \|\| turn\.providerTurnId === turnId/);
  assert.match(timeline, /turn\?\.completedAt \|\| turn\?\.startedAt/);
  assert.doesNotMatch(timeline, /turn\?\.completedAt \|\| turn\?\.updatedAt/);
  assert.match(turnActions, /\.ai-session-turn-actions \{[\s\S]*min-height: 26px;[\s\S]*opacity: 0;[\s\S]*pointer-events: none;/);
  assert.match(turnActions, /\.ai-session-turn-action \{[\s\S]*width: 26px;[\s\S]*height: 26px;[\s\S]*padding: 0;/);
  assert.match(turnActions, /:global\(\.ai-session-timeline-turn:hover \.ai-session-turn-actions\),[\s\S]*:global\(\.ai-session-result:hover \.ai-session-turn-actions\),[\s\S]*opacity: 1;[\s\S]*pointer-events: auto;/);
  assert.match(turnActions, /navigator\.clipboard\.writeText\(props\.content\)/);
  assert.match(conversation, /<AiSessionResult[\s\S]*<template #turn-footer>[\s\S]*<AiSessionTurnActions[\s\S]*:content="compactResponseContent"/);
  assert.match(conversation, /compactCompletedTurn[\s\S]*compactCanContinue[\s\S]*compactTurnTime/);
  assert.match(conversation, /turn\?\.completedAt \|\| turn\?\.startedAt/);
  assert.doesNotMatch(conversation, /turn\?\.completedAt \|\| turn\?\.updatedAt/);
  assert.match(panel, /@continue-from-turn="forkSession\(selectedSession, 'current', \$event\)"/);
  assert.match(timeline, /stickyUserMessageChange: \[message: \{ id: string; text: string \} \| undefined\]/);
  assert.match(timeline, /naturalTop <= viewport\.scrollTop \+ 0\.5 && naturalTop > nearestTop/);
  assert.match(timeline, /detachViewportListeners\(scrollElement\.value\)/);
  assert.match(panel, /@sticky-user-message-change="timelineStickyUserMessage = \$event"/);
  assert.match(panel, /if \(effectiveTimelineViewMode\.value === "full"\) return Boolean\(timelineStickyUserMessage\.value\)/);
  assert.match(panel, /if \(effectiveTimelineViewMode\.value === "full"\) return timelineStickyUserMessage\.value\?\.text \|\| ""/);
  assert.match(panel, /<article\s+v-if="stickyContextVisible"[\s\S]*?class="session-ai-timeline-sticky-prompt"[\s\S]*?<MarkdownContent v-if="stickyContextMessage"/);
  assert.match(styles, /\.session-ai-timeline-sticky-prompt \{[\s\S]*position: absolute;[\s\S]*z-index: 5;[\s\S]*height: calc\([\s\S]*background: var\(--workspace-bg\);/);
  const stickyPromptRule = styles.match(/\.session-ai-timeline-sticky-prompt \{([^}]*)\}/);
  assert.ok(stickyPromptRule);
  assert.doesNotMatch(stickyPromptRule[1], /pointer-events/);
  assert.match(styles, /\.session-ai-timeline-sticky-prompt :deep\(\.markdown-content\) \{[\s\S]*overflow: hidden;[\s\S]*text-overflow: ellipsis;[\s\S]*white-space: nowrap;/);
  assert.match(styles, /\.session-ai-timeline-sticky-prompt :deep\(\.markdown-content \*\) \{[\s\S]*display: inline;[\s\S]*white-space: nowrap;/);
  assert.match(styles, /\.session-ai-timeline-sticky-prompt :deep\(\.markdown-content > \* \+ \*::before\) \{[\s\S]*content: " ";/);
  assert.match(styles, /@media \(max-width: 920px\) \{[\s\S]*\.session-ai-timeline-sticky-prompt \{[\s\S]*padding-left: 24px;/);
  assert.doesNotMatch(timeline, /sessions\.timeline\.user|agentLabel/);
  assert.doesNotMatch(timeline, /surface-subtle/);
  assert.match(group, /class="ai-session-activity-group-summary" :aria-expanded="groupOpen" @click="toggleGroup"/);
  assert.match(group, /const summaryAvailable = computed\(\(\) => props\.summaryVisible && props\.activities\.length > 1\);/);
  assert.match(group, /v-if="summaryAvailable" type="button" class="ai-session-activity-group-summary"/);
  assert.match(group, /<ListTree class="ai-session-activity-group-icon" :size="15" aria-hidden="true" \/>/);
  assert.match(group, /<ChevronDown class="ai-session-activity-group-chevron" :size="15" aria-hidden="true" \/>/);
  assert.match(group, /\.ai-session-activity-group-summary\[aria-expanded="false"\] \.ai-session-activity-group-chevron \{ transform: rotate\(-90deg\); \}/);
  assert.match(group, /v-if="groupVisible" class="ai-session-activity-list"/);
  assert.match(group, /<Transition[\s\S]*name="activity-disclosure"[\s\S]*@before-enter="prepareDisclosureEnter"[\s\S]*@after-leave="finishDisclosureLeave"/);
  assert.match(group, /<button v-else-if="hasDetails\(activity\)" type="button" class="ai-session-activity-item-head" :aria-expanded="activityOpen\(activity\)"/);
  assert.doesNotMatch(group, /<strong>\{\{ activity\.title \}\}<\/strong>/);
  assert.match(group, /ai-session-activity-title[\s\S]*font-weight: 400;/);
  assert.match(group, /\.ai-session-activity-item-head \{[\s\S]*font-size: 14px;/);
  assert.match(group, /\.ai-session-activity-item-head \{[\s\S]*gap: 5px;/);
  assert.match(group, /\.ai-session-activity-item-head small \{[\s\S]*font-size: inherit;/);
  assert.match(group, /\.ai-session-activity-item \{[\s\S]*gap: 0;/);
  assert.doesNotMatch(group, /\.ai-session-activity-item\.is-open \{ gap: 5px; \}/);
  assert.match(group, /\.ai-session-activity-details-content \{[\s\S]*padding-top: 9px;[\s\S]*background-position: 0 4px;/);
  assert.match(group, /\.ai-session-activity-group \{[\s\S]*gap: var\(--ai-session-activity-gap\);/);
  assert.match(group, /\.ai-session-activity-list-content \{[\s\S]*gap: var\(--ai-session-activity-gap\);/);
  assert.doesNotMatch(group, /ai-session-activity-list-inline/);
  assert.match(group, /\.ai-session-activity-details-content \{[^}]*gap: 4px;/);
  assert.match(group, /\.ai-session-activity-details :deep\(\.markdown-content > :first-child\) \{ margin-top: 0; \}/);
  assert.match(group, /\.ai-session-activity-group-summary small \{[\s\S]*font-size: inherit;[\s\S]*line-height: inherit;/);
  assert.doesNotMatch(group, /sessions\.timeline\.details/);
  assert.match(group, /activity\.activityKind === "fileChange"[\s\S]*activity\.paths\.map\(runtimePathBasename\)/);
  assert.match(group, /<AiSessionFileChanges v-if="fileChanges\(activity\)\.length" :changes="fileChanges\(activity\)"/);
  assert.match(group, /FilePenLine,[\s\S]*Image as ImageIcon,[\s\S]*SquareTerminal,/);
  assert.match(group, /FileSearch,[\s\S]*FolderOpen,[\s\S]*Search,/);
  assert.match(group, /activity\.activityKind === "commandExecution"/);
  assert.match(group, /return Boolean\(aiSessionActivityDetailInput\(activity\) \|\| activity\.output \|\| activity\.exitCode !== undefined\)/);
  assert.match(group, /if \(isCommandActivity\(activity\)\) return activity\.input\?\.trim\(\) \|\| undefined/);
  assert.doesNotMatch(group, /ai-session-activity-item-head-command/);
  assert.match(group, /\.ai-session-activity-item-head > \.ai-session-activity-summary \{[\s\S]*text-overflow: ellipsis;[\s\S]*white-space: nowrap;/);
  assert.match(group, /ai-session-activity-disclosure-trailing[\s\S]*rotate\(90deg\)/);
  for (const kind of [
    "reasoning", "plan", "hookPrompt", "commandExecution", "fileChange", "mcpToolCall", "dynamicToolCall", "collabAgentToolCall",
    "subAgentActivity", "webSearch", "imageView", "sleep", "imageGeneration", "enteredReviewMode", "exitedReviewMode", "contextCompaction",
    "fileRead", "fileSearch", "fileList", "explore",
  ]) assert.match(group, new RegExp(`\\b${kind}:`));
  assert.match(group, /<ChevronRight v-if="!activityIcon\(activity\)" class="ai-session-activity-disclosure-icon"/);
  assert.match(group, /<ChevronRight v-if="!activityIcon\(activity\)" class="ai-session-activity-disclosure-icon" :size="15"/);
  assert.match(toolActivity, /\.ai-session-tool-activity-trigger > svg \{[^}]*color: var\(--text-muted\);/);
  assert.match(toolActivity, /<ListTree class="ai-session-tool-activity-icon" :size="15" aria-hidden="true" \/>/);
  assert.match(toolActivity, /<ChevronDown v-else class="ai-session-tool-activity-chevron" :class="\{ open: expanded \}" :size="15" aria-hidden="true" \/>/);
  assert.match(toolActivity, /\.ai-session-tool-activity-trigger > \.ai-session-tool-activity-chevron \{ transform: rotate\(-90deg\); \}/);
  assert.match(toolActivity, /\.ai-session-tool-activity-expanded-content \{[\s\S]*padding-top: var\(--tool-activity-gap\);/);
  assert.doesNotMatch(toolActivity, /\.ai-session-tool-activity-expanded-content \{[^}]*padding-left:/);
  assert.doesNotMatch(toolActivity, /\.ai-session-tool-activity-error \{[^}]*padding-left:/);
  assert.match(group, /<component :is="activityIcon\(activity\)" v-else class="ai-session-activity-kind-icon"/);
  assert.match(group, /<component :is="activityIcon\(activity\)" v-else class="ai-session-activity-kind-icon" :size="15"/);
  assert.match(group, /sessions\.timeline\.commandStatus\.\$\{activity\.status \|\| "unknown"\}/);
  assert.match(group, /isCommandActivity\(activity\)[\s\S]*activity\.input\?\.trim\(\) \|\| ""/);
  assert.doesNotMatch(group, /activity\.title === "Command"/);
  assert.match(group, /:title="activityHoverText\(activity\)"/);
  assert.doesNotMatch(group, /ai-session-activity-dot/);
  assert.doesNotMatch(group, /ai-session-activity-pre-scroll/);
  assert.match(history, /\.ai-session-turn-history-disclosure \{[\s\S]*padding-left: 7px; \}/);
  assert.match(history, /\.ai-session-turn-history-content \{[\s\S]*gap: 12px;[\s\S]*padding: 12px 0 0 12px;[\s\S]*border-left: 1px solid var\(--line-subtle\);/);
  assert.doesNotMatch(history, /\.ai-session-turn-history-content \{[\s\S]*margin: 12px 0 0 7px;/);
  assert.match(history, /\.ai-session-turn-history-message :deep\(\.markdown-content > :first-child\) \{ margin-top: 0; \}/);
  assert.match(history, /\.ai-session-turn-history-message :deep\(\.markdown-content > :last-child\) \{ margin-bottom: 0; \}/);
  assert.match(history, /v-else class="ai-session-turn-history-status ai-session-turn-history-empty"[\s\S]*<Timer[\s\S]*\{\{ elapsedLabel \}\}/);
  assert.match(history, /<LoaderCircle v-if="historyOpen && \(loading \|\| loadable\)" class="ai-session-turn-history-loading-icon" :size="15"/);
  assert.match(history, /<Timer :size="15"/);
  assert.doesNotMatch(history, /ai-session-turn-history-empty svg \{ visibility: hidden; \}/);
  assert.match(history, /node\.message\.type === 'user-message'/);
  assert.match(history, /\.ai-session-turn-history-message-user \{[\s\S]*justify-self: end;[\s\S]*width: fit-content;[\s\S]*max-width: min\(78%, 620px\);[\s\S]*border-radius: 14px;[\s\S]*background: var\(--ai-session-user-message-bg, var\(--surface-hover\)\);[\s\S]*padding: 12px 14px;/);
  assert.match(toolActivity, /\.ai-session-tool-activity-message-user \{[\s\S]*background: var\(--ai-session-user-message-bg, var\(--surface-hover\)\);/);
  assert.match(appStyles, /--ai-session-user-message-bg: var\(--surface-active\);/);
});

test("command and ordinary activity details share the Shell card while diff and reasoning keep their renderers", () => {
  const group = fs.readFileSync(new URL("../src/components/ai-session/AiSessionActivityGroup.vue", import.meta.url), "utf8");
  const result = fs.readFileSync(new URL("../src/components/ai-session/AiSessionActivityResult.vue", import.meta.url), "utf8");
  assert.match(group, /<AiSessionFileChanges v-if="fileChanges\(activity\).length"/);
  assert.match(group, /v-else-if="activity.activityKind === 'reasoning' && activity.output"[\s\S]*<MarkdownContent :content="activity.output"/);
  assert.match(group, /<AiSessionActivityResult v-else[^>]*:shell="isCommandActivity\(activity\)"[^>]*:input="aiSessionActivityDetailInput\(activity\)"/);
  assert.match(result, /<ScrollArea v-if="content"/);
  assert.match(group, /:output-truncated="activity.activityKind !== 'fileChange' && activity.outputTruncated"/);
  assert.match(group, /<AiSessionDiffCounts v-if="fileSummary\(activity\)\?\.totals"[^>]*\/>/);
  assert.match(group, /<AiSessionFileChanges [^]*?<span v-if="activity.activityKind === 'fileChange' && activity.outputTruncated"[^>]*>[^<]*sessions.timeline.outputTruncated/);
  assert.doesNotMatch(group, /activity.outputTruncated && \(activity.activityKind === 'reasoning' \|\| fileChanges/);
  assert.match(result, /<header[^>]*>[^]*?commandShell[^]*?v-if="outputTruncated"[^]*?sessions.timeline.outputTruncated[^]*?<\/header>/);
  assert.match(result, /\.ai-session-activity-result-truncated \{[^}]*var\(--status-warning\)/);
  assert.doesNotMatch(result.split("</header>")[1].split("</template>")[0], /outputTruncated/);
  assert.match(result, /\.ai-session-activity-result \{[^}]*border: 1px solid var\(--line-subtle\)/);
  assert.match(result, /sessions.timeline.input[\s\S]*<code>\{\{ inputText \}\}[\s\S]*sessions.timeline.output[\s\S]*<code>\{\{ output \}\}/);
  assert.match(result, /\.ai-session-activity-result pre\.ai-session-activity-result-command \{ color: var\(--text-muted\); \}/);
  assert.match(result, /navigator.clipboard.writeText\(content.value\)/);
});

test("conversation Timeline keeps only the final AI message visible for every turn", () => {
  const turns = conversationTimelineTurns([
    { id: "user-1", turnId: "turn-1", type: "user-message", text: "question" },
    { id: "ai-1a", turnId: "turn-1", type: "ai-message", text: "checking" },
    { id: "command-1", turnId: "turn-1", type: "activity", activityKind: "commandExecution", title: "Command" },
    { id: "ai-1b", turnId: "turn-1", type: "ai-message", text: "answer" },
    { id: "user-2", turnId: "turn-2", type: "user-message", text: "next" },
    { id: "ai-2a", turnId: "turn-2", type: "ai-message", text: "working" },
    { id: "file-2", turnId: "turn-2", type: "activity", activityKind: "fileChange", title: "File change" },
  ]);

  assert.deepEqual(turns.map((turn) => turn.latestResponse?.id), ["ai-1b", "ai-2a"]);
  assert.deepEqual(turns[0].history.map((node) => node.id), ["ai-1a", "activities:command-1"]);
  assert.deepEqual(turns[0].trailing, []);
  assert.deepEqual(turns[1].history, []);
  assert.deepEqual(turns[1].trailing.map((node) => node.id), ["activities:file-2"]);
  assert.deepEqual(turns.map((turn) => turn.userMessages.map((message) => message.id)), [["user-1"], ["user-2"]]);
});

test("conversation Timeline forms one block per turn without flattening event order", () => {
  const turns = groupTimelineTurns([
    { id: "user-1", turnId: "turn-1", type: "user-message", text: "question" },
    { id: "commentary-1", turnId: "turn-1", type: "ai-message", text: "checking" },
    { id: "command-1", turnId: "turn-1", type: "activity", activityKind: "commandExecution", title: "Command" },
    { id: "response-1", turnId: "turn-1", type: "ai-message", text: "answer" },
    { id: "user-2", turnId: "turn-2", type: "user-message", text: "next" },
  ]);
  assert.deepEqual(turns.map((turn) => turn.id), ["turn-1", "turn-2"]);
  assert.deepEqual(turns[0].nodes.map((node) => node.type), ["message", "message", "activities", "message"]);
  assert.deepEqual(turns[0].nodes[2].activities.map((activity) => activity.id), ["command-1"]);
  assert.deepEqual(turns[1].nodes.map((node) => node.type), ["message"]);
});

test("compact Timeline splits history from only the activities after the latest AI message", () => {
  const items = [
    { id: "user", turnId: "turn-1", type: "user-message", text: "question" },
    { id: "ai-0", turnId: "turn-1", type: "ai-message", text: "first progress" },
    { id: "activity-0", turnId: "turn-1", type: "activity", activityKind: "commandExecution", title: "Command" },
    { id: "activity-1", turnId: "turn-1", type: "activity", activityKind: "fileChange", title: "File change" },
    { id: "ai-1", turnId: "turn-1", type: "ai-message", text: "latest response" },
    { id: "activity-2", turnId: "turn-1", type: "activity", activityKind: "commandExecution", title: "Command" },
    { id: "activity-3", turnId: "turn-1", type: "activity", activityKind: "commandExecution", title: "Command" },
    { id: "other-turn", turnId: "turn-2", type: "activity", activityKind: "commandExecution", title: "Command" },
  ];
  const compact = compactTimelineForTurn(items, { id: "local-1", providerTurnId: "turn-1" });
  assert.deepEqual(compact.history.map((node) => node.type), ["message", "activities"]);
  assert.deepEqual(compact.history[1].activities.map((activity) => activity.id), ["activity-0", "activity-1"]);
  assert.deepEqual(compact.activities.map((activity) => activity.id), ["activity-2", "activity-3"]);
});

test("compact Timeline exposes provider retry warnings outside normal activities", () => {
  const waiting = compactTimelineForTurn([
    { id: "user", turnId: "turn-1", type: "user-message", text: "question" },
    { id: "codex_retry:turn-1", turnId: "turn-1", type: "activity", activityKind: "codexRetry", title: "Codex retry", status: "waiting", summary: "Reconnecting to the model stream" },
  ], { id: "turn-1" });
  assert.equal(waiting.retryWarning, "Reconnecting to the model stream");
  assert.deepEqual(waiting.activities, []);
  assert.equal(waiting.activityNodes.some((node) => node.type === "activities"), false);

  const openCode = compactTimelineForTurn([
    { id: "opencode_retry:turn-1", turnId: "turn-1", type: "activity", activityKind: "retry", title: "Retry", status: "waiting", summary: "Retrying provider request" },
  ], { id: "turn-1" });
  assert.equal(openCode.retryWarning, "Retrying provider request");
  assert.deepEqual(openCode.activities, []);

  const recovered = compactTimelineForTurn([
    { id: "codex_retry:turn-1", turnId: "turn-1", type: "activity", activityKind: "codexRetry", title: "Codex retry", status: "completed", summary: "Reconnecting to the model stream" },
  ], { id: "turn-1" });
  assert.equal(recovered.retryWarning, undefined);
  assert.deepEqual(recovered.activityNodes, []);
});

test("compact Timeline keeps user messages inserted after the primary prompt in earlier process", () => {
  const items = [
    { id: "user-primary", turnId: "turn-1", type: "user-message", text: "initial prompt" },
    { id: "ai-progress", turnId: "turn-1", type: "ai-message", text: "working" },
    { id: "activity-before", turnId: "turn-1", type: "activity", activityKind: "commandExecution", title: "Command" },
    { id: "user-followup", turnId: "turn-1", type: "user-message", text: "additional direction" },
    { id: "activity-after", turnId: "turn-1", type: "activity", activityKind: "fileChange", title: "File change" },
    { id: "ai-final", turnId: "turn-1", type: "ai-message", text: "done" },
  ];

  const compact = compactTimelineForTurn(items, { id: "turn-1" });

  assert.deepEqual(compact.history.map((node) => node.id), [
    "ai-progress",
    "activities:activity-before",
    "user-followup",
    "activities:activity-after",
  ]);
  assert.equal(compact.history.some((node) => node.id === "user-primary"), false);
});

test("compact Timeline preserves follow-up user messages after the latest AI response in the live process", () => {
  const compact = compactTimelineForTurn([
    { id: "user-primary", turnId: "turn-1", type: "user-message", text: "initial prompt" },
    { id: "ai-latest", turnId: "turn-1", type: "ai-message", text: "current answer" },
    { id: "activity-before", turnId: "turn-1", type: "activity", activityKind: "commandExecution", title: "Command" },
    { id: "user-followup", turnId: "turn-1", type: "user-message", text: "additional direction" },
    { id: "activity-after", turnId: "turn-1", type: "activity", activityKind: "fileChange", title: "File change" },
  ], { id: "turn-1" });

  assert.deepEqual(compact.activityNodes.map((node) => node.id), [
    "activities:activity-before",
    "user-followup",
    "activities:activity-after",
  ]);
  assert.deepEqual(compact.activities.map((activity) => activity.id), ["activity-before", "activity-after"]);
});

test("compact Timeline preserves follow-up user messages before the first AI response", () => {
  const compact = compactTimelineForTurn([
    { id: "user-primary", turnId: "turn-1", type: "user-message", text: "initial prompt" },
    { id: "activity-before", turnId: "turn-1", type: "activity", activityKind: "commandExecution", title: "Command" },
    { id: "user-followup", turnId: "turn-1", type: "user-message", text: "additional direction" },
  ], { id: "turn-1" });

  assert.deepEqual(compact.activityNodes.map((node) => node.id), ["activities:activity-before", "user-followup"]);
  assert.equal(compact.activityNodes.some((node) => node.id === "user-primary"), false);
});

test("compact mode renders history, latest AI response, then only the live activity expansion", () => {
  const conversation = fs.readFileSync(new URL("../src/components/ai-session/AiSessionConversationContent.vue", import.meta.url), "utf8");
  const result = fs.readFileSync(new URL("../src/components/ai-session/AiSessionResult.vue", import.meta.url), "utf8");
  assert.match(conversation, /aiSessionTurns\(props\.session\)\[props\.promptIndex\]/);
  assert.match(conversation, /:activities="selectedToolActivityWindow\.items"/);
  assert.match(conversation, /:activity-loaded="selectedToolActivityWindow\.status === 'ready'"/);
  assert.match(conversation, /@load-tool-activity="\$emit\('loadToolActivityWindow', selectedTurn\?\.id \|\| ''\)"/);
  assert.match(conversation, /:tool-activity-windows="toolActivityWindows"/);
  assert.match(conversation, /@load-tool-activity-window="\(turnId\) => \$emit\('loadToolActivityWindow', turnId\)"/);
  assert.match(conversation, /:activity-history="selectedTimeline\.history"/);
  assert.match(conversation, /:retry-warning="selectedTimeline\.retryWarning"/);
  assert.match(result, /<details v-if="retryWarning" class="ai-session-retry-warning" role="status"/);
  assert.match(result, /retryWarningFirstLine = computed\(\(\) => props\.retryWarning\.split\(\/\\r\\n\|\\r\|\\n\/, 1\)\[0\]\)/);
  assert.match(result, /class="ai-session-retry-warning-preview">\{\{ retryWarningFirstLine \}\}/);
  assert.match(result, /class="ai-session-retry-warning-detail">\{\{ retryWarning \}\}/);
  assert.match(result, /\.ai-session-retry-warning\[open\] \.ai-session-retry-warning-preview \{ display: none; \}/);
  assert.match(result, /\.ai-session-retry-warning\[open\] \.ai-session-retry-warning-detail \{ display: block; \}/);
  assert.match(result, /<AiSessionTurnHistory[\s\S]*<section[\s\S]*class="ai-session-detail-response"[\s\S]*<AiSessionToolActivity/);
  assert.match(result, /<AiSessionTurnHistory\s+:key="turnId"\s+:nodes="activityHistory"/);
  assert.match(result, /:loading="activityHistoryStatus === 'loading'"/);
  assert.doesNotMatch(result, /<AiSessionTurnHistory\s+v-if=/);
  assert.match(result, /<AiSessionToolActivity\s+v-if="isLatest && active"/);
  assert.doesNotMatch(result, /v-else-if="activities\.length"/);
});

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const ts = require("typescript");
const { registerWorkspaceRequire } = require("./workspace-require.js");

registerWorkspaceRequire();
require.extensions[".ts"] = (module, filename) => {
  const output = ts.transpileModule(fs.readFileSync(filename, "utf8"), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, esModuleInterop: true, allowSyntheticDefaultImports: true },
    fileName: filename,
  });
  module._compile(output.outputText, filename);
};

const { AppRuntimeManager } = require("../packages/app-runtime/src/runtime.ts");
const { createAiSessionRegistry } = require("../packages/ai-session-runtime/src/ai-session-registry.ts");
const { acceptedAiSessionUserMessage } = require("../packages/ai-session-runtime/src/ai-session-control.ts");
const { createWebApp } = require("../packages/controlled-instance/src/web/server.ts");

const instanceId = "inst_queue_pause_route";
const registrationToken = "instance-registration-token";

function pathsFor(root) {
  return {
    configPath: path.join(root, "config.json"), dataDir: root, appCatalogDir: path.join(root, "app-catalog"),
    appSessionsDir: path.join(root, "app-sessions"), runtimeDir: path.join(root, "runtime"), eventsDir: path.join(root, "events"),
    artifactDir: path.join(root, "artifacts"), logDir: path.join(root, "logs"), webTokenPath: path.join(root, "web-token"),
  };
}

function setEnvironment(paths) {
  const patch = {
    TASK_HANDOFF_CONFIG: paths.configPath,
    TASK_HANDOFF_DATA_DIR: paths.dataDir,
    TASK_HANDOFF_APP_CATALOG_DIR: paths.appCatalogDir,
    TASK_HANDOFF_APP_SESSION_DIR: paths.appSessionsDir,
    TASK_HANDOFF_RUNTIME_DIR: paths.runtimeDir,
    TASK_HANDOFF_EVENTS_DIR: paths.eventsDir,
    TASK_HANDOFF_ARTIFACT_DIR: paths.artifactDir,
    TASK_HANDOFF_LOG_DIR: paths.logDir,
    TASK_HANDOFF_WEB_TOKEN_FILE: paths.webTokenPath,
    TASK_HANDOFF_WEB_AUTH: "off",
    TASK_HANDOFF_WORKSPACE_ROOTS: paths.dataDir,
    TASK_HANDOFF_AI_SESSION_SCAN: "0",
    TASK_HANDOFF_AI_PROCESS_SCAN: "0",
    TASK_HANDOFF_CODEX_APP_SERVER: "0",
    TASK_HANDOFF_INSTANCE_ID: instanceId,
    TASK_HANDOFF_REGISTRATION_TOKEN: registrationToken,
    TASK_HANDOFF_NODE_AGENT_URL: undefined,
    TASK_HANDOFF_PRIVATE_MODEL_CATALOG_JSON: undefined,
    TASK_HANDOFF_INSTANCE_PRIVATE_CONFIG_PATH: undefined,
    TASK_HANDOFF_RUNTIME_KIND: undefined,
  };
  const previous = Object.fromEntries(Object.keys(patch).map((key) => [key, process.env[key]]));
  for (const [key, value] of Object.entries(patch)) value === undefined ? delete process.env[key] : process.env[key] = value;
  return () => {
    for (const [key, value] of Object.entries(previous)) value === undefined ? delete process.env[key] : process.env[key] = value;
  };
}

async function waitFor(predicate, timeoutMs = 2000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return true;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  return predicate();
}

async function createRuntime(onStart) {
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), "task-handoff-ai-session-queue-pause-route-"));
  const paths = pathsFor(dataRoot);
  const restore = setEnvironment(paths);
  const aiSessions = createAiSessionRegistry({ dir: path.join(dataRoot, "ai-sessions") });
  const sent = [];
  const app = await createWebApp({
    staticDir: path.join(dataRoot, "missing-static"),
    logger: false,
    appRuntime: new AppRuntimeManager(paths),
    aiSessionRegistry: aiSessions,
    codexAppServer: {
      id: "queue-pause-route-stub",
      agent: "codex",
      refresh() {},
      stop() {},
      async ensureReady() {},
      supportsThreadSettingsUpdate: () => true,
      supportsProviderReload: () => false,
      supportsEphemeralSideChat: () => false,
      async startMessage(session, input) {
        sent.push(input.message);
        if (onStart) return onStart(aiSessions, session, input);
        if (input.mentions?.length) {
          session = aiSessions.patch(session.id, { status: "running", phase: "thinking", activeTurnId: "turn_1", userPrompt: input.message, userMessage: acceptedAiSessionUserMessage(input) });
        }
        return { session, provider: "codex", action: "send", turnId: "turn_1" };
      },
      async interrupt(session) {
        return { session, provider: "codex", action: "interrupt" };
      },
    },
  });
  return { dataRoot, aiSessions, app, sent, restore };
}

test("completion before queue send acknowledgement wakes the next message before a deferred trigger", async () => {
  const { aiSessions, app, sent, restore, dataRoot } = await createRuntime((registry, session, input) => {
    const activeTurnId = `turn_${input.message}`;
    registry.applyRealtimeEvent(session.id, { kind: "turn-started", activeTurnId, source: "realtime" });
    if (input.message === "first") {
      registry.applyRealtimeEvent(session.id, { kind: "turn-completed", activeTurnId, status: "idle", source: "realtime" });
    }
    const updated = registry.applyRealtimeEvent(session.id, {
      kind: "send-ack", activeTurnId, userPrompt: input.message, userMessage: acceptedAiSessionUserMessage(input), source: "control",
    });
    return { session: updated, provider: "codex", action: "send", turnId: activeTurnId };
  });
  try {
    await app.ready();
    const session = aiSessions.start({ agent: "codex", creationSource: "ai-session", status: "running", activeTurnId: "turn_initial" });
    const post = async (route, payload) => {
      const response = await app.inject({ method: "POST", url: `/api/ai-sessions/${session.id}/${route}`, payload });
      assert.equal(response.statusCode, 200, response.body);
      return response.json().data;
    };
    const { trigger } = await post("triggers", {
      name: "Queue order", source: { type: "schedule", scheduleKind: "interval", intervalMs: 60_000 },
      target: { type: "ai-session", aiSessionId: session.id }, action: { promptTemplate: "trigger" }, policy: { whenBusy: "queue" },
    });
    for (const message of ["first", "second"]) {
      assert.equal((await post("messages", { message })).action, "queue");
    }
    const result = await post(`triggers/${trigger.sessionTriggerId}/run`, { deferWhileBusy: true });
    assert.ok(result.deferred);
    aiSessions.complete(session.id, "initial done");
    await waitFor(() => sent.length >= 2);
    assert.deepEqual(sent, ["first", "second"]);
    assert.equal(aiSessions.get(session.id).queue.pendingCount, 0);
    assert.equal(aiSessions.get(session.id).activeTurnId, "turn_second");
    aiSessions.complete(session.id, "second done");
    await waitFor(() => sent.length >= 3);
    assert.deepEqual(sent, ["first", "second", "trigger"]);
  } finally {
    await app.close();
    restore();
    fs.rmSync(dataRoot, { recursive: true, force: true });
  }
});

test("paused controlled-instance queues do not auto-send and resume drains the queue", async () => {
  const { aiSessions, app, sent, restore } = await createRuntime();
  try {
    const session = aiSessions.start({ agent: "codex", creationSource: "ai-session", status: "running", phase: "thinking", activeTurnId: "turn_1" }, { timestamp: "2026-10-06T00:00:00.000Z" });
    aiSessions.enqueueMessage(session.id, "queued while stopped");

    const pauseResponse = await app.inject({ method: "POST", url: `/api/ai-sessions/${session.id}/queue/pause`, payload: { paused: true } });
    assert.equal(pauseResponse.statusCode, 200, JSON.stringify(pauseResponse.json()));
    assert.equal(pauseResponse.json().data.action, "pause");
    assert.equal(aiSessions.get(session.id).queue.paused, true);

    // 会话回到空闲会触发排空：暂停时必须保留排队消息，不自动发送。
    aiSessions.complete(session.id, "done");
    await new Promise((resolve) => setTimeout(resolve, 60));
    assert.deepEqual(sent, []);
    const pausedSession = aiSessions.get(session.id);
    assert.equal(pausedSession.queue.items.length, 1);
    assert.equal(pausedSession.queue.items[0].status, "queued");

    const resumeResponse = await app.inject({ method: "POST", url: `/api/ai-sessions/${session.id}/queue/pause`, payload: { paused: false } });
    assert.equal(resumeResponse.statusCode, 200, JSON.stringify(resumeResponse.json()));
    assert.equal(await waitFor(() => sent.length === 1), true, "expected the resumed queue to drain");
    assert.deepEqual(sent, ["queued while stopped"]);
    assert.equal(aiSessions.get(session.id).queue.items.length, 0);
  } finally {
    await app.close();
    restore();
  }
});

test("the controlled-instance queue pause route reports an unknown session as not found", async () => {
  const { app, restore } = await createRuntime();
  try {
    const response = await app.inject({ method: "POST", url: "/api/ai-sessions/ais_missing/queue/pause", payload: { paused: true } });
    assert.equal(response.statusCode, 404);
    assert.equal(response.json().error.code, "AI_SESSION_NOT_FOUND");
  } finally {
    await app.close();
    restore();
  }
});

test("color tag writes produce a recoverable patch without advancing revision on duplicate or invalid writes", async () => {
  const { aiSessions, app, restore, dataRoot } = await createRuntime();
  try {
    const session = aiSessions.start({ agent: "codex", creationSource: "ai-session", providerSessionId: "tag-thread", status: "idle" });
    const request = async (options) => {
      const response = await app.inject(options);
      assert.equal(response.statusCode, 200, response.body);
      return response.json().data;
    };
    const snapshot = () => request({ method: "GET", url: "/api/ai-sessions" });
    const action = (color, selected) => ({ method: "PUT", url: `/api/ai-sessions/${session.id}/color-tags/${color}`, payload: { selected } });
    await request(action("red", true));
    const initial = await snapshot();
    assert.deepEqual(initial.snapshot.sessions.find(({ id }) => id === session.id)?.colorTags, ["red"]);
    assert.deepEqual(await request(action("purple", true)), { sessionId: session.id, disposition: "updated" });
    assert.deepEqual(await request(action("purple", true)), { sessionId: session.id, disposition: "unchanged" });
    assert.equal((await app.inject(action("purple", "true"))).statusCode, 400);
    assert.equal((await app.inject(action("blue", true))).statusCode, 400);
    assert.equal((await app.inject(action("future", true))).statusCode, 400);
    await request(action("red", false));
    await request(action("purple", false));
    const delta = await request({ method: "GET", url: `/api/ai-sessions?streamId=${encodeURIComponent(initial.streamId)}&sinceRevision=${initial.revision}` });
    assert.equal(delta.syncRequired, false);
    assert.equal(delta.latestRevision, initial.revision + 3);
    assert.deepEqual(delta.events.map(({ payload }) => payload.upserted.find(({ id }) => id === session.id)?.colorTags), [["red", "purple"], ["purple"], []]);
    assert.deepEqual((await snapshot()).snapshot.sessions.find(({ id }) => id === session.id)?.colorTags, []);
  } finally {
    await app.close();
    restore();
    fs.rmSync(dataRoot, { recursive: true, force: true });
  }
});

test("pin writes are limited to Story roots and produce a recoverable patch", async () => {
  const { aiSessions, app, restore, dataRoot } = await createRuntime();
  try {
    const session = aiSessions.start({ agent: "codex", creationSource: "ai-session", providerSessionId: "pin-thread", storyId: "story_1", status: "idle" });
    const request = async (options) => {
      const response = await app.inject(options);
      assert.equal(response.statusCode, 200, response.body);
      return response.json().data;
    };
    const snapshot = () => request({ method: "GET", url: "/api/ai-sessions" });
    const action = (pinned) => ({ method: "PUT", url: `/api/ai-sessions/${session.id}/pinned`, payload: { pinned } });
    const before = await snapshot();
    assert.equal(before.snapshot.sessions.find(({ id }) => id === session.id)?.actions.setPinned, true);
    assert.deepEqual(await request(action(true)), { sessionId: session.id, disposition: "updated" });
    const updated = await snapshot();
    assert.equal(updated.snapshot.sessions.find(({ id }) => id === session.id)?.pinned, true);
    assert.equal(updated.revision > before.revision, true);
    const delta = await request({ method: "GET", url: `/api/ai-sessions?streamId=${encodeURIComponent(before.streamId)}&sinceRevision=${before.revision}` });
    assert.equal(delta.syncRequired, false);
    assert.equal(delta.events.at(-1).payload.upserted.find(({ id }) => id === session.id)?.pinned, true);
    assert.deepEqual(await request(action(true)), { sessionId: session.id, disposition: "unchanged" });
    assert.equal((await snapshot()).revision, updated.revision);
    assert.equal((await app.inject({ method: "PUT", url: `/api/ai-sessions/${session.id}/pinned`, payload: { pinned: "true" } })).statusCode, 400);

    const direct = aiSessions.start({ agent: "codex", creationSource: "ai-session", providerSessionId: "pin-direct-thread", status: "idle" });
    const unavailable = await app.inject({ method: "PUT", url: `/api/ai-sessions/${direct.id}/pinned`, payload: { pinned: true } });
    assert.equal(unavailable.statusCode, 409);
    assert.equal(unavailable.json().error.code, "AI_SESSION_PIN_UNAVAILABLE");
    assert.equal(unavailable.json().error.message, "AI session is changing lifecycle or does not support pinning.");
    assert.equal(aiSessions.get(direct.id).pinned, false);
  } finally {
    await app.close();
    restore();
    fs.rmSync(dataRoot, { recursive: true, force: true });
  }
});

test("an annotated queued send reaches the retained turn body without changing the v0.0.65 read shape", async () => {
  const { aiSessions, app, restore, dataRoot } = await createRuntime();
  try {
    const session = aiSessions.start({ agent: "codex", creationSource: "ai-session", status: "running", phase: "thinking", activeTurnId: "turn_1" });
    const message = "\u{1F600} @docs @docs";
    const reference = { kind: "directory", name: "docs", path: "work/docs" };
    const mentions = [{ start: 9, end: 14, reference }];
    const pathForSession = `/api/ai-sessions/${session.id}`;
    const sent = await app.inject({ method: "POST", url: `${pathForSession}/messages`, payload: { message, references: [reference], mentions, mode: "queue" } });
    assert.equal(sent.statusCode, 200, sent.body);
    assert.equal(sent.json().data.action, "queue");
    const queue = await app.inject({ method: "GET", url: `${pathForSession}/queue` });
    assert.equal("mentions" in queue.json().data.items[0], false);
    const queued = aiSessions.get(session.id).queue.items[0];
    assert.deepEqual(queued.mentions, mentions);
    aiSessions.complete(session.id, "done");
    assert.equal(await waitFor(() => !aiSessions.get(session.id).queue.items.length), true);
    const route = `${pathForSession}/turns/turn_1`;
    const plain = (await app.inject({ method: "GET", url: route })).json().data;
    assert.deepEqual(plain.body.turn.userMessages[0], { id: queued.messageId, text: message, attachments: [] });
    const headers = { "x-task-handoff-ai-session-mentions": "1" };
    const rich = (await app.inject({ method: "GET", url: route, headers })).json().data;
    assert.deepEqual(rich.body.turn.userMessages[0], { id: queued.messageId, text: message, attachments: [], mentions });
    assert.equal(rich.revision, plain.revision);
    const readAgain = await app.inject({ method: "GET", url: `${route}?revision=${rich.revision}`, headers });
    assert.deepEqual(readAgain.json().data, { kind: "not-modified", revision: rich.revision });
  } finally {
    await app.close();
    restore();
    fs.rmSync(dataRoot, { recursive: true, force: true });
  }
});

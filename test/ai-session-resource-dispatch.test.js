const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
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

const { createAiSessionRegistry } = require("../packages/ai-session-runtime/src/ai-session-registry.ts");
const { AiSessionController } = require("../packages/ai-session-runtime/src/ai-session-control.ts");
const { ClaudeControlSockSessionBridge } = require("../packages/ai-session-runtime/src/claude-control-sock.ts");
const { CodexAppServerSessionBridge } = require("../packages/ai-session-runtime/src/codex-app-server.ts");
const { OpenCodeSessionBridge } = require("../packages/ai-session-runtime/src/opencode.ts");
const {
  AI_SESSION_RESOURCE_DISPATCH_CONTEXT_MAX_LENGTH,
  buildResourceDispatchContext,
} = require("../packages/ai-session-runtime/src/ai-session-resource-mentions.ts");

const instanceId = "ins_resource_dispatch";

function temporaryRoot() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "task-handoff-resource-dispatch-"));
}

function aiSession(id, overrides = {}) {
  return {
    id,
    agent: "claude",
    cwd: `/workspace/${id}`,
    status: "waiting",
    phase: "approval",
    title: `Session ${id}`,
    summary: "Waiting for review",
    updatedAt: "2026-12-03T00:00:00.000Z",
    turns: [],
    ...overrides,
  };
}

function reference(id = "ses_target", targetInstance = instanceId, name = "Target session") {
  return { kind: "ai-session", name, path: `session://${targetInstance}/${id}` };
}

function terminalReference(id = "app_terminal_1", targetInstance = instanceId, name = "Build terminal") {
  return { kind: "terminal", name, path: `terminal://${targetInstance}/${id}` };
}

function terminal(id = "app_terminal_1") {
  return {
    id,
    appId: "terminal-tty",
    title: `Terminal ${id}`,
    kind: "tty",
    status: "running",
    updatedAt: "2026-12-03T00:00:00.000Z",
    workspace: { cwd: `/workspace/${id}` },
  };
}

function recordingProvider(calls) {
  return {
    agent: "test",
    async startMessage(session, input) {
      calls.push({ action: "send", session, input });
      return { session, provider: "test", action: "send", turnId: "turn_resource_dispatch" };
    },
    async steerMessage(session, input) {
      calls.push({ action: "steer", session, input });
      return { session, provider: "test", action: "steer", turnId: session.activeTurnId };
    },
  };
}

function createHarness() {
  const root = temporaryRoot();
  const registry = createAiSessionRegistry({ dir: path.join(root, "ai-sessions") });
  const calls = [];
  const controller = new AiSessionController(registry, undefined, {
    instanceId,
    appSessions: () => [terminal()],
  });
  controller.register(recordingProvider(calls));
  return {
    registry,
    controller,
    calls,
    close() { fs.rmSync(root, { recursive: true, force: true }); },
  };
}

test("resource dispatch context combines Terminal and AI Session metadata in one bounded block", () => {
  const olderTurn = "older history must not be prefetched";
  const target = aiSession("ses_target", {
    title: "Planner ".repeat(80),
    summary: "界".repeat(2000),
    transcriptPath: "/workspace/ses_target/transcript.jsonl",
    turns: [
      { id: "turn_old", status: "completed", userPrompt: olderTurn, summary: olderTurn },
      {
        id: "turn_latest",
        status: "waiting",
        userPrompt: "Review the release",
        summary: "Waiting for approval",
      },
    ],
  });
  const context = buildResourceDispatchContext({
    instanceId,
    currentSessionId: "ses_current",
    appSessions: [terminal()],
    aiSessions: [target],
    references: [reference(), { kind: "terminal", name: "Terminal", path: `terminal://${instanceId}/app_terminal_1` }],
  });

  assert.equal((context.match(/\[Referenced resources - metadata only\]/g) || []).length, 1);
  assert.equal((context.match(/\[\/Referenced resources\]/g) || []).length, 1);
  assert.match(context, /AI Session: Planner .*\.\.\.\[truncated\]/);
  assert.match(context, /- agent: claude/);
  assert.match(context, /- status: waiting/);
  assert.match(context, /- phase: approval/);
  assert.match(context, /- cwd: \/workspace\/ses_target/);
  assert.match(context, /- summary: 界+\.\.\.\[truncated\]/);
  assert.match(context, /- latest turn: turn_latest waiting: prompt: Review the release result: Waiting for approval/);
  assert.doesNotMatch(context, new RegExp(olderTurn));
  assert.match(context, /- read: thctl ai-session show ins_resource_dispatch ses_target --json$/m);
  assert.match(context, /- transcript: thctl ai-session transcript ins_resource_dispatch ses_target --tail 200$/m);
  assert.match(context, /Terminal: Terminal app_terminal_1/);
  assert.match(context, /read: thctl app-session terminal ins_resource_dispatch app_terminal_1 --tail 200/);
  assert.ok(context.length <= AI_SESSION_RESOURCE_DISPATCH_CONTEXT_MAX_LENGTH);
});

test("resource dispatch rejects missing, current, and inaccessible AI Sessions", () => {
  const base = {
    instanceId,
    currentSessionId: "ses_current",
    appSessions: [],
  };
  const cases = [
    [[aiSession("ses_target")], reference("ses_missing"), /not available/],
    [[aiSession("ses_current")], reference("ses_current"), /current session/],
    [[aiSession("ses_target", { cwd: "" })], reference("ses_target"), /not available/],
  ];
  for (const [aiSessions, targetReference, expected] of cases) {
    assert.throws(
      () => buildResourceDispatchContext({
        ...base,
        aiSessions,
        references: [targetReference],
      }),
      (error) => error?.code === "AI_SESSION_REFERENCE_UNAVAILABLE" && expected.test(error.message),
    );
  }
});

test("resource dispatch forwards cross-instance AI Sessions as canonical URIs", () => {
  const context = buildResourceDispatchContext({
    instanceId,
    currentSessionId: "ses_current",
    appSessions: [],
    aiSessions: [],
    references: [reference("ses_target", "ins_other")],
  });
  assert.match(context, /AI Session: Target session/);
  assert.match(context, /- reference: session:\/\/ins_other\/ses_target/);
  assert.doesNotMatch(context, /- agent:/);
  assert.doesNotMatch(context, /- summary:/);
  assert.doesNotMatch(context, /thctl ai-session show/);
  assert.doesNotMatch(context, /thctl ai-session transcript/);
});

test("empty user text with only an AI Session reference dispatches provider-only context", async () => {
  const harness = createHarness();
  const target = harness.registry.start({
    agent: "claude",
    providerSessionId: "provider_target",
    title: "Planner",
    cwd: "/workspace/planner",
    status: "waiting",
    phase: "approval",
    summary: "Waiting for review",
  });
  const current = harness.registry.start({
    agent: "test",
    providerSessionId: "provider_current",
    cwd: "/workspace/current",
    status: "idle",
    phase: "unknown",
  });
  try {
    await harness.controller.sendMessage(current.id, { message: "", references: [reference(target.id)] });
    assert.equal(harness.calls.length, 1);
    assert.equal(harness.calls[0].input.message, "");
    assert.deepEqual(harness.calls[0].input.references, []);
    assert.match(harness.calls[0].input.providerMessage, /^\[Referenced resources - metadata only\]/);
    assert.match(harness.calls[0].input.providerMessage, /AI Session: Planner/);
    assert.doesNotMatch(harness.registry.get(current.id).userPrompt || "", /Referenced resources/);
    assert.doesNotMatch(JSON.stringify(harness.registry.get(current.id).turns || []), /Referenced resources/);
  } finally {
    harness.close();
  }
});

test("AI Session dispatch re-reads metadata for steer and removes the native reference", async () => {
  const harness = createHarness();
  const target = harness.registry.start({
    agent: "claude",
    providerSessionId: "provider_target",
    title: "Before rename",
    cwd: "/workspace/before",
    status: "idle",
    phase: "unknown",
  });
  const current = harness.registry.start({
    agent: "test",
    providerSessionId: "provider_current",
    cwd: "/workspace/current",
    status: "running",
    phase: "thinking",
    activeTurnId: "turn_active",
  });
  try {
    harness.registry.patch(target.id, {
      title: "Renamed after queueing",
      cwd: "/workspace/current-target",
      status: "waiting",
      phase: "approval",
      summary: "Ready for review",
    });
    await harness.controller.steerMessage(current.id, {
      message: "Inspect this",
      references: [reference(target.id)],
    });
    assert.equal(harness.calls[0].action, "steer");
    assert.deepEqual(harness.calls[0].input.references, []);
    assert.match(harness.calls[0].input.providerMessage, /^Inspect this\n\n\[Referenced resources/);
    assert.match(harness.calls[0].input.providerMessage, /AI Session: Renamed after queueing/);
    assert.match(harness.calls[0].input.providerMessage, /- cwd: \/workspace\/current-target/);
    assert.match(harness.calls[0].input.providerMessage, /- summary: Ready for review/);
  } finally {
    harness.close();
  }
});

test("queued AI Session references fail retryably and resolve again after the target returns", async () => {
  const harness = createHarness();
  const target = harness.registry.start({
    agent: "claude",
    providerSessionId: "provider_target",
    title: "Planner",
    cwd: "/workspace/planner",
    status: "waiting",
    phase: "approval",
  });
  const current = harness.registry.start({
    agent: "test",
    providerSessionId: "provider_current",
    cwd: "/workspace/current",
    status: "running",
    phase: "thinking",
  });
  try {
    const queued = await harness.controller.sendMessage(current.id, {
      message: "",
      mode: "queue",
      references: [reference(target.id)],
    });
    assert.deepEqual(harness.registry.get(current.id).queue.items[0].references, [reference(target.id)]);

    harness.registry.patch(current.id, { status: "idle", phase: "unknown" });
    const authority = harness.registry.get(target.id);
    harness.registry.discard(target.id);
    await assert.rejects(
      () => harness.controller.sendNextQueuedMessage(current.id),
      (error) => error?.code === "AI_SESSION_REFERENCE_UNAVAILABLE",
    );
    let item = harness.registry.get(current.id).queue.items.find((entry) => entry.id === queued.queueId);
    assert.equal(item.status, "failed");
    assert.match(item.error, /not available/);

    await harness.controller.retryQueuedMessage(current.id, queued.queueId);
    harness.registry.restoreAuthority(authority);
    const result = await harness.controller.sendNextQueuedMessage(current.id);
    assert.equal(result.queueId, queued.queueId);
    assert.equal(harness.calls.length, 1);
    assert.match(harness.calls[0].input.providerMessage, /AI Session: Planner/);
    assert.equal(harness.registry.get(current.id).queue.pendingCount, 0);
  } finally {
    harness.close();
  }
});

test("paused queues retain AI Session references across a registry restart", async () => {
  const root = temporaryRoot();
  const sessionDir = path.join(root, "ai-sessions");
  let registry = createAiSessionRegistry({ dir: sessionDir });
  let calls = [];
  let controller = new AiSessionController(registry, undefined, {
    instanceId,
    appSessions: () => [],
  });
  controller.register(recordingProvider(calls));
  const target = registry.start({
    agent: "claude",
    providerSessionId: "provider_target",
    title: "Planner",
    cwd: "/workspace/planner",
    status: "waiting",
    phase: "approval",
  });
  const current = registry.start({
    agent: "test",
    providerSessionId: "provider_current",
    cwd: "/workspace/current",
    status: "running",
    phase: "thinking",
  });
  try {
    await controller.setQueuePaused(current.id, true);
    const queued = await controller.sendMessage(current.id, {
      message: "Inspect after restart",
      mode: "queue",
      references: [reference(target.id)],
    });
    assert.deepEqual(registry.get(current.id).queue.items[0].references, [reference(target.id)]);
    assert.equal(registry.get(current.id).queue.paused, true);
    assert.equal(await controller.sendNextQueuedMessage(current.id), undefined);

    registry = createAiSessionRegistry({ dir: sessionDir });
    calls = [];
    controller = new AiSessionController(registry, undefined, {
      instanceId,
      appSessions: () => [],
    });
    controller.register(recordingProvider(calls));
    const restored = registry.get(current.id);
    assert.equal(restored.queue.paused, true);
    assert.deepEqual(restored.queue.items[0].references, [reference(target.id)]);

    registry.patch(current.id, { status: "idle", phase: "unknown" });
    await controller.setQueuePaused(current.id, false);
    const result = await controller.sendNextQueuedMessage(current.id);
    assert.equal(result.queueId, queued.queueId);
    assert.match(calls[0].input.providerMessage, /AI Session: Planner/);
    assert.match(calls[0].input.providerMessage, /- cwd: \/workspace\/planner/);
    assert.deepEqual(calls[0].input.references, []);
    assert.equal(registry.get(current.id).queue.pendingCount, 0);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("Claude receives combined resource context as text without native resource mentions", async () => {
  const root = temporaryRoot();
  const registry = createAiSessionRegistry({ dir: path.join(root, "ai-sessions") });
  const target = registry.start({
    agent: "claude",
    providerSessionId: "provider_target",
    title: "Planner",
    cwd: "/workspace/planner",
    status: "waiting",
    phase: "approval",
  });
  const current = registry.start({
    agent: "claude",
    providerSessionId: "provider_current",
    cwd: root,
    status: "idle",
    phase: "unknown",
  });
  registry.patch(current.id, {
    providerMeta: { short: "a1b2c3d4", controlSock: path.join(root, "control.sock") },
  });
  const replies = [];
  const bridge = new ClaudeControlSockSessionBridge(registry, {
    list: async () => ({ ok: true, jobs: [] }),
    reply: async (short, text, options) => {
      replies.push({ short, text, options });
      return { ok: true };
    },
    kill: async () => ({ ok: true }),
    subscribe: () => () => {},
  });
  const controller = new AiSessionController(registry, undefined, {
    instanceId,
    appSessions: () => [terminal()],
  });
  controller.register(bridge);
  try {
    await controller.sendMessage(current.id, {
      message: "Inspect resources",
      references: [terminalReference(), reference(target.id)],
    });
    assert.equal(replies.length, 1);
    assert.match(replies[0].text, /^Inspect resources\n\n\[Referenced resources - metadata only\]/);
    assert.match(replies[0].text, /Terminal: Terminal app_terminal_1/);
    assert.match(replies[0].text, /AI Session: Planner/);
    assert.match(replies[0].text, new RegExp(`read: thctl ai-session show ${instanceId} ${target.id} --json`));
    assert.match(replies[0].text, /\[\/Referenced resources\]\n$/);
    assert.deepEqual(Object.keys(replies[0].options).sort(), ["sockPath", "timeoutMs"]);
    assert.equal(registry.get(current.id).userPrompt, "Inspect resources");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("OpenCode receives combined resource context as one text part without native resource mentions", async () => {
  const root = temporaryRoot();
  const registry = createAiSessionRegistry({ dir: path.join(root, "ai-sessions") });
  const target = registry.start({
    agent: "claude",
    providerSessionId: "provider_target",
    transcriptPath: path.join(root, "target-transcript.jsonl"),
    title: "Planner",
    cwd: "/workspace/planner",
    status: "waiting",
    phase: "approval",
  });
  const current = registry.start({
    agent: "opencode",
    providerSessionId: "provider_current",
    cwd: root,
    status: "idle",
    phase: "unknown",
  });
  const prompts = [];
  const bridge = new OpenCodeSessionBridge(registry, {
    connection: async () => ({ endpoint: "http://127.0.0.1:1", headers: {} }),
    workspaceRoots: () => [root],
  });
  bridge.ensureReady = async () => undefined;
  bridge.scheduleReconcile = () => undefined;
  bridge.client = {
    promptAsync: async (...args) => prompts.push(args),
  };
  const controller = new AiSessionController(registry, undefined, {
    instanceId,
    appSessions: () => [terminal()],
  });
  controller.register(bridge);
  try {
    await controller.sendMessage(current.id, {
      message: "Inspect resources",
      references: [terminalReference(), reference(target.id)],
    });
    assert.equal(prompts.length, 1);
    const parts = prompts[0][3];
    assert.equal(parts.length, 1);
    assert.equal(parts[0].type, "text");
    assert.match(parts[0].text, /^Inspect resources\n\n\[Referenced resources - metadata only\]/);
    assert.match(parts[0].text, /Terminal: Terminal app_terminal_1/);
    assert.match(parts[0].text, /AI Session: Planner/);
    assert.match(parts[0].text, /transcript: thctl ai-session transcript ins_resource_dispatch/);
    assert.equal(parts.some((part) => part.type === "mention"), false);
    assert.equal(registry.get(current.id).userPrompt, "Inspect resources");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("Codex receives combined resource context as text without native resource mentions", async () => {
  const root = temporaryRoot();
  const registry = createAiSessionRegistry({ dir: path.join(root, "ai-sessions") });
  class FakeCodexClient extends EventEmitter {
    turns = [];
    async start() {}
    stop() {}
    async listLoadedThreadIds() { return ["thread_resource_context"]; }
    async listSkills() { return { data: [] }; }
    async listPlugins() { return { marketplaces: [] }; }
    async listApps() { return { data: [] }; }
    async startTurn(threadId, message, inputs) {
      this.turns.push({ threadId, message, inputs });
      return { turnId: "turn_resource_context" };
    }
  }
  const fake = new FakeCodexClient();
  const bridge = new CodexAppServerSessionBridge(registry, fake);
  const controller = new AiSessionController(registry, undefined, {
    instanceId,
    appSessions: () => [terminal()],
  });
  controller.register(bridge);
  const target = registry.start({
    agent: "claude",
    providerSessionId: "provider_target",
    title: "Planner",
    cwd: "/workspace/planner",
    status: "waiting",
    phase: "approval",
  });
  const current = registry.start({
    agent: "codex",
    providerSessionId: "thread_resource_context",
    cwd: "/workspace",
    status: "idle",
    phase: "unknown",
  });
  try {
    await controller.sendMessage(current.id, {
      message: "Inspect resources",
      references: [terminalReference(), reference(target.id)],
    });
    assert.equal(fake.turns.length, 1);
    assert.match(fake.turns[0].message, /^Inspect resources\n\n\[Referenced resources - metadata only\]/);
    assert.match(fake.turns[0].message, /Terminal: Terminal app_terminal_1/);
    assert.match(fake.turns[0].message, /AI Session: Planner/);
    assert.equal(fake.turns[0].inputs.length, 1);
    assert.equal(fake.turns[0].inputs[0].type, "text");
    assert.equal(fake.turns[0].inputs.some((input) => input.type === "mention"), false);
    assert.equal(registry.get(current.id).userPrompt, "Inspect resources");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

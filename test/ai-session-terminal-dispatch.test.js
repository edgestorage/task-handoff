const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { EventEmitter } = require("node:events");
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
const { CodexAppServerSessionBridge } = require("../packages/ai-session-runtime/src/codex-app-server.ts");
const {
  AI_SESSION_TERMINAL_DISPATCH_CONTEXT_MAX_LENGTH,
  AI_SESSION_TERMINAL_DISPATCH_ITEM_MAX_LENGTH,
  buildTerminalResourceDispatchContext,
} = require("../packages/ai-session-runtime/src/ai-session-resource-mentions.ts");

const instanceId = "ins_terminal_dispatch";

function temporaryRoot() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "task-handoff-terminal-dispatch-"));
}

function terminal(id, overrides = {}) {
  return {
    id,
    appId: "terminal-tty",
    title: `Terminal ${id}`,
    kind: "tty",
    status: "running",
    updatedAt: "2026-12-03T00:00:00.000Z",
    workspace: { cwd: `/workspace/${id}` },
    ...overrides,
  };
}

function reference(id = "app_terminal_1", targetInstance = instanceId, name = "Build terminal") {
  return { kind: "terminal", name, path: `terminal://${targetInstance}/${id}` };
}

function recordingProvider(calls) {
  return {
    agent: "test",
    async startMessage(session, input) {
      calls.push({ action: "send", session, input });
      return { session, provider: "test", action: "send", turnId: "turn_terminal_dispatch" };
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
  let appSessions = [terminal("app_terminal_1")];
  const calls = [];
  const controller = new AiSessionController(registry, undefined, {
    instanceId,
    appSessions: () => appSessions,
  });
  controller.register(recordingProvider(calls));
  return {
    root,
    registry,
    controller,
    calls,
    setAppSessions(value) { appSessions = value; },
    close() { fs.rmSync(root, { recursive: true, force: true }); },
  };
}

test("Terminal dispatch context is bounded metadata with the exact thctl command", () => {
  const longText = "x".repeat(5000);
  const context = buildTerminalResourceDispatchContext({
    instanceId,
    appSessions: [terminal("app_terminal_1", {
      title: longText,
      workspace: { cwd: `/workspace/${"y".repeat(1500)}` },
    })],
    references: [reference()],
  });

  assert.match(context, /^\[Referenced resources - metadata only\]/);
  assert.match(context, /Terminal: x+\.\.\.\[truncated\]/);
  assert.match(context, /- app: terminal-tty/);
  assert.match(context, /- status: running/);
  assert.match(context, /- cwd: \/workspace\/y+\.\.\.\[truncated\]/);
  assert.match(context, /- updatedAt: 2026-12-03T00:00:00\.000Z/);
  assert.match(context, /- reference: terminal:\/\/ins_terminal_dispatch\/app_terminal_1/);
  assert.match(context, /- read: thctl app-session terminal ins_terminal_dispatch app_terminal_1 --tail 200$/m);
  assert.match(context, /terminal-input ins_terminal_dispatch app_terminal_1 --text <text> --enter --yes/);
  assert.match(context, /terminal-input ins_terminal_dispatch app_terminal_1 --key <key> --yes/);
  assert.doesNotMatch(context, /screen snapshot|stdout|stderr/i);
  assert.ok(context.length <= AI_SESSION_TERMINAL_DISPATCH_CONTEXT_MAX_LENGTH);
  assert.ok(context.split("\n").length < 20);
  assert.ok(context.length <= AI_SESSION_TERMINAL_DISPATCH_ITEM_MAX_LENGTH);
});

test("Terminal dispatch rejects cross-instance, missing, stopped, and non-TTY targets", () => {
  for (const [target, expected] of [
    [terminal("app_terminal_1", { status: "stopped" }), /not available/],
    [terminal("app_terminal_1", { kind: "web" }), /not available/],
    [undefined, /not available/],
  ]) {
    assert.throws(
      () => buildTerminalResourceDispatchContext({
        instanceId,
        appSessions: target ? [target] : [],
        references: [reference()],
      }),
      (error) => error?.code === "AI_SESSION_REFERENCE_UNAVAILABLE" && expected.test(error.message),
    );
  }
  assert.throws(
    () => buildTerminalResourceDispatchContext({
      instanceId,
      appSessions: [terminal("app_terminal_1")],
      references: [reference("app_terminal_1", "ins_other")],
    }),
    (error) => error?.code === "AI_SESSION_REFERENCE_UNAVAILABLE" && /another instance/.test(error.message),
  );
});

test("Terminal dispatch marks total-context truncation without dropping included read commands", () => {
  const appSessions = Array.from({ length: 20 }, (_, index) => terminal(`app_terminal_${index}`, {
    title: `Terminal ${index} ${"z".repeat(500)}`,
    workspace: { cwd: `/workspace/${"w".repeat(1500)}/${index}` },
  }));
  const context = buildTerminalResourceDispatchContext({
    instanceId,
    appSessions,
    references: appSessions.map((session) => reference(session.id)),
  });

  assert.ok(context.length <= AI_SESSION_TERMINAL_DISPATCH_CONTEXT_MAX_LENGTH);
  assert.match(context, /more Terminal references? omitted by context limit/);
  const included = [...context.matchAll(/read: thctl app-session terminal ins_terminal_dispatch (app_terminal_\d+) --tail 200/g)];
  assert.ok(included.length > 0 && included.length < appSessions.length);
  assert.ok(included.every((match) => appSessions.some((session) => session.id === match[1])));
});

test("empty user text with only a Terminal reference dispatches provider-only context", async () => {
  const harness = createHarness();
  const session = harness.registry.start({
    agent: "test",
    providerSessionId: "provider_terminal_send",
    cwd: "/workspace",
    status: "idle",
    phase: "unknown",
  });
  try {
    await harness.controller.sendMessage(session.id, { message: "", references: [reference()] });
    assert.equal(harness.calls.length, 1);
    assert.equal(harness.calls[0].action, "send");
    assert.equal(harness.calls[0].input.message, "");
    assert.deepEqual(harness.calls[0].input.references, []);
    assert.match(harness.calls[0].input.providerMessage, /^\[Referenced resources - metadata only\]/);
    assert.match(harness.calls[0].input.providerMessage, /Terminal: Terminal app_terminal_1/);
  } finally {
    harness.close();
  }
});

test("steer resolves the current Terminal state at dispatch time", async () => {
  const harness = createHarness();
  const session = harness.registry.start({
    agent: "test",
    providerSessionId: "provider_terminal_steer",
    cwd: "/workspace",
    status: "running",
    phase: "thinking",
    activeTurnId: "turn_active",
  });
  try {
    harness.setAppSessions([terminal("app_terminal_1", {
      title: "renamed after queueing",
      workspace: { cwd: "/workspace/current" },
    })]);
    await harness.controller.steerMessage(session.id, { message: "Inspect this", references: [reference()] });
    assert.equal(harness.calls[0].action, "steer");
    assert.equal(harness.calls[0].input.message, "Inspect this");
    assert.match(harness.calls[0].input.providerMessage, /^Inspect this\n\n\[Referenced resources/);
    assert.match(harness.calls[0].input.providerMessage, /Terminal: renamed after queueing/);
    assert.match(harness.calls[0].input.providerMessage, /- cwd: \/workspace\/current/);
  } finally {
    harness.close();
  }
});

test("queued Terminal references fail retryably and resolve again on retry", async () => {
  const harness = createHarness();
  const session = harness.registry.start({
    agent: "test",
    providerSessionId: "provider_terminal_queue",
    cwd: "/workspace",
    status: "running",
    phase: "thinking",
  });
  try {
    const queued = await harness.controller.sendMessage(session.id, {
      message: "",
      mode: "queue",
      references: [reference()],
    });
    const queueId = queued.queueId;
    assert.equal(harness.registry.get(session.id).queue.items[0].message, "");
    assert.deepEqual(harness.registry.get(session.id).queue.items[0].references, [reference()]);

    harness.registry.patch(session.id, { status: "idle", phase: "unknown" });
    harness.setAppSessions([terminal("app_terminal_1", { status: "stopped" })]);
    await assert.rejects(
      () => harness.controller.sendNextQueuedMessage(session.id),
      (error) => error?.code === "AI_SESSION_REFERENCE_UNAVAILABLE",
    );
    let item = harness.registry.get(session.id).queue.items.find((entry) => entry.id === queueId);
    assert.equal(item.status, "failed");
    assert.match(item.error, /not available/);

    await harness.controller.retryQueuedMessage(session.id, queueId);
    item = harness.registry.get(session.id).queue.items.find((entry) => entry.id === queueId);
    assert.equal(item.status, "queued");

    harness.setAppSessions([terminal("app_terminal_1")]);
    const result = await harness.controller.sendNextQueuedMessage(session.id);
    assert.equal(result.queueId, queueId);
    assert.equal(harness.calls.length, 1);
    assert.equal(harness.calls[0].input.message, "");
    assert.match(harness.calls[0].input.providerMessage, /Terminal: Terminal app_terminal_1/);
    assert.equal(harness.registry.get(session.id).queue.pendingCount, 0);
  } finally {
    harness.close();
  }
});

test("Terminal dispatch rejects cross-instance and unavailable targets without calling the provider", async () => {
  const harness = createHarness();
  const session = harness.registry.start({
    agent: "test",
    providerSessionId: "provider_terminal_unavailable",
    cwd: "/workspace",
    status: "idle",
    phase: "unknown",
  });
  try {
    await assert.rejects(
      () => harness.controller.sendMessage(session.id, {
        message: "Inspect",
        references: [reference("app_terminal_1", "ins_other")],
      }),
      (error) => error?.code === "AI_SESSION_REFERENCE_UNAVAILABLE" && /another instance/.test(error.message),
    );
    harness.setAppSessions([terminal("app_terminal_1", { kind: "web" })]);
    await assert.rejects(
      () => harness.controller.sendMessage(session.id, { message: "Inspect", references: [reference()] }),
      (error) => error?.code === "AI_SESSION_REFERENCE_UNAVAILABLE",
    );
    assert.equal(harness.calls.length, 0);
  } finally {
    harness.close();
  }
});

test("Codex receives Terminal context as text without a native mention or visible message rewrite", async () => {
  const root = temporaryRoot();
  const registry = createAiSessionRegistry({ dir: path.join(root, "ai-sessions") });
  class FakeCodexClient extends EventEmitter {
    turns = [];
    async start() {}
    stop() {}
    async listLoadedThreadIds() { return ["thread_terminal_context"]; }
    async listSkills() { return { data: [] }; }
    async listPlugins() { return { marketplaces: [] }; }
    async listApps() { return { data: [] }; }
    async startTurn(threadId, message, inputs) {
      this.turns.push({ threadId, message, inputs });
      return { turnId: "turn_terminal_context" };
    }
  }
  const fake = new FakeCodexClient();
  const bridge = new CodexAppServerSessionBridge(registry, fake);
  const controller = new AiSessionController(registry, undefined, {
    instanceId,
    appSessions: () => [terminal("app_terminal_1")],
  });
  controller.register(bridge);
  const session = registry.start({
    agent: "codex",
    providerSessionId: "thread_terminal_context",
    cwd: "/workspace",
    status: "idle",
    phase: "unknown",
  });
  try {
    await controller.sendMessage(session.id, { message: "", references: [reference()] });
    assert.equal(fake.turns.length, 1);
    assert.match(fake.turns[0].message, /^\[Referenced resources - metadata only\]/);
    assert.match(fake.turns[0].message, /read: thctl app-session terminal ins_terminal_dispatch app_terminal_1 --tail 200/);
    assert.equal(fake.turns[0].inputs.length, 1);
    assert.equal(fake.turns[0].inputs[0].type, "text");
    assert.equal(fake.turns[0].inputs.some((input) => input.type === "mention"), false);
    const updated = registry.get(session.id);
    assert.doesNotMatch(updated.userPrompt || "", /Referenced resources/);
    assert.doesNotMatch(JSON.stringify(updated.turns || []), /Referenced resources/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

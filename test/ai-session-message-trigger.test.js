const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const ts = require("typescript");
const { registerWorkspaceRequire } = require("./workspace-require.js");

registerWorkspaceRequire();
require.extensions[".ts"] = (module, filename) => {
  const source = fs.readFileSync(filename, "utf8");
  const output = ts.transpileModule(source, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, esModuleInterop: true },
    fileName: filename,
  });
  module._compile(output.outputText, filename);
};

const { AiSessionController, acceptedAiSessionUserMessage } = require("../packages/ai-session-runtime/src/ai-session-control.ts");
const { createAiSessionRegistry } = require("../packages/ai-session-runtime/src/ai-session-registry.ts");
const { normalizeTurns, updateTurns } = require("../packages/ai-session-runtime/src/ai-session-turns.ts");

function userMessages(session) {
  return (session.turns || []).flatMap((turn) => turn.userMessages || []);
}

function expectedTriggerContext(trigger) {
  return [
    "[Trigger context - application metadata]",
    "This message was sent automatically by a TaskHandoff trigger.",
    `name: ${trigger.name}`,
    ...(trigger.triggerId ? [`trigger_id: ${trigger.triggerId}`] : []),
    `source: ${trigger.sourceType}`,
    ...(trigger.eventSummary
      ? ["event_summary: |", ...trigger.eventSummary.split("\n").map((line) => `  ${line}`)]
      : []),
    "[/Trigger context]",
  ].join("\n");
}

function expectedProviderMessage(trigger, message) {
  return `${expectedTriggerContext(trigger)}\n\n${message}`;
}

function registerProvider(registry, calls) {
  return {
    agent: "codex",
    async startMessage(session, input) {
      calls.push({ action: "send", input });
      const updated = registry.applyRealtimeEvent(session.id, {
        kind: "send-ack",
        activeTurnId: input.messageId,
        providerTurnId: input.messageId,
        userPrompt: input.message,
        userMessage: acceptedAiSessionUserMessage(input),
        source: "control",
      }) || session;
      return { session: updated, provider: "codex", action: "send", turnId: input.messageId, providerTurnId: input.messageId };
    },
    async steerMessage(session, input) {
      calls.push({ action: "steer", input });
      const updated = registry.applyRealtimeEvent(session.id, {
        kind: "user-message",
        activeTurnId: session.activeTurnId,
        providerTurnId: session.activeTurnId,
        userPrompt: input.message,
        userMessage: acceptedAiSessionUserMessage(input),
        source: "control",
      }) || session;
      return { session: updated, provider: "codex", action: "steer", turnId: updated.activeTurnId, providerTurnId: session.activeTurnId };
    },
    async interrupt(session) {
      return { session, provider: "codex", action: "interrupt" };
    },
  };
}

test("trigger snapshots survive direct send, queue persistence, steering, and queued delivery", async (context) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "task-handoff-message-trigger-"));
  context.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const sessionDir = path.join(dataDir, "ai-sessions");
  const registry = createAiSessionRegistry({ dir: sessionDir });
  const controller = new AiSessionController(registry);
  const calls = [];
  controller.register(registerProvider(registry, calls));

  const directTrigger = { name: "Direct watcher", triggerId: "stg_direct", sourceType: "manual", eventSummary: "Manual run" };
  const queuedTrigger = { name: "Queued watcher", triggerId: "stg_queued", sourceType: "file-change", eventSummary: "src/app.ts changed" };
  const deliveredTrigger = { name: "Script watcher", triggerId: "stg_delivered", sourceType: "script", eventSummary: "Script exited with code 0" };
  const session = registry.start({ agent: "codex", status: "idle", phase: "unknown" });

  await controller.sendMessage(session.id, { message: "Direct send", trigger: directTrigger });
  assert.deepEqual(calls[0].input.trigger, directTrigger);
  assert.equal(calls[0].input.message, "Direct send");
  assert.equal(calls[0].input.providerMessage, expectedProviderMessage(directTrigger, "Direct send"));
  assert.equal(userMessages(registry.get(session.id))[0].text, "Direct send");
  assert.deepEqual(userMessages(registry.get(session.id))[0].trigger, directTrigger);

  const queued = await controller.sendMessage(session.id, { message: "Queued send", trigger: queuedTrigger });
  assert.equal(queued.action, "queue");
  assert.deepEqual(registry.get(session.id).queue.items[0].trigger, queuedTrigger);

  const reopened = createAiSessionRegistry({ dir: sessionDir });
  assert.deepEqual(reopened.get(session.id).queue.items[0].trigger, queuedTrigger);

  await controller.steerQueuedMessage(session.id, queued.queueId);
  assert.equal(calls.at(-1).action, "steer");
  assert.deepEqual(calls.at(-1).input.trigger, queuedTrigger);
  assert.equal(calls.at(-1).input.message, "Queued send");
  assert.equal(calls.at(-1).input.providerMessage, expectedProviderMessage(queuedTrigger, "Queued send"));
  assert.equal(userMessages(registry.get(session.id)).at(-1).text, "Queued send");
  assert.deepEqual(userMessages(registry.get(session.id)).at(-1).trigger, queuedTrigger);
  assert.deepEqual(registry.get(session.id).queue.items, []);

  const delivered = await controller.sendMessage(session.id, { message: "Deliver next", trigger: deliveredTrigger });
  assert.equal(delivered.action, "queue");
  const current = registry.get(session.id);
  registry.applyRealtimeEvent(session.id, { kind: "turn-completed", activeTurnId: current.activeTurnId, text: "Done" });
  await controller.sendNextQueuedMessage(session.id);

  assert.equal(calls.at(-1).action, "send");
  assert.deepEqual(calls.at(-1).input.trigger, deliveredTrigger);
  assert.equal(calls.at(-1).input.message, "Deliver next");
  assert.equal(calls.at(-1).input.providerMessage, expectedProviderMessage(deliveredTrigger, "Deliver next"));
  assert.equal(userMessages(registry.get(session.id)).at(-1).text, "Deliver next");
  assert.deepEqual(userMessages(registry.get(session.id)).at(-1).trigger, deliveredTrigger);
});

test("provider dispatch composes trigger metadata with resource context without rewriting user text", async (context) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "task-handoff-message-trigger-resources-"));
  context.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const registry = createAiSessionRegistry({ dir: path.join(dataDir, "ai-sessions") });
  const instanceId = "ins_0000000000001";
  const appSession = {
    kind: "tty",
    id: "app_0000000000001",
    appId: "terminal",
    title: "Build",
    status: "running",
    workspace: { cwd: "/workspace" },
  };
  const controller = new AiSessionController(registry, undefined, {
    instanceId,
    appSessions: () => [appSession],
  });
  const calls = [];
  controller.register({
    agent: "codex",
    async startMessage(session, input) {
      calls.push(input);
      return { session, provider: "codex", action: "send" };
    },
    async interrupt(session) { return { session, provider: "codex", action: "interrupt" }; },
  });
  const trigger = {
    name: "Change watcher",
    triggerId: "stg_0000000000001",
    sourceType: "file-change",
    eventSummary: "Changed files:\nsrc/app.ts",
  };
  const session = registry.start({ agent: "codex", status: "idle", phase: "unknown" });
  await controller.sendMessage(session.id, {
    message: "Inspect terminal",
    trigger,
    references: [{ kind: "terminal", name: "Build", path: `terminal://${instanceId}/app_0000000000001` }],
  });

  assert.equal(calls.length, 1);
  assert.equal(calls[0].message, "Inspect terminal");
  assert.deepEqual(calls[0].references, []);
  assert.equal(calls[0].providerMessage.startsWith(`${expectedTriggerContext(trigger)}\n\nInspect terminal\n\n[Referenced resources - metadata only]\n`), true);
  assert.equal(calls[0].providerMessage.includes("Terminal: Build"), true);
});

test("idempotent send fingerprints include the trigger snapshot", async (context) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "task-handoff-message-trigger-fingerprint-"));
  context.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const registry = createAiSessionRegistry({ dir: path.join(dataDir, "ai-sessions") });
  const controller = new AiSessionController(registry);
  const calls = [];
  controller.register({
    agent: "codex",
    async startMessage(session, input) {
      calls.push(input);
      return { session, provider: "codex", action: "send" };
    },
    async interrupt(session) { return { session, provider: "codex", action: "interrupt" }; },
  });
  const session = registry.start({ agent: "codex", status: "idle", phase: "unknown" });
  const input = {
    message: "Same text",
    clientRequestId: "trigger-fingerprint",
    trigger: { name: "Watcher", triggerId: "stg_fingerprint", sourceType: "schedule", eventSummary: "At 09:00" },
  };

  const first = await controller.sendMessage(session.id, input);
  const repeated = await controller.sendMessage(session.id, input);
  assert.deepEqual(repeated, first);
  assert.equal(calls.length, 1);

  await assert.rejects(
    () => controller.sendMessage(session.id, {
      ...input,
      trigger: { ...input.trigger, eventSummary: "At 10:00" },
    }),
    (error) => error.code === "AI_SESSION_SEND_REQUEST_CONFLICT" && error.statusCode === 409,
  );
  await assert.rejects(
    () => controller.sendMessage(session.id, {
      ...input,
      trigger: { ...input.trigger, triggerId: "stg_other" },
    }),
    (error) => error.code === "AI_SESSION_SEND_REQUEST_CONFLICT" && error.statusCode === 409,
  );
  assert.equal(calls.length, 1);
});

test("user message merges keep sending-time trigger snapshots over transcript copies", () => {
  const trigger = { name: "Watcher", triggerId: "stg_merge", sourceType: "script", eventSummary: "done" };
  const normalized = normalizeTurns([{
    id: "turn-1",
    status: "running",
    userMessages: [
      { id: "message-1", text: "Hello", attachments: [], trigger },
      { id: "message-1", text: "Hello", attachments: [{ id: "attachment-1", kind: "image", name: "screen.png", mime: "image/png", size: 1, contentState: "available" }] },
    ],
  }]);
  assert.deepEqual(normalized[0].userMessages[0].trigger, trigger);

  const resumed = updateTurns(
    normalized,
    { activeTurnId: "turn-1", userMessage: { id: "message-1", text: "Hello", attachments: [] } },
    "2026-12-17T00:00:01.000Z",
  );
  assert.deepEqual(resumed[0].userMessages[0].trigger, trigger);
});

test("session summaries keep the retained trigger prompt when the provider echoes injected context", async (context) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "task-handoff-message-trigger-summary-"));
  context.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const registry = createAiSessionRegistry({ dir: path.join(dataDir, "ai-sessions") });
  const controller = new AiSessionController(registry);
  const calls = [];
  controller.register(registerProvider(registry, calls));
  const trigger = { name: "Watcher", triggerId: "stg_summary", sourceType: "manual", eventSummary: "Echo test" };
  const session = registry.start({ agent: "codex", status: "idle", phase: "unknown" });

  await controller.sendMessage(session.id, { message: "请只回复：TRIGGER_OK", trigger });
  const sent = calls.at(-1).input;
  const turn = registry.get(session.id).turns.at(-1);
  registry.patch(session.id, {
    status: "idle",
    turns: [{
      id: turn.id,
      providerTurnId: turn.providerTurnId,
      source: "realtime",
      sourcePriority: 80,
      status: "completed",
      phase: "unknown",
      userPrompt: sent.providerMessage,
      summary: "TRIGGER_OK",
      lastMessage: "TRIGGER_OK",
    }],
  });

  const echoed = registry.get(session.id);
  assert.equal(echoed.turns.at(-1).userPrompt, sent.providerMessage);
  assert.equal(echoed.turns.at(-1).userMessages[0].text, "请只回复：TRIGGER_OK");
  assert.deepEqual(echoed.turns.at(-1).userMessages[0].trigger, trigger);
  assert.equal(registry.snapshot().sessions.find((entry) => entry.id === session.id)?.userPrompt, "请只回复：TRIGGER_OK");
});

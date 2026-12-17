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

  const directTrigger = { name: "Direct watcher", sourceType: "manual", eventSummary: "Manual run" };
  const queuedTrigger = { name: "Queued watcher", sourceType: "file-change", eventSummary: "src/app.ts changed" };
  const deliveredTrigger = { name: "Script watcher", sourceType: "script", eventSummary: "Script exited with code 0" };
  const session = registry.start({ agent: "codex", status: "idle", phase: "unknown" });

  await controller.sendMessage(session.id, { message: "Direct send", trigger: directTrigger });
  assert.deepEqual(calls[0].input.trigger, directTrigger);
  assert.deepEqual(userMessages(registry.get(session.id))[0].trigger, directTrigger);

  const queued = await controller.sendMessage(session.id, { message: "Queued send", trigger: queuedTrigger });
  assert.equal(queued.action, "queue");
  assert.deepEqual(registry.get(session.id).queue.items[0].trigger, queuedTrigger);

  const reopened = createAiSessionRegistry({ dir: sessionDir });
  assert.deepEqual(reopened.get(session.id).queue.items[0].trigger, queuedTrigger);

  await controller.steerQueuedMessage(session.id, queued.queueId);
  assert.equal(calls.at(-1).action, "steer");
  assert.deepEqual(calls.at(-1).input.trigger, queuedTrigger);
  assert.deepEqual(userMessages(registry.get(session.id)).at(-1).trigger, queuedTrigger);
  assert.deepEqual(registry.get(session.id).queue.items, []);

  const delivered = await controller.sendMessage(session.id, { message: "Deliver next", trigger: deliveredTrigger });
  assert.equal(delivered.action, "queue");
  const current = registry.get(session.id);
  registry.applyRealtimeEvent(session.id, { kind: "turn-completed", activeTurnId: current.activeTurnId, text: "Done" });
  await controller.sendNextQueuedMessage(session.id);

  assert.equal(calls.at(-1).action, "send");
  assert.deepEqual(calls.at(-1).input.trigger, deliveredTrigger);
  assert.deepEqual(userMessages(registry.get(session.id)).at(-1).trigger, deliveredTrigger);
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
    trigger: { name: "Watcher", sourceType: "schedule", eventSummary: "At 09:00" },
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
  assert.equal(calls.length, 1);
});

test("user message merges keep sending-time trigger snapshots over transcript copies", () => {
  const trigger = { name: "Watcher", sourceType: "script", eventSummary: "done" };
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

const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { Readable } = require("node:stream");
const test = require("node:test");
const ts = require("typescript");
const writeFileAtomic = require("write-file-atomic");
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

const { AiSessionController } = require("../packages/ai-session-runtime/src/ai-session-control.ts");
const { AiSessionConversationAttachmentStore } = require("../packages/ai-session-runtime/src/ai-session-conversation-attachment-store.ts");
const { AiSessionCreateCoordinator } = require("../packages/ai-session-runtime/src/ai-session-create.ts");
const { AiSessionForkCoordinator } = require("../packages/ai-session-runtime/src/ai-session-fork.ts");
const { AiSessionCloseCoordinator } = require("../packages/ai-session-runtime/src/ai-session-close.ts");
const { AiSessionHistoryStore } = require("../packages/ai-session-runtime/src/ai-session-history-store.ts");
const { AiSessionOpenAppCoordinator } = require("../packages/ai-session-runtime/src/ai-session-open-app.ts");
const { createAiSessionRegistry } = require("../packages/ai-session-runtime/src/ai-session-registry.ts");
const { CodexAppServerSessionBridge } = require("../packages/ai-session-runtime/src/codex-app-server.ts");
const {
  CodexAppServerClient,
  CodexAppServerRpcError,
  codexThreadForkCapabilities,
} = require("../packages/ai-session-runtime/src/codex-app-server/client/client.ts");

function runtime() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "task-handoff-ai-create-"));
  const registry = createAiSessionRegistry({ dir: root });
  const controller = new AiSessionController(registry);
  return { registry, controller };
}

test("AI session create coordinator deduplicates a request through its first provider turn", async () => {
  const { registry, controller } = runtime();
  let creates = 0;
  let turns = 0;
  let release;
  controller.register({
    agent: "codex",
    async createSession({ cwd }) {
      creates += 1;
      return { providerSessionId: "thread-direct", cwd, creationSource: "ai-session" };
    },
    async startMessage(session, input) {
      turns += 1;
      await new Promise((resolve) => { release = resolve; });
      return { session, provider: "codex", action: "send" };
    },
    async interrupt(session) { return { session, provider: "codex", action: "interrupt" }; },
  });
  const coordinator = new AiSessionCreateCoordinator({ registry, controller });
  const input = { agent: "codex", cwd: "/workspace", cwdFolderId: "folder-project", message: "Start", clientRequestId: "create-1" };
  const first = coordinator.create(input);
  const second = coordinator.create(input);
  assert.throws(
    () => coordinator.create({ ...input, message: "Different input" }),
    (error) => error.code === "AI_SESSION_CREATE_REQUEST_CONFLICT" && error.statusCode === 409,
  );
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(creates, 1);
  assert.equal(turns, 1);
  release();
  const [created, concurrent] = await Promise.all([first, second]);
  assert.deepEqual(concurrent, created);
  assert.equal(registry.get(created.aiSessionId).creationSource, "ai-session");
  assert.equal(registry.get(created.aiSessionId).appSessionId, undefined);
  assert.equal(registry.get(created.aiSessionId).cwdFolderId, "folder-project");
  assert.equal((await coordinator.create(input)).disposition, "already-created");
  assert.throws(
    () => coordinator.create({ ...input, cwd: "/different-workspace" }),
    (error) => error.code === "AI_SESSION_CREATE_REQUEST_CONFLICT" && error.statusCode === 409,
  );
  assert.equal(creates, 1);
});

test("AI session provider inputs preserve omitted and explicitly empty Story tool policies", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "task-handoff-ai-create-story-policy-"));
  const registry = createAiSessionRegistry({ dir: root });
  const resolved = [];
  const controller = new AiSessionController(registry, async (session) => {
    resolved.push(session.storyId);
    return [];
  });
  const creates = [];
  const turns = [];
  controller.register({
    agent: "opencode",
    async createSession(input) {
      creates.push(input);
      return { providerSessionId: `session-${creates.length}`, cwd: input.cwd, creationSource: "ai-session" };
    },
    async startMessage(session, input) {
      turns.push(input);
      return { session, provider: "opencode", action: "send" };
    },
    async interrupt(session) { return { session, provider: "opencode", action: "interrupt" }; },
  });
  const coordinator = new AiSessionCreateCoordinator({
    registry,
    controller,
    resolveStoryAgentTools: async () => [],
  });

  await coordinator.create({ agent: "opencode", cwd: "/workspace/plain", message: "Plain", clientRequestId: "plain" });
  await coordinator.create({ agent: "opencode", cwd: "/workspace/story", message: "Story", storyId: "story_1", clientRequestId: "story" });

  assert.deepEqual(creates[0].storyAgentTools, []);
  assert.deepEqual(turns[0].storyAgentTools, []);
  assert.deepEqual(creates[1].storyAgentTools, []);
  assert.deepEqual(turns[1].storyAgentTools, []);
  assert.deepEqual(resolved, [undefined, "story_1"]);
});

test("AI session creation timings correlate stages without logging prompt or credentials", async () => {
  const { registry, controller } = runtime();
  const timings = [];
  controller.register({
    agent: "codex",
    async createSession({ cwd }) { return { providerSessionId: "thread-timed", cwd, creationSource: "ai-session" }; },
    async startMessage(session) { return { session, provider: "codex", action: "send" }; },
    async interrupt(session) { return { session, provider: "codex", action: "interrupt" }; },
  });
  const coordinator = new AiSessionCreateCoordinator({ registry, controller, onTiming: (timing) => timings.push(timing) });
  const input = { agent: "codex", cwd: "/workspace/private", message: "private prompt", clientRequestId: "timed-create" };
  const created = await coordinator.create(input);
  assert.equal(created.disposition, "created");
  assert.deepEqual(timings.map((entry) => entry.stage), ["ensure-provider", "story-agent-tools", "provider-create", "first-turn", "persist-operation", "total"]);
  assert.ok(timings.every((entry) => entry.clientRequestId === input.clientRequestId && entry.outcome === "completed" && Number.isFinite(entry.durationMs) && entry.durationMs >= 0));
  assert.ok(timings.every((entry) => !Object.hasOwn(entry, "errorCode") && !Object.hasOwn(entry, "errorMessage")));
  assert.doesNotMatch(JSON.stringify(timings), /private/);
  const count = timings.length;
  assert.equal((await coordinator.create(input)).disposition, "already-created");
  assert.equal(timings.length, count);
});

test("creation timing records failures and a broken timing sink cannot replace the original error", async () => {
  const { registry, controller } = runtime();
  const timings = [];
  const failure = Object.assign(new Error("provider unavailable"), { code: "AI_SESSION_CONTROL_NOT_CONNECTED", statusCode: 503 });
  const coordinator = new AiSessionCreateCoordinator({
    registry,
    controller,
    ensureProvider: () => { throw failure; },
    onTiming: (timing) => { timings.push(timing); throw new Error("logger unavailable"); },
  });
  await assert.rejects(coordinator.create({ agent: "codex", cwd: "/workspace", message: "test", clientRequestId: "timed-failure" }), (error) => error === failure);
  assert.deepEqual(timings.map((entry) => [entry.stage, entry.outcome]), [["ensure-provider", "failed"], ["total", "failed"]]);
  // A failed stage carries the failure identity so the timing line is diagnosable
  // without a second investigation into the provider logs.
  assert.equal(timings[0].errorCode, "AI_SESSION_CONTROL_NOT_CONNECTED");
  assert.equal(timings[0].errorMessage, "provider unavailable");
  assert.equal(timings[0].errorStatusCode, 503);
  assert.equal(timings[1].errorCode, "AI_SESSION_CONTROL_NOT_CONNECTED");
});

test("AI session create coordinator restores committed request identity after restart", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ai-session-create-store-"));
  const operationStorePath = path.join(root, "operations.json");
  const registry = createAiSessionRegistry({ dir: path.join(root, "sessions") });
  const controller = new AiSessionController(registry);
  let creates = 0;
  controller.register({
    id: "codex-restart",
    agent: "codex",
    async createSession(input) {
      creates += 1;
      return { providerSessionId: "provider-restart", cwd: input.cwd, creationSource: "ai-session" };
    },
    async startMessage() {},
  });
  const input = { agent: "codex", cwd: root, message: "Persist this turn.", clientRequestId: "request-restart" };
  const first = await new AiSessionCreateCoordinator({ registry, controller, operationStorePath }).create(input);
  const restored = await new AiSessionCreateCoordinator({ registry, controller, operationStorePath }).create(input);
  assert.equal(creates, 1);
  assert.equal(restored.disposition, "already-created");
  assert.equal(restored.aiSessionId, first.aiSessionId);
  assert.equal(restored.providerSessionId, first.providerSessionId);
});

test("AI session create coordinator removes the projection and provider thread when the first turn fails", async () => {
  const { registry, controller } = runtime();
  const deleted = [];
  const diagnostics = [];
  controller.register({
    agent: "codex",
    async createSession({ cwd }) { return { providerSessionId: "thread-failed", cwd, creationSource: "ai-session" }; },
    async startMessage() { throw new Error("turn/start failed"); },
    async deleteSession(id) { deleted.push(id); },
    async interrupt(session) { return { session, provider: "codex", action: "interrupt" }; },
  });
  const coordinator = new AiSessionCreateCoordinator({ registry, controller, onDiagnostic: (entry) => diagnostics.push(entry) });
  await assert.rejects(
    coordinator.create({ agent: "codex", cwd: "/workspace", message: "Start", clientRequestId: "create-failed" }),
    (error) => error.code === "AI_SESSION_MATERIALIZATION_FAILED",
  );
  assert.deepEqual(deleted, ["thread-failed"]);
  assert.deepEqual(registry.all(), []);
  assert.equal(diagnostics[0].providerSessionId, "thread-failed");
});

test("AI session create keeps the original storage error when compensation also fails", async () => {
  const { registry, controller } = runtime();
  const diagnostics = [];
  let deletes = 0;
  controller.register({
    agent: "codex",
    async createSession({ cwd }) { return { providerSessionId: "thread-compensation-storage", cwd, creationSource: "ai-session" }; },
    async startMessage(session) {
      const originalWrite = writeFileAtomic.sync;
      writeFileAtomic.sync = () => {
        throw Object.assign(new Error("no space left on device"), { code: "ENOSPC" });
      };
      try {
        registry.applyRealtimeEvent(session.id, { kind: "assistant-message", text: "Not persisted" }, { persistence: "strict" });
      } finally {
        writeFileAtomic.sync = originalWrite;
      }
      throw new Error("expected strict persistence failure");
    },
    async deleteSession() {
      deletes += 1;
      throw new Error("provider cleanup failed");
    },
  });
  const originalDiscard = registry.discard;
  registry.discard = () => {
    throw Object.assign(new Error("cleanup has no space"), { code: "ENOSPC" });
  };
  try {
    const coordinator = new AiSessionCreateCoordinator({ registry, controller, onDiagnostic: (entry) => diagnostics.push(entry) });
    await assert.rejects(
      coordinator.create({ agent: "codex", cwd: "/workspace", message: "Start", clientRequestId: "create-compensation-storage" }),
      (error) => error.code === "AI_SESSION_STORAGE_FULL" && error.statusCode === 507,
    );
  } finally {
    registry.discard = originalDiscard;
  }
  assert.equal(deletes, 1);
  assert.equal(diagnostics[0].cleanupFailures.length, 2);
});

test("AI session create retries the same uploaded attachment after first-turn compensation", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "task-handoff-ai-create-attachment-retry-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const conversationAttachments = new AiSessionConversationAttachmentStore({ dataDir: root });
  const registry = createAiSessionRegistry({
    dir: path.join(root, "sessions"),
    conversationAttachments,
  });
  const controller = new AiSessionController(registry);
  let creates = 0;
  let starts = 0;
  controller.register({
    agent: "codex",
    async createSession({ cwd }) {
      creates += 1;
      return { providerSessionId: `thread-attachment-retry-${creates}`, cwd, creationSource: "ai-session" };
    },
    async startMessage(_session, input) {
      starts += 1;
      assert.equal(fs.readFileSync(input.attachments[0].retainedPath, "utf8"), "retry");
      if (starts === 1) throw new Error("first turn failed");
    },
    async deleteSession() {},
  });
  const draft = await conversationAttachments.createDraft({
    scopeType: "create-request",
    scopeId: "create-attachment-retry",
    kind: "file",
    name: "retry.txt",
    mime: "text/plain",
    size: 5,
    source: Readable.from(["retry"]),
  });
  const coordinator = new AiSessionCreateCoordinator({ registry, controller });
  const input = {
    agent: "codex",
    cwd: root,
    message: "Retry with the same attachment",
    clientRequestId: "create-attachment-retry",
    draftAttachmentIds: [draft.id],
    draftScopeType: "create-request",
    draftScopeId: "create-attachment-retry",
  };

  await assert.rejects(coordinator.create(input), { code: "AI_SESSION_MATERIALIZATION_FAILED" });
  const result = await coordinator.create(input);
  assert.equal(result.disposition, "created");
  assert.equal(creates, 2);
  assert.equal(starts, 2);
});

test("AI session queue preserves staged upload ownership until automatic dequeue", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "task-handoff-ai-queue-attachment-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const workspace = path.join(root, "workspace");
  fs.mkdirSync(workspace);
  const conversationAttachments = new AiSessionConversationAttachmentStore({ dataDir: root });
  const registry = createAiSessionRegistry({
    dir: path.join(root, "sessions"),
    conversationAttachments,
  });
  const controller = new AiSessionController(registry);
  const starts = [];
  controller.register({
    agent: "codex",
    async startMessage(_session, input) {
      starts.push(input);
      assert.equal(fs.readFileSync(input.attachments[0].retainedPath, "utf8"), "image");
      return { turnId: "turn-queued-attachment" };
    },
  });
  const session = registry.start({
    agent: "codex",
    cwd: workspace,
    activeTurnId: "turn-running",
    status: "running",
    phase: "thinking",
  });
  const draft = await conversationAttachments.createDraft({
    scopeType: "session",
    scopeId: session.id,
    kind: "image",
    name: "pasted.png",
    mime: "image/png",
    size: 5,
    source: Readable.from(["image"]),
  });

  const queued = await controller.sendMessage(session.id, {
    message: "Inspect the pasted image",
    draftAttachmentIds: [draft.id],
    draftScopeType: "session",
    draftScopeId: session.id,
  });
  assert.equal(registry.get(session.id).queue.items[0].messageId, queued.session.queue.items[0].messageId);

  // Compatibility for v0.0.21: affected queue snapshots omitted messageId.
  const persisted = JSON.parse(fs.readFileSync(registry.sessionPath(session.id), "utf8"));
  delete persisted.queue.items[0].messageId;
  fs.writeFileSync(registry.sessionPath(session.id), `${JSON.stringify(persisted, null, 2)}\n`);
  const restoredRegistry = createAiSessionRegistry({
    dir: path.join(root, "sessions"),
    conversationAttachments,
  });
  const restoredController = new AiSessionController(restoredRegistry);
  restoredController.register({
    agent: "codex",
    async startMessage(_session, input) {
      starts.push(input);
      assert.equal(fs.readFileSync(input.attachments[0].retainedPath, "utf8"), "image");
      return { turnId: "turn-queued-attachment" };
    },
  });
  assert.equal(restoredRegistry.get(session.id).queue.items[0].messageId, undefined);

  restoredRegistry.complete(session.id, "Done");
  await restoredController.sendNextQueuedMessage(session.id);

  assert.equal(starts.length, 1);
  assert.equal(starts[0].messageId, queued.session.queue.items[0].messageId);
  assert.deepEqual(restoredRegistry.get(session.id).queue.items, []);
});

test("AI session queue retains staged uploads across a failed automatic dispatch and retry", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "task-handoff-ai-queue-attachment-retry-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const workspace = path.join(root, "workspace");
  fs.mkdirSync(workspace);
  const conversationAttachments = new AiSessionConversationAttachmentStore({ dataDir: root });
  const registry = createAiSessionRegistry({
    dir: path.join(root, "sessions"),
    conversationAttachments,
  });
  const controller = new AiSessionController(registry);
  const starts = [];
  controller.register({
    agent: "codex",
    async startMessage(_session, input) {
      starts.push(input);
      assert.equal(fs.readFileSync(input.attachments[0].retainedPath, "utf8"), "retry");
      if (starts.length === 1) throw new Error("transient provider failure");
      return { turnId: "turn-queued-attachment-retry" };
    },
  });
  const session = registry.start({
    agent: "codex",
    cwd: workspace,
    activeTurnId: "turn-running",
    status: "running",
    phase: "thinking",
  });
  const draft = await conversationAttachments.createDraft({
    scopeType: "session",
    scopeId: session.id,
    kind: "file",
    name: "retry.txt",
    mime: "text/plain",
    size: 5,
    source: Readable.from(["retry"]),
  });
  const queued = await controller.sendMessage(session.id, {
    message: "Retry the queued attachment",
    draftAttachmentIds: [draft.id],
    draftScopeType: "session",
    draftScopeId: session.id,
  });

  registry.complete(session.id, "Done");
  await assert.rejects(controller.sendNextQueuedMessage(session.id), /transient provider failure/);
  assert.equal(registry.get(session.id).queue.items[0].status, "failed");

  await controller.retryQueuedMessage(session.id, queued.session.queue.items[0].id);
  await controller.sendNextQueuedMessage(session.id);

  assert.equal(starts.length, 2);
  assert.equal(starts[1].attachments[0].id, draft.id);
  assert.deepEqual(registry.get(session.id).queue.items, []);
});

test("AI session queue reclaims restored upload drafts after a process restart", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "task-handoff-ai-queue-attachment-restart-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const workspace = path.join(root, "workspace");
  fs.mkdirSync(workspace);
  const firstAttachments = new AiSessionConversationAttachmentStore({ dataDir: root });
  const firstRegistry = createAiSessionRegistry({
    dir: path.join(root, "sessions"),
    conversationAttachments: firstAttachments,
  });
  const firstController = new AiSessionController(firstRegistry);
  const session = firstRegistry.start({
    agent: "codex",
    cwd: workspace,
    activeTurnId: "turn-running",
    status: "running",
    phase: "thinking",
  });
  const draft = await firstAttachments.createDraft({
    scopeType: "session",
    scopeId: session.id,
    kind: "file",
    name: "restart.txt",
    mime: "text/plain",
    size: 7,
    source: Readable.from(["restart"]),
  });
  await firstController.sendMessage(session.id, {
    message: "Dispatch after restart",
    draftAttachmentIds: [draft.id],
    draftScopeType: "session",
    draftScopeId: session.id,
  });

  const restoredAttachments = new AiSessionConversationAttachmentStore({ dataDir: root });
  const restoredRegistry = createAiSessionRegistry({
    dir: path.join(root, "sessions"),
    conversationAttachments: restoredAttachments,
  });
  const restoredController = new AiSessionController(restoredRegistry);
  const starts = [];
  restoredController.register({
    agent: "codex",
    async startMessage(_session, input) {
      starts.push(input);
      assert.equal(fs.readFileSync(input.attachments[0].retainedPath, "utf8"), "restart");
      return { turnId: "turn-after-restart" };
    },
  });

  assert.equal(restoredAttachments.cancelDraft("session", session.id, draft.id), false);
  restoredRegistry.complete(session.id, "Done");
  await restoredController.sendNextQueuedMessage(session.id);
  assert.equal(starts.length, 1);
  assert.deepEqual(restoredRegistry.get(session.id).queue.items, []);
});

test("AI session Fork creates an independent Direct session and deduplicates the request", async () => {
  const { registry, controller } = runtime();
  const source = registry.applyAdapterSnapshot({
    agent: "codex",
    appId: "codex-app-server",
    appSessionId: "shared-runtime",
    providerSessionId: "thread-source",
    cwd: "/workspace",
    cwdFolderId: "folder-project",
    title: "Source title",
    actions: { send: true, fork: true },
    status: "idle",
  });
  const calls = [];
  controller.register({
    agent: "codex",
    async forkSession(input) {
      calls.push(input);
      const providerSessionId = `thread-fork-${calls.length}`;
      const lineage = { kind: "fork", parentProviderSessionId: input.source.providerSessionId, ...(input.throughTurnId ? { throughTurnId: input.throughTurnId } : {}) };
      registry.applyAdapterSnapshot({
        agent: "codex",
        creationSource: "ai-session",
        appId: "codex-app-server",
        providerSessionId,
        cwd: input.cwd,
        title: "Fork provider title",
        lineage,
        actions: { send: true, fork: true },
        status: "idle",
      });
      return { providerSessionId, cwd: input.cwd || input.source.cwd, creationSource: "ai-session", lineage };
    },
    async interrupt(session) { return { session, provider: "codex", action: "interrupt" }; },
  });
  const coordinator = new AiSessionForkCoordinator({ registry, controller });
  const input = { clientRequestId: "fork-1", workspace: { mode: "current" } };
  const first = await coordinator.fork(source.id, input);
  const repeated = await coordinator.fork(source.id, input);

  assert.equal(first.disposition, "created");
  assert.equal(repeated.disposition, "already-created");
  assert.equal(calls.length, 1);
  assert.equal(calls[0].cwd, undefined);
  assert.equal(calls[0].providerThroughTurnId, undefined);
  assert.equal(registry.get(first.aiSessionId).appSessionId, undefined);
  assert.equal(registry.get(first.aiSessionId).cwdFolderId, "folder-project");
  assert.equal(registry.get(first.aiSessionId).title, "Source title");
  assert.deepEqual(registry.get(first.aiSessionId).lineage, { kind: "fork", parentProviderSessionId: "thread-source" });
  assert.equal(registry.get(source.id).providerSessionId, "thread-source");
  assert.throws(
    () => coordinator.fork(source.id, { ...input, workspace: { mode: "managed-worktree" } }),
    (error) => error.code === "AI_SESSION_FORK_IDEMPOTENCY_CONFLICT",
  );
});

test("AI session Fork persists completed idempotency and creates independent branches for new request ids", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ai-session-fork-store-"));
  const operationStorePath = path.join(root, "operations.json");
  const registry = createAiSessionRegistry({ dir: path.join(root, "sessions") });
  const controller = new AiSessionController(registry);
  const source = registry.applyAdapterSnapshot({
    agent: "codex",
    providerSessionId: "thread-fork-source",
    cwd: root,
    actions: { fork: true },
    status: "idle",
  });
  let calls = 0;
  controller.register({
    agent: "codex",
    async forkSession(input) {
      calls += 1;
      const providerSessionId = `thread-persisted-fork-${calls}`;
      registry.applyAdapterSnapshot({
        agent: "codex",
        creationSource: "ai-session",
        providerSessionId,
        cwd: input.cwd || input.source.cwd,
        lineage: { kind: "fork", parentProviderSessionId: input.source.providerSessionId },
        status: "idle",
      });
      return { providerSessionId, cwd: input.cwd || input.source.cwd, creationSource: "ai-session" };
    },
    async interrupt(session) { return { session, provider: "codex", action: "interrupt" }; },
  });
  const coordinator = new AiSessionForkCoordinator({ registry, controller, operationStorePath });
  const input = { clientRequestId: "fork-persisted", workspace: { mode: "current" } };
  const [first, concurrent] = await Promise.all([coordinator.fork(source.id, input), coordinator.fork(source.id, input)]);
  const restored = await new AiSessionForkCoordinator({ registry, controller, operationStorePath }).fork(source.id, input);
  const independent = await coordinator.fork(source.id, { ...input, clientRequestId: "fork-independent" });

  assert.deepEqual(concurrent, first);
  assert.equal(restored.disposition, "already-created");
  assert.equal(restored.aiSessionId, first.aiSessionId);
  assert.notEqual(independent.aiSessionId, first.aiSessionId);
  assert.notEqual(independent.providerSessionId, first.providerSessionId);
  assert.equal(calls, 2);
});

test("AI session Fork resumes a provider-created saga stage through provider discovery", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ai-session-fork-provider-stage-"));
  const operationStorePath = path.join(root, "operations.json");
  const registry = createAiSessionRegistry({ dir: path.join(root, "sessions") });
  const controller = new AiSessionController(registry);
  const source = registry.applyAdapterSnapshot({
    agent: "codex",
    providerSessionId: "thread-stage-source",
    cwd: root,
    actions: { fork: true },
    status: "idle",
  });
  const input = { clientRequestId: "fork-provider-stage", workspace: { mode: "current" } };
  const crypto = require("node:crypto");
  const fingerprint = crypto.createHash("sha256").update(JSON.stringify({ clientRequestId: input.clientRequestId, sourceSessionId: source.id, workspace: input.workspace })).digest("hex");
  fs.writeFileSync(operationStorePath, JSON.stringify({ version: 1, operations: [{
    clientRequestId: input.clientRequestId,
    fingerprint,
    sourceSessionId: source.id,
    input,
    stage: "provider-created",
    cwd: root,
    providerSessionId: "thread-stage-fork",
  }] }));
  let reads = 0;
  controller.register({
    agent: "codex",
    async readSession(providerSessionId) {
      reads += 1;
      registry.applyAdapterSnapshot({
        agent: "codex",
        creationSource: "ai-session",
        providerSessionId,
        cwd: root,
        lineage: { kind: "fork", parentProviderSessionId: "thread-stage-source" },
        status: "idle",
      });
    },
    async forkSession() { throw new Error("restored provider stage must not fork again"); },
    async interrupt(session) { return { session, provider: "codex", action: "interrupt" }; },
  });

  const result = await new AiSessionForkCoordinator({ registry, controller, operationStorePath }).fork(source.id, input);
  assert.equal(reads, 1);
  assert.equal(result.providerSessionId, "thread-stage-fork");
  assert.equal(result.creationSource, "ai-session");
});

test("AI session Fork sanitizes restored saga records before using internal identities", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ai-session-fork-invalid-store-"));
  const operationStorePath = path.join(root, "operations.json");
  const registry = createAiSessionRegistry({ dir: path.join(root, "sessions") });
  const controller = new AiSessionController(registry);
  const source = registry.applyAdapterSnapshot({
    agent: "codex",
    providerSessionId: "thread-invalid-store-source",
    cwd: root,
    actions: { fork: true },
    status: "idle",
  });
  const input = { clientRequestId: "fork-invalid-store", workspace: { mode: "current" } };
  const fingerprint = require("node:crypto").createHash("sha256")
    .update(JSON.stringify({ clientRequestId: input.clientRequestId, sourceSessionId: source.id, workspace: input.workspace }))
    .digest("hex");
  fs.writeFileSync(operationStorePath, JSON.stringify({ version: 1, operations: [{
    clientRequestId: input.clientRequestId,
    fingerprint,
    sourceSessionId: source.id,
    input,
    stage: "workspace-prepared",
    cwd: root,
    providerSessionId: "thread-must-not-be-restored",
  }] }));
  let forks = 0;
  controller.register({
    agent: "codex",
    async forkSession(forkInput) {
      forks += 1;
      registry.applyAdapterSnapshot({
        agent: "codex",
        creationSource: "ai-session",
        providerSessionId: "thread-sanitized-fork",
        cwd: forkInput.source.cwd,
        status: "idle",
      });
      return { providerSessionId: "thread-sanitized-fork", cwd: forkInput.source.cwd, creationSource: "ai-session" };
    },
    async interrupt(session) { return { session, provider: "codex", action: "interrupt" }; },
  });
  const diagnostics = [];
  const result = await new AiSessionForkCoordinator({ registry, controller, operationStorePath, onDiagnostic: (entry) => diagnostics.push(entry) }).fork(source.id, input);

  assert.equal(forks, 1);
  assert.equal(result.providerSessionId, "thread-sanitized-fork");
  assert.equal(diagnostics[0].code, "AI_SESSION_FORK_STORE_RECORD_INVALID");
});

test("AI session Fork compensates provider and managed worktree after projection timeout", async () => {
  const { registry, controller } = runtime();
  const source = registry.applyAdapterSnapshot({
    agent: "codex",
    providerSessionId: "thread-compensation-source",
    cwd: "/workspace/project/subfolder",
    actions: { fork: true },
    status: "idle",
  });
  const deleted = [];
  const removed = [];
  const diagnostics = [];
  controller.register({
    agent: "codex",
    async forkSession(input) {
      assert.equal(input.cwd, "/managed/worktree/subfolder");
      return { providerSessionId: "thread-unprojected", cwd: input.cwd, creationSource: "ai-session" };
    },
    async deleteSession(id) { deleted.push(id); throw new Error("delete unavailable"); },
    async interrupt(session) { return { session, provider: "codex", action: "interrupt" }; },
  });
  const coordinator = new AiSessionForkCoordinator({
    registry,
    controller,
    materializationTimeoutMs: 5,
    prepareManagedWorktree: async () => ({ cwd: "/managed/worktree/subfolder", worktreeId: "worktree-fork" }),
    validateManagedWorktree: async () => true,
    removeManagedWorktree: async (_source, worktreeId) => { removed.push(worktreeId); return true; },
    onDiagnostic: (entry) => diagnostics.push(entry),
  });

  await assert.rejects(
    coordinator.fork(source.id, { clientRequestId: "fork-compensate", workspace: { mode: "managed-worktree" } }),
    (error) => error.code === "AI_SESSION_FORK_PROJECTION_FAILED" && error.statusCode === 502,
  );
  assert.deepEqual(deleted, ["thread-unprojected"]);
  assert.deepEqual(removed, ["worktree-fork"]);
  assert.equal(registry.getByProviderSessionId("codex", "thread-unprojected"), undefined);
  assert.equal(diagnostics[0].clientRequestId, "fork-compensate");
  assert.equal(diagnostics[0].providerSessionId, "thread-unprojected");
  assert.equal(diagnostics[0].worktreeId, "worktree-fork");
  assert.match(diagnostics[0].cleanupFailures[0], /delete unavailable/);
});

test("AI session Fork revalidates a restored managed worktree before provider creation", async () => {
  const { registry, controller } = runtime();
  const source = registry.applyAdapterSnapshot({
    agent: "codex",
    providerSessionId: "thread-worktree-validation-source",
    cwd: "/workspace/project",
    actions: { fork: true },
    status: "idle",
  });
  let forks = 0;
  const removed = [];
  controller.register({
    agent: "codex",
    async forkSession() { forks += 1; throw new Error("must not fork"); },
    async interrupt(session) { return { session, provider: "codex", action: "interrupt" }; },
  });
  const coordinator = new AiSessionForkCoordinator({
    registry,
    controller,
    prepareManagedWorktree: async () => ({ cwd: "/managed/worktree", worktreeId: "worktree-invalid" }),
    validateManagedWorktree: async () => false,
    removeManagedWorktree: async (_source, worktreeId) => { removed.push(worktreeId); return true; },
  });

  await assert.rejects(
    coordinator.fork(source.id, { clientRequestId: "fork-invalid-worktree", workspace: { mode: "managed-worktree" } }),
    (error) => error.code === "AI_SESSION_FORK_WORKTREE_UNAVAILABLE",
  );
  assert.equal(forks, 0);
  assert.deepEqual(removed, ["worktree-invalid"]);
});

test("AI session Fork rejects invalid turn and managed-worktree history combinations", async () => {
  const { registry, controller } = runtime();
  const source = registry.applyAdapterSnapshot({
    agent: "codex",
    providerSessionId: "thread-source-invalid",
    cwd: "/workspace",
    actions: { fork: true },
    status: "idle",
  });
  registry.applyRealtimeEvent(source.id, { kind: "turn-started", activeTurnId: "turn-running", providerTurnId: "provider-running", source: "realtime" });
  controller.register({ agent: "codex", async forkSession() { throw new Error("must not run"); }, async interrupt(session) { return { session, provider: "codex", action: "interrupt" }; } });
  const coordinator = new AiSessionForkCoordinator({ registry, controller });
  await assert.rejects(
    coordinator.fork(source.id, { clientRequestId: "fork-running", throughTurnId: "turn-running", workspace: { mode: "current" } }),
    (error) => error.code === "AI_SESSION_FORK_INVALID_TURN_STATE",
  );
  await assert.rejects(
    coordinator.fork(source.id, { clientRequestId: "fork-worktree-history", throughTurnId: "turn-running", workspace: { mode: "managed-worktree" } }),
    (error) => error.code === "AI_SESSION_FORK_WORKTREE_UNAVAILABLE",
  );
});

test("AI session Fork maps an inclusive completed turn and does not mutate a busy source", async () => {
  const { registry, controller } = runtime();
  const source = registry.applyAdapterSnapshot({
    agent: "codex",
    providerSessionId: "thread-busy-source",
    cwd: "/workspace",
    actions: { fork: true },
    status: "idle",
  });
  registry.applyRealtimeEvent(source.id, { kind: "turn-started", activeTurnId: "turn-completed", providerTurnId: "provider-turn-completed", source: "realtime" });
  registry.applyRealtimeEvent(source.id, { kind: "user-message", activeTurnId: "turn-completed", providerTurnId: "provider-turn-completed", userPrompt: "First request", source: "realtime" });
  registry.applyRealtimeEvent(source.id, { kind: "turn-completed", activeTurnId: "turn-completed", status: "idle", text: "Completed", source: "realtime" });
  registry.applyRealtimeEvent(source.id, { kind: "turn-started", activeTurnId: "turn-running", providerTurnId: "provider-turn-running", source: "realtime" });
  registry.applyRealtimeEvent(source.id, { kind: "user-message", activeTurnId: "turn-running", providerTurnId: "provider-turn-running", userPrompt: "Second request", source: "realtime" });
  const calls = [];
  controller.register({
    agent: "codex",
    async forkSession(input) {
      calls.push(input);
      registry.applyAdapterSnapshot({
        agent: "codex",
        creationSource: "ai-session",
        providerSessionId: "thread-through-turn",
        cwd: input.source.cwd,
        lineage: { kind: "fork", parentProviderSessionId: input.source.providerSessionId, throughTurnId: input.throughTurnId },
        status: "idle",
      });
      return { providerSessionId: "thread-through-turn", cwd: input.source.cwd, creationSource: "ai-session", lineage: { kind: "fork", parentProviderSessionId: input.source.providerSessionId, throughTurnId: input.throughTurnId } };
    },
    async interrupt() { throw new Error("Fork must not interrupt the source"); },
  });

  const result = await new AiSessionForkCoordinator({ registry, controller }).fork(source.id, {
    clientRequestId: "fork-through-turn",
    throughTurnId: "turn-completed",
    workspace: { mode: "current" },
  });

  assert.equal(calls[0].providerThroughTurnId, "provider-turn-completed");
  assert.equal(calls[0].throughTurnId, "turn-completed");
  assert.equal(calls[0].cwd, undefined);
  assert.equal(result.providerSessionId, "thread-through-turn");
  assert.equal(registry.get(source.id).status, "running");
  assert.equal(registry.get(source.id).activeTurnId, "turn-running");
});

test("Codex bridge Fork projects forkedFromId without using thread sessionId as identity", async () => {
  const { registry } = runtime();
  class FakeClient extends EventEmitter {
    async start() {}
    stop() {}
    async listLoadedThreadIds() { return []; }
    async resumeThread(threadId) { return { id: threadId, cwd: "/workspace", turns: [] }; }
    threadForkCapabilities() { return { fullHistory: true, throughTurn: true }; }
    async forkThread(options) {
      this.options = options;
      return { id: "thread-forked", sessionId: "shared-app-runtime", forkedFromId: "thread-source", cwd: options.cwd || "/workspace", ephemeral: false, turns: [] };
    }
  }
  const source = registry.applyAdapterSnapshot({ agent: "codex", providerSessionId: "thread-source", cwd: "/workspace", actions: { fork: true }, status: "idle" });
  const bridge = new CodexAppServerSessionBridge(registry, new FakeClient());
  await bridge.sync();
  const result = await bridge.forkSession({ source, cwd: "/workspace" });
  const forked = registry.getByProviderSessionId("codex", "thread-forked");

  assert.equal(result.providerSessionId, "thread-forked");
  assert.equal(forked.providerSessionId, "thread-forked");
  assert.equal(registry.getByProviderSessionId("codex", "shared-app-runtime"), undefined);
  assert.deepEqual(forked.lineage, { kind: "fork", parentProviderSessionId: "thread-source" });
});

test("Story Codex forks configure scoped MCP and can fork again through inherited turns", async () => {
  const { registry, controller } = runtime();
  const source = registry.applyAdapterSnapshot({
    agent: "codex", providerSessionId: "thread-story", cwd: "/workspace",
    storyId: "story-fork", actions: { fork: true }, status: "idle",
  });
  const client = new CodexAppServerClient();
  client.serverUserAgent = "codex-cli/0.165.0 (Darwin)";
  client.start = async () => {};
  client.isConnected = () => true;
  const loaded = [source.providerSessionId];
  client.listLoadedThreadIds = async () => loaded;
  const forks = [];
  client.request = async (method, params) => {
    assert.equal(method, "thread/fork");
    forks.push(params);
    const id = `thread-story-fork-${forks.length}`;
    loaded.push(id);
    return { thread: {
      id, cwd: source.cwd,
      turns: [{ id: "provider-turn", status: "completed", items: [{
        id: "user-item", type: "userMessage", content: [{ type: "text", text: "Keep this turn" }],
      }] }],
    } };
  };
  controller.register(new CodexAppServerSessionBridge(registry, client));
  const coordinator = new AiSessionForkCoordinator({
    registry, controller,
    resolveStoryAgentTools: async (session) => {
      assert.equal(session.storyId, "story-fork");
      return ["story_list_content"];
    },
  });

  const result = await coordinator.fork(source.id, { clientRequestId: "story-fork-first" });
  const child = registry.get(result.aiSessionId);
  assert.equal(child.storyId, source.storyId);
  assert.equal(child.actions.fork, true);
  assert.equal(child.turns[0].providerTurnId, "provider-turn");
  const nested = await coordinator.fork(child.id, { clientRequestId: "story-fork-nested", throughTurnId: child.turns[0].id });
  assert.equal(registry.get(nested.aiSessionId).storyId, source.storyId);
  assert.deepEqual(forks.map((params) => [params.threadId, params.lastTurnId]), [
    [source.providerSessionId, undefined], [child.providerSessionId, "provider-turn"],
  ]);
  for (const params of forks) {
    assert.equal(params.config["mcp_servers.task_handoff.enabled"], true);
    assert.deepEqual(params.config["mcp_servers.task_handoff.enabled_tools"], ["story_list_content"]);
  }
});

test("Codex thread reads project persisted multi-level subagents independently from activity summaries", async () => {
  const { registry } = runtime();
  const threads = [
    { id: "thread-parent", cwd: "/workspace", ephemeral: false, turns: [] },
    { id: "thread-child", parentThreadId: "thread-parent", cwd: "/workspace", ephemeral: false, turns: [] },
    { id: "thread-grandchild", parentThreadId: "thread-child", cwd: "/workspace", ephemeral: false, turns: [] },
    { id: "thread-fork", forkedFromId: "thread-parent", cwd: "/workspace", ephemeral: false, turns: [] },
  ];
  class FakeClient extends EventEmitter {
    async start() {}
    stop() {}
    async listLoadedThreadIds() { return []; }
    async readThread(threadId) { return threads.find((thread) => thread.id === threadId); }
  }
  const bridge = new CodexAppServerSessionBridge(registry, new FakeClient());
  await bridge.sync();
  for (const thread of threads) await bridge.readSession(thread.id);

  assert.deepEqual(registry.getByProviderSessionId("codex", "thread-child").lineage, {
    kind: "subagent",
    parentProviderSessionId: "thread-parent",
  });
  assert.deepEqual(registry.getByProviderSessionId("codex", "thread-grandchild").lineage, {
    kind: "subagent",
    parentProviderSessionId: "thread-child",
  });
  assert.deepEqual(registry.getByProviderSessionId("codex", "thread-fork").lineage, {
    kind: "fork",
    parentProviderSessionId: "thread-parent",
  });
  assert.deepEqual(registry.getByProviderSessionId("codex", "thread-parent").subAgents, []);
});

test("Codex bridge creates a persistent Direct thread on the shared client", async () => {
  const { registry } = runtime();
  class FakeClient extends EventEmitter {
    async start() {}
    stop() {}
    async listLoadedThreadIds() { return []; }
    async startThread(options) {
      this.options = options;
      const thread = { id: "thread-bridge", cwd: options.cwd, ephemeral: false, status: { type: "idle" }, turns: [] };
      this.emit("event", { type: "thread", thread });
      return thread;
    }
  }
  const client = new FakeClient();
  const bridge = new CodexAppServerSessionBridge(registry, client, { threadStartDefaults: { model: "gpt-test", modelProvider: "openai" } });
  await bridge.sync();
  const result = await bridge.createSession({ cwd: "/workspace/project", permissionMode: "auto-review" });
  assert.deepEqual(result, {
    providerSessionId: "thread-bridge",
    cwd: "/workspace/project",
    creationSource: "ai-session",
    reasoningEffort: "medium",
  });
  assert.deepEqual(client.options, {
    cwd: "/workspace/project",
    runtimeWorkspaceRoots: ["/workspace/project"],
    model: "gpt-test",
    modelProvider: "openai",
    permissions: { approvalPolicy: "on-request", approvalsReviewer: "auto_review", permissions: ":workspace" },
    reasoningEffort: "medium",
    storyAgentTools: [],
  });
  assert.equal(registry.getByProviderSessionId("codex", "thread-bridge").creationSource, "ai-session");
});

test("Codex bridge deletes a newly started thread when strict projection fails", async () => {
  const { registry } = runtime();
  const calls = [];
  class FakeClient extends EventEmitter {
    async start() {}
    stop() {}
    async listLoadedThreadIds() { return []; }
    async startThread(options) {
      return { id: "thread-projection-failed", cwd: options.cwd, ephemeral: false, status: { type: "idle" }, turns: [] };
    }
    async unsubscribeThread(id) { calls.push(["unsubscribe", id]); }
    async deleteThread(id) { calls.push(["delete", id]); }
  }
  const bridge = new CodexAppServerSessionBridge(registry, new FakeClient());
  const originalWrite = writeFileAtomic.sync;
  writeFileAtomic.sync = () => {
    throw Object.assign(new Error("no space left on device"), { code: "ENOSPC" });
  };
  try {
    await assert.rejects(
      bridge.createSession({ cwd: "/workspace/project" }),
      (error) => error.code === "AI_SESSION_STORAGE_FULL" && error.statusCode === 507,
    );
  } finally {
    writeFileAtomic.sync = originalWrite;
  }
  assert.deepEqual(calls, [
    ["unsubscribe", "thread-projection-failed"],
    ["delete", "thread-projection-failed"],
  ]);
  assert.equal(registry.getByProviderSessionId("codex", "thread-projection-failed"), undefined);
});

test("Codex bridge does not archive a resumed thread when strict projection hits storage failure", async () => {
  const { registry } = runtime();
  const archived = [];
  class FakeClient extends EventEmitter {
    async start() {}
    stop() {}
    async listLoadedThreadIds() { return []; }
    async resumeThread(id) {
      return { id, cwd: "/workspace/project", ephemeral: false, status: { type: "idle" }, turns: [] };
    }
    async archiveThread(id) { archived.push(id); }
  }
  const bridge = new CodexAppServerSessionBridge(registry, new FakeClient());
  const originalWrite = writeFileAtomic.sync;
  writeFileAtomic.sync = () => {
    throw Object.assign(new Error("no space left on device"), { code: "ENOSPC" });
  };
  try {
    await assert.rejects(
      bridge.resumeSession("thread-resume-storage"),
      (error) => error.code === "AI_SESSION_STORAGE_FULL" && error.statusCode === 507,
    );
  } finally {
    writeFileAtomic.sync = originalWrite;
  }
  assert.deepEqual(archived, []);
});

test("Codex bridge readiness does not run full thread discovery before Direct creation", async () => {
  const { registry } = runtime();
  const calls = [];
  class FakeClient extends EventEmitter {
    async start() { calls.push("connect"); }
    stop() {}
    async listLoadedThreadIds() { calls.push("list-loaded"); return []; }
    async listThreads() { calls.push("list-threads"); return []; }
    async startThread(options) {
      calls.push("start-thread");
      return { id: "thread-ready", cwd: options.cwd, ephemeral: false, status: { type: "idle" }, turns: [] };
    }
  }
  const bridge = new CodexAppServerSessionBridge(registry, new FakeClient());

  await bridge.ensureReady();
  await bridge.createSession({ cwd: "/workspace/project" });

  assert.deepEqual(calls, ["connect", "start-thread"]);
});

test("Codex send self-heals a missing shared app-server provider", async () => {
  const { registry } = runtime();
  const calls = [];
  class RecoveringClient extends EventEmitter {
    async start() { calls.push(["client-start"]); }
    stop() {}
    async listLoadedThreadIds() { return []; }
    async resumeThread(threadId) {
      calls.push(["thread-resume", threadId]);
      return { id: threadId, cwd: "/workspace", status: { type: "idle" }, turns: [] };
    }
    async startTurn(threadId, message) {
      calls.push(["turn-start", threadId, message]);
      return { turnId: "turn-recovered" };
    }
  }
  const session = registry.applyAdapterSnapshot({
    agent: "codex",
    creationSource: "ai-session",
    appId: "codex-app-server",
    providerSessionId: "thread-recover",
    cwd: "/workspace",
    status: "idle",
  });
  let ensures = 0;
  const bridge = new CodexAppServerSessionBridge(registry, {
    createClient(options) {
      assert.equal(options.socketPath, "/tmp/recovered-app-server.sock");
      return new RecoveringClient();
    },
    async ensureAppSessions() {
      ensures += 1;
      return [{
        id: "__shared_codex_app_server__",
        appId: "codex",
        status: "running",
        ai: { appServer: { socketPath: "/tmp/recovered-app-server.sock", command: "codex" } },
      }];
    },
  });

  const result = await bridge.startMessage(session, { message: "continue" });

  assert.equal(ensures, 1);
  assert.equal(result.providerTurnId, "turn-recovered");
  assert.deepEqual(calls, [
    ["client-start"],
    ["thread-resume", "thread-recover"],
    ["turn-start", "thread-recover", "continue"],
  ]);
});

test("Codex model switch resumes with an explicit provider override", async () => {
  const { registry } = runtime();
  const resumes = [];
  class SwitchClient extends EventEmitter {
    async start() {}
    stop() {}
    async listLoadedThreadIds() { return []; }
    async archiveThread(threadId) { resumes.push(["thread-archive", threadId]); }
    async unarchiveThread(threadId) { resumes.push(["thread-unarchive", threadId]); }
    async resumeThread(threadId, options) {
      resumes.push(["thread-resume", threadId, options]);
      return {
        id: threadId,
        cwd: "/workspace",
        status: { type: "idle" },
        turns: [],
        model: "gpt-6-astra",
        modelProvider: "task-handoff-mdl_5e033mea8h4y1",
      };
    }
  }
  // The rollout persisted a retired provider id: Codex's own thread metadata
  // points at `task-handoff-mdl_b6a5...`, which no longer resolves in config.toml.
  const session = registry.start({
    agent: "codex",
    creationSource: "ai-session",
    providerSessionId: "thread-switch",
    cwd: "/workspace",
    status: "idle",
    reasoningEffort: "medium",
    modelSelection: {
      modelEntityId: "mdl_b6a558905ae2b3196dd7f9b1948f4abd19bc10bdacea4fc6f92336287bcb5476",
      modelName: "gpt-6-astra",
    },
  });
  const bridge = new CodexAppServerSessionBridge(registry, new SwitchClient(), {
    resolveModelSelection: () => ({ model: "gpt-6-astra", modelProvider: "task-handoff-mdl_5e033mea8h4y1" }),
    projectModelSelection: (_provider, model) => ({ modelEntityId: "mdl_5e033mea8h4y1", modelName: model }),
  });

  const result = await bridge.updateModelSelection(session, { modelEntityId: "mdl_5e033mea8h4y1", modelName: "gpt-6-astra" });

  // Every thread resume carries the requested model and provider, so Codex never
  // falls back to the retired provider recorded in its rollout metadata.
  const resumeOptions = resumes.filter(([kind]) => kind === "thread-resume").map(([, , options]) => options);
  assert.equal(resumeOptions.length, 2);
  for (const options of resumeOptions) {
    assert.deepEqual(options, {
      model: "gpt-6-astra",
      modelProvider: "task-handoff-mdl_5e033mea8h4y1",
      reasoningEffort: "medium",
    });
  }
  assert.deepEqual(result, { modelEntityId: "mdl_5e033mea8h4y1", modelName: "gpt-6-astra" });
  assert.deepEqual(registry.get(session.id).modelSelection, { modelEntityId: "mdl_5e033mea8h4y1", modelName: "gpt-6-astra" });
});

test("Close AI Session self-heals a missing shared app-server before archiving", async () => {
  const { registry, controller } = runtime();
  const calls = [];
  class RecoveringClient extends EventEmitter {
    async start() { calls.push(["client-start"]); }
    stop() {}
    async listLoadedThreadIds() { return []; }
    async resumeThread(threadId) {
      calls.push(["thread-resume", threadId]);
      return { id: threadId, cwd: "/workspace", status: { type: "idle" }, turns: [] };
    }
    async archiveThread(threadId) { calls.push(["thread-archive", threadId]); }
    async unsubscribeThread(threadId) { calls.push(["thread-unsubscribe", threadId]); }
  }
  const session = registry.applyAdapterSnapshot({
    agent: "codex",
    creationSource: "ai-session",
    appId: "codex-app-server",
    providerSessionId: "thread-close-recover",
    cwd: "/workspace",
    status: "idle",
  });
  let ensures = 0;
  const bridge = new CodexAppServerSessionBridge(registry, {
    createClient() { return new RecoveringClient(); },
    async ensureAppSessions() {
      ensures += 1;
      return [{
        id: "__shared_codex_app_server__",
        appId: "codex",
        status: "running",
        ai: { appServer: { socketPath: "/tmp/recovered-close-app-server.sock", command: "codex" } },
      }];
    },
  });
  controller.register(bridge);
  const history = new AiSessionHistoryStore({ dataDir: fs.mkdtempSync(path.join(os.tmpdir(), "task-handoff-ai-close-recover-")) });
  const coordinator = new AiSessionCloseCoordinator({ registry, controller, history, stopApp: () => {} });

  const result = await coordinator.close(session.id);

  assert.equal(ensures, 1);
  assert.equal(result.disposition, "closed");
  assert.equal(registry.get(session.id), undefined);
  assert.equal(history.get(session.id).providerSessionId, "thread-close-recover");
  assert.deepEqual(calls, [
    ["client-start"],
    ["thread-archive", "thread-close-recover"],
    ["thread-unsubscribe", "thread-close-recover"],
  ]);
});

test("Codex Direct creation starts its first turn without resuming or reading the new thread", async () => {
  const { registry, controller } = runtime();
  const calls = [];
  class FakeClient extends EventEmitter {
    async start() {}
    stop() {}
    async listLoadedThreadIds() {
      calls.push(["loaded-list"]);
      return [];
    }
    async startThread(options) {
      calls.push(["thread-start", options.cwd]);
      return { id: "thread-new", cwd: options.cwd, ephemeral: false, status: { type: "idle" }, turns: [] };
    }
    async resumeThread(threadId) {
      calls.push(["thread-resume", threadId]);
      throw new Error("rollout is still empty");
    }
    async startTurn(threadId, message) {
      calls.push(["turn-start", threadId, message]);
      return { turnId: "turn-new" };
    }
    async readThread(threadId) {
      calls.push(["thread-read", threadId]);
      throw new Error("rollout is still empty");
    }
  }

  const bridge = new CodexAppServerSessionBridge(registry, new FakeClient());
  controller.register(bridge);
  const created = await new AiSessionCreateCoordinator({ registry, controller }).create({
    agent: "codex",
    cwd: "/workspace/project",
    message: "Start safely",
    clientRequestId: "create-new-thread",
  });

  assert.equal(created.providerSessionId, "thread-new");
  assert.deepEqual(calls, [
    ["thread-start", "/workspace/project"],
    ["turn-start", "thread-new", "Start safely"],
  ]);
  assert.equal(registry.get(created.aiSessionId).activeTurnId, "turn-new");
});

test("Codex app-server client sends strict thread lifecycle requests", async () => {
  const client = new CodexAppServerClient();
  const requests = [];
  client.request = async (method, params) => {
    requests.push({ method, params });
    if (method === "thread/start") return { thread: { id: "thread-client", cwd: "/workspace", ephemeral: false } };
    return {};
  };
  await client.startThread({ cwd: "/workspace", runtimeWorkspaceRoots: ["/workspace"] });
  await client.archiveThread("thread-client");
  await client.unarchiveThread("thread-client");
  await client.deleteThread("thread-client");
  await client.unsubscribeThread("thread-client");
  assert.deepEqual(requests.map((entry) => entry.method), [
    "thread/start", "thread/archive", "thread/unarchive", "thread/delete", "thread/unsubscribe",
  ]);
  assert.equal(requests[0].params.ephemeral, false);
  assert.equal(requests[0].params.threadSource, "user");
  assert.equal(requests[0].params.cwd, "/workspace");
});

test("Codex start, resume and fork force direct exposure only for task_handoff and preserve Mini App discovery", async () => {
  for (const [version, direct] of [["0.146.0", false], ["0.147.0-alpha.1", false], ["0.147.0", true], ["0.165.0", true]]) {
    const client = new CodexAppServerClient();
    client.serverUserAgent = `codex-cli/${version} (Darwin)`;
    const requests = [];
    client.request = async (method, params) => {
      requests.push({ method, params });
      return { thread: { id: method === "thread/fork" ? "thread-fork" : "thread-story", cwd: "/workspace", ephemeral: false } };
    };
    const storyAgentTools = ["story_list_content", "th_mini_app_list", "story_list_actions", "th_mini_app_call"];
    const enabledConfig = {
      "mcp_servers.task_handoff.enabled": true,
      "mcp_servers.task_handoff.enabled_tools": ["story_list_content", "story_list_actions"],
      "mcp_servers.th_mini_app.enabled": true,
      "mcp_servers.th_mini_app.enabled_tools": ["th_mini_app_list", "th_mini_app_call"],
      ...(direct ? { "mcp_servers.task_handoff.omit_tools_from": ["deferred", "code_mode"] } : {}),
    };

    await client.startThread({ cwd: "/workspace", storyAgentTools });
    await client.resumeThread("thread-story", { storyAgentTools });
    await client.forkThread({ threadId: "thread-story", storyAgentTools });
    await client.startThread({ cwd: "/workspace", storyAgentTools: [] });
    await client.startThread({ cwd: "/workspace" });

    assert.deepEqual(requests.map(({ params }) => params.config), [
      enabledConfig, enabledConfig, enabledConfig, { "mcp_servers.task_handoff.enabled": false, "mcp_servers.th_mini_app.enabled": false }, undefined,
    ], version);
  }
});

test("Codex app-server capability gate follows released thread/fork wire versions", () => {
  assert.deepEqual(codexThreadForkCapabilities(undefined), { fullHistory: false, throughTurn: false });
  assert.deepEqual(codexThreadForkCapabilities("codex-cli/0.79.0 (Darwin)"), { fullHistory: false, throughTurn: false });
  assert.deepEqual(codexThreadForkCapabilities("codex-cli/0.128.0 (Darwin)"), { fullHistory: false, throughTurn: false });
  assert.deepEqual(codexThreadForkCapabilities("codex-cli/0.129.0 (Darwin)"), { fullHistory: true, throughTurn: false });
  assert.deepEqual(codexThreadForkCapabilities("codex-cli/0.142.0 (Darwin)"), { fullHistory: true, throughTurn: false });
  assert.deepEqual(codexThreadForkCapabilities("codex-cli/0.143.0-alpha.32 (Darwin)"), { fullHistory: true, throughTurn: true });
});

test("Codex app-server client sends only stable thread/fork params", async () => {
  const client = new CodexAppServerClient();
  client.serverUserAgent = "codex-cli/0.143.0-alpha.32 (Darwin)";
  const requests = [];
  client.request = async (method, params) => {
    requests.push({ method, params });
    return { thread: { id: "thread-fork", cwd: "/workspace-fork", ephemeral: false } };
  };

  await client.forkThread({ threadId: "thread-source", lastTurnId: "turn-2", cwd: "/workspace-fork" });

  assert.deepEqual(requests, [{
    method: "thread/fork",
    params: { threadId: "thread-source", lastTurnId: "turn-2", cwd: "/workspace-fork", ephemeral: false },
  }]);
  assert.equal("runtimeWorkspaceRoots" in requests[0].params, false);
  assert.equal("path" in requests[0].params, false);
});

test("Codex app-server client disables Fork after structured method-not-found", async () => {
  const client = new CodexAppServerClient();
  client.serverUserAgent = "codex-cli/0.143.0-alpha.32 (Darwin)";
  client.request = async () => {
    throw new CodexAppServerRpcError("Method not found", -32601);
  };

  await assert.rejects(() => client.forkThread({ threadId: "thread-source" }), (error) => error.rpcCode === -32601);
  assert.deepEqual(client.threadForkCapabilities(), { fullHistory: false, throughTurn: false });
});

test("Codex app-server client verifies active thread identity across unfiltered pages", async () => {
  const client = new CodexAppServerClient();
  const requests = [];
  client.request = async (method, params) => {
    requests.push({ method, params });
    if (params.cursor === null) return { data: [{ id: "thread-other" }], nextCursor: "page-2" };
    return { data: [{ id: "thread-target" }], nextCursor: null };
  };

  assert.equal(await client.activeThreadExists("thread-target"), true);
  assert.deepEqual(requests.map((entry) => entry.params.searchTerm), [null, null]);
  assert.deepEqual(requests.map((entry) => entry.params.cursor), [null, "page-2"]);
});

test("Codex app-server discovers subagent source kinds and falls back for old servers", async () => {
  const diagnostics = [];
  const client = new CodexAppServerClient({ onDiagnostic: (diagnostic) => diagnostics.push(diagnostic) });
  const requests = [];
  client.request = async (_method, params) => {
    requests.push(params);
    if (params.sourceKinds.length) throw new CodexAppServerRpcError("Invalid params", -32602);
    return { data: [{ id: "thread-interactive" }], nextCursor: null };
  };

  assert.deepEqual(await client.listThreads(), [{ id: "thread-interactive" }]);
  assert.equal(requests[0].sourceKinds.includes("subAgent"), true);
  assert.equal(requests[0].sourceKinds.includes("subAgentReview"), true);
  assert.deepEqual(requests[1].sourceKinds, []);
  assert.deepEqual(diagnostics.map((diagnostic) => diagnostic.code), ["CODEX_SUBAGENT_THREAD_DISCOVERY_UNSUPPORTED"]);
});

test("Codex app-server client fails closed when active thread pagination repeats", async () => {
  const client = new CodexAppServerClient();
  client.request = async () => ({ data: [], nextCursor: "same-page" });
  await assert.rejects(
    () => client.activeThreadExists("thread-target"),
    /repeated cursor/,
  );
});

test("Open App resumes the original Direct identity and deduplicates concurrent requests", async () => {
  const { registry } = runtime();
  const session = registry.applyAdapterSnapshot({
    agent: "codex",
    creationSource: "ai-session",
    providerSessionId: "thread-open",
    cwd: "/workspace",
    status: "idle",
  });
  let starts = 0;
  const apps = [];
  const coordinator = new AiSessionOpenAppCoordinator({
    registry,
    appSessions: () => apps,
    startApp: async (trusted) => {
      starts += 1;
      assert.equal(trusted.providerSessionId, "thread-open");
      apps.push({ id: "app-open", status: "running" });
      setImmediate(() => registry.applyAdapterSnapshot({
        agent: "codex",
        creationSource: "app-session",
        appId: "codex",
        appSessionId: "app-open",
        providerSessionId: "thread-open",
        cwd: "/workspace",
        status: "idle",
      }));
      return apps[0];
    },
    stopApp: () => {},
    bindingTimeoutMs: 100,
  });
  const [first, second] = await Promise.all([coordinator.open(session.id), coordinator.open(session.id)]);
  assert.deepEqual(second, first);
  assert.equal(first.appSessionId, "app-open");
  assert.equal(starts, 1);
  assert.equal(registry.get(session.id).creationSource, "ai-session");
  assert.equal((await coordinator.open(session.id)).disposition, "already-open");
});

test("App exit closes an App-owned AI session", async () => {
  const { registry, controller } = runtime();
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "task-handoff-ai-close-"));
  const history = new AiSessionHistoryStore({ dataDir: root });
  const archived = [];
  const stopped = [];
  controller.register({
    agent: "codex",
    async archiveSession(id) { archived.push(id); },
    async unsubscribeSession() {},
    async interrupt(session) { return { session, provider: "codex", action: "interrupt" }; },
  });
  const session = registry.applyAdapterSnapshot({
    agent: "codex",
    creationSource: "app-session",
    appId: "codex",
    appSessionId: "app-close",
    providerSessionId: "thread-close",
    cwd: "/workspace",
    status: "idle",
  });
  const coordinator = new AiSessionCloseCoordinator({
    registry,
    controller,
    history,
    stopApp: async (id) => { stopped.push(id); },
  });
  const [manual, appExit] = await Promise.all([
    coordinator.close(session.id),
    coordinator.closeForAppSession("app-close"),
  ]);
  assert.deepEqual(appExit, manual);
  assert.deepEqual(archived, ["thread-close"]);
  assert.deepEqual(stopped, ["app-close"]);
  assert.equal(registry.get(session.id), undefined);
  assert.equal(history.get(session.id).creationSource, "app-session");
  assert.equal((await coordinator.close(session.id)).disposition, "already-closed");
});

test("close detaches a provider that cannot restore an archived session", async () => {
  const { registry, controller } = runtime();
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "task-handoff-ai-detach-close-"));
  const history = new AiSessionHistoryStore({ dataDir: root });
  const archived = [];
  const unsubscribed = [];
  controller.register({
    agent: "opencode",
    closeDetachesProviderSession: true,
    async archiveSession(id) { archived.push(id); },
    async unsubscribeSession(id) { unsubscribed.push(id); },
    async interrupt(session) { return { session, provider: "opencode", action: "interrupt" }; },
  });
  const session = registry.applyAdapterSnapshot({
    agent: "opencode",
    creationSource: "ai-session",
    appId: "opencode",
    providerSessionId: "ses_detach",
    cwd: "/workspace",
    status: "idle",
  });
  const coordinator = new AiSessionCloseCoordinator({ registry, controller, history, stopApp: () => {} });

  assert.deepEqual(await coordinator.close(session.id), {
    disposition: "closed",
    aiSessionId: session.id,
    providerSessionId: "ses_detach",
    creationSource: "ai-session",
  });
  assert.deepEqual(archived, []);
  assert.deepEqual(unsubscribed, ["ses_detach"]);
  assert.equal(registry.get(session.id), undefined);
  assert.equal(history.get(session.id).providerSessionId, "ses_detach");
});

test("App exit preserves a Direct AI session that was opened in the App", async () => {
  const { registry, controller } = runtime();
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "task-handoff-ai-direct-app-exit-"));
  const archived = [];
  const stopped = [];
  controller.register({
    agent: "codex",
    async archiveSession(id) { archived.push(id); },
    async unsubscribeSession() {},
    async interrupt(session) { return { session, provider: "codex", action: "interrupt" }; },
  });
  const session = registry.applyAdapterSnapshot({
    agent: "codex",
    creationSource: "ai-session",
    appId: "codex",
    appSessionId: "app-direct",
    providerSessionId: "thread-direct",
    cwd: "/workspace",
    status: "idle",
  });
  const coordinator = new AiSessionCloseCoordinator({
    registry,
    controller,
    history: new AiSessionHistoryStore({ dataDir: root }),
    stopApp: async (id) => { stopped.push(id); },
  });

  assert.equal(coordinator.closeForAppSession("app-direct"), undefined);
  assert.deepEqual(archived, []);
  assert.deepEqual(stopped, []);
  assert.equal(registry.get(session.id).providerSessionId, "thread-direct");
  assert.equal(registry.get(session.id).creationSource, "ai-session");
});

test("idle retention close skips a session that became active before close execution", async () => {
  const { registry, controller } = runtime();
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "task-handoff-ai-retention-close-"));
  const archived = [];
  controller.register({
    agent: "codex",
    async archiveSession(id) { archived.push(id); },
  });
  const session = registry.applyAdapterSnapshot({
    agent: "codex",
    creationSource: "ai-session",
    providerSessionId: "thread-retention-race",
    cwd: "/workspace",
    status: "running",
    activeTurnId: "turn-running",
  });
  const coordinator = new AiSessionCloseCoordinator({
    registry,
    controller,
    history: new AiSessionHistoryStore({ dataDir: root }),
    stopApp: () => {},
  });

  assert.equal(await coordinator.closeIfIdle(session.id), undefined);
  assert.deepEqual(archived, []);
  assert.equal(registry.get(session.id).status, "running");
});

test("idle retention close skips pinned Story roots until the pin is removed", async () => {
  const { registry, controller } = runtime();
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "task-handoff-ai-pinned-close-"));
  const archived = [];
  controller.register({
    agent: "codex",
    async archiveSession(id) { archived.push(id); },
  });
  const session = registry.applyAdapterSnapshot({
    agent: "codex",
    creationSource: "ai-session",
    providerSessionId: "thread-pinned-close",
    cwd: "/workspace",
    storyId: "story_1",
    status: "idle",
  });
  const coordinator = new AiSessionCloseCoordinator({
    registry,
    controller,
    history: new AiSessionHistoryStore({ dataDir: root }),
    stopApp: () => {},
  });

  assert.equal(registry.setPinned(session.id, true).disposition, "updated");
  assert.equal(await coordinator.closeIfIdle(session.id), undefined);
  assert.deepEqual(archived, []);
  assert.equal(registry.get(session.id).pinned, true);

  assert.equal(registry.setPinned(session.id, false).disposition, "updated");
  assert.equal((await coordinator.closeIfIdle(session.id)).disposition, "closed");
  assert.deepEqual(archived, ["thread-pinned-close"]);
});

test("Close AI Session restores the authoritative current session when provider archive fails", async () => {
  const { registry, controller } = runtime();
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "task-handoff-ai-close-fail-"));
  controller.register({
    agent: "codex",
    async archiveSession() { throw new Error("archive failed"); },
    async resumeSession() {},
    async interrupt(session) { return { session, provider: "codex", action: "interrupt" }; },
  });
  const session = registry.applyAdapterSnapshot({
    agent: "codex",
    creationSource: "ai-session",
    providerSessionId: "thread-close-fail",
    cwd: "/workspace",
    status: "idle",
  });
  const coordinator = new AiSessionCloseCoordinator({
    registry,
    controller,
    history: new AiSessionHistoryStore({ dataDir: root }),
    stopApp: () => {},
  });
  await assert.rejects(coordinator.close(session.id), (error) => error.code === "AI_SESSION_CLOSE_FAILED");
  assert.equal(registry.get(session.id).actions?.send, undefined);
  assert.equal(registry.get(session.id).providerSessionId, "thread-close-fail");
});

test("Close AI Session completes when provider archive reports a session that is already absent", async () => {
  const { registry, controller } = runtime();
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "task-handoff-ai-close-absent-"));
  const resumed = [];
  const diagnostics = [];
  controller.register({
    agent: "codex",
    async archiveSession() { throw new Error("provider rejected archive"); },
    async activeSessionExists() { return false; },
    async resumeSession(id) { resumed.push(id); },
    async interrupt(session) { return { session, provider: "codex", action: "interrupt" }; },
  });
  const session = registry.applyAdapterSnapshot({
    agent: "codex",
    creationSource: "ai-session",
    providerSessionId: "thread-already-absent",
    cwd: "/workspace",
    status: "idle",
  });
  const history = new AiSessionHistoryStore({ dataDir: root });
  const coordinator = new AiSessionCloseCoordinator({
    registry,
    controller,
    history,
    stopApp: () => {},
    onDiagnostic: (diagnostic) => diagnostics.push(diagnostic),
  });

  assert.equal((await coordinator.close(session.id)).disposition, "closed");
  assert.equal(registry.get(session.id), undefined);
  assert.ok(history.get(session.id));
  assert.deepEqual(resumed, []);
  assert.equal(diagnostics[0].code, "AI_SESSION_CLOSE_PROVIDER_ALREADY_ABSENT");
});

test("Close AI Session freezes and archives a complete subagent subtree child-first", async () => {
  const { registry, controller } = runtime();
  const history = new AiSessionHistoryStore({ dataDir: fs.mkdtempSync(path.join(os.tmpdir(), "task-handoff-ai-subtree-close-")) });
  const archived = [];
  controller.register({
    agent: "codex",
    async archiveSession(id) { archived.push(id); },
    async unsubscribeSession() {},
  });
  const parent = registry.applyAdapterSnapshot({ agent: "codex", providerSessionId: "parent", cwd: "/workspace", status: "idle" });
  const child = registry.applyAdapterSnapshot({ agent: "codex", providerSessionId: "child", lineage: { kind: "subagent", parentProviderSessionId: "parent" }, cwd: "/workspace", status: "idle" });
  const grandchild = registry.applyAdapterSnapshot({ agent: "codex", providerSessionId: "grandchild", lineage: { kind: "subagent", parentProviderSessionId: "child" }, cwd: "/workspace", status: "idle" });
  const coordinator = new AiSessionCloseCoordinator({ registry, controller, history, stopApp: () => {} });

  const result = await coordinator.close(parent.id);
  assert.equal(result.aiSessionId, parent.id);
  assert.deepEqual(archived, ["grandchild", "child", "parent"]);
  assert.deepEqual([parent, child, grandchild].map((entry) => Boolean(history.get(entry.id))), [true, true, true]);
  assert.deepEqual(registry.all(), []);
});

test("Close AI Session keeps failed children and ancestors while completing siblings", async () => {
  const { registry, controller } = runtime();
  const diagnostics = [];
  const archived = [];
  controller.register({
    agent: "codex",
    async archiveSession(id) {
      if (id === "child-failed") throw new Error("child archive failed");
      archived.push(id);
    },
    async activeSessionExists() { return true; },
    async resumeSession() {},
    async unsubscribeSession() {},
  });
  const parent = registry.applyAdapterSnapshot({ agent: "codex", providerSessionId: "parent", cwd: "/workspace", status: "idle" });
  const failed = registry.applyAdapterSnapshot({ agent: "codex", providerSessionId: "child-failed", lineage: { kind: "subagent", parentProviderSessionId: "parent" }, cwd: "/workspace", status: "idle" });
  const sibling = registry.applyAdapterSnapshot({ agent: "codex", providerSessionId: "child-ok", lineage: { kind: "subagent", parentProviderSessionId: "parent" }, cwd: "/workspace", status: "idle" });
  const coordinator = new AiSessionCloseCoordinator({
    registry,
    controller,
    history: new AiSessionHistoryStore({ dataDir: fs.mkdtempSync(path.join(os.tmpdir(), "task-handoff-ai-subtree-fail-")) }),
    stopApp: () => {},
    onDiagnostic: (diagnostic) => diagnostics.push(diagnostic),
  });

  await assert.rejects(coordinator.close(parent.id), (error) => error.code === "AI_SESSION_CLOSE_FAILED");
  assert.deepEqual(archived, ["child-ok"]);
  assert.ok(registry.get(parent.id));
  assert.ok(registry.get(failed.id));
  assert.equal(registry.get(sibling.id), undefined);
  assert.equal(registry.get(parent.id).actions?.send, undefined);
  assert.equal(diagnostics.some((entry) => entry.code === "AI_SESSION_SUBTREE_CLOSE_FAILED"), true);
});

test("overlapping parent and child close requests invoke each provider lifecycle once", async () => {
  const { registry, controller } = runtime();
  const archived = [];
  let releaseChild;
  const childGate = new Promise((resolve) => { releaseChild = resolve; });
  controller.register({
    agent: "codex",
    async archiveSession(id) {
      archived.push(id);
      if (id === "child") await childGate;
    },
    async unsubscribeSession() {},
  });
  const parent = registry.applyAdapterSnapshot({ agent: "codex", providerSessionId: "parent", cwd: "/workspace", status: "idle" });
  const child = registry.applyAdapterSnapshot({ agent: "codex", providerSessionId: "child", lineage: { kind: "subagent", parentProviderSessionId: "parent" }, cwd: "/workspace", status: "idle" });
  const coordinator = new AiSessionCloseCoordinator({
    registry,
    controller,
    history: new AiSessionHistoryStore({ dataDir: fs.mkdtempSync(path.join(os.tmpdir(), "task-handoff-ai-subtree-concurrent-")) }),
    stopApp: () => {},
  });

  const parentClose = coordinator.close(parent.id);
  const childClose = coordinator.close(child.id);
  releaseChild();
  const [, childResult] = await Promise.all([parentClose, childClose]);
  assert.equal(childResult.aiSessionId, child.id);
  assert.equal(childResult.disposition, "already-closed");
  assert.deepEqual(archived, ["child", "parent"]);
});

test("Clear AI Session permanently deletes an archived subagent subtree child-first", async () => {
  const { registry, controller } = runtime();
  const released = [];
  const history = new AiSessionHistoryStore(
    { dataDir: fs.mkdtempSync(path.join(os.tmpdir(), "task-handoff-ai-subtree-clear-")) },
    { onRemove: (sessionId) => released.push(sessionId) },
  );
  const deleted = [];
  controller.register({
    agent: "codex",
    async archiveSession() {},
    async deleteSession(id) { deleted.push(id); },
    async unsubscribeSession() {},
  });
  const parent = registry.applyAdapterSnapshot({ agent: "codex", providerSessionId: "parent", cwd: "/workspace", status: "idle" });
  const child = registry.applyAdapterSnapshot({ agent: "codex", providerSessionId: "child", lineage: { kind: "subagent", parentProviderSessionId: "parent" }, cwd: "/workspace", status: "idle" });
  const grandchild = registry.applyAdapterSnapshot({ agent: "codex", providerSessionId: "grandchild", lineage: { kind: "subagent", parentProviderSessionId: "child" }, cwd: "/workspace", status: "idle" });
  const coordinator = new AiSessionCloseCoordinator({ registry, controller, history, stopApp: () => {} });

  await coordinator.close(parent.id);
  assert.deepEqual([parent, child, grandchild].map((entry) => Boolean(history.detail(entry.id))), [true, true, true]);

  const result = await coordinator.clear(parent.id);

  assert.equal(result.disposition, "cleared");
  assert.equal(result.aiSessionId, parent.id);
  assert.deepEqual(result.clearedSessionIds, [grandchild.id, child.id, parent.id]);
  assert.deepEqual(deleted, ["grandchild", "child", "parent"]);
  assert.deepEqual(registry.all(), []);
  assert.deepEqual(history.list(), []);
  assert.deepEqual([parent, child, grandchild].map((entry) => history.detail(entry.id)), [undefined, undefined, undefined]);
  assert.deepEqual(released, [grandchild.id, child.id, parent.id]);
});

test("Clear AI Session keeps a failed child and its ancestors while deleting siblings, then retries", async () => {
  const { registry, controller } = runtime();
  const diagnostics = [];
  const deleted = [];
  let failChild = true;
  controller.register({
    agent: "codex",
    async deleteSession(id) {
      if (id === "child-failed" && failChild) throw new Error("child delete failed");
      deleted.push(id);
    },
    async activeSessionExists() { return true; },
    async unsubscribeSession() {},
  });
  const parent = registry.applyAdapterSnapshot({ agent: "codex", providerSessionId: "parent", cwd: "/workspace", status: "idle" });
  const failed = registry.applyAdapterSnapshot({ agent: "codex", providerSessionId: "child-failed", lineage: { kind: "subagent", parentProviderSessionId: "parent" }, cwd: "/workspace", status: "idle" });
  const sibling = registry.applyAdapterSnapshot({ agent: "codex", providerSessionId: "child-ok", lineage: { kind: "subagent", parentProviderSessionId: "parent" }, cwd: "/workspace", status: "idle" });
  const coordinator = new AiSessionCloseCoordinator({
    registry,
    controller,
    history: new AiSessionHistoryStore({ dataDir: fs.mkdtempSync(path.join(os.tmpdir(), "task-handoff-ai-subtree-clear-fail-")) }),
    stopApp: () => {},
    onDiagnostic: (diagnostic) => diagnostics.push(diagnostic),
  });

  await assert.rejects(coordinator.clear(parent.id), (error) => error.code === "AI_SESSION_DELETE_FAILED");
  assert.deepEqual(deleted, ["child-ok"]);
  assert.ok(registry.get(parent.id));
  assert.ok(registry.get(failed.id));
  assert.equal(registry.get(sibling.id), undefined);
  assert.equal(diagnostics.some((entry) => entry.code === "AI_SESSION_SUBTREE_DELETE_FAILED"), true);

  failChild = false;
  const retried = await coordinator.clear(parent.id);
  assert.deepEqual(retried.clearedSessionIds, [failed.id, parent.id]);
  assert.deepEqual(deleted, ["child-ok", "child-failed", "parent"]);
  assert.deepEqual(registry.all(), []);
});

test("overlapping parent and child clear requests invoke each provider lifecycle once", async () => {
  const { registry, controller } = runtime();
  const deleted = [];
  let releaseChild;
  const childGate = new Promise((resolve) => { releaseChild = resolve; });
  controller.register({
    agent: "codex",
    async deleteSession(id) {
      deleted.push(id);
      if (id === "child") await childGate;
    },
    async unsubscribeSession() {},
  });
  const parent = registry.applyAdapterSnapshot({ agent: "codex", providerSessionId: "parent", cwd: "/workspace", status: "idle" });
  const child = registry.applyAdapterSnapshot({ agent: "codex", providerSessionId: "child", lineage: { kind: "subagent", parentProviderSessionId: "parent" }, cwd: "/workspace", status: "idle" });
  const coordinator = new AiSessionCloseCoordinator({
    registry,
    controller,
    history: new AiSessionHistoryStore({ dataDir: fs.mkdtempSync(path.join(os.tmpdir(), "task-handoff-ai-subtree-clear-concurrent-")) }),
    stopApp: () => {},
  });

  const parentClear = coordinator.clear(parent.id);
  const childClear = coordinator.clear(child.id);
  releaseChild();
  await Promise.all([parentClear, childClear]);

  assert.deepEqual(deleted, ["child", "parent"]);
  assert.deepEqual(await coordinator.clear(parent.id), {
    disposition: "already-cleared",
    aiSessionId: parent.id,
    clearedSessionIds: [],
  });
});

test("an observed provider parent archive converges descendants without archiving the parent twice", async () => {
  const { registry, controller } = runtime();
  const archived = [];
  controller.register({
    agent: "codex",
    async archiveSession(id) { archived.push(id); },
    async unsubscribeSession() {},
  });
  const parent = registry.applyAdapterSnapshot({ agent: "codex", providerSessionId: "parent", cwd: "/workspace", status: "running", activeTurnId: "parent-turn" });
  const child = registry.applyAdapterSnapshot({ agent: "codex", providerSessionId: "child", lineage: { kind: "subagent", parentProviderSessionId: "parent" }, cwd: "/workspace", status: "idle" });
  const grandchild = registry.applyAdapterSnapshot({ agent: "codex", providerSessionId: "grandchild", lineage: { kind: "subagent", parentProviderSessionId: "child" }, cwd: "/workspace", status: "idle" });
  const history = new AiSessionHistoryStore({ dataDir: fs.mkdtempSync(path.join(os.tmpdir(), "task-handoff-ai-provider-close-")) });
  const coordinator = new AiSessionCloseCoordinator({ registry, controller, history, stopApp: () => {} });

  registry.discard(parent.id);
  const result = await coordinator.convergeObservedProviderLifecycle(parent, "closed");

  assert.equal(result.disposition, "closed");
  assert.deepEqual(archived, ["grandchild", "child"]);
  assert.deepEqual(registry.all(), []);
  assert.deepEqual([parent, child, grandchild].map((entry) => Boolean(history.get(entry.id))), [true, true, true]);
});

test("an observed provider parent delete permanently clears descendants without deleting the parent twice", async () => {
  const { registry, controller } = runtime();
  const deleted = [];
  const released = [];
  controller.register({
    agent: "codex",
    async deleteSession(id) { deleted.push(id); },
    async unsubscribeSession() {},
  });
  const parent = registry.applyAdapterSnapshot({ agent: "codex", providerSessionId: "parent", cwd: "/workspace", status: "idle" });
  const child = registry.applyAdapterSnapshot({ agent: "codex", providerSessionId: "child", lineage: { kind: "subagent", parentProviderSessionId: "parent" }, cwd: "/workspace", status: "idle" });
  const coordinator = new AiSessionCloseCoordinator({
    registry,
    controller,
    history: new AiSessionHistoryStore({ dataDir: fs.mkdtempSync(path.join(os.tmpdir(), "task-handoff-ai-provider-delete-")) }),
    stopApp: () => {},
    releaseSessionResources: (sessionId) => released.push(sessionId),
  });

  registry.discard(parent.id);
  const result = await coordinator.convergeObservedProviderLifecycle(parent, "cleared");

  assert.equal(result.disposition, "cleared");
  assert.deepEqual(result.clearedSessionIds, [child.id, parent.id]);
  assert.deepEqual(deleted, ["child"]);
  assert.deepEqual(registry.all(), []);
  assert.deepEqual(released, [child.id, parent.id]);
});

test("connection manager drops a ready generation whose transport died without a disconnect event", async () => {
  const { CodexAppServerConnectionManager } = require("../packages/ai-session-runtime/src/codex-app-server/client/connection-manager.ts");
  class ReconnectingClient extends EventEmitter {
    constructor() { super(); this.connectedState = false; this.starts = 0; this.stops = 0; }
    async start() { this.starts += 1; this.connectedState = true; }
    stop() { this.stops += 1; this.connectedState = false; }
    isConnected() { return this.connectedState; }
    async listLoadedThreadIds() { return []; }
  }
  const client = new ReconnectingClient();
  const invalidated = [];
  const manager = new CodexAppServerConnectionManager({
    createClient: () => client,
    onEvent: () => {},
    onInvalidate: (connection) => invalidated.push(connection),
  });
  manager.configure({ transport: "unix", socketPath: "/tmp/app-server.sock" }, "codex");
  await manager.ready();
  assert.equal(client.starts, 1);

  // The socket died without emitting disconnect, so the manager still cached the
  // generation as ready. It must not hand back a client whose requests fail
  // immediately with "Codex app-server is not connected.".
  client.connectedState = false;
  await assert.rejects(manager.ready(), /Codex app-server is not connected/);
  assert.equal(client.stops, 1);
  assert.equal(invalidated.length, 1);

  // The next ready() reconnects instead of returning the dead generation.
  const reconnected = await manager.ready();
  assert.equal(reconnected.client, client);
  assert.equal(client.starts, 2);
  assert.equal(client.connectedState, true);
});

test("connection manager keeps a ready generation when the client has no liveness probe", async () => {
  const { CodexAppServerConnectionManager } = require("../packages/ai-session-runtime/src/codex-app-server/client/connection-manager.ts");
  class LegacyClient extends EventEmitter {
    constructor() { super(); this.starts = 0; }
    async start() { this.starts += 1; }
    stop() {}
    async listLoadedThreadIds() { return []; }
  }
  const client = new LegacyClient();
  const manager = new CodexAppServerConnectionManager({ createClient: () => client, onEvent: () => {} });
  manager.configure({ transport: "unix", socketPath: "/tmp/app-server.sock" }, "codex");
  await manager.ready();
  await manager.ready();
  assert.equal(client.starts, 1);
});

test("connection manager forgets a thread after its local subscription is released", async () => {
  const { CodexAppServerConnectionManager } = require("../packages/ai-session-runtime/src/codex-app-server/client/connection-manager.ts");
  class ThreadClient extends EventEmitter {
    constructor() { super(); this.resumed = []; this.listed = 0; }
    async start() {}
    stop() {}
    async listLoadedThreadIds() { this.listed += 1; return []; }
    async resumeThread(id) { this.resumed.push(id); return { id, cwd: "/workspace", ephemeral: false, status: { type: "idle" }, turns: [] }; }
  }
  const client = new ThreadClient();
  const manager = new CodexAppServerConnectionManager({ createClient: () => client, onEvent: () => {} });
  manager.configure({ transport: "unix", socketPath: "/tmp/app-server.sock" }, "codex");
  const connection = await manager.ready();

  assert.equal(manager.registerStartedThread(client, "thread-released"), true);
  assert.equal(manager.forgetStartedThread(client, "thread-released"), true);
  await manager.ensureThreadReady(connection, "thread-released");

  assert.equal(client.listed, 1);
  assert.deepEqual(client.resumed, ["thread-released"]);
});

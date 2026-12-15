const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const ts = require("typescript");
const writeFileAtomic = require("write-file-atomic");
const { registerWorkspaceRequire } = require("./workspace-require.js");

registerWorkspaceRequire();

require.extensions[".ts"] = (module, filename) => {
  const source = fs.readFileSync(filename, "utf8");
  const output = ts.transpileModule(source, {
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.CommonJS,
      esModuleInterop: true,
      allowSyntheticDefaultImports: true,
    },
    fileName: filename,
  });
  module._compile(output.outputText, filename);
};

const {
  AiSessionHistoryStore,
  sanitizeAiSessionHistoryIndex,
} = require("../packages/ai-session-runtime/src/ai-session-history-store.ts");
const { AiSessionHistoryLifecycle, aiSessionHistoryItem } = require("../packages/ai-session-runtime/src/ai-session-history-lifecycle.ts");
const { AiSessionSetColorTagInputSchema, AiSessionTagColorSchema, supportsAiSessionColorTags, supportsAiSessionPinned } = require("@task-handoff/protocol/ai-sessions");
const { AiSessionPersistenceSettingsStore } = require("../packages/ai-session-runtime/src/ai-session-persistence-settings.ts");
const { AiSessionResumeCoordinator } = require("../packages/ai-session-runtime/src/ai-session-resume.ts");
const { createAiSessionRegistry } = require("../packages/ai-session-runtime/src/ai-session-registry.ts");
const {
  decodePersistedAiSession,
  encodePersistedAiSession,
  sanitizePersistedAiSession,
} = require("../packages/ai-session-runtime/src/ai-session/persistence.ts");

function historyItem(index, overrides = {}) {
  const timestamp = new Date(Date.UTC(2026, 0, 1, 0, 0, index)).toISOString();
  return {
    id: `ai-${index}`,
    agent: index % 2 ? "claude" : "codex",
    creationSource: "app-session",
    providerSessionId: `provider-${index}`,
    title: `Session ${index}`,
    userPrompt: `Prompt ${index}`,
    lastMessage: `Answer ${index}`,
    cwd: "/workspace",
    cwdFolderId: "folder-project",
    lastActiveAt: timestamp,
    archivedAt: timestamp,
    ...overrides,
  };
}

test("AI session color tags commit per color and survive refresh, restart, and archive", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "task-handoff-ai-session-tags-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const dir = path.join(root, "active");
  const registry = createAiSessionRegistry({ dir });
  const item = historyItem(2, { colorTags: ["green", "future", "blue", "green"] });
  registry.restoreHistory(item);
  const original = registry.get(item.id);
  assert.deepEqual(original.colorTags, ["green"]);
  let changes = 0;
  registry.onChange(() => { changes += 1; });
  assert.equal(registry.setColorTag(item.id, "red", true).disposition, "updated");
  assert.equal(registry.setColorTag(item.id, "yellow", true).disposition, "updated");
  assert.equal(registry.setColorTag(item.id, "red", true).disposition, "unchanged");
  assert.equal(changes, 2);
  const summary = registry.snapshot().sessions[0];
  assert.deepEqual(summary.colorTags, ["red", "yellow", "green"]);
  assert.equal(summary.updatedAt, original.updatedAt);
  assert.equal(summary.actions.setColorTag, true);
  registry.applyAdapterSnapshot({ agent: item.agent, providerSessionId: item.providerSessionId, cwd: item.cwd, status: "idle" });
  const restarted = createAiSessionRegistry({ dir });
  assert.deepEqual(restarted.get(item.id).colorTags, ["red", "yellow", "green"]);
  new AiSessionHistoryStore({ dataDir: root }).upsert(aiSessionHistoryItem(restarted.get(item.id)));
  const history = new AiSessionHistoryStore({ dataDir: root });
  assert.deepEqual(history.get(item.id).colorTags, ["red", "yellow", "green"]);
  for (const color of summary.colorTags) restarted.setColorTag(item.id, color, false);
  restarted.restoreHistory(history.get(item.id));
  assert.deepEqual(restarted.snapshot().sessions[0].colorTags, []);
});

test("AI session color tag wire accepts additive fields but requires a valid color and boolean", () => {
  assert.equal(supportsAiSessionColorTags({ close: true }), false);
  assert.equal(supportsAiSessionColorTags({ setColorTag: "true" }), false);
  assert.equal(supportsAiSessionColorTags({ setColorTag: true, future: true }), true);
  assert.equal(AiSessionTagColorSchema.safeParse("blue").success, false);
  assert.equal(AiSessionTagColorSchema.safeParse("future").success, false);
  assert.equal(AiSessionSetColorTagInputSchema.safeParse({ selected: "true" }).success, false);
  assert.deepEqual(AiSessionSetColorTagInputSchema.parse({ selected: false, future: true }), { selected: false });
});

test("AI session pins stay on Story roots across refresh, restart, and Story reassignment", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "task-handoff-ai-session-pins-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const dir = path.join(root, "active");
  const registry = createAiSessionRegistry({ dir });
  const item = historyItem(4, { storyId: "story_1", pinned: true });
  registry.restoreHistory(item);
  const restored = registry.get(item.id);
  const updatedAt = restored.updatedAt;
  assert.equal(restored.pinned, true);
  assert.equal(registry.snapshot().sessions[0].actions.setPinned, true);
  assert.equal(supportsAiSessionPinned(registry.snapshot().sessions[0].actions), true);

  assert.equal(registry.setPinned(item.id, false).disposition, "updated");
  assert.equal(registry.get(item.id).updatedAt, updatedAt);
  assert.equal(registry.setPinned(item.id, false).disposition, "unchanged");
  assert.equal(registry.setPinned(item.id, true).disposition, "updated");
  assert.equal(registry.get(item.id).updatedAt, updatedAt);

  registry.patch(item.id, { storyId: "story_2" });
  assert.equal(registry.get(item.id).pinned, false);
  assert.equal(registry.setPinned(item.id, true).disposition, "updated");

  const restarted = createAiSessionRegistry({ dir });
  assert.equal(restarted.get(item.id).pinned, true);
  new AiSessionHistoryStore({ dataDir: root }).upsert(aiSessionHistoryItem(restarted.get(item.id)));
  assert.equal(new AiSessionHistoryStore({ dataDir: root }).get(item.id).pinned, true);

  const direct = historyItem(5);
  restarted.restoreHistory(direct);
  assert.equal(restarted.setPinned(direct.id, true), undefined);
});

test("AI session history store persists atomically and isolates instance data", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "task-handoff-ai-history-"));
  const first = new AiSessionHistoryStore({ dataDir: path.join(root, "instance-a") });
  const second = new AiSessionHistoryStore({ dataDir: path.join(root, "instance-b") });

  first.upsert(historyItem(1, {
    modelSelection: { modelEntityId: "model-one", modelName: "gpt-test" },
    reasoningEffort: "high",
  }));

  assert.deepEqual(first.list().map((item) => item.id), ["ai-1"]);
  assert.deepEqual(new AiSessionHistoryStore({ dataDir: path.join(root, "instance-a") }).list().map((item) => item.id), ["ai-1"]);
  assert.deepEqual(new AiSessionHistoryStore({ dataDir: path.join(root, "instance-a") }).get("ai-1").modelSelection, {
    modelEntityId: "model-one",
    modelName: "gpt-test",
  });
  assert.equal(new AiSessionHistoryStore({ dataDir: path.join(root, "instance-a") }).get("ai-1").reasoningEffort, "high");
  assert.deepEqual(second.list(), []);
  assert.equal(fs.statSync(first.path()).mode & 0o777, 0o600);
  assert.deepEqual(fs.readdirSync(path.dirname(first.path())).filter((name) => name !== "index.json"), []);
});

test("AI session history store keeps the newest 50 TaskHandoff entries", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "task-handoff-ai-history-limit-"));
  const store = new AiSessionHistoryStore({ dataDir: root });

  for (let index = 0; index < 51; index += 1) store.upsert(historyItem(index), [{ id: `turn-${index}`, status: "completed", lastMessage: `Answer ${index}` }]);

  const items = store.list();
  assert.equal(items.length, 50);
  assert.equal(items[0].id, "ai-50");
  assert.equal(items.at(-1).id, "ai-1");
  assert.equal(items.some((item) => item.id === "ai-0"), false);
  assert.equal(fs.readdirSync(path.join(path.dirname(store.path()), "details")).length, 50);
});

test("AI session history retention limit is configurable and removes evicted details", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "task-handoff-ai-history-configurable-limit-"));
  const removedSessions = [];
  const store = new AiSessionHistoryStore({ dataDir: root }, { limit: 3, onRemove: (sessionId) => removedSessions.push(sessionId) });
  for (let index = 0; index < 3; index += 1) {
    store.upsert(historyItem(index), [{ id: `turn-${index}`, status: "completed", lastMessage: `Answer ${index}` }]);
  }

  const result = store.setRetentionLimit(2);
  assert.equal(result.limit, 2);
  assert.deepEqual(result.removed.map((item) => item.id), ["ai-0"]);
  assert.deepEqual(store.list().map((item) => item.id), ["ai-2", "ai-1"]);
  assert.equal(fs.readdirSync(path.join(path.dirname(store.path()), "details")).length, 2);
  assert.deepEqual(removedSessions, ["ai-0"]);
});

test("AI session history capacity counts root trees and evicts complete subagent trees", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "task-handoff-ai-history-tree-limit-"));
  const removedSessions = [];
  const store = new AiSessionHistoryStore({ dataDir: root }, { limit: 2, onRemove: (sessionId) => removedSessions.push(sessionId) });
  store.upsert(historyItem(2, {
    id: "old-child",
    agent: "codex",
    providerSessionId: "provider-old-child",
    lineage: { kind: "subagent", parentProviderSessionId: "provider-old-root" },
  }), [{ id: "old-child-turn", status: "completed" }]);
  store.upsert(historyItem(1, {
    id: "old-root",
    agent: "codex",
    providerSessionId: "provider-old-root",
  }), [{ id: "old-root-turn", status: "completed" }]);
  store.upsert(historyItem(3, { id: "new-root", agent: "codex", providerSessionId: "provider-new-root" }));
  store.upsert(historyItem(4, { id: "newest-root", agent: "codex", providerSessionId: "provider-newest-root" }));

  assert.deepEqual(store.list().map((item) => item.id), ["newest-root", "new-root"]);
  assert.deepEqual(new Set(removedSessions), new Set(["old-root", "old-child"]));
});

test("permanent history removal clears a parent and all of its history resources", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "task-handoff-ai-history-tree-remove-"));
  const removedSessions = [];
  const store = new AiSessionHistoryStore({ dataDir: root }, { onRemove: (sessionId) => removedSessions.push(sessionId) });
  store.upsert(historyItem(2, {
    id: "child",
    agent: "codex",
    providerSessionId: "provider-child",
    lineage: { kind: "subagent", parentProviderSessionId: "provider-parent" },
  }), [{ id: "child-turn", status: "completed" }]);
  store.upsert(historyItem(1, {
    id: "parent",
    agent: "codex",
    providerSessionId: "provider-parent",
  }), [{ id: "parent-turn", status: "completed" }]);

  assert.equal(store.remove("parent"), true);
  assert.deepEqual(store.list(), []);
  assert.deepEqual(new Set(removedSessions), new Set(["parent", "child"]));
  assert.deepEqual(fs.readdirSync(path.join(path.dirname(store.path()), "details")), []);
});

test("AI session history restart preserves authoritative user message attachments", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "task-handoff-ai-history-attachments-"));
  const item = historyItem(4);
  new AiSessionHistoryStore({ dataDir: root }).upsert(item, [{
    id: "turn-with-attachment",
    status: "completed",
    userMessages: [{
      id: "message-with-attachment",
      text: "See report",
      attachments: [{
        id: "attachment-retained",
        kind: "file",
        name: "report.txt",
        mime: "text/plain",
        size: 12,
        contentState: "available",
      }],
    }],
  }]);

  const detail = new AiSessionHistoryStore({ dataDir: root }).detail(item.id);
  assert.equal(detail.turns[0].userMessages[0].attachments[0].id, "attachment-retained");
});

test("controlled instance persists the applied AI session history limit", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "task-handoff-ai-history-settings-"));
  const first = new AiSessionPersistenceSettingsStore({ dataDir: root });
  assert.equal(first.get().historyLimit, 50);
  first.put({ historyLimit: 120 });
  assert.equal(new AiSessionPersistenceSettingsStore({ dataDir: root }).get().historyLimit, 120);
  assert.throws(() => first.put({ historyLimit: 501 }));
});

test("AI session persistence settings migrate v0.0.21 and preserve retention on legacy PUT", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "task-handoff-ai-history-settings-v1-"));
  const settingsPath = path.join(root, "ai-session-persistence", "settings.json");
  fs.mkdirSync(path.dirname(settingsPath), { recursive: true });
  fs.writeFileSync(settingsPath, `${JSON.stringify({ schemaVersion: 1, historyLimit: 24 })}\n`);
  const store = new AiSessionPersistenceSettingsStore({ dataDir: root });
  assert.deepEqual(store.get(), { schemaVersion: 3, historyLimit: 24, attachmentRetentionDays: 30, maxFileAttachmentBytes: 500 * 1024 });
  assert.equal(store.put({ historyLimit: 25, attachmentRetentionDays: 7 }).attachmentRetentionDays, 7);
  assert.equal(store.put({ historyLimit: 26 }).attachmentRetentionDays, 7);
  assert.equal(new AiSessionPersistenceSettingsStore({ dataDir: root }).get().attachmentRetentionDays, 7);
  assert.equal(store.put({ historyLimit: 27, maxFileAttachmentBytes: 1024 }).maxFileAttachmentBytes, 1024);
  assert.equal(store.put({ historyLimit: 28 }).maxFileAttachmentBytes, 1024);
  assert.throws(() => store.put({ historyLimit: 26, attachmentRetentionDays: 366 }));
  assert.throws(() => store.put({ historyLimit: 26, maxFileAttachmentBytes: 20 * 1024 * 1024 + 1 }));
});

test("AI session persistence settings migrate schema v2 with the default file attachment limit", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "task-handoff-ai-history-settings-v2-"));
  const settingsPath = path.join(root, "ai-session-persistence", "settings.json");
  fs.mkdirSync(path.dirname(settingsPath), { recursive: true });
  fs.writeFileSync(settingsPath, `${JSON.stringify({ schemaVersion: 2, historyLimit: 24, attachmentRetentionDays: 7 })}\n`);
  assert.deepEqual(new AiSessionPersistenceSettingsStore({ dataDir: root }).get(), {
    schemaVersion: 3,
    historyLimit: 24,
    attachmentRetentionDays: 7,
    maxFileAttachmentBytes: 500 * 1024,
  });
});

test("AI session history details persist normalized turns and isolate damaged files", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "task-handoff-ai-history-details-"));
  const warnings = [];
  const store = new AiSessionHistoryStore({ dataDir: root }, { onWarning: (warning) => warnings.push(warning) });
  const item = historyItem(11);
  store.upsert(item, Array.from({ length: 51 }, (_, index) => ({
    id: `turn-${index}`,
    userPrompt: `Prompt ${index}`,
    lastMessage: `Answer ${index}`,
    status: "completed",
  })));

  const reopened = new AiSessionHistoryStore({ dataDir: root }, { onWarning: (warning) => warnings.push(warning) });
  assert.equal(reopened.detail(item.id).turns.length, 50);
  assert.equal(reopened.detail(item.id).turns[0].id, "turn-1");
  const detailDir = path.join(path.dirname(store.path()), "details");
  const detailPath = path.join(detailDir, fs.readdirSync(detailDir)[0]);
  fs.writeFileSync(detailPath, JSON.stringify({ item, turns: [
    { id: "valid", status: "completed", lastMessage: "Kept", future: true },
    { broken: true },
  ], future: true }));
  assert.deepEqual(reopened.detail(item.id).turns, [{ id: "valid", status: "completed", lastMessage: "Kept" }]);
  assert.ok(warnings.some((warning) => warning.kind === "detail" && warning.reason.includes("invalid turn")));

  fs.unlinkSync(detailPath);
  assert.deepEqual(reopened.detail(item.id).turns, []);
  assert.equal(reopened.get(item.id).id, item.id);
});

test("AI session history store deduplicates AI and provider identities", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "task-handoff-ai-history-dedupe-"));
  const store = new AiSessionHistoryStore({ dataDir: root });
  store.upsert(historyItem(1));
  store.upsert(historyItem(2, { id: "ai-1", agent: "claude", providerSessionId: "provider-new" }));
  store.upsert(historyItem(3, { id: "ai-new", agent: "claude", providerSessionId: "provider-new" }));

  assert.deepEqual(store.list().map((item) => [item.id, item.providerSessionId]), [["ai-new", "provider-new"]]);
  assert.equal(store.removeIdentity("claude", "provider-new"), true);
  assert.deepEqual(store.list(), []);
});

test("AI session history sanitation isolates invalid entries and ignores unknown fields", () => {
  const warnings = [];
  const valid = { ...historyItem(4), futureField: true };
  const index = sanitizeAiSessionHistoryIndex({ schemaVersion: 9, items: [valid, { id: "bad" }], futureIndex: true }, (warning) => warnings.push(warning));

  assert.equal(index.schemaVersion, 1);
  assert.deepEqual(index.items, [historyItem(4)]);
  assert.ok(warnings.some((warning) => warning.kind === "item" && warning.id === "ai-4" && warning.reason.includes("unknown")));
  assert.ok(warnings.some((warning) => warning.kind === "item" && warning.id === "bad" && warning.reason.includes("removed")));
  assert.ok(warnings.some((warning) => warning.kind === "index" && warning.reason.includes("unknown")));
});

test("AI session persistence migrates creation source and ignores cross-version fields", () => {
  const warnings = [];
  const originalWarn = console.warn;
  console.warn = (message) => warnings.push(String(message));
  try {
    const legacy = sanitizePersistedAiSession({
      id: "ai-legacy",
      agent: "codex",
      appSessionId: "app-legacy",
      providerSessionId: "thread-legacy",
      status: "idle",
      phase: "unknown",
      startedAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-02T00:00:00.000Z",
      counters: {},
      queue: {},
      futureField: true,
    });
    assert.equal(legacy.creationSource, "app-session");
    assert.equal("futureField" in legacy, false);
    assert.ok(warnings.some((warning) => warning.includes("futureField")));

    const direct = sanitizePersistedAiSession({ ...legacy, creationSource: "ai-session", appSessionId: undefined });
    assert.equal(direct.creationSource, "ai-session");
    assert.deepEqual(direct.subAgents, []);
    assert.deepEqual(direct.queue, { revision: 0, pendingCount: 0, items: [] });
    assert.equal(sanitizePersistedAiSession({ ...legacy, id: undefined }), undefined);
  } finally {
    console.warn = originalWarn;
  }

  const migratedHistory = sanitizeAiSessionHistoryIndex({
    schemaVersion: 1,
    items: [{ ...historyItem(14), creationSource: undefined }],
  });
  assert.equal(migratedHistory.items[0].creationSource, "app-session");
});

test("AI session persistence codec round-trips every current business field", () => {
  const session = {
    id: "ai-round-trip",
    agent: "codex",
    creationSource: "ai-session",
    appSessionId: "app-round-trip",
    appId: "codex-app-server",
    providerSessionId: "thread-round-trip",
    lineage: { kind: "fork", parentProviderSessionId: "thread-parent", throughTurnId: "turn-parent" },
    providerMeta: { model: "gpt-test", nested: { enabled: true } },
    appBindingKeys: ["binding-1"],
    actions: { send: true, interrupt: true, approval: false, fork: true, openApp: true, close: true },
    activeTurnId: "turn-1",
    title: "Round trip",
    cwd: "/workspace/project",
    cwdFolderId: "folder-project",
    userPrompt: "Run the full test",
    turns: [{
      id: "turn-1",
      providerTurnId: "provider-turn-1",
      source: "realtime",
      userPrompt: "Run the full test",
      userMessages: [{ id: "message-1", text: "Run the full test", attachments: [] }],
      status: "running",
      phase: "tool",
      summary: "Running",
      lastMessage: "Working",
      lastMessageItemId: "item-1",
      contextCompactions: [{ id: "compact-1", status: "completed", startedAt: "2026-08-01T00:00:00.000Z", completedAt: "2026-08-01T00:00:01.000Z" }],
      revision: 3,
      sourcePriority: 90,
      snapshotVersion: 4,
      observedAt: "2026-08-01T00:00:02.000Z",
      startedAt: "2026-08-01T00:00:00.000Z",
      updatedAt: "2026-08-01T00:00:02.000Z",
    }],
    status: "running",
    phase: "tool",
    summary: "Running",
    lastMessage: "Working",
    lastMessageItemId: "item-1",
    currentTool: { id: "tool-1", kind: "commandExecution", name: "Command", inputPreview: "pnpm test", startedAt: "2026-08-01T00:00:01.000Z" },
    toolCallsSinceLastMessage: 2,
    subAgents: [{ threadId: "child-1", path: "agent-a", status: "running", activity: "interacted", message: "Checking", updatedAt: "2026-08-01T00:00:02.000Z" }],
    transcriptPath: "/workspace/transcript.jsonl",
    transcriptSize: 1234,
    startedAt: "2026-08-01T00:00:00.000Z",
    updatedAt: "2026-08-01T00:00:02.000Z",
    completedAt: "2026-08-01T00:00:03.000Z",
    error: "Retained diagnostic",
    counters: { toolCalls: 2, edits: 1, approvals: 1 },
    queue: {
      revision: 2,
      pendingCount: 1,
      items: [{
        id: "queue-1",
        messageId: "message-queued",
        message: "Continue",
        attachments: [{ id: "attachment-1", kind: "file", name: "notes.txt", mime: "text/plain", size: 12, sourceType: "runtime-path" }],
        references: [{ kind: "skill", name: "Notes", path: "/workspace/.agents/skills/notes/SKILL.md" }],
        permissionMode: "ask",
        status: "queued",
        createdAt: "2026-08-01T00:00:01.000Z",
        updatedAt: "2026-08-01T00:00:02.000Z",
        error: "Retained queue diagnostic",
      }],
    },
  };

  const decoded = decodePersistedAiSession(encodePersistedAiSession(session));
  assert.deepEqual(decoded, decodePersistedAiSession(session));
  assert.equal("fingerprint" in encodePersistedAiSession(session), false);
  assert.equal("observedAt" in encodePersistedAiSession(session), false);
  assert.equal("providerFingerprint" in encodePersistedAiSession({ ...session, providerFingerprint: "derived" }), false);
});

test("AI session history preserves minimal fork lineage and ignores lineage extensions", () => {
  const warnings = [];
  const index = sanitizeAiSessionHistoryIndex({
    schemaVersion: 1,
    items: [{
      ...historyItem(6),
      creationSource: "ai-session",
      lineage: {
        kind: "fork",
        parentProviderSessionId: "parent-thread",
        throughTurnId: "turn-2",
        parentSessionId: "legacy-derived-field",
      },
    }],
  }, (warning) => warnings.push(warning));

  assert.deepEqual(index.items[0].lineage, {
    kind: "fork",
    parentProviderSessionId: "parent-thread",
    throughTurnId: "turn-2",
  });
});

test("AI session history preserves subagent lineage and removes derived extensions", () => {
  const index = sanitizeAiSessionHistoryIndex({
    schemaVersion: 1,
    items: [{
      ...historyItem(7),
      lineage: {
        kind: "subagent",
        parentProviderSessionId: "parent-thread",
        parentSessionId: "derived-and-invalid",
        throughTurnId: "not-valid-for-subagents",
      },
    }],
  });

  assert.deepEqual(index.items[0].lineage, {
    kind: "subagent",
    parentProviderSessionId: "parent-thread",
  });
});

test("AI session creation source is first-write-wins across later App bindings", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "task-handoff-ai-source-"));
  const registry = createAiSessionRegistry({ dir: root });
  const direct = registry.applyAdapterSnapshot({
    agent: "codex",
    creationSource: "ai-session",
    providerSessionId: "thread-direct",
    cwd: "/workspace",
    status: "idle",
  });
  const bound = registry.applyAdapterSnapshot({
    agent: "codex",
    creationSource: "app-session",
    appId: "codex",
    appSessionId: "app-direct",
    providerSessionId: "thread-direct",
    cwd: "/workspace",
    status: "idle",
  });
  assert.equal(direct.creationSource, "ai-session");
  assert.equal(bound.creationSource, "ai-session");
  assert.equal(bound.appSessionId, "app-direct");
});

test("AI session history store rewrites sanitized persisted data and tolerates unreadable JSON", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "task-handoff-ai-history-sanitize-"));
  const warnings = [];
  const store = new AiSessionHistoryStore({ dataDir: root }, { onWarning: (warning) => warnings.push(warning) });
  fs.mkdirSync(path.dirname(store.path()), { recursive: true });
  fs.writeFileSync(store.path(), JSON.stringify({ schemaVersion: 1, items: [{ ...historyItem(5), futureField: "ignored" }, { broken: true }] }));

  assert.deepEqual(store.list(), [historyItem(5)]);
  const rewritten = JSON.parse(fs.readFileSync(store.path(), "utf8"));
  assert.deepEqual(rewritten, { schemaVersion: 1, items: [historyItem(5)] });
  assert.ok(warnings.length >= 2);

  fs.writeFileSync(store.path(), "{not-json");
  assert.deepEqual(store.list(), []);
  assert.ok(warnings.some((warning) => warning.reason.includes("unreadable")));
});

test("AI session lifecycle archives stopped bindings before prune and activates them only after a running binding", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "task-handoff-ai-history-lifecycle-"));
  const releasedSessions = [];
  const store = new AiSessionHistoryStore({ dataDir: root }, { onRemove: (sessionId) => releasedSessions.push(sessionId) });
  const lifecycle = new AiSessionHistoryLifecycle(store);
  const session = {
    id: "ai-lifecycle",
    agent: "codex",
    creationSource: "app-session",
    appSessionId: "app-lifecycle",
    appId: "codex",
    providerSessionId: "provider-lifecycle",
    title: "Lifecycle session",
    cwd: "/workspace",
    userPrompt: "Keep this session",
    lastMessage: "Saved",
    turns: [{
      id: "turn-lifecycle",
      userPrompt: "Keep this session",
      userMessages: [{
        id: "message-lifecycle",
        text: "Keep this session",
        attachments: [{
          id: "attachment-lifecycle",
          kind: "file",
          name: "report.txt",
          mime: "text/plain",
          size: 12,
          contentState: "available",
        }],
      }],
      lastMessage: "Saved",
      status: "completed",
      startedAt: "2026-01-01T00:00:00.000Z",
      completedAt: "2026-01-02T00:00:00.000Z",
      revision: 1,
    }],
    status: "idle",
    phase: "unknown",
    startedAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-02T00:00:00.000Z",
    counters: { toolCalls: 0, edits: 0, approvals: 0 },
    queue: { pendingCount: 0, items: [] },
    toolCallsSinceLastMessage: 0,
    subAgents: [],
  };

  lifecycle.reconcile([session], [{ id: session.appSessionId, status: "running" }], "2026-01-03T00:00:00.000Z");
  assert.deepEqual(store.list(), []);

  lifecycle.reconcile([session], [{ id: session.appSessionId, status: "stopped" }], "2026-01-03T00:00:00.000Z");
  assert.deepEqual(store.list().map((item) => [item.id, item.archivedAt]), [[session.id, "2026-01-03T00:00:00.000Z"]]);
  assert.deepEqual(store.detail(session.id).turns.map((turn) => [turn.id, turn.userPrompt, turn.lastMessage]), [["turn-lifecycle", "Keep this session", "Saved"]]);
  assert.equal(store.detail(session.id).turns[0].userMessages[0].attachments[0].id, "attachment-lifecycle");

  const recovered = new AiSessionHistoryLifecycle(new AiSessionHistoryStore({ dataDir: root }, { onRemove: (sessionId) => releasedSessions.push(sessionId) }));
  recovered.reconcile([session], [], "2026-01-04T00:00:00.000Z");
  assert.equal(store.list()[0].archivedAt, "2026-01-03T00:00:00.000Z");

  recovered.reconcile([session], [{ id: session.appSessionId, status: "running" }], "2026-01-04T00:00:00.000Z");
  assert.deepEqual(store.list(), []);
  assert.equal(store.detail(session.id), undefined);
  assert.deepEqual(releasedSessions, []);
});

test("AI session lifecycle ignores sessions without a resumable provider identity", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "task-handoff-ai-history-unresumable-"));
  const store = new AiSessionHistoryStore({ dataDir: root });
  const lifecycle = new AiSessionHistoryLifecycle(store);
  const base = {
    id: "ai-unresumable",
    agent: "codex",
    creationSource: "app-session",
    appSessionId: "app-unresumable",
    cwd: "/workspace",
    status: "idle",
    phase: "unknown",
    startedAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-02T00:00:00.000Z",
    counters: { toolCalls: 0, edits: 0, approvals: 0 },
    queue: { pendingCount: 0, items: [] },
    toolCallsSinceLastMessage: 0,
    subAgents: [],
  };

  lifecycle.reconcile([base, { ...base, id: "other-agent", agent: "other", providerSessionId: "provider-other" }], []);
  assert.deepEqual(store.list(), []);
});

test("AI session resume coordinator preserves identity and deduplicates concurrent starts", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "task-handoff-ai-history-resume-"));
  const history = new AiSessionHistoryStore({ dataDir: root });
  const registry = createAiSessionRegistry({ dir: path.join(root, "registry") });
  const item = historyItem(7, { id: "ai-resume", agent: "codex", providerSessionId: "provider-resume" });
  history.upsert(item);
  let starts = 0;
  let release;
  const coordinator = new AiSessionResumeCoordinator({
    history,
    registry,
    appSessions: () => [],
    startApp: async () => {
      starts += 1;
      await new Promise((resolve) => { release = resolve; });
      return { id: "app-resumed", status: "running" };
    },
  });

  const first = coordinator.resume(item.id);
  const second = coordinator.resume(item.id);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(starts, 1);
  release();
  assert.deepEqual(await Promise.all([first, second]), [
    { disposition: "resumed", aiSessionId: item.id, providerSessionId: item.providerSessionId, appSessionId: "app-resumed", creationSource: "app-session" },
    { disposition: "resumed", aiSessionId: item.id, providerSessionId: item.providerSessionId, appSessionId: "app-resumed", creationSource: "app-session" },
  ]);
  assert.equal(registry.get(item.id).providerSessionId, item.providerSessionId);
  assert.equal(history.get(item.id).id, item.id);
});

test("AI session resume coordinator reuses an authoritative running binding", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "task-handoff-ai-history-open-"));
  const history = new AiSessionHistoryStore({ dataDir: root });
  const registry = createAiSessionRegistry({ dir: path.join(root, "registry") });
  const item = historyItem(8, { id: "ai-open", agent: "claude", providerSessionId: "provider-open" });
  history.upsert(item);
  registry.restoreHistory(item);
  registry.applyAdapterSnapshot({
    agent: item.agent,
    appId: item.agent,
    appSessionId: "app-open",
    providerSessionId: item.providerSessionId,
    cwd: item.cwd,
    status: "idle",
  });
  const coordinator = new AiSessionResumeCoordinator({
    history,
    registry,
    appSessions: () => [{ id: "app-open", status: "running" }],
    startApp: () => { throw new Error("must not start"); },
  });

  assert.deepEqual(await coordinator.resume(item.id), {
    disposition: "already-open",
    aiSessionId: item.id,
    providerSessionId: item.providerSessionId,
    appSessionId: "app-open",
    creationSource: "app-session",
  });
});

test("AI session resume coordinator restores Direct history without launching an App", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "task-handoff-ai-history-direct-resume-"));
  const releasedSessions = [];
  const history = new AiSessionHistoryStore({ dataDir: root }, { onRemove: (sessionId) => releasedSessions.push(sessionId) });
  const registry = createAiSessionRegistry({ dir: path.join(root, "registry") });
  const item = historyItem(15, {
    id: "ai-direct-resume",
    creationSource: "ai-session",
    modelSelection: { modelEntityId: "model-old", modelName: "old-model" },
    reasoningEffort: "medium",
  });
  history.upsert(item);
  let providerResumes = 0;
  const coordinator = new AiSessionResumeCoordinator({
    history,
    registry,
    appSessions: () => [],
    startApp: () => { throw new Error("must not start an App"); },
    resumeProvider: async (entry) => {
      providerResumes += 1;
      assert.equal(entry.providerSessionId, item.providerSessionId);
      assert.deepEqual(entry.modelSelection, { modelEntityId: "model-new", modelName: "new-model" });
      assert.equal(entry.reasoningEffort, "high");
      return entry.modelSelection;
    },
  });

  assert.deepEqual(await coordinator.resume(item.id, { modelEntityId: "model-new", modelName: "new-model" }, "high"), {
    disposition: "resumed",
    aiSessionId: item.id,
    providerSessionId: item.providerSessionId,
    creationSource: "ai-session",
  });
  assert.equal(providerResumes, 1);
  assert.equal(registry.get(item.id).creationSource, "ai-session");
  assert.deepEqual(registry.get(item.id).modelSelection, { modelEntityId: "model-new", modelName: "new-model" });
  assert.equal(registry.get(item.id).reasoningEffort, "high");
  assert.equal(registry.get(item.id).appSessionId, undefined);
  assert.ok(Date.parse(registry.get(item.id).updatedAt) > Date.parse(item.lastActiveAt));
  assert.equal(history.get(item.id), undefined);
  assert.deepEqual(releasedSessions, []);
});

test("AI session resume keeps history when the provider does not keep the session active", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "task-handoff-ai-history-reaped-"));
  const history = new AiSessionHistoryStore({ dataDir: root });
  const registry = createAiSessionRegistry({ dir: path.join(root, "registry") });
  const item = historyItem(16, { id: "ai-reaped", creationSource: "ai-session" });
  history.upsert(item);
  const coordinator = new AiSessionResumeCoordinator({
    history,
    registry,
    appSessions: () => [],
    startApp: () => { throw new Error("must not start an App"); },
    resumeProvider: async () => {
      // Simulate convergence discarding the session right after the provider
      // reports a successful resume.
      registry.discard(item.id);
    },
  });

  await assert.rejects(coordinator.resume(item.id), (error) => error.code === "AI_SESSION_RESUME_UNAVAILABLE" && error.statusCode === 409);
  assert.equal(history.get(item.id).id, item.id);
  assert.equal(registry.get(item.id), undefined);
});

test("AI session resume coordinator retains history and permits retry after provider failure", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "task-handoff-ai-history-retry-"));
  const history = new AiSessionHistoryStore({ dataDir: root });
  const registry = createAiSessionRegistry({ dir: path.join(root, "registry") });
  const item = historyItem(9, { id: "ai-retry", providerSessionId: "provider-retry" });
  history.upsert(item);
  let attempts = 0;
  const coordinator = new AiSessionResumeCoordinator({
    history,
    registry,
    appSessions: () => [],
    startApp: () => {
      attempts += 1;
      if (attempts === 1) throw new Error("provider session missing");
      return { id: "app-retry", status: "running" };
    },
  });

  await assert.rejects(coordinator.resume(item.id), (error) => error.code === "AI_SESSION_RESUME_UNAVAILABLE" && error.statusCode === 409);
  assert.equal(history.get(item.id).id, item.id);
  assert.equal(registry.get(item.id), undefined);
  assert.equal((await coordinator.resume(item.id)).appSessionId, "app-retry");
  assert.equal(attempts, 2);
});

test("AI session resume keeps the original storage error when rollback also fails", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "task-handoff-ai-history-storage-rollback-"));
  const history = new AiSessionHistoryStore({ dataDir: root });
  const registry = createAiSessionRegistry({ dir: path.join(root, "registry") });
  const item = historyItem(17, { id: "ai-storage-rollback", creationSource: "ai-session" });
  history.upsert(item);
  const originalDiscard = registry.discard;
  registry.discard = () => {
    throw Object.assign(new Error("rollback has no space"), { code: "ENOSPC" });
  };
  try {
    const coordinator = new AiSessionResumeCoordinator({
      history,
      registry,
      appSessions: () => [],
      startApp: () => { throw new Error("must not start an App"); },
      resumeProvider: async (entry) => {
        const originalWrite = writeFileAtomic.sync;
        writeFileAtomic.sync = () => {
          throw Object.assign(new Error("no space left on device"), { code: "ENOSPC" });
        };
        try {
          registry.applyAdapterSnapshot({
            agent: "codex",
            providerSessionId: entry.providerSessionId,
            status: "running",
          }, { persistence: "strict" });
        } finally {
          writeFileAtomic.sync = originalWrite;
        }
        throw new Error("expected strict persistence failure");
      },
    });

    await assert.rejects(
      coordinator.resume(item.id),
      (error) => error.code === "AI_SESSION_STORAGE_FULL" && error.statusCode === 507,
    );
  } finally {
    registry.discard = originalDiscard;
  }
  assert.equal(history.get(item.id).id, item.id);
});

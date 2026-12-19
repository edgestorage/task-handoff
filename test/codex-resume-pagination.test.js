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
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.CommonJS,
      esModuleInterop: true,
      allowSyntheticDefaultImports: true,
    },
    fileName: filename,
  }).outputText;
  module._compile(output, filename);
};

const { CodexAppServerClient, CodexAppServerSessionBridge } = require("../packages/ai-session-runtime/src/codex-app-server.ts");
const { CodexAppServerRpcError } = require("../packages/ai-session-runtime/src/codex-app-server/client/client.ts");
const { createAiSessionRegistry } = require("../packages/ai-session-runtime/src/ai-session-registry.ts");

function summaryTurn(id, status, items) {
  return {
    id,
    status,
    startedAt: 1_700_000_000,
    completedAt: status === "inProgress" ? null : 1_700_000_060,
    itemsView: "summary",
    items,
  };
}

function userMessage(text) {
  return { type: "userMessage", id: `user_${text}`, content: [{ type: "text", text, text_elements: [] }] };
}

function agentMessage(text) {
  return { type: "agentMessage", id: `agent_${text}`, text };
}

test("Codex client sends excludeTurns on resume and pages turn summaries", async () => {
  const client = new CodexAppServerClient();
  const requests = [];
  client.request = async (method, params) => {
    requests.push({ method, params });
    if (method === "thread/resume") return { thread: { id: "thread_1", cwd: "/workspace", historyMode: "paginated" } };
    if (!params.cursor) {
      return {
        data: [
          summaryTurn("turn_3", "inProgress", [userMessage("third")]),
          summaryTurn("turn_2", "completed", [userMessage("second")]),
        ],
        nextCursor: "page_2",
      };
    }
    return {
      data: [summaryTurn("turn_1", "completed", [userMessage("first")])],
      nextCursor: null,
    };
  };

  const resumed = await client.resumeThread("thread_1", { excludeTurns: true });
  assert.equal(resumed.id, "thread_1");
  assert.deepEqual(requests[0], {
    method: "thread/resume",
    params: { threadId: "thread_1", excludeTurns: true },
  });

  const turns = await client.listThreadTurns("thread_1", {
    limit: 2,
    maxTurns: 3,
    sortDirection: "desc",
    itemsView: "summary",
  });
  assert.deepEqual(turns.map((turn) => turn.id), ["turn_3", "turn_2", "turn_1"]);
  assert.deepEqual(requests.slice(1), [
    {
      method: "thread/turns/list",
      params: { threadId: "thread_1", cursor: null, limit: 2, sortDirection: "desc", itemsView: "summary" },
    },
    {
      method: "thread/turns/list",
      params: { threadId: "thread_1", cursor: "page_2", limit: 2, sortDirection: "desc", itemsView: "summary" },
    },
  ]);
});

test("Codex client keeps thread/turns/list support scoped to each thread", async () => {
  const client = new CodexAppServerClient();
  client.request = async (_method, params) => {
    if (params.threadId === "legacy") {
      throw new CodexAppServerRpcError("thread/turns/list is not supported yet", -32601);
    }
    return { data: [summaryTurn("turn_1", "completed", [])], nextCursor: null };
  };
  assert.equal(await client.listThreadTurns("legacy"), undefined);
  assert.deepEqual((await client.listThreadTurns("paginated")).map((turn) => turn.id), ["turn_1"]);
});

test("paginated recovery settles a completed turn without loading full history", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "task-handoff-codex-paginated-recovery-"));
  const registry = createAiSessionRegistry({ dir: path.join(root, "ai-sessions") });
  const session = registry.start({
    agent: "codex",
    creationSource: "ai-session",
    providerSessionId: "thread_paginated",
    cwd: "/workspace",
    status: "idle",
    phase: "unknown",
  });
  registry.applyRealtimeEvent(session.id, {
    kind: "turn-started",
    activeTurnId: "turn_active",
    providerTurnId: "turn_active",
    userPrompt: "fix it",
    source: "control",
  });
  const before = registry.get(session.id);
  assert.equal(before.status, "running");
  assert.equal(before.activeTurnId, "turn_active");

  const calls = [];
  class PaginatedCodexClient extends EventEmitter {
    async start() {}
    stop() {}
    async listLoadedThreadIds() { return []; }
    supportsPaginatedTimeline() { return true; }
    async resumeThread(threadId, options = {}) {
      calls.push({ method: "thread/resume", threadId, options });
      return {
        id: threadId,
        cwd: "/workspace",
        historyMode: "paginated",
        status: { type: "idle" },
        turns: [],
      };
    }
    async listThreadTurns(threadId, options = {}) {
      calls.push({ method: "thread/turns/list", threadId, options });
      return [
        summaryTurn("turn_active", "completed", [
          userMessage("fix it"),
          agentMessage("done"),
        ]),
      ];
    }
    async listThreadItems(threadId, turnId) {
      calls.push({ method: "thread/items/list", threadId, turnId });
      return [];
    }
  }

  const bridge = new CodexAppServerSessionBridge(registry, new PaginatedCodexClient());
  try {
    await bridge.sync();
  } finally {
    bridge.stop();
  }

  assert.deepEqual(calls, [
    {
      method: "thread/resume",
      threadId: "thread_paginated",
      options: { excludeTurns: true },
    },
    {
      method: "thread/turns/list",
      threadId: "thread_paginated",
      options: { limit: 50, maxTurns: 50, sortDirection: "desc", itemsView: "summary" },
    },
  ]);
  const after = registry.get(session.id);
  assert.equal(after.status, "idle");
  assert.equal(after.phase, "unknown");
  assert.equal(after.activeTurnId, undefined);
  assert.equal(after.lastMessage, "done");
  assert.equal(after.turns.find((turn) => turn.id === "turn_active").status, "completed");
});

test("paginated recovery loads items only for the active turn", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "task-handoff-codex-paginated-active-"));
  const registry = createAiSessionRegistry({ dir: path.join(root, "ai-sessions") });
  const session = registry.start({
    agent: "codex",
    creationSource: "ai-session",
    providerSessionId: "thread_active",
    cwd: "/workspace",
    status: "idle",
    phase: "unknown",
  });
  registry.applyRealtimeEvent(session.id, {
    kind: "turn-started",
    activeTurnId: "turn_active",
    providerTurnId: "turn_active",
    userPrompt: "keep going",
    source: "control",
  });
  const itemReads = [];
  class ActiveTurnCodexClient extends EventEmitter {
    async start() {}
    stop() {}
    async listLoadedThreadIds() { return []; }
    supportsPaginatedTimeline() { return true; }
    async resumeThread(threadId) {
      return {
        id: threadId,
        cwd: "/workspace",
        historyMode: "paginated",
        status: { type: "active" },
        turns: [],
      };
    }
    async listThreadTurns() {
      return [
        summaryTurn("turn_active", "inProgress", [userMessage("keep going")]),
        summaryTurn("turn_old", "completed", [userMessage("older"), agentMessage("done older")]),
      ];
    }
    async listThreadItems(threadId, turnId) {
      itemReads.push({ threadId, turnId });
      return [
        { turnId, item: userMessage("keep going") },
        {
          turnId,
          item: {
            type: "commandExecution",
            id: "command_live",
            command: "pnpm test",
            status: "inProgress",
          },
        },
      ];
    }
  }

  const bridge = new CodexAppServerSessionBridge(registry, new ActiveTurnCodexClient());
  try {
    await bridge.sync();
  } finally {
    bridge.stop();
  }

  assert.deepEqual(itemReads, [{ threadId: "thread_active", turnId: "turn_active" }]);
  const after = registry.get(session.id);
  assert.equal(after.status, "running");
  assert.equal(after.activeTurnId, "turn_active");
  assert.equal(after.currentTool?.id, "command_live");
  assert.equal(after.turns.find((turn) => turn.id === "turn_active").status, "running");
  assert.equal(after.turns.find((turn) => turn.id === "turn_old").status, "completed");
});

test("control actions subscribe a loaded thread on the current connection", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "task-handoff-codex-loaded-subscribe-"));
  const registry = createAiSessionRegistry({ dir: path.join(root, "ai-sessions") });
  const session = registry.start({
    agent: "codex",
    creationSource: "ai-session",
    providerSessionId: "thread_loaded",
    cwd: "/workspace",
    status: "idle",
    phase: "unknown",
  });
  const resumes = [];
  class LoadedSubscribeCodexClient extends EventEmitter {
    async start() {}
    stop() {}
    async listLoadedThreadIds() { return ["thread_loaded"]; }
    supportsPaginatedTimeline() { return true; }
    async resumeThread(threadId, options = {}) {
      resumes.push({ threadId, options });
      return {
        id: threadId,
        cwd: "/workspace",
        historyMode: "paginated",
        status: { type: "idle" },
        turns: [],
      };
    }
    async listThreadTurns() {
      return [summaryTurn("turn_existing", "completed", [userMessage("old"), agentMessage("old reply")])];
    }
    async startTurn() { return { turnId: "turn_new" }; }
  }

  const client = new LoadedSubscribeCodexClient();
  const bridge = new CodexAppServerSessionBridge(registry, client);
  try {
    await bridge.ensureReady();
    const result = await bridge.sendMessage(registry.get(session.id), { message: "hello" });
    assert.equal(result.turnId, "turn_new");
  } finally {
    bridge.stop();
  }

  assert.deepEqual(resumes, [{ threadId: "thread_loaded", options: { excludeTurns: true } }]);
});

test("paginated hydration preserves existing sub-agents outside loaded history", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "task-handoff-codex-subagents-"));
  const registry = createAiSessionRegistry({ dir: path.join(root, "ai-sessions") });
  const session = registry.start({
    agent: "codex",
    creationSource: "ai-session",
    providerSessionId: "thread_subagents",
    cwd: "/workspace",
    status: "idle",
    phase: "unknown",
  });
  registry.applyRealtimeEvent(session.id, {
    kind: "turn-started",
    activeTurnId: "turn_active",
    providerTurnId: "turn_active",
    userPrompt: "work",
    source: "control",
  });
  registry.patch(session.id, {
    subAgents: [{
      threadId: "child_old",
      status: "running",
      updatedAt: "2026-12-19T00:00:00.000Z",
    }],
  });
  class SubAgentCodexClient extends EventEmitter {
    async start() {}
    stop() {}
    async listLoadedThreadIds() { return []; }
    supportsPaginatedTimeline() { return true; }
    async resumeThread(threadId) {
      return {
        id: threadId,
        cwd: "/workspace",
        historyMode: "paginated",
        status: { type: "idle" },
        turns: [],
      };
    }
    async listThreadTurns() {
      return [summaryTurn("turn_active", "completed", [userMessage("hi"), agentMessage("done")])];
    }
  }
  const bridge = new CodexAppServerSessionBridge(registry, new SubAgentCodexClient());
  try {
    await bridge.sync();
  } finally {
    bridge.stop();
  }
  assert.equal(registry.get(session.id).status, "idle");
  assert.deepEqual(registry.get(session.id).subAgents.map((agent) => agent.threadId), ["child_old"]);
});

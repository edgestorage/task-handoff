import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import type { AiSessionBuiltinModelSelection, AiSessionHistoryItem } from "@task-handoff/protocol/ai-sessions";
import { AiSessionController } from "../src/ai-session-control.ts";
import { AiSessionCreateCoordinator } from "../src/ai-session-create.ts";
import { AiSessionRegistry } from "../src/ai-session-registry.ts";
import { AiSessionResumeCoordinator } from "../src/ai-session-resume.ts";

const builtinSelection: AiSessionBuiltinModelSelection = {
  builtinProvider: "openai",
  modelName: "GPT-5",
  modelUpstreamName: "gpt-5",
};

function assertUnsupported(error: unknown) {
  return Boolean(error && typeof error === "object"
    && "code" in error && error.code === "AI_SESSION_MODEL_SELECTION_UNSUPPORTED"
    && "statusCode" in error && error.statusCode === 409);
}

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "task-handoff-model-context-"));
  const registry = new AiSessionRegistry({ dir });
  const controller = new AiSessionController(registry);
  const providerCalls: string[] = [];
  controller.register({
    agent: "claude",
    async createSession() {
      providerCalls.push("createSession");
      throw new Error("unexpected create");
    },
    async updateModelSelection() {
      providerCalls.push("updateModelSelection");
      throw new Error("unexpected update");
    },
    async interrupt() {
      throw new Error("unexpected interrupt");
    },
  });
  return { dir, registry, controller, providerCalls };
}

test("create coordinator rejects built-in selections for non-Codex agents before starting providers", async () => {
  const { registry, controller, providerCalls } = setup();
  let ensured = 0;
  const create = new AiSessionCreateCoordinator({
    registry,
    controller,
    ensureProvider: async () => { ensured += 1; },
  });

  await assert.rejects(
    () => create.create({
      agent: "claude",
      cwd: "/workspace",
      message: "hello",
      clientRequestId: "create_claude_builtin",
      modelSelection: builtinSelection,
    }),
    assertUnsupported,
  );
  assert.equal(ensured, 0);
  assert.deepEqual(providerCalls, []);
});

test("controller rejects built-in model switches for non-Codex sessions before calling providers", async () => {
  const { registry, controller, providerCalls } = setup();
  const session = registry.start({
    agent: "claude",
    creationSource: "ai-session",
    providerSessionId: "claude-session",
    modelSelection: { modelEntityId: "mdl_claude", modelName: "Claude" },
    cwd: "/workspace",
    status: "idle",
  });

  await assert.rejects(
    () => controller.updateModelSelection(session.id, builtinSelection),
    assertUnsupported,
  );
  assert.deepEqual(providerCalls, []);
});

test("resume coordinator rejects built-in selections for non-Codex history before restoring it", async () => {
  const { registry } = setup();
  const item: AiSessionHistoryItem = {
    id: "ais_claude_builtin",
    agent: "claude",
    creationSource: "ai-session",
    providerSessionId: "claude-thread",
    cwd: "/workspace",
    lastActiveAt: new Date().toISOString(),
    modelSelection: builtinSelection,
  };
  let resumed = 0;
  const resume = new AiSessionResumeCoordinator({
    history: {
      get: (id: string) => id === item.id ? item : undefined,
      activate: () => undefined,
    } as never,
    registry,
    appSessions: () => [],
    startApp: () => { throw new Error("unexpected app start"); },
    resumeProvider: async () => { resumed += 1; },
  });

  await assert.rejects(() => resume.resume(item.id), assertUnsupported);
  assert.equal(resumed, 0);
  assert.equal(registry.get(item.id), undefined);
});

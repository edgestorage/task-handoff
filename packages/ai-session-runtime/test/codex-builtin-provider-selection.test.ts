import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import type { AiSessionBuiltinModelSelection, AiSessionModelSelection, AiSessionStatus } from "@task-handoff/protocol/ai-sessions";
import { AiSessionNextInputGenerationError } from "../src/ai-session-next-input.ts";
import { AiSessionRegistry } from "../src/ai-session-registry.ts";
import { CodexAppServerSessionBridge } from "../src/codex-app-server.ts";

const builtinSelection: AiSessionBuiltinModelSelection = {
  builtinProvider: "openai",
  modelName: "GPT-5",
  modelUpstreamName: "gpt-5",
};

function errorCode(error: unknown) {
  return error && typeof error === "object" && "code" in error ? String(error.code) : undefined;
}

function errorStatus(error: unknown) {
  return error && typeof error === "object" && "statusCode" in error ? Number(error.statusCode) : undefined;
}

function projectSelection(modelProvider: string, model: string): AiSessionModelSelection | undefined {
  if (modelProvider === "openai") {
    const displayName = model === "gpt-5" ? "GPT-5" : model === "gpt-5-mini" ? "GPT-5 Mini" : model;
    return { builtinProvider: "openai", modelName: displayName, modelUpstreamName: model };
  }
  if (!modelProvider.startsWith("task-handoff-")) return undefined;
  const modelEntityId = modelProvider.slice("task-handoff-".length);
  return { modelEntityId, modelName: model === "custom-upstream" ? "Custom" : model, modelUpstreamName: model };
}

class RecordingCodexClient extends EventEmitter {
  readonly calls: Array<{ method: string; input?: unknown }> = [];
  readonly threads = new Map<string, Record<string, unknown>>();

  async start() {
    this.calls.push({ method: "start" });
  }

  stop() {
    this.calls.push({ method: "stop" });
  }

  async listLoadedThreadIds() {
    this.calls.push({ method: "listLoadedThreadIds" });
    return [...this.threads.keys()];
  }

  async startThread(options: Record<string, unknown>) {
    this.calls.push({ method: "startThread", input: options });
    const thread = {
      id: "thread-new",
      cwd: options.cwd,
      model: options.model,
      modelProvider: options.modelProvider,
      historyMode: "paginated",
    };
    this.threads.set("thread-new", thread);
    return thread;
  }

  async resumeThread(threadId: string, options: Record<string, unknown> = {}) {
    this.calls.push({ method: "resumeThread", input: { threadId, ...options } });
    const existing = this.threads.get(threadId) || { id: threadId, cwd: "/workspace" };
    const thread = {
      ...existing,
      id: threadId,
      cwd: existing.cwd || "/workspace",
      ...(options.model ? { model: options.model } : {}),
      ...(options.modelProvider ? { modelProvider: options.modelProvider } : {}),
    };
    this.threads.set(threadId, thread);
    return thread;
  }

  async forkThread(options: Record<string, unknown>) {
    this.calls.push({ method: "forkThread", input: options });
    return {
      id: `${options.threadId as string}-fork`,
      cwd: options.cwd || "/workspace",
      model: options.model,
      modelProvider: options.modelProvider,
    };
  }

  async readThread(threadId: string) {
    this.calls.push({ method: "readThread", input: threadId });
    return this.threads.get(threadId);
  }

  async updateThreadSettings(threadId: string, settings: { model?: string; effort?: string }) {
    this.calls.push({ method: "updateThreadSettings", input: { threadId, ...settings } });
    const thread = this.threads.get(threadId);
    if (settings.model && thread) thread.model = settings.model;
    if (settings.effort && thread) thread.reasoningEffort = settings.effort;
    return {
      ...(settings.model ? { model: settings.model } : {}),
      ...(settings.effort ? { effort: settings.effort } : {}),
      ...(thread?.modelProvider ? { modelProvider: thread.modelProvider } : {}),
    };
  }

  supportsThreadSettingsUpdate() {
    return true;
  }

  async archiveThread(threadId: string) {
    this.calls.push({ method: "archiveThread", input: threadId });
  }

  async unarchiveThread(threadId: string) {
    this.calls.push({ method: "unarchiveThread", input: threadId });
  }

  async unsubscribeThread(threadId: string) {
    this.calls.push({ method: "unsubscribeThread", input: threadId });
  }

  async deleteThread(threadId: string) {
    this.calls.push({ method: "deleteThread", input: threadId });
  }

  async runEphemeralStructuredTurn(options: Record<string, unknown>) {
    this.calls.push({ method: "runEphemeralStructuredTurn", input: options });
    return "{\"suggestion\":\"next\"}";
  }
}

function setup(options: { allowBuiltin?: boolean } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "task-handoff-codex-builtin-"));
  const registry = new AiSessionRegistry({ dir });
  const builtinSession = registry.start({
    agent: "codex",
    creationSource: "ai-session",
    providerSessionId: "thread-builtin",
    modelSelection: builtinSelection,
    reasoningEffort: "medium",
    cwd: "/workspace",
    status: "idle",
  });
  const entitySelection: AiSessionModelSelection = {
    modelEntityId: "mdl_entity",
    modelName: "Custom",
    modelUpstreamName: "custom-upstream",
  };
  const entitySession = registry.start({
    agent: "codex",
    creationSource: "ai-session",
    providerSessionId: "thread-entity",
    modelSelection: entitySelection,
    reasoningEffort: "medium",
    cwd: "/workspace",
    status: "idle",
  });
  const client = new RecordingCodexClient();
  const allowBuiltin = options.allowBuiltin ?? true;
  client.threads.set("thread-builtin", { id: "thread-builtin", cwd: "/workspace", model: "gpt-5", modelProvider: "openai" });
  client.threads.set("thread-entity", { id: "thread-entity", cwd: "/workspace", model: "custom-upstream", modelProvider: "task-handoff-mdl_entity" });
  const bridge = new CodexAppServerSessionBridge(registry, client, {
    resolveModelSelection: (selection) => {
      if ("builtinProvider" in selection) {
        return allowBuiltin
          ? { model: selection.modelUpstreamName, modelProvider: selection.builtinProvider }
          : { model: selection.modelUpstreamName, modelProvider: "task-handoff-mdl_entity" };
      }
      return { model: selection.modelUpstreamName ?? selection.modelName, modelProvider: `task-handoff-${selection.modelEntityId}` };
    },
    projectModelSelection: (modelProvider, model) => {
      if (modelProvider === "openai" && !allowBuiltin) return undefined;
      return projectSelection(modelProvider, model);
    },
  });
  return { bridge, client, builtinSession, entitySession, entitySelection };
}

test("Codex bridge creates and resumes built-in selections with explicit openai provider", async () => {
  const { bridge, client } = setup();
  try {
    const created = await bridge.createSession({ cwd: "/workspace", modelSelection: builtinSelection });
    assert.deepEqual(created.modelSelection, builtinSelection);
    const start = client.calls.find((call) => call.method === "startThread");
    assert.equal((start?.input as Record<string, unknown>).modelProvider, "openai");
    assert.equal((start?.input as Record<string, unknown>).model, "gpt-5");

    const resumed = await bridge.resumeSession("thread-new", builtinSelection);
    assert.deepEqual(resumed, builtinSelection);
    const resumes = client.calls.filter((call) => call.method === "resumeThread");
    assert.equal((resumes.at(-1)?.input as Record<string, unknown>).modelProvider, "openai");
  } finally {
    bridge.stop();
  }
});

test("Codex bridge rejects a built-in selection resolved to another provider", async () => {
  const { bridge, client } = setup({ allowBuiltin: false });
  try {
    await assert.rejects(
      () => bridge.createSession({ cwd: "/workspace", modelSelection: builtinSelection }),
      (error: unknown) => errorCode(error) === "AI_SESSION_MODEL_SELECTION_UNSUPPORTED" && errorStatus(error) === 409,
    );
    assert.equal(client.calls.some((call) => call.method === "startThread"), false);
  } finally {
    bridge.stop();
  }
});

test("Codex bridge switches between official and custom sources using archive/resume", async () => {
  const { bridge, client, builtinSession, entitySession, entitySelection } = setup();
  try {
    const startsBefore = client.calls.filter((call) => call.method === "start").length;
    const toBuiltin = await bridge.updateModelSelection(entitySession, builtinSelection);
    assert.deepEqual(toBuiltin, builtinSelection);
    assert.ok(client.calls.some((call) => call.method === "archiveThread" && call.input === "thread-entity"));
    const resumedToBuiltin = client.calls.filter((call) => call.method === "resumeThread").at(-1)?.input as Record<string, unknown>;
    assert.equal(resumedToBuiltin.threadId, "thread-entity");
    assert.equal(resumedToBuiltin.modelProvider, "openai");

    client.calls.length = 0;
    const toEntity = await bridge.updateModelSelection(builtinSession, entitySelection);
    assert.deepEqual(toEntity, entitySelection);
    assert.ok(client.calls.some((call) => call.method === "archiveThread" && call.input === "thread-builtin"));
    const resumedToEntity = client.calls.filter((call) => call.method === "resumeThread").at(-1)?.input as Record<string, unknown>;
    assert.equal(resumedToEntity.threadId, "thread-builtin");
    assert.equal(resumedToEntity.modelProvider, "task-handoff-mdl_entity");
    assert.equal(client.calls.some((call) => call.method === "stop"), false);
    assert.equal(client.calls.filter((call) => call.method === "start").length, startsBefore);
  } finally {
    bridge.stop();
  }
});

test("Codex bridge updates official models within the same source through thread settings", async () => {
  const { bridge, client, builtinSession } = setup();
  try {
    const next: AiSessionBuiltinModelSelection = {
      builtinProvider: "openai",
      modelName: "GPT-5 Mini",
      modelUpstreamName: "gpt-5-mini",
    };
    const actual = await bridge.updateModelSelection(builtinSession, next);
    assert.deepEqual(actual, next);
    assert.ok(client.calls.some((call) => call.method === "updateThreadSettings"
      && (call.input as Record<string, unknown>).model === "gpt-5-mini"));
    assert.equal(client.calls.some((call) => call.method === "archiveThread"), false);
  } finally {
    bridge.stop();
  }
});

test("Codex auxiliary suggestions never inherit or execute an official default", async () => {
  const { bridge, client, builtinSession } = setup();
  try {
    await assert.rejects(
      () => bridge.generateNextInputSuggestion(builtinSession as AiSessionStatus, "next", new AbortController().signal),
      (error: unknown) => error instanceof AiSessionNextInputGenerationError
        && error.code === "AI_SESSION_NEXT_INPUT_MODEL_UNRESOLVED",
    );

    const noSelection = {
      ...builtinSession,
      id: "session-without-selection",
      modelSelection: undefined,
      providerSessionId: "thread-default-openai",
    } as AiSessionStatus;
    client.threads.set("thread-default-openai", {
      id: "thread-default-openai",
      cwd: "/workspace",
      model: "gpt-5",
      modelProvider: "openai",
    });
    await assert.rejects(
      () => bridge.generateNextInputSuggestion(noSelection, "next", new AbortController().signal),
      (error: unknown) => error instanceof AiSessionNextInputGenerationError
        && error.code === "AI_SESSION_NEXT_INPUT_MODEL_UNRESOLVED",
    );
    assert.equal(client.calls.some((call) => call.method === "runEphemeralStructuredTurn"), false);
  } finally {
    bridge.stop();
  }
});

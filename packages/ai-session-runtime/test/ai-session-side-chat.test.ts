import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import type { AiSessionStatus } from "@task-handoff/protocol/ai-sessions";
import { AiSessionCloseCoordinator } from "../src/ai-session-close.ts";
import { AiSessionController, type AiSessionControlProvider, type AiSessionProviderSideChatInput, type AiSessionProviderSideChatResult } from "../src/ai-session-control.ts";
import { AiSessionHistoryStore } from "../src/ai-session-history-store.ts";
import { AiSessionRegistry } from "../src/ai-session-registry.ts";
import { AiSessionSideChatCoordinator } from "../src/ai-session-side-chat.ts";
import { CodexAppServerClient } from "../src/codex-app-server/client/client.ts";
import { CodexAppServerSessionBridge, codexTimelineHistorySource } from "../src/codex-app-server.ts";
import { CodexAppServerSessionProjector } from "../src/codex-app-server/session/projector.ts";
import { CodexTimelineStore } from "../src/codex-app-server/session/timeline-store.ts";

const now = "2026-12-05T00:00:00.000Z";

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "task-handoff-side-chat-"));
}

function errorCode(error: unknown) {
  return error && typeof error === "object" && "code" in error ? String(error.code) : undefined;
}

class FakeSideChatProvider implements AiSessionControlProvider {
  readonly agent = "codex";
  private readonly registry: AiSessionRegistry;
  forks = 0;
  deletes: string[] = [];
  unsubscribes: string[] = [];
  archives: string[] = [];
  project = true;
  failProjection = false;
  failDelete = false;

  constructor(registry: AiSessionRegistry) {
    this.registry = registry;
  }

  async forkSideChat(input: AiSessionProviderSideChatInput): Promise<AiSessionProviderSideChatResult> {
    this.forks += 1;
    const providerSessionId = `thread-side-${this.forks}`;
    const lineage = { kind: "side-chat" as const, parentProviderSessionId: input.source.providerSessionId! };
    if (this.project) {
      this.registry.applyAdapterSnapshot({
        source: "control",
        observedAt: now,
        agent: this.agent,
        creationSource: "ai-session",
        providerSessionId,
        lineage: this.failProjection ? { kind: "fork", parentProviderSessionId: input.source.providerSessionId! } : lineage,
        cwd: input.source.cwd,
        status: "idle",
        phase: "unknown",
      });
    }
    return {
      providerSessionId,
      cwd: input.source.cwd || "/workspace",
      creationSource: "ai-session",
      lineage,
    };
  }

  async deleteSession(providerSessionId: string) {
    if (this.failDelete) throw new Error("provider delete failed");
    this.deletes.push(providerSessionId);
  }

  async unsubscribeSession(providerSessionId: string) {
    this.unsubscribes.push(providerSessionId);
  }

  async archiveSession(providerSessionId: string) {
    this.archives.push(providerSessionId);
  }

  async interrupt(): Promise<never> {
    throw new Error("not used");
  }
}

function setup(options: { sideChat?: boolean; dir?: string } = {}) {
  const dir = options.dir || tempDir();
  const registry = new AiSessionRegistry({ dir });
  const controller = new AiSessionController(registry);
  const provider = new FakeSideChatProvider(registry);
  controller.register(provider);
  const parent = registry.start({
    agent: "codex",
    creationSource: "ai-session",
    providerSessionId: "thread-parent",
    cwd: "/workspace",
    storyId: "story_side_chat",
    status: "idle",
  });
  if (options.sideChat !== false) {
    registry.patch(parent.id, { actions: { sideChat: { ephemeral: true } } });
  }
  const diagnostics: Array<Record<string, unknown>> = [];
  let closeFailure: Error | undefined;
  const sideChats = new AiSessionSideChatCoordinator({
    registry,
    controller,
    closeSideChat: (aiSessionId) => {
      if (closeFailure) return Promise.reject(closeFailure);
      const session = registry.get(aiSessionId);
      if (session?.providerSessionId) void provider.deleteSession(session.providerSessionId);
      registry.discard(aiSessionId);
      return Promise.resolve();
    },
    materializationTimeoutMs: 40,
    onDiagnostic: (diagnostic) => diagnostics.push(diagnostic),
  });
  return {
    dir,
    registry,
    controller,
    provider,
    parent,
    sideChats,
    diagnostics,
    failClose(value: Error | undefined) { closeFailure = value; },
  };
}

test("side-chat create is idempotent, parent-scoped, and inherits Story context", async () => {
  const { parent, provider, sideChats } = setup();
  const created = await sideChats.create(parent.id, { clientRequestId: "side-request-1" });
  assert.equal(created.disposition, "created");
  assert.equal(created.parentAiSessionId, parent.id);
  assert.equal(provider.forks, 1);

  const summary = sideChats.active(parent.id).items[0];
  assert.equal(summary?.aiSessionId, created.aiSessionId);
  assert.equal(summary?.parentAiSessionId, parent.id);

  const retried = await sideChats.create(parent.id, { clientRequestId: "side-request-1" });
  assert.equal(retried.disposition, "already-created");
  assert.equal(retried.aiSessionId, created.aiSessionId);
  assert.equal(provider.forks, 1);
});

test("side-chat create rejects unsupported parents and side-chat parents", async () => {
  const unsupported = setup({ sideChat: false });
  await assert.rejects(
    unsupported.sideChats.create(unsupported.parent.id, { clientRequestId: "unsupported" }),
    (error: unknown) => errorCode(error) === "AI_SESSION_SIDE_CHAT_UNSUPPORTED",
  );

  const { parent, sideChats } = setup();
  const created = await sideChats.create(parent.id, { clientRequestId: "parent-request" });
  await assert.rejects(
    sideChats.create(created.aiSessionId, { clientRequestId: "nested-request" }),
    (error: unknown) => errorCode(error) === "AI_SESSION_SIDE_CHAT_PARENT_INVALID",
  );
});

test("projection timeout compensates the provider thread and keeps no operation", async () => {
  const { parent, provider, sideChats, diagnostics } = setup();
  provider.project = false;
  await assert.rejects(
    sideChats.create(parent.id, { clientRequestId: "timeout-request" }),
    (error: unknown) => errorCode(error) === "AI_SESSION_SIDE_CHAT_PROJECTION_FAILED",
  );
  assert.deepEqual(provider.deletes, ["thread-side-1"]);
  assert.deepEqual(provider.unsubscribes, ["thread-side-1"]);
  assert.equal(diagnostics.some((diagnostic) => diagnostic.code === "AI_SESSION_SIDE_CHAT_COMPENSATED"), true);
  assert.equal(sideChats.active(parent.id).items.length, 0);
});

test("wrong projected lineage fails and compensates", async () => {
  const { parent, provider, sideChats } = setup();
  provider.failProjection = true;
  await assert.rejects(
    sideChats.create(parent.id, { clientRequestId: "bad-lineage" }),
    (error: unknown) => errorCode(error) === "AI_SESSION_SIDE_CHAT_PROJECTION_FAILED",
  );
  assert.deepEqual(provider.deletes, ["thread-side-1"]);
  assert.equal(sideChats.active(parent.id).items.length, 0);
});

test("delete failure preserves the side chat and a successful retry clears idempotency", async () => {
  const { parent, registry, provider, sideChats, failClose } = setup();
  const created = await sideChats.create(parent.id, { clientRequestId: "delete-request" });
  failClose(new Error("close failed"));
  await assert.rejects(
    sideChats.delete(parent.id, created.aiSessionId),
    (error: unknown) => errorCode(error) === "AI_SESSION_SIDE_CHAT_DELETE_FAILED",
  );
  assert.equal(registry.get(created.aiSessionId)?.id, created.aiSessionId);

  failClose(undefined);
  const deleted = await sideChats.delete(parent.id, created.aiSessionId);
  assert.equal(deleted.disposition, "deleted");
  assert.equal(registry.get(created.aiSessionId), undefined);

  const recreated = await sideChats.create(parent.id, { clientRequestId: "delete-request" });
  assert.equal(recreated.disposition, "created");
  assert.notEqual(recreated.aiSessionId, created.aiSessionId);
  assert.equal(provider.forks, 2);
});

test("closing a parent deletes side chats before archiving the root", async () => {
  const { dir, parent, registry, controller, provider, sideChats } = setup();
  const created = await sideChats.create(parent.id, { clientRequestId: "cascade-request" });
  const history = new AiSessionHistoryStore({ dataDir: dir });
  const close = new AiSessionCloseCoordinator({
    registry,
    controller,
    history,
    stopApp: () => undefined,
  });

  await close.close(parent.id);
  assert.equal(registry.get(created.aiSessionId), undefined);
  assert.equal(registry.get(parent.id), undefined);
  assert.deepEqual(provider.deletes, ["thread-side-1"]);
  assert.deepEqual(provider.archives, ["thread-parent"]);
  assert.deepEqual(history.list().map((item) => item.id), [parent.id]);
});

test("a new registry never restores an ephemeral side chat from disk", async () => {
  const { dir, parent, registry, sideChats } = setup();
  const created = await sideChats.create(parent.id, { clientRequestId: "restart-request" });
  assert.equal(registry.get(created.aiSessionId)?.id, created.aiSessionId);

  const restarted = new AiSessionRegistry({ dir });
  assert.equal(restarted.get(parent.id)?.id, parent.id);
  assert.equal(restarted.get(created.aiSessionId), undefined);
  assert.equal(restarted.all().some((session) => session.lineage?.kind === "side-chat"), false);
});

test("root selector excludes side chats while direct lookup remains available", async () => {
  const { parent, registry, sideChats } = setup();
  const created = await sideChats.create(parent.id, { clientRequestId: "root-selector" });
  assert.deepEqual(registry.rootSessions().map((session: AiSessionStatus) => session.id), [parent.id]);
  assert.equal(registry.get(created.aiSessionId)?.id, created.aiSessionId);
  assert.deepEqual(registry.sideChatsForParent(parent.id).map((session) => session.id), [created.aiSessionId]);
});

test("app-server reset discards side chats, their timeline, and stale idempotency", async () => {
  const { dir, parent, registry, provider, sideChats } = setup();
  const created = await sideChats.create(parent.id, { clientRequestId: "provider-reset" });

  const timelineDir = path.join(dir, "codex-timeline");
  const timeline = new CodexTimelineStore(timelineDir);
  timeline.replace("thread-parent", []);
  timeline.replace("thread-side-1", []);

  class FakeClient extends EventEmitter {
    async start() {}
    stop() {}
    async listLoadedThreadIds() { return []; }
  }

  let bridge: CodexAppServerSessionBridge | undefined;
  let eventSourceClosed = 0;
  bridge = new CodexAppServerSessionBridge(registry, new FakeClient(), {
    timelineStorePath: timelineDir,
    onEventSourceClose: () => {
      eventSourceClosed += 1;
      bridge?.retainTimelineHistory(
        registry.all()
          .filter((session) => session.agent === "codex")
          .flatMap((session) => session.providerSessionId ? [session.providerSessionId] : []),
      );
    },
  });

  (bridge as unknown as { connection: { client: FakeClient } }).connection.client.emit("disconnect");

  assert.equal(eventSourceClosed, 1);
  assert.equal(registry.get(created.aiSessionId), undefined);
  assert.equal(registry.get(parent.id)?.id, parent.id);
  assert.equal(fs.readdirSync(timelineDir).length, 1);

  const retried = await sideChats.create(parent.id, { clientRequestId: "provider-reset" });
  assert.equal(retried.disposition, "created");
  assert.notEqual(retried.aiSessionId, created.aiSessionId);
  assert.equal(provider.forks, 2);
});

test("Codex client deletes a thread that violates the ephemeral fork contract", async () => {
  const requests: Array<{ method: string; params: Record<string, unknown> }> = [];
  const client = new CodexAppServerClient({ resolveVersion: async () => "0.165.0" });
  await client.resolveAppServerVersion();
  client.request = async (method, params) => {
    requests.push({ method, params: params as Record<string, unknown> });
    if (method === "thread/fork") {
      return { thread: { id: "thread-invalid", cwd: "/workspace", ephemeral: false } } as never;
    }
    if (method === "thread/delete") return {} as never;
    throw new Error(`unexpected request: ${method}`);
  };

  await assert.rejects(
    client.forkThread({ threadId: "thread-parent", ephemeral: true, excludeTurns: true }),
    /did not return an ephemeral thread/,
  );
  assert.deepEqual(requests.map((request) => request.method), ["thread/fork", "thread/delete"]);
  assert.equal(requests[0]?.params.ephemeral, true);
  assert.equal(requests[0]?.params.excludeTurns, true);
  assert.equal(requests[0]?.params.attachToSource, undefined);
  assert.deepEqual(requests[1]?.params, { threadId: "thread-invalid" });
});

test("ephemeral side-chat threads project into authority while other ephemeral threads stay hidden", () => {
  const { registry } = setup();
  const projector = new CodexAppServerSessionProjector({
    registry,
    findSession: (threadId) => registry.getByProviderSessionId("codex", threadId),
    clearApprovalSession: () => undefined,
    attachApprovalLifecycle: (_sessionId, lifecycle) => lifecycle,
    latestApprovalSummary: () => undefined,
    threadForkSupported: () => true,
    threadSideChatSupported: () => true,
  });

  projector.applyThreadSnapshot({
    id: "thread-side",
    cwd: "/workspace",
    ephemeral: true,
    turns: [],
    status: { type: "idle" },
  } as never, {
    creationSource: "ai-session",
    lineage: { kind: "side-chat", parentProviderSessionId: "thread-parent" },
  });
  assert.equal(registry.getByProviderSessionId("codex", "thread-side")?.lineage?.kind, "side-chat");

  projector.applyThreadSnapshot({
    id: "thread-structured",
    cwd: "/workspace",
    ephemeral: true,
    turns: [],
    status: { type: "idle" },
  } as never, { creationSource: "ai-session" });
  assert.equal(registry.getByProviderSessionId("codex", "thread-structured"), undefined);
});

test("ephemeral side-chat Timeline never uses inherited native pagination", () => {
  assert.equal(codexTimelineHistorySource({ ephemeral: true, historyMode: "paginated" }), "adapter-store");
  assert.equal(codexTimelineHistorySource({ ephemeral: false, historyMode: "paginated" }), "codex-native");
  assert.equal(codexTimelineHistorySource({ ephemeral: false }), "adapter-store");
});

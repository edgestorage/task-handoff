import assert from "node:assert/strict";
import test from "node:test";
import type { ThMiniAppAgentToolDescriptor } from "@task-handoff/th-mini-app-protocol";
import { ThMiniAppService } from "../src/th-mini-apps/service.ts";
import type { ThMiniAppRevisionMetadata } from "../src/th-mini-apps/store.ts";
import { createStoryDatabaseFixture } from "./story-database-fixture.ts";

const timestamp = "2026-12-05T00:00:00.000Z";
const instanceId = "ins_0000000000000";
const sessionId = "ai_session_widget";
const storyId = "story_0000000000000";

function digest(digit: string) {
  return `sha256:${digit.repeat(64)}`;
}

function artifact(kind: "frontend" | "backend", digit: string) {
  return { kind, digest: digest(digit), sizeBytes: 100, fileCount: 2 };
}

function metadata(overrides: Partial<ThMiniAppRevisionMetadata> = {}): ThMiniAppRevisionMetadata {
  return {
    surfaces: ["tab", "widget"],
    widget: { minHeight: 180, defaultHeight: 360, maxHeight: 640 },
    agentTools: [],
    ...overrides,
  };
}

function descriptor(overrides: Partial<ThMiniAppAgentToolDescriptor> = {}): ThMiniAppAgentToolDescriptor {
  return {
    name: "lookup.weather",
    title: "Lookup weather",
    description: "Read the current weather for a city.",
    inputSchema: {
      type: "object",
      properties: { city: { type: "string" } },
      required: ["city"],
      additionalProperties: false,
    },
    outputSchema: {
      type: "object",
      properties: { text: { type: "string" } },
      required: ["text"],
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    implementation: "frontend",
    timeoutMs: 10_000,
    maxOutputBytes: 4_096,
    ...overrides,
  };
}

function seedInstance(client: import("node:sqlite").DatabaseSync, withStory = false) {
  client.prepare(`INSERT INTO na_node_identity (singleton_key, node_id, created_at, updated_at)
    VALUES (1, 'node_test', ?, ?) ON CONFLICT(singleton_key) DO NOTHING`).run(timestamp, timestamp);
  client.prepare(`INSERT INTO na_runtimes
    (id, node_id, name, type, status, access_strategy, capabilities_json, labels_json, created_at, updated_at)
    VALUES ('runtime_docker', 'node_test', 'Docker', 'docker', 'online', 'direct', '{}', '{}', ?, ?)`)
    .run(timestamp, timestamp);
  client.prepare(`INSERT INTO na_instances
    (id, node_id, runtime_id, source_local_folder_id, name, status, state_revision, process_incarnation_id,
     registration_credential, desired_json, created_at, updated_at)
    VALUES (?, 'node_test', 'runtime_docker', NULL, 'Instance', 'running', 1, NULL, NULL, '{}', ?, ?)`)
    .run(instanceId, timestamp, timestamp);
  if (withStory) {
    client.prepare(`INSERT INTO na_stories
      (id, title, description, archived_at, max_idle_ai_sessions, next_document_sequence, created_at, updated_at)
      VALUES (?, 'Widget Story', NULL, NULL, 5, 1, ?, ?)`).run(storyId, timestamp, timestamp);
  }
}

function instance(withStory = false) {
  return {
    id: instanceId,
    nodeId: "node_test",
    registrationToken: "instance-token",
    ...(withStory ? {} : {}),
    aiSessions: {
      sessions: [{
        id: sessionId,
        agent: "codex",
        ...(withStory ? { storyId } : {}),
        status: "idle",
        startedAt: timestamp,
        updatedAt: timestamp,
      }],
    },
  };
}

async function waitFor<T>(read: () => T | undefined, message: string, timeoutMs = 2_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = read();
    if (value !== undefined) return value;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.fail(message);
}

test("legacy App revisions default to tab-only with no agent tools", async () => {
  const fixture = await createStoryDatabaseFixture("task-handoff-widget-legacy-");
  try {
    seedInstance(fixture.database.client);
    const app = await fixture.repository.thMiniApps.create({
      instanceId,
      name: "Legacy panel",
      manifestDigest: digest("1"),
      frontend: artifact("frontend", "2"),
    });

    assert.deepEqual(await fixture.repository.thMiniApps.getRevisionMetadata(instanceId, app.id, app.revision), {
      surfaces: ["tab"],
      agentTools: [],
    });
    assert.deepEqual((await fixture.repository.thMiniApps.widgetEligibility(instanceId)).apps, []);
    assert.deepEqual((await fixture.repository.thMiniApps.agentToolCatalog(instanceId, app.id))?.tools, []);
    await assert.rejects(
      () => fixture.repository.thMiniApps.presentSessionWidget(instanceId, sessionId, app.id),
      (error: any) => error.code === "TH_MINI_APP_WIDGET_UNSUPPORTED" && error.statusCode === 409,
    );
  } finally {
    await fixture.close();
  }
});

test("one session slot presents idempotently, replaces Apps, advances revisions, and dismisses", async () => {
  const fixture = await createStoryDatabaseFixture("task-handoff-widget-slot-");
  try {
    seedInstance(fixture.database.client);
    const published: Array<Record<string, any>> = [];
    const service = new ThMiniAppService({
      state: {
        requireInstance(id: string) {
          assert.equal(id, instanceId);
          return instance();
        },
      } as never,
      repository: fixture.repository.thMiniApps,
      fetchImpl: async () => Response.json({}),
      resolveInstanceWeb: async () => "http://instance.test",
      publish: (event) => published.push(event as Record<string, any>),
    });
    const first = await fixture.repository.thMiniApps.create({
      instanceId,
      name: "First widget",
      manifestDigest: digest("3"),
      frontend: artifact("frontend", "4"),
      metadata: metadata(),
    });
    const second = await fixture.repository.thMiniApps.create({
      instanceId,
      name: "Second widget",
      manifestDigest: digest("5"),
      frontend: artifact("frontend", "6"),
      metadata: metadata(),
    });

    const presented = await service.presentSessionWidget(instanceId, sessionId, first.id);
    assert.equal(presented.changed, true);
    assert.equal(presented.reason, "present");
    assert.equal(presented.snapshot.revision, 1);
    assert.equal(presented.snapshot.widget?.appId, first.id);

    const repeated = await service.presentSessionWidget(instanceId, sessionId, first.id);
    assert.equal(repeated.changed, false);
    assert.equal(repeated.snapshot.revision, 1);

    const replaced = await service.presentSessionWidget(instanceId, sessionId, second.id);
    assert.equal(replaced.changed, true);
    assert.equal(replaced.reason, "replaced");
    assert.equal(replaced.snapshot.revision, 2);
    assert.equal(replaced.snapshot.widget?.appId, second.id);

    const updated = await fixture.repository.thMiniApps.commitRevision(instanceId, second.id, second.revision, {
      manifestDigest: digest("7"),
      name: "Second widget v2",
      frontend: artifact("frontend", "8"),
      metadata: metadata(),
    });
    const refreshed = await service.presentSessionWidget(instanceId, sessionId, second.id);
    assert.equal(refreshed.reason, "revision-changed");
    assert.equal(refreshed.snapshot.revision, 3);
    assert.equal(refreshed.snapshot.widget?.appRevision, updated.revision);

    await assert.rejects(
      () => service.dismissSessionWidget(instanceId, sessionId, 0),
      (error: any) => error.code === "TH_MINI_APP_WIDGET_REVISION_CONFLICT" && error.statusCode === 409,
    );
    const cleared = await service.dismissSessionWidget(instanceId, sessionId, refreshed.snapshot.revision);
    assert.equal(cleared.changed, true);
    assert.equal(cleared.snapshot.revision, 4);
    assert.equal(cleared.snapshot.widget, null);
    const clearedAgain = await service.dismissSessionWidget(instanceId, sessionId);
    assert.equal(clearedAgain.changed, false);
    assert.equal(clearedAgain.snapshot.revision, 4);

    assert.deepEqual(published.map((event) => [event.type, event.reason, event.revision]), [
      ["th-mini-app.session-widget.changed", "present", 1],
      ["th-mini-app.session-widget.changed", "replaced", 2],
      ["th-mini-app.session-widget.changed", "revision-changed", 3],
      ["th-mini-app.session-widget.changed", "cleared", 4],
    ]);
  } finally {
    await fixture.close();
  }
});

test("archive and delete clear a presented session Widget", async () => {
  const fixture = await createStoryDatabaseFixture("task-handoff-widget-cleanup-");
  try {
    seedInstance(fixture.database.client);
    const published: Array<Record<string, any>> = [];
    const service = new ThMiniAppService({
      state: {
        requireInstance: () => instance(),
      } as never,
      repository: fixture.repository.thMiniApps,
      fetchImpl: async () => Response.json({}),
      resolveInstanceWeb: async () => "http://instance.test",
      publish: (event) => published.push(event as Record<string, any>),
    });
    const app = await fixture.repository.thMiniApps.create({
      instanceId,
      name: "Cleanup widget",
      manifestDigest: digest("a"),
      frontend: artifact("frontend", "b"),
      metadata: metadata(),
    });

    await service.presentSessionWidget(instanceId, sessionId, app.id);
    await service.archive(instanceId, app.id);
    const archived = await waitFor(
      () => published.find((event) => event.type === "th-mini-app.session-widget.changed" && event.reason === "app-unavailable"),
      "Archiving the App should clear the session Widget.",
    );
    assert.equal(archived.widget, null);
    assert.equal((await service.sessionWidget(instanceId, sessionId)).widget, null);

    const restored = await service.restore(instanceId, app.id);
    await service.presentSessionWidget(instanceId, sessionId, app.id);
    await service.remove(instanceId, app.id);
    const removed = await waitFor(
      () => published.filter((event) => event.type === "th-mini-app.session-widget.changed" && event.reason === "app-unavailable").at(-1),
      "Deleting the App should clear the session Widget.",
    );
    assert.equal(removed.widget, null);
    assert.equal((await service.sessionWidget(instanceId, sessionId)).widget, null);
    assert.equal(restored.status, "active");
  } finally {
    await fixture.close();
  }
});

test("frontend agent invocations are scoped, claim-once, and validate output", async () => {
  const fixture = await createStoryDatabaseFixture("task-handoff-widget-frontend-");
  try {
    seedInstance(fixture.database.client);
    const published: Array<Record<string, any>> = [];
    const service = new ThMiniAppService({
      state: {
        requireInstance: () => instance(),
      } as never,
      repository: fixture.repository.thMiniApps,
      fetchImpl: async () => Response.json({}),
      resolveInstanceWeb: async () => "http://instance.test",
      publish: (event) => published.push(event as Record<string, any>),
    });
    const app = await fixture.repository.thMiniApps.create({
      instanceId,
      name: "Frontend tools",
      manifestDigest: digest("c"),
      frontend: artifact("frontend", "d"),
      metadata: metadata({ agentTools: [descriptor()] }),
    });

    const firstPromise = service.invokeAgentTool(instanceId, sessionId, app.id, "lookup.weather", { city: "Shanghai" }, "read");
    const firstRequest = await waitFor(
      () => published.find((event) => event.type === "th-mini-app.agent-invocation.requested") as Record<string, any> | undefined,
      "The first frontend invocation should be published.",
    );
    const secondPromise = service.invokeAgentTool(instanceId, sessionId, app.id, "lookup.weather", { city: "Beijing" }, "read");
    const secondRequest = await waitFor(
      () => published.find((event) => event.type === "th-mini-app.agent-invocation.requested" && event.invocationId !== firstRequest.invocationId) as Record<string, any> | undefined,
      "The second frontend invocation should be published.",
    );
    assert.equal(firstRequest.mode, "read");
    assert.deepEqual(firstRequest.arguments, { city: "Shanghai" });

    const claim = await service.claimAgentInvocation(instanceId, sessionId, {
      sessionId,
      invocationId: firstRequest.invocationId,
      appId: app.id,
      appRevision: app.revision,
    });
    assert.equal(claim.invocation.invocationId, firstRequest.invocationId);
    await assert.rejects(
      () => service.claimAgentInvocation(instanceId, sessionId, {
        sessionId,
        invocationId: firstRequest.invocationId,
        appId: app.id,
        appRevision: app.revision,
      }),
      (error: any) => error.code === "TH_MINI_APP_INVOCATION_CLAIMED" && error.statusCode === 409,
    );
    await assert.rejects(
      () => service.claimAgentInvocation(instanceId, sessionId, {
        sessionId,
        invocationId: secondRequest.invocationId,
        appId: "th_mini_app_wrong",
        appRevision: app.revision,
      }),
      (error: any) => error.code === "TH_MINI_APP_INVOCATION_NOT_FOUND" && error.statusCode === 404,
    );

    await service.completeAgentInvocation(instanceId, sessionId, {
      claimToken: claim.claimToken,
      result: {
        content: [{ type: "text", text: "{\"text\":42}" }],
        structuredContent: { text: 42 },
        isError: false,
      },
    });
    const invalid = await firstPromise;
    assert.equal(invalid.isError, true);
    assert.equal((invalid.structuredContent as any).error.code, "AGENT_TOOL_OUTPUT_INVALID");

    const secondClaim = await service.claimAgentInvocation(instanceId, sessionId, {
      sessionId,
      invocationId: secondRequest.invocationId,
      appId: app.id,
      appRevision: app.revision,
    });
    await service.completeAgentInvocation(instanceId, sessionId, {
      claimToken: secondClaim.claimToken,
      result: {
        content: [{ type: "text", text: "{\"text\":\"clear\"}" }],
        structuredContent: { text: "clear" },
        isError: false,
      },
    });
    const valid = await secondPromise;
    assert.equal(valid.isError, false);
    assert.deepEqual(valid.structuredContent, { text: "clear" });
  } finally {
    await fixture.close();
  }
});

test("dismissing or replacing the Widget resolves pending frontend invocations as surface loss", async () => {
  const fixture = await createStoryDatabaseFixture("task-handoff-widget-surface-loss-");
  try {
    seedInstance(fixture.database.client);
    const published: Array<Record<string, any>> = [];
    const service = new ThMiniAppService({
      state: {
        requireInstance: () => instance(),
      } as never,
      repository: fixture.repository.thMiniApps,
      fetchImpl: async () => Response.json({}),
      resolveInstanceWeb: async () => "http://instance.test",
      publish: (event) => published.push(event as Record<string, any>),
    });
    const first = await fixture.repository.thMiniApps.create({
      instanceId,
      name: "First frontend widget",
      manifestDigest: digest("1"),
      frontend: artifact("frontend", "2"),
      metadata: metadata({ agentTools: [descriptor({ timeoutMs: 1_000 })] }),
    });
    const second = await fixture.repository.thMiniApps.create({
      instanceId,
      name: "Second frontend widget",
      manifestDigest: digest("3"),
      frontend: artifact("frontend", "4"),
      metadata: metadata({ agentTools: [descriptor({ timeoutMs: 1_000 })] }),
    });

    const unclaimedPromise = service.invokeAgentTool(instanceId, sessionId, first.id, "lookup.weather", { city: "Shanghai" }, "read");
    const unclaimedRequest = await waitFor(
      () => published.find((event) => event.type === "th-mini-app.agent-invocation.requested") as Record<string, any> | undefined,
      "The first frontend invocation should be published.",
    );
    await service.dismissSessionWidget(instanceId, sessionId);
    const unclaimed = await unclaimedPromise;
    assert.equal(unclaimed.isError, true);
    assert.equal((unclaimed.structuredContent as any).error.code, "AGENT_SURFACE_LOST");
    assert.equal((await service.sessionWidget(instanceId, sessionId)).widget, null);
    await assert.rejects(
      () => service.claimAgentInvocation(instanceId, sessionId, {
        sessionId,
        invocationId: unclaimedRequest.invocationId,
        appId: first.id,
        appRevision: first.revision,
      }),
      (error: any) => error.code === "TH_MINI_APP_INVOCATION_NOT_FOUND",
    );

    await service.presentSessionWidget(instanceId, sessionId, first.id);
    const claimedPromise = service.invokeAgentTool(instanceId, sessionId, first.id, "lookup.weather", { city: "Beijing" }, "read");
    const claimedRequest = await waitFor(
      () => published.find((event) => event.type === "th-mini-app.agent-invocation.requested" && event.invocationId !== unclaimedRequest.invocationId) as Record<string, any> | undefined,
      "The second frontend invocation should be published.",
    );
    await service.claimAgentInvocation(instanceId, sessionId, {
      sessionId,
      invocationId: claimedRequest.invocationId,
      appId: first.id,
      appRevision: first.revision,
    });
    await service.presentSessionWidget(instanceId, sessionId, second.id);
    const claimed = await claimedPromise;
    assert.equal(claimed.isError, true);
    assert.equal((claimed.structuredContent as any).error.code, "AGENT_SURFACE_LOST");
    assert.equal((await service.sessionWidget(instanceId, sessionId)).widget?.appId, second.id);

    const removedPromise = service.invokeAgentTool(instanceId, sessionId, second.id, "lookup.weather", { city: "Shenzhen" }, "read");
    await waitFor(
      () => published.find((event) => event.type === "th-mini-app.agent-invocation.requested"
        && event.invocationId !== unclaimedRequest.invocationId
        && event.invocationId !== claimedRequest.invocationId) as Record<string, any> | undefined,
      "The third frontend invocation should be published.",
    );
    await service.removeSessionWidgetsForSessions(instanceId, [sessionId]);
    const removed = await removedPromise;
    assert.equal(removed.isError, true);
    assert.equal((removed.structuredContent as any).error.code, "AGENT_SURFACE_LOST");
    assert.equal((await service.sessionWidget(instanceId, sessionId)).widget, null);
    assert.deepEqual(await service.agentInvocationSnapshot(instanceId, sessionId), {
      instanceId,
      sessionId,
      invocations: [],
    });
  } finally {
    await fixture.close();
  }
});

test("an unclaimed frontend invocation expires as AGENT_SURFACE_UNAVAILABLE", async () => {
  const fixture = await createStoryDatabaseFixture("task-handoff-widget-timeout-");
  try {
    seedInstance(fixture.database.client);
    const published: Array<Record<string, any>> = [];
    const service = new ThMiniAppService({
      state: {
        requireInstance: () => instance(),
      } as never,
      repository: fixture.repository.thMiniApps,
      fetchImpl: async () => Response.json({}),
      resolveInstanceWeb: async () => "http://instance.test",
      publish: (event) => published.push(event as Record<string, any>),
    });
    const app = await fixture.repository.thMiniApps.create({
      instanceId,
      name: "No host",
      manifestDigest: digest("e"),
      frontend: artifact("frontend", "f"),
      metadata: metadata({ agentTools: [descriptor({ timeoutMs: 1_000 })] }),
    });

    const pending = service.invokeAgentTool(instanceId, sessionId, app.id, "lookup.weather", { city: "Shanghai" }, "read");
    await waitFor(
      () => published.find((event) => event.type === "th-mini-app.agent-invocation.requested"),
      "The frontend invocation should be published before it expires.",
    );
    const result = await pending;
    assert.equal(result.isError, true);
    assert.equal((result.structuredContent as any).error.code, "AGENT_SURFACE_UNAVAILABLE");
    assert.deepEqual(await service.agentInvocationSnapshot(instanceId, sessionId), {
      instanceId,
      sessionId,
      invocations: [],
    });
  } finally {
    await fixture.close();
  }
});

test("cancelling an agent call aborts a pending frontend relay as AGENT_TOOL_CANCELLED", async () => {
  const fixture = await createStoryDatabaseFixture("task-handoff-widget-cancel-frontend-");
  try {
    seedInstance(fixture.database.client);
    const published: Array<Record<string, any>> = [];
    const service = new ThMiniAppService({
      state: {
        requireInstance: () => instance(),
      } as never,
      repository: fixture.repository.thMiniApps,
      fetchImpl: async () => Response.json({}),
      resolveInstanceWeb: async () => "http://instance.test",
      publish: (event) => published.push(event as Record<string, any>),
    });
    const app = await fixture.repository.thMiniApps.create({
      instanceId,
      name: "Cancelled frontend tool",
      manifestDigest: digest("a"),
      frontend: artifact("frontend", "b"),
      metadata: metadata({ agentTools: [descriptor({ timeoutMs: 30_000 })] }),
    });
    const controller = new AbortController();
    const pending = service.invokeAgentTool(instanceId, sessionId, app.id, "lookup.weather", { city: "Shanghai" }, "read", controller.signal);
    await waitFor(
      () => published.find((event) => event.type === "th-mini-app.agent-invocation.requested"),
      "The cancellable frontend invocation should be published.",
    );

    controller.abort();
    const result = await pending;
    assert.equal(result.isError, true);
    assert.equal((result.structuredContent as any).error.code, "AGENT_TOOL_CANCELLED");
    const cancelled = published.find((event) => event.type === "th-mini-app.agent-invocation.cancelled");
    assert.equal(cancelled?.invocationId, published.find((event) => event.type === "th-mini-app.agent-invocation.requested")?.invocationId);
    assert.equal(cancelled?.tool, "lookup.weather");
    assert.deepEqual(await service.agentInvocationSnapshot(instanceId, sessionId), {
      instanceId,
      sessionId,
      invocations: [],
    });
  } finally {
    await fixture.close();
  }
});

test("cancelling an agent call aborts the controlled-instance backend invocation", async () => {
  const fixture = await createStoryDatabaseFixture("task-handoff-widget-cancel-backend-");
  try {
    seedInstance(fixture.database.client);
    const readTool = descriptor({
      name: "workspace.read",
      inputSchema: {
        type: "object",
        properties: { path: { type: "string" } },
        required: ["path"],
        additionalProperties: false,
      },
      implementation: "backend",
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    });
    const calls: Array<{ url: string; body: Record<string, any> }> = [];
    let markInvokeStarted: (() => void) | undefined;
    const invokeStarted = new Promise<void>((resolve) => { markInvokeStarted = resolve; });
    const service = new ThMiniAppService({
      state: {
        requireInstance: () => instance(),
      } as never,
      repository: fixture.repository.thMiniApps,
      fetchImpl: async (input, init) => {
        const url = String(input);
        calls.push({ url, body: JSON.parse(String(init?.body || "{}")) });
        if (url.endsWith("/agent/invoke")) {
          markInvokeStarted?.();
          return new Promise<Response>((_resolve, reject) => {
            const signal = init?.signal;
            const rejectAborted = () => reject(Object.assign(new Error("The request was aborted."), { name: "AbortError" }));
            if (signal?.aborted) rejectAborted();
            else signal?.addEventListener("abort", rejectAborted, { once: true });
          });
        }
        if (url.endsWith("/agent/cancel")) return Response.json({ data: { cancelled: true } });
        throw new Error(`Unexpected URL ${url}`);
      },
      resolveInstanceWeb: async () => "http://instance.test",
      publish: () => undefined,
    });
    const app = await fixture.repository.thMiniApps.create({
      instanceId,
      name: "Cancelled backend tool",
      manifestDigest: digest("c"),
      frontend: artifact("frontend", "d"),
      backend: artifact("backend", "e"),
      metadata: metadata({ agentTools: [readTool] }),
    });
    const controller = new AbortController();
    const pending = service.invokeAgentTool(instanceId, sessionId, app.id, "workspace.read", { path: "/workspace/a.txt" }, "read", controller.signal);
    await invokeStarted;
    controller.abort();

    const result = await pending;
    assert.equal(result.isError, true);
    assert.equal((result.structuredContent as any).error.code, "AGENT_TOOL_CANCELLED");
    const cancelled = await waitFor(
      () => calls.find((call) => call.url.endsWith("/agent/cancel")),
      "Cancellation should reach the controlled instance.",
    );
    const invoked = calls.find((call) => call.url.endsWith("/agent/invoke"));
    assert.equal(cancelled.body.requestId, invoked?.body.requestId);
  } finally {
    await fixture.close();
  }
});

test("backend tools enforce the read path, input schema, and authoritative Story binding", async () => {
  const fixture = await createStoryDatabaseFixture("task-handoff-widget-backend-");
  try {
    seedInstance(fixture.database.client, true);
    const requests: Array<{ url: string; body: Record<string, any> }> = [];
    const published: Array<Record<string, any>> = [];
    const service = new ThMiniAppService({
      state: {
        requireInstance: () => instance(true),
      } as never,
      repository: fixture.repository.thMiniApps,
      fetchImpl: async (input, init) => {
        requests.push({ url: String(input), body: JSON.parse(String(init?.body || "{}")) });
        return Response.json({
          data: {
            content: [{ type: "text", text: "{\"text\":\"hello\"}" }],
            structuredContent: { text: "hello" },
            isError: false,
          },
        });
      },
      resolveInstanceWeb: async () => "http://instance.test",
      publish: (event) => published.push(event as Record<string, any>),
    });
    const readTool = descriptor({
      name: "workspace.read",
      title: "Read workspace",
      description: "Read a workspace file.",
      inputSchema: {
        type: "object",
        properties: { path: { type: "string" } },
        required: ["path"],
        additionalProperties: false,
      },
      outputSchema: {
        type: "object",
        properties: { text: { type: "string" } },
        required: ["text"],
        additionalProperties: false,
      },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      implementation: "backend",
    });
    const writeTool = descriptor({
      name: "workspace.write",
      title: "Write workspace",
      description: "Write a workspace file.",
      inputSchema: {
        type: "object",
        properties: { path: { type: "string" } },
        required: ["path"],
        additionalProperties: false,
      },
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
      implementation: "backend",
    });
    const app = await fixture.repository.thMiniApps.create({
      instanceId,
      storyId,
      name: "Backend tools",
      manifestDigest: digest("1"),
      frontend: artifact("frontend", "2"),
      backend: artifact("backend", "3"),
      metadata: metadata({ agentTools: [readTool, writeTool] }),
    });

    const wrongMode = await service.invokeAgentTool(instanceId, sessionId, app.id, "workspace.read", { path: "/workspace/a.txt" }, "invoke");
    assert.equal((wrongMode.structuredContent as any).error.code, "AGENT_TOOL_READ_ONLY_MISMATCH");
    const wrongRead = await service.invokeAgentTool(instanceId, sessionId, app.id, "workspace.write", { path: "/workspace/a.txt" }, "read");
    assert.equal((wrongRead.structuredContent as any).error.code, "AGENT_TOOL_READ_ONLY_MISMATCH");
    const invalidInput = await service.invokeAgentTool(instanceId, sessionId, app.id, "workspace.read", {}, "read");
    assert.equal((invalidInput.structuredContent as any).error.code, "AGENT_TOOL_INPUT_INVALID");
    assert.equal(requests.length, 0);

    const result = await service.invokeAgentTool(instanceId, sessionId, app.id, "workspace.read", { path: "/workspace/a.txt" }, "read");
    assert.equal(result.isError, false);
    assert.deepEqual(result.structuredContent, { text: "hello" });
    assert.equal(requests.length, 1);
    assert.equal(requests[0]?.url, "http://instance.test/api/internal/node-agent/th-mini-apps/agent/invoke");
    assert.deepEqual(requests[0]?.body, {
      appId: app.id,
      appRevision: 1,
      manifestDigest: digest("1"),
      frontendDigest: digest("2"),
      backendDigest: digest("3"),
      tool: "workspace.read",
      mode: "read",
      arguments: { path: "/workspace/a.txt" },
      requestId: requests[0]?.body.requestId,
      timeoutMs: 10_000,
      sessionId,
      storyId,
    });
    const invoked = published.find((event) => event.type === "th-mini-app.agent-invoked");
    assert.equal(invoked?.tool, "workspace.read");
    assert.equal(invoked?.sessionId, sessionId);
    assert.equal(invoked?.isError, false);
    assert.deepEqual(invoked?.annotations, readTool.annotations);

    const writeResult = await service.invokeAgentTool(instanceId, sessionId, app.id, "workspace.write", { path: "/workspace/a.txt" }, "invoke");
    assert.equal(writeResult.isError, false);
    assert.equal(requests.length, 2);
    assert.equal(requests[1]?.body.mode, "invoke");
  } finally {
    await fixture.close();
  }
});

test("backend approval denial remains an MCP-shaped error result", async () => {
  const fixture = await createStoryDatabaseFixture("task-handoff-widget-approval-denied-");
  try {
    seedInstance(fixture.database.client);
    const writeTool = descriptor({
      name: "workspace.write",
      implementation: "backend",
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
    });
    const service = new ThMiniAppService({
      state: {
        requireInstance: () => instance(),
      } as never,
      repository: fixture.repository.thMiniApps,
      fetchImpl: async () => Response.json({
        data: {
          content: [{ type: "text", text: "{\"error\":{\"code\":\"AGENT_TOOL_APPROVAL_DENIED\"}}" }],
          structuredContent: {
            error: {
              code: "AGENT_TOOL_APPROVAL_DENIED",
              message: "The user denied the write.",
              retryable: false,
              appId: "placeholder",
              appRevision: 1,
              tool: "workspace.write",
            },
          },
          isError: true,
        },
      }),
      resolveInstanceWeb: async () => "http://instance.test",
      publish: () => undefined,
    });
    const app = await fixture.repository.thMiniApps.create({
      instanceId,
      name: "Approval denied",
      manifestDigest: digest("9"),
      frontend: artifact("frontend", "8"),
      backend: artifact("backend", "7"),
      metadata: metadata({ agentTools: [writeTool] }),
    });

    const result = await service.invokeAgentTool(instanceId, sessionId, app.id, "workspace.write", { city: "Shanghai" }, "invoke");
    assert.equal(result.isError, true);
    assert.equal((result.structuredContent as any).error.code, "AGENT_TOOL_APPROVAL_DENIED");
  } finally {
    await fixture.close();
  }
});

test("tab-only backend tools execute without presenting a Widget and undeclared tools stay unavailable", async () => {
  const fixture = await createStoryDatabaseFixture("task-handoff-widget-tab-only-");
  try {
    seedInstance(fixture.database.client);
    const requests: Array<{ url: string; body: Record<string, any> }> = [];
    const service = new ThMiniAppService({
      state: {
        requireInstance: () => instance(),
      } as never,
      repository: fixture.repository.thMiniApps,
      fetchImpl: async (input, init) => {
        requests.push({ url: String(input), body: JSON.parse(String(init?.body || "{}")) });
        return Response.json({
          data: {
            content: [{ type: "text", text: "{\"text\":\"tab-only\"}" }],
            structuredContent: { text: "tab-only" },
            isError: false,
          },
        });
      },
      resolveInstanceWeb: async () => "http://instance.test",
      publish: () => undefined,
    });
    const tool = descriptor({
      name: "workspace.read",
      inputSchema: {
        type: "object",
        properties: { path: { type: "string" } },
        required: ["path"],
        additionalProperties: false,
      },
      outputSchema: {
        type: "object",
        properties: { text: { type: "string" } },
        required: ["text"],
        additionalProperties: false,
      },
      implementation: "backend",
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    });
    const app = await fixture.repository.thMiniApps.create({
      instanceId,
      name: "Tab-only backend",
      manifestDigest: digest("f"),
      frontend: artifact("frontend", "1"),
      backend: artifact("backend", "2"),
      metadata: (() => {
        const value = metadata({ surfaces: ["tab"], agentTools: [tool] });
        delete value.widget;
        return value;
      })(),
    });

    const undeclared = await service.invokeAgentTool(instanceId, sessionId, app.id, "workspace.write", { path: "/workspace/a.txt" }, "invoke");
    assert.equal((undeclared.structuredContent as any).error.code, "AGENT_TOOL_NOT_FOUND");
    assert.equal(requests.length, 0);

    const result = await service.invokeAgentTool(instanceId, sessionId, app.id, "workspace.read", { path: "/workspace/a.txt" }, "read");
    assert.equal(result.isError, false);
    assert.deepEqual(result.structuredContent, { text: "tab-only" });
    assert.equal(requests.length, 1);
    assert.equal((await service.sessionWidget(instanceId, sessionId)).widget, null);
  } finally {
    await fixture.close();
  }
});

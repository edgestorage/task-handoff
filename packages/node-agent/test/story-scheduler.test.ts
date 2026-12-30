import assert from "node:assert/strict";
import test from "node:test";
import { schedulerExecutionKey } from "@task-handoff/core/core/scheduler-runtime";
import { StoryAutomationStore } from "../src/stories/automation-store.ts";
import { StoryActionExecutionService } from "../src/stories/action-execution-service.ts";
import { StoryScheduler } from "../src/stories/scheduler.ts";
import { createStoryDatabaseFixture, seedStoryAction } from "./story-database-fixture.ts";
import { AI_SESSION_SENDER_CONTROL_PLANE_HEADER } from "@task-handoff/protocol/ai-sessions";

async function waitFor(predicate: () => boolean | Promise<boolean>) {
  for (let attempt = 0; attempt < 80; attempt += 1) {
    if (await predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  assert.fail("condition was not reached");
}

async function fixture(
  fetchImpl: typeof fetch,
  whenBusy: "queue" | "skip" = "queue",
  policyOverrides: { cooldownMs?: number; maxConcurrentRuns?: number } = {},
  assistant?: { targetInstanceId?: string; cwdFolderId?: string; runtimeCwd?: string },
) {
  const database = await createStoryDatabaseFixture("task-handoff-story-scheduler-");
  await seedStoryAction(database.repository);
  const store = new StoryAutomationStore(database.repository);
  const instance = {
    id: "instance_1", nodeId: "node_1", registrationToken: "registration-token", runtimeId: "runtime_1",
    runtime: { workspacePath: "/workspace" }, workspace: { path: "/workspace" },
    source: { type: "local-folder", path: "/workspace" }, aiSessions: { sessions: [] as Array<{ id: string; status: string }> },
  };
  const state = {
    node: { id: "node_1" }, requireInstance: () => instance, listInstances: () => [instance],
    localFolders: { get: () => undefined }, resolveLocalFolder: () => undefined, requireRuntime: () => ({ type: "local" }),
  };
  const stories = { automationContext: async () => ({
    id: "story_1",
    actions: [{ id: "action_1", title: "Action", promptTemplate: "Keep {{literal}}", targetInstanceId: "instance_1" }],
  }) };
  const assistantStories = assistant ? {
    assistantForStory: async () => ({
      storyId: "story_1",
      targetInstanceId: assistant.targetInstanceId || "instance_1",
      cwdFolderId: assistant.cwdFolderId || "folder_assistant",
      revision: 2,
      createdAt: "2026-11-29T00:00:00.000Z",
      updatedAt: "2026-11-29T00:00:00.000Z",
    }),
    executionPolicy: async (_storyId: string, instanceId: string) => ({
      storyId: "story_1",
      nodeId: "node_1",
      targetInstanceId: instanceId,
      cwdFolderId: assistant.cwdFolderId || "folder_assistant",
      runtimeCwd: assistant.runtimeCwd || "/runtime/assistant",
      revision: 2,
    }),
  } : undefined;
  const actionExecution = assistant
    ? new StoryActionExecutionService(state as any, stories as any, fetchImpl, async () => "http://instance", assistantStories as never)
    : undefined;
  const scheduler = new StoryScheduler(state as any, stories as any, store, fetchImpl, async () => "http://instance", undefined, () => new Date(), actionExecution);
  const automation = await store.create({
    storyId: "story_1", actionId: "action_1", schedule: { scheduleKind: "interval", intervalMs: 60_000 }, enabled: false,
    policy: { maxConcurrentRuns: policyOverrides.maxConcurrentRuns ?? 1, whenBusy, ...(policyOverrides.cooldownMs === undefined ? {} : { cooldownMs: policyOverrides.cooldownMs }) },
  });
  return { ...database, store, scheduler, automation, instance, state, stories };
}

test("scheduled ticks reuse the same Automation session across scheduler restarts", async (testContext) => {
  const targets: unknown[] = [];
  const dispatch: typeof fetch = async (_url, init) => {
    const request = JSON.parse(String(init?.body));
    targets.push(request.reuseSession);
    return Response.json({ data: { disposition: request.reuseSession ? "reused" : "created", aiSessionId: "scheduled_session" } });
  };
  const context = await fixture(dispatch);
  const { id } = context.automation;
  const restarted = new StoryScheduler(context.state as any, context.stories as any, context.store, dispatch, async () => "http://instance");
  testContext.mock.timers.enable({ apis: ["Date", "setTimeout"], now: Date.now() + 1000 });
  try {
    await context.scheduler.start();
    await context.scheduler.setEnabled(id, true);
    testContext.mock.timers.tick(60_000);
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.equal((await context.scheduler.runs(id))[0]?.status, "running");
    context.instance.aiSessions.sessions.push({ id: "scheduled_session", status: "idle" });
    await context.scheduler.reconcileInstances();
    await context.scheduler.stop();
    await restarted.start();
    testContext.mock.timers.tick(60_000);
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.deepEqual(targets, [undefined, { id: "scheduled_session", whenBusy: "queue" }]);
    const runs = await restarted.runs(id);
    assert.equal(runs.length, 2);
    assert.ok(runs.every((run) => run.eventType === "schedule" && run.aiSessionId === "scheduled_session"));
  } finally {
    await context.scheduler.stop();
    await restarted.stop();
    testContext.mock.timers.reset();
    await context.close();
  }
});

test("Story Scheduler returns the same manual run for a repeated clientRequestId", async () => {
  const context = await fixture(async () => new Response(JSON.stringify({ data: { disposition: "created", aiSessionId: "session_1" } }), { status: 200, headers: { "content-type": "application/json" } }));
  try {
    await context.scheduler.start();
    const first = await context.scheduler.manualRun(context.automation.id, { clientRequestId: "manual_retry" });
    const second = await context.scheduler.manualRun(context.automation.id, { clientRequestId: "manual_retry" });
    assert.equal(second?.id, first?.id);
    assert.equal((await context.store.runsFor(context.automation.id)).length, 1);
    await context.scheduler.stop();
  } finally { await context.close(); }
});

test("Story Scheduler persists and forwards the manual run sender Control Plane", async () => {
  const observed: Array<string | null> = [];
  const context = await fixture(async (_url, init) => {
    observed.push(new Headers(init?.headers).get(AI_SESSION_SENDER_CONTROL_PLANE_HEADER));
    return new Response(JSON.stringify({ data: { disposition: "created", aiSessionId: "session_sender" } }), { status: 200, headers: { "content-type": "application/json" } });
  });
  try {
    await context.scheduler.start();
    const run = await context.scheduler.manualRun(context.automation.id, { clientRequestId: "manual_sender" }, "cpl_sender");
    await waitFor(async () => (await context.store.run(run!.id))?.status === "running");
    assert.equal((await context.repository.runs.get(run!.id))?.senderControlPlaneId, "cpl_sender");
    assert.deepEqual(observed, ["cpl_sender"]);
    await context.scheduler.stop();
  } finally { await context.close(); }
});

test("assistant Automation runs use the assistant workspace and fail closed on a conflicting binding", async () => {
  const requests: Array<Record<string, unknown>> = [];
  const context = await fixture(async (_url, init) => {
    requests.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
    return new Response(JSON.stringify({ data: { disposition: "created", aiSessionId: "session_assistant" } }), { status: 200, headers: { "content-type": "application/json" } });
  }, "queue", {}, { runtimeCwd: "/runtime/assistant/project" });
  try {
    await context.scheduler.start();
    const run = await context.scheduler.manualRun(context.automation.id, { clientRequestId: "assistant_valid" });
    await waitFor(async () => (await context.store.run(run!.id))?.status === "running");
    assert.deepEqual(requests[0]?.cwd, { type: "runtime-path", path: "/runtime/assistant/project" });
    assert.equal(requests[0]?.cwdFolderId, "folder_assistant");
    await context.scheduler.stop();
    await context.close();

    const conflicting = await fixture(async () => {
      throw new Error("conflicting automation must not dispatch");
    }, "queue", {}, { targetInstanceId: "instance_2" });
    try {
      await assert.rejects(
        () => conflicting.scheduler.manualRun(conflicting.automation.id, { clientRequestId: "assistant_conflict" }),
        (error: any) => error.code === "ASSISTANT_STORY_ACTION_INSTANCE_CONFLICT",
      );
      assert.equal((await conflicting.store.runsFor(conflicting.automation.id)).length, 0);
    } finally {
      await conflicting.close();
    }
  } finally {
    // The first fixture closes above after the scheduler drains; keep this
    // guard for failures before the explicit close.
    await context.close().catch(() => undefined);
  }
});

test("Story Scheduler records a manual run skipped by cooldown", async () => {
  let sessionIndex = 0;
  const context = await fixture(async () => new Response(JSON.stringify({ data: { disposition: "created", aiSessionId: `session_${++sessionIndex}` } }), { status: 200, headers: { "content-type": "application/json" } }), "skip", { cooldownMs: 60_000, maxConcurrentRuns: 2 });
  try {
    await context.scheduler.start();
    await context.scheduler.manualRun(context.automation.id, { clientRequestId: "cooldown_first" });
    const second = await context.scheduler.manualRun(context.automation.id, { clientRequestId: "cooldown_second" });
    await waitFor(async () => (await context.store.run(second!.id))?.status === "skipped");
    assert.equal((await context.store.run(second!.id))?.error?.code, "STORY_AUTOMATION_COOLDOWN");
    await context.scheduler.stop();
  } finally { await context.close(); }
});

test("Story Scheduler retries an ambiguous dispatch with the same immutable request", async () => {
  const requests: string[] = [];
  const first = await fixture(async (_url, init) => { requests.push(String(init?.body)); throw new Error("response lost"); });
  try {
    const run = await first.store.createRun({
      automationId: first.automation.id, eventType: "manual", scheduledFor: "2026-09-05T00:00:00.000Z",
      executionKey: "stable_execution_key", requestFingerprint: "a".repeat(64),
      executionInput: { storyId: "story_1", actionId: "action_1", targetInstanceId: "instance_1", prompt: "Keep {{literal}}", cwd: "/workspace" },
    });
    await first.store.transition(run.id, "dispatching");
    await first.scheduler.start();
    await waitFor(() => requests.length === 1);
    await first.scheduler.stop();
    const second = new StoryScheduler(first.state as any, first.stories as any, first.store, async (_url, init) => {
      requests.push(String(init?.body));
      return new Response(JSON.stringify({ data: { disposition: "already-created", aiSessionId: "session_1" } }), { status: 200, headers: { "content-type": "application/json" } });
    }, async () => "http://instance");
    await second.start();
    await waitFor(async () => (await first.store.run(run.id))?.status === "running");
    assert.deepEqual(JSON.parse(requests[0]!), JSON.parse(requests[1]!));
    assert.equal(JSON.parse(requests[1]!).clientRequestId, "stable_execution_key");
    await second.stop();
  } finally { await first.close(); }
});

test("a lost reuse response holds the slot and retries the identical target on instance recovery", async () => {
  const requests: string[] = [];
  const context = await fixture(async (_url, init) => {
    requests.push(String(init?.body));
    if (requests.length === 2) throw new Error("response lost");
    return Response.json({ data: { disposition: requests.length === 1 ? "created" : "reused", aiSessionId: "session_1" } });
  });
  try {
    await context.scheduler.start();
    const submit = (clientRequestId: string) => context.scheduler.manualRun(context.automation.id, { clientRequestId });
    const first = await submit("first");
    await waitFor(async () => (await context.store.run(first!.id))?.status === "running");
    context.instance.aiSessions.sessions.push({ id: "session_1", status: "idle" });
    await context.scheduler.reconcileInstances();
    const second = await submit("second");
    await waitFor(() => requests.length === 2);
    const third = await submit("third");
    assert.equal((await context.store.run(third!.id))?.status, "queued");
    context.instance.aiSessions.sessions[0]!.status = "running";
    await context.scheduler.reconcileInstances(context.instance.id);
    await waitFor(async () => (await context.store.run(second!.id))?.status === "running");
    assert.equal(requests[1], requests[2]);
    assert.equal(JSON.parse(requests[2]!).reuseSession.id, "session_1");
  } finally {
    await context.scheduler.stop();
    await context.close();
  }
});

test("disabling an Automation skips runs still waiting in its queue", async () => {
  let sessionIndex = 0;
  const context = await fixture(async () => new Response(JSON.stringify({ data: { disposition: "created", aiSessionId: `session_${++sessionIndex}` } }), { status: 200, headers: { "content-type": "application/json" } }));
  try {
    await context.scheduler.start();
    const first = await context.scheduler.manualRun(context.automation.id, { clientRequestId: "manual_1" });
    await waitFor(async () => (await context.store.run(first!.id))?.status === "running");
    const second = await context.scheduler.manualRun(context.automation.id, { clientRequestId: "manual_2" });
    assert.equal((await context.store.run(second!.id))?.status, "queued");
    await context.scheduler.setEnabled(context.automation.id, false);
    await waitFor(async () => (await context.store.run(second!.id))?.status === "skipped");
    assert.equal((await context.store.run(first!.id))?.status, "running");
    await context.scheduler.stop();
  } finally { await context.close(); }
});

test("Story Scheduler releases concurrency on Session terminal state and drains FIFO", async () => {
  const dispatched: string[] = [];
  const targets: unknown[] = [];
  const context = await fixture(async (_url, init) => {
    const request = JSON.parse(String(init?.body));
    dispatched.push(request.clientRequestId);
    targets.push(request.reuseSession);
    return Response.json({ data: { disposition: request.reuseSession ? "reused" : "created", aiSessionId: request.reuseSession?.id ?? `session_${dispatched.length}` } });
  });
  try {
    await context.scheduler.start();
    const first = await context.scheduler.manualRun(context.automation.id, { clientRequestId: "first" });
    await waitFor(async () => (await context.store.run(first!.id))?.status === "running");
    const second = await context.scheduler.manualRun(context.automation.id, { clientRequestId: "second" });
    const third = await context.scheduler.manualRun(context.automation.id, { clientRequestId: "third" });
    context.instance.aiSessions.sessions.push({ id: "session_1", status: "idle" });
    await context.scheduler.reconcileInstances();
    await waitFor(async () => (await context.store.run(second!.id))?.status === "running");
    assert.equal((await context.store.run(third!.id))?.status, "queued");
    assert.deepEqual(targets, [undefined, { id: "session_1", whenBusy: "queue" }]);
    assert.equal((await context.store.run(second!.id))?.aiSessionId, "session_1");
    assert.deepEqual(dispatched, [
      schedulerExecutionKey(context.automation.id, "manual", "first"),
      schedulerExecutionKey(context.automation.id, "manual", "second"),
    ]);
    await context.scheduler.stop();
  } finally { await context.close(); }
});

test("Story Scheduler preserves the last session after a busy skip and can switch to independent sessions", async () => {
  const targets: unknown[] = [];
  const context = await fixture(async (_url, init) => {
    const { reuseSession } = JSON.parse(String(init?.body));
    targets.push(reuseSession);
    if (targets.length === 2) return Response.json({ error: { code: "AI_SESSION_BUSY", message: "Busy" } }, { status: 409 });
    return Response.json({ data: { disposition: reuseSession ? "reused" : "created", aiSessionId: reuseSession?.id ?? `session_${targets.length}` } });
  }, "skip", { maxConcurrentRuns: 3 });
  try {
    await context.scheduler.start();
    const { id, policy } = context.automation;
    assert.deepEqual(policy, { sessionMode: "reuse", maxConcurrentRuns: 1, whenBusy: "skip" });
    const submit = async (clientRequestId: string, status = "running") => {
      const run = await context.scheduler.manualRun(id, { clientRequestId });
      await waitFor(async () => (await context.store.run(run!.id))?.status === status);
    };
    await submit("first");
    context.instance.aiSessions.sessions.push({ id: "session_1", status: "idle" });
    await context.scheduler.reconcileInstances();
    await submit("busy", "skipped");
    await submit("next");
    await context.scheduler.reconcileInstances();
    await context.scheduler.update(id, { policy: { sessionMode: "new", maxConcurrentRuns: 2, whenBusy: "skip" } });
    await submit("independent");
    await submit("parallel");
    const target = { id: "session_1", whenBusy: "skip" };
    assert.deepEqual(targets, [undefined, target, target, undefined, undefined]);
  } finally {
    await context.scheduler.stop();
    await context.close();
  }
});

test("Story Scheduler completes a run after an authoritative snapshot drops its closed AI Session", async () => {
  const context = await fixture(async () => new Response(JSON.stringify({ data: { disposition: "created", aiSessionId: "session_1" } }), { status: 200, headers: { "content-type": "application/json" } }));
  try {
    await context.scheduler.start();
    const run = await context.scheduler.manualRun(context.automation.id, { clientRequestId: "closed" });
    await waitFor(async () => (await context.store.run(run!.id))?.status === "running");
    await context.scheduler.reconcileInstances(context.instance.id);
    assert.equal((await context.store.run(run!.id))?.status, "completed");
    await context.scheduler.stop();
  } finally { await context.close(); }
});

test("Story Scheduler records an explicit instance rejection as failed", async () => {
  const context = await fixture(async () => new Response(JSON.stringify({ error: { code: "INSTANCE_OFFLINE", message: "Target instance is offline." } }), { status: 503, headers: { "content-type": "application/json" } }));
  try {
    await context.scheduler.start();
    const run = await context.scheduler.manualRun(context.automation.id, { clientRequestId: "offline" });
    await waitFor(async () => (await context.store.run(run!.id))?.status === "failed");
    assert.deepEqual((await context.store.run(run!.id))?.error, { code: "INSTANCE_OFFLINE", message: "Target instance is offline." });
    await context.scheduler.stop();
  } finally { await context.close(); }
});

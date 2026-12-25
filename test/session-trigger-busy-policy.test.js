const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const ts = require("typescript");

require.extensions[".ts"] = (module, filename) => {
  const output = ts.transpileModule(fs.readFileSync(filename, "utf8"), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, esModuleInterop: true, allowSyntheticDefaultImports: true },
    fileName: filename,
  });
  module._compile(output.outputText, filename);
};

const { AiSessionController } = require("../packages/ai-session-runtime/src/ai-session-control.ts");
const { createAiSessionRegistry } = require("../packages/ai-session-runtime/src/ai-session-registry.ts");
const { SessionTriggerExecutor } = require("../packages/controlled-instance/src/triggers/executor.ts");
const { SessionTriggerManager } = require("../packages/controlled-instance/src/triggers/manager.ts");
const { SessionTriggerStore } = require("../packages/controlled-instance/src/triggers/session-trigger-store.ts");
const { InternalSessionTriggers } = require("../packages/controlled-instance/src/triggers/internal-session-triggers.ts");
const { ThctlInstanceConnectionService } = require("../packages/controlled-instance/src/web/thctl-instance-connection-service.ts");
const { ThctlInstanceAgentTools } = require("../packages/controlled-instance/src/web/thctl-instance-agent-tools.ts");

const scheduleSource = {
  type: "schedule",
  scheduleKind: "interval",
  intervalMs: 60_000,
};

const action = { promptTemplate: "Check {{trigger.name}}" };

function temporaryPaths() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "task-handoff-busy-policy-"));
  return { triggersDir: dir, legacyPath: path.join(dir, "index.json") };
}

async function waitFor(predicate, message, timeoutMs = 5_000) {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() >= deadline) throw new Error(message);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

function createHarness(context, options = {}) {
  const paths = options.paths ?? temporaryPaths();
  const registry = options.registry ?? createAiSessionRegistry({ dir: path.join(paths.triggersDir, "ai-sessions") });
  const controller = options.controller ?? new AiSessionController(registry);
  const calls = options.calls ?? [];
  if (!options.controller) {
    const provider = options.provider ?? {
      agent: "codex",
      async startMessage(session, input) {
        calls.push({ mode: "start", sessionId: session.id, input });
        if (options.onStart) return options.onStart(session, input, registry);
        registry.patch(session.id, { status: "running", phase: "thinking", activeTurnId: "turn_active" });
        return { session: registry.get(session.id) ?? session, provider: "codex", action: "send", turnId: "turn_active" };
      },
      async steerMessage(session, input) {
        calls.push({ mode: "steer", sessionId: session.id, input });
        if (options.onSteer) return options.onSteer(session, input, registry);
        return { session: registry.get(session.id) ?? session, provider: "codex", action: "steer" };
      },
    };
    controller.register(provider, options.steerSupported === undefined ? {} : { steerSupported: options.steerSupported });
  }
  const session = options.session ?? registry.start({
    agent: "codex",
    status: "idle",
    phase: "responding",
    storyId: "story-one",
  });
  const store = options.store ?? new SessionTriggerStore(paths, { instanceId: "inst_test" });
  const executor = options.executor ?? new SessionTriggerExecutor(store, controller);
  const published = options.published ?? [];
  const manager = options.manager ?? new SessionTriggerManager(
    store,
    executor,
    { triggersDir: paths.triggersDir },
    (type, payload) => published.push({ type, payload }),
    "inst_test",
  );
  if (!options.manager) {
    manager.start();
    manager.handleAiSessions(registry.authoritySnapshot());
  }
  const cleanup = options.cleanup ?? (() => {
    manager.stop();
    fs.rmSync(paths.triggersDir, { recursive: true, force: true });
  });
  context.after(cleanup);
  return {
    paths,
    registry,
    controller,
    session,
    calls,
    store,
    executor,
    manager,
    published,
    cleanup,
  };
}

function continuationHarness(context) {
  const harness = createHarness(context);
  const { registry, controller, session } = harness;
  const triggers = new InternalSessionTriggers((id) => registry.get(id), controller, assert.fail);
  const connections = new ThctlInstanceConnectionService({ instanceId: "inst_test" });
  const unsubscribe = connections.subscribe(() => queueMicrotask(() => triggers.changed()));
  context.after(() => { unsubscribe(); triggers.clear(); connections.close(); });
  const tools = new ThctlInstanceAgentTools({ connections, triggers, connectionWaitMs: 0 });
  function turn(id, status, turnId = "original", userId = "user_one") {
    registry.restoreAuthority({
      ...registry.get(id), status, activeTurnId: status === "running" ? turnId : undefined,
      turns: [{ id: turnId, status: status === "idle" ? "completed" : status,
        userMessages: [{ id: userId, text: "task", attachments: [] }] }],
    });
    triggers.changed();
  }
  function approve(requestRef, decision = "approve") {
    connections.decide("cp_one", "One", requestRef, {
      decision, expectedGeneration: connections.generation, expectedRequestRevision: 0,
    });
  }
  function attach(controlPlaneId = "cp_one") {
    connections.attachChannel(controlPlaneId, { readyState: 1, send() {}, close() {} });
  }
  turn(session.id, "running");
  return { ...harness, triggers, connections, tools, turn, approve, attach };
}

test("thctl resumes only the original idle waiters, once, without a public rule", async (context) => {
  const { registry, session, store, tools, calls, turn, approve, attach } = continuationHarness(context);
  const second = registry.start({ agent: "codex", status: "running" });
  turn(second.id, "running");
  const output = await tools.connection(session.id);
  assert.match(output.message, /resume automatically/);
  assert.equal((await tools.connection(second.id)).requestRef, output.requestRef);
  assert.deepEqual(store.list().sessionTriggers, []);
  turn(session.id, "idle");
  approve(output.requestRef);
  await new Promise(setImmediate);
  assert.deepEqual(calls, []);
  attach();
  await new Promise(setImmediate);
  assert.deepEqual(calls.map((call) => call.sessionId), [session.id]);
  assert.equal(calls[0].input.trigger.name, "THCTL");
  turn(second.id, "idle");
  await new Promise(setImmediate);
  assert.deepEqual(calls.map((call) => call.sessionId), [session.id, second.id]);
  turn(session.id, "idle");
  attach();
  await new Promise(setImmediate);
  assert.equal(calls.length, 2);
  assert.equal(registry.get(session.id).queue.pendingCount, 0);
});

test("thctl continuation cannot outlive an interrupt, replacement turn, steer, or revocation", async (context) => {
  const { registry, session, tools, triggers, connections, turn, approve, attach, calls } = continuationHarness(context);
  const output = await tools.connection(session.id);
  for (const reason of ["interrupt", "replace", "steer", "close"]) {
    const other = registry.start({ agent: "codex", status: "running" });
    turn(other.id, "running");
    await tools.connection(other.id);
    if (reason === "interrupt") triggers.cancel(other.id);
    if (reason === "close") connections.cleanupSession(other.id);
    turn(other.id, "idle", reason === "replace" ? "new" : "original", reason === "steer" ? "user_two" : "user_one");
  }
  approve(output.requestRef);
  attach();
  await new Promise(setImmediate);
  assert.deepEqual(calls, []);
  connections.revoke("cp_one", { expectedGeneration: connections.generation, expectedAuthorizationRevision: 1 });
  connections.connect("cp_one", "One", { expectedGeneration: connections.generation, displayName: "One" });
  attach();
  turn(session.id, "idle");
  await new Promise(setImmediate);
  assert.deepEqual(calls, []);
});

test("thctl inline approval or cancellation leaves no follow-up turn", async (context) => {
  const { session, triggers, connections, turn, approve, attach, calls } = continuationHarness(context);
  const tools = new ThctlInstanceAgentTools({ connections, triggers });
  const abort = new AbortController();
  const cancelled = tools.connection(session.id, {}, abort.signal);
  abort.abort();
  assert.doesNotMatch((await cancelled).message, /resume automatically/);
  const pending = tools.connection(session.id);
  approve(connections.snapshotFor("cp_one").pendingRequests[0].requestRef);
  attach();
  assert.equal((await pending).status, "granted");
  turn(session.id, "idle");
  await new Promise(setImmediate);
  assert.deepEqual(calls, []);
});

function createTrigger(store, sessionId, policy = {}, extra = {}) {
  return store.createSessionTrigger({
    name: "Busy policy",
    source: scheduleSource,
    action,
    target: { type: "ai-session", aiSessionId: sessionId },
    policy: { whenBusy: "skip", ...policy },
    ...extra,
  }).trigger;
}

test("skip records session-busy without consuming quota or writing the AI queue", async (context) => {
  const harness = createHarness(context);
  const { registry, session, store, executor } = harness;
  const trigger = createTrigger(store, session.id, { whenBusy: "skip" }, { maxRuns: 1 });
  registry.patch(session.id, { status: "waiting", phase: "approval" });

  const skipped = await executor.executeAutomatic({
    trigger,
    eventType: "schedule",
    eventSummary: "Original event summary",
    sourceEventId: "skip-1",
  });
  assert.equal(skipped.kind, "skipped");
  assert.equal(skipped.run.status, "skipped");
  assert.equal(skipped.run.error, "session-busy");
  assert.equal(skipped.run.eventSummary, "Original event summary");
  assert.equal(skipped.run.quotaConsumed, false);
  assert.equal(store.getSessionTrigger(trigger.sessionTriggerId).runsAccepted, 0);
  assert.equal(store.getSessionTrigger(trigger.sessionTriggerId).runsSkipped, 1);
  assert.equal(store.hasPending(trigger.sessionTriggerId), false);
  assert.equal(registry.get(session.id).queue.items.length, 0);
  assert.equal(harness.calls.length, 0);

  registry.patch(session.id, { status: "idle", phase: "responding" });
  const accepted = await executor.executeAutomatic({
    trigger,
    eventType: "schedule",
    eventSummary: "Accepted event",
    sourceEventId: "skip-2",
  });
  assert.equal(accepted.kind, "run");
  assert.equal(accepted.run.status, "completed");
  assert.equal(store.getSessionTrigger(trigger.sessionTriggerId).runsAccepted, 1);
  assert.equal(harness.calls.length, 1);
});

test("queue merges busy events into one private pending and starts one turn when idle", async (context) => {
  const harness = createHarness(context);
  const { registry, session, store, executor, manager, calls } = harness;
  const trigger = createTrigger(store, session.id, { whenBusy: "queue" });
  registry.patch(session.id, { status: "running", phase: "thinking", activeTurnId: "turn_busy" });

  const first = await executor.executeAutomatic({
    trigger,
    eventType: "schedule",
    eventSummary: "first",
    sourceEventId: "queue-1",
    promptOverride: "prompt one",
  });
  assert.equal(first.kind, "pending");
  const initialPending = store.getPending(trigger.sessionTriggerId);
  assert.ok(initialPending);
  const second = await executor.executeAutomatic({
    trigger,
    eventType: "file-change",
    eventSummary: "second",
    sourceEventId: "queue-2",
    promptOverride: "prompt two",
  });
  const third = await executor.executeAutomatic({
    trigger,
    eventType: "schedule",
    eventSummary: "third",
    sourceEventId: "queue-3",
    promptOverride: "prompt three",
  });
  assert.equal(second.kind, "pending");
  assert.equal(third.kind, "pending");

  const duplicate = await executor.executeAutomatic({
    trigger,
    eventType: "schedule",
    eventSummary: "duplicate",
    sourceEventId: "queue-3",
    promptOverride: "duplicate prompt",
  });
  assert.equal(duplicate.kind, "duplicate");
  const pending = store.getPending(trigger.sessionTriggerId);
  assert.equal(pending.since, initialPending.since);
  assert.equal(pending.eventSummary, "third");
  assert.equal(pending.promptOverride, "prompt three");
  assert.deepEqual(pending.dedupeKeys, ["source:queue-1", "source:queue-2", "source:queue-3"]);
  assert.equal(store.getSessionTrigger(trigger.sessionTriggerId).runsAccepted, 0);
  assert.equal(store.list().runs.length, 0);
  assert.equal(registry.get(session.id).queue.items.length, 0);
  assert.equal(calls.length, 0);

  registry.patch(session.id, { status: "idle", phase: "responding" });
  manager.handleAiSessions(registry.authoritySnapshot());
  await waitFor(() => calls.length === 1 && !store.hasPending(trigger.sessionTriggerId), "merged pending did not dispatch once");
  assert.equal(calls[0].mode, "start");
  assert.equal(calls[0].input.message, "prompt three");
  assert.equal(store.list().runs.filter((run) => run.status === "completed").length, 1);
  assert.equal(registry.get(session.id).queue.items.length, 0);
});

test("queue pending waits for the non-paused user queue and paused queues do not block it", async (context) => {
  const harness = createHarness(context);
  const { registry, session, controller, store, executor, manager, calls } = harness;
  const trigger = createTrigger(store, session.id, { whenBusy: "queue" });

  await controller.sendMessage(session.id, { message: "user queued message", mode: "queue" });
  assert.equal(registry.get(session.id).queue.items.length, 1);
  const waiting = await executor.executeAutomatic({
    trigger,
    eventType: "schedule",
    eventSummary: "trigger waiting",
    sourceEventId: "priority-1",
  });
  assert.equal(waiting.kind, "pending");
  assert.equal(calls.length, 0);
  assert.equal(store.hasPending(trigger.sessionTriggerId), true);

  await controller.drainQueuedMessages(session.id);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].input.message, "user queued message");
  assert.equal(registry.get(session.id).queue.items.length, 0);
  assert.equal(store.hasPending(trigger.sessionTriggerId), true);

  registry.patch(session.id, { status: "idle", phase: "responding" });
  manager.handleAiSessions(registry.authoritySnapshot());
  await waitFor(() => calls.length === 2 && !store.hasPending(trigger.sessionTriggerId), "pending did not dispatch after user queue drained");
  assert.equal(calls[1].input.message, "Check Busy policy");

  await controller.sendMessage(session.id, { message: "paused user message", mode: "queue" });
  await controller.setQueuePaused(session.id, true);
  registry.patch(session.id, { status: "idle", phase: "responding" });
  const paused = await executor.executeAutomatic({
    trigger,
    eventType: "schedule",
    eventSummary: "paused queue allows trigger",
    sourceEventId: "priority-2",
  });
  assert.equal(paused.kind, "run");
  assert.equal(calls.length, 3);
  assert.equal(registry.get(session.id).queue.items.length, 1);
});

test("cooldown admission runs before whenBusy, persists across restart, and pending dispatch is not rechecked", async (context) => {
  const harness = createHarness(context);
  const { paths, registry, session, store, executor, manager, calls } = harness;
  const trigger = createTrigger(store, session.id, { whenBusy: "queue", cooldownMs: 60_000 });

  const started = await executor.executeAutomatic({ trigger, eventType: "schedule", sourceEventId: "cd-1" });
  assert.equal(started.kind, "run");
  const anchor = store.cooldownAnchor(trigger.sessionTriggerId);
  assert.ok(anchor);
  registry.patch(session.id, { status: "running", phase: "thinking", activeTurnId: "turn_busy" });

  const cooled = await executor.executeAutomatic({
    trigger,
    eventType: "schedule",
    eventSummary: "should cool down",
    sourceEventId: "cd-2",
  });
  assert.equal(cooled.kind, "skipped");
  assert.equal(cooled.run.status, "skipped");
  assert.equal(cooled.run.error, "cooldown");
  assert.equal(store.hasPending(trigger.sessionTriggerId), false);
  assert.equal(store.getSessionTrigger(trigger.sessionTriggerId).runsAccepted, 1);
  assert.equal(store.cooldownAnchor(trigger.sessionTriggerId), anchor);

  const reopenedStore = new SessionTriggerStore(paths, { instanceId: "inst_test" });
  const reopenedExecutor = new SessionTriggerExecutor(reopenedStore, harness.controller);
  const reopenedManager = new SessionTriggerManager(reopenedStore, reopenedExecutor, { triggersDir: paths.triggersDir }, () => {}, "inst_test");
  context.after(() => reopenedManager.stop());
  manager.stop();
  reopenedManager.start();
  const reopenedTrigger = reopenedStore.getSessionTrigger(trigger.sessionTriggerId);
  const cooledAfterRestart = await reopenedExecutor.executeAutomatic({
    trigger: reopenedTrigger,
    eventType: "schedule",
    sourceEventId: "cd-3",
  });
  assert.equal(cooledAfterRestart.kind, "skipped");
  assert.equal(cooledAfterRestart.run.error, "cooldown");

  const deferred = await reopenedExecutor.executeManual({
    trigger: reopenedTrigger,
    eventType: "manual",
    eventSummary: "manual pending bypasses cooldown",
    promptOverride: "manual prompt",
  }, { deferWhileBusy: true });
  assert.equal(deferred.kind, "deferred");
  assert.ok(reopenedStore.hasPending(trigger.sessionTriggerId));
  registry.patch(session.id, { status: "idle", phase: "responding" });
  reopenedManager.handleAiSessions(registry.authoritySnapshot());
  await waitFor(() => calls.length === 2 && !reopenedStore.hasPending(trigger.sessionTriggerId), "pending dispatch must not recheck cooldown");
  assert.equal(calls[1].input.message, "manual prompt");
});

test("manual queue run busy errors have no side effects while explicit defer merges into pending", async (context) => {
  const harness = createHarness(context);
  const { registry, session, store, manager, calls, published } = harness;
  const trigger = createTrigger(store, session.id, { whenBusy: "queue" });
  registry.patch(session.id, { status: "running", phase: "thinking", activeTurnId: "turn_busy" });

  await assert.rejects(
    manager.executeManual({ trigger, eventType: "manual", eventSummary: "legacy busy" }),
    (error) => error.code === "TRIGGER_SESSION_RUN_BUSY" && error.statusCode === 409,
  );
  assert.equal(store.hasPending(trigger.sessionTriggerId), false);
  assert.equal(store.list().runs.length, 0);
  assert.equal(published.length, 0);
  assert.equal(registry.get(session.id).queue.items.length, 0);

  const deferred = await manager.executeManual({
    trigger,
    eventType: "manual",
    eventSummary: "deferred one",
    sourceEventId: "manual-1",
    promptOverride: "first manual",
  }, { deferWhileBusy: true });
  assert.deepEqual(Object.keys(deferred.deferred).sort(), ["since", "updatedAt"]);
  const merged = await manager.executeManual({
    trigger,
    eventType: "manual",
    eventSummary: "deferred two",
    sourceEventId: "manual-2",
    promptOverride: "second manual",
  }, { deferWhileBusy: true });
  assert.equal(merged.deferred.since, deferred.deferred.since);
  assert.equal(store.getPending(trigger.sessionTriggerId).promptOverride, "second manual");
  assert.deepEqual(store.getPending(trigger.sessionTriggerId).dedupeKeys, ["source:manual-1", "source:manual-2"]);
  assert.equal(store.list().runs.length, 0);

  await assert.rejects(
    manager.executeManual({ trigger, eventType: "manual", sourceEventId: "legacy-v1" }, { deferWhileBusy: true, legacyV1: true }),
    (error) => error.code === "TRIGGER_SESSION_RUN_BUSY",
  );

  registry.patch(session.id, { status: "idle", phase: "responding" });
  manager.handleAiSessions(registry.authoritySnapshot());
  await waitFor(() => calls.length === 1 && !store.hasPending(trigger.sessionTriggerId), "deferred manual pending did not dispatch");
  assert.equal(calls[0].mode, "start");
  assert.equal(calls[0].input.message, "second manual");
  assert.equal(store.getSessionTrigger(trigger.sessionTriggerId).runsAccepted, 1);

  registry.patch(session.id, { status: "running", phase: "thinking", activeTurnId: "turn_busy" });
  store.updateSessionTrigger(trigger.sessionTriggerId, { policy: { ...trigger.policy, whenBusy: "skip" } });
  const skipped = await manager.executeManual({ trigger, eventType: "manual", sourceEventId: "manual-skip" });
  assert.equal(skipped.run.status, "skipped");
  assert.equal(skipped.run.error, "session-busy");
  assert.equal(store.getSessionTrigger(trigger.sessionTriggerId).runsAccepted, 1);
});

test("manual queue admission respects the higher-priority user queue", async (context) => {
  const harness = createHarness(context);
  const { registry, session, controller, store, manager, calls } = harness;
  const trigger = createTrigger(store, session.id, { whenBusy: "queue" });

  await controller.sendMessage(session.id, { message: "user message first", mode: "queue" });
  await assert.rejects(
    manager.executeManual({ trigger, eventType: "manual", eventSummary: "must not preempt queue" }),
    (error) => error.code === "TRIGGER_SESSION_RUN_BUSY" && error.statusCode === 409,
  );
  assert.equal(store.hasPending(trigger.sessionTriggerId), false);
  assert.equal(calls.length, 0);

  const deferred = await manager.executeManual({
    trigger,
    eventType: "manual",
    eventSummary: "defer behind user queue",
    sourceEventId: "manual-queue-priority",
  }, { deferWhileBusy: true });
  assert.equal(deferred.trigger.sessionTriggerId, trigger.sessionTriggerId);
  assert.equal(store.hasPending(trigger.sessionTriggerId), true);
  assert.equal(calls.length, 0);

  await controller.drainQueuedMessages(session.id);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].input.message, "user message first");
  assert.equal(store.hasPending(trigger.sessionTriggerId), true);

  registry.patch(session.id, { status: "idle", phase: "responding" });
  manager.handleAiSessions(registry.authoritySnapshot());
  await waitFor(() => calls.length === 2 && !store.hasPending(trigger.sessionTriggerId), "deferred manual pending did not dispatch after the user queue drained");
  assert.equal(calls[1].input.message, "Check Busy policy");
});

test("automatic dispatch re-reads a policy change to queue inside the session gate", async (context) => {
  const harness = createHarness(context);
  const { controller, registry, session, store, executor, calls } = harness;
  const trigger = createTrigger(store, session.id, { whenBusy: "skip" });
  const originalDispatchGate = controller.withDispatchGate.bind(controller);
  controller.withDispatchGate = async (sessionId, operation) => {
    store.updateSessionTrigger(trigger.sessionTriggerId, { policy: { ...trigger.policy, whenBusy: "queue" } });
    registry.patch(session.id, { status: "running", phase: "thinking", activeTurnId: "turn_busy" });
    return originalDispatchGate(sessionId, operation);
  };

  const outcome = await executor.executeAutomatic({
    trigger,
    eventType: "schedule",
    eventSummary: "policy changed while waiting for the gate",
    sourceEventId: "gate-queue",
  });
  assert.equal(outcome.kind, "pending");
  assert.equal(calls.length, 0);
  assert.equal(store.hasPending(trigger.sessionTriggerId), true);
  assert.equal(store.list().runs.length, 0);
});

test("automatic dispatch re-reads a policy change to steer inside the session gate", async (context) => {
  const harness = createHarness(context);
  const { controller, registry, session, store, executor, calls } = harness;
  const trigger = createTrigger(store, session.id, { whenBusy: "skip" });
  const originalDispatchGate = controller.withDispatchGate.bind(controller);
  controller.withDispatchGate = async (sessionId, operation) => {
    store.updateSessionTrigger(trigger.sessionTriggerId, { policy: { ...trigger.policy, whenBusy: "steer" } });
    registry.patch(session.id, { status: "running", phase: "thinking", activeTurnId: "turn_busy" });
    return originalDispatchGate(sessionId, operation);
  };

  const outcome = await executor.executeAutomatic({
    trigger,
    eventType: "schedule",
    eventSummary: "steer after the gate opens",
    sourceEventId: "gate-steer",
  });
  assert.equal(outcome.kind, "run");
  assert.equal(calls.length, 1);
  assert.equal(calls[0].mode, "steer");
  assert.equal(store.hasPending(trigger.sessionTriggerId), false);
});

test("script execution re-reads whenBusy after the script completes", async (context) => {
  const harness = createHarness(context);
  const { registry, session, controller, store } = harness;
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "task-handoff-busy-script-"));
  context.after(() => fs.rmSync(workspace, { recursive: true, force: true }));
  const scriptPath = path.join(workspace, "slow.sh");
  fs.writeFileSync(scriptPath, "#!/bin/sh\nsleep 0.25\necho ready\n");
  fs.chmodSync(scriptPath, 0o755);
  const executor = new SessionTriggerExecutor(store, controller, { workspaceRoot: workspace });
  const trigger = store.createSessionTrigger({
    name: "Script policy re-read",
    source: { type: "script", path: "slow.sh", args: [], runWithInstance: false },
    action,
    target: { type: "ai-session", aiSessionId: session.id },
    policy: { whenBusy: "skip" },
  }).trigger;
  registry.patch(session.id, { status: "running", phase: "thinking", activeTurnId: "turn_busy" });

  const pendingOutcome = executor.executeAutomatic({ trigger, eventType: "script", sourceEventId: "script-policy-1" });
  await waitFor(
    () => executor.scriptRuntimeSnapshot(trigger.sessionTriggerId)?.status === "running",
    "script did not start",
  );
  store.updateSessionTrigger(trigger.sessionTriggerId, { policy: { ...trigger.policy, whenBusy: "queue" } });

  const outcome = await pendingOutcome;
  assert.equal(outcome.kind, "pending");
  assert.equal(store.hasPending(trigger.sessionTriggerId), true);
  assert.equal(store.list().runs.length, 0);
});

test("trigger dispatch rejects a provider queue result without marking delivery written", async (context) => {
  const harness = createHarness(context, {
    provider: {
      agent: "codex",
      async startMessage(_session, input) {
        harness.calls.push({ mode: "start", input });
        return { provider: "codex", action: "queue", queueId: "q_1", session: _session };
      },
      async steerMessage(_session) {
        return { provider: "codex", action: "queue", queueId: "q_2", session: _session };
      },
    },
  });
  const { registry, session, store, executor, calls } = harness;
  const trigger = createTrigger(store, session.id, { whenBusy: "skip" });
  await assert.rejects(
    executor.executeAutomatic({ trigger, eventType: "schedule", sourceEventId: "queue-forbidden" }),
    (error) => error.code === "TRIGGER_SESSION_QUEUE_FORBIDDEN" && error.run.status === "failed" && error.run.delivery.state === "none",
  );
  assert.equal(calls.length, 1);
  assert.equal(registry.get(session.id).queue.items.length, 0);
  assert.equal(store.list().runs[0].status, "failed");
  assert.equal(store.list().runs[0].delivery.state, "none");
});

test("steer requires the provider steer capability and never falls back on busy", async (context) => {
  const harness = createHarness(context, { steerSupported: () => false });
  const { registry, session, store, executor, calls } = harness;
  const trigger = createTrigger(store, session.id, { whenBusy: "steer" });
  registry.patch(session.id, { status: "running", phase: "thinking", activeTurnId: "turn_busy" });
  await assert.rejects(
    executor.executeAutomatic({ trigger, eventType: "schedule", sourceEventId: "steer-unsupported" }),
    (error) => error.code === "AI_SESSION_STEER_UNSUPPORTED" && error.run.status === "failed" && error.run.delivery.state === "none",
  );
  assert.equal(calls.length, 0);
  assert.equal(registry.get(session.id).queue.items.length, 0);

  const supported = createHarness(context, { steerSupported: () => true });
  const supportedTrigger = createTrigger(supported.store, supported.session.id, { whenBusy: "steer" });
  supported.registry.patch(supported.session.id, { status: "running", phase: "thinking", activeTurnId: "turn_busy" });
  const steered = await supported.executor.executeAutomatic({
    trigger: supportedTrigger,
    eventType: "schedule",
    sourceEventId: "steer-supported",
  });
  assert.equal(steered.kind, "run");
  assert.equal(supported.calls[0].mode, "steer");
  assert.equal(steered.run.delivery.state, "written");
  assert.equal(supported.registry.get(supported.session.id).queue.items.length, 0);
});

test("different triggers sharing a session serialize through the session gate", async (context) => {
  let releaseFirst;
  const firstStarted = new Promise((resolve) => { releaseFirst = resolve; });
  let gateFirst;
  const holdFirst = new Promise((resolve) => { gateFirst = resolve; });
  let startCount = 0;
  const harness = createHarness(context, {
    async onStart(session, input, registry) {
      startCount += 1;
      registry.patch(session.id, { status: "running", phase: "thinking", activeTurnId: "turn_serial" });
      if (startCount === 1) {
        releaseFirst();
        await holdFirst;
      }
      return { session: registry.get(session.id) ?? session, provider: "codex", action: "send" };
    },
  });
  const { registry, session, store, executor } = harness;
  const first = createTrigger(store, session.id, { whenBusy: "skip" }, { name: "First" });
  const second = createTrigger(store, session.id, { whenBusy: "skip" }, { name: "Second" });
  const firstRun = executor.executeAutomatic({ trigger: first, eventType: "schedule", sourceEventId: "serial-1" });
  await firstStarted;
  const secondRun = executor.executeAutomatic({ trigger: second, eventType: "schedule", sourceEventId: "serial-2" });
  gateFirst();
  const [firstOutcome, secondOutcome] = await Promise.all([firstRun, secondRun]);
  assert.equal(firstOutcome.kind, "run");
  assert.equal(secondOutcome.kind, "skipped");
  assert.equal(secondOutcome.run.error, "session-busy");
  assert.equal(startCount, 1);
  assert.equal(registry.get(session.id).queue.items.length, 0);
});

test("pending survives filtered snapshots but explicit session deletion and lifecycle changes clear it", async (context) => {
  const harness = createHarness(context);
  const { registry, session, store, executor, manager, published } = harness;
  const trigger = createTrigger(store, session.id, { whenBusy: "queue" });
  registry.patch(session.id, { status: "running", phase: "thinking", activeTurnId: "turn_busy" });
  const outcome = await executor.executeAutomatic({ trigger, eventType: "schedule", sourceEventId: "cleanup-1" });
  assert.equal(outcome.kind, "pending");

  const missingTarget = { ...registry.authoritySnapshot(), sessions: [] };
  manager.handleAiSessions(missingTarget);
  assert.equal(store.hasPending(trigger.sessionTriggerId), true);
  assert.equal(store.getSessionTrigger(trigger.sessionTriggerId)?.sessionTriggerId, trigger.sessionTriggerId);

  store.updateSessionTrigger(trigger.sessionTriggerId, { state: "paused" });
  assert.equal(store.hasPending(trigger.sessionTriggerId), false);
  store.updateSessionTrigger(trigger.sessionTriggerId, { state: "active" });
  await executor.executeAutomatic({ trigger: store.getSessionTrigger(trigger.sessionTriggerId), eventType: "schedule", sourceEventId: "cleanup-2" });
  assert.equal(store.hasPending(trigger.sessionTriggerId), true);
  store.updateSessionTrigger(trigger.sessionTriggerId, { action: { promptTemplate: "Changed prompt" } });
  assert.equal(store.hasPending(trigger.sessionTriggerId), false);

  await executor.executeAutomatic({ trigger: store.getSessionTrigger(trigger.sessionTriggerId), eventType: "schedule", sourceEventId: "cleanup-3" });
  manager.handleAiSessions(registry.authoritySnapshot(), [session.id]);
  assert.equal(store.getSessionTrigger(trigger.sessionTriggerId), undefined);
  assert.equal(store.hasPending(trigger.sessionTriggerId), false);
  assert.ok(published.some((entry) => entry.type === "trigger.session.changed" && entry.payload.change === "removed"));
});

test("restart keeps one pending without dispatching until the first authority snapshot and then dispatches once", async (context) => {
  const first = createHarness(context);
  const trigger = createTrigger(first.store, first.session.id, { whenBusy: "queue" });
  first.registry.patch(first.session.id, { status: "running", phase: "thinking", activeTurnId: "turn_busy" });
  const pending = await first.executor.executeAutomatic({ trigger, eventType: "schedule", sourceEventId: "restart-1" });
  assert.equal(pending.kind, "pending");
  first.manager.stop();
  first.calls.length = 0;
  const reopenedStore = new SessionTriggerStore(first.paths, { instanceId: "inst_test" });
  const reopenedExecutor = new SessionTriggerExecutor(reopenedStore, first.controller);
  const reopenedManager = new SessionTriggerManager(reopenedStore, reopenedExecutor, { triggersDir: first.paths.triggersDir }, () => {}, "inst_test");
  context.after(() => reopenedManager.stop());
  reopenedManager.start();
  assert.equal(reopenedStore.hasPending(trigger.sessionTriggerId), true);
  assert.equal(first.calls.length, 0);
  reopenedManager.handleAiSessions(first.registry.authoritySnapshot());
  assert.equal(first.calls.length, 0);
  first.registry.patch(first.session.id, { status: "idle", phase: "responding" });
  reopenedManager.handleAiSessions(first.registry.authoritySnapshot());
  await waitFor(() => first.calls.length === 1 && !reopenedStore.hasPending(trigger.sessionTriggerId), "restarted pending did not dispatch");
  assert.equal(reopenedStore.list().runs.filter((run) => run.status === "completed").length, 1);
  reopenedManager.stop();
});

test("cross-instance events arriving before authority readiness are buffered and processed once", async (context) => {
  const paths = temporaryPaths();
  const store = new SessionTriggerStore(paths, { instanceId: "inst_test" });
  const executed = [];
  const executor = {
    async execute(event) {
      executed.push(event);
      const reservation = store.reserveRun({
        sessionTriggerId: event.trigger.sessionTriggerId,
        eventType: event.eventType,
        sourceEventId: event.sourceEventId,
        sourceCursor: event.sourceCursor,
      });
      const settled = store.settleRun({ runId: reservation.run.runId, status: "completed" });
      return { trigger: settled.trigger, run: settled.run };
    },
  };
  const manager = new SessionTriggerManager(store, executor, { triggersDir: paths.triggersDir }, () => {}, "inst_test");
  context.after(() => {
    manager.stop();
    fs.rmSync(paths.triggersDir, { recursive: true, force: true });
  });
  const { trigger } = store.createSessionTrigger({
    name: "Remote source",
    source: { type: "ai-session", events: ["message"] },
    action,
    target: { type: "ai-session", aiSessionId: "session-target" },
    sourceRef: { instanceId: "inst_remote", sessionId: "session-source" },
    lifecycle: "temporary",
  });
  manager.start();
  manager.handleCrossInstanceSourceEvent({
    sourceRef: { instanceId: "inst_remote", sessionId: "session-source" },
    sourceStoryId: "story-one",
    sourceAgent: "codex",
    eventKind: "message",
    eventId: "remote-event-1",
    generatedAt: new Date(Date.parse(trigger.createdAt) + 1_000).toISOString(),
    turnId: "turn_remote",
    itemId: "msg_remote",
    cursor: "turn_remote:msg_remote",
  });
  assert.equal(executed.length, 0);
  manager.handleAiSessions({
    updatedAt: new Date().toISOString(),
    sessions: [{ id: "session-target", storyId: "story-one", agent: "codex", status: "idle", phase: "responding" }],
    runningCount: 0,
    waitingCount: 0,
    staleCount: 0,
  });
  await waitFor(() => executed.length === 1, "buffered cross-instance event was not processed");
  assert.equal(executed[0].sourceEventId, "remote-event-1");
  assert.equal(executed[0].sourceCursor, "turn_remote:msg_remote");
});

test("active pending dedupe keys are protected from source receipt trimming", () => {
  const paths = temporaryPaths();
  const store = new SessionTriggerStore(paths, { instanceId: "inst_test" });
  const { trigger } = store.createSessionTrigger({
    name: "Protected pending",
    source: scheduleSource,
    action,
    target: { type: "ai-session", aiSessionId: "session-a" },
    policy: { whenBusy: "queue" },
  });
  store.schedulePending({
    sessionTriggerId: trigger.sessionTriggerId,
    eventType: "schedule",
    sourceEventId: "protected-old",
  });
  const raw = JSON.parse(fs.readFileSync(store.indexPath(), "utf8"));
  raw.sourceReceipts = [
    { sessionTriggerId: trigger.sessionTriggerId, dedupeKey: "source:protected-old", createdAt: "2026-01-01T00:00:00.000Z" },
    ...Array.from({ length: 5_010 }, (_, index) => ({
      sessionTriggerId: `other_${index}`,
      dedupeKey: `source:old-${index}`,
      createdAt: "2026-01-02T00:00:00.000Z",
    })),
  ];
  fs.writeFileSync(store.indexPath(), JSON.stringify(raw));
  store.schedulePending({
    sessionTriggerId: trigger.sessionTriggerId,
    eventType: "schedule",
    sourceEventId: "protected-new",
  });
  const saved = JSON.parse(fs.readFileSync(store.indexPath(), "utf8"));
  assert.equal(saved.sourceReceipts.some((receipt) => receipt.dedupeKey === "source:protected-old"), true);
  assert.equal(saved.sourceReceipts.some((receipt) => receipt.dedupeKey === "source:protected-new"), true);
});

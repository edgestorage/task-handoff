const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const ts = require("typescript");
const { registerWorkspaceRequire } = require("../workspace-require.js");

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
  });
  module._compile(output.outputText, filename);
};

const { createAiSessionRegistry } = require("../../packages/ai-session-runtime/src/ai-session-registry.ts");
const { AiSessionController } = require("../../packages/ai-session-runtime/src/ai-session-control.ts");
const { SessionTriggerExecutor } = require("../../packages/controlled-instance/src/triggers/executor.ts");
const { SessionTriggerManager } = require("../../packages/controlled-instance/src/triggers/manager.ts");
const { SessionTriggerStore } = require("../../packages/controlled-instance/src/triggers/session-trigger-store.ts");
const { TriggerExecutor } = require("../../packages/controlled-instance/src/triggers/executor.ts");
const { TriggerManager } = require("../../packages/controlled-instance/src/triggers/manager.ts");
const { TriggerStore } = require("../../packages/controlled-instance/src/triggers/store.ts");

const fixturePath = path.resolve(
  __dirname,
  "../../controlled-instance-rs/crates/instance/tests/fixtures/trigger-execution-parity.json",
);

function storagePaths(root) {
  return {
    configPath: path.join(root, "config.json"),
    dataDir: root,
    appCatalogDir: path.join(root, "app-catalog"),
    appSessionsDir: path.join(root, "app-sessions"),
    triggersDir: path.join(root, "triggers"),
    runtimeDir: path.join(root, "runtime"),
    eventsDir: path.join(root, "events"),
    artifactDir: path.join(root, "artifacts"),
    logDir: path.join(root, "logs"),
    webTokenPath: path.join(root, "web-token"),
  };
}

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function collectConfigHashes(value, configHashes) {
  if (Array.isArray(value)) {
    for (const entry of value) collectConfigHashes(entry, configHashes);
    return;
  }
  if (!value || typeof value !== "object") return;
  for (const [key, entry] of Object.entries(value).sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))) {
    if (key === "configHash" && typeof entry === "string" && !configHashes.has(entry)) {
      configHashes.set(entry, `config_${configHashes.size + 1}`);
    }
    collectConfigHashes(entry, configHashes);
  }
}

function stabilizeWorkspaceObservation(value, workspaceDir, configHashes = new Map()) {
  collectConfigHashes(value, configHashes);
  const stabilize = (entry) => {
    if (typeof entry === "string") {
      let normalized = entry.replaceAll(workspaceDir, "{{workspace}}");
      for (const [configHash, alias] of configHashes) normalized = normalized.replaceAll(configHash, alias);
      return normalized;
    }
    if (Array.isArray(entry)) return entry.map(stabilize);
    if (!entry || typeof entry !== "object") return entry;
    return Object.fromEntries(Object.entries(entry).map(([key, child]) => [key, stabilize(child)]));
  };
  return stabilize(value);
}

function runId(run, ids) {
  if (!ids.has(run.id)) ids.set(run.id, `run_${ids.size + 1}`);
  return ids.get(run.id);
}

function normalizeRun(run, ids) {
  return {
    id: runId(run, ids),
    configHash: run.configHash,
    deploymentId: run.deploymentId ?? null,
    instanceId: run.instanceId,
    eventType: run.eventType,
    status: run.status,
    target: { type: run.target.type, aiSessionId: run.target.aiSessionId },
    promptPreview: run.promptPreview,
    eventSummary: run.eventSummary ?? null,
    error: run.error ?? null,
    hasStartedAt: Boolean(run.startedAt),
    hasCompletedAt: Boolean(run.completedAt),
    completedNotBeforeStarted: run.completedAt ? Date.parse(run.completedAt) >= Date.parse(run.startedAt) : null,
  };
}

function normalizeRuntime(runtime) {
  return {
    configHash: runtime.configHash,
    deploymentId: runtime.deploymentId ?? null,
    instanceId: runtime.instanceId,
    status: runtime.status,
    runCount: runtime.runCount,
    skippedCount: runtime.skippedCount,
    hasLastTriggeredAt: Boolean(runtime.lastTriggeredAt),
    hasLastCompletedAt: Boolean(runtime.lastCompletedAt),
    hasLastSkippedAt: Boolean(runtime.lastSkippedAt),
    lastError: runtime.lastError ?? null,
  };
}

function normalizeIndex(index, ids) {
  return {
    configs: index.configs.map((config) => ({
      configHash: config.configHash,
      name: config.name,
      description: config.description ?? null,
      source: config.source,
      action: config.action,
      policy: {
        cooldownMs: config.policy.cooldownMs ?? null,
        maxConcurrentRuns: config.policy.maxConcurrentRuns,
        whenBusy: config.policy.whenBusy,
      },
    })),
    deployments: index.deployments.map((deployment) => ({
      configHash: deployment.configHash,
      deploymentId: deployment.deploymentId ?? null,
      instanceId: deployment.instanceId,
      origin: deployment.origin,
      enabled: deployment.enabled,
      target: { type: deployment.target.type, aiSessionId: deployment.target.aiSessionId },
      localName: deployment.localName ?? null,
    })),
    runtime: index.runtime.map(normalizeRuntime),
    recentRuns: index.recentRuns.map((run) => normalizeRun(run, ids)),
  };
}

function normalizeEvent(event, ids) {
  if (event.type === "trigger.run.started") {
    return {
      type: event.type,
      configHash: event.data.configHash,
      deploymentId: event.data.deploymentId ?? null,
      eventType: event.data.eventType,
    };
  }
  if (event.type === "trigger.run.completed") {
    return {
      type: event.type,
      run: normalizeRun(event.data.run, ids),
      result: {
        provider: event.data.result.provider,
        action: event.data.result.action,
        sessionId: event.data.result.session.id,
        turnId: event.data.result.turnId ?? null,
        providerTurnId: event.data.result.providerTurnId ?? null,
        hasQueueId: Boolean(event.data.result.queueId),
      },
    };
  }
  if (event.type === "trigger.run.failed") {
    return { type: event.type, configHash: event.data.configHash, error: event.data.error };
  }
  if (event.type === "trigger.updated") {
    return { type: event.type, index: normalizeIndex(event.data, ids) };
  }
  return { type: event.type, data: event.data };
}

function seedSession(registry, seed) {
  const started = registry.start({
    agent: seed.agent,
    providerSessionId: seed.providerSessionId,
    cwd: seed.cwd,
    title: seed.title,
    summary: seed.summary,
    status: "idle",
    phase: "unknown",
  }, { timestamp: seed.startedAt, suppressPromptTurn: true });
  return registry.restoreAuthority({
    ...started,
    id: seed.id,
    status: seed.status,
    phase: seed.phase,
    startedAt: seed.startedAt,
    updatedAt: seed.updatedAt,
  });
}

async function settle() {
  await new Promise((resolve) => setTimeout(resolve, 80));
}

async function waitFor(events, type) {
  const deadline = Date.now() + 5_000;
  while (Date.now() < deadline) {
    if (events.some((event) => event.type === type)) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`trigger event timeout: ${type}`);
}

async function waitForCondition(predicate, label) {
  const deadline = Date.now() + 5_000;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`trigger condition timeout: ${label}`);
}

function managerGatedSnapshots(scenario) {
  const transitions = scenario.busyTransitions ?? 0;
  if (!transitions) return scenario.snapshots;
  const [initial, running] = scenario.snapshots;
  const startedAt = Date.parse("2026-11-20T00:00:01.000Z");
  const busy = Array.from({ length: transitions }, (_, index) => {
    const snapshot = clone(running);
    const session = snapshot.sessions[0];
    const updatedAt = new Date(startedAt + (index + 1) * 1_000).toISOString();
    session.phase = index % 2 === 0 ? "tool" : "thinking";
    session.updatedAt = updatedAt;
    snapshot.updatedAt = updatedAt;
    return snapshot;
  });
  return [initial, running, ...busy];
}

function triggerForScenario(scenario, workspaceDir) {
  const trigger = clone(scenario.trigger);
  if (trigger.source?.type === "file-change") {
    trigger.source.roots = trigger.source.roots.map((root) => root === "{{workspace}}" ? workspaceDir : root);
  }
  return trigger;
}

async function executeFileWatcherScenario(scenario, store, workspaceDir, events) {
  await new Promise((resolve) => setTimeout(resolve, 300));
  for (const step of scenario.steps) {
    const target = step.path ? path.join(workspaceDir, step.path) : undefined;
    if (step.operation === "write" || step.operation === "append" || step.operation === "write-many") {
      const writes = step.operation === "write-many"
        ? step.writes
        : [{ path: step.path, content: step.content, append: step.operation === "append" }];
      for (const write of writes) {
        const file = path.join(workspaceDir, write.path);
        fs.mkdirSync(path.dirname(file), { recursive: true });
        if (write.append) fs.appendFileSync(file, write.content || "");
        else fs.writeFileSync(file, write.content || "");
      }
    } else if (step.operation === "unlink") {
      fs.unlinkSync(target);
    } else if (step.operation === "rename") {
      const destination = path.join(workspaceDir, step.to);
      fs.mkdirSync(path.dirname(destination), { recursive: true });
      fs.renameSync(target, destination);
    } else if (step.operation === "wait") {
      await new Promise((resolve) => setTimeout(resolve, step.waitMs));
    } else {
      throw new Error(`unknown file watcher operation: ${step.operation}`);
    }
    await waitForCondition(
      () => store.list().recentRuns.length >= step.waitForRuns
        && events.filter((event) => event.type === "trigger.run.completed").length >= step.waitForRuns,
      `${scenario.id} run ${step.waitForRuns}`,
    );
    await settle();
  }
}

async function observeLegacyScenario(scenario) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), `trigger-parity-${scenario.id}-`));
  const previousInstanceId = process.env.TASK_HANDOFF_INSTANCE_ID;
  const previousWorkspace = process.env.TASK_HANDOFF_WORKSPACE;
  const originalSetTimeout = global.setTimeout;
  process.env.TASK_HANDOFF_INSTANCE_ID = "instance";
  if (scenario.mode === "schedule-accelerated") {
    let accelerated = false;
    global.setTimeout = (callback, delay, ...args) => {
      if (!accelerated && Number(delay) >= 60_000) {
        accelerated = true;
        return originalSetTimeout(callback, 0, ...args);
      }
      return originalSetTimeout(callback, delay, ...args);
    };
  }
  const workspaceDir = path.join(root, "workspace");
  fs.mkdirSync(path.join(workspaceDir, "src"), { recursive: true });
  const events = [];
  const messages = [];
  let manager;
  try {
    const paths = storagePaths(root);
    const store = new TriggerStore(paths);
    if (scenario.mode === "file-watcher") {
      process.env.TASK_HANDOFF_WORKSPACE = workspaceDir;
      for (const [relative, content] of Object.entries(scenario.initialFiles || {})) {
        const file = path.join(workspaceDir, relative);
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, content);
      }
    }
    const created = store.create(triggerForScenario(scenario, workspaceDir));
    const registry = createAiSessionRegistry({ dir: path.join(root, "ai-sessions") });
    if (scenario.providerSessionExists) seedSession(registry, scenario.sessions[0]);
    let releaseProvider;
    const providerGate = new Promise((resolve) => { releaseProvider = resolve; });
    const controller = new AiSessionController(registry);
    controller.register({
      agent: scenario.sessions[0].agent,
      async startMessage(session, input) {
        messages.push(input.providerMessage ?? input.message);
        if ((scenario.mode === "manager-gated" || scenario.mode === "file-watcher") && messages.length === 1) {
          registry.restoreAuthority({
            ...registry.get(session.id),
            status: "running",
            phase: "thinking",
          });
        }
        if (scenario.mode === "manager-gated" && messages.length === 1) {
          await providerGate;
        }
        return {
          session,
          provider: session.agent,
          action: "send",
          turnId: "trigger-turn",
          providerTurnId: "provider-trigger-turn",
        };
      },
    });
    const executor = new TriggerExecutor(store, controller);

    if (scenario.mode === "executor-drain") {
      executor.beginDrain();
      try {
        await executor.execute({
          config: created.config,
          deployment: created.deployment,
          eventType: "manual",
          eventSummary: "draining",
          promptOverride: "blocked",
        });
        assert.fail("draining executor unexpectedly accepted work");
      } catch (error) {
        const reopened = new TriggerStore(paths).list();
        const ids = new Map();
        return {
          id: scenario.id,
          errorCode: error.code ?? null,
          errorMessage: error.message,
          messages,
          events: events.map((event) => normalizeEvent(event, ids)),
          index: normalizeIndex(reopened, ids),
        };
      } finally {
        executor.endDrain();
      }
    }

    manager = new TriggerManager(store, executor, paths, (type, data) => {
      events.push({ type, data: clone(data) });
    });
    manager.start();
    if (scenario.mode === "schedule-accelerated") {
      await waitForCondition(
        () => events.filter((event) => event.type === "trigger.run.completed").length >= 1,
        `${scenario.id} scheduled run`,
      );
      await settle();
      manager.stop();
      manager = undefined;
      const reopened = new TriggerStore(paths).list();
      const ids = new Map();
      const normalizedEvents = events.map((event) => normalizeEvent(event, ids));
      return {
        id: scenario.id,
        messages,
        eventSummaries: normalizedEvents
          .filter((event) => event.type === "trigger.run.completed")
          .map((event) => event.run.eventSummary),
        events: normalizedEvents,
        index: normalizeIndex(reopened, ids),
      };
    }
    if (scenario.mode === "file-watcher") {
      await executeFileWatcherScenario(scenario, store, workspaceDir, events);
      manager.stop();
      manager = undefined;
      const reopened = new TriggerStore(paths).list();
      const ids = new Map();
      const normalizedEvents = events.map((event) => normalizeEvent(event, ids));
      return stabilizeWorkspaceObservation({
        id: scenario.id,
        messages,
        eventSummaries: normalizedEvents
          .filter((event) => event.type === "trigger.run.completed")
          .map((event) => event.run.eventSummary),
        events: normalizedEvents,
        index: normalizeIndex(reopened, ids),
      }, workspaceDir);
    }
    if (scenario.mode === "manager-gated") {
      const snapshots = managerGatedSnapshots(scenario);
      manager.handleAiSessions(snapshots[0]);
      manager.handleAiSessions(snapshots[1]);
      await waitForCondition(() => messages.length === 1, "first provider message");
      for (const snapshot of snapshots.slice(2)) manager.handleAiSessions(snapshot);
      await settle();
      const runsWhileFirstInFlight = store.list().recentRuns.length;
      const messagesWhileFirstInFlight = messages.length;
      const indexWhileFirstInFlight = scenario.captureInFlightIndex ? store.list() : undefined;
      if (scenario.stopBeforeRelease) {
        manager.stop();
        manager = undefined;
        await waitForCondition(
          () => events.filter((event) => event.type === "trigger.run.skipped").length === scenario.busyTransitions,
          "queued skips after stop",
        );
      }
      releaseProvider();
      await waitForCondition(
        () => events.filter((event) => event.type === "trigger.run.completed").length === scenario.completedRuns,
        "completed runs",
      );
      await settle();
      if (manager) {
        manager.stop();
        manager = undefined;
      }
      const reopened = new TriggerStore(paths).list();
      const ids = new Map();
      const observedIndexWhileFirstInFlight = indexWhileFirstInFlight
        ? normalizeIndex(indexWhileFirstInFlight, ids)
        : undefined;
      const normalizedEvents = events.map((event) => normalizeEvent(event, ids));
      const index = normalizeIndex(reopened, ids);
      const completedRuns = normalizedEvents.filter((event) => event.type === "trigger.run.completed").length;
      const skippedRuns = normalizedEvents.filter((event) => event.type === "trigger.run.skipped").length;
      if (scenario.observation === "summary") {
        return {
          id: scenario.id,
          messages,
          completedRuns,
          skippedRuns,
          runsWhileFirstInFlight,
          messagesWhileFirstInFlight,
          indexWhileFirstInFlight: observedIndexWhileFirstInFlight,
          eventTypes: normalizedEvents.map((event) => event.type),
          completedEventRunIds: normalizedEvents
            .filter((event) => event.type === "trigger.run.completed")
            .map((event) => event.run.id),
          skippedReasons: events
            .filter((event) => event.type === "trigger.run.skipped")
            .map((event) => event.data.reason),
          updateEventCount: normalizedEvents.filter((event) => event.type === "trigger.updated").length,
          index,
        };
      }
      return {
        id: scenario.id,
        messages,
        completedRuns,
        skippedRuns,
        runsWhileFirstInFlight,
        messagesWhileFirstInFlight,
        events: normalizedEvents,
        index,
      };
    }
    const runsAfterNonFinalSnapshots = [];
    for (const [index, snapshot] of scenario.snapshots.entries()) {
      if (scenario.stopBeforeFinalTransition && index === scenario.snapshots.length - 1) {
        manager.stop();
      }
      manager.handleAiSessions(snapshot);
      if (index < scenario.snapshots.length - 1) {
        await settle();
        runsAfterNonFinalSnapshots.push(store.list().recentRuns.length);
      }
    }
    await waitFor(events, scenario.waitForEventType || "trigger.updated");
    manager.stop();
    manager = undefined;
    const reopened = new TriggerStore(paths).list();
    const ids = new Map();
    return {
      id: scenario.id,
      messages,
      runsAfterNonFinalSnapshots,
      events: events.map((event) => normalizeEvent(event, ids)),
      index: normalizeIndex(reopened, ids),
    };
  } finally {
    manager?.stop();
    if (previousInstanceId === undefined) delete process.env.TASK_HANDOFF_INSTANCE_ID;
    else process.env.TASK_HANDOFF_INSTANCE_ID = previousInstanceId;
    if (previousWorkspace === undefined) delete process.env.TASK_HANDOFF_WORKSPACE;
    else process.env.TASK_HANDOFF_WORKSPACE = previousWorkspace;
    global.setTimeout = originalSetTimeout;
    fs.rmSync(root, { recursive: true, force: true });
  }
}

const SESSION_V2_BASE_TIME = Date.parse("2026-11-20T00:00:00.000Z");

function sessionV2Timestamp(stepIndex) {
  return new Date(SESSION_V2_BASE_TIME + stepIndex * 1_000).toISOString();
}

function sessionV2Snapshot(states) {
  const sessions = [...states.values()].map((state) => ({
    id: state.id,
    agent: state.agent,
    creationSource: "ai-session",
    providerSessionId: state.providerSessionId,
    title: state.title,
    cwd: "{{workspace}}",
    ...(state.storyId ? { storyId: state.storyId } : {}),
    status: state.status,
    phase: state.phase,
    startedAt: sessionV2Timestamp(0),
    updatedAt: state.updatedAt,
  }));
  return {
    runningCount: sessions.filter((session) => session.status === "running").length,
    waitingCount: sessions.filter((session) => session.status === "waiting").length,
    staleCount: 0,
    sessions,
    updatedAt: [...states.values()].reduce((latest, state) => (
      Date.parse(state.updatedAt) > Date.parse(latest) ? state.updatedAt : latest
    ), sessionV2Timestamp(0)),
  };
}

function createSessionV2Stabilizer(workspaceDir, aliases) {
  const replacements = [
    ...aliases.trigger.entries(),
    ...aliases.run.entries(),
    ...aliases.hash.entries(),
  ].sort(([left], [right]) => right.length - left.length);
  const stabilize = (value) => {
    if (typeof value === "string") {
      let normalized = value.replaceAll(workspaceDir, "{{workspace}}");
      for (const [raw, alias] of replacements) normalized = normalized.replaceAll(raw, alias);
      return normalized;
    }
    if (Array.isArray(value)) return value.map(stabilize);
    if (!value || typeof value !== "object") return value;
    return Object.fromEntries(Object.entries(value).map(([key, child]) => [key, stabilize(child)]));
  };
  return stabilize;
}

function normalizeSessionV2Trigger(trigger, stabilize) {
  if (!trigger) return null;
  return {
    sessionTriggerId: stabilize(trigger.sessionTriggerId),
    definitionHash: stabilize(trigger.definitionHash),
    name: trigger.name,
    description: trigger.description ?? null,
    source: stabilize(trigger.source),
    action: stabilize(trigger.action),
    policy: {
      cooldownMs: trigger.policy.cooldownMs ?? null,
      whenBusy: trigger.policy.whenBusy,
      maxConcurrentRuns: trigger.policy.maxConcurrentRuns ?? null,
    },
    target: { type: trigger.target.type, aiSessionId: trigger.target.aiSessionId },
    sourceRef: trigger.sourceRef ? stabilize(trigger.sourceRef) : null,
    lifecycle: trigger.lifecycle,
    state: trigger.state,
    maxRuns: trigger.maxRuns ?? null,
    runsAccepted: trigger.runsAccepted,
    runsSkipped: trigger.runsSkipped,
    activeRunIds: trigger.activeRunIds.map(stabilize),
    hasExpiresAt: Boolean(trigger.expiresAt),
    hasScheduleAnchorAt: Boolean(trigger.scheduleAnchorAt),
    hasNextRunAt: Boolean(trigger.nextRunAt),
  };
}

function normalizeSessionV2Run(run, stabilize) {
  return {
    runId: stabilize(run.runId),
    sessionTriggerId: stabilize(run.sessionTriggerId),
    instanceId: run.instanceId,
    eventType: run.eventType,
    status: run.status,
    eventKey: run.eventKey ?? null,
    sourceEventId: run.sourceEventId ?? null,
    sourceCursor: run.sourceCursor ?? null,
    target: { type: run.target.type, aiSessionId: run.target.aiSessionId },
    promptPreview: stabilize(run.promptPreview),
    eventSummary: run.eventSummary ?? null,
    error: run.error ?? null,
    deliveryState: run.delivery?.state ?? null,
    quotaConsumed: Boolean(run.quotaConsumed),
    hasStartedAt: Boolean(run.startedAt),
    hasCompletedAt: Boolean(run.completedAt),
    completedNotBeforeStarted: run.completedAt ? Date.parse(run.completedAt) >= Date.parse(run.startedAt) : null,
  };
}

function normalizeSessionV2Pending(pending) {
  if (!pending) return null;
  return {
    automatic: Boolean(pending.automatic),
    eventType: pending.eventType,
    eventKey: pending.eventKey ?? null,
    sourceEventId: pending.sourceEventId ?? null,
    sourceCursor: pending.sourceCursor ?? null,
    eventSummary: pending.eventSummary ?? null,
    promptOverride: pending.promptOverride ?? null,
    scriptFailure: pending.scriptFailure ?? null,
    dedupeKeys: [...pending.dedupeKeys],
    targetSessionId: pending.targetSessionId,
    hasDefinitionHash: Boolean(pending.definitionHash),
  };
}

function normalizeSessionV2Event(event, stabilize) {
  const data = event.data ?? {};
  if (event.type === "trigger.session.changed") {
    return {
      type: event.type,
      sessionId: data.sessionId,
      sessionTriggerId: stabilize(data.sessionTriggerId),
      change: data.change,
      state: data.state ?? null,
      lifecycle: data.lifecycle ?? null,
      sessionActive: data.sessionActive ?? null,
      maxRuns: data.maxRuns ?? null,
      runsAccepted: data.runsAccepted ?? null,
      hasTemplate: Boolean(data.templateId),
      sourceRef: data.sourceRef ? stabilize(data.sourceRef) : null,
    };
  }
  if (event.type === "trigger.run.changed") {
    return {
      type: event.type,
      sessionId: data.sessionId,
      sessionTriggerId: stabilize(data.sessionTriggerId),
      runId: stabilize(data.runId),
      status: data.status,
      deliveryState: data.deliveryState ?? null,
    };
  }
  return { type: event.type };
}

function sessionV2ErrorCode(error) {
  return error && typeof error === "object" && "code" in error ? String(error.code) : null;
}

async function observeSessionV2(scenario) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), `trigger-parity-${scenario.id}-`));
  const previousInstanceId = process.env.TASK_HANDOFF_INSTANCE_ID;
  const previousWorkspace = process.env.TASK_HANDOFF_WORKSPACE;
  process.env.TASK_HANDOFF_INSTANCE_ID = "instance";
  const workspaceDir = path.join(root, "workspace");
  const triggersDir = path.join(root, "triggers");
  fs.mkdirSync(workspaceDir, { recursive: true });
  const events = [];
  const providerCalls = [];
  const stepResults = [];
  let manager;
  try {
    const registry = createAiSessionRegistry({ dir: path.join(root, "ai-sessions") });
    const controller = new AiSessionController(registry);
    const providerOptions = scenario.provider ?? {};
    const steerSupported = providerOptions.steerSupported === true;
    const queueResult = providerOptions.queueResult === true;
    controller.register({
      agent: "codex",
      async startMessage(session, input) {
        providerCalls.push({
          mode: "start",
          message: input.providerMessage ?? input.message,
          hasMessageId: Boolean(input.messageId),
        });
        if (queueResult) {
          return { session, provider: "codex", action: "queue", queueId: "q_forbidden" };
        }
        const updated = registry.patch(session.id, {
          status: "running",
          phase: "thinking",
          activeTurnId: "active-turn",
        }) ?? session;
        return { session: updated, provider: "codex", action: "send", turnId: "active-turn", providerTurnId: "provider-turn" };
      },
      async steerMessage(session, input) {
        providerCalls.push({
          mode: "steer",
          message: input.providerMessage ?? input.message,
          hasMessageId: Boolean(input.messageId),
        });
        if (!steerSupported) {
          throw Object.assign(new Error("codex does not support turn steering."), {
            code: "AI_SESSION_STEER_UNSUPPORTED",
            statusCode: 400,
          });
        }
        if (queueResult) {
          return { session, provider: "codex", action: "queue", queueId: "q_forbidden" };
        }
        return {
          session: registry.get(session.id) ?? session,
          provider: "codex",
          action: "steer",
          turnId: session.activeTurnId ?? "active-turn",
          providerTurnId: "provider-turn",
        };
      },
    }, { steerSupported: () => steerSupported });

    const states = new Map();
    const providerSessionExists = scenario.providerSessionExists !== false;
    for (const seed of scenario.sessions ?? []) {
      const status = seed.status ?? "idle";
      const phase = seed.phase ?? "responding";
      states.set(seed.id, {
        id: seed.id,
        agent: seed.agent ?? "codex",
        providerSessionId: seed.providerSessionId ?? `provider-${seed.id}`,
        title: seed.title ?? "Parity session",
        storyId: seed.storyId,
        status,
        phase,
        updatedAt: sessionV2Timestamp(0),
      });
      if (!providerSessionExists) continue;
      const started = registry.start({
        agent: seed.agent ?? "codex",
        providerSessionId: seed.providerSessionId ?? `provider-${seed.id}`,
        cwd: workspaceDir,
        title: seed.title ?? "Parity session",
        status: "idle",
        phase: "unknown",
        ...(seed.storyId ? { storyId: seed.storyId } : {}),
      }, { timestamp: sessionV2Timestamp(0), suppressPromptTurn: true });
      registry.restoreAuthority({
        ...started,
        id: seed.id,
        status,
        phase,
        ...(status === "running" || status === "waiting" ? { activeTurnId: "active-turn" } : {}),
        startedAt: sessionV2Timestamp(0),
        updatedAt: sessionV2Timestamp(0),
      });
    }

    let store = new SessionTriggerStore({ triggersDir }, { instanceId: "instance" });
    const created = store.createSessionTrigger(scenario.trigger);
    const triggerId = created.trigger.sessionTriggerId;
    const targetSessionId = created.trigger.target.aiSessionId;
    const aliases = {
      trigger: new Map([[triggerId, "trigger_1"]]),
      run: new Map(),
      hash: new Map([[created.trigger.definitionHash, "hash_1"]]),
    };
    let executor = new SessionTriggerExecutor(store, controller, { workspaceRoot: workspaceDir });
    manager = new SessionTriggerManager(
      store,
      executor,
      { triggersDir },
      (type, data) => events.push({ type, data: clone(data) }),
      "instance",
    );
    manager.start();

    let firstPendingSince;
    let pendingSinceStable = true;
    const observePending = () => {
      const pending = store.getPending(triggerId);
      if (pending) {
        if (firstPendingSince === undefined) firstPendingSince = pending.since;
        else if (firstPendingSince !== pending.since) pendingSinceStable = false;
      }
      return pending;
    };
    const queuedUserMessages = () => {
      if (!providerSessionExists) return 0;
      const session = registry.get(targetSessionId);
      return session?.queue?.items?.filter((item) => item.status === "queued").length ?? 0;
    };
    const stateSummary = () => {
      const current = store.getSessionTrigger(triggerId);
      const pending = observePending();
      return {
        pendingPresent: Boolean(pending),
        pendingDedupeCount: pending?.dedupeKeys.length ?? 0,
        runsAccepted: current?.runsAccepted ?? null,
        runCount: store.list().runs.length,
        providerCallCount: providerCalls.length,
        queuedUserMessages: queuedUserMessages(),
      };
    };
    const waitForStep = async (step) => {
      const deadline = Date.now() + 5_000;
      const pendingCheck = step.waitForPendingPresent;
      const checks = [
        step.waitForProviderCalls !== undefined ? () => providerCalls.length >= step.waitForProviderCalls : null,
        pendingCheck !== undefined ? () => store.hasPending(triggerId) === pendingCheck : null,
        step.waitForRuns !== undefined ? () => store.list().runs.length >= step.waitForRuns : null,
        step.waitForCompletedRuns !== undefined ? () => store.list().runs.filter((run) => run.status === "completed").length >= step.waitForCompletedRuns : null,
        step.waitForSkippedRuns !== undefined ? () => store.list().runs.filter((run) => run.status === "skipped").length >= step.waitForSkippedRuns : null,
        step.waitForFailedRuns !== undefined ? () => store.list().runs.filter((run) => run.status === "failed").length >= step.waitForFailedRuns : null,
        step.waitForEventType !== undefined ? () => events.some((event) => event.type === step.waitForEventType) : null,
        step.waitForPendingDedupeCount !== undefined
          ? () => (store.getPending(triggerId)?.dedupeKeys.length ?? 0) >= step.waitForPendingDedupeCount
          : null,
      ].filter(Boolean);
      while (checks.length && !checks.every((check) => check())) {
        if (Date.now() >= deadline) throw new Error(`${scenario.id}: step ${step.name ?? step.action} timed out`);
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      await new Promise((resolve) => setTimeout(resolve, step.settleMs ?? 70));
    };

    for (const [stepIndex, step] of (scenario.steps ?? []).entries()) {
      const timestamp = sessionV2Timestamp(stepIndex + 1);
      let result = { action: step.action, name: step.name ?? null };
      if (step.action === "restart") {
        manager.stop();
        const before = providerCalls.length;
        store = new SessionTriggerStore({ triggersDir }, { instanceId: "instance" });
        executor = new SessionTriggerExecutor(store, controller, { workspaceRoot: workspaceDir });
        manager = new SessionTriggerManager(
          store,
          executor,
          { triggersDir },
          (type, data) => events.push({ type, data: clone(data) }),
          "instance",
        );
        manager.start();
        result = {
          ...result,
          ok: true,
          pendingPresent: store.hasPending(triggerId),
          callsDuringStart: providerCalls.length - before,
        };
      } else if (step.action === "setDrain") {
        if (step.draining) executor.beginDrain();
        else executor.endDrain();
        result.ok = true;
      } else if (step.action === "session") {
        const state = states.get(step.sessionId ?? targetSessionId);
        if (!state) throw new Error(`${scenario.id}: unknown session ${step.sessionId ?? targetSessionId}`);
        if (step.status !== undefined) state.status = step.status;
        if (step.phase !== undefined) state.phase = step.phase;
        state.updatedAt = timestamp;
        if (providerSessionExists && registry.get(state.id)) {
          registry.patch(state.id, {
            ...(step.status !== undefined ? { status: step.status } : {}),
            ...(step.phase !== undefined ? { phase: step.phase } : {}),
            ...(step.status === "running" || step.status === "waiting" ? { activeTurnId: "active-turn" } : {}),
          });
        }
        if (step.publish !== false) {
          manager.handleAiSessions(sessionV2Snapshot(states));
          await waitForStep(step);
        }
        result.ok = true;
      } else if (step.action === "publish") {
        manager.handleAiSessions(sessionV2Snapshot(states));
        await waitForStep(step);
        result.ok = true;
      } else if (step.action === "enqueueUser") {
        try {
          const outcome = await controller.sendMessage(step.sessionId ?? targetSessionId, {
            message: step.message,
            mode: "queue",
          });
          result = { ...result, ok: true, kind: outcome.action };
        } catch (error) {
          result = { ...result, ok: false, code: sessionV2ErrorCode(error) };
        }
      } else if (step.action === "setQueuePaused") {
        await controller.setQueuePaused(step.sessionId ?? targetSessionId, Boolean(step.paused));
        result.ok = true;
      } else if (step.action === "drainUserQueue") {
        await controller.drainQueuedMessages(step.sessionId ?? targetSessionId);
        result.ok = true;
      } else if (step.action === "automatic") {
        const trigger = store.getSessionTrigger(triggerId);
        try {
          const outcome = await executor.executeAutomatic({
            trigger,
            eventType: step.eventType ?? "schedule",
            eventKey: step.eventKey ?? step.sourceEventId,
            eventSummary: step.eventSummary,
            sourceEventId: step.sourceEventId,
            sourceCursor: step.sourceCursor ?? step.sourceEventId,
            promptOverride: step.promptOverride,
          });
          result = {
            ...result,
            ok: true,
            kind: outcome.kind,
            ...(outcome.kind === "run" ? { runStatus: outcome.run.status, runError: outcome.run.error ?? null } : {}),
            ...(outcome.kind === "skipped" ? { runStatus: outcome.run.status, runError: outcome.run.error ?? null } : {}),
            ...(outcome.kind === "pending" ? { merged: outcome.merged } : {}),
          };
        } catch (error) {
          result = {
            ...result,
            ok: false,
            code: sessionV2ErrorCode(error),
            runStatus: error?.run?.status ?? null,
            runError: error?.run?.error ?? null,
          };
        }
      } else if (step.action === "manual") {
        const trigger = store.getSessionTrigger(triggerId);
        try {
          const outcome = await manager.executeManual({
            trigger,
            eventType: "manual",
            eventKey: step.eventKey ?? step.sourceEventId,
            eventSummary: step.eventSummary,
            sourceEventId: step.sourceEventId,
            sourceCursor: step.sourceCursor ?? step.sourceEventId,
            promptOverride: step.promptOverride,
          }, {
            deferWhileBusy: Boolean(step.deferWhileBusy),
            legacyV1: Boolean(step.legacyV1),
          });
          if (outcome.deferred) {
            const pending = store.getPending(triggerId);
            result = {
              ...result,
              ok: true,
              kind: "deferred",
              deferredSinceMatchesPending: Boolean(pending && pending.since === outcome.deferred.since),
            };
          } else {
            result = {
              ...result,
              ok: true,
              kind: outcome.run.status === "skipped" ? "skipped" : "run",
              runStatus: outcome.run.status,
              runError: outcome.run.error ?? null,
            };
          }
        } catch (error) {
          result = {
            ...result,
            ok: false,
            code: sessionV2ErrorCode(error),
          };
        }
      } else if (step.action === "settle") {
        await new Promise((resolve) => setTimeout(resolve, step.ms ?? 100));
        result.ok = true;
      } else {
        throw new Error(`${scenario.id}: unknown step action ${step.action}`);
      }
      observePending();
      result.stateAfter = stateSummary();
      stepResults.push(result);
    }

    manager.stop();
    manager = undefined;
    const finalIndex = store.list();
    for (const event of events) {
      if (event.type === "trigger.run.changed" && event.data?.runId && !aliases.run.has(event.data.runId)) {
        aliases.run.set(event.data.runId, `run_${aliases.run.size + 1}`);
      }
    }
    for (const run of finalIndex.runs) {
      if (run.runId && !aliases.run.has(run.runId)) {
        aliases.run.set(run.runId, `run_${aliases.run.size + 1}`);
      }
    }
    const stabilize = createSessionV2Stabilizer(workspaceDir, aliases);
    const finalTrigger = finalIndex.sessionTriggers.find((trigger) => trigger.sessionTriggerId === triggerId) ?? null;
    const finalPending = observePending();
    const target = providerSessionExists ? registry.get(targetSessionId) : undefined;
    return {
      id: scenario.id,
      steps: stepResults,
      providerCalls: providerCalls.map((call) => ({
        mode: call.mode,
        message: stabilize(call.message),
        hasMessageId: call.hasMessageId,
      })),
      events: events.map((event) => normalizeSessionV2Event(event, stabilize)),
      trigger: normalizeSessionV2Trigger(finalTrigger, stabilize),
      runs: finalIndex.runs.map((run) => normalizeSessionV2Run(run, stabilize)),
      pending: normalizeSessionV2Pending(finalPending),
      pendingSinceStable,
      aiQueue: {
        itemCount: target?.queue?.items?.length ?? 0,
        queuedCount: target?.queue?.items?.filter((item) => item.status === "queued").length ?? 0,
        paused: Boolean(target?.queue?.paused),
      },
    };
  } finally {
    manager?.stop();
    if (previousInstanceId === undefined) delete process.env.TASK_HANDOFF_INSTANCE_ID;
    else process.env.TASK_HANDOFF_INSTANCE_ID = previousInstanceId;
    if (previousWorkspace === undefined) delete process.env.TASK_HANDOFF_WORKSPACE;
    else process.env.TASK_HANDOFF_WORKSPACE = previousWorkspace;
    fs.rmSync(root, { recursive: true, force: true });
  }
}

async function observe(scenario) {
  return scenario.engine === "session-v2" ? observeSessionV2(scenario) : observeLegacyScenario(scenario);
}

module.exports = { fixturePath, observe };

if (require.main === module) {
  (async () => {
    const fixture = JSON.parse(fs.readFileSync(fixturePath, "utf8"));
    for (const scenario of fixture.scenarios) {
      scenario.expected = await observe(scenario);
      process.stderr.write(`${scenario.id} observed\n`);
    }
    fs.writeFileSync(fixturePath, `${JSON.stringify(fixture, null, 2)}\n`);
  })().catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}

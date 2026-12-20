const assert = require("node:assert/strict");
const fs = require("node:fs");
const crypto = require("node:crypto");
const { once } = require("node:events");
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

const { eventTopic } = require("../packages/protocol/src/events.ts");
const {
  ControlPlaneAiSessionTriggerBoundEventSchema,
  ControlPlaneAiSessionTriggerUnboundEventSchema,
  ControlPlaneTriggerRunResultSchema,
  SessionTriggerSchema,
  SessionTriggerSnapshotSchema,
  SessionTriggerUnbindResultSchema,
  TriggerIndexSchema,
  TriggerSessionChangedEventSchema,
  TriggerSourceSchema,
  TriggerSourceV2Schema,
  TriggerTargetSchema,
  TriggerTemplateSchema,
  TriggerV2IndexSchema,
  triggerConfigHash,
} = require("../packages/protocol/src/triggers.ts");
const { SessionTriggerExecutor, TriggerExecutor } = require("../packages/controlled-instance/src/triggers/executor.ts");
const { AiSessionController } = require("../packages/ai-session-runtime/src/ai-session-control.ts");
const { createAiSessionRegistry } = require("../packages/ai-session-runtime/src/ai-session-registry.ts");
const { scriptOutcomeSummary } = require("../packages/controlled-instance/src/triggers/script-runner.ts");
const { SessionTriggerManager, fileTriggerMatcher, nextScheduleTime } = require("../packages/controlled-instance/src/triggers/manager.ts");
const { SchedulerExecutionRuntime, nextSchedulerTime, schedulerExecutionKey } = require("../packages/core/src/core/scheduler-runtime.ts");
const { TriggerStore, sanitizeStoredTriggerIndex } = require("../packages/controlled-instance/src/triggers/store.ts");
const { ControlPlaneTriggerService } = require("../packages/control-plane/src/control-plane/triggers/service.ts");
const { controlledInstanceTriggerCapabilities } = require("../packages/protocol/src/control-plane.ts");

function sampleSessionTrigger({ sessionId, templateId, configHash, state = "active", whenBusy = "skip" }) {
  return SessionTriggerSchema.parse({
    sessionTriggerId: `stg_${sessionId.replace(/[^a-z0-9]/gi, "_")}`,
    templateRef: { templateId, appliedHash: configHash, templateName: "Template" },
    definitionHash: configHash,
    name: "Applied trigger",
    source: { type: "schedule", scheduleKind: "interval", intervalMs: 60_000 },
    action: { promptTemplate: "Continue" },
    policy: { maxConcurrentRuns: 1, whenBusy },
    target: { type: "ai-session", aiSessionId: sessionId },
    lifecycle: "template",
    state,
    runsAccepted: 0,
    runsSkipped: 0,
    activeRunIds: [],
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  });
}

test("file trigger globs support root files, recursive directories, and ignores", () => {
  const matches = fileTriggerMatcher(["**/*.ts"], ["generated/**"]);
  assert.equal(matches("index.ts"), true);
  assert.equal(matches("src/index.ts"), true);
  assert.equal(matches("src/deep/index.ts"), true);
  assert.equal(matches("src/index.js"), false);
  assert.equal(matches("generated/index.ts"), false);
  assert.equal(matches("node_modules/pkg/index.ts"), false);
});

test("script summaries truncate by Unicode code point without splitting emoji", () => {
  const summary = scriptOutcomeSummary({
    exitCode: 0,
    signal: null,
    output: "😀".repeat(901),
    truncated: false,
  });
  const tail = summary.split("\n")[1];
  assert.equal(Array.from(tail).length, 900);
  assert.equal(tail.includes("\uFFFD"), false);
  assert.equal(tail.endsWith("😀"), true);
});

test("scheduled trigger calculation observes timezone daylight-saving transitions", () => {
  const next = nextScheduleTime({
    type: "schedule",
    scheduleKind: "daily",
    timeOfDay: "02:30",
    timezone: "America/New_York",
  }, new Date("2026-03-08T06:00:00.000Z"));
  assert.equal(next.toISOString(), "2026-03-08T07:30:00.000Z");

  const weekly = nextScheduleTime({
    type: "schedule",
    scheduleKind: "weekly",
    weekdays: [1],
    timeOfDay: "09:15",
    timezone: "Asia/Shanghai",
  }, new Date("2026-07-19T00:00:00.000Z"));
  assert.equal(weekly.toISOString(), "2026-07-20T01:15:00.000Z");
});

test("shared scheduler preserves interval anchors and skips repeated DST wall time", () => {
  const anchor = new Date("2026-01-01T00:00:00.000Z");
  assert.equal(
    nextSchedulerTime({ type: "interval", intervalMs: 60_000 }, new Date("2026-01-01T00:03:12.000Z"), anchor).toISOString(),
    "2026-01-01T00:04:00.000Z",
  );
  const firstFallBack = nextSchedulerTime(
    { type: "daily", timeOfDay: "01:30", timezone: "America/New_York" },
    new Date("2026-11-01T04:00:00.000Z"),
  );
  assert.equal(firstFallBack.toISOString(), "2026-11-01T05:30:00.000Z");
  assert.equal(
    nextSchedulerTime(
      { type: "daily", timeOfDay: "01:30", timezone: "America/New_York" },
      firstFallBack,
    ).toISOString(),
    "2026-11-02T06:30:00.000Z",
  );
  assert.equal(
    nextSchedulerTime(
      { type: "monthly", dayOfMonth: 15, timeOfDay: "09:00", timezone: "Asia/Shanghai" },
      new Date("2026-07-16T00:00:00.000Z"),
    ).toISOString(),
    "2026-08-15T01:00:00.000Z",
  );
  assert.equal(
    nextSchedulerTime(
      { type: "monthly", dayOfMonth: -1, timeOfDay: "09:00", timezone: "UTC" },
      new Date("2026-07-16T00:00:00.000Z"),
    ).toISOString(),
    "2026-07-31T09:00:00.000Z",
  );
  assert.equal(
    nextSchedulerTime(
      { type: "monthly", dayOfMonth: -2, timeOfDay: "09:00", timezone: "UTC" },
      new Date("2026-07-16T00:00:00.000Z"),
    ).toISOString(),
    "2026-07-30T09:00:00.000Z",
  );
  assert.equal(
    nextSchedulerTime(
      { type: "monthly", dayOfMonth: -3, timeOfDay: "09:00", timezone: "UTC" },
      new Date("2026-07-16T00:00:00.000Z"),
    ).toISOString(),
    "2026-07-29T09:00:00.000Z",
  );
  assert.equal(
    nextSchedulerTime(
      { type: "monthly", dayOfMonth: -1, timeOfDay: "09:00", timezone: "UTC" },
      new Date("2026-07-31T10:00:00.000Z"),
    ).toISOString(),
    "2026-08-31T09:00:00.000Z",
  );
});

test("shared scheduler enforces concurrency and drains queued events in FIFO order", async () => {
  const started = [];
  const resolvers = [];
  const runtime = new SchedulerExecutionRuntime({
    execute: (event) => new Promise((resolve) => {
      started.push(event);
      resolvers.push(resolve);
    }),
    skipped: () => assert.fail("event should not be skipped"),
  });
  const policy = { maxConcurrentRuns: 2, whenBusy: "queue" };
  for (const event of [1, 2, 3, 4]) runtime.submit("job", event, policy);
  assert.deepEqual(started, [1, 2]);
  resolvers.shift()();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(started, [1, 2, 3]);
  resolvers.shift()();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(started, [1, 2, 3, 4]);
  resolvers.forEach((resolve) => resolve());
});

test("shared scheduler reports cooldown, queue-full, stop, and isolates failures", async () => {
  let now = 1_000;
  const started = [];
  const skipped = [];
  const resolvers = [];
  const runtime = new SchedulerExecutionRuntime({
    execute: (event) => {
      started.push(event);
      if (event === "failure") return Promise.reject(new Error("expected"));
      return new Promise((resolve) => resolvers.push(resolve));
    },
    skipped: (event, reason) => skipped.push([event, reason]),
  }, 2, () => now);
  runtime.submit("cooldown", "first", { cooldownMs: 100, maxConcurrentRuns: 1, whenBusy: "skip" });
  runtime.submit("cooldown", "second", { cooldownMs: 100, maxConcurrentRuns: 1, whenBusy: "skip" });
  assert.deepEqual(skipped, [["second", "cooldown"]]);

  runtime.submit("queue", "active", { maxConcurrentRuns: 1, whenBusy: "queue" });
  runtime.submit("queue", "queued-1", { maxConcurrentRuns: 1, whenBusy: "queue" });
  runtime.submit("queue", "queued-2", { maxConcurrentRuns: 1, whenBusy: "queue" });
  runtime.submit("queue", "overflow", { maxConcurrentRuns: 1, whenBusy: "queue" });
  assert.deepEqual(skipped.at(-1), ["overflow", "queue-full"]);
  runtime.stop();
  assert.deepEqual(skipped.slice(-3), [
    ["overflow", "queue-full"],
    ["queued-1", "scheduler-stopped"],
    ["queued-2", "scheduler-stopped"],
  ]);

  resolvers.forEach((resolve) => resolve());
  await new Promise((resolve) => setImmediate(resolve));
  runtime.start();
  runtime.submit("failure", "failure", { maxConcurrentRuns: 1, whenBusy: "skip" });
  runtime.submit("other", "other", { maxConcurrentRuns: 1, whenBusy: "skip" });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(started.includes("other"), true);
  assert.equal(schedulerExecutionKey("job", "schedule", "2026-01-01T00:00:00.000Z"), schedulerExecutionKey("job", "schedule", "2026-01-01T00:00:00.000Z"));
  resolvers.forEach((resolve) => resolve());
});

test("trigger config hash ignores display fields and object order", () => {
  const first = triggerConfigHash({
    source: { type: "schedule", intervalMs: 1000 },
    action: { promptTemplate: "Hello" },
    policy: { maxConcurrentRuns: 1, whenBusy: "skip" },
  });
  const second = triggerConfigHash({
    policy: { whenBusy: "skip", maxConcurrentRuns: 1 },
    action: { promptTemplate: "Hello" },
    source: { intervalMs: 1000, type: "schedule" },
  });
  assert.equal(first, second);
});

test("trigger config hash changes when behavior changes", () => {
  const first = triggerConfigHash({
    source: { type: "schedule", intervalMs: 1000 },
    action: { promptTemplate: "Hello" },
    policy: { maxConcurrentRuns: 1, whenBusy: "skip" },
  });
  const second = triggerConfigHash({
    source: { type: "schedule", intervalMs: 2000 },
    action: { promptTemplate: "Hello" },
    policy: { maxConcurrentRuns: 1, whenBusy: "skip" },
  });
  assert.notEqual(first, second);
});

test("trigger config hash stays byte-compatible with SHA-256 identities", () => {
  const canonical = JSON.stringify({
    action: { promptTemplate: "Hello" },
    policy: { maxConcurrentRuns: 1, whenBusy: "skip" },
    source: { intervalMs: 1000, type: "schedule" },
  });
  const expected = `trg_${crypto.createHash("sha256").update(canonical).digest("hex").slice(0, 24)}`;
  assert.equal(triggerConfigHash({
    source: { type: "schedule", intervalMs: 1000 },
    action: { promptTemplate: "Hello" },
    policy: { maxConcurrentRuns: 1, whenBusy: "skip" },
  }), expected);
});

test("maxConcurrentRuns remains hash-stable during the finite compatibility window", () => {
  const base = {
    source: { type: "schedule", intervalMs: 1000 },
    action: { promptTemplate: "Hello" },
    policy: { whenBusy: "skip" },
  };
  assert.equal(
    triggerConfigHash(base),
    triggerConfigHash({ ...base, policy: { whenBusy: "skip", maxConcurrentRuns: 1 } }),
    "omitted and explicit default values keep the legacy definition hash",
  );
  assert.notEqual(
    triggerConfigHash(base),
    triggerConfigHash({ ...base, policy: { whenBusy: "skip", maxConcurrentRuns: 2 } }),
    "the compatibility field still participates in the hash until the V+2 migration",
  );
});

test("editing a control-plane trigger keeps stable template identity", async () => {
  const records = new Map();
  const collection = {
    list: () => [...records.values()],
    get: (id) => records.get(id),
    put: (record) => { records.set(record.id, record); return record; },
    delete: (id) => records.delete(id),
  };
  const requests = [];
  const service = new ControlPlaneTriggerService({
    triggers: collection,
    listInstances: async () => [{
      id: "inst_1",
      name: "Worker",
      triggers: { configs: [] },
    }],
    requireInstance: async () => { throw new Error("unused"); },
    instanceRequest: async (_instance, route, init) => { requests.push({ route, init }); return { ok: true }; },
  });
  const created = await service.createTrigger({
    name: "Hourly",
    source: { type: "schedule", scheduleKind: "interval", intervalMs: 3_600_000 },
    action: { promptTemplate: "Continue" },
    policy: { maxConcurrentRuns: 7, whenBusy: "skip" },
  });
  assert.equal(created.policy.maxConcurrentRuns, 7);
  const result = await service.updateTrigger(created.configHash, {
    name: "Every two hours",
    source: { type: "schedule", scheduleKind: "interval", intervalMs: 7_200_000 },
    action: { promptTemplate: "Continue" },
  });

  assert.notEqual(result.trigger.configHash, created.configHash);
  assert.equal(result.trigger.templateId, created.templateId);
  assert.equal(result.previousDefinitionHash, created.configHash);
  assert.equal(records.has(created.templateId), true);
  assert.equal(records.has(created.configHash), false);
  assert.equal(records.get(created.templateId).configHash, result.trigger.configHash);
  assert.equal(records.get(created.templateId).name, "Every two hours");
  assert.equal(result.trigger.policy.maxConcurrentRuns, 7, "omitting the compatibility field preserves the stored value");
  assert.deepEqual(requests, []);
});

test("creating a control-plane template returns the public definition projection", async () => {
  const records = new Map();
  const collection = {
    list: () => [...records.values()],
    get: (id) => records.get(id),
    put: (record) => { records.set(record.id, record); return record; },
    delete: (id) => records.delete(id),
  };
  const service = new ControlPlaneTriggerService({
    triggers: collection,
    listInstances: async () => [],
    requireInstance: async () => { throw new Error("unused"); },
    instanceRequest: async () => { throw new Error("unused"); },
  });
  const template = await service.createTriggerTemplate({
    name: "Public template",
    source: { type: "schedule", scheduleKind: "interval", intervalMs: 60_000 },
    action: { promptTemplate: "Continue" },
  });
  assert.equal(template.templateId, records.get(template.templateId).templateId);
  assert.equal(template.definitionHash, records.get(template.templateId).configHash);
  assert.equal("configHash" in template, false);
});

test("editing a control-plane trigger returns session trigger candidates without moving applied copies", async () => {
  const records = new Map();
  const collection = {
    list: () => [...records.values()],
    get: (id) => records.get(id),
    put: (record) => { records.set(record.id, record); return record; },
    delete: (id) => records.delete(id),
  };
  let created;
  const service = new ControlPlaneTriggerService({
    triggers: collection,
    listInstances: async () => [{ id: "inst_1", name: "Worker", registrationToken: "instance-token", triggers: { configs: [] } }],
    requireInstance: async () => { throw new Error("unused"); },
    instanceRequest: async (_instance, route) => {
      assert.match(route, /\/trigger-templates\/tpl_.+\/session-triggers/);
      return {
        revision: 1,
        templateId: created.templateId,
        candidates: [{
          sessionId: "ais_1",
          sessionTriggerId: "stg_1",
          templateId: created.templateId,
          appliedHash: created.configHash,
          definitionHash: created.configHash,
          forked: true,
          lifecycle: "template",
          state: "active",
          runsAccepted: 0,
        }],
      };
    },
  });
  created = await service.createTrigger({
    name: "Hourly",
    source: { type: "schedule", scheduleKind: "interval", intervalMs: 3_600_000 },
    action: { promptTemplate: "Continue" },
  });

  const result = await service.updateTriggerWithCandidates(created.templateId, {
    name: "Every two hours",
    source: { type: "schedule", scheduleKind: "interval", intervalMs: 7_200_000 },
    action: { promptTemplate: "Continue" },
  });

  assert.notEqual(result.template.definitionHash, created.configHash);
  assert.equal(result.template.templateId, created.templateId);
  assert.equal(result.previousDefinitionHash, created.configHash);
  assert.deepEqual(result.candidates.map((entry) => ({
    instanceId: entry.instanceId,
    sessionId: entry.candidate.sessionId,
    sessionTriggerId: entry.candidate.sessionTriggerId,
    forked: entry.candidate.forked,
  })), [{ instanceId: "inst_1", sessionId: "ais_1", sessionTriggerId: "stg_1", forked: true }]);
  assert.deepEqual(result.candidatePartialFailures, []);
  assert.equal(records.get(created.templateId).configHash, result.template.definitionHash);
});

test("candidate discovery failures do not roll back a saved trigger template", async () => {
  const records = new Map();
  const collection = {
    list: () => [...records.values()],
    get: (id) => records.get(id),
    put: (record) => { records.set(record.id, record); return record; },
    delete: (id) => records.delete(id),
  };
  const service = new ControlPlaneTriggerService({
    triggers: collection,
    listInstances: async () => [{ id: "inst_offline", name: "Offline", registrationToken: "instance-token", triggers: { configs: [] } }],
    requireInstance: async () => { throw new Error("unused"); },
    instanceRequest: async () => { throw Object.assign(new Error("instance offline"), { code: "ECONNREFUSED" }); },
  });
  const created = await service.createTrigger({
    name: "Hourly",
    source: { type: "schedule", scheduleKind: "interval", intervalMs: 3_600_000 },
    action: { promptTemplate: "Continue" },
  });

  const result = await service.updateTriggerWithCandidates(created.templateId, {
    name: "Every two hours",
    source: { type: "schedule", scheduleKind: "interval", intervalMs: 7_200_000 },
    action: { promptTemplate: "Continue" },
  });

  assert.equal(records.get(created.templateId).name, "Every two hours");
  assert.notEqual(result.template.definitionHash, created.configHash);
  assert.equal(result.candidatePartialFailures.length, 1);
  assert.equal(result.candidatePartialFailures[0].scope, "instance");
  assert.equal(result.candidatePartialFailures[0].instanceId, "inst_offline");
  assert.equal(result.candidatePartialFailures[0].code, "ECONNREFUSED");
});

test("listing control-plane triggers excludes persistence identity from public config", async () => {
  const records = new Map();
  const collection = {
    list: () => [...records.values()],
    get: (id) => records.get(id),
    put: (record) => { records.set(record.id, record); return record; },
    delete: (id) => records.delete(id),
  };
  const service = new ControlPlaneTriggerService({
    triggers: collection,
    listInstances: async () => [],
    requireInstance: async () => { throw new Error("unused"); },
    instanceRequest: async () => { throw new Error("unused"); },
  });
  const created = await service.createTrigger({
    name: "Hourly",
    source: { type: "schedule", scheduleKind: "interval", intervalMs: 3_600_000 },
    action: { promptTemplate: "Continue" },
  });

  const result = await service.listTriggers();

  assert.equal(result.triggers.length, 1);
  assert.equal(result.triggers[0].configHash, created.configHash);
  assert.equal(result.triggers[0].config.configHash, created.configHash);
  assert.equal("id" in result.triggers[0].config, false);
});

test("editing a deployed trigger does not migrate or touch session deployments", async () => {
  const records = new Map();
  const collection = {
    list: () => [...records.values()],
    get: (id) => records.get(id),
    put: (record) => { records.set(record.id, record); return record; },
    delete: (id) => records.delete(id),
  };
  const requests = [];
  const service = new ControlPlaneTriggerService({
    triggers: collection,
    listInstances: async () => [{
      id: "inst_1",
      name: "Worker",
      triggers: { configs: [{
        configHash: created.configHash,
        deployments: [{
          configHash: created.configHash,
          deploymentId: "old_deployment",
          origin: "control-plane",
          enabled: false,
          target: { type: "ai-session", aiSessionId: "session_1" },
        }],
      }] },
    }],
    requireInstance: async () => { throw new Error("unused"); },
    instanceRequest: async (_instance, route, init) => { requests.push({ route, init }); return { ok: true }; },
  });
  const created = await service.createTrigger({
    name: "Hourly",
    source: { type: "schedule", scheduleKind: "interval", intervalMs: 3_600_000 },
    action: { promptTemplate: "Continue" },
  });
  const result = await service.updateTrigger(created.configHash, {
    name: "Hourly",
    source: { type: "schedule", scheduleKind: "interval", intervalMs: 7_200_000 },
    action: { promptTemplate: "Continue" },
  });

  assert.equal(requests.length, 0);
  assert.equal(result.trigger.templateId, created.templateId);
  assert.equal(result.template.templateId, created.templateId);
  assert.notEqual(result.trigger.configHash, created.configHash);
});

test("applying a trigger fans out across instances without serial blocking", async () => {
  const records = new Map();
  const collection = {
    list: () => [...records.values()],
    get: (id) => records.get(id),
    put: (record) => { records.set(record.id, record); return record; },
    delete: (id) => records.delete(id),
  };
  const pending = [];
  const started = [];
  let trigger;
  const service = new ControlPlaneTriggerService({
    triggers: collection,
    listInstances: async () => [],
    requireInstance: async (id) => ({ id, name: id, registrationToken: "instance-token" }),
    instanceRequest: async (instance, route) => {
      if (route.startsWith("/trigger-templates/")) return { template: { templateId: trigger.templateId } };
      started.push(instance.id);
      return new Promise((resolve) => pending.push(() => resolve({
        trigger: sampleSessionTrigger({
          sessionId: "session_1",
          templateId: trigger.templateId,
          configHash: trigger.configHash,
        }),
        created: true,
      })));
    },
  });
  trigger = await service.createTrigger({
    name: "Concurrent",
    source: { type: "schedule", scheduleKind: "interval", intervalMs: 60_000 },
    action: { promptTemplate: "Continue" },
  });

  const applying = service.applyTrigger(trigger.configHash, {
    instanceIds: ["inst_1", "inst_2", "inst_3"],
    target: { type: "ai-session", aiSessionId: "session_1" },
  });
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(started, ["inst_1", "inst_2", "inst_3"]);
  pending.forEach((resolve) => resolve());
  const result = await applying;
  assert.deepEqual(result.results.map((entry) => entry.instanceId), ["inst_1", "inst_2", "inst_3"]);
  assert.equal(result.templateId, trigger.templateId);
});

test("applying a session trigger template installs it with its busy policy before applying it", async () => {
  const records = new Map();
  const collection = {
    list: () => [...records.values()],
    get: (id) => records.get(id),
    put: (record) => { records.set(record.id, record); return record; },
    delete: (id) => records.delete(id),
  };
  const requests = [];
  let template;
  const instance = { id: "inst_1", name: "Worker", registrationToken: "instance-token" };
  const service = new ControlPlaneTriggerService({
    triggers: collection,
    listInstances: async () => [],
    requireInstance: async (id) => {
      assert.equal(id, instance.id);
      return instance;
    },
    instanceRequest: async (_instance, route, init = {}) => {
      requests.push({ route, method: init.method, body: init.body ? JSON.parse(init.body) : undefined });
      if (route === `/trigger-templates/${template.templateId}`) return { template };
      assert.equal(route, "/ai-sessions/ais_1/triggers/apply");
      return {
        trigger: sampleSessionTrigger({
          sessionId: "ais_1",
          templateId: template.templateId,
          configHash: template.configHash,
          whenBusy: template.policy.whenBusy,
        }),
        created: true,
      };
    },
  });
  template = await service.createTrigger({
    name: "Apply installed template",
    source: { type: "schedule", scheduleKind: "interval", intervalMs: 60_000 },
    action: { promptTemplate: "Continue" },
    policy: { whenBusy: "steer" },
  });

  const result = await service.applySessionTriggerTemplate("inst_1", "ais_1", {
    templateId: template.templateId,
    target: { type: "ai-session", aiSessionId: "ais_1" },
    clientRequestId: "apply-installed-template",
  });

  assert.deepEqual(requests.map(({ route, method }) => ({ route, method })), [
    { route: `/trigger-templates/${template.templateId}`, method: "PUT" },
    { route: "/ai-sessions/ais_1/triggers/apply", method: "POST" },
  ]);
  assert.equal(requests[0].body.name, template.name);
  assert.deepEqual(requests[0].body.policy, { maxConcurrentRuns: 1, whenBusy: "steer" });
  assert.equal(requests[1].body.templateId, template.templateId);
  assert.equal(result.created, true);
  assert.equal(result.trigger.templateRef.templateId, template.templateId);
  assert.equal(result.trigger.policy.whenBusy, "steer");
});

test("legacy session bind installs the template and applies it by templateId", async () => {
  const records = new Map();
  const collection = {
    list: () => [...records.values()],
    get: (id) => records.get(id),
    put: (record) => { records.set(record.id, record); return record; },
    delete: (id) => records.delete(id),
  };
  const requests = [];
  let template;
  const instance = { id: "inst_1", name: "Worker", registrationToken: "instance-token" };
  const service = new ControlPlaneTriggerService({
    triggers: collection,
    listInstances: async () => [],
    requireInstance: async () => instance,
    instanceRequest: async (_instance, route, init = {}) => {
      requests.push({ route, method: init.method, body: init.body ? JSON.parse(init.body) : undefined });
      if (route === `/trigger-templates/${template.templateId}`) return { template };
      assert.equal(route, "/ai-sessions/ais_1/triggers/apply");
      return {
        trigger: sampleSessionTrigger({
          sessionId: "ais_1",
          templateId: template.templateId,
          configHash: template.configHash,
        }),
        created: true,
      };
    },
  });
  template = await service.createTrigger({
    name: "Legacy bind",
    source: { type: "schedule", scheduleKind: "interval", intervalMs: 60_000 },
    action: { promptTemplate: "Continue" },
  });

  const result = await service.bindAiSessionTrigger("inst_1", "ais_1", { configHash: template.configHash });

  assert.deepEqual(requests.map(({ route, method }) => ({ route, method })), [
    { route: `/trigger-templates/${template.templateId}`, method: "PUT" },
    { route: "/ai-sessions/ais_1/triggers/apply", method: "POST" },
  ]);
  assert.equal(requests[1].body.templateId, template.templateId);
  assert.equal(result.config.configHash, template.configHash);
  assert.equal(result.deployment.deploymentId, "stg_ais_1");
});

test("trigger fan-out stops scheduling after failure and waits for active mutations", async () => {
  const records = new Map();
  const collection = {
    list: () => [...records.values()],
    get: (id) => records.get(id),
    put: (record) => { records.set(record.id, record); return record; },
    delete: (id) => records.delete(id),
  };
  const started = [];
  const activeResolvers = [];
  const failure = Object.assign(new Error("deployment failed"), { code: "DEPLOYMENT_FAILED" });
  const service = new ControlPlaneTriggerService({
    triggers: collection,
    listInstances: async () => [],
    requireInstance: async (id) => ({ id, name: id, registrationToken: "instance-token" }),
    instanceRequest: async (instance, route) => {
      if (route.startsWith("/trigger-templates/")) {
        started.push(instance.id);
        if (instance.id === "inst_1") throw failure;
        return { template: {} };
      }
      return new Promise((resolve) => activeResolvers.push(() => resolve({
        trigger: sampleSessionTrigger({
          sessionId: "session_1",
          templateId: "tpl_fixture",
          configHash: "trg_0123456789abcdef",
        }),
        created: true,
      })));
    },
  });
  const trigger = await service.createTrigger({
    name: "Concurrent failure",
    source: { type: "schedule", scheduleKind: "interval", intervalMs: 60_000 },
    action: { promptTemplate: "Continue" },
  });
  let settled = false;
  const applying = service.applyTrigger(trigger.configHash, {
    instanceIds: Array.from({ length: 10 }, (_, index) => `inst_${index + 1}`),
    target: { type: "ai-session", aiSessionId: "session_1" },
  }).finally(() => { settled = true; });

  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(started, Array.from({ length: 8 }, (_, index) => `inst_${index + 1}`));
  assert.equal(settled, false);
  activeResolvers.forEach((resolve) => resolve());
  await assert.rejects(applying, (error) => error === failure);
  assert.equal(settled, true);
  assert.equal(started.includes("inst_9"), false);
  assert.equal(started.includes("inst_10"), false);
});

test("trigger template deletion clears installed copies without touching applied session triggers", async () => {
  const records = new Map();
  const collection = {
    list: () => [...records.values()],
    get: (id) => records.get(id),
    put: (record) => { records.set(record.id, record); return record; },
    delete: (id) => records.delete(id),
  };
  let trigger;
  const requests = [];
  const service = new ControlPlaneTriggerService({
    triggers: collection,
    listInstances: async () => [],
    listMutationInstances: async () => ({
      items: [{
        id: "inst_online",
        name: "Online instance",
        nodeId: "node_online",
        registrationToken: "instance-token",
        triggers: { configs: [{
          configHash: trigger.configHash,
          deployments: [{
            configHash: trigger.configHash,
            deploymentId: "deployment_online",
            origin: "control-plane",
            enabled: true,
            target: { type: "ai-session", aiSessionId: "session_online" },
          }],
        }] },
      }],
      partialFailures: [{
        scope: "node",
        nodeId: "node_offline",
        code: "ECONNREFUSED",
        message: "Node node_offline is offline; trigger deployment changes were skipped.",
      }],
    }),
    requireInstance: async () => { throw new Error("unused"); },
    instanceRequest: async (instance, route, init) => {
      requests.push({ instanceId: instance.id, route, method: init?.method });
      return { deleted: true };
    },
  });
  trigger = await service.createTrigger({
    name: "Best effort template",
    source: { type: "schedule", scheduleKind: "interval", intervalMs: 60_000 },
    action: { promptTemplate: "Continue" },
  });

  const result = await service.deleteTrigger(trigger.templateId);
  assert.equal(records.has(trigger.templateId), false);
  assert.deepEqual(requests, [{
    instanceId: "inst_online",
    route: `/trigger-templates/${trigger.templateId}`,
    method: "DELETE",
  }]);
  assert.equal(result.deletedTemplate, true);
  assert.equal(result.templateId, trigger.templateId);
  assert.deepEqual(result.partialFailures, [{
    scope: "node",
    nodeId: "node_offline",
    code: "ECONNREFUSED",
    message: "Node node_offline is offline; trigger deployment changes were skipped.",
  }]);
});

test("trigger template deletion treats a missing instance copy as already deleted", async () => {
  const records = new Map();
  const collection = {
    list: () => [...records.values()],
    get: (id) => records.get(id),
    put: (record) => { records.set(record.id, record); return record; },
    delete: (id) => records.delete(id),
  };
  let trigger;
  const service = new ControlPlaneTriggerService({
    triggers: collection,
    listInstances: async () => [],
    listMutationInstances: async () => ({
      items: [{ id: "inst_missing", name: "Missing copy", nodeId: "node_1", registrationToken: "instance-token", triggers: { configs: [] } }],
      partialFailures: [],
    }),
    requireInstance: async () => { throw new Error("unused"); },
    instanceRequest: async () => {
      throw Object.assign(new Error("Trigger template not found."), { statusCode: 404, code: "TRIGGER_TEMPLATE_NOT_FOUND" });
    },
  });
  trigger = await service.createTrigger({
    name: "Missing template copy",
    source: { type: "schedule", scheduleKind: "interval", intervalMs: 60_000 },
    action: { promptTemplate: "Continue" },
  });

  const result = await service.deleteTrigger(trigger.templateId);
  assert.equal(records.has(trigger.templateId), false);
  assert.deepEqual(result.partialFailures, []);
});

test("template propagation is best effort and returns structured failures", async () => {
  const records = new Map();
  const collection = {
    list: () => [...records.values()],
    get: (id) => records.get(id),
    put: (record) => { records.set(record.id, record); return record; },
    delete: (id) => records.delete(id),
  };
  let trigger;
  const requests = [];
  const instances = ["inst_failed", "inst_ready"].map((id) => ({
    id,
    name: id,
    nodeId: `node_${id}`,
    registrationToken: "instance-token",
    triggers: { configs: [] },
  }));
  const service = new ControlPlaneTriggerService({
    triggers: collection,
    listInstances: async () => [],
    listMutationInstances: async () => ({ items: instances, partialFailures: [] }),
    requireInstance: async (id) => instances.find((instance) => instance.id === id),
    instanceRequest: async (instance, route) => {
      requests.push({ instanceId: instance.id, route });
      if (instance.id === "inst_failed") throw Object.assign(new Error("instance offline"), { code: "ECONNREFUSED" });
      if (route.startsWith("/trigger-templates/") && !route.endsWith("/propagate")) return { template: { templateId: trigger.templateId } };
      return {
        templateId: trigger.templateId,
        definitionHash: trigger.configHash,
        revision: 1,
        results: [{
          sessionId: "session_ready",
          sessionTriggerId: "stg_ready",
          updated: true,
          forked: false,
        }],
        partialFailures: [],
      };
    },
  });
  trigger = await service.createTrigger({
    name: "Best effort edit",
    source: { type: "schedule", scheduleKind: "interval", intervalMs: 60_000 },
    action: { promptTemplate: "Continue" },
  });
  const result = await service.propagateTemplate(trigger.templateId, {
    definitionHash: trigger.configHash,
    items: [
      { instanceId: "inst_failed", sessionId: "session_failed", sessionTriggerId: "stg_failed" },
      { instanceId: "inst_ready", sessionId: "session_ready", sessionTriggerId: "stg_ready" },
    ],
  });

  assert.equal(result.partialFailures.length, 1);
  assert.deepEqual(result.partialFailures[0], {
    scope: "instance",
    nodeId: "node_inst_failed",
    instanceId: "inst_failed",
    code: "ECONNREFUSED",
    message: "instance offline",
  });
  assert.equal(result.results.find((entry) => entry.instanceId === "inst_ready").updated, true);
  assert.equal(result.results.find((entry) => entry.instanceId === "inst_failed").updated, false);
  assert.equal(result.results.find((entry) => entry.instanceId === "inst_failed").error.code, "ECONNREFUSED");
  assert.equal(requests.some((entry) => entry.instanceId === "inst_ready" && entry.route.endsWith("/propagate")), true);
  assert.equal(records.has(trigger.templateId), true);
});

test("template candidate discovery fans out and reports unreachable instances", async () => {
  const records = new Map();
  const collection = {
    list: () => [...records.values()],
    get: (id) => records.get(id),
    put: (record) => { records.set(record.id, record); return record; },
    delete: (id) => records.delete(id),
  };
  const calls = [];
  let created;
  const instances = ["inst_1", "inst_failed"].map((id) => ({
    id,
    name: id,
    nodeId: `node_${id}`,
    registrationToken: "instance-token",
    triggers: { configs: [] },
  }));
  const service = new ControlPlaneTriggerService({
    triggers: collection,
    listInstances: async () => instances,
    listMutationInstances: async () => ({ items: instances, partialFailures: [] }),
    requireInstance: async () => { throw new Error("unused"); },
    instanceRequest: async (instance, route) => {
      calls.push({ instanceId: instance.id, route });
      if (instance.id === "inst_failed") throw Object.assign(new Error("instance offline"), { code: "ECONNREFUSED" });
      return {
        revision: 1,
        templateId: created.templateId,
        candidates: [{
          sessionId: "session_1",
          sessionTriggerId: "stg_0123456789abc",
          templateId: created.templateId,
          appliedHash: created.configHash,
          definitionHash: created.configHash,
          forked: false,
          lifecycle: "template",
          state: "active",
          runsAccepted: 0,
        }],
      };
    },
  });
  created = await service.createTrigger({
    name: "Candidate discovery",
    source: { type: "schedule", scheduleKind: "interval", intervalMs: 60_000 },
    action: { promptTemplate: "Continue" },
  });

  const result = await service.listTemplateCandidates(created.templateId);
  assert.equal(result.candidates.length, 1);
  assert.equal(result.candidates[0].instanceId, "inst_1");
  assert.equal(result.partialFailures.length, 1);
  assert.equal(result.partialFailures[0].instanceId, "inst_failed");
  assert.equal(result.partialFailures[0].code, "ECONNREFUSED");
  assert.equal(calls.length, 2);
});

test("trigger events use triggers topic", () => {
  assert.equal(eventTopic("trigger.run.completed"), "triggers");
});

test("trigger deployment event schemas accept v0.0.23 bound and current unbound payloads", () => {
  assert.deepEqual(ControlPlaneAiSessionTriggerBoundEventSchema.parse({
    instanceId: "inst_1",
    sessionId: "ais_1",
  }), {
    instanceId: "inst_1",
    sessionId: "ais_1",
  });
  assert.deepEqual(ControlPlaneAiSessionTriggerUnboundEventSchema.parse({
    instanceId: "inst_1",
    sessionId: "ais_1",
    configHash: "trg_abcdefgh",
  }), {
    instanceId: "inst_1",
    sessionId: "ais_1",
    configHash: "trg_abcdefgh",
  });
});

test("trigger protocol only accepts AI session targets", () => {
  assert.deepEqual(TriggerTargetSchema.parse({ type: "ai-session", aiSessionId: "ai_1" }), {
    type: "ai-session",
    aiSessionId: "ai_1",
  });
  assert.equal(TriggerTargetSchema.safeParse({ type: "conversation", conversationId: 1 }).success, false);
  assert.deepEqual(TriggerTargetSchema.parse({ type: "ai-session", aiSessionId: "ai_1", conversationId: 1 }), { type: "ai-session", aiSessionId: "ai_1" });
});

test("AI session trigger sources reject legacy conversation filters", () => {
  assert.equal(TriggerSourceSchema.safeParse({ type: "ai-session", agent: "codex" }).success, true);
  assert.deepEqual(TriggerSourceSchema.parse({ type: "ai-session", conversationId: 1 }), { type: "ai-session" });
});

test("stored trigger indexes retain valid AI session entries and remove conversation history", () => {
  const timestamp = "2026-07-14T00:00:00.000Z";
  const configHash = "trg_abcdefgh";
  const warnings = [];
  const index = sanitizeStoredTriggerIndex({
    schemaVersion: 1,
    futureIndexField: true,
    configs: [{
      configHash,
      name: "AI session trigger",
      source: { type: "ai-session", agent: "codex", conversationId: 7, futureSourceField: true },
      action: { promptTemplate: "Continue", futureActionField: true },
      policy: { maxConcurrentRuns: 1, whenBusy: "skip", futurePolicyField: true },
      createdAt: timestamp,
      updatedAt: timestamp,
      futureConfigField: true,
    }],
    deployments: [
      { configHash, deploymentId: "dep_ai", instanceId: "inst_1", target: { type: "ai-session", aiSessionId: "ai_1", futureTargetField: true }, enabled: true, createdAt: timestamp, updatedAt: timestamp, futureDeploymentField: true },
      { configHash, deploymentId: "dep_conversation", instanceId: "inst_1", target: { type: "conversation", conversationId: 7 }, enabled: true, createdAt: timestamp, updatedAt: timestamp },
    ],
    runtime: [
      { configHash, deploymentId: "dep_ai", instanceId: "inst_1", status: "idle", runCount: 1, skippedCount: 0, futureRuntimeField: true },
      { configHash, deploymentId: "dep_conversation", instanceId: "inst_1", status: "idle", runCount: 1, skippedCount: 0 },
    ],
    recentRuns: [
      { id: "run_ai", configHash, deploymentId: "dep_ai", instanceId: "inst_1", eventType: "manual", status: "completed", target: { type: "ai-session", aiSessionId: "ai_1" }, promptPreview: "Continue", startedAt: timestamp, completedAt: timestamp, futureRunField: true },
      { id: "run_conversation", configHash, deploymentId: "dep_conversation", instanceId: "inst_1", eventType: "manual", status: "completed", target: { type: "conversation", conversationId: 7 }, promptPreview: "Continue", startedAt: timestamp, completedAt: timestamp },
    ],
  }, (warning) => warnings.push(warning));

  assert.equal(index.configs.length, 1);
  assert.deepEqual(index.configs[0].source, { type: "ai-session", agent: "codex" });
  assert.deepEqual(index.deployments.map((entry) => entry.deploymentId), ["dep_ai"]);
  assert.deepEqual(index.runtime.map((entry) => entry.deploymentId), ["dep_ai"]);
  assert.deepEqual(index.recentRuns.map((entry) => entry.id), ["run_ai"]);
  assert.ok(warnings.some((warning) => warning.id === "dep_conversation" && warning.reason.includes("conversation")));
  assert.ok(warnings.some((warning) => warning.id === "run_conversation" && warning.reason.includes("conversation")));
  assert.ok(warnings.some((warning) => warning.reason.includes("unknown")));
});

test("stored trigger sanitation ignores object key order", () => {
  const timestamp = "2026-07-14T00:00:00.000Z";
  const warnings = [];
  const index = sanitizeStoredTriggerIndex({
    recentRuns: [{
      completedAt: timestamp,
      startedAt: timestamp,
      eventSummary: "manual run",
      promptPreview: "Continue",
      target: { aiSessionId: "ai_1", type: "ai-session" },
      status: "completed",
      eventType: "manual",
      instanceId: "inst_1",
      deploymentId: "dep_ai",
      configHash: "trg_abcdefgh",
      id: "run_ai",
    }],
    runtime: [],
    deployments: [],
    configs: [],
    schemaVersion: 1,
  }, (warning) => warnings.push(warning));

  assert.equal(index.recentRuns.length, 1);
  assert.deepEqual(warnings, []);
});

test("trigger executor sends directly to the target AI session", async () => {
  const completed = [];
  const store = {
    startRun: () => ({ id: "run_1" }),
    completeRun: (run, error) => {
      completed.push({ run, error });
      return { ...run, status: error ? "failed" : "completed" };
    },
    deleteDeployment: () => true,
  };
  const sent = [];
  const executor = new TriggerExecutor(store, {
    sendMessage: async (id, message) => {
      sent.push({ id, message });
      return { accepted: true };
    },
  });
  const result = await executor.execute({
    config: { name: "Continue", configHash: "trg_abcdefgh", action: { promptTemplate: "Hello {{event.type}}" }, policy: { maxConcurrentRuns: 1, whenBusy: "skip" } },
    deployment: { configHash: "trg_abcdefgh", target: { type: "ai-session", aiSessionId: "ai_1" } },
    eventType: "manual",
    eventSummary: "Manual check",
  });
  assert.deepEqual(sent, [{
    id: "ai_1",
    message: {
      message: "Hello manual",
      trigger: { name: "Continue", triggerId: "trg_abcdefgh", sourceType: "manual", eventSummary: "Manual check" },
    },
  }]);
  assert.equal(result.run.status, "completed");
  assert.equal(completed.length, 1);
});

test("trigger executor rejects new work while runtime convergence is draining", async () => {
  let started = 0;
  let sent = 0;
  const executor = new TriggerExecutor({
    startRun: () => { started += 1; return { id: "run_drain" }; },
    completeRun: (run) => run,
    deleteDeployment: () => true,
  }, {
    sendMessage: async () => { sent += 1; },
  });
  const input = {
    config: { name: "Continue", configHash: "trg_abcdefgh", action: { promptTemplate: "Hello" }, policy: { maxConcurrentRuns: 1, whenBusy: "skip" } },
    deployment: { configHash: "trg_abcdefgh", target: { type: "ai-session", aiSessionId: "ai_1" } },
    eventType: "manual",
  };

  executor.beginDrain();
  await assert.rejects(
    () => executor.execute(input),
    (error) => error?.code === "TRIGGER_RUNTIME_DRAINING",
  );
  assert.deepEqual({ started, sent }, { started: 0, sent: 0 });

  executor.endDrain();
  await executor.execute(input);
  assert.deepEqual({ started, sent }, { started: 1, sent: 1 });
});

test("trigger executor removes a deployment when its AI session no longer exists", async () => {
  const removed = [];
  const store = {
    startRun: () => ({ id: "run_missing" }),
    completeRun: (run, error) => ({ ...run, status: error ? "failed" : "completed" }),
    deleteDeployment: (configHash, deploymentId) => removed.push({ configHash, deploymentId }),
  };
  const missing = Object.assign(new Error("AI session not found"), { code: "AI_SESSION_NOT_FOUND" });
  const executor = new TriggerExecutor(store, { sendMessage: async () => { throw missing; } });
  await assert.rejects(() => executor.execute({
    config: { name: "Continue", configHash: "trg_abcdefgh", action: { promptTemplate: "Hello" }, policy: { maxConcurrentRuns: 1, whenBusy: "skip" } },
    deployment: { configHash: "trg_abcdefgh", deploymentId: "dep_missing", target: { type: "ai-session", aiSessionId: "ai_missing" } },
    eventType: "manual",
  }), /AI session not found/);
  assert.deepEqual(removed, [{ configHash: "trg_abcdefgh", deploymentId: "dep_missing" }]);
});

test("session trigger model separates template identity from concrete trigger state", () => {
  const timestamp = "2026-12-07T00:00:00.000Z";
  const source = {
    type: "script",
    path: "/workspace/scripts/notify.sh",
    args: ["--flag", "", "value with spaces"],
  };
  assert.equal(TriggerSourceSchema.safeParse(source).success, false);
  assert.deepEqual(TriggerSourceV2Schema.parse(source), {
    type: "script",
    path: "/workspace/scripts/notify.sh",
    args: ["--flag", "", "value with spaces"],
  });
  const trigger = SessionTriggerSchema.parse({
    sessionTriggerId: "stg_0123456789abc",
    templateRef: { templateId: "tpl_0123456789abc", appliedHash: "trg_0123456789abcdef", templateName: "Notify" },
    definitionHash: "trg_0123456789abcdef",
    name: "Notify",
    source,
    action: { promptTemplate: "Script exited" },
    policy: { maxConcurrentRuns: 1, whenBusy: "skip" },
    target: { type: "ai-session", aiSessionId: "ais_1" },
    sourceRef: { instanceId: "inst_1", sessionId: "ais_1" },
    lifecycle: "temporary",
    state: "active",
    maxRuns: 1,
    createdAt: timestamp,
    updatedAt: timestamp,
    futureField: true,
  });
  assert.equal(trigger.sessionTriggerId, "stg_0123456789abc");
  assert.equal(trigger.runsAccepted, 0);
  assert.deepEqual(trigger.activeRunIds, []);
  assert.equal("futureField" in trigger, false);
  assert.equal(triggerConfigHash({ source, action: trigger.action, policy: trigger.policy }).startsWith("trg_"), true);
});

test("session trigger snapshot and events carry revision without full definitions", () => {
  const timestamp = "2026-12-07T00:00:00.000Z";
  const snapshot = SessionTriggerSnapshotSchema.parse({
    revision: 7,
    sessionId: "ais_1",
    triggers: [{
      sessionTriggerId: "stg_0123456789abc",
      definitionHash: "trg_0123456789abcdef",
      name: "Reminder",
      source: { type: "schedule", scheduleKind: "interval", intervalMs: 60_000 },
      action: { promptTemplate: "Reminder" },
      policy: { maxConcurrentRuns: 1, whenBusy: "skip" },
      target: { type: "ai-session", aiSessionId: "ais_1" },
      lifecycle: "temporary",
      createdAt: timestamp,
      updatedAt: timestamp,
    }],
  });
  assert.equal(snapshot.revision, 7);
  assert.equal(snapshot.triggers.length, 1);
  assert.deepEqual(TriggerSessionChangedEventSchema.parse({
    instanceId: "inst_1",
    sessionId: "ais_1",
    sessionTriggerId: "stg_0123456789abc",
    templateId: "tpl_0123456789abc",
    revision: 8,
    change: "updated",
    state: "active",
    lifecycle: "temporary",
    sessionActive: true,
    maxRuns: 3,
    runsAccepted: 1,
    futureEventField: true,
  }), {
    instanceId: "inst_1",
    sessionId: "ais_1",
    sessionTriggerId: "stg_0123456789abc",
    templateId: "tpl_0123456789abc",
    revision: 8,
    change: "updated",
    state: "active",
    lifecycle: "temporary",
    sessionActive: true,
    maxRuns: 3,
    runsAccepted: 1,
  });
});

test("control-plane trigger run and unbind results accept the released v0.0.69 shape", () => {
  const timestamp = "2026-12-07T00:00:00.000Z";
  const run = {
    id: "run_legacy",
    configHash: "trg_0123456789abcdef",
    deploymentId: "legacy-deployment",
    instanceId: "inst_1",
    eventType: "manual",
    status: "completed",
    target: { type: "ai-session", aiSessionId: "ais_1" },
    promptPreview: "Continue",
    startedAt: timestamp,
    completedAt: timestamp,
  };
  assert.deepEqual(ControlPlaneTriggerRunResultSchema.parse({ run, result: { messageId: "msg_1" } }), { run });
  assert.deepEqual(SessionTriggerUnbindResultSchema.parse({ deleted: true }), { deleted: true, sessionTriggerIds: [] });
});

test("trigger templates require a stable template id", () => {
  const timestamp = "2026-12-07T00:00:00.000Z";
  const base = {
    definitionHash: "trg_0123456789abcdef",
    templateId: "tpl_0123456789abc",
    name: "Template",
    source: { type: "schedule", scheduleKind: "interval", intervalMs: 60_000 },
    action: { promptTemplate: "Continue" },
    policy: { maxConcurrentRuns: 1, whenBusy: "skip" },
    createdAt: timestamp,
    updatedAt: timestamp,
  };
  assert.equal(TriggerTemplateSchema.safeParse({ ...base, definitionHash: undefined }).success, false);
  assert.equal(TriggerTemplateSchema.parse(base).templateId, "tpl_0123456789abc");
});

test("trigger capabilities are additive and missing fields disable only their feature domain", () => {
  assert.deepEqual(controlledInstanceTriggerCapabilities({ features: {} }), {
    templates: false,
    sessionTriggers: false,
    maxRuns: false,
    expiry: false,
    sourceSession: false,
    messageEvents: false,
    script: false,
    scriptRuntime: false,
    templatePropagation: false,
    crossInstance: false,
    revisionedEvents: false,
    memberCatalog: false,
    sessionPresence: false,
    sessionBusyPolicy: false,
  });
  const capabilities = controlledInstanceTriggerCapabilities({
    features: { triggers: { sessionTriggers: true, script: true, futureTriggerCapability: true } },
  });
  assert.equal(capabilities.sessionTriggers, true);
  assert.equal(capabilities.script, true);
  assert.equal(capabilities.templates, false);
  assert.equal(capabilities.futureTriggerCapability, true);
});

test("trigger v1/v2 protocol fixtures ignore additive fields and preserve feature domains", () => {
  const fixture = JSON.parse(fs.readFileSync(path.join(__dirname, "fixtures/trigger-protocol-compatibility.json"), "utf8"));
  const legacy = TriggerIndexSchema.parse(fixture.legacyV1);
  assert.deepEqual({
    configs: legacy.configs.length,
    deployments: legacy.deployments.length,
    runtime: legacy.runtime.length,
    recentRuns: legacy.recentRuns.length,
  }, fixture.expected.legacyV1);
  assert.equal(legacy.revision, 3);
  assert.equal(legacy.configs[0].source.futureSourceField, undefined);

  const migrated = migrateLegacyTriggerIndex(legacy, "inst_compat");
  assert.deepEqual({
    templates: migrated.templates.length,
    sessionTriggers: migrated.sessionTriggers.length,
    runs: migrated.runs.length,
    runsAccepted: migrated.sessionTriggers[0].runsAccepted,
  }, fixture.expected.migratedV1);

  const current = TriggerV2IndexSchema.parse(fixture.currentV2);
  assert.deepEqual({
    revision: current.revision,
    templates: current.templates.length,
    sessionTriggers: current.sessionTriggers.length,
    runs: current.runs.length,
  }, fixture.expected.currentV2);
  assert.equal(current.templates[0].futureTemplateField, undefined);
  assert.equal(current.runs[0].delivery.state, "written");
  assert.equal(current.runs[1].delivery.state, "queued");
  assert.equal("scheduling" in current, false);
  assert.equal(current.templates[0].policy.maxConcurrentRuns, 1);

  const capabilities = controlledInstanceTriggerCapabilities(fixture.futureCapabilities);
  assert.equal(capabilities.sessionTriggers, fixture.expected.futureCapabilities.sessionTriggers);
  assert.equal(capabilities.revisionedEvents, fixture.expected.futureCapabilities.revisionedEvents);
  assert.equal(capabilities.sessionBusyPolicy, fixture.expected.futureCapabilities.sessionBusyPolicy);
  assert.equal(capabilities.script, fixture.expected.futureCapabilities.script);
  assert.equal(capabilities.futureTriggerCapability, true);

  const paths = temporaryTriggerPaths();
  fs.mkdirSync(paths.triggersDir, { recursive: true });
  fs.writeFileSync(path.join(paths.triggersDir, "session-triggers.json"), JSON.stringify(fixture.currentV2));
  const store = new SessionTriggerStore(paths, { instanceId: "inst_compat" });
  assert.equal(store.getPending("stg_fixture_compat")?.sourceEventId, "private-source");
  assert.equal(store.cooldownAnchor("stg_fixture_compat"), "2026-02-02T00:00:00.000Z");
  assert.equal("scheduling" in store.list(), false);
  fs.rmSync(paths.triggersDir, { recursive: true, force: true });
});

const { SessionTriggerStore, migrateLegacyTriggerIndex } = require("../packages/controlled-instance/src/triggers/session-trigger-store.ts");
const { projectTriggerV1Index } = require("../packages/controlled-instance/src/triggers/v1-projection.ts");

function temporaryTriggerPaths() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "task-handoff-session-triggers-"));
  return { triggersDir: dir, legacyPath: path.join(dir, "index.json") };
}

function scriptWorkspace(script, name = "run.sh") {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "task-handoff-script-workspace-"));
  const scriptPath = path.join(workspace, name);
  fs.writeFileSync(scriptPath, script);
  fs.chmodSync(scriptPath, 0o755);
  const paths = { triggersDir: path.join(workspace, "triggers"), legacyPath: path.join(workspace, "index.json") };
  fs.mkdirSync(paths.triggersDir, { recursive: true });
  return { workspace, scriptPath, paths };
}

async function waitFor(predicate, message, timeoutMs = 5_000) {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() >= deadline) throw new Error(message);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

function markAuthorityReady(manager) {
  manager.handleAiSessions({
    revision: 1,
    streamId: "stream",
    updatedAt: new Date().toISOString(),
    sessions: [],
    runningCount: 0,
    waitingCount: 0,
    staleCount: 0,
  });
}

const triggerSource = {
  type: "schedule",
  scheduleKind: "interval",
  intervalMs: 60_000,
};
const triggerAction = { promptTemplate: "Check {{trigger.name}}" };
const triggerTarget = (sessionId) => ({ type: "ai-session", aiSessionId: sessionId });

function createDispatchController(options = {}) {
  const sessionId = options.sessionId ?? "session-a";
  const state = {
    status: options.status ?? "idle",
    queueItems: options.queueItems ?? [],
    queuePaused: options.queuePaused ?? false,
    steerSupported: options.steerSupported ?? false,
  };
  const calls = [];
  const busy = () => state.status === "running" || state.status === "waiting";
  const controller = {
    state,
    calls,
    async withDispatchGate(targetSessionId, operation) {
      if (targetSessionId !== sessionId) {
        throw Object.assign(new Error("AI session not found."), { code: "AI_SESSION_NOT_FOUND", statusCode: 404 });
      }
      const gate = {
        get session() {
          return { id: sessionId, status: state.status, queue: { paused: state.queuePaused, items: state.queueItems } };
        },
        get busy() {
          return busy();
        },
        get hasPendingUserQueue() {
          return !state.queuePaused && state.queueItems.some((item) => item.status === "queued");
        },
        get steerSupported() {
          return state.steerSupported;
        },
        async start(input) {
          calls.push({ mode: "start", sessionId, input });
          if (busy()) throw Object.assign(new Error("busy"), { code: "AI_SESSION_BUSY", statusCode: 409 });
          if (options.onStart) return options.onStart(input, state);
          state.status = "running";
          return {
            provider: "test",
            action: "send",
            session: {
              id: sessionId,
              status: "running",
              turns: [{ userMessages: [{ id: input.messageId, text: input.message, attachments: [] }] }],
            },
          };
        },
        async steer(input) {
          calls.push({ mode: "steer", sessionId, input });
          if (!state.steerSupported) {
            throw Object.assign(new Error("unsupported"), { code: "AI_SESSION_STEER_UNSUPPORTED", statusCode: 400 });
          }
          if (!busy()) throw Object.assign(new Error("not active"), { code: "AI_SESSION_NOT_ACTIVE", statusCode: 409 });
          if (options.onSteer) return options.onSteer(input, state);
          return {
            provider: "test",
            action: "steer",
            session: {
              id: sessionId,
              status: "running",
              turns: [{ userMessages: [{ id: input.messageId, text: input.message, attachments: [] }] }],
            },
          };
        },
      };
      return operation(gate);
    },
    async sendMessage() {
      throw new Error("Session triggers must use the dispatch gate, not the general send path.");
    },
    async messageDeliveryState() {
      return options.deliveryState;
    },
  };
  return controller;
}

test("session trigger store applies template copies that stay independent from later template edits", () => {
  const paths = temporaryTriggerPaths();
  const store = new SessionTriggerStore(paths, { instanceId: "inst_test" });
  const { template } = store.saveTemplate({ name: "Daily review", source: triggerSource, action: triggerAction });
  const first = store.applyTemplate({ templateId: template.templateId, target: triggerTarget("session-a") });
  const second = store.applyTemplate({ templateId: template.templateId, target: triggerTarget("session-b") });
  assert.notEqual(first.trigger.sessionTriggerId, second.trigger.sessionTriggerId);
  assert.equal(first.trigger.templateRef.appliedHash, template.definitionHash);

  const edited = store.saveTemplate({
    templateId: template.templateId,
    name: "Daily review",
    source: { type: "schedule", scheduleKind: "interval", intervalMs: 120_000 },
    action: triggerAction,
  }).template;
  const unchanged = store.getSessionTrigger(first.trigger.sessionTriggerId);
  assert.equal(unchanged.definitionHash, first.trigger.definitionHash);
  assert.equal(unchanged.templateRef.appliedHash, first.trigger.templateRef.appliedHash);
  assert.notEqual(edited.definitionHash, template.definitionHash);
  assert.equal(store.templateCandidates(template.templateId).every((candidate) => !candidate.forked), true);

  const next = store.applyTemplate({ templateId: template.templateId, target: triggerTarget("session-c") });
  assert.equal(next.trigger.definitionHash, edited.definitionHash);
  assert.equal(next.trigger.templateRef.appliedHash, edited.definitionHash);
});

test("session trigger store keeps temporary tasks with identical content independent", () => {
  const paths = temporaryTriggerPaths();
  const store = new SessionTriggerStore(paths, { instanceId: "inst_test" });
  const input = {
    name: "Temporary reminder",
    source: triggerSource,
    action: triggerAction,
    target: triggerTarget("session-a"),
    clientRequestId: "request-1",
  };
  const first = store.createSessionTrigger(input);
  const retry = store.createSessionTrigger(input);
  const separate = store.createSessionTrigger({ ...input, clientRequestId: "request-2" });
  assert.equal(first.created, true);
  assert.equal(retry.created, false);
  assert.equal(retry.trigger.sessionTriggerId, first.trigger.sessionTriggerId);
  assert.notEqual(separate.trigger.sessionTriggerId, first.trigger.sessionTriggerId);

  const sameDefinition = store.createSessionTrigger({ ...input, name: "Temporary retry", clientRequestId: "request-3" });
  assert.equal(sameDefinition.created, true);
  assert.notEqual(sameDefinition.trigger.sessionTriggerId, first.trigger.sessionTriggerId);
  assert.equal(sameDefinition.trigger.definitionHash, first.trigger.definitionHash);

  const { template } = store.saveTemplate({ name: "Reusable", source: triggerSource, action: triggerAction });
  const appliedA = store.applyTemplate({ templateId: template.templateId, target: triggerTarget("session-a") });
  const appliedB = store.applyTemplate({ templateId: template.templateId, target: triggerTarget("session-a") });
  assert.notEqual(appliedA.trigger.sessionTriggerId, appliedB.trigger.sessionTriggerId);
});

test("cleaned temporary requests retain an idempotency receipt across restart", () => {
  const paths = temporaryTriggerPaths();
  const store = new SessionTriggerStore(paths, { instanceId: "inst_test" });
  const input = {
    name: "Delivered once",
    source: triggerSource,
    action: triggerAction,
    target: triggerTarget("session-a"),
    lifecycle: "temporary",
    clientRequestId: "tool-call-1",
  };
  const first = store.createSessionTrigger(input);
  store.cancelSessionTrigger(first.trigger.sessionTriggerId);
  assert.deepEqual(store.cleanupTemporary("session-a"), [first.trigger.sessionTriggerId]);
  assert.equal(store.list().sessionTriggers.length, 0);
  assert.equal(store.list().requestReceipts.length, 1);

  const reopened = new SessionTriggerStore(paths, { instanceId: "inst_test" });
  assert.throws(
    () => reopened.createSessionTrigger(input),
    (error) => error.code === "TRIGGER_REQUEST_ALREADY_SETTLED",
  );
  assert.equal(reopened.list().sessionTriggers.length, 0);
});

test("session trigger sinceRevision returns bounded diffs and falls back to an authoritative snapshot", () => {
  const paths = temporaryTriggerPaths();
  const store = new SessionTriggerStore(paths, { instanceId: "inst_test" });
  const { template } = store.saveTemplate({ name: "Delta template", source: triggerSource, action: triggerAction });
  const afterTemplateRevision = store.revision();
  const applied = store.applyTemplate({ templateId: template.templateId, target: triggerTarget("session-a") });
  const temporary = store.createSessionTrigger({
    name: "Delta temporary",
    source: triggerSource,
    action: triggerAction,
    target: triggerTarget("session-a"),
  });
  store.updateSessionTrigger(temporary.trigger.sessionTriggerId, { action: { promptTemplate: "Changed" } });
  store.removeSessionTrigger(temporary.trigger.sessionTriggerId);
  const current = store.revision();

  const delta = store.sessionDelta("session-a", afterTemplateRevision);
  assert.equal(delta.syncRequired, false);
  assert.equal(delta.revision, current);
  assert.deepEqual(delta.upserts.map((trigger) => trigger.sessionTriggerId), [applied.trigger.sessionTriggerId]);
  assert.deepEqual(delta.removedSessionTriggerIds, [temporary.trigger.sessionTriggerId]);
  assert.deepEqual(store.sessionDelta("session-a", current), {
    revision: current,
    sessionId: "session-a",
    sinceRevision: current,
    syncRequired: false,
    upserts: [],
    removedSessionTriggerIds: [],
  });

  const index = store.list();
  fs.writeFileSync(store.indexPath(), JSON.stringify({ ...index, sessionTriggerChanges: [] }));
  const recovery = store.sessionDelta("session-a", afterTemplateRevision);
  assert.equal(recovery.syncRequired, true);
  assert.deepEqual(recovery.upserts.map((trigger) => trigger.sessionTriggerId), [applied.trigger.sessionTriggerId]);
  assert.deepEqual(recovery.removedSessionTriggerIds, []);
});

test("session trigger quota consumes accepted runs, ignores skips, and exhausts after settlement", () => {
  const paths = temporaryTriggerPaths();
  const store = new SessionTriggerStore(paths, { instanceId: "inst_test" });
  const { trigger } = store.createSessionTrigger({
    name: "One shot",
    source: triggerSource,
    action: triggerAction,
    target: triggerTarget("session-a"),
    maxRuns: 1,
  });
  const skipped = store.skipRun({ sessionTriggerId: trigger.sessionTriggerId, eventType: "schedule", reason: "busy" });
  assert.equal(skipped.trigger.runsAccepted, 0);
  assert.equal(skipped.trigger.runsSkipped, 1);

  const reserved = store.reserveRun({ sessionTriggerId: trigger.sessionTriggerId, eventType: "schedule" });
  assert.equal(reserved.trigger.runsAccepted, 1);
  assert.throws(
    () => store.reserveRun({ sessionTriggerId: trigger.sessionTriggerId, eventType: "schedule" }),
    (error) => error.code === "TRIGGER_SESSION_TRIGGER_EXHAUSTED",
  );

  const settled = store.settleRun({ runId: reserved.run.runId, status: "failed", error: "expected" });
  assert.equal(settled.run.quotaConsumed, true);
  assert.equal(settled.trigger.state, "exhausted");
  assert.equal(store.getSessionTrigger(trigger.sessionTriggerId).activeRunIds.length, 0);
});

test("session trigger store cleans session state and recovers interrupted runs as unknown", () => {
  const paths = temporaryTriggerPaths();
  const store = new SessionTriggerStore(paths, { instanceId: "inst_test" });
  const { trigger } = store.createSessionTrigger({
    name: "Tracked",
    source: triggerSource,
    action: triggerAction,
    target: triggerTarget("session-a"),
    maxRuns: 2,
  });
  const run = store.reserveRun({ sessionTriggerId: trigger.sessionTriggerId, eventType: "schedule" });
  const reopened = new SessionTriggerStore(paths, { instanceId: "inst_test" });
  reopened.recoverInterruptedRuns();
  assert.equal(reopened.list().runs.find((entry) => entry.runId === run.run.runId).status, "unknown");
  assert.equal(reopened.getSessionTrigger(trigger.sessionTriggerId).activeRunIds.length, 0);

  assert.deepEqual(reopened.sessionRemoved("session-a"), [trigger.sessionTriggerId]);
  assert.equal(reopened.getSessionTrigger(trigger.sessionTriggerId), undefined);
});

test("authoritative session deletion settles in-flight runs before removing the trigger definition", () => {
  const paths = temporaryTriggerPaths();
  const store = new SessionTriggerStore(paths, { instanceId: "inst_test" });
  const { trigger } = store.createSessionTrigger({
    name: "In flight",
    source: triggerSource,
    action: triggerAction,
    target: triggerTarget("session-a"),
    maxRuns: 2,
  });
  const reservation = store.reserveRun({ sessionTriggerId: trigger.sessionTriggerId, eventType: "schedule" });
  store.startRun(reservation.run.runId);

  const interrupted = store.interruptSessionRuns("session-a");
  assert.equal(interrupted.length, 1);
  assert.equal(interrupted[0].run.runId, reservation.run.runId);
  assert.equal(interrupted[0].run.status, "unknown");
  assert.equal(interrupted[0].run.quotaConsumed, true);
  assert.deepEqual(interrupted[0].trigger.activeRunIds, []);
  assert.equal(store.list().runs.find((run) => run.runId === reservation.run.runId).status, "unknown");

  assert.deepEqual(store.sessionRemoved("session-a"), [trigger.sessionTriggerId]);
  assert.equal(store.getSessionTrigger(trigger.sessionTriggerId), undefined);
  assert.throws(
    () => store.settleRun({ runId: reservation.run.runId, status: "completed" }),
    (error) => error.code === "TRIGGER_RUN_NOT_FOUND",
  );
});

test("restarted session triggers correlate unknown deliveries without resending", async () => {
  const paths = temporaryTriggerPaths();
  const store = new SessionTriggerStore(paths, { instanceId: "inst_test" });
  const first = store.createSessionTrigger({
    name: "Written before restart",
    source: triggerSource,
    action: triggerAction,
    target: triggerTarget("session-a"),
  }).trigger;
  const second = store.createSessionTrigger({
    name: "Still unknown",
    source: triggerSource,
    action: triggerAction,
    target: triggerTarget("session-b"),
  }).trigger;
  const firstRun = store.reserveRun({ sessionTriggerId: first.sessionTriggerId, eventType: "schedule" }).run;
  const secondRun = store.reserveRun({ sessionTriggerId: second.sessionTriggerId, eventType: "schedule" }).run;
  store.startRun(firstRun.runId);
  store.startRun(secondRun.runId);

  const reopened = new SessionTriggerStore(paths, { instanceId: "inst_test" });
  reopened.recoverInterruptedRuns();
  const recoveredFirst = reopened.list().runs.find((run) => run.runId === firstRun.runId);
  assert.equal(recoveredFirst.status, "unknown");
  assert.equal(recoveredFirst.delivery.state, "unknown");
  assert.match(recoveredFirst.delivery.messageId, /^msg_/);

  const sent = [];
  const executor = new SessionTriggerExecutor(reopened, {
    async sendMessage() {
      sent.push("unexpected");
      throw new Error("must not resend a recovered delivery");
    },
    async messageDeliveryState(sessionId, messageId) {
      return sessionId === "session-a" && messageId === recoveredFirst.delivery.messageId ? "written" : undefined;
    },
  });
  const reconciled = await executor.reconcileUnknownDeliveries();
  assert.equal(reconciled.length, 1);
  assert.equal(reconciled[0].run.runId, firstRun.runId);
  assert.equal(reconciled[0].run.status, "unknown");
  assert.equal(reconciled[0].run.delivery.state, "written");
  assert.equal(reopened.list().runs.find((run) => run.runId === secondRun.runId).delivery.state, "unknown");
  assert.deepEqual(sent, []);
});

test("session trigger execution preassigns the durable message identity", async () => {
  const paths = temporaryTriggerPaths();
  const store = new SessionTriggerStore(paths, { instanceId: "inst_test" });
  const { trigger } = store.createSessionTrigger({
    name: "Stable identity",
    source: triggerSource,
    action: triggerAction,
    target: triggerTarget("session-a"),
  });
  const controller = createDispatchController();
  const executor = new SessionTriggerExecutor(store, controller);
  const executed = await executor.execute({ trigger, eventType: "schedule" });
  const sent = controller.calls[0];
  assert.equal(sent.mode, "start");
  assert.equal(sent.sessionId, "session-a");
  assert.match(sent.input.messageId, /^msg_/);
  assert.equal(sent.input.clientRequestId, executed.run.delivery.requestId);
  assert.deepEqual(sent.input.trigger, {
    name: "Stable identity",
    triggerId: trigger.sessionTriggerId,
    sourceType: "schedule",
  });
  assert.equal(executed.run.delivery.messageId, sent.input.messageId);
  assert.equal(executed.run.delivery.state, "written");
});

test("session trigger Adjust steers a busy session, starts an idle session and never queues on unsupported steering", async (context) => {
  const paths = temporaryTriggerPaths();
  context.after(() => fs.rmSync(paths.triggersDir, { recursive: true, force: true }));
  const registry = createAiSessionRegistry({ dir: path.join(paths.triggersDir, "ai-sessions") });
  const controller = new AiSessionController(registry);
  const calls = [];
  const startMessage = async (session, input) => {
    calls.push(["send", session.id, input.message]);
    return { session, provider: session.agent, action: "send" };
  };
  controller.register({ agent: "claude", sendMessage: startMessage });
  controller.register({
    agent: "codex",
    startMessage,
    async steerMessage(session, input) {
      calls.push(["steer", session.id, input.message]);
      assert.equal(session.activeTurnId, "active-turn");
      return { session, provider: session.agent, action: "steer" };
    },
  });
  const store = new SessionTriggerStore(paths, { instanceId: "inst_test" });
  const executor = new SessionTriggerExecutor(store, controller);
  for (const [agent, status, expected] of [["codex", "idle", "send"], ["codex", "running", "steer"], ["claude", "running", "failed"]]) {
    const session = registry.start({ agent, status: "idle", appSessionId: `${agent}-${status}` });
    if (status === "running") {
      registry.applyRealtimeEvent(session.id, {
        kind: "send-ack", activeTurnId: "active-turn", userPrompt: "Original prompt", source: "control",
      });
    }
    const { trigger } = store.createSessionTrigger({
      name: "Adjust", source: triggerSource, action: triggerAction, target: triggerTarget(session.id),
      policy: { whenBusy: "steer" },
    });
    const run = executor.execute({ trigger, eventType: "schedule" });
    if (expected === "failed") {
      await assert.rejects(run, (error) => error.code === "AI_SESSION_STEER_UNSUPPORTED" && error.run.status === "failed");
    } else {
      const result = await run;
      assert.equal(result.result.action, expected);
      assert.equal(result.run.delivery.state, "written");
      assert.deepEqual(calls.at(-1), [expected, session.id, "Check Adjust"]);
    }
    assert.equal(registry.get(session.id).queue?.items.length ?? 0, 0);
  }
  assert.equal(calls.length, 2);
});

test("session trigger manager only removes session state from authoritative session removals", () => {
  const paths = temporaryTriggerPaths();
  const store = new SessionTriggerStore(paths, { instanceId: "inst_test" });
  const { trigger } = store.createSessionTrigger({
    name: "Temporary watcher",
    source: { type: "ai-session", statuses: ["idle"] },
    action: triggerAction,
    target: triggerTarget("session-a"),
    lifecycle: "temporary",
    maxRuns: 1,
  });
  const published = [];
  const manager = new SessionTriggerManager(
    store,
    { execute: async () => { throw new Error("not expected"); } },
    { triggersDir: paths.triggersDir },
    (type, payload) => published.push({ type, payload }),
    "inst_test",
  );
  const snapshotWithoutRemoval = {
    revision: 1,
    streamId: "stream",
    updatedAt: "2026-01-01T00:00:00.000Z",
    sessions: [],
    runningCount: 0,
    waitingCount: 0,
    staleCount: 0,
  };
  manager.handleAiSessions(snapshotWithoutRemoval, []);
  assert.equal(store.getSessionTrigger(trigger.sessionTriggerId)?.sessionTriggerId, trigger.sessionTriggerId);
  assert.equal(published.length, 0);

  manager.handleAiSessions(snapshotWithoutRemoval, ["session-a"]);
  assert.equal(store.getSessionTrigger(trigger.sessionTriggerId), undefined);
  const removal = published.find((entry) => entry.type === "trigger.session.changed");
  assert.equal(removal.payload.change, "removed");
  assert.equal(removal.payload.sessionId, "session-a");
  assert.equal(removal.payload.sessionTriggerId, trigger.sessionTriggerId);
  assert.equal(removal.payload.sessionActive, false);
});

test("session trigger message listeners consume only new complete replies once within the authorized Story", async () => {
  const paths = temporaryTriggerPaths();
  const store = new SessionTriggerStore(paths, { instanceId: "inst_test" });
  const { trigger } = store.createSessionTrigger({
    name: "Reply watcher",
    source: { type: "ai-session", events: ["message"] },
    action: triggerAction,
    target: triggerTarget("session-a"),
    sourceRef: { instanceId: "inst_test", sessionId: "session-b" },
    lifecycle: "temporary",
    maxRuns: 1,
  });
  const executed = [];
  const executor = {
    async execute(event) {
      const reservation = store.reserveRun({
        sessionTriggerId: event.trigger.sessionTriggerId,
        eventType: event.eventType,
        sourceEventId: event.sourceEventId,
        sourceCursor: event.sourceCursor,
      });
      executed.push(event);
      const settled = store.settleRun({ runId: reservation.run.runId, status: "completed" });
      return { trigger: settled.trigger, run: settled.run };
    },
  };
  const manager = new SessionTriggerManager(store, executor, { triggersDir: paths.triggersDir }, () => {}, "inst_test");
  manager.start();
  manager.handleAiSessions({
    revision: 1,
    streamId: "stream",
    updatedAt: "2026-01-01T00:00:00.000Z",
    sessions: [
      { id: "session-a", storyId: "story-one", agent: "codex", status: "idle", phase: "responding" },
      { id: "session-b", storyId: "story-one", agent: "codex", status: "running", phase: "responding" },
    ],
    runningCount: 1,
    waitingCount: 0,
    staleCount: 0,
  });

  const item = { type: "ai-message", id: "msg_reply_one", turnId: "turn_one", text: "private reply body" };
  manager.handleAiSessionTimelineItem({ sessionId: "session-b", item, generatedAt: new Date(Date.parse(trigger.createdAt) + 1_000).toISOString() });
  await new Promise((resolve, reject) => {
    const deadline = Date.now() + 2_000;
    const check = () => {
      if (executed.length) return resolve();
      if (Date.now() >= deadline) return reject(new Error("message trigger did not execute"));
      setTimeout(check, 10);
    };
    check();
  });
  assert.equal(executed.length, 1);
  assert.equal(executed[0].sourceEventId, "session-b:turn_one:msg_reply_one");
  assert.equal(executed[0].sourceCursor, "turn_one:msg_reply_one");
  assert.equal(executed[0].eventSummary.includes("private reply body"), false);
  assert.equal(store.getSessionTrigger(trigger.sessionTriggerId), undefined);

  const beforeDuplicate = store.list().runs.length;
  manager.handleAiSessionTimelineItem({ sessionId: "session-b", item, generatedAt: new Date(Date.parse(trigger.createdAt) + 2_000).toISOString() });
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(executed.length, 1);
  assert.equal(store.list().runs.length, beforeDuplicate);
  manager.stop();
});

test("session trigger message listeners ignore history and pause when source authorization is revoked", () => {
  const paths = temporaryTriggerPaths();
  const store = new SessionTriggerStore(paths, { instanceId: "inst_test" });
  const { trigger } = store.createSessionTrigger({
    name: "Authorized reply watcher",
    source: { type: "ai-session", events: ["message"] },
    action: triggerAction,
    target: triggerTarget("session-a"),
    sourceRef: { instanceId: "inst_test", sessionId: "session-b" },
    lifecycle: "temporary",
  });
  const executed = [];
  const manager = new SessionTriggerManager(
    store,
    { execute: async (event) => { executed.push(event); return { trigger: event.trigger, run: {} }; } },
    { triggersDir: paths.triggersDir },
    () => {},
    "inst_test",
  );
  const snapshot = (sourceStoryId) => ({
    revision: 1,
    streamId: "stream",
    updatedAt: "2026-01-01T00:00:00.000Z",
    sessions: [
      { id: "session-a", storyId: "story-one", agent: "codex", status: "idle", phase: "responding" },
      { id: "session-b", storyId: sourceStoryId, agent: "codex", status: "running", phase: "responding" },
    ],
    runningCount: 1,
    waitingCount: 0,
    staleCount: 0,
  });
  manager.handleAiSessions(snapshot("story-one"));
  manager.handleAiSessionTimelineItem({
    sessionId: "session-b",
    item: { type: "ai-message", id: "msg_history", turnId: "turn_history", text: "history" },
    generatedAt: new Date(Date.parse(trigger.createdAt) - 1_000).toISOString(),
  });
  assert.equal(executed.length, 0);

  manager.handleAiSessions(snapshot("story-two"));
  assert.equal(store.getSessionTrigger(trigger.sessionTriggerId)?.state, "paused");
});

test("session trigger message listener fixture matches Node and Rust behavior", async () => {
  const fixture = JSON.parse(fs.readFileSync(path.join(__dirname, "fixtures/session-trigger-message-listeners.json"), "utf8"));
  const paths = temporaryTriggerPaths();
  const store = new SessionTriggerStore(paths, { instanceId: fixture.instanceId });
  const executed = [];
  const executor = {
    async execute(event) {
      const reservation = store.reserveRun({
        sessionTriggerId: event.trigger.sessionTriggerId,
        eventType: event.eventType,
        sourceEventId: event.sourceEventId,
        sourceCursor: event.sourceCursor,
      });
      executed.push(event);
      const settled = store.settleRun({ runId: reservation.run.runId, status: "completed" });
      return { trigger: settled.trigger, run: settled.run };
    },
  };
  const manager = new SessionTriggerManager(store, executor, { triggersDir: paths.triggersDir }, () => {}, fixture.instanceId);
  manager.start();
  const snapshot = (targetStoryId = fixture.target.storyId) => ({
    revision: 1,
    streamId: "stream",
    updatedAt: "2026-01-01T00:00:00.000Z",
    sessions: [
      { ...fixture.target, storyId: targetStoryId },
      fixture.source,
    ],
    runningCount: 1,
    waitingCount: 0,
    staleCount: 0,
  });
  manager.handleAiSessions(snapshot());
  const { trigger } = store.createSessionTrigger({
    name: "Fixture reply watcher",
    source: { type: "ai-session", events: ["message"] },
    action: triggerAction,
    target: triggerTarget(fixture.target.id),
    sourceRef: { instanceId: fixture.instanceId, sessionId: fixture.source.id },
    lifecycle: "temporary",
  });
  const createdAt = Date.parse(trigger.createdAt);
  for (const entry of fixture.timeline) {
    manager.handleAiSessionTimelineItem({
      sessionId: entry.sessionId,
      item: entry.item,
      generatedAt: new Date(createdAt + entry.offsetMs).toISOString(),
    });
  }
  const deadline = Date.now() + 2_000;
  while (!executed.length && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 10));
  await new Promise((resolve) => setTimeout(resolve, 50));

  assert.equal(executed.length, fixture.expected.executions);
  assert.equal(executed[0].sourceEventId, fixture.expected.sourceEventId);
  assert.equal(executed[0].sourceCursor, fixture.expected.sourceCursor);
  for (const text of fixture.expected.summaryIncludes) assert.equal(executed[0].eventSummary.includes(text), true, text);
  for (const text of fixture.expected.summaryExcludes) assert.equal(executed[0].eventSummary.includes(text), false, text);
  assert.equal(store.list().runs.filter((run) => run.status === "completed").length, fixture.expected.completedRuns);

  manager.handleAiSessions(snapshot(fixture.authorizationRevocation.targetStoryId));
  assert.equal(store.getSessionTrigger(trigger.sessionTriggerId)?.state, fixture.expected.stateAfterRevocation);
  manager.handleAiSessionTimelineItem({
    sessionId: fixture.source.id,
    item: { type: "ai-message", id: "msg_after_revoke", turnId: "turn_three", text: "ignored body" },
    generatedAt: new Date(createdAt + 5_000).toISOString(),
  });
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(executed.length, fixture.expected.executions);
  manager.stop();
});

test("session trigger manager replays a due schedule occurrence and keeps interval alignment", async () => {
  const paths = temporaryTriggerPaths();
  const store = new SessionTriggerStore(paths, { instanceId: "inst_test" });
  const { trigger } = store.createSessionTrigger({
    name: "Anchored schedule",
    source: { type: "schedule", scheduleKind: "interval", intervalMs: 5_000 },
    action: triggerAction,
    target: triggerTarget("session-a"),
  });
  const anchor = Date.parse(trigger.scheduleAnchorAt) - 6_000;
  const due = Date.now() - 500;
  store.updateSessionTrigger(trigger.sessionTriggerId, {
    scheduleAnchorAt: new Date(anchor).toISOString(),
    nextRunAt: new Date(due).toISOString(),
  });
  const executed = [];
  const manager = new SessionTriggerManager(
    store,
    {
      execute: async (event) => {
        executed.push(event);
        const timestamp = new Date().toISOString();
        return {
          trigger: event.trigger,
          run: {
            runId: "run_schedule",
            sessionTriggerId: event.trigger.sessionTriggerId,
            instanceId: "inst_test",
            eventType: event.eventType,
            status: "completed",
            target: event.trigger.target,
            promptPreview: "Anchored",
            startedAt: timestamp,
            completedAt: timestamp,
          },
        };
      },
    },
    { triggersDir: paths.triggersDir },
    () => {},
    "inst_test",
  );
  manager.start();
  markAuthorityReady(manager);
  await new Promise((resolve, reject) => {
    const deadline = Date.now() + 2_000;
    const check = () => {
      if (executed.length) return resolve();
      if (Date.now() >= deadline) return reject(new Error("schedule replay timed out"));
      setTimeout(check, 10);
    };
    check();
  });
  assert.equal(executed.length, 1);
  const next = Date.parse(store.getSessionTrigger(trigger.sessionTriggerId).nextRunAt);
  assert.ok(next > Date.now());
  assert.equal((next - anchor) % 5_000, 0);
  manager.stop();
});

test("one-shot session schedules replay after restart, execute once, and never schedule again", async () => {
  const paths = temporaryTriggerPaths();
  const store = new SessionTriggerStore(paths, { instanceId: "inst_test" });
  const at = new Date(Date.now() - 1_000).toISOString();
  const { trigger } = store.createSessionTrigger({
    name: "One-shot reminder",
    source: { type: "schedule", scheduleKind: "once", at },
    action: triggerAction,
    target: triggerTarget("session-a"),
    maxRuns: 1,
  });
  assert.equal(trigger.nextRunAt, at);

  const executed = [];
  const executor = {
    execute: async (event) => {
      executed.push(event);
      const reservation = store.reserveRun({ sessionTriggerId: event.trigger.sessionTriggerId, eventType: "schedule" });
      const settled = store.settleRun({ runId: reservation.run.runId, status: "completed" });
      return { trigger: settled.trigger, run: settled.run };
    },
  };
  const createManager = () => new SessionTriggerManager(store, executor, { triggersDir: paths.triggersDir }, () => {}, "inst_test");
  const first = createManager();
  first.start();
  markAuthorityReady(first);
  await new Promise((resolve, reject) => {
    const deadline = Date.now() + 2_000;
    const check = () => {
      if (executed.length) return resolve();
      if (Date.now() >= deadline) return reject(new Error("one-shot schedule replay timed out"));
      setTimeout(check, 10);
    };
    check();
  });
  first.stop();
  assert.equal(executed.length, 1);
  assert.equal(store.getSessionTrigger(trigger.sessionTriggerId), undefined);

  const second = createManager();
  second.start();
  await new Promise((resolve) => setTimeout(resolve, 100));
  second.stop();
  assert.equal(executed.length, 1);
});

test("session trigger propagation preserves identity and lifecycle while protecting forked copies", () => {
  const paths = temporaryTriggerPaths();
  const store = new SessionTriggerStore(paths, { instanceId: "inst_test" });
  const { template } = store.saveTemplate({ name: "Propagate", source: triggerSource, action: triggerAction });
  const applied = store.applyTemplate({
    templateId: template.templateId,
    target: triggerTarget("session-a"),
    maxRuns: 5,
    expiresAt: "2030-01-01T00:00:00.000Z",
  }).trigger;
  store.reserveRun({ sessionTriggerId: applied.sessionTriggerId, eventType: "schedule" });
  store.settleRun({ runId: store.list().runs[0].runId, status: "completed" });
  const edited = store.saveTemplate({
    templateId: template.templateId,
    name: "Propagate v2",
    source: { type: "schedule", scheduleKind: "interval", intervalMs: 120_000 },
    action: { promptTemplate: "Updated {{trigger.name}}" },
  }).template;

  const propagated = store.propagateTemplate(template.templateId, {
    source: edited.source,
    action: edited.action,
    policy: edited.policy,
    definitionHash: edited.definitionHash,
    templateName: edited.name,
    items: [{ sessionId: "session-a", sessionTriggerId: applied.sessionTriggerId }],
  });
  assert.equal(propagated.results[0].updated, true);
  const updated = store.getSessionTrigger(applied.sessionTriggerId);
  assert.equal(updated.sessionTriggerId, applied.sessionTriggerId);
  assert.equal(updated.sourceRef, undefined);
  assert.equal(updated.maxRuns, 5);
  assert.equal(updated.runsAccepted, 1);
  assert.equal(updated.expiresAt, applied.expiresAt);
  assert.equal(updated.templateRef.appliedHash, edited.definitionHash);
  assert.equal(updated.definitionHash, edited.definitionHash);

  store.updateSessionTrigger(applied.sessionTriggerId, { action: { promptTemplate: "Local edit" } });
  const forked = store.propagateTemplate(template.templateId, {
    source: edited.source,
    action: edited.action,
    policy: edited.policy,
    definitionHash: edited.definitionHash,
    items: [{ sessionId: "session-a", sessionTriggerId: applied.sessionTriggerId }],
  });
  assert.equal(forked.results[0].updated, false);
  assert.equal(forked.results[0].forked, true);
  assert.equal(forked.results[0].error.code, "TRIGGER_SESSION_TRIGGER_FORKED");
});

test("session trigger propagation keeps a source reference only while the source stays an AI session", () => {
  const paths = temporaryTriggerPaths();
  const store = new SessionTriggerStore(paths, { instanceId: "inst_test" });
  const aiSource = { type: "ai-session", agent: "codex", statuses: ["idle"] };
  const { template } = store.saveTemplate({ name: "Source", source: aiSource, action: triggerAction });
  const applied = store.applyTemplate({
    templateId: template.templateId,
    target: triggerTarget("session-a"),
    sourceRef: { instanceId: "inst_test", sessionId: "session-b" },
  }).trigger;

  const narrowed = store.saveTemplate({
    templateId: template.templateId,
    name: "Source",
    source: { ...aiSource, statuses: ["running"] },
    action: triggerAction,
  }).template;
  store.propagateTemplate(template.templateId, {
    source: narrowed.source,
    action: narrowed.action,
    policy: narrowed.policy,
    definitionHash: narrowed.definitionHash,
    items: [{ sessionId: "session-a", sessionTriggerId: applied.sessionTriggerId }],
  });
  assert.deepEqual(store.getSessionTrigger(applied.sessionTriggerId).sourceRef, {
    instanceId: "inst_test",
    sessionId: "session-b",
  });

  const replaced = store.saveTemplate({
    templateId: template.templateId,
    name: "Source",
    source: triggerSource,
    action: triggerAction,
  }).template;
  store.propagateTemplate(template.templateId, {
    source: replaced.source,
    action: replaced.action,
    policy: replaced.policy,
    definitionHash: replaced.definitionHash,
    items: [{ sessionId: "session-a", sessionTriggerId: applied.sessionTriggerId }],
  });
  assert.equal(store.getSessionTrigger(applied.sessionTriggerId).sourceRef, undefined);
});

test("session file watchers deliver repeated changes to the same file from a workspace-relative root", async (context) => {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "task-handoff-file-trigger-workspace-"));
  const paths = temporaryTriggerPaths();
  const previousWorkspace = process.env.TASK_HANDOFF_WORKSPACE;
  process.env.TASK_HANDOFF_WORKSPACE = workspace;
  const store = new SessionTriggerStore(paths, { instanceId: "inst_test", workspaceRoot: workspace });
  const executor = new SessionTriggerExecutor(store, createDispatchController({
    onStart(input) {
      return {
        provider: "test",
        action: "send",
        session: { turns: [{ userMessages: [{ id: input.messageId }] }] },
      };
    },
  }), { workspaceRoot: workspace });
  const manager = new SessionTriggerManager(store, executor, paths, undefined, "inst_test");
  context.after(() => {
    manager.stop();
    if (previousWorkspace === undefined) delete process.env.TASK_HANDOFF_WORKSPACE;
    else process.env.TASK_HANDOFF_WORKSPACE = previousWorkspace;
    fs.rmSync(workspace, { recursive: true, force: true });
    fs.rmSync(paths.triggersDir, { recursive: true, force: true });
  });

  fs.mkdirSync(path.join(workspace, "watched"));
  const { trigger } = store.createSessionTrigger({
    name: "Watch result",
    source: { type: "file-change", roots: ["watched"], globs: ["watched/result.txt"], debounceMs: 100 },
    action: { promptTemplate: "{{event.summary}}" },
    target: triggerTarget("session-a"),
  });
  manager.start();
  markAuthorityReady(manager);
  const watchState = manager.watches.get(trigger.sessionTriggerId);
  assert.ok(watchState, "the relative root should resolve inside the workspace");
  await once(watchState.watcher, "ready");

  const file = path.join(workspace, "watched/result.txt");
  const changes = [() => fs.writeFileSync(file, "created"), () => fs.appendFileSync(file, " changed"), () => fs.unlinkSync(file)];
  for (const [index, change] of changes.entries()) {
    change();
    await waitFor(() => store.list().runs.filter((run) => run.status === "completed").length === index + 1, `file change ${index + 1} did not run`);
  }
  const runs = store.list().runs;
  assert.equal(new Set(runs.map((run) => run.delivery.messageId)).size, 3);
  assert.ok(runs.every((run) => run.eventType === "file-change" && run.eventSummary === "Changed files:\nwatched/result.txt"));
});

test("script triggers run once immediately after creation", async () => {
  const { workspace, paths } = scriptWorkspace("#!/bin/sh\nprintf 'hello from script\\n'\n");
  const store = new SessionTriggerStore(paths, { instanceId: "inst_test", workspaceRoot: workspace });
  const { trigger } = store.createSessionTrigger({
    name: "Release check",
    source: { type: "script", path: "run.sh", args: [] },
    action: { promptTemplate: "Result: {{event.summary}}" },
    target: triggerTarget("session-a"),
    lifecycle: "temporary",
  });
  assert.equal(trigger.state, "active");
  const controller = createDispatchController();
  const executor = new SessionTriggerExecutor(store, controller, { workspaceRoot: workspace });
  const manager = new SessionTriggerManager(store, executor, { triggersDir: paths.triggersDir }, () => {}, "inst_test");
  manager.start();
  markAuthorityReady(manager);
  await waitFor(() => controller.calls.length === 1, "script trigger did not run after creation");
  const sentMessage = controller.calls[0].input;
  assert.match(sentMessage.message, /Script exited with code 0/);
  assert.match(sentMessage.message, /hello from script/);
  assert.equal(sentMessage.trigger?.name, "Release check");
  assert.equal(sentMessage.trigger?.triggerId, trigger.sessionTriggerId);
  assert.equal(sentMessage.trigger?.sourceType, "script");
  assert.match(sentMessage.trigger?.eventSummary ?? "", /Script exited with code 0/);
  assert.match(sentMessage.trigger?.eventSummary ?? "", /hello from script/);
  const current = store.getSessionTrigger(trigger.sessionTriggerId);
  assert.equal(current.runsAccepted, 1);
  assert.equal(current.state, "active");
  const run = store.list().runs.find((entry) => entry.sessionTriggerId === trigger.sessionTriggerId);
  assert.equal(run.eventType, "script");
  assert.equal(run.status, "completed");

  const edited = store.patchSessionTrigger(trigger.sessionTriggerId, {
    name: "Edited release check",
    source: { type: "script", path: "run.sh", args: ["edited"] },
    action: { promptTemplate: "Edited result: {{event.summary}}" },
  });
  assert.equal(edited.updated, true);
  manager.restart();
  await new Promise((resolve) => setTimeout(resolve, 150));
  assert.equal(controller.calls.length, 1);
  assert.equal(store.getSessionTrigger(trigger.sessionTriggerId).runsAccepted, 1);
  manager.stop();
});

test("instance-lifetime scripts stop silently and relaunch after reopening persisted rules", { skip: process.platform === "win32" }, async (context) => {
  const { workspace, paths } = scriptWorkspace("#!/bin/sh\necho $$ >> launches\nwhile [ ! -f finish ]; do sleep 0.05; done\nprintf 'natural exit\\n'\n");
  const launched = () => {
    const marker = path.join(workspace, "launches");
    return fs.existsSync(marker) ? fs.readFileSync(marker, "utf8").trim().split("\n").filter(Boolean).map(Number) : [];
  };
  const sent = [];
  const runtimes = [];
  const createRuntime = () => {
    const store = new SessionTriggerStore(paths, { instanceId: "inst_test", workspaceRoot: workspace });
    const executor = new SessionTriggerExecutor(store, createDispatchController({
      onStart(input) {
        sent.push(input.message);
        return { action: "send", session: { turns: [{ userMessages: [{ id: input.messageId }] }] } };
      },
    }), { workspaceRoot: workspace });
    const manager = new SessionTriggerManager(store, executor, paths, () => {}, "inst_test");
    const close = async () => {
      executor.beginDrain();
      manager.stop();
      await executor.waitForScriptsToStop();
    };
    runtimes.push(close);
    return { store, manager, close };
  };
  context.after(async () => {
    await Promise.all(runtimes.map((close) => close()));
    fs.rmSync(workspace, { recursive: true, force: true });
  });

  const first = createRuntime();
  const { trigger } = first.store.createSessionTrigger({
    name: "Follow instance",
    source: { type: "script", path: "run.sh", args: [], runWithInstance: true },
    action: { promptTemplate: "Result: {{event.summary}}" },
    target: triggerTarget("session-a"),
    lifecycle: "temporary",
    maxRuns: 3,
  });
  first.manager.start();
  markAuthorityReady(first.manager);
  await waitFor(() => launched().length === 1, "first runtime must launch the script");
  first.manager.restart();
  await first.close();
  assert.throws(() => process.kill(launched()[0], 0), { code: "ESRCH" });
  assert.equal(launched().length, 1);
  assert.equal(first.store.getSessionTrigger(trigger.sessionTriggerId).runsAccepted, 0);
  assert.deepEqual(sent, []);

  const second = createRuntime();
  second.manager.start();
  markAuthorityReady(second.manager);
  await waitFor(() => launched().length === 2, "second runtime must relaunch the script");
  fs.writeFileSync(path.join(workspace, "finish"), "");
  await waitFor(() => second.store.list().runs.some((run) => run.status === "completed"), "natural exit must deliver the action");
  second.manager.restart();
  await new Promise((resolve) => setTimeout(resolve, 150));
  assert.equal(launched().length, 2);
  assert.equal(sent.length, 1);
  assert.match(sent[0], /natural exit/);

  await second.close();
  const third = createRuntime();
  third.manager.start();
  markAuthorityReady(third.manager);
  await waitFor(() => third.store.getSessionTrigger(trigger.sessionTriggerId)?.runsAccepted === 2, "the next runtime must launch even after a prior natural exit");
  assert.equal(launched().length, 3);
});

test("script exit code 2 completes silently and is not rerun", async () => {
  const { workspace, paths } = scriptWorkspace("#!/bin/sh\necho silent output >&2\nexit 2\n");
  const store = new SessionTriggerStore(paths, { instanceId: "inst_test", workspaceRoot: workspace });
  const sent = [];
  const executor = new SessionTriggerExecutor(store, createDispatchController({
    onStart(input) {
      sent.push(input.message);
      return { provider: "test", action: "send", session: { turns: [{ userMessages: [{ id: input.messageId }] }] } };
    },
  }), { workspaceRoot: workspace });
  const manager = new SessionTriggerManager(store, executor, { triggersDir: paths.triggersDir }, () => {}, "inst_test");
  const { trigger } = store.createSessionTrigger({
    name: "Silent",
    source: { type: "script", path: "run.sh", args: [] },
    action: { promptTemplate: "{{event.summary}}" },
    target: triggerTarget("session-a"),
    lifecycle: "temporary",
  });
  manager.start();
  markAuthorityReady(manager);
  await waitFor(
    () => store.list().runs.some((run) => run.status === "skipped"),
    "silent script did not settle",
  );
  assert.deepEqual(sent, []);
  const current = store.getSessionTrigger(trigger.sessionTriggerId);
  assert.equal(current.runsAccepted, 1);
  const run = store.list().runs.find((entry) => entry.sessionTriggerId === trigger.sessionTriggerId);
  assert.equal(run.status, "skipped");
  assert.match(run.error, /code 2/);
  assert.equal(run.delivery?.state, "none");
  assert.equal(run.delivery?.messageId, undefined);

  manager.restart();
  await new Promise((resolve) => setTimeout(resolve, 200));
  assert.deepEqual(sent, []);
  assert.equal(store.list().runs.filter((entry) => entry.sessionTriggerId === trigger.sessionTriggerId).length, 1);
  manager.stop();
});

test("script failures notify the session and still settle the run as failed", async () => {
  const nonZero = scriptWorkspace("#!/bin/sh\necho failed output >&2\nexit 7\n");
  const store = new SessionTriggerStore(nonZero.paths, { instanceId: "inst_test", workspaceRoot: nonZero.workspace });
  const sent = [];
  const executor = new SessionTriggerExecutor(store, createDispatchController({
    onStart(input) {
      sent.push(input.message);
      return { provider: "test", action: "send", session: { turns: [{ userMessages: [{ id: input.messageId }] }] } };
    },
  }), { workspaceRoot: nonZero.workspace });
  const manager = new SessionTriggerManager(store, executor, { triggersDir: nonZero.paths.triggersDir }, () => {}, "inst_test");
  store.createSessionTrigger({
    name: "Non-zero",
    source: { type: "script", path: "run.sh", args: [] },
    action: { promptTemplate: "{{event.summary}}" },
    target: triggerTarget("session-a"),
    lifecycle: "temporary",
    state: "active",
  });
  manager.start();
  markAuthorityReady(manager);
  await waitFor(() => sent.length === 1, "non-zero script did not deliver");
  assert.match(sent[0], /Script exited with code 7/);
  assert.match(sent[0], /failed output/);
  const failed = store.list().runs.find((run) => run.sessionTriggerId === store.list().sessionTriggers[0].sessionTriggerId);
  assert.equal(failed.status, "failed");
  assert.match(failed.error, /code 7/);
  assert.equal(failed.delivery?.state, "written");
  manager.stop();

  const timeout = scriptWorkspace("#!/bin/sh\nsleep 30\n");
  const timeoutStore = new SessionTriggerStore(timeout.paths, { instanceId: "inst_test", workspaceRoot: timeout.workspace });
  const timeoutSent = [];
  const timeoutExecutor = new SessionTriggerExecutor(timeoutStore, createDispatchController({
    onStart(input) {
      timeoutSent.push(input.message);
      return { provider: "test", action: "send", session: { turns: [{ userMessages: [{ id: input.messageId }] }] } };
    },
  }), { workspaceRoot: timeout.workspace });
  const timeoutManager = new SessionTriggerManager(timeoutStore, timeoutExecutor, { triggersDir: timeout.paths.triggersDir }, () => {}, "inst_test");
  timeoutStore.createSessionTrigger({
    name: "Timeout",
    source: { type: "script", path: "run.sh", args: [], timeoutMs: 1_000 },
    action: { promptTemplate: "{{event.summary}}" },
    target: triggerTarget("session-a"),
    lifecycle: "temporary",
    state: "active",
  });
  timeoutManager.start();
  markAuthorityReady(timeoutManager);
  await waitFor(
    () => timeoutStore.list().runs.some((run) => run.status === "failed") && timeoutSent.length === 1,
    "timed-out script did not notify and settle",
    6_000,
  );
  const timeoutFailed = timeoutStore.list().runs.find((run) => run.status === "failed");
  assert.match(timeoutFailed.error, /timed out/);
  assert.match(timeoutSent[0], /Script failed before triggering/);
  assert.match(timeoutSent[0], /timed out/);
  timeoutManager.stop();

  const startFailure = scriptWorkspace("#!/bin/sh\nexit 0\n");
  fs.chmodSync(startFailure.scriptPath, 0o644);
  const startFailureStore = new SessionTriggerStore(startFailure.paths, { instanceId: "inst_test", workspaceRoot: startFailure.workspace });
  const startFailureSent = [];
  const startFailureExecutor = new SessionTriggerExecutor(startFailureStore, createDispatchController({
    onStart(input) {
      startFailureSent.push(input.message);
      return { provider: "test", action: "send", session: { turns: [{ userMessages: [{ id: input.messageId }] }] } };
    },
  }), { workspaceRoot: startFailure.workspace });
  const startFailureManager = new SessionTriggerManager(startFailureStore, startFailureExecutor, { triggersDir: startFailure.paths.triggersDir }, () => {}, "inst_test");
  startFailureStore.createSessionTrigger({
    name: "Non-executable script",
    source: { type: "script", path: "run.sh", args: [] },
    action: { promptTemplate: "{{event.summary}}" },
    target: triggerTarget("session-a"),
    lifecycle: "temporary",
    state: "active",
  });
  startFailureManager.start();
  markAuthorityReady(startFailureManager);
  await waitFor(
    () => startFailureStore.list().runs.some((run) => run.status === "failed") && startFailureSent.length === 1,
    "start-failed script did not notify and settle",
  );
  assert.match(startFailureSent[0], /could not be started/);
  startFailureManager.stop();
});

test("cancelling a session trigger kills its script process tree", async () => {
  const { workspace, paths } = scriptWorkspace("#!/bin/sh\nsleep 30\n");
  const store = new SessionTriggerStore(paths, { instanceId: "inst_test", workspaceRoot: workspace });
  const executor = new SessionTriggerExecutor(store, createDispatchController({
    onStart() {
      throw new Error("cancelled script must not deliver");
    },
  }), { workspaceRoot: workspace });
  const manager = new SessionTriggerManager(store, executor, { triggersDir: paths.triggersDir }, () => {}, "inst_test");
  const { trigger } = store.createSessionTrigger({
    name: "Cancel me",
    source: { type: "script", path: "run.sh", args: [] },
    action: { promptTemplate: "{{event.summary}}" },
    target: triggerTarget("session-a"),
    lifecycle: "temporary",
    state: "active",
  });
  manager.start();
  markAuthorityReady(manager);
  await waitFor(() => executor.scriptRuntimeSnapshot(trigger.sessionTriggerId)?.status === "running", "script did not start");
  const startedAt = Date.now();
  store.cancelSessionTrigger(trigger.sessionTriggerId);
  manager.restart();
  await waitFor(() => store.getSessionTrigger(trigger.sessionTriggerId) === undefined, "cancelled script did not settle", 5_000);
  assert.ok(Date.now() - startedAt < 5_000);
  manager.stop();
});

test("temporary script definitions preserve the ordered argument array without aggregating", () => {
  const { workspace, paths } = scriptWorkspace("#!/bin/sh\nexit 0\n");
  const store = new SessionTriggerStore(paths, { instanceId: "inst_test", workspaceRoot: workspace });
  const create = (args) => store.createSessionTrigger({
    name: "Args",
    source: { type: "script", path: "./run.sh", args },
    action: triggerAction,
    target: triggerTarget("session-a"),
    lifecycle: "temporary",
  });
  const first = create(["alpha", "", "a b", "a b"]);
  const same = create(["alpha", "", "a b", "a b"]);
  assert.equal(first.created, true);
  assert.equal(same.created, true);
  assert.notEqual(same.trigger.sessionTriggerId, first.trigger.sessionTriggerId);
  const reordered = create(["", "alpha", "a b", "a b"]);
  assert.equal(reordered.created, true);
  assert.equal(store.list().sessionTriggers.length, 3);
});

test("restart never reruns a script whose result is unknown", async () => {
  const { workspace, paths } = scriptWorkspace("#!/bin/sh\necho rerun >> marker.txt\n");
  const store = new SessionTriggerStore(paths, { instanceId: "inst_test", workspaceRoot: workspace });
  const { trigger } = store.createSessionTrigger({
    name: "Unknown",
    source: { type: "script", path: "run.sh", args: [] },
    action: triggerAction,
    target: triggerTarget("session-a"),
    lifecycle: "temporary",
    state: "active",
  });
  const reservation = store.reserveRun({ sessionTriggerId: trigger.sessionTriggerId, eventType: "script" });
  store.startRun(reservation.run.runId);
  const reopened = new SessionTriggerStore(paths, { instanceId: "inst_test", workspaceRoot: workspace });
  reopened.recoverInterruptedRuns();
  const sent = [];
  const executor = new SessionTriggerExecutor(reopened, {
    async sendMessage(sessionId, input) {
      sent.push(input.message);
      return { provider: "test", action: "send", session: { turns: [{ userMessages: [{ id: input.messageId }] }] } };
    },
  }, { workspaceRoot: workspace });
  const manager = new SessionTriggerManager(reopened, executor, { triggersDir: paths.triggersDir }, () => {}, "inst_test");
  manager.start();
  await new Promise((resolve) => setTimeout(resolve, 250));
  assert.deepEqual(sent, []);
  assert.equal(reopened.getSessionTrigger(trigger.sessionTriggerId).runsAccepted, 1);
  assert.equal(fs.existsSync(path.join(workspace, "marker.txt")), false);
  manager.stop();
});

test("legacy trigger index migration and v1 projection retain templates while hiding temporary tasks", () => {
  const legacy = {
    schemaVersion: 1,
    configs: [{
      configHash: "trg_legacy_hash_0001",
      name: "Legacy",
      source: triggerSource,
      action: triggerAction,
      policy: { maxConcurrentRuns: 1, whenBusy: "skip" },
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    }],
    deployments: [{
      configHash: "trg_legacy_hash_0001",
      deploymentId: "legacy-deployment",
      instanceId: "inst_test",
      origin: "control-plane",
      enabled: true,
      target: triggerTarget("session-a"),
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    }],
    runtime: [{
      configHash: "trg_legacy_hash_0001",
      deploymentId: "legacy-deployment",
      instanceId: "inst_test",
      status: "idle",
      runCount: 2,
      skippedCount: 1,
    }],
    recentRuns: [{
      id: "legacy-run",
      configHash: "trg_legacy_hash_0001",
      deploymentId: "legacy-deployment",
      instanceId: "inst_test",
      eventType: "schedule",
      status: "completed",
      target: triggerTarget("session-a"),
      promptPreview: "Legacy prompt",
      startedAt: "2026-01-01T00:00:00.000Z",
      completedAt: "2026-01-01T00:01:00.000Z",
    }],
  };
  const migrated = migrateLegacyTriggerIndex(legacy, "inst_test");
  assert.equal(migrated.templates.length, 1);
  assert.equal(migrated.sessionTriggers.length, 1);
  assert.equal(migrated.sessionTriggers[0].runsAccepted, 2);
  assert.equal(migrated.sessionTriggers[0].templateRef.appliedHash, "trg_legacy_hash_0001");
  assert.equal(migrated.runs.length, 1);

  const temporary = {
    ...migrated.sessionTriggers[0],
    sessionTriggerId: "stg_temporary",
    lifecycle: "temporary",
    templateRef: undefined,
    target: triggerTarget("session-a"),
    name: "Temporary",
  };
  const projected = projectTriggerV1Index({ ...migrated, sessionTriggers: [...migrated.sessionTriggers, temporary] }, "inst_test");
  assert.equal(projected.revision, migrated.revision);
  assert.equal(projected.configs.length, 1);
  assert.equal(projected.deployments.length, 1);
  assert.equal(projected.deployments[0].deploymentId, migrated.sessionTriggers[0].sessionTriggerId);
  assert.equal(projected.runtime[0].runCount, 2);
  assert.deepEqual(projected.activeSessionTriggerSessionIds, ["session-a"]);
});

test("v1 rollback keeps the legacy index readable and isolates v2-only triggers", () => {
  const paths = temporaryTriggerPaths();
  const legacy = new TriggerStore(paths);
  const created = legacy.create({
    name: "Legacy rollback trigger",
    source: triggerSource,
    action: triggerAction,
    deployment: { target: triggerTarget("session-a") },
  });
  const legacyBytes = fs.readFileSync(paths.legacyPath, "utf8");

  const store = new SessionTriggerStore(paths, {
    instanceId: "inst_test",
    legacyIndex: () => legacy.list(),
    legacyPath: paths.legacyPath,
  });
  assert.equal(fs.existsSync(paths.legacyPath), true);
  assert.equal(fs.existsSync(path.join(paths.triggersDir, "index.v1-migrated.json")), true);
  assert.equal(fs.readFileSync(paths.legacyPath, "utf8"), legacyBytes);
  const temporary = store.createSessionTrigger({
    name: "V2 temporary",
    source: { type: "schedule", scheduleKind: "interval", intervalMs: 30_000 },
    action: triggerAction,
    target: triggerTarget("session-a"),
    lifecycle: "temporary",
  }).trigger;

  const rolledBack = new TriggerStore(paths);
  const readable = rolledBack.list();
  assert.deepEqual(readable.configs.map((entry) => entry.configHash), [created.config.configHash]);
  assert.equal(readable.deployments[0].deploymentId, created.deployment.deploymentId);
  assert.equal(rolledBack.get(temporary.definitionHash)?.config, undefined);

  const projected = projectTriggerV1Index(store.list(), "inst_test");
  assert.equal(projected.configs.some((entry) => entry.configHash === temporary.definitionHash), false);
  assert.equal(projected.deployments.some((entry) => entry.deploymentId === temporary.sessionTriggerId), false);
  assert.deepEqual(projected.activeSessionTriggerSessionIds, ["session-a"]);
});

test("v1 presence projection marks sessions with active session triggers only", () => {
  const paths = temporaryTriggerPaths();
  const store = new SessionTriggerStore(paths, { instanceId: "inst_test" });
  const { template } = store.saveTemplate({ name: "Presence", source: triggerSource, action: triggerAction });
  store.applyTemplate({ templateId: template.templateId, target: triggerTarget("session-active") });
  store.createSessionTrigger({
    name: "Temporary active",
    source: triggerSource,
    action: triggerAction,
    target: triggerTarget("session-active"),
  });
  const paused = store.createSessionTrigger({
    name: "Paused",
    source: triggerSource,
    action: triggerAction,
    target: triggerTarget("session-paused"),
  }).trigger;
  store.updateSessionTrigger(paused.sessionTriggerId, { state: "paused" });
  const exhausted = store.createSessionTrigger({
    name: "Exhausted",
    source: triggerSource,
    action: triggerAction,
    target: triggerTarget("session-exhausted"),
    maxRuns: 1,
  }).trigger;
  store.updateSessionTrigger(exhausted.sessionTriggerId, { state: "exhausted" });

  const projected = projectTriggerV1Index(store.list(), "inst_test");
  assert.deepEqual(projected.activeSessionTriggerSessionIds, ["session-active"]);
});

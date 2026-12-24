import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import type { AiSessionStatus } from "@task-handoff/protocol/ai-sessions";
import { TriggerPolicyInputSchema, type TriggerSourceRef, type TriggerSourceV2 } from "@task-handoff/protocol/triggers";
import { SessionTriggerStore } from "../src/triggers/session-trigger-store.ts";
import { SessionTriggerAgentToolService } from "../src/web/session-trigger-agent-tools.ts";
import { SESSION_TRIGGER_AGENT_TOOL_DESCRIPTIONS } from "@task-handoff/protocol/session-trigger-agent-tools";

function paths() {
  const triggersDir = fs.mkdtempSync(path.join(os.tmpdir(), "task-handoff-session-trigger-tools-"));
  return {
    configPath: path.join(triggersDir, "config.json"),
    dataDir: triggersDir,
    appCatalogDir: path.join(triggersDir, "app-catalog"),
    appSessionsDir: path.join(triggersDir, "app-sessions"),
    triggersDir,
    runtimeDir: path.join(triggersDir, "runtime"),
    eventsDir: path.join(triggersDir, "events"),
    artifactDir: path.join(triggersDir, "artifacts"),
    logDir: path.join(triggersDir, "logs"),
    webTokenPath: path.join(triggersDir, "web-token"),
  };
}

function session(id: string, storyId?: string): AiSessionStatus {
  return { id, agent: "codex", storyId } as AiSessionStatus;
}

function fixture(
  supportsLiveMessageEvents = true,
  authorizeCrossInstanceSource?: (input: {
    sessionId: string;
    source: TriggerSourceV2;
    sourceRef: TriggerSourceRef;
  }) => Promise<void> | void,
  scriptRuntimeSnapshot?: (sessionTriggerId: string) => {
    revision: number;
    status: "starting" | "running" | "stopped" | "error";
    lastOutputLine?: string;
  } | undefined,
) {
  const store = new SessionTriggerStore(paths(), { instanceId: "inst_test" });
  const sessions = new Map([
    ["session-a", session("session-a", "story-1")],
    ["session-b", session("session-b", "story-1")],
    ["session-c", session("session-c", "story-2")],
    ["session-private", session("session-private")],
  ]);
  const changes: string[] = [];
  const service = new SessionTriggerAgentToolService({
    store,
    resolveSessionById: (sessionId) => sessions.get(sessionId),
    supportsLiveMessageEvents: () => supportsLiveMessageEvents,
    scriptRuntimeSnapshot,
    authorizeCrossInstanceSource,
    onChanged: (trigger, change) => changes.push(`${change}:${trigger.target.aiSessionId}`),
  });
  return { store, service, changes };
}

const schedule = { type: "schedule", scheduleKind: "interval", intervalMs: 60_000 } as const;
const action = { promptTemplate: "Continue {{trigger.name}}" };

test("session trigger tools scope reads and writes to the trusted current session", async () => {
  const { store, service, changes } = fixture();
  const other = store.createSessionTrigger({
    name: "Other Session",
    source: schedule,
    action,
    target: { type: "ai-session", aiSessionId: "session-b" },
  });
  const current = session("session-a", "story-1");
  for (const [field, value] of Object.entries({
    target: { type: "ai-session", aiSessionId: "session-b" },
    providerSessionId: "forged-provider-session",
    sessionId: "session-b",
    instanceId: "inst_forged",
    clientRequestId: "forged-request",
  })) {
    await assert.rejects(() => service.set(current, {
      name: "Forged identity",
      source: schedule,
      action,
      [field]: value,
    }, "forged-identity"), (error) => error.code === "TRIGGER_TOOL_IDENTITY_FORBIDDEN");
  }
  assert.equal(store.list().sessionTriggers.length, 1);

  const result = await service.set(current, {
    name: "Current Session",
    source: { type: "ai-session", statuses: ["idle"] },
    action,
    maxRuns: 3,
  }, "call-1");

  assert.equal(result.created, true);
  assert.equal(result.settled, false);
  const snapshot = service.list(current);
  assert.equal("snapshot" in result, false);
  assert.equal(result.revision, snapshot.revision);
  assert.equal(snapshot.sessionId, "session-a");
  assert.deepEqual(snapshot.triggers.map((trigger) => trigger.target.aiSessionId), ["session-a"]);
  assert.deepEqual(snapshot.triggers[0].sourceRef, { instanceId: "inst_test", sessionId: "session-a" });
  assert.equal(snapshot.triggers[0].maxRuns, 3);
  assert.notEqual(snapshot.triggers[0].sessionTriggerId, other.trigger.sessionTriggerId);
  assert.deepEqual(service.list(session("session-a", "story-1")).triggers.map((trigger) => trigger.name), ["Current Session"]);
  assert.deepEqual(changes, ["created:session-a"]);
});

test("session trigger tools reject sourceRef for non-session sources", async () => {
  const { store, service } = fixture();
  await assert.rejects(() => service.set(session("session-a", "story-1"), {
    name: "Invalid source binding",
    source: schedule,
    action,
    sourceRef: { instanceId: "inst_test", sessionId: "session-b" },
  }, "invalid-source-ref"), (error) => error.code === "TRIGGER_SOURCE_UNSUPPORTED");
  assert.equal(store.list().sessionTriggers.length, 0);
});

test("session trigger tools reject live message sources without provider support", async () => {
  const { store, service } = fixture(false);
  await assert.rejects(() => service.set(session("session-a", "story-1"), {
    name: "Unsupported reply watcher",
    source: { type: "ai-session", events: ["message"] },
    action,
    sourceRef: { instanceId: "inst_test", sessionId: "session-b" },
  }, "unsupported-message-events"), (error) => error.code === "TRIGGER_SOURCE_MESSAGE_EVENTS_UNSUPPORTED");
  assert.equal(store.list().sessionTriggers.length, 0);
});

test("new inline MCP script triggers default to running with the instance and accept an explicit opt-out", async () => {
  const { service } = fixture();
  const result = await service.set(session("session-a", "story-1"), {
    name: "Observe the instance",
    source: { type: "script", path: "run.sh" },
    action,
  }, "script-tool-call");

  assert.equal(result.created, true);
  const current = session("session-a", "story-1");
  const [script] = service.list(current).triggers;
  assert.equal(script.source.type, "script");
  assert.equal(script.source.type === "script" && script.source.runWithInstance, true);
  assert.equal(script.state, "active");
  const once = await service.set(session("session-a", "story-1"), {
    name: "Run once",
    source: { type: "script", path: "run.sh", args: ["once"], runWithInstance: false },
    action,
  }, "one-shot-script-tool-call");
  const oneShot = service.list(current).triggers.find((trigger) => trigger.sessionTriggerId === once.sessionTriggerId);
  assert.equal(oneShot?.source.type === "script" && oneShot.source.runWithInstance, false);
});

test("MCP can change the busy policy to Steer while preserving the compatibility field", async () => {
  const { service } = fixture();
  const current = session("session-a", "story-1");
  const { sessionTriggerId } = await service.set(current, {
    name: "Adjust", source: schedule, action,
    policy: { whenBusy: "queue", cooldownMs: 3000, maxConcurrentRuns: 2 },
  }, "create-steer-test");
  for (const whenBusy of ["steer", "skip", "queue"]) {
    const result = await service.set(current, { sessionTriggerId, policy: { whenBusy } }, `adjust-${whenBusy}`);
    assert.equal(result.updated, true);
    const snapshot = service.list(current);
    assert.equal(result.revision, snapshot.revision);
    assert.deepEqual(snapshot.triggers[0].policy, { whenBusy, cooldownMs: 3000, maxConcurrentRuns: 2 });
  }
});

test("set_session_trigger describes target-session busy semantics without trigger queueing", () => {
  assert.match(SESSION_TRIGGER_AGENT_TOOL_DESCRIPTIONS.set_session_trigger, /policy\.whenBusy/);
  const description = TriggerPolicyInputSchema.shape.whenBusy.unwrap().description!;
  assert.match(description, /target is running or waiting/);
  assert.match(description, /queue merges one pending event/);
  assert.match(description, /never writes to the AI Session message queue/);
  assert.match(description, /fails without fallback/);
  assert.doesNotMatch(description, /concurrency limits|execution slot/);
});

test("list_session_triggers exposes a queued event as pending without consuming a run", async () => {
  const { store, service } = fixture();
  const current = session("session-a", "story-1");
  const created = await service.set(current, {
    name: "Wait for idle",
    source: schedule,
    action,
    policy: { whenBusy: "queue" },
  }, "create-pending-state");

  const snapshot = service.list(current);
  assert.equal(snapshot.triggers[0].pending, undefined);
  const scheduled = store.schedulePending({
    sessionTriggerId: created.sessionTriggerId!,
    eventType: "schedule",
    automatic: true,
  });

  const pendingView = service.list(current).triggers[0];
  assert.equal(pendingView.state, "active");
  assert.equal(pendingView.runsAccepted, 0);
  assert.equal(pendingView.runsSkipped, 0);
  assert.deepEqual(pendingView.activeRunIds, []);
  assert.deepEqual(pendingView.pending, {
    since: scheduled.pending.since,
    updatedAt: scheduled.pending.updatedAt,
  });
  const delta = store.sessionDelta(current.id, snapshot.revision);
  assert.deepEqual(delta.upserts.find((trigger) => trigger.sessionTriggerId === created.sessionTriggerId)?.pending, pendingView.pending);

  const dispatched = store.dispatchPendingToRun(created.sessionTriggerId!);
  assert.ok(dispatched);
  const dispatchedView = service.list(current).triggers[0];
  assert.equal(dispatchedView.pending, undefined);
  assert.equal(dispatchedView.runsAccepted, 1);
  assert.deepEqual(dispatchedView.activeRunIds, [dispatched.run.runId]);
});

test("list_session_triggers includes the live script runtime output", async () => {
  const { service } = fixture(true, undefined, () => ({
    revision: 4,
    status: "running",
    lastOutputLine: "watching files",
  }));
  const current = session("session-a", "story-1");
  await service.set(current, {
    name: "Watch files",
    source: { type: "script", path: "watch.sh", runWithInstance: true },
    action,
  }, "create-runtime-view");
  const trigger = service.list(current).triggers[0];
  assert.equal(trigger.source.type, "script");
  assert.deepEqual(trigger.scriptRuntime, {
    revision: 4,
    status: "running",
    lastOutputLine: "watching files",
  });
});

test("session trigger tool creation is idempotent even after temporary cleanup", async () => {
  const { store, service } = fixture();
  const current = session("session-a", "story-1");
  const input = { name: "One call", source: schedule, action, maxRuns: 1 };
  const first = await service.set(current, input, "tool-call-1");
  const retry = await service.set(current, input, "tool-call-1");
  assert.equal(first.created, true);
  assert.equal(retry.created, false);
  assert.equal(retry.sessionTriggerId, first.sessionTriggerId);
  assert.equal(store.list().sessionTriggers.length, 1);

  store.updateSessionTrigger(first.sessionTriggerId!, { state: "cancelled" });
  store.cleanupTemporary("session-a");
  const settled = await service.set(current, input, "tool-call-1");
  assert.equal(settled.created, false);
  assert.equal(settled.settled, true);
  assert.equal(settled.revision, store.revision());
  assert.deepEqual(service.list(current).triggers, []);
  assert.equal(store.list().sessionTriggers.length, 0);
});

test("session trigger tools only accept authorized same-Story source sessions", async () => {
  const { service } = fixture();
  const current = session("session-a", "story-1");
  const allowed = await service.set(current, {
    name: "Watch sibling",
    source: { type: "ai-session", statuses: ["idle"] },
    action,
    sourceRef: { instanceId: "inst_test", sessionId: "session-b" },
  }, "source-allowed");
  const snapshot = service.list(current);
  assert.equal(allowed.revision, snapshot.revision);
  assert.deepEqual(snapshot.triggers[0].target, { type: "ai-session", aiSessionId: "session-a" });
  assert.deepEqual(snapshot.triggers[0].sourceRef, { instanceId: "inst_test", sessionId: "session-b" });

  for (const sourceRef of [
    { instanceId: "inst_test", sessionId: "session-c" },
    { instanceId: "inst_test", sessionId: "session-private" },
    { instanceId: "inst_other", sessionId: "session-b" },
  ]) {
    await assert.rejects(() => service.set(current, {
      name: "Forbidden",
      source: { type: "ai-session" },
      action,
      sourceRef,
    }, `forbidden-${sourceRef.instanceId}-${sourceRef.sessionId}`), (error) => ["TRIGGER_SOURCE_SESSION_FORBIDDEN", "TRIGGER_SOURCE_SCOPE_UNSUPPORTED"].includes(error.code));
  }
});

test("session trigger tools authorize cross-instance sources through the Node Agent boundary", async () => {
  const calls: Array<{ sessionId: string; source: TriggerSourceV2; sourceRef: TriggerSourceRef }> = [];
  const { store, service, changes } = fixture(true, (input) => {
    calls.push(input);
  });
  const current = session("session-a", "story-1");
  const created = await service.set(current, {
    name: "Watch other instance",
    source: { type: "ai-session", events: ["message"] },
    action,
    sourceRef: { instanceId: "inst_other", sessionId: "session-other" },
  }, "cross-create");
  assert.equal(created.created, true);
  assert.deepEqual(calls, [{
    sessionId: "session-a",
    source: { type: "ai-session", events: ["message"] },
    sourceRef: { instanceId: "inst_other", sessionId: "session-other" },
  }]);
  assert.deepEqual(service.list(current).triggers[0].sourceRef, { instanceId: "inst_other", sessionId: "session-other" });
  assert.deepEqual(changes, ["created:session-a"]);

  const patched = await service.set(current, {
    sessionTriggerId: created.sessionTriggerId,
    name: "Renamed cross-instance",
  }, "cross-patch");
  assert.equal(patched.updated, true);
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[1].sourceRef, { instanceId: "inst_other", sessionId: "session-other" });
  assert.deepEqual(changes, ["created:session-a", "updated:session-a"]);

  const { template } = store.saveTemplate({
    name: "Cross-instance template",
    source: { type: "ai-session", statuses: ["idle"] },
    action,
  });
  const applied = await service.set(current, {
    templateId: template.templateId,
    sourceRef: { instanceId: "inst_other", sessionId: "session-other" },
  }, "cross-template");
  assert.equal(applied.created, true);
  assert.equal(calls.length, 3);
  assert.deepEqual(calls[2].source, template.source);
  assert.equal(changes.length, 3);
});

test("a pending rename reauthorizes the latest source binding without reverting it", async () => {
  const pending = Promise.withResolvers<void>();
  const calls: string[] = [];
  const { store, service, changes } = fixture(true, ({ sourceRef }) => {
    calls.push(sourceRef.sessionId);
    if (sourceRef.sessionId === "source-a") return pending.promise;
  });
  const current = session("session-a", "story-1");
  const { trigger } = store.createSessionTrigger({
    name: "Original",
    target: { type: "ai-session", aiSessionId: current.id },
    source: { type: "ai-session", statuses: ["idle"] },
    sourceRef: { instanceId: "inst_other", sessionId: "source-a" },
    action,
  });
  const { sessionTriggerId } = trigger;
  const rename = service.set(current, { sessionTriggerId, name: "Renamed" }, "rename");
  const sourceRef = { instanceId: "inst_other", sessionId: "source-b" };
  await service.set(current, { sessionTriggerId, sourceRef }, "rebind");
  pending.resolve();
  await rename;
  const updated = store.getSessionTrigger(sessionTriggerId)!;
  assert.deepEqual(updated.sourceRef, sourceRef);
  assert.equal(updated.name, "Renamed");
  assert.deepEqual(calls, ["source-a", "source-b", "source-b"]);
  assert.deepEqual(changes, ["updated:session-a", "updated:session-a"]);
});

test("a concurrent source definition change requires fresh authorization before a patch can commit", async () => {
  const pending = Promise.withResolvers<void>();
  const { store, service, changes } = fixture(true, ({ source }) => {
    if (source.type === "ai-session" && source.events?.includes("message")) {
      throw Object.assign(new Error("Unsupported messages"), { code: "TRIGGER_SOURCE_MESSAGE_EVENTS_UNSUPPORTED" });
    }
    return pending.promise;
  });
  const current = session("session-a", "story-1");
  const { trigger } = store.createSessionTrigger({
    name: "Original",
    target: { type: "ai-session", aiSessionId: current.id },
    source: { type: "ai-session", statuses: ["idle"] },
    sourceRef: { instanceId: "inst_other", sessionId: "source-a" },
    action,
  });
  const { sessionTriggerId } = trigger;
  const rename = service.set(current, { sessionTriggerId, name: "Renamed" }, "rename");
  store.updateSessionTrigger(sessionTriggerId, { source: { type: "ai-session", events: ["message"] } });
  pending.resolve();
  await assert.rejects(rename, { code: "TRIGGER_SOURCE_MESSAGE_EVENTS_UNSUPPORTED" });
  assert.equal(store.getSessionTrigger(sessionTriggerId)?.name, "Original");
  assert.deepEqual(changes, []);
});

test("repeated source changes end in a conflict without committing or publishing the pending patch", async () => {
  let attempts = 0;
  const current = session("session-a", "story-1");
  const { store, service, changes } = fixture(true, () => {
    attempts++;
    store.updateSessionTrigger(sessionTriggerId, {
      sourceRef: { instanceId: "inst_other", sessionId: `source-${attempts}` },
    });
  });
  const { trigger: { sessionTriggerId } } = store.createSessionTrigger({
    name: "Original",
    target: { type: "ai-session", aiSessionId: current.id },
    source: { type: "ai-session", statuses: ["idle"] },
    sourceRef: { instanceId: "inst_other", sessionId: "source-0" },
    action,
  });
  await assert.rejects(service.set(current, { sessionTriggerId, name: "Renamed" }, "rename"), {
    code: "TRIGGER_CONFLICT",
    statusCode: 409,
  });
  assert.equal(attempts, 3);
  const latest = store.getSessionTrigger(sessionTriggerId)!;
  assert.equal(latest.name, "Original");
  assert.equal(latest.sourceRef?.sessionId, "source-3");
  assert.deepEqual(changes, []);
});

test("cross-instance source authorization failures reject before writing", async () => {
  const { store, service } = fixture(true, () => {
    throw Object.assign(new Error("The receiving and source AI Sessions must belong to the same Story."), {
      code: "TRIGGER_SOURCE_DISCLOSURE_FORBIDDEN",
      statusCode: 403,
    });
  });
  await assert.rejects(() => service.set(session("session-a", "story-1"), {
    name: "Forbidden cross-instance",
    source: { type: "ai-session", events: ["message"] },
    action,
    sourceRef: { instanceId: "inst_other", sessionId: "session-other" },
  }, "cross-forbidden"), (error: { code?: string }) => error.code === "TRIGGER_SOURCE_DISCLOSURE_FORBIDDEN");
  assert.equal(store.list().sessionTriggers.length, 0);
});

test("session trigger tools apply templates as independent SessionTriggers", async () => {
  const { store, service } = fixture();
  const { template } = store.saveTemplate({
    name: "Reusable",
    source: schedule,
    action,
  });
  const result = await service.set(session("session-a", "story-1"), { templateId: template.templateId, maxRuns: 2 }, "template-call-1");
  assert.equal(result.created, true);
  const [copy] = service.list(session("session-a", "story-1")).triggers;
  assert.equal(copy.maxRuns, 2);
  assert.equal(copy.templateRef?.templateId, template.templateId);
  assert.equal(copy.templateRef?.appliedHash, template.definitionHash);
  assert.equal(copy.lifecycle, "template");
});

test("set_session_trigger patches an owned trigger without replacing its identity or counters", async () => {
  const { store, service, changes } = fixture();
  const created = await service.set(session("session-a", "story-1"), {
    name: "Original",
    source: schedule,
    action,
    maxRuns: 4,
  }, "patch-owner-create");
  const before = store.getSessionTrigger(created.sessionTriggerId!)!;
  const patched = await service.set(session("session-a", "story-1"), {
    sessionTriggerId: created.sessionTriggerId,
    name: "Edited",
    source: { type: "ai-session", statuses: ["idle"] },
    action: { promptTemplate: "Edited {{trigger.name}}" },
    maxRuns: 2,
  }, "patch-owner");

  assert.equal(patched.created, false);
  assert.equal(patched.updated, true);
  assert.equal(patched.settled, false);
  assert.equal(patched.sessionTriggerId, created.sessionTriggerId);
  const after = store.getSessionTrigger(created.sessionTriggerId!)!;
  assert.equal(after.name, "Edited");
  assert.equal(after.maxRuns, 2);
  assert.deepEqual(after.source, { type: "ai-session", statuses: ["idle"] });
  assert.deepEqual(after.sourceRef, { instanceId: "inst_test", sessionId: "session-a" });
  assert.equal(after.createdAt, before.createdAt);
  assert.equal(after.runsAccepted, before.runsAccepted);
  assert.deepEqual(changes, ["created:session-a", "updated:session-a"]);
});

test("editing an applied template copy leaves the template and sibling copies unchanged", async () => {
  const { store, service } = fixture();
  const { template } = store.saveTemplate({ name: "Template copy", source: schedule, action });
  const applied = await service.set(session("session-a", "story-1"), {
    templateId: template.templateId,
  }, "template-copy-a");
  const sibling = store.applyTemplate({
    templateId: template.templateId,
    target: { type: "ai-session", aiSessionId: "session-b" },
    clientRequestId: "template-copy-b",
  });

  const patched = await service.set(session("session-a", "story-1"), {
    sessionTriggerId: applied.sessionTriggerId,
    name: "Forked copy",
    action: { promptTemplate: "Forked template copy" },
  }, "patch-template-copy");
  assert.equal(patched.updated, true);

  const templateAfter = store.getTemplate(template.templateId)!;
  const siblingAfter = store.getSessionTrigger(sibling.trigger.sessionTriggerId)!;
  const copyAfter = store.getSessionTrigger(applied.sessionTriggerId!)!;
  assert.equal(templateAfter.name, "Template copy");
  assert.equal(templateAfter.definitionHash, template.definitionHash);
  assert.equal(siblingAfter.name, "Template copy");
  assert.deepEqual(siblingAfter.templateRef, copyAfter.templateRef);
  assert.equal(copyAfter.name, "Forked copy");
  assert.notEqual(copyAfter.definitionHash, copyAfter.templateRef?.appliedHash);
});

test("set_session_trigger rejects empty or conflicting patches and keeps no-op patches side-effect free", async () => {
  const { store, service, changes } = fixture();
  const created = await service.set(session("session-a", "story-1"), {
    name: "Stable",
    source: schedule,
    action,
  }, "stable-create");
  const updatedAt = store.getSessionTrigger(created.sessionTriggerId!)?.updatedAt;
  changes.length = 0;
  const unchanged = await service.set(session("session-a", "story-1"), {
    sessionTriggerId: created.sessionTriggerId,
    name: "Stable",
    source: schedule,
    action,
  }, "stable-noop");
  assert.equal(unchanged.updated, false);
  assert.deepEqual(changes, []);
  assert.equal(unchanged.revision, created.revision);
  assert.equal(store.getSessionTrigger(created.sessionTriggerId!)?.updatedAt, updatedAt);

  await assert.rejects(() => service.set(session("session-a", "story-1"), {
    sessionTriggerId: created.sessionTriggerId,
  }, "empty-patch"), (error) => error.code === "TRIGGER_TOOL_PATCH_REQUIRED");
  await assert.rejects(() => service.set(session("session-a", "story-1"), {
    sessionTriggerId: created.sessionTriggerId,
    templateId: "tpl_conflict",
    name: "Conflict",
  }, "conflicting-patch"), (error) => error.code === "TRIGGER_TOOL_INPUT_CONFLICT");
});

test("patches and removals are scoped to the trusted current session", async () => {
  const { store, service, changes } = fixture();
  const other = store.createSessionTrigger({
    name: "Other Session",
    source: schedule,
    action,
    target: { type: "ai-session", aiSessionId: "session-b" },
  });

  await assert.rejects(() => service.set(session("session-a", "story-1"), {
    sessionTriggerId: other.trigger.sessionTriggerId,
    name: "Forged patch",
  }, "wrong-session-patch"), (error) => error.code === "TRIGGER_SESSION_TRIGGER_NOT_FOUND");
  const absent = service.remove(session("session-a", "story-1"), {
    sessionTriggerId: other.trigger.sessionTriggerId,
  });
  assert.equal(absent.removed, false);
  assert.equal(absent.absent, true);
  assert.equal(store.getSessionTrigger(other.trigger.sessionTriggerId)?.name, "Other Session");
  assert.deepEqual(changes, []);
});

test("remove_session_trigger is idempotent and never deletes the template", async () => {
  const { store, service, changes } = fixture();
  const { template } = store.saveTemplate({ name: "Template survives", source: schedule, action });
  const applied = await service.set(session("session-a", "story-1"), {
    templateId: template.templateId,
  }, "remove-template-copy");

  const removed = service.remove(session("session-a", "story-1"), {
    sessionTriggerId: applied.sessionTriggerId,
  });
  assert.equal(removed.removed, true);
  assert.equal(removed.absent, false);
  assert.equal("snapshot" in removed, false);
  assert.equal(removed.revision, store.revision());
  assert.deepEqual(service.list(session("session-a", "story-1")).triggers, []);
  assert.equal(store.getSessionTrigger(applied.sessionTriggerId!), undefined);
  assert.equal(store.getTemplate(template.templateId)?.name, "Template survives");

  const repeated = service.remove(session("session-a", "story-1"), {
    sessionTriggerId: applied.sessionTriggerId,
  });
  assert.equal(repeated.removed, false);
  assert.equal(repeated.absent, true);
  assert.equal(repeated.revision, removed.revision);
  assert.deepEqual(changes, ["created:session-a", "removed:session-a"]);
});

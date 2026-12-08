import assert from "node:assert/strict";
import test from "node:test";
import {
  AiSessionEventType,
  AiSessionSummarySchema,
  type AiSessionSummary,
} from "@task-handoff/protocol/ai-sessions";
import { ControlPlaneEventBus } from "../src/control-plane/events/bus.ts";
import { ControlPlaneSessionTriggerSourceRouter } from "../src/control-plane/triggers/source-router.ts";

const NOW = "2026-12-08T00:00:00.000Z";
const SOURCE_REF = { instanceId: "instance-source", sessionId: "session-source" };
const BINDING = {
  instanceId: "instance-target",
  sessionTriggerId: "stg_watch",
  targetSessionId: "session-target",
  sourceRef: SOURCE_REF,
  state: "active" as const,
  revision: 4,
};

function session(id: string, status: "running" | "idle", phase: "responding" | "thinking") {
  return AiSessionSummarySchema.parse({
    id,
    agent: "codex",
    creationSource: "ai-session",
    providerSessionId: `provider-${id}`,
    lineage: { kind: "root" },
    storyId: "story-one",
    status,
    phase,
    startedAt: NOW,
    updatedAt: NOW,
  });
}

function harness(options: {
  bindings?: Array<typeof BINDING>;
  instances?: Array<{ id: string; connectionStatus: string; agentStatus: string }>;
  sessions?: Array<{ instanceId: string; sessions: AiSessionSummary[] }>;
  forward?: (instanceId: string, event: unknown) => Promise<void>;
} = {}) {
  const events = new ControlPlaneEventBus();
  const forwarded: Array<{ instanceId: string; event: unknown }> = [];
  const attempts: Array<{ instanceId: string; event: unknown }> = [];
  const bindings = options.bindings ?? [BINDING];
  let baselineLoads = 0;
  const router = new ControlPlaneSessionTriggerSourceRouter({
    events,
    triggers: {
      async listSessionTriggerSourceBindingDirectory() {
        return {
          instances: (options.instances ?? [
            { id: "instance-source", connectionStatus: "online", agentStatus: "online" },
            { id: "instance-target", connectionStatus: "online", agentStatus: "online" },
          ]) as never,
          bindings,
          partialFailures: [],
        };
      },
      async forwardSessionTriggerSourceEvent(instanceId, event) {
        attempts.push({ instanceId, event });
        await options.forward?.(instanceId, event);
        forwarded.push({ instanceId, event });
      },
    },
    async listAiSessions() {
      baselineLoads += 1;
      return {
        instances: options.sessions ?? [
          {
            instanceId: "instance-source",
            aiSessions: { sessions: [session("session-source", "running", "responding")] },
          },
          {
            instanceId: "instance-target",
            aiSessions: { sessions: [session("session-target", "idle", "thinking")] },
          },
        ],
      };
    },
    now: () => new Date(NOW),
  });
  return { events, attempts, forwarded, router, baselineLoads: () => baselineLoads };
}

test("background source demand forwards a completed reply without exposing its body", async () => {
  const { events, forwarded, router } = harness();
  router.start();
  await router.whenIdle();

  assert.deepEqual(events.aiSessionTransientDemand().timelineSessions, [SOURCE_REF]);
  const timelineEvent = events.publish(AiSessionEventType.TimelineItem, {
    instanceId: SOURCE_REF.instanceId,
    sessionId: SOURCE_REF.sessionId,
    providerSessionId: "provider-session-source",
    item: {
      type: "ai-message",
      id: "message-one",
      turnId: "turn-one",
      text: "private reply body",
    },
    generatedAt: NOW,
  }, { scope: { instanceId: SOURCE_REF.instanceId } });
  await router.whenIdle();

  assert.equal(forwarded.length, 1);
  assert.equal(forwarded[0].instanceId, "instance-target");
  assert.deepEqual(forwarded[0].event, {
    sourceRef: SOURCE_REF,
    eventKind: "message",
    eventId: timelineEvent.id,
    generatedAt: NOW,
    sourceStoryId: "story-one",
    sourceAgent: "codex",
    cursor: timelineEvent.id,
    turnId: "turn-one",
    itemId: "message-one",
  });
  assert.doesNotMatch(JSON.stringify(forwarded[0].event), /private reply body/u);
  router.stop();
});

test("a cross-instance binding created at runtime loads its source baseline lazily", async () => {
  const { events, forwarded, router, baselineLoads } = harness({ bindings: [] });
  router.start();
  await router.whenIdle();
  assert.equal(baselineLoads(), 0);

  events.publish("trigger.session.changed", {
    instanceId: BINDING.instanceId,
    sessionId: BINDING.targetSessionId,
    sessionTriggerId: BINDING.sessionTriggerId,
    sourceRef: SOURCE_REF,
    revision: BINDING.revision,
    change: "created",
    state: "active",
  }, { topic: "triggers", scope: { instanceId: BINDING.instanceId } });
  await router.whenIdle();
  assert.equal(baselineLoads(), 1);

  events.publish(AiSessionEventType.TimelineItem, {
    instanceId: SOURCE_REF.instanceId,
    sessionId: SOURCE_REF.sessionId,
    providerSessionId: "provider-session-source",
    item: { type: "ai-message", id: "message-one", turnId: "turn-one", text: "private reply body" },
    generatedAt: NOW,
  }, { scope: { instanceId: SOURCE_REF.instanceId } });
  await router.whenIdle();

  assert.equal(forwarded.length, 1);
  assert.equal((forwarded[0].event as Record<string, unknown>).sourceStoryId, "story-one");
  router.stop();
});

test("authoritative status patches produce ordered source transitions", async () => {
  const { events, forwarded, router } = harness();
  router.start();
  await router.whenIdle();

  events.publish(AiSessionEventType.Patch, {
    meta: {
      streamId: "stream-source",
      instanceId: SOURCE_REF.instanceId,
      revision: 2,
      traceId: "trace-source",
      generatedAt: NOW,
      reason: "provider-event",
    },
    upserted: [session("session-source", "idle", "thinking")],
    removed: [],
  }, { scope: { instanceId: SOURCE_REF.instanceId } });
  await router.whenIdle();

  assert.equal(forwarded.length, 1);
  assert.equal((forwarded[0].event as Record<string, unknown>).eventKind, "status");
  assert.equal((forwarded[0].event as Record<string, unknown>).previousStatus, "running");
  assert.equal((forwarded[0].event as Record<string, unknown>).previousPhase, "responding");
  assert.equal((forwarded[0].event as Record<string, unknown>).status, "idle");
  assert.equal((forwarded[0].event as Record<string, unknown>).phase, "thinking");
  router.stop();
});

test("removing the source pauses listeners and removing the trigger revokes background demand", async () => {
  const { events, forwarded, router } = harness();
  router.start();
  await router.whenIdle();

  events.publish(AiSessionEventType.Removed, {
    meta: {
      streamId: "stream-source",
      instanceId: SOURCE_REF.instanceId,
      revision: 3,
      traceId: "trace-remove",
      generatedAt: NOW,
      reason: "provider-event",
    },
    sessionIds: [SOURCE_REF.sessionId],
    expiresAt: "2026-12-09T00:00:00.000Z",
  }, { scope: { instanceId: SOURCE_REF.instanceId } });
  await router.whenIdle();

  assert.equal(forwarded.length, 1);
  assert.equal((forwarded[0].event as Record<string, unknown>).eventKind, "unavailable");
  assert.equal((forwarded[0].event as Record<string, unknown>).reason, "TRIGGER_SOURCE_SESSION_REMOVED");

  events.publish("trigger.session.changed", {
    instanceId: BINDING.instanceId,
    sessionId: BINDING.targetSessionId,
    sessionTriggerId: BINDING.sessionTriggerId,
    sourceRef: SOURCE_REF,
    revision: 5,
    change: "removed",
    state: "cancelled",
  }, { topic: "triggers", scope: { instanceId: BINDING.instanceId } });
  await router.whenIdle();

  assert.deepEqual(events.aiSessionTransientDemand().timelineSessions, []);
  router.stop();
});

test("a failed forward emits a visible gap before the next successful source event", async () => {
  let remainingFailures = 1;
  const { events, attempts, forwarded, router } = harness({
    async forward(_instanceId, event) {
      if ((event as { eventKind?: string }).eventKind === "message" && remainingFailures-- > 0) {
        throw new Error("destination offline");
      }
    },
  });
  router.start();
  await router.whenIdle();

  const first = events.publish(AiSessionEventType.TimelineItem, {
    instanceId: SOURCE_REF.instanceId,
    sessionId: SOURCE_REF.sessionId,
    providerSessionId: "provider-session-source",
    item: { type: "ai-message", id: "message-one", turnId: "turn-one", text: "private one" },
    generatedAt: NOW,
  }, { scope: { instanceId: SOURCE_REF.instanceId } });
  await router.whenIdle();
  assert.equal(attempts.length, 1);
  assert.equal(forwarded.length, 0);

  const second = events.publish(AiSessionEventType.TimelineItem, {
    instanceId: SOURCE_REF.instanceId,
    sessionId: SOURCE_REF.sessionId,
    providerSessionId: "provider-session-source",
    item: { type: "ai-message", id: "message-two", turnId: "turn-two", text: "private two" },
    generatedAt: NOW,
  }, { scope: { instanceId: SOURCE_REF.instanceId } });
  await router.whenIdle();

  assert.deepEqual(forwarded.map(({ event }) => ({
    eventKind: (event as Record<string, unknown>).eventKind,
    reason: (event as Record<string, unknown>).reason,
    cursor: (event as Record<string, unknown>).cursor,
  })), [
    { eventKind: "unavailable", reason: "TRIGGER_SOURCE_EVENT_GAP", cursor: "unavailable:TRIGGER_SOURCE_EVENT_GAP" },
    { eventKind: "message", reason: undefined, cursor: second.id },
  ]);
  assert.notEqual(first.id, second.id);
  assert.doesNotMatch(JSON.stringify(forwarded), /private (one|two)/u);
  router.stop();
});

test("gap recovery is source-scoped and another source cannot clear it", async () => {
  const otherSource = { instanceId: "instance-source", sessionId: "session-other" };
  let failed = false;
  const { events, forwarded, router } = harness({
    bindings: [
      BINDING,
      { ...BINDING, sessionTriggerId: "stg_other", sourceRef: otherSource },
    ],
    sessions: [
      {
        instanceId: "instance-source",
        aiSessions: { sessions: [
          session("session-source", "running", "responding"),
          session("session-other", "running", "responding"),
        ] },
      },
      {
        instanceId: "instance-target",
        aiSessions: { sessions: [session("session-target", "idle", "thinking")] },
      },
    ],
    async forward(_instanceId, event) {
      if (!failed && (event as { sourceRef?: { sessionId?: string } }).sourceRef?.sessionId === SOURCE_REF.sessionId) {
        failed = true;
        throw new Error("source event failed");
      }
    },
  });
  router.start();
  await router.whenIdle();

  const publish = (sourceRef: typeof SOURCE_REF, id: string) => events.publish(AiSessionEventType.TimelineItem, {
    instanceId: sourceRef.instanceId,
    sessionId: sourceRef.sessionId,
    providerSessionId: `provider-${sourceRef.sessionId}`,
    item: { type: "ai-message", id, turnId: id, text: "private" },
    generatedAt: NOW,
  }, { scope: { instanceId: sourceRef.instanceId } });

  publish(SOURCE_REF, "message-failed");
  await router.whenIdle();
  publish(otherSource, "message-other");
  await router.whenIdle();
  assert.deepEqual(forwarded.map(({ event }) => (event as Record<string, unknown>).eventKind), ["message"]);

  const recovered = publish(SOURCE_REF, "message-recovered");
  await router.whenIdle();
  assert.deepEqual(forwarded.slice(1).map(({ event }) => ({
    eventKind: (event as Record<string, unknown>).eventKind,
    reason: (event as Record<string, unknown>).reason,
    sourceSessionId: (event as { sourceRef: { sessionId: string } }).sourceRef.sessionId,
    cursor: (event as Record<string, unknown>).cursor,
  })), [
    {
      eventKind: "unavailable",
      reason: "TRIGGER_SOURCE_EVENT_GAP",
      sourceSessionId: SOURCE_REF.sessionId,
      cursor: "unavailable:TRIGGER_SOURCE_EVENT_GAP",
    },
    {
      eventKind: "message",
      reason: undefined,
      sourceSessionId: SOURCE_REF.sessionId,
      cursor: recovered.id,
    },
  ]);
  router.stop();
});

test("fan-out sends one event per destination and never one per binding", async () => {
  const secondDestination = { ...BINDING, instanceId: "instance-target-2", sessionTriggerId: "stg_second" };
  const { events, forwarded, router } = harness({
    bindings: [BINDING, { ...BINDING, sessionTriggerId: "stg_duplicate_target" }, secondDestination],
    instances: [
      { id: "instance-source", connectionStatus: "online", agentStatus: "online" },
      { id: "instance-target", connectionStatus: "online", agentStatus: "online" },
      { id: "instance-target-2", connectionStatus: "online", agentStatus: "online" },
    ],
  });
  router.start();
  await router.whenIdle();

  events.publish(AiSessionEventType.TimelineItem, {
    instanceId: SOURCE_REF.instanceId,
    sessionId: SOURCE_REF.sessionId,
    providerSessionId: "provider-session-source",
    item: { type: "ai-message", id: "message-fanout", turnId: "turn-fanout", text: "private" },
    generatedAt: NOW,
  }, { scope: { instanceId: SOURCE_REF.instanceId } });
  await router.whenIdle();

  assert.deepEqual(forwarded.map(({ instanceId }) => instanceId).sort(), ["instance-target", "instance-target-2"]);
  router.stop();
});

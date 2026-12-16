import assert from "node:assert/strict";
import test from "node:test";
import Fastify from "fastify";
import { emptyAiSessionsSnapshot, type AiSessionSummary } from "@task-handoff/protocol/ai-sessions";
import type { ControlledInstance } from "@task-handoff/protocol/control-plane";
import type { TriggerSourceRef, TriggerSourceV2 } from "@task-handoff/protocol/triggers";
import {
  authorizeSessionTriggerAgentToolSource,
  registerSessionTriggerSourceAuthorizationRoutes,
} from "../src/session-trigger-source-authorization.ts";

const NOW = "2026-12-17T00:00:00.000Z";

function session(id: string, storyId: string | undefined, agent = "codex"): AiSessionSummary {
  return {
    id,
    agent,
    ...(storyId ? { storyId } : {}),
    status: "idle",
    phase: "responding",
    updatedAt: NOW,
  } as AiSessionSummary;
}

function instance(
  id: string,
  options: { crossInstance?: boolean; liveItemAgents?: string[] } = {},
): ControlledInstance {
  return {
    id,
    nodeId: "node-a",
    aiSessions: { sessions: [] },
    capabilities: {
      features: {
        triggers: { crossInstance: options.crossInstance ?? true },
        aiSessionTimeline: { liveItemAgents: options.liveItemAgents ?? ["codex"] },
      },
    },
  } as unknown as ControlledInstance;
}

function fixture(options: {
  destination?: ControlledInstance;
  source?: ControlledInstance;
  targetStory?: string;
  sourceStory?: string;
  sourceAgent?: string;
} = {}) {
  const destination = options.destination ?? instance("instance-target");
  const source = options.source ?? instance("instance-source");
  const snapshots = new Map([
    [destination.id, { ...emptyAiSessionsSnapshot(NOW), sessions: [session("session-target", options.targetStory ?? "story-one")] }],
    [source.id, { ...emptyAiSessionsSnapshot(NOW), sessions: [session("session-source", options.sourceStory ?? "story-one", options.sourceAgent)] }],
  ]);
  const state = {
    listInstances: () => [destination, source],
  };
  const projection = {
    aiSessionSnapshot: (instanceId: string) => snapshots.get(instanceId),
    aiSessionSummary: (instanceId: string, sessionId: string) => snapshots.get(instanceId)?.sessions.find((item) => item.id === sessionId),
  };
  return { state, projection, destination, source, snapshots };
}

const messageSource: TriggerSourceV2 = { type: "ai-session", events: ["message"] };
const sourceRef: TriggerSourceRef = { instanceId: "instance-source", sessionId: "session-source" };

test("cross-instance same-Story Agent tool sources are automatically authorized", () => {
  const context = fixture();
  const result = authorizeSessionTriggerAgentToolSource({
    state: context.state as never,
    destination: context.destination,
    sessionId: "session-target",
    source: messageSource,
    sourceRef,
    aiSessionProjection: context.projection,
  });
  assert.deepEqual(result, { authorized: true });
});

for (const [side, code] of [
  ["source", "TRIGGER_SOURCE_SESSION_NOT_FOUND"],
  ["destination", "TRIGGER_TARGET_SESSION_NOT_FOUND"],
] as const) {
  test(`an authoritative snapshot excludes a deleted ${side} even with an older heartbeat`, () => {
    const context = fixture();
    const instance = context[side];
    instance.aiSessions = context.snapshots.get(instance.id)!;
    const authorize = () => authorizeSessionTriggerAgentToolSource({
      state: context.state as never,
      destination: context.destination,
      sessionId: "session-target",
      source: messageSource,
      sourceRef,
      aiSessionProjection: context.projection,
    });
    context.snapshots.delete(instance.id);
    assert.deepEqual(authorize(), { authorized: true });
    context.snapshots.set(instance.id, emptyAiSessionsSnapshot(NOW));
    assert.throws(authorize, { code, statusCode: 404 });
  });
}

test("cross-instance authorization enforces receiver capability and Story disclosure", () => {
  const unsupported = fixture({ destination: instance("instance-target", { crossInstance: false }) });
  assert.throws(() => authorizeSessionTriggerAgentToolSource({
    state: unsupported.state as never,
    destination: unsupported.destination,
    sessionId: "session-target",
    source: messageSource,
    sourceRef,
    aiSessionProjection: unsupported.projection,
  }), (error: { code?: string }) => error.code === "TRIGGER_SOURCE_SCOPE_UNSUPPORTED");

  const differentStory = fixture({ sourceStory: "story-two" });
  assert.throws(() => authorizeSessionTriggerAgentToolSource({
    state: differentStory.state as never,
    destination: differentStory.destination,
    sessionId: "session-target",
    source: messageSource,
    sourceRef,
    aiSessionProjection: differentStory.projection,
  }), (error: { code?: string }) => error.code === "TRIGGER_SOURCE_DISCLOSURE_FORBIDDEN");
});

test("cross-instance message sources require source live-item support", () => {
  const context = fixture({ source: instance("instance-source", { liveItemAgents: [] }) });
  assert.throws(() => authorizeSessionTriggerAgentToolSource({
    state: context.state as never,
    destination: context.destination,
    sessionId: "session-target",
    source: messageSource,
    sourceRef,
    aiSessionProjection: context.projection,
  }), (error: { code?: string }) => error.code === "TRIGGER_SOURCE_MESSAGE_EVENTS_UNSUPPORTED");

  const statusOnly = authorizeSessionTriggerAgentToolSource({
    state: context.state as never,
    destination: context.destination,
    sessionId: "session-target",
    source: { type: "ai-session", statuses: ["idle"] },
    sourceRef,
    aiSessionProjection: context.projection,
  });
  assert.deepEqual(statusOnly, { authorized: true });
});

test("source authorization route authenticates the receiving instance", async () => {
  const context = fixture();
  const state = {
    ...context.state,
    authenticateInstance(id: string, token?: string) {
      if (id !== context.destination.id || token !== "instance-token") {
        throw Object.assign(new Error("Invalid registration token."), {
          code: "INSTANCE_REGISTRATION_TOKEN_INVALID",
          statusCode: 403,
        });
      }
      return context.destination;
    },
  };
  const app = Fastify();
  registerSessionTriggerSourceAuthorizationRoutes(app, state as never, { aiSessionProjection: context.projection });
  try {
    const response = await app.inject({
      method: "POST",
      url: `/api/node-agent/instances/${context.destination.id}/session-trigger-agent-tools/authorize`,
      headers: { authorization: "Bearer instance-token" },
      payload: { sessionId: "session-target", source: messageSource, sourceRef },
    });
    assert.equal(response.statusCode, 200, response.body);
    assert.deepEqual(response.json(), { data: { authorized: true } });

    const forbidden = await app.inject({
      method: "POST",
      url: `/api/node-agent/instances/${context.destination.id}/session-trigger-agent-tools/authorize`,
      headers: { authorization: "Bearer wrong-token" },
      payload: { sessionId: "session-target", source: messageSource, sourceRef },
    });
    assert.equal(forbidden.statusCode, 403);
  } finally {
    await app.close();
  }
});

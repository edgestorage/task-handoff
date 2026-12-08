import assert from "node:assert/strict";
import test from "node:test";
import type { AiSessionSummary } from "@task-handoff/protocol/ai-sessions";
import type { ControlledInstance } from "@task-handoff/protocol/control-plane";
import { authorizeSessionTriggerSource } from "../src/control-plane/triggers/source-authorization.ts";

const NOW = "2026-12-08T00:00:00.000Z";
const messageSource = { type: "ai-session" as const, events: ["message" as const] };

function session(id: string, storyId: string, agent = "codex"): AiSessionSummary {
  return {
    id,
    agent,
    storyId,
    status: "idle",
    phase: "responding",
    updatedAt: NOW,
  } as AiSessionSummary;
}

function instance(id: string, liveItemAgents: string[] = ["codex"], crossInstance = true): ControlledInstance {
  return {
    id,
    nodeId: "node-a",
    capabilities: {
      features: {
        triggers: { crossInstance },
        aiSessionTimeline: { liveItemAgents },
      },
    },
  } as ControlledInstance;
}

function fixture(options: {
  targetStory?: string;
  sourceStory?: string;
  sourceAgent?: string;
  target?: ControlledInstance;
  source?: ControlledInstance;
} = {}) {
  const targetInstance = options.target ?? instance("instance-target");
  const sourceInstance = options.source ?? instance("instance-source");
  return {
    async listAiSessions() {
      return {
        instances: [
          {
            instanceId: targetInstance.id,
            aiSessions: { sessions: [session("session-target", options.targetStory ?? "story-one")] },
          },
          {
            instanceId: sourceInstance.id,
            aiSessions: { sessions: [session("session-source", options.sourceStory ?? "story-one", options.sourceAgent)] },
          },
        ],
      };
    },
    async requireInstance(instanceId: string) {
      return instanceId === targetInstance.id ? targetInstance : sourceInstance;
    },
  };
}

const actor = {
  type: "user" as const,
  userId: "user-a",
  identityId: "identity-a",
  roleIds: ["operator"],
  permissionIds: ["triggers:manage", "ai-sessions:read"] as const,
  nodeScope: { kind: "all" as const },
  instanceScope: { kind: "inherit-node-scope" as const },
  authorizationRevision: 1,
  requiresPasswordChange: false,
};

test("same-instance message listeners require live provider support", async () => {
  const harness = fixture({ target: instance("instance-target", []) });
  await assert.rejects(() => authorizeSessionTriggerSource({
    source: messageSource,
    sourceRef: { instanceId: "instance-target", sessionId: "session-target" },
    targetInstanceId: "instance-target",
    targetSessionId: "session-target",
    ...harness,
  }), (error: { code?: string }) => error.code === "TRIGGER_SOURCE_MESSAGE_EVENTS_UNSUPPORTED");
});

test("cross-instance message listeners require the receiving capability", async () => {
  const harness = fixture({ target: instance("instance-target", ["codex"], false) });
  await assert.rejects(() => authorizeSessionTriggerSource({
    source: messageSource,
    sourceRef: { instanceId: "instance-source", sessionId: "session-source" },
    targetInstanceId: "instance-target",
    targetSessionId: "session-target",
    ...harness,
  }), (error: { code?: string }) => error.code === "TRIGGER_SOURCE_SCOPE_UNSUPPORTED");
});

test("cross-instance message listeners reject providers without live item events", async () => {
  const harness = fixture({ source: instance("instance-source", []) });
  await assert.rejects(() => authorizeSessionTriggerSource({
    source: messageSource,
    sourceRef: { instanceId: "instance-source", sessionId: "session-source" },
    targetInstanceId: "instance-target",
    targetSessionId: "session-target",
    ...harness,
  }), (error: { code?: string }) => error.code === "TRIGGER_SOURCE_MESSAGE_EVENTS_UNSUPPORTED");
});

test("source authorization rejects callers without read permission or instance scope", async () => {
  const harness = fixture();
  const input = {
    source: messageSource,
    sourceRef: { instanceId: "instance-source", sessionId: "session-source" },
    targetInstanceId: "instance-target",
    targetSessionId: "session-target",
    ...harness,
  };
  await assert.rejects(() => authorizeSessionTriggerSource({
    ...input,
    actor: { ...actor, permissionIds: ["triggers:manage"] },
  }), (error: { code?: string }) => error.code === "TRIGGER_SOURCE_SESSION_FORBIDDEN");
  await assert.rejects(() => authorizeSessionTriggerSource({
    ...input,
    actor: { ...actor, instanceScope: { kind: "selected", instanceIds: ["instance-target"] } },
  }), (error: { code?: string }) => error.code === "TRIGGER_SOURCE_SESSION_FORBIDDEN");
});

test("source authorization keeps disclosure inside one Story and ignores source bodies", async () => {
  const harness = fixture({ sourceStory: "story-two" });
  await assert.rejects(() => authorizeSessionTriggerSource({
    source: messageSource,
    sourceRef: { instanceId: "instance-source", sessionId: "session-source" },
    targetInstanceId: "instance-target",
    targetSessionId: "session-target",
    actor,
    ...harness,
  }), (error: { code?: string }) => error.code === "TRIGGER_SOURCE_DISCLOSURE_FORBIDDEN");
});

test("authorized cross-instance message sources pass with a capable provider", async () => {
  const harness = fixture();
  await assert.doesNotReject(() => authorizeSessionTriggerSource({
    source: messageSource,
    sourceRef: { instanceId: "instance-source", sessionId: "session-source" },
    targetInstanceId: "instance-target",
    targetSessionId: "session-target",
    actor,
    ...harness,
  }));
});

test("authorized third-party adapters with live item events can listen for replies", async () => {
  const harness = fixture({
    sourceAgent: "opencode",
    target: instance("instance-target", ["opencode"]),
    source: instance("instance-source", ["opencode"]),
  });
  await assert.doesNotReject(() => authorizeSessionTriggerSource({
    source: messageSource,
    sourceRef: { instanceId: "instance-source", sessionId: "session-source" },
    targetInstanceId: "instance-target",
    targetSessionId: "session-target",
    actor,
    ...harness,
  }));
});

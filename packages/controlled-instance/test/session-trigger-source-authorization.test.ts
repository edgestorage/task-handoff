import assert from "node:assert/strict";
import test from "node:test";
import { resolveSessionTriggerSourceRef } from "../src/triggers/source-authorization.ts";

const source = {
  type: "ai-session" as const,
  events: ["message" as const],
};

test("cross-instance source references require an explicit trusted caller", () => {
  const sessions = new Map([
    ["session-target", { id: "session-target", storyId: "story-one" }],
  ]);
  assert.throws(() => resolveSessionTriggerSourceRef({
    source,
    sourceRef: { instanceId: "instance-source", sessionId: "session-source" },
    target: { id: "session-target", storyId: "story-one" },
    instanceId: "instance-target",
    resolveSessionById: (sessionId) => sessions.get(sessionId),
  }), (error: unknown) => (error as { code?: string }).code === "TRIGGER_SOURCE_SCOPE_UNSUPPORTED");
});

test("trusted Control Plane requests preserve a cross-instance source without resolving it locally", () => {
  const sourceRef = resolveSessionTriggerSourceRef({
    source,
    sourceRef: { instanceId: "instance-source", sessionId: "session-source" },
    target: { id: "session-target", storyId: "story-one" },
    instanceId: "instance-target",
    allowCrossInstance: true,
    resolveSessionById: (sessionId) => sessionId === "session-target"
      ? { id: "session-target", storyId: "story-one" }
      : undefined,
  });
  assert.deepEqual(sourceRef, { instanceId: "instance-source", sessionId: "session-source" });
});

test("trusted cross-instance requests still require the receiving Session", () => {
  assert.throws(() => resolveSessionTriggerSourceRef({
    source,
    sourceRef: { instanceId: "instance-source", sessionId: "session-source" },
    target: { id: "missing-target" },
    instanceId: "instance-target",
    allowCrossInstance: true,
    resolveSessionById: () => undefined,
  }), (error: unknown) => (error as { code?: string }).code === "TRIGGER_TARGET_SESSION_NOT_FOUND");
});

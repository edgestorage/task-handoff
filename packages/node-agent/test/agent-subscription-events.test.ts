import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";
import WebSocket from "ws";
import { NodeAgentInstanceEventForwarder } from "../src/events.ts";

class InputSocket extends EventEmitter {
  readyState = WebSocket.OPEN;
  readonly frames: Array<Record<string, any>> = [];
  close() {
    this.readyState = WebSocket.CLOSED;
  }
  send(value: string) {
    this.frames.push(JSON.parse(value));
  }
}

class OutputSocket extends EventEmitter {
  readyState = WebSocket.OPEN;
  bufferedAmount = 0;
  readonly frames: Array<Record<string, any>> = [];
  send(value: string) {
    this.frames.push(JSON.parse(value));
  }
}

const instanceId = "inst_0000000000000";

test("agent subscription events subscribe, forward and retain their agent scope", () => {
  const input = new InputSocket();
  const instance = {
    id: instanceId,
    registrationToken: "instance-token",
    target: { api: "http://127.0.0.1:43123" },
  };
  const forwarder = new NodeAgentInstanceEventForwarder({ listInstances: () => [instance] } as never, undefined, {
    createSocket: () => input as unknown as WebSocket,
  });
  const output = new OutputSocket();
  forwarder.addOutput(output as unknown as WebSocket);
  try {
    forwarder.start();
    input.emit("open");
    const subscribe = input.frames.find((frame) => frame.type === "subscribe");
    assert.ok(subscribe, "the instance connection receives a subscribe frame");
    assert.ok(subscribe.topics.includes("agent.subscriptions"));

    input.emit("message", JSON.stringify({
      v: 1,
      id: "event_agent_subscription_updated",
      seq: 1,
      type: "agent-subscription.updated",
      topic: "agent.subscriptions",
      createdAt: "2026-12-22T00:00:00.000Z",
      scope: { agent: "codex" },
      payload: {
        streamId: "ags_instance_codex",
        revision: 2,
        state: "authenticated",
        loginPending: false,
        reloadRequired: false,
        modelsRevision: 1,
        usageRevision: 1,
        updatedAt: "2026-12-22T00:00:00.000Z",
      },
    }));

    assert.equal(output.frames.length, 1);
    assert.equal(output.frames[0].type, "node-agent.event.forwarded");
    assert.equal(output.frames[0].event.type, "agent-subscription.updated");
    assert.equal(output.frames[0].event.topic, "agent.subscriptions");
    assert.deepEqual(output.frames[0].event.scope, { agent: "codex", instanceId });
    assert.equal(output.frames[0].event.payload.revision, 2);
  } finally {
    forwarder.stop();
  }
});

test("agent subscription events subscribe without downstream outputs or AI session authority", () => {
  const input = new InputSocket();
  const instance = {
    id: instanceId,
    registrationToken: "instance-token",
    target: { api: "http://127.0.0.1:43124" },
  };
  const forwarder = new NodeAgentInstanceEventForwarder({ listInstances: () => [instance] } as never, undefined, {
    createSocket: () => input as unknown as WebSocket,
    appManagement: {
      accepts: () => true,
      changed: () => undefined,
    },
  });
  try {
    forwarder.start();
    input.emit("open");
    const subscribe = input.frames.find((frame) => frame.type === "subscribe");
    assert.ok(subscribe, "the instance connection receives a subscribe frame");
    assert.ok(subscribe.topics.includes("agent.subscriptions"));
    assert.ok(!subscribe.topics.includes("ai.sessions"));
  } finally {
    forwarder.stop();
  }
});

test("legacy Control Plane output receives a same-revision snapshot while a capable output keeps the built-in patch", () => {
  const input = new InputSocket();
  const instance = {
    id: instanceId,
    registrationToken: "instance-token",
    target: { api: "http://127.0.0.1:43125" },
  };
  const forwarder = new NodeAgentInstanceEventForwarder({ listInstances: () => [instance] } as never, undefined, {
    createSocket: () => input as unknown as WebSocket,
  });
  const legacyOutput = new OutputSocket();
  const capableOutput = new OutputSocket();
  forwarder.addOutput(legacyOutput as unknown as WebSocket);
  forwarder.addOutput(capableOutput as unknown as WebSocket);
  const legacyHierarchy = {
    subagents: true,
    nextInputSuggestion: true,
    resourceMentions: true,
    browserTargetMentions: true,
    instanceMentions: true,
    sideChats: true,
  };
  const capableHierarchy = { ...legacyHierarchy, builtinProviders: ["openai"] };
  forwarder.setOutputSubscription(legacyOutput as unknown as WebSocket, {}, "2026-08-25", legacyHierarchy);
  forwarder.setOutputSubscription(capableOutput as unknown as WebSocket, {}, "2026-08-25", capableHierarchy);

  const timestamp = "2026-12-22T00:00:00.000Z";
  const builtinSelection = {
    builtinProvider: "openai",
    modelName: "gpt-5",
    modelUpstreamName: "gpt-5",
  };
  const entitySelection = {
    modelEntityId: "mdl_one",
    modelName: "custom-gpt-5",
    modelUpstreamName: "custom-gpt-5",
  };
  const session = (id: string, title: string, modelSelection: Record<string, string>) => ({
    id,
    agent: "codex",
    providerSessionId: `thread-${id}`,
    title,
    status: "idle",
    phase: "unknown",
    startedAt: timestamp,
    updatedAt: timestamp,
    modelSelection,
  });
  const meta = (revision: number) => ({
    streamId: "ai_stream",
    instanceId,
    revision,
    previousRevision: revision - 1,
    traceId: `trace_${revision}`,
    generatedAt: timestamp,
    reason: "provider-event",
  });

  try {
    forwarder.start();
    input.emit("open");
    input.emit("message", JSON.stringify({
      v: 1,
      id: "event_ai_session_snapshot",
      seq: 1,
      type: "ai-session.snapshot",
      topic: "ai.sessions",
      createdAt: timestamp,
      payload: {
        meta: meta(1),
        snapshot: {
          runningCount: 0,
          waitingCount: 0,
          staleCount: 0,
          sessions: [
            session("ses_builtin", "Built-in v1", builtinSelection),
            session("ses_entity", "Entity v1", entitySelection),
          ],
          updatedAt: timestamp,
        },
      },
    }));
    input.emit("message", JSON.stringify({
      v: 1,
      id: "event_ai_session_patch",
      seq: 2,
      type: "ai-session.patch",
      topic: "ai.sessions",
      createdAt: timestamp,
      payload: {
        meta: meta(2),
        upserted: [session("ses_builtin", "Built-in v2", builtinSelection)],
        removed: [],
      },
    }));

    const legacyFrames = legacyOutput.frames.map((frame) => frame.event);
    const capableFrames = capableOutput.frames.map((frame) => frame.event);
    assert.deepEqual(legacyFrames.map((event) => [event.type, event.payload.meta.revision]), [
      ["ai-session.snapshot", 1],
      ["ai-session.snapshot", 2],
    ]);
    assert.equal(legacyFrames[1].payload.snapshot.sessions[0].title, "Built-in v2");
    assert.equal("modelSelection" in legacyFrames[1].payload.snapshot.sessions[0], false);
    assert.deepEqual(legacyFrames[1].payload.snapshot.sessions[1].modelSelection, entitySelection);
    assert.deepEqual(capableFrames.map((event) => event.type), ["ai-session.snapshot", "ai-session.patch"]);
    assert.deepEqual(capableFrames[1].payload.upserted[0].modelSelection, builtinSelection);
  } finally {
    forwarder.stop();
  }
});

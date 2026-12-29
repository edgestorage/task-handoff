import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";
import WebSocket from "ws";
import { NodeAgentInstanceEventForwarder } from "../src/events.ts";
import { createThMiniAppEventPublisher } from "../src/th-mini-apps/events.ts";

class OutputSocket extends EventEmitter {
  readyState = WebSocket.OPEN;
  bufferedAmount = 0;
  readonly frames: Array<Record<string, any>> = [];

  send(value: string) {
    this.frames.push(JSON.parse(value));
  }
}

const instanceId = "inst_0000000000000";
const appId = "th_mini_app_0000000000001";

test("th-mini-app change and snapshot events keep their authoritative topic, scope, and payload", () => {
  const forwarder = new NodeAgentInstanceEventForwarder({ listInstances: () => [] });
  const output = new OutputSocket();
  forwarder.addOutput(output as unknown as WebSocket);
  const publish = createThMiniAppEventPublisher(forwarder);
  const app = {
    id: appId,
    instanceId,
    name: "Workspace panel",
    revision: 2,
    stateRevision: 5,
    retention: "temporary",
    status: "active",
    frontend: {
      kind: "frontend",
      digest: `sha256:${"1".repeat(64)}`,
      manifestDigest: `sha256:${"2".repeat(64)}`,
      sizeBytes: 10,
      fileCount: 1,
    },
    idleSinceAt: "2026-11-26T00:00:00.000Z",
    createdAt: "2026-11-26T00:00:00.000Z",
    updatedAt: "2026-11-26T00:00:00.000Z",
  };
  const change = { type: "updated", instanceId, appId, revision: 5, stateRevision: 5, app };

  publish({ type: "th-mini-app.changed", event: change });
  publish({ type: "th-mini-app.snapshot-changed", instanceId, revision: 6 });

  assert.equal(output.frames.length, 2);
  assert.deepEqual(output.frames[0], {
    type: "node-agent.event.forwarded",
    event: {
      v: 1,
      id: output.frames[0]!.event.id,
      seq: 1,
      type: "th-mini-app.changed",
      topic: "th-mini-apps",
      createdAt: output.frames[0]!.event.createdAt,
      payload: change,
      scope: { instanceId },
    },
  });
  assert.deepEqual(output.frames[1].event, {
    v: 1,
    id: output.frames[1]!.event.id,
    seq: 2,
    type: "th-mini-app.snapshot-changed",
    topic: "th-mini-apps",
    createdAt: output.frames[1]!.event.createdAt,
    payload: { type: "th-mini-app.snapshot-changed", instanceId, revision: 6 },
    scope: { instanceId },
  });
  forwarder.stop();
});

test("an unknown future event still reaches the shared system topic without blocking th-mini-app events", () => {
  const forwarder = new NodeAgentInstanceEventForwarder({ listInstances: () => [] });
  const output = new OutputSocket();
  forwarder.addOutput(output as unknown as WebSocket);
  const publish = createThMiniAppEventPublisher(forwarder);

  publish({ type: "future-capability.changed", instanceId, payloadVersion: 2 });
  publish({ type: "th-mini-app.snapshot-changed", instanceId, revision: 7 });

  assert.equal(output.frames.length, 2);
  assert.equal(output.frames[0].event.topic, "system");
  assert.equal(output.frames[0].event.scope.instanceId, instanceId);
  assert.equal(output.frames[1].event.topic, "th-mini-apps");
  assert.equal(output.frames[1].event.payload.revision, 7);
  forwarder.stop();
});

test("an AI Session removal event revokes debug state without an extra snapshot poll", () => {
  const removed: Array<{ instanceId: string; sessionIds: readonly string[] }> = [];
  const input = Object.assign(new EventEmitter(), {
    readyState: WebSocket.OPEN,
    send() {},
    close() {},
  });
  const instance = {
    id: instanceId,
    registrationToken: "instance-token",
    target: { api: "http://127.0.0.1:43123" },
  };
  const forwarder = new NodeAgentInstanceEventForwarder({ listInstances: () => [instance] } as never, undefined, {
    createSocket: () => input as unknown as WebSocket,
    aiSessionRemoval: {
      removed(removedInstanceId, sessionIds) {
        removed.push({ instanceId: removedInstanceId, sessionIds });
      },
    },
  });
  const output = new OutputSocket();
  forwarder.addOutput(output as unknown as WebSocket);
  try {
    forwarder.start();
    input.emit("open");
    input.emit("message", JSON.stringify({
      v: 1,
      id: "event_ai_session_removed",
      seq: 1,
      type: "ai-session.patch",
      topic: "ai.sessions",
      createdAt: "2026-11-29T00:00:00.000Z",
      payload: {
        meta: {
          streamId: "ai_stream",
          instanceId,
          revision: 2,
          traceId: "trace_removed",
          generatedAt: "2026-11-29T00:00:00.000Z",
          reason: "control-action",
        },
        upserted: [],
        removed: ["ai_session_closed"],
      },
    }));
    assert.deepEqual(removed, [{ instanceId, sessionIds: ["ai_session_closed"] }]);
  } finally {
    forwarder.stop();
  }
});

test("AI Session authority events expose new sessions before the next heartbeat", () => {
  const input = Object.assign(new EventEmitter(), {
    readyState: WebSocket.OPEN,
    send() {},
    close() {},
  });
  const instance = {
    id: instanceId,
    registrationToken: "instance-token",
    target: { api: "http://127.0.0.1:43123" },
  };
  const forwarder = new NodeAgentInstanceEventForwarder({ listInstances: () => [instance] } as never, undefined, {
    createSocket: () => input as unknown as WebSocket,
  });
  forwarder.addOutput(new OutputSocket() as unknown as WebSocket);
  try {
    forwarder.start();
    input.emit("open");
    input.emit("message", JSON.stringify({
      v: 1,
      id: "event_ai_session_snapshot",
      seq: 1,
      type: "ai-session.snapshot",
      topic: "ai.sessions",
      createdAt: "2026-11-29T07:20:15.988Z",
      payload: {
        meta: {
          streamId: "ai_stream",
          instanceId,
          revision: 5,
          traceId: "trace_snapshot",
          generatedAt: "2026-11-29T07:20:15.988Z",
          reason: "control-action",
        },
        snapshot: {
          runningCount: 1,
          waitingCount: 0,
          staleCount: 0,
          sessions: [{
            id: "ais_new_before_heartbeat",
            agent: "codex",
            status: "running",
            startedAt: "2026-11-29T07:20:15.934Z",
            updatedAt: "2026-11-29T07:20:15.934Z",
          }],
          updatedAt: "2026-11-29T07:20:15.988Z",
        },
      },
    }));

    assert.equal(forwarder.aiSessionSummary(instanceId, "ais_new_before_heartbeat")?.status, "running");
    const gated = forwarder.gateHeartbeatAiSessions(instanceId, {
      protocolVersion: "2026-10-02",
      aiSessionsStreamId: "ai_stream",
      aiSessionsRevision: 4,
      aiSessions: {
        runningCount: 0,
        waitingCount: 0,
        staleCount: 0,
        sessions: [],
        updatedAt: "2026-11-29T07:20:13.000Z",
      },
    } as never);
    assert.equal("aiSessions" in gated, false);
  } finally {
    forwarder.stop();
  }
});

test("debug demand opens the instance event stream without a Control Plane output", () => {
  const removed: Array<{ instanceId: string; sessionIds: readonly string[] }> = [];
  const subscriptions: Array<Record<string, any>> = [];
  let demand = false;
  let connections = 0;
  const input = Object.assign(new EventEmitter(), {
    readyState: WebSocket.OPEN,
    send(value: string) {
      subscriptions.push(JSON.parse(value));
    },
    close() {},
  });
  const instance = {
    id: instanceId,
    registrationToken: "instance-token",
    target: { api: "http://127.0.0.1:43123" },
  };
  const forwarder = new NodeAgentInstanceEventForwarder({ listInstances: () => [instance] } as never, undefined, {
    createSocket: () => {
      connections += 1;
      return input as unknown as WebSocket;
    },
    instanceEventDemand: { wants: (candidate) => candidate.id === instanceId && demand },
    aiSessionRemoval: {
      removed(removedInstanceId, sessionIds) {
        removed.push({ instanceId: removedInstanceId, sessionIds });
      },
    },
  });
  try {
    forwarder.start();
    assert.equal(connections, 0);

    demand = true;
    forwarder.syncNow();
    assert.equal(connections, 1);
    input.emit("open");
    assert.deepEqual(subscriptions[0]?.topics, ["ai.sessions", "agent.subscriptions", "apps", "browser", "triggers", "thctl.instance-connections.changed", "instance.thctl.prepare"]);

    input.emit("message", JSON.stringify({
      v: 1,
      id: "event_ai_session_removed_without_output",
      seq: 2,
      type: "ai-session.patch",
      topic: "ai.sessions",
      createdAt: "2026-11-29T00:00:00.000Z",
      payload: {
        meta: {
          streamId: "ai_stream",
          instanceId,
          revision: 3,
          traceId: "trace_removed_without_output",
          generatedAt: "2026-11-29T00:00:00.000Z",
          reason: "control-action",
        },
        upserted: [],
        removed: ["ai_session_closed"],
      },
    }));
    assert.deepEqual(removed, [{ instanceId, sessionIds: ["ai_session_closed"] }]);
  } finally {
    forwarder.stop();
  }
});

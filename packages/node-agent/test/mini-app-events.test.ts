import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";
import WebSocket from "ws";
import { NodeAgentInstanceEventForwarder } from "../src/events.ts";
import { createMiniAppEventPublisher } from "../src/mini-apps/events.ts";

class OutputSocket extends EventEmitter {
  readyState = WebSocket.OPEN;
  bufferedAmount = 0;
  readonly frames: Array<Record<string, any>> = [];

  send(value: string) {
    this.frames.push(JSON.parse(value));
  }
}

const instanceId = "inst_0000000000000";
const appId = "mini_app_0000000000001";

test("mini-app change and snapshot events keep their authoritative topic, scope, and payload", () => {
  const forwarder = new NodeAgentInstanceEventForwarder({ listInstances: () => [] });
  const output = new OutputSocket();
  forwarder.addOutput(output as unknown as WebSocket);
  const publish = createMiniAppEventPublisher(forwarder);
  const app = {
    id: appId,
    instanceId,
    name: "Workspace panel",
    revision: 2,
    stateRevision: 5,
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

  publish({ type: "mini-app.changed", event: change });
  publish({ type: "mini-app.snapshot-changed", instanceId, revision: 6 });

  assert.equal(output.frames.length, 2);
  assert.deepEqual(output.frames[0], {
    type: "node-agent.event.forwarded",
    event: {
      v: 1,
      id: output.frames[0]!.event.id,
      seq: 1,
      type: "mini-app.changed",
      topic: "mini-apps",
      createdAt: output.frames[0]!.event.createdAt,
      payload: change,
      scope: { instanceId },
    },
  });
  assert.deepEqual(output.frames[1].event, {
    v: 1,
    id: output.frames[1]!.event.id,
    seq: 2,
    type: "mini-app.snapshot-changed",
    topic: "mini-apps",
    createdAt: output.frames[1]!.event.createdAt,
    payload: { type: "mini-app.snapshot-changed", instanceId, revision: 6 },
    scope: { instanceId },
  });
  forwarder.stop();
});

test("an unknown future event still reaches the shared system topic without blocking mini-app events", () => {
  const forwarder = new NodeAgentInstanceEventForwarder({ listInstances: () => [] });
  const output = new OutputSocket();
  forwarder.addOutput(output as unknown as WebSocket);
  const publish = createMiniAppEventPublisher(forwarder);

  publish({ type: "future-capability.changed", instanceId, payloadVersion: 2 });
  publish({ type: "mini-app.snapshot-changed", instanceId, revision: 7 });

  assert.equal(output.frames.length, 2);
  assert.equal(output.frames[0].event.topic, "system");
  assert.equal(output.frames[0].event.scope.instanceId, instanceId);
  assert.equal(output.frames[1].event.topic, "mini-apps");
  assert.equal(output.frames[1].event.payload.revision, 7);
  forwarder.stop();
});

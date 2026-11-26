import assert from "node:assert/strict";
import test from "node:test";
import { ThctlInstanceAgentTools } from "../src/web/thctl-instance-agent-tools.ts";
import { ThctlInstanceConnectionService } from "../src/web/thctl-instance-connection-service.ts";

function fixture() {
  let now = 1_800_000_000_000;
  const connections = new ThctlInstanceConnectionService({ instanceId: "instance_one", now: () => now });
  return {
    connections,
    advanceTime(ms: number) { now += ms; },
    tools: new ThctlInstanceAgentTools({ connections, now: () => now, connectionWaitMs: 1_000 }),
    immediateTools: new ThctlInstanceAgentTools({ connections, now: () => now, connectionWaitMs: 0 }),
  };
}

test("connection requests wait for instance events and return the instance-wide connection list", async () => {
  const { connections, tools } = fixture();
  const pending = tools.connection("session_one");
  const request = connections.snapshotFor("cp_one").pendingRequests[0];
  assert.ok(request);
  connections.decide("cp_one", "cp_one", request.requestRef, {
    decision: "approve",
    expectedGeneration: connections.generation,
    expectedRequestRevision: request.revision,
  });
  connections.attachChannel("cp_one", { readyState: 1, send: () => {}, close: () => {} }, "Control Plane One");
  const output = await pending;
  assert.equal(output.status, "granted");
  assert.deepEqual(output.connections, [{ controlPlaneId: "cp_one", displayName: "Control Plane One", state: "connected" }]);
});

test("a denied or expired request is reported as such instead of remaining pending", async () => {
  const deniedFixture = fixture();
  const pending = await deniedFixture.immediateTools.connection("session_one");
  assert.equal(pending.status, "pending");
  const request = deniedFixture.connections.snapshotFor("cp_one").pendingRequests[0];
  assert.ok(request);
  deniedFixture.connections.decide("cp_one", "Control Plane One", request.requestRef, {
    decision: "deny",
    expectedGeneration: deniedFixture.connections.generation,
    expectedRequestRevision: request.revision,
  });
  const denied = await deniedFixture.immediateTools.connection("session_one");
  assert.equal(denied.status, "denied");
  assert.equal(denied.requestRef, request.requestRef);
  assert.deepEqual(denied.pendingRequests, []);

  const expiredFixture = fixture();
  const expiredPending = await expiredFixture.immediateTools.connection("session_one");
  assert.equal(expiredPending.status, "pending");
  expiredFixture.advanceTime(5 * 60_000 + 1);
  const expired = await expiredFixture.immediateTools.connection("session_one");
  assert.equal(expired.status, "expired");
  assert.deepEqual(expired.pendingRequests, []);
  const retried = await expiredFixture.immediateTools.connection("session_one", { retry: true });
  assert.equal(retried.status, "pending");
  assert.notEqual(retried.requestRef, expired.requestRef);
});

test("a disconnected authorization does not suppress a fresh approval request", async () => {
  const { connections, immediateTools } = fixture();
  const first = connections.requestConnection("session_one");
  connections.decide("cp_one", "Control Plane One", first.requestRef, {
    decision: "approve",
    expectedGeneration: connections.generation,
    expectedRequestRevision: first.revision,
  });
  const socket = { readyState: 1, send: () => {}, close: () => {} };
  connections.attachChannel("cp_one", socket, "Control Plane One");
  connections.detachChannel("cp_one", socket);

  const output = await immediateTools.connection("session_one");
  assert.equal(output.status, "granted");
  assert.equal(output.connections[0]?.state, "disconnected");
  assert.equal(connections.snapshotFor("cp_one").pendingRequests.length, 1, "a new approval opportunity is visible");
});

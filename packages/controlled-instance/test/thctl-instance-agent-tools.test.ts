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

test("the default wait returns pending after one minute without expiring the approval", async (context) => {
  context.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 1_800_000_000_000 });
  const connections = new ThctlInstanceConnectionService({ instanceId: "instance_one" });
  const tools = new ThctlInstanceAgentTools({ connections });
  const result = tools.connection("session_one");
  const request = connections.snapshotFor("cp_one").pendingRequests[0];
  context.mock.timers.tick(59_999);
  const nextTurn = new Promise<string>((resolve) => setImmediate(resolve, "waiting"));
  assert.equal(await Promise.race([result, nextTurn]), "waiting");
  context.mock.timers.tick(1);
  const output = await result;
  assert.equal(output.status, "pending");
  assert.equal(output.requestRef, request.requestRef);
  assert.equal(Date.parse(request.expiresAt) - Date.now(), 4 * 60_000);
});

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

test("another AI Session joins the same pending invitation", async () => {
  const { connections, tools, immediateTools } = fixture();
  const first = tools.connection("session_one");
  const request = connections.snapshotFor("cp_one").pendingRequests[0];
  assert.ok(request);

  const joined = await immediateTools.connection("session_two");
  assert.equal(joined.status, "pending");
  assert.equal(joined.requestRef, request.requestRef);
  assert.equal(connections.snapshotFor("cp_one").pendingRequests.length, 1);
  assert.equal(connections.snapshotFor("cp_one").pendingRequests[0]?.requesterSessionId, "session_one");

  connections.decide("cp_one", "Control Plane One", request.requestRef, {
    decision: "approve",
    expectedGeneration: connections.generation,
    expectedRequestRevision: request.revision,
  });
  connections.attachChannel("cp_one", { readyState: 1, send: () => {}, close: () => {} }, "Control Plane One");
  assert.equal((await first).status, "granted");
});

test("a disconnected authorization reuses its channel without a fresh approval request", async () => {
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
  assert.deepEqual(output.pendingRequests, []);
  assert.match(output.message ?? "", /Reconnect that Control Plane/);
  assert.equal(connections.snapshotFor("cp_one").pendingRequests.length, 0, "no new approval is created");
});

test("tool output exposes the default Control Plane and tells the session to use it automatically", async () => {
  const { connections, immediateTools } = fixture();
  const request = connections.requestConnection("session_one");
  connections.decide("cp_one", "Control Plane One", request.requestRef, {
    decision: "approve",
    expectedGeneration: connections.generation,
    expectedRequestRevision: 0,
  });
  connections.connect("cp_two", "Control Plane Two", {
    expectedGeneration: connections.generation,
    displayName: "Control Plane Two",
  });
  connections.attachChannel("cp_one", { readyState: 1, send: () => {}, close: () => {} }, "Control Plane One");
  connections.attachChannel("cp_two", { readyState: 1, send: () => {}, close: () => {} }, "Control Plane Two");
  connections.setDefault("cp_two", {
    expectedGeneration: connections.generation,
    expectedDefaultRevision: 0,
  });

  const output = await immediateTools.connection("session_one");
  assert.equal(output.status, "granted");
  assert.equal(output.defaultControlPlaneId, "cp_two");
  assert.match(output.message ?? "", /use the default Control Plane automatically/);
});

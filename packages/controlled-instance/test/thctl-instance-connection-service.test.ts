import assert from "node:assert/strict";
import test from "node:test";
import { THCTL_INSTANCE_CONNECTIONS_PROTOCOL_VERSION } from "@task-handoff/protocol/thctl-instance-connections";
import {
  THCTL_INSTANCE_CONNECTION_REQUEST_TTL_MS,
  ThctlInstanceConnectionError,
  ThctlInstanceConnectionService,
  type ThctlConnectionChannelSocket,
} from "../src/web/thctl-instance-connection-service.ts";

function service(options: { now?: () => number; instanceId?: string } = {}) {
  let revision = 0;
  const changes: Array<{ generation: string; revision: number }> = [];
  const instance = new ThctlInstanceConnectionService({
    instanceId: options.instanceId || "instance_one",
    generation: "generation_one",
    now: options.now,
  });
  instance.subscribe((change) => changes.push({ generation: change.generation, revision: change.revision }));
  return { instance, changes };
}

function fakeSocket(): ThctlConnectionChannelSocket & { closed: Array<{ code?: number; reason?: string }>; sent: string[] } {
  return {
    readyState: 1,
    sent: [],
    closed: [],
    send(value: string) { this.sent.push(value); },
    close(code?: number, reason?: string) { this.closed.push({ code, reason }); this.readyState = 3; },
  };
}

test("pending requests stay visible per Control Plane and approval does not consume another panel", () => {
  const { instance } = service();
  const request = instance.requestConnection("session_x");

  assert.equal(instance.snapshotFor("cp_a").pendingRequests.length, 1);
  assert.equal(instance.snapshotFor("cp_b").pendingRequests.length, 1);

  const approved = instance.decide("cp_a", "Alpha", request.requestRef, {
    decision: "approve",
    expectedGeneration: instance.generation,
    expectedRequestRevision: 0,
  });
  assert.equal(approved.requestRevision, 1);

  assert.equal(instance.snapshotFor("cp_a").pendingRequests.length, 0, "A already decided");
  assert.equal(instance.snapshotFor("cp_b").pendingRequests.length, 1, "B still has its own chance");
  assert.deepEqual(instance.snapshotFor("cp_b").connections.map((entry) => entry.controlPlaneId), ["cp_a"]);

  const denied = instance.decide("cp_b", "Bravo", request.requestRef, {
    decision: "deny",
    expectedGeneration: instance.generation,
    expectedRequestRevision: 1,
  });
  assert.equal(denied.decision, "deny");
  assert.equal(instance.snapshotFor("cp_b").pendingRequests.length, 0);
  assert.equal(instance.snapshotFor("cp_b").connections.length, 1);
});

test("the same request cannot be decided twice by one Control Plane and stale revisions fail", () => {
  const { instance } = service();
  const request = instance.requestConnection("session_x");
  instance.decide("cp_a", "Alpha", request.requestRef, {
    decision: "approve",
    expectedGeneration: instance.generation,
    expectedRequestRevision: 0,
  });
  assert.throws(
    () => instance.decide("cp_a", "Alpha", request.requestRef, {
      decision: "approve",
      expectedGeneration: instance.generation,
      expectedRequestRevision: 1,
    }),
    (error: unknown) => error instanceof ThctlInstanceConnectionError && error.code === "THCTL_CONNECTION_ALREADY_DECIDED",
  );
  const second = instance.requestConnection("session_y");
  assert.throws(
    () => instance.decide("cp_b", "Bravo", second.requestRef, {
      decision: "approve",
      expectedGeneration: instance.generation,
      expectedRequestRevision: 3,
    }),
    (error: unknown) => error instanceof ThctlInstanceConnectionError && error.code === "THCTL_CONNECTION_REQUEST_STALE",
  );
  assert.throws(
    () => instance.decide("cp_c", "Charlie", second.requestRef, {
      decision: "approve",
      expectedGeneration: "generation_old",
      expectedRequestRevision: 0,
    }),
    (error: unknown) => error instanceof ThctlInstanceConnectionError && error.code === "THCTL_CONNECTION_GENERATION_STALE",
  );
});

test("channel state is authoritative, revisioned, and independent per Control Plane", () => {
  const { instance, changes } = service();
  const request = instance.requestConnection("session_x");
  instance.decide("cp_a", "Alpha", request.requestRef, {
    decision: "approve",
    expectedGeneration: instance.generation,
    expectedRequestRevision: 0,
  });
  instance.decide("cp_b", "Bravo", request.requestRef, {
    decision: "approve",
    expectedGeneration: instance.generation,
    expectedRequestRevision: 1,
  });

  const socketA = fakeSocket();
  const attached = instance.attachChannel("cp_a", socketA);
  assert.equal(attached.generation, "generation_one");
  assert.equal(instance.snapshotFor("cp_b").connections.find((entry) => entry.controlPlaneId === "cp_a")?.connection.state, "connected");

  assert.equal(instance.detachChannel("cp_a", socketA), true);
  assert.equal(instance.snapshotFor("cp_b").connections.find((entry) => entry.controlPlaneId === "cp_a")?.connection.state, "disconnected");
  assert.equal(instance.detachChannel("cp_a", socketA), false, "stale socket close is ignored");

  const revisions = changes.map((change) => change.revision);
  assert.deepEqual(revisions, [...revisions].sort((left, right) => left - right));
  assert.equal(new Set(revisions).size, revisions.length, "every state change advances revision once");
});

test("revocation is scoped to one Control Plane and invalidates only its channel", () => {
  const { instance } = service();
  const request = instance.requestConnection("session_x");
  for (const [controlPlaneId, displayName] of [["cp_a", "Alpha"], ["cp_b", "Bravo"]]) {
    instance.decide(controlPlaneId!, displayName!, request.requestRef, {
      decision: "approve",
      expectedGeneration: instance.generation,
      expectedRequestRevision: controlPlaneId === "cp_a" ? 0 : 1,
    });
  }
  const socketA = fakeSocket();
  const socketB = fakeSocket();
  instance.attachChannel("cp_a", socketA);
  instance.attachChannel("cp_b", socketB);
  const authorizationA = instance.snapshotFor("cp_a").connections.find((entry) => entry.controlPlaneId === "cp_a")!;

  assert.throws(
    () => instance.revoke("cp_a", {
      expectedGeneration: instance.generation,
      expectedAuthorizationRevision: authorizationA.authorizationRevision + 1,
    }),
    (error: unknown) => error instanceof ThctlInstanceConnectionError && error.code === "THCTL_CONNECTION_AUTHORIZATION_STALE",
  );
  const result = instance.revoke("cp_a", {
    expectedGeneration: instance.generation,
    expectedAuthorizationRevision: authorizationA.authorizationRevision,
  });
  assert.equal(result.controlPlaneId, "cp_a");
  assert.equal(socketA.closed[0]?.code, 4002);
  assert.equal(socketB.closed.length, 0, "B keeps its channel");
  const remaining = instance.snapshotFor("cp_b").connections.map((entry) => entry.controlPlaneId);
  assert.deepEqual(remaining, ["cp_b"]);
  assert.equal(instance.snapshotFor("cp_b").connections[0]?.connection.state, "connected");
});

test("requests expire after the approval window and expired requests cannot be approved", () => {
  let now = Date.parse("2026-11-26T00:00:00.000Z");
  const { instance } = service({ now: () => now });
  const request = instance.requestConnection("session_x");
  now += THCTL_INSTANCE_CONNECTION_REQUEST_TTL_MS + 1;
  assert.equal(instance.snapshotFor("cp_a").pendingRequests.length, 0);
  assert.throws(
    () => instance.decide("cp_a", "Alpha", request.requestRef, {
      decision: "approve",
      expectedGeneration: instance.generation,
      expectedRequestRevision: 0,
    }),
    (error: unknown) => error instanceof ThctlInstanceConnectionError && error.code === "THCTL_CONNECTION_REQUEST_STALE",
  );
});

test("closing one AI Session cancels only that session's pending request", () => {
  const { instance } = service();
  const first = instance.requestConnection("session_x");
  const second = instance.requestConnection("session_y");
  assert.equal(instance.cleanupSession("session_x"), 1);
  assert.deepEqual(instance.snapshotFor("cp_a").pendingRequests.map((entry) => entry.requestRef), [second.requestRef]);
  assert.equal(instance.snapshotFor("cp_a").pendingRequests[0]?.requesterSessionId, "session_y");
  assert.equal(instance.requestConnection("session_x").requestRef !== first.requestRef, true);
});

test("snapshot keeps protocol version and monotonic revision across reconnect", () => {
  const { instance } = service();
  const before = instance.snapshotFor("cp_a");
  assert.equal(before.protocolVersion, THCTL_INSTANCE_CONNECTIONS_PROTOCOL_VERSION);
  assert.equal(before.generation, "generation_one");
  instance.requestConnection("session_x");
  const after = instance.snapshotFor("cp_a");
  assert.ok(after.revision > before.revision);
});

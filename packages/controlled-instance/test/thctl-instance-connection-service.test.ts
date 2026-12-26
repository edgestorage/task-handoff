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

test("the first decision resolves the instance invitation for every Control Plane", () => {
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

  assert.equal(instance.snapshotFor("cp_a").pendingRequests.length, 0);
  assert.equal(instance.snapshotFor("cp_b").pendingRequests.length, 0, "A's approval consumed the invitation for B");
  assert.deepEqual(instance.snapshotFor("cp_b").connections.map((entry) => entry.controlPlaneId), ["cp_a"]);
  assert.equal(instance.requestOutcome(request.requestRef)?.state, "decided");
  assert.throws(
    () => instance.decide("cp_b", "Bravo", request.requestRef, {
      decision: "approve",
      expectedGeneration: instance.generation,
      expectedRequestRevision: 1,
    }),
    (error: unknown) => error instanceof ThctlInstanceConnectionError && error.code === "THCTL_CONNECTION_REQUEST_STALE",
  );
});

test("a denial resolves the invitation for every Control Plane without authorizing the caller", () => {
  const { instance } = service();
  const request = instance.requestConnection("session_x");

  instance.decide("cp_a", "Alpha", request.requestRef, {
    decision: "deny",
    expectedGeneration: instance.generation,
    expectedRequestRevision: 0,
  });

  assert.equal(instance.snapshotFor("cp_a").pendingRequests.length, 0);
  assert.equal(instance.snapshotFor("cp_b").pendingRequests.length, 0);
  assert.equal(instance.snapshotFor("cp_b").connections.length, 0);
  assert.deepEqual(instance.requestOutcome(request.requestRef)?.decisions, [{ controlPlaneId: "cp_a", decision: "deny" }]);
  assert.throws(
    () => instance.decide("cp_b", "Bravo", request.requestRef, {
      decision: "approve",
      expectedGeneration: instance.generation,
      expectedRequestRevision: 1,
    }),
    (error: unknown) => error instanceof ThctlInstanceConnectionError && error.code === "THCTL_CONNECTION_REQUEST_STALE",
  );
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
  instance.connect("cp_b", "Bravo", {
    expectedGeneration: instance.generation,
    displayName: "Bravo",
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
  instance.decide("cp_a", "Alpha", request.requestRef, {
    decision: "approve",
    expectedGeneration: instance.generation,
    expectedRequestRevision: 0,
  });
  instance.connect("cp_b", "Bravo", {
    expectedGeneration: instance.generation,
    displayName: "Bravo",
  });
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

test("late approval has its own continuation deadline and requires the matching selected target", () => {
  let now = Date.parse("2026-11-26T00:00:00.000Z");
  const { instance } = service({ now: () => now });
  const request = instance.requestConnection("session_x");
  const read = () => instance.continuationState(request.requestRef, "session_x");
  now += THCTL_INSTANCE_CONNECTION_REQUEST_TTL_MS - 1_000;
  assert.equal(read()?.remainingMs, 1_000);
  instance.decide("cp_a", "Alpha", request.requestRef, {
    decision: "approve", expectedGeneration: instance.generation, expectedRequestRevision: 0,
  });
  now += 2_000;
  assert.equal(read()?.remainingMs, 58_000);
  instance.connect("cp_b", "Bravo", { expectedGeneration: instance.generation, displayName: "Bravo" });
  instance.attachChannel("cp_b", fakeSocket());
  assert.equal(read()?.ready, false);
  instance.attachChannel("cp_a", fakeSocket());
  assert.equal(read()?.ready, false);
  instance.setDefault("cp_a", { expectedGeneration: instance.generation, expectedDefaultRevision: 0 });
  assert.equal(read()?.ready, true);
  now += 58_000;
  assert.equal(read(), undefined);
  assert.equal(instance.authorizedConnections().length, 2);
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

test("AI Sessions share one instance invitation and waiters control cancellation", () => {
  const { instance } = service();
  const notices: boolean[] = [];
  instance.subscribe((_event, requested) => notices.push(requested));
  const first = instance.requestConnection("session_x");
  const second = instance.requestConnection("session_y");
  assert.deepEqual(notices, [true]);
  assert.equal(second.requestRef, first.requestRef);
  assert.equal(instance.snapshotFor("cp_a").pendingRequests.length, 1);
  assert.equal(instance.snapshotFor("cp_a").pendingRequests[0]?.requesterSessionId, "session_x");
  assert.equal(instance.latestRequestForSession("session_x")?.requestRef, first.requestRef);
  assert.equal(instance.latestRequestForSession("session_y")?.requestRef, first.requestRef);

  assert.equal(instance.cleanupSession("session_x"), 0);
  assert.equal(instance.snapshotFor("cp_a").pendingRequests[0]?.requestRef, first.requestRef);
  assert.equal(instance.latestRequestForSession("session_x"), undefined);
  assert.equal(instance.latestRequestForSession("session_y")?.requestRef, first.requestRef);

  assert.equal(instance.cleanupSession("session_y"), 1);
  assert.equal(instance.snapshotFor("cp_a").pendingRequests.length, 0);
  assert.equal(instance.requestOutcome(first.requestRef)?.state, "cancelled");
  assert.notEqual(instance.requestConnection("session_x").requestRef, first.requestRef);
});

test("active connect reuses an existing authorization and resolves the invitation for every Control Plane", () => {
  const { instance } = service();
  const invitation = instance.requestConnection("session_x");
  const first = instance.connect("cp_a", "Alpha", {
    expectedGeneration: instance.generation,
    displayName: "Alpha",
  });
  assert.equal(first.authorizationRevision, 1);
  assert.equal(instance.snapshotFor("cp_a").pendingRequests.length, 0);
  assert.equal(instance.snapshotFor("cp_b").pendingRequests.length, 0, "connecting one Control Plane consumed the invitation");
  assert.equal(instance.requestOutcome(invitation.requestRef)?.state, "decided");

  const repeated = instance.connect("cp_a", "Alpha", {
    expectedGeneration: instance.generation,
    displayName: "Alpha",
  });
  assert.equal(repeated.authorizationRevision, 1, "reconnecting reuses the durable authorization");
  assert.equal(repeated.authorizedAt, first.authorizedAt);
  assert.equal(instance.snapshotFor("cp_a").connections.length, 1);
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

test("default Control Plane selection is instance-authoritative, revisioned, and idempotent", () => {
  const { instance } = service();
  const request = instance.requestConnection("session_x");
  instance.decide("cp_a", "Alpha", request.requestRef, {
    decision: "approve",
    expectedGeneration: instance.generation,
    expectedRequestRevision: 0,
  });
  assert.equal(instance.snapshotFor("cp_a").defaultControlPlaneId, undefined);
  assert.equal(instance.snapshotFor("cp_a").defaultControlPlaneRevision, 0);

  const selected = instance.setDefault("cp_a", {
    expectedGeneration: instance.generation,
    expectedDefaultRevision: 0,
  });
  assert.equal(selected.controlPlaneId, "cp_a");
  assert.equal(selected.defaultRevision, 1);
  const snapshot = instance.snapshotFor("cp_a");
  assert.equal(snapshot.defaultControlPlaneId, "cp_a");
  assert.equal(snapshot.defaultControlPlaneRevision, 1);
  assert.equal(instance.defaultControlPlaneId(), "cp_a");

  const repeated = instance.setDefault("cp_a", {
    expectedGeneration: instance.generation,
    expectedDefaultRevision: 1,
  });
  assert.equal(repeated.defaultRevision, 1);
  assert.equal(repeated.snapshotRevision, snapshot.revision, "repeating the same default does not churn revisions");

  assert.throws(
    () => instance.setDefault("cp_a", {
      expectedGeneration: instance.generation,
      expectedDefaultRevision: 0,
    }),
    (error: unknown) => error instanceof ThctlInstanceConnectionError && error.code === "THCTL_CONNECTION_DEFAULT_STALE",
  );
  assert.throws(
    () => instance.setDefault("cp_b", {
      expectedGeneration: instance.generation,
      expectedDefaultRevision: 1,
    }),
    (error: unknown) => error instanceof ThctlInstanceConnectionError && error.code === "THCTL_CONNECTION_AUTHORIZATION_REQUIRED",
  );
});

test("switching and revoking the default Control Plane advances the default revision", () => {
  const { instance } = service();
  const request = instance.requestConnection("session_x");
  instance.decide("cp_a", "Alpha", request.requestRef, {
    decision: "approve",
    expectedGeneration: instance.generation,
    expectedRequestRevision: 0,
  });
  instance.connect("cp_b", "Bravo", {
    expectedGeneration: instance.generation,
    displayName: "Bravo",
  });
  instance.setDefault("cp_a", { expectedGeneration: instance.generation, expectedDefaultRevision: 0 });
  const switched = instance.setDefault("cp_b", { expectedGeneration: instance.generation, expectedDefaultRevision: 1 });
  assert.equal(switched.defaultRevision, 2);
  assert.equal(instance.snapshotFor("cp_a").defaultControlPlaneId, "cp_b");

  const authorizationB = instance.snapshotFor("cp_b").connections.find((entry) => entry.controlPlaneId === "cp_b")!;
  instance.revoke("cp_b", {
    expectedGeneration: instance.generation,
    expectedAuthorizationRevision: authorizationB.authorizationRevision,
  });
  const afterRevoke = instance.snapshotFor("cp_a");
  assert.equal(afterRevoke.defaultControlPlaneId, undefined);
  assert.equal(afterRevoke.defaultControlPlaneRevision, 3);
  assert.equal(instance.defaultControlPlaneId(), undefined);
});

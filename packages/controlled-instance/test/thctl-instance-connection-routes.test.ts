import assert from "node:assert/strict";
import { once } from "node:events";
import test from "node:test";
import Fastify from "fastify";
import websocket from "@fastify/websocket";
import WebSocket from "ws";
import {
  THCTL_INSTANCE_CONNECTIONS_CONTROL_PLANE_HEADER,
  THCTL_INSTANCE_CONNECTIONS_PATH,
  THCTL_INSTANCE_CONNECTIONS_PRIVATE_CHANNEL_PATH,
  THCTL_INSTANCE_CONNECTIONS_USER_HEADER,
} from "@task-handoff/protocol/thctl-instance-connections";
import { ThctlInstanceConnectionService } from "../src/web/thctl-instance-connection-service.ts";
import { registerThctlInstanceConnectionRoutes } from "../src/web/thctl-instance-connection-routes.ts";
import { WebEventBus } from "../src/web/events.ts";

const TOKEN = "registration-token-for-thctl-connection-tests";

function headers(controlPlaneId = "cp_a") {
  return {
    authorization: `Bearer ${TOKEN}`,
    [THCTL_INSTANCE_CONNECTIONS_CONTROL_PLANE_HEADER]: controlPlaneId,
    [THCTL_INSTANCE_CONNECTIONS_USER_HEADER]: "user_one",
  };
}

async function fixture() {
  const service = new ThctlInstanceConnectionService({ instanceId: "instance_one", generation: "generation_one" });
  const app = Fastify();
  await app.register(websocket);
  const events = new WebEventBus();
  const unsubscribe = service.subscribe((notice) => events.publish(notice.type, notice));
  app.addHook("onClose", async () => { unsubscribe(); });
  app.get("/api/events", { websocket: true }, (socket) => {
    events.connect(socket);
  });
  registerThctlInstanceConnectionRoutes({ app, service, registrationToken: TOKEN });
  await app.listen({ host: "127.0.0.1", port: 0 });
  const address = app.server.address();
  assert.ok(address && typeof address === "object");
  return { app, service, port: address.port };
}

function waitForMessage(socket: WebSocket, predicate: (value: Record<string, any>) => boolean) {
  return new Promise<Record<string, any>>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("Timed out waiting for a channel message.")), 5_000);
    const listener = (raw: WebSocket.RawData) => {
      const value = JSON.parse(String(raw)) as Record<string, any>;
      if (!predicate(value)) return;
      clearTimeout(timer);
      socket.off("message", listener);
      resolve(value);
    };
    socket.on("message", listener);
  });
}

test("snapshot, decision, revoke and public events share one revision stream", async () => {
  const { app, service, port } = await fixture();
  try {
    const unauthenticated = await app.inject({ method: "GET", url: THCTL_INSTANCE_CONNECTIONS_PATH });
    assert.equal(unauthenticated.statusCode, 403);

    const events = new WebSocket(`ws://127.0.0.1:${port}/api/events`, { headers: headers("cp_a") });
    await once(events, "open");
    const request = service.requestConnection("session_one");
    const initialEvent = await waitForMessage(events, (value) => value.type === "thctl.instance-connections.changed");
    assert.equal(initialEvent.topic, "instances");
    assert.deepEqual(Object.keys(initialEvent.payload).sort(), ["generation", "instanceId", "revision", "type"]);
    assert.equal(initialEvent.payload.generation, "generation_one");

    const snapshot = await app.inject({ method: "GET", url: THCTL_INSTANCE_CONNECTIONS_PATH, headers: headers("cp_a") });
    assert.equal(snapshot.statusCode, 200);
    const snapshotData = snapshot.json().data;
    assert.deepEqual(snapshotData.pendingRequests.map((entry: any) => entry.requestRef), [request.requestRef]);

    const changed = waitForMessage(events, (value) => value.type === "thctl.instance-connections.changed" && value.payload.revision > initialEvent.payload.revision);
    const decision = await app.inject({
      method: "POST",
      url: `${THCTL_INSTANCE_CONNECTIONS_PATH}/requests/${encodeURIComponent(request.requestRef)}/decision`,
      headers: headers("cp_a"),
      payload: { decision: "approve", expectedGeneration: "generation_one", expectedRequestRevision: 0 },
    });
    assert.equal(decision.statusCode, 200, decision.body);
    const decisionData = decision.json().data;
    assert.equal(decisionData.decision, "approve");
    assert.ok((await changed).payload.revision >= decisionData.snapshotRevision);

    const afterApproval = await app.inject({ method: "GET", url: THCTL_INSTANCE_CONNECTIONS_PATH, headers: headers("cp_b") });
    assert.equal(afterApproval.json().data.pendingRequests.length, 1, "B still sees its own approval opportunity");
    assert.equal(afterApproval.json().data.connections[0].controlPlaneId, "cp_a");

    const staleRevoke = await app.inject({
      method: "DELETE",
      url: `${THCTL_INSTANCE_CONNECTIONS_PATH}/connections/cp_a`,
      headers: headers("cp_a"),
      payload: { expectedGeneration: "generation_one", expectedAuthorizationRevision: 99 },
    });
    assert.equal(staleRevoke.statusCode, 409);

    const revoke = await app.inject({
      method: "DELETE",
      url: `${THCTL_INSTANCE_CONNECTIONS_PATH}/connections/cp_a`,
      headers: headers("cp_a"),
      payload: { expectedGeneration: "generation_one", expectedAuthorizationRevision: 1 },
    });
    assert.equal(revoke.statusCode, 200, revoke.body);
    const finalSnapshot = await app.inject({ method: "GET", url: THCTL_INSTANCE_CONNECTIONS_PATH, headers: headers("cp_a") });
    assert.equal(finalSnapshot.json().data.connections.length, 0);
    events.close();
  } finally {
    await app.close();
  }
});

test("private channel requires the verified Control Plane identity and marks disconnect on close", async () => {
  const { app, service, port } = await fixture();
  try {
    const request = service.requestConnection("session_one");
    service.decide("cp_a", "Alpha", request.requestRef, {
      decision: "approve",
      expectedGeneration: "generation_one",
      expectedRequestRevision: 0,
    });

    const wrongIdentity = new WebSocket(`ws://127.0.0.1:${port}${THCTL_INSTANCE_CONNECTIONS_PRIVATE_CHANNEL_PATH}`, { headers: headers("cp_b") });
    await new Promise<void>((resolve, reject) => {
      wrongIdentity.once("open", () => resolve());
      wrongIdentity.once("error", reject);
    });
    wrongIdentity.send(JSON.stringify({
      type: "hello",
      protocolVersion: "2026-11-26",
      controlPlaneId: "cp_a",
      displayName: "Alpha",
    }));
    await new Promise<void>((resolve) => wrongIdentity.once("close", () => resolve()));
    const afterRejected = await app.inject({ method: "GET", url: THCTL_INSTANCE_CONNECTIONS_PATH, headers: headers("cp_b") });
    assert.equal(afterRejected.json().data.connections.find((entry: any) => entry.controlPlaneId === "cp_a").connection.state, "connecting");

    const channel = new WebSocket(`ws://127.0.0.1:${port}${THCTL_INSTANCE_CONNECTIONS_PRIVATE_CHANNEL_PATH}`, { headers: headers("cp_a") });
    await new Promise<void>((resolve, reject) => {
      channel.once("open", () => resolve());
      channel.once("error", reject);
    });
    channel.send(JSON.stringify({
      type: "hello",
      protocolVersion: "2026-11-26",
      controlPlaneId: "cp_a",
      displayName: "Alpha",
    }));
    const ready = await waitForMessage(channel, (value) => value.type === "ready");
    assert.equal(ready.generation, "generation_one");

    const connected = await app.inject({ method: "GET", url: THCTL_INSTANCE_CONNECTIONS_PATH, headers: headers("cp_a") });
    assert.equal(connected.json().data.connections[0].connection.state, "connected");

    channel.close();
    await new Promise((resolve) => setTimeout(resolve, 50));
    const disconnected = await app.inject({ method: "GET", url: THCTL_INSTANCE_CONNECTIONS_PATH, headers: headers("cp_a") });
    assert.equal(disconnected.json().data.connections[0].connection.state, "disconnected");
  } finally {
    await app.close();
  }
});

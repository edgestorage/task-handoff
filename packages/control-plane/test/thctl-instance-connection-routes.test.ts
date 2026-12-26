import assert from "node:assert/strict";
import { once } from "node:events";
import test from "node:test";
import Fastify from "fastify";
import websocket from "@fastify/websocket";
import type { WebSocket as WebSocketClient } from "ws";
import { z } from "zod";
import { AuthorizationConnectionRegistry } from "../src/control-plane/auth/authorization-connections.ts";
import type { ControlPlaneUserAuthorizationContext, InteractiveActor } from "../src/control-plane/auth/authorization.ts";
import { THCTL_INSTANCE_CONNECTIONS_USER_HEADER } from "@task-handoff/protocol/thctl-instance-connections";
import { ControlPlaneEventBus } from "../src/control-plane/events/bus.ts";
import { registerThctlInstanceConnectionRoutes } from "../src/control-plane/http/thctl-instance-connection-routes.ts";
import { setControlPlaneRequestActor } from "../src/control-plane/http/request-actor.ts";

const actor: ControlPlaneUserAuthorizationContext = {
  type: "user",
  userId: "user_one",
  identityId: "identity_one",
  roleIds: ["role_one"],
  permissionIds: ["instances:interactive"],
  nodeScope: { kind: "all" },
  instanceScope: { kind: "inherit-node-scope" },
  authorizationRevision: 1,
  requiresPasswordChange: false,
};
const timestamp = "2026-11-26T00:00:00.000Z";

async function fixture(caller: InteractiveActor = actor) {
  const app = Fastify();
  await app.register(websocket);
  const requests: Array<{ path: string; method: string; body?: unknown }> = [];
  const activations: string[] = [];
  const revocations: string[] = [];
  const audits: Array<Record<string, unknown>> = [];
  const service = {
    async requireControlledInstance(instanceId: string) {
      return {
        id: instanceId,
        nodeId: "node_one",
        capabilities: {
          features: {
            thctlInstanceConnections: {
              supported: true,
              protocolVersion: "2026-11-26",
              providers: ["codex", "opencode"],
              authorizationScopes: ["instance"],
              defaultSelection: true,
              activeConnect: true,
            },
          },
        },
      };
    },
    proxyPrivateStore: { controlPlaneId: () => "control_plane_one" },
    async thctlInstanceConnectionsRequest(_instanceId: string, path: string, init: RequestInit) {
      assert.equal(new Headers(init.headers).get(THCTL_INSTANCE_CONNECTIONS_USER_HEADER), actor.userId);
      requests.push({
        path,
        method: init.method || "GET",
        ...(init.body ? { body: JSON.parse(String(init.body)) } : {}),
      });
      if (init.method === "GET") return {
        protocolVersion: "2026-11-26", instanceId: _instanceId, generation: "generation_one", revision: 1, pendingRequests: [], connections: [],
      };
      if (init.method === "PUT" && path.endsWith("/connect")) {
        return {
          generation: "generation_one",
          controlPlaneId: "control_plane_one",
          authorizationRevision: 3,
          snapshotRevision: 5,
          authorizedAt: timestamp,
        };
      }
      if (init.method === "PUT") {
        return {
          generation: "generation_one",
          controlPlaneId: "control_plane_one",
          defaultRevision: 2,
          snapshotRevision: 4,
          setAt: timestamp,
        };
      }
      if (init.method === "POST") {
        return {
          generation: "generation_one",
          requestRef: "request_one",
          decision: JSON.parse(String(init.body)).decision,
          requestRevision: 1,
          snapshotRevision: 2,
          decidedAt: timestamp,
        };
      }
      return {
        generation: "generation_one",
        controlPlaneId: "control_plane_one",
        snapshotRevision: 3,
        revokedAt: timestamp,
      };
    },
  };
  const auth = {
    users: {
      store: {
        audit: {
          async put(value: Record<string, unknown>) {
            audits.push(value);
          },
        },
      },
    },
  };
  const channel = {
    displayName() {
      return "Control Plane One";
    },
    address() {
      return "http://192.168.139.109:33009";
    },
    async activate(instanceId: string) {
      activations.push(instanceId);
    },
    async revoke(instanceId: string) {
      revocations.push(instanceId);
    },
  };
  const authorizationConnections = new AuthorizationConnectionRegistry();
  const events = new ControlPlaneEventBus();
  app.addHook("onRequest", async (request) => {
    setControlPlaneRequestActor(request, caller);
  });
  app.setErrorHandler((error, _request, reply) => {
    if (error instanceof z.ZodError) {
      reply.code(400).send({
        error: {
          code: "VALIDATION_ERROR",
          message: error.issues.map((issue) => `${issue.path.join(".") || "body"}: ${issue.message}`).join("; "),
        },
      });
      return;
    }
    throw error;
  });
  registerThctlInstanceConnectionRoutes({
    app,
    service: service as never,
    auth: auth as never,
    authorizationConnections,
    events,
    channel: channel as never,
  });
  return { app, requests, activations, revocations, audits, authorizationConnections, events };
}

for (const accessMode of ["owner", "shared"] as const) {
  test(`${accessMode} thctl lookup and decisions use the binding user and audit the actual account`, async (context) => {
    const caller = {
      ...actor, type: "cloud-account" as const, accountId: accessMode === "shared" ? "acct_two" : "acct_one",
      ownerAccountId: "acct_one", accessMode, bindingId: "binding_one", bindingRevision: 1, accessRoleId: "role_viewer",
      deviceSessionId: "session_one", deviceTrustPinId: "pin_one", ...(accessMode === "shared" ? { shareGrantId: "share_one", shareRevision: 1 } : {}),
    };
    const current = await fixture(caller);
    context.after(() => current.app.close());
    const url = "/api/controlled-instances/instance_one/thctl-instance-connections";
    const snapshot = await current.app.inject({ method: "GET", url });
    assert.equal(snapshot.statusCode, 200, snapshot.body);
    for (const decision of ["approve", "deny"]) {
      const response = await current.app.inject({ method: "POST", url: `${url}/requests/request_one/decision`,
        payload: { decision, expectedGeneration: "generation_one", expectedRequestRevision: 0, userId: "not_the_binding_user" } });
      assert.equal(response.statusCode, 200, response.body);
      const audit = current.audits.at(-1)!;
      assert.equal(audit.actorUserId, actor.userId);
      assert.equal((audit.details as Record<string, unknown>).accountId, caller.accountId);
    }
    assert.deepEqual(current.activations, ["instance_one"]);
    caller.permissionIds = [];
    assert.equal((await current.app.inject({ method: "GET", url })).statusCode, 403);
  });
}

test("managed thctl decision route validates path parameters separately from and forwards only the decision body", async () => {
  const current = await fixture();
  const payload = {
    decision: "approve",
    expectedGeneration: "generation_one",
    expectedRequestRevision: 0,
  };

  const response = await current.app.inject({
    method: "POST",
    url: "/api/controlled-instances/instance_one/thctl-instance-connections/requests/request_one/decision",
    payload,
  });

  assert.equal(response.statusCode, 200);
  assert.deepEqual(current.requests, [{
    path: "/api/thctl-instance-connections/requests/request_one/decision",
    method: "POST",
    body: payload,
  }]);
  assert.deepEqual(current.activations, ["instance_one"]);
  assert.deepEqual(current.audits.map(({ action, targetId }) => ({ action, targetId })), [{
    action: "thctl-instance.approve",
    targetId: "request_one",
  }]);
  await current.app.close();
});

test("managed thctl decision route strips extra body fields", async () => {
  const current = await fixture();
  const response = await current.app.inject({
    method: "POST",
    url: "/api/controlled-instances/instance_one/thctl-instance-connections/requests/request_one/decision",
    payload: {
      decision: "approve",
      expectedGeneration: "generation_one",
      expectedRequestRevision: 0,
      requestRef: "injected_from_body",
    },
  });

  assert.equal(response.statusCode, 200);
  assert.deepEqual(current.requests, [{
    path: "/api/thctl-instance-connections/requests/request_one/decision",
    method: "POST",
    body: {
      decision: "approve",
      expectedGeneration: "generation_one",
      expectedRequestRevision: 0,
    },
  }]);
  assert.deepEqual(current.activations, ["instance_one"]);
  await current.app.close();
});

test("managed thctl revoke route validates its own path parameters and forwards the revision body", async () => {
  const current = await fixture();
  const payload = { expectedGeneration: "generation_one", expectedAuthorizationRevision: 2 };

  const response = await current.app.inject({
    method: "DELETE",
    url: "/api/controlled-instances/instance_one/thctl-instance-connections/connections/control_plane_one",
    payload,
  });

  assert.equal(response.statusCode, 200);
  assert.deepEqual(current.requests, [{
    path: "/api/thctl-instance-connections/connections/control_plane_one",
    method: "DELETE",
    body: payload,
  }]);
  assert.deepEqual(current.revocations, ["instance_one"]);
  await current.app.close();
});

test("managed thctl revoke route rejects another Control Plane before forwarding", async () => {
  const current = await fixture();
  const response = await current.app.inject({
    method: "DELETE",
    url: "/api/controlled-instances/instance_one/thctl-instance-connections/connections/control_plane_other",
    payload: { expectedGeneration: "generation_one", expectedAuthorizationRevision: 2 },
  });

  assert.equal(response.statusCode, 403);
  assert.equal(current.requests.length, 0);
  assert.deepEqual(current.revocations, []);
  await current.app.close();
});

test("managed thctl default route forwards only the CAS body for the authenticated Control Plane", async () => {
  const current = await fixture();
  const payload = { expectedGeneration: "generation_one", expectedDefaultRevision: 1 };
  const response = await current.app.inject({
    method: "PUT",
    url: "/api/controlled-instances/instance_one/thctl-instance-connections/default",
    payload,
  });

  assert.equal(response.statusCode, 200, response.body);
  assert.deepEqual(current.requests, [{
    path: "/api/thctl-instance-connections/default",
    method: "PUT",
    body: payload,
  }]);
  assert.equal(response.json().data.controlPlaneId, "control_plane_one");
  assert.deepEqual(current.audits.map(({ action, targetId }) => ({ action, targetId })), [{
    action: "thctl-instance.default",
    targetId: "control_plane_one",
  }]);
  await current.app.close();
});

test("managed thctl active connect forwards the instance generation and activates the channel", async () => {
  const current = await fixture();
  const response = await current.app.inject({
    method: "PUT",
    url: "/api/controlled-instances/instance_one/thctl-instance-connections/connect",
    payload: { expectedGeneration: "generation_one" },
  });

  assert.equal(response.statusCode, 200, response.body);
  assert.deepEqual(current.requests, [{
    path: "/api/thctl-instance-connections/connect",
    method: "PUT",
    body: {
      expectedGeneration: "generation_one",
      displayName: "Control Plane One",
      address: "http://192.168.139.109:33009",
    },
  }]);
  assert.deepEqual(current.activations, ["instance_one"]);
  assert.equal(response.json().data.authorizationRevision, 3);
  assert.deepEqual(current.audits.map(({ action, targetId }) => ({ action, targetId })), [{
    action: "thctl-instance.connect",
    targetId: "control_plane_one",
  }]);
  await current.app.close();
});

test("legacy per-instance event sockets receive Control Plane notifications without reconnecting", async () => {
  const current = await fixture();
  await current.app.ready();
  const client = await (current.app as unknown as { injectWS: (url: string) => Promise<WebSocketClient> })
    .injectWS("/api/controlled-instances/instance_one/thctl-instance-connections/events");
  try {
    current.events.publish("thctl.instance-connections.changed", {
      type: "thctl.instance-connections.changed",
      instanceId: "instance_one",
      generation: "generation_one",
      revision: 3,
    }, { topic: "instances", scope: { instanceId: "instance_one" } });
    const [message] = await once(client, "message");
    assert.deepEqual(JSON.parse(String(message)), {
      type: "thctl.instance-connections.changed",
      instanceId: "instance_one",
      generation: "generation_one",
      revision: 3,
    });
    assert.equal(current.authorizationConnections.size(), 1);
    assert.equal(
      current.authorizationConnections.invalidate(actor.userId, actor.authorizationRevision + 1),
      1,
    );
    const [code, reason] = await once(client, "close");
    assert.equal(code, 4001);
    assert.match(String(reason), /Authorization changed/);
  } finally {
    client.terminate();
    for (const socket of (current.app as unknown as { websocketServer: { clients: Set<WebSocketClient> } }).websocketServer.clients) {
      socket.terminate();
    }
    await current.app.close();
  }
});

import assert from "node:assert/strict";
import { EventEmitter, once } from "node:events";
import type { AddressInfo } from "node:net";
import test from "node:test";
import Fastify from "fastify";
import websocket from "@fastify/websocket";
import WebSocket from "ws";
import {
  THCTL_INSTANCE_CONNECTIONS_CONTROL_PLANE_HEADER,
  THCTL_INSTANCE_CONNECTIONS_PATH,
  THCTL_INSTANCE_CONNECTIONS_PRIVATE_CHANNEL_PATH,
  THCTL_INSTANCE_CONNECTIONS_USER_HEADER,
  THCTL_INSTANCE_CONNECTIONS_WEBSOCKET_SUBPROTOCOL,
} from "@task-handoff/protocol/thctl-instance-connections";
import {
  registerThctlInstanceConnectionRoutes,
  thctlInstanceConnectionIdentityHeaders,
} from "../src/instances/thctl-instance-connection-routes.ts";
import { createInstanceProxyMetrics, registerInstanceProxyRoutes } from "../src/instances/proxy-routes.ts";

function appFixture(options: Parameters<typeof registerThctlInstanceConnectionRoutes>[1] extends never ? never : Partial<Parameters<typeof registerThctlInstanceConnectionRoutes>[1]> = {}) {
  const app = Fastify();
  registerThctlInstanceConnectionRoutes(app, {
    instanceBase: async () => "http://instance.internal:8080",
    instanceCredential: () => "instance-registration-token",
    diagnostic: () => undefined,
    ...options,
  });
  return app;
}

test("verified Control Plane identity is required and normalized", () => {
  assert.deepEqual(thctlInstanceConnectionIdentityHeaders({
    [THCTL_INSTANCE_CONNECTIONS_CONTROL_PLANE_HEADER]: " cp_one ",
    [THCTL_INSTANCE_CONNECTIONS_USER_HEADER]: ["user_one", "ignored"],
  }), {
    [THCTL_INSTANCE_CONNECTIONS_CONTROL_PLANE_HEADER]: "cp_one",
    [THCTL_INSTANCE_CONNECTIONS_USER_HEADER]: "user_one",
  });
  assert.throws(
    () => thctlInstanceConnectionIdentityHeaders({ [THCTL_INSTANCE_CONNECTIONS_USER_HEADER]: "user_one" }),
    (error: unknown) => (error as { code?: string }).code === "THCTL_CONNECTION_IDENTITY_MISSING",
  );
  assert.throws(
    () => thctlInstanceConnectionIdentityHeaders({
      [THCTL_INSTANCE_CONNECTIONS_CONTROL_PLANE_HEADER]: "cp_one",
      [THCTL_INSTANCE_CONNECTIONS_USER_HEADER]: "user_one",
    }, "cp_two"),
    (error: unknown) => (error as { code?: string }).code === "THCTL_CONNECTION_CONTROL_PLANE_MISMATCH",
  );
});

test("dedicated HTTP transport injects the instance token and verified identity", async () => {
  let upstream: { url: string; init: RequestInit } | undefined;
  const app = appFixture({
    fetchImpl: async (url, init) => {
      upstream = { url: String(url), init: init || {} };
      return new Response(JSON.stringify({ data: { revision: 3 } }), { status: 200, headers: { "content-type": "application/json" } });
    },
  });
  try {
    const response = await app.inject({
      method: "POST",
      url: "/api/node-agent/instances/inst_one/thctl-instance-connections/http",
      headers: {
        [THCTL_INSTANCE_CONNECTIONS_CONTROL_PLANE_HEADER]: "cp_one",
        [THCTL_INSTANCE_CONNECTIONS_USER_HEADER]: "user_one",
        authorization: "Bearer must-not-be-forwarded",
      },
      payload: {
        path: `${THCTL_INSTANCE_CONNECTIONS_PATH}/requests/thcreq_one/decision`,
        method: "POST",
        headers: { "content-type": "application/json", authorization: "Bearer must-not-be-forwarded", "x-forged": "yes" },
        body: JSON.stringify({ decision: "approve", expectedGeneration: "g", expectedRequestRevision: 0 }),
      },
    });
    assert.equal(response.statusCode, 200, response.body);
    assert.equal(upstream?.url, `http://instance.internal:8080${THCTL_INSTANCE_CONNECTIONS_PATH}/requests/thcreq_one/decision`);
    const headers = upstream?.init.headers as Record<string, string>;
    assert.equal(headers.authorization, "Bearer instance-registration-token");
    assert.equal(headers[THCTL_INSTANCE_CONNECTIONS_CONTROL_PLANE_HEADER], "cp_one");
    assert.equal(headers[THCTL_INSTANCE_CONNECTIONS_USER_HEADER], "user_one");
    assert.equal(headers["x-forged"], undefined);
    assert.equal(upstream?.init.method, "POST");

    const forbidden = await app.inject({
      method: "POST",
      url: "/api/node-agent/instances/inst_one/thctl-instance-connections/http",
      headers: {
        [THCTL_INSTANCE_CONNECTIONS_CONTROL_PLANE_HEADER]: "cp_one",
        [THCTL_INSTANCE_CONNECTIONS_USER_HEADER]: "user_one",
      },
      payload: { path: "/api/internal/model-environment", method: "PUT" },
    });
    assert.equal(forbidden.statusCode, 403);

    const missingIdentity = await app.inject({
      method: "POST",
      url: "/api/node-agent/instances/inst_one/thctl-instance-connections/http",
      payload: { path: THCTL_INSTANCE_CONNECTIONS_PATH, method: "GET" },
    });
    assert.equal(missingIdentity.statusCode, 403);
  } finally {
    await app.close();
  }
});

test("the generic instance proxy cannot reach managed thctl endpoints", async () => {
  const app = Fastify();
  registerInstanceProxyRoutes(app, {
    fetchImpl: async () => { throw new Error("must not reach upstream"); },
    metrics: createInstanceProxyMetrics(),
    instanceBase: async () => "http://127.0.0.1:9",
    syncModelEnvironment: async () => undefined,
    diagnostic: () => undefined,
  });
  try {
    for (const path of [THCTL_INSTANCE_CONNECTIONS_PATH, THCTL_INSTANCE_CONNECTIONS_PRIVATE_CHANNEL_PATH]) {
      const response = await app.inject({
        method: "POST",
        url: "/api/node-agent/instances/inst_one/proxy",
        payload: { path, method: "GET" },
      });
      assert.equal(response.statusCode, 403, path);
      assert.equal(response.json().error.code, "INSTANCE_ENDPOINT_PRIVATE");
    }
  } finally {
    await app.close();
  }
});

test("dedicated websocket transport forwards identity and requires the private subprotocol", async () => {
  const app = Fastify();
  await app.register(websocket);
  let upstreamHeaders: Record<string, string> | undefined;
  let upstreamProtocols: string | string[] | undefined;
  registerThctlInstanceConnectionRoutes(app, {
    instanceBase: async () => "http://127.0.0.1:9",
    instanceCredential: () => "instance-registration-token",
    diagnostic: () => undefined,
    webSocketFactory: (_url, protocols, options) => {
      upstreamHeaders = options.headers;
      upstreamProtocols = protocols;
      const upstream = new EventEmitter() as EventEmitter & { readyState: number; send: () => void; close: () => void };
      upstream.readyState = 0;
      upstream.send = () => undefined;
      upstream.close = () => { upstream.readyState = 3; upstream.emit("close"); };
      setImmediate(() => { upstream.readyState = 1; upstream.emit("open"); });
      return upstream as unknown as WebSocket;
    },
  });
  await app.listen({ host: "127.0.0.1", port: 0 });
  const { port } = app.server.address() as AddressInfo;
  const identity = {
    [THCTL_INSTANCE_CONNECTIONS_CONTROL_PLANE_HEADER]: "cp_one",
    [THCTL_INSTANCE_CONNECTIONS_USER_HEADER]: "user_one",
  };
  const client = new WebSocket(
    `ws://127.0.0.1:${port}/api/node-agent/instances/inst_one/thctl-instance-connections/ws${THCTL_INSTANCE_CONNECTIONS_PRIVATE_CHANNEL_PATH}`,
    THCTL_INSTANCE_CONNECTIONS_WEBSOCKET_SUBPROTOCOL,
    { headers: identity },
  );
  try {
    await new Promise<void>((resolve, reject) => {
      client.once("open", resolve);
      client.once("error", reject);
    });
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(upstreamHeaders?.authorization, "Bearer instance-registration-token");
    assert.equal(upstreamHeaders?.[THCTL_INSTANCE_CONNECTIONS_CONTROL_PLANE_HEADER], "cp_one");
    assert.equal(upstreamHeaders?.[THCTL_INSTANCE_CONNECTIONS_USER_HEADER], "user_one");
    assert.deepEqual(upstreamProtocols, [THCTL_INSTANCE_CONNECTIONS_WEBSOCKET_SUBPROTOCOL]);

    const noSubprotocol = new WebSocket(
      `ws://127.0.0.1:${port}/api/node-agent/instances/inst_one/thctl-instance-connections/ws${THCTL_INSTANCE_CONNECTIONS_PRIVATE_CHANNEL_PATH}`,
      { headers: identity },
    );
    noSubprotocol.on("error", () => undefined);
    await new Promise<void>((resolve) => noSubprotocol.once("close", () => resolve()));
  } finally {
    client.close();
    await app.close();
  }
});

test("dedicated websocket proxy carries an independent attachment and whole binary messages", { timeout: 5000 }, async () => {
  const instance = Fastify();
  const node = Fastify();
  let client: WebSocket | undefined;
  try {
    await instance.register(websocket);
    instance.get(THCTL_INSTANCE_CONNECTIONS_PRIVATE_CHANNEL_PATH, { websocket: true }, (socket, request) => {
      socket.on("message", (data, binary) => socket.send(data, { binary }));
      socket.send(JSON.stringify({ query: request.query, identity: request.headers[THCTL_INSTANCE_CONNECTIONS_CONTROL_PLANE_HEADER] }));
    });
    const instanceOrigin = await instance.listen({ host: "127.0.0.1", port: 0 });
    await node.register(websocket);
    registerThctlInstanceConnectionRoutes(node, {
      instanceBase: () => instanceOrigin,
      instanceCredential: () => "instance-registration-token",
    });
    const nodeOrigin = await node.listen({ host: "127.0.0.1", port: 0 });
    const endpoint = new URL(`/api/node-agent/instances/inst_one/thctl-instance-connections/ws${THCTL_INSTANCE_CONNECTIONS_PRIVATE_CHANNEL_PATH}`, nodeOrigin);
    endpoint.protocol = "ws:";
    const attachmentId = "a".repeat(43);
    endpoint.searchParams.set("attach", attachmentId);
    client = new WebSocket(endpoint, THCTL_INSTANCE_CONNECTIONS_WEBSOCKET_SUBPROTOCOL, {
      headers: {
        [THCTL_INSTANCE_CONNECTIONS_CONTROL_PLANE_HEADER]: "cp_one",
        [THCTL_INSTANCE_CONNECTIONS_USER_HEADER]: "user_one",
      },
    });
    const [hello, helloBinary] = await once(client, "message");
    assert.equal(helloBinary, false);
    assert.deepEqual(JSON.parse(String(hello)), { query: { attach: attachmentId }, identity: "cp_one" });
    const payload = Buffer.alloc(384 * 1024, 0x87);
    const response = once(client, "message");
    client.send(payload);
    const [body, binary] = await response;
    assert.equal(binary, true);
    assert.deepEqual(body, payload);
  } finally {
    client?.terminate();
    await node.close();
    await instance.close();
  }
});

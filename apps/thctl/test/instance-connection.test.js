import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  THCTL_INSTANCE_BROKER_HTTP_PATH,
  THCTL_INSTANCE_CLI_CONTROL_PLANE_ENV,
  THCTL_INSTANCE_CLI_CREDENTIAL_ENV,
  THCTL_INSTANCE_CLI_ENDPOINT_ENV,
} from "@task-handoff/protocol/internal/thctl-instance-cli";
import { CliProfileStore } from "../src/config.ts";
import { instanceConnectionProvider } from "../src/instance-connection.ts";
import { createFakeControlPlane } from "./helpers/fake-control-plane.js";

const ENDPOINT = "http://127.0.0.1:4321";

async function identityResponse(fake) {
  return await fake.fetchImpl(`${fake.origin}/api/control-plane/identity`);
}

function contextWith(fake, requests, options = {}) {
  const env = {
    [THCTL_INSTANCE_CLI_ENDPOINT_ENV]: ENDPOINT,
    [THCTL_INSTANCE_CLI_CREDENTIAL_ENV]: "i".repeat(43),
    ...(options.controlPlaneId ? { [THCTL_INSTANCE_CLI_CONTROL_PLANE_ENV]: options.controlPlaneId } : {}),
  };
  const fetchImpl = async (input, init = {}) => {
    const url = new URL(typeof input === "string" || input instanceof URL ? input.toString() : input.url);
    requests.push({ url: url.toString(), init });
    if (url.pathname === "/api/control-plane/identity" && url.origin === ENDPOINT) {
      return await identityResponse(fake);
    }
    if (url.pathname === THCTL_INSTANCE_BROKER_HTTP_PATH && url.origin === ENDPOINT) {
      const forwarded = JSON.parse(String(init.body));
      if (forwarded.path === "/api/control-plane/identity") return await identityResponse(fake);
      if (options.broker) return await options.broker(forwarded);
      return new Response(JSON.stringify({ data: { ok: true } }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    return new Response(JSON.stringify({ error: { code: "NOT_FOUND", message: `${url.pathname} not found` } }), {
      status: 404,
      headers: { "content-type": "application/json" },
    });
  };
  return {
    env,
    fetchImpl,
    yes: false,
    signal: new AbortController().signal,
    sleep: async () => {},
    output: { json: false, warn() {} },
    store: new CliProfileStore(fs.mkdtempSync(path.join(os.tmpdir(), "thctl-instance-connection-"))),
  };
}

test("ordinary thctl commands use the instance broker without a stored profile", async () => {
  const fake = createFakeControlPlane();
  const requests = [];
  const provider = instanceConnectionProvider(contextWith(fake, requests));
  assert.ok(provider);
  const connection = await provider();
  assert.equal(connection.profile.label, "instance-connection");

  requests.length = 0;
  await connection.client.auth.identity();
  const broker = requests.find((request) => new URL(request.url).pathname === THCTL_INSTANCE_BROKER_HTTP_PATH);
  assert.ok(broker);
  assert.equal(broker.init.method, "POST");
  assert.equal(new Headers(broker.init.headers).get("authorization"), `Bearer ${"i".repeat(43)}`);
  assert.deepEqual(JSON.parse(broker.init.body), {
    method: "GET",
    path: "/api/control-plane/identity",
    headers: { accept: "application/json" },
  });
});

test("instance environment is absent outside a managed thctl shell", () => {
  assert.equal(instanceConnectionProvider({ env: {}, store: {}, fetchImpl: async () => new Response() }), undefined);
});

test("mutating requests require --yes and forward the verified control plane and write confirmation", async () => {
  const fake = createFakeControlPlane();
  const requests = [];
  const context = contextWith(fake, requests, { controlPlaneId: "cp_fakecp0000000" });
  const connection = await instanceConnectionProvider(context)();
  requests.length = 0;

  await assert.rejects(connection.client.thctlConnections.decide("instance_one", "request_one", {
    decision: "approve",
    expectedGeneration: "generation_one",
    expectedRequestRevision: 1,
  }), (error) => {
    assert.equal(error.code, "CLI_CONFIRMATION_REQUIRED");
    return true;
  });
  assert.equal(requests.length, 0);

  context.yes = true;
  await assert.rejects(connection.client.thctlConnections.decide("instance_one", "request_one", {
    decision: "approve",
    expectedGeneration: "generation_one",
    expectedRequestRevision: 1,
  }));
  const broker = requests.find((request) => new URL(request.url).pathname === THCTL_INSTANCE_BROKER_HTTP_PATH);
  assert.ok(broker);
  const body = JSON.parse(broker.init.body);
  assert.equal(body.method, "POST");
  assert.equal(body.controlPlaneId, "cp_fakecp0000000");
  assert.equal(body.writeConfirmed, true);
  assert.match(body.path, /^\/api\/controlled-instances\/instance_one\/thctl-instance-connections\/requests\//);
});

test("managed writes wait for Web approval and retry the same request", async () => {
  const fake = createFakeControlPlane();
  const requests = [];
  const forwardedRequests = [];
  const expiresAt = new Date(Date.now() + 60_000).toISOString();
  const context = contextWith(fake, requests, {
    broker: async (forwarded) => {
      forwardedRequests.push(forwarded);
      const headers = new Headers(forwarded.headers);
      if (forwarded.path === "/api/operation-approvals/approval_one/status") {
        return Response.json({ data: { id: "approval_one", status: "approved", expiresAt } });
      }
      if (forwarded.path === "/api/nodes/node_one/settings/external-listener" && forwarded.method === "PATCH") {
        if (!headers.has("x-task-handoff-approval-id")) {
          return Response.json({ data: { kind: "operation-approval", id: "approval_one", status: "pending", expiresAt } }, { status: 202 });
        }
        assert.equal(headers.get("x-task-handoff-approval-id"), "approval_one");
        return Response.json({ data: { bindScope: "all-ipv4", port: 8091, host: "0.0.0.0", status: "listening", source: "persisted" } });
      }
      return Response.json({ error: { code: "NOT_FOUND", message: `${forwarded.method} ${forwarded.path} not found` } }, { status: 404 });
    },
  });
  context.yes = true;
  const connection = await instanceConnectionProvider(context)();
  const listener = await connection.client.nodeAdmin.updateExternalListener("node_one", { bindScope: "all-ipv4", port: 8091 });

  assert.equal(listener.port, 8091);
  assert.deepEqual(forwardedRequests.map((request) => `${request.method} ${request.path}`), [
    "PATCH /api/nodes/node_one/settings/external-listener",
    "GET /api/operation-approvals/approval_one/status",
    "PATCH /api/nodes/node_one/settings/external-listener",
  ]);
  assert.equal(new Headers(forwardedRequests[0].headers).has("x-task-handoff-approval-id"), false);
  assert.equal(new Headers(forwardedRequests[2].headers).get("x-task-handoff-approval-id"), "approval_one");
});

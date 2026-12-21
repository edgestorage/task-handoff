import assert from "node:assert/strict";
import { once } from "node:events";
import test from "node:test";
import websocket from "@fastify/websocket";
import Fastify from "fastify";
import WebSocket from "ws";
import { CLOUD_NODE_INSTALL_CAPABILITY, OutboundConnectionRegistrationResponseSchema } from "@task-handoff/cloud-contracts";
import type { ControlPlaneActor } from "../src/control-plane/auth/authorization.ts";
import { CloudNodeInstallProxy } from "../src/control-plane/cloud-connectivity/node-install-proxy.ts";
import { registerInstallManagement } from "../src/control-plane/http/node-install-routes.ts";
import { setControlPlaneRequestActor } from "../src/control-plane/http/request-actor.ts";

const origin = "https://cloud.example.test";
const binding = { bindingId: "binding_one", bindingRevision: 3 };
const registration = OutboundConnectionRegistrationResponseSchema.parse({ type: "registered", ...binding,
  reportedControlPlaneId: "control_plane_local", controlPlaneId: "cp_one", leaseExpiresAt: "2126-01-01T00:00:00Z",
  capabilities: [CLOUD_NODE_INSTALL_CAPABILITY, "future"] });
const actor: ControlPlaneActor = { type: "cloud-account", ...binding, accountId: "account_shared", ownerAccountId: "account_owner",
  deviceSessionId: "device_one", accessMode: "shared", accessRoleId: "role_one", roleIds: [], permissionIds: ["secrets:manage"],
  nodeScope: { kind: "all" }, authorizationRevision: 1 };
const installId = "install_one";
const approved = { installId, revision: 3, status: "approved", nodeId: "node_one", nodeHandle: "nrh_node_one",
  candidates: [], expiresAt: "2126-01-01T00:00:00Z" };
const decision = { action: "approve", nodeId: approved.nodeId, fingerprint: `sha256:${"a".repeat(43)}`, expectedRevision: 2 };

function fixture(request: (payload: unknown) => Promise<unknown> = async () => approved) {
  const state = { status: "active" as const, ...binding, serviceOrigin: origin, cloudControlPlaneId: registration.controlPlaneId };
  const claims: string[] = [];
  const proxy = new CloudNodeInstallProxy({ state: { snapshot: () => state }, request, approved: handle => claims.push(handle) });
  proxy.registered(registration);
  return { state, claims, proxy };
}

for (const scenario of ["forbidden", "disconnected", "unavailable"]) {
  test(`cloud install watch distinguishes ${scenario} from other close causes`, async context => {
    const app = Fastify();
    context.after(() => app.close());
    await app.register(websocket);
    app.addHook("onRequest", async request => { setControlPlaneRequestActor(request, actor); });
    const { proxy } = fixture(async () => { throw Object.assign(new Error("unavailable"), { statusCode: 503 }); });
    if (scenario === "disconnected") proxy.registered();
    registerInstallManagement(app, "cloud", proxy, async () => scenario === "forbidden" ? { ...actor, permissionIds: [] } : actor);
    const address = await app.listen({ host: "127.0.0.1", port: 0 });
    const socket = new WebSocket(`${address.replace("http:", "ws:")}/api/node-install/cloud/intents/${installId}/events`);
    const [code] = await once(socket, "close", { signal: AbortSignal.timeout(3000) });
    assert.equal(code, scenario === "forbidden" ? 1008 : 1011);
  });
}

test("installation requires negotiated support, current binding, exact origin and live role permissions", async () => {
  const calls: unknown[] = [];
  const { proxy, state } = fixture(async payload => { calls.push(payload); return approved; });
  proxy.registered({ ...registration, capabilities: undefined });
  await assert.rejects(proxy.create(actor, origin), { statusCode: 503 });
  proxy.registered(registration);
  await assert.rejects(proxy.create(actor, "https://other.test"), { statusCode: 409 });
  await assert.rejects(proxy.restore(installId, { ...actor, permissionIds: [] }), { statusCode: 403 });
  await assert.rejects(proxy.decide(installId, decision, { ...actor, bindingRevision: 2 }), { statusCode: 403 });
  await assert.rejects(proxy.restore(installId, { ...actor, bindingId: "binding_old" }), { statusCode: 403 });
  state.bindingRevision++;
  await assert.rejects(proxy.restore(installId, actor), { statusCode: 503 });
  assert.deepEqual(calls, []);
  state.bindingRevision--;
  await proxy.restore(installId, actor);
  assert.deepEqual(calls, [{ action: "read", installId, ...binding, actorId: actor.accountId }]);
});

test("reconnection wakes subscriptions without trusting a stale response or publishing a node handle", async () => {
  const deferred = Promise.withResolvers<unknown>();
  const { proxy, claims } = fixture(() => deferred.promise);
  let wakes = 0;
  const unsubscribe = proxy.subscribe(installId, actor, () => { wakes++; });
  const pending = proxy.decide(installId, decision, actor);
  proxy.registered();
  proxy.changed({ installId, revision: 2 });
  assert.equal(wakes, 0);
  proxy.registered({ ...registration });
  proxy.changed({ installId: "install_other", revision: 3 });
  assert.equal(wakes, 1);
  unsubscribe();
  proxy.changed({ installId, revision: 3 });
  assert.equal(wakes, 1);
  deferred.resolve(approved);
  await assert.rejects(pending, { code: "NODE_INSTALL_BINDING_CHANGED" });
  const snapshot = await proxy.restore(installId, actor);
  assert.equal(snapshot.status, "approved");
  assert.equal("nodeHandle" in snapshot, false);
  assert.deepEqual(claims, []);
});

test("only a matching explicit approval starts a claim; recovery reads never claim or announce online", async () => {
  for (const wrong of [{ revision: 4 }, { installId: "install_other" }, { nodeId: "node_other" }]) {
    const { proxy, claims } = fixture(async () => ({ ...approved, ...wrong }));
    await assert.rejects(proxy.decide(installId, decision, actor), { statusCode: 502 });
    assert.deepEqual(claims, []);
  }
  let lost = true;
  const { proxy, claims } = fixture(async () => {
    if (lost) { lost = false; throw new Error("connection closed"); }
    return approved;
  });
  await assert.rejects(proxy.decide(installId, decision, actor), /connection closed/);
  const restored = await proxy.restore(installId, actor);
  assert.deepEqual(claims, []);
  assert.deepEqual(await proxy.decide(installId, decision, actor), restored);
  assert.equal("online" in restored, false);
  assert.deepEqual(claims, [approved.nodeHandle]);
});

import assert from "node:assert/strict";
import crypto from "node:crypto";
import test from "node:test";
import Fastify from "fastify";
import { registerThMiniAppRoutes } from "../src/control-plane/http/th-mini-app-routes.ts";
import { setControlPlaneRequestActor } from "../src/control-plane/http/request-actor.ts";
import { ThMiniAppRecordSchema } from "@task-handoff/protocol/th-mini-apps";

const digest = `sha256:${"b".repeat(64)}`;
const timestamp = "2026-11-26T00:00:00.000Z";
const token = "a".repeat(43);
const actorRef = `actor_${crypto.createHash("sha256").update("system\0th-mini-app-route-test").digest("hex").slice(0, 48)}`;
const record = {
  id: "th_mini_app_one",
  instanceId: "instance_one",
  name: "Checks",
  revision: 3,
  stateRevision: 5,
  retention: "temporary" as const,
  status: "active" as const,
  frontend: { kind: "frontend" as const, digest, sizeBytes: 10, fileCount: 1 },
  hasBackend: true,
  idleSinceAt: timestamp,
  createdAt: timestamp,
  updatedAt: timestamp,
};
const requestBinding = {
  instanceId: "instance_one",
  appId: "th_mini_app_one",
  revision: record.revision,
  frontendDigest: digest,
};
const debugRequest = {
  requestRef: "th_mini_app_debug_request_one",
  binding: requestBinding,
  state: "pending" as const,
  createdAt: timestamp,
  updatedAt: timestamp,
  expiresAt: "2026-11-26T00:01:00.000Z",
  debugSessionRef: "th_mini_app_debug_session_one",
};

function createFixture() {
  const calls: Array<{ method: string; args: unknown[] }> = [];
  const service = {
    async requireControlledInstance(instanceId: string) {
      return { id: instanceId, nodeId: "node_one" };
    },
    async thMiniAppSnapshot(instanceId: string) {
      calls.push({ method: "snapshot", args: [instanceId] });
      return { instanceId, revision: 5, apps: [record], settings: { maxTemporaryApps: 20, temporaryIdleAfterMs: null }, temporaryAppCount: 1 };
    },
    async thMiniAppEvents(instanceId: string, after: number, limit?: number) {
      calls.push({ method: "events", args: [instanceId, after, limit] });
      return { instanceId, revision: 5, events: [], resetRequired: false };
    },
    async acquireThMiniAppOpening(instanceId: string, appId: string, input: unknown) {
      calls.push({ method: "opening", args: [instanceId, appId, input] });
      return {
        leaseId: "lease_one",
        instanceId,
        appId,
        revision: record.revision,
        frontendDigest: digest,
        expiresAt: timestamp,
        app: record,
      };
    },
    async createThMiniAppFrontendRuntimeSession(lease: { instanceId: string; appId: string; leaseId: string }) {
      calls.push({ method: "runtime", args: [lease.instanceId, lease.appId, lease.leaseId] });
    },
    async authorizeThMiniAppEntryDocument(instanceId: string, appId: string, leaseId: string, actorRef: string, input: unknown) {
      calls.push({ method: "entry-authorize", args: [instanceId, appId, leaseId, actorRef, input] });
      return {
        entryDocumentUrl: `/api/th-mini-app-runtime/${token}/index.html`,
        expiresAt: timestamp,
      };
    },
    async thMiniAppDebugRequests(instanceId: string) {
      calls.push({ method: "debug-requests", args: [instanceId] });
      return { instanceId, requests: [debugRequest] };
    },
    async createThMiniAppDebugRequest(instanceId: string, appId: string, input: unknown, actorRef: string) {
      calls.push({ method: "debug-create", args: [instanceId, appId, input, actorRef] });
      return debugRequest;
    },
    async claimThMiniAppDebug(instanceId: string, appId: string, requestRef: string, input: unknown, actorRef: string) {
      calls.push({ method: "debug-claim", args: [instanceId, appId, requestRef, input, actorRef] });
      return {
        requestRef,
        debugSessionRef: debugRequest.debugSessionRef,
        binding: requestBinding,
        expiresAt: debugRequest.expiresAt,
      };
    },
    async denyThMiniAppDebug(instanceId: string, appId: string, requestRef: string) {
      calls.push({ method: "debug-deny", args: [instanceId, appId, requestRef] });
      return { requestRef, denied: true };
    },
    async activateThMiniAppDebug(instanceId: string, appId: string, requestRef: string, input: unknown, actorRef: string, origin: string) {
      calls.push({ method: "debug-activate", args: [instanceId, appId, requestRef, input, actorRef, origin] });
      return {
        debugSession: {
          debugSessionRef: debugRequest.debugSessionRef,
          targetRef: "th_mini_app_debug_target_one",
          binding: { ...requestBinding, viewId: "view_one", bridgeSessionId: "bridge_one", openingLeaseId: "lease_one", actorRef },
          status: "opening",
          createdAt: timestamp,
          updatedAt: timestamp,
          expiresAt: "2026-11-26T00:10:00.000Z",
        },
        host: {
          hostToken: "host_token_one",
          hostRelayPath: "/api/controlled-instances/instance_one/th-mini-apps/th_mini_app_one/debug/host/th_mini_app_debug_target_one",
          expiresAt: "2026-11-26T00:10:00.000Z",
        },
        cdpWebSocketUrl: "wss://control.example/api/controlled-instances/instance_one/th-mini-apps/th_mini_app_one/debug/cdp/th_mini_app_debug_target_one",
        cdpToken: "cdp_token_one",
      };
    },
    async closeThMiniAppDebugSession(instanceId: string, appId: string, debugSessionRef: string, actorRef: string) {
      calls.push({ method: "debug-close", args: [instanceId, appId, debugSessionRef, actorRef] });
      return { closed: true };
    },
    async thMiniAppFrontendRuntimeFile(runtimeToken: string, path: string) {
      calls.push({ method: "runtime-file", args: [runtimeToken, path] });
      if (path === "locked.html") {
        throw Object.assign(new Error("The TH Mini App entry document has not been authorized for this opening."), {
          statusCode: 403,
          code: "TH_MINI_APP_ENTRY_DOCUMENT_NOT_AUTHORIZED",
        });
      }
      if (path === "index.html") {
        return {
          bytes: Buffer.from('<!doctype html><html><head><base href="https://example.com"><link rel="stylesheet" href="./style.css"></head><body><script type="module" src="./app.js"></script></body></html>'),
          contentType: "text/html",
          digest,
          entryDocument: {
            backend: { available: true, methods: [], capabilities: [] },
            capabilities: { invoke: true, cancel: true, catalog: true },
            handshakeNonce: "n".repeat(32),
          },
        };
      }
      return { bytes: Buffer.from("body { color: red; }"), contentType: "text/css", digest };
    },
  };
  const app = Fastify();
  app.addHook("onRequest", (request, _reply, done) => {
    setControlPlaneRequestActor(request, { type: "system", reason: "th-mini-app-route-test" });
    done();
  });
  registerThMiniAppRoutes(app, service as never);
  return { app, calls };
}

test("th-mini-app Control Plane routes proxy node-agent state without a second index", async () => {
  const { app, calls } = createFixture();

  const snapshot = await app.inject({ method: "GET", url: "/api/controlled-instances/instance_one/th-mini-apps" });
  assert.equal(snapshot.statusCode, 200, snapshot.body);
  assert.equal(snapshot.json().data.apps[0].id, record.id);
  assert.equal(snapshot.json().data.apps[0].hasBackend, true);
  assert.equal("backend" in snapshot.json().data.apps[0], false);
  const projected = ThMiniAppRecordSchema.parse({
    ...record,
    backend: { kind: "backend", digest, manifestDigest: digest, sizeBytes: 10, fileCount: 1 },
  });
  assert.equal("backend" in projected, false);

  const events = await app.inject({ method: "GET", url: "/api/controlled-instances/instance_one/th-mini-apps/events?after=4&limit=25" });
  assert.equal(events.statusCode, 200);

  const opening = await app.inject({
    method: "POST",
    url: "/api/controlled-instances/instance_one/th-mini-apps/th_mini_app_one/openings",
    payload: { clientRequestId: "open_one", expectedRevision: 3, frontendDigest: digest },
  });
  assert.equal(opening.statusCode, 201);
  assert.equal(opening.json().data.leaseId, "lease_one");
  assert.equal("runtimeEntryUrl" in opening.json().data, false);

  const authorization = await app.inject({
    method: "POST",
    url: "/api/controlled-instances/instance_one/th-mini-apps/th_mini_app_one/openings/lease_one/entry-document",
    payload: { bridgeSessionId: "bridge_one", handshakeNonce: "n".repeat(32) },
  });
  assert.equal(authorization.statusCode, 200, authorization.body);
  assert.equal(authorization.json().data.entryDocumentUrl, `/api/th-mini-app-runtime/${token}/index.html`);

  const locked = await app.inject({ method: "GET", url: `/api/th-mini-app-runtime/${token}/locked.html` });
  assert.equal(locked.statusCode, 403, locked.body);

  const entry = await app.inject({
    method: "GET",
    url: `/api/th-mini-app-runtime/${token}/index.html`,
    headers: { host: "control.example", "x-forwarded-proto": "https" },
  });
  assert.equal(entry.statusCode, 200, entry.body);
  assert.equal(entry.headers["content-type"], "text/html; charset=utf-8");
  assert.equal(entry.headers["cache-control"], "private, no-store");
  assert.equal(entry.headers["x-th-mini-app-file-digest"], digest);
  assert.match(String(entry.headers["content-security-policy"]), /sandbox allow-scripts/);
  assert.match(String(entry.headers["content-security-policy"]), /script-src https:\/\/control\.example\/api\/th-mini-app-runtime\/a{43}\//);
  assert.doesNotMatch(entry.body, /<base\b/i);
  assert.match(entry.body, /__taskHandoffThMiniAppNavigationGuard/);
  assert.match(entry.body, /task-handoff.th-mini-app-bridge-handshake/);
  assert.match(entry.body, /href="\.\/style\.css"/);
  assert.match(entry.body, /src="\.\/app\.js"/);

  const runtimeFile = await app.inject({ method: "GET", url: `/api/th-mini-app-runtime/${token}/assets/style.css` });
  assert.equal(runtimeFile.statusCode, 200);
  assert.equal(runtimeFile.headers["access-control-allow-origin"], "*");
  assert.equal(runtimeFile.headers["content-type"], "text/css");
  assert.equal(runtimeFile.body, "body { color: red; }");

  assert.deepEqual(calls, [
    { method: "snapshot", args: ["instance_one"] },
    { method: "events", args: ["instance_one", 4, 25] },
    { method: "opening", args: ["instance_one", "th_mini_app_one", { clientRequestId: "open_one", expectedRevision: 3, frontendDigest: digest }] },
    { method: "runtime", args: ["instance_one", "th_mini_app_one", "lease_one"] },
    { method: "entry-authorize", args: ["instance_one", "th_mini_app_one", "lease_one", actorRef, { bridgeSessionId: "bridge_one", handshakeNonce: "n".repeat(32) }] },
    { method: "runtime-file", args: [token, "locked.html"] },
    { method: "runtime-file", args: [token, "index.html"] },
    { method: "runtime-file", args: [token, "assets/style.css"] },
  ]);
  await app.close();
});

test("th-mini-app entry authorization cannot be bypassed by a direct token document request", async () => {
  const { app } = createFixture();
  const response = await app.inject({ method: "GET", url: `/api/th-mini-app-runtime/${token}/locked.html` });
  assert.equal(response.statusCode, 403);
  assert.match(response.body, /not been authorized/);
  await app.close();
});

test("TH Mini App debug routes project opaque requests and bind host actor and origin server-side", async () => {
  const { app, calls } = createFixture();

  const requests = await app.inject({
    method: "GET",
    url: "/api/controlled-instances/instance_one/th-mini-apps/debug/requests",
  });
  assert.equal(requests.statusCode, 200, requests.body);
  assert.deepEqual(requests.json().data, { instanceId: "instance_one", requests: [debugRequest] });

  const created = await app.inject({
    method: "POST",
    url: "/api/controlled-instances/instance_one/th-mini-apps/th_mini_app_one/debug/requests",
    payload: { expectedRevision: record.revision },
  });
  assert.equal(created.statusCode, 201, created.body);
  assert.equal(created.json().data.requestRef, debugRequest.requestRef);

  const claimed = await app.inject({
    method: "POST",
    url: `/api/controlled-instances/instance_one/th-mini-apps/th_mini_app_one/debug/requests/${debugRequest.requestRef}/claim`,
    payload: { hostRef: "desktop_host_one" },
  });
  assert.equal(claimed.statusCode, 200, claimed.body);
  assert.equal(claimed.json().data.debugSessionRef, debugRequest.debugSessionRef);

  const denied = await app.inject({
    method: "POST",
    url: `/api/controlled-instances/instance_one/th-mini-apps/th_mini_app_one/debug/requests/${debugRequest.requestRef}/deny`,
  });
  assert.equal(denied.statusCode, 200, denied.body);
  assert.deepEqual(denied.json().data, { requestRef: debugRequest.requestRef, denied: true });

  const activated = await app.inject({
    method: "POST",
    url: `/api/controlled-instances/instance_one/th-mini-apps/th_mini_app_one/debug/requests/${debugRequest.requestRef}/activate`,
    headers: { host: "control.example", "x-forwarded-proto": "https" },
    payload: {
      debugSessionRef: debugRequest.debugSessionRef,
      targetRef: "th_mini_app_debug_target_one",
      viewId: "view_one",
      bridgeSessionId: "bridge_one",
      openingLeaseId: "lease_one",
    },
  });
  assert.equal(activated.statusCode, 200, activated.body);
  assert.equal(activated.json().data.host.hostToken, "host_token_one");
  assert.equal(activated.json().data.cdpToken, "cdp_token_one");

  const closed = await app.inject({
    method: "DELETE",
    url: `/api/controlled-instances/instance_one/th-mini-apps/th_mini_app_one/debug/sessions/${debugRequest.debugSessionRef}`,
  });
  assert.equal(closed.statusCode, 200, closed.body);
  assert.deepEqual(closed.json().data, { closed: true });

  assert.deepEqual(calls.slice(-6), [
    { method: "debug-requests", args: ["instance_one"] },
    { method: "debug-create", args: ["instance_one", "th_mini_app_one", { expectedRevision: record.revision }, actorRef] },
    { method: "debug-claim", args: ["instance_one", "th_mini_app_one", debugRequest.requestRef, { hostRef: "desktop_host_one" }, actorRef] },
    { method: "debug-deny", args: ["instance_one", "th_mini_app_one", debugRequest.requestRef] },
    {
      method: "debug-activate",
      args: [
        "instance_one",
        "th_mini_app_one",
        debugRequest.requestRef,
        {
          debugSessionRef: debugRequest.debugSessionRef,
          targetRef: "th_mini_app_debug_target_one",
          viewId: "view_one",
          bridgeSessionId: "bridge_one",
          openingLeaseId: "lease_one",
        },
        actorRef,
        "https://control.example",
      ],
    },
    { method: "debug-close", args: ["instance_one", "th_mini_app_one", debugRequest.debugSessionRef, actorRef] },
  ]);
  await app.close();
});

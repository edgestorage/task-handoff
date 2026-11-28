import assert from "node:assert/strict";
import crypto from "node:crypto";
import test from "node:test";
import Fastify from "fastify";
import { registerMiniAppRoutes } from "../src/control-plane/http/mini-app-routes.ts";
import { setControlPlaneRequestActor } from "../src/control-plane/http/request-actor.ts";
import { MiniAppRecordSchema } from "@task-handoff/protocol/mini-apps";

const digest = `sha256:${"b".repeat(64)}`;
const timestamp = "2026-11-26T00:00:00.000Z";
const token = "a".repeat(43);
const actorRef = `actor_${crypto.createHash("sha256").update("system\0mini-app-route-test").digest("hex").slice(0, 48)}`;
const record = {
  id: "mini_app_one",
  instanceId: "instance_one",
  name: "Checks",
  revision: 3,
  stateRevision: 5,
  status: "active" as const,
  frontend: { kind: "frontend" as const, digest, sizeBytes: 10, fileCount: 1 },
  hasBackend: true,
  idleSinceAt: timestamp,
  createdAt: timestamp,
  updatedAt: timestamp,
};

function createFixture() {
  const calls: Array<{ method: string; args: unknown[] }> = [];
  const service = {
    async requireControlledInstance(instanceId: string) {
      return { id: instanceId, nodeId: "node_one" };
    },
    async miniAppSnapshot(instanceId: string) {
      calls.push({ method: "snapshot", args: [instanceId] });
      return { instanceId, revision: 5, apps: [record], settings: { maxActiveApps: 20, idleArchiveAfterMs: null }, activeAppCount: 1 };
    },
    async miniAppEvents(instanceId: string, after: number, limit?: number) {
      calls.push({ method: "events", args: [instanceId, after, limit] });
      return { instanceId, revision: 5, events: [], resetRequired: false };
    },
    async acquireMiniAppOpening(instanceId: string, appId: string, input: unknown) {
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
    async createMiniAppFrontendRuntimeSession(lease: { instanceId: string; appId: string; leaseId: string }) {
      calls.push({ method: "runtime", args: [lease.instanceId, lease.appId, lease.leaseId] });
    },
    async authorizeMiniAppEntryDocument(instanceId: string, appId: string, leaseId: string, actorRef: string, input: unknown) {
      calls.push({ method: "entry-authorize", args: [instanceId, appId, leaseId, actorRef, input] });
      return {
        entryDocumentUrl: `/api/mini-app-runtime/${token}/index.html`,
        expiresAt: timestamp,
      };
    },
    async miniAppFrontendRuntimeFile(runtimeToken: string, path: string) {
      calls.push({ method: "runtime-file", args: [runtimeToken, path] });
      if (path === "locked.html") {
        throw Object.assign(new Error("The mini app entry document has not been authorized for this opening."), {
          statusCode: 403,
          code: "MINI_APP_ENTRY_DOCUMENT_NOT_AUTHORIZED",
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
    setControlPlaneRequestActor(request, { type: "system", reason: "mini-app-route-test" });
    done();
  });
  registerMiniAppRoutes(app, service as never);
  return { app, calls };
}

test("mini-app Control Plane routes proxy node-agent state without a second index", async () => {
  const { app, calls } = createFixture();

  const snapshot = await app.inject({ method: "GET", url: "/api/controlled-instances/instance_one/mini-apps" });
  assert.equal(snapshot.statusCode, 200, snapshot.body);
  assert.equal(snapshot.json().data.apps[0].id, record.id);
  assert.equal(snapshot.json().data.apps[0].hasBackend, true);
  assert.equal("backend" in snapshot.json().data.apps[0], false);
  assert.throws(() => MiniAppRecordSchema.parse({
    ...record,
    backend: { kind: "backend", digest, manifestDigest: digest, sizeBytes: 10, fileCount: 1 },
  }));

  const events = await app.inject({ method: "GET", url: "/api/controlled-instances/instance_one/mini-apps/events?after=4&limit=25" });
  assert.equal(events.statusCode, 200);

  const opening = await app.inject({
    method: "POST",
    url: "/api/controlled-instances/instance_one/mini-apps/mini_app_one/openings",
    payload: { clientRequestId: "open_one", expectedRevision: 3, frontendDigest: digest },
  });
  assert.equal(opening.statusCode, 201);
  assert.equal(opening.json().data.leaseId, "lease_one");
  assert.equal("runtimeEntryUrl" in opening.json().data, false);

  const authorization = await app.inject({
    method: "POST",
    url: "/api/controlled-instances/instance_one/mini-apps/mini_app_one/openings/lease_one/entry-document",
    payload: { bridgeSessionId: "bridge_one", handshakeNonce: "n".repeat(32) },
  });
  assert.equal(authorization.statusCode, 200, authorization.body);
  assert.equal(authorization.json().data.entryDocumentUrl, `/api/mini-app-runtime/${token}/index.html`);

  const locked = await app.inject({ method: "GET", url: `/api/mini-app-runtime/${token}/locked.html` });
  assert.equal(locked.statusCode, 403, locked.body);

  const entry = await app.inject({
    method: "GET",
    url: `/api/mini-app-runtime/${token}/index.html`,
    headers: { host: "control.example", "x-forwarded-proto": "https" },
  });
  assert.equal(entry.statusCode, 200, entry.body);
  assert.equal(entry.headers["content-type"], "text/html; charset=utf-8");
  assert.equal(entry.headers["cache-control"], "private, no-store");
  assert.equal(entry.headers["x-mini-app-file-digest"], digest);
  assert.match(String(entry.headers["content-security-policy"]), /sandbox allow-scripts/);
  assert.match(String(entry.headers["content-security-policy"]), /script-src https:\/\/control\.example\/api\/mini-app-runtime\/a{43}\//);
  assert.doesNotMatch(entry.body, /<base\b/i);
  assert.match(entry.body, /__taskHandoffMiniAppNavigationGuard/);
  assert.match(entry.body, /task-handoff.mini-app-bridge-handshake/);
  assert.match(entry.body, /href="\.\/style\.css"/);
  assert.match(entry.body, /src="\.\/app\.js"/);

  const runtimeFile = await app.inject({ method: "GET", url: `/api/mini-app-runtime/${token}/assets/style.css` });
  assert.equal(runtimeFile.statusCode, 200);
  assert.equal(runtimeFile.headers["access-control-allow-origin"], "*");
  assert.equal(runtimeFile.headers["content-type"], "text/css");
  assert.equal(runtimeFile.body, "body { color: red; }");

  assert.deepEqual(calls, [
    { method: "snapshot", args: ["instance_one"] },
    { method: "events", args: ["instance_one", 4, 25] },
    { method: "opening", args: ["instance_one", "mini_app_one", { clientRequestId: "open_one", expectedRevision: 3, frontendDigest: digest }] },
    { method: "runtime", args: ["instance_one", "mini_app_one", "lease_one"] },
    { method: "entry-authorize", args: ["instance_one", "mini_app_one", "lease_one", actorRef, { bridgeSessionId: "bridge_one", handshakeNonce: "n".repeat(32) }] },
    { method: "runtime-file", args: [token, "locked.html"] },
    { method: "runtime-file", args: [token, "index.html"] },
    { method: "runtime-file", args: [token, "assets/style.css"] },
  ]);
  await app.close();
});

test("mini-app entry authorization cannot be bypassed by a direct token document request", async () => {
  const { app } = createFixture();
  const response = await app.inject({ method: "GET", url: `/api/mini-app-runtime/${token}/locked.html` });
  assert.equal(response.statusCode, 403);
  assert.match(response.body, /not been authorized/);
  await app.close();
});

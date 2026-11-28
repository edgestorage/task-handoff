import assert from "node:assert/strict";
import test from "node:test";
import Fastify from "fastify";
import { registerMiniAppRoutes } from "../src/control-plane/http/mini-app-routes.ts";
import { MiniAppRecordSchema } from "@task-handoff/protocol/mini-apps";

const digest = `sha256:${"b".repeat(64)}`;
const timestamp = "2026-11-26T00:00:00.000Z";
const record = {
  id: "mini_app_one",
  instanceId: "instance_one",
  name: "Checks",
  revision: 3,
  stateRevision: 5,
  status: "active" as const,
  frontend: { kind: "frontend" as const, digest, manifestDigest: digest, sizeBytes: 10, fileCount: 1 },
  hasBackend: true,
  idleSinceAt: timestamp,
  createdAt: timestamp,
  updatedAt: timestamp,
};

test("mini-app Control Plane routes proxy node-agent state without a second index", async () => {
  const calls: Array<{ method: string; args: unknown[] }> = [];
  const service = {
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
    async miniAppFrontendFile(instanceId: string, appId: string, path: string, expected: unknown) {
      calls.push({ method: "file", args: [instanceId, appId, path, expected] });
      return { bytes: Buffer.from("<html></html>"), contentType: "text/html", digest };
    },
  };
  const app = Fastify();
  registerMiniAppRoutes(app, service as never);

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

  const file = await app.inject({
    method: "GET",
    url: `/api/controlled-instances/instance_one/mini-apps/mini_app_one/frontend/files/index.html?revision=3&digest=${encodeURIComponent(digest)}`,
  });
  assert.equal(file.statusCode, 200);
  assert.equal(file.headers["content-type"], "text/html");
  assert.equal(file.headers["x-mini-app-file-digest"], digest);
  assert.equal(file.headers["content-security-policy"], "sandbox");

  assert.deepEqual(calls, [
    { method: "snapshot", args: ["instance_one"] },
    { method: "events", args: ["instance_one", 4, 25] },
    { method: "opening", args: ["instance_one", "mini_app_one", { clientRequestId: "open_one", expectedRevision: 3, frontendDigest: digest }] },
    { method: "file", args: ["instance_one", "mini_app_one", "index.html", { revision: 3, digest }] },
  ]);
  await app.close();
});

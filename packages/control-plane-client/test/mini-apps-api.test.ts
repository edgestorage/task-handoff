import assert from "node:assert/strict";
import test from "node:test";
import { createControlPlaneMiniAppsApi } from "../src/mini-apps.ts";
import type { ControlPlaneClientTransport } from "../src/transport.ts";

const digest = `sha256:${"a".repeat(64)}`;
const timestamp = "2026-11-26T00:00:00.000Z";

const record = {
  id: "mini_app_0000000000001",
  instanceId: "cin_0000000000001",
  name: "Checks",
  revision: 2,
  stateRevision: 4,
  status: "active" as const,
  frontend: { kind: "frontend" as const, digest, manifestDigest: digest, sizeBytes: 42, fileCount: 2 },
  instance: { kind: "instance" as const, digest, manifestDigest: digest, sizeBytes: 12, fileCount: 1 },
  idleSinceAt: timestamp,
  createdAt: timestamp,
  updatedAt: timestamp,
};

function fixture() {
  const requests: Array<{ path: string; init?: RequestInit }> = [];
  const transport: ControlPlaneClientTransport = {
    async request(path, schema, init) {
      requests.push({ path, init });
      if (path.endsWith("/mini-apps") && !init?.method) {
        return schema.parse({ data: { instanceId: record.instanceId, revision: 5, apps: [record], settings: { maxActiveApps: 20, idleArchiveAfterMs: null }, activeAppCount: 1 } });
      }
      if (path.includes("/events")) return schema.parse({ data: { instanceId: record.instanceId, revision: 4, events: [], resetRequired: false } });
      if (path.includes("/frontend") && !path.includes("/files/")) {
        return schema.parse({ data: { ref: record.frontend, entry: "index.html", files: [{ path: "index.html", sizeBytes: 42, digest }] } });
      }
      if (path.includes("/settings")) return schema.parse({ data: { maxActiveApps: 20, idleArchiveAfterMs: null } });
      if (path.endsWith("/openings")) {
        return schema.parse({ data: {
          leaseId: "mini_app_open_1",
          instanceId: record.instanceId,
          appId: record.id,
          revision: record.revision,
          frontendDigest: digest,
          expiresAt: timestamp,
          app: record,
        } });
      }
      if (path.endsWith("/openings/lease_one/renew")) {
        return schema.parse({ data: {
          leaseId: "lease_one",
          instanceId: record.instanceId,
          appId: record.id,
          revision: record.revision,
          frontendDigest: digest,
          expiresAt: timestamp,
          app: record,
        } });
      }
      if (path.endsWith("/bridge/sessions")) {
        return schema.parse({ data: {
          id: "mini_app_bridge_one",
          instanceId: record.instanceId,
          appId: record.id,
          viewId: "view_one",
          revision: record.revision,
          frontendDigest: digest,
          capabilities: { fileRead: true, aiSessionRead: true, aiSessionCreate: true, scriptExecute: false },
          workspaceId: "primary",
          expiresAt: timestamp,
        } });
      }
      if (path.endsWith("/files/read")) {
        return schema.parse({ data: { path: "README.md", encoding: "utf8", content: "hello", sizeBytes: 5, digest } });
      }
      if (path.endsWith("/ai-sessions/list")) {
        return schema.parse({ data: { sessions: [], pagination: { page: 1, pageSize: 20, totalItems: 0, totalPages: 0, hasMore: false } } });
      }
      if (path.endsWith("/ai-sessions/read")) {
        return schema.parse({ data: {
          session: { id: "ai_one", agent: "codex", status: "completed", updatedAt: timestamp },
          turns: [],
        } });
      }
      if (path.endsWith("/ai-sessions/turns/read")) {
        return schema.parse({ data: {
          sessionId: "ai_one",
          turnId: "turn_one",
          items: [{ id: "item_one", type: "user-message", text: "hello" }],
          pagination: { page: 1, pageSize: 50, totalItems: 1, totalPages: 1, hasMore: false },
        } });
      }
      if (path.endsWith("/ai-sessions/create")) {
        return schema.parse({ data: { disposition: "created", aiSessionId: "ai_created_one" } });
      }
      if (init?.method === "DELETE" && path.includes("/bridge/sessions/")) return schema.parse({ data: { closed: true } });
      if (init?.method === "DELETE" && path.includes("/openings/")) return schema.parse({ data: { released: true } });
      if (init?.method === "DELETE") return schema.parse({ data: { deleted: true } });
      return schema.parse({ data: record });
    },
    async requestBinary(path) {
      requests.push({ path });
      return { body: new Uint8Array([1, 2, 3]), contentType: "text/html" };
    },
  };
  return { api: createControlPlaneMiniAppsApi(transport), requests };
}

test("mini-app client keeps instance and App identity in every route", async () => {
  const { api, requests } = fixture();
  await api.snapshot("cin/one");
  await api.events("cin/one", 7, 50);
  await api.settings("cin/one");
  await api.updateSettings("cin/one", { maxActiveApps: 20 });
  await api.create("cin/one", { name: "Checks", frontendPath: "/workspace/frontend" });
  await api.update("cin/one", "app/one", { expectedRevision: 2, frontendPath: "/workspace/frontend-v2" });
  await api.archive("cin/one", "app/one");
  await api.restore("cin/one", "app/one");
  await api.remove("cin/one", "app/one");
  await api.acquireOpening("cin/one", "app/one", {
    clientRequestId: "open_one",
    expectedRevision: 2,
    frontendDigest: digest,
  });
  await api.renewOpening("cin/one", "app/one", "lease_one");
  await api.releaseOpening("cin/one", "app/one", "lease_one");
  await api.frontend("cin/one", "app/one");
  const file = await api.frontendFile("cin/one", "app/one", "assets/app.js", { revision: 2, digest });
  const bridge = await api.createBridgeSession("cin/one", "app/one", {
    viewId: "view_one",
    expectedRevision: 2,
    frontendDigest: digest,
  });
  await api.readBridgeFile("cin/one", "app/one", bridge.id, { path: "README.md" });
  await api.listBridgeAiSessions("cin/one", "app/one", bridge.id, { page: 1, pageSize: 20 });
  await api.readBridgeAiSession("cin/one", "app/one", bridge.id, { sessionId: "ai_one" });
  await api.readBridgeAiSessionTurn("cin/one", "app/one", bridge.id, {
    sessionId: "ai_one",
    turnId: "turn_one",
    page: 1,
    pageSize: 50,
    maxTextChars: 8000,
  });
  await api.createBridgeAiSession("cin/one", "app/one", bridge.id, {
    clientRequestId: "create_one",
    message: "Create a session",
    agent: "codex",
    permissionMode: "ask",
  });
  await api.closeBridgeSession("cin/one", "app/one", bridge.id);

  assert.deepEqual(file.body, new Uint8Array([1, 2, 3]));
  assert.equal(file.contentType, "text/html");
  assert.deepEqual(requests.map(({ path, init }) => [path, init?.method]), [
    ["/api/controlled-instances/cin%2Fone/mini-apps", undefined],
    ["/api/controlled-instances/cin%2Fone/mini-apps/events?after=7&limit=50", undefined],
    ["/api/controlled-instances/cin%2Fone/mini-apps/settings", undefined],
    ["/api/controlled-instances/cin%2Fone/mini-apps/settings", "PATCH"],
    ["/api/controlled-instances/cin%2Fone/mini-apps", "POST"],
    ["/api/controlled-instances/cin%2Fone/mini-apps/app%2Fone", "PATCH"],
    ["/api/controlled-instances/cin%2Fone/mini-apps/app%2Fone/archive", "POST"],
    ["/api/controlled-instances/cin%2Fone/mini-apps/app%2Fone/restore", "POST"],
    ["/api/controlled-instances/cin%2Fone/mini-apps/app%2Fone", "DELETE"],
    ["/api/controlled-instances/cin%2Fone/mini-apps/app%2Fone/openings", "POST"],
    ["/api/controlled-instances/cin%2Fone/mini-apps/app%2Fone/openings/lease_one/renew", "POST"],
    ["/api/controlled-instances/cin%2Fone/mini-apps/app%2Fone/openings/lease_one", "DELETE"],
    ["/api/controlled-instances/cin%2Fone/mini-apps/app%2Fone/frontend", undefined],
    [`/api/controlled-instances/cin%2Fone/mini-apps/app%2Fone/frontend/files/assets/app.js?revision=2&digest=${encodeURIComponent(digest)}`, undefined],
    ["/api/controlled-instances/cin%2Fone/mini-apps/app%2Fone/bridge/sessions", "POST"],
    ["/api/controlled-instances/cin%2Fone/mini-apps/app%2Fone/bridge/sessions/mini_app_bridge_one/files/read", "POST"],
    ["/api/controlled-instances/cin%2Fone/mini-apps/app%2Fone/bridge/sessions/mini_app_bridge_one/ai-sessions/list", "POST"],
    ["/api/controlled-instances/cin%2Fone/mini-apps/app%2Fone/bridge/sessions/mini_app_bridge_one/ai-sessions/read", "POST"],
    ["/api/controlled-instances/cin%2Fone/mini-apps/app%2Fone/bridge/sessions/mini_app_bridge_one/ai-sessions/turns/read", "POST"],
    ["/api/controlled-instances/cin%2Fone/mini-apps/app%2Fone/bridge/sessions/mini_app_bridge_one/ai-sessions/create", "POST"],
    ["/api/controlled-instances/cin%2Fone/mini-apps/app%2Fone/bridge/sessions/mini_app_bridge_one", "DELETE"],
  ]);
});

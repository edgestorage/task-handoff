import assert from "node:assert/strict";
import test from "node:test";
import { createControlPlaneThMiniAppsApi } from "../src/th-mini-apps.ts";
import type { ControlPlaneClientTransport } from "../src/transport.ts";

const digest = `sha256:${"a".repeat(64)}`;
const timestamp = "2026-11-26T00:00:00.000Z";
const backend = {
  available: true,
  methods: [{
    id: "workspace.read",
    inputSchema: { type: "object" },
    outputSchema: { type: "object" },
    effect: "read" as const,
    capabilities: ["workspace.read" as const],
    idempotent: true,
    timeoutMs: 30_000,
    maxOutputBytes: 1_048_576,
  }],
  capabilities: [{ capability: "workspace.read" as const, available: true }],
};

const record = {
  id: "th_mini_app_0000000000001",
  instanceId: "cin_0000000000001",
  name: "Checks",
  revision: 2,
  stateRevision: 4,
  retention: "temporary" as const,
  status: "active" as const,
  frontend: { kind: "frontend" as const, digest, sizeBytes: 42, fileCount: 2 },
  hasBackend: true,
  idleSinceAt: timestamp,
  createdAt: timestamp,
  updatedAt: timestamp,
};

function fixture() {
  const requests: Array<{ path: string; init?: RequestInit }> = [];
  const pathInstanceId = (path: string) => {
    const match = path.match(/^\/api\/controlled-instances\/([^/]+)\/th-mini-apps/);
    return match ? decodeURIComponent(match[1]!) : record.instanceId;
  };
  const transport: ControlPlaneClientTransport = {
    async request(path, schema, init) {
      requests.push({ path, init });
      if (path.endsWith("/th-mini-apps") && !init?.method) {
        return schema.parse({ data: { instanceId: record.instanceId, revision: 5, apps: [record], settings: { maxTemporaryApps: 20, temporaryIdleAfterMs: null }, temporaryAppCount: 1 } });
      }
      if (path.includes("/events")) return schema.parse({ data: { instanceId: record.instanceId, revision: 4, events: [], resetRequired: false } });
      if (path.includes("/frontend") && !path.includes("/files/")) {
        return schema.parse({ data: { ref: record.frontend, entry: "index.html", files: [{ path: "index.html", sizeBytes: 42, digest }] } });
      }
      if (path.includes("/settings")) return schema.parse({ data: { maxTemporaryApps: 20, temporaryIdleAfterMs: null } });
      if (path.endsWith("/openings")) {
        return schema.parse({ data: {
          leaseId: "th_mini_app_open_1",
          instanceId: record.instanceId,
          appId: record.id,
          revision: record.revision,
          frontendDigest: digest,
          expiresAt: timestamp,
          app: record,
        } });
      }
      if (path.endsWith("/openings/lease_one/entry-document")) {
        return schema.parse({ data: {
          entryDocumentUrl: "/api/th-mini-app-runtime/runtime_token/index.html",
          expiresAt: timestamp,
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
          id: "th_mini_app_bridge_one",
          instanceId: record.instanceId,
          appId: record.id,
          viewId: "view_one",
          revision: record.revision,
          frontendDigest: digest,
          bridge: { invoke: true, cancel: true, catalog: true },
          backend,
          expiresAt: timestamp,
        } });
      }
      if (path.endsWith("/backend/invoke")) {
        return schema.parse({ data: {
          ok: true,
          requestId: "sdk_request_one",
          method: "workspace.read",
          result: { path: "README.md", content: "hello" },
          replayed: false,
        } });
      }
      if (path.endsWith("/backend/cancel")) return schema.parse({ data: { cancelled: true } });
      if (path.endsWith("/backend/catalog")) return schema.parse({ data: backend });
      if (path.endsWith("/debug/requests") && init?.method !== "POST") {
        return schema.parse({ data: {
          instanceId: pathInstanceId(path),
          requests: [{
            requestRef: "th_mini_app_debug_request_one",
            binding: {
              instanceId: record.instanceId,
              appId: record.id,
              revision: record.revision,
              frontendDigest: digest,
            },
            state: "pending",
            createdAt: timestamp,
            updatedAt: timestamp,
            expiresAt: timestamp,
            debugSessionRef: "th_mini_app_debug_session_one",
          }],
        } });
      }
      if (path.endsWith("/debug/requests") && init?.method === "POST") {
        return schema.parse({ data: {
          requestRef: "th_mini_app_debug_request_one",
          binding: {
            instanceId: record.instanceId,
            appId: record.id,
            revision: record.revision,
            frontendDigest: digest,
          },
          state: "pending",
          createdAt: timestamp,
          updatedAt: timestamp,
          expiresAt: timestamp,
          debugSessionRef: "th_mini_app_debug_session_one",
        } });
      }
      if (path.endsWith("/debug/requests/th_mini_app_debug_request_one/claim")) {
        return schema.parse({ data: {
          requestRef: "th_mini_app_debug_request_one",
          debugSessionRef: "th_mini_app_debug_session_one",
          binding: {
            instanceId: record.instanceId,
            appId: record.id,
            revision: record.revision,
            frontendDigest: digest,
          },
          expiresAt: timestamp,
        } });
      }
      if (path.endsWith("/debug/requests/th_mini_app_debug_request_one/deny")) {
        return schema.parse({ data: { requestRef: "th_mini_app_debug_request_one", denied: true } });
      }
      if (path.endsWith("/debug/requests/th_mini_app_debug_request_one/activate")) {
        return schema.parse({ data: {
          debugSession: {
            debugSessionRef: "th_mini_app_debug_session_one",
            targetRef: "th_mini_app_debug_target_one",
            binding: {
              instanceId: record.instanceId,
              appId: record.id,
              revision: record.revision,
              frontendDigest: digest,
              viewId: "view_one",
              bridgeSessionId: "th_mini_app_bridge_one",
              openingLeaseId: "lease_one",
              actorRef: "actor_one",
            },
            status: "opening",
            createdAt: timestamp,
            updatedAt: timestamp,
            expiresAt: timestamp,
          },
          host: { hostToken: "host_token", hostRelayPath: "/debug/host/target", expiresAt: timestamp },
          cdpWebSocketUrl: "wss://control-plane.test/debug/cdp/target",
          cdpToken: "cdp_token",
        } });
      }
      if (init?.method === "DELETE" && path.includes("/debug/sessions/")) return schema.parse({ data: { closed: true } });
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
  return { api: createControlPlaneThMiniAppsApi(transport), requests };
}

test("th-mini-app client keeps instance and App identity in every route", async () => {
  const { api, requests } = fixture();
  await api.snapshot("cin/one");
  await api.events("cin/one", 7, 50);
  await api.settings("cin/one");
  await api.updateSettings("cin/one", { maxTemporaryApps: 20 });
  await api.create("cin/one", { projectPath: "/workspace/app" });
  await api.update("cin/one", "app/one", { expectedRevision: 2, projectPath: "/workspace/app-v2" });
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
  await api.authorizeEntryDocument("cin/one", "app/one", "lease_one", {
    bridgeSessionId: "th_mini_app_bridge_one",
    handshakeNonce: "n".repeat(32),
  });
  await api.frontend("cin/one", "app/one");
  const file = await api.frontendFile("cin/one", "app/one", "assets/app.js", { revision: 2, digest });
  const bridge = await api.createBridgeSession("cin/one", "app/one", {
    viewId: "view_one",
    expectedRevision: 2,
    frontendDigest: digest,
  });
  await api.invokeBridge("cin/one", "app/one", bridge.id, {
    requestId: "sdk_request_one",
    method: "workspace.read",
    input: { path: "README.md" },
    options: { clientRequestId: "client_one" },
  });
  await api.cancelBridge("cin/one", "app/one", bridge.id, { requestId: "sdk_request_one" });
  await api.catalogBridge("cin/one", "app/one", bridge.id);
  await api.closeBridgeSession("cin/one", "app/one", bridge.id);
  const debugRequests = await api.debugRequests("cin/one");
  const debugRequest = await api.createDebugRequest("cin/one", "app/one", { expectedRevision: 2 });
  const claim = await api.claimDebugRequest("cin/one", "app/one", {
    requestRef: debugRequest.requestRef,
    hostRef: "desktop_host_one",
  });
  const denied = await api.denyDebugRequest("cin/one", "app/one", debugRequest.requestRef);
  const debugSession = await api.activateDebugSession("cin/one", "app/one", {
    requestRef: claim.requestRef,
    debugSessionRef: claim.debugSessionRef,
    targetRef: "th_mini_app_debug_target_one",
    viewId: "view_one",
    bridgeSessionId: bridge.id,
    openingLeaseId: "lease_one",
  });
  await api.closeDebugSession("cin/one", "app/one", debugSession.debugSession.debugSessionRef);

  assert.deepEqual(file.body, new Uint8Array([1, 2, 3]));
  assert.equal(file.contentType, "text/html");
  assert.equal(debugRequests.instanceId, "cin/one");
  assert.equal(debugRequests.requests[0]?.requestRef, "th_mini_app_debug_request_one");
  assert.deepEqual(denied, { requestRef: "th_mini_app_debug_request_one", denied: true });
  assert.deepEqual(requests.map(({ path, init }) => [path, init?.method]), [
    ["/api/controlled-instances/cin%2Fone/th-mini-apps", undefined],
    ["/api/controlled-instances/cin%2Fone/th-mini-apps/events?after=7&limit=50", undefined],
    ["/api/controlled-instances/cin%2Fone/th-mini-apps/settings", undefined],
    ["/api/controlled-instances/cin%2Fone/th-mini-apps/settings", "PATCH"],
    ["/api/controlled-instances/cin%2Fone/th-mini-apps", "POST"],
    ["/api/controlled-instances/cin%2Fone/th-mini-apps/app%2Fone", "PATCH"],
    ["/api/controlled-instances/cin%2Fone/th-mini-apps/app%2Fone/archive", "POST"],
    ["/api/controlled-instances/cin%2Fone/th-mini-apps/app%2Fone/restore", "POST"],
    ["/api/controlled-instances/cin%2Fone/th-mini-apps/app%2Fone", "DELETE"],
    ["/api/controlled-instances/cin%2Fone/th-mini-apps/app%2Fone/openings", "POST"],
    ["/api/controlled-instances/cin%2Fone/th-mini-apps/app%2Fone/openings/lease_one/renew", "POST"],
    ["/api/controlled-instances/cin%2Fone/th-mini-apps/app%2Fone/openings/lease_one", "DELETE"],
    ["/api/controlled-instances/cin%2Fone/th-mini-apps/app%2Fone/openings/lease_one/entry-document", "POST"],
    ["/api/controlled-instances/cin%2Fone/th-mini-apps/app%2Fone/frontend", undefined],
    [`/api/controlled-instances/cin%2Fone/th-mini-apps/app%2Fone/frontend/files/assets/app.js?revision=2&digest=${encodeURIComponent(digest)}`, undefined],
    ["/api/controlled-instances/cin%2Fone/th-mini-apps/app%2Fone/bridge/sessions", "POST"],
    ["/api/controlled-instances/cin%2Fone/th-mini-apps/app%2Fone/bridge/sessions/th_mini_app_bridge_one/backend/invoke", "POST"],
    ["/api/controlled-instances/cin%2Fone/th-mini-apps/app%2Fone/bridge/sessions/th_mini_app_bridge_one/backend/cancel", "POST"],
    ["/api/controlled-instances/cin%2Fone/th-mini-apps/app%2Fone/bridge/sessions/th_mini_app_bridge_one/backend/catalog", "POST"],
    ["/api/controlled-instances/cin%2Fone/th-mini-apps/app%2Fone/bridge/sessions/th_mini_app_bridge_one", "DELETE"],
    ["/api/controlled-instances/cin%2Fone/th-mini-apps/debug/requests", undefined],
    ["/api/controlled-instances/cin%2Fone/th-mini-apps/app%2Fone/debug/requests", "POST"],
    ["/api/controlled-instances/cin%2Fone/th-mini-apps/app%2Fone/debug/requests/th_mini_app_debug_request_one/claim", "POST"],
    ["/api/controlled-instances/cin%2Fone/th-mini-apps/app%2Fone/debug/requests/th_mini_app_debug_request_one/deny", "POST"],
    ["/api/controlled-instances/cin%2Fone/th-mini-apps/app%2Fone/debug/requests/th_mini_app_debug_request_one/activate", "POST"],
    ["/api/controlled-instances/cin%2Fone/th-mini-apps/app%2Fone/debug/sessions/th_mini_app_debug_session_one", "DELETE"],
  ]);
});

test("th-mini-app store client manages catalog sources and never sends package URLs", async () => {
  const requests: Array<{ path: string; init?: RequestInit }> = [];
  const catalogSnapshot = {
    catalogRevision: 3,
    generatedAt: timestamp,
    defaultLanguage: "zh-CN",
    sources: [{
      id: "source_official",
      kind: "official" as const,
      url: "https://catalog.example.test/index.json",
      enabled: true,
      status: "ready" as const,
    }],
    candidates: [],
  };
  const mutation = { snapshot: catalogSnapshot, changed: true };
  const transport: ControlPlaneClientTransport = {
    async request(path, schema, init) {
      requests.push({ path, init });
      if (path === "/api/th-mini-app-catalog") return schema.parse({ data: catalogSnapshot });
      if (path.includes("/store/install")) {
        return schema.parse({ data: { app: record, created: false, replayed: false } });
      }
      return schema.parse({ data: mutation });
    },
  };
  const api = createControlPlaneThMiniAppsApi(transport);

  assert.equal((await api.storeCatalog()).catalogRevision, 3);
  await api.addStoreCatalogSource({ url: "https://catalog.example.test/index.json" });
  await api.updateStoreCatalogSource("source/third", { enabled: false });
  await api.refreshStoreCatalogSource("source/third");
  await api.removeStoreCatalogSource("source/third");
  const installed = await api.installFromStore("cin/one", {
    miniAppId: "store_app",
    clientRequestId: "request_one",
    expectedRevision: 2,
    overwriteLocalChanges: true,
    package: { url: "https://attacker.example.test/package.tar.gz" },
  } as never);

  assert.equal(installed.app.id, record.id);
  assert.deepEqual(requests.map(({ path, init }) => [path, init?.method]), [
    ["/api/th-mini-app-catalog", undefined],
    ["/api/th-mini-app-catalog/sources", "POST"],
    ["/api/th-mini-app-catalog/sources/source%2Fthird", "PATCH"],
    ["/api/th-mini-app-catalog/sources/source%2Fthird/refresh", "POST"],
    ["/api/th-mini-app-catalog/sources/source%2Fthird", "DELETE"],
    ["/api/controlled-instances/cin%2Fone/th-mini-apps/store/install", "POST"],
  ]);
  const installBody = String(requests.at(-1)?.init?.body);
  assert.match(installBody, /"miniAppId":"store_app"/);
  assert.doesNotMatch(installBody, /attacker|package|url/);
});

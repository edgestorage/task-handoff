import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import Fastify, { type FastifyInstance } from "fastify";
import { ThMiniAppChangeEventSchema, supportedThMiniAppCapabilities } from "@task-handoff/protocol/th-mini-apps";
import { registerThMiniAppRoutes } from "../src/th-mini-apps/routes.ts";
import { ThMiniAppService } from "../src/th-mini-apps/service.ts";
import { registerNodeStoryRoutes } from "../src/stories/routes.ts";
import { NodeStoryStore } from "../src/stories/store.ts";
import { createStoryDatabaseFixture } from "./story-database-fixture.ts";

const require = createRequire(import.meta.url);
const { createThMiniAppInstanceApp } = require("../../../test/fixtures/th-mini-app-instance-app.cjs") as {
  createThMiniAppInstanceApp(options: {
    instanceId: string;
    workspaceRoot: string;
    packageRoot: string;
    dataRoot: string;
    bridge: Record<string, unknown>;
  }): Promise<{
    app: FastifyInstance;
    runtime: { dispose(): Promise<void> };
  }>;
};

const timestamp = "2026-11-26T00:00:00.000Z";
const instanceId = "inst_0000000000000";
const storyId = "story_0000000000000";
const actorRef = "actor_0000000000000001";
const registrationToken = "th-mini-app-e2e-token";

function sourceRoot() {
  return path.resolve(import.meta.dirname, "../../../test/fixtures/th-mini-app-packages");
}

function responseHeaders(headers: Record<string, string | string[] | number | undefined>) {
  const result = new Headers();
  for (const [name, value] of Object.entries(headers)) {
    if (value === undefined) continue;
    result.set(name, Array.isArray(value) ? value.join(", ") : String(value));
  }
  return result;
}

function dispatchFetch(target: FastifyInstance): typeof fetch {
  return (async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = new URL(String(input));
    const headers = new Headers(init.headers);
    const response = await target.inject({
      method: (init.method || "GET") as "GET" | "POST" | "PATCH" | "DELETE",
      url: `${url.pathname}${url.search}`,
      headers: Object.fromEntries(headers.entries()),
      ...(init.body === undefined ? {} : { payload: init.body as string | Buffer }),
    });
    return new Response(response.rawPayload.length ? response.rawPayload : null, {
      status: response.statusCode,
      headers: responseHeaders(response.headers),
    });
  }) as typeof fetch;
}

function seedDatabase(client: import("node:sqlite").DatabaseSync) {
  client.prepare(`INSERT INTO na_node_identity (singleton_key, node_id, created_at, updated_at)
    VALUES (1, 'node_test', ?, ?) ON CONFLICT(singleton_key) DO NOTHING`).run(timestamp, timestamp);
  client.prepare(`INSERT INTO na_runtimes
    (id, node_id, name, type, status, access_strategy, capabilities_json, labels_json, created_at, updated_at)
    VALUES ('runtime_docker', 'node_test', 'Docker', 'docker', 'online', 'direct', '{}', '{}', ?, ?)`)
    .run(timestamp, timestamp);
  client.prepare(`INSERT INTO na_instances
    (id, node_id, runtime_id, source_local_folder_id, name, status, state_revision, process_incarnation_id,
     registration_credential, desired_json, created_at, updated_at)
    VALUES (?, 'node_test', 'runtime_docker', NULL, 'Instance', 'running', 1, NULL, NULL, '{}', ?, ?)`)
    .run(instanceId, timestamp, timestamp);
  client.prepare(`INSERT INTO na_stories
    (id, title, description, archived_at, max_idle_ai_sessions, next_document_sequence, created_at, updated_at)
    VALUES (?, 'TH App Story', NULL, NULL, 5, 1, ?, ?)`)
    .run(storyId, timestamp, timestamp);
}

async function waitForPublishedEvent(
  published: Array<Record<string, any>>,
  appId: string,
  type: string,
  predicate: (event: Record<string, any>) => boolean = () => true,
) {
  const deadline = Date.now() + 2_000;
  while (Date.now() < deadline) {
    const event = published.find((entry) => entry.type === "th-mini-app.changed"
      && entry.event?.appId === appId
      && entry.event?.type === type
      && predicate(entry.event));
    if (event) return event.event;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.fail(`Timed out waiting for ${type} event for ${appId}`);
}

function addWaitMethod(projectRoot: string) {
  const manifestPath = path.join(projectRoot, "thapp.json");
  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  manifest.icon = "frontend/icon.svg";
  fs.writeFileSync(path.join(projectRoot, manifest.icon), "<svg/>");
  manifest.backend.methods.push({
    id: "test.wait",
    inputSchema: { type: "object", properties: {}, required: [], additionalProperties: false },
    outputSchema: { type: "object", properties: { done: { type: "boolean" } }, required: ["done"], additionalProperties: false },
    effect: "read",
    capabilities: [],
    idempotent: false,
    timeoutMs: 30_000,
    maxOutputBytes: 1_048_576,
  });
  fs.writeFileSync(manifestPath, JSON.stringify(manifest));
  fs.appendFileSync(path.join(projectRoot, "backend", "index.js"), String.raw`
methods["test.wait"] = async () => {
  while (true) {}
};
`);
}

test("one TH App crosses Agent creation, both hosts, backend Bridge, cancellation, revision update, archive, and restore", async (t) => {
  const previousMode = process.env.TASK_HANDOFF_CONTROL_MODE;
  const previousToken = process.env.TASK_HANDOFF_REGISTRATION_TOKEN;
  process.env.TASK_HANDOFF_CONTROL_MODE = "controlled";
  process.env.TASK_HANDOFF_REGISTRATION_TOKEN = registrationToken;

  const root = fs.mkdtempSync(path.join(os.tmpdir(), "task-handoff-th-mini-app-e2e-"));
  const workspaceRoot = path.join(root, "workspace");
  const packageRoot = path.join(root, "instance-packages");
  const dataRoot = path.join(root, "instance-data");
  fs.mkdirSync(workspaceRoot, { recursive: true });
  const fixture = await createStoryDatabaseFixture("task-handoff-th-mini-app-e2e-db-");
  let nodeApp: FastifyInstance | undefined;
  let instanceApp: FastifyInstance | undefined;
  let instanceRuntime: { dispose(): Promise<void> } | undefined;
  t.after(async () => {
    if (nodeApp) await nodeApp.close();
    if (instanceApp) await instanceApp.close();
    await instanceRuntime?.dispose();
    await fixture.close();
    fs.rmSync(root, { recursive: true, force: true });
    if (previousMode === undefined) delete process.env.TASK_HANDOFF_CONTROL_MODE;
    else process.env.TASK_HANDOFF_CONTROL_MODE = previousMode;
    if (previousToken === undefined) delete process.env.TASK_HANDOFF_REGISTRATION_TOKEN;
    else process.env.TASK_HANDOFF_REGISTRATION_TOKEN = previousToken;
  });

  seedDatabase(fixture.database.client);
  const source = sourceRoot();
  const projectV1 = path.join(workspaceRoot, "app-v1");
  const projectV2 = path.join(workspaceRoot, "app-v2");
  fs.cpSync(source, projectV1, { recursive: true });
  addWaitMethod(projectV1);
  fs.writeFileSync(path.join(projectV1, "source.ts"), "managed source");
  fs.cpSync(projectV1, projectV2, { recursive: true });
  const projectV2ManifestPath = path.join(projectV2, "thapp.json");
  const projectV2Manifest = JSON.parse(fs.readFileSync(projectV2ManifestPath, "utf8"));
  projectV2Manifest.name = "Workspace panel v2";
  projectV2Manifest.description = "Read workspace state v2";
  fs.writeFileSync(projectV2ManifestPath, JSON.stringify(projectV2Manifest));
  fs.writeFileSync(path.join(workspaceRoot, "README.md"), "workspace evidence\n");
  fs.writeFileSync(
    path.join(projectV2, "frontend", "index.html"),
    fs.readFileSync(path.join(projectV2, "frontend", "index.html"), "utf8")
      .replace("<title>Workspace panel</title>", "<title>Workspace panel v2</title>"),
  );

  const createdInstanceApp = await createThMiniAppInstanceApp({
    instanceId,
    workspaceRoot,
    packageRoot,
    dataRoot,
    bridge: {},
  });
  instanceApp = createdInstanceApp.app;
  instanceRuntime = createdInstanceApp.runtime;

  const published: Array<Record<string, any>> = [];
  const instance = {
    id: instanceId,
    nodeId: "node_test",
    registrationToken,
    config: { thMiniAppToolsEnabled: true, sessionTriggerToolsEnabled: true, notificationToolsEnabled: true, thctlConnectionToolsEnabled: true },
    capabilities: {
      features: {
        thMiniApps: supportedThMiniAppCapabilities({ engines: [{
          engine: "node",
          available: true,
          abiVersions: [1],
          isolation: { available: true, kind: "test" },
        }] }),
      },
    },
    aiSessions: { sessions: [{
      id: "ai_session_story",
      agent: "codex",
      storyId,
      status: "idle",
      startedAt: timestamp,
      updatedAt: timestamp,
      turns: [],
    }] },
  };
  const state = {
    node: { id: "node_test" },
    authenticateInstance(id: string, token?: string) {
      assert.equal(id, instanceId);
      assert.equal(token, registrationToken);
      return instance;
    },
    requireInstance(id: string) {
      assert.equal(id, instanceId);
      return instance;
    },
    listInstances: () => [instance],
  };
  const thMiniApps = new ThMiniAppService({
    state: state as never,
    repository: fixture.repository.thMiniApps,
    fetchImpl: dispatchFetch(instanceApp),
    resolveInstanceWeb: async () => "http://instance.test",
    publish: (event) => published.push(event as Record<string, any>),
  });
  const storyStore = new NodeStoryStore(fixture.paths, "node_test", fixture.repository);

  nodeApp = Fastify({ logger: false });
  nodeApp.setErrorHandler((error: any, _request, reply) => reply.code(error.statusCode || 500).send({
    error: { code: error.code || "TEST_ERROR", message: error.message },
  }));
  registerThMiniAppRoutes(nodeApp, thMiniApps, { enabled: true });
  registerNodeStoryRoutes(nodeApp, state as never, storyStore, {
    toolPolicy: { async assertEnabled() {} } as never,
    thMiniApps,
  });

  const instanceHeaders = { authorization: `Bearer ${registrationToken}` };
  const invokeAgentTool = (tool: string, input: Record<string, unknown>) => nodeApp!.inject({
    method: "POST",
    url: `/api/node-agent/instances/${instanceId}/ai-sessions/ai_session_story/th-mini-app-agent-tools/${tool}`,
    headers: instanceHeaders,
    payload: { input },
  });

  const createdResponse = await invokeAgentTool("th_mini_app_create", {
    projectPath: projectV1,
    storyId,
  });
  assert.equal(createdResponse.statusCode, 200, createdResponse.body);
  const created = createdResponse.json().data;
  assert.match(created.appId, /^th_mini_app_[a-z0-9]{13}$/);
  assert.equal(created.instanceId, instanceId);
  assert.equal(created.storyId, storyId);
  assert.equal(created.revision, 1);
  assert.equal(created.retention, "temporary");
  fs.rmSync(projectV1, { recursive: true });
  const selection = { appId: created.appId, expectedRevision: 1 };
  const saved = await invokeAgentTool("th_mini_app_save", selection);
  assert.equal(saved.statusCode, 200, saved.body);
  assert.equal(saved.json().data.retention, "saved");
  assert.equal(saved.json().data.appId, created.appId);
  assert.equal(saved.json().data.revision, 1);
  const checkout = await invokeAgentTool("th_mini_app_checkout", { ...selection, workspace: workspaceRoot });
  assert.equal(checkout.statusCode, 200, checkout.body);
  assert.equal(fs.readFileSync(path.join(checkout.json().data.projectPath, "source.ts"), "utf8"), "managed source");
  const fork = await invokeAgentTool("th_mini_app_fork", selection);
  assert.equal(fork.statusCode, 200, fork.body);
  assert.notEqual(fork.json().data.appId, created.appId);
  assert.equal(fork.json().data.source, "local");
  assert.equal(fork.json().data.storyId, undefined);
  const temporary = await invokeAgentTool("th_mini_app_list", { retention: "temporary" });
  assert.deepEqual(temporary.json().data.apps, []);
  assert.match(created.frontendDigest, /^sha256:[a-f0-9]{64}$/);
  assert.match(created.backendDigest, /^sha256:[a-f0-9]{64}$/);

  const createdEvent = await waitForPublishedEvent(published, created.appId, "created");
  assert.equal(createdEvent.app.storyId, storyId);
  assert.equal(createdEvent.app.revision, 1);
  const publicCreatedEvent = ThMiniAppChangeEventSchema.parse(createdEvent);
  assert.equal(publicCreatedEvent.app?.hasBackend, true);
  assert.equal("backend" in (publicCreatedEvent.app || {}), false);

  const snapshotResponse = await nodeApp.inject({ method: "GET", url: `/api/node-agent/instances/${instanceId}/th-mini-apps` });
  assert.equal(snapshotResponse.statusCode, 200, snapshotResponse.body);
  const snapshot = snapshotResponse.json().data;
  const snapshotApp = snapshot.apps.find((app: { id: string }) => app.id === created.appId);
  assert.equal(snapshotApp.storyId, storyId);
  assert.equal(snapshotApp.revision, 1);
  assert.equal(snapshotApp.frontend.digest, created.frontendDigest);
  assert.equal(snapshotApp.icon, "frontend/icon.svg");
  const iconResponse = await nodeApp.inject({
    method: "GET",
    url: `/api/node-agent/instances/${instanceId}/th-mini-apps/${created.appId}/frontend/files/icon.svg?revision=1&digest=${encodeURIComponent(created.frontendDigest)}`,
  });
  assert.equal(iconResponse.statusCode, 200, iconResponse.body);
  assert.match(String(iconResponse.headers["content-type"]), /^image\/svg\+xml/);
  assert.equal(iconResponse.body, "<svg/>");
  assert.equal(snapshotApp.hasBackend, true);
  assert.equal("backend" in snapshotApp, false);
  assert.equal("instance" in snapshotApp, false);

  const deliveryResponse = await nodeApp.inject({
    method: "GET",
    url: `/api/node-agent/instances/${instanceId}/th-mini-apps/${created.appId}/frontend`,
  });
  assert.equal(deliveryResponse.statusCode, 200, deliveryResponse.body);
  const delivery = deliveryResponse.json().data;
  assert.equal(delivery.ref.digest, created.frontendDigest);
  assert.equal(delivery.entry, "index.html");
  assert.deepEqual(delivery.files.map((file: { path: string }) => file.path), [
    "assets/app.js",
    "assets/style.css",
    "icon.svg",
    "index.html",
  ]);
  assert.equal(delivery.files.some((file: { path: string }) => file.path.includes("index.js")), false);

  const openWebResponse = await nodeApp.inject({
    method: "POST",
    url: `/api/node-agent/instances/${instanceId}/th-mini-apps/${created.appId}/openings`,
    payload: { clientRequestId: "open-web", expectedRevision: 1, frontendDigest: created.frontendDigest },
  });
  assert.equal(openWebResponse.statusCode, 201, openWebResponse.body);
  const webLease = openWebResponse.json().data;
  const webBridgeResponse = await nodeApp.inject({
    method: "POST",
    url: `/api/node-agent/instances/${instanceId}/th-mini-apps/${created.appId}/bridge/sessions`,
    payload: {
      sessionId: "bridge_web",
      actorRef,
      viewId: "view_web",
      expectedRevision: 1,
      frontendDigest: created.frontendDigest,
    },
  });
  assert.equal(webBridgeResponse.statusCode, 201, webBridgeResponse.body);
  const webBridgeCreated = webBridgeResponse.json().data;
  const webBridge = webBridgeCreated.session;
  const webBinding = webBridgeCreated.binding;
  assert.equal(webBinding.storyId, storyId);
  assert.equal(webBinding.actorRef, actorRef);
  assert.match(webBinding.manifestDigest, /^sha256:[a-f0-9]{64}$/);
  assert.deepEqual(webBridge.bridge, { invoke: true, cancel: true, catalog: true });
  assert.equal(webBridge.backend.available, true);
  assert.deepEqual(webBridge.backend.methods.map((method: { id: string }) => method.id), ["workspace.read", "test.wait"]);
  assert.equal(JSON.stringify(webBridge).includes(created.backendDigest), false);
  assert.equal(webBinding.backendDigest, created.backendDigest);

  const openMobileResponse = await nodeApp.inject({
    method: "POST",
    url: `/api/node-agent/instances/${instanceId}/th-mini-apps/${created.appId}/openings`,
    payload: { clientRequestId: "open-mobile", expectedRevision: 1, frontendDigest: created.frontendDigest },
  });
  assert.equal(openMobileResponse.statusCode, 201, openMobileResponse.body);
  const mobileLease = openMobileResponse.json().data;
  const mobileBridgeResponse = await nodeApp.inject({
    method: "POST",
    url: `/api/node-agent/instances/${instanceId}/th-mini-apps/${created.appId}/bridge/sessions`,
    payload: {
      sessionId: "bridge_mobile",
      actorRef,
      viewId: "view_mobile",
      expectedRevision: 1,
      frontendDigest: created.frontendDigest,
    },
  });
  assert.equal(mobileBridgeResponse.statusCode, 201, mobileBridgeResponse.body);
  const mobileBinding = mobileBridgeResponse.json().data.binding;
  assert.equal(webLease.appId, mobileLease.appId);
  assert.equal(webLease.revision, mobileLease.revision);
  assert.equal(webLease.frontendDigest, mobileLease.frontendDigest);

  const catalogResponse = await nodeApp.inject({
    method: "POST",
    url: `/api/node-agent/instances/${instanceId}/th-mini-apps/${created.appId}/bridge/sessions/bridge_web/backend/catalog`,
    payload: { binding: webBinding },
  });
  assert.equal(catalogResponse.statusCode, 200, catalogResponse.body);
  assert.deepEqual(catalogResponse.json().data.methods.map((method: { id: string }) => method.id), ["workspace.read", "test.wait"]);
  assert.equal(JSON.stringify(catalogResponse.json()).includes(created.backendDigest), false);

  const invokeResponse = await nodeApp.inject({
    method: "POST",
    url: `/api/node-agent/instances/${instanceId}/th-mini-apps/${created.appId}/bridge/sessions/bridge_web/backend/invoke`,
    payload: {
      binding: webBinding,
      input: { requestId: "e2e-read", method: "workspace.read", input: { path: "/workspace/README.md" } },
    },
  });
  assert.equal(invokeResponse.statusCode, 200, invokeResponse.body);
  assert.equal(invokeResponse.json().data.ok, true);
  assert.deepEqual(invokeResponse.json().data.result, { path: "/workspace/README.md", content: "workspace evidence\n" });
  assert.equal(JSON.stringify(invokeResponse.json()).includes(created.backendDigest), false);

  const pendingInvoke = nodeApp.inject({
    method: "POST",
    url: `/api/node-agent/instances/${instanceId}/th-mini-apps/${created.appId}/bridge/sessions/bridge_mobile/backend/invoke`,
    payload: {
      binding: mobileBinding,
      input: { requestId: "e2e-cancel", method: "test.wait", input: {} },
    },
  });
  await new Promise((resolve) => setTimeout(resolve, 200));
  const cancelResponse = await nodeApp.inject({
    method: "POST",
    url: `/api/node-agent/instances/${instanceId}/th-mini-apps/${created.appId}/bridge/sessions/bridge_mobile/backend/cancel`,
    payload: { binding: mobileBinding, input: { requestId: "e2e-cancel" } },
  });
  assert.equal(cancelResponse.statusCode, 200, cancelResponse.body);
  assert.deepEqual(cancelResponse.json().data, { cancelled: true });
  const cancelledOutcome = await pendingInvoke;
  assert.equal(cancelledOutcome.statusCode, 200, cancelledOutcome.body);
  assert.equal(cancelledOutcome.json().data.ok, false);
  assert.equal(cancelledOutcome.json().data.error.code, "cancelled");

  const updatedResponse = await invokeAgentTool("th_mini_app_update", {
    appId: created.appId,
    expectedRevision: 1,
    projectPath: projectV2,
  });
  assert.equal(updatedResponse.statusCode, 200, updatedResponse.body);
  const updated = updatedResponse.json().data;
  assert.equal(updated.appId, created.appId);
  assert.equal(updated.storyId, storyId);
  assert.equal(updated.revision, 2);
  assert.equal(updated.name, "Workspace panel v2");
  assert.equal(updated.description, "Read workspace state v2");
  assert.notEqual(updated.frontendDigest, created.frontendDigest);
  assert.equal(updated.backendDigest, created.backendDigest);
  const updatedEvent = await waitForPublishedEvent(published, created.appId, "updated", (event) => event.app?.revision === 2);
  assert.equal(ThMiniAppChangeEventSchema.parse(updatedEvent).app?.revision, 2);

  const staleHtml = await nodeApp.inject({
    method: "GET",
    url: `/api/node-agent/instances/${instanceId}/th-mini-apps/${created.appId}/frontend/files/index.html?revision=1&digest=${encodeURIComponent(created.frontendDigest)}`,
  });
  assert.equal(staleHtml.statusCode, 409, staleHtml.body);
  assert.equal(staleHtml.json().error.code, "TH_MINI_APP_REVISION_CONFLICT");
  assert.equal(staleHtml.json().error.details.currentRevision, 2);

  const v2Html = await nodeApp.inject({
    method: "GET",
    url: `/api/node-agent/instances/${instanceId}/th-mini-apps/${created.appId}/frontend/files/index.html?revision=2&digest=${encodeURIComponent(updated.frontendDigest)}`,
  });
  assert.equal(v2Html.statusCode, 200, v2Html.body);
  assert.match(v2Html.body, /Workspace panel v2/);

  for (const [sessionId, binding] of [["bridge_web", webBinding], ["bridge_mobile", mobileBinding]] as const) {
    const closeResponse = await nodeApp.inject({
      method: "DELETE",
      url: `/api/node-agent/instances/${instanceId}/th-mini-apps/${created.appId}/bridge/sessions/${sessionId}`,
      payload: { binding },
    });
    assert.equal(closeResponse.statusCode, 200, closeResponse.body);
  }
  for (const lease of [webLease, mobileLease]) {
    const releaseResponse = await nodeApp.inject({
      method: "DELETE",
      url: `/api/node-agent/instances/${instanceId}/th-mini-apps/${created.appId}/openings/${lease.leaseId}`,
    });
    assert.equal(releaseResponse.statusCode, 200, releaseResponse.body);
  }

  const archiveResponse = await nodeApp.inject({
    method: "POST",
    url: `/api/node-agent/instances/${instanceId}/th-mini-apps/${created.appId}/archive`,
  });
  assert.equal(archiveResponse.statusCode, 200, archiveResponse.body);
  assert.equal(archiveResponse.json().data.status, "archived");
  await waitForPublishedEvent(published, created.appId, "archived");

  const archivedOpen = await nodeApp.inject({
    method: "POST",
    url: `/api/node-agent/instances/${instanceId}/th-mini-apps/${created.appId}/openings`,
    payload: { clientRequestId: "open-archived", expectedRevision: 2, frontendDigest: updated.frontendDigest },
  });
  assert.equal(archivedOpen.statusCode, 409, archivedOpen.body);
  assert.equal(archivedOpen.json().error.code, "TH_MINI_APP_ARCHIVED");

  const restoreResponse = await nodeApp.inject({
    method: "POST",
    url: `/api/node-agent/instances/${instanceId}/th-mini-apps/${created.appId}/restore`,
  });
  assert.equal(restoreResponse.statusCode, 200, restoreResponse.body);
  const restored = restoreResponse.json().data;
  assert.equal(restored.id, created.appId);
  assert.equal(restored.storyId, storyId);
  assert.equal(restored.revision, 2);
  assert.equal(restored.frontend.digest, updated.frontendDigest);
  assert.equal(restored.hasBackend, true);
  assert.equal("backend" in restored, false);
  assert.ok(restored.lastOpenedAt);
  await waitForPublishedEvent(published, created.appId, "restored");

  const finalSnapshotResponse = await nodeApp.inject({ method: "GET", url: `/api/node-agent/instances/${instanceId}/th-mini-apps` });
  const finalSnapshot = finalSnapshotResponse.json().data;
  const finalApp = finalSnapshot.apps.find((app: { id: string }) => app.id === created.appId);
  assert.equal(finalApp.status, "active");
  assert.equal(finalApp.retention, "saved");
  assert.equal(finalApp.revision, 2);
  assert.equal(finalApp.name, "Workspace panel v2");
  assert.equal(finalApp.description, "Read workspace state v2");
  assert.equal(finalApp.frontend.digest, updated.frontendDigest);
  assert.equal(finalApp.hasBackend, true);
  assert.equal("backend" in finalApp, false);

  t.diagnostic(`th-mini-app-e2e ${JSON.stringify({
    instanceId,
    appId: created.appId,
    storyId,
    appRevision: finalApp.revision,
    frontendDigest: finalApp.frontend.digest,
    hasBackend: finalApp.hasBackend,
    snapshotRevision: finalSnapshot.revision,
    webBridgeSessionId: webBinding.sessionId,
    mobileBridgeSessionId: mobileBinding.sessionId,
  })}`);
});

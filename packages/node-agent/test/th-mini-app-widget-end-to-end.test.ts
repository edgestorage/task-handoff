import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import Fastify, { type FastifyInstance } from "fastify";
import { supportedThMiniAppCapabilities } from "@task-handoff/protocol/th-mini-apps";
import {
  ThMiniAppAgentInvocationClaimSchema,
  ThMiniAppAgentToolCatalogSchema,
  ThMiniAppSessionWidgetSnapshotSchema,
  ThMiniAppToolCallResultSchema,
  ThMiniAppWidgetEligibilitySchema,
} from "@task-handoff/protocol/th-mini-app-widget";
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

const timestamp = "2026-12-05T00:00:00.000Z";
const instanceId = "inst_0000000000001";
const storyId = "story_0000000000001";
const sessionId = "ai_session_widget";
const registrationToken = "th-mini-app-widget-e2e-token";
const frontendTool = "panel.select";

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
    VALUES (?, 'Widget Story', NULL, NULL, 5, 1, ?, ?)`)
    .run(storyId, timestamp, timestamp);
}

async function waitFor<T>(read: () => T | undefined, message: string, timeoutMs = 3_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = read();
    if (value !== undefined) return value;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.fail(message);
}

function waitForPublished<T extends Record<string, any>>(
  published: Array<Record<string, any>>,
  predicate: (event: Record<string, any>) => boolean,
  message: string,
  timeoutMs = 3_000,
): Promise<T> {
  return waitFor(() => published.find(predicate) as T | undefined, message, timeoutMs);
}

function configureWidgetPackage(projectRoot: string, title = "Widget panel") {
  const manifestPath = path.join(projectRoot, "thapp.json");
  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  manifest.name = title;
  manifest.description = "Widget and agent tool end-to-end fixture";
  manifest.frontend.surfaces = ["tab", "widget"];
  manifest.frontend.widget = { minHeight: 240, defaultHeight: 360, maxHeight: 520 };
  manifest.host = { permissions: ["session.read"] };
  fs.writeFileSync(path.join(projectRoot, "backend", "index.js"), `
    export function registerTools(tools) {
      tools.register("workspace.read", async (input, context) => ({
        path: input.path, content: await context.fs.readFile(input.path),
      }));
    }
  `);
  manifest.tools = [
    {
      name: "workspace.read",
      title: "Read workspace file",
      description: "Read a file from the authorized workspace.",
      implementation: "backend",
    },
    {
      name: frontendTool,
      title: "Select panel item",
      description: "Select an item inside the mounted Widget.",
      implementation: "frontend",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        properties: { query: { type: "string" } },
        required: ["query"],
      },
      outputSchema: {
        type: "object",
        additionalProperties: false,
        properties: { selection: { type: "string" } },
        required: ["selection"],
      },
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      timeoutMs: 5_000,
      maxOutputBytes: 4_096,
    },
  ];
  fs.writeFileSync(manifestPath, JSON.stringify(manifest));
}

function configureFrontendOnlyWidgetPackage(projectRoot: string) {
  configureWidgetPackage(projectRoot, "Frontend-only widget");
  const manifestPath = path.join(projectRoot, "thapp.json");
  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  delete manifest.backend;
  manifest.tools = manifest.tools.filter((tool: { implementation: string }) => tool.implementation === "frontend");
  fs.writeFileSync(manifestPath, JSON.stringify(manifest));
  fs.rmSync(path.join(projectRoot, "backend"), { recursive: true, force: true });
}

test("Widget tools present automatically, execute through both implementations, refresh revisions, and clean up", async (t) => {
  const previousMode = process.env.TASK_HANDOFF_CONTROL_MODE;
  const previousToken = process.env.TASK_HANDOFF_REGISTRATION_TOKEN;
  process.env.TASK_HANDOFF_CONTROL_MODE = "controlled";
  process.env.TASK_HANDOFF_REGISTRATION_TOKEN = registrationToken;

  const root = fs.mkdtempSync(path.join(os.tmpdir(), "task-handoff-th-mini-app-widget-e2e-"));
  const workspaceRoot = path.join(root, "workspace");
  const packageRoot = path.join(root, "instance-packages");
  const dataRoot = path.join(root, "instance-data");
  fs.mkdirSync(workspaceRoot, { recursive: true });
  const fixture = await createStoryDatabaseFixture("task-handoff-th-mini-app-widget-e2e-db-");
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
  const projectV1 = path.join(workspaceRoot, "widget-v1");
  const projectV2 = path.join(workspaceRoot, "widget-v2");
  const projectFrontendOnly = path.join(workspaceRoot, "widget-frontend-only");
  fs.cpSync(sourceRoot(), projectV1, { recursive: true });
  configureWidgetPackage(projectV1);
  fs.cpSync(projectV1, projectV2, { recursive: true });
  configureWidgetPackage(projectV2, "Widget panel v2");
  fs.cpSync(sourceRoot(), projectFrontendOnly, { recursive: true });
  configureFrontendOnlyWidgetPackage(projectFrontendOnly);
  const projectV2ManifestPath = path.join(projectV2, "thapp.json");
  const projectV2Manifest = JSON.parse(fs.readFileSync(projectV2ManifestPath, "utf8"));
  projectV2Manifest.tools[1].title = "Select panel item v2";
  fs.writeFileSync(projectV2ManifestPath, JSON.stringify(projectV2Manifest));
  fs.writeFileSync(path.join(workspaceRoot, "README.md"), "widget evidence\n");
  fs.writeFileSync(
    path.join(projectV2, "frontend", "index.html"),
    fs.readFileSync(path.join(projectV2, "frontend", "index.html"), "utf8")
      .replace("<title>Workspace panel</title>", "<title>Widget panel v2</title>"),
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
      id: sessionId,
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
    url: `/api/node-agent/instances/${instanceId}/ai-sessions/${sessionId}/th-mini-app-agent-tools/${tool}`,
    headers: instanceHeaders,
    payload: { input },
  });

  const createdResponse = await invokeAgentTool("th_mini_app_create", { projectPath: projectV1, storyId });
  assert.equal(createdResponse.statusCode, 200, createdResponse.body);
  const created = createdResponse.json().data;
  assert.equal(created.storyId, storyId);
  assert.equal(created.revision, 1);

  const eligibilityResponse = await nodeApp.inject({
    method: "GET",
    url: `/api/node-agent/instances/${instanceId}/th-mini-apps/widgets`,
  });
  assert.equal(eligibilityResponse.statusCode, 200, eligibilityResponse.body);
  const eligibility = ThMiniAppWidgetEligibilitySchema.parse(eligibilityResponse.json().data);
  const eligibleApp = eligibility.apps.find((app) => app.appId === created.appId);
  assert.deepEqual(eligibleApp?.surfaces, ["tab", "widget"]);
  assert.deepEqual(eligibleApp?.widget, { minHeight: 240, defaultHeight: 360, maxHeight: 520 });

  const catalogResponse = await nodeApp.inject({
    method: "GET",
    url: `/api/node-agent/instances/${instanceId}/th-mini-apps/${created.appId}/agent-tools`,
  });
  assert.equal(catalogResponse.statusCode, 200, catalogResponse.body);
  const catalog = ThMiniAppAgentToolCatalogSchema.parse(catalogResponse.json().data);
  assert.equal(catalog.appRevision, 1);
  assert.deepEqual(catalog.tools.map((tool) => tool.name), ["workspace.read", frontendTool]);
  assert.deepEqual(catalog.tools[0]?.annotations, {
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false,
  });
  assert.equal(catalog.tools[1]?.implementation, "frontend");

  const describedResponse = await invokeAgentTool("th_mini_app_describe", { appId: created.appId });
  assert.equal(describedResponse.statusCode, 200, describedResponse.body);
  assert.equal(describedResponse.json().data.app.surfaces.includes("widget"), true);
  assert.deepEqual(describedResponse.json().data.tools.map((tool: { name: string }) => tool.name), ["workspace.read", frontendTool]);

  const backendResponse = await invokeAgentTool("th_mini_app_call", {
    appId: created.appId,
    name: "workspace.read",
    arguments: { path: "/workspace/README.md" },
  });
  assert.equal(backendResponse.statusCode, 200, backendResponse.body);
  const backendResult = ThMiniAppToolCallResultSchema.parse(backendResponse.json().data);
  assert.equal(backendResult.isError, false);
  assert.deepEqual(backendResult.structuredContent, { path: "/workspace/README.md", content: "widget evidence\n" });
  const presentEvent = await waitForPublished<Record<string, any>>(
    published,
    (event) => event.type === "th-mini-app.session-widget.changed"
      && event.reason === "present"
      && event.widget?.appId === created.appId,
    "Calling a Widget tool should present the session Widget.",
  );
  assert.equal(presentEvent.revision, 1);
  await waitForPublished(
    published,
    (event) => event.type === "th-mini-app.agent-invoked"
      && event.tool === "workspace.read"
      && event.isError === false,
    "A backend tool should notify the mounted Widget after completion.",
  );

  const frontendResponsePromise = invokeAgentTool("th_mini_app_call", {
    appId: created.appId,
    name: frontendTool,
    arguments: { query: "release" },
  });
  const invocationRequest = await waitForPublished<Record<string, any>>(
    published,
    (event) => event.type === "th-mini-app.agent-invocation.requested"
      && event.tool === frontendTool
      && event.appRevision === 1,
    "A frontend tool should publish a claimable invocation.",
  );
  assert.deepEqual(invocationRequest.arguments, { query: "release" });

  const invocationSnapshotResponse = await nodeApp.inject({
    method: "GET",
    url: `/api/node-agent/instances/${instanceId}/ai-sessions/${sessionId}/th-mini-app-widget/invocations`,
  });
  assert.equal(invocationSnapshotResponse.statusCode, 200, invocationSnapshotResponse.body);
  assert.deepEqual(invocationSnapshotResponse.json().data.invocations.map((invocation: { invocationId: string }) => invocation.invocationId), [
    invocationRequest.invocationId,
  ]);

  const claimResponse = await nodeApp.inject({
    method: "POST",
    url: `/api/node-agent/instances/${instanceId}/ai-sessions/${sessionId}/th-mini-app-widget/invocations/claim`,
    payload: {
      sessionId,
      invocationId: invocationRequest.invocationId,
      appId: created.appId,
      appRevision: 1,
    },
  });
  assert.equal(claimResponse.statusCode, 200, claimResponse.body);
  const claim = ThMiniAppAgentInvocationClaimSchema.parse(claimResponse.json().data);
  assert.equal(claim.invocation.invocationId, invocationRequest.invocationId);

  const resultResponse = await nodeApp.inject({
    method: "POST",
    url: `/api/node-agent/instances/${instanceId}/ai-sessions/${sessionId}/th-mini-app-widget/invocations/result`,
    payload: {
      claimToken: claim.claimToken,
      result: {
        content: [{ type: "text", text: "{\"selection\":\"release-42\"}" }],
        structuredContent: { selection: "release-42" },
        isError: false,
      },
    },
  });
  assert.equal(resultResponse.statusCode, 200, resultResponse.body);
  assert.deepEqual(resultResponse.json().data, { accepted: true });
  const frontendResponse = await frontendResponsePromise;
  assert.equal(frontendResponse.statusCode, 200, frontendResponse.body);
  const frontendResult = ThMiniAppToolCallResultSchema.parse(frontendResponse.json().data);
  assert.equal(frontendResult.isError, false);
  assert.deepEqual(frontendResult.structuredContent, { selection: "release-42" });

  const beforeUpdateResponse = await nodeApp.inject({
    method: "GET",
    url: `/api/node-agent/instances/${instanceId}/ai-sessions/${sessionId}/th-mini-app-widget`,
  });
  assert.equal(beforeUpdateResponse.statusCode, 200, beforeUpdateResponse.body);
  const beforeUpdate = ThMiniAppSessionWidgetSnapshotSchema.parse(beforeUpdateResponse.json().data);
  assert.equal(beforeUpdate.widget?.appRevision, 1);

  const updatedResponse = await invokeAgentTool("th_mini_app_update", {
    appId: created.appId,
    expectedRevision: 1,
    projectPath: projectV2,
  });
  assert.equal(updatedResponse.statusCode, 200, updatedResponse.body);
  assert.equal(updatedResponse.json().data.revision, 2);
  await waitForPublished(
    published,
    (event) => event.type === "th-mini-app.session-widget.changed"
      && event.reason === "revision-changed"
      && event.widget?.appRevision === 2,
    "Updating the presented App should advance the session Widget revision.",
  );
  const afterUpdateResponse = await nodeApp.inject({
    method: "GET",
    url: `/api/node-agent/instances/${instanceId}/ai-sessions/${sessionId}/th-mini-app-widget`,
  });
  assert.equal(afterUpdateResponse.statusCode, 200, afterUpdateResponse.body);
  const afterUpdate = ThMiniAppSessionWidgetSnapshotSchema.parse(afterUpdateResponse.json().data);
  assert.equal(afterUpdate.widget?.appRevision, 2);

  const refreshedCatalogResponse = await nodeApp.inject({
    method: "GET",
    url: `/api/node-agent/instances/${instanceId}/th-mini-apps/${created.appId}/agent-tools`,
  });
  assert.equal(refreshedCatalogResponse.statusCode, 200, refreshedCatalogResponse.body);
  const refreshedCatalog = ThMiniAppAgentToolCatalogSchema.parse(refreshedCatalogResponse.json().data);
  assert.equal(refreshedCatalog.appRevision, 2);
  assert.equal(refreshedCatalog.tools[1]?.title, "Select panel item v2");

  const closeResponse = await invokeAgentTool("th_mini_app_close", {});
  assert.equal(closeResponse.statusCode, 200, closeResponse.body);
  assert.deepEqual(closeResponse.json().data, { cleared: true, revision: afterUpdate.revision + 1 });

  const presentAgain = await invokeAgentTool("th_mini_app_present", { appId: created.appId });
  assert.equal(presentAgain.statusCode, 200, presentAgain.body);
  assert.equal(presentAgain.json().data.appRevision, 2);
  const archiveResponse = await nodeApp.inject({
    method: "POST",
    url: `/api/node-agent/instances/${instanceId}/th-mini-apps/${created.appId}/archive`,
  });
  assert.equal(archiveResponse.statusCode, 200, archiveResponse.body);
  await waitForPublished(
    published,
    (event) => event.type === "th-mini-app.session-widget.changed"
      && event.reason === "app-unavailable",
    "Archiving the App should clear the session Widget.",
  );
  const archivedWidgetResponse = await nodeApp.inject({
    method: "GET",
    url: `/api/node-agent/instances/${instanceId}/ai-sessions/${sessionId}/th-mini-app-widget`,
  });
  assert.equal(archivedWidgetResponse.json().data.widget, null);

  const restoreResponse = await nodeApp.inject({
    method: "POST",
    url: `/api/node-agent/instances/${instanceId}/th-mini-apps/${created.appId}/restore`,
  });
  assert.equal(restoreResponse.statusCode, 200, restoreResponse.body);
  const presentBeforeDelete = await invokeAgentTool("th_mini_app_present", { appId: created.appId });
  assert.equal(presentBeforeDelete.statusCode, 200, presentBeforeDelete.body);
  const deleteResponse = await nodeApp.inject({
    method: "DELETE",
    url: `/api/node-agent/instances/${instanceId}/th-mini-apps/${created.appId}`,
  });
  assert.equal(deleteResponse.statusCode, 200, deleteResponse.body);
  await waitForPublished(
    published,
    (event) => event.type === "th-mini-app.session-widget.changed"
      && event.reason === "app-unavailable"
      && event.widget === null,
    "Deleting the App should clear the session Widget.",
  );
  const deletedWidgetResponse = await nodeApp.inject({
    method: "GET",
    url: `/api/node-agent/instances/${instanceId}/ai-sessions/${sessionId}/th-mini-app-widget`,
  });
  assert.equal(deletedWidgetResponse.json().data.widget, null);

  const tabOnlyRoot = path.join(workspaceRoot, "tab-only");
  fs.cpSync(projectV1, tabOnlyRoot, { recursive: true });
  const tabManifestPath = path.join(tabOnlyRoot, "thapp.json");
  const tabManifest = JSON.parse(fs.readFileSync(tabManifestPath, "utf8"));
  tabManifest.frontend.surfaces = ["tab"];
  delete tabManifest.frontend.widget;
  tabManifest.tools = tabManifest.tools.filter((tool: { implementation: string }) => tool.implementation === "backend");
  fs.writeFileSync(tabManifestPath, JSON.stringify(tabManifest));
  const tabOnlyResponse = await invokeAgentTool("th_mini_app_create", { projectPath: tabOnlyRoot });
  assert.equal(tabOnlyResponse.statusCode, 200, tabOnlyResponse.body);
  const tabOnlyId = tabOnlyResponse.json().data.appId;
  const tabOnlyCall = await invokeAgentTool("th_mini_app_call", {
    appId: tabOnlyId, name: "workspace.read", arguments: { path: "/workspace/README.md" },
  });
  assert.equal(tabOnlyCall.statusCode, 200, tabOnlyCall.body);
  assert.deepEqual(tabOnlyCall.json().data.structuredContent, { path: "/workspace/README.md", content: "widget evidence\n" });
  assert.equal(published.some((event) => event.type === "th-mini-app.session-widget.changed" && event.widget?.appId === tabOnlyId), false);

  const frontendOnlyCreatedResponse = await invokeAgentTool("th_mini_app_create", {
    projectPath: projectFrontendOnly,
    storyId,
  });
  assert.equal(frontendOnlyCreatedResponse.statusCode, 200, frontendOnlyCreatedResponse.body);
  const frontendOnly = frontendOnlyCreatedResponse.json().data;
  assert.equal(frontendOnly.backendDigest, undefined);
  const frontendOnlyDescribedResponse = await invokeAgentTool("th_mini_app_describe", { appId: frontendOnly.appId });
  assert.equal(frontendOnlyDescribedResponse.statusCode, 200, frontendOnlyDescribedResponse.body);
  assert.equal(frontendOnlyDescribedResponse.json().data.app.hasBackend, false);
  const frontendOnlyCatalogResponse = await nodeApp.inject({
    method: "GET",
    url: `/api/node-agent/instances/${instanceId}/th-mini-apps/${frontendOnly.appId}/agent-tools`,
  });
  assert.equal(frontendOnlyCatalogResponse.statusCode, 200, frontendOnlyCatalogResponse.body);
  const frontendOnlyCatalog = ThMiniAppAgentToolCatalogSchema.parse(frontendOnlyCatalogResponse.json().data);
  assert.deepEqual(frontendOnlyCatalog.tools.map((tool) => [tool.name, tool.implementation]), [[frontendTool, "frontend"]]);

  const frontendOnlyInvocationPromise = invokeAgentTool("th_mini_app_call", {
    appId: frontendOnly.appId,
    name: frontendTool,
    arguments: { query: "frontend-only" },
  });
  const frontendOnlyRequest = await waitForPublished<Record<string, any>>(
    published,
    (event) => event.type === "th-mini-app.agent-invocation.requested"
      && event.appId === frontendOnly.appId
      && event.tool === frontendTool,
    "The frontend-only Widget should publish a claimable invocation.",
  );
  const frontendOnlyClaimResponse = await nodeApp.inject({
    method: "POST",
    url: `/api/node-agent/instances/${instanceId}/ai-sessions/${sessionId}/th-mini-app-widget/invocations/claim`,
    payload: {
      sessionId,
      invocationId: frontendOnlyRequest.invocationId,
      appId: frontendOnly.appId,
      appRevision: frontendOnly.revision,
    },
  });
  assert.equal(frontendOnlyClaimResponse.statusCode, 200, frontendOnlyClaimResponse.body);
  const frontendOnlyClaim = ThMiniAppAgentInvocationClaimSchema.parse(frontendOnlyClaimResponse.json().data);
  const frontendOnlyResultResponse = await nodeApp.inject({
    method: "POST",
    url: `/api/node-agent/instances/${instanceId}/ai-sessions/${sessionId}/th-mini-app-widget/invocations/result`,
    payload: {
      claimToken: frontendOnlyClaim.claimToken,
      result: {
        content: [{ type: "text", text: "{\"selection\":\"frontend-only-7\"}" }],
        structuredContent: { selection: "frontend-only-7" },
        isError: false,
      },
    },
  });
  assert.equal(frontendOnlyResultResponse.statusCode, 200, frontendOnlyResultResponse.body);
  const frontendOnlyResponse = await frontendOnlyInvocationPromise;
  assert.equal(frontendOnlyResponse.statusCode, 200, frontendOnlyResponse.body);
  const frontendOnlyResult = ThMiniAppToolCallResultSchema.parse(frontendOnlyResponse.json().data);
  assert.equal(frontendOnlyResult.isError, false);
  assert.deepEqual(frontendOnlyResult.structuredContent, { selection: "frontend-only-7" });
  const frontendOnlyWidgetResponse = await nodeApp.inject({
    method: "GET",
    url: `/api/node-agent/instances/${instanceId}/ai-sessions/${sessionId}/th-mini-app-widget`,
  });
  assert.equal(frontendOnlyWidgetResponse.json().data.widget?.appId, frontendOnly.appId);
  const finalWidget = ThMiniAppSessionWidgetSnapshotSchema.parse(frontendOnlyWidgetResponse.json().data);

  t.diagnostic(`th-mini-app-widget-e2e ${JSON.stringify({
    instanceId,
    appId: created.appId,
    storyId,
    sessionId,
    backendTool: "workspace.read",
    frontendTool,
    frontendOnlyAppId: frontendOnly.appId,
    finalAppRevision: 2,
    sessionWidgetRevision: finalWidget.revision,
    finalWidgetAppId: finalWidget.widget?.appId,
  })}`);
});

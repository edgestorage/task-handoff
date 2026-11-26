import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import Fastify, { type FastifyInstance } from "fastify";
import { supportedMiniAppCapabilities } from "@task-handoff/protocol/mini-apps";
import { registerMiniAppRoutes } from "../src/mini-apps/routes.ts";
import { MiniAppService } from "../src/mini-apps/service.ts";
import { registerNodeStoryRoutes } from "../src/stories/routes.ts";
import { NodeStoryStore } from "../src/stories/store.ts";
import { createStoryDatabaseFixture } from "./story-database-fixture.ts";

const require = createRequire(import.meta.url);
const { createMiniAppInstanceApp } = require("../../../test/fixtures/mini-app-instance-app.cjs") as {
  createMiniAppInstanceApp(options: {
    instanceId: string;
    workspaceRoot: string;
    packageRoot: string;
    bridge: Record<string, unknown>;
  }): { app: FastifyInstance };
};

const timestamp = "2026-11-26T00:00:00.000Z";
const instanceId = "inst_0000000000000";
const storyId = "story_0000000000000";
const actorRef = "actor_0000000000000001";
const registrationToken = "mini-app-e2e-token";

type InstanceApp = FastifyInstance;

function fixtureRoot() {
  return path.resolve(import.meta.dirname, "../../../test/fixtures/mini-app-packages");
}

function responseHeaders(headers: Record<string, string | string[] | number | undefined>) {
  const result = new Headers();
  for (const [name, value] of Object.entries(headers)) {
    if (value === undefined) continue;
    result.set(name, Array.isArray(value) ? value.join(", ") : String(value));
  }
  return result;
}

function dispatchFetch(target: InstanceApp): typeof fetch {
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
    VALUES (?, 'Mini App Story', NULL, NULL, 5, 1, ?, ?)`)
    .run(storyId, timestamp, timestamp);
}

function bindingFrom(session: {
  id: string;
  appId: string;
  viewId: string;
  revision: number;
  frontendDigest: string;
  instanceDigest?: string;
  storyId?: string;
}, operator: string) {
  return {
    sessionId: session.id,
    actorRef: operator,
    appId: session.appId,
    viewId: session.viewId,
    revision: session.revision,
    frontendDigest: session.frontendDigest,
    ...(session.instanceDigest ? { instanceDigest: session.instanceDigest } : {}),
    ...(session.storyId ? { storyId: session.storyId } : {}),
  };
}

async function waitForPublishedEvent(
  published: Array<Record<string, any>>,
  appId: string,
  type: string,
) {
  const deadline = Date.now() + 2_000;
  while (Date.now() < deadline) {
    const event = published.find((entry) => entry.type === "mini-app.changed" && entry.event?.appId === appId && entry.event?.type === type);
    if (event) return event.event;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.fail(`Timed out waiting for ${type} event for ${appId}`);
}

test("one mini app crosses Agent creation, both hosts, Bridge, scripts, revision update, archive, and restore", async (t) => {
  const previousMode = process.env.TASK_HANDOFF_CONTROL_MODE;
  const previousToken = process.env.TASK_HANDOFF_REGISTRATION_TOKEN;
  process.env.TASK_HANDOFF_CONTROL_MODE = "controlled";
  process.env.TASK_HANDOFF_REGISTRATION_TOKEN = registrationToken;

  const fixture = await createStoryDatabaseFixture("task-handoff-mini-app-end-to-end-");
  const workspaceRoot = fs.mkdtempSync(path.join(os.tmpdir(), "task-handoff-mini-app-e2e-workspace-"));
  const packageRoot = fs.mkdtempSync(path.join(os.tmpdir(), "task-handoff-mini-app-e2e-packages-"));
  const sourceRoot = fixtureRoot();
  let instanceApp: InstanceApp | undefined;
  let nodeApp: InstanceApp | undefined;

  t.after(async () => {
    if (nodeApp) await nodeApp.close();
    if (instanceApp) await instanceApp.close();
    await fixture.close();
    fs.rmSync(workspaceRoot, { recursive: true, force: true });
    fs.rmSync(packageRoot, { recursive: true, force: true });
    if (previousMode === undefined) delete process.env.TASK_HANDOFF_CONTROL_MODE;
    else process.env.TASK_HANDOFF_CONTROL_MODE = previousMode;
    if (previousToken === undefined) delete process.env.TASK_HANDOFF_REGISTRATION_TOKEN;
    else process.env.TASK_HANDOFF_REGISTRATION_TOKEN = previousToken;
  });

  seedDatabase(fixture.database.client);
  fs.cpSync(path.join(sourceRoot, "frontend"), path.join(workspaceRoot, "frontend-v1"), { recursive: true });
  fs.cpSync(path.join(sourceRoot, "frontend"), path.join(workspaceRoot, "frontend-v2"), { recursive: true });
  fs.cpSync(path.join(sourceRoot, "instance"), path.join(workspaceRoot, "instance"), { recursive: true });
  fs.writeFileSync(path.join(workspaceRoot, "README.md"), "workspace evidence\n");
  fs.writeFileSync(
    path.join(workspaceRoot, "frontend-v2", "index.html"),
    fs.readFileSync(path.join(workspaceRoot, "frontend-v2", "index.html"), "utf8").replace("<title>Workspace panel</title>", "<title>Workspace panel v2</title>"),
  );

  const instanceSessions = [{
    id: "ai_session_story",
    agent: "codex",
    title: "Story session",
    storyId,
    cwd: fs.realpathSync(workspaceRoot),
    status: "idle",
    startedAt: timestamp,
    updatedAt: timestamp,
    turns: [],
  }];
  const aiSessionCreates: Array<Record<string, any>> = [];
  const scriptRuns: Array<Record<string, any>> = [];
  instanceApp = createMiniAppInstanceApp({
    instanceId,
    workspaceRoot,
    packageRoot,
    bridge: {
      aiSessions: {
        list: () => instanceSessions,
        get: (id: string) => instanceSessions.find((session) => session.id === id),
      },
      aiSessionCreate: {
        async create(input: Record<string, any>) {
          aiSessionCreates.push(input);
          return { disposition: "created", aiSessionId: `ai_created_${aiSessionCreates.length}` };
        },
      },
      scriptExecution: {
        available: true,
        async run(request) {
          scriptRuns.push(request);
          assert.equal(fs.existsSync(request.entryPath), true);
          assert.match(fs.readFileSync(request.entryPath, "utf8"), /export async function run/);
          return {
            status: "succeeded",
            output: { ok: request.input.profile === "strict" },
            stdout: "prepared script executed\n",
            stderr: "",
            outputBytes: 26,
            outputTruncated: false,
          } as const;
        },
      },
    },
  }).app;

  const published: Array<Record<string, any>> = [];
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
  const instance = {
    id: instanceId,
    nodeId: "node_test",
    registrationToken,
    capabilities: { features: { miniApps: supportedMiniAppCapabilities({ scriptExecute: true }) } },
    aiSessions: { sessions: instanceSessions },
  };
  const miniApps = new MiniAppService({
    state: state as never,
    repository: fixture.repository.miniApps,
    fetchImpl: dispatchFetch(instanceApp),
    resolveInstanceWeb: async () => "http://instance.test",
    publish: (event) => published.push(event as Record<string, any>),
  });
  const storyStore = new NodeStoryStore(fixture.paths, "node_test", fixture.repository);

  nodeApp = Fastify({ logger: false });
  nodeApp.setErrorHandler((error: any, _request, reply) => reply.code(error.statusCode || 500).send({
    error: { code: error.code || "TEST_ERROR", message: error.message },
  }));
  registerMiniAppRoutes(nodeApp, miniApps);
  registerNodeStoryRoutes(nodeApp, state as never, storyStore, {
    toolPolicy: { async assertEnabled() {} } as never,
    miniApps,
  });

  const instanceHeaders = { authorization: `Bearer ${registrationToken}` };
  const invokeAgentTool = (tool: string, input: Record<string, unknown>) => nodeApp!.inject({
    method: "POST",
    url: `/api/node-agent/instances/${instanceId}/ai-sessions/ai_session_story/story-agent-tools/${tool}`,
    headers: instanceHeaders,
    payload: { input },
  });

  const createdResponse = await invokeAgentTool("mini_app_create", {
    name: "Workspace evidence",
    description: "One App through every host boundary",
    frontendPath: path.join(workspaceRoot, "frontend-v1"),
    instancePath: path.join(workspaceRoot, "instance"),
  });
  assert.equal(createdResponse.statusCode, 200, createdResponse.body);
  const created = createdResponse.json().data;
  assert.match(created.appId, /^mini_app_[a-z0-9]{13}$/);
  assert.equal(created.instanceId, instanceId);
  assert.equal(created.storyId, storyId);
  assert.equal(created.revision, 1);
  assert.match(created.frontendDigest, /^sha256:[a-f0-9]{64}$/);
  assert.match(created.instanceDigest, /^sha256:[a-f0-9]{64}$/);

  const createdEvent = await waitForPublishedEvent(published, created.appId, "created");
  assert.equal(createdEvent.app.storyId, storyId);
  assert.equal(createdEvent.app.revision, 1);

  const snapshotResponse = await nodeApp.inject({ method: "GET", url: `/api/node-agent/instances/${instanceId}/mini-apps` });
  assert.equal(snapshotResponse.statusCode, 200, snapshotResponse.body);
  const snapshot = snapshotResponse.json().data;
  const snapshotApp = snapshot.apps.find((app: { id: string }) => app.id === created.appId);
  assert.equal(snapshotApp.storyId, storyId);
  assert.equal(snapshotApp.revision, 1);
  assert.equal(snapshotApp.frontend.digest, created.frontendDigest);
  assert.equal(snapshotApp.instance.digest, created.instanceDigest);

  const deliveryResponse = await nodeApp.inject({
    method: "GET",
    url: `/api/node-agent/instances/${instanceId}/mini-apps/${created.appId}/frontend`,
  });
  assert.equal(deliveryResponse.statusCode, 200, deliveryResponse.body);
  const delivery = deliveryResponse.json().data;
  assert.equal(delivery.ref.digest, created.frontendDigest);
  assert.equal(delivery.entry, "index.html");
  assert.deepEqual(delivery.files.map((file: { path: string }) => file.path), [
    "assets/app.js",
    "assets/style.css",
    "index.html",
    "mini-app.json",
  ]);
  assert.equal(delivery.files.some((file: { path: string }) => file.path.includes("run-checks")), false);

  const deniedInstanceFile = await nodeApp.inject({
    method: "GET",
    url: `/api/node-agent/instances/${instanceId}/mini-apps/${created.appId}/frontend/files/scripts/run-checks.js?revision=1&digest=${encodeURIComponent(created.frontendDigest)}`,
  });
  assert.equal(deniedInstanceFile.statusCode, 400, deniedInstanceFile.body);

  const openWebResponse = await nodeApp.inject({
    method: "POST",
    url: `/api/node-agent/instances/${instanceId}/mini-apps/${created.appId}/openings`,
    payload: { clientRequestId: "open-web", expectedRevision: 1, frontendDigest: created.frontendDigest },
  });
  assert.equal(openWebResponse.statusCode, 201, openWebResponse.body);
  const webLease = openWebResponse.json().data;
  const webBridgeResponse = await nodeApp.inject({
    method: "POST",
    url: `/api/node-agent/instances/${instanceId}/mini-apps/${created.appId}/bridge/sessions`,
    payload: {
      sessionId: "bridge_web",
      actorRef,
      viewId: "view_web",
      expectedRevision: 1,
      frontendDigest: created.frontendDigest,
    },
  });
  assert.equal(webBridgeResponse.statusCode, 201, webBridgeResponse.body);
  const webBridge = webBridgeResponse.json().data;
  const webBinding = bindingFrom(webBridge, actorRef);
  assert.equal(webBinding.storyId, storyId);
  assert.equal(webBinding.instanceDigest, created.instanceDigest);

  const openMobileResponse = await nodeApp.inject({
    method: "POST",
    url: `/api/node-agent/instances/${instanceId}/mini-apps/${created.appId}/openings`,
    payload: { clientRequestId: "open-mobile", expectedRevision: 1, frontendDigest: created.frontendDigest },
  });
  assert.equal(openMobileResponse.statusCode, 201, openMobileResponse.body);
  const mobileLease = openMobileResponse.json().data;
  const mobileBridgeResponse = await nodeApp.inject({
    method: "POST",
    url: `/api/node-agent/instances/${instanceId}/mini-apps/${created.appId}/bridge/sessions`,
    payload: {
      sessionId: "bridge_mobile",
      actorRef,
      viewId: "view_mobile",
      expectedRevision: 1,
      frontendDigest: created.frontendDigest,
    },
  });
  assert.equal(mobileBridgeResponse.statusCode, 201, mobileBridgeResponse.body);
  const mobileBridge = mobileBridgeResponse.json().data;
  const mobileBinding = bindingFrom(mobileBridge, actorRef);
  assert.equal(webLease.appId, mobileLease.appId);
  assert.equal(webLease.revision, mobileLease.revision);
  assert.equal(webLease.frontendDigest, mobileLease.frontendDigest);

  const fileResponse = await nodeApp.inject({
    method: "POST",
    url: `/api/node-agent/instances/${instanceId}/mini-apps/${created.appId}/bridge/sessions/bridge_web/files/read`,
    payload: { binding: webBinding, input: { path: "README.md", encoding: "utf8" } },
  });
  assert.equal(fileResponse.statusCode, 200, fileResponse.body);
  assert.equal(fileResponse.json().data.content, "workspace evidence\n");

  const listResponse = await nodeApp.inject({
    method: "POST",
    url: `/api/node-agent/instances/${instanceId}/mini-apps/${created.appId}/bridge/sessions/bridge_web/ai-sessions/list`,
    payload: { binding: webBinding, input: { page: 1, pageSize: 20 } },
  });
  assert.equal(listResponse.statusCode, 200, listResponse.body);
  assert.deepEqual(listResponse.json().data.sessions.map((session: { id: string }) => session.id), ["ai_session_story"]);

  const readSessionResponse = await nodeApp.inject({
    method: "POST",
    url: `/api/node-agent/instances/${instanceId}/mini-apps/${created.appId}/bridge/sessions/bridge_web/ai-sessions/read`,
    payload: { binding: webBinding, input: { sessionId: "ai_session_story" } },
  });
  assert.equal(readSessionResponse.statusCode, 200, readSessionResponse.body);
  assert.equal(readSessionResponse.json().data.session.storyId, storyId);
  assert.equal(readSessionResponse.json().data.cwd, ".");

  for (const [sessionId, binding, clientRequestId] of [
    ["bridge_web", webBinding, "create-from-web"],
    ["bridge_mobile", mobileBinding, "create-from-mobile"],
  ] as const) {
    const createSessionResponse = await nodeApp.inject({
      method: "POST",
      url: `/api/node-agent/instances/${instanceId}/mini-apps/${created.appId}/bridge/sessions/${sessionId}/ai-sessions/create`,
      payload: {
        binding,
        input: { clientRequestId, message: "Review the workspace", agent: "codex" },
      },
    });
    assert.equal(createSessionResponse.statusCode, 200, createSessionResponse.body);
    assert.equal(createSessionResponse.json().data.disposition, "created");
  }
  assert.equal(aiSessionCreates.length, 2);
  assert.ok(aiSessionCreates.every((input) => input.storyId === storyId));
  assert.ok(aiSessionCreates.every((input) => input.cwd === fs.realpathSync(workspaceRoot)));

  const executeResponse = await nodeApp.inject({
    method: "POST",
    url: `/api/node-agent/instances/${instanceId}/mini-apps/${created.appId}/bridge/sessions/bridge_web/scripts/execute`,
    payload: {
      binding: webBinding,
      input: { clientRequestId: "run-checks-once", scriptId: "run-checks", input: { profile: "strict" } },
    },
  });
  assert.equal(executeResponse.statusCode, 200, executeResponse.body);
  const startedRun = executeResponse.json().data;
  assert.match(startedRun.runId, /^mini_app_run_[a-z0-9]{13}$/);
  assert.equal(startedRun.appId, created.appId);
  assert.equal(startedRun.revision, 1);
  assert.equal(startedRun.frontendDigest, created.frontendDigest);
  assert.equal(startedRun.instanceDigest, created.instanceDigest);
  assert.equal(scriptRuns.length, 1);
  assert.deepEqual(scriptRuns[0]?.input, { profile: "strict" });

  let completedRun = startedRun;
  for (let attempt = 0; attempt < 100 && completedRun.status === "running"; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 10));
    const runResponse = await nodeApp.inject({
      method: "POST",
      url: `/api/node-agent/instances/${instanceId}/mini-apps/${created.appId}/bridge/sessions/bridge_web/scripts/runs/read`,
      payload: { binding: webBinding, input: { runId: startedRun.runId } },
    });
    assert.equal(runResponse.statusCode, 200, runResponse.body);
    completedRun = runResponse.json().data;
  }
  assert.equal(completedRun.status, "succeeded", JSON.stringify(completedRun));
  assert.deepEqual(completedRun.output, { ok: true });
  assert.equal(completedRun.runId, startedRun.runId);

  const updatedResponse = await invokeAgentTool("mini_app_update", {
    appId: created.appId,
    expectedRevision: 1,
    frontendPath: path.join(workspaceRoot, "frontend-v2"),
  });
  assert.equal(updatedResponse.statusCode, 200, updatedResponse.body);
  const updated = updatedResponse.json().data;
  assert.equal(updated.appId, created.appId);
  assert.equal(updated.storyId, storyId);
  assert.equal(updated.revision, 2);
  assert.notEqual(updated.frontendDigest, created.frontendDigest);
  assert.equal(updated.instanceDigest, created.instanceDigest);
  await waitForPublishedEvent(published, created.appId, "updated");

  const staleHtml = await nodeApp.inject({
    method: "GET",
    url: `/api/node-agent/instances/${instanceId}/mini-apps/${created.appId}/frontend/files/index.html?revision=1&digest=${encodeURIComponent(created.frontendDigest)}`,
  });
  assert.equal(staleHtml.statusCode, 409, staleHtml.body);
  assert.equal(staleHtml.json().error.code, "MINI_APP_REVISION_CONFLICT");
  assert.equal(staleHtml.json().error.details.currentRevision, 2);

  const v2Html = await nodeApp.inject({
    method: "GET",
    url: `/api/node-agent/instances/${instanceId}/mini-apps/${created.appId}/frontend/files/index.html?revision=2&digest=${encodeURIComponent(updated.frontendDigest)}`,
  });
  assert.equal(v2Html.statusCode, 200, v2Html.body);
  assert.match(v2Html.body, /Workspace panel v2/);

  for (const sessionId of ["bridge_web", "bridge_mobile"]) {
    const binding = sessionId === "bridge_web" ? webBinding : mobileBinding;
    const closeResponse = await nodeApp.inject({
      method: "DELETE",
      url: `/api/node-agent/instances/${instanceId}/mini-apps/${created.appId}/bridge/sessions/${sessionId}`,
      payload: { binding },
    });
    assert.equal(closeResponse.statusCode, 200, closeResponse.body);
  }
  for (const lease of [webLease, mobileLease]) {
    const releaseResponse = await nodeApp.inject({
      method: "DELETE",
      url: `/api/node-agent/instances/${instanceId}/mini-apps/${created.appId}/openings/${lease.leaseId}`,
    });
    assert.equal(releaseResponse.statusCode, 200, releaseResponse.body);
  }

  const archiveResponse = await nodeApp.inject({
    method: "POST",
    url: `/api/node-agent/instances/${instanceId}/mini-apps/${created.appId}/archive`,
  });
  assert.equal(archiveResponse.statusCode, 200, archiveResponse.body);
  assert.equal(archiveResponse.json().data.status, "archived");
  await waitForPublishedEvent(published, created.appId, "archived");

  const archivedOpen = await nodeApp.inject({
    method: "POST",
    url: `/api/node-agent/instances/${instanceId}/mini-apps/${created.appId}/openings`,
    payload: { clientRequestId: "open-archived", expectedRevision: 2, frontendDigest: updated.frontendDigest },
  });
  assert.equal(archivedOpen.statusCode, 409, archivedOpen.body);
  assert.equal(archivedOpen.json().error.code, "MINI_APP_ARCHIVED");

  const restoreResponse = await nodeApp.inject({
    method: "POST",
    url: `/api/node-agent/instances/${instanceId}/mini-apps/${created.appId}/restore`,
  });
  assert.equal(restoreResponse.statusCode, 200, restoreResponse.body);
  const restored = restoreResponse.json().data;
  assert.equal(restored.id, created.appId);
  assert.equal(restored.storyId, storyId);
  assert.equal(restored.revision, 2);
  assert.equal(restored.frontend.digest, updated.frontendDigest);
  assert.equal(restored.instance.digest, created.instanceDigest);
  assert.ok(restored.lastOpenedAt);
  await waitForPublishedEvent(published, created.appId, "restored");

  const restoredOpen = await nodeApp.inject({
    method: "POST",
    url: `/api/node-agent/instances/${instanceId}/mini-apps/${created.appId}/openings`,
    payload: { clientRequestId: "open-restored", expectedRevision: 2, frontendDigest: restored.frontend.digest },
  });
  assert.equal(restoredOpen.statusCode, 201, restoredOpen.body);
  assert.equal(restoredOpen.json().data.revision, 2);
  assert.equal(restoredOpen.json().data.frontendDigest, updated.frontendDigest);
  const restoredLease = restoredOpen.json().data;
  await nodeApp.inject({
    method: "DELETE",
    url: `/api/node-agent/instances/${instanceId}/mini-apps/${created.appId}/openings/${restoredLease.leaseId}`,
  });

  const eventsResponse = await nodeApp.inject({
    method: "GET",
    url: `/api/node-agent/instances/${instanceId}/mini-apps/events?after=0`,
  });
  assert.equal(eventsResponse.statusCode, 200, eventsResponse.body);
  const appEvents = eventsResponse.json().data.events.filter((event: { appId: string }) => event.appId === created.appId);
  assert.ok(appEvents.some((event: { type: string }) => event.type === "created"));
  assert.ok(appEvents.some((event: { type: string }) => event.type === "updated" && event.app?.revision === 2));
  assert.ok(appEvents.some((event: { type: string }) => event.type === "archived"));
  assert.ok(appEvents.some((event: { type: string }) => event.type === "restored" && event.app?.revision === 2));
  assert.ok(appEvents.every((event: { appId: string }) => event.appId === created.appId));

  const finalSnapshotResponse = await nodeApp.inject({ method: "GET", url: `/api/node-agent/instances/${instanceId}/mini-apps` });
  const finalSnapshot = finalSnapshotResponse.json().data;
  const finalApp = finalSnapshot.apps.find((app: { id: string }) => app.id === created.appId);
  assert.equal(finalApp.status, "active");
  assert.equal(finalApp.revision, 2);
  assert.equal(finalApp.frontend.digest, updated.frontendDigest);
  assert.equal(finalApp.instance.digest, created.instanceDigest);

  t.diagnostic(`mini-app-e2e ${JSON.stringify({
    instanceId,
    appId: created.appId,
    storyId,
    appRevision: finalApp.revision,
    frontendDigest: finalApp.frontend.digest,
    instanceDigest: finalApp.instance.digest,
    runId: completedRun.runId,
    snapshotRevision: finalSnapshot.revision,
    webBridgeSessionId: webBinding.sessionId,
    mobileBridgeSessionId: mobileBinding.sessionId,
  })}`);
});

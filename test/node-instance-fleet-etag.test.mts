import assert from "node:assert/strict";
import test from "node:test";
import Fastify from "fastify";
import { CONTROL_PLANE_PROTOCOL_VERSION, ControlledInstanceSchema, type ControlledInstance, type Node } from "../packages/protocol/src/control-plane.ts";
import { ControlPlaneService } from "../packages/control-plane/src/control-plane/application/service.ts";
import { ControlPlaneNodeAgentClient } from "../packages/control-plane/src/control-plane/nodes/client.ts";
import { ControlPlaneNodeAgentGateway } from "../packages/control-plane/src/control-plane/nodes/gateway.ts";
import { registerInstanceManagementRoutes } from "../packages/node-agent/src/instances/routes.ts";
import {
  INSTANCE_BUILTIN_PROVIDERS_ALL,
  INSTANCE_BUILTIN_PROVIDERS_HEADER,
  INSTANCE_DIRECTORY_PROJECTION,
  INSTANCE_PROJECTION_HEADER,
} from "../packages/runtime-shared/src/instances/fleet-projection.ts";

const shellCapability = {
  protocolVersion: "2026-10-31",
  interactive: true,
  exec: true,
  execTty: false,
};

function instance(overrides: Record<string, unknown> = {}): ControlledInstance {
  return ControlledInstanceSchema.parse({
    id: "inst_fleet_etag",
    name: "Fleet ETag instance",
    source: { type: "local-folder", path: "/workspace" },
    sourceSnapshot: {},
    modelSelection: {},
    nodeId: "node_fleet_etag",
    runtimeId: "runtime_fleet_etag",
    protocolVersion: CONTROL_PLANE_PROTOCOL_VERSION,
    runtime: { labels: {} },
    createdAt: "2026-10-24T00:00:00.000Z",
    updatedAt: "2026-10-24T00:00:00.000Z",
    lastHeartbeatAt: "2026-10-24T00:00:00.000Z",
    ...overrides,
  });
}

test("local config sync rejects stale project selections and binds v0.0.84 requests before forwarding", async () => {
  const project = { localFolderId: "folder_new", path: "/new" };
  const current = instance({ runtime: { kind: "local", labels: {} }, source: { type: "local-folder", ...project }, workspace: { mode: "persistent-volume", path: "/private", status: "ready" } });
  const forwarded: unknown[] = [];
  const service = Object.assign(Object.create(ControlPlaneService.prototype), {
    requireControlledInstance: async () => current,
    instanceRequest: async (_instance: unknown, _route: string, init: { body: string }) => {
      forwarded.push(JSON.parse(init.body));
      throw new Error("forwarded");
    },
  });
  const request = { direction: "export", workspaceFolder: ".", programIds: ["codex"] };
  await assert.rejects(service.syncInstanceConfigs(current.id, { ...request, expectedPrimaryFolder: { localFolderId: "folder_old", path: "/old" } }),
    { statusCode: 409, code: "CONFIG_SYNC_PRIMARY_FOLDER_CHANGED" });
  assert.deepEqual(forwarded, []);
  await assert.rejects(service.syncInstanceConfigs(current.id, request), /forwarded/);
  assert.deepEqual(forwarded, [{ ...request, expectedPrimaryFolder: project }]);
});

test("local primary folder changes require a capable node and never change Docker mappings", async () => {
  const current = instance({ runtime: { kind: "local", labels: {} }, workspace: { mode: "persistent-volume", path: "/private", status: "ready" } });
  const capabilities: { localInstancePrimaryFolder?: boolean } = {};
  const patches: unknown[] = [];
  const service = Object.assign(Object.create(ControlPlaneService.prototype), {
    requireNodeInstance: async () => current,
    requireNode: () => ({ capabilities: { agent: { capabilities } } }),
    nodeAgentGateway: {
      updateInstance: async (_node: Node, id: string, input: unknown) => {
        assert.equal(id, current.id);
        patches.push(input);
        return current;
      },
    },
  });
  assert.equal((await service.requireControlledInstance(current.id)).workspace.mode, "persistent-volume");
  await assert.rejects(service.updateControlledInstance(current.id, { primaryFolderId: "folder_1" }), { code: "INSTANCE_PRIMARY_FOLDER_UNSUPPORTED" });
  capabilities.localInstancePrimaryFolder = true;
  assert.equal((await service.requireControlledInstance(current.id)).workspace.mode, undefined);
  await service.updateControlledInstance(current.id, { primaryFolderId: "folder_1", path: "/untrusted" });
  await service.updateControlledInstance(current.id, { primaryFolderId: null });
  await service.updateControlledInstance(current.id, { name: "renamed" });
  current.runtime.kind = "docker";
  await assert.rejects(service.updateControlledInstance(current.id, { primaryFolderId: null }), { code: "INSTANCE_PRIMARY_FOLDER_UNSUPPORTED" });
  assert.deepEqual(patches, [{ primaryFolderId: "folder_1" }, { primaryFolderId: null }, { name: "renamed" }]);
});

test("node instance fleet responses expose a heartbeat-insensitive ETag without hiding Session changes", async (t) => {
  const app = Fastify();
  t.after(() => app.close());
  let instances = [instance({ capabilities: { features: { instanceShell: shellCapability } } })];
  const unused = () => { throw new Error("not used"); };
  const operations = {
    list: () => instances,
    create: unused,
    retryImageProvisioning: unused,
    retryGitProvisioning: unused,
    update: unused,
    register: unused,
    heartbeat: unused,
    sanitizeReport: (_id: string, _report: string, input: unknown) => input,
    afterCreate: () => undefined,
    afterImageRetry: () => undefined,
    afterGitRetry: () => undefined,
    afterUpdate: () => undefined,
    afterReport: () => undefined,
  } as Parameters<typeof registerInstanceManagementRoutes>[1];
  registerInstanceManagementRoutes(app, operations);

  const first = await app.inject({ method: "GET", url: "/api/node-agent/instances" });
  assert.equal(first.statusCode, 200);
  const etag = first.headers.etag;
  assert.equal(typeof etag, "string");
  assert.ok(etag);
  assert.deepEqual(first.json().data[0].capabilities.features.instanceShell, shellCapability);

  const unchanged = await app.inject({ method: "GET", url: "/api/node-agent/instances", headers: { "if-none-match": etag } });
  assert.equal(unchanged.statusCode, 304);
  assert.equal(unchanged.body, "");

  instances = [instance({
    capabilities: { features: { instanceShell: shellCapability } },
    stateRevision: 2,
    updatedAt: "2026-10-24T00:00:10.000Z",
    lastHeartbeatAt: "2026-10-24T00:00:10.000Z",
    aiSessions: {
      runningCount: 0,
      waitingCount: 0,
      staleCount: 0,
      sessions: [],
      updatedAt: "2026-10-24T00:00:10.000Z",
    },
  })];
  const heartbeatOnly = await app.inject({ method: "GET", url: "/api/node-agent/instances", headers: { "if-none-match": etag } });
  assert.equal(heartbeatOnly.statusCode, 304);

  instances = [instance({
    stateRevision: 3,
    updatedAt: "2026-10-24T00:00:20.000Z",
    lastHeartbeatAt: "2026-10-24T00:00:20.000Z",
    aiSessions: {
      runningCount: 1,
      waitingCount: 0,
      staleCount: 0,
      sessions: [{
        id: "session_fleet_etag",
        agent: "codex",
        status: "running",
        startedAt: "2026-10-24T00:00:20.000Z",
        updatedAt: "2026-10-24T00:00:20.000Z",
      }],
      updatedAt: "2026-10-24T00:00:20.000Z",
    },
  })];
  const sessionChanged = await app.inject({ method: "GET", url: "/api/node-agent/instances", headers: { "if-none-match": etag } });
  assert.equal(sessionChanged.statusCode, 200);
  assert.notEqual(sessionChanged.headers.etag, etag);

  instances = [instance({ name: "Renamed Fleet ETag instance" })];
  const changed = await app.inject({ method: "GET", url: "/api/node-agent/instances", headers: { "if-none-match": etag } });
  assert.equal(changed.statusCode, 200);
  assert.notEqual(changed.headers.etag, etag);
});

test("directory projections omit Session detail and ignore Session-only ETag changes", async (t) => {
  const app = Fastify();
  t.after(() => app.close());
  const session = (overrides: Record<string, unknown> = {}) => ({
    id: "session_directory",
    agent: "codex",
    creationSource: "app-session",
    lineage: { parentSessionId: undefined },
    status: "running",
    phase: "thinking",
    startedAt: "2026-10-24T00:00:00.000Z",
    updatedAt: "2026-10-24T00:00:00.000Z",
    userPrompt: "private prompt",
    ...overrides,
  });
  let instances = [instance({
    capabilities: { features: { instanceShell: shellCapability } },
    aiSessions: {
      runningCount: 1,
      waitingCount: 0,
      staleCount: 0,
      sessions: [session()],
      updatedAt: "2026-10-24T00:00:00.000Z",
    },
  })];
  const unused = () => { throw new Error("not used"); };
  registerInstanceManagementRoutes(app, {
    list: () => instances,
    create: unused,
    retryImageProvisioning: unused,
    retryGitProvisioning: unused,
    update: unused,
    register: unused,
    heartbeat: unused,
    sanitizeReport: (_id: string, _report: string, input: unknown) => input,
    afterCreate: () => undefined,
    afterImageRetry: () => undefined,
    afterGitRetry: () => undefined,
    afterUpdate: () => undefined,
    afterReport: () => undefined,
  } as Parameters<typeof registerInstanceManagementRoutes>[1]);

  const full = await app.inject({ method: "GET", url: "/api/node-agent/instances" });
  assert.equal(full.statusCode, 200);
  assert.equal(full.json().data[0].aiSessions.sessions.length, 1);

  const compactHeaders = { [INSTANCE_PROJECTION_HEADER]: INSTANCE_DIRECTORY_PROJECTION };
  const compact = await app.inject({ method: "GET", url: "/api/node-agent/instances", headers: compactHeaders });
  assert.equal(compact.statusCode, 200);
  const compactInstance = compact.json().data[0];
  assert.equal(compactInstance.aiSessions.runningCount, 1);
  assert.deepEqual(compactInstance.aiSessions.sessions, []);
  assert.deepEqual(compactInstance.capabilities.features.instanceShell, shellCapability);
  const etag = compact.headers.etag;
  assert.equal(typeof etag, "string");

  instances = [instance({
    capabilities: { features: { instanceShell: shellCapability } },
    aiSessions: {
      runningCount: 1,
      waitingCount: 0,
      staleCount: 0,
      sessions: [session({ title: "Renamed session", updatedAt: "2026-10-24T00:00:05.000Z" })],
      updatedAt: "2026-10-24T00:00:05.000Z",
    },
  })];
  const sessionOnlyChange = await app.inject({
    method: "GET",
    url: "/api/node-agent/instances",
    headers: { ...compactHeaders, "if-none-match": etag },
  });
  assert.equal(sessionOnlyChange.statusCode, 304);

  instances = [instance({
    capabilities: { features: { instanceShell: shellCapability } },
    aiSessions: {
      runningCount: 2,
      waitingCount: 0,
      staleCount: 0,
      sessions: [session({ id: "session_directory_2" })],
      updatedAt: "2026-10-24T00:00:10.000Z",
    },
  })];
  const countChange = await app.inject({
    method: "GET",
    url: "/api/node-agent/instances",
    headers: { ...compactHeaders, "if-none-match": etag },
  });
  assert.equal(countChange.statusCode, 200);
  assert.equal(countChange.json().data[0].aiSessions.runningCount, 2);
  assert.deepEqual(countChange.json().data[0].aiSessions.sessions, []);
});

test("built-in provider negotiation projects instance selections and separates ETags", async (t) => {
  const app = Fastify();
  t.after(() => app.close());
  const builtinSelection = {
    builtinProvider: "openai",
    modelName: "gpt-5",
    modelUpstreamName: "gpt-5",
  };
  const entitySelection = {
    modelEntityId: "mdl_entity",
    modelName: "custom-model",
    modelUpstreamName: "custom-upstream",
  };
  const session = (id: string, modelSelection: Record<string, unknown>) => ({
    id,
    agent: "codex",
    creationSource: "app-session",
    providerSessionId: `thread-${id}`,
    status: "running",
    phase: "thinking",
    startedAt: "2026-10-24T00:00:00.000Z",
    updatedAt: "2026-10-24T00:00:00.000Z",
    modelSelection,
  });
  let instances = [instance({
    aiSessions: {
      runningCount: 1,
      waitingCount: 0,
      staleCount: 0,
      sessions: [
        session("session_builtin", builtinSelection),
        session("session_entity", entitySelection),
      ],
      updatedAt: "2026-10-24T00:00:00.000Z",
    },
  })];
  const unused = () => { throw new Error("not used"); };
  registerInstanceManagementRoutes(app, {
    list: () => instances,
    create: unused,
    retryImageProvisioning: unused,
    retryGitProvisioning: unused,
    update: unused,
    register: unused,
    heartbeat: unused,
    sanitizeReport: (_id: string, _report: string, input: unknown) => input,
    afterCreate: () => undefined,
    afterImageRetry: () => undefined,
    afterGitRetry: () => undefined,
    afterUpdate: () => undefined,
    afterReport: () => undefined,
  } as Parameters<typeof registerInstanceManagementRoutes>[1]);

  const legacy = await app.inject({ method: "GET", url: "/api/node-agent/instances" });
  assert.equal(legacy.statusCode, 200);
  assert.equal(legacy.json().data[0].aiSessions.sessions[0].modelSelection, undefined);
  assert.deepEqual(legacy.json().data[0].aiSessions.sessions[1].modelSelection, entitySelection);
  const vary = String(legacy.headers.vary).split(",").map((value) => value.trim().toLowerCase());
  assert.ok(vary.includes(INSTANCE_PROJECTION_HEADER));
  assert.ok(vary.includes(INSTANCE_BUILTIN_PROVIDERS_HEADER));

  const optedHeaders = { [INSTANCE_BUILTIN_PROVIDERS_HEADER]: "openai" };
  const optedIn = await app.inject({
    method: "GET",
    url: "/api/node-agent/instances",
    headers: optedHeaders,
  });
  assert.equal(optedIn.statusCode, 200);
  assert.deepEqual(optedIn.json().data[0].aiSessions.sessions[0].modelSelection, builtinSelection);
  assert.notEqual(optedIn.headers.etag, legacy.headers.etag);

  const legacyUnchanged = await app.inject({
    method: "GET",
    url: "/api/node-agent/instances",
    headers: { "if-none-match": legacy.headers.etag },
  });
  assert.equal(legacyUnchanged.statusCode, 304);
  const crossProtocolValidator = await app.inject({
    method: "GET",
    url: "/api/node-agent/instances",
    headers: { ...optedHeaders, "if-none-match": legacy.headers.etag },
  });
  assert.equal(crossProtocolValidator.statusCode, 200);

  instances = [instance({
    aiSessions: {
      runningCount: 1,
      waitingCount: 0,
      staleCount: 0,
      sessions: [
        session("session_builtin", { ...builtinSelection, modelName: "gpt-5.1" }),
        session("session_entity", entitySelection),
      ],
      updatedAt: "2026-10-24T00:00:05.000Z",
    },
  })];
  const legacyStillUnchanged = await app.inject({
    method: "GET",
    url: "/api/node-agent/instances",
    headers: { "if-none-match": legacy.headers.etag },
  });
  assert.equal(legacyStillUnchanged.statusCode, 304);
  const optedChanged = await app.inject({
    method: "GET",
    url: "/api/node-agent/instances",
    headers: { ...optedHeaders, "if-none-match": optedIn.headers.etag },
  });
  assert.equal(optedChanged.statusCode, 200);
  assert.notEqual(optedChanged.headers.etag, optedIn.headers.etag);
  assert.equal(
    optedChanged.json().data[0].aiSessions.sessions[0].modelSelection.modelName,
    "gpt-5.1",
  );

  const unsupported = await app.inject({
    method: "GET",
    url: "/api/node-agent/instances",
    headers: { [INSTANCE_BUILTIN_PROVIDERS_HEADER]: "future-provider" },
  });
  assert.equal(unsupported.statusCode, 200);
  assert.equal(unsupported.json().data[0].aiSessions.sessions[0].modelSelection, undefined);
  assert.equal(unsupported.headers.etag, legacy.headers.etag);
});

test("Session bootstrap requests full summaries while the instance directory stays compact", async () => {
  const requests: Array<{ projection: string | null; builtinProviders: string | null }> = [];
  const session = {
    id: "session_bootstrap",
    agent: "codex",
    creationSource: "app-session",
    status: "running",
    phase: "thinking",
    startedAt: "2026-10-24T00:00:00.000Z",
    updatedAt: "2026-10-24T00:00:00.000Z",
  };
  const directoryInstance = instance({
    aiSessions: { runningCount: 1, waitingCount: 0, staleCount: 0, sessions: [], updatedAt: "2026-10-24T00:00:00.000Z" },
  });
  const fullInstance = instance({
    aiSessions: {
      runningCount: 1,
      waitingCount: 0,
      staleCount: 0,
      sessions: [{ ...session, title: "Full Session title" }],
      updatedAt: "2026-10-24T00:00:00.000Z",
    },
  });
  const client = new ControlPlaneNodeAgentClient({
    request: async (_node, route, init) => {
      assert.equal(route, "/instances");
      const headers = new Headers(init.headers);
      const projection = headers.get(INSTANCE_PROJECTION_HEADER);
      requests.push({
        projection,
        builtinProviders: headers.get(INSTANCE_BUILTIN_PROVIDERS_HEADER),
      });
      return new Response(JSON.stringify({ data: [projection === INSTANCE_DIRECTORY_PROJECTION ? directoryInstance : fullInstance] }), {
        status: 200,
        headers: { "content-type": "application/json", etag: `"${projection || "full"}"` },
      });
    },
  });
  const gateway = new ControlPlaneNodeAgentGateway(client, { fleetSnapshotFreshMs: 0 });
  const node = {
    id: "node_bootstrap",
    connectionMode: "direct-http",
    endpoint: "http://node-bootstrap.test",
    status: "online",
    auth: { mode: "paired-hmac", keyId: "key_bootstrap" },
    connectionPhase: "healthy",
  } as Node;
  const service = Object.assign(Object.create(ControlPlaneService.prototype), {
    nodes: { list: () => [node] },
    nodeAgentGateway: gateway,
    logWarn: () => undefined,
    instanceRequest: async () => { throw new Error("offline bootstrap must not request the instance"); },
  });

  const directory = await service.listControlledInstances();
  const bootstrap = await service.bootstrapAiSessionsFromInstances();

  assert.deepEqual(requests, [
    { projection: INSTANCE_DIRECTORY_PROJECTION, builtinProviders: null },
    { projection: null, builtinProviders: INSTANCE_BUILTIN_PROVIDERS_ALL },
  ]);
  assert.deepEqual(directory[0].aiSessions.sessions, []);
  assert.equal(bootstrap.instances[0].aiSessions.sessions[0].title, "Full Session title");
});

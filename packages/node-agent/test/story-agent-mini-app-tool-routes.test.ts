import assert from "node:assert/strict";
import test from "node:test";
import Fastify from "fastify";
import { supportedMiniAppCapabilities } from "@task-handoff/protocol/mini-apps";
import { registerNodeStoryRoutes } from "../src/stories/routes.ts";

const timestamp = "2026-11-26T00:00:00.000Z";
const digest = (value: string) => `sha256:${value.repeat(64).slice(0, 64)}`;

type FakeApp = {
  id: string;
  instanceId: string;
  storyId?: string;
  name: string;
  revision: number;
  stateRevision: number;
  status: "active" | "archived";
  frontend: { kind: "frontend"; digest: string; sizeBytes: number; fileCount: number };
  backend?: { kind: "backend"; digest: string; sizeBytes: number; fileCount: number };
  idleSinceAt: string;
  createdAt: string;
  updatedAt: string;
};

function createApp(id: string, storyId?: string): FakeApp {
  return {
    id,
    instanceId: "instance_1",
    ...(storyId ? { storyId } : {}),
    name: id,
    revision: 1,
    stateRevision: 1,
    status: "active",
    frontend: { kind: "frontend", digest: digest("a"), sizeBytes: 10, fileCount: 1 },
    backend: { kind: "backend", digest: digest("c"), sizeBytes: 10, fileCount: 1 },
    idleSinceAt: timestamp,
    createdAt: timestamp,
    updatedAt: timestamp,
  };
}

async function fixture(options: { capability?: boolean; enabledTools?: string[]; archived?: boolean } = {}) {
  const calls: Array<Record<string, unknown>> = [];
  const records = [createApp("mini_app_story", "story_1"), createApp("mini_app_unassigned")];
  const sessions = [
    { id: "story_session", agent: "codex", storyId: "story_1", status: "idle", startedAt: timestamp, updatedAt: timestamp },
    { id: "unassigned_session", agent: "codex", status: "idle", startedAt: timestamp, updatedAt: timestamp },
  ];
  const instance = {
    id: "instance_1",
    nodeId: "node_1",
    registrationToken: "instance_token",
    capabilities: options.capability === false ? { features: {} } : { features: { miniApps: supportedMiniAppCapabilities() } },
    aiSessions: { sessions },
  };
  const story = {
    id: "story_1",
    archivedAt: options.archived ? "2026-11-26T01:00:00.000Z" : undefined,
    actions: [],
  };
  const enabledTools = options.enabledTools ?? ["mini_app_list", "mini_app_create", "mini_app_update"];
  const miniApps = {
    async listAgentApps(instanceId: string, storyId?: string) {
      calls.push({ operation: "list", instanceId, storyId });
      return records.filter((record) => storyId ? record.storyId === storyId : record.storyId === undefined);
    },
    async get(instanceId: string, appId: string) {
      calls.push({ operation: "get", instanceId, appId });
      return records.find((record) => record.id === appId);
    },
    async create(instanceId: string, input: Record<string, unknown>) {
      calls.push({ operation: "create", instanceId, input });
      const record = {
        ...createApp(`mini_app_${records.length + 1}`, input.storyId as string | undefined),
        name: "Story panel",
        ...(input.projectPath
          ? { backend: { kind: "backend" as const, digest: digest("d"), sizeBytes: 10, fileCount: 1 } }
          : {}),
      };
      records.push(record);
      return record;
    },
    async update(instanceId: string, appId: string, input: Record<string, unknown>) {
      calls.push({ operation: "update", instanceId, appId, input });
      const index = records.findIndex((record) => record.id === appId);
      assert.notEqual(index, -1);
      const current = records[index]!;
      if (current.revision !== input.expectedRevision) {
        throw Object.assign(new Error("Mini app changed since the expected revision."), { code: "MINI_APP_REVISION_CONFLICT", statusCode: 409 });
      }
      const updated = {
        ...current,
        revision: current.revision + 1,
        updatedAt: "2026-11-26T02:00:00.000Z",
        ...(input.projectPath ? {
          frontend: { ...current.frontend, digest: digest("c") },
          backend: { kind: "backend" as const, digest: digest("e"), sizeBytes: 10, fileCount: 1 },
        } : {}),
      };
      records[index] = updated;
      return updated;
    },
  };
  const toolPolicy = {
    async resolve(storyId: string) {
      return {
        storyId,
        policy: { content: false, actions: false, automations: false, aiSessions: false, decisions: false, miniApps: true },
        revision: "f".repeat(64),
        enabledTools,
        agentInvocation: { enabledTools: [], allowedTargets: [] },
      };
    },
    async assertEnabled(_storyId: string, tool: string) {
      calls.push({ operation: "authorize", tool });
      if (!enabledTools.includes(tool)) {
        throw Object.assign(new Error("The Story Agent tool is disabled."), { code: "STORY_AGENT_TOOL_DISABLED", statusCode: 403 });
      }
    },
  };
  const state = {
    node: { id: "node_1" },
    authenticateInstance(id: string, token?: string) {
      if (id !== instance.id || token !== instance.registrationToken) {
        throw Object.assign(new Error("Invalid registration credential."), { code: "INSTANCE_REGISTRATION_TOKEN_INVALID", statusCode: 403 });
      }
      return instance;
    },
    requireInstance(id: string) {
      if (id !== instance.id) throw Object.assign(new Error("Instance not found."), { code: "NODE_INSTANCE_NOT_FOUND", statusCode: 404 });
      return instance;
    },
    listInstances: () => [instance],
  };
  const store = { async get(id: string) { return id === story.id ? story : undefined; } };
  const app = Fastify({ logger: false });
  app.setErrorHandler((error: any, _request, reply) => reply.code(error.statusCode || (error?.name === "ZodError" ? 400 : 500)).send({
    error: { code: error.code || (error?.name === "ZodError" ? "VALIDATION_ERROR" : "TEST_ERROR"), message: error.message },
  }));
  registerNodeStoryRoutes(app, state as never, store as never, {
    toolPolicy: toolPolicy as never,
    miniApps: miniApps as never,
  });
  return { app, calls, records, close: () => app.close() };
}

function invoke(app: ReturnType<typeof Fastify>, sessionId: string, tool: string, input: Record<string, unknown>) {
  return app.inject({
    method: "POST",
    url: `/api/node-agent/instances/instance_1/ai-sessions/${sessionId}/story-agent-tools/${tool}`,
    headers: { authorization: "Bearer instance_token" },
    payload: { input },
  });
}

test("Story sessions bind created Apps to the current Story", async () => {
  const context = await fixture();
  try {
    const resolution = await context.app.inject({
      method: "GET",
      url: "/api/node-agent/instances/instance_1/ai-sessions/story_session/story-agent-tools",
      headers: { authorization: "Bearer instance_token" },
    });
    assert.equal(resolution.statusCode, 200, resolution.body);
    assert.deepEqual(resolution.json().data.enabledTools, ["mini_app_list", "mini_app_create", "mini_app_update"]);

    const created = await invoke(context.app, "story_session", "mini_app_create", {
      projectPath: "/workspace/app",
    });
    assert.equal(created.statusCode, 200, created.body);
    assert.equal(created.json().data.storyId, "story_1");
    const call = context.calls.find((entry) => entry.operation === "create");
    assert.equal((call?.input as Record<string, unknown>).storyId, "story_1");
    assert.equal((call?.input as Record<string, unknown>).projectPath, "/workspace/app");
    assert.equal(created.json().data.backendDigest, digest("d"));
  } finally {
    await context.close();
  }
});

test("sessions without a Story resolve only instance-scope App tools and never bind a Story", async () => {
  const context = await fixture();
  try {
    const resolution = await context.app.inject({
      method: "GET",
      url: "/api/node-agent/instances/instance_1/mini-app-agent-tools",
      headers: { authorization: "Bearer instance_token" },
    });
    assert.equal(resolution.statusCode, 200, resolution.body);
    assert.deepEqual(resolution.json().data.enabledTools, ["mini_app_list", "mini_app_create", "mini_app_update"]);

    const listed = await invoke(context.app, "unassigned_session", "mini_app_list", {});
    assert.equal(listed.statusCode, 200, listed.body);
    assert.deepEqual(listed.json().data.apps.map((app: { appId: string }) => app.appId), ["mini_app_unassigned"]);
    assert.equal(context.calls.find((entry) => entry.operation === "list")?.storyId, undefined);

    const created = await invoke(context.app, "unassigned_session", "mini_app_create", {
      projectPath: "/workspace/app",
    });
    assert.equal(created.statusCode, 200, created.body);
    assert.equal("storyId" in created.json().data, false);
    const call = [...context.calls].reverse().find((entry) => entry.operation === "create");
    assert.equal("storyId" in (call?.input as Record<string, unknown>), false);
    assert.equal(created.json().data.backendDigest, digest("d"));
  } finally {
    await context.close();
  }
});

test("App updates stay inside the invoking Story scope and reject empty or stale writes", async () => {
  const context = await fixture();
  try {
    const crossStory = await invoke(context.app, "story_session", "mini_app_update", {
      appId: "mini_app_unassigned",
      expectedRevision: 1,
      projectPath: "/workspace/app",
    });
    assert.equal(crossStory.statusCode, 403, crossStory.body);
    assert.equal(crossStory.json().error.code, "MINI_APP_AGENT_SCOPE_FORBIDDEN");

    const crossInstanceScope = await invoke(context.app, "unassigned_session", "mini_app_update", {
      appId: "mini_app_story",
      expectedRevision: 1,
      projectPath: "/workspace/app",
    });
    assert.equal(crossInstanceScope.statusCode, 403, crossInstanceScope.body);

    const missingProject = await invoke(context.app, "story_session", "mini_app_update", {
      appId: "mini_app_story",
      expectedRevision: 1,
    });
    assert.equal(missingProject.statusCode, 400, missingProject.body);

    const stale = await invoke(context.app, "story_session", "mini_app_update", {
      appId: "mini_app_story",
      expectedRevision: 2,
      projectPath: "/workspace/app",
    });
    assert.equal(stale.statusCode, 409, stale.body);
    assert.equal(stale.json().error.code, "MINI_APP_REVISION_CONFLICT");
  } finally {
    await context.close();
  }
});

test("archived Stories can list Apps but cannot create or update them", async () => {
  const context = await fixture({ archived: true, enabledTools: ["mini_app_list"] });
  try {
    const listed = await invoke(context.app, "story_session", "mini_app_list", {});
    assert.equal(listed.statusCode, 200, listed.body);
    const created = await invoke(context.app, "story_session", "mini_app_create", {
      projectPath: "/workspace/app",
    });
    assert.equal(created.statusCode, 403, created.body);
    assert.equal(created.json().error.code, "STORY_AGENT_TOOL_DISABLED");
  } finally {
    await context.close();
  }
});

test("instances without the mini-app capability expose no tools and reject direct calls", async () => {
  const context = await fixture({ capability: false });
  try {
    const resolution = await context.app.inject({
      method: "GET",
      url: "/api/node-agent/instances/instance_1/mini-app-agent-tools",
      headers: { authorization: "Bearer instance_token" },
    });
    assert.equal(resolution.statusCode, 200, resolution.body);
    assert.deepEqual(resolution.json().data.enabledTools, []);

    const listed = await invoke(context.app, "unassigned_session", "mini_app_list", {});
    assert.equal(listed.statusCode, 503, listed.body);
    assert.equal(listed.json().error.code, "MINI_APP_AGENT_TOOLS_UNAVAILABLE");
  } finally {
    await context.close();
  }
});

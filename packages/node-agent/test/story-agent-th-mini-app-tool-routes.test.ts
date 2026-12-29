import assert from "node:assert/strict";
import test from "node:test";
import Fastify from "fastify";
import { supportedThMiniAppCapabilities } from "@task-handoff/protocol/th-mini-apps";
import { SESSION_TRIGGER_AGENT_TOOL_NAMES } from "@task-handoff/protocol/session-trigger-agent-tools";
import {
  TH_MINI_APP_DEBUG_MCP_TOOL,
  TH_MINI_APP_DEBUG_PROFILE,
  TH_MINI_APP_DEBUG_PROTOCOL_VERSION,
} from "@task-handoff/protocol/th-mini-app-debug";
import { registerNodeStoryRoutes } from "../src/stories/routes.ts";

const timestamp = "2026-11-26T00:00:00.000Z";
const nonMiniAppTools = [...SESSION_TRIGGER_AGENT_TOOL_NAMES, "send_notification", "thctl_instance_connection"];
const digest = (value: string) => `sha256:${value.repeat(64).slice(0, 64)}`;

type FakeApp = {
  id: string;
  instanceId: string;
  storyId?: string;
  name: string;
  revision: number;
  stateRevision: number;
  retention: "temporary" | "saved";
  status: "active" | "archived";
  frontend: { kind: "frontend"; digest: string; sizeBytes: number; fileCount: number };
  backend?: { kind: "backend"; digest: string; sizeBytes: number; fileCount: number };
  idleSinceAt: string;
  createdAt: string;
  updatedAt: string;
};

type FakeSession = {
  id: string;
  agent: string;
  storyId?: string;
  status: string;
  startedAt: string;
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
    retention: "temporary",
    status: "active",
    frontend: { kind: "frontend", digest: digest("a"), sizeBytes: 10, fileCount: 1 },
    backend: { kind: "backend", digest: digest("c"), sizeBytes: 10, fileCount: 1 },
    idleSinceAt: timestamp,
    createdAt: timestamp,
    updatedAt: timestamp,
  };
}

async function fixture(options: {
  capability?: boolean;
  storyEnabledTools?: string[];
  archived?: boolean;
  debug?: boolean;
  debugCapability?: boolean;
  instanceSessions?: FakeSession[];
  projectionSessions?: FakeSession[];
} = {}) {
  const calls: Array<Record<string, unknown>> = [];
  const records = [createApp("th_mini_app_story", "story_1"), createApp("th_mini_app_unassigned")];
  const sessions: FakeSession[] = [
    { id: "story_session", agent: "codex", storyId: "story_1", status: "idle", startedAt: timestamp, updatedAt: timestamp },
    { id: "unassigned_session", agent: "codex", status: "idle", startedAt: timestamp, updatedAt: timestamp },
  ];
  const instanceSessions = options.instanceSessions ?? sessions;
  const instance = {
    id: "instance_1",
    nodeId: "node_1",
    registrationToken: "instance_token",
    config: { thMiniAppToolsEnabled: true, sessionTriggerToolsEnabled: true, notificationToolsEnabled: true, thctlConnectionToolsEnabled: true },
    capabilities: options.capability === false ? { features: {} } : {
      features: {
        thMiniApps: supportedThMiniAppCapabilities(),
        ...((options.debugCapability ?? options.debug) ? {
          thMiniAppDebug: {
            protocolVersion: TH_MINI_APP_DEBUG_PROTOCOL_VERSION,
            supported: true,
            transports: ["cdp-websocket", "mcp"],
            profiles: [TH_MINI_APP_DEBUG_PROFILE],
            mcpTool: TH_MINI_APP_DEBUG_MCP_TOOL,
          },
        } : {}),
      },
    },
    aiSessions: { sessions: instanceSessions },
  };
  const story = {
    id: "story_1",
    archivedAt: options.archived ? "2026-11-26T01:00:00.000Z" : undefined,
    actions: [],
  };
  const storyEnabledTools = options.storyEnabledTools ?? ["story_list_content"];
  const thMiniApps = {
    async listAgentApps(instanceId: string) {
      calls.push({ operation: "list", instanceId });
      return records.map((record) => ({
        record,
        metadata: {
          surfaces: record.backend ? ["tab", "widget"] : ["tab"],
          ...(record.backend ? { widget: { defaultHeight: 360, minHeight: 200, maxHeight: 720 } } : {}),
          agentTools: [],
        },
      }));
    },
    async get(instanceId: string, appId: string) {
      calls.push({ operation: "get", instanceId, appId });
      return records.find((record) => record.id === appId);
    },
    async create(instanceId: string, input: Record<string, unknown>) {
      calls.push({ operation: "create", instanceId, input });
      const record = {
        ...createApp(`th_mini_app_${records.length + 1}`, input.storyId as string | undefined),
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
        throw Object.assign(new Error("TH App changed since the expected revision."), { code: "TH_MINI_APP_REVISION_CONFLICT", statusCode: 409 });
      }
      const updated = {
        ...current,
        revision: current.revision + 1,
        stateRevision: current.stateRevision + 1,
        updatedAt: "2026-11-26T02:00:00.000Z",
        ...(input.projectPath ? {
          frontend: { ...current.frontend, digest: digest("c") },
          backend: { kind: "backend" as const, digest: digest("e"), sizeBytes: 10, fileCount: 1 },
        } : {}),
      };
      records[index] = updated;
      return updated;
    },
    async setAgentStory(instanceId: string, appId: string, expectedStateRevision: number, storyId: string | null) {
      calls.push({ operation: "bindStory", instanceId, appId, expectedStateRevision, storyId });
      const index = records.findIndex((record) => record.id === appId);
      assert.notEqual(index, -1);
      const current = records[index]!;
      if (current.stateRevision !== expectedStateRevision) {
        throw Object.assign(new Error("TH App state changed since the expected revision."), { code: "TH_MINI_APP_STATE_CONFLICT", statusCode: 409 });
      }
      const { storyId: _previousStoryId, ...base } = current;
      const updated = {
        ...base,
        ...(storyId ? { storyId } : {}),
        stateRevision: current.stateRevision + 1,
        updatedAt: "2026-11-26T03:00:00.000Z",
      };
      records[index] = updated;
      return updated;
    },
  };
  const toolPolicy = {
    async resolve(storyId: string) {
      return {
        storyId,
        policy: { content: false, actions: false, automations: false, aiSessions: false, decisions: false },
        revision: "f".repeat(64),
        enabledTools: storyEnabledTools,
        agentInvocation: { enabledTools: [], allowedTargets: [] },
      };
    },
    async assertEnabled(_storyId: string, tool: string) {
      calls.push({ operation: "authorize", tool });
      if (!storyEnabledTools.includes(tool)) {
        throw Object.assign(new Error("The Story Agent tool is disabled."), { code: "STORY_AGENT_TOOL_DISABLED", statusCode: 403 });
      }
    },
  };
  const thMiniAppDebug = options.debug ? {
    async access(instanceId: string, sessionId: string, input: Record<string, unknown>) {
      calls.push({ operation: "debugAccess", instanceId, sessionId, input });
      return {
        status: "ready" as const,
        requestRef: "debug_request_one",
        debugSessionRef: "debug_session_one",
        targetRef: "debug_target_one",
        appId: "th_mini_app_story",
        revision: 1,
        cdpWebSocketUrl: "wss://control-plane.test/api/controlled-instances/instance_1/th-mini-apps/th_mini_app_story/debug/cdp/debug_target_one",
        token: "debug_token_one",
        expiresAt: "2026-11-26T00:10:00.000Z",
        protocolVersion: "2026-11-29",
        profile: "th-mini-app-cdp@1" as const,
      };
    },
  } : undefined;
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
    thMiniApps: thMiniApps as never,
    ...(options.projectionSessions ? {
      aiSessionProjection: {
        aiSessionSnapshot: () => ({
          runningCount: 0,
          waitingCount: 0,
          staleCount: 0,
          sessions: options.projectionSessions,
          updatedAt: timestamp,
        }),
        aiSessionSummary: (_instanceId: string, sessionId: string) => options.projectionSessions!.find((session) => session.id === sessionId),
      } as never,
    } : {}),
    ...(thMiniAppDebug ? { thMiniAppDebug: thMiniAppDebug as never } : {}),
  });
  return { app, calls, records, instance, close: () => app.close() };
}

function invoke(app: ReturnType<typeof Fastify>, sessionId: string, tool: string, input: Record<string, unknown>) {
  return app.inject({
    method: "POST",
    url: `/api/node-agent/instances/instance_1/ai-sessions/${sessionId}/th-mini-app-agent-tools/${tool}`,
    headers: { authorization: "Bearer instance_token" },
    payload: { input },
  });
}

function invokeStoryTool(app: ReturnType<typeof Fastify>, sessionId: string, tool: string, input: Record<string, unknown>) {
  return app.inject({
    method: "POST",
    url: `/api/node-agent/instances/instance_1/ai-sessions/${sessionId}/story-agent-tools/${tool}`,
    headers: { authorization: "Bearer instance_token" },
    payload: { input },
  });
}

test("instance tool switches are independent and block direct calls even with a valid session", async (context) => {
  const { app, instance, calls } = await fixture({ debug: true });
  context.after(() => app.close());
  const catalog = async () => (await app.inject({
    method: "GET", url: "/api/node-agent/instances/instance_1/instance-agent-tools",
    headers: { authorization: "Bearer instance_token" },
  })).json().data.enabledTools;
  instance.config.thMiniAppToolsEnabled = false;
  assert.deepEqual(await catalog(), nonMiniAppTools);
  const denied = await invoke(app, "unassigned_session", "th_mini_app_list", {});
  assert.equal(denied.statusCode, 403);
  assert.equal(denied.json().error.code, "AGENT_TOOL_DISABLED");
  assert.deepEqual(calls, []);
  instance.config.sessionTriggerToolsEnabled = false;
  assert.deepEqual(await catalog(), ["send_notification", "thctl_instance_connection"]);
  instance.config.notificationToolsEnabled = false;
  assert.deepEqual(await catalog(), ["thctl_instance_connection"]);
  instance.config.thctlConnectionToolsEnabled = false;
  assert.deepEqual(await catalog(), []);
  instance.config.notificationToolsEnabled = true;
  assert.deepEqual(await catalog(), ["send_notification"]);
  instance.config.thMiniAppToolsEnabled = true;
  assert.ok((await catalog()).includes("th_mini_app_debug_access"));
  assert.equal((await catalog()).includes("list_session_triggers"), false);
  assert.equal((await invoke(app, "unassigned_session", "th_mini_app_list", {})).statusCode, 200);
});

test("th-mini-app listing always returns the whole instance and does not depend on a Story", async () => {
  const context = await fixture();
  try {
    const resolution = await context.app.inject({
      method: "GET",
      url: "/api/node-agent/instances/instance_1/instance-agent-tools",
      headers: { authorization: "Bearer instance_token" },
    });
    assert.equal(resolution.statusCode, 200, resolution.body);
    assert.deepEqual(resolution.json().data.enabledTools, [
      ...nonMiniAppTools,
      "th_mini_app_list",
      "th_mini_app_describe",
      "th_mini_app_present",
      "th_mini_app_call",
      "th_mini_app_close",
      "th_mini_app_create",
      "th_mini_app_update",
      "th_mini_app_save",
      "th_mini_app_checkout",
      "th_mini_app_fork",
    ]);

    for (const sessionId of ["story_session", "unassigned_session"]) {
      const listed = await invoke(context.app, sessionId, "th_mini_app_list", {});
      assert.equal(listed.statusCode, 200, listed.body);
      assert.deepEqual(listed.json().data.apps.map((app: { appId: string }) => app.appId), ["th_mini_app_story", "th_mini_app_unassigned"]);
    }

    const listCall = context.calls.find((entry) => entry.operation === "list");
    assert.deepEqual(listCall, { operation: "list", instanceId: "instance_1" });
    assert.equal(context.calls.some((entry) => entry.operation === "authorize"), false);
  } finally {
    await context.close();
  }
});

test("th_mini_app_list resolves a newly created AI Session from the event projection before heartbeat", async () => {
  const newSession: FakeSession = {
    id: "new_session_before_heartbeat",
    agent: "codex",
    status: "running",
    startedAt: "2026-11-29T07:20:15.934Z",
    updatedAt: "2026-11-29T07:20:15.934Z",
  };
  const context = await fixture({
    instanceSessions: [],
    projectionSessions: [newSession],
  });
  try {
    const listed = await invoke(context.app, newSession.id, "th_mini_app_list", {});
    assert.equal(listed.statusCode, 200, listed.body);
    assert.deepEqual(listed.json().data.apps.map((app: { appId: string }) => app.appId), ["th_mini_app_story", "th_mini_app_unassigned"]);
  } finally {
    await context.close();
  }
});

test("th-mini-app creation binds a Story only when storyId is explicitly supplied", async () => {
  const context = await fixture();
  try {
    const unassigned = await invoke(context.app, "story_session", "th_mini_app_create", {
      projectPath: "/workspace/app",
    });
    assert.equal(unassigned.statusCode, 200, unassigned.body);
    assert.equal("storyId" in unassigned.json().data, false);

    const bound = await invoke(context.app, "unassigned_session", "th_mini_app_create", {
      projectPath: "/workspace/app",
      storyId: "story_1",
    });
    assert.equal(bound.statusCode, 200, bound.body);
    assert.equal(bound.json().data.storyId, "story_1");

    const bindCall = context.calls.find((entry) => entry.operation === "create" && (entry.input as Record<string, unknown>).storyId === "story_1");
    assert.deepEqual((bindCall?.input as Record<string, unknown>), {
      projectPath: "/workspace/app",
      storyId: "story_1",
    });
    assert.equal(bound.json().data.backendDigest, digest("d"));
    assert.equal(context.calls.some((entry) => entry.operation === "authorize"), false);
  } finally {
    await context.close();
  }
});

test("th-mini-app debug access derives AI Session identity from the route and exposes one target", async () => {
  const context = await fixture({ debug: true });
  try {
    const started = await invoke(context.app, "story_session", "th_mini_app_debug_access", {
      appId: "th_mini_app_story",
      expectedRevision: 1,
    });
    assert.equal(started.statusCode, 200, started.body);
    assert.equal(started.json().data.status, "ready");
    assert.equal(started.json().data.targetRef, "debug_target_one");
    assert.deepEqual(context.calls.find((entry) => entry.operation === "debugAccess"), {
      operation: "debugAccess",
      instanceId: "instance_1",
      sessionId: "story_session",
      input: { appId: "th_mini_app_story", expectedRevision: 1 },
    });

    const continued = await invoke(context.app, "story_session", "th_mini_app_debug_access", {
      requestRef: "debug_request_one",
    });
    assert.equal(continued.statusCode, 200, continued.body);
    assert.equal(continued.json().data.requestRef, "debug_request_one");

    const forged = await invoke(context.app, "story_session", "th_mini_app_debug_access", {
      appId: "th_mini_app_story",
      expectedRevision: 1,
      instanceId: "instance_2",
    });
    assert.equal(forged.statusCode, 200, forged.body);
    assert.deepEqual(context.calls.at(-1), {
      operation: "debugAccess",
      instanceId: "instance_1",
      sessionId: "story_session",
      input: { appId: "th_mini_app_story", expectedRevision: 1 },
    });
  } finally {
    await context.close();
  }
});

test("missing debug support returns a structured unsupported result without exposing a fake target", async () => {
  const context = await fixture();
  try {
    const result = await invoke(context.app, "story_session", "th_mini_app_debug_access", {
      appId: "th_mini_app_story",
      expectedRevision: 1,
    });
    assert.equal(result.statusCode, 200, result.body);
    assert.deepEqual(result.json().data, {
      status: "unsupported",
      code: "TH_MINI_APP_DEBUG_UNSUPPORTED",
      message: "TH App debugging is unavailable for this controlled instance.",
    });
  } finally {
    await context.close();
  }
});

test("debug access stays hidden when the instance capability is unavailable", async () => {
  const context = await fixture({ debug: true, debugCapability: false });
  try {
    const resolution = await context.app.inject({
      method: "GET",
      url: "/api/node-agent/instances/instance_1/instance-agent-tools",
      headers: { authorization: "Bearer instance_token" },
    });
    assert.equal(resolution.statusCode, 200, resolution.body);
    assert.deepEqual(resolution.json().data.enabledTools, [
      ...nonMiniAppTools,
      "th_mini_app_list",
      "th_mini_app_describe",
      "th_mini_app_present",
      "th_mini_app_call",
      "th_mini_app_close",
      "th_mini_app_create",
      "th_mini_app_update",
      "th_mini_app_save",
      "th_mini_app_checkout",
      "th_mini_app_fork",
    ]);

    const result = await invoke(context.app, "story_session", "th_mini_app_debug_access", {
      appId: "th_mini_app_story",
      expectedRevision: 1,
    });
    assert.equal(result.statusCode, 200, result.body);
    assert.equal(result.json().data.status, "unsupported");
    assert.equal(context.calls.some((entry) => entry.operation === "debugAccess"), false);
  } finally {
    await context.close();
  }
});

test("th-mini-app updates preserve, bind, or detach Story ownership explicitly", async () => {
  const context = await fixture();
  try {
    const preserved = await invoke(context.app, "story_session", "th_mini_app_update", {
      appId: "th_mini_app_story",
      expectedRevision: 1,
      projectPath: "/workspace/app",
    });
    assert.equal(preserved.statusCode, 200, preserved.body);
    assert.equal(preserved.json().data.storyId, "story_1");
    assert.equal(context.calls.some((entry) => entry.operation === "bindStory"), false);

    const detached = await invoke(context.app, "story_session", "th_mini_app_update", {
      appId: "th_mini_app_story",
      expectedRevision: 2,
      projectPath: "/workspace/app",
      storyId: null,
    });
    assert.equal(detached.statusCode, 200, detached.body);
    assert.equal("storyId" in detached.json().data, false);
    assert.deepEqual(context.calls.find((entry) => entry.operation === "bindStory"), {
      operation: "bindStory",
      instanceId: "instance_1",
      appId: "th_mini_app_story",
      expectedStateRevision: 3,
      storyId: null,
    });

    const rebound = await invoke(context.app, "unassigned_session", "th_mini_app_update", {
      appId: "th_mini_app_unassigned",
      expectedRevision: 1,
      projectPath: "/workspace/app",
      storyId: "story_1",
    });
    assert.equal(rebound.statusCode, 200, rebound.body);
    assert.equal(rebound.json().data.storyId, "story_1");
    assert.equal(context.calls.filter((entry) => entry.operation === "bindStory").at(-1)?.storyId, "story_1");

    const missingProject = await invoke(context.app, "story_session", "th_mini_app_update", {
      appId: "th_mini_app_story",
      expectedRevision: 3,
    });
    assert.equal(missingProject.statusCode, 400, missingProject.body);

    const stale = await invoke(context.app, "story_session", "th_mini_app_update", {
      appId: "th_mini_app_story",
      expectedRevision: 9,
      projectPath: "/workspace/app",
    });
    assert.equal(stale.statusCode, 409, stale.body);
    assert.equal(stale.json().error.code, "TH_MINI_APP_REVISION_CONFLICT");
    assert.equal(context.calls.some((entry) => entry.operation === "authorize"), false);
  } finally {
    await context.close();
  }
});

test("th-mini-app tools are not controlled by Story policy or Story archive state", async () => {
  const context = await fixture({ storyEnabledTools: [], archived: true });
  try {
    const storyResolution = await context.app.inject({
      method: "GET",
      url: "/api/node-agent/instances/instance_1/ai-sessions/story_session/story-agent-tools",
      headers: { authorization: "Bearer instance_token" },
    });
    assert.equal(storyResolution.statusCode, 200, storyResolution.body);
    assert.deepEqual(storyResolution.json().data.enabledTools, []);

    const listed = await invoke(context.app, "story_session", "th_mini_app_list", {});
    assert.equal(listed.statusCode, 200, listed.body);

    const created = await invoke(context.app, "story_session", "th_mini_app_create", {
      projectPath: "/workspace/app",
    });
    assert.equal(created.statusCode, 200, created.body);
    assert.equal(context.calls.some((entry) => entry.operation === "authorize"), false);
  } finally {
    await context.close();
  }
});

test("the Story tool route rejects th-mini-app tool names", async () => {
  const context = await fixture();
  try {
    const rejected = await invokeStoryTool(context.app, "story_session", "th_mini_app_list", {});
    assert.equal(rejected.statusCode, 400, rejected.body);
    assert.equal(rejected.json().error.code, "VALIDATION_ERROR");
  } finally {
    await context.close();
  }
});

test("instances without the th-mini-app capability expose no tools and reject direct calls", async () => {
  const context = await fixture({ capability: false });
  try {
    const resolution = await context.app.inject({
      method: "GET",
      url: "/api/node-agent/instances/instance_1/instance-agent-tools",
      headers: { authorization: "Bearer instance_token" },
    });
    assert.equal(resolution.statusCode, 200, resolution.body);
    assert.deepEqual(resolution.json().data.enabledTools, nonMiniAppTools);

    const listed = await invoke(context.app, "unassigned_session", "th_mini_app_list", {});
    assert.equal(listed.statusCode, 503, listed.body);
    assert.equal(listed.json().error.code, "TH_MINI_APP_AGENT_TOOLS_UNAVAILABLE");
  } finally {
    await context.close();
  }
});

test("th-mini-app tool catalog hides debug access while the debug feature is disabled", async () => {
  const hidden = await fixture();
  const shown = await fixture({ debug: true });
  try {
    const hiddenResolution = await hidden.app.inject({
      method: "GET",
      url: "/api/node-agent/instances/instance_1/instance-agent-tools",
      headers: { authorization: "Bearer instance_token" },
    });
    assert.equal(hiddenResolution.statusCode, 200, hiddenResolution.body);
    assert.deepEqual(hiddenResolution.json().data.enabledTools, [
      ...nonMiniAppTools,
      "th_mini_app_list",
      "th_mini_app_describe",
      "th_mini_app_present",
      "th_mini_app_call",
      "th_mini_app_close",
      "th_mini_app_create",
      "th_mini_app_update",
      "th_mini_app_save",
      "th_mini_app_checkout",
      "th_mini_app_fork",
    ]);

    const shownResolution = await shown.app.inject({
      method: "GET",
      url: "/api/node-agent/instances/instance_1/instance-agent-tools",
      headers: { authorization: "Bearer instance_token" },
    });
    assert.equal(shownResolution.statusCode, 200, shownResolution.body);
    assert.deepEqual(shownResolution.json().data.enabledTools, [
      ...nonMiniAppTools,
      "th_mini_app_list",
      "th_mini_app_describe",
      "th_mini_app_present",
      "th_mini_app_call",
      "th_mini_app_close",
      "th_mini_app_create",
      "th_mini_app_update",
      "th_mini_app_save",
      "th_mini_app_checkout",
      "th_mini_app_fork",
      "th_mini_app_debug_access",
    ]);
  } finally {
    await hidden.close();
    await shown.close();
  }
});

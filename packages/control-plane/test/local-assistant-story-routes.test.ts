import assert from "node:assert/strict";
import test from "node:test";
import Fastify from "fastify";
import { registerStoryRoutes } from "../src/control-plane/http/story-routes.ts";
import { registerLocalAssistantStoryRoutes } from "../src/control-plane/http/local-assistant-story-routes.ts";
import { ASSISTANT_STORY_TITLE } from "@task-handoff/protocol/assistant-stories";

const timestamp = "2026-11-29T00:00:00.000Z";
const story = {
  id: "story_assistant",
  ownerNodeId: "node_local",
  title: ASSISTANT_STORY_TITLE,
  documents: [],
  actions: [],
  createdAt: timestamp,
  updatedAt: timestamp,
};
const assistant = {
  storyId: story.id,
  targetInstanceId: "instance_local",
  cwdFolderId: "folder_assistant",
  revision: 3,
  createdAt: timestamp,
  updatedAt: timestamp,
};
const snapshot = {
  protocolVersion: "2026-11-29",
  nodeId: "node_local",
  story,
  assistant,
};

function capabilities(assistantStories = true) {
  return {
    agent: {
      capabilities: {
        stories: {
          enabled: true,
          ...(assistantStories ? { assistantStories: { defaultEntry: true, workspaceUpdate: true, visibility: true } } : {}),
        },
      },
    },
  };
}

function node(id: string, options: { local?: boolean; supported?: boolean; status?: string } = {}) {
  return {
    id,
    name: id,
    connectionMode: "local-loopback",
    connectionPath: { kind: "direct" },
    connectionEnabled: true,
    status: options.status ?? "online",
    health: "ok",
    capabilities: capabilities(options.supported),
    labels: options.local ? { "task-handoff.control-plane.local": "true" } : {},
    createdAt: timestamp,
    updatedAt: timestamp,
  };
}

function fixture(options: {
  nodes?: ReturnType<typeof node>[];
  assistantResponse?: () => Response | Promise<Response>;
  storyResponse?: () => Response | Promise<Response>;
} = {}) {
  const requests: Array<{ nodeId: string; route: string; init: RequestInit }> = [];
  const nodes = options.nodes ?? [node("node_local", { local: true })];
  const service = {
    localNode: () => nodes.find((candidate) => candidate.labels["task-handoff.control-plane.local"] === "true"),
    listNodes: () => nodes,
    requireNode(nodeId: string) {
      const found = nodes.find((candidate) => candidate.id === nodeId);
      if (!found) throw Object.assign(new Error("Node not found."), { statusCode: 404, code: "NODE_NOT_FOUND" });
      return found;
    },
    diagnosticLogsEnabled: () => false,
    resolveNodeAgentTransport() {
      return {
        async request(target: { id: string }, route: string, init: RequestInit = {}) {
          requests.push({ nodeId: target.id, route, init });
          if (route.startsWith("/assistant-stories/")) {
            return options.assistantResponse?.() ?? Response.json({ data: snapshot });
          }
          return options.storyResponse?.() ?? Response.json({ data: { stories: [story] } });
        },
      };
    },
  };
  const app = Fastify();
  registerStoryRoutes(app, service as never);
  registerLocalAssistantStoryRoutes(app, service as never);
  return { app, requests, nodes, service };
}

test("local assistant projects only the local node snapshot and preserves hidden state", async () => {
  const { app, requests } = fixture();
  try {
    const response = await app.inject({ method: "GET", url: "/api/local-assistant-story" });
    assert.equal(response.statusCode, 200, response.body);
    assert.deepEqual(response.json(), { data: { status: "available", snapshot } });
    assert.deepEqual(requests.map(({ nodeId, route }) => ({ nodeId, route })), [{
      nodeId: "node_local",
      route: "/assistant-stories/default",
    }]);
  } finally {
    await app.close();
  }
});

test("local assistant never falls back to a remote node", async () => {
  const { app, requests } = fixture({
    nodes: [node("node_remote", { supported: true }), node("node_local", { local: true, supported: false })],
  });
  try {
    const response = await app.inject({ method: "GET", url: "/api/local-assistant-story" });
    assert.deepEqual(response.json(), { data: { status: "unavailable", reason: "unsupported", nodeId: "node_local" } });
    assert.deepEqual(requests, []);
  } finally {
    await app.close();
  }
});

test("local assistant reports missing, offline, and transport failure states without throwing", async () => {
  const missing = fixture({ nodes: [node("node_remote")] });
  const offline = fixture({ nodes: [node("node_local", { local: true, status: "offline" })] });
  const failed = fixture({ assistantResponse: () => new Response(JSON.stringify({ error: { code: "ASSISTANT_STORY_UNAVAILABLE" } }), { status: 503 }) });
  try {
    assert.deepEqual((await missing.app.inject({ method: "GET", url: "/api/local-assistant-story" })).json(), {
      data: { status: "unavailable", reason: "local-node-missing" },
    });
    assert.deepEqual((await offline.app.inject({ method: "GET", url: "/api/local-assistant-story" })).json(), {
      data: { status: "unavailable", reason: "local-node-offline", nodeId: "node_local" },
    });
    assert.deepEqual((await failed.app.inject({ method: "GET", url: "/api/local-assistant-story" })).json(), {
      data: { status: "unavailable", reason: "request-failed", nodeId: "node_local" },
    });
    assert.deepEqual(offline.requests, []);
  } finally {
    await Promise.all([missing.app.close(), offline.app.close(), failed.app.close()]);
  }
});

test("local assistant writes proxy revisioned inputs to the local node", async () => {
  const { app, requests } = fixture();
  try {
    const workspace = await app.inject({
      method: "PUT",
      url: "/api/local-assistant-story/workspace",
      payload: { input: { expectedRevision: 3, targetInstanceId: "instance_next", cwdFolderId: "folder_next" } },
    });
    assert.equal(workspace.statusCode, 200, workspace.body);
    const hidden = await app.inject({ method: "POST", url: "/api/local-assistant-story/hide", payload: { input: { expectedRevision: 4 } } });
    assert.equal(hidden.statusCode, 200, hidden.body);
    assert.deepEqual(requests.map(({ route, init }) => ({ route, method: init.method, body: init.body && JSON.parse(String(init.body)) })), [
      { route: "/assistant-stories/default/workspace", method: "PUT", body: { expectedRevision: 3, targetInstanceId: "instance_next", cwdFolderId: "folder_next" } },
      { route: "/assistant-stories/default/hide", method: "POST", body: { expectedRevision: 4 } },
    ]);
  } finally {
    await app.close();
  }
});

test("ordinary Story lists request assistant exclusion only for capable nodes", async () => {
  const capable = fixture({ nodes: [node("node_local", { local: true, supported: true })] });
  const legacy = fixture({ nodes: [node("node_legacy", { supported: false })] });
  try {
    await capable.app.inject({ method: "GET", url: "/api/stories" });
    await legacy.app.inject({ method: "GET", url: "/api/stories" });
    assert.deepEqual(capable.requests.map(({ route }) => route), ["/stories?excludeAssistantStories=true"]);
    assert.deepEqual(legacy.requests.map(({ route }) => route), ["/stories"]);
  } finally {
    await Promise.all([capable.app.close(), legacy.app.close()]);
  }
});

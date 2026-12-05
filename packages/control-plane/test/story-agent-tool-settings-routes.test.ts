import assert from "node:assert/strict";
import test from "node:test";
import Fastify from "fastify";
import { registerStoryRoutes } from "../src/control-plane/http/story-routes.ts";
import { AI_SESSION_SENDER_CONTROL_PLANE_HEADER } from "@task-handoff/protocol/ai-sessions";

const revision = "b".repeat(64);
const timestamp = "2026-09-19T00:00:00.000Z";

function fixture(ownerNodeId = "node_one") {
  const requests: Array<{ route: string; init: RequestInit }> = [];
  const prepared: string[] = [];
  const app = Fastify();
  const service = {
    proxyPrivateStore: { controlPlaneId: () => "cpl_test" },
    async prepareNodeAgentSenderIdentity(nodeId: string) {
      prepared.push(nodeId);
    },
    requireNode(nodeId: string) {
      return {
        id: nodeId,
        capabilities: {
          agent: { capabilities: { stories: { enabled: true, agentTools: true, agentToolCapabilities: { policy: true, decisions: true, thMiniApps: true } } } },
        },
      };
    },
    resolveNodeAgentTransport() {
      return {
        async request(_node: unknown, route: string, init: RequestInit = {}) {
          requests.push({ route, init });
          if (route === "/stories/story_one") {
            return new Response(JSON.stringify({ data: {
              id: "story_one",
              ownerNodeId,
              title: "Story",
              documents: [],
              actions: [],
              createdAt: timestamp,
              updatedAt: timestamp,
            } }), { headers: { "content-type": "application/json" } });
          }
          if (route === "/stories/story_one/actions/action_one/run") {
            return new Response(JSON.stringify({ data: {
              targetInstanceId: "instance_one",
              aiSessionId: "session_one",
            } }), { headers: { "content-type": "application/json" } });
          }
          if (route === "/stories/story_one/decisions/decision_one/decide") {
            return new Response(JSON.stringify({ data: {
              id: "decision_one",
              storyId: "story_one",
              sessionId: "session_one",
              question: "Continue?",
              options: [],
              allowFreeText: true,
              status: "decided",
              revision: 2,
              response: "Yes",
              createdAt: timestamp,
              updatedAt: timestamp,
              decidedAt: timestamp,
            } }), { headers: { "content-type": "application/json" } });
          }
          if (route === "/stories/story_one/automations/automation_one/run") {
            return new Response(JSON.stringify({ data: {
              id: "automation_run_one",
              automationId: "automation_one",
              eventType: "manual",
              status: "queued",
              scheduledFor: timestamp,
              targetInstanceId: "instance_one",
              queuedAt: timestamp,
            } }), { headers: { "content-type": "application/json" } });
          }
          return new Response(JSON.stringify({ data: {
            policy: { content: true, actions: false, automations: false, aiSessions: false, decisions: false, future: true },
            revision,
            future: "ignored",
          } }), { headers: { "content-type": "application/json" } });
        },
      };
    },
  };
  registerStoryRoutes(app, service as never);
  return { app, requests, prepared };
}

test("Control Plane verifies Story ownership and normalizes Agent Tool settings", async () => {
  const { app, requests } = fixture();
  const response = await app.inject({ method: "GET", url: "/api/stories/story_one/settings/agent-tools?nodeId=node_one" });

  assert.equal(response.statusCode, 200);
  assert.deepEqual(response.json(), { data: {
    policy: { content: true, actions: false, automations: false, aiSessions: false, decisions: false },
    revision,
  } });
  assert.deepEqual(requests.map(({ route }) => route), [
    "/stories/story_one",
    "/stories/story_one/settings/agent-tools",
  ]);
  await app.close();
});

test("Control Plane rejects mismatched Story node before forwarding settings", async () => {
  const { app, requests } = fixture("node_other");
  const response = await app.inject({ method: "GET", url: "/api/stories/story_one/settings/agent-tools?nodeId=node_one" });

  assert.equal(response.statusCode, 409);
  assert.equal(requests.length, 1);
  await app.close();
});

test("Control Plane forwards strict Agent Tool policy updates", async () => {
  const { app, requests } = fixture();
  const policy = { content: false, actions: true, automations: true, aiSessions: false, decisions: false };
  const response = await app.inject({
    method: "PUT",
    url: "/api/stories/story_one/settings/agent-tools",
    payload: { nodeId: "node_one", input: { policy } },
  });

  assert.equal(response.statusCode, 200);
  assert.equal(requests[1]?.init.method, "PUT");
  assert.deepEqual(JSON.parse(String(requests[1]?.init.body)), { policy });
  await app.close();
});

test("Control Plane normalizes v0.0.35 Agent Tool reads and strips unsupported decisions writes", async () => {
  const legacyRevision = "d".repeat(64);
  const requests: Array<{ route: string; init: RequestInit }> = [];
  const app = Fastify();
  const service = {
    requireNode(nodeId: string) {
      return {
        id: nodeId,
        capabilities: {
          agent: { capabilities: { stories: { enabled: true, agentTools: true, agentToolCapabilities: { policy: true } } } },
        },
      };
    },
    resolveNodeAgentTransport() {
      return {
        async request(_node: unknown, route: string, init: RequestInit = {}) {
          requests.push({ route, init });
          if (route === "/stories/story_one") {
            return new Response(JSON.stringify({ data: {
              id: "story_one",
              ownerNodeId: "node_one",
              title: "Story",
              documents: [],
              actions: [],
              createdAt: timestamp,
              updatedAt: timestamp,
            } }), { headers: { "content-type": "application/json" } });
          }
          // Compatibility for v0.0.35: 旧 node-agent 的策略响应只有 4 个类别字段。
          return new Response(JSON.stringify({ data: {
            policy: { content: true, actions: false, automations: false, aiSessions: false },
            revision: legacyRevision,
          } }), { headers: { "content-type": "application/json" } });
        },
      };
    },
  };
  registerStoryRoutes(app, service as never);

  const read = await app.inject({ method: "GET", url: "/api/stories/story_one/settings/agent-tools?nodeId=node_one" });
  assert.equal(read.statusCode, 200);
  assert.deepEqual(read.json().data, {
    policy: { content: true, actions: false, automations: false, aiSessions: false, decisions: false },
    revision: legacyRevision,
  });

  const write = await app.inject({
    method: "PUT",
    url: "/api/stories/story_one/settings/agent-tools",
    payload: { nodeId: "node_one", input: { policy: { content: true, actions: true, automations: false, aiSessions: false, decisions: true } } },
  });
  assert.equal(write.statusCode, 200);
  const forwarded = requests.find(({ init }) => init.method === "PUT");
  assert.deepEqual(JSON.parse(String(forwarded?.init.body)), {
    policy: { content: true, actions: true, automations: false, aiSessions: false },
  });
  assert.equal(write.json().data.policy.decisions, false);
  await app.close();
});

test("Control Plane verifies Story ownership before forwarding Action execution", async () => {
  const { app, requests, prepared } = fixture();
  const response = await app.inject({
    method: "POST",
    url: "/api/stories/story_one/actions/action_one/run",
    payload: { nodeId: "node_one", input: { clientRequestId: "request_one" } },
  });

  assert.equal(response.statusCode, 200);
  assert.deepEqual(response.json(), { data: { targetInstanceId: "instance_one", aiSessionId: "session_one" } });
  assert.deepEqual(requests.map(({ route }) => route), [
    "/stories/story_one",
    "/stories/story_one/actions/action_one/run",
  ]);
  assert.deepEqual(JSON.parse(String(requests[1]?.init.body)), { clientRequestId: "request_one" });
  assert.equal(new Headers(requests[1]?.init.headers).get(AI_SESSION_SENDER_CONTROL_PLANE_HEADER), "cpl_test");
  assert.deepEqual(prepared, ["node_one"]);
  await app.close();
});

test("Control Plane prepares sender identity before forwarding a Decision", async () => {
  const { app, requests, prepared } = fixture();
  const response = await app.inject({
    method: "POST",
    url: "/api/stories/story_one/decisions/decision_one/decide",
    payload: { nodeId: "node_one", input: { response: "Yes", expectedRevision: 1 } },
  });

  assert.equal(response.statusCode, 200);
  assert.deepEqual(prepared, ["node_one"]);
  assert.equal(new Headers(requests[1]?.init.headers).get(AI_SESSION_SENDER_CONTROL_PLANE_HEADER), "cpl_test");
  await app.close();
});

test("Control Plane prepares sender identity before forwarding a manual Automation run", async () => {
  const { app, requests, prepared } = fixture();
  const response = await app.inject({
    method: "POST",
    url: "/api/stories/story_one/automations/automation_one/run",
    payload: { nodeId: "node_one", input: { clientRequestId: "request_one" } },
  });

  assert.equal(response.statusCode, 200);
  assert.deepEqual(prepared, ["node_one"]);
  assert.equal(new Headers(requests[0]?.init.headers).get(AI_SESSION_SENDER_CONTROL_PLANE_HEADER), "cpl_test");
  await app.close();
});

import assert from "node:assert/strict";
import test from "node:test";
import { miniAppNodeAgentRoute } from "../src/control-plane/application/service.ts";
import { fetchDirectNodeAgentEndpoint } from "../src/control-plane/nodes/direct-transport.ts";

test("mini-app node-agent routes carry exactly one /api/node-agent prefix", async () => {
  const route = miniAppNodeAgentRoute("instance_one", "/mini_app_one/bridge/sessions");
  assert.equal(route, "/instances/instance_one/mini-apps/mini_app_one/bridge/sessions");
  assert.equal(route.startsWith("/api/node-agent"), false);

  const requested: string[] = [];
  const fetchImpl = (async (url: string | URL | Request) => {
    requested.push(String(url));
    return new Response("{}", { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  await fetchDirectNodeAgentEndpoint(fetchImpl, "http://node.example:8091/", route);
  assert.deepEqual(requested, [
    "http://node.example:8091/api/node-agent/instances/instance_one/mini-apps/mini_app_one/bridge/sessions",
  ]);

  const bridge = miniAppNodeAgentRoute("instance_one", "/mini_app_one/bridge/sessions/session_one/backend/invoke");
  assert.equal(bridge, "/instances/instance_one/mini-apps/mini_app_one/bridge/sessions/session_one/backend/invoke");
  await fetchDirectNodeAgentEndpoint(fetchImpl, "http://node.example:8091/", bridge);
  assert.equal(requested.at(-1), "http://node.example:8091/api/node-agent/instances/instance_one/mini-apps/mini_app_one/bridge/sessions/session_one/backend/invoke");
});

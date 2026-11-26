import assert from "node:assert/strict";
import test from "node:test";
import {
  THCTL_INSTANCE_CONNECTIONS_CONTROL_PLANE_HEADER,
  THCTL_INSTANCE_CONNECTIONS_USER_HEADER,
} from "@task-handoff/protocol/thctl-instance-connections";
import { ControlledInstanceGateway } from "../src/control-plane/instances/gateway.ts";

test("managed thctl HTTP requests carry verified identity on the node-agent request", async () => {
  let request: { nodeId: string; route: string; init: RequestInit } | undefined;
  const gateway = new ControlledInstanceGateway({
    requireNode: (nodeId) => ({ id: nodeId }) as never,
    nodeAgentTransport: () => ({
      async request(node, route, init) {
        request = { nodeId: node.id, route, init: init || {} };
        return new Response(JSON.stringify({ data: { revision: 1 } }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      },
    }) as never,
  });
  const instance = {
    id: "inst_one",
    name: "Instance One",
    nodeId: "node_one",
    connectionStatus: "online",
    agentStatus: "online",
    target: { web: "http://instance.internal:8080" },
  } as never;

  await gateway.thctlInstanceConnectionsRequest(instance, "/api/thctl-instance-connections", {
    method: "GET",
    headers: {
      [THCTL_INSTANCE_CONNECTIONS_CONTROL_PLANE_HEADER]: "cp_one",
      [THCTL_INSTANCE_CONNECTIONS_USER_HEADER]: "user_one",
      "x-forged": "must-not-reach-node-agent",
    },
  });

  assert.equal(request?.nodeId, "node_one");
  assert.equal(request?.route, "/instances/inst_one/thctl-instance-connections/http");
  const headers = request?.init.headers as Record<string, string>;
  assert.equal(headers[THCTL_INSTANCE_CONNECTIONS_CONTROL_PLANE_HEADER], "cp_one");
  assert.equal(headers[THCTL_INSTANCE_CONNECTIONS_USER_HEADER], "user_one");
  assert.equal(headers["x-forged"], undefined);
});

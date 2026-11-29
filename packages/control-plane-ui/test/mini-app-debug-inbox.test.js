import assert from "node:assert/strict";
import test from "node:test";
import { supportedMiniAppCapabilities } from "@task-handoff/protocol/mini-apps";
import {
  MINI_APP_DEBUG_MCP_TOOL,
  MINI_APP_DEBUG_PROFILE,
  MINI_APP_DEBUG_PROTOCOL_VERSION,
} from "@task-handoff/protocol/mini-app-debug";
import {
  miniAppDebugRequestRecoveryKey,
  projectMiniAppDebugRequestItems,
  supportsMiniAppDebugRequestInstance,
} from "../src/apps/control-plane/action-inbox/miniAppDebugRequestProjection.ts";

const timestamp = "2026-11-29T00:00:00.000Z";
const digest = `sha256:${"a".repeat(64)}`;
const capabilities = {
  features: {
    miniApps: supportedMiniAppCapabilities(),
    miniAppDebug: {
      protocolVersion: MINI_APP_DEBUG_PROTOCOL_VERSION,
      supported: true,
      transports: ["cdp-websocket", "mcp"],
      profiles: [MINI_APP_DEBUG_PROFILE],
      mcpTool: MINI_APP_DEBUG_MCP_TOOL,
    },
  },
};

function request(requestRef, state = "pending") {
  return {
    requestRef,
    binding: {
      instanceId: "instance_one",
      appId: "mini_app_one",
      revision: 3,
      frontendDigest: digest,
    },
    state,
    createdAt: timestamp,
    updatedAt: timestamp,
    expiresAt: "2026-11-29T00:05:00.000Z",
    debugSessionRef: `debug_${requestRef}`,
  };
}

test("Action Inbox projects only pending debug requests for debug-capable instances", () => {
  const instances = [
    { id: "instance_one", name: "Workspace", capabilities },
    { id: "instance_old", name: "Old", capabilities: { features: { miniApps: supportedMiniAppCapabilities() } } },
  ];
  const items = projectMiniAppDebugRequestItems(instances, {
    instance_one: { instanceId: "instance_one", requests: [request("request_pending"), request("request_claiming", "claimed")] },
    instance_old: { instanceId: "instance_old", requests: [request("request_old")] },
  });

  assert.deepEqual(items.map((item) => [item.type, item.instanceId, item.request.requestRef]), [
    ["mini-app-debug-request", "instance_one", "request_pending"],
  ]);
  assert.equal(supportsMiniAppDebugRequestInstance(instances[0]), true);
  assert.equal(supportsMiniAppDebugRequestInstance(instances[1]), false);
});

test("debug request recovery keys follow visible debug-capable instances and the desktop gate", () => {
  const instances = [
    { id: "instance_two", name: "Two", capabilities },
    { id: "instance_one", name: "One", capabilities },
    { id: "instance_old", name: "Old", capabilities: {} },
  ];
  assert.equal(miniAppDebugRequestRecoveryKey(instances, false), "disabled");
  assert.equal(miniAppDebugRequestRecoveryKey(instances, true), JSON.stringify(["instance_one", "instance_two"]));
});

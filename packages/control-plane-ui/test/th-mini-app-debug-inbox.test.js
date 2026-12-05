import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { supportedThMiniAppCapabilities } from "@task-handoff/protocol/th-mini-apps";
import {
  TH_MINI_APP_DEBUG_MCP_TOOL,
  TH_MINI_APP_DEBUG_PROFILE,
  TH_MINI_APP_DEBUG_PROTOCOL_VERSION,
} from "@task-handoff/protocol/th-mini-app-debug";
import {
  thMiniAppDebugRequestRecoveryKey,
  projectThMiniAppDebugRequestItems,
  supportsThMiniAppDebugRequestInstance,
} from "../src/apps/control-plane/action-inbox/thMiniAppDebugRequestProjection.ts";

const timestamp = "2026-11-29T00:00:00.000Z";
const digest = `sha256:${"a".repeat(64)}`;
const capabilities = {
  features: {
    thMiniApps: supportedThMiniAppCapabilities(),
    thMiniAppDebug: {
      protocolVersion: TH_MINI_APP_DEBUG_PROTOCOL_VERSION,
      supported: true,
      transports: ["cdp-websocket", "mcp"],
      profiles: [TH_MINI_APP_DEBUG_PROFILE],
      mcpTool: TH_MINI_APP_DEBUG_MCP_TOOL,
    },
  },
};

function request(requestRef, state = "pending") {
  return {
    requestRef,
    binding: {
      instanceId: "instance_one",
      appId: "th_mini_app_one",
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
    { id: "instance_old", name: "Old", capabilities: { features: { thMiniApps: supportedThMiniAppCapabilities() } } },
  ];
  const items = projectThMiniAppDebugRequestItems(instances, {
    instance_one: { instanceId: "instance_one", requests: [request("request_pending"), request("request_claiming", "claimed")] },
    instance_old: { instanceId: "instance_old", requests: [request("request_old")] },
  });

  assert.deepEqual(items.map((item) => [item.type, item.instanceId, item.request.requestRef]), [
    ["th-mini-app-debug-request", "instance_one", "request_pending"],
  ]);
  assert.equal(supportsThMiniAppDebugRequestInstance(instances[0]), true);
  assert.equal(supportsThMiniAppDebugRequestInstance(instances[1]), false);
});

test("debug request recovery keys follow visible debug-capable instances and the desktop gate", () => {
  const instances = [
    { id: "instance_two", name: "Two", capabilities },
    { id: "instance_one", name: "One", capabilities },
    { id: "instance_old", name: "Old", capabilities: {} },
  ];
  assert.equal(thMiniAppDebugRequestRecoveryKey(instances, false), "disabled");
  assert.equal(thMiniAppDebugRequestRecoveryKey(instances, true), JSON.stringify(["instance_one", "instance_two"]));
});

test("Workbench auto-claims only requests expected by the current CDP-capable Control Plane", () => {
  const workbench = fs.readFileSync(new URL("../src/apps/control-plane/ControlPlaneWorkbench.vue", import.meta.url), "utf8");
  assert.match(workbench, /item\.request\.expectedControlPlaneId !== controlPlaneId/);
  assert.match(workbench, /currentControlPlaneId\.value !== item\.request\.expectedControlPlaneId/);
  assert.match(workbench, /await thMiniAppCatalog\.ensure\(\[item\.instanceId\]\);[\s\S]*?if \(!stillMatchesExpected\(\)\) return false/);
  assert.match(workbench, /canUseDesktopThMiniAppDebug\(\)/);
  assert.match(workbench, /decideActionInboxThMiniAppDebug\(item, "approve", \{ expectedControlPlaneId: controlPlaneId \}\)/);
  assert.match(workbench, /latest\.request\.expectedControlPlaneId !== item\.request\.expectedControlPlaneId/);
  assert.match(workbench, /latest\.request\.updatedAt !== item\.request\.updatedAt/);
  assert.match(workbench, /if \(!handled\) autoClaimedThMiniAppDebugRequests\.delete\(attemptKey\)/);
  assert.match(workbench, /autoClaimedThMiniAppDebugRequests\.delete\(attemptKey\)[\s\S]*?item\.request\.expectedControlPlaneId !== controlPlaneId/);
  assert.match(workbench, /auth\.identity\(\)[\s\S]*?currentControlPlaneId\.value = identity\.data\.payload\.controlPlaneId/);
});

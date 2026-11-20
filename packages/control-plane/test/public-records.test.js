import assert from "node:assert/strict";
import test from "node:test";

import { publicInstanceWithAccess } from "../src/control-plane/public-records.ts";

function instance(overrides = {}) {
  return {
    id: "inst_access",
    connectionStatus: "online",
    agentStatus: "online",
    target: { strategy: "node-proxy", status: "unknown" },
    targetStatus: "unknown",
    ...overrides,
  };
}

test("public instance access requires both a live agent and a proxyable target", () => {
  assert.equal(publicInstanceWithAccess(instance()).access.status, "endpoint-unreachable");
  assert.equal(publicInstanceWithAccess(instance({ targetStatus: "reachable" })).access.status, "reachable");
  assert.equal(publicInstanceWithAccess(instance({
    targetStatus: "endpoint-unreachable",
    uiAccessStatus: "reachable",
  })).access.status, "reachable");
  assert.equal(publicInstanceWithAccess(instance({
    target: { strategy: "direct-port", web: "http://127.0.0.1:8080", status: "reachable" },
    targetStatus: "reachable",
  })).access.status, "reachable");
});

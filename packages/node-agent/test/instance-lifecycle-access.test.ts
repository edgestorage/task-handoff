import assert from "node:assert/strict";
import test from "node:test";

import { instanceLifecycleAccessStatus } from "../src/events.ts";

test("lifecycle access requires both a control connection and a reachable target", () => {
  assert.equal(instanceLifecycleAccessStatus({
    connectionStatus: "online",
    agentStatus: "offline",
    targetStatus: "endpoint-unreachable",
  }), "endpoint-unreachable");
  assert.equal(instanceLifecycleAccessStatus({
    connectionStatus: "offline",
    agentStatus: "online",
    targetStatus: "reachable",
  }), "reachable");
  assert.equal(instanceLifecycleAccessStatus({
    connectionStatus: "online",
    agentStatus: "offline",
    targetStatus: "reachable",
  }), "reachable");
  assert.equal(instanceLifecycleAccessStatus({
    connectionStatus: "offline",
    agentStatus: "offline",
    targetStatus: "reachable",
  }), "endpoint-unreachable");
});

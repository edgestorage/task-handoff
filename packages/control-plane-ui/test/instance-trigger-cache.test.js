import assert from "node:assert/strict";
import test from "node:test";
import { QueryClient } from "@tanstack/vue-query";
import { controlPlaneQueryKeys } from "../src/api/queryKeys.ts";
import { applyInstanceSessionTriggerChange, removeInstanceTriggerBinding, upsertInstanceTriggerBinding } from "../src/apps/control-plane/instanceTriggerCache.ts";

const timestamp = "2026-08-27T13:18:47.000Z";

function instance(id) {
  return { id, triggers: { configs: [], recentRuns: [] } };
}

function mutation() {
  return {
    config: {
      configHash: "trg_0640cbcbb3653e9c9a0f0949",
      name: "test",
      source: { type: "schedule", scheduleKind: "interval", intervalMs: 3_600_000 },
      action: { promptTemplate: "continue" },
      policy: { maxConcurrentRuns: 1, whenBusy: "skip" },
      createdAt: timestamp,
      updatedAt: timestamp,
    },
    deployment: {
      configHash: "trg_0640cbcbb3653e9c9a0f0949",
      deploymentId: "deployment_1",
      instanceId: "inst_target",
      origin: "control-plane",
      enabled: true,
      target: { type: "ai-session", aiSessionId: "ais_target" },
      createdAt: timestamp,
      updatedAt: timestamp,
    },
    runtime: {
      configHash: "trg_0640cbcbb3653e9c9a0f0949",
      deploymentId: "deployment_1",
      instanceId: "inst_target",
      status: "idle",
      runCount: 0,
      skippedCount: 0,
    },
  };
}

test("trigger mutations update global and scoped board caches idempotently", () => {
  const queryClient = new QueryClient();
  queryClient.setQueryData(controlPlaneQueryKeys.instanceBoard, { data: [instance("inst_target")] });
  queryClient.setQueryData(controlPlaneQueryKeys.scopedInstanceBoard("inst_target"), { data: [instance("inst_target")] });

  upsertInstanceTriggerBinding(queryClient, "inst_target", mutation());
  upsertInstanceTriggerBinding(queryClient, "inst_target", mutation());

  for (const key of [controlPlaneQueryKeys.instanceBoard, controlPlaneQueryKeys.scopedInstanceBoard("inst_target")]) {
    const triggers = queryClient.getQueryData(key).data[0].triggers;
    assert.equal(triggers.configs.length, 1);
    assert.equal(triggers.configs[0].deployments.length, 1);
    assert.equal(triggers.configs[0].runtime.length, 1);
    assert.equal(triggers.updatedAt, timestamp);
  }
});

test("trigger removal deletes only the matching AI Session deployment without guessing aggregate presence", () => {
  const queryClient = new QueryClient();
  queryClient.setQueryData(controlPlaneQueryKeys.instanceBoard, { data: [instance("inst_target")] });
  upsertInstanceTriggerBinding(queryClient, "inst_target", mutation());

  removeInstanceTriggerBinding(queryClient, "inst_target", "ais_target", mutation().config.configHash, "2026-08-27T13:18:48.000Z");

  const triggers = queryClient.getQueryData(controlPlaneQueryKeys.instanceBoard).data[0].triggers;
  assert.deepEqual(triggers.configs, []);
  assert.deepEqual(triggers.activeSessionTriggerSessionIds, ["ais_target"]);
  assert.equal(triggers.updatedAt, "2026-08-27T13:18:48.000Z");
});

test("v1 mutation cache only adds positive presence and never invents removal", () => {
  const queryClient = new QueryClient();
  queryClient.setQueryData(controlPlaneQueryKeys.instanceBoard, { data: [instance("inst_target")] });

  upsertInstanceTriggerBinding(queryClient, "inst_target", mutation());
  let triggers = queryClient.getQueryData(controlPlaneQueryKeys.instanceBoard).data[0].triggers;
  assert.deepEqual(triggers.activeSessionTriggerSessionIds, ["ais_target"]);

  const paused = mutation();
  paused.deployment.enabled = false;
  upsertInstanceTriggerBinding(queryClient, "inst_target", paused);
  triggers = queryClient.getQueryData(controlPlaneQueryKeys.instanceBoard).data[0].triggers;
  assert.deepEqual(triggers.activeSessionTriggerSessionIds, ["ais_target"]);

  removeInstanceTriggerBinding(queryClient, "inst_target", "ais_target", mutation().config.configHash);
  triggers = queryClient.getQueryData(controlPlaneQueryKeys.instanceBoard).data[0].triggers;
  assert.deepEqual(triggers.activeSessionTriggerSessionIds, ["ais_target"]);

  applyInstanceSessionTriggerChange(queryClient, {
    instanceId: "inst_target",
    sessionId: "ais_target",
    sessionTriggerId: "deployment_1",
    kind: "removed",
    sessionActive: false,
  });
  triggers = queryClient.getQueryData(controlPlaneQueryKeys.instanceBoard).data[0].triggers;
  assert.deepEqual(triggers.activeSessionTriggerSessionIds, []);
});

test("session trigger events update presence incrementally without a full v1 recovery", () => {
  const queryClient = new QueryClient();
  queryClient.setQueryData(controlPlaneQueryKeys.instanceBoard, { data: [instance("inst_target")] });
  upsertInstanceTriggerBinding(queryClient, "inst_target", mutation());

  applyInstanceSessionTriggerChange(queryClient, {
    instanceId: "inst_target",
    sessionId: "ais_target",
    sessionTriggerId: "deployment_1",
    kind: "updated",
    state: "paused",
  });
  let triggers = queryClient.getQueryData(controlPlaneQueryKeys.instanceBoard).data[0].triggers;
  assert.equal(triggers.configs[0].deployments[0].enabled, false);
  assert.deepEqual(triggers.activeSessionTriggerSessionIds, []);

  applyInstanceSessionTriggerChange(queryClient, {
    instanceId: "inst_target",
    sessionId: "ais_target",
    sessionTriggerId: "deployment_1",
    kind: "updated",
    state: "active",
  });
  triggers = queryClient.getQueryData(controlPlaneQueryKeys.instanceBoard).data[0].triggers;
  assert.equal(triggers.configs[0].deployments[0].enabled, true);
  assert.deepEqual(triggers.activeSessionTriggerSessionIds, ["ais_target"]);

  applyInstanceSessionTriggerChange(queryClient, {
    instanceId: "inst_target",
    sessionId: "ais_target",
    sessionTriggerId: "deployment_1",
    kind: "removed",
  });
  triggers = queryClient.getQueryData(controlPlaneQueryKeys.instanceBoard).data[0].triggers;
  assert.deepEqual(triggers.configs, []);
  assert.deepEqual(triggers.activeSessionTriggerSessionIds, []);
});

test("aggregate session presence survives removing one of several temporary triggers", () => {
  const queryClient = new QueryClient();
  queryClient.setQueryData(controlPlaneQueryKeys.instanceBoard, {
    data: [{
      id: "inst_target",
      triggers: {
        configs: [],
        recentRuns: [],
        activeSessionTriggerSessionIds: ["ais_target"],
      },
    }],
  });

  applyInstanceSessionTriggerChange(queryClient, {
    instanceId: "inst_target",
    sessionId: "ais_target",
    sessionTriggerId: "stg_one",
    kind: "removed",
    sessionActive: true,
  });
  let triggers = queryClient.getQueryData(controlPlaneQueryKeys.instanceBoard).data[0].triggers;
  assert.deepEqual(triggers.activeSessionTriggerSessionIds, ["ais_target"]);

  applyInstanceSessionTriggerChange(queryClient, {
    instanceId: "inst_target",
    sessionId: "ais_target",
    sessionTriggerId: "stg_two",
    kind: "removed",
    sessionActive: false,
  });
  triggers = queryClient.getQueryData(controlPlaneQueryKeys.instanceBoard).data[0].triggers;
  assert.deepEqual(triggers.activeSessionTriggerSessionIds, []);
});

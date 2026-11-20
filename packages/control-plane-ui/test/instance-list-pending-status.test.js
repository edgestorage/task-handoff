import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

import { instancePendingStatusLabel, lifecycleActionSettled } from "../src/apps/control-plane/useInstanceStatus.ts";

const read = (relative) => fs.readFileSync(new URL(`../src/${relative}`, import.meta.url), "utf8");
const translate = (key) => `t:${key}`;

function instance(overrides = {}) {
  return {
    id: "inst_1",
    name: "Flash",
    status: "running",
    health: "ok",
    connectionStatus: "online",
    agentStatus: "online",
    targetStatus: "reachable",
    uiAccessStatus: "reachable",
    ready: true,
    runtimeVersion: { phase: "matched" },
    access: { strategy: "control-plane-proxy", status: "reachable" },
    runtime: { id: "rt_1", type: "docker", status: "online" },
    target: { strategy: "direct-port", status: "reachable" },
    workspace: { status: "ready" },
    ...overrides,
  };
}

test("instance list surfaces authoritative in-progress lifecycle copy", () => {
  assert.equal(instancePendingStatusLabel(instance({ status: "starting" }), translate), "t:instances.lifecycle.starting");
  assert.equal(instancePendingStatusLabel(instance({ status: "provisioning" }), translate), "t:instances.lifecycle.preparingRuntime");
  assert.equal(instancePendingStatusLabel(instance({ status: "registering" }), translate), "t:instances.lifecycle.connecting");
  assert.equal(instancePendingStatusLabel(instance({ status: "registered" }), translate), "t:instances.lifecycle.connecting");
  assert.equal(instancePendingStatusLabel(instance({ status: "stopping" }), translate), "t:instances.lifecycle.stopping");
  assert.equal(instancePendingStatusLabel(instance({ runtimeVersion: { phase: "restarting" } }), translate), "t:instances.lifecycle.updatingRuntime");
});

test("settled and runtime-blocked states keep the regular row presentation", () => {
  assert.equal(instancePendingStatusLabel(instance(), translate), undefined);
  assert.equal(instancePendingStatusLabel(instance({ status: "stopped", connectionStatus: "offline" }), translate), undefined);
  assert.equal(instancePendingStatusLabel(instance({ status: "failed", health: "failed" }), translate), undefined);
  assert.equal(instancePendingStatusLabel(instance({ status: "unhealthy", health: "degraded" }), translate), undefined);
  assert.equal(instancePendingStatusLabel(instance({ status: "created" }), translate), undefined);
  assert.equal(instancePendingStatusLabel(instance({ status: "starting", runtime: { id: "rt_1", type: "docker", status: "offline" } }), translate), undefined);
});

test("instance rows render pending copy instead of the source label", () => {
  const instanceList = read("apps/control-plane/instance-list/InstanceList.vue");
  assert.match(instanceList, /<small v-else-if="instanceRowStatus\(instance\)" class="instance-row-status">[\s\S]*?<LoaderCircle :size="11" aria-hidden="true" \/>[\s\S]*?<span>{{ instanceRowStatus\(instance\) }}<\/span>/);
  assert.match(instanceList, /<small v-else>{{ instanceSourceLabel\(instance, t\) }}<\/small>/);
  assert.match(instanceList, /return props\.activeInstanceActionLabel\?\.\(instance\) \?\? instancePendingStatusLabel\(instance, t\);/);
  assert.match(instanceList, /\.instance-row-main \.instance-row-status \{[\s\S]*?font-size: 12px;/);
  assert.match(instanceList, /\.instance-row-main small \{[\s\S]*?line-height: 16px;/);
  const statusRule = instanceList.match(/\.instance-row-main \.instance-row-status \{([\s\S]*?)\n\}/);
  assert.ok(statusRule, "pending status rule should exist");
  assert.doesNotMatch(statusRule[1], /line-height/, "pending status must reuse the shared meta line box so rows keep their height");
  assert.match(instanceList, /\.instance-row-main \.instance-row-status svg \{[\s\S]*?animation: instance-pending-spin/);
  assert.match(instanceList, /@media \(prefers-reduced-motion: reduce\) \{[\s\S]*?\.instance-row-main \.instance-row-status svg/);
});

test("request acceptance baseline prevents an old running snapshot from settling the action", () => {
  const current = instance({ updatedAt: "2026-11-19T01:00:00.000Z", stateRevision: 20 });
  assert.equal(lifecycleActionSettled("restart", current, 0, ""), false);
});

test("row pending copy is wired to the in-flight instance action", () => {
  const instanceList = read("apps/control-plane/instance-list/InstanceList.vue");
  const workbench = read("apps/control-plane/ControlPlaneWorkbench.vue");
  const actions = read("apps/control-plane/useInstanceActions.ts");

  assert.match(instanceList, /activeInstanceActionLabel\?: \(instance: InstanceBoardItem\) => string \| undefined;/);
  assert.equal((instanceList.match(/@active-instance-action-label="activeInstanceActionLabel"|:active-instance-action-label="activeInstanceActionLabel"/g) || []).length, 1);
  assert.match(workbench, /<InstanceList[\s\S]*?:active-instance-action-label="activeInstanceActionLabel"/);
  assert.match(workbench, /const \{\n  activeActionLabel,\n  activeInstanceAction,\n  activeInstanceActionLabel,/);
  assert.match(actions, /function activeInstanceActionLabel\(instance: InstanceBoardItem\) \{\n    if \(activeInstanceActionId\.value !== instance\.id \|\| !activeAction\.value\) return undefined;\n    return t\(actionLoadingKeys\[activeAction\.value\]\);/);
  assert.match(actions, /return t\(actionLoadingKeys\[action\]\);/);
});

test("collapsed instance rail uses the shared neutral hover border", () => {
  const instanceList = read("apps/control-plane/instance-list/InstanceList.vue");
  assert.match(instanceList, /\.instances-expand-rail:hover,[^}]*border-color: var\(--focus-ring\);/);
});

test("restart remains active through the stopped handoff and settles only after the replacement runs", () => {
  const acceptedAt = "2026-11-19T01:00:00.000Z";
  const acceptedRevision = 20;

  assert.equal(lifecycleActionSettled(
    "restart",
    instance({ status: "stopping", updatedAt: "2026-11-19T01:00:00.010Z", stateRevision: 21 }),
    acceptedRevision,
    acceptedAt,
  ), false);
  assert.equal(lifecycleActionSettled(
    "restart",
    instance({ status: "stopped", updatedAt: "2026-11-19T01:00:01.000Z", stateRevision: 24 }),
    acceptedRevision,
    acceptedAt,
  ), false);
  assert.equal(lifecycleActionSettled(
    "restart",
    instance({ status: "starting", updatedAt: "2026-11-19T01:00:02.000Z", stateRevision: 25 }),
    acceptedRevision,
    acceptedAt,
  ), false);
  assert.equal(lifecycleActionSettled(
    "restart",
    instance({ status: "running", updatedAt: "2026-11-19T01:00:03.000Z", stateRevision: 26 }),
    acceptedRevision,
    acceptedAt,
  ), true);
});

test("lifecycle actions ignore the accepted snapshot until the authoritative state advances", () => {
  const acceptedAt = "2026-11-19T01:00:00.000Z";
  assert.equal(lifecycleActionSettled("stop", instance({ status: "stopping", updatedAt: acceptedAt, stateRevision: 20 }), 20, acceptedAt), false);
  assert.equal(lifecycleActionSettled("stop", instance({ status: "stopped", updatedAt: acceptedAt, stateRevision: 20 }), 20, acceptedAt), true);
  assert.equal(lifecycleActionSettled("start", instance({ status: "running", updatedAt: acceptedAt, stateRevision: 20 }), 20, acceptedAt), true);
  assert.equal(lifecycleActionSettled("start", instance({ status: "starting", updatedAt: "2026-11-19T01:00:01.000Z", stateRevision: 21 }), 20, acceptedAt), false);
});

test("start and restart settle only after traffic reaches the instance endpoint", () => {
  const acceptedAt = "2026-11-19T01:00:00.000Z";
  const runningWithoutTraffic = instance({
    status: "running",
    updatedAt: "2026-11-19T01:00:03.000Z",
    stateRevision: 23,
    access: { strategy: "control-plane-proxy", status: "endpoint-unreachable" },
  });
  assert.equal(lifecycleActionSettled("restart", runningWithoutTraffic, 20, acceptedAt), false);
  assert.equal(lifecycleActionSettled("start", runningWithoutTraffic, 20, acceptedAt), false);
  const runningWithTraffic = {
    ...runningWithoutTraffic,
    access: { strategy: "control-plane-proxy", status: "reachable" },
  };
  assert.equal(lifecycleActionSettled("restart", runningWithTraffic, 20, acceptedAt), true);
  assert.equal(lifecycleActionSettled("start", runningWithTraffic, 20, acceptedAt), true);
});

import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { reactive, watch } from "vue";

import {
  browserAccessRecoveryKey,
  isBrowserAccessRequestEligible,
} from "../src/apps/control-plane/action-inbox/browserAccessRecovery.ts";
import { needsInstanceBoardConnectionRefresh } from "../src/apps/control-plane/useInstanceStatus.ts";

const read = (relative) => fs.readFileSync(new URL(`../src/${relative}`, import.meta.url), "utf8");

function browserCapabilities({ supported = true, targetCdp = true } = {}) {
  return {
    features: {
      embeddedBrowserChannel: {
        supported,
        transports: supported ? ["reverse-websocket"] : [],
        streamKinds: supported ? ["control"] : [],
        drivers: supported ? ["electron-page-cdp"] : [],
        pageHosts: supported ? ["renderer-webview"] : [],
        targetCdp,
      },
    },
  };
}

function accessInstance(id, options) {
  return { id, name: id, capabilities: browserCapabilities(options) };
}

function instance(overrides = {}) {
  return {
    id: "inst_connecting",
    status: "starting",
    connectionStatus: "offline",
    runtime: { id: "rt_1", type: "docker", status: "online" },
    node: { id: "node_1", connectionEnabled: true },
    ...overrides,
  };
}

test("browser access recovery identity ignores reordered or refreshed instances", () => {
  assert.equal(isBrowserAccessRequestEligible(accessInstance("inst_a")), true);
  assert.equal(isBrowserAccessRequestEligible(accessInstance("inst_a", { targetCdp: false })), false);
  assert.equal(isBrowserAccessRequestEligible(accessInstance("inst_a", { supported: false })), false);

  const reordered = browserAccessRecoveryKey([
    accessInstance("inst_b"),
    accessInstance("inst_a"),
  ], true);
  assert.equal(browserAccessRecoveryKey([
    accessInstance("inst_a"),
    accessInstance("inst_b"),
  ], true), reordered);
  assert.equal(browserAccessRecoveryKey([accessInstance("inst_a")], false), "disabled");
});

test("browser access watch only reacts to a semantic eligibility change", () => {
  const state = reactive({
    instances: [accessInstance("inst_a"), accessInstance("inst_b")],
  });
  let recoveries = 0;
  watch(
    () => browserAccessRecoveryKey(state.instances, true),
    () => { recoveries += 1; },
    { flush: "sync" },
  );

  state.instances = [accessInstance("inst_b"), accessInstance("inst_a")];
  assert.equal(recoveries, 0);

  state.instances = [accessInstance("inst_a"), accessInstance("inst_b")];
  assert.equal(recoveries, 0);

  state.instances = [accessInstance("inst_a")];
  assert.equal(recoveries, 1);

  state.instances = [accessInstance("inst_a", { targetCdp: false })];
  assert.equal(recoveries, 2);
});

test("board connection refresh skips disconnected nodes and unavailable runtimes", () => {
  assert.equal(needsInstanceBoardConnectionRefresh(instance()), true);
  assert.equal(needsInstanceBoardConnectionRefresh(instance({
    runtime: { id: "rt_1", type: "docker", status: "offline" },
  })), false);
  assert.equal(needsInstanceBoardConnectionRefresh(instance({
    node: { id: "node_1", connectionEnabled: false },
  })), false);
  assert.equal(needsInstanceBoardConnectionRefresh(instance({
    status: "running",
    connectionStatus: "online",
  })), false);
  assert.equal(needsInstanceBoardConnectionRefresh(instance({ status: "failed" })), false);
});

test("workbench wires the shared refresh predicate and the stable recovery key", () => {
  const workbench = read("apps/control-plane/ControlPlaneWorkbench.vue");
  const store = read("apps/control-plane/action-inbox/useBrowserAccessRequests.ts");
  const api = read("api/browserControl.ts");

  assert.match(workbench, /const connectingInstanceIds = computed\(\(\) => sortedInstances\.value\.filter\(needsInstanceBoardConnectionRefresh\)/);
  assert.match(workbench, /\}, 2000\);/);
  assert.match(workbench, /instanceName: instance\.name/);
  assert.match(store, /watch\(\s*\(\) => browserAccessRecoveryKey\(instances\(\), enabled\(\)\),\s*\(\) => void recover\(\),\s*\)/s);
  assert.match(store, /const inFlight = new Map<string, Promise<void>>\(\)/);
  assert.match(store, /if \(!options\.force\) return existing/);
  assert.match(store, /refreshInstance\(instance, \{ force: true \}\)/);
  assert.match(api, /sharedControlPlaneClient\.browser\.controlAccess\(instanceId, options\.signal\)/);
});

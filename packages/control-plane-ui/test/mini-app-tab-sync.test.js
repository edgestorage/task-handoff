import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { syncMiniAppTabSources } from "../src/apps/control-plane/instance-detail/miniAppTabs.ts";

const eventSource = fs.readFileSync(
  new URL("../src/apps/control-plane/useControlPlaneEvents.ts", import.meta.url),
  "utf8",
);
const workbenchSource = fs.readFileSync(
  new URL("../src/apps/control-plane/ControlPlaneWorkbench.vue", import.meta.url),
  "utf8",
);
const miniAppDebugInboxSource = fs.readFileSync(
  new URL("../src/apps/control-plane/action-inbox/useMiniAppDebugRequests.ts", import.meta.url),
  "utf8",
);
const actionInboxSource = fs.readFileSync(
  new URL("../src/apps/control-plane/action-inbox/ActionInbox.vue", import.meta.url),
  "utf8",
);
const launchMenuSource = fs.readFileSync(
  new URL("../src/apps/control-plane/shared/AppLaunchMenuItems.vue", import.meta.url),
  "utf8",
);
const activeSessionsSource = fs.readFileSync(
  new URL("../src/apps/control-plane/instance-detail/useActiveInstanceSessions.ts", import.meta.url),
  "utf8",
);

function app(revision, digest, name = "Workspace") {
  return {
    id: "mini_app_0000000000001",
    instanceId: "ins_1",
    name,
    revision,
    stateRevision: revision,
    status: "active",
    frontend: { kind: "frontend", digest, manifestDigest: `sha256:${"b".repeat(64)}`, sizeBytes: 10, fileCount: 1 },
    hasBackend: true,
    idleSinceAt: "2026-11-28T00:00:00.000Z",
    createdAt: "2026-11-28T00:00:00.000Z",
    updatedAt: "2026-11-28T00:00:00.000Z",
  };
}

test("open mini-app tabs follow the authoritative catalog revision and digest", () => {
  const tabs = {
    ins_1: [{
      key: "mini-app:ins_1:mini_app_0000000000001",
      kind: "mini-app",
      label: "Old name",
      title: "Old name",
      status: "open",
      source: {
        appId: "mini_app_0000000000001",
        appRevision: 1,
        frontendDigest: `sha256:${"a".repeat(64)}`,
      },
    }],
  };

  syncMiniAppTabSources(tabs, () => [app(2, `sha256:${"c".repeat(64)}`, "Updated name")]);

  assert.equal(tabs.ins_1[0].label, "Updated name");
  assert.equal(tabs.ins_1[0].title, "Updated name");
  assert.equal(tabs.ins_1[0].source.appRevision, 2);
  assert.equal(tabs.ins_1[0].source.frontendDigest, `sha256:${"c".repeat(64)}`);
});

test("mini-app tab reconciliation leaves unrelated tabs and missing apps untouched", () => {
  const terminal = {
    key: "terminal",
    kind: "terminal",
    label: "Terminal",
    title: "Terminal",
    status: "running",
    source: { appRevision: 1 },
  };
  const missing = {
    key: "mini-app:ins_1:mini_app_0000000000002",
    kind: "mini-app",
    label: "Existing",
    title: "Existing",
    status: "open",
    source: { appId: "mini_app_0000000000002", appRevision: 3, frontendDigest: `sha256:${"d".repeat(64)}` },
  };
  const tabs = { ins_1: [terminal, missing] };

  syncMiniAppTabSources(tabs, () => [app(2, `sha256:${"c".repeat(64)}`)]);

  assert.equal(tabs.ins_1[0], terminal);
  assert.equal(missing.source.appRevision, 3);
});

test("mini-app render mode stays local and is not reset by catalog reconciliation", () => {
  const tabs = {
    ins_1: [{
      key: "mini-app:ins_1:mini_app_0000000000001",
      kind: "mini-app",
      label: "Workspace",
      title: "Workspace",
      status: "open",
      renderMode: "electron-debug",
      source: {
        appId: "mini_app_0000000000001",
        appRevision: 1,
        frontendDigest: `sha256:${"a".repeat(64)}`,
      },
    }],
  };
  syncMiniAppTabSources(tabs, () => [app(2, `sha256:${"c".repeat(64)}`)]);
  assert.equal(tabs.ins_1[0].renderMode, "electron-debug");
  assert.equal(tabs.ins_1[0].source.appRevision, 2);
});

test("an unhandled mini-app event forces an authoritative catalog recovery", () => {
  assert.match(
    eventSource,
    /startsWith\("mini-app\."\)[\s\S]*?if \(!handled\) void input\.miniApps\?\.recoverOpen\(\)/,
  );
});

test("terminal debug session events close only the matching debug tab", () => {
  assert.match(
    workbenchSource,
    /event\.status === "revoked" \|\| event\.status === "expired" \|\| event\.status === "failed" \|\| event\.status === "closed"[\s\S]*?closeMiniAppTab\(event\.instanceId, event\.appId, event\.debugSessionRef\)/,
  );
  assert.match(
    activeSessionsSource,
    /candidate\.source\?\.debugSessionRef === debugSessionRef/,
  );
});

test("debug request recovery uses one authoritative snapshot on reconnect", () => {
  assert.match(eventSource, /void input\.miniAppDebug\?\.recoverOpen\(\)/);
  assert.match(workbenchSource, /async function recoverMiniAppDebugRequests\(\)/);
  assert.match(workbenchSource, /async function recoverMiniAppDebugRequests\(\)[\s\S]*?miniAppDebugRequests\.recover\(\)/);
  assert.match(miniAppDebugInboxSource, /sharedControlPlaneClient\.miniApps\.debugRequests\(instanceId\)/);
  assert.doesNotMatch(workbenchSource, /setInterval\([^)]*debugRequests/);
  assert.doesNotMatch(miniAppDebugInboxSource, /setInterval\(/);
});

test("pending debug requests wait for Action Inbox approval instead of auto-claiming", () => {
  assert.match(workbenchSource, /function handleMiniAppDebugRequest\(payload: unknown\) \{[\s\S]*?miniAppDebugRequests\.applyEvent\(payload\)/);
  assert.doesNotMatch(workbenchSource, /claimedMiniAppDebugRequests/);
  assert.doesNotMatch(workbenchSource, /claimingMiniAppDebugRequests/);
  assert.doesNotMatch(workbenchSource, /announceMiniAppDebugRequest\(/);
  assert.match(actionInboxSource, /item\.type === 'mini-app-debug-request'/);
  assert.match(actionInboxSource, /emit\('decide-mini-app-debug', item, 'approve'\)/);
  assert.match(actionInboxSource, /emit\('decide-mini-app-debug', item, 'deny'\)/);
  assert.match(workbenchSource, /async function decideActionInboxMiniAppDebug\([\s\S]*?claimDebugRequest\(/);
  assert.match(workbenchSource, /miniAppDebugRequests\.deny\(item\)/);
});

test("Electron debug launch is a distinct capability-gated Mini App action", () => {
  assert.match(launchMenuSource, /canUseDesktopMiniAppDebug\(\)/);
  assert.match(launchMenuSource, /supportsControlledInstanceMiniAppDebug\(props\.instance\.capabilities\)/);
  assert.match(launchMenuSource, /@select="\$emit\('debugLaunch', app\.id\)"/);
  assert.match(launchMenuSource, /t\("sessions\.tabs\.miniAppDebugOpenDescription"\)/);
  assert.match(activeSessionsSource, /createDebugRequest\(instance\.id, app\.id/);
  assert.match(activeSessionsSource, /openMiniAppTab\(instance\.id, app, "electron-debug", \{/);
});

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { appTaskGroups, appTaskProgress, appTaskSections, appTaskStatusKey, retryableAppTask } from "../src/apps/control-plane/instance-settings/appTaskPresentation.ts";
import { useInstanceAppManagement } from "../src/apps/control-plane/instance-settings/useInstanceAppManagement.ts";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (relative) => fs.readFileSync(path.join(root, relative), "utf8");
const now = "2026-07-16T00:00:00.000Z";

function app(overrides = {}) {
  return {
    id: "chromium",
    name: "Chromium",
    kind: "gui",
    state: "not-installed",
    managementSource: "none",
    canInstall: true,
    canUninstall: false,
    ...overrides,
  };
}

function job(overrides = {}) {
  return {
    id: "appjob_1",
    appId: "chromium",
    operation: "install",
    state: "running",
    requestedAt: now,
    startedAt: now,
    updatedAt: now,
    ...overrides,
  };
}

function snapshot(sequence, overrides = {}) {
  return {
    streamId: "appstream_1",
    sequence,
    capabilities: { platform: "linux", arch: "x64", installers: ["apt"], privilege: "passwordless-sudo" },
    apps: [app()],
    activeJobs: [],
    recentJobs: [],
    observedAt: now,
    ...overrides,
  };
}

test("app management recovery joins a snapshot to only newer buffered events", async () => {
  let resolveSnapshot;
  const pending = new Promise((resolve) => { resolveSnapshot = resolve; });
  const store = useInstanceAppManagement({ load: () => pending, errorText: String });

  const recovery = store.recover("instance_1");
  store.applyEvent("instance_1", { type: "app-management", streamId: "appstream_1", sequence: 4, observedAt: now, job: job() });
  resolveSnapshot(snapshot(3));
  await recovery;

  assert.equal(store.state("instance_1").snapshot.sequence, 4);
  assert.equal(store.state("instance_1").snapshot.activeJobs[0].id, "appjob_1");
  assert.equal(store.state("instance_1").snapshot.apps[0].state, "not-installed");
  assert.equal(store.state("instance_1").snapshot.apps[0].canInstall, false);

  store.applyEvent("instance_1", { type: "app-management", streamId: "appstream_1", sequence: 3, observedAt: now, job: job({ id: "stale" }) });
  assert.equal(store.state("instance_1").snapshot.activeJobs[0].id, "appjob_1");
});

test("management deltas retain the authoritative history order, eviction and application flags", async () => {
  const previous = job({ id: "previous", state: "succeeded", logTail: "preserve" });
  const store = useInstanceAppManagement({ load: async () => snapshot(1, { recentJobs: [previous, job({ id: "dropped" })] }), errorText: String });
  await store.recover("instance_1");
  const failed = job({ state: "failed", finishedAt: now });
  const { recentJobs, ...current } = snapshot(2, { apps: [app({ canInstall: true })] });
  store.applyEvent("instance_1", {
    type: "app-management", streamId: current.streamId, sequence: 2, observedAt: now,
    job: failed, current: { ...current, recentJobIds: [failed.id, previous.id] },
  });
  const result = store.state("instance_1").snapshot;
  assert.deepEqual(result.recentJobs, [failed, previous]);
  assert.equal(result.apps[0].canInstall, true);
  assert.equal(result.sequence, 2);
});

test("a sequence gap or unknown history ID recovers via HTTP instead of publishing partial history", async () => {
  for (const sequence of [2, 4]) {
    let reads = 0;
    const store = useInstanceAppManagement({
      load: async () => ++reads === 1 ? snapshot(1) : snapshot(sequence, { recentJobs: [job({ id: "missing" })] }),
      errorText: String,
    });
    await store.recover("instance_1");
    const { recentJobs, ...current } = snapshot(sequence);
    store.applyEvent("instance_1", {
      type: "app-management", streamId: current.streamId, sequence, observedAt: now,
      current: { ...current, recentJobIds: sequence === 2 ? ["missing"] : [] },
    });
    assert.equal(store.state("instance_1").snapshot.sequence, 1);
    await new Promise(setImmediate);
    assert.equal(reads, 2);
    assert.equal(store.state("instance_1").snapshot.recentJobs[0].id, "missing");
  }
});

test("accepted operation responses do not optimistically mark an app installed", async () => {
  const store = useInstanceAppManagement({ load: async () => snapshot(1), errorText: String });
  await store.recover("instance_1");
  store.applyJob("instance_1", job({ state: "queued", startedAt: undefined }));

  const current = store.state("instance_1").snapshot;
  assert.equal(current.apps[0].state, "not-installed");
  assert.equal(current.apps[0].activeJobId, "appjob_1");
});

test("terminal events keep authoritative detection state after a failed job", async () => {
  const store = useInstanceAppManagement({ load: async () => snapshot(1), errorText: String });
  await store.recover("instance_1");
  const failed = job({ state: "failed", error: { code: "postcondition_failed", message: "Detection did not confirm install.", retryable: true }, finishedAt: now });
  store.applyEvent("instance_1", {
    type: "app-management",
    streamId: "appstream_1",
    sequence: 2,
    observedAt: now,
    job: failed,
    snapshot: snapshot(2, { apps: [app()], recentJobs: [failed] }),
  });

  const current = store.state("instance_1").snapshot;
  assert.equal(current.apps[0].state, "not-installed");
  assert.equal(current.recentJobs[0].error.code, "postcondition_failed");
});

test("an active update job disables update without optimistically changing detection", async () => {
  const store = useInstanceAppManagement({
    load: async () => snapshot(1, { apps: [app({ state: "installed", canInstall: false, canUninstall: true, canUpdate: true })] }),
    errorText: String,
  });
  await store.recover("instance_1");
  store.applyJob("instance_1", job({ operation: "update", state: "queued", startedAt: undefined }));

  const current = store.state("instance_1").snapshot;
  assert.equal(current.apps[0].state, "installed");
  assert.equal(current.apps[0].canUpdate, false);
  assert.equal(current.apps[0].canUninstall, false);
  assert.equal(current.activeJobs[0].operation, "update");
});

test("a restarted app-management stream replaces a higher-sequence stale snapshot", async () => {
  const store = useInstanceAppManagement({ load: async () => snapshot(40), errorText: String });
  await store.recover("instance_1");
  const restarted = snapshot(0, { streamId: "appstream_2", apps: [app({ state: "installed", canInstall: false, canUninstall: true })] });
  store.applyEvent("instance_1", {
    type: "app-management",
    streamId: "appstream_2",
    sequence: 0,
    observedAt: now,
    snapshot: restarted,
  });

  assert.equal(store.state("instance_1").snapshot.streamId, "appstream_2");
  assert.equal(store.state("instance_1").snapshot.sequence, 0);
  assert.equal(store.state("instance_1").snapshot.apps[0].state, "installed");

  store.applyEvent("instance_1", {
    type: "app-management",
    streamId: "appstream_1",
    sequence: 41,
    observedAt: now,
    snapshot: snapshot(41, { apps: [app()] }),
  });
  assert.equal(store.state("instance_1").snapshot.streamId, "appstream_2");
  assert.equal(store.state("instance_1").snapshot.apps[0].state, "installed");
});

test("a late update check cannot restore a reminder after a version has been pinned", async () => {
  const store = useInstanceAppManagement({
    load: async () => snapshot(1, { apps: [app({ state: "installed", canInstall: false, canUninstall: true, canUpdate: true })] }),
    errorText: String,
  });
  await store.recover("instance_1");
  const updateCheck = {
    status: "update-available",
    installedVersion: "1.0.0",
    latestVersion: "1.1.0",
    checkedAt: now,
  };
  const publish = (sequence, fields) => store.applyEvent("instance_1", {
    type: "app-management", streamId: "appstream_1", sequence, observedAt: now,
    snapshot: snapshot(sequence, { apps: [app({ state: "installed", canInstall: false, canUninstall: true, ...fields })] }),
  });
  publish(2, { targetVersion: "latest", canUpdate: true, updateCheck });
  assert.deepEqual(store.state("instance_1").snapshot.apps[0].updateCheck, updateCheck);
  publish(3, { targetVersion: "1.0.0", canUpdate: false });
  publish(2, { targetVersion: "latest", canUpdate: true, updateCheck });
  assert.equal(store.state("instance_1").snapshot.apps[0].updateCheck, undefined);
  assert.equal(store.state("instance_1").snapshot.apps[0].targetVersion, "1.0.0");
});

test("Apps settings exposes capability states, task feedback, safe confirmation, and launcher separation", () => {
  const dialog = read("src/apps/control-plane/instance-settings/InstanceSettingsDialog.vue");
  const tasks = read("src/apps/control-plane/instance-settings/AppManagementTasks.vue");
  const queries = read("src/api/queries.ts");
  const events = read("src/apps/control-plane/useControlPlaneEvents.ts");
  const protocol = read("../protocol/src/control-plane.ts");

  assert.match(protocol, /\["installed", "not-installed", "broken", "unsupported"\]/);
  assert.match(dialog, /managedAppStateLabel\(app\.state\)/);
  for (const state of ["queued", "succeeded", "failed", "cancelled", "interrupted"])
    assert.equal(appTaskStatusKey(job({ state })), `instances.settings.${state}`);
  assert.match(dialog, /insufficient|Privilege|installReason|uninstallReason/i);
  assert.match(dialog, /t\("instances\.settings\.uninstallDescription"\)/);
  assert.doesNotMatch(dialog, /customLaunchers|appInventory|inventoryState/);
  assert.match(dialog, /AlertDialogContent/);
  assert.match(tasks, /Progress/);
  assert.match(tasks, /t\("instances\.settings\.liveInstallerOutput"\)/);
  assert.match(tasks, /executionOutput/);
  assert.match(dialog, /<AppManagementTasks/);
  assert.match(dialog, /<TabsTrigger ref="appTasksTab" value="tasks">/);
  assert.match(dialog, /openAppTask\(activeJob\(app\)!\.id\)/);
  assert.doesNotMatch(dialog.match(/async function confirmAppOperation\(\)[\s\S]*?\n}/)?.[0] || "", /openAppTask|appView\.value = "tasks"/);
  assert.doesNotMatch(dialog, /instance-app-activity|instance-app-terminal|executionJob|terminalJob/);
  assert.match(dialog, /t\('instances\.settings\.appFilters'\)/);
  assert.match(dialog, /filteredManagedApps/);
  assert.match(dialog, /t\('instances\.settings\.refreshApps'\)/);
  assert.match(dialog, /instanceAppManagementReachable/);
  assert.match(dialog, /open && instanceId && reachable && \(activeSection === "apps"/);
  assert.match(dialog, /t\("instances\.settings\.confirmInstall"\)/);
  assert.match(dialog, /app\.canUpdate/);
  assert.match(dialog, /t\("instances\.settings\.confirmUpdate"\)/);
  assert.match(dialog, /t\("instances\.settings\.updateDescription"\)/);
  assert.match(dialog, /DropdownMenu/);
  assert.match(dialog, /hasAppMenuActions/);
  assert.match(dialog, /v-else-if="app\.canInstall"[^\n]*openAppConfirmation\(app, 'install'\)/);
  assert.match(dialog, /instances\.settings\.appActions/);
  assert.match(dialog, /instances\.settings\.checkUpdate/);
  assert.match(dialog, /instances\.settings\.checkingUpdate/);
  assert.match(dialog, /updateCheckLabel\(app\)/);
  assert.match(dialog, /checkingApps/);
  assert.match(dialog, /<Button type="button" :disabled="Boolean\(operationSubmitting\)" @click="confirmAppOperation">/);
  assert.doesNotMatch(dialog, /AlertDialogAction/);
  assert.match(dialog, /instance-app-confirmation-summary/);
  assert.match(protocol, /logTail/);
  assert.match(queries, /postApiData<AppManagementJobResponse>[^\n]+requestId \? \{ requestId \} : \{\}/);
  assert.match(queries, /export function updateInstanceApp/);
  assert.match(queries, /apps\/\$\{encodeURIComponent\(appId\)\}\/update/);
  assert.match(queries, /export function checkInstanceAppUpdate/);
  assert.match(queries, /apps\/\$\{encodeURIComponent\(appId\)\}\/update-check/);
  assert.doesNotMatch(queries, /packageName|downloadUrl|command|script/);
  assert.match(events, /recoverOpen/);
  assert.match(events, /event\.scope\.instanceId/);
  assert.match(events, /appManagementEventChangesInstanceInventory/);
  assert.match(events, /queueInvalidation\(controlPlaneQueryKeys\.instanceBoard\)/);
  assert.match(events, /InstanceAppInventoryEventType\.Snapshot/);
  assert.match(events, /applyInstanceAppInventory\(queryClient, inventory\.data\)/);
});

test("task groups retain every operation and keep the snapshot order untouched", () => {
  const queued = job({ id: "queued", state: "queued", startedAt: undefined });
  const running = job({ id: "running", appId: "codex" });
  const old = job({ id: "old", state: "succeeded", finishedAt: now });
  const latest = job({ id: "latest", state: "failed", finishedAt: "2026-07-16T01:00:00.000Z" });
  const current = snapshot(1, { activeJobs: [queued, running], recentJobs: [old, latest] });
  const groups = appTaskGroups(current);
  assert.deepEqual(groups.active.map((item) => item.id), ["running", "queued"]);
  assert.deepEqual(groups.recent.map((item) => item.id), ["latest", "old"]);
  assert.deepEqual(current.activeJobs, [queued, running]);
  assert.deepEqual(current.recentJobs, [old, latest]);
});

test("task sections omit empty groups so the first visible group does not double the surface border", () => {
  const labels = { active: "In progress", recent: "Recently finished" };
  const recentOnly = appTaskGroups(snapshot(1, { recentJobs: [job({ state: "succeeded" })] }));
  assert.deepEqual(appTaskSections(recentOnly, labels).map((section) => section.id), ["recent"]);

  const both = appTaskGroups(snapshot(1, { activeJobs: [job()], recentJobs: [job({ id: "old", state: "failed" })] }));
  assert.deepEqual(appTaskSections(both, labels).map((section) => section.id), ["active", "recent"]);

  assert.deepEqual(appTaskSections(appTaskGroups(snapshot(1)), labels), []);
});

test("task retry requires both a retryable failure and the current authoritative action permission", () => {
  const failed = job({ state: "failed", error: { code: "download_failed", message: "Download failed", retryable: true } });
  const current = snapshot(1);
  assert.equal(retryableAppTask(current, failed), current.apps[0]);
  assert.equal(retryableAppTask(current, { ...failed, error: { ...failed.error, retryable: false } }), undefined);
  assert.equal(retryableAppTask(current, { ...failed, state: "succeeded" }), undefined);
  assert.equal(retryableAppTask(current, { ...failed, operation: "update" }), undefined);
  assert.equal(retryableAppTask({ ...current, activeJobs: [job()] }, failed), undefined);
  assert.equal(retryableAppTask({ ...current, apps: [] }, failed), undefined);
  assert.equal(retryableAppTask({ ...current, apps: [app({ canInstall: false })] }, failed), undefined);
  const installed = snapshot(2, { apps: [app({ state: "installed", canInstall: false, canUpdate: true, canUninstall: true })] });
  assert.equal(retryableAppTask(installed, { ...failed, operation: "update" }), installed.apps[0]);
  assert.equal(retryableAppTask(installed, { ...failed, operation: "uninstall", state: "interrupted" }), installed.apps[0]);
});

test("tasks only display a percentage when progress has a measured current and total", () => {
  assert.equal(appTaskProgress(), undefined);
  assert.equal(appTaskProgress(job()), undefined);
  assert.equal(appTaskProgress(job({ progress: { total: 100 } })), undefined);
  assert.equal(appTaskProgress(job({ progress: { current: 0, total: 100 } })), 0);
  assert.equal(appTaskProgress(job({ progress: { current: 25, total: 100 } })), 25);
});

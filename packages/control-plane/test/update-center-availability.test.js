import assert from "node:assert/strict";
import { test } from "node:test";
import { ControlPlaneUpdateCenter } from "../src/control-plane/updates/center.ts";

const actor = {
  type: "user",
  userId: "user",
  identityId: "identity",
  roleIds: [],
  permissionIds: ["instances:read", "instances:manage"],
  nodeScope: { kind: "all" },
  authorizationRevision: 1,
  requiresPasswordChange: false,
};

const owner = { id: "instance", nodeId: "node", name: "Instance" };

function app(id, latestVersion, { name = id, status = "update-available", canUpdate = true } = {}) {
  return {
    id,
    name,
    version: "1.0",
    state: "installed",
    managementSource: "recipe",
    canUpdate,
    updateCheck: { status, installedVersion: "1.0", latestVersion, checkedAt: "2026-01-01T00:00:00.000Z" },
  };
}

function snapshot(sequence, apps) {
  return {
    streamId: "stream",
    sequence,
    capabilities: {},
    apps,
    activeJobs: [],
    recentJobs: [],
    observedAt: "2026-01-01T00:00:00.000Z",
  };
}

function fixture(t, requestInstanceAppUpdateCheck) {
  const source = {
    requestInstanceAppUpdateCheck,
    getSettings: () => ({ updateChannel: "stable" }),
    instanceAppManagement: () => new Promise(() => {}),
  };
  const events = { on: () => () => {}, publish: () => {} };
  const center = new ControlPlaneUpdateCenter(source, events);
  t.after(() => center.close());
  center.observeInstance(owner, true);
  return center;
}

test("check all preserves the managed thctl update reminder without creating an update task", async (context) => {
  const checks = [];
  const center = fixture(context, async (_, id) => checks.push(id));
  center.acceptAppSnapshot(owner, snapshot(1, [app("thctl", "2.0")]));
  await center.checkAll(actor);
  assert.deepEqual(checks, ["thctl"]);
  assert.equal(center.summary(actor).available, 1);
});

test("pinning removes the reminder and excludes the app from check all until latest is restored", async (context) => {
  const checks = [];
  const center = fixture(context, async (_, id) => checks.push(id));
  const latest = { ...app("gemini", "0.74.1"), targetVersion: "latest" };
  center.acceptAppSnapshot(owner, snapshot(1, [latest]));
  assert.equal(center.summary(actor).available, 1);
  center.acceptAppSnapshot(owner, snapshot(2, [{ ...latest, targetVersion: "0.65.0", canUpdate: false, updateCheck: undefined }]));
  assert.equal(center.summary(actor).available, 0);
  await center.checkAll(actor);
  assert.deepEqual(checks, []);
  center.acceptAppSnapshot(owner, snapshot(3, [latest]));
  await center.checkAll(actor);
  assert.deepEqual(checks, ["gemini"]);
  assert.equal(center.summary(actor).available, 1);
});

test("availability revision advances only when a new available version is discovered", (t) => {
  const center = fixture(t);
  center.acceptAppSnapshot(owner, snapshot(1, [app("alpha", "2.0")]));
  assert.deepEqual(
    { available: center.summary(actor).available, revision: center.summary(actor).availabilityRevision },
    { available: 1, revision: 1 },
  );

  center.acceptAppSnapshot(owner, snapshot(2, [app("alpha", "2.0", { name: "Renamed" })]));
  assert.equal(center.summary(actor).availabilityRevision, 1);

  center.acceptAppSnapshot(owner, snapshot(3, [app("alpha", "3.0")]));
  assert.equal(center.summary(actor).availabilityRevision, 2);

  center.acceptAppSnapshot(owner, snapshot(4, [app("alpha", "3.0", { status: "up-to-date" })]));
  assert.equal(center.summary(actor).available, 0);
  assert.equal(center.summary(actor).availabilityRevision, 2);

  center.acceptAppSnapshot(owner, snapshot(5, [
    app("alpha", "3.0", { status: "up-to-date" }), app("beta", "2.0"),
  ]));
  assert.equal(center.summary(actor).available, 1);
  assert.equal(center.summary(actor).availabilityRevision, 3);
});

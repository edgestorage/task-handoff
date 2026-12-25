const assert = require("node:assert/strict");
const test = require("node:test");

const {
  AppManagementEventSchema,
  AppManagementJobResponseSchema,
  AppManagementOperationRequestSchema,
  AppManagementSnapshotSchema,
  AppManagementUpdateCheckResponseSchema,
  supportsControlledInstanceAppVersionSelection,
} = require("../packages/protocol/src/control-plane.ts");

const now = "2026-07-16T00:00:00.000Z";
const job = {
  id: "job_1",
  appId: "chromium",
  operation: "install",
  state: "queued",
  requestedAt: now,
  updatedAt: now,
};
const snapshot = {
  streamId: "appstream_1",
  sequence: 1,
  capabilities: { platform: "linux", arch: "x64", installers: ["apt"], privilege: "passwordless-sudo" },
  apps: [{ id: "chromium", name: "Browser", kind: "gui", state: "not-installed", managementSource: "none", canInstall: true, canUninstall: false }],
  activeJobs: [job],
  recentJobs: [],
  observedAt: now,
};

test("app management schemas accept authoritative snapshots, jobs, and events", () => {
  assert.deepEqual(AppManagementSnapshotSchema.parse(snapshot), snapshot);
  assert.deepEqual(AppManagementJobResponseSchema.parse({ job }), { job });
  assert.deepEqual(AppManagementEventSchema.parse({ type: "app-management", streamId: "appstream_1", sequence: 1, observedAt: now, job }), {
    type: "app-management", streamId: "appstream_1", sequence: 1, observedAt: now, job,
  });
});

test("v0.0.81 missing version capability keeps legacy requests and projections usable", () => {
  assert.equal(supportsControlledInstanceAppVersionSelection({ features: {} }), false);
  assert.equal(supportsControlledInstanceAppVersionSelection({ features: { appVersionSelection: true } }), true);
  assert.equal(supportsControlledInstanceAppVersionSelection({ features: { appVersionSelection: "true" } }), false);
  assert.deepEqual(AppManagementOperationRequestSchema.parse({}), {});
  for (const targetVersion of ["latest", "1.2.3", "0.2.1-rc.3"]) {
    assert.deepEqual(AppManagementOperationRequestSchema.parse({ targetVersion, future: true }), { targetVersion });
  }
  for (const targetVersion of ["", "*", "^1.2.3", "1.2", "file:cli", "1.2.3 --force", null]) {
    assert.equal(AppManagementOperationRequestSchema.safeParse({ targetVersion }).success, false);
  }
});

test("app management operation input strips arbitrary install content", () => {
  assert.deepEqual(AppManagementOperationRequestSchema.parse({ requestId: "request_1" }), { requestId: "request_1" });
  for (const input of [
    { url: "https://example.invalid/app.tgz" },
    { package: "chromium" },
    { script: "install.sh" },
    { command: "apt install chromium" },
  ]) {
    assert.deepEqual(AppManagementOperationRequestSchema.parse(input), {});
  }
  assert.deepEqual(AppManagementOperationRequestSchema.parse({ requestId: "request_1", future: true }), { requestId: "request_1" });
});

test("app management public projections strip recipes and secrets", () => {
  assert.equal("command" in AppManagementSnapshotSchema.parse({
    ...snapshot,
    apps: [{ ...snapshot.apps[0], command: "apt", packages: ["chromium"], key: "secret" }],
  }).apps[0], false);
  assert.equal(AppManagementEventSchema.safeParse({ type: "app-management", streamId: "appstream_1", sequence: 2, observedAt: now }).success, false);
});

test("app management accepts update operations and optional update capabilities", () => {
  assert.equal(AppManagementJobResponseSchema.safeParse({ job: { ...job, operation: "update" } }).success, true);
  assert.equal(AppManagementSnapshotSchema.safeParse({
    ...snapshot,
    apps: [{ ...snapshot.apps[0], canUpdate: true }],
  }).success, true);
  assert.equal(AppManagementSnapshotSchema.safeParse({
    ...snapshot,
    apps: [{ ...snapshot.apps[0], canUpdate: false, updateReason: { code: "BUNDLED", message: "Bundled apps cannot be updated." } }],
  }).success, true);
  // Older instances omit the optional fields entirely and must still parse.
  assert.equal(AppManagementSnapshotSchema.safeParse(snapshot).success, true);
  assert.equal(AppManagementSnapshotSchema.safeParse({
    ...snapshot,
    apps: [{ ...snapshot.apps[0], updateReason: { code: "NOT_A_REASON", message: "bad" } }],
  }).success, false);
});

test("app management accepts omitted and populated update checks", () => {
  const check = { status: "update-available", installedVersion: "1.0.0", latestVersion: "1.1.0", checkedAt: now };
  assert.equal(AppManagementSnapshotSchema.safeParse({
    ...snapshot,
    apps: [{ ...snapshot.apps[0], canUpdate: true, updateCheck: check }],
  }).success, true);
  assert.equal(AppManagementSnapshotSchema.safeParse({
    ...snapshot,
    apps: [{ ...snapshot.apps[0], canUpdate: true, updateCheck: { status: "up-to-date", checkedAt: now } }],
  }).success, true);
  assert.equal(AppManagementUpdateCheckResponseSchema.safeParse({ check: { appId: "chromium", ...check } }).success, true);

  for (const candidate of [
    { status: "stale", checkedAt: now },
    { status: "update-available" },
    { status: "unsupported", checkedAt: now, reason: "x".repeat(501) },
  ]) {
    assert.equal(AppManagementSnapshotSchema.safeParse({
      ...snapshot,
      apps: [{ ...snapshot.apps[0], canUpdate: true, updateCheck: candidate }],
    }).success, false, `snapshot must reject ${JSON.stringify(candidate)}`);
  }
  const tolerant = AppManagementSnapshotSchema.parse({
    ...snapshot,
    apps: [{ ...snapshot.apps[0], canUpdate: true, updateCheck: { status: "unknown", checkedAt: now, extra: true } }],
  });
  assert.deepEqual(tolerant.apps[0].updateCheck, { status: "unknown", checkedAt: now });
  assert.equal(AppManagementUpdateCheckResponseSchema.safeParse({ check: { status: "up-to-date", checkedAt: now } }).success, false);
  assert.equal("extra" in AppManagementUpdateCheckResponseSchema.parse({ check: { appId: "chromium", status: "up-to-date", checkedAt: now }, extra: true }), false);
});

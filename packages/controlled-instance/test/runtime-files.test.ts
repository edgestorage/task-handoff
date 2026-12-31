import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { listRuntimeFileDrives, RuntimeFileService } from "../src/repository/runtime-files.ts";

function tempDirectory(prefix: string) {
  return fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
}

function restoreEnvironment(names: string[], previous: Map<string, string | undefined>) {
  for (const name of names) {
    const value = previous.get(name);
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
}

test("runtime files list and mutate absolute paths outside the session workspace", () => {
  const names = [
    "TASK_HANDOFF_FILE_ACCESS_SCOPE_ENABLED",
    "TASK_HANDOFF_INSTANCE_PRIVATE_CONFIG_PATH",
    "TASK_HANDOFF_PRIVATE_FILE_ACCESS_SCOPE_JSON",
    "TASK_HANDOFF_WORKSPACE",
  ];
  const previous = new Map(names.map((name) => [name, process.env[name]]));
  const workspace = tempDirectory("task-handoff-runtime-files-workspace-");
  const outside = tempDirectory("task-handoff-runtime-files-outside-");
  try {
    delete process.env.TASK_HANDOFF_FILE_ACCESS_SCOPE_ENABLED;
    delete process.env.TASK_HANDOFF_INSTANCE_PRIVATE_CONFIG_PATH;
    delete process.env.TASK_HANDOFF_PRIVATE_FILE_ACCESS_SCOPE_JSON;
    process.env.TASK_HANDOFF_WORKSPACE = workspace;
    const service = new RuntimeFileService(workspace);
    fs.mkdirSync(path.join(outside, ".git"));
    const parent = service.list(outside);
    assert.equal(parent.path, outside);
    assert.equal(parent.entries.some((entry) => entry.name === ".git"), true);

    const target = path.join(outside, "note.txt");
    const created = service.create({ path: target, content: "first", expectedSnapshotId: parent.snapshotId });
    assert.equal(created.file?.content, "first");
    assert.equal(service.list(outside).entries.some((entry) => entry.path === target), true);

    fs.chmodSync(target, 0o755);
    const executable = service.read(target);
    const executableListing = service.list(outside);
    const written = service.write({
      path: target,
      content: "second",
      expectedVersion: executable.version,
      expectedSnapshotId: executableListing.snapshotId,
    });
    assert.equal(written.file?.content, "second");
    assert.equal(fs.statSync(target).mode & 0o777, 0o755);

    const renamedPath = path.join(outside, "renamed.txt");
    const renamed = service.rename({
      path: target,
      destination: renamedPath,
      expectedVersion: written.file!.version,
      expectedSnapshotId: service.list(outside).snapshotId,
    });
    assert.equal(renamed.file?.path, renamedPath);

    const deleted = service.delete({
      path: renamedPath,
      expectedVersion: renamed.file!.version,
      expectedSnapshotId: service.list(outside).snapshotId,
    });
    assert.equal(deleted.file, undefined);
    assert.equal(fs.existsSync(renamedPath), false);
  } finally {
    restoreEnvironment(names, previous);
    fs.rmSync(workspace, { recursive: true, force: true });
    fs.rmSync(outside, { recursive: true, force: true });
  }
});

test("instance-directory scope rejects outside targets and symlinked parents", () => {
  const names = [
    "TASK_HANDOFF_FILE_ACCESS_SCOPE_ENABLED",
    "TASK_HANDOFF_INSTANCE_PRIVATE_CONFIG_PATH",
    "TASK_HANDOFF_PRIVATE_FILE_ACCESS_SCOPE_JSON",
    "TASK_HANDOFF_WORKSPACE",
  ];
  const previous = new Map(names.map((name) => [name, process.env[name]]));
  const workspace = tempDirectory("task-handoff-runtime-files-scope-");
  const outside = tempDirectory("task-handoff-runtime-files-scope-outside-");
  try {
    process.env.TASK_HANDOFF_FILE_ACCESS_SCOPE_ENABLED = "1";
    process.env.TASK_HANDOFF_PRIVATE_FILE_ACCESS_SCOPE_JSON = JSON.stringify({ mode: "instance-directory" });
    delete process.env.TASK_HANDOFF_INSTANCE_PRIVATE_CONFIG_PATH;
    process.env.TASK_HANDOFF_WORKSPACE = workspace;
    const service = new RuntimeFileService(workspace);
    assert.throws(() => service.list(outside), (error: any) => error.code === "RUNTIME_PATH_SCOPE_DENIED");

    fs.symlinkSync(outside, path.join(workspace, "escape"));
    assert.throws(
      () => service.create({
        path: "escape/new.txt",
        content: "denied",
        expectedSnapshotId: service.list(workspace).snapshotId,
      }),
      (error: any) => error.code === "RUNTIME_PATH_SCOPE_DENIED",
    );
    assert.equal(fs.existsSync(path.join(outside, "new.txt")), false);
  } finally {
    restoreEnvironment(names, previous);
    fs.rmSync(workspace, { recursive: true, force: true });
    fs.rmSync(outside, { recursive: true, force: true });
  }
});

test("create recursively creates missing parent directories within the instance scope", () => {
  const names = [
    "TASK_HANDOFF_FILE_ACCESS_SCOPE_ENABLED",
    "TASK_HANDOFF_INSTANCE_PRIVATE_CONFIG_PATH",
    "TASK_HANDOFF_PRIVATE_FILE_ACCESS_SCOPE_JSON",
    "TASK_HANDOFF_WORKSPACE",
  ];
  const previous = new Map(names.map((name) => [name, process.env[name]]));
  const workspace = tempDirectory("task-handoff-runtime-files-nested-");
  try {
    process.env.TASK_HANDOFF_FILE_ACCESS_SCOPE_ENABLED = "1";
    process.env.TASK_HANDOFF_PRIVATE_FILE_ACCESS_SCOPE_JSON = JSON.stringify({ mode: "instance-directory" });
    delete process.env.TASK_HANDOFF_INSTANCE_PRIVATE_CONFIG_PATH;
    process.env.TASK_HANDOFF_WORKSPACE = workspace;
    const service = new RuntimeFileService(workspace);
    const root = service.list(workspace);

    const target = path.join(workspace, "nested", "deep", "new.txt");
    const created = service.create({ path: target, content: "nested", expectedSnapshotId: root.snapshotId });
    assert.equal(created.file?.path, target);
    assert.equal(created.file?.content, "nested");
    assert.equal(fs.readFileSync(target, "utf8"), "nested");
    assert.equal(fs.statSync(path.dirname(target)).isDirectory(), true);
    assert.equal(created.snapshotId, service.list(path.dirname(target)).snapshotId);

    const parent = service.list(path.dirname(target));
    assert.throws(
      () => service.create({ path: target, content: "duplicate", expectedSnapshotId: parent.snapshotId }),
      (error: any) => error.code === "RUNTIME_FILES_FILE_EXISTS",
    );
    assert.throws(
      () => service.create({ path: path.join(workspace, "stale", "new.txt"), content: "", expectedSnapshotId: root.snapshotId }),
      (error: any) => error.code === "RUNTIME_FILES_STATE_STALE",
    );
    assert.equal(fs.existsSync(path.join(workspace, "stale")), false);

    fs.writeFileSync(path.join(workspace, "file.txt"), "existing");
    const withFile = service.list(workspace);
    assert.throws(
      () => service.create({ path: path.join(workspace, "file.txt", "child.txt"), content: "", expectedSnapshotId: withFile.snapshotId }),
      (error: any) => error.code === "RUNTIME_FILES_PARENT_MISSING",
    );
  } finally {
    restoreEnvironment(names, previous);
    fs.rmSync(workspace, { recursive: true, force: true });
  }
});

test("the hidden gate ignores a stale restricted private config", () => {
  const names = ["TASK_HANDOFF_FILE_ACCESS_SCOPE_ENABLED", "TASK_HANDOFF_INSTANCE_PRIVATE_CONFIG_PATH", "TASK_HANDOFF_WORKSPACE"];
  const previous = new Map(names.map((name) => [name, process.env[name]]));
  const workspace = tempDirectory("task-handoff-runtime-files-gate-");
  const outside = tempDirectory("task-handoff-runtime-files-gate-outside-");
  const privateConfig = path.join(workspace, "private-config.json");
  try {
    fs.writeFileSync(privateConfig, JSON.stringify({ fileAccessScope: { mode: "instance-directory" } }));
    delete process.env.TASK_HANDOFF_FILE_ACCESS_SCOPE_ENABLED;
    process.env.TASK_HANDOFF_INSTANCE_PRIVATE_CONFIG_PATH = privateConfig;
    process.env.TASK_HANDOFF_WORKSPACE = workspace;
    const service = new RuntimeFileService(workspace);
    assert.equal(service.list(outside).path, outside);
  } finally {
    restoreEnvironment(names, previous);
    fs.rmSync(workspace, { recursive: true, force: true });
    fs.rmSync(outside, { recursive: true, force: true });
  }
});

test("runtime file drives enumerate accessible Windows roots and expose the POSIX root elsewhere", () => {
  const accessible = new Set(["C:\\", "D:\\", "Z:\\"]);
  assert.deepEqual(listRuntimeFileDrives({
    platform: "win32",
    isAccessibleDirectory: (directory) => accessible.has(directory),
  }), {
    drives: [
      { name: "C:", path: "C:/" },
      { name: "D:", path: "D:/" },
      { name: "Z:", path: "Z:/" },
    ],
  });
  assert.deepEqual(listRuntimeFileDrives({ platform: "linux", isAccessibleDirectory: () => true }), {
    drives: [{ name: "/", path: "/" }],
  });
});

const permissionTestsSkip = process.platform === "win32"
  || (typeof process.getuid === "function" && process.getuid() === 0);

test("unreadable child metadata does not fail the parent listing", { skip: permissionTestsSkip }, () => {
  const workspace = tempDirectory("task-handoff-runtime-files-unreadable-child-");
  const directory = path.join(workspace, "restricted");
  fs.mkdirSync(directory);
  fs.writeFileSync(path.join(directory, "hidden.txt"), "secret");
  try {
    fs.chmodSync(directory, 0o400);
    const service = new RuntimeFileService(workspace);
    const listing = service.list(directory);
    const entry = listing.entries.find((item) => item.name === "hidden.txt");
    assert.ok(entry);
    assert.equal(entry.editable, false);
    assert.equal(entry.size, undefined);
  } finally {
    try { fs.chmodSync(directory, 0o700); } catch {}
    fs.rmSync(workspace, { recursive: true, force: true });
  }
});

test("unreadable directory maps to RUNTIME_FILES_PATH_INACCESSIBLE", { skip: permissionTestsSkip }, () => {
  const workspace = tempDirectory("task-handoff-runtime-files-unreadable-dir-");
  const directory = path.join(workspace, "unreadable");
  fs.mkdirSync(directory);
  try {
    fs.chmodSync(directory, 0o111);
    const service = new RuntimeFileService(workspace);
    assert.throws(
      () => service.list(directory),
      (error: any) => error.code === "RUNTIME_FILES_PATH_INACCESSIBLE",
    );
  } finally {
    try { fs.chmodSync(directory, 0o700); } catch {}
    fs.rmSync(workspace, { recursive: true, force: true });
  }
});

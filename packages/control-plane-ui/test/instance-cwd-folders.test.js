import assert from "node:assert/strict";
import test from "node:test";
import { filterInstanceCwdFolders, findInstanceCwdFolderByPath, partitionInstanceCwdFolders, selectableInstanceCwdFolders } from "../src/apps/control-plane/shared/instanceCwdFolders.ts";

const folders = [
  { id: "project", name: "Project", path: "/workspace/project" },
  { id: "child", name: "", path: "/workspace/project/packages/client" },
  { id: "other", name: "Other", path: "/workspace/other" },
  { id: "project", name: "Duplicate", path: "/workspace/project" },
];

function instance(runtime, source) {
  return { runtime, source };
}

test("local runtime cwd selection exposes every registered node folder once", () => {
  const result = selectableInstanceCwdFolders(instance({ kind: "local" }, { type: "local-folder", path: "/workspace/project" }), folders);
  assert.deepEqual(result.map((folder) => folder.id), ["project", "child", "other"]);
  assert.equal(result[0].name, "Duplicate");
});

test("v0.0.84 managed local nodes only allow workspace cwd; current nodes and local binds allow projects", () => {
  const managed = { workspace: { mode: "persistent-volume" }, source: { type: "local-folder", path: "/workspace" } };
  for (const runtime of [{ kind: "local" }, { type: "local" }]) {
    assert.deepEqual(selectableInstanceCwdFolders({ ...managed, runtime }, folders), []);
    for (const mode of [undefined, "local-bind"]) {
      assert.deepEqual(selectableInstanceCwdFolders({ ...managed, runtime, workspace: { mode } }, folders).map((folder) => folder.id), ["project", "child", "other"]);
    }
  }
  assert.deepEqual(selectableInstanceCwdFolders({ ...managed, runtime: { kind: "docker" } }, folders), []);
});

test("container cwd selection stays inside the mounted local-folder source", () => {
  const result = selectableInstanceCwdFolders(instance({ kind: "docker" }, { type: "local-folder", path: "/workspace/project" }), folders);
  assert.deepEqual(result.map((folder) => folder.id), ["project", "child"]);
});

test("container cwd selection has no registered folder override for non-local sources", () => {
  const result = selectableInstanceCwdFolders(instance({ kind: "docker" }, { type: "git-repository", url: "https://example.test/project.git" }), folders);
  assert.deepEqual(result, []);
});

test("cwd folder search matches display names and paths", () => {
  assert.deepEqual(filterInstanceCwdFolders(folders, "client").map((folder) => folder.id), ["child"]);
  assert.deepEqual(filterInstanceCwdFolders(folders, "OTHER").map((folder) => folder.id), ["other"]);
});

test("cwd folder selection matches normalized paths across instances", () => {
  assert.equal(findInstanceCwdFolderByPath(folders, "/workspace/project/")?.id, "project");
  assert.equal(findInstanceCwdFolderByPath([
    { id: "windows", path: "C:\\Workspace\\Project" },
  ], "c:/workspace/project/")?.id, "windows");
  assert.equal(findInstanceCwdFolderByPath(folders, "/workspace/missing"), undefined);
});

test("built-in projects stay out of the user project list", () => {
  const { builtin, user } = partitionInstanceCwdFolders([
    { id: "user-a", path: "/workspace/a" },
    { id: "assistant", path: "/builtin/assistant", origin: "builtin" },
    { id: "user-b", path: "/workspace/b", origin: "user" },
  ]);
  assert.deepEqual(builtin.map((folder) => folder.id), ["assistant"]);
  assert.deepEqual(user.map((folder) => folder.id), ["user-a", "user-b"]);
});

test("folders without an origin are legacy records and stay user projects", () => {
  const { builtin, user } = partitionInstanceCwdFolders([{ id: "legacy", path: "/workspace/legacy" }]);
  assert.deepEqual(builtin, []);
  assert.deepEqual(user.map((folder) => folder.id), ["legacy"]);
});

test("related projects appear once in Story order and leave other groups in catalog order", () => {
  const catalog = [
    { id: "user-a", path: "/workspace/a" },
    { id: "linked-user", path: "/workspace/web" },
    { id: "builtin", path: "/builtin/default", origin: "builtin" },
    { id: "user-b", path: "/workspace/b" },
    { id: "linked-builtin", path: "/builtin/web", origin: "builtin" },
  ];
  const pinnedIds = ["missing", "linked-builtin", "linked-user", "linked-builtin"];
  const { pinned, builtin, user } = partitionInstanceCwdFolders(catalog, pinnedIds);
  assert.deepEqual(pinned.map((folder) => folder.id), ["linked-builtin", "linked-user"]);
  assert.deepEqual(builtin.map((folder) => folder.id), ["builtin"]);
  assert.deepEqual(user.map((folder) => folder.id), ["user-a", "user-b"]);

  const searchGroups = partitionInstanceCwdFolders(filterInstanceCwdFolders(catalog, "/workspace/"), pinnedIds);
  assert.deepEqual(searchGroups.pinned.map((folder) => folder.id), ["linked-user"]);
  assert.deepEqual(searchGroups.builtin, []);
  assert.deepEqual(searchGroups.user.map((folder) => folder.id), ["user-a", "user-b"]);
});

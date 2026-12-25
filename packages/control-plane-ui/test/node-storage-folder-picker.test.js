import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

import { useNodeStorageFolderPicker } from "../src/apps/control-plane/settings/useNodeStorageFolderPicker.ts";

const dialog = fs.readFileSync(new URL("../src/apps/control-plane/settings/NodeStorageFolderPickerDialog.vue", import.meta.url), "utf8");

function entry(name, path, children = []) {
  return { name, path, children };
}

function deferred() {
  let resolve;
  const promise = new Promise((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
}

function setup(overrides = {}) {
  const creates = [];
  let refreshes = 0;
  const picker = useNodeStorageFolderPicker({
    createFolder: async (nodeId, input) => {
      creates.push([nodeId, input]);
      return { id: "folder_1", nodeId, name: input.name, path: input.path };
    },
    errorText: (error) => error instanceof Error ? error.message : String(error),
    loadFolders: async () => [entry("workspace", "/workspace")],
    loadPage: async (_nodeId, { path }) => ({ path, version: "one", entries: path === "/workspace" ? [{ name: "project", path: "/workspace/project" }] : [] }),
    loadPlaces: async () => [{ kind: "home", name: "workspace", path: "/workspace" }, { kind: "root", name: "/", path: "/" }],
    refresh: async () => {
      refreshes += 1;
    },
    ...overrides,
  });
  return { creates, picker, refreshes: () => refreshes };
}

test("selection stays temporary until confirmation", async () => {
  const { creates, picker, refreshes } = setup();
  await picker.openForNode({ id: "node_remote", name: "Remote build host" });
  await picker.selectFolder(picker.rows.value[0]);

  assert.equal(picker.dialogOpen.value, true);
  assert.equal(picker.selectedPath.value, "/workspace/project");
  assert.deepEqual(creates, []);
  assert.equal(refreshes(), 0);

  assert.equal(await picker.confirm(), true);
  assert.deepEqual(creates, [["node_remote", { name: "project", path: "/workspace/project" }]]);
  assert.equal(refreshes(), 1);
  assert.equal(picker.dialogOpen.value, false);
  assert.equal(picker.selectedPath.value, "");
});

test("cancel resets temporary selection without persistence", async () => {
  const { creates, picker, refreshes } = setup();
  await picker.openForNode({ id: "node_local", name: "Local Node" });
  await picker.selectFolder(picker.rows.value[0]);
  picker.close();

  assert.deepEqual(creates, []);
  assert.equal(refreshes(), 0);
  assert.equal(picker.dialogOpen.value, false);
  assert.deepEqual(picker.rows.value, []);
  assert.equal(picker.selectedPath.value, "");
});

test("registration errors preserve selection and allow retry", async () => {
  let attempts = 0;
  const { picker, refreshes } = setup({
    createFolder: async (nodeId, input) => {
      attempts += 1;
      if (attempts === 1) throw new Error("folder already registered");
      return { id: "folder_1", nodeId, name: input.name, path: input.path };
    },
  });
  await picker.openForNode({ id: "node_remote", name: "Remote" });
  await picker.selectFolder(picker.rows.value[0]);

  assert.equal(await picker.confirm(), false);
  assert.equal(picker.dialogOpen.value, true);
  assert.equal(picker.selectedPath.value, "/workspace/project");
  assert.equal(picker.submitError.value, "folder already registered");
  assert.equal(refreshes(), 0);

  assert.equal(await picker.confirm(), true);
  assert.equal(attempts, 2);
  assert.equal(refreshes(), 1);
  assert.equal(picker.dialogOpen.value, false);
});

test("selection is separate from navigation and history, including selecting the current directory", async () => {
  const { picker } = setup();
  await picker.openForNode({ id: "node", name: "Node" });
  picker.selectFolder(picker.rows.value[0]);
  assert.equal(picker.currentPath.value, "/workspace");
  assert.equal(picker.selectedPath.value, "/workspace/project");
  picker.selectFolder();
  assert.equal(picker.selectedPath.value, "/workspace");
  await picker.navigateTo("/workspace/project");
  await picker.travel("back");
  assert.equal(picker.currentPath.value, "/workspace");
  await picker.travel("forward");
  assert.equal(picker.currentPath.value, "/workspace/project");
  await picker.goUp();
  assert.equal(picker.selectedPath.value, "/workspace");
});

test("pending, failed and superseded requests never submit a previous directory", async () => {
  const slow = deferred();
  const { picker, creates } = setup({ loadPage: async (_node, { path }) => {
    if (path === "/slow") return slow.promise;
    if (path === "/bad") throw new Error("denied");
    return { path, version: "one", entries: [] };
  } });
  await picker.openForNode({ id: "node", name: "Node" });
  const stale = picker.navigateTo("/slow");
  assert.equal(await picker.confirm(), false);
  await picker.navigateTo("/bad");
  slow.resolve({ path: "/slow", version: "old", entries: [] });
  await stale;
  assert.equal(picker.error.value, "denied");
  assert.equal(await picker.confirm(), false);
  assert.deepEqual(creates, []);
  await picker.refresh();
  assert.equal(picker.canConfirm.value, true);
});

test("pagination appends matching versions and reloads after changes", async () => {
  let version = "one";
  const { picker } = setup({ loadPage: async (_node, { path, offset = 0, search }) => ({
    path, version, nextOffset: offset + 1, entries: [{ name: search || version + offset, path: path + "/" + offset }],
  }) });
  await picker.openForNode({ id: "node", name: "Node" });
  await picker.readBranch("/workspace");
  assert.deepEqual(picker.rows.value.map(row => row.name), ["one0", "one1"]);
  version = "two";
  await picker.readBranch("/workspace");
  assert.deepEqual(picker.rows.value.map(row => row.name), ["two0"]);
  picker.setSearch("project");
  assert.equal(picker.canConfirm.value, false);
  await picker.refresh();
  assert.deepEqual(picker.rows.value.map(row => row.name), ["project"]);
});

test("late quick locations do not replace an explicitly entered path", async () => {
  const places = deferred();
  const { picker } = setup({ loadPlaces: () => places.promise });
  const opening = picker.openForNode({ id: "node", name: "Node" });
  await picker.navigateTo("/workspace/project");
  places.resolve([{ kind: "home", name: "workspace", path: "/workspace" }]);
  await opening;
  assert.equal(picker.selectedPath.value, "/workspace/project");
});

test("a stale open request cannot populate a reopened dialog for the same node", async () => {
  const firstPlaces = deferred();
  let placesCall = 0;
  const { picker } = setup({
    loadPlaces: () => ++placesCall === 1
      ? firstPlaces.promise
      : Promise.resolve([{ kind: "home", name: "current", path: "/workspace/project" }]),
  });
  const staleOpening = picker.openForNode({ id: "node_remote", name: "Remote" });
  assert.equal(picker.canConfirm.value, false);
  picker.close();
  await picker.openForNode({ id: "node_remote", name: "Remote" });

  firstPlaces.resolve([{ kind: "home", name: "stale", path: "/stale" }]);
  await staleOpening;

  assert.deepEqual(picker.places.value, [{ kind: "home", name: "current", path: "/workspace/project" }]);
  assert.equal(picker.currentPath.value, "/workspace/project");
});

test("node folder dialog shares file manager navigation and both layouts without runtime actions", () => {
  assert.match(dialog, /<FileManagerNavigation/);
  assert.match(dialog, /<FileManagerLayout v-model="layout" mode="select-directory"/);
  assert.match(dialog, /<RepositoryFileTree[\s\S]*select-directory/);
  assert.match(dialog, /@highlight="browser.selectFolder"/);
  assert.match(dialog, /@enter-directory="browser.navigateTo/);
  assert.doesNotMatch(dialog, /runtimeFile|createNodeLocalFolder|@rename/);
});

test("new instance selection only fills the path; native selection stays available", () => {
  const modal = fs.readFileSync(new URL("../src/apps/control-plane/NewInstanceModal.vue", import.meta.url), "utf8");
  const project = fs.readFileSync(new URL("../src/apps/control-plane/shared/ProjectFolderPicker.vue", import.meta.url), "utf8");
  assert.match(modal, /<ProjectFolderPicker[\s\S]*choose-only[\s\S]*@selected="setLocalFolderPath"/);
  assert.match(modal, /folderSelectionMode\.value === "node"[\s\S]*props\.chooseProjectFolder/);
  assert.match(project, /if \(props\.chooseOnly\) \{\s*emit\("selected", input\.path\);\s*return;\s*\}\s*const folder = await createOrReuseNodeLocalFolder/);
});

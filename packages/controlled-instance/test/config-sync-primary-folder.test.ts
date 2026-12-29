import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { listConfigSyncFolders, runConfigSync, runConfigSyncBatch } from "../src/web/config-sync.ts";

test("local config sync uses the primary project without changing the process workspace", (context) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "th-sync-project-"));
  const project = path.join(root, "project");
  const workspace = path.join(root, "workspace");
  const home = path.join(root, "home");
  const codex = path.join(home, ".codex");
  const previous = process.env;
  process.env = { ...previous, HOME: home, CODEX_HOME: codex, TASK_HANDOFF_WORKSPACE: workspace };
  context.after(() => {
    process.env = previous;
    fs.rmSync(root, { recursive: true, force: true });
  });
  for (const folder of [project, workspace, codex]) fs.mkdirSync(folder, { recursive: true });
  fs.mkdirSync(path.join(project, "backups"));
  fs.writeFileSync(path.join(codex, "AGENTS.md"), "exported");
  const options = { projectRoot: project };
  const request = { workspaceFolder: "backups", programIds: ["codex"] };
  const tree = listConfigSyncFolders(".", 1, options);
  runConfigSyncBatch({ ...request, direction: "export" }, options);
  const exported = (base: string) => path.join(base, "backups/codex/AGENTS.md");
  assert.deepEqual({ root: tree[0].name, project: fs.existsSync(exported(project)), workspace: fs.existsSync(exported(workspace)) },
    { root: "project", project: true, workspace: false });
  assert.equal(fs.readFileSync(exported(project), "utf8"), "exported");
  fs.writeFileSync(exported(project), "imported");
  runConfigSyncBatch({ ...request, direction: "import" }, options);
  assert.equal(fs.readFileSync(path.join(codex, "AGENTS.md"), "utf8"), "imported");
  const preset = path.join(project, ".task-handoff/configs/codex");
  fs.mkdirSync(preset, { recursive: true });
  fs.writeFileSync(path.join(preset, "AGENTS.md"), "startup");
  runConfigSync("import", "codex", undefined, options);
  assert.equal(fs.readFileSync(path.join(codex, "AGENTS.md"), "utf8"), "startup");
  assert.throws(() => listConfigSyncFolders("../workspace", 0, options), { code: "CONFIG_SYNC_FOLDER_INVALID" });
  fs.renameSync(project, path.join(root, "moved"));
  for (const direction of ["import", "export"] as const) {
    assert.throws(() => runConfigSyncBatch({ ...request, direction }, options), { code: "CONFIG_SYNC_PRIMARY_FOLDER_UNAVAILABLE" });
  }
  assert.equal(fs.existsSync(project), false);
  fs.symlinkSync(workspace, project, "junction");
  assert.throws(() => listConfigSyncFolders(".", 0, options), { code: "CONFIG_SYNC_PRIMARY_FOLDER_UNAVAILABLE" });
  assert.throws(() => runConfigSyncBatch({ ...request, direction: "export" }, options), { code: "CONFIG_SYNC_PRIMARY_FOLDER_UNAVAILABLE" });
  assert.deepEqual(fs.readdirSync(workspace), []);
  assert.equal(listConfigSyncFolders()[0].name, "workspace");
});

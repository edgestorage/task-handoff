import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { configSyncPresets, runConfigSync, runConfigSyncBatch } from "../src/web/config-sync.ts";

function withEnvironment(values: Record<string, string | undefined>) {
  const previous = new Map<string, string | undefined>();
  for (const [key, value] of Object.entries(values)) {
    previous.set(key, process.env[key]);
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  return () => {
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  };
}

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "task-handoff-config-sync-auth-"));
  const home = path.join(root, "home");
  const workspace = path.join(root, "workspace");
  const codexHome = path.join(home, ".codex-private");
  fs.mkdirSync(path.join(home, ".codex"), { recursive: true });
  fs.mkdirSync(codexHome, { recursive: true });
  fs.mkdirSync(workspace, { recursive: true });
  const localAuth = path.join(home, ".codex", "auth.json");
  const privateAuth = path.join(codexHome, "auth.json");
  const localMarker = "invalid-local-auth-marker";
  const privateMarker = "invalid-private-auth-marker";
  fs.writeFileSync(localAuth, localMarker, { mode: 0o600 });
  fs.writeFileSync(privateAuth, privateMarker, { mode: 0o600 });
  fs.writeFileSync(path.join(home, ".codex", "config.toml"), 'model = "local"\n');
  fs.writeFileSync(path.join(codexHome, "config.toml"), 'model = "private"\n');
  return { root, home, workspace, codexHome, localAuth, privateAuth, localMarker, privateMarker };
}

test("built-in Codex sync uses private CODEX_HOME and never includes auth material", (t) => {
  const state = fixture();
  t.after(() => fs.rmSync(state.root, { recursive: true, force: true }));
  t.after(withEnvironment({
    HOME: state.home,
    TASK_HANDOFF_WORKSPACE: state.workspace,
    CODEX_HOME: state.codexHome,
  }));

  const preset = configSyncPresets().find((candidate) => candidate.id === "codex");
  assert.ok(preset);
  assert.equal(preset.items.some((item) => item.id === "auth"), false);
  assert.equal(preset.items.find((item) => item.id === "config")?.containerPath, path.join(state.codexHome, "config.toml"));

  const exported = runConfigSync("export", "codex");
  assert.deepEqual(exported.items.map((item) => item.status), ["copied", "skipped_missing_source", "skipped_missing_source"]);
  const projectRoot = path.join(state.workspace, ".task-handoff", "configs", "codex");
  assert.equal(fs.readFileSync(path.join(projectRoot, "config.toml"), "utf8"), 'model = "private"\n');
  assert.equal(fs.existsSync(path.join(projectRoot, "auth.json")), false);
  assert.equal(JSON.stringify(exported).includes(state.localMarker), false);
  assert.equal(JSON.stringify(exported).includes(state.privateMarker), false);
  assert.equal(fs.readFileSync(state.localAuth, "utf8"), state.localMarker);
  assert.equal(fs.readFileSync(state.privateAuth, "utf8"), state.privateMarker);

  fs.writeFileSync(path.join(projectRoot, "auth.json"), "workspace-import-attempt");
  fs.writeFileSync(path.join(projectRoot, "config.toml"), 'model = "imported"\n');
  const imported = runConfigSync("import", "codex");
  assert.deepEqual(imported.items.map((item) => item.status), ["copied", "skipped_missing_source", "skipped_missing_source"]);
  assert.equal(fs.readFileSync(path.join(state.codexHome, "config.toml"), "utf8"), 'model = "imported"\n');
  assert.equal(fs.readFileSync(state.localAuth, "utf8"), state.localMarker);
  assert.equal(fs.readFileSync(state.privateAuth, "utf8"), state.privateMarker);
});

test("custom config sync skips and rejects protected Codex auth paths", (t) => {
  const state = fixture();
  t.after(() => fs.rmSync(state.root, { recursive: true, force: true }));
  t.after(withEnvironment({
    HOME: state.home,
    TASK_HANDOFF_WORKSPACE: state.workspace,
    CODEX_HOME: state.codexHome,
  }));

  const alias = path.join(state.home, "auth-alias.json");
  fs.linkSync(state.localAuth, alias);
  const exportPreset = {
    id: "custom-export",
    label: "Custom",
    projectRoot: ".task-handoff/configs/custom-export",
    items: [
      { id: "home", type: "dir" as const, projectPath: "home", containerPath: state.home },
      { id: "codex-home", type: "dir" as const, projectPath: "private-codex", containerPath: state.codexHome },
    ],
  };
  const exported = runConfigSync("export", "custom-export", exportPreset);
  assert.deepEqual(exported.items.map((item) => item.status), ["copied", "copied"]);
  const projectRoot = path.join(state.workspace, ".task-handoff", "configs", "custom-export");
  assert.equal(fs.existsSync(path.join(projectRoot, "home", ".codex", "auth.json")), false);
  assert.equal(fs.existsSync(path.join(projectRoot, "home", "auth-alias.json")), false);
  assert.equal(fs.existsSync(path.join(projectRoot, "private-codex", "auth.json")), false);
  assert.equal(JSON.stringify(exported).includes(state.localMarker), false);
  assert.equal(JSON.stringify(exported).includes(state.privateMarker), false);

  fs.mkdirSync(path.join(projectRoot, "home", ".codex"), { recursive: true });
  fs.writeFileSync(path.join(projectRoot, "home", ".codex", "auth.json"), "import-local-attempt");
  fs.writeFileSync(path.join(projectRoot, "private-codex", "auth.json"), "import-private-attempt");
  fs.writeFileSync(path.join(projectRoot, "home", ".codex", "config.toml"), 'model = "imported"\n');
  const importPreset = {
    ...exportPreset,
    id: "custom-import",
    items: exportPreset.items.map((item) => ({ ...item, projectPath: item.projectPath })),
  };
  const imported = runConfigSync("import", "custom-import", importPreset);
  assert.deepEqual(imported.items.map((item) => item.status), ["copied", "copied"]);
  assert.equal(fs.readFileSync(state.localAuth, "utf8"), state.localMarker);
  assert.equal(fs.readFileSync(state.privateAuth, "utf8"), state.privateMarker);
  assert.equal(fs.readFileSync(path.join(state.home, ".codex", "config.toml"), "utf8"), 'model = "imported"\n');

  const direct = runConfigSync("import", "direct", {
    id: "direct",
    label: "Direct",
    projectRoot: ".task-handoff/configs/custom-export",
    items: [{
      id: "auth",
      type: "file",
      projectPath: "private-codex/auth.json",
      containerPath: state.privateAuth,
    }],
  });
  assert.equal(direct.items[0].status, "failed");
  assert.equal("error" in direct.items[0] ? direct.items[0].error : undefined, "Config sync does not copy protected Codex authentication material.");
  assert.equal(fs.readFileSync(state.privateAuth, "utf8"), state.privateMarker);
});

test("local private Codex home under the instance data dir is a permitted sync target", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "task-handoff-config-sync-local-data-"));
  const home = path.join(root, "home");
  const workspace = path.join(root, "workspace");
  const dataDir = path.join(root, "data");
  const codexHome = path.join(dataDir, "local-instances", "inst_local", "configs", "codex");
  const privateAuth = path.join(codexHome, "auth.json");
  const privateMarker = "invalid-local-private-auth-marker";
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(workspace, { recursive: true });
  fs.mkdirSync(codexHome, { recursive: true, mode: 0o700 });
  fs.writeFileSync(privateAuth, privateMarker, { mode: 0o600 });
  fs.writeFileSync(path.join(codexHome, "config.toml"), 'model = "private-local"\n', { mode: 0o600 });
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  t.after(withEnvironment({
    HOME: home,
    TASK_HANDOFF_WORKSPACE: workspace,
    TASK_HANDOFF_DATA_DIR: dataDir,
    CODEX_HOME: codexHome,
  }));

  const exported = runConfigSync("export", "codex");
  assert.deepEqual(exported.items.map((item) => item.status), ["copied", "skipped_missing_source", "skipped_missing_source"]);
  const projectRoot = path.join(workspace, ".task-handoff", "configs", "codex");
  assert.equal(fs.readFileSync(path.join(projectRoot, "config.toml"), "utf8"), 'model = "private-local"\n');
  assert.equal(fs.existsSync(path.join(projectRoot, "auth.json")), false);
  assert.equal(JSON.stringify(exported).includes(privateMarker), false);

  const directAuth = runConfigSync("import", "private-auth", {
    id: "private-auth",
    label: "Private auth",
    projectRoot: ".task-handoff/configs/codex",
    items: [{
      id: "auth",
      type: "file",
      projectPath: "auth.json",
      containerPath: privateAuth,
    }],
  });
  assert.equal(directAuth.items[0].status, "failed");
  assert.equal("error" in directAuth.items[0] ? directAuth.items[0].error : undefined, "Config sync does not copy protected Codex authentication material.");
  assert.equal(fs.readFileSync(privateAuth, "utf8"), privateMarker);
  assert.equal(JSON.stringify(directAuth).includes(privateMarker), false);
});

test("batch config sync omits workspace auth attempts and never overwrites active auth", (t) => {
  const state = fixture();
  t.after(() => fs.rmSync(state.root, { recursive: true, force: true }));
  t.after(withEnvironment({
    HOME: state.home,
    TASK_HANDOFF_WORKSPACE: state.workspace,
    CODEX_HOME: state.codexHome,
  }));
  const workspaceMarker = "invalid-workspace-auth-marker";
  const workspaceConfigRoot = path.join(state.workspace, ".task-handoff", "configs", "codex");
  fs.mkdirSync(workspaceConfigRoot, { recursive: true });
  fs.writeFileSync(path.join(workspaceConfigRoot, "auth.json"), workspaceMarker, { mode: 0o600 });
  fs.writeFileSync(path.join(workspaceConfigRoot, "config.toml"), 'model = "workspace-only"\n', { mode: 0o600 });

  const batchImport = runConfigSyncBatch({ direction: "import", programIds: ["codex"], workspaceFolder: ".task-handoff/configs" });
  const importJson = JSON.stringify(batchImport);
  assert.equal(importJson.includes(workspaceMarker), false);
  assert.equal(importJson.includes(state.localMarker), false);
  assert.equal(importJson.includes(state.privateMarker), false);
  assert.equal(fs.readFileSync(path.join(state.codexHome, "config.toml"), "utf8"), 'model = "workspace-only"\n');
  assert.equal(fs.readFileSync(path.join(state.codexHome, "auth.json"), "utf8"), state.privateMarker);
  assert.equal(fs.readFileSync(state.localAuth, "utf8"), state.localMarker);
  assert.equal(fs.readFileSync(state.privateAuth, "utf8"), state.privateMarker);

  const batchExport = runConfigSyncBatch({ direction: "export", programIds: ["codex"], workspaceFolder: "snapshots" });
  const exportJson = JSON.stringify(batchExport);
  assert.equal(exportJson.includes(workspaceMarker), false);
  assert.equal(exportJson.includes(state.localMarker), false);
  assert.equal(exportJson.includes(state.privateMarker), false);
  assert.equal(fs.existsSync(path.join(state.workspace, "snapshots", "codex", "auth.json")), false);
  assert.equal(fs.existsSync(path.join(state.workspace, "snapshots", "codex", "config.toml")), true);
});

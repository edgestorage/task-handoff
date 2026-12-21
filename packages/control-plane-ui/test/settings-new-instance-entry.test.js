import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (relative) => fs.readFileSync(path.join(root, relative), "utf8");

test("instance management opens the shared create-instance flow from its header and empty state", () => {
  const section = read("src/apps/control-plane/settings/InstanceSettingsSection.vue");
  const settings = read("src/apps/control-plane/settings/SettingsModal.vue");
  const workbench = read("src/apps/control-plane/ControlPlaneWorkbench.vue");

  assert.match(section, /<header class="instance-directory-page-head">[\s\S]*?@click="emit\('newInstance'\)"[\s\S]*?t\("instances\.list\.new"\)/);
  assert.match(section, /instance-directory-empty-state[\s\S]*?<Button v-else size="sm" @click="emit\('newInstance'\)">/);
  assert.match(section, /newInstance: \[\]/);
  assert.match(settings, /@new-instance="emit\('newInstance'\)"/);
  assert.match(settings, /newInstance: \[\]/);
  assert.match(workbench, /<SettingsModal[\s\S]*?@new-instance="newInstanceOpen = true"/);
  assert.match(workbench, /<NewInstanceModal v-if="!standaloneMode && newInstanceOpen"/);
  assert.match(workbench, /function handleInstanceCreated\(instance: InstanceBoardItem\) \{\s*activeInstanceId\.value = instance\.id;\s*if \(settingsMode\.value\) closeSettings\(\);/);
});

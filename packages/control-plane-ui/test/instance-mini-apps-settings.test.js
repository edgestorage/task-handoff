import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (relative) => fs.readFileSync(path.join(root, relative), "utf8");

test("instance settings exposes mini-app management only for the enabled capability", () => {
  const dialog = read("src/apps/control-plane/instance-settings/InstanceSettingsDialog.vue");
  assert.match(dialog, /isFeatureEnabled\("miniApps"\)/);
  assert.match(dialog, /supportsControlledInstanceMiniApps\(props\.instance\?\.capabilities\)/);
  assert.match(dialog, /<TabsTrigger v-if="miniAppsVisible" value="mini-apps">/);
  assert.match(dialog, /<TabsContent v-if="miniAppsVisible" value="mini-apps"/);
  assert.match(dialog, /<InstanceMiniAppsSettingsSection/);
  assert.match(dialog, /:snapshot="miniAppSnapshot"/);
  assert.match(dialog, /:refresh="refreshMiniApps"/);
  assert.match(dialog, /:update-settings="updateMiniAppSettings"/);
  assert.match(dialog, /@open-app="emit\('open-mini-app', instance\.id, \$event\)"/);
});

test("mini-app management covers the authoritative lifecycle and refreshes snapshots after mutations", () => {
  const section = read("src/apps/control-plane/instance-settings/InstanceMiniAppsSettingsSection.vue");
  assert.match(section, /sharedControlPlaneClient\.miniApps\.update/);
  assert.match(section, /sharedControlPlaneClient\.miniApps\.archive/);
  assert.match(section, /sharedControlPlaneClient\.miniApps\.restore/);
  assert.match(section, /sharedControlPlaneClient\.miniApps\.remove/);
  assert.match(section, /await props\.refresh\(props\.instance\.id\)/);
  assert.match(section, /expectedRevision: app\.revision/);
  assert.match(section, /projectPath: updateDraft\.projectPath\.trim\(\)/);
  assert.match(section, /<AlertDialog/);
  assert.match(section, /miniAppsDeleteDescription/);
});

test("instance settings does not expose a manual mini-app creation flow", () => {
  const section = read("src/apps/control-plane/instance-settings/InstanceMiniAppsSettingsSection.vue");
  assert.doesNotMatch(section, /miniAppsAdd|miniAppsCreate|createMiniApp|createDraft/);
  assert.match(section, /sharedControlPlaneClient\.miniApps\.update/);
  assert.match(section, /miniAppsProjectPath/);
  assert.doesNotMatch(section, /miniAppsFrontendPath|miniAppsBackendPath/);
  assert.doesNotMatch(section, /type="file"|FormData|FileReader/);
});

test("the workbench forwards mini-app opening from settings into the instance workspace", () => {
  const workbench = read("src/apps/control-plane/ControlPlaneWorkbench.vue");
  assert.match(workbench, /:mini-app-snapshot="instanceSettingsId \? miniAppCatalog\.snapshots\[instanceSettingsId\] : undefined"/);
  assert.match(workbench, /:refresh-mini-apps="miniAppCatalog\.refresh"/);
  assert.match(workbench, /@open-mini-app="openMiniAppFromSettings"/);
  assert.match(workbench, /async function openMiniAppFromSettings\(instanceId: string, appId: string\)/);
  assert.match(workbench, /instanceSettingsOpen\.value = false;[\s\S]*await nextTick\(\);[\s\S]*await launchBoardSelectedApp\(instance, appId\)/);
});

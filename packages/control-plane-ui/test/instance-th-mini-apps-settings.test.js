import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (relative) => fs.readFileSync(path.join(root, relative), "utf8");

test("instance settings exposes th-mini-app management only for the enabled capability", () => {
  const dialog = read("src/apps/control-plane/instance-settings/InstanceSettingsDialog.vue");
  assert.match(dialog, /isFeatureEnabled\("thMiniApps"\)/);
  assert.match(dialog, /supportsControlledInstanceThMiniApps\(props\.instance\?\.capabilities\)/);
  assert.match(dialog, /<TabsTrigger v-if="thMiniAppsVisible" value="th-mini-apps">/);
  assert.match(dialog, /<TabsContent v-if="thMiniAppsVisible" value="th-mini-apps"/);
  assert.match(dialog, /<InstanceThMiniAppsSettingsSection/);
  assert.match(dialog, /:snapshot="thMiniAppSnapshot"/);
  assert.match(dialog, /:refresh="refreshThMiniApps"/);
  assert.match(dialog, /:update-settings="updateThMiniAppSettings"/);
  assert.match(dialog, /@open-app="requestOpenThMiniApp\(\$event\)"/);
});

test("th-mini-app management shares the catalog lifecycle and keeps explicit refresh and package updates", () => {
  const section = read("src/apps/control-plane/instance-settings/InstanceThMiniAppsSettingsSection.vue");
  const card = read("src/apps/control-plane/shared/ThMiniAppCard.vue");
  assert.match(section, /sharedControlPlaneClient\.thMiniApps\.update/);
  assert.match(section, /<ThMiniAppCard [^>]*management[^>]*@update-package="beginUpdate\(app\)"/);
  assert.match(card, /await api\.archive\(instanceId, id\)/);
  assert.match(card, /await api\.restore\(instanceId, id\)/);
  assert.match(card, /await api\.remove\(instanceId, id\)/);
  assert.match(section, /await props\.refresh\(props\.instance\.id\)/);
  assert.match(section, /expectedRevision: app\.revision/);
  assert.match(section, /projectPath: updateDraft\.projectPath\.trim\(\)/);
  assert.match(section, /<AlertDialog/);
  assert.match(card, /miniRemoveWarning/);
});

test("instance settings does not expose a manual th-mini-app creation flow", () => {
  const section = read("src/apps/control-plane/instance-settings/InstanceThMiniAppsSettingsSection.vue");
  assert.doesNotMatch(section, /thMiniAppsAdd|thMiniAppsCreate|createThMiniApp|createDraft/);
  assert.match(section, /sharedControlPlaneClient\.thMiniApps\.update/);
  assert.match(section, /thMiniAppsProjectPath/);
  assert.doesNotMatch(section, /thMiniAppsFrontendPath|thMiniAppsBackendPath/);
  assert.doesNotMatch(section, /type="file"|FormData|FileReader/);
});

test("th-mini-app policy and update path drafts report unsaved changes", () => {
  const section = read("src/apps/control-plane/instance-settings/InstanceThMiniAppsSettingsSection.vue");
  const dialog = read("src/apps/control-plane/instance-settings/InstanceSettingsDialog.vue");
  assert.match(section, /const dirty = defineModel<boolean>\("dirty", \{ default: false \}\);/);
  assert.match(section, /const draftDirty = computed\(\(\) => settingsDirty\.value \|\| Boolean\(updateDraft\.projectPath\.trim\(\)\)\)/);
  assert.match(section, /watch\(draftDirty, \(value\) => \{ dirty\.value = value; \}, \{ immediate: true \}\);/);
  assert.match(dialog, /v-model:dirty="thMiniAppsDirty"/);
});

test("the workbench forwards th-mini-app opening from settings into the instance workspace", () => {
  const workbench = read("src/apps/control-plane/ControlPlaneWorkbench.vue");
  assert.match(workbench, /:th-mini-app-snapshot="instanceSettingsId \? thMiniAppCatalog\.snapshots\[instanceSettingsId\] : undefined"/);
  assert.match(workbench, /:refresh-th-mini-apps="thMiniAppCatalog\.refresh"/);
  assert.match(workbench, /@open-th-mini-app="openThMiniAppFromSettings"/);
  assert.match(workbench, /async function openThMiniAppFromSettings\(instanceId: string, appId: string, aiSessionId\?: string\)/);
  assert.match(workbench, /instanceSettingsOpen\.value = false;[\s\S]*await nextTick\(\);[\s\S]*await launchBoardSelectedApp\(instance, appId, undefined, aiSessionId \? \{ aiSessionId \} : undefined\)/);
});

import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

const workbench = fs.readFileSync(new URL("../src/apps/control-plane/ControlPlaneWorkbench.vue", import.meta.url), "utf8");
const appearanceSettings = fs.readFileSync(new URL("../src/apps/control-plane/settings/AppearanceSettingsSection.vue", import.meta.url), "utf8");

test("the update indicator opens the update center and keeps details in a tooltip", () => {
  assert.match(workbench, /<TooltipProvider v-if="updateIndicatorVisible" :delay-duration="120">/);
  assert.match(workbench, /class="control-plane-icon-button update-indicator"[\s\S]*?@click="openUpdateCenter\(\$event, updatesIndicator\.targetId\)"/);
  assert.match(workbench, /<TooltipContent side="bottom" :side-offset="8">\{\{ updateIndicatorLabel \}\}<\/TooltipContent>/);
  assert.match(workbench, /useUpdateReadState\(\{[\s\S]*?summary: updateCenter\.summary,[\s\S]*?open: updateCenter\.open/);
  assert.match(workbench, /updateIndicatorDisplay\(updatesIndicator\.value, updateReadState\.unreadAvailable\.value\)/);
  assert.match(workbench, /const updateIndicatorVisible = computed\(\(\) => indicatorDisplay\.value\.visible\)/);
  assert.match(workbench, /const updateIndicatorDotVisible = computed\(\(\) => indicatorDisplay\.value\.dot\)/);
  assert.match(workbench, /<span v-else-if="updateIndicatorDotVisible" class="update-indicator-dot"/);
  assert.doesNotMatch(workbench, /<span>\{\{ t\("settings\.appearance\.updateAvailableVersion"/);
});

test("the global manual refresh entry is hidden without removing refresh behavior", () => {
  assert.match(workbench, /const showManualRefresh = false;/);
  assert.match(workbench, /<Button v-if="showManualRefresh"[^>]*:disabled="refreshing" @click="refresh">/);
  assert.match(workbench, /async function refresh\(\)/);
  assert.match(workbench, /@completed="refresh"/);
});

test("desktop update settings expose a default-on silent download toggle", () => {
  assert.match(appearanceSettings, /desktopUpdateState\?\.silentDownload !== false/);
  assert.match(appearanceSettings, /:model-value="desktopSilentDownloadEnabled"/);
  assert.match(appearanceSettings, /@update:model-value="emit\('update:desktopSilentDownload', \$event === true\)"/);
  assert.match(appearanceSettings, /settings\.appearance\.silentDownloadDescription/);
});

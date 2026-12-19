import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { createAiSessionListController } from "../src/apps/control-plane/instance-detail/aiSessionList.ts";

const read = (relativePath) => fs.readFileSync(new URL(`../src/${relativePath}`, import.meta.url), "utf8");
const workbench = read("apps/control-plane/ControlPlaneWorkbench.vue");
const workbenchStyles = read("apps/control-plane/ControlPlaneWorkbench.css");
const aiSessionPanel = read("apps/control-plane/instance-detail/AiSessionPanel.vue");
const aiSessionPanelCss = read("apps/control-plane/instance-detail/AiSessionPanel.css");

test("AI session list controller toggles wide collapse and compact overlay independently", () => {
  const controller = createAiSessionListController();
  assert.equal(controller.visible.value, true);

  controller.toggle();
  assert.equal(controller.collapsed.value, true);
  assert.equal(controller.visible.value, false);

  controller.compact.value = true;
  assert.equal(controller.visible.value, false);
  controller.toggle();
  assert.equal(controller.overlayOpen.value, true);
  assert.equal(controller.visible.value, true);
  assert.equal(controller.collapsed.value, true);
});

test("main and standalone titlebars own the shared AI session list toggle", () => {
  assert.match(workbench, /v-else-if="showNativeWindowControlSpace"[\s\S]*?macos-native-window-control-space[\s\S]*?<TooltipProvider v-if="aiSessionListToggleVisible"[\s\S]*?class="ai-session-list-toggle"[\s\S]*?@click\.stop="toggleAiSessionList"[\s\S]*?<div v-if="settingsMode"/);
  assert.match(workbench, /<template #context>\s*<TooltipProvider v-if="aiSessionListToggleVisible"[\s\S]*?class="ai-session-list-toggle"[\s\S]*?@click\.stop="toggleAiSessionList"[\s\S]*?<PanelLeftClose v-if="aiSessionListVisible"[\s\S]*?<PanelLeftOpen v-else[\s\S]*?<div v-if="storyMode \|\| agentMode"/);
  assert.match(workbench, /<AiSessionListScope\s+v-else-if="instanceViewMode && !settingsMode && !workbenchLoadingOverlayVisible"[\s\S]*?:controller="aiSessionList"[\s\S]*?<InstanceDetail/);
  assert.doesNotMatch(workbench, /:controller="aiSessionList"\s*:enabled=/);
  assert.match(workbench, /const aiSessionListToggleVisible = computed\(\(\) => instanceViewMode\.value\s*&& !settingsMode\.value\s*&& activeSession\.value\?\.kind === "ai"\s*&& Boolean\(activeInstanceWithAiSessions\.value\)\);/);
  assert.doesNotMatch(workbench, /:class="\{ active: aiSessionListVisible \}"/);
  assert.doesNotMatch(workbenchStyles, /\.ai-session-list-toggle\.active/);
});

test("AI session panel consumes the shared controller while retaining the detail fallback only without one", () => {
  assert.match(aiSessionPanel, /const aiSessionListController = inject\(aiSessionListKey, undefined\);/);
  assert.match(aiSessionPanel, /const sessionListOverlayOpen = aiSessionListController\?\.overlayOpen \?\? ref\(false\);/);
  assert.match(aiSessionPanel, /const sessionListCollapsed = computed\(\(\) => !compactAiSessionLayout\.value && aiSessionListController\?\.collapsed\.value === true\);/);
  assert.match(aiSessionPanel, /if \(aiSessionListController\) aiSessionListController\.compact\.value = compact;/);
  assert.match(aiSessionPanel, /onBeforeUnmount\(\(\) => \{\s*if \(aiSessionListController\) aiSessionListController\.overlayOpen\.value = false;\s*\}\);/);
  assert.match(aiSessionPanel, /'list-collapsed': sessionListCollapsed/);
  assert.match(aiSessionPanel, /v-if="!creationOnly && !detailOnly && !sessionListCollapsed"/);
  assert.match(aiSessionPanel, /v-if="!creationOnly && !detailOnly && !aiSessionListController"[\s\S]*?class="session-ai-mobile-list-button"/);
  assert.match(aiSessionPanel, /'has-detail-list-button': !creationOnly && !detailOnly && !aiSessionListController/);
  assert.match(aiSessionPanelCss, /\.session-ai-panel\.has-detail-list-button \.session-ai-detail-content > header/);
  assert.match(aiSessionPanelCss, /\.session-ai-workspace\.list-collapsed \{\s*grid-template-columns: minmax\(0, 1fr\);/);
});

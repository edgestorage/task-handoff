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

  controller.updateWidth(600);
  assert.equal(controller.visible.value, false);
  controller.toggle();
  assert.equal(controller.drawerOpen.value, true);
  assert.equal(controller.visible.value, true);
  assert.equal(controller.collapsed.value, true);
  controller.updateWidth(1000);
  assert.equal(controller.visible.value, false);
  controller.updateWidth(600);
  assert.equal(controller.visible.value, false);
});

test("an inline AI session list floats through selections until explicitly dismissed", () => {
  const controller = createAiSessionListController();
  controller.updateWidth(1000);
  controller.updateWidth(920);
  assert.equal(controller.floating.value, true);
  assert.equal(controller.visible.value, true);
  assert.equal(controller.drawerOpen.value, false);
  controller.drawerOpen.value = false;
  controller.updateWidth(520);
  controller.drawerOpen.value = false;
  assert.equal(controller.floating.value, true);
  controller.dismiss();
  controller.updateWidth(0);
  controller.updateWidth(550);
  assert.equal(controller.visible.value, false);
  controller.updateWidth(921);
  assert.equal(controller.visible.value, true);
  assert.equal(controller.compact.value, false);
  controller.updateWidth(600);
  controller.toggle();
  assert.equal(controller.visible.value, false);
  assert.equal(controller.collapsed.value, false);
});

test("first narrow measurement and remount keep the manual AI session drawer closed", () => {
  const controller = createAiSessionListController();
  controller.updateWidth(0);
  controller.updateWidth(520);
  assert.equal(controller.visible.value, false);
  controller.toggle();
  assert.equal(controller.drawerOpen.value, true);
  controller.drawerOpen.value = false;
  assert.equal(controller.visible.value, false);
  controller.updateWidth(1000);
  controller.resetLayout();
  controller.updateWidth(520);
  assert.equal(controller.visible.value, false);
});

test("main and standalone titlebars own the shared AI session list toggle", () => {
  assert.match(workbench, /v-else-if="showNativeWindowControlSpace"[\s\S]*?macos-native-window-control-space[\s\S]*?<TooltipProvider v-if="aiSessionListToggleVisible"[\s\S]*?class="ai-session-list-toggle"[\s\S]*?@click\.stop="toggleAiSessionList"[\s\S]*?<div v-if="settingsMode"/);
  assert.match(workbench, /<template #context>\s*<TooltipProvider v-if="aiSessionListToggleVisible"[\s\S]*?class="ai-session-list-toggle"[\s\S]*?@click\.stop="toggleAiSessionList"[\s\S]*?<PanelLeftClose v-if="aiSessionListVisible"[\s\S]*?<PanelLeftOpen v-else[\s\S]*?<div v-if="storyMode \|\| agentMode"/);
  assert.match(workbench, /<AiSessionListScope\s+v-else-if="instanceViewMode && !settingsMode && !workbenchLoadingOverlayVisible"[\s\S]*?:controller="aiSessionList"[\s\S]*?<InstanceDetail/);
  assert.doesNotMatch(workbench, /:controller="aiSessionList"\s*:enabled=/);
  assert.match(workbench, /const aiSessionListToggleVisible = computed\(\(\) => instanceViewMode\.value\s*&& !settingsMode\.value\s*&& \(activeSession\.value\?\.kind === "ai" \|\| Boolean\(homeAppKey\.value\)\)\s*&& Boolean\(activeInstanceWithAiSessions\.value\)\);/);
  assert.match(workbench, /if \(homeAppKey\.value\) homeDock\.drawerOpen\.value = !homeDock\.drawerOpen\.value;\s*else aiSessionList\.toggle\(\)/);
  assert.doesNotMatch(workbench, /:class="\{ active: aiSessionListVisible \}"/);
  assert.doesNotMatch(workbenchStyles, /\.ai-session-list-toggle\.active/);
});

test("AI session panel consumes the shared controller while retaining the detail fallback only without one", () => {
  assert.match(aiSessionPanel, /const aiSessionListController = inject\(aiSessionListKey, undefined\);/);
  assert.match(aiSessionPanel, /const sessionListOverlayOpen = aiSessionListController\?\.drawerOpen \?\? ref\(false\);/);
  assert.match(aiSessionPanel, /watch\(panelBounds.width, aiSessionListController.updateWidth, \{ immediate: true \}\)/);
  assert.match(aiSessionPanel, /onBeforeUnmount\(aiSessionListController.resetLayout\)/);
  assert.match(aiSessionPanel, /'session-ai-sidebar-floating': sessionListFloating/);
  assert.match(aiSessionPanel, /class="session-ai-detail"[^>]*@click\.capture="aiSessionListController\?\.dismiss\(\)"/);
  assert.match(aiSessionPanel, /if \(!sessionListFloating.value\) composerEl.value\?\.focus\(\)/);
  assert.match(aiSessionPanelCss, /\.session-ai-sidebar-floating \{\s*position: absolute;/);
  assert.match(aiSessionPanel, /'list-collapsed': sessionListCollapsed/);
  assert.match(aiSessionPanel, /v-if="!creationOnly && !detailOnly && !sessionListCollapsed && !dockHistoryDetail"/);
  assert.match(aiSessionPanel, /v-if="!dockList && !creationOnly && !detailOnly && !aiSessionListController"[\s\S]*?class="session-ai-mobile-list-button"/);
  assert.match(aiSessionPanel, /'has-detail-list-button': !dockList && !creationOnly && !detailOnly && !aiSessionListController/);
  assert.match(aiSessionPanelCss, /\.session-ai-panel\.has-detail-list-button \.session-ai-detail-content > header/);
  assert.match(aiSessionPanelCss, /\.session-ai-workspace\.list-collapsed \{\s*grid-template-columns: minmax\(0, 1fr\);/);
});

test("App drawer reuses the home sidebar without mounting a second conversation or marking it read", () => {
  assert.match(workbench, /<Sheet v-model:open="homeDock\.drawerOpen\.value">[\s\S]*?<AiSessionPanel\s+:key="homeAppKey"\s+dock-list[\s\S]*?@create-dock-session="createHomeDockSession"\s+@select-ai-session="selectHomeDrawerSession"/);
  assert.match(aiSessionPanel, /const selectedSession = computed\(\(\) => props\.dockList \? undefined : props\.selectedAiSession/);
  assert.match(aiSessionPanel, /if \(props\.dockList\) \{\s*emit\("createDockSession", \{ storyId, cwdFolderId, agent \}\);\s*return;/);
  assert.match(aiSessionPanel, /historyMode && \(!dockList \|\| dockHistoryDetail\)/);
});

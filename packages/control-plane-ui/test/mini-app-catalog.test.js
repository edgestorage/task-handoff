import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import {
  compareMiniAppsForLaunch,
  hasMoreMiniApps,
  recentMiniApps,
  RECENT_MINI_APP_LIMIT,
} from "../src/apps/control-plane/shared/miniAppLaunch.ts";

function read(path) {
  return fs.readFileSync(new URL(`../src/apps/control-plane/${path}`, import.meta.url), "utf8");
}

function app(id, lastOpenedAt, updatedAt = "2026-11-20T00:00:00.000Z") {
  return { id, lastOpenedAt, updatedAt };
}

test("mini app launch ordering shows the five most recently opened apps first", () => {
  const apps = [
    app("oldest", "2026-11-22T10:00:00.000Z"),
    app("newest", "2026-11-27T10:00:00.000Z"),
    app("third", "2026-11-25T10:00:00.000Z"),
    app("second", "2026-11-26T10:00:00.000Z"),
    app("fifth", "2026-11-23T10:00:00.000Z"),
    app("fourth", "2026-11-24T10:00:00.000Z"),
  ];

  assert.equal(RECENT_MINI_APP_LIMIT, 5);
  assert.deepEqual(recentMiniApps(apps).map((entry) => entry.id), ["newest", "second", "third", "fourth", "fifth"]);
  assert.equal(hasMoreMiniApps(apps), true);
  assert.equal(hasMoreMiniApps(apps.slice(0, 5)), false);
  assert.equal(apps[0].id, "oldest");
});

test("never-opened mini apps follow opened apps and fall back to catalog update order", () => {
  const apps = [
    app("unopened-old", undefined, "2026-11-20T10:00:00.000Z"),
    app("opened", "2026-11-01T10:00:00.000Z"),
    app("unopened-new", undefined, "2026-11-28T10:00:00.000Z"),
  ];

  assert.deepEqual([...apps].sort(compareMiniAppsForLaunch).map((entry) => entry.id), ["opened", "unopened-new", "unopened-old"]);
});

test("all launch menus render only recent mini apps and expose the catalog action", () => {
  const menu = read("shared/AppLaunchMenuItems.vue");
  const catalog = read("shared/MiniAppsCatalog.vue");
  assert.match(menu, /v-for="app in recentMiniAppItems"/);
  assert.match(menu, /v-if="hasMoreMiniAppItems"[\s\S]*@select="\$emit\('more-mini-apps'\)"/);
  assert.match(menu, /recentMiniApps\(props\.miniApps \|\| \[\]\)/);
  assert.match(menu, /hasMoreMiniApps\(props\.miniApps \|\| \[\]\)/);
  assert.match(catalog, /<ScrollArea[\s\S]*v-for="app in orderedApps"/);
  assert.match(catalog, /@click="\$emit\('open', app\.id\)"/);
  assert.match(catalog, /compareMiniAppsForLaunch/);
});

test("instance detail opens a singleton mini app catalog tab from its launch menu", () => {
  const preview = read("instance-detail/SessionPreview.vue");
  const pane = read("instance-detail/SessionPaneContent.vue");
  const sessions = read("instance-detail/useActiveInstanceSessions.ts");
  const instanceDetail = read("instance-detail/InstanceDetail.vue");
  const workbench = fs.readFileSync(new URL("../src/apps/control-plane/ControlPlaneWorkbench.vue", import.meta.url), "utf8");

  assert.match(preview, /@more-mini-apps="openMiniAppsCatalog"/);
  assert.match(preview, /function openMiniAppsCatalog\(\)[\s\S]*emit\("update:appLaunchMenuOpen", false\)[\s\S]*emit\("openMiniAppsCatalog"\)/);
  assert.match(instanceDetail, /@open-mini-apps-catalog="\$emit\('openMiniAppsCatalog'\)"/);
  assert.match(workbench, /@open-mini-apps-catalog="openActiveMiniAppsCatalog"/);
  assert.match(workbench, /function openActiveMiniAppsCatalog\(\)[\s\S]*openMiniAppsTab\(activeInstanceId\.value\)/);

  assert.match(sessions, /const miniAppCatalogSessionTabs = reactive<Record<string, SessionTab>>\(\{\}\)/);
  assert.match(sessions, /function openMiniAppsTab\(instanceId: string\)[\s\S]*const key = `mini-app-catalog:\$\{instanceId\}`[\s\S]*kind: "mini-app-catalog"/);
  assert.match(sessions, /session\.kind === "mini-app-catalog"[\s\S]*delete miniAppCatalogSessionTabs\[instance\.id\]/);
  assert.match(pane, /<MiniAppsCatalog[\s\S]*v-else-if="session\?\.kind === 'mini-app-catalog'"[\s\S]*:apps="miniApps"[\s\S]*@open="\(appId\) => \$emit\('launchApp', instance, appId\)"/);
});

test("Story and Board open the same all-mini-apps catalog surface", () => {
  const sidebar = read("story/StoryResourceSidebar.vue");
  const board = read("board/InstanceBoardView.vue");
  const workbench = fs.readFileSync(new URL("../src/apps/control-plane/ControlPlaneWorkbench.vue", import.meta.url), "utf8");

  assert.match(sidebar, /@more-mini-apps="openMiniAppsCatalog"/);
  assert.match(sidebar, /<MiniAppsCatalog[\s\S]*v-else-if="activeResource\?\.kind === 'mini-app-catalog'"[\s\S]*@open="openCatalogMiniApp"/);
  assert.match(sidebar, /openMiniApps: \[instanceId: string, aiSessionId: string\]/);
  assert.match(workbench, /@open-mini-apps="openStoryMiniAppsResource"/);
  assert.match(workbench, /function openStoryMiniAppsResource\(instanceId: string, aiSessionId: string\)[\s\S]*openMiniAppCatalog\(instanceId, aiSessionId\)/);
  assert.match(board, /@more-mini-apps="openBoardMiniApps\(instance\)"/);
  assert.match(board, /function openBoardMiniApps\(instance: InstanceBoardItem\)[\s\S]*emit\("openMiniApps", instance\)/);
  assert.match(workbench, /@open-mini-apps="openBoardMiniAppsCatalog"/);
  assert.match(workbench, /async function openBoardMiniAppsCatalog\(instance: InstanceBoardItem\)[\s\S]*await selectInstance\(instance\.id\)[\s\S]*openMiniAppsTab\(instance\.id\)/);
});

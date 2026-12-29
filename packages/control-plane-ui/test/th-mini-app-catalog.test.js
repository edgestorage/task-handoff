import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import {
  compareThMiniAppsForLaunch,
  hasMoreThMiniApps,
  recentThMiniApps,
  RECENT_TH_MINI_APP_LIMIT,
} from "../src/apps/control-plane/shared/thMiniAppLaunch.ts";

function read(path) {
  return fs.readFileSync(new URL(`../src/apps/control-plane/${path}`, import.meta.url), "utf8");
}

function app(id, lastOpenedAt, updatedAt = "2026-11-20T00:00:00.000Z") {
  return { id, lastOpenedAt, updatedAt };
}

test("TH App launch ordering shows the five most recently opened apps first", () => {
  const apps = [
    app("oldest", "2026-11-22T10:00:00.000Z"),
    app("newest", "2026-11-27T10:00:00.000Z"),
    app("third", "2026-11-25T10:00:00.000Z"),
    app("second", "2026-11-26T10:00:00.000Z"),
    app("fifth", "2026-11-23T10:00:00.000Z"),
    app("fourth", "2026-11-24T10:00:00.000Z"),
  ];

  assert.equal(RECENT_TH_MINI_APP_LIMIT, 5);
  assert.deepEqual(recentThMiniApps(apps).map((entry) => entry.id), ["newest", "second", "third", "fourth", "fifth"]);
  assert.equal(hasMoreThMiniApps(apps), true);
  assert.equal(hasMoreThMiniApps(apps.slice(0, 5)), false);
  assert.equal(apps[0].id, "oldest");
});

test("widget-only revisions stay in the catalog without taking a launch slot, including beside v0.0.83 records", () => {
  const widget = { ...app("widget", "2026-12-28T12:00:00Z"), supportsTab: false };
  const legacy = app("legacy");
  assert.deepEqual(recentThMiniApps([widget, legacy], 1), [legacy]);
  assert.equal(hasMoreThMiniApps([widget]), true);
});

test("never-opened TH Apps follow opened apps and fall back to catalog update order", () => {
  const apps = [
    app("unopened-old", undefined, "2026-11-20T10:00:00.000Z"),
    app("opened", "2026-11-01T10:00:00.000Z"),
    app("unopened-new", undefined, "2026-11-28T10:00:00.000Z"),
  ];

  assert.deepEqual([...apps].sort(compareThMiniAppsForLaunch).map((entry) => entry.id), ["opened", "unopened-new", "unopened-old"]);
});

test("all launch menus render only recent TH Apps and expose the catalog action", () => {
  const menu = read("shared/AppLaunchMenuItems.vue");
  const catalog = read("shared/ThMiniAppsCatalog.vue");
  assert.match(menu, /v-for="app in recentThMiniAppItems"/);
  assert.match(menu, /v-if="thMiniApps && miniAppsAvailable"[\s\S]*@select="\$emit\('more-th-mini-apps'\)"/);
  assert.match(menu, /recentThMiniApps\(props\.thMiniApps \|\| \[\]\)/);
  assert.match(menu, /saveMiniApp\(app\)/);
  assert.match(catalog, /InstanceThMiniAppsStoreSection/);
  assert.doesNotMatch(catalog, /TabsTrigger value="(temporary|saved)"/);
  assert.match(catalog, /<ScrollArea[\s\S]*v-for="section in sections"[\s\S]*v-for="app in section.apps"/);
  assert.match(catalog, /@click="\$emit\('open', app\.id\)"/);
  assert.match(catalog, /thMiniAppLibrarySections/);
});

test("instance detail opens a singleton TH App catalog tab from its launch menu", () => {
  const preview = read("instance-detail/SessionPreview.vue");
  const pane = read("instance-detail/SessionPaneContent.vue");
  const sessions = read("instance-detail/useActiveInstanceSessions.ts");
  const instanceDetail = read("instance-detail/InstanceDetail.vue");
  const workbench = fs.readFileSync(new URL("../src/apps/control-plane/ControlPlaneWorkbench.vue", import.meta.url), "utf8");

  assert.match(preview, /@more-th-mini-apps="openThMiniAppsCatalog"/);
  assert.match(preview, /function openThMiniAppsCatalog\(\)[\s\S]*emit\("update:appLaunchMenuOpen", false\)[\s\S]*emit\("openThMiniAppsCatalog"\)/);
  assert.match(instanceDetail, /@open-th-mini-apps-catalog="\$emit\('openThMiniAppsCatalog'\)"/);
  assert.match(workbench, /@open-th-mini-apps-catalog="openActiveThMiniAppsCatalog"/);
  assert.match(workbench, /function openActiveThMiniAppsCatalog\(\)[\s\S]*openThMiniAppsTab\(activeInstanceId\.value\)/);

  assert.match(sessions, /const thMiniAppCatalogSessionTabs = reactive<Record<string, SessionTab>>\(\{\}\)/);
  assert.match(sessions, /function openThMiniAppsTab\(instanceId: string\)[\s\S]*const key = `th-mini-app-catalog:\$\{instanceId\}`[\s\S]*kind: "th-mini-app-catalog"/);
  assert.match(sessions, /session\.kind === "th-mini-app-catalog"[\s\S]*delete thMiniAppCatalogSessionTabs\[instance\.id\]/);
  assert.match(pane, /<ThMiniAppsCatalog[\s\S]*v-else-if="session\?\.kind === 'th-mini-app-catalog'"[\s\S]*:apps="thMiniApps"[\s\S]*@open="\(appId\) => \$emit\('launchApp', instance, appId\)"/);
});

test("Story and Board open the same all-th-mini-apps catalog surface", () => {
  const sidebar = read("story/StoryResourceSidebar.vue");
  const board = read("board/InstanceBoardView.vue");
  const workbench = fs.readFileSync(new URL("../src/apps/control-plane/ControlPlaneWorkbench.vue", import.meta.url), "utf8");

  assert.match(sidebar, /@more-th-mini-apps="openThMiniAppsCatalog"/);
  assert.match(sidebar, /<ThMiniAppsCatalog[\s\S]*v-else-if="activeResource\?\.kind === 'th-mini-app-catalog'"[\s\S]*@open="openCatalogThMiniApp"/);
  assert.match(sidebar, /openThMiniApps: \[instanceId: string, aiSessionId: string\]/);
  assert.match(workbench, /@open-th-mini-apps="openStoryThMiniAppsResource"/);
  assert.match(workbench, /function openStoryThMiniAppsResource\(instanceId: string, aiSessionId: string\)[\s\S]*openThMiniAppCatalog\(instanceId, aiSessionId\)/);
  assert.match(board, /@more-th-mini-apps="openBoardThMiniApps\(instance\)"/);
  assert.match(board, /function openBoardThMiniApps\(instance: InstanceBoardItem\)[\s\S]*emit\("openThMiniApps", instance\)/);
  assert.match(workbench, /@open-th-mini-apps="openBoardThMiniAppsCatalog"/);
  assert.match(workbench, /async function openBoardThMiniAppsCatalog\(instance: InstanceBoardItem\)[\s\S]*await openInstanceViewFor\(instance\.id\)[\s\S]*openThMiniAppsTab\(instance\.id\)/);
});

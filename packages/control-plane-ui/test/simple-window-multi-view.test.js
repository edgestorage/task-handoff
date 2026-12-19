import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import {
  identityKeyForView,
  instanceIdForIdentityKey,
  instanceIdentityKey,
  parseSimpleWindowIdentityKey,
  parseSimpleWindowRoute,
  simpleWindowPath,
  viewForIdentityKey,
} from "../src/apps/control-plane/simple-window/simpleWindowIdentity.ts";

const read = (relativePath) => fs.readFileSync(new URL(`../src/${relativePath}`, import.meta.url), "utf8");
const workbench = read("apps/control-plane/ControlPlaneWorkbench.vue");
const titlebar = read("apps/control-plane/simple-window/SimpleWindowTitlebar.vue");
const identity = read("apps/control-plane/simple-window/simpleWindowIdentity.ts");
const storySidebar = read("apps/control-plane/story/StoryResourceSidebar.vue");
const instanceDetailWindow = read("apps/control-plane/instance-detail/instanceDetailWindow.ts");

test("simple window identities round-trip instance and static view routes", () => {
  assert.deepEqual(parseSimpleWindowRoute({ pathname: "/story-window", search: "", hash: "" }), {
    key: "story",
    view: "story",
    instanceId: "",
  });
  assert.deepEqual(parseSimpleWindowRoute({ pathname: "/instance-detail/instance%20one", search: "", hash: "" }), {
    key: "instance:instance one",
    view: "instance",
    instanceId: "instance one",
  });
  assert.equal(simpleWindowPath("board"), "/board-window");
  assert.equal(simpleWindowPath(instanceIdentityKey("instance-a")), "/instance-detail/instance-a");
  assert.equal(instanceIdForIdentityKey("instance:instance-a"), "instance-a");
  assert.equal(viewForIdentityKey("home"), "instance");
  assert.equal(identityKeyForView("instance", ""), "home");
  assert.equal(identityKeyForView("agent", "ignored"), "agent");
  assert.equal(parseSimpleWindowIdentityKey("instance:instance-a"), "instance:instance-a");
  assert.equal(parseSimpleWindowIdentityKey("instance: instance-a"), undefined);
});

test("simple window routes reject query, fragment, extra segments, and malformed ids", () => {
  for (const location of [
    { pathname: "/story-window", search: "?tab=one", hash: "" },
    { pathname: "/story-window", search: "", hash: "#one" },
    { pathname: "/story-window/extra", search: "", hash: "" },
    { pathname: "/instance-detail/a/b", search: "", hash: "" },
    { pathname: "/instance-detail/%20instance-a%20", search: "", hash: "" },
    { pathname: "/instance-detail/%E0%A4%A", search: "", hash: "" },
  ]) {
    assert.equal(parseSimpleWindowRoute(location), undefined);
  }
  assert.throws(() => instanceIdentityKey("instance/a"), /invalid/i);
});

test("standalone titlebar is a shared shell with only a close window control", () => {
  assert.match(titlebar, /<header class="control-plane-topbar simple-window-titlebar">/);
  assert.doesNotMatch(titlebar, /'toggle-maximize'|'minimize'/);
  assert.match(titlebar, /class="window-control close"[\s\S]*?<X :size="11" \/>/);
  assert.doesNotMatch(titlebar, /class="window-control (?:minimize|maximize)"|<Minus|<Maximize2/);
  assert.match(titlebar, /<slot name="context" \/>/);
  assert.match(titlebar, /<DropdownMenuItem[\s\S]*?@select="\$emit\('selectView', option\.value\)"/);
  assert.match(titlebar, /<div id="instance-detail-titlebar-tabs" class="instance-detail-titlebar-tabs" \/>/);
  assert.match(workbench, /<template v-if="!standaloneMode">[\s\S]*?<header class="control-plane-topbar"[\s\S]*?<\/template>\s*<SimpleWindowTitlebar\s+v-else/);
});

test("standalone renders Home, Story, Board, AI, and Agent without main workbench chrome", () => {
  assert.match(workbench, /<InstanceList\s+v-if="!standaloneMode && instanceViewMode && !settingsMode && instancesSidebarVisible"/);
  assert.match(workbench, /<InstanceBoardView\s+v-if="boardMode && !settingsMode"/);
  assert.match(workbench, /<div\s+v-if="storyMode && !settingsMode"[\s\S]*?ref="storyResourceLayoutElement"/);
  assert.match(workbench, /<AiSessionBoardView\s+v-if="aiBoardMode && !settingsMode"/);
  assert.match(workbench, /<AgentView v-if="agentMode && !settingsMode" :node-filter="nodeFilter" \/>/);
  assert.match(workbench, /:session-toolbar-target="standaloneMode && instanceViewMode && sessionPreviewExpanded && !hasSessionSplit \? '#instance-detail-titlebar-tabs' : undefined"/);
  assert.doesNotMatch(workbench, /<AgentView v-if="!standaloneMode/);
});

test("Story moves its resource tabs into the titlebar and keeps only a sidebar toggle", () => {
  assert.match(workbench, /<StoryResourceSidebar\s+v-if="standaloneMode"[\s\S]*?header-target="#instance-detail-titlebar-tabs"[\s\S]*?:panel-hidden="!storyResourceSidebar\.visible\.value"/);
  assert.match(storySidebar, /<Teleport :to="headerTarget \|\| 'body'" :disabled="!headerTarget">/);
  assert.match(storySidebar, /<header class="story-resource-header" :class="\{ 'in-titlebar': Boolean\(headerTarget\) \}">/);
  assert.match(workbench, /<template #actions>[\s\S]*?<TooltipProvider v-if="storyMode"[\s\S]*?class="control-plane-icon-button story-resource-toggle"[\s\S]*?<PanelRight :size="16"/);
  const storyActions = workbench.match(/<template #actions>[\s\S]*?<\/template>/)?.[0] || "";
  assert.doesNotMatch(storyActions, /Columns2|PanelRightClose|openSessionSplit|closeSessionSplit/);
});

test("Home without an instance context shows the existing selection empty state", () => {
  assert.match(workbench, /const standaloneHomeSelectionVisible = computed\(\(\) => standaloneMode\.value[\s\S]*?instanceViewMode\.value[\s\S]*?!standaloneInstanceId\.value[\s\S]*?!board\.error\.value\);/);
  assert.match(workbench, /<InstanceSelectionEmpty\s+v-else-if="standaloneHomeSelectionVisible"[\s\S]*?:show-new-instance="false"[\s\S]*?@select-instance="selectInstance"/);
});

test("identity conversion updates the route only after the target is claimed", () => {
  assert.match(workbench, /const desktopResult = await switchDesktopWindowIdentity\(params\.key\);[\s\S]*?if \(desktopResult\?\.action === "focused"\) \{[\s\S]*?return false;/);
  assert.match(workbench, /const webResult = await webWindowCoordinator\.claim\(params\.key\);[\s\S]*?if \(webResult\.action === "focused"\) \{[\s\S]*?return false;/);
  assert.match(workbench, /applyStandaloneWindowRoute\(params\.view, params\.key, params\.instanceId\);[\s\S]*?settingsMode\.value = false;[\s\S]*?await nextTick\(\);[\s\S]*?finishInstanceSwitch\(switchSequence\)/);
  assert.match(workbench, /function applyStandaloneWindowRoute[\s\S]*?standaloneWindowKey\.value = key;[\s\S]*?workbenchView\.value = view;[\s\S]*?window\.history\.replaceState\(null, "", nextPath\)/);
});

test("standalone data scope follows the active view and restores snapshots before events", () => {
  assert.match(workbench, /const sessionQueryInstanceId = computed\(\(\) => standaloneMode\.value && workbenchView\.value === "instance" \? standaloneInstanceId\.value : ""\);/);
  assert.match(workbench, /async function recoverScopeSnapshot\(scope: string, generation: number\)[\s\S]*?instanceBoardQueryOptions\(scope\)[\s\S]*?controlPlaneAiSessionsQueryOptions\(scope\)[\s\S]*?controlPlaneAppSessionsQueryOptions\(scope\)/);
  assert.match(workbench, /const thctlConnectionInstances = computed\(\(\) => thctlConnectionInstancesForMode\([\s\S]*?workbenchView\.value,/);
  assert.match(identity, /export const SIMPLE_WINDOW_VIEW_PATHS: Readonly<Record<Exclude<SimpleWindowIdentityKey, `instance:\$\{string\}`>, string>>/);
  assert.match(instanceDetailWindow, /parseSimpleWindowRoute\(location\)[\s\S]*?isInstanceIdentityKey\(route\.key\)/);
});

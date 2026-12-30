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
const preferences = read("apps/control-plane/shared/WorkbenchPreferenceMenuItems.vue");
const identity = read("apps/control-plane/simple-window/simpleWindowIdentity.ts");
const storySidebar = read("apps/control-plane/story/StoryResourceSidebar.vue");
const instanceDetailWindow = read("apps/control-plane/instance-detail/instanceDetailWindow.ts");
const sessionPreview = read("apps/control-plane/instance-detail/SessionPreview.vue");
const board = read("apps/control-plane/ai-board/AiSessionBoardView.vue");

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
  assert.match(titlebar, /class="simple-window-view-switcher hover:bg-transparent"[\s\S]*?:class="\{ active: viewSelected \}"[\s\S]*?:aria-current="viewSelected \? 'true' : undefined"/);
  assert.match(titlebar, /\.simple-window-view-switcher\.active \{[\s\S]*?background: var\(--surface-active\);/);
  assert.match(titlebar, /\.simple-window-view-switcher:not\(\.active\):hover:not\(:has\(\.simple-window-view-menu-trigger:hover\)\)/);
  assert.match(titlebar, /\.simple-window-view-menu-trigger:hover\s*\{[\s\S]*?background: var\(--brand-accent-soft\);/);
  assert.doesNotMatch(titlebar, /\.simple-window-view-menu-trigger::before\s*\{/);
  assert.match(titlebar, /\.control-plane-topbar\.simple-window-titlebar \{[\s\S]*?gap: 0;/);
  assert.match(titlebar, /showWindowMinimize\?: boolean;/);
  assert.match(titlebar, /showWindowMaximize\?: boolean;/);
  assert.match(titlebar, /class="window-control close"[\s\S]*?<X :size="11" \/>/);
  assert.match(titlebar, /v-if="showWindowMinimize"[^>]*@click\.stop="\$emit\('windowAction', 'minimize'\)"/);
  assert.match(titlebar, /v-if="showWindowMaximize"[^>]*@click\.stop="\$emit\('windowAction', 'toggle-maximize'\)"/);
  assert.match(workbench, /:show-window-minimize="showCustomWindowControls"[\s\S]*?:show-window-maximize="showCustomWindowControls"/);
  assert.match(titlebar, /<slot name="context" \/>/);
  assert.match(titlebar, /<DropdownMenu :open="viewMenuOpen" :modal="false" @update:open="setViewMenuOpen">/);
  assert.match(titlebar, /@click\.capture="handleViewSwitcherClick"[\s\S]*?@contextmenu\.prevent="setViewMenuOpen\(true\)"[\s\S]*?@keydown\.down\.prevent\.stop="setViewMenuOpen\(true\)"/);
  assert.match(titlebar, /<span class="simple-window-view-label">\{\{ currentOption\?\.label \}\}<\/span>\s*<span class="simple-window-view-menu-trigger" aria-hidden="true">\s*<ChevronDown/);
  assert.match(titlebar, /function isViewMenuTriggerTarget\(event: MouseEvent\)[\s\S]*?closest\("\.simple-window-view-menu-trigger"\)/);
  assert.match(titlebar, /function handleViewSwitcherClick\(event: MouseEvent\)[\s\S]*?if \(event\.button !== 0 \|\| event\.ctrlKey\) return;[\s\S]*?if \(isViewMenuTriggerTarget\(event\)\) return;[\s\S]*?event\.stopImmediatePropagation\(\);[\s\S]*?emit\("selectView", props\.currentView\);/);
  assert.doesNotMatch(titlebar, /scheduleViewMenuOpen|scheduleViewMenuClose|VIEW_MENU_OPEN_DELAY_MS|VIEW_MENU_CLOSE_DELAY_MS/);
  assert.match(titlebar, /\.simple-window-view-menu-trigger \{[\s\S]*?width: 24px;[\s\S]*?height: 30px;[\s\S]*?flex: 0 0 24px;/);
  assert.match(titlebar, /class="simple-window-view-menu-inner"/);
  assert.match(titlebar, /<DropdownMenuItem[\s\S]*?@select="selectViewFromMenu\(option\.value\)"/);
  assert.match(titlebar, /<div id="instance-detail-titlebar-tabs" class="instance-detail-titlebar-tabs" \/>/);
  assert.match(workbench, /<template v-if="!compactShellMode">[\s\S]*?<header class="control-plane-topbar"[\s\S]*?<\/template>\s*<SimpleWindowTitlebar\s+v-else/);
});

test("compact menu places all enabled views in one keyboard-accessible tab row", () => {
  assert.match(titlebar, /const viewMenuStyle = computed\(\(\) => \(\{ "--simple-window-view-menu-width": `\$\{props\.views\.length \* 47 \+ 16\}px` \}\)\);/);
  assert.match(titlebar, /width: min\(var\(--simple-window-view-menu-width, 204px\), var\(--reka-dropdown-menu-content-available-width, 100vw\)\);/);
  assert.doesNotMatch(titlebar, /var\(--view-count\) \* 47px/);
  const segments = titlebar.slice(titlebar.indexOf('<DropdownMenuGroup class="simple-window-view-segments"'), titlebar.indexOf("</DropdownMenuGroup>"));
  assert.match(segments, /v-for="option in views"[\s\S]*?:aria-current="!settingsActive && option\.value === currentView/);
  assert.match(segments, /@keydown\.left[\s\S]*?previousElementSibling[\s\S]*?@keydown\.right[\s\S]*?nextElementSibling/);
  assert.match(segments, /@select="selectViewFromMenu\(option\.value\)"/);
  assert.match(titlebar, /\.simple-window-view-segments\) \{[^}]*grid-auto-flow: column;[^}]*grid-auto-columns: minmax\(0, 1fr\);[^}]*column-gap: 4px;[^}]*margin: 0;[^}]*background: transparent;/);
  assert.match(titlebar, /\.simple-window-view-segments \.simple-window-view-segment\) \{[^}]*min-height: 44px;[^}]*padding: 5px 2px 4px;/);
  assert.match(titlebar, /\.simple-window-view-segment\[data-highlighted\]\) \{[^}]*background: var\(--surface-hover\);/);
  assert.match(titlebar, /\.simple-window-view-segment\[aria-current\]\) \{[^}]*background: var\(--surface-active\);[^}]*color: var\(--text-strong\);/);
  assert.doesNotMatch(titlebar, /simple-window-view-segment\[aria-current\]::after/);
  assert.match(titlebar, /<ScrollArea class="simple-window-view-menu-inner"[^>]*:horizontal="false"/);
  assert.match(titlebar, /data-task-handoff-scroll-viewport[^}]*--reka-dropdown-menu-content-available-height[^}]*padding: 4px;/);
});

test("standalone view menu exposes settings and the update center from the home titlebar", () => {
  assert.match(titlebar, /:data-update-visible="updateVisible \? 'true' : undefined"/);
  assert.match(titlebar, /<span v-if="updateVisible" class="simple-window-view-update-dot" aria-hidden="true" \/>/);
  assert.match(titlebar, /<\/DropdownMenuGroup>\s*<DropdownMenuSeparator \/>\s*<DropdownMenuItem[\s\S]*?:aria-current="settingsActive \? 'true' : undefined"[\s\S]*?@select="openSettingsFromMenu"[\s\S]*?<Settings :size="15"/);
  assert.match(titlebar, /v-if="updateVisible"[\s\S]*?@select="openUpdateCenterFromMenu"[\s\S]*?<Download :size="15"/);
  assert.match(titlebar, /v-if="updateVisible"[\s\S]*?t\("navigation\.updateAvailable"\)[\s\S]*?simple-window-view-menu-update-dot/);
  assert.match(titlebar, /@select="openUpdateCenterFromMenu"[\s\S]*?<span class="simple-window-view-menu-update-dot" aria-hidden="true" \/>/);
  assert.match(titlebar, /\.simple-window-view-menu-update-dot \{[\s\S]*?margin-left: auto;[\s\S]*?background: var\(--text-muted\);/);
  assert.match(titlebar, /function openSettingsFromMenu\(\)[\s\S]*?emit\("openSettings"\)/);
  assert.match(titlebar, /function openUpdateCenterFromMenu\(\)[\s\S]*?emit\("openUpdateCenter"\)/);
  assert.match(workbench, /:settings-active="settingsMode"[\s\S]*?:update-visible="updateIndicatorVisible"[\s\S]*?@open-settings="openSettings"[\s\S]*?@open-update-center="openSimpleWindowUpdateCenter"/);
  assert.match(workbench, /<SettingsModal\s+v-if="settingsMode"/);
  assert.match(workbench, /const desktopUpdates = useDesktopUpdates\(\);/);
  assert.match(workbench, /const updateScope = computed\(\(\) => \{\s*const session = authSession\.data\.value;\s*if \(!session\) return undefined;/);
});

test("standalone view menu exposes help and signed-in account actions", () => {
  assert.match(titlebar, /<DropdownMenuSub>[\s\S]*?<CircleHelp[\s\S]*?navigation\.help[\s\S]*?<DropdownMenuSubContent class="simple-window-view-help-menu"/);
  assert.match(titlebar, /@select="openHelpLink\(PRODUCT_WEBSITE_URL\)"[\s\S]*?@select="openHelpLink\(productDocsUrl\)"[\s\S]*?@select="openHelpLink\(PRODUCT_REPOSITORY_URL\)"/);
  const account = titlebar.match(/<DropdownMenuGroup v-if="authEnabled"[\s\S]*?<\/DropdownMenuGroup>/)?.[0] ?? "";
  assert.match(account, /navigation\.signedInAs[\s\S]*?@select="openAccountSecurityFromMenu"[\s\S]*?userInitial[\s\S]*?\{\{ userLabel \}\}[\s\S]*?settings\.account\.navigation/);
  assert.match(account, /:disabled="signingOut"[\s\S]*?@select="signOutFromMenu"[\s\S]*?signingOut \? t\("auth.signingOut"\) : t\("auth.signOut"\)/);
  assert.match(titlebar, /function openHelpLink\(url: string\)[\s\S]*?emit\("openHelpLink", url\)/);
  assert.match(titlebar, /function openAccountSecurityFromMenu\(\)[\s\S]*?emit\("openAccountSecurity"\)/);
  assert.match(titlebar, /function signOutFromMenu\(\)[\s\S]*?emit\("signOut"\)/);
  assert.match(workbench, /:auth-enabled="Boolean\(authSession\.data\.value\?\.enabled\)"[\s\S]*?:user-label="userMenuLabel"[\s\S]*?:signing-out="signingOut"/);
  assert.match(workbench, /@open-account-security="openAccountSecurity"[\s\S]*?@sign-out="signOut"[\s\S]*?@open-help-link="openHelpLink"/);
});

test("standalone titlebar shows shared preferences after help independently of the account menu", () => {
  assert.match(titlebar, /<\/DropdownMenuSub>\s*<DropdownMenuSeparator \/>\s*<WorkbenchPreferenceMenuItems item-class="simple-window-view-menu-item" \/>\s*<DropdownMenuGroup v-if="authEnabled"/);
});

test("workbench preferences offer three theme choices without closing the menu", () => {
  assert.match(preferences, /<Contrast [^>]*\/>\s*<span[^>]*>\{\{ t\("settings\.appearance\.title"\) \}\}<\/span>/);
  assert.match(preferences, /<DropdownMenuRadioGroup[\s\S]*?:model-value="themePreference"[\s\S]*?@update:model-value="selectThemePreference"[\s\S]*?<DropdownMenuRadioItem[\s\S]*?@select\.prevent[\s\S]*?<\/DropdownMenuRadioGroup>\s*<\/div>/);
  assert.match(preferences, /\.preference-theme-option\[aria-checked="true"\]\s*\{[^}]*background: var\(--surface-inset\)/);
  assert.match(preferences, /const themePreference = useSelectedThemePreference\(\)/);
  assert.match(preferences, /value: "system"[^\n]*icon: SlidersHorizontal[\s\S]*?value: "light"[^\n]*icon: Sun[\s\S]*?value: "dark"[^\n]*icon: Moon/);
  assert.match(preferences, /function selectThemePreference\(value: unknown\)[\s\S]*?saveThemePreference\(option\.value\)/);
});

test("the language submenu follows appearance and uses the shared locale preference", () => {
  assert.match(preferences, /settings\.appearance\.title[\s\S]*<DropdownMenuSub>[\s\S]*common\.language\.label/);
  assert.match(preferences, /<Languages [^>]*\/>\s*<span>\{\{ t\("common\.language\.label"\) \}\}<\/span>/);
  assert.match(preferences, /<DropdownMenuRadioGroup\s+[^>]*:model-value="localePreference"[^>]*@update:model-value="setLocalePreference\(sanitizeLocalePreference\(\$event\)\)"/);
  assert.deepEqual(Array.from(preferences.matchAll(/<DropdownMenuRadioItem value="([^"]+)"/g), (match) => match[1]), ["system", "en-US", "zh-CN"]);
  assert.match(preferences, /const \{ preference: localePreference, setPreference: setLocalePreference \} = useControlPlaneLocale\(\)/);
});

test("standalone Home follows the active AI session and remains a clickable tab", () => {
  assert.match(workbench, /:view-selected="!settingsMode && compactViewSelected"/);
  assert.match(workbench, /const compactViewSelected = computed\(\(\) => \{[\s\S]*?if \(workbenchView\.value === "story" && storyResourceFullscreen\.value\) return storyResourceStoryTabActive\.value;[\s\S]*?if \(!compactShellMode\.value \|\| workbenchView\.value !== "instance"\) return true;[\s\S]*?return !compactContextInstanceId\.value \|\| activeSessionKey\.value === "ai-sessions";[\s\S]*?\}\);/);
  assert.match(workbench, /if \(view !== "instance"\) return switching;\s*return switching\.then\(\(switched\) => \{\s*if \(switched\) selectSession\("ai-sessions"\);\s*return switched;\s*\}\);/);
  assert.match(workbench, /const compactTabsDividerVisible = computed\(\(\) => compactShellMode\.value && !settingsMode\.value && \(storyMode\.value\s*\|\| \(instanceViewMode\.value && Boolean\(compactContextInstanceId\.value\) && !hasSessionSplit\.value\)\)\);/);
  assert.match(titlebar, /<span v-if="showTabsDivider" class="instance-detail-titlebar-divider" aria-hidden="true" \/>/);
});

test("compact shell titlebar omits the duplicate AI session shortcut", () => {
  assert.match(sessionPreview, /v-if="tabGroup\.aiTab && !compactShell"/);
  assert.match(sessionPreview, /tabGroup\.aiTab && !compactShell && previewSessionTabs/);
  assert.match(sessionPreview, /<DropdownMenuItem\s+v-if="tabGroup\.aiTab"[\s\S]*?@select="\$emit\('selectSession', tabGroup\.aiTab\.key, tabGroup\.id\)"/);
});

test("standalone renders Home, Story, Board, AI, and Agent without main workbench chrome", () => {
  assert.match(workbench, /<InstanceList\s+v-if="!compactShellMode && instanceViewMode && !settingsMode && instancesSidebarVisible"/);
  assert.match(workbench, /<InstanceBoardView\s+v-if="boardMode && !settingsMode"/);
  assert.match(workbench, /<div\s+v-if="storyMode && !settingsMode"[\s\S]*?ref="storyResourceLayoutElement"/);
  assert.match(workbench, /<AiSessionBoardView\s+v-if="aiBoardMode && !settingsMode"/);
  assert.match(workbench, /<AgentView v-if="agentMode && !settingsMode" :node-filter="nodeFilter" \/>/);
  assert.match(workbench, /:session-toolbar-target="compactSessionToolbarTarget"/);
  assert.doesNotMatch(workbench, /<AgentView v-if="!standaloneMode/);
});

test("compact and standalone notifications and approvals move together before the bound resource tabs", () => {
  assert.match(workbench, /const compactSessionToolbarVisible = computed\(\(\) => compactShellMode\.value[\s\S]*?instanceViewMode\.value\s*&& !hasSessionSplit\.value[\s\S]*?!settingsMode\.value[\s\S]*?!workbenchLoadingOverlayVisible\.value[\s\S]*?standaloneOwnershipReady\.value[\s\S]*?activeInstanceWithAiSessions\.value[\s\S]*?!standaloneDetailError\.value[\s\S]*?!board\.error\.value\);/);
  assert.match(workbench, /const compactSessionToolbarTarget = computed\(\(\) => compactSessionToolbarVisible\.value\s*\? "#instance-detail-titlebar-tabs"\s*: undefined\);/);
  assert.match(workbench, /const actionInboxVisible = computed\(\(\) => actionInboxItems\.value\.length > 0 \|\| Boolean\(actionInboxError\.value\)\);/);
  assert.doesNotMatch(workbench, /compactApprovalInSessionTools/);
  assert.doesNotMatch(workbench, /<template #session-tools>/);
  const actionsStart = workbench.indexOf('<template #actions>');
  const actions = workbench.slice(actionsStart, workbench.indexOf('</SimpleWindowTitlebar>', actionsStart));
  const inboxTriggers = [...actions.matchAll(/<Teleport defer to="#simple-window-titlebar-inbox" :disabled="!compactStoryResourceTabsBound">\s*<(\w+)[^>]*\/>\s*<\/Teleport>/g)];
  assert.deepEqual(inboxTriggers.map((match) => match[1]), ["NotificationCenter", "ActionInboxTrigger"]);
  assert.match(titlebar, /id="simple-window-titlebar-inbox"[^>]*\/>\s*<div class="simple-window-titlebar-trailing">\s*<span v-if="showTabsDivider" class="instance-detail-titlebar-divider"/);
  assert.match(titlebar, /\.simple-window-titlebar-inbox:empty\s*\{\s*display: none;/);
  const fullscreenToggle = actions.indexOf('story-resource-fullscreen-toggle');
  const storyTrigger = actions.indexOf('<ActionInboxTrigger');
  const storyToggle = actions.indexOf('story-resource-toggle', storyTrigger);
  assert.ok(fullscreenToggle >= 0 && storyTrigger > fullscreenToggle && storyToggle > storyTrigger);
  assert.match(actions, /<ActionInboxTrigger\s+v-if="actionInboxVisible"/);
  assert.match(titlebar, /\.simple-window-titlebar-actions:not\(:has\(> \.windows-native-window-control-space\)\)\s*\{\s*margin-right: 12px;/);
  assert.equal(actions.match(/<ActionInboxTrigger/g)?.length, 1);
  const instanceDetail = read("apps/control-plane/instance-detail/InstanceDetail.vue");
  assert.doesNotMatch(instanceDetail, /session-tools/);
  assert.doesNotMatch(sessionPreview, /session-tools/);
});

test("Story shows the fullscreen control only with the resource panel and hides the sidebar toggle in fullscreen", () => {
  assert.match(workbench, /<StoryResourceSidebar\s+v-if="compactShellMode && storyResourceSidebar\.panelVisible\.value"[\s\S]*?header-target="#instance-detail-titlebar-tabs"/);
  assert.match(workbench, /:class="\{ 'story-resource-tabs-bound': compactStoryResourceTabsBound \}"/);
  assert.match(workbench, /:style="compactStoryResourceTabsBound \? \{ '--story-resource-tabs-width': `\$\{storyResourceEffectiveWidth\}px` \} : undefined"/);
  assert.match(workbench, /const compactStoryResourceTabsBound = computed\(\(\) => compactShellMode\.value && storyResourceResizeAvailable\.value\);/);
  assert.match(storySidebar, /<Teleport :to="headerTarget \|\| 'body'" :disabled="!headerTarget">/);
  assert.match(storySidebar, /<header class="story-resource-header" :class="\{ 'in-titlebar': Boolean\(headerTarget\) \}">/);
  assert.match(storySidebar, /\.story-resource-header\.in-titlebar :deep\(\.session-tab-strip-frame\) \{ flex:0 1 auto; min-width:0; \}/);
  assert.match(titlebar, /<div class="simple-window-titlebar-trailing">[\s\S]*?<div id="instance-detail-titlebar-tabs"[\s\S]*?class="simple-window-titlebar-actions"/);
  assert.match(titlebar, /\.simple-window-titlebar\.story-resource-tabs-bound \.simple-window-titlebar-trailing \{\s*flex: 0 1 var\(--story-resource-tabs-width\);/);
  assert.match(titlebar, /\.simple-window-titlebar\.story-resource-tabs-bound \.instance-detail-titlebar-divider \{[\s\S]*?margin-left: 0;/);
  assert.match(workbench, /<template #actions>[\s\S]*?<template v-if="storyMode && !settingsMode && !storyResourceFullscreen">[\s\S]*?class="control-plane-icon-button story-resource-toggle"[\s\S]*?<PanelRight :size="16"/);
  const fullscreenToggle = workbench.indexOf("story-resource-fullscreen-toggle");
  const sidebarToggle = workbench.indexOf("story-resource-toggle", fullscreenToggle + 1);
  assert.ok(fullscreenToggle >= 0 && sidebarToggle > fullscreenToggle);
  assert.match(workbench, /<template #actions>\s*<div id="workbench-floating-panel-actions" class="contents" \/>\s*<Teleport[^>]*>\s*<NotificationCenter\s+v-if="notificationAccess"[^>]*\/>\s*<\/Teleport>\s*<template v-if="storyResourceSidebar\.panelVisible\.value">[\s\S]*?story-resource-fullscreen-toggle[\s\S]*?@click="storyResourceSidebar\.toggleFullscreen"/);
  assert.match(workbench, /:aria-label="t\(storyResourceFullscreen \? 'stories\.resources\.restore' : 'stories\.resources\.fullscreen'\)"/);
  const fullscreenButton = workbench.slice(
    workbench.lastIndexOf("<Button", fullscreenToggle),
    workbench.indexOf("</Button>", fullscreenToggle) + "</Button>".length,
  );
  assert.doesNotMatch(fullscreenButton, /:class="\{ active:/);
  assert.match(fullscreenButton, /:aria-pressed="storyResourceFullscreen"/);
  assert.match(workbench, /<Minimize2 v-if="storyResourceFullscreen" :size="16" stroke-width="1\.8" \/>[\s\S]*?<Maximize2 v-else :size="16" stroke-width="1\.8" \/>/);
  assert.match(workbench, /<StoryResourceSidebar[\s\S]*?:story-tab-active="storyResourceStoryTabActive"[\s\S]*?@select="storyResourceSidebar\.activeKey\.value = \$event"[\s\S]*?@collapse="storyResourceSidebar\.collapse"/);
  assert.doesNotMatch(workbench, /:show-story-tab=|@select-story-tab=/);
  assert.match(workbench, /const storyResourceResizeAvailable = computed\(\(\) => storyResourceSidebar\.visible\.value[\s\S]*?!storyResourceFullscreen\.value\);/);
  assert.match(workbench, /const storyResourceResizeMaxWidth = computed\(\(\) => storyResourceOverlay\.value\s*\? storyResourceOverlayMaxWidthValue\.value\s*: storyResourceMaxWidth\.value\);/);
  assert.match(workbench, /if \(storyResourceFullscreen\.value\) return;\s*if \(!storyResourceSidebar\.visible\.value\)/);
  const storyActions = workbench.match(/<template #actions>[\s\S]*?<\/template>/)?.[0] || "";
  assert.doesNotMatch(storyActions, /Columns2|PanelRightClose|openSessionSplit|closeSessionSplit/);
});

test("Story fullscreen reuses the titlebar view switcher and survives session changes", () => {
  assert.match(workbench, /useStoryResourceSidebar\(\{[\s\S]*?compactShellMode,\s*\}\);/);
  assert.match(workbench, /'resource-fullscreen': storyResourceFullscreen/);
  assert.match(workbench, /if \(view === "story" && workbenchView\.value === "story" && storyResourceFullscreen\.value\) \{\s*storyResourceSidebar\.showStory\(\);/);
});

test("Standalone Story fullscreen keeps the Story list available as an overlay", () => {
  assert.match(workbench, /const storySidebarToggleVisible = computed\(\(\) => storyMode\.value && !settingsMode\.value\);/);
  assert.match(workbench, /const storySidebarUsesFullscreenOverlay = computed\(\(\) => storyResourceFullscreen\.value && !storyResourceStoryTabActive\.value\);/);
  assert.match(workbench, /if \(storySidebarUsesFullscreenOverlay\.value\) \{\s*storyView\.toggleStorySidebarOverlay\(\);\s*return;\s*\}/);
  assert.match(workbench, /'story-list-overlay-open': storySidebarOverlayOpen/);
  assert.match(workbench, /watch\(\[storyResourceFullscreen, storyResourceStoryTabActive\], \(\[fullscreen, storyTabActive\]\) => \{\s*if \(!fullscreen \|\| storyTabActive\) searchStoryView\.value\?\.closeStorySidebarOverlay\(\);\s*\}\);/);
});

test("Story fullscreen resources reuse the AI board floating dock except side chat", () => {
  assert.match(workbench, /const storyResourceFloatingDockSession = computed\(\(\) => \{\s*const resource = storyResourceSidebar\.activeResource\.value;[\s\S]*?!storyResourceFullscreen\.value \|\| storyResourceStoryTabActive\.value \|\| !resource \|\| resource\.kind === "side-chat"[\s\S]*?storyResourceTargetInstanceId\.value[\s\S]*?storyResourceTargetAiSessionId\.value[\s\S]*?return \{ instanceId: storyResourceTargetInstanceId\.value, sessionId: storyResourceTargetAiSessionId\.value \};/);
  assert.match(workbench, /<AiSessionBoardView\s+v-if="storyResourceFloatingDockSession"\s+dock-only\s+:dock-session="storyResourceFloatingDockSession"/);
  assert.match(board, /dockOnly\?: boolean;\s*dockSession\?: \{ instanceId: string; sessionId: string \};/);
  assert.match(board, /watch\(\[\(\) => props\.dockOnly, dockSessionKey, allCards\], \(\[dockOnly, key\]\) => \{[\s\S]*?selectedCardKey\.value = key;[\s\S]*?if \(detailMode\.value !== "minimized"\) detailMode\.value = "composer";/);
  assert.match(board, /function closeBoardOverlays\(event: MouseEvent\) \{\s*if \(props\.dockOnly\) return;/);
  assert.match(board, /\.ai-board-view\.dock-only \{[\s\S]*?position: absolute;[\s\S]*?pointer-events: none;[\s\S]*?\.ai-board-view\.dock-only :deep\(\.ai-board-floating-dock\) \{\s*pointer-events: auto;/);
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
  assert.match(workbench, /const storyDecisionInbox = useStoryDecisionInbox\(\);/);
  assert.match(workbench, /const browserAccessRequests = useBrowserAccessRequests\(\s*\(\) => boardInstancesWithAiSessions\.value,\s*\(\) => true,/);
  assert.match(workbench, /const thMiniAppDebugRequests = useThMiniAppDebugRequests\(\s*\(\) => boardInstancesWithAiSessions\.value,\s*\(\) => canUseDesktopThMiniAppDebug\(\),/);
  assert.match(workbench, /if \(!controlPlaneId \|\| !canUseDesktopThMiniAppDebug\(\) \|\| standaloneMode\.value\) return;/);
  assert.match(identity, /export const SIMPLE_WINDOW_VIEW_PATHS: Readonly<Record<Exclude<SimpleWindowIdentityKey, `instance:\$\{string\}`>, string>>/);
  assert.match(instanceDetailWindow, /parseSimpleWindowRoute\(location\)[\s\S]*?isInstanceIdentityKey\(route\.key\)/);
});

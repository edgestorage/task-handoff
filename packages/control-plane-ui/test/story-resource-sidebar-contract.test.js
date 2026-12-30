import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

const workbench = fs.readFileSync(new URL("../src/apps/control-plane/ControlPlaneWorkbench.vue", import.meta.url), "utf8");
const workbenchStyles = fs.readFileSync(new URL("../src/apps/control-plane/ControlPlaneWorkbench.css", import.meta.url), "utf8");
const sidebar = fs.readFileSync(new URL("../src/apps/control-plane/story/StoryResourceSidebar.vue", import.meta.url), "utf8");
const browserQuickOpen = fs.readFileSync(new URL("../src/apps/control-plane/story/StoryBrowserQuickOpen.vue", import.meta.url), "utf8");
const resourceHomeRow = fs.readFileSync(new URL("../src/apps/control-plane/story/StoryResourceHomeRow.vue", import.meta.url), "utf8");
const resourceAddMenu = fs.readFileSync(new URL("../src/apps/control-plane/story/StoryResourceAddMenu.vue", import.meta.url), "utf8");
const browserAddressBar = fs.readFileSync(new URL("../src/apps/control-plane/instance-detail/BrowserAddressBar.vue", import.meta.url), "utf8");
const tabStrip = fs.readFileSync(new URL("../src/apps/control-plane/story/StoryResourceTabStrip.vue", import.meta.url), "utf8");
const sharedTabStrip = fs.readFileSync(new URL("../src/apps/control-plane/shared/ResourceTabStrip.vue", import.meta.url), "utf8");
const sharedTabItem = fs.readFileSync(new URL("../src/apps/control-plane/shared/ResourceTabItem.vue", import.meta.url), "utf8");
const sharedTabViewport = fs.readFileSync(new URL("../src/apps/control-plane/shared/ResourceTabViewport.vue", import.meta.url), "utf8");
const resourceTabEnter = fs.readFileSync(new URL("../src/apps/control-plane/shared/resourceTabEnter.ts", import.meta.url), "utf8");
const appLaunchMenuItems = fs.readFileSync(new URL("../src/apps/control-plane/shared/AppLaunchMenuItems.vue", import.meta.url), "utf8");
const sessionPreview = fs.readFileSync(new URL("../src/apps/control-plane/instance-detail/SessionPreview.vue", import.meta.url), "utf8");
const sessionPreviewStyles = fs.readFileSync(new URL("../src/apps/control-plane/instance-detail/SessionPreview.css", import.meta.url), "utf8");
const pane = fs.readFileSync(new URL("../src/apps/control-plane/instance-detail/SessionPaneContent.vue", import.meta.url), "utf8");
const browserSurfaceLayer = fs.readFileSync(new URL("../src/apps/control-plane/instance-detail/EmbeddedBrowserSurfaceLayer.vue", import.meta.url), "utf8");
const instanceList = fs.readFileSync(new URL("../src/apps/control-plane/instance-list/InstanceList.vue", import.meta.url), "utf8");
const layoutMenu = fs.readFileSync(new URL("../src/apps/control-plane/shared/WorkbenchLayoutContextMenu.vue", import.meta.url), "utf8");
const actionMenuStyles = fs.readFileSync(new URL("../src/apps/control-plane/shared/InstanceActionMenu.css", import.meta.url), "utf8");
const tabRename = fs.readFileSync(new URL("../src/apps/control-plane/shared/resourceTabRename.ts", import.meta.url), "utf8");
const zhStories = fs.readFileSync(new URL("../src/i18n/locales/zh-CN/stories.ts", import.meta.url), "utf8");
const enStories = fs.readFileSync(new URL("../src/i18n/locales/en-US/stories.ts", import.meta.url), "utf8");

test("TH App shortcuts, favorites, tabs and drag previews use catalog icons", () => {
  assert.equal(sidebar.match(/<ThMiniAppIcon v-else-if="option.kind === 'th-mini-app'" :app="option.app"/g)?.length, 2);
  assert.match(sidebar, /const thMiniApp = resource.kind === "th-mini-app" \? thMiniAppById\(resource.appId\)[\s\S]*?\bthMiniApp,/);
  assert.match(tabStrip, /<ThMiniAppIcon [^>]*:app="item.thMiniApp"/);
  assert.match(tabStrip, /<ThMiniAppIcon [^>]*:app="pointerDrag.item.thMiniApp"/);
  assert.match(sessionPreview, /<ThMiniAppIcon [^>]*:app="miniAppForTab\(session\)"/);
  assert.match(sessionPreview, /<ThMiniAppIcon [^>]*:app="miniAppForTab\(sessionTabPointerDrag.session\)"/);
});

test("TH App panes omit the duplicate title and both tab menus offer save", () => {
  const appPane = pane.match(/class="mini-app-tab">([\s\S]*?)<\/section>/)?.[1];
  assert.match(appPane, /<ThMiniAppSurface/);
  assert.doesNotMatch(appPane, /<header|<ThMiniAppSaveButton/);
  assert.match(tabStrip, /<ThMiniAppSaveMenuItem [^>]*:app="item.thMiniApp"/);
  assert.match(sessionPreview, /<ThMiniAppSaveMenuItem [^>]*:app="miniAppForTab\(session\)"/);
});

test("inline rename editor keeps the shared tab label metric in every strip", () => {
  assert.match(sharedTabItem, /\.session-tab-text strong \{[\s\S]*font-size: 13px;[\s\S]*font-weight: 400;/);
  assert.match(sharedTabItem, /\.session-tab-title-input \{[\s\S]*font-family: inherit;[\s\S]*font-size: 13px;[\s\S]*font-weight: 400;[\s\S]*line-height: 18px;/);
  assert.doesNotMatch(sharedTabItem, /\.session-tab-title-input \{[^}]*font: inherit;/);
  assert.doesNotMatch(sessionPreviewStyles, /\.session-tab-title-input/);
  assert.doesNotMatch(tabStrip, /\.session-tab-title-input/);
});

test("resource toggle follows account controls and is separated as its own tool", () => {
  const accountControl = Math.max(workbench.indexOf("control-plane-settings-trigger"), workbench.indexOf("control-plane-user-trigger"));
  const divider = workbench.indexOf("story-resource-toggle-divider", accountControl);
  const toggle = workbench.indexOf("story-resource-toggle", divider + 1);
  assert.ok(accountControl >= 0 && divider > accountControl && toggle > divider);
  assert.doesNotMatch(workbench, /<template(?:\s[^>]*)?>\s*<span class="story-resource-toggle-divider"/);
  assert.match(workbenchStyles, /\.story-resource-toggle-divider\s*\{[\s\S]*width:\s*1px;[\s\S]*height:\s*18px;/);
  assert.match(workbench, /<TooltipTrigger as-child>[\s\S]*class="story-resource-toggle-trigger"[\s\S]*class="control-plane-icon-button story-resource-toggle"/);
  assert.match(workbenchStyles, /\.story-resource-toggle-trigger\s*\{[\s\S]*display:\s*inline-flex;[\s\S]*width:\s*30px;[\s\S]*height:\s*30px;[\s\S]*align-items:\s*center;[\s\S]*justify-content:\s*center;[\s\S]*line-height:\s*0;/);
  assert.match(workbenchStyles, /\.story-resource-toggle-trigger svg\s*\{[\s\S]*display:\s*block;/);
  assert.doesNotMatch(workbenchStyles, /\.story-resource-toggle-trigger:last-child/);
  assert.match(workbenchStyles, /\.simple-window-titlebar-actions \.control-plane-icon-button\.inline-flex\s*\{[\s\S]*width:\s*30px;[\s\S]*height:\s*30px;/);
  assert.match(workbenchStyles, /\.control-plane-actions \.control-plane-icon-button\.inline-flex[\s\S]*?\{[\s\S]*?width:\s*30px;[\s\S]*?border-radius:\s*6px;/);
  const standardTopbar = workbench.slice(0, workbench.indexOf("<SimpleWindowTitlebar"));
  assert.doesNotMatch(standardTopbar, /<template v-if="storyMode && !settingsMode">[\s\S]*story-resource-toggle/);
  assert.match(workbench, /class="control-plane-icon-button story-resource-toggle"[\s\S]*:disabled="!storyResourceTargetAiSessionId"/);
  assert.match(workbenchStyles, /\.control-plane-actions \.control-plane-icon-button\.inline-flex:not\(\.active\):hover[\s\S]*?\{[\s\S]*?background: var\(--surface-hover\);/);
  assert.match(workbenchStyles, /\.control-plane-actions \.story-resource-toggle\.active[\s\S]*?\{[\s\S]*?background: var\(--surface-active\);[\s\S]*?color: var\(--workbench-view-selection-fg, hsl\(var\(--accent-foreground\)\)\);/);
  assert.doesNotMatch(workbenchStyles, /\.control-plane-actions \.story-resource-toggle\.active \{[^}]*border-color/);
});

test("inline sidebar renders one divider while overlay retains its panel edge", () => {
  assert.match(workbenchStyles, /\.story-resource-layout:not\(\.overlay-mode\) \.story-resource-panel\s*\{[\s\S]*border-left:\s*1px solid var\(--line\)/);
  assert.match(workbenchStyles, /\.story-resource-layout\.sidebar-visible:not\(\.overlay-mode\)\s*\{[\s\S]*grid-template-columns:\s*minmax\(520px, 1fr\) var\(--story-resource-width\)/);
  assert.match(workbenchStyles, /\.story-resource-resize-handle\s*\{[\s\S]*position:\s*absolute;[\s\S]*right:\s*0;[\s\S]*transform:\s*translateX\(50%\)/);
  assert.match(workbenchStyles, /\.story-resource-layout\.sidebar-visible \.story-resource-resize-handle\s*\{[\s\S]*right:\s*var\(--story-resource-width\);/);
  assert.match(workbenchStyles, /\.story-resource-resize-handle::before\s*\{[\s\S]*width:\s*1px;[\s\S]*background:\s*transparent/);
  assert.match(workbenchStyles, /\.story-resource-resize-handle:hover,[\s\S]*\.story-resource-resize-handle:focus-visible\s*\{[\s\S]*background:\s*transparent/);
  assert.doesNotMatch(workbenchStyles, /\.story-resource-resize-handle:hover[^}]*border-color/);
  assert.match(workbenchStyles, /\.story-resource-layout\.overlay-mode \.story-resource-panel\s*\{[\s\S]*border-left:\s*1px solid var\(--line\)/);
});

test("Story overlay browser surfaces paint above the panel and below its resize handle", () => {
  assert.match(workbenchStyles, /\.story-resource-layout\.overlay-mode \.story-resource-panel\s*\{[\s\S]*z-index:\s*21;/);
  assert.match(browserSurfaceLayer, /\.embedded-browser-surface-layer\s*\{[\s\S]*z-index:\s*23;/);
  assert.match(workbenchStyles, /\.story-resource-resize-handle\s*\{[\s\S]*z-index:\s*24;/);
});

test("sidebar exposes keyboard resize and overlay focus semantics", () => {
  assert.match(workbench, /role="separator"[\s\S]*aria-orientation="vertical"[\s\S]*:aria-valuemin="STORY_RESOURCE_SIDEBAR_MIN_WIDTH"[\s\S]*:aria-valuenow="storyResourceEffectiveWidth"/);
  assert.match(workbench, /@keydown\.esc="closeStoryResourceOverlay"/);
  assert.match(workbench, /document\.querySelector\("\.story-resource-panel"\)[\s\S]*\.focus\(\)/);
  assert.match(workbench, /document\.querySelector\("\.story-resource-toggle"\)[\s\S]*\.focus\(\)/);
  assert.match(sidebar, /<aside class="story-resource-sidebar" tabindex="-1"/);
  assert.match(tabStrip, /<ResourceTabItem[\s\S]*:tabindex="item\.key === \(activeKey \|\| items\[0\]\?\.key\) \? 0 : -1"/);
  assert.match(sharedTabItem, /role="tab"[\s\S]*:aria-selected="active"/);
  assert.match(sharedTabStrip, /event\.key === "ArrowLeft"[\s\S]*event\.key === "ArrowRight"[\s\S]*event\.key === "Home"[\s\S]*event\.key === "End"/);
});

test("Story and instance detail adapt their existing tabs through the shared strip", () => {
  assert.match(tabStrip, /<ResourceTabStrip[\s\S]*<ResourceTabViewport[\s\S]*@pointerdown="startPointer/);
  assert.match(tabStrip, /function movePointer[\s\S]*Math\.hypot[\s\S]*scrollAtPointer/);
  assert.match(tabStrip, /<ContextMenu>[\s\S]*<ContextMenuTrigger as-child>[\s\S]*<ResourceTabItem/);
  assert.match(tabStrip, /<ContextMenuContent[\s\S]*@select="\$emit\('close', item\.key\)"/);
  assert.match(tabStrip, /@mouseenter="enterTab\(\$event, item\)"[\s\S]*@mouseleave="leaveTab\(item\)"/);
  assert.match(tabStrip, /function showTabDetail[\s\S]*setTimeout/);
  assert.match(sharedTabViewport, /function scrollAtPointer/);
  assert.match(sessionPreview, /<ResourceTabStrip[\s\S]*:items="previewSessionTabs\(tabGroup\.id, tabGroup\.appTabs\)"[\s\S]*@select="\$emit\('selectSession', \$event, tabGroup\.id\)"/);
  assert.match(sessionPreview, /data-session-tab-key[\s\S]*data-resource-tab-key/);
});

test("Story tab hover detail reuses the shared instance detail card", () => {
  assert.match(tabStrip, /<Transition name="session-tab-detail">[\s\S]*class="session-tab-detail-tooltip"/);
  assert.match(tabStrip, /class="session-tab-detail-title">\{\{ tabDetailItem\.label \}\}<\/strong>[\s\S]*class="session-tab-detail-subtitle">\{\{ tabDetailItem\.description \}\}/);
  assert.match(tabStrip, /if \(tabDetailVisible\.value \|\| Date\.now\(\) - tabDetailClosedAt <= TAB_DETAIL_SKIP_DELAY_MS\)/);
  assert.match(tabStrip, /tabDetailOpenTimer = setTimeout\(\(\) => \{ tabDetailVisible\.value = true; tabDetailOpenTimer = undefined; \}, TAB_DETAIL_DELAY_MS\)/);
  assert.match(sharedTabItem, /\.session-tab-detail-tooltip \{[\s\S]*transition:\s*left 120ms cubic-bezier\(0\.2, 0\.8, 0\.2, 1\),\s*top 120ms cubic-bezier\(0\.2, 0\.8, 0\.2, 1\);/);
  assert.doesNotMatch(tabStrip, /story-resource-tab-detail/);
  assert.doesNotMatch(tabStrip, /:title="item\.description"/);
});

test("Story and instance detail resource tabs expand and collapse with transitionable width", () => {
  assert.match(sharedTabViewport, /\.session-tab-sortable-shell \{[^}]*min-width:0;[^}]*max-width:190px;[^}]*overflow:hidden;[^}]*transform-origin:left center;/);
  assert.match(sharedTabViewport, /\.session-tab-reorder-leave-active \{[\s\S]*?max-width 180ms cubic-bezier\(\.2,\.8,\.2,1\)[\s\S]*?opacity 120ms ease[\s\S]*?transform 180ms cubic-bezier\(\.2,\.8,\.2,1\);/);
  assert.match(sharedTabViewport, /\.session-tab-reorder-leave-to \{ max-width:0; opacity:0; transform:translateX\(-4px\) scaleX\(\.94\); \}/);
  assert.doesNotMatch(sharedTabViewport, /session-tab-reorder-enter-(?:from|active|to)/);
  assert.match(sharedTabViewport, /@media \(prefers-reduced-motion: reduce\) \{[\s\S]*?\.session-tab-reorder-leave-active \{ transition:none; \}/);
  assert.match(resourceTabEnter, /element\.querySelector<HTMLElement>\("\.session-tab-item"\)/);
  assert.match(resourceTabEnter, /const width = tab\.offsetWidth;/);
  assert.match(resourceTabEnter, /width: "0px",[\s\S]*?minWidth: "0px",[\s\S]*?transform: "translateX\(-4px\) scaleX\(\.94\)"/);
  assert.match(resourceTabEnter, /width: `\$\{width\}px`,[\s\S]*?minWidth: "0px",[\s\S]*?transform: "none"/);
  assert.match(resourceTabEnter, /paddingInlineStart: "0px",[\s\S]*?paddingInlineEnd: "0px"/);
  assert.match(resourceTabEnter, /paddingInlineStart: style\.paddingInlineStart,[\s\S]*?paddingInlineEnd: style\.paddingInlineEnd/);
  assert.match(resourceTabEnter, /const TAB_ENTER_GAP_PX = 2;/);
  assert.match(resourceTabEnter, /marginInlineStart: `-\$\{TAB_ENTER_GAP_PX\}px`/);
  assert.match(resourceTabEnter, /marginInlineStart: "0px"/);
  assert.match(resourceTabEnter, /prefers-reduced-motion: reduce/);
  assert.match(tabStrip, /<TransitionGroup name="session-tab-reorder"[\s\S]*@enter="animateResourceTabEnter"[\s\S]*class="[^"]*session-tab-sortable-shell"/);
  assert.match(sessionPreview, /<TransitionGroup name="session-tab-reorder"[\s\S]*@enter="animateResourceTabEnter"[\s\S]*class="session-tab-sortable-shell"/);
  assert.match(sessionPreview, /<ResourceTabStrip\s+v-if="!compactSessionToolbar"[\s\S]*:items="previewSessionTabs\(tabGroup\.id, tabGroup\.appTabs\)"/);
  assert.doesNotMatch(sessionPreview, /<ResourceTabStrip\s+v-if="!compactSessionToolbar && previewSessionTabs\([^"]*\)\.length"/);
});

test("Story resource fullscreen reuses the titlebar view switcher as its Story tab", () => {
  assert.match(sidebar, /storyTabActive\?: boolean;/);
  assert.match(sidebar, /:expanded="newTabVisible && !storyTabActive"/);
  assert.doesNotMatch(sidebar, /showStoryTab|selectStoryTab|select-story-tab/);
  assert.doesNotMatch(tabStrip, /story-resource-story-tab|story-resource-tab-divider|showStoryTab|selectStoryTab|STORY_TAB_KEY/);
  assert.match(tabStrip, /<ResourceTabStrip :items="visibleItems" :active-key="activeKey" @select="\$emit\('select', \$event\)"/);
  assert.match(workbench, /fullscreen: storyResourceFullscreen,\s*storyTabActive: storyResourceStoryTabActive,\s*\} = storyResourceSidebar;/);
  assert.match(workbench, /const compactViewSelected = computed\(\(\) => \{[\s\S]*?if \(workbenchView\.value === "story" && storyResourceFullscreen\.value\) return storyResourceStoryTabActive\.value;/);
  assert.match(workbench, /if \(view === "story" && workbenchView\.value === "story" && storyResourceFullscreen\.value\) \{[\s\S]*?storyResourceSidebar\.showStory\(\);/);
  assert.match(sharedTabItem, /<button\s+v-if="closable"[\s\S]*?class="session-tab-close"/);
});

test("Story resource fullscreen hands the workspace to the active tab", () => {
  assert.match(workbench, /'resource-fullscreen': storyResourceFullscreen, 'story-tab-active': storyResourceStoryTabActive/);
  assert.match(workbench, /const storyResourcePanelActiveKey = computed\(\(\) => storyResourceFullscreen\.value && storyResourceStoryTabActive\.value\s*\? STORY_RESOURCE_STORY_TAB_KEY\s*: storyResourceSidebar\.activeKey\.value\);/);
  assert.match(workbench, /:active-key="storyResourcePanelActiveKey"[\s\S]*?@select="storyResourceSidebar\.activeKey\.value = \$event"[\s\S]*?@collapse="storyResourceSidebar\.collapse"/);
  assert.match(workbench, /function closeStoryResourceOverlay\(\) \{\s*if \(!storyResourceOverlay\.value \|\| !storyResourceResizeAvailable\.value\) return;/);
  assert.match(workbenchStyles, /\.story-resource-layout\.resource-fullscreen,\s*\.story-resource-layout\.resource-fullscreen\.sidebar-visible:not\(\.overlay-mode\) \{\s*grid-template-columns: minmax\(0, 1fr\);/);
  assert.match(workbenchStyles, /\.story-resource-layout\.resource-fullscreen > :deep\(\.story-view\),\s*\.story-resource-layout\.resource-fullscreen > \.story-resource-panel \{\s*grid-area: 1 \/ 1;/);
  assert.match(workbenchStyles, /\.story-resource-layout\.resource-fullscreen:not\(\.story-tab-active\) > :deep\(\.story-view\) \{\s*display: none;/);
  assert.match(workbenchStyles, /\.story-resource-layout\.resource-fullscreen\.story-tab-active :deep\(\.story-resource-body\) \{\s*display: none;/);
  assert.match(workbenchStyles, /\.story-resource-layout\.resource-fullscreen \.story-resource-resize-handle,\s*\.story-resource-layout\.resource-fullscreen \.story-resource-scrim \{\s*display: none;/);
});

test("Story resource fullscreen keeps its list toggle and opens the Story list as a pass-through overlay", () => {
  assert.match(workbench, /'story-list-overlay-open': storySidebarOverlayOpen/);
  assert.match(workbenchStyles, /\.story-resource-layout\.resource-fullscreen:not\(\.story-tab-active\)\.story-list-overlay-open > :deep\(\.story-view\) \{\s*position: absolute;\s*z-index: 25;\s*inset: 0;\s*display: flex;[\s\S]*?background: transparent;\s*pointer-events: none;/);
  assert.match(workbenchStyles, /\.story-resource-layout\.resource-fullscreen:not\(\.story-tab-active\)\.story-list-overlay-open > :deep\(\.story-view\) \.story-workspace \{\s*pointer-events: none;/);
  assert.match(workbenchStyles, /\.story-resource-layout\.resource-fullscreen:not\(\.story-tab-active\)\.story-list-overlay-open > :deep\(\.story-view\) > \.story-error,[\s\S]*?\.story-content \{\s*visibility: hidden;\s*pointer-events: none;/);
  assert.match(workbenchStyles, /\.story-resource-layout\.resource-fullscreen:not\(\.story-tab-active\)\.story-list-overlay-open > :deep\(\.story-view\) \.story-sidebar,[\s\S]*?\.story-sidebar-resize-handle \{\s*pointer-events: auto;/);
});

test("Story resource fullscreen actions are localized", () => {
  assert.match(zhStories, /fullscreen: "全屏显示资源",\s*restore: "退出全屏",/);
  assert.match(enStories, /fullscreen: "Expand resources to full screen",\s*restore: "Restore resource view",/);
});

test("tab width follows a changed title with the same motion as tab entry", () => {
  assert.match(sharedTabItem, /ref="root"/);
  assert.match(sharedTabItem, /const props = withDefaults\(defineProps</);
  assert.match(sharedTabItem, /watch\(\(\) => props\.label, async \(\) => \{/);
  assert.match(sharedTabItem, /if \(!element \|\| window\.matchMedia\("\(prefers-reduced-motion: reduce\)"\)\.matches\) return;/);
  assert.match(sharedTabItem, /const from = element\.offsetWidth;/);
  assert.match(sharedTabItem, /cancelResourceTabEnter\(element\);/);
  assert.match(sharedTabItem, /await nextTick\(\);/);
  assert.match(sharedTabItem, /const to = element\.offsetWidth;/);
  assert.match(sharedTabItem, /width: `\$\{from\}px`, minWidth: "0px"/);
  assert.match(sharedTabItem, /width: `\$\{to\}px`, minWidth: "0px"/);
  assert.match(sharedTabItem, /duration: WIDTH_CHANGE_MS, easing: WIDTH_CHANGE_EASING/);
  assert.match(resourceTabEnter, /export function cancelResourceTabEnter\(element: Element\)/);
});

test("the new tab collapses before a newly inserted resource tab is mounted", () => {
  assert.match(sidebar, /const resourceKeys = computed\(\(\) => props\.resources\.map\(storyResourceKey\)\);/);
  assert.match(sidebar, /const deferResourceTabEnter = ref\(false\);/);
  assert.match(sidebar, /watch\(\[resourceKeys, activeResource\], \(\[keys, resource\], \[previousKeys, previousResource\]\) => \{[\s\S]*?previousKeys\.includes\(key\)[\s\S]*?deferResourceTabEnter\.value = true;[\s\S]*?setTimeout\(\(\) => \{[\s\S]*?deferResourceTabEnter\.value = false;[\s\S]*?\}, RESOURCE_TAB_REPLACE_SEQUENCE_MS\);/);
  assert.match(sidebar, /onBeforeUnmount\(clearDeferResourceTabEnterTimer\)/);
  assert.match(sidebar, /:defer-enter="deferResourceTabEnter"/);
  assert.match(sidebar, /:expanded="newTabVisible && !storyTabActive"/);
  assert.doesNotMatch(sidebar, /instantNewTabCollapse/);
  assert.doesNotMatch(resourceAddMenu, /instant-collapse|instantCollapse/);
  assert.match(resourceAddMenu, /:class="\{ 'is-expanded': expanded, 'has-leading-tabs': hasLeadingTabs \}"/);
  assert.match(tabStrip, /const DEFER_ENTER_DELAY_MS = 180;/);
  assert.match(tabStrip, /const renderedItems = computed\(\(\) => deferredEnterKey\.value\s*\? props\.items\.filter\(\(item\) => item\.key !== deferredEnterKey\.value\)\s*: props\.items\);/);
  assert.match(tabStrip, /deferredEnterKey\.value = key;[\s\S]*?setTimeout\(\(\) => \{\s*deferredEnterKey\.value = "";/);
  assert.match(tabStrip, /<ResourceTabStrip :items="visibleItems" :active-key="activeKey"/);
  assert.doesNotMatch(tabStrip, /animateResourceTabEnterAfter/);
});

test("inline tab rename keeps the editor focused after its context menu closes", () => {
  assert.match(tabRename, /export async function focusResourceTabTitleInput\(input: Ref<HTMLInputElement \| undefined>\) \{\s*await nextTick\(\);\s*const deadline = performance\.now\(\) \+ FOCUS_RETRY_WINDOW_MS;/);
  assert.match(tabStrip, /await focusResourceTabTitleInput\(renameInput\)/);
  assert.match(tabStrip, /@close-auto-focus="holdRenameFocus"/);
  assert.match(sessionPreview, /await focusResourceTabTitleInput\(renameInput\)/);
  assert.match(sessionPreview, /@close-auto-focus="holdSessionRenameFocus"/);
});

test("Story tab context menu keeps rename and close on the shared instance action menu chrome", () => {
  assert.match(tabStrip, /<ContextMenuContent class="instance-action-menu story-resource-tab-menu" @close-auto-focus="holdRenameFocus">/);
  assert.match(tabStrip, /<Pencil :size="14" \/>\s*<span>\{\{ t\("sessions\.tabs\.rename"\) \}\}<\/span>[\s\S]*<ContextMenuSeparator v-if="item\.rename \|\| item\.favorite \|\| item\.thMiniApp\?\.hasProject" \/>\s*<ContextMenuItem class="instance-action-item" :disabled="item\.closing" @select="\$emit\('close', item\.key\)">\s*<X :size="14" \/>/);
  assert.match(tabStrip, /:disabled="item\.rename === 'unavailable' \|\| item\.closing"[\s\S]*@select="beginRename\(item\)"/);
  assert.match(tabStrip, /async function beginRename\(item: StoryResourceTabItem\) \{\s*if \(item\.rename !== "enabled" \|\| !props\.renameResource \|\| item\.closing\) return;[\s\S]*await focusResourceTabTitleInput\(renameInput\);/);
  assert.match(tabStrip, /function holdRenameFocus\(event: Event\) \{\s*if \(editingKey\.value\) event\.preventDefault\(\);/);
  assert.match(tabStrip, /await props\.renameResource\?\.\(item\.key, title\)/);
  assert.match(tabStrip, /showControlPlaneToast\(translateApiError\(error, t, t\("sessions\.tabs\.renameFailed"\)\), "error"\)/);
  assert.match(sidebar, /:rename-resource="renameAppSessionResource"/);
  assert.match(sidebar, /function storyResourceRenameState[\s\S]*canRenameAppSession\(instance, resource\.sessionId\) \? "enabled" : "unavailable"/);
  assert.match(sidebar, /async function renameAppSessionResource\(key: string, title: string\) \{\s*const resource = props\.resources\.find\(\(candidate\) => storyResourceKey\(candidate\) === key\);\s*if \(resource\?\.kind !== "app-session" \|\| !props\.renameResource\) return;\s*await props\.renameResource\(resource\.instanceId, resource\.sessionId, title\);/);
  assert.match(workbench, /:node-local-folders-by-node-id="nodeLocalFoldersByNodeId"[\s\S]*:rename-resource="renameStoryResource"/);
  assert.match(workbench, /async function renameStoryResource\(instanceId: string, sessionId: string, title: string\) \{\s*await renameAppSession\(instanceId, sessionId, title\);\s*\}/);
});

test("instance action menus share one chrome definition", () => {
  assert.match(actionMenuStyles, /\.instance-action-menu \{[\s\S]*display: grid;[\s\S]*background: var\(--surface-inset\);[\s\S]*box-shadow: var\(--shadow-popover\);[\s\S]*padding: 5px;/);
  assert.match(actionMenuStyles, /\.instance-action-menu \.instance-action-item \{[\s\S]*width: 100%;[\s\S]*min-width: 0;[\s\S]*min-height: 30px;[\s\S]*font-size: 13px;[\s\S]*font-weight: 400;/);
  assert.match(actionMenuStyles, /\.instance-action-menu \.instance-action-item\[data-highlighted\][\s\S]*background: var\(--surface-hover\);/);
  assert.match(actionMenuStyles, /\.instance-action-menu \.instance-action-item\[data-disabled\] \{\s*cursor: default;\s*opacity: 0\.52;/);
  assert.match(actionMenuStyles, /\.instance-action-menu :is\(\.instance-action-separator, \[role="separator"\]\) \{\s*height: 1px;\s*margin: 2px 4px;/);
  assert.match(tabStrip, /<style src="\.\.\/shared\/InstanceActionMenu\.css"><\/style>/);
  assert.match(instanceList, /<style src="\.\.\/shared\/InstanceActionMenu\.css"><\/style>/);
  assert.match(layoutMenu, /<style src="\.\/InstanceActionMenu\.css"><\/style>/);
  assert.match(instanceList, /:global\(\.instance-action-menu\) \{\s*width: max-content;\s*min-width: 158px;\s*max-width: min\(280px, calc\(100vw - 24px\)\);\s*\}/);
  assert.doesNotMatch(instanceList, /\.instance-action-item[\s:]/);
  assert.match(layoutMenu, /\.instance-action-menu\.workbench-layout-context-menu \{\s*width: 172px;\s*\}/);
  assert.match(tabStrip, /:global\(\.instance-action-menu\.story-resource-tab-menu\) \{\s*width: max-content;\s*min-width: 158px;\s*max-width: min\(280px, calc\(100vw - 24px\)\);\s*\}/);
  assert.doesNotMatch(sessionPreviewStyles, /\.instance-action-item:hover/);
});

test("Story resource panel uses the instance detail surface palette", () => {
  assert.match(sidebar, /\.story-resource-sidebar[^{]*\{[^}]*background:var\(--terminal-bg\);[^}]*color:var\(--terminal-text\)/);
  assert.match(sidebar, /\.story-resource-header[^{]*\{[^}]*border-bottom:1px solid var\(--line\);[^}]*background:var\(--surface-raised\);[^}]*color:var\(--text-muted\)/);
  assert.match(sidebar, /\.story-resource-empty[^{]*\{[^}]*background:var\(--terminal-bg\)/);
  assert.doesNotMatch(sidebar, /\.story-resource-empty[^{]*\{[^}]*workspace-grid/);
  assert.match(resourceAddMenu, /\.story-resource-header-action:hover \{ background:transparent; color:var\(--text-strong\); \}/);
  assert.match(resourceAddMenu, /\.story-resource-header-action:focus-visible, \.story-resource-add-switch\[data-state="open"\] \.story-resource-header-action \{ background:color-mix\(in srgb,var\(--surface-raised\) 92%,var\(--white\) 4%\)/);
  assert.match(resourceAddMenu, /\.story-resource-header-action[^{]*\{[^}]*width:28px;[^}]*height:28px;[^}]*border-radius:7px;[^}]*background:transparent/);
  assert.doesNotMatch(sidebar, /PanelRightClose|stories\.resources\.collapse/);
});

test("sidebar expand and collapse animate without dropping the exit layout track", () => {
  assert.match(workbench, /<Transition name="story-resource-panel" :css="!storyResourceContextChanging">[\s\S]*<StoryResourceSidebar/);
  assert.match(workbench, /<Transition name="story-resource-scrim" :css="!storyResourceContextChanging">[\s\S]*story-resource-scrim/);
  assert.match(workbench, /class="story-resource-resize-handle"[\s\S]*:class="\{ hidden: !storyResourceResizeAvailable \}"/);
  assert.match(workbench, /const STORY_RESOURCE_LAYOUT_ANIMATION_MS = 200;/);
  assert.match(workbench, /const storyResourceLayoutAnimating = ref\(false\)/);
  assert.match(workbench, /'layout-animating': storyResourceLayoutAnimating/);
  assert.match(workbench, /function playStoryResourceLayoutAnimation\(\)[\s\S]*storyResourceLayoutAnimating\.value = true;[\s\S]*window\.setTimeout\([\s\S]*storyResourceLayoutAnimating\.value = false;/);
  assert.match(workbench, /watch\(\[\(\) => storyResourceSidebar\.visible\.value, storyResourceContextKey\], \(\[visible, contextKey\], \[previousVisible, previousContextKey\]\) => \{/);
  assert.match(workbenchStyles, /\.story-resource-layout\.layout-animating \{\s*transition: grid-template-columns 180ms cubic-bezier\(0\.2, 0, 0, 1\);/);
  assert.match(workbenchStyles, /\.story-resource-layout\.layout-animating \.story-resource-resize-handle \{\s*transition: right 180ms cubic-bezier\(0\.2, 0, 0, 1\);/);
  assert.match(workbenchStyles, /\.story-resource-panel-enter-active[\s\S]*transform 180ms/);
  assert.match(workbenchStyles, /@media \(prefers-reduced-motion: reduce\)[\s\S]*\.story-resource-layout\.layout-animating,/);
});

test("context switches keep the sidebar layout instant while same-context toggles animate", () => {
  assert.match(workbench, /contextKey: storyResourceContextKey,[\s\S]*?\} = storyResourceSidebar;/);
  assert.match(workbench, /watch\(storyResourceContextKey[\s\S]*storyResourceContextChanging\.value = true[\s\S]*flush: "sync"/);
  assert.match(workbench, /<Transition name="story-resource-panel" :css="!storyResourceContextChanging">/);
  const contextKeyWatcher = workbench.slice(workbench.indexOf("watch(storyResourceContextKey"), workbench.indexOf("watch([() => storyResourceSidebar.visible.value, storyResourceContextKey]"));
  assert.ok(contextKeyWatcher.length > 0);
  assert.doesNotMatch(contextKeyWatcher, /playStoryResourceLayoutAnimation/);
  const layoutAnimationWatcher = workbench.slice(workbench.indexOf("watch([() => storyResourceSidebar.visible.value, storyResourceContextKey]"), workbench.indexOf("function startStoryResourceResize"));
  assert.ok(layoutAnimationWatcher.length > 0);
  assert.match(layoutAnimationWatcher, /if \(visible === previousVisible \|\| contextKey !== previousContextKey \|\| storyResourceContextChanging\.value\) return;/);
  assert.match(layoutAnimationWatcher, /playStoryResourceLayoutAnimation\(\);/);
  assert.doesNotMatch(layoutAnimationWatcher, /flush: "sync"/);
  assert.match(workbenchStyles, /\.story-resource-layout\.context-changing \{\s*transition: none;/);
});

test("pointer resizing bypasses the expand and collapse transition", () => {
  assert.match(workbench, /resizing:\s*storyResourceResizing/);
  assert.match(workbench, /function startStoryResourceResize[\s\S]*storyResourceResizing\.value = true/);
  assert.match(workbench, /function stopStoryResourceResize[\s\S]*storyResourceResizing\.value = false/);
  assert.match(workbench, /function setStoryResourceWidth\(width: number\) \{\s*if \(storyResourceOverlay\.value\) storyResourceSidebar\.overlayWidth\.value = width;\s*else storyResourceSidebar\.width\.value = width;\s*\}/);
  assert.match(workbench, /setStoryResourceWidth\(Math\.min\(storyResourceResizeMaxWidth\.value, normalizeStoryResourceSidebarWidth\(bounds\.right - event\.clientX\)\)\)/);
  assert.match(workbench, /const currentWidth = storyResourceOverlay\.value \? storyResourceSidebar\.overlayWidth\.value : storyResourceSidebar\.width\.value;[\s\S]*?setStoryResourceWidth\(storyResourceSidebarKeyboardWidth\(currentWidth, event\.key, storyResourceResizeMaxWidth\.value\)\)/);
  const resizeHandlers = workbench.slice(workbench.indexOf("function startStoryResourceResize"), workbench.indexOf("function resizeStoryResourceWithKeyboard"));
  assert.ok(resizeHandlers.length > 0);
  assert.doesNotMatch(resizeHandlers, /storyResourceLayoutAnimating/);
  assert.doesNotMatch(workbenchStyles, /\.story-resource-layout\.resizing \{\s*transition:/);
  assert.match(workbenchStyles, /\.story-resource-layout\.sidebar-visible \.story-resource-resize-handle \{\s*right: var\(--story-resource-width\);\s*\}/);
});

test("an open sidebar follows window layout width proportionally", () => {
  assert.match(workbench, /const previousLayoutWidth = storyResourceLayoutWidth\.value;[\s\S]*const nextLayoutWidth = entry\?\.contentRect\.width \|\| element\.clientWidth;/);
  assert.match(workbench, /const previousMode = storyResourceSidebarMode\(previousLayoutWidth\);[\s\S]*?const nextMode = storyResourceSidebarMode\(nextLayoutWidth\);/);
  assert.match(workbench, /if \(nextMode !== "inline"\) return;\s*storyResourceSidebar\.width\.value = previousMode === "inline"/);
  assert.match(workbench, /storyResourceSidebar\.visible\.value[\s\S]*storyResourceSidebarProportionalWidth\(storyResourceSidebar\.width\.value, previousLayoutWidth, nextLayoutWidth\)/);
  const layoutObserver = workbench.slice(workbench.indexOf("function observeStoryResourceLayout"), workbench.indexOf("function playStoryResourceLayoutAnimation"));
  assert.ok(layoutObserver.length > 0);
  assert.doesNotMatch(layoutObserver, /storyResourceLayoutAnimating/);
  assert.match(workbenchStyles, /\.story-resource-layout \{\s*[^}]*transition: none;/);
  assert.match(workbenchStyles, /\.story-resource-resize-handle \{\s*[^}]*transition: none;/);
});

test("Story terminal uses instance-scoped cache and only mounts for the active resource", () => {
  assert.match(sidebar, /<SessionPaneContent[\s\S]*v-else-if="activeSession"/);
  assert.match(pane, /<SessionTerminalPreview[\s\S]*v-if="!hasInstanceStatusPage\(instance\) && activeTerminalSocketUrl"[\s\S]*:cache-key="sessionKey"[\s\S]*:cache-scope="instance\.id"/);
  assert.match(workbench, /<StoryResourceSidebar[\s\S]*v-if="storyResourceSidebar\.visible\.value"/);
});

test("resource menu exposes Apps, TH Apps, Files, Review Changes, and Worktrees", () => {
  assert.match(sidebar, /<AppLaunchMenuItems/);
  assert.match(resourceAddMenu, /<DropdownMenuContent\s+class="app-launch-menu story-resource-add-menu"\s+align="end"\s+:collision-padding="12"\s+:side-offset="8"[\s\S]*?<ScrollArea type="auto" :horizontal="false" class="app-launch-menu-scroll"/);
  assert.match(sidebar, /<StoryResourceAddMenu[\s\S]*?:expanded="newTabVisible && !storyTabActive"[\s\S]*?@home="emit\('select', ''\)"[\s\S]*?@close-home="emit\('closeNewTab'\)"[\s\S]*?>\s*<DropdownMenuLabel class="story-resource-target-label">/);
  assert.match(sidebar, /:th-mini-apps="thMiniApps"/);
  assert.match(sidebar, /:has-app-actions="desktopAvailable"[\s\S]*?single-line-apps[\s\S]*?<template v-if="desktopAvailable" #app-actions>[\s\S]*?openDesktop/);
  assert.match(sidebar, /@launch="launchTargetApp"/);
  assert.match(sidebar, /emit\("openThMiniApp", props\.targetInstance\.id, thMiniApp\.id\)/);
  assert.doesNotMatch(sidebar, /submenu-class="story-resource-menu"/);
  assert.match(sidebar, /v-for="option in repositoryOpenOptions"[\s\S]*class="app-launch-menu-item story-resource-menu-item"/);
  assert.match(appLaunchMenuItems, /\.app-launch-menu \.app-launch-menu-item span[\s\S]*display: grid;[\s\S]*min-width: 0;/);
  assert.match(appLaunchMenuItems, /\.app-launch-menu \.app-launch-menu-item strong[\s\S]*text-overflow: ellipsis;[\s\S]*white-space: nowrap;/);
  assert.match(sidebar, /\{ page: "files", labelKey: "stories\.resources\.files", icon: FolderTree \}/);
  assert.match(sidebar, /\{ page: "changes-review", labelKey: "stories\.resources\.reviewChanges", icon: FileDiff \}/);
  assert.match(sidebar, /\{ page: "worktrees", labelKey: "stories\.resources\.worktrees", icon: GitBranch \}/);
  assert.doesNotMatch(appLaunchMenuItems, /:global\(\.app-launch-menu-item\) \{[^}]*gap:/);
  assert.match(sidebar, /:global\(\.app-launch-menu-item\.story-resource-menu-item\)\s*\{\s*min-height:32px;/);
  assert.match(sidebar, /:global\(\.app-launch-menu\.story-resource-add-menu \.app-launch-menu-item\)\s*\{\s*font-size:13px;\s*font-weight:400;/);
  assert.match(sidebar, /:global\(\.app-launch-menu\.story-resource-add-menu \.app-launch-menu-item strong\)\s*\{\s*font-size:13px;\s*font-weight:400;/);
  assert.doesNotMatch(sidebar, /\.app-launch-menu-item > (?:svg|\.ai-agent-icon)/);
  assert.match(appLaunchMenuItems, /<ScrollArea type="auto" :horizontal="false" class="app-launch-menu-scroll" @pointerenter="emit\('submenuPointerEnter', \$event\)" @pointerleave="emit\('submenuPointerLeave', \$event\)"/);
  assert.match(sidebar, /@submenu-pointer-enter="cancelHoverClose"\s+@submenu-pointer-leave="scheduleHoverClose"/);
  assert.match(workbench, /:th-mini-apps="thMiniAppCatalog\.apps\(storyResourceTargetInstanceId\)"/);
  assert.match(workbench, /@open-th-mini-app="openStoryThMiniAppResource"/);
  assert.match(workbench, /storyResourceSidebar\.openThMiniApp\(instanceId, appId\)/);
});

test("the new tab action expands the plus into a closeable selected tab", () => {
  assert.doesNotMatch(resourceAddMenu, /<Tooltip(?:Provider|Content|Trigger)?[ >]/);
  assert.match(resourceAddMenu, /const HOVER_OPEN_DELAY_MS = 500;/);
  const plusButton = resourceAddMenu.slice(
    resourceAddMenu.indexOf('class="story-resource-header-action story-resource-add-plus"'),
    resourceAddMenu.indexOf("</Button>", resourceAddMenu.indexOf('class="story-resource-header-action story-resource-add-plus"')),
  );
  assert.doesNotMatch(plusButton, /:title="label"/);
  assert.match(sidebar, /const newTabVisible = computed\(\(\) => !resourceOpenBlocked\.value && !activeResource\.value\);/);
  assert.equal(workbench.match(/@close-new-tab="storyResourceSidebar\.closeNewTab"/g)?.length, 2);
  assert.doesNotMatch(sidebar, /newTabExpanded/);
  assert.match(sidebar, /:has-leading-tabs="tabItems\.length > 0"/);
  assert.match(workbench, /@collapse="storyResourceSidebar\.visible\.value = false"/);
  assert.match(resourceAddMenu, /<span\s+class="session-tab-item story-resource-new-tab story-resource-add-tab active"[\s\S]*?role="tab"[\s\S]*?:aria-selected="expanded"[\s\S]*?class="session-tab-close"[\s\S]*?@click\.stop="closeHome"/);
  assert.match(resourceAddMenu, /\.story-resource-add-switch \{[^}]*width:28px;[^}]*margin-left:4px;[^}]*transition:width 180ms[^;]*?, margin-left 180ms/);
  assert.match(resourceAddMenu, /\.story-resource-add-switch\.is-expanded \{ width:132px; margin-left:0; \}/);
  assert.match(resourceAddMenu, /\.story-resource-add-switch\.is-expanded\.has-leading-tabs \{ margin-left:4px; \}/);
  assert.match(resourceAddMenu, /\.story-resource-new-tab \.session-tab-button \{ min-width:0; \}/);
  assert.doesNotMatch(resourceAddMenu, /\.story-resource-new-tab \{[^}]*box-shadow:/);
  assert.match(resourceAddMenu, /\.story-resource-add-tab \{[^}]*box-sizing:border-box;[^}]*width:0;[^}]*opacity:0;[^}]*transition:width 180ms cubic-bezier\(\.2,\.8,\.2,1\), opacity 120ms ease, transform 180ms cubic-bezier\(\.2,\.8,\.2,1\);/);
  assert.match(resourceAddMenu, /\.story-resource-add-switch\.is-expanded \.story-resource-add-plus \{[^}]*opacity:0;/);
  assert.match(resourceAddMenu, /\.story-resource-add-switch\.is-expanded \.story-resource-add-tab \{[^}]*width:132px;[^}]*opacity:1;/);
});

test("Story resource home groups compact shortcut rows into responsive columns", () => {
  assert.match(sidebar, /<ScrollArea v-if="!activeResource && !resourceOpenBlocked"[\s\S]*<StoryBrowserQuickOpen[\s\S]*v-for="group in openOptionGroups"[\s\S]*v-for="option in group.options"/);
  assert.doesNotMatch(sidebar, /story-resource-home-title/);
  assert.match(sidebar, /key: "apps"[^\n]*options: apps[\s\S]*key: "th-mini-apps"[^\n]*options: thMiniApps[\s\S]*key: "ai-sessions"[^\n]*options: sideChatOptions\.value[\s\S]*key: "repository"[^\n]*options: repositoryOpenOptions\.value/);
  assert.match(sidebar, /function runOpenOption\(option: StoryResourceOpenOption\) \{[\s\S]*option\.kind === "side-chat"\) requestSideChat\(\)/);
  assert.match(sidebar, /targetApps\.value\.map\(\(app\) => \(\{ key: `app:\$\{app\.id\}`, kind: "app", app, label: app\.label \}\)\)/);
  assert.match(sidebar, /desktopAvailable\.value\) apps\.push/);
  assert.match(sidebar, /recentThMiniApps\(props\.thMiniApps\)[\s\S]*hasMoreThMiniApps\(props\.thMiniApps\)/);
  assert.match(sidebar, /class="story-resource-shortcut-list">\s*<StoryResourceHomeRow\s+v-for="option in group\.options"/);
  assert.match(sidebar, /<AppLaunchIcon v-if="option\.kind === 'app'" :app="option\.app" :size="16" aria-hidden="true"/);
  assert.match(sidebar, /:disabled="optionDisabled\(option\)"[\s\S]*?@open="runOpenOption\(option\)"/);
  assert.match(sidebar, /function runOpenOption\(option: StoryResourceOpenOption\)[\s\S]*emit\("openThMiniApp", props\.targetInstance!\.id, option\.app\.id\)[\s\S]*launchTargetApp\(option\.app\.id\)[\s\S]*openTargetRepository\(option\.page\)/);
  assert.match(sidebar, /\.story-resource-shortcuts \{[^}]*grid-template-columns:repeat\(auto-fit,minmax/);
  assert.match(sidebar, /@media \(min-width: 921px\) \{ \.story-resource-side-chat-panel\.session-ai-panel \{ padding-left:0; \} \}/);
});

test("Story resource home only shows the favorites section when a favorite can be displayed", () => {
  assert.match(sidebar, /<section v-if="favoriteOptions\.length" class="story-resource-favorites"[^>]*>\s*<h2[\s\S]*?<StoryResourceHomeRow\s+v-for="\(option, index\) in favoriteOptions"/);
  assert.doesNotMatch(sidebar, /stories\.resources\.noFavorites/);
});

test("Story favorites wrap in the sidebar with the same row metric as other groups", () => {
  assert.match(sidebar, /<section v-if="favoriteOptions\.length"[^>]*>\s*<h2[^\n]*<\/h2>\s*<TransitionGroup[^>]*tag="ul"[^>]*class="story-resource-favorites-list"[^>]*>\s*<StoryResourceHomeRow\s+v-for="\(option, index\) in favoriteOptions"[\s\S]*?\n\s+favorite\b/);
  assert.match(sidebar, /\.story-resource-favorites-list \{[^}]*display:grid;[^}]*grid-template-columns:repeat\(auto-fill,minmax\(min\(100%,160px\),1fr\)\);/);
  assert.match(sidebar, /\.story-resource-shortcuts \{[^}]*grid-template-columns:repeat\(auto-fit,minmax\(min\(100%,160px\),1fr\)\);/);
  assert.match(sidebar, /\.story-resource-favorites > h2 \{[^}]*margin:0 0 4px;/);
  assert.match(sidebar, /\.story-resource-favorites-list \{[^}]*gap:2px 8px;/);
  assert.doesNotMatch(sidebar, /story-resource-favorites-list[\s\S]{0,200}--story-resource-row-background/);
  assert.match(resourceHomeRow, /\.story-resource-home-row-open \{[^}]*height:34px;/);
  assert.doesNotMatch(resourceHomeRow, /42px|data-multiline|line-clamp/);
});

test("only the favorites grid enables reordering with drag feedback and keyboard movement", () => {
  assert.match(sidebar, /<TransitionGroup name="favorite-row" tag="ul" class="story-resource-favorites-list" @dragover="previewFavoriteDrop" @drop="commitFavoriteDrag">/);
  assert.match(sidebar, /:reorderable="favoriteOptions\.length > 1"[\s\S]*?@dragstart="startFavoriteDrag\(\$event, option\.key\)"\s+@dragend="resetFavoriteDrag"/);
  assert.match(sidebar, /function startFavoriteDrag\(event: DragEvent, key: string\) \{[\s\S]*?favoriteDragRows\.value = \[\.\.\.list\.querySelectorAll<HTMLElement>\("\[data-favorite-key\]"\)\]\.flatMap[\s\S]*?getBoundingClientRect\(\)[\s\S]*?\];/);
  assert.match(sidebar, /function previewFavoriteDrop\(event: DragEvent\) \{[\s\S]*?previewFavoriteOrder\(favoriteDragRows\.value, sourceKey, \{ x: event\.clientX, y: event\.clientY \}\)[\s\S]*?favoritePreviewOrder\.value = next;/);
  assert.doesNotMatch(sidebar, /function previewFavoriteDrop\(event: DragEvent\) \{[\s\S]*?getBoundingClientRect\(\)/);
  assert.match(sidebar, /function resetFavoriteDrag\(\) \{[\s\S]*?favoriteDragRows\.value = \[\];/);
  assert.match(sidebar, /function commitFavoriteDrag\(event: DragEvent\) \{[\s\S]*?setFavoriteOrder\(favoritePreviewOrder\.value\);/);
  assert.match(sidebar, /const favoriteOrder = computed\(\(\) => favoritePreviewOrder\.value\.length \? favoritePreviewOrder\.value : orderedFavoriteKeys\.value\);/);
  assert.match(sidebar, /\.story-resource-favorites-list > \.favorite-row-move \{ transition:transform 160ms ease; \}/);
  assert.match(resourceHomeRow, /:draggable="reorderable \|\| undefined"\s+:aria-keyshortcuts="reorderable \? 'Alt\+ArrowUp Alt\+ArrowDown' : undefined"/);
});

test("Story resource shortcut divider only appears below the browser or favorites", () => {
  assert.match(sidebar, /const hasHomeLeadingContent = computed\(\(\) => favoriteOptions\.value\.length > 0 \|\| \(browserAvailable\.value && Boolean\(props\.targetInstance\)\)\);/);
  assert.match(sidebar, /<div class="story-resource-shortcuts" :class="\{ 'has-divider': hasHomeLeadingContent \}"[^>]*role="group">/);
  assert.match(sidebar, /\.story-resource-shortcuts \{[^}]*gap:16px; \}/);
  assert.match(sidebar, /\.story-resource-shortcuts\.has-divider \{[^}]*border-top:1px solid var\(--line-subtle\);[^}]*padding-top:14px;/);
});

test("home rows overlay a color-only favorite icon on the full-width open button", () => {
  for (const [source, options] of [[sidebar, "(option, index) in favoriteOptions"], [sidebar, "option in group.options"], [browserQuickOpen, "(page, index) in recent"]]) {
    const row = source.split("<StoryResourceHomeRow").find((section) => section.trimStart().startsWith(`v-for="${options}"`));
    assert.ok(row);
    assert.match(row.split("</StoryResourceHomeRow>")[0], /@open="[^"]+"\s+@toggle-favorite="[^"]+"/);
  }
  assert.match(resourceHomeRow, /@click="emit\('open'\)"[\s\S]*?<\/Button>\s*<Button\s+type="button"\s+variant="link"[\s\S]*?:aria-label="favoriteLabel"[\s\S]*?@click="emit\('toggleFavorite'\)"\s*>\s*<Star/);
  assert.match(resourceHomeRow, /\.story-resource-home-row-open \{[^}]*width:100%;/);
  assert.match(resourceHomeRow, /\.story-resource-home-row-label \{[^}]*font-weight:400;/);
  assert.match(resourceHomeRow, /\.story-resource-home-row-favorite \{[^}]*position:absolute;[^}]*inset-inline-end:var\(--favorite-inset\);[^}]*background:transparent;/);
  assert.match(resourceHomeRow, /\.story-resource-home-row-favorite:hover, \.story-resource-home-row-favorite:focus-visible \{ color:var\(--text-strong\); \}/);
});

test("only the visible favorite icon reserves room in the title", () => {
  assert.match(resourceHomeRow, /\.story-resource-home-row-label \{[^}]*max-inline-size:calc\(100% - var\(--favorite-reserve\)\);[^}]*text-overflow:ellipsis;/);
  assert.match(resourceHomeRow, /@media \(hover: hover\) \{\s*\.story-resource-home-row:not\(:hover\):not\(:focus-within\) \{ --favorite-reserve:0px; \}/);
  assert.match(resourceHomeRow, /\.story-resource-home-row-favorite \{ opacity:0; pointer-events:none;/);
  assert.match(resourceHomeRow, /\.story-resource-home-row:hover \.story-resource-home-row-favorite,\s*\.story-resource-home-row:focus-within \.story-resource-home-row-favorite \{ opacity:1; pointer-events:auto;/);
  assert.match(resourceHomeRow, /\.story-resource-home-row-label \{ transition:max-inline-size 140ms ease;/);
  assert.match(resourceHomeRow, /@media \(prefers-reduced-motion: reduce\)/);
});

test("the new tab address bar uses the shared focus treatment without a doubled input ring", () => {
  const focusStyle = browserAddressBar.match(/\.browser-address-form\[data-home\]:focus-within\s*\{([^}]+)\}/)?.[1] ?? "";
  assert.match(browserAddressBar, /<PopoverContent[\s\S]*?bg-\[var\(--surface-inset\)\][\s\S]*?>/);
  assert.match(focusStyle, /border-color:color-mix\(in srgb,var\(--brand-accent\) 44%,var\(--line\)\);/);
  assert.match(focusStyle, /background:var\(--surface-inset\);/);
  assert.match(focusStyle, /box-shadow:var\(--shadow-soft\),0 0 0 3px var\(--brand-accent-soft\);/);
  assert.doesNotMatch(focusStyle, /outline/);
  assert.match(browserAddressBar, /\.browser-address-input:focus-visible\s*\{\s*box-shadow:none;/);
  assert.match(browserAddressBar, /\.browser-address-suggestion \{[^}]*border-radius:calc\(var\(--radius\) - 4px\);/);
  assert.match(browserAddressBar, /\.browser-address-suggestion-copy > span \{[^}]*font-weight:400;/);
});

test("Story resource home opens typed addresses and history through the current session's embedded browser", () => {
  assert.match(sidebar, /canUseDesktopBrowserContext\(\)\s*&& \(supportsBrowserTunnel\(capabilities\) \|\| supportsDirectoryBrowserTunnel\(capabilities\)\)/);
  assert.match(sidebar, /<template v-if="browserAvailable">\s*<DropdownMenuSeparator \/>\s*<DropdownMenuLabel>\{\{ t\("sessions\.tabs\.embeddedBrowser"\) \}\}<\/DropdownMenuLabel>[\s\S]*?@select="openTargetBrowser\(\)"/);
  assert.match(sidebar, /<StoryBrowserQuickOpen\s+v-if="browserAvailable && targetInstance"\s+:key="targetInstance.id"\s+:instance-id="targetInstance.id"[\s\S]*?@open="openTargetBrowser"/);
  assert.match(browserQuickOpen, /<BrowserAddressBar\s+v-model="address"\s+home\s+:pinned="pinned"\s+:recent="recent"[\s\S]*?@submit="submitAddress"/);
  assert.match(browserQuickOpen, /const \{ pinned, recent \} = useBrowserStartPageData\(\(\) => props\.instanceId\)/);
  assert.match(browserQuickOpen, /normalizeDesktopBrowserUrl\(value\)[\s\S]*?emit\("open", url\)/);
  assert.match(browserQuickOpen, /v-for="\(page, index\) in recent"[\s\S]*?@open="emit\('open', page.url\)"/);
  assert.match(workbench, /<StoryResourceSidebar[\s\S]*?@open-browser="openStoryEmbeddedBrowser"/);
  assert.match(workbench, /function openStoryEmbeddedBrowser\(instanceId: string, url\?: string\)[\s\S]*?storyResourceTargetInstanceId\.value !== instanceId\) return;\s*storyResourceSidebar\.openBrowser\(instanceId, url\)/);
});

test("the new tab animates history expansion and keeps hidden rows inert", () => {
  assert.match(browserQuickOpen, /v-if="recent\.length > RECENT_PREVIEW_LIMIT"[\s\S]*?:aria-expanded="showAllRecent"\s+:aria-controls="historyId"\s+@click="showAllRecent = !showAllRecent"/);
  assert.match(browserQuickOpen, /<div :id="historyId" class="browser-quick-open-history-clip" :style="\{ maxBlockSize: historyHeight \}">\s*<ul ref="historyList"/);
  assert.match(browserQuickOpen, /:inert="\(!showAllRecent && index >= RECENT_PREVIEW_LIMIT\) \|\| undefined"/);
  assert.match(browserQuickOpen, /const RECENT_PREVIEW_LIMIT = 3;/);
  assert.match(browserQuickOpen, /\.browser-quick-open-history-clip \{[^}]*transition:max-block-size/);
  assert.match(browserQuickOpen, /@media \(prefers-reduced-motion: reduce\)/);
});

test("Story resource history and shortcut groups share a left inset", () => {
  assert.match(sidebar, /\.story-resource-home \{[^}]*--story-resource-row-inset:8px/);
  assert.match(sidebar, /\.story-resource-shortcut-group > h2 \{[^}]*padding-inline:var\(--story-resource-row-inset\)/);
  assert.match(resourceHomeRow, /\.story-resource-home-row-open \{[^}]*padding:0 var\(--story-resource-row-inset\)/);
  assert.match(browserQuickOpen, /\.browser-quick-open-recent-header h2 \{[^}]*padding-inline-start:var\(--story-resource-row-inset\)/);
});

test("resource menu targets the current AI Session instance without an instance picker", () => {
  assert.match(workbench, /storyResourceTargetInstance[\s\S]*selection\?\.kind === "session"[\s\S]*instance\.id === selection\.instanceId/);
  assert.match(workbench, /:target-instance="storyResourceTargetInstance"[\s\S]*:target-ai-session-id="storyResourceTargetAiSessionId"/);
  assert.doesNotMatch(sidebar, /DropdownMenuSub v-for="instance in instances"/);
  assert.match(sidebar, /<StoryResourceAddMenu[^>]*:disabled="resourceOpenBlocked"/);
  assert.match(sidebar, /resourceOpenBlocked = computed\(\(\) => !props\.targetInstance \|\| !props\.targetAiSessionId\)/);
  assert.match(sidebar, /:cwd-selection="false"/);
  assert.match(sidebar, /targetInstance\?\.aiSessions\.sessions\.find\(\(session\) => session\.id === props\.targetAiSessionId && isAiSessionRootSession\(session\)\)/);
  assert.match(sidebar, /emit\("launchApp", props\.targetInstance, appId, undefined, \{ cwd: targetAiSession\.value\.cwd, \.\.\.\(profileId \? \{ profileId \} : \{\}\) \}\)/);
  assert.doesNotMatch(sidebar, /@new-project|chooseProject/);
  assert.match(sidebar, /emit\("openRepository", props\.targetInstance\.id, "ai-session", props\.targetAiSessionId, page, undefined, targetAiSession\.value\?\.cwdFolderId\)/);
  assert.match(sidebar, /resource\.cwdFolderId \? \{ cwdFolderId: resource\.cwdFolderId \} : \{\}/);
});

test("sidebar ownership is derived from the current AI Session without App Story metadata", () => {
  assert.match(workbench, /useStoryResourceSidebar\(\{[\s\S]*aiSessionId: storyResourceTargetAiSessionId,[\s\S]*instanceId: storyResourceTargetInstanceId/);
  assert.match(workbench, /launchAppSession\(instance\.id, \{[\s\S]*appId,[\s\S]*cwdFolderId/);
  assert.doesNotMatch(workbench, /launchAppSession\(instance\.id, \{[\s\S]{0,200}storyId/);
  assert.doesNotMatch(workbench, /launchStoryResourceApp[\s\S]{0,800}controlPlaneAppSessions\.refetch/);
  assert.doesNotMatch(workbench, /closeStoryResource[\s\S]{0,600}controlPlaneAppSessions\.refetch/);
  assert.match(workbench, /repositoryResource\(aiSessionId, instanceId, sessionKind, sessionId, page, filePath, cwdFolderId\)/);
});

test("Story node filtering does not remove instances from opened resource resolution", () => {
  assert.match(workbench, /<StoryResourceSidebar[\s\S]*:instances="boardInstancesWithAiSessions"/);
  assert.match(workbench, /function openStoryRepositoryResource[\s\S]*boardInstancesWithAiSessions\.value\.some\(\(instance\) => instance\.id === instanceId\)/);
  assert.doesNotMatch(workbench, /const storyResourceInstances|:instances="storyResourceInstances"/);
  assert.doesNotMatch(workbench, /storyResourceInstances\.value\.some/);
});

test("Story embedded browser surfaces use composite keys and hide with the sidebar", () => {
  assert.match(workbench, /key:\s*storyResourceKey\(resource\)[\s\S]*kind:\s*"embedded-browser"/);
  assert.match(workbench, /activeStoryBrowserResource[\s\S]*?storyResourceSidebar\.displayedResource\.value[\s\S]*?kind === "embedded-browser"/);
  assert.match(workbench, /browserLayerActiveInstanceId[\s\S]*activeStoryBrowserResource\.value\?\.instanceId \|\| ""/);
  assert.match(workbench, /:browser-session-tabs="combinedBrowserSessionTabs"/);
  assert.match(workbench, /closeEmbeddedBrowser:\s*storyResourceSidebar\.removeBrowser/);
});

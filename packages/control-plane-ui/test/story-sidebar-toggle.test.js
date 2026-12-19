import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

const read = (relativePath) => fs.readFileSync(new URL(`../src/${relativePath}`, import.meta.url), "utf8");
const workbench = read("apps/control-plane/ControlPlaneWorkbench.vue");
const workbenchStyles = read("apps/control-plane/ControlPlaneWorkbench.css");
const storyView = read("apps/control-plane/story/StoryView.vue");
const resizablePane = read("apps/control-plane/shared/useResizablePane.ts");
const zhStories = read("i18n/locales/zh-CN/stories.ts");
const enStories = read("i18n/locales/en-US/stories.ts");

test("Story sidebar is controlled from the shared titlebar in both window shells", () => {
  assert.match(workbench, /const storySidebarToggleVisible = computed\(\(\) => storyMode\.value && !settingsMode\.value\);/);
  assert.match(workbench, /const storySidebarUsesFullscreenOverlay = computed\(\(\) => storyResourceFullscreen\.value && !storyResourceStoryTabActive\.value\);/);
  assert.match(workbench, /const storySidebarOverlayOpen = computed\(\(\) => storySidebarUsesFullscreenOverlay\.value\s*&& searchStoryView\.value\?\.storySidebarOverlayOpen === true\);/);
  assert.match(workbench, /const storySidebarCollapsed = computed\(\(\) => \{[\s\S]*?return storySidebarUsesFullscreenOverlay\.value\s*\? storyView\.storySidebarOverlayOpen !== true\s*: storyView\.storySidebarDisplayVisible !== true;[\s\S]*?\}\);/);
  assert.match(workbench, /function toggleStorySidebar\(\) \{\s*const storyView = searchStoryView\.value;\s*if \(!storyView\) return;\s*if \(storySidebarUsesFullscreenOverlay\.value\) \{\s*storyView\.toggleStorySidebarOverlay\(\);\s*return;\s*\}\s*storyView\.toggleSidebarCollapsed\(\);\s*\}/);
  assert.match(workbench, /watch\(\[storyResourceFullscreen, storyResourceStoryTabActive\], \(\[fullscreen, storyTabActive\]\) => \{\s*if \(!fullscreen \|\| storyTabActive\) searchStoryView\.value\?\.closeStorySidebarOverlay\(\);\s*\}\);/);
  assert.equal(workbench.match(/class="story-sidebar-toggle"/g)?.length, 2);
  assert.match(workbench, /<TooltipProvider v-if="storySidebarToggleVisible"[\s\S]*?class="story-sidebar-toggle"[\s\S]*?:aria-expanded="!storySidebarCollapsed"[\s\S]*?@click\.stop="toggleStorySidebar"[\s\S]*?<PanelLeftClose v-if="!storySidebarCollapsed"[\s\S]*?<PanelLeftOpen v-else/);
});

test("Story view toggles the effective sidebar visibility without reusing the drag guard", () => {
  assert.match(resizablePane, /function setCollapsed\(collapsed: boolean\) \{[\s\S]*?window\.localStorage\?\.setItem\(collapseStorageKey, collapsed \? "collapsed" : "expanded"\)[\s\S]*?if \(!collapsed\) paneOverlayOpen\.value = false;/);
  assert.match(resizablePane, /function toggleVisibility\(\) \{\s*if \(paneCompact\.value\) \{\s*if \(paneOverlayOpen\.value\) closeOverlay\(\);\s*else openOverlay\(\);\s*return;\s*\}\s*setCollapsed\(!paneCollapsed\.value\);\s*\}/);
  assert.match(resizablePane, /if \(resizeMoved\) \{ resizeMoved = false; return; \}\s*toggleVisibility\(\);/);
  assert.match(storyView, /toggleVisibility: toggleSidebarVisibility/);
  assert.match(storyView, /function toggleSidebarFromTitlebar\(\) \{\s*toggleSidebarVisibility\(\);\s*\}/);
  assert.match(storyView, /function toggleStorySidebarOverlay\(\) \{\s*forcedSidebarOverlayOpen\.value = !forcedSidebarOverlayOpen\.value;\s*\}/);
  assert.match(storyView, /function closeStorySidebarOverlay\(\) \{\s*forcedSidebarOverlayOpen\.value = false;\s*closeSidebarOverlay\(\);\s*\}/);
  assert.match(storyView, /defineExpose\(\{[\s\S]*?toggleSidebarCollapsed: toggleSidebarFromTitlebar,[\s\S]*?storySidebarDisplayVisible,[\s\S]*?storySidebarOverlayOpen: forcedSidebarOverlayOpen,[\s\S]*?toggleStorySidebarOverlay,[\s\S]*?closeStorySidebarOverlay,[\s\S]*?\}\);/);
  assert.match(storyView, /function toggleSidebarFromHandle\(\) \{\s*if \(forcedSidebarOverlayOpen\.value\) \{\s*closeStorySidebarOverlay\(\);\s*return;\s*\}\s*toggleSidebarCollapsed\(\);\s*\}/);
  assert.match(storyView, /@click\.stop="toggleSidebarFromHandle"/);
});

test("Story sidebar auto-collapses from its own workspace width and only reopens as an overlay", () => {
  assert.match(resizablePane, /compactBreakpoint\?: number;/);
  assert.match(resizablePane, /const paneCompact = ref\(false\);/);
  assert.match(resizablePane, /const paneEffectiveCollapsed = computed\(\(\) => paneCompact\.value \|\| paneCollapsed\.value\);/);
  assert.match(resizablePane, /const paneVisible = computed\(\(\) => \(paneCompact\.value \? paneOverlayOpen\.value : !paneCollapsed\.value\)\);/);
  assert.match(resizablePane, /const width = paneEl\.value\.getBoundingClientRect\(\)\.width;/);
  assert.match(resizablePane, /const compact = width > 0 && width < options\.compactBreakpoint;/);
  assert.match(resizablePane, /paneResizeObserver = new ResizeObserver\(updateCompactState\);\s*paneResizeObserver\.observe\(paneEl\.value\);/);
  assert.match(resizablePane, /if \(compact\) stopResize\(\);/);
  assert.match(storyView, /const STORY_SIDEBAR_COMPACT_BREAKPOINT = 600;/);
  assert.match(storyView, /compactBreakpoint: STORY_SIDEBAR_COMPACT_BREAKPOINT/);
  assert.match(storyView, /collapsedWidth: "0px"/);
  assert.match(storyView, /const storySidebarWorkspaceCollapsed = computed\(\(\) => sidebarEffectiveCollapsed\.value \|\| forcedSidebarOverlayOpen\.value\);/);
  assert.match(storyView, /const storySidebarWorkspaceOverlayOpen = computed\(\(\) => sidebarOverlayOpen\.value \|\| forcedSidebarOverlayOpen\.value\);/);
  assert.match(storyView, /const storySidebarDisplayVisible = computed\(\(\) => sidebarVisible\.value \|\| forcedSidebarOverlayOpen\.value\);/);
  assert.match(storyView, /'story-workspace-collapsed': storySidebarWorkspaceCollapsed, 'story-workspace-overlay-open': storySidebarWorkspaceOverlayOpen/);
  assert.match(storyView, /:aria-hidden="!storySidebarDisplayVisible/);
  assert.doesNotMatch(storyView, /@media \(max-width:800px\)[^\n]*\.story-workspace \{/);
});

test("Story overlay reaches the vertical Story edges without losing its inner top inset", () => {
  assert.match(storyView, /--story-view-padding-block:12px/);
  assert.match(storyView, /story-workspace\.story-workspace-collapsed \{ grid-template-columns:var\(--story-sidebar-layout-width\) 0px minmax\(0,1fr\); overflow:visible; \}/);
  assert.match(storyView, /inset:calc\(-1 \* var\(--story-view-padding-block\)\) auto calc\(-1 \* var\(--story-view-padding-block\)\) 0/);
  assert.match(storyView, /width:min\(var\(--story-sidebar-width,320px\),100%\)/);
  assert.match(storyView, /padding-top:var\(--story-view-padding-block\)/);
  assert.doesNotMatch(storyView, /@media \(max-width:800px\) \{ \.story-view \{ --story-view-padding-block:/);
  assert.doesNotMatch(storyView, /@media \(max-width:560px\) \{ \.story-view \{/);
  assert.match(storyView, /story-workspace\.story-workspace-collapsed \.story-sidebar-resize-handle::after \{[^}]*top:50%;[^}]*width:3px;[^}]*height:44px;[^}]*border-radius:999px;[^}]*opacity:0;/);
  assert.match(storyView, /story-workspace\.story-workspace-collapsed \.story-sidebar-resize-handle:hover::after,[^{]*\.story-workspace\.story-workspace-collapsed\[data-resizing="true"\] \.story-sidebar-resize-handle::after \{[^}]*opacity:\.8;/);
});

test("Story sidebar toggle shares the titlebar control treatment and localized labels", () => {
  assert.match(workbenchStyles, /\.control-plane-topbar \.ai-session-list-toggle,\s*\.control-plane-topbar \.story-sidebar-toggle \{/);
  assert.match(workbenchStyles, /\.control-plane-topbar \.story-sidebar-toggle:hover,[\s\S]*?background: var\(--surface-hover\);/);
  assert.match(zhStories, /sidebar: \{\s*collapse: "收起 Story 列表",\s*expand: "展开 Story 列表",\s*\},/);
  assert.match(enStories, /sidebar: \{\s*collapse: "Collapse Story list",\s*expand: "Expand Story list",\s*\},/);
});

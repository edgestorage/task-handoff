import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

const read = (relativePath) => fs.readFileSync(new URL(`../src/${relativePath}`, import.meta.url), "utf8");
const workbench = read("apps/control-plane/ControlPlaneWorkbench.vue");
const styles = read("apps/control-plane/ControlPlaneWorkbench.css");
const titlebar = read("apps/control-plane/simple-window/SimpleWindowTitlebar.vue");
const appearance = read("apps/control-plane/settings/AppearanceSettingsSection.vue");
const settingsModal = read("apps/control-plane/settings/SettingsModal.vue");
const preferencesSource = read("apps/control-plane/useWorkbenchLayoutPreferences.ts");
const chinese = read("i18n/locales/zh-CN/settings.ts");
const english = read("i18n/locales/en-US/settings.ts");

test("main window style defaults to standard and persists per browser", async () => {
  const storageKey = "task-handoff.control-plane.main-window-style";
  const values = new Map([[storageKey, "compact"]]);
  let storageListener;
  globalThis.window = {
    localStorage: {
      getItem: (key) => values.get(key) ?? null,
      setItem: (key, value) => values.set(key, String(value)),
    },
    addEventListener: (type, listener) => {
      if (type === "storage") storageListener = listener;
    },
  };

  try {
    const { useWorkbenchLayoutPreferences } = await import("../src/apps/control-plane/useWorkbenchLayoutPreferences.ts?main-window-compact-test");
    const preferences = useWorkbenchLayoutPreferences();
    assert.equal(preferences.mainWindowStyle.value, "compact");

    preferences.setMainWindowStyle("standard");
    assert.equal(preferences.mainWindowStyle.value, "standard");
    assert.equal(values.get(storageKey), "standard");

    storageListener?.({ key: storageKey, newValue: "compact" });
    assert.equal(preferences.mainWindowStyle.value, "compact");
    storageListener?.({ key: storageKey, newValue: "invalid" });
    assert.equal(preferences.mainWindowStyle.value, "standard");
  } finally {
    delete globalThis.window;
  }

  assert.match(preferencesSource, /shallowRef<MainWindowStyle>\("standard"\)/);
  assert.match(preferencesSource, /MAIN_WINDOW_STYLE_STORAGE_KEY = "task-handoff\.control-plane\.main-window-style"/);
  assert.match(preferencesSource, /localStorage\?\.setItem\(MAIN_WINDOW_STYLE_STORAGE_KEY, value\)/);
  assert.match(preferencesSource, /event\.key === MAIN_WINDOW_STYLE_STORAGE_KEY/);
});

test("main window compact mode changes only the shell, not standalone identity", () => {
  assert.match(workbench, /const mainWindowCompactMode = computed\(\(\) => !standaloneMode\.value && mainWindowStyle\.value === "compact"\);/);
  assert.match(workbench, /const compactShellMode = computed\(\(\) => standaloneMode\.value \|\| mainWindowCompactMode\.value\);/);
  assert.match(workbench, /'main-window-compact': mainWindowCompactMode, 'compact-shell-mode': compactShellMode/);
  assert.match(workbench, /<ContextMenuTrigger as-child :disabled="compactShellMode">/);
  assert.match(workbench, /<template v-if="!compactShellMode">[\s\S]*?<SimpleWindowTitlebar\s+v-else/);
  assert.match(workbench, /<InstanceList\s+v-if="!compactShellMode && instanceViewMode && !settingsMode && instancesSidebarVisible"/);
  assert.match(workbench, /:style="compactShellMode \? undefined : workbenchStyle"/);
  assert.match(workbench, /'compact-shell-detail-mode': compactShellMode/);
  assert.match(styles, /\.control-plane-shell\.main-window-compact \{\s*--control-plane-titlebar-height: 42px;/);
  assert.match(styles, /\.control-plane-shell\.main-window-compact \.control-plane-workbench\.compact-shell-detail-mode \{\s*display: block;/);
  assert.match(styles, /\.main-window-compact \.control-plane-instance-switcher-shell \{[\s\S]*?max-width: min\(200px, 28vw\);/);
  assert.match(workbench, /const webWindowCoordinator = standaloneMode\.value && !hasDesktopWindowSwitch/);
  assert.match(workbench, /async function switchStandaloneWindow\(params: \{[\s\S]*?if \(!standaloneMode\.value\) \{/);
  assert.match(workbench, /function applyStandaloneWindowRoute[\s\S]*?window\.history\.replaceState/);
});

test("main window compact mode reuses titlebar tabs without standalone-only actions", () => {
  assert.match(workbench, /:show-window-minimize="showCustomWindowControls"[\s\S]*?:show-window-maximize="showCustomWindowControls"/);
  assert.match(titlebar, /v-if="showWindowMinimize"[^>]*@click\.stop="\$emit\('windowAction', 'minimize'\)"/);
  assert.match(titlebar, /v-if="showWindowMaximize"[^>]*@click\.stop="\$emit\('windowAction', 'toggle-maximize'\)"/);
  assert.match(workbench, /:session-toolbar-target="compactSessionToolbarTarget"/);
  assert.match(workbench, /<SimpleWindowTitlebar[\s\S]*?<ActionInboxTrigger\s+v-if="actionInboxVisible"[\s\S]*?<ActionInboxTrigger\s+v-else-if="actionInboxVisible"/);
  assert.match(workbench, /:compact-shell="compactShellMode"/);
  assert.match(workbench, /<StoryResourceSidebar\s+v-if="compactShellMode && storyResourceSidebar\.visible\.value"[\s\S]*?header-target="#instance-detail-titlebar-tabs"/);
  assert.match(workbench, /function setWorkbenchView\(view: WorkbenchView\): boolean \| Promise<boolean> \{\s*if \(view === "story" && workbenchView\.value === "story" && storyResourceFullscreen\.value\) \{\s*storyResourceStoryTabActive\.value = true;[\s\S]*?return true;\s*\}\s*if \(!standaloneMode\.value\) \{\s*if \(compactShellMode\.value && view === "instance" && activeInstanceId\.value\) \{\s*selectSession\("ai-sessions"\);\s*\}\s*workbenchView\.value = view;\s*settingsMode\.value = false;\s*closeFloatingLayers\(\);\s*return true;\s*\}/);
});

test("main window compact style is configurable only outside standalone windows", () => {
  assert.match(workbench, /:main-window-style-editable="!standaloneMode"/);
  assert.match(settingsModal, /:main-window-style-editable="mainWindowStyleEditable"/);
  assert.match(settingsModal, /mainWindowStyleEditable\?: boolean;/);
  assert.match(appearance, /v-if="mainWindowStyleEditable"/);
  assert.match(appearance, /<ToggleGroup class="main-window-style-choice row-control" type="single" :model-value="mainWindowStyle"/);
  assert.match(appearance, /<ToggleGroupItem value="standard" size="sm">/);
  assert.match(appearance, /<ToggleGroupItem value="compact" size="sm">/);
  assert.match(chinese, /windowStyle: "窗口样式"/);
  assert.match(chinese, /windowStyleStandard: "标准"/);
  assert.match(chinese, /windowStyleCompact: "紧凑"/);
  assert.match(english, /windowStyle: "Window style"/);
  assert.match(english, /windowStyleStandard: "Standard"/);
  assert.match(english, /windowStyleCompact: "Compact"/);
});

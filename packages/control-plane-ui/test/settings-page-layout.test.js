import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { buildSettingsSections, filterSettingsSections, settingsNavigationMode } from "../src/apps/control-plane/settings/settingsSections.ts";
import { settings } from "../src/i18n/locales/zh-CN/settings.ts";
import { navigation } from "../src/i18n/locales/zh-CN/navigation.ts";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (relative) => fs.readFileSync(path.join(root, relative), "utf8");

const settingsPages = [
  ["AppearanceSettingsSection.vue", "basic-settings-page"],
  ["ChatBridgeSettingsSection.vue", "chat-settings-page"],
  ["CloudConnectivitySettingsSection.vue", "cloud-connectivity-page"],
  ["EmbeddedBrowserSettingsSection.vue", "basic-settings-page"],
  ["EnvironmentTemplatesSettings.vue", "environment-template-page"],
  ["GitCredentialsSettingsSection.vue", "git-credentials-page"],
  ["ImageSettingsSection.vue", "image-settings-page"],
  ["InstanceSettingsSection.vue", "instance-directory-page"],
  ["MobileSessionsSettingsSection.vue", "mobile-sessions-page"],
  ["ModelSettingsSection.vue", "model-settings-page"],
  ["ProjectSettingsSection.vue", "project-settings-page"],
  ["RemoteDesktopSettingsSection.vue", "basic-settings-page"],
  ["UserAccessSettingsSection.vue", "user-access-settings"],
];

test("preference pages share the same responsive settings groups and row layout", () => {
  for (const [file, pageClass] of settingsPages) {
    if (pageClass !== "basic-settings-page") continue;
    const component = read(`src/apps/control-plane/settings/${file}`);
    assert.match(component, /<style scoped src="\.\/SettingsFormLayout\.css">/);
    assert.match(component, /class="group-heading"/);
    assert.match(component, /class="group-surface"/);
    assert.match(component, /class="setting-row compact-row"/);
  }
});

test("settings sections use one full-width content contract without a right-only gutter", () => {
  const layout = read("src/apps/control-plane/settings/SettingsPageLayout.css");
  const modal = read("src/apps/control-plane/settings/SettingsModal.vue");
  const triggerStyles = read("src/apps/control-plane/triggers/ControlPlaneTriggersView.css");

  assert.match(layout, /margin-inline: auto/);
  assert.match(layout, /width: min\(100%, var\(--settings-content-max-width, 1080px\)\)/);
  assert.doesNotMatch(layout, /padding-(?:left|right|inline)|inline-gutter/);
  assert.match(layout, /\.settings-main > \.settings-page-scroll \{[^}]*width: calc\(100% \+ var\(--settings-scrollbar-outset, 16px\)\);[^}]*margin-right: calc\(-1 \* var\(--settings-scrollbar-outset, 16px\)\);/);
  assert.match(layout, /\.settings-page-scroll > \[data-task-handoff-scroll-viewport\] \{[^}]*width: calc\(100% - var\(--settings-scrollbar-outset, 16px\)\);/);
  assert.match(modal, /class="settings-section-scroll settings-page-scroll"/);
  assert.match(modal, /settings-section-scroll-content settings-content-page/);
  assert.match(modal, /<style src="\.\/SettingsPageLayout\.css"><\/style>/);
  assert.doesNotMatch(triggerStyles, /\.trigger-board\s*\{[^}]*padding/);

  for (const [file, pageClass] of settingsPages) {
    const component = read(`src/apps/control-plane/settings/${file}`);
    assert.match(component, /<ScrollArea class="[^"]*settings-page-scroll[^"]*"/);
    assert.match(component, new RegExp(`class="${pageClass} settings-content-page"`));
    assert.doesNotMatch(component, new RegExp(`\\.${pageClass}\\s*\\{[^}]*padding-right`));
  }
});

test("settings content reaches the bottom edge and fades beneath the page heading", () => {
  const layout = read("src/apps/control-plane/settings/SettingsPageLayout.css");
  const modal = read("src/apps/control-plane/settings/SettingsModal.vue");

  assert.match(modal, /--settings-top-fade-height: 18px/);
  assert.match(modal, /gap: 0/);
  assert.match(modal, /padding: 18px 18px 0/);
  assert.match(modal, /padding: 12px 12px 0/);
  assert.match(layout, /padding-top: var\(--settings-top-fade-height, 18px\)/);
  assert.match(layout, /mask-image: linear-gradient\(\s*to bottom,\s*transparent,\s*#000 var\(--settings-top-fade-height, 18px\)\s*\)/);
});

test("node detail scroll area reuses the settings scrollbar gutter and top fade", () => {
  const modal = read("src/apps/control-plane/settings/SettingsModal.vue");
  const panel = read("src/apps/control-plane/settings/NodeDetailPanel.vue");

  assert.match(modal, /\.node-management-grid \{[^}]*width: calc\(100% \+ var\(--settings-scrollbar-outset, 16px\)\);[^}]*margin-right: calc\(-1 \* var\(--settings-scrollbar-outset, 16px\)\);[^}]*padding-right: var\(--settings-scrollbar-outset, 16px\);/);
  assert.match(modal, /\.node-detail-panel \{[^}]*overflow: visible;/);
  assert.match(panel, /\.node-detail-content \{[^}]*width: calc\(100% \+ var\(--settings-scrollbar-outset, 16px\)\);[^}]*margin-right: calc\(-1 \* var\(--settings-scrollbar-outset, 16px\)\);/);
  assert.match(panel, /\.node-detail-content > :deep\(\[data-task-handoff-scroll-viewport\]\) \{[^}]*width: calc\(100% - var\(--settings-scrollbar-outset, 16px\)\);[^}]*mask-image: linear-gradient\(to bottom, transparent, #000 var\(--settings-top-fade-height, 18px\)\);/);
  assert.match(panel, /\.node-detail-content-inner \{[^}]*padding: var\(--settings-top-fade-height, 18px\) 0 20px;/);
});

test("narrowing the window preserves a rail until 800px and never overrides manual collapse", () => {
  const widths = [1200, 1199, 800, 799, 800, 1200];
  assert.deepEqual(widths.map((width) => settingsNavigationMode(width, false)), ["full", "rail", "rail", "drawer", "rail", "full"]);
  assert.deepEqual(widths.map((width) => settingsNavigationMode(width, true)), ["rail", "rail", "rail", "drawer", "rail", "rail"]);
});

test("settings navigation uses the same searchable icon groups in the sidebar, rail and drawer", () => {
  const modal = read("src/apps/control-plane/settings/SettingsModal.vue");
  const directory = read("src/apps/control-plane/settings/SettingsNavigation.vue");
  const directoryStyles = read("src/apps/control-plane/settings/SettingsNavigation.css");
  const workbench = read("src/apps/control-plane/ControlPlaneWorkbench.vue");
  assert.match(workbench, /v-model:collapsed="settingsNavigationCollapsed"/);
  assert.match(workbench, /const settingsSection = ref<SettingsSection>\("nodes"\)/);
  assert.match(workbench, /<SettingsModal[\s\S]*?:header-density="effectiveHeaderDensity"/);
  assert.match(modal, /<SettingsNavigation\s+v-if="navigationMode !== 'drawer'"/);
  assert.match(modal, /<SheetTrigger v-if="navigationMode === 'drawer'"[\s\S]*?settings\.directory\.menu[\s\S]*?<SheetContent\s+side="left"[\s\S]*?<SettingsNavigation ref="drawer"/);
  assert.match(modal, /<SheetContent[\s\S]*?side="left"[\s\S]*?:show-close="false"[\s\S]*?:data-header-density="headerDensity"/);
  assert.match(modal, /class="settings-drawer-drag-region" aria-hidden="true"/);
  assert.match(modal, /class="settings-drawer-close"[\s\S]*?<X :size="16" \/>/);
  assert.match(modal, /:global\(\.settings-drawer\[role="dialog"\]\) \{[\s\S]*?grid-template-rows: var\(--control-plane-titlebar-height\) auto minmax\(0, 1fr\);/);
  assert.match(modal, /:global\(\.settings-drawer\[data-header-density="compact-window"\]\) \{\s+--control-plane-titlebar-height: 42px;\s+\}/);
  assert.match(modal, /:global\(\.settings-drawer\[data-header-density="compact"\]\) \{\s+--control-plane-titlebar-height: 44px;\s+\}/);
  assert.match(modal, /:global\(\.settings-drawer\[data-header-density="normal"\]\) \{\s+--control-plane-titlebar-height: 56px;\s+\}/);
  assert.match(modal, /\.settings-drawer-drag-region \{\s+-webkit-app-region: drag;\s+height: var\(--control-plane-titlebar-height\);/);
  assert.match(modal, /currentGroup\.label/);
  assert.match(modal, /drawer\.value\.focusSearch\(\)/);
  assert.match(directory, /<TooltipContent v-if="rail"[^>]*>\{\{ group.label \}\} · \{\{ item.label \}\}/);
  assert.match(directory, /<h2 class="settings-nav-label settings-nav-group-label"><span>\{\{ group\.label \}\}<\/span><\/h2>/);
  assert.match(directory, /class="settings-nav-item-label"/);
  assert.match(directory, /class="settings-search"[^>]*:inert="rail \|\| undefined"/);
  assert.match(directory, /\.settings-nav-tools \{[^}]*grid-template-columns: minmax\(0, 1fr\) auto;[^}]*justify-content: center;/);
  assert.match(directory, /\.settings-rail \.settings-nav-tools \{[^}]*grid-template-columns: minmax\(0, 0fr\) auto;[^}]*column-gap: 0;/);
  assert.match(directory, /\.settings-rail-search \{[^}]*grid-area: 2 \/ 1 \/ 3 \/ -1;[^}]*place-self: end center;/);
  assert.match(directory, /:is="item.icon"/);
  assert.match(directory, /filterSettingsSections\(props.groups, query.value\)/);
  assert.match(modal, /\.control-settings-page \{[^}]*transition: grid-template-columns 180ms cubic-bezier\(\.2, 0, 0, 1\);/);
  assert.match(modal, /@media \(prefers-reduced-motion: reduce\) \{\s+\.control-settings-page \{\s+transition: none;/);
  assert.match(directory, /\.settings-nav-item-label \{[^}]*flex: 1;[^}]*min-width: 0;[^}]*white-space: nowrap;/);
  assert.match(directory, /\.settings-nav-group-label > span \{[^}]*overflow: hidden;[^}]*white-space: nowrap;/);
  assert.match(directory, /\.settings-rail \.settings-nav-label\.settings-nav-group-label \{\s+grid-template-rows: 0fr;\s+opacity: 0;/);
  assert.match(directory, /@media \(prefers-reduced-motion: reduce\) \{[\s\S]*?\.settings-rail-search \{\s+animation: none;/);
  assert.match(directoryStyles, /\.settings-nav-label \{\s+margin: 0;\s+padding: 0 10px 4px;/);
  assert.doesNotMatch(workbench, /control-plane-settings-menu/);
});

test("the directory has unique destinations and search never exposes hidden entries", (context) => {
  const previous = globalThis.__TASK_HANDOFF_FEATURE_FLAGS__;
  context.after(() => { globalThis.__TASK_HANDOFF_FEATURE_FLAGS__ = previous; });
  globalThis.__TASK_HANDOFF_FEATURE_FLAGS__ = { officialAccount: true };
  const translate = (key) => key.split(".").reduce((value, part) => value?.[part], { settings, navigation }) ?? key;
  const groups = (allowed, notifications = allowed) => buildSettingsSections(translate, { notifications, manageSecrets: allowed, manageSettings: allowed, manageUsers: allowed });
  const ids = (sections, query = "") => filterSettingsSections(sections, query).flatMap((group) => group.items.map((item) => item.id));
  const full = groups(true);
  assert.deepEqual(full.map((group) => group.label), ["计算资源", "常规", "开发与 AI", "连接与集成", "云平台", "系统管理"]);
  assert.equal(ids(full)[0], "nodes");
  assert.deepEqual(ids([full[2]]), ["models", "subscriptions", "embedded-browser", "projects", "git-credentials", "triggers"]);
  assert.deepEqual(ids([full[3]]), ["chat", "remote-desktop"]);
  assert.deepEqual(ids([full[4]]), ["cloud-connectivity"]);
  assert.equal(new Set(ids(full)).size, 20);
  assert.equal(ids(full).length, 20);
  assert.deepEqual(ids([full[1]], "通知设置"), ["notifications"]);
  assert.deepEqual(ids(groups(false, true), "通知中心"), ["notifications"]);
  assert.deepEqual(ids(groups(true, false), "通知中心"), []);
  assert.deepEqual(ids(full, "ChatGPT"), ["subscriptions"]);
  assert.deepEqual(ids(full, "订阅"), ["subscriptions"]);
  for (const [query, target] of [["微信", "chat"], ["ssh", "git-credentials"], ["API KEY", "models"], ["深色", "basic"], ["定时任务", "triggers"], ["CLI", "mobile-sessions"], ["turn", "remote-desktop"], ["stun", "remote-desktop"], ["日志", "maintenance"]]) {
    assert.deepEqual(ids(full, query), [target]);
  }
  const limited = groups(false);
  assert.ok(!limited.some((group) => group.label === "云平台"));
  for (const query of ["SSH", "TURN", "用户与权限", "Thandoff"]) assert.deepEqual(ids(limited, query), []);
  globalThis.__TASK_HANDOFF_FEATURE_FLAGS__.officialAccount = false;
  assert.ok(!ids(groups(true)).includes("cloud-connectivity"));
  assert.ok(!groups(true).some((group) => group.label === "云平台"));
});

test("settings tab page heads vertically center the description row against their actions", () => {
  const pageHeads = [
    ["ChatBridgeSettingsSection.vue", "chat-page-head"],
    ["CloudConnectivitySettingsSection.vue", "cloud-page-head"],
    ["GitCredentialsSettingsSection.vue", "git-credentials-page-head"],
    ["ImageSettingsSection.vue", "image-page-head"],
    ["InstanceSettingsSection.vue", "instance-directory-page-head"],
    ["MobileSessionsSettingsSection.vue", "mobile-sessions-page-head"],
    ["ModelSettingsSection.vue", "model-page-head"],
    ["ProjectSettingsSection.vue", "project-page-head"],
    ["UserAccessSettingsSection.vue", "user-access-head"],
  ];

  for (const [file, pageHeadClass] of pageHeads) {
    const component = read(`src/apps/control-plane/settings/${file}`);
    assert.match(
      component,
      new RegExp(`\\.${pageHeadClass}\\s*\\{[^{}]*align-items:\\s*center`),
      `${file} should vertically center ${pageHeadClass} content against its actions`,
    );
  }

  const triggerStyles = read("src/apps/control-plane/triggers/ControlPlaneTriggersView.css");
  assert.match(triggerStyles, /\.trigger-board-head \{[^}]*align-items: center;/, "trigger settings head should vertically center its description against its actions");
});

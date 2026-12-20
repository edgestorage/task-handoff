import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

function read(relativePath) {
  return fs.readFileSync(new URL(`../src/${relativePath}`, import.meta.url), "utf8");
}

function ruleBody(source, selector) {
  const selectorIndex = source.indexOf(selector);
  assert.ok(selectorIndex >= 0, `missing selector: ${selector}`);
  const open = source.indexOf("{", selectorIndex);
  const close = source.indexOf("}", open);
  assert.ok(open >= 0 && close > open, `missing rule body: ${selector}`);
  return source.slice(open + 1, close);
}

const actionMenuItems = [
  "components/ui/dropdown-menu/DropdownMenuItem.vue",
  "components/ui/dropdown-menu/DropdownMenuSubTrigger.vue",
  "components/ui/dropdown-menu/DropdownMenuCheckboxItem.vue",
  "components/ui/dropdown-menu/DropdownMenuRadioItem.vue",
  "components/ui/context-menu/ContextMenuItem.vue",
  "components/ui/context-menu/ContextMenuSubTrigger.vue",
  "components/ui/context-menu/ContextMenuCheckboxItem.vue",
  "components/ui/context-menu/ContextMenuRadioItem.vue",
];

const sharedMenuItems = [
  ...actionMenuItems,
  "components/ui/select/SelectItem.vue",
  "components/ui/command/CommandItem.vue",
];

test("dropdown and context menu items share 14px icons and a 6px horizontal gap", () => {
  const styles = read("styles/app.css");
  assert.match(ruleBody(styles, ":root {"), /--control-plane-menu-icon-size: 14px;/);
  assert.match(ruleBody(styles, ":root {"), /--control-plane-menu-icon-gap: 6px;/);
  assert.match(ruleBody(styles, ".control-plane-menu-item {"), /column-gap: var\(--control-plane-menu-icon-gap\);/);
  const icons = ruleBody(styles, ".control-plane-menu-item > :is(svg, .ai-agent-icon)");
  assert.match(icons, /width: var\(--control-plane-menu-icon-size\);/);
  assert.match(icons, /height: var\(--control-plane-menu-icon-size\);/);
  for (const path of actionMenuItems) {
    const source = read(path);
    assert.match(source, /\bcontrol-plane-menu-item\b/, path);
    assert.doesNotMatch(source, /\bgap-2\b|\[&>svg\]:size-4/, path);
  }
});

test("disabled dropdown items and submenu triggers share the same muted state", () => {
  for (const path of actionMenuItems.filter((path) => path.startsWith("components/ui/dropdown-menu/"))) {
    const source = read(path);
    assert.match(source, /data-\[disabled\]:opacity-50/, path);
    assert.match(source, /data-\[disabled\]:pointer-events-none/, path);
  }
});

test("instance, settings and file menus leave icon spacing to the shared menu item", () => {
  for (const [path, selector] of [
    ["apps/control-plane/shared/InstanceActionMenu.css", ".instance-action-menu .instance-action-item {"],
    ["apps/control-plane/ControlPlaneWorkbench.css", ".control-plane-instance-menu .control-plane-instance-menu-item)"],
    ["apps/control-plane/settings/SettingsModal.vue", ".node-add-menu-item)"],
    ["apps/control-plane/settings/NodeDetailPanel.vue", ".node-detail-action-item)"],
    ["apps/control-plane/instance-detail/RepositoryWorkspace.vue", '.repository-row-menu-scroll :deep([role="menuitem"])'],
  ]) {
    assert.doesNotMatch(ruleBody(read(path), selector), /\bgap:/, path);
  }
});

test("shared menu primitives highlight with the hover surface token", () => {
  for (const path of sharedMenuItems) {
    const source = read(path);
    assert.match(source, /(?:focus|data-\[highlighted\]|data-\[state=open\]):bg-\[var\(--surface-hover\)\]/, path);
    assert.doesNotMatch(source, /(?:focus|data-\[highlighted\]|data-\[state=open\]):bg-accent\b/, path);
  }
});

test("custom menus highlight with the hover surface token", () => {
  const menuRules = [
    ["apps/control-plane/instance-detail/AiSessionPanel.css", ".session-ai-project-item[data-highlighted])"],
    ["apps/control-plane/instance-detail/AiSessionPanel.css", ".session-ai-options-item[data-highlighted])"],
    ["apps/control-plane/instance-detail/AiSessionPanel.css", ".session-ai-filter-item[data-highlighted])"],
    ["apps/control-plane/ControlPlaneWorkbench.css", ".control-plane-node-filter-menu-item:not(.selected):hover)"],
    ["apps/control-plane/instance-detail/RepositoryEnvironment.vue", ".repository-environment-trigger-menu:hover,"],
    ["apps/control-plane/shared/AppLaunchMenuItems.vue", ".app-launch-menu-item[data-highlighted])"],
    ["apps/control-plane/shared/InstanceActionMenu.css", ".instance-action-item[data-highlighted],"],
    ["apps/control-plane/shared/InstanceViewOptionsMenu.vue", ".instance-view-options-item[data-highlighted],"],
    ["apps/control-plane/instance-detail/NewWorktreeBranchPicker.vue", ".new-worktree-branch-item[data-highlighted])"],
    ["apps/control-plane/ai-board/AiSessionBoardView.vue", ".ai-board-options-item[data-highlighted]"],
    ["apps/control-plane/board/InstanceBoardView.vue", ".board-session-item[data-highlighted]"],
    ["apps/control-plane/board/InstanceBoardView.vue", ".board-launch-menu .app-launch-menu-item[data-highlighted])"],
    ["apps/control-plane/story/StoryView.vue", ".story-list-options-item[data-highlighted])"],
    ["apps/control-plane/agent/AgentGraph.vue", ".agent-graph-add-option[data-highlighted])"],
    ["apps/control-plane/settings/ModelSettingsSection.vue", "[role=\"option\"][data-highlighted])"],
    ["apps/control-plane/settings/NodeDetailPanel.vue", ".node-detail-action-item[data-highlighted])"],
    ["apps/control-plane/shared/ControlPlaneTimezonePicker.vue", "[role=\"option\"][data-highlighted])"],
    ["components/ai-session/AiSessionModelMenu.vue", ".ai-session-model-menu__item:is(:focus, [data-highlighted])"],
  ];

  for (const [path, selector] of menuRules) {
    assert.match(ruleBody(read(path), selector), /background:\s*var\(--surface-hover\);/, `${path}: ${selector}`);
  }
});

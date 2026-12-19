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

const sharedMenuSeparators = [
  "components/ui/dropdown-menu/DropdownMenuSeparator.vue",
  "components/ui/context-menu/ContextMenuSeparator.vue",
  "components/ui/select/SelectSeparator.vue",
  "components/ui/command/CommandSeparator.vue",
];

test("shared menu separators use the line token", () => {
  for (const path of sharedMenuSeparators) {
    const source = read(path);
    assert.match(source, /bg-\[var\(--line\)\]/, path);
    assert.doesNotMatch(source, /bg-(?:muted|border)\b/, path);
  }
});

test("custom menu separators use the line token", () => {
  const rules = [
    ["apps/control-plane/shared/InstanceActionMenu.css", ".instance-action-menu :is(.instance-action-separator, [role=\"separator\"])"],
    ["apps/control-plane/shared/InstanceViewOptionsMenu.vue", ".instance-view-options-separator"],
    ["apps/control-plane/ai-board/AiSessionBoardView.vue", ".ai-board-options-separator"],
    ["apps/control-plane/story/StoryView.vue", ".story-list-options-separator"],
    ["apps/control-plane/agent/AgentViewSwitcher.vue", ".agent-view-switcher-menu .agent-view-switcher-separator"],
  ];

  for (const [path, selector] of rules) {
    assert.match(ruleBody(read(path), selector), /background:\s*var\(--line\);/, `${path}: ${selector}`);
  }
});

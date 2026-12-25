import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const workspaceUrl = new URL("../src/apps/control-plane/instance-detail/RepositoryWorkspace.vue", import.meta.url);

test("preview layout keeps the browser mounted and uses pane width rather than window width", async () => {
  const layout = await readFile(new URL("RepositoryPreviewLayout.vue", workspaceUrl), "utf8");
  assert.match(layout, /<div class="explorer-pane"><slot name="browser" \/><\/div>\s*<template v-if="preview">/);
  assert.match(layout, /@container \(min-width: 760px\)/);
  assert.match(layout, /:not\(\[data-collapsed\]\) \.explorer-pane \{ display: grid;/);
  assert.match(layout, /@pointerdown="!paneCollapsed && startResize\(\$event\)" @click="toggleCollapsed"/);
  assert.match(layout, /@keydown\.left\.prevent/);
  assert.match(layout, /@keydown\.right\.prevent/);
});

test("the toolbar exposes parent navigation and keeps file commands in the portal menu", async () => {
  const workspace = await readFile(workspaceUrl, "utf8");
  const head = workspace.slice(workspace.indexOf("<header"), workspace.indexOf("</header>"));
  const menu = [...head.matchAll(/<DropdownMenuContent\b[\s\S]*?<\/DropdownMenuContent>/g)]
    .map(([content]) => content)
    .find((content) => content.includes("openInSystemFileManager"));

  assert.match(head, /:can-up="!!parentDirectoryPath[^\"]*"[\s\S]*@up="goToParentDirectory"/);
  assert.ok(menu, "file actions menu should be rendered in the toolbar");
  for (const action of ["openInSystemFileManager", "copyCurrentPath", "openChangesReview", "openRenameDialog", "openDeleteDialog"]) {
    assert.match(menu, new RegExp(`@select="${action}`));
    assert.doesNotMatch(head, new RegExp(`@click="${action}`));
  }
});

test("repository path bar hides the scrollbar while retaining direct wheel scrolling", async () => {
  const workspace = await readFile(new URL("../file-manager/FileManagerNavigation.vue", workspaceUrl), "utf8");

  assert.match(workspace, /class="repository-workspace-path"[\s\S]*@wheel="scrollBreadcrumb"/);
  assert.match(workspace, /function scrollBreadcrumb\(event: WheelEvent\) \{[\s\S]*element\.scrollLeft \+= event\.deltaY;[\s\S]*event\.preventDefault\(\);/);
  assert.match(workspace, /if \(element\.scrollWidth <= element\.clientWidth \|\| Math\.abs\(event\.deltaY\) <= Math\.abs\(event\.deltaX\)\) return;/);
  assert.match(workspace, /\.repository-workspace-path \{[^}]*overflow-x: auto;[^}]*overflow-y: hidden;[^}]*scrollbar-width: none;/);
  assert.match(workspace, /\.repository-workspace-path::\-webkit-scrollbar \{ display: none; \}/);
});

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import { JSDOM } from "jsdom";
import { changeId, groupOf, lineSummary, reviewTree, versionKey, reviewFileHref, runReviewBatch } from "../src/apps/control-plane/instance-detail/reviewModel.ts";
import { runtimeFileLocation } from "../src/apps/control-plane/instance-detail/runtimeFilePath.ts";
import { repositoryFileLocation } from "@task-handoff/control-plane-client";
import { markWords, wordChanges } from "../src/apps/control-plane/instance-detail/reviewWords.ts";
import { diffPresentationRows } from "../src/apps/control-plane/instance-detail/repositoryDiffPresentation.ts";

const detailRoot = new URL("../src/apps/control-plane/instance-detail/", import.meta.url);

async function source(name) {
  return readFile(new URL(name, detailRoot), "utf8");
}

test("repository changes review opens as an independent reusable session tab", async () => {
  const [environment, sessions, pane, review] = await Promise.all([
    source("RepositoryEnvironment.vue"),
    source("useActiveInstanceSessions.ts"),
    source("SessionPaneContent.vue"),
    source("RepositoryChangesReviewTab.vue"),
  ]);

  assert.match(environment, /repository\.environment\.review/);
  assert.match(environment, /page: "changes-review"/);
  assert.match(environment, /runPrimaryAction[\s\S]*openChangesReview\(\)/);
  assert.match(sessions, /repository-changes:\$\{target\.sessionKind\}:\$\{target\.sessionId\}/);
  assert.match(sessions, /page === "changes-review"/);
  assert.match(pane, /RepositoryChangesReviewTab[\s\S]*session\.source\?\.page === 'changes-review'/);
  assert.match(pane, /RepositoryWorkspaceTab v-else-if="session\?\.kind === 'repository'"/);
  assert.match(review, /function openFiles\(entry\?[\s\S]*props\.session\.source\?\.cwdFolderId[\s\S]*filePath: reviewFileHref/);
  assert.match(pane, /supportsRepositoryStageHunk\(instance\.capabilities\)/);
});

test("Git paths open in both file managers outside the session subdirectory", () => {
  for (const root of ["/project root", "C:/project root"]) {
    const path = "src/100% #1.ts";
    const href = reviewFileHref(root, path, 51);
    const legacy = repositoryFileLocation(href, { repositoryRoot: root, cwdRelativePath: "docs" });
    assert.equal(legacy.path, path);
    assert.equal(legacy.line, 51);
    assert.deepEqual(runtimeFileLocation(href, `${root}/docs`), { path: `${root}/${path}`, line: 51 });
  }
});

test("batch stages only selected versions, advances the snapshot and stops after errors or target switches", async () => {
  const entries = Array.from({ length: 2001 }, (_, index) => ({ path: String(index), version: `v${index}` }));
  const calls = [];
  const send = async input => {
    calls.push(input);
    if (calls.length === 2) throw new Error("stale");
    return { snapshotId: "next" };
  };
  await assert.rejects(runReviewBatch(entries, "start", send, () => true), /stale/);
  assert.deepEqual(calls.map(input => [input.expectedSnapshotId, input.paths.length]), [["start", 1000], ["next", 1000]]);
  assert.deepEqual(calls[1].paths[0], { path: "1000", expectedVersion: "v1000" });
  calls.length = 0;
  await runReviewBatch(entries, "start", send, () => false);
  assert.equal(calls.length, 1);
});

test("review preserves independent scopes, directory selections, rename stats and versioned review state", () => {
  const file = { path: "src/a.ts", scope: "unstaged", version: "a", lineStats: { additions: 2, deletions: 1 } };
  const staged = { ...file, scope: "staged", version: "b", oldPath: "src/b.ts" };
  const untracked = { path: "src/sub/file.ts", version: "c", scope: "untracked" };
  const entries = [file, staged, untracked];
  const working = entries.filter(entry => groupOf(entry) === "working");
  let active = changeId(file);
  const tree = reviewTree(working, false, new Set(), () => active);
  assert.deepEqual(tree.nodes[0].entries, [file, untracked]);
  assert.equal(tree.nodes.find(node => node.active).id, "unstaged:src/a.ts");
  const closed = new Set(tree.directories);
  assert.equal(reviewTree(working, false, closed, () => active).nodes.length, 1);
  assert.equal(reviewTree([staged], false, closed, () => active).nodes[1].active, false);
  active = changeId(untracked);
  assert.equal(tree.nodes.find(node => node.active).id, active);
  assert.equal(reviewTree(working, true, closed, () => active).nodes[1].description, "src/sub");
  assert.notEqual(versionKey(file), versionKey({ ...file, version: "new" }));
  assert.notEqual(changeId(file), changeId(staged));
  assert.deepEqual(lineSummary(entries), { additions: 4, deletions: 2, known: 2, partial: true });
});

test("review compacts only single-directory chains and keeps file paths, scopes and visible depth", () => {
  const root = "packages/control-plane-ui/src";
  const board = `${root}/apps/control-plane/ai-board`;
  const entries = [`${board}/card.vue`, `${board}/view.vue`, `${root}/api/card.vue`]
    .map(path => ({ path, scope: "unstaged", version: path }));
  const active = () => changeId(entries[1]);
  const tree = reviewTree(entries, false, new Set(), active);
  assert.deepEqual(tree.nodes.map(node => [node.name, node.depth]), [
    [root, 0], ["api", 1], ["card.vue", 2], ["apps/control-plane/ai-board", 1], ["card.vue", 2], ["view.vue", 2],
  ]);
  assert.deepEqual(tree.nodes[3].entries, entries.slice(0, 2));
  assert.equal(tree.nodes[3].path, board);
  assert.equal(tree.nodes[5].active, true);
  const closed = new Set([`dir:working:${board}`]);
  assert.deepEqual(reviewTree(entries, false, closed, active).nodes.map(node => node.path), [root, `${root}/api`, entries[2].path, board]);
  const staged = entries.slice(0, 2).map(entry => ({ ...entry, scope: "staged" }));
  assert.equal(reviewTree(staged, false, closed, active).nodes.length, 3);
  assert.deepEqual(reviewTree(entries, true, closed, active).nodes.map(node => node.depth), [0, 0, 0]);
});

test("word changes keep identical syntax, escape markup, and handle Chinese and multiple edits", () => {
  const document = new JSDOM("<div></div>").window.document;
  const before = "const 内容 = '<old>' + 10";
  const after = "const 内容 = '<new>' + 20";
  const [removed, added] = wordChanges(before, after);
  const root = document.querySelector("div");
  root.innerHTML = markWords("<span class='hljs-keyword'>const</span> 内容 = '&lt;old&gt;' + 10", removed, document);
  assert.equal(root.textContent, before);
  assert.ok(root.querySelector(".hljs-keyword"));
  assert.equal(root.querySelector("old"), null);
  assert.deepEqual(Array.from(root.querySelectorAll("mark"), mark => mark.textContent), ["old", "10"]);
  assert.deepEqual(added.map(([start, end]) => after.slice(start, end)), ["new", "20"]);
  assert.deepEqual(wordChanges("x".repeat(5000), after), [[], []]);
});

test("all returned rows including blocks without expandable gaps remain reachable", () => {
  const hunk = { kind: "hunk", hunkId: "first", content: "@@ -0,0 +1,4500 @@" };
  const lines = [hunk, ...Array.from({ length: 4500 }, (_, index) => ({ kind: "addition", content: "line", newLine: index + 1 }))];
  const result = diffPresentationRows({ lines, contextGaps: [] }, new Map(), true);
  assert.equal(result[0].hunk.hunkId, "first");
  assert.equal(result.at(-1).newLine, 4500);
});

test("tree, continuous and single review share the same selection and authoritative diffs", async () => {
  const [review, files, card, api] = await Promise.all([
    source("RepositoryChangesReviewTab.vue"), source("RepositoryReviewFiles.vue"), source("RepositoryChangeDiffCard.vue"),
    readFile(new URL("../src/api/repository.ts", import.meta.url), "utf8"),
  ]);
  assert.match(review, /<RepositoryPreviewLayout preview review>/);
  assert.match(review, /<Popover v-if="!wide"/);
  assert.match(review, /<PopoverContent[^>]*\bgrid-rows-1\b[^>]*--reka-popover-content-available-height[^>]*>\s*<RepositoryReviewFiles/);
  assert.match(files, /<RepositoryFileTree/);
  assert.match(files, /<Checkbox/);
  assert.match(review, /useVirtualizer/);
  assert.match(review, /rowVirtualizer\.value\.scrollToIndex/);
  assert.match(review, /<ToggleGroup[\s\S]*value="unified"[\s\S]*value="split"/);
  assert.match(review, /:snapshot-id="changes\?\.snapshotId/);
  assert.match(review, /stageHunkSupported \|\| entry\.scope !== "unstaged"/);
  assert.match(review, /expectedSnapshotId: requireSnapshotId\(\)/);
  assert.match(review, /REPOSITORY_STATE_STALE/);
  assert.match(card, /position: sticky; top: 0/);
  assert.match(card, /:aria-expanded="!collapsed"/);
  assert.match(card, /:horizontal="!wrap"/);
  assert.match(card, /createSplitRows\(source\.value\)/);
  assert.match(card, /repeat\(2, minmax\(0, 1fr\)\)/);
  assert.match(card, /useVirtualizer/);
  assert.match(card, /lines\.value\.measureElement/);
  assert.match(card, /useRepositoryDiffQuery/);
  assert.match(card, /enabled: !props\.collapsed/);
  assert.match(card, /diff\.truncated/);
  assert.match(card, /stageHunkSupported[\s\S]*diff\.complete/);
  assert.match(card, /<DropdownMenuItem v-if="entry.scope === 'unstaged'"[\s\S]*repository\.diff\.discard/);
  assert.match(card, /contextControlElement\(control\.gapId, control\.direction\)[\s\S]*diffHunkElement\(containingHunkId\)/);
  assert.match(card, /scrollContainer\.scrollTop \+= nextAnchor\.getBoundingClientRect\(\)\.top - anchorTop/);
  assert.doesNotMatch(card, /maxRenderedLines|parseUnified|content\.split/);
  assert.match(api, /"index\/stage-hunk"/);
  assert.match(api, /"repository-diff"[\s\S]*base[\s\S]*scope[\s\S]*path[\s\S]*version/);
  assert.match(api, /placeholderData:[\s\S]*sameDiffContext/);
  assert.match(api, /diff\.version !== input\.version/);
});

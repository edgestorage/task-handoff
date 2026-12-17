import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import { createControlPlaneI18nForTest } from "../src/i18n/testing.ts";

const english = createControlPlaneI18nForTest("en-US").global.t;
const chinese = createControlPlaneI18nForTest("zh-CN").global.t;

test("repository workspace, diff, branch, worktree, and delivery labels render in both locales", () => {
  assert.equal(english("repository.workspace.explorer"), "File Explorer");
  assert.equal(chinese("repository.workspace.explorer"), "文件浏览器");
  assert.equal(english("repository.workspace.fileLoading"), "Loading file…");
  assert.equal(chinese("repository.workspace.fileLoading"), "正在加载文件…");
  assert.equal(english("repository.workspace.directoryLoading"), "Loading folder…");
  assert.equal(chinese("repository.workspace.directoryLoading"), "正在加载目录…");
  assert.equal(english("repository.diff.status.modified"), "Modified");
  assert.equal(chinese("repository.diff.status.modified"), "已修改");
  assert.equal(english("repository.branchesPanel.delete"), "Delete branch");
  assert.equal(chinese("repository.branchesPanel.delete"), "删除分支");
  assert.equal(english("repository.worktreesPanel.remove"), "Remove worktree");
  assert.equal(chinese("repository.worktreesPanel.remove"), "移除工作树");
  assert.equal(english("repository.worktreesPanel.search"), "Search branches, commits, or worktree types…");
  assert.equal(chinese("repository.worktreesPanel.search"), "搜索分支、提交或工作树类型…");
  assert.equal(english("repository.delivery.divergedHint", { ahead: 2, behind: 3 }), "The branch is 2 ahead and 3 behind. Resolve it in the session terminal, then refresh Environment.");
  assert.equal(chinese("repository.delivery.divergedHint", { ahead: 2, behind: 3 }), "分支领先 2、落后 3。请在会话终端中处理后刷新环境。");
  assert.equal(english("repository.worktreesPanel.moveToMainConfirm"), "Move");
  assert.equal(chinese("repository.worktreesPanel.moveToMainConfirm"), "移动");
  assert.equal(english("repository.worktreesPanel.moveToMainCarry", { count: 3 }), "Carries 3 uncommitted changes; ignored files are not carried.");
  assert.equal(chinese("repository.worktreesPanel.moveToMainCarry", { count: 3 }), "将搬运 3 项未提交变更；忽略的文件不会搬运。");
  assert.equal(english("repository.worktreesPanel.blockers.mainDirty"), "Main worktree has uncommitted changes");
  assert.equal(chinese("repository.worktreesPanel.blockers.mainDirty"), "主工作树有未提交变更");
  assert.equal(english("errors.REPOSITORY_MAIN_DIRTY"), "The main worktree has uncommitted changes that must be handled first.");
  assert.equal(chinese("errors.REPOSITORY_MAIN_DIRTY"), "主工作树中的未提交变更必须先处理。");
});

test("repository-owned content and diagnostic values stay byte-for-byte unchanged", async () => {
  const authoritative = {
    path: "src/原始 path.ts",
    content: "const label = 'Do not translate';\n日志：原样保留\n",
    diffLine: "+provider output --raw",
    terminal: "fatal: upstream rejected refs/heads/main",
    log: "2026-07-26T10:00:00Z git status --porcelain=v2",
  };
  const before = structuredClone(authoritative);

  english("repository.workspace.explorer");
  chinese("repository.workspace.explorer");
  assert.deepEqual(authoritative, before);

  const [workspace, diffCard, worktrees] = await Promise.all([
    readFile(new URL("../src/apps/control-plane/instance-detail/RepositoryWorkspace.vue", import.meta.url), "utf8"),
    readFile(new URL("../src/apps/control-plane/instance-detail/RepositoryChangeDiffCard.vue", import.meta.url), "utf8"),
    readFile(new URL("../src/apps/control-plane/instance-detail/RepositoryWorktreesPanel.vue", import.meta.url), "utf8"),
  ]);
  assert.match(workspace, /<RepositoryFilePreview :content="activeTab\.content"[^>]*:path="activeTab\.path"/);
  assert.match(diffCard, /\{\{ item\.row\.hunk\.content \}\}/);
  assert.match(diffCard, /v-html="cell\.line \? renderLine\(cell\.line\) : ' '"/);
  assert.match(worktrees, /\{\{ worktree\.lockReason \}\}/);
  assert.doesNotMatch(`${workspace}\n${diffCard}\n${worktrees}`, /(?:^|[^\w.])t\(\s*(?:activeTab\.content|line\.content|worktree\.lockReason)/);
});

test("runtime path recovery guidance renders in both locales", () => {
  const cases = [
    ["RUNTIME_PATH_REQUIRED", "Enter or select a valid path, then try again.", "请输入或选择有效路径后重试。"],
    ["RUNTIME_PATH_TOO_LONG", "Shorten the path or choose a folder higher in the directory tree, then try again.", "请缩短路径或选择层级更浅的目录后重试。"],
    ["RUNTIME_PATH_INVALID", "Remove invalid characters from the path and try again.", "请移除路径中的无效字符后重试。"],
    ["RUNTIME_PATH_NOT_FOUND", "Refresh the folder or choose a path that still exists.", "请刷新目录，或选择仍然存在的路径。"],
    ["RUNTIME_PATH_INACCESSIBLE", "Check the instance user's access to this path and try again.", "请检查实例用户对该路径的访问权限后重试。"],
    ["RUNTIME_PATH_SCOPE_DENIED", "Choose a path inside the directories this instance is allowed to access.", "请选择此实例允许访问的目录范围内的路径。"],
  ];
  for (const [code, englishMessage, chineseMessage] of cases) {
    assert.equal(english(`repository.errorNotice.recovery.${code}`), englishMessage);
    assert.equal(chinese(`repository.errorNotice.recovery.${code}`), chineseMessage);
  }
});

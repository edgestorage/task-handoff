import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import { fileManagerTargetForActiveSession } from "../src/apps/control-plane/instance-detail/fileManagerTarget.ts";

const previewUrl = new URL("../src/apps/control-plane/instance-detail/SessionPreview.vue", import.meta.url);

test("file manager menu target follows the active session context", () => {
  assert.deepEqual(
    fileManagerTargetForActiveSession({ key: "codex-1", label: "codex", status: "running", kind: "terminal", source: { id: "app-1" } }, undefined),
    { initialView: "files", sessionId: "app-1", sessionKind: "app-session" },
  );
  assert.deepEqual(
    fileManagerTargetForActiveSession({ key: "ai-sessions", label: "AI", status: "idle", kind: "ai" }, { id: "session-1", cwdFolderId: "folder-1" }),
    { initialView: "files", sessionId: "session-1", sessionKind: "ai-session", cwdFolderId: "folder-1" },
  );
  assert.deepEqual(
    fileManagerTargetForActiveSession({ key: "browser-1", label: "embedded-browser", status: "running", kind: "embedded-browser" }, { id: "session-2" }),
    { initialView: "files", sessionId: "session-2", sessionKind: "ai-session" },
  );
  assert.deepEqual(
    fileManagerTargetForActiveSession({
      key: "repository:ai-session:session-3",
      label: "repository",
      status: "open",
      kind: "repository",
      source: { sessionId: "session-3", sessionKind: "ai-session", cwdFolderId: "folder-3" },
    }, { id: "session-other" }),
    { initialView: "files", sessionId: "session-3", sessionKind: "ai-session", cwdFolderId: "folder-3" },
  );
  assert.equal(fileManagerTargetForActiveSession({ key: "overview", label: "status", status: "idle", kind: "status" }, undefined), undefined);
});

test("session app launcher exposes the file manager action for the active workspace", async () => {
  const preview = await readFile(previewUrl, "utf8");

  assert.match(preview, /<AppLaunchMenuItems[\s\S]*?:has-app-actions="true"[\s\S]*?<template #app-actions>[\s\S]*?:disabled="!tabGroup\.fileManagerTarget"[\s\S]*?@select="openFileManager\(tabGroup\.fileManagerTarget\)"[\s\S]*?sessions\.tabs\.fileManager/);
  assert.match(preview, /function openFileManager\(target: RepositoryWorkspaceTabTarget \| undefined\)[\s\S]*?emit\("update:appLaunchMenuOpen", false\);[\s\S]*?emit\("openRepositoryWorkspace", target\);/);
  assert.match(preview, /fileManagerTarget: fileManagerTargetForActiveSession\(activeSession, selectedAiSessionSummary\.value\)/);
});

test("instance panes and Story cache only open file managers by their tab identities", async () => {
  const preview = await readFile(previewUrl, "utf8");
  const sidebar = await readFile(new URL("../story/StoryResourceSidebar.vue", previewUrl), "utf8");
  assert.match(preview, /<FileManagerTabCache :key="instance.id" :workspace-keys="pane.workspaceKeys" :active-key="pane.session\?\.key">\s*<SessionPaneContent/);
  assert.match(preview, /tabs\.filter\(\(tab\) => tab.kind === "repository" && tab.source\?\.page === "workspace"\)\.map\(\(tab\) => tab.key\)/);
  assert.match(sidebar, /<FileManagerTabCache :workspace-keys="workspaceKeys" :active-key="activeKey">[\s\S]*?<SessionPaneContent[\s\S]*?<\/FileManagerTabCache>/);
  assert.match(sidebar, /resource.kind === "repository" && resource.page === "files"\)\.map\(storyResourceKey\)/);
});

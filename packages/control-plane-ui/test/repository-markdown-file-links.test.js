import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { repositoryFileLocation, repositoryRelativeFilePath } from "../src/apps/control-plane/instance-detail/repositoryFilePath.ts";
import { classifyMarkdownLink, resolveRuntimeFilePath, selectedFileTarget } from "../src/components/ai-session/markdown-link-target.ts";

const context = {
  availability: "available",
  sessionKind: "ai-session",
  sessionId: "session-1",
  observedAt: "2026-07-26T00:00:00.000Z",
  repositoryRoot: "/workspace/project",
  cwdRelativePath: "packages/ui",
};

test("Markdown file paths resolve against the authoritative repository context", () => {
  assert.equal(repositoryRelativeFilePath("proposal.md", context), "packages/ui/proposal.md");
  assert.equal(repositoryRelativeFilePath("../spec.md#design", context), "packages/spec.md");
  assert.equal(repositoryRelativeFilePath("/workspace/project/docs/a%20b.md", context), "docs/a b.md");
  assert.equal(repositoryRelativeFilePath("file:///workspace/project/README.md", context), "README.md");
  assert.equal(repositoryRelativeFilePath("file:///C:/workspace/project/README.md", {
    ...context,
    repositoryRoot: "C:/workspace/project",
  }), "README.md");
  assert.equal(repositoryRelativeFilePath("/C:/workspace/project/README.md", {
    ...context,
    repositoryRoot: "C:/workspace/project",
  }), "README.md");
  assert.equal(repositoryRelativeFilePath("FILE:///C:/WORKSPACE/PROJECT/README.md", {
    ...context,
    repositoryRoot: "C:/workspace/project",
  }), "README.md");
  assert.equal(repositoryRelativeFilePath("file://server/workspace/project/README.md", {
    ...context,
    repositoryRoot: "//SERVER/Workspace/Project",
  }), "README.md");
});

test("Markdown link targets distinguish safe web links from file paths and unknown schemes", () => {
  assert.deepEqual(classifyMarkdownLink("https://example.com/a"), { kind: "web", href: "https://example.com/a", url: "https://example.com/a" });
  assert.equal(classifyMarkdownLink("javascript:alert(1)").kind, "unsupported");
  assert.deepEqual(classifyMarkdownLink("README.md", context), { kind: "file", href: "README.md", path: "packages/ui/README.md" });
  assert.deepEqual(classifyMarkdownLink("/C:/workspace/project/README.md", {
    ...context,
    repositoryRoot: "C:\\workspace\\project",
  }), { kind: "file", href: "/C:/workspace/project/README.md", path: "README.md" });
});

test("session selections recognize a single file path and retain the original file explorer href", () => {
  const archive = "/Users/cds-dn-567/projects/日常/downloads/素材卡审申诉（方舟版）-RPA-1.1.8.zip";
  assert.deepEqual(selectedFileTarget(`  ${archive}  `), { kind: "file", href: archive, path: archive });
  assert.equal(selectedFileTarget("C:\\My Files\\文件.zip").path, "C:/My Files/文件.zip");
  assert.equal(selectedFileTarget("file:///tmp/a%20b.zip").path, "/tmp/a b.zip");
  assert.equal(selectedFileTarget("../My Files/a.zip").path, "../My Files/a.zip");
  assert.deepEqual(selectedFileTarget("src/file.ts:12:3"), { kind: "file", href: "src/file.ts:12:3", path: "src/file.ts", line: 12, column: 3 });
  assert.equal(resolveRuntimeFilePath(selectedFileTarget("src/file.ts#L42").path, "/project"), "/project/src/file.ts");
});

test("session selections do not turn prose, versions, globs, URLs or multiple paths into files", () => {
  for (const text of ["", "普通文字", "RPA 1.1.8", "1.1.8", "打开 /tmp/a.zip", "a/b", "flows/*.json", "https://example.org/a.md", "//example.org/a.md", "javascript:alert(1)", "/tmp/a.zip\n/tmp/b.zip", "/tmp/a.zip /tmp/b.zip"]) {
    assert.equal(selectedFileTarget(text), undefined, text);
  }
});

test("Markdown file paths cannot escape or address a different repository", () => {
  assert.equal(repositoryRelativeFilePath("../../../secret.txt", context), undefined);
  assert.equal(repositoryRelativeFilePath("/workspace/other/secret.txt", context), undefined);
});

test("Markdown file paths preserve source line and column locations", () => {
  assert.deepEqual(repositoryFileLocation("/workspace/project/src/routes.ts:112", context), { path: "src/routes.ts", line: 112, column: undefined });
  assert.deepEqual(repositoryFileLocation("../spec.md:24:7", context), { path: "packages/spec.md", line: 24, column: 7 });
  assert.deepEqual(repositoryFileLocation("README.md#L8", context), { path: "packages/ui/README.md", line: 8, column: undefined });
  assert.deepEqual(repositoryFileLocation("README.md#L8C3-L12C9", context), { path: "packages/ui/README.md", line: 8, column: 3 });
});

test("runtime file links resolve relative paths against the local session cwd", () => {
  assert.equal(resolveRuntimeFilePath("knowledge/note.md", "/Users/me/project"), "/Users/me/project/knowledge/note.md");
  assert.equal(resolveRuntimeFilePath("/Users/me/project/knowledge/note.md", "/ignored"), "/Users/me/project/knowledge/note.md");
  assert.equal(resolveRuntimeFilePath("knowledge\\note.md", "C:\\Users\\me\\project\\"), "C:\\Users\\me\\project\\knowledge\\note.md");
  assert.equal(resolveRuntimeFilePath("knowledge/note.md"), undefined);
  assert.equal(resolveRuntimeFilePath("knowledge/note.md", "relative/project"), undefined);
});

test("AI session Markdown file links are routed into File Explorer", async () => {
  const root = new URL("../src/", import.meta.url);
  const [markdown, panel, workspace] = await Promise.all([
    readFile(new URL("components/ai-session/AiSessionStreamingMarkdown.vue", root), "utf8"),
    readFile(new URL("apps/control-plane/instance-detail/AiSessionPanel.vue", root), "utf8"),
    readFile(new URL("apps/control-plane/instance-detail/RepositoryWorkspace.vue", root), "utf8"),
  ]);
  assert.match(markdown, /@click="handleLinkClick"/);
  assert.match(markdown, /emit\("openFile", href\)/);
  assert.match(panel, /@open-file="openMarkdownFile/);
  assert.match(panel, /emit\("openRepositoryWorkspace"/);
  assert.match(workspace, /runtimeFileLocation\(href, runtimeRoot\.value\)/);
  assert.match(workspace, /void openFile\(location\)/);
});

test("Markdown web links stay in the Story browser when available and otherwise leave the Electron renderer", async () => {
  const markdown = await readFile(new URL("../src/components/ai-session/AiSessionStreamingMarkdown.vue", import.meta.url), "utf8");
  assert.match(markdown, /function isWebHref\(href: string\)/);
  assert.match(markdown, /event\.preventDefault\(\);\s*if \(openStoryBrowser\) \{\s*openStoryBrowser\(props\.instanceId, href\);\s*return;\s*\}\s*void openExternalLink\(href\);/);
  assert.match(markdown, /openDesktopExternalUrl\(href\)/);
  assert.match(markdown, /window\.open\(href, "_blank", "noopener,noreferrer"\)/);
});

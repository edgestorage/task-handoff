import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import ts from "typescript";
import * as vue from "vue";
import { compileScript, parse } from "vue/compiler-sfc";
import * as previews from "../src/apps/control-plane/instance-detail/repositoryPreview.ts";
import * as runtimeFiles from "../src/apps/control-plane/instance-detail/runtimeFilePath.ts";
import * as links from "../src/components/ai-session/markdown-link-target.ts";

const componentRoot = new URL("../src/apps/control-plane/instance-detail/", import.meta.url);
class ApiError extends Error { constructor(code) { super(code); this.code = code; } }
const tick = async () => { await new Promise(setImmediate); await vue.nextTick(); };
const context = { availability: "not-worktree", displayName: "project", repositoryRoot: "/workspace/project", cwdRelativePath: "session/subdir" };
const runtimeRoot = "/workspace/project/session/subdir";
const runtimePath = (value = "") => value ? `${runtimeRoot}/${value}` : runtimeRoot;
const entry = (path, kind = "file") => ({ path, name: path.split("/").at(-1), kind, traversable: kind === "directory" });

function mountComponent(name, initialProps, modules) {
  const source = fs.readFileSync(new URL(name, componentRoot), "utf8");
  const script = compileScript(parse(source).descriptor, { id: name });
  const compiled = ts.transpileModule(script.content, { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText;
  const exports = {};
  new Function("require", "exports", compiled)((key) => {
    if (key === "vue") return vue;
    if (key === "vue-i18n") return { useI18n: () => ({ t: (key) => key }) };
    if (key in modules) return modules[key];
    if (key.endsWith(".vue") || key.startsWith("../../../components/ui/") || key === "@lucide/vue") return {};
    throw new Error(`Unexpected import: ${key}`);
  }, exports);
  const props = vue.reactive(initialProps);
  const events = [];
  let state;
  const component = {
    ...exports.default,
    setup(input, ctx) { state = exports.default.setup(input, ctx); return state; },
    render: () => null,
  };
  const renderer = vue.createRenderer({ createComment: () => ({}), insert() {}, remove() {}, parentNode: () => null, nextSibling: () => null });
  const app = renderer.createApp({ render: () => vue.h(component, { ...props, onOpenFile: (value) => events.push(value) }) });
  app.mount({});
  return { props, state, events, stop: () => app.unmount() };
}

async function workspace(t, apiOverrides = {}, propOverrides = {}, desktopOverrides = {}) {
  const previousDocument = globalThis.document;
  const previousWindow = globalThis.window;
  globalThis.document = {};
  globalThis.window = { setTimeout, clearTimeout };
  const calls = [];
  const toasts = [];
  const api = {
    async getRuntimeFileDirectory(_target, path) {
      calls.push(["directory", path]);
      return {
        path,
        snapshotId: `snapshot:${path}`,
        entries: path === runtimeRoot
          ? [entry(runtimePath("docs"), "directory"), entry(runtimePath("README.md"))]
          : [entry(runtimePath("docs/guide.md"))],
      };
    },
    async getRuntimeFile(_target, path) { calls.push(["text", path]); return { path, content: "# Heading\n\nBody", version: "version", byteLength: 15, mode: {} }; },
    async getRuntimeFileContentHeaders(_target, path) { calls.push(["raw", path]); return new Headers({ "content-type": "video/mp4" }); },
    async searchRuntimeFiles(_target, path, query) { return { path, snapshotId: `snapshot:${path}`, entries: [entry(runtimePath(`${query}.md`))], truncated: false }; },
    ...apiOverrides,
  };
  const mounted = mountComponent("RepositoryWorkspace.vue", { context, instanceId: "instance", sessionId: "session", sessionKind: "ai-session", pathSearchSupported: true, fileContentSupported: true, ...propOverrides }, {
    "@tanstack/vue-query": { useQueryClient: () => ({ setQueryData() {} }) },
    "../../../api/client": { ApiError },
    "../../../api/repository": api,
    "../../../lib/desktopBridge": { canOpenDesktopLocalPath: () => false, canRevealDesktopLocalPath: () => false, ...desktopOverrides },
    "./runtimeFilePath": runtimeFiles,
    "./repositoryPreview": previews,
    "../useControlPlaneToasts": { showControlPlaneToast: (...args) => toasts.push(args) },
    "../workbenchSearch": { useWorkbenchOpenFiles: () => {} },
  });
  t.after(() => { mounted.stop(); globalThis.document = previousDocument; globalThis.window = previousWindow; });
  await tick();
  return { ...mounted, calls, toasts };
}

test("up from a preview browses its containing directory, then continues up from the directory", async (t) => {
  const { state, calls } = await workspace(t);
  const path = runtimePath("docs/guide.md");
  await state.openFile({ path });
  state.fileSearch.value = "guide";
  await state.goToParentDirectory();
  assert.equal(state.activeTab.value, undefined);
  assert.equal(state.currentDirectoryPath.value, runtimePath("docs"));
  assert.equal(state.fileSearch.value, "");
  assert.deepEqual(state.workspaceTreeNodes.value.map((node) => node.path), [path]);
  assert.deepEqual(calls.filter(([type]) => type === "directory"), [["directory", runtimeRoot], ["directory", runtimePath("docs")]]);
  await state.goToParentDirectory();
  assert.equal(state.currentDirectoryPath.value, runtimeRoot);
  assert.equal(state.tabs.value.some((tab) => tab.path === path), true);
});

test("up is a no-op at the filesystem root", async (t) => {
  const { state, calls } = await workspace(t, {}, { context: { ...context, repositoryRoot: "/", cwdRelativePath: "" } });
  assert.equal(state.parentDirectoryPath.value, undefined);
  await state.goToParentDirectory();
  assert.deepEqual(calls, [["directory", "/"]]);
});

test("a rejected parent lookup leaves the preview in place and surfaces an error", async (t) => {
  const directoryError = new Error("Permission denied");
  const { state, toasts } = await workspace(t, {
    async getRuntimeFileDirectory(_target, path) {
      if (path !== runtimeRoot) throw directoryError;
      return { path, snapshotId: "root", entries: [] };
    },
  });
  const path = runtimePath("docs/guide.md");
  await state.openFile({ path });
  await state.goToParentDirectory();
  assert.equal(state.activeTab.value.path, path);
  assert.deepEqual(state.directoryLoadError.value, { path: runtimePath("docs"), error: directoryError });
  assert.deepEqual(toasts, [["repository.errors.directoryLoad", "error"]]);
});

test("a late parent lookup does not replace a subsequently opened file", async (t) => {
  let finish;
  const { state } = await workspace(t, {
    async getRuntimeFileDirectory(_target, path) {
      if (path === runtimeRoot) return { path, snapshotId: "root", entries: [] };
      return new Promise((resolve) => { finish = () => resolve({ path, snapshotId: "parent", entries: [] }); });
    },
  });
  await state.openFile({ path: runtimePath("docs/guide.md") });
  const pending = state.goToParentDirectory();
  await state.openFile({ path: runtimePath("README.md") });
  finish();
  await pending;
  assert.equal(state.activeTab.value.path, runtimePath("README.md"));
});

test("system file manager requires a desktop-local runtime and a matching bridge method", async (t) => {
  const desktopCalls = [];
  const { state, props, toasts } = await workspace(t, {}, {}, {
    canOpenDesktopLocalPath: () => true,
    canRevealDesktopLocalPath: () => true,
    async openDesktopLocalPath(path) { desktopCalls.push(["open", path]); return { ok: true }; },
    async revealDesktopLocalPath(path) { desktopCalls.push(["reveal", path]); return { ok: false }; },
  });
  await state.openInSystemFileManager();
  assert.deepEqual(desktopCalls, []);
  props.runtimePathAccess = "desktop-local";
  await vue.nextTick();
  await state.openInSystemFileManager();
  await state.openFile({ path: runtimePath("photo.png") });
  assert.equal(state.actionFile.value, undefined);
  await state.openInSystemFileManager();
  assert.deepEqual(desktopCalls, [["open", runtimeRoot], ["reveal", runtimePath("photo.png")]]);
  assert.deepEqual(toasts, [["repository.fileManager.openInSystemFileManagerError", "error"]]);
});

test("an older desktop with no bridge methods does not offer system file manager actions", async (t) => {
  const { state } = await workspace(t, {}, { runtimePathAccess: "desktop-local" });
  assert.equal(state.desktopPath.value, undefined);
  await state.openFile({ path: runtimePath("README.md") });
  assert.equal(state.desktopPath.value, undefined);
});

test("rename and delete use server versions and deletion returns to the containing directory", async (t) => {
  const mutations = [];
  const oldPath = runtimePath("docs/guide.md");
  const renamed = runtimePath("docs/new-guide.md");
  const { state } = await workspace(t, {
    async renameRuntimeFile(_target, input) {
      mutations.push(input);
      return { file: { path: renamed, content: "# Heading", version: "new-version", byteLength: 9, mode: {} } };
    },
    async deleteRuntimeFile(_target, input) { mutations.push(input); return {}; },
  });
  await state.openFile({ path: runtimePath("README.md") });
  await state.openFile({ path: oldPath });
  state.openRenameDialog(state.actionFile.value);
  state.renameDestination.value = "new-guide.md";
  await state.renameFile();
  assert.equal(state.activeTab.value.path, renamed);
  state.openDeleteDialog(state.actionFile.value);
  assert.equal(mutations.length, 1);
  await state.deleteFile();
  assert.deepEqual(mutations, [
    { path: oldPath, destination: renamed, expectedVersion: "version", expectedSnapshotId: `snapshot:${runtimePath("docs")}` },
    { path: renamed, expectedVersion: "new-version", expectedSnapshotId: `snapshot:${runtimePath("docs")}`, confirm: true },
  ]);
  assert.equal(state.activeTab.value, undefined);
  assert.equal(state.currentDirectoryPath.value, runtimePath("docs"));
});

test("runtime parent resolution keeps Windows drive and UNC share roots intact", () => {
  assert.equal(runtimeFiles.parentRuntimePath("C:\\"), "C:/");
  assert.equal(runtimeFiles.parentRuntimePath("C:\\file.txt"), "C:/");
  assert.equal(runtimeFiles.parentRuntimePath("\\\\host\\share"), "//host/share");
  assert.equal(runtimeFiles.parentRuntimePath("\\\\host\\share\\file.txt"), "//host/share");
});

test("the initial browser uses loaded root files and shares expanded/search state with the breadcrumb picker", async (t) => {
  const { state, calls } = await workspace(t);
  assert.equal(state.activeTab.value, undefined);
  assert.deepEqual(state.breadcrumbSegments.value.map((part) => part.label), ["/", "workspace", "project", "session", "subdir"]);
  assert.deepEqual(state.workspaceTreeNodes.value.map((node) => node.path), [runtimePath("docs"), runtimePath("README.md")]);
  await state.toggleDirectory(entry(runtimePath("docs"), "directory"));
  const segments = state.breadcrumbSegments.value;
  await state.updateBreadcrumbPicker(segments.length - 1, segments.at(-1), true);
  assert.deepEqual(state.workspaceTreeNodes.value.map((node) => node.path), [runtimePath("docs"), runtimePath("docs/guide.md"), runtimePath("README.md")]);
  assert.equal(calls.filter(([type, path]) => type === "directory" && path === runtimeRoot).length, 1);
  state.fileSearch.value = "read";
  await new Promise((resolve) => setTimeout(resolve, 210));
  assert.equal(state.workspaceTreeNodes.value[0].path, runtimePath("read.md"));
  state.openBreadcrumbIndex.value = undefined;
  await tick();
  assert.equal(state.fileSearch.value, "read");
  assert.equal(state.workspaceTreeNodes.value[0].path, runtimePath("read.md"));
});

test("Markdown defaults to rendered preview and source-line requests always select source, including cached files", async (t) => {
  const { state, calls } = await workspace(t);
  await state.openFile({ path: runtimePath("README.md") });
  await tick();
  assert.equal(state.activeTabIsMarkdown.value, true);
  assert.equal(state.markdownView.value, "preview");
  state.setMarkdownView("source");
  assert.equal(state.markdownView.value, "source");
  await state.openFile({ path: runtimePath("README.md"), line: 2 });
  await tick();
  state.setMarkdownView("preview");
  await state.openFile({ path: runtimePath("README.md"), line: 2 });
  assert.equal(state.markdownView.value, "source");
  assert.equal(calls.filter(([type]) => type === "text").length, 1);
  await state.openFile({ path: runtimePath("index.ts") });
  assert.equal(state.activeTabIsMarkdown.value, false);
});

test("media uses raw metadata instead of the text reader and chooses a viewer from the authoritative MIME", async (t) => {
  const { state, calls } = await workspace(t);
  await state.openFile({ path: runtimePath("recording.PNG") });
  assert.deepEqual(calls.filter(([type]) => type === "text"), []);
  assert.equal(state.activeTab.value.kind, "media");
  assert.equal(state.activeTab.value.previewKind, "video");
  assert.equal(state.openingFilePath.value, undefined);
});

test("unknown binary and large text files use a download view after an explicit text-reader rejection", async (t) => {
  const { state } = await workspace(t, {
    async getRuntimeFile() { throw new ApiError("RUNTIME_FILES_FILE_BINARY"); },
    async getRuntimeFileContentHeaders() { return new Headers({ "content-type": "application/octet-stream" }); },
  });
  await state.openFile({ path: runtimePath("archive.bin") });
  assert.equal(state.activeTab.value.previewKind, "download");
  assert.equal(state.fileOpenError.value, undefined);
});

test("v0.0.49 instances without raw-file capability keep text browsing and never receive content requests", async (t) => {
  const { state, calls } = await workspace(t, {}, { fileContentSupported: false });
  await state.openFile({ path: runtimePath("README.md") });
  assert.equal(state.activeTab.value.kind, "file");
  await state.openFile({ path: runtimePath("photo.png") });
  assert.equal(calls.some(([type]) => type === "raw"), false);
});

test("a late media response cannot replace a subsequently selected text file", async (t) => {
  let finish;
  const { state } = await workspace(t, { getRuntimeFileContentHeaders: () => new Promise((resolve) => { finish = resolve; }) });
  const pending = state.openFile({ path: runtimePath("movie.mp4") });
  assert.equal(state.openingFilePath.value, runtimePath("movie.mp4"));
  await state.openFile({ path: runtimePath("README.md") });
  finish(new Headers({ "content-type": "video/mp4" }));
  await pending;
  assert.equal(state.activeTab.value.path, runtimePath("README.md"));
  assert.equal(state.tabs.value.length, 1);
});

test("viewer selection covers browser-supported images, audio, video, PDF and unknown files", () => {
  for (const [mime, kind] of [["image/svg+xml", "image"], ["video/webm", "video"], ["audio/mpeg", "audio"], ["application/pdf", "pdf"], ["application/zip", "download"]]) {
    assert.equal(previews.repositoryMediaKind(`${mime}; charset=utf-8`), kind);
  }
});

test("Markdown images resolve relative to the document rather than the session cwd and cannot escape the repository", async (t) => {
  const mounted = mountComponent("RepositoryMarkdownPreview.vue", {
    content: "", context, path: "docs/guide.md", target: { instanceId: "i", sessionId: "s", sessionKind: "ai-session" }, fileContentSupported: true,
  }, {
    "../../../api/repository": { repositoryFileContentUrl: (_target, path) => `/raw?${new URLSearchParams({ path })}` },
    "../../../components/ai-session/markdown-link-target": links,
    "../../../lib/desktopBridge": {},
    "./runtimeFilePath": runtimeFiles,
  });
  t.after(mounted.stop);
  assert.equal(mounted.state.resolveImageSrc("./images/a%20b.png"), "/raw?path=docs%2Fimages%2Fa+b.png");
  assert.equal(mounted.state.resolveImageSrc("../../secret.png"), undefined);
  assert.equal(mounted.state.resolveImageSrc("javascript:alert(1)"), undefined);
  assert.equal(mounted.state.resolveImageSrc("https://example.com/a.png"), "https://example.com/a.png");
  mounted.props.fileContentSupported = false;
  await vue.nextTick();
  assert.equal(mounted.state.resolveImageSrc("./a.png"), undefined);
});

test("Markdown file links use the document directory and same-file source fragments preserve the requested line", async (t) => {
  const previousElement = globalThis.Element;
  globalThis.Element = class { closest() { return this; } getAttribute() { return this.href; } };
  const mounted = mountComponent("RepositoryMarkdownPreview.vue", {
    content: "", context, path: "docs/guide.md", target: {}, fileContentSupported: true,
  }, {
    "../../../api/repository": {},
    "../../../components/ai-session/markdown-link-target": links,
    "../../../lib/desktopBridge": {},
    "./runtimeFilePath": runtimeFiles,
  });
  t.after(() => { mounted.stop(); globalThis.Element = previousElement; });
  const click = async (href) => {
    const target = new Element();
    target.href = href;
    let prevented = false;
    await mounted.state.handleLinkClick({ target, preventDefault() { prevented = true; }, stopPropagation() {} });
    assert.equal(prevented, true);
  };
  await click("../README.md");
  assert.deepEqual(mounted.events[0], { path: "README.md", line: undefined, column: undefined });
  await click("#L12");
  assert.deepEqual(mounted.events[1], { path: "docs/guide.md", line: 12, column: undefined });
  await click("#section");
  await click("javascript:alert(1)");
  assert.equal(mounted.events.length, 2);
});

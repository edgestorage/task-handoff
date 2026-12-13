import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { JSDOM } from "jsdom";
import ts from "typescript";
import * as vue from "vue";
import { compileScript, parse } from "vue/compiler-sfc";
import * as previews from "../src/apps/control-plane/instance-detail/repositoryPreview.ts";
import * as sourceLines from "../src/apps/control-plane/instance-detail/repositorySourceLines.ts";
import * as reviewModel from "../src/apps/control-plane/instance-detail/reviewModel.ts";
import * as diffPresentation from "../src/apps/control-plane/instance-detail/repositoryDiffPresentation.ts";
import { sourceLanguageForPath } from "../src/components/source-code/sourceLanguage.ts";
import * as explorer from "../src/apps/control-plane/instance-detail/fileExplorer.ts";
import * as repositoryComposer from "../src/apps/control-plane/repositoryComposer.ts";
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

test("review selection, hunk capability, stale recovery and staging follow the authoritative scope", async (t) => {
  const calls = [];
  const working = { path: "a.ts", scope: "unstaged", status: "modified", version: "work" };
  const staged = { ...working, scope: "staged", version: "index" };
  const next = { ...working, path: "b.ts", version: "other" };
  let snapshot = { snapshotId: "one", entries: [working, staged, next] };
  const context = () => ({ repositoryRoot: "/repo", availability: "available", snapshotId: snapshot.snapshotId });
  const { props, state, stop } = mountComponent("RepositoryChangesReviewTab.vue", {
    instanceId: "instance", session: { source: { sessionId: "session", sessionKind: "ai-session" } }, stageHunkSupported: false,
  }, {
    "@vueuse/core": { useElementSize: () => ({ width: vue.ref(1080) }), useStorage: (_, initial) => vue.ref(initial), useEventListener() {} },
    "@tanstack/vue-query": { useQueryClient: () => ({ setQueryData() {} }) },
    "@tanstack/vue-virtual": { useVirtualizer: () => vue.shallowRef({ getVirtualItems: () => [], scrollToIndex: index => calls.push(["focus", index]) }) },
    "../../../api/client": { ApiError },
    "../../../api/repository": {
      getRepositoryContext: async () => context(), getRepositoryChanges: async () => snapshot,
      stageRepositoryHunk: async (_, request) => {
        calls.push(["hunk", request]);
        snapshot = { ...snapshot, snapshotId: "two", entries: [{ ...working, version: "updated" }, staged, next] };
        throw new ApiError("REPOSITORY_STATE_STALE");
      },
      stageRepositoryPaths: async (_, request) => {
        calls.push(["stage", request]);
        snapshot = { snapshotId: "three", entries: [staged, next] };
        return { snapshotId: snapshot.snapshotId, changes: snapshot, context: context() };
      },
    },
    "./reviewModel": reviewModel, "./repositoryAvailability": {}, "../useControlPlaneToasts": { showControlPlaneToast() {} },
  });
  t.after(stop);
  await tick();
  assert.equal(state.logicalFileCount.value, 2);
  await state.focusChange(staged);
  state.single.value = true;
  await tick();
  assert.equal(state.displayed.value[0].scope, "staged");
  await state.focusChange(working);
  state.toggleReviewed(working);
  state.selected.add(reviewModel.versionKey(working));
  await state.stageHunk(working, "block");
  assert.equal(calls.some(call => call[0] === "hunk"), false);
  props.stageHunkSupported = true;
  await tick();
  await state.stageHunk(working, "block");
  await tick();
  assert.equal(state.pageError.value.code, "REPOSITORY_STATE_STALE");
  assert.equal(state.selected.size, 0);
  assert.equal(state.reviewed.size, 0);
  await state.batch([state.current.value]);
  await tick();
  assert.deepEqual(calls.find(call => call[0] === "stage")[1], { paths: [{ path: "a.ts", expectedVersion: "updated" }], expectedSnapshotId: "two" });
  assert.equal(state.current.value.path, "b.ts");
});

test("a large diff joining the shared viewport reads the current offset without writing it", async (t) => {
  const { window } = new JSDOM("<main></main>");
  const viewport = window.document.querySelector("main");
  Object.defineProperties(viewport, { offsetHeight: { value: 597 }, offsetWidth: { value: 900 } });
  const writes = [];
  viewport.scrollTo = ({ top }) => { writes.push(top); viewport.scrollTop = top; };
  const data = vue.shallowRef();
  const { state, props, stop } = mountComponent("RepositoryChangeDiffCard.vue", {
    entry: { scope: "unstaged", path: "changes.rs", version: "v1" }, active: false, landing: 0, expandedGaps: new Map(),
    viewport, start: 2000, collapsed: false, pending: false, busy: false, reviewed: false, wrap: false, viewMode: "unified",
    base: "base", sessionId: "session", sessionKind: "ai-session", snapshotId: "one", instanceId: "test",
  }, {
    "@vueuse/core": { useElementSize: () => ({ width: vue.ref(900) }) },
    "@tanstack/vue-virtual": await import("@tanstack/vue-virtual"),
    "../../../api/repository": { useRepositoryDiffQuery: () => ({ data, error: vue.ref(), isPending: vue.ref(false) }) },
    "./reviewWords": {}, "./repositoryDiffPresentation": diffPresentation, "./repositorySyntaxHighlight": {},
  });
  t.after(stop);
  viewport.scrollTop = 2160;
  data.value = { contextGaps: [], lines: Array.from({ length: 900 }, (_, index) => ({ kind: "addition", content: "row", newLine: index + 1 })) };
  await tick();
  assert.deepEqual(writes, []);
  assert.equal(state.lines.value.scrollOffset, 2160);
  viewport.scrollTop = 6036;
  viewport.dispatchEvent(new window.Event("scroll"));
  await tick();
  assert.equal(state.lines.value.range.startIndex, 200);
  props.collapsed = true;
  await tick();
  viewport.scrollTop = 8036;
  props.collapsed = false;
  await tick();
  assert.equal(state.lines.value.range.startIndex, 300);
  assert.deepEqual(writes, []);
});

test("split diff navigation visits each block once at the scroll limit and lands on the last block when going back", async (t) => {
  const pane = '<div class="diff-lines"><div data-hunk-id="a" data-index="0"></div><div data-hunk-id="b" data-index="4"></div><div data-hunk-id="c" data-index="8"></div></div>';
  const { document } = new JSDOM(`<main><article><section>${pane}${pane}</section></article></main>`).window;
  const viewport = document.querySelector("main");
  for (const head of document.querySelectorAll("[data-index]")) head.getBoundingClientRect = () => ({ top: 36 + 20 * Number(head.dataset.index) });
  const { state, props, stop } = mountComponent("RepositoryChangeDiffCard.vue", {
    entry: { scope: "unstaged", path: "a.ts", version: "v1" }, active: true, landing: -1, expandedGaps: new Map(),
    viewport, start: 0, collapsed: false, pending: false, busy: false, reviewed: false, wrap: false, viewMode: "split",
    base: "base", sessionId: "session", sessionKind: "ai-session", snapshotId: "one", instanceId: "test",
  }, {
    "@vueuse/core": { useElementSize: () => ({ width: vue.ref(1000) }) },
    "@tanstack/vue-virtual": { useVirtualizer: () => vue.shallowRef({ measure() {} }) },
    "../../../api/repository": { useRepositoryDiffQuery: () => ({ data: vue.ref(), error: vue.ref(), isPending: vue.ref(false) }) },
    "./reviewWords": {}, "./repositoryDiffPresentation": diffPresentation, "./repositorySyntaxHighlight": {},
  });
  t.after(stop);
  state.card.value = document.querySelector("article");
  state.table.value = document.querySelector("section");
  await tick();
  assert.equal(state.blockCursor.value.index, 8);
  props.landing = 0;
  await tick();
  assert.equal(state.jumpBlock(-1), true);
  assert.equal(state.blockCursor.value.index, 4);
  assert.equal(state.jumpBlock(-1), true);
  assert.equal(state.blockCursor.value.index, 0);
  assert.equal(state.jumpBlock(-1), false);
  assert.equal(state.jumpBlock(1), true);
  assert.equal(state.blockCursor.value.index, 4);
  assert.equal(state.jumpBlock(1), true);
  assert.equal(state.jumpBlock(1), false);
});

test("source rows retain multiline syntax, blank lines and escaped source", () => {
  const document = new JSDOM("<code></code>").window.document;
  const source = document.querySelector("code");
  const text = "/* 注释\r\n * <img src=x>\r\n */\r\n\r\nconst text = `first\nsecond`;\n";
  assert.equal(sourceLines.renderSourceLines(source, text, "typescript"), 7);
  assert.deepEqual(Array.from(source.children, (row) => row.textContent), text.split(/\r?\n/));
  assert.equal(source.querySelectorAll(".hljs-comment").length, 3);
  assert.equal(source.querySelectorAll(".hljs-string").length, 2);
  assert.equal(source.querySelector("img"), null);
  assert.equal(source.lastElementChild.dataset.line, "7");
  assert.equal(sourceLines.renderSourceLines(source, "", ""), 1);
  assert.equal(source.childElementCount, 1);
  assert.equal(source.textContent, "");
});

test("source preview uses actual row positions for jumps, wrapping and file switches", async (t) => {
  const content = `# 标题\r\n${"中文长行".repeat(80)}\r\n\r\n正文\r\n`;
  const mounted = mountComponent("RepositoryFilePreview.vue", { path: "README.md", content, line: 4 }, {
    "./repositorySyntaxHighlight": { repositoryLanguageForPath: sourceLanguageForPath },
    "./repositorySourceLines": sourceLines,
    "../useControlPlaneToasts": { showControlPlaneToast() {} },
  });
  t.after(mounted.stop);
  const { props, state } = mounted;
  const dom = new JSDOM("<div data-task-handoff-scroll-viewport><pre><code></code></pre></div>");
  const viewport = dom.window.document.querySelector("div");
  const source = viewport.querySelector("code");
  Object.defineProperty(viewport, "clientHeight", { value: 100 });
  Object.defineProperties(dom.window.HTMLElement.prototype, {
    offsetTop: { get() { return (state.wrapped.value ? [6, 26, 146, 166, 186] : [6, 26, 46, 66, 86])[this.dataset.line - 1]; } },
    offsetHeight: { get() { return state.wrapped.value && this.dataset.line === "2" ? 120 : 20; } },
  });
  state.source.value = source;
  await tick();
  assert.equal(state.wrapped.value, true);
  assert.equal(state.lineCount.value, 5);
  assert.equal(viewport.scrollTop, 126);
  assert.equal(source.querySelector("[data-active]").dataset.line, "4");
  for (const input of ["", "0", "6", "2.5", "1e0"]) {
    state.jumpInput.value = input;
    state.jumpToLine();
    assert.equal(viewport.scrollTop, 126);
  }
  state.jumpInput.value = "2";
  state.jumpToLine();
  assert.equal(viewport.scrollTop, 26);
  assert.equal(source.querySelector("[data-active]").dataset.line, "2");
  viewport.scrollTop = 150;
  await state.changeWrap(false);
  assert.equal(viewport.scrollTop, 50);
  assert.equal(source.querySelectorAll("[data-active]").length, 1);
  viewport.scrollLeft = 350;
  props.path = "example.ts";
  props.line = undefined;
  await tick();
  assert.equal(viewport.scrollLeft, 0);
  assert.equal(viewport.scrollTop, 0);
  assert.equal(source.querySelector("[data-active]"), null);
  assert.equal(state.wrapped.value, false);
  props.path = "README.MARKDOWN";
  await tick();
  assert.equal(state.wrapped.value, true);
  const writes = [];
  const original = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: { clipboard: { writeText: (text) => writes.push(text) } } });
  t.after(() => original ? Object.defineProperty(globalThis, "navigator", original) : delete globalThis.navigator);
  await state.copySource();
  assert.deepEqual(writes, [content]);
});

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
    "./fileExplorer": explorer,
    "../repositoryComposer": repositoryComposer,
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

test("the initial browser shares directory snapshots but keeps breadcrumb searches separate", async (t) => {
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
  state.pickerSearch.value = "guide";
  await new Promise((resolve) => setTimeout(resolve, 210));
  assert.equal(state.popupNodes.value[0].path, runtimePath("guide.md"));
  assert.equal(state.workspaceTreeNodes.value[0].path, runtimePath("read.md"));
  state.closePicker();
  await tick();
  assert.equal(state.fileSearch.value, "read");
  assert.equal(state.workspaceTreeNodes.value[0].path, runtimePath("read.md"));
});

test("explorer orders siblings naturally without changing the authoritative listing", () => {
  const entries = [entry(".env"), entry("file10"), entry(".git", "directory"), entry("file2"), entry("apps", "directory")];
  entries[1].size = 42;
  entries[3].size = 12;
  const view = explorer.defaultExplorerView();
  const visible = () => explorer.visibleEntries(entries, view).map((item) => item.name);
  assert.deepEqual(visible(), ["apps", ".git", "file2", "file10", ".env"]);
  view.showHidden = false;
  view.sort = "size";
  assert.deepEqual(visible(), ["apps", "file10", "file2"]);
  assert.equal(entries[0].name, ".env");
  assert.equal(explorer.relativeExplorerPath("C:\\project", "C:\\project\\src\\main.ts"), "src/main.ts");
  assert.equal(explorer.relativeExplorerPath("/project", "/project-other/file"), undefined);
});

test("row selection stays independent of an in-flight preview and survives history navigation", async (t) => {
  let finish;
  const { state } = await workspace(t, { getRuntimeFile: () => new Promise(resolve => { finish = resolve; }) });
  const [folder, file] = state.workspaceTreeNodes.value;
  const activePaths = () => state.workspaceTreeNodes.value.filter(node => node.active).map(node => node.path);
  state.selectWorkspaceTreeNode(file);
  assert.deepEqual(activePaths(), [file.path]);
  state.selectedPath.value = folder.path;
  finish({ path: file.path, content: "preview" });
  await tick();
  assert.equal(state.currentFilePath.value, file.path);
  assert.deepEqual(activePaths(), [folder.path]);
  assert.equal(state.expandedPaths.value.size, 0);
  state.closePreview();
  await state.travel(-1);
  assert.equal(state.currentFilePath.value, file.path);
  assert.deepEqual(activePaths(), [folder.path]);
  state.selectWorkspaceTreeNode(file);
  assert.deepEqual(activePaths(), [file.path]);
});

test("back restores search, selection, scroll and expansion; a new navigation discards forward history", async (t) => {
  const { state } = await workspace(t);
  const viewport = { scrollTop: 300 };
  state.browserContent.value = { closest: () => viewport, querySelector: () => null };
  await state.toggleDirectory(entry(runtimePath("docs"), "directory"));
  state.fileSearch.value = "read";
  await new Promise((resolve) => setTimeout(resolve, 210));
  state.selectWorkspaceTreeNode(state.workspaceTreeNodes.value[0]);
  await tick();
  viewport.scrollTop = 0;
  await state.travel(-1);
  await tick();
  assert.equal(state.currentFilePath.value, "");
  assert.equal(state.fileSearch.value, "read");
  assert.equal(viewport.scrollTop, 300);
  assert.equal(state.workspaceTreeNodes.value[0].active, true);
  assert.equal(state.expandedPaths.value.has(runtimePath("docs")), true);
  await state.travel(1);
  assert.equal(state.currentFilePath.value, runtimePath("read.md"));
  await state.travel(-1);
  await state.revealDirectory(runtimePath("docs"), true);
  assert.equal(state.forwardStack.value.length, 0);
  assert.equal(state.currentDirectoryPath.value, runtimePath("docs"));
});

test("typed paths enter a directory or open a file without overwriting the browser root", async (t) => {
  const { state } = await workspace(t);
  state.pathText.value = "docs";
  await state.submitPath();
  assert.equal(state.currentDirectoryPath.value, runtimePath("docs"));
  state.pathText.value = runtimePath("README.md");
  await state.submitPath();
  assert.equal(state.currentFilePath.value, runtimePath("README.md"));
  await state.travel(-1);
  assert.equal(state.currentDirectoryPath.value, runtimePath("docs"));
});

test("row deletion reads a version, waits for confirmation and never opens a preview", async (t) => {
  const requests = [];
  const { state } = await workspace(t, { async deleteRuntimeFile(_target, input) { requests.push(input); return {}; } });
  await state.prepareMutation(state.workspaceTreeNodes.value[1], "delete");
  assert.equal(state.deleteDialogOpen.value, true);
  assert.equal(requests.length, 0);
  await state.deleteFile();
  assert.deepEqual(requests, [{ path: runtimePath("README.md"), expectedVersion: "version", expectedSnapshotId: `snapshot:${runtimeRoot}`, confirm: true }]);
  assert.equal(state.tabs.value.length, 0);
  assert.equal(state.currentDirectoryPath.value, runtimeRoot);
});

test("parallel directory loads retain siblings and collapse wins over a late expansion", async (t) => {
  const pending = new Map();
  const folders = ["src", "docs", "tests"].map((name) => entry(runtimePath(name), "directory"));
  const { state } = await workspace(t, {
    async getRuntimeFileDirectory(_target, path) {
      if (path === runtimeRoot) return { path, entries: folders };
      return new Promise((resolve) => pending.set(path, () => resolve({ path, entries: [] })));
    },
  });
  const first = state.toggleDirectory(folders[0]);
  const second = state.toggleDirectory(folders[1]);
  pending.get(folders[1].path)();
  pending.get(folders[0].path)();
  await Promise.all([first, second]);
  assert.equal(state.expandedPaths.value.size, 2);
  const last = state.toggleDirectory(folders[2]);
  state.collapseAll();
  pending.get(folders[2].path)();
  await last;
  assert.equal(state.expandedPaths.value.size, 0);
});

test("refresh replaces the current snapshot and invalidates its cached preview", async (t) => {
  let version = 1;
  const path = runtimePath("README.md");
  const { state } = await workspace(t, {
    async getRuntimeFileDirectory(_target, root) { return { path: root, entries: [{ ...entry(path), size: version }] }; },
    async getRuntimeFile() { return { path, content: String(version), version: String(version) }; },
  });
  await state.openFile({ path });
  await state.travel(-1);
  version++;
  await state.refreshBrowser();
  assert.equal(state.workspaceTreeNodes.value[0].size, 2);
  await state.travel(1);
  assert.equal(state.activeTab.value.content, "2");
});

test("a failed Git request cannot prevent directory browsing", async (t) => {
  const { state } = await workspace(t, {
    async getRepositoryChanges() { throw new Error("Git unavailable"); },
    async getRepositoryContext() { return context; },
  }, { context: { ...context, availability: "available" } });
  assert.equal(state.workspaceLoadError.value, undefined);
  assert.equal(state.workspaceTreeNodes.value.length, 2);
});

test("Git badges keep both scopes, mark rename ancestors, and propagate conflicts to the browser root", async (t) => {
  const gitContext = { ...context, availability: "available" };
  const entries = [
    { path: "session/subdir/README.md", status: "modified", scope: "unstaged" },
    { path: "session/subdir/README.md", status: "added", scope: "staged" },
    { path: "session/subdir/docs/new.md", oldPath: "old/old.md", status: "renamed", scope: "staged" },
    { path: "session/subdir/docs/conflict.md", status: "unmerged", scope: "conflict" },
  ];
  const { state } = await workspace(t, {
    async getRepositoryContext() { return gitContext; },
    async getRepositoryChanges() { return { entries }; },
  }, { context: gitContext });
  assert.deepEqual(state.workspaceTreeNodes.value[1].changes.map((change) => change.symbol), ["A", "M"]);
  assert.equal(state.workspaceTreeNodes.value[0].changes[0].scope, "conflict");
  assert.equal(state.changeIndex.value.get("/workspace/project/old")[0].symbol, "●");
  assert.equal(state.changeIndex.value.get(runtimeRoot)[0].scope, "conflict");
  state.view.value.showGit = false;
  assert.equal(state.workspaceTreeNodes.value[1].changes, undefined);
  state.view.value.showGit = true;
  assert.equal(state.workspaceTreeNodes.value[1].changes.length, 2);
});

test("leaving a Git worktree discards late status snapshots", async (t) => {
  const gitContext = { ...context, availability: "available" };
  let resolveChanges;
  const { state } = await workspace(t, {
    async getRepositoryContext() { return gitContext; },
    getRepositoryChanges() { return new Promise((resolve) => { resolveChanges = resolve; }); },
  }, { context: gitContext });
  await state.revealDirectory("/outside", true);
  await tick();
  resolveChanges({ entries: [{ path: "README.md", status: "modified", scope: "unstaged" }] });
  await tick();
  assert.equal(state.changes.value, undefined);
  assert.equal(state.changeIndex.value, undefined);
});

test("closing a pending preview preserves the browser and rejects the late file response", async (t) => {
  let finish;
  const { state } = await workspace(t, { getRuntimeFile: () => new Promise((resolve) => { finish = resolve; }) });
  const path = runtimePath("README.md");
  await state.toggleDirectory(entry(runtimePath("docs"), "directory"));
  const opening = state.openFile({ path });
  state.closePreview();
  finish({ path, content: "late" });
  await opening;
  assert.equal(state.currentFilePath.value, "");
  assert.equal(state.expandedPaths.value.has(runtimePath("docs")), true);
  assert.equal(state.workspaceTreeNodes.value.find((item) => item.path === path).active, true);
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

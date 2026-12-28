import assert from "node:assert/strict";
import fs from "node:fs/promises";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";
import { createRenderer, nextTick, ref } from "vue";
import { reorderSessionTabKeys } from "../src/apps/control-plane/instance-detail/sessionTabOrder.ts";

const source = async (path) => fs.readFile(new URL(`../src/${path}`, import.meta.url), "utf8");

test("instance session split assigns every session to exactly one pane and pins AI and Status left", async () => {
  const state = await source("apps/control-plane/instance-detail/useActiveInstanceSessions.ts");

  assert.match(state, /return session\.kind === "ai" \|\| session\.kind === "status"/);
  assert.match(state, /rightPaneSessionKeys\[instanceId\]\?\.\[session\.key\] \? "right" : "left"/);
  assert.match(state, /leftOrderedSessionTabs = computed\(\(\) => orderedSessionTabs\.value\.filter/);
  assert.match(state, /rightOrderedSessionTabs = computed\(\(\) => orderedSessionTabs\.value\.filter/);
  assert.match(state, /if \(!instanceId \|\| !session \|\| isPinnedLeft\(session\)\) return/);
  assert.match(state, /for \(const key of Object\.keys\(assignments\)\)[\s\S]*isPinnedLeft\(session\)\) delete assignments\[key\]/);
});

test("instance tabs append across resource kinds and resolve closes in displayed pane order", async (context) => {
  const server = await createServer({
    root: fileURLToPath(new URL("../", import.meta.url)), appType: "custom", logLevel: "silent",
    server: { middlewareMode: true, hmr: false, watch: null },
  });
  context.after(() => server.close());
  const { useActiveInstanceSessions } = await server.ssrLoadModule("/src/apps/control-plane/instance-detail/useActiveInstanceSessions.ts");
  const sessions = (...keys) => keys.map((id) => ({ id, appId: "terminal-tty" }));
  const activeInstance = ref({
    id: "instance", status: "running", connectionStatus: "online", access: { status: "reachable" },
    workspace: {}, apps: { sessions: sessions("first", "second") }, aiSessions: { sessions: [] },
  });
  const renderer = createRenderer({ createComment: () => ({}), insert() {}, remove() {}, parentNode: () => null, nextSibling: () => null });
  globalThis.window = new EventTarget();
  let tabs;
  const app = renderer.createApp({
    setup() {
      tabs = useActiveInstanceSessions({
        activeInstance, boardSessionKeys: {}, canInteractRemoteDesktop: ref(false), sessionMenuOpen: ref(false),
        appLaunchMenuOpen: ref(false), t: (key) => key,
      });
      return () => null;
    },
  });
  context.after(() => { app.unmount(); delete globalThis.window; });
  app.mount({});
  const order = () => tabs.orderedSessionTabs.value.map((tab) => tab.key);
  const close = (key) => tabs.stopSelectedAppSession(activeInstance.value, tabs.orderedSessionTabs.value.find((tab) => tab.key === key));
  tabs.selectSession("first");
  tabs.openThMiniAppsTab("instance");
  const catalog = tabs.activeSessionKey.value;
  activeInstance.value.apps.sessions = sessions("third", "second", "first");
  await nextTick();
  assert.deepEqual(order(), ["ai-sessions", "first", "second", catalog, "third"]);
  await close(catalog);
  assert.equal(tabs.activeSessionKey.value, "first");
  tabs.openThMiniAppsTab("instance");
  tabs.selectSession("first");
  tabs.selectSession("second");
  tabs.moveSessionTab(catalog, "third", "before");
  activeInstance.value.apps.sessions = sessions("first", "third");
  await nextTick();
  assert.equal(tabs.activeSessionKey.value, catalog);
  tabs.selectSession("first");
  await close(catalog);
  assert.equal(tabs.activeSessionKey.value, "first");
  tabs.moveSessionToPane("third", "right");
  tabs.openThMiniAppsTab("instance");
  tabs.openBrowserTab("instance");
  const browser = tabs.activeSessionKey.value;
  assert.deepEqual(tabs.rightOrderedSessionTabs.value.map((tab) => tab.key), ["third", catalog, browser]);
  tabs.selectSession("third");
  tabs.selectSession(catalog);
  await close(catalog);
  assert.equal(tabs.rightSessionKey.value, browser);
  assert.equal(tabs.leftSessionKey.value, "first");
  await close(browser);
  assert.equal(tabs.rightSessionKey.value, "third");
  tabs.closeSessionSplit();
  assert.equal(tabs.activeSessionKey.value, "third");
  assert.equal(tabs.focusedSessionPane.value, "left");
});

test("session preview splits the original tab row into pane-aligned tab groups", async () => {
  const [workbench, preview, pane, styles, terminalPreview, viewport] = await Promise.all([
    source("apps/control-plane/ControlPlaneWorkbench.vue"),
    source("apps/control-plane/instance-detail/SessionPreview.vue"),
    source("apps/control-plane/instance-detail/SessionPaneContent.vue"),
    source("apps/control-plane/instance-detail/SessionPreview.css"),
    source("apps/control-plane/useTerminalPreview.ts"),
    source("apps/control-plane/shared/ResourceTabViewport.vue"),
  ]);

  assert.match(workbench, /:session-toolbar-target="compactSessionToolbarTarget"/);
  assert.doesNotMatch(preview, /sessions\.tabs\.(?:split|closeSplit)/);
  assert.match(preview, /v-for="pane in visiblePanes"/);
  assert.match(preview, /v-for="tabGroup in visibleTabGroups"/);
  assert.match(preview, /props\.hasSessionSplit[\s\S]*id: "left"[\s\S]*props\.leftSessionTabs[\s\S]*id: "right"[\s\S]*props\.rightSessionTabs/);
  assert.doesNotMatch(preview, /v-if="!hasSessionSplit" class="session-preview-selector"/);
  assert.doesNotMatch(preview, /class="session-pane-tabs"/);
  assert.doesNotMatch(styles, /\.session-pane-tabs|\.session-pane-tab/);
  assert.doesNotMatch(preview, /sessions\.tabs\.(?:moveLeft|moveRight)/);
  assert.match(preview, /session\.key === props\.leftSessionKey \|\| session\.key === props\.rightSessionKey/);
  assert.match(preview, /:data-pane="hasSessionSplit \? sessionPaneId\(session\) : undefined"/);
  assert.match(preview, /<div v-if="compactSessionToolbar \|\| !tabGroup\.statusTab" class="app-launcher" :class="\{ open: appLaunchMenuOpen && appLaunchMenuPane === tabGroup\.id \}"/);
  assert.match(preview, /<DropdownMenuContent class="app-launch-menu" align="start" :side-offset="6">[\s\S]*?<ScrollArea type="auto" :horizontal="false" class="app-launch-menu-scroll">[\s\S]*?<AppLaunchMenuItems/);
  assert.match(preview, /class="session-tab-add-button"[\s\S]*<Plus :size="16"/);
  assert.doesNotMatch(preview, /\{\{ appLaunchButtonLabel \}\}/);
  assert.match(preview, /:open="sessionMenuOpen && sessionMenuPane === tabGroup\.id"/);
  assert.match(preview, /v-for="session in tabGroup\.tabs"/);
  assert.match(preview, /v-for="group in tabGroup\.groupedAppSessions"/);
  assert.match(preview, /function updateAppLaunchMenuOpen\(pane: SessionPaneId, open: boolean\)[\s\S]*emit\("focusSessionPane", pane\)/);
  assert.match(preview, /function updateSessionMenuOpen\(pane: SessionPaneId, open: boolean\)[\s\S]*emit\("focusSessionPane", pane\)/);
  assert.doesNotMatch(styles, /session-tab-item\.active\.focused/);
  assert.match(styles, /\.session-preview-primary-tools\.split \{[\s\S]*position:\s*relative;[\s\S]*grid-template-columns: minmax\(0, var\(--session-left-ratio\)\) minmax\(0, calc\(100% - var\(--session-left-ratio\)\)\)/);
  assert.match(styles, /\.session-preview-primary-tools\.split \.session-preview-selector\[data-pane="left"\]/);
  assert.match(styles, /\.session-preview-primary-tools\.split \.session-preview-selector\[data-pane="right"\]/);
  assert.match(styles, /\.session-preview-primary-tools\.split \.session-preview-selector \.app-launcher,[\s\S]*opacity:\s*0[\s\S]*pointer-events:\s*none/);
  assert.match(styles, /transition:\s*opacity 180ms ease-in-out/);
  assert.match(styles, /\.session-preview-primary-tools\.split \.session-preview-selector:hover \.app-launcher,[\s\S]*:focus-within \.session-tab-menu-trigger[\s\S]*opacity:\s*1[\s\S]*pointer-events:\s*auto/);
  assert.match(styles, /\.session-preview:has\(\.session-pane\[data-pane="left"\]:hover\) \.session-preview-selector\[data-pane="left"\] \.app-launcher/);
  assert.match(styles, /\.session-preview:has\(\.session-pane\[data-pane="right"\]:hover\) \.session-preview-selector\[data-pane="right"\] \.session-tab-menu-trigger/);
  assert.match(styles, /\.session-toolbar-split-divider::after\s*\{[\s\S]*width:\s*2px/);
  assert.match(styles, /\.session-toolbar-split-divider\s*\{[\s\S]*position:\s*absolute;[\s\S]*left:\s*var\(--session-left-ratio\);[\s\S]*width:\s*7px/);
  assert.match(preview, /<ResourceTabViewport[\s\S]*:active-key/);
  assert.match(viewport, /function scrollWithWheel\(event: WheelEvent\)[\s\S]*event\.preventDefault\(\)/);
  assert.match(viewport, /function revealActiveTab/);
  assert.match(viewport, /new ResizeObserver\(revealActiveTab\)/);
  assert.match(viewport, /data-overflow-start="true"\]\[data-overflow-end="false"[\s\S]*mask-image:\s*linear-gradient\(90deg,transparent,#000 28px\)/);
  assert.match(viewport, /data-overflow-start="false"\]\[data-overflow-end="true"[\s\S]*mask-image:\s*linear-gradient\(270deg,transparent,#000 28px\)/);
  assert.match(viewport, /data-overflow-start="true"\]\[data-overflow-end="true"[\s\S]*#000 calc\(100% - 28px\),transparent 100%/);
  assert.match(styles, /\.session-preview-toolbar \.app-launcher \.inline-flex:not\(\.session-tab-add-button\):hover/);
  assert.match(styles, /\.session-preview-toolbar \.app-launcher \.session-tab-add-button:hover\s*\{\s*background:\s*transparent;\s*color:\s*var\(--text-strong\);/);
  assert.match(styles, /\.app-launcher\.open \.session-tab-add-button\s*\{[\s\S]*background:\s*color-mix\(in srgb, var\(--surface-raised\) 92%, var\(--white\) 4%\)/);
  assert.match(preview, /role="separator"/);
  assert.match(preview, /Math\.round\(sessionSplitRatio \* 100\)/);
  assert.doesNotMatch(pane, /v-for="terminalSession in terminalSessions"/);
  assert.doesNotMatch(pane, /v-show=/);
  assert.match(pane, /v-if="!hasInstanceStatusPage\(instance\) && activeTerminalSocketUrl"/);
  assert.match(pane, /active[\s\S]*:cache-key="sessionKey"[\s\S]*:cache-scope="instance\.id"[\s\S]*:socket-url="activeTerminalSocketUrl"/);
  assert.match(pane, /\.session-terminal \{ position: relative;/);
  assert.match(terminalPreview, /message\.type === "snapshot"[\s\S]*terminal\.reset\(\)[\s\S]*terminal\.write\(message\.data\)/);
  assert.match(terminalPreview, /applyRemoteDimensions\(Number\(message\.cols\), Number\(message\.rows\)\)[\s\S]*terminal\.write\(`\$\{message\.data\}\$\{pendingEscape\}`/);
  assert.match(terminalPreview, /applyingRemoteResize = true[\s\S]*terminal\.resize\(cols, rows\)[\s\S]*applyingRemoteResize = false/);
  assert.match(styles, /\.session-pane-layout\.split\s*\{[\s\S]*grid-template-columns: minmax\(0, var\(--session-left-ratio\)\) minmax\(0, calc\(100% - var\(--session-left-ratio\)\)\)/);
  assert.match(styles, /\.session-pane-layout\.split \.session-pane\s*\{[\s\S]*grid-row:\s*1/);
  assert.match(styles, /\.session-pane-layout\.split \.session-pane\[data-pane="right"\]\s*\{[\s\S]*border-left:\s*2px solid var\(--line\)/);
  assert.match(styles, /\.session-pane-layout\.split \.session-pane-resize-handle::after\s*\{[\s\S]*display:\s*none/);
  assert.match(styles, /body\.session-pane-resizing iframe/);
});

test("session split controls stay hidden in main, standalone, and compact windows", async () => {
  const [workbench, detail, preview] = await Promise.all([
    source("apps/control-plane/ControlPlaneWorkbench.vue"),
    source("apps/control-plane/instance-detail/InstanceDetail.vue"),
    source("apps/control-plane/instance-detail/SessionPreview.vue"),
  ]);
  const instanceDetailTag = workbench.match(/<InstanceDetail[\s\S]*?\/>/)?.[0] || "";
  const sessionPreviewTag = detail.match(/<SessionPreview[\s\S]*?\/>/)?.[0] || "";

  assert.match(instanceDetailTag, /:compact-shell="compactShellMode"/);
  assert.match(instanceDetailTag, /:standalone="standaloneMode"/);
  assert.match(sessionPreviewTag, /:compact-shell="compactShell"/);
  assert.match(sessionPreviewTag, /:standalone="standalone"/);
  assert.doesNotMatch(preview, /sessions\.tabs\.(?:split|closeSplit|moveLeft|moveRight)/);
  assert.doesNotMatch(preview, /Columns2|PanelRightClose/);
});

test("session tab dragging follows the pointer, reorders live, and accepts pane whitespace", async () => {
  const [preview, state, styles, sharedItem, sharedViewport] = await Promise.all([
    source("apps/control-plane/instance-detail/SessionPreview.vue"),
    source("apps/control-plane/instance-detail/useActiveInstanceSessions.ts"),
    source("apps/control-plane/instance-detail/SessionPreview.css"),
    source("apps/control-plane/shared/ResourceTabItem.vue"),
    source("apps/control-plane/shared/ResourceTabViewport.vue"),
  ]);

  assert.match(preview, /@pointerdown="startSessionTabPointer\(\$event, session, tabGroup\.id\)"/);
  assert.match(preview, /window\.addEventListener\("pointermove", moveSessionTabPointer, true\)/);
  assert.match(preview, /const distance = Math\.hypot\(event\.clientX - pending\.startX, event\.clientY - pending\.startY\);/);
  assert.match(preview, /if \(!sessionTabPointerDrag\.value && distance < 5\) return;/);
  assert.match(preview, /<Teleport to="body">[\s\S]*class="session-tab-pointer-overlay"/);
  assert.match(preview, /<TransitionGroup name="session-tab-reorder"[\s\S]*previewSessionTabs\(tabGroup\.id, tabGroup\.appTabs\)/);
  assert.match(preview, /function previewSessionTabs\([\s\S]*nextTabs\.splice\(target\.placement === "after" \? targetIndex \+ 1 : targetIndex, 0, drag\.session\)/);
  assert.match(preview, /document\.elementFromPoint\(clientX, clientY\)/);
  assert.match(preview, /:ref="\(element\) => setSessionTabSelector\(tabGroup\.id, element\)"/);
  assert.match(preview, /sessionTabSelectors\.get\(pane\) !== selector/);
  assert.doesNotMatch(preview, /root\.contains\(selector\)/);
  assert.match(preview, /querySelectorAll<HTMLElement>\("\[data-session-tab-key\]"\)/);
  assert.match(preview, /targetKey: "", placement: "after"/);
  assert.doesNotMatch(preview, /draggable="true"|setDragImage|@dragstart/);
  assert.match(state, /isPinnedLeft\(sourceSession\)/);
  assert.match(state, /if \(!targetKey\)[\s\S]*targetPaneKeys[\s\S]*reorderSessionTabKeys\(currentOrder, sourceKey, "", placement, targetPaneKeys\)/);
  assert.match(sharedItem, /\.session-tab-item\.drag-placeholder \{[\s\S]*?border: 0;/);
  assert.match(sharedItem, /\.session-tab-item\.drag-placeholder::after \{[\s\S]*?position: absolute;[\s\S]*?inset: 0;[\s\S]*?border: 1px dashed/);
  assert.match(sharedViewport, /\.session-tab-reorder-move[\s\S]*transition:transform 160ms/);
  assert.match(sharedItem, /\.session-tab-pointer-overlay[\s\S]*will-change: transform/);
  assert.match(sharedItem, /body\.session-tab-pointer-dragging iframe[\s\S]*pointer-events: none/);
});

test("session tab ordering uses the same insertion invariant for tabs and pane whitespace", () => {
  const order = ["ai", "left-a", "right-a", "left-b", "right-b"];

  assert.deepEqual(reorderSessionTabKeys(order, "left-b", "left-a", "before"), ["ai", "left-b", "left-a", "right-a", "right-b"]);
  assert.deepEqual(reorderSessionTabKeys(order, "left-a", "left-b", "after"), ["ai", "right-a", "left-b", "left-a", "right-b"]);
  assert.deepEqual(reorderSessionTabKeys(order, "right-a", "", "after", ["left-a", "left-b"]), ["ai", "left-a", "left-b", "right-a", "right-b"]);
  assert.deepEqual(reorderSessionTabKeys(order, "left-a", "", "after", []), ["ai", "right-a", "left-b", "right-b", "left-a"]);
  assert.equal(reorderSessionTabKeys(order, "missing", "left-a", "before"), order);
});

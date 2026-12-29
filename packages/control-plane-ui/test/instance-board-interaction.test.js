import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { sessionFrameUrl } from "../src/apps/control-plane/useInstanceSessions.ts";

const read = (path) => fs.readFileSync(new URL(`../src/apps/control-plane/${path}`, import.meta.url), "utf8");

const workbench = read("ControlPlaneWorkbench.vue");
const board = read("board/InstanceBoardView.vue");
const appStyles = fs.readFileSync(new URL("../src/styles/app.css", import.meta.url), "utf8");
const boardSessions = read("board/useInstanceBoardSessions.ts");
const detailSelection = read("instance-detail/instanceDetailSelection.ts");
const sessionPreview = read("instance-detail/SessionPreview.vue");
const sessionPreviewStyles = read("instance-detail/SessionPreview.css");
const appLaunchItems = read("shared/AppLaunchMenuItems.vue");
const appLaunchIcon = read("shared/AppLaunchIcon.vue");
const options = read("shared/InstanceViewOptionsMenu.vue");
const instanceList = read("instance-list/InstanceList.vue");
const terminal = read("board/useBoardTerminalPreviews.ts");

const vncInstance = { id: "instance/vnc" };
const vncSession = {
  key: "gui-session",
  kind: "browser",
  label: "GUI",
  status: "running",
  source: { id: "gui/session", kind: "gui" },
};

test("board preview interaction defaults to read-only and persists the explicit preference", () => {
  assert.match(workbench, /const BOARD_INTERACTIVE_STORAGE_KEY = "task-handoff\.control-plane\.board-interactive"/);
  assert.match(workbench, /getItem\(BOARD_INTERACTIVE_STORAGE_KEY\) === "true"/);
  assert.match(workbench, /const boardInteractive = ref\(storedBoardInteractive\(\)\)/);
  assert.match(workbench, /watch\(boardInteractive,[\s\S]*setItem\(BOARD_INTERACTIVE_STORAGE_KEY, String\(interactive\)\)/);
});

test("board options expose one interaction switch and apply it to every live preview", () => {
  assert.match(board, /:preview-interactive="interactive"/);
  assert.match(board, /@update:preview-interactive="\$emit\('update:interactive', \$event\)"/);
  assert.match(options, /t\("instances\.viewOptions\.interactWithPreviews"\)/);
  assert.match(board, /class="board-card-preview" :data-interactive="interactive"/);
  assert.match(board, /data-interactive="false"\][\s\S]*\.board-card-frame,[\s\S]*data-interactive="false"\][\s\S]*\.board-terminal-preview[\s\S]*pointer-events: none/);
});

test("interactive board terminals use the existing terminal input protocol", () => {
  assert.match(terminal, /disableStdin: !terminalInteractive/);
  assert.match(terminal, /if \(terminalInteractive\) \{[\s\S]*terminal\.onData\(\(data\) => \{[\s\S]*stream\.send\(\{ type: "input", data \}\)/);
  assert.match(terminal, /existing\?\.url === target\.url && existing\.interactive === interactive\.value/);
  assert.match(terminal, /generation !== boardTerminalGenerations\.get\(instanceId\)[\s\S]*interactive\.value !== terminalInteractive/);
  assert.match(workbench, /useBoardTerminalPreviews\(boardMode, boardInteractive\)/);
});

test("board VNC URLs follow the same authoritative interaction state", () => {
  const readOnlyUrl = new URL(sessionFrameUrl(vncInstance, vncSession, { compact: true }), "http://control-plane.test");
  const interactiveUrl = new URL(sessionFrameUrl(vncInstance, vncSession, { compact: true, interactive: true }), "http://control-plane.test");

  assert.equal(readOnlyUrl.searchParams.get("view_only"), "1");
  assert.equal(interactiveUrl.searchParams.has("view_only"), false);
  assert.equal(interactiveUrl.searchParams.get("path"), "instances/instance%2Fvnc/api/apps/sessions/gui/session/web/websockify");
  assert.match(workbench, /useInstanceBoardSessions\(\{ boardInteractive, boardSessionKeys, boardVisibleInstances, locale, t \}\)/);
});

test("instance board cards keep App and AI in the session menu and slide individual AI sessions", () => {
  assert.match(boardSessions, /key: "ai-sessions"/);
  assert.match(boardSessions, /return aiSessionTab \? \[\.\.\.appSessions, aiSessionTab\] : appSessions/);
  assert.match(boardSessions, /function selectBoardSession[\s\S]*boardSessionKeys\[instanceId\] = sessionKey/);
  assert.match(boardSessions, /function stepBoardAiSession[\s\S]*boardAiSessionKeys\[instance\.id\] = next\.id/);
  assert.match(board, /<DropdownMenu>[\s\S]*v-for="session in boardSessions\(instance\)"[\s\S]*selectBoardSession/);
  assert.match(board, /instances\.board\.previousAiSession/);
  assert.match(board, /instances\.board\.nextAiSession/);
  assert.match(board, /boardPrimaryAiSession\(instance\)/);
  assert.match(board, /class="board-ai-slide board-ai-slide-previous"/);
  assert.match(board, /class="board-ai-slide board-ai-slide-next"/);
  assert.match(board, /:data-ai-preview="boardPrimarySession\(instance\)\?\.kind === 'ai' \? 'true' : undefined"/);
  assert.match(board, /\.board-session-switcher\[data-ai-preview="true"\] \{[\s\S]*right: 8px;[\s\S]*left: auto;/);
  assert.doesNotMatch(board, /\.board-ai-preview \{[\s\S]*?padding: 40px 0 0;/);
  assert.match(board, /\.board-ai-slide \{[\s\S]*width: 32px;[\s\S]*height: 48px;[\s\S]*border: 1px solid var\(--line-strong\);[\s\S]*opacity: 0;[\s\S]*backdrop-filter: blur\(8px\);[\s\S]*box-shadow: var\(--shadow-popover\)/);
  assert.match(board, /\.board-ai-preview:hover \.board-ai-slide,[\s\S]*opacity: 0\.96/);
  assert.match(board, /\.board-ai-slide:disabled \{[\s\S]*color: var\(--text-subtle\);[\s\S]*opacity: 0/);
  assert.match(board, /\.board-ai-preview:hover \.board-ai-slide:disabled,[\s\S]*opacity: 0\.42/);
  assert.match(board, /<MarkdownContent class="board-ai-title" :content="displayAiSessionTitle\(boardPrimaryAiSession\(instance\), undefined, t\)"/);
  assert.doesNotMatch(board, /class="board-ai-question"/);
  assert.match(board, /\.board-ai-preview \{[\s\S]*grid-template-rows: max-content minmax\(0, 1fr\);/);
  assert.match(board, /\.board-ai-card-head \{[\s\S]*padding: 12px 14px;/);
  assert.match(board, /\.board-ai-title \{[\s\S]*color: var\(--ai-board-title\);[\s\S]*font-size: 14px;[\s\S]*font-weight: 400/);
  assert.match(board, /<AiSessionToolActivity[\s\S]*class="board-instance-ai-activity"[\s\S]*:current-tool="boardPrimaryAiSession\(instance\)\?\.currentTool"[\s\S]*tone="board"/);
  assert.match(board, /\.board-instance-ai-activity \{[\s\S]*right: 82px;[\s\S]*bottom: 10px;[\s\S]*left: 14px;/);
  assert.match(board, /\.board-ai-answer \{[\s\S]*background: var\(--ai-session-card-content-bg\);[\s\S]*color: var\(--markdown-text-color, var\(--text\)\);[\s\S]*font-size: 14px;[\s\S]*font-weight: 400;[\s\S]*line-height: 1\.35/);
  assert.doesNotMatch(board, /\.board-ai-answer \{[\s\S]*?margin-top:/);
});

test("each instance board card opens its current session in the instance detail window", () => {
  assert.match(board, /<Button variant="outline" size="sm" @click="\$emit\('openWindow', instance, boardPrimarySession\(instance\), boardPrimaryAiSession\(instance\)\)">[\s\S]*?instances\.actions\.open/);
  assert.match(board, /openWindow: \[instance: InstanceWithAiSessions, session\?: BoardSessionTab, aiSession\?: AiSessionSummary\]/);
  assert.doesNotMatch(board, /boardOpenUrl|\$emit\('openUrl'/);
  assert.match(workbench, /<InstanceBoardView[\s\S]*?@open-window="openInstanceWindow"/);
  assert.match(workbench, /session\?\.kind === "ai" && aiSession[\s\S]*persistInstanceDetailSelection\(instance\.id, \{ kind: "ai", aiSessionId: aiSession\.id \}\)/);
  assert.match(workbench, /persistInstanceDetailSelection\(instance\.id, \{ kind: "app", sessionKey: session\.key \}\)/);
  assert.match(workbench, /selectAiSession\(instanceId, selection\.aiSessionId\);\s*selectSession\("ai-sessions"\)/);
  assert.match(workbench, /selectSession\(selection\.sessionKey\)/);
  assert.match(detailSelection, /localStorage\?\.removeItem\(key\)/);
  assert.doesNotMatch(workbench, /:board-open-url=/);
});

test("board empty states use the themed inset surface", () => {
  assert.match(board, /\.board-empty \{[\s\S]*?background: var\(--surface-inset\);/);
  assert.doesNotMatch(board, /\.board-empty \{[\s\S]*?background: var\(--white\);/);
});

test("instance board cards omit elevation in the light theme", () => {
  assert.match(appStyles, /:root:not\(\.dark\):not\(\[data-theme="dark"\]\),[\s\S]*?--instance-board-card-shadow: 0 0 0 transparent;/);
  assert.match(board, /\.instance-board-card \{[\s\S]*?box-shadow: var\(--instance-board-card-shadow, var\(--shadow-popover\)\);/);
  assert.match(board, /\.instance-board-card\.active \{[\s\S]*?0 0 0 1px var\(--focus-ring\),[\s\S]*?var\(--instance-board-card-shadow, var\(--shadow-popover\)\);/);
});

test("light-theme board accents use the readable primary tone", () => {
  assert.match(appStyles, /--instance-board-accent-text: hsl\(var\(--primary\)\);/);
  assert.match(board, /\.board-group-label \{[\s\S]*?color: var\(--instance-board-accent-text, var\(--brand-accent-muted\)\);/);
  assert.match(board, /\.board-launch-button \{[\s\S]*?color: var\(--instance-board-accent-text, var\(--brand-accent-muted\)\);/);
  assert.match(board, /\.board-launch-button:hover,[\s\S]*?color: var\(--instance-board-accent-text, var\(--brand-accent-muted\)\);/);
});

test("instance directory renders independent node loading states", () => {
  assert.match(workbench, /:node-states="board\.nodeStates\.value"/);
  assert.match(workbench, /:loading="nodes\.isLoading\.value"/);
  assert.match(instanceList, /resourceState\?\.phase === "uninitialized" \|\| resourceState\?\.phase === "loading"/);
  assert.match(instanceList, /groups\.set\(node\.id/);
});

test("connecting instances recover only their target board rows", () => {
  assert.match(workbench, /connectingRefreshTimer = setInterval\(\(\) => \{[\s\S]*?fetchInstanceBoardPayload\(undefined, instanceId\)[\s\S]*?applyInstanceBoardTargetSnapshot\([\s\S]*?instanceId,[\s\S]*?\}, 2000\);/);
  const connectingRefresh = workbench.match(/connectingRefreshTimer = setInterval\([\s\S]*?\}, 2000\);/)?.[0] || "";
  assert.doesNotMatch(connectingRefresh, /void refresh\(\)/);
  assert.doesNotMatch(connectingRefresh, /refetchQueries/);
  assert.doesNotMatch(connectingRefresh, /control-plane-models|nodeLocalFolders|control-plane-triggers/);
});

test("board app launch menus keep parent and project flyout layouts consistent", () => {
  assert.match(board, /<AppLaunchMenuItems[\s\S]*?submenu-class="board-launch-menu"/);
  assert.match(board, /<DropdownMenuContent class="board-launch-menu"[\s\S]*?<ScrollArea type="auto" :horizontal="false" class="app-launch-menu-scroll">[\s\S]*?<AppLaunchMenuItems/);
  assert.match(appLaunchItems, /<DropdownMenuSubContent :class="submenuClass \|\| 'app-launch-menu'">/);
  assert.match(appLaunchItems, /selectableInstanceCwdFolders\(props\.instance, props\.folders \|\| \[\]\)/);
  assert.match(board, /:global\(\.board-launch-menu \.app-launch-menu-item\) \{[^}]*grid-template-columns: var\(--control-plane-menu-icon-size\) minmax\(0, 1fr\) var\(--control-plane-menu-icon-size\);/);
  assert.match(board, /:global\(\.board-launch-menu \.app-launch-menu-item span\) \{[\s\S]*?display: grid;[\s\S]*?gap: 2px;/);
  assert.doesNotMatch(board, /board-launch-menu-item/);
});

test("app launch menus scroll overflowing content inside the shared menu surface", () => {
  assert.match(appLaunchItems, /<ScrollArea type="auto" :horizontal="false" class="app-launch-menu-scroll"[^>]*>/);
  assert.match(appLaunchItems, /:global\(\.app-launch-menu-scroll\) \{[\s\S]*?min-height: 0;[\s\S]*?max-height: calc\(var\(--reka-dropdown-menu-content-available-height\) - var\(--app-launch-menu-chrome, 12px\)\);/);
  assert.match(appLaunchItems, /:global\(\.app-launch-menu-scroll > \[data-task-handoff-scroll-viewport\]\) \{[\s\S]*?display: grid;[\s\S]*?gap: 2px;[\s\S]*?height: auto;[\s\S]*?max-height: inherit;/);
  assert.match(appLaunchItems, /:global\(\.app-launch-project-search\) \{[\s\S]*?margin-bottom: 2px;[\s\S]*?padding: 0 8px 4px;/);
});

test("app launch menu names and paths use the shared menu typography", () => {
  assert.match(appLaunchItems, /\.app-launch-menu \.app-launch-menu-item strong[\s\S]*?font-weight: 500;/);
  assert.match(appLaunchItems, /\.app-launch-menu \.app-launch-menu-item small[\s\S]*?font-weight: 400;/);
  assert.match(appLaunchItems, /\.board-launch-menu \.app-launch-menu-item strong[\s\S]*?font-weight: 500;/);
  assert.match(appLaunchItems, /\.board-launch-menu \.app-launch-menu-item small[\s\S]*?font-weight: 400;/);
  assert.doesNotMatch(sessionPreviewStyles, /\.app-launch-menu strong\)[^{]*\{[^}]*font-weight:/s);
  assert.doesNotMatch(sessionPreviewStyles, /\.app-launch-menu small\)[^{]*\{[^}]*font-weight:/s);
});

test("app launch menus use product and terminal icons instead of a generic launch glyph", () => {
  assert.match(appLaunchItems, /<AppLaunchIcon :app="app" \/>/);
  assert.match(appLaunchIcon, /appLaunchIconKind\(props\.app\)/);
  assert.match(appLaunchIcon, /<AiAgentIcon v-if="agent"/);
  assert.match(appLaunchIcon, /<SquareTerminal v-else-if="iconKind === 'terminal'"/);
  assert.match(appLaunchIcon, /<Globe2 v-else-if="iconKind === 'browser' \|\| iconKind === 'web'"/);
  assert.match(appLaunchIcon, /<Monitor v-else-if="iconKind === 'desktop'"/);
  assert.match(appLaunchIcon, /<Play v-else/);
});

test("app launch menus can render native apps as compact single-line rows", () => {
  assert.match(appLaunchItems, /class="app-launch-menu-item app-launch-menu-app-item"[\s\S]*?v-if="!singleLineApps"/);
  assert.match(appLaunchItems, /<slot name="app-actions" \/>[\s\S]*?<template v-if="thMiniApps && miniAppsAvailable">[\s\S]*?<DropdownMenuSeparator v-if="apps.length \|\| hasAppActions" \/>/);
  assert.match(appLaunchItems, /:global\(\.app-launch-menu-app-item--single-line\) \{\s*min-height: 32px;/);
  assert.match(sessionPreview, /<AppLaunchMenuItems[\s\S]*?single-line-apps/);
});

test("mobile board groups flow directly into a single card column", () => {
  assert.match(board, /@media \(max-width: 780px\) \{[\s\S]*?\.instance-board-grid \{\s*grid-template-columns: minmax\(0, 1fr\);/);
  assert.doesNotMatch(board, /@media \(max-width: 780px\) \{[\s\S]*?grid-auto-rows:/);
});

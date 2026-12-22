import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { groupAiSessionEntriesByPath } from "../src/apps/control-plane/instance-detail/aiSessionPathGrouping.ts";

const panel = fs.readFileSync(new URL("../src/apps/control-plane/instance-detail/AiSessionPanel.vue", import.meta.url), "utf8");
const sessionPaneContent = fs.readFileSync(new URL("../src/apps/control-plane/instance-detail/SessionPaneContent.vue", import.meta.url), "utf8");
const sessionPreview = fs.readFileSync(new URL("../src/apps/control-plane/instance-detail/SessionPreview.vue", import.meta.url), "utf8");
const activeSessions = fs.readFileSync(new URL("../src/apps/control-plane/instance-detail/useActiveInstanceSessions.ts", import.meta.url), "utf8");
const styles = fs.readFileSync(new URL("../src/apps/control-plane/instance-detail/AiSessionPanel.css", import.meta.url), "utf8");
const boardCard = fs.readFileSync(new URL("../src/apps/control-plane/ai-board/AiSessionCard.vue", import.meta.url), "utf8");
const contextMenu = fs.readFileSync(new URL("../src/components/ai-session/AiSessionCardContextMenu.vue", import.meta.url), "utf8");
const pathContextMenu = fs.readFileSync(new URL("../src/components/ai-session/AiSessionPathContextMenu.vue", import.meta.url), "utf8");
const originMark = fs.readFileSync(new URL("../src/components/ai-session/AiSessionOriginMark.vue", import.meta.url), "utf8");
const cardMarks = fs.readFileSync(new URL("../src/components/ai-session/AiSessionCardMarks.vue", import.meta.url), "utf8");
const statusIndicator = fs.readFileSync(new URL("../src/components/ai-session/AiSessionStatusIndicator.vue", import.meta.url), "utf8");
const theme = fs.readFileSync(new URL("../../web-theme/theme.css", import.meta.url), "utf8");
const contextSubMenu = fs.readFileSync(new URL("../src/components/ui/context-menu/ContextMenuSubContent.vue", import.meta.url), "utf8");
const dropdownSubMenu = fs.readFileSync(new URL("../src/components/ui/dropdown-menu/DropdownMenuSubContent.vue", import.meta.url), "utf8");
const scrollArea = fs.readFileSync(new URL("../src/components/ui/scroll-area/ScrollArea.vue", import.meta.url), "utf8");

test("compact detail prompt keeps 8px before its divider", () => {
  assert.match(styles, /\.session-ai-detail-block \{[\s\S]*padding-bottom: 8px;/);
});

test("project rows show folder paths", () => {
  assert.match(panel, /class="session-ai-project-item session-ai-project-folder-item"[\s\S]*class="session-ai-project-folder-copy"[\s\S]*<strong>\{\{ nodeLocalFolderDisplayName\(folder, locale\) \}\}<\/strong>[\s\S]*<small>\{\{ folder\.path \}\}<\/small>/);
  assert.match(styles, /\.session-ai-project-folder-item\)[^{]*\{[^}]*min-height: 44px;/s);
  assert.match(styles, /\.session-ai-project-item\)[^{]*\{[^}]*font-weight: 500 !important;/s);
  assert.match(styles, /\.session-ai-project-folder-copy > strong\) \{ font-weight: 500; \}/);
  assert.match(styles, /\.session-ai-project-folder-copy > small\)[^{]*\{[^}]*color: var\(--text-muted\);[^}]*font-size: 12px;[^}]*font-weight: 400;/s);
});

test("new-session context selectors own bounded horizontal overflow", () => {
  assert.ok(panel.includes("v-horizontal-overflow"));
  assert.ok(panel.includes('class="session-ai-new-pills"'));
  assert.ok(panel.includes('@scroll="updateHorizontalOverflowFromEvent"'));
  assert.ok(panel.includes('@wheel="scrollHorizontalOverflow"'));
  assert.ok(styles.includes(".session-ai-new-pills::-webkit-scrollbar"));
  assert.ok(styles.includes('data-overflow-start="false"][data-overflow-end="true"'));
  assert.match(styles, /\.session-ai-new-pills \{[^}]*width: 100%;[^}]*min-width: 0;[^}]*max-width: 100%;[^}]*overflow-x: auto;[^}]*scrollbar-width: none;[^}]*contain: inline-size;/s);
  assert.match(styles, /\.session-ai-project-pill,\s*\.session-ai-app-pill \{[^}]*flex: 0 0 auto;/s);
});

test("new-session app management guidance reaches the instance settings dialog", () => {
  assert.match(panel, /emit\('openSettings', instance\.id, 'apps'\)/);
  assert.match(sessionPaneContent, /@open-settings="\(instanceId, section\) => \$emit\('openSettings', instanceId, section\)"/);
  assert.match(sessionPreview, /@open-settings="\(instanceId, section\) => \$emit\('openSettings', instanceId, section\)"/);
});

test("AI session card and detail menus open Terminal at the authoritative session cwd", () => {
  assert.match(panel, /<AiSessionCardContextMenu[\s\S]*:can-open-terminal="Boolean\(terminalLaunchAppId\)"[\s\S]*@open-terminal="openSessionTerminal\(session\)"/);
  assert.match(panel, /<DropdownMenuItem[\s\S]*v-if="terminalLaunchAppId"[\s\S]*@select="openSessionTerminal\(selectedSession\)"[\s\S]*sessions\.actions\.openTerminal/);
  assert.match(panel, /function openSessionTerminal\(session: AiSessionSummary\) \{[\s\S]*emit\("launchApp", props\.instance, appId, undefined, \{ cwd: session\.cwd \}\);/);
  assert.match(contextMenu, /\.ai-session-context-menu \.ai-session-context-menu-item\) \{[^}]*font-size: 13px;/);
  assert.match(contextMenu, /\.ai-session-context-trigger-item strong\) \{[\s\S]*font-size: 13px;/);
  assert.match(styles, /\.session-ai-detail-actions-menu \.session-ai-detail-actions-menu-item\) \{[^}]*font-size: 13px;/);
});

test("session detail metadata keeps the same stacked layout in the tooltip and menu", () => {
  assert.match(styles, /:global\(\.session-ai-detail-info-menu\) \{[^}]*width: auto;[^}]*max-width: min\(520px/s);
  assert.match(styles, /:global\(\.session-ai-detail-info-menu dl\) \{[^}]*gap: 10px;/s);
  assert.match(styles, /:global\(\.session-ai-detail-info-menu dl > div\) \{[^}]*gap: 3px;[^}]*min-width: 0;/s);
  assert.doesNotMatch(styles, /:global\(\.session-ai-detail-info-menu dl > div\) \{[^}]*grid-template-columns/s);
  assert.match(styles, /:global\(\.session-ai-detail-info-menu dd\) \{[^}]*font-size: 12px;[^}]*line-height: 1\.35;/s);
});

test("AI session detail and card context menus use shared icon sizing", () => {
  const detailMenu = panel.match(/<DropdownMenuContent class="session-ai-detail-actions-menu"[\s\S]*?<\/DropdownMenuContent>/)?.[0] || "";
  for (const icon of ["ExternalLink", "SquareTerminal", "Pencil", "Mail", "Split", "Square"]) {
    assert.ok(detailMenu.includes(`<${icon} />`));
    assert.ok(contextMenu.includes(`<${icon} />`));
  }
  assert.match(contextMenu, /<Copy \/>/);
  assert.doesNotMatch(contextMenu, /\.ai-session-context-menu-item > svg/);
  assert.doesNotMatch(styles, /\.session-ai-detail-actions-menu-item > svg/);
});

test("AI session path groups share node-backed rename and desktop-local folder actions", () => {
  assert.match(panel, /<AiSessionPathContextMenu[\s\S]*:can-copy="group\.kind === 'path'"[\s\S]*:can-open="group\.kind === 'path' && canOpenPathGroupFolder"[\s\S]*:can-open-builtin="canOpenPathGroupInFileManager\(group\)"[\s\S]*:can-rename="canRenamePathGroup\(group\)"[\s\S]*@copy="copyPathGroupPath\(group\)"[\s\S]*@open="openPathGroupFolder\(group\)"[\s\S]*@open-builtin="openPathGroupInFileManager\(group\)"/);
  assert.match(panel, /function registeredPathGroupFolder[\s\S]*group\.kind !== "path"[\s\S]*return undefined/);
  assert.match(panel, /function canRenamePathGroup[\s\S]*registeredPathGroupFolder\(group\)[\s\S]*nodeSupportsLocalFolderNameUpdate\(props\.instance\.node\)/);
  assert.match(panel, /updateNodeLocalFolder\(folder\.nodeId, folder\.id, \{ name \}\)/);
  assert.match(panel, /desktopRuntimePathAccess\(props\.instance\) === "desktop-local" && canOpenDesktopLocalPath\(\)/);
  assert.match(panel, /openDesktopLocalPath\(group\.path\)/);
  assert.match(panel, /function pathGroupSession[\s\S]*group\.kind !== "path"[\s\S]*"sessions" in group \? group\.sessions\[0\]\?\.session : group\.items\[0\]\?\.item/);
  assert.match(panel, /function canOpenPathGroupInFileManager[\s\S]*return Boolean\(group\.path && pathGroupSession\(group\)\)/);
  assert.match(panel, /function openPathGroupInFileManager[\s\S]*const session = pathGroupSession\(group\);[\s\S]*openMarkdownFile\(session, group\.path\)/);
  assert.match(panel, /function copyPathGroupPath[\s\S]*copyRuntimePathToClipboard\(group\.path\)/);
  assert.match(panel, /function copyRuntimePathToClipboard\(path: string\)[\s\S]*navigator\.clipboard\.writeText\(path\)[\s\S]*sessions\.actions\.copied/);
  assert.match(pathContextMenu, /ContextMenu v-if="canCopy \|\| canOpen \|\| canOpenBuiltin \|\| canRename"/);
  assert.match(pathContextMenu, /ContextMenuItem v-if="canOpen" class="ai-session-path-group-menu-item"[\s\S]*sessions\.markdown\.openDesktopFile/);
  assert.match(pathContextMenu, /ContextMenuItem v-if="canOpenBuiltin" class="ai-session-path-group-menu-item"[\s\S]*sessions\.markdown\.openFile/);
  assert.match(pathContextMenu, /ContextMenuItem v-if="canCopy" class="ai-session-path-group-menu-item"[\s\S]*sessions\.markdown\.copyPath/);
  assert.match(pathContextMenu, /ContextMenuItem v-if="canRename" class="ai-session-path-group-menu-item"[\s\S]*sessions\.panel\.renameProject/);
  assert.match(pathContextMenu, /\.ai-session-context-menu \.ai-session-path-group-menu-item\) \{\s*font-size: 13px;/);
});

test("instance AI session cards always show the latest turn independently of detail navigation", () => {
  assert.doesNotMatch(panel, /<small>\{\{ aiSessionStatusLabel\(session\) \}\}<\/small>/);
  assert.match(panel, /function latestPromptIndex\(session: AiSessionSummary\) \{\s*return Math\.max\(0, promptCount\(session\) - 1\);\s*\}/);
  assert.match(panel, /displayAiSessionTitle\(session, latestPromptIndex\(session\), t\)/);
  assert.match(panel, /displayAiSessionMessage\(session, latestPromptIndex\(session\), t\)/);
  assert.doesNotMatch(panel, /class="session-ai-turn-nav"/);
  assert.match(panel, /const targetIndex = Math\.min\(Math\.max\(index, 0\), count - 1\)/);
  assert.match(panel, /\[session\.id\]: \{ index: targetIndex, count \}/);
  assert.doesNotMatch(panel, /\(index \+ count\) % count/);
});

test("AI session list supports persistent card and compact-list layouts", () => {
  assert.match(panel, /type AiSessionListLayout = "cards" \| "list";/);
  assert.match(panel, /SESSION_LIST_LAYOUT_STORAGE_KEY = "task-handoff\.control-plane\.ai-sessions-list-layout"/);
  assert.match(panel, /return window\.localStorage\?\.getItem\(SESSION_LIST_LAYOUT_STORAGE_KEY\) === "cards" \? "cards" : "list";/);
  assert.match(panel, /<DropdownMenuRadioGroup :model-value="sessionListLayout"/);
  assert.match(panel, /value="list">\{\{ t\("sessions\.panel\.listLayout"\) \}\}<\/DropdownMenuRadioItem>[\s\S]*value="cards">\{\{ t\("sessions\.panel\.cardLayout"\) \}\}<\/DropdownMenuRadioItem>/);
  assert.match(panel, /<DropdownMenuRadioItem[^>]*value="cards"/);
  assert.match(panel, /<DropdownMenuRadioItem[^>]*value="list"/);
  assert.match(panel, /v-if="sessionListLayout === 'list'"[\s\S]*class="session-ai-compact-row"/);
  assert.match(panel, /<AiSessionMarks[\s\S]{0,300}:unread="session\.unread"/);
  assert.match(panel, /:class="\{ 'is-compact-list': sessionListLayout === 'list' \}"/);
  assert.match(panel, /:data-collapsed="groupSessionsByPath && collapsedPathGroups\[group\.key\] \? 'true' : undefined"/);
  assert.match(panel, /v-if="groupSessionsByPath"[^>]*:model-value="showEmptyPathGroups"/);
  assert.match(panel, /const root = currentRootSession\(entry\.session\.id\) \|\| entry\.session;/);
  assert.match(panel, /normalizeAiSessionGroupPath\(root\.cwd\)/);
  assert.match(panel, /watch\(showEmptyPathGroups, \(value\) => \{[\s\S]*localStorage\?\.setItem\(SHOW_EMPTY_PATH_GROUPS_STORAGE_KEY, String\(value\)\)/);
  assert.match(panel, /watch\(sessionListLayout, \(value\) => \{[\s\S]*localStorage\?\.setItem\(SESSION_LIST_LAYOUT_STORAGE_KEY, value\)/);
  assert.match(styles, /\.session-ai-compact-row\s*\{[\s\S]*grid-template-columns: 12px minmax\(0, 1fr\) auto;[\s\S]*gap: 6px;[\s\S]*min-height: 32px;/);
  assert.doesNotMatch(styles, /\.session-ai-compact-unread/);
  assert.match(styles, /\.session-ai-path-group\.is-compact-list\s*\{\s*gap: 2px;/);
  assert.match(styles, /\.session-ai-path-group-collapse-content\s*\{[\s\S]*padding-bottom: 6px;/);
  assert.doesNotMatch(styles, /\.session-ai-path-group\.is-compact-list[^}]*margin-bottom:/);
  assert.match(styles, /\.session-ai-path-group \+ \.session-ai-path-group\s*\{[\s\S]*margin-top: -6px;/);
  assert.doesNotMatch(styles, /\.session-ai-path-group \+ \.session-ai-path-group\[data-collapsed="true"\]/);
  assert.match(styles, /\.session-ai-path-group-title\s*\{[^}]*font-weight: 500;/s);
  assert.match(styles, /\.session-ai-compact-row\.is-grouped\s*\{\s*width: 100%;\s*margin-left: 0;\s*padding-left: calc\(8px \+ var\(--ai-session-tree-indent, 0px\)\);/);
  assert.match(styles, /\.session-ai-compact-title\s*\{[^}]*font-weight: 400;/s);
  assert.match(statusIndicator, /\[data-size="compact"\]\[data-state="idle"\][^{]*\{\s*visibility: hidden;/);
  assert.match(styles, /\.session-ai-compact-row\[data-selected="true"\]\s*\{[\s\S]*background: var\(--ai-session-row-selected-bg\);/);
  assert.match(styles, /\.session-ai-compact-row:hover,[\s\S]*?background: var\(--ai-session-row-hover-bg, var\(--surface-hover\)\);/);
});

test("AI session current and history path groups animate when expanded or collapsed", () => {
  assert.equal((panel.match(/<Transition name="session-ai-path-group-collapse">/g) || []).length, 2);
  assert.match(panel, /v-if="!groupSessionsByPath \|\| !collapsedPathGroups\[group\.key\]"[\s\S]*class="session-ai-path-group-collapse"/);
  assert.match(panel, /v-if="!groupSessionsByPath \|\| !collapsedHistoryPathGroups\[group\.key\]"[\s\S]*class="session-ai-path-group-collapse"/);
  assert.match(styles, /\.session-ai-path-group-collapse\s*\{[\s\S]*grid-template-rows: 1fr;[\s\S]*transition: grid-template-rows 180ms ease, opacity 140ms ease;/);
  assert.match(styles, /\.session-ai-path-group-collapse-enter-from,[\s\S]*\.session-ai-path-group-collapse-leave-to\s*\{[\s\S]*grid-template-rows: 0fr;/);
  assert.match(styles, /@media \(prefers-reduced-motion: reduce\)[\s\S]*\.session-ai-path-group-collapse \{ transition: none; \}/);
});

test("running AI sessions use one theme-aware loading ring across list and board cards", () => {
  assert.match(panel, /<AiSessionStatusIndicator class="session-ai-tree-semantic-icon" :status="session\.status" size="compact" \/>/);
  assert.match(panel, /<AiSessionStatusIndicator class="session-ai-tree-semantic-icon" :status="session\.status" \/>/);
  assert.match(panel, /<AiSessionStatusIndicator :status="sessionListPreviewSession\.status" \/>/);
  assert.match(boardCard, /<AiSessionStatusIndicator class="ai-board-status-indicator" :status="card\.session\.status" \/>/);
  assert.match(statusIndicator, /<span v-if="status === 'running'" class="ai-session-status-indicator__spinner" \/>/);
  assert.doesNotMatch(statusIndicator, /LoaderCircle|<svg|<circle/);
  assert.match(statusIndicator, /width: 12px;[\s\S]*height: 12px;[\s\S]*border: 1\.5px solid var\(--ai-session-running-track\);[\s\S]*\.ai-session-status-indicator__spinner::after[\s\S]*inset: -1\.5px;[\s\S]*border: 1\.5px solid currentColor;[\s\S]*border-top-color: transparent;[\s\S]*animation: ai-session-status-spin 1600ms linear infinite;/);
  assert.match(statusIndicator, /data-size="compact"[\s\S]*width: 12px;[\s\S]*height: 12px;/);
  assert.match(statusIndicator, /data-size="large"[\s\S]*width: 14px;[\s\S]*height: 14px;[\s\S]*data-size="large"[\s\S]*width: 13px;[\s\S]*height: 13px;/);
  assert.match(styles, /\.session-ai-state\s*\{[\s\S]*grid-template-columns: 12px minmax\(0, 1fr\);[\s\S]*gap: 8px;/);
  assert.match(boardCard, /\.ai-board-instance\s*\{[\s\S]*grid-template-columns: 12px minmax\(0, 1fr\);[\s\S]*gap: 9px;/);
  assert.match(statusIndicator, /vertical-align: middle;/);
  assert.match(statusIndicator, /prefers-reduced-motion: reduce/);
  assert.match(theme, /\[data-theme="light"\][\s\S]*--ai-session-running-indicator: rgb\(0 0 0 \/ 30%\);/);
  assert.match(theme, /\[data-theme="light"\][\s\S]*--ai-session-running-track: rgb\(0 0 0 \/ 10%\);/);
  assert.match(theme, /\[data-theme="dark"\][\s\S]*--ai-session-running-indicator: rgb\(255 255 255 \/ 30%\);/);
  assert.match(theme, /\[data-theme="dark"\][\s\S]*--ai-session-running-track: rgb\(255 255 255 \/ 10%\);/);
  assert.doesNotMatch(panel, /class="session-ai-(?:compact-)?dot"/);
  assert.doesNotMatch(boardCard, /class="ai-board-dot"/);
});

test("compact AI session rows reuse one delayed hover card that slides between rows", () => {
  assert.match(panel, /@mouseenter="showSessionListPreview\(\$event, session\)"/);
  assert.match(panel, /@pointermove="showSessionListPreview\(\$event, session\)"/);
  assert.match(panel, /supportsSessionListHoverPreview = useMediaQuery\("\(hover: hover\) and \(pointer: fine\)"\)/);
  assert.match(panel, /sessionListLayout\.value !== "list" \|\| !supportsSessionListHoverPreview\.value \|\| historyMode\.value/);
  assert.doesNotMatch(panel, /sessionListLayout\.value !== "list" \|\| compactAiSessionLayout\.value/);
  assert.match(panel, /<Teleport to="body">[\s\S]*v-if="sessionListPreviewVisible && sessionListPreviewSession"[\s\S]*class="session-ai-row session-ai-list-hover-card"/);
  assert.doesNotMatch(panel, /session-ai-list-hover-card"[\s\S]{0,240}:data-selected=/);
  assert.doesNotMatch(panel, /session-ai-list-hover-card[^>]*:key=/);
  assert.match(panel, /const SESSION_LIST_PREVIEW_DELAY_MS = 1_000;/);
  assert.match(panel, /const SESSION_LIST_PREVIEW_SKIP_DELAY_MS = 800;/);
  assert.match(panel, /const SESSION_LIST_PREVIEW_CLOSE_DELAY_MS = 120;/);
  assert.match(panel, /if \(sessionListPreviewVisible\.value \|\| Date\.now\(\) - sessionListPreviewClosedAt <= SESSION_LIST_PREVIEW_SKIP_DELAY_MS\)/);
  assert.match(styles, /:global\(\.session-ai-row\.session-ai-list-hover-card\)[\s\S]*position: fixed;[\s\S]*left 120ms cubic-bezier\(0\.2, 0\.8, 0\.2, 1\),[\s\S]*top 120ms cubic-bezier\(0\.2, 0\.8, 0\.2, 1\);/);
  assert.match(styles, /:global\(\.session-ai-list-preview-enter-from\),[\s\S]*opacity: 0;[\s\S]*transform: translateX\(-4px\);/);
});

test("AI session cards show the agent mark beside the optional terminal-origin mark", () => {
  assert.match(originMark, /v-if="creationSource === 'app-session'"/);
  assert.match(originMark, /<SquareTerminal :size="14"/);
  assert.match(originMark, /opacity: 0\.38;/);
  assert.match(cardMarks, /<AiAgentIcon :agent="brandedAgent" :size="14"/);
  assert.match(cardMarks, /showAgent !== false && brandedAgent/);
  assert.match(cardMarks, /import \{ isAiAgentId, type AiAgentId \} from "\.\.\/aiAgentIcon";/);
  assert.match(cardMarks, /const brandedAgent = computed<AiAgentId \| undefined>\(\(\) => isAiAgentId\(props\.agent\) \? props\.agent : undefined\);/);
  assert.match(cardMarks, /<AiSessionOriginMark :creation-source="creationSource"/);
  assert.match(cardMarks, /\.ai-session-card-marks \{[\s\S]*?opacity: 0;[\s\S]*?transition: opacity 140ms ease;/);
  assert.match(panel, /<AiSessionCardMarks :agent="session\.agent" :creation-source="session\.creationSource"/);
  assert.match(boardCard, /<AiSessionCardMarks :agent="card\.session\.agent" :creation-source="card\.session\.creationSource" :show-agent="false"/);
  assert.match(styles, /\.session-ai-row:hover :deep\(\.ai-session-card-marks\),[\s\S]*?opacity: 1;/);
  assert.match(boardCard, /\.ai-board-card:hover :deep\(\.ai-session-card-marks\),[\s\S]*?opacity: 1;/);
  assert.match(boardCard, /<AiSessionMarks[\s\S]{0,300}:unread="card\.session\.unread"/);
  assert.doesNotMatch(styles, /\.ai-session-unread-dot/);
  assert.doesNotMatch(boardCard, /\.ai-session-unread-dot/);
  assert.doesNotMatch(originMark, /appSessionId/);
});

test("AI session path labels show only the folder and reveal the full path when hovered", () => {
  assert.match(panel, /v-if="!groupSessionsByPath" class="session-ai-card-workspace"/);
  assert.match(panel, /class="session-ai-card-workspace">\s*<span aria-hidden="true">·<\/span>/);
  assert.match(panel, /aiSessionBasename\(session\.cwd\)/);
  assert.match(panel, /<TooltipTrigger as-child>\s*<b>/);
  assert.match(panel, /<TooltipContent[^>]*>\{\{ session\.cwd \|\| t\("sessions\.board\.unknownPath"\) \}\}<\/TooltipContent>/);
  assert.match(panel, /<TooltipTrigger as-child>\s*<span class="session-ai-path-group-title">/);
  assert.match(styles, /\.session-ai-card-workspace\s*\{[^}]*flex: 1 1 0;[^}]*color: color-mix\(in srgb, var\(--text-muted\) 78%, transparent\);[^}]*font-size: 13px;/s);
  assert.match(styles, /\.session-ai-card-workspace b\s*\{[^}]*flex: 1 1 auto;[^}]*color: inherit;[^}]*font-size: inherit;[^}]*font-weight: inherit;/s);
  assert.match(styles, /\.session-ai-state-line\s*\{[^}]*gap: 4px;/s);
  assert.match(styles, /\.session-ai-state-line > strong\s*\{[^}]*color: color-mix\(in srgb, var\(--text-muted\) 78%, transparent\);/s);
  assert.match(styles, /\.session-ai-card-workspace\s*\{[^}]*gap: 4px;/s);
  assert.doesNotMatch(styles, /\.session-ai-state\s*\{[^}]*padding-right:/s);
});

test("AI session path groups create a session in their registered project", () => {
  assert.doesNotMatch(panel, /group\.(?:sessions|items)\.length/);
  assert.match(panel, /function groupAiSessionsByPath\(entries: AiSessionDisplayEntry\[\]\)/);
  assert.match(panel, /function groupAiSessionHistoryByPath\(entries: AiSessionHistoryDisplayEntry\[\]\)/);
  assert.match(panel, /class="session-ai-path-group-add"[\s\S]*?@click="openNewSessionForGroup\(group\)"/);
  assert.match(panel, /group\.cwdFolderId && newSessionFolders\.value\.some/);
  assert.match(panel, /beginNewSession\(props\.creationStoryId \|\| selectedSession\.value\?\.storyId, group\.cwdFolderId\);/);
  assert.match(panel, /const folderId = newSessionFolderIdForPath\(sessionPath\);/);
  assert.match(panel, /beginNewSession\(props\.creationStoryId \|\| selectedSession\.value\?\.storyId, folderId\);/);
  assert.match(panel, /if \(cwdFolderId\) newSessionFolderId\.value = cwdFolderId;/);
  assert.match(styles, /\.session-ai-path-group-head\s*\{[^}]*grid-template-columns: minmax\(0, 1fr\) 28px;/s);
  assert.match(styles, /\.session-ai-path-group-head:hover,\s*\.session-ai-path-group-head:focus-within\s*\{[^}]*background: var\(--surface-hover\);/s);
  assert.match(styles, /\.session-ai-path-group-add\s*\{[^}]*background: transparent;[^}]*opacity: 0;[^}]*visibility: hidden;/s);
  assert.match(styles, /\.session-ai-path-group-head:hover \.session-ai-path-group-add,\s*\.session-ai-path-group-head:focus-within \.session-ai-path-group-add\s*\{[^}]*opacity: 1;[^}]*visibility: visible;/s);
});

test("Story groups create Story-bound sessions without exposing path actions", () => {
  assert.match(panel, /groups\.set\(key, \{ kind: "story", key, path: "", storyId: root\.storyId/);
  assert.match(panel, /<TooltipProvider v-if="group\.kind === 'path'"/);
  assert.match(panel, /if \(group\.kind === "story"\) \{[\s\S]*beginNewSession\(group\.storyId, folderId, agent\);[\s\S]*return;/);
  assert.match(panel, /const entries: Array<AiSessionSummary \| AiSessionHistoryItem> = "sessions" in group[\s\S]*group\.sessions\.map\(\(entry\) => entry\.session\)[\s\S]*group\.items\.map\(\(entry\) => entry\.item\)[\s\S]*const latest = entries\.reduce/);
  assert.match(panel, /latest\?\.cwd \? newSessionFolderIdForPath\(latest\.cwd\) : undefined/);
  assert.match(panel, /storyId: activeNewSessionStoryId\.value/);
  assert.match(panel, /\.\.\.\(activeNewSessionStoryId\.value \? \{ storyId: activeNewSessionStoryId\.value \} : \{\}\)/);
});

test("AI session current and history lists derive hierarchy without mutating authoritative records", () => {
  assert.match(panel, /const sessionForest = computed\(\(\) => deriveAiSessionForest\(visibleAiSessions\.value, \{ orderBy: "last-user-message" \}\)\);/);
  assert.match(panel, /filterAiSessionForest\(sessionForest\.value/);
  assert.match(panel, /aiSessionAncestorIds\(sessionForest\.value, selectedHierarchySessionId\.value\)/);
  assert.match(panel, /flattenAiSessionForest\(displayedSessionForest\.value/);
  assert.match(panel, /const historyForest = computed\(\(\) => deriveAiSessionForest\(historyHierarchyItems\.value\)\);/);
  assert.match(panel, /class="session-ai-tree-disclosure"[\s\S]*:aria-expanded=/);
  assert.match(panel, /const expandedSessionIds = reactive\(new Set<string>\(\)\);/);
  assert.match(panel, /const expandedHistorySessionIds = reactive\(new Set<string>\(\)\);/);
  assert.match(panel, /forcedExpandedSessionIds[\s\S]*aiSessionAncestorIds\(sessionForest\.value, selectedHierarchySessionId\.value\)/);
  assert.match(panel, /flattenAiSessionForest\(historyForest\.value,[\s\S]*expandedSessionIds: expandedHistorySessionIds/);
  assert.match(panel, /@click\.stop="toggleSessionExpanded\(session\.id\)"/);
  assert.match(styles, /\.session-ai-tree-leading\s*\{[^}]*width: 14px;[^}]*height: 14px;/s);
  assert.match(styles, /\.session-ai-tree-disclosure\s*\{[^}]*width: 20px;[^}]*height: 20px;[^}]*opacity: 0;/s);
  assert.match(styles, /\.session-ai-tree-disclosure:focus-visible\s*\{[^}]*opacity: 1;/s);
  assert.equal((panel.match(/class="session-ai-tree-chevron"/g) || []).length, 3);
  assert.match(styles, /\.session-ai-tree-semantic-icon,\s*\.session-ai-tree-disclosure\s*\{[^}]*position: absolute;[^}]*top: 50%;[^}]*left: 50%;[^}]*transform: translate\(-50%, -50%\);/s);
  assert.match(styles, /\.session-ai-tree-chevron\s*\{[^}]*display: block;[^}]*transform-origin: center;[^}]*transition: transform 120ms ease;/s);
  assert.match(styles, /\.session-ai-tree-chevron\.expanded\s*\{[^}]*transform: rotate\(90deg\);/s);
  assert.equal((panel.match(/<TransitionGroup name="session-ai-tree"/g) || []).length, 2);
  assert.match(styles, /\.session-ai-tree-enter-from,\s*\.session-ai-tree-leave-to\s*\{[^}]*max-height: 0;[^}]*opacity: 0;[^}]*transform: translateY\(-4px\);/s);
  assert.match(styles, /\.session-ai-path-group\.is-compact-list \.session-ai-tree-item-shell\s*\{[^}]*max-height: 32px;/s);
  assert.match(styles, /\.session-ai-path-group\.is-compact-list \.session-ai-tree-item-shell\.session-ai-tree-enter-from,\s*\.session-ai-path-group\.is-compact-list \.session-ai-tree-item-shell\.session-ai-tree-leave-to\s*\{[^}]*max-height: 0;/s);
  assert.match(styles, /\.session-ai-history-row:hover \.session-ai-tree-leading:has\(\.session-ai-tree-disclosure\) \.session-ai-tree-semantic-icon[\s\S]*opacity: 0;/s);
  assert.match(styles, /@media \(hover: none\)[\s\S]*\.session-ai-tree-disclosure \{ opacity: 1; \}/);
});

test("AI session path groups merge the same cwd regardless of folder ID provenance", () => {
  const groups = groupAiSessionEntriesByPath([
    { cwd: "/Users/testuser/project/codex", id: "legacy" },
    { cwd: "/Users/testuser/project/codex/", cwdFolderId: "folder-codex", id: "registered" },
  ]);

  assert.deepEqual(groups, [{
    key: "cwd:/Users/testuser/project/codex",
    path: "/Users/testuser/project/codex",
    cwdFolderId: "folder-codex",
    entries: [
      { cwd: "/Users/testuser/project/codex", id: "legacy" },
      { cwd: "/Users/testuser/project/codex/", cwdFolderId: "folder-codex", id: "registered" },
    ],
  }]);
});

test("AI session path groups optionally include registered folders without sessions", () => {
  const groups = groupAiSessionEntriesByPath(
    [{ cwd: "/workspace/active/", id: "session" }],
    [
      { id: "folder-active", path: "/workspace/active" },
      { id: "folder-empty", path: "/workspace/empty/" },
    ],
  );

  assert.deepEqual(groups, [
    {
      key: "cwd:/workspace/active",
      path: "/workspace/active",
      cwdFolderId: "folder-active",
      entries: [{ cwd: "/workspace/active/", id: "session" }],
    },
    {
      key: "cwd:/workspace/empty",
      path: "/workspace/empty",
      cwdFolderId: "folder-empty",
      entries: [],
    },
  ]);
});

test("instance AI session card user messages use a single unpadded line", () => {
  assert.match(styles, /\.session-ai-preview-field-user\s*\{[^}]*max-height: 18px;[^}]*padding-block: 0;/s);
  assert.match(styles, /\.session-ai-question\s*\{[^}]*-webkit-line-clamp: 1;/s);
  assert.doesNotMatch(styles, /\.session-ai-question\s*\{[^}]*font-weight:\s*800;/s);
  assert.match(styles, /\.session-ai-question :deep\(p\),\s*\.session-ai-message :deep\(p\)\s*\{\s*margin: 0;/s);
});

test("instance AI session cards omit metadata and turn-navigation footers", () => {
  assert.doesNotMatch(panel, /aiSessionContext/);
  assert.doesNotMatch(panel, /session-ai-card-meta/);
  assert.doesNotMatch(panel, /session-ai-turn-nav/);
  assert.doesNotMatch(styles, /\.session-ai-turn-nav/);
  assert.match(styles, /grid-template-rows: auto auto minmax\(0, 1fr\);/);
  assert.match(styles, /\.session-ai-select\s*\{[^}]*padding: 10px 14px 0;/s);
  assert.match(styles, /\.session-ai-preview-field-assistant\s*\{[^}]*padding: 10px 14px 0;/s);
});

test("waiting approval actions float at the bottom left of instance AI session cards", () => {
  assert.match(panel, /<div v-if="canResolveApproval\(session\)" class="session-ai-card-approval-actions">[\s\S]*?resolveApproval\(session, 'allow'\)/);
  assert.match(styles, /\.session-ai-card-approval-actions\s*\{[^}]*position: absolute;[^}]*bottom: 8px;[^}]*left: 14px;/s);
  assert.match(panel, /async function resolveApproval\(session: AiSessionSummary, decision:/);
  assert.match(panel, /return isAiSessionApprovalPending\(session\)/);
  assert.doesNotMatch(panel, /actions\?\.approval(?!Request)/);
  assert.match(panel, /resolveAiSessionApproval\(props\.instance\.id, session\.id, decision, session\.actions\?\.approvalRequest\?\.id\)/);
});

test("instance AI session card previews do not open an expanded overlay", () => {
  assert.doesNotMatch(panel, /expandedPreview|data-ai-preview-trigger|expandPrompt|expandMessage/);
  assert.doesNotMatch(styles, /session-ai-expanded|cursor: zoom-in/);
});

test("mobile AI sessions keep detail visible and float the session list in a dismissible sheet", () => {
  assert.match(panel, /<Sheet v-model:open="sessionListOverlayOpen">/);
  assert.match(panel, /ref="panelEl" class="session-ai-panel"/);
  assert.match(panel, /const panelBounds = useElementBounding\(panelEl\);/);
  assert.match(panel, /overlayStyle: sessionListOverlayBackdropStyle/);
  assert.match(panel, /style: sessionListOverlayStyle/);
  assert.match(panel, /:is="sessionListInDrawer \? SheetContent : 'div'"/);
  assert.match(panel, /'session-ai-sidebar-sheet': sessionListInDrawer/);
  assert.match(panel, /class="session-ai-mobile-list-button"[\s\S]*:data-open="sessionListOverlayOpen \? 'true' : undefined"[\s\S]*@click="sessionListOverlayOpen = true"[\s\S]*<PanelLeftOpen/);
  assert.match(panel, /watch\(compactAiSessionLayout, \(compact\) => \{\s*if \(!compact\) sessionListOverlayOpen\.value = false;/);
  assert.match(panel, /watch\(\(\) => props\.instance\.id, \(\) => \{\s*if \(aiSessionListController\) aiSessionListController\.dismiss\(\);\s*else sessionListOverlayOpen\.value = false;/);
  assert.doesNotMatch(panel, /if \(compact && !wasCompact\)[\s\S]*sessionListOverlayOpen\.value = true/);
  assert.match(panel, /<TooltipContent side="right" :side-offset="6">\{\{ t\("sessions\.panel\.sessionList"\) \}\}<\/TooltipContent>/);
  assert.match(panel, /function selectSession\(sessionId: string, instanceId = props\.instance\.id\) \{[\s\S]*sessionListOverlayOpen\.value = false;[\s\S]*emit\("selectAiSession"/);
  assert.doesNotMatch(panel, /mobilePane|data-mobile-pane|showMobileSessionList/);
  assert.match(styles, /:global\(\.session-ai-sidebar-overlay\) \{\s*background: rgb\(0 0 0 \/ 10%\);/);
  assert.match(panel, /top: `\$\{panelBounds\.top\.value\}px`[\s\S]*bottom: `calc\(100vh - \$\{panelBounds\.bottom\.value\}px\)`[\s\S]*left: `\$\{panelBounds\.left\.value\}px`[\s\S]*width: `\$\{Math\.min\(sidebarWidth\.value, Math\.max\(0, panelBounds\.width\.value - 40\)\)\}px`[\s\S]*padding: "0"/);
  assert.match(panel, /class="session-ai-drawer-resize-handle"[\s\S]*@pointerdown="startSidebarResize"/);
  assert.match(panel, /const maximumWidth = sessionListCompact\.value[\s\S]*panelBounds\.width\.value - 40[\s\S]*sidebarWidth\.value = Math\.min\(maximumWidth, Math\.max\(minimumWidth/);
  assert.match(styles, /:global\(\.session-ai-drawer-resize-handle\) \{[\s\S]*right: 0;[\s\S]*width: 10px;[\s\S]*cursor: col-resize;/);
  assert.match(styles, /:global\(\.session-ai-sidebar-sheet\) \{[\s\S]*border-right: 1px solid var\(--line-strong\);[\s\S]*border-radius: 0;[\s\S]*transition-duration: 200ms;/);
  assert.match(styles, /:global\(\.session-ai-sidebar-sheet \.session-ai-sidebar\) \{[\s\S]*--session-ai-list-left-inset: 12px;[\s\S]*--session-ai-list-right-inset: 12px;[\s\S]*--session-ai-list-bottom-inset: 12px;[\s\S]*padding: 12px 0 12px 12px;/);
  assert.match(styles, /@media \(max-width: 920px\)[\s\S]*\.session-ai-panel \{\s*--session-ai-scrollbar-outset: 0px;\s*padding: 8px;[\s\S]*grid-template-rows: minmax\(0, 1fr\);[\s\S]*\.session-ai-mobile-list-button \{[\s\S]*position: absolute;[\s\S]*top: 0;[\s\S]*left: 0;[\s\S]*width: 26px;[\s\S]*height: 26px;/);
  assert.match(styles, /\.session-ai-panel\.has-detail-list-button \.session-ai-detail-content > header \{\s*padding-left: 24px;/);
  assert.match(styles, /\.session-ai-panel\.has-detail-list-button \.session-ai-detail-content > header > \.session-ai-detail-prompt-stage \{[\s\S]*width: calc\(100% \+ 24px\);[\s\S]*margin-left: -24px;[\s\S]*padding-left: 24px;/);
  assert.doesNotMatch(styles, /\.session-ai-detail\.is-scrolled \.session-ai-detail-content > header/);
  assert.match(styles, /\.session-ai-mobile-list-button \{[\s\S]*border-color: transparent;[\s\S]*background: transparent;/);
  assert.match(styles, /\.session-ai-mobile-list-button\[data-open="true"\] \{[\s\S]*border-color: transparent;[\s\S]*background: var\(--surface-hover\);/);
  assert.doesNotMatch(styles, /@media \(max-width: 920px\)[\s\S]*\.session-ai-preview-field-assistant \{\s*padding-right: 38px;/);
  assert.doesNotMatch(styles, /@media \(max-width: 920px\)[\s\S]*\.session-ai-select \{\s*padding-right: 38px;/);
  assert.doesNotMatch(styles, /grid-template-rows: minmax\(220px, 42vh\) minmax\(0, 1fr\)/);
});

test("the return-to-latest control stays compact and visually separated from the composer", () => {
  assert.match(panel, /class="session-ai-follow-latest"[\s\S]*size="icon-sm"[\s\S]*variant="ghost"[\s\S]*<ChevronDown :size="17" \/>/);
  assert.doesNotMatch(panel, /<ArrowDown/);
  assert.match(styles, /\.session-ai-follow-latest\s*\{[^}]*bottom: calc\([^}]*var\(--session-ai-compose-offset, 84px\)[^}]*var\(--session-ai-compose-bottom\)[^}]*var\(--session-ai-content-bottom-gap\)[^}]*\);[^}]*width: 32px;[^}]*height: 32px;[^}]*background: color-mix\(in srgb, var\(--surface-raised\) 62%, transparent\);[^}]*backdrop-filter: blur\(10px\);/s);
});

test("all instance AI sessions expose close through the unified context menu", () => {
  assert.match(panel, /<AiSessionCardContextMenu[\s\S]*?@close-session="closeSession\(session\)"/);
  assert.match(panel, /await closeAiSession\(props\.instance\.id, session\.id, createBrowserUuid\(\)\);/);
  assert.match(panel, /aiSessionAppTab\(instance, session\) \|\| session\.actions\?\.openApp/);
});

test("instance and board cards omit duplicate hover action buttons", () => {
  for (const source of [panel, boardCard]) {
    assert.doesNotMatch(source, /ai-session-card-action/);
    assert.doesNotMatch(source, /card-tools/);
  }
  assert.doesNotMatch(styles, /session-ai-card-tools|session-ai-trigger-button/);
});

test("instance and board AI session cards expose their toolbar actions from one shared context menu", () => {
  for (const source of [panel, boardCard]) {
    assert.match(source, /<ContextMenu(?:\s|>)/);
    assert.match(source, /<ContextMenuTrigger as-child>/);
    assert.match(source, /<AiSessionCardContextMenu/);
  }
  assert.match(contextMenu, /<ContextMenuSubTrigger class="ai-session-context-menu-item">/);
  assert.match(contextMenu, /@select="\$emit\('openApp'\)"/);
  assert.match(contextMenu, /@select="\$emit\('closeSession'\)"/);
  assert.match(contextMenu, /@select="\$emit\('toggleTrigger', trigger\.definitionHash\)"/);
  assert.match(contextMenu, /:global\(\.ai-session-context-menu\)[\s\S]*background: var\(--surface-inset\)/);
  assert.match(contextSubMenu, /<ContextMenuPortal>[\s\S]*<ContextMenuSubContent/);
  assert.match(dropdownSubMenu, /<DropdownMenuPortal>[\s\S]*<DropdownMenuSubContent/);
});

test("AI session context menus copy the authoritative session identity and display metadata", () => {
  assert.match(contextMenu, /sessions\.actions\.copy[\s\S]*sessions\.actions\.copyPath[\s\S]*sessions\.actions\.copyName[\s\S]*sessions\.actions\.copySessionId/);
  assert.match(contextMenu, /navigator\.clipboard\.writeText\(value\)/);
  assert.match(panel, /:session-id="session\.id"[\s\S]*:session-name="session\.title \|\| displayAiSessionTitle\(session, undefined, t\) \|\| session\.id"[\s\S]*:session-path="session\.cwd"/);
  assert.match(boardCard, /:session-id="card\.session\.id"[\s\S]*:session-name="card\.session\.title \|\| displayAiSessionTitle\(card\.session, undefined, t\) \|\| card\.session\.id"[\s\S]*:session-path="card\.session\.cwd"/);
});

test("an unselected AI session defaults to the new-session surface", () => {
  assert.match(panel, /const showNewSession = computed\(\(\) => !props\.dockList && \(props\.creationOnly \|\| newSessionOpen\.value \|\| !selectedSession\.value\)\);/);
  assert.match(panel, /const selectedListSessionId = computed\(\(\) => showNewSession\.value \? undefined : selectedHierarchySessionId\.value\);/);
  assert.match(activeSessions, /if \(selectedId\) return selectedAiSessionSnapshots\[selectedAiSessionSnapshotKey\(instance\.id, selectedId\)\];\s*return undefined;/);
  assert.doesNotMatch(activeSessions, /const initial = sortedAiSessionsByLastUserMessage\(available/);
  assert.match(panel, /:data-selected="selectedListSessionId === session\.id"/);
  assert.doesNotMatch(panel, /:data-selected="selectedSession\?\.id === session\.id"/);
  assert.match(panel, /<section v-else-if="showNewSession" class="session-ai-detail session-ai-new-detail"/);
  assert.match(panel, /<Transition name="session-ai-new-hero">\s*<div v-if="newSessionHeroMode === 'assistant'" key="assistant" class="session-ai-new-hero-item">\s*<slot name="new-session-portrait" \/>/);
  assert.match(panel, /<h1 v-else key="title" class="session-ai-new-hero-item session-ai-new-title">\{\{ t\("sessions\.panel\.startIdea"\) \}\}<\/h1>/);
  assert.match(panel, /watch\(newSessionHeroMode, async[\s\S]*target\.style\.height = `\$\{from\}px`[\s\S]*target\.style\.height = `\$\{to\}px`/);
  assert.match(styles, /\.session-ai-new-hero\s*\{[^}]*transition: height 220ms/s);
  assert.match(styles, /@media \(prefers-reduced-motion: reduce\) \{\s*\.session-ai-new-hero,/);
  assert.match(styles, /\.session-ai-new-start\s*\{[^}]*width: min\(760px, 100%\);[^}]*gap: 48px;/s);
  assert.match(styles, /\.session-ai-new-title\s*\{[^}]*text-align: center;/s);
  assert.match(styles, /\.session-ai-new-dialog\s*\{[^}]*box-shadow: var\(--shadow-soft\);/s);
  assert.match(styles, /\.session-ai-new-dialog:focus-within\s*\{[^}]*var\(--shadow-soft\);/s);
  assert.match(panel, /watch\(\s*\[showNewSession, aiSessionLaunchableApps, newSessionFolders\]/);
  assert.doesNotMatch(panel, /session-ai-no-selection/);
});

test("entering an existing or new AI session focuses its visible composer", () => {
  assert.match(panel, /ref="newSessionComposerEl"[\s\S]*v-model="newSessionDraft"/);
  assert.match(panel, /function selectSession\(sessionId: string, instanceId = props\.instance\.id\)[\s\S]*emit\("selectAiSession", instanceId, sessionId\);[\s\S]*composerEl\.value\?\.focus\(\)/);
  assert.match(panel, /function beginNewSession\(storyId\?: string,[\s\S]*newSessionComposerEl\.value\?\.focus\(\)/);
  assert.match(panel, /\[\(\) => props\.instance\.id, showNewSession, \(\) => selectedSession\.value\?\.id, historyMode\][\s\S]*props\.creationMode === "preset"[\s\S]*creating \? newSessionComposerEl\.value : composerEl\.value/);
});

test("new-session app choices follow provider create capabilities", () => {
  assert.match(panel, /const aiSessionLaunchableApps = computed\(\(\) => \(props\.launchableApps \|\| \[\]\)\.filter\(\(app\) => \{/);
  assert.match(panel, /directoryAiSessionProviderCapability\(props\.instance\.capabilities\?\.features, app\.id\)/);
  assert.match(panel, /return capability \? capability\.actions\.create === true : app\.id === "codex";/);
  assert.doesNotMatch(panel, /filter\(\(app\) => app\.id === "codex"\)/);
});

test("only the creation dock flattens the project row below its header", () => {
  assert.match(styles, /\.session-ai-panel\.creation-dock \.session-ai-new-pills \{\s*border-radius: 0;/);
  assert.match(styles, /\.session-ai-new-pills \{[^}]*border-radius: 20px 20px 0 0;/);
});

test("new-session drafts persist in their App, instance or Story scope until creation succeeds", () => {
  assert.match(panel, /const newSessionDraftKey = computed\([\s\S]*?if \(props\.dockList\) return "";[\s\S]*?if \(props\.creationDock\)[\s\S]*?if \(props\.creationOnly && props\.creationStoryId\) return aiSessionStoryCreationDraftKey\(props\.creationStoryId\);\s*return aiSessionCreationDraftKey\(props\.instance\.id\);/);
  assert.match(panel, /activeNewSessionDraftKey = ref\(newSessionDraftKey\.value\)/);
  assert.match(panel, /`new-app:\$\{props\.creationDock\.key\}`/);
  assert.match(panel, /watch\(\[newSessionDraft, newSessionMentionBindings\],[\s\S]*creationMention\?\.userDraft\.value \?\? \{ value: draft, bindings \}[\s\S]*persistAiSessionDraftPayload\(activeNewSessionDraftKey\.value, payload\.value, payload\.bindings\)/);
  assert.match(panel, /watch\(newSessionDraftKey,[\s\S]*loadAiSessionDraftPayload\(activeNewSessionDraftKey\.value\)/);
  assert.match(panel, /newSessionAttachmentDraftKey = computed\(\(\) => props\.creationMode === "preset" \? "" : activeNewSessionDraftKey\.value\)/);
  assert.match(panel, /newSessionAttachments = useAiSessionAttachmentDraft\(newSessionAttachmentDraftKey\)/);
  assert.match(panel, /const creationSubmitReady = computed\([\s\S]*newSessionDraft\.value\.trim\(\) \|\| newSessionAttachments\.value\.length/);
  assert.match(panel, /async function createNewSession[\s\S]*\(!message && !newSessionAttachments\.value\.length\)/);
  assert.match(panel, /v-model="newSessionDraft"[\s\S]*v-model:attachments="newSessionAttachments"/);
  assert.doesNotMatch(panel, /watch\(\(\) => props\.instance\.id, \(\) => \{[\s\S]{0,160}messageAttachments\.value = \[\]/);
  assert.match(panel, /v-model="newSessionDraft"[\s\S]*v-model:mention-bindings="newSessionMentionBindings"/);
  assert.doesNotMatch(panel, /function openNewSession\(\)[\s\S]{0,400}newSessionDraft\.value = "";/);
  assert.match(panel, /const draftKey = activeNewSessionDraftKey\.value;[\s\S]*emit\("sessionCreated", props\.instance\.id, result\.aiSessionId\);\s*clearAiSessionDraft\(draftKey\);\s*if \(finishDockCreation\) \{\s*void clearAiSessionAttachmentDraft\(draftKey\);\s*finishDockCreation\(result\.aiSessionId\);\s*\}\s*newSessionDraft\.value = "";\s*newSessionMentionBindings\.value = \[\];\s*newSessionAttachments\.value = \[\];/);
});

test("existing-session attachment drafts follow the selected session independently from creation drafts", () => {
  assert.match(panel, /const messageAttachments = useAiSessionAttachmentDraft\(\s*computed\(\(\) => selectedSession\.value\?\.id \|\| ""\)/);
  assert.match(panel, /persistWhen: \(\) => !queueComposerEdit\.value/);
  assert.match(panel, /v-model="messageDraft"[\s\S]*v-model:attachments="messageAttachments"/);
  assert.doesNotMatch(panel, /v-model="newSessionDraft"[\s\S]{0,200}v-model:attachments="messageAttachments"/);
});

test("new-session folder picker keeps actions visible while long folder lists scroll", () => {
  assert.match(panel, /<DropdownMenuContent class="session-ai-project-menu session-ai-project-picker-menu(?: session-ai-project-picker-menu--scroll-only)?"[^>]*:collision-padding="12"/);
  assert.match(styles, /:global\(\.session-ai-project-menu > \[role="separator"\]\) \{\s*margin-block: 2px;\s*\}/);
  assert.match(panel, /<ScrollArea type="auto" :horizontal="false" class="session-ai-project-list">[\s\S]*?newSessionFolderGroups[\s\S]*?<\/ScrollArea>\s*<template v-if="!isManagedWorkspace\(instance\) && instance\.source\.type === 'local-folder'">[\s\S]*?<DropdownMenuSeparator \/>[\s\S]*?openNewProject/);
  assert.match(styles, /:global\(\.session-ai-project-picker-menu\)\s*\{[^}]*--reka-dropdown-menu-content-available-height[^}]*grid-template-rows: auto minmax\(0, 1fr\) auto auto;[^}]*overflow: hidden;/s);
  assert.match(panel, /class="session-ai-project-menu session-ai-project-picker-menu session-ai-project-picker-menu--scroll-only"/);
  assert.match(styles, /:global\(\.session-ai-project-picker-menu--scroll-only\)\s*\{[^}]*grid-template-rows: auto minmax\(0, 1fr\);/s);
  assert.match(styles, /\.session-ai-project-list\s*\{[^}]*min-height: 0;/s);
  assert.doesNotMatch(styles, /\.session-ai-project-list\s*\{[^}]*overflow-y: auto;/s);
  assert.match(styles, /\.session-ai-project-search\s*\{[^}]*padding: 0 8px 4px;[^}]*margin-bottom: 2px;/s);
  assert.match(scrollArea, /<ScrollBar v-if="horizontal" orientation="horizontal" \/>/);
});

test("new-session instance switching preserves a matching folder path before falling back to defaults", () => {
  assert.match(panel, /const newSessionFolderPathsByInstance = new Map<string, string>\(\);/);
  assert.match(panel, /watch\(newSessionFolderId, \(folderId\) => \{[\s\S]*newSessionFolderPathsByInstance\.set\(props\.instance\.id, folder\.path\);[\s\S]*flush: "sync"/);
  assert.match(panel, /const previousFolderPath = previousInstanceId && previousInstanceId !== instanceId[\s\S]*newSessionFolderPathsByInstance\.get\(previousInstanceId\)/);
  assert.match(panel, /findInstanceCwdFolderByPath\(newSessionFolders\.value, previousFolderPath\)/);
  assert.match(panel, /if \(matchingFolder\) \{\s*newSessionFolderId\.value = matchingFolder\.id;\s*return;\s*\}\s*initializeNewSessionDefaults\(\);/);
});

test("new-session Git inspection reacts only to stable selection changes", () => {
  assert.match(panel, /watch\(\s*\[\(\) => props\.instance\.id, newSessionFolderId, showNewSession\]/);
  assert.doesNotMatch(panel, /\(\) => \[props\.instance\.id, newSessionFolderId\.value, showNewSession\.value\]/);
  assert.match(panel, /const abort = new AbortController\(\);\s*onCleanup\(\(\) => abort\.abort\(\)\);/);
  assert.match(panel, /getAiSessionWorkspace\(instanceId, cwdFolderId, abort\.signal\)/);
});

test("new-session Git inspection uses cached workspace data without blocking the composer", () => {
  assert.match(panel, /controlPlaneQueryKeys\.aiSessionWorkspace\(instanceId, cwdFolderId\)/);
  assert.match(panel, /getQueryData<RepositoryAiSessionWorkspace>\(queryKey\)[\s\S]*newSessionWorkspace\.value = cachedWorkspace[\s\S]*getAiSessionWorkspace\(instanceId, cwdFolderId, abort\.signal\)/);
  assert.match(panel, /queryClient\.setQueryData\(queryKey, workspace\)/);
  assert.match(panel, /const newSessionComposerBusy = computed\(\(\) => launchingNewSession\.value \|\| savingNewSessionPermission\.value \|\| choosingNewSessionFolder\.value \|\| switchingNewSessionBranch\.value \|\| newSessionWorktreeCreating\.value\);/);
  assert.doesNotMatch(panel, /const newSessionComposerBusy = computed\([^\n]*newSessionWorkspaceLoading/);
  assert.match(panel, /:disabled="creationSubmitDisabled \|\| !newSessionFolder \|\| \(newSessionWorkspaceLoading && !newSessionWorkspace\)"/);
});

test("new-session branches use a folder tree and immediately converge current-folder switches", () => {
  assert.match(panel, /branch\.name\.split\("\/"\)\.filter\(Boolean\)/);
  assert.match(panel, /node\.kind === 'folder' \? toggleNewSessionBranchFolder\(\$event, node\.id\) : selectNewSessionBranch\(node\.branch\)/);
  assert.match(panel, /newSessionWorkspaceMode\.value === "worktree" \|\| branch\.current/);
  assert.match(panel, /void checkoutNewSessionBranch\(branch\);/);
  assert.match(panel, /checkoutAiSessionWorkspaceBranch\(instanceId, \{ branch: branch\.name/);
  assert.match(panel, /queryClient\.setQueryData\(controlPlaneQueryKeys\.aiSessionWorkspace\(instanceId, cwdFolderId\), workspace\)/);
  assert.match(panel, /@update:open="refreshNewSessionWorkspaceOnOpen"/);
  assert.doesNotMatch(panel, /newSessionBranchSwitchTarget|confirmNewSessionBranchSwitch/);
  assert.match(panel, /supportsAiSessionWorkspaceCheckout\(props\.instance\.capabilities\) && branch\.currentFolderSelectable/);
  assert.match(panel, /if \(mode === "current-folder" && newSessionWorkspace\.value\) \{\s*syncNewSessionBranchFromWorkspace\(newSessionWorkspace\.value\);/);
  assert.match(panel, /finally \{\s*newSessionWorkspaceLoading\.value = false;\s*switchingNewSessionBranch\.value = false;/);
});

test("new-session permission edits update the authoritative instance default", () => {
  assert.match(panel, /:permission-mode="newSessionPermissionMode"/);
  assert.match(panel, /@update:permission-mode="updateNewSessionPermissionMode"/);
  assert.match(panel, /updateControlledInstance\(props\.instance\.id, \{ config: \{ defaultCodexPermissionMode: permissionMode \} \}\)/);
  assert.match(panel, /newSessionPermissionMode\.value = previousPermissionMode/);
  assert.doesNotMatch(panel, /newAiSessionPermissionKey/);
});

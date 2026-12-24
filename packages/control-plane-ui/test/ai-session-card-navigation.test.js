import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

const card = fs.readFileSync(new URL("../src/apps/control-plane/ai-board/AiSessionCard.vue", import.meta.url), "utf8");
const board = fs.readFileSync(new URL("../src/apps/control-plane/ai-board/AiSessionBoardView.vue", import.meta.url), "utf8");
const dock = ["AiSessionFloatingDock", "FloatingDockFrame"].map((name) => fs.readFileSync(new URL(`../src/apps/control-plane/ai-board/${name}.vue`, import.meta.url), "utf8")).join("\n");
const panel = fs.readFileSync(new URL("../src/apps/control-plane/instance-detail/AiSessionPanel.vue", import.meta.url), "utf8");
const panelStyles = fs.readFileSync(new URL("../src/apps/control-plane/instance-detail/AiSessionPanel.css", import.meta.url), "utf8");
const autoScroll = fs.readFileSync(new URL("../src/components/ai-session/aiSessionCardAutoScroll.ts", import.meta.url), "utf8");
const appStyles = fs.readFileSync(new URL("../src/styles/app.css", import.meta.url), "utf8");

test("AI board floating dock uses a lighter shadow only in the light theme", () => {
  assert.match(appStyles, /:root:not\(\.dark\):not\(\[data-theme="dark"\]\),[\s\S]*--ai-board-floating-shadow: 0 14px 34px rgb\(0 0 0 \/ 14%\);/);
  assert.match(dock, /box-shadow: var\(--ai-board-floating-shadow, 0 18px 48px rgb\(0 0 0 \/ 34%\)\);/);
  assert.doesNotMatch(dock, /--ai-composer-shadow:/);
});

test("ai session card navigation stops at the first and last messages", () => {
  assert.match(card, /:disabled="promptIndex <= 0"/);
  assert.match(card, /:disabled="promptIndex >= promptCount - 1"/);
  assert.match(board, /const targetIndex = Math\.min\(Math\.max\(index, 0\), count - 1\)/);
  assert.match(board, /\[card\.key\]: \{ index: targetIndex, count \}/);
  assert.doesNotMatch(board, /\(index \+ count\) % count/);
});

test("ai session cards do not render lifecycle status text in their headers", () => {
  assert.doesNotMatch(card, /aiSessionStatusLabel\(card\.session\)/);
  assert.doesNotMatch(dock, /aiSessionStatusLabel\(card\.session\)/);
});

test("ai session board cards omit context already supplied by the grid group", () => {
  assert.match(card, /<template v-if="showWorkspace">[\s\S]*class="ai-board-card-context-item"[\s\S]*<Folder :size="14"/);
  assert.match(card, /folderName \|\| aiSessionBasename\(card\.session\.cwd\) \|\| t\("sessions\.board\.unknownFolder"\)/);
  assert.match(card, /folderName\?: string;/);
  assert.match(card, /<Tooltip v-if="showInstance">[\s\S]*<InstanceRuntimeIcon :runtime-type="card\.instance\.runtime\?\.type"[\s\S]*instanceDisplayName\(card\.instance\)/);
  assert.match(card, /<template v-if="showAgent && agentIcon">[\s\S]*class="ai-board-card-agent" :aria-label="agentDisplayName"[\s\S]*<AiAgentIcon :agent="agentIcon" :size="14"/);
  assert.match(card, /v-if="showWorkspace && showInstance" class="ai-board-card-context-separator"/);
  assert.match(card, /v-if="showWorkspace \|\| showInstance" class="ai-board-card-context-separator"/);
  assert.match(card, /showAgent\?: boolean;[\s\S]*showInstance\?: boolean;[\s\S]*showAgent: true,[\s\S]*showInstance: true,/);
  assert.doesNotMatch(card, /aiSessionAppDisplayName/);
  assert.match(board, /:show-workspace="true"/);
  assert.match(board, /:show-workspace="gridGroupBy !== 'path'"/);
  assert.match(board, /:show-instance="gridGroupBy !== 'instance'"/);
  assert.match(board, /:show-agent="gridGroupBy !== 'agent'"/);
  assert.equal(board.match(/:folder-name="aiBoardCardPath\(card\)\.folderName"/g)?.length, 2);
  assert.match(board, /class="ai-board-grid-group-workspace">\s*<Folder :size="14" aria-hidden="true"/);
  assert.match(dock, /class="ai-board-floating-context"/);
  assert.match(dock, /<Folder :size="14"[\s\S]*\{\{ folderName \}\}[\s\S]*<InstanceRuntimeIcon :runtime-type="card\.instance\.runtime\?\.type"[\s\S]*instanceDisplayName\(card\.instance\)[\s\S]*<AiAgentIcon :agent="agentIcon"/);
  assert.match(dock, /const agentDisplayName = computed\(\(\) => \{[\s\S]*props\.card\.session\.agent[\s\S]*common\.products\.\$\{agent\}/);
  assert.match(board, /:folder-name="aiBoardCardPath\(selectedCard\)\.label"/);
  assert.equal((dock.match(/\{\{ folderName \}\}/g) || []).length, 1);
  assert.match(card, /<TooltipTrigger as-child>\s*<span class="ai-board-card-context-item">/);
  assert.match(card, /<TooltipContent[^>]*>\{\{ card\.session\.cwd \|\| t\("sessions\.board\.unknownPath"\) \}\}<\/TooltipContent>/);
  assert.match(dock, /<TooltipTrigger as-child>[\s\S]*class="ai-board-floating-context-item"/);
  assert.match(dock, /<TooltipContent[^>]*>\{\{ card\.session\.cwd \|\| t\("sessions\.board\.unknownPath"\) \}\}<\/TooltipContent>/);
  assert.match(board, /:global\(\.ai-session-path-tooltip\)\s*\{[^}]*background: var\(--surface-overlay\) !important;[^}]*font-size: 11px;/s);
  assert.match(card, /\.ai-board-card-context\s*\{[^}]*display: flex;[^}]*align-items: center;[^}]*font-size: 13px;[^}]*font-weight: 400;/s);
  assert.match(card, /\.ai-board-card-context-item\s*\{[^}]*display: inline-flex;[^}]*gap: 5px;/s);
  assert.doesNotMatch(card, /\.ai-board-card-headline\s*\{[^}]*padding-right:/s);
  assert.match(dock, /\.ai-board-floating-context\s*\{[^}]*display: flex;[^}]*align-items: center;[^}]*font-size: 13px;[^}]*font-weight: 400;/s);
  assert.match(dock, /\.ai-board-floating-context-item\s*\{[^}]*display: inline-flex;[^}]*gap: 5px;/s);
  assert.match(board, /\.ai-board-grid-group-label\s*\{[^}]*font-weight: 500;/s);
  assert.match(board, /\.ai-board-grid-group-workspace\s*\{[^}]*align-items: center;/s);
  assert.match(board, /\.ai-board-grid-group-workspace b\s*\{[^}]*font-weight: 500;/s);
});

test("reselecting the selected AI session card restores collapsed details", () => {
  assert.match(board, /function selectCard\(key: string\) \{[\s\S]*?if \(selectedCardKey\.value === key \|\| detailMode\.value === "minimized"\) \{\s*detailMode\.value = "expanded";/);
  assert.match(board, /function closeBoardOverlays\(event: MouseEvent\) \{\s*if \(props\.dockOnly\) return;\s*if \(detailMode\.value === "minimized"\) return;/);
});

test("selecting an AI board conversation focuses its floating composer without dock-only auto binding stealing focus", () => {
  assert.match(board, /function selectCard\(key: string\)[\s\S]*selectedCardKey\.value = key;[\s\S]*floatingDockEl\.value\?\.focusComposer\(\)/);
  assert.match(board, /watch\(\(\) => selectedCard\.value\?\.session\.id,[\s\S]*if \(sessionId && !props\.dockOnly\) void nextTick\(\(\) => floatingDockEl\.value\?\.focusComposer\(\)\);/);
});

test("ai session board card markdown previews remove paragraph margins", () => {
  assert.match(card, /\.ai-board-question :deep\(p\),\s*\.ai-board-message :deep\(p\)\s*\{\s*margin: 0;/s);
  assert.doesNotMatch(card, /\.ai-board-question\s*\{[^}]*font-weight:\s*800;/s);
});

test("ai session board cards replace the metadata footer with floating navigation", () => {
  assert.doesNotMatch(card, /aiSessionContext/);
  assert.doesNotMatch(card, /ai-board-card-meta/);
  assert.match(card, /grid-template-rows: max-content minmax\(0, 1fr\);/);
  assert.match(card, /\.ai-board-content\s*\{[^}]*padding: 0 14px;/s);
  assert.match(card, /\.ai-board-preview-field-assistant\s*\{[^}]*padding: 10px 14px 0;/s);
  assert.match(card, /\.ai-board-turn-nav\s*\{[^}]*position: absolute;[^}]*right: 10px;[^}]*bottom: 8px;/s);
});

test("waiting approval actions float at the bottom left independently from card tools", () => {
  assert.match(card, /<\/div>\s*<AiSessionToolActivity[\s\S]*?\/>\s*<span v-if="approvalDecisions\.length" class="ai-board-approval-actions">\s*<button/s);
  assert.doesNotMatch(card, /<div class="ai-board-card-tools"[^>]*>[\s\S]*?<span v-if="approvalDecisions\.length"/);
  assert.match(card, /\.ai-board-approval-actions\s*\{[^}]*position: absolute;[^}]*bottom: 8px;[^}]*left: 14px;/s);
  assert.match(board, /return aiSessionApprovalDecisions\(session, instance\.capabilities\?\.features\)\.length > 0/);
  assert.doesNotMatch(board, /actions\?\.approval(?!Request)/);
  assert.match(board, /resolveAiSessionApproval\(card\.instance\.id, card\.session\.id, decision, card\.session\.actions\?\.approvalRequest\?\.id\)/);
});

test("ai session board card previews do not open an expanded overlay", () => {
  assert.doesNotMatch(card, /expandedKind|data-ai-preview-trigger|handlePreviewClick|cursor: zoom-in/);
});

test("AI session and board cards auto-scroll only the assistant preview after the pointer becomes idle", () => {
  assert.match(card, /v-ai-session-card-auto-scroll="\{ target: '\.ai-board-preview-field-assistant', revision: promptIndex \}"/);
  assert.match(panel, /v-ai-session-card-auto-scroll="\{ target: '\.session-ai-preview-field-assistant', revision:/);
  assert.match(autoScroll, /const HOVER_DELAY_MS = 1000;/);
  assert.match(autoScroll, /const WHEEL_RESUME_DELAY_MS = 1000;/);
  assert.match(autoScroll, /this\.target\?\.addEventListener\("pointermove", this\.handlePointerMove\)/);
  assert.match(autoScroll, /handlePointerMove[\s\S]*this\.idleActive = false;[\s\S]*this\.stop\(\);[\s\S]*this\.scheduleStart\(HOVER_DELAY_MS\);/);
  assert.match(autoScroll, /this\.target\?\.addEventListener\("wheel", this\.handleWheel, \{ passive: false \}\)/);
  assert.doesNotMatch(autoScroll, /this\.root\.addEventListener\("(?:pointer|wheel)/);
  assert.match(autoScroll, /handleWheel[\s\S]*!this\.idleActive[\s\S]*return;/);
  assert.match(autoScroll, /setTimeout[\s\S]*activateIdleScroll\(\)/);
  assert.match(autoScroll, /this\.resumeTimer = window\.setTimeout[\s\S]*WHEEL_RESUME_DELAY_MS/);
  assert.match(card, /\.ai-board-preview-field-assistant\s*\{[^}]*overflow-y: hidden;[^}]*scrollbar-width: none;/s);
  assert.match(panelStyles, /\.session-ai-preview-field-assistant\s*\{[^}]*overflow-y: hidden;[^}]*scrollbar-width: none;/s);
  assert.doesNotMatch(card, /v-ai-session-card-auto-scroll="\{ target: '\.ai-board-preview-field-user'/);
  assert.doesNotMatch(panel, /v-ai-session-card-auto-scroll="\{ target: '\.session-ai-preview-field-user'/);
});

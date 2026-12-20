import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { dockWidthChange, nearestDockPosition, readDockPosition } from "../src/apps/control-plane/ai-board/aiBoardDockPosition.ts";
import { floatingPanelFrames } from "../src/apps/control-plane/floatingPanelMotion.ts";

const navigator = fs.readFileSync(new URL("../src/components/ai-session/AiSessionTurnNavigator.vue", import.meta.url), "utf8");
const panel = fs.readFileSync(new URL("../src/apps/control-plane/instance-detail/AiSessionPanel.vue", import.meta.url), "utf8");
const panelCss = fs.readFileSync(new URL("../src/apps/control-plane/instance-detail/AiSessionPanel.css", import.meta.url), "utf8");
const floatingDock = ["AiSessionFloatingDock", "FloatingDockFrame"].map((name) => fs.readFileSync(new URL(`../src/apps/control-plane/ai-board/${name}.vue`, import.meta.url), "utf8")).join("\n");
const compactPrompt = fs.readFileSync(new URL("../src/components/ai-session/AiSessionCompactPrompt.vue", import.meta.url), "utf8");
const userMessageBlock = fs.readFileSync(new URL("../src/components/ai-session/AiSessionUserMessageBlock.vue", import.meta.url), "utf8");
const board = fs.readFileSync(new URL("../src/apps/control-plane/ai-board/AiSessionBoardView.vue", import.meta.url), "utf8");
const conversation = fs.readFileSync(new URL("../src/components/ai-session/AiSessionConversationContent.vue", import.meta.url), "utf8");
const runningTurnCapsule = fs.readFileSync(new URL("../src/components/ai-session/AiSessionRunningTurnCapsule.vue", import.meta.url), "utf8");
const displayHelpers = fs.readFileSync(new URL("../src/apps/control-plane/useInstanceSessions.ts", import.meta.url), "utf8");
const repositoryEnvironment = fs.readFileSync(new URL("../src/apps/control-plane/instance-detail/RepositoryEnvironment.vue", import.meta.url), "utf8");

test("AI session details expose compact message navigation without a visible label", () => {
  assert.match(navigator, /<small>\{\{ index \+ 1 \}\} \/ \{\{ count \}\}<\/small>/);
  assert.doesNotMatch(navigator, />\s*Turn\b/i);
  assert.match(panel, /<AiSessionTurnNavigator[\s\S]*?:count="promptCount\(selectedSession\)"[\s\S]*?@previous="previousPrompt\(selectedSession\)"[\s\S]*?@next="nextPrompt\(selectedSession\)"/);
  assert.match(floatingDock, /<AiSessionTurnNavigator[\s\S]*?:count="promptCount"[\s\S]*?@previous="\$emit\('previousPrompt'\)"[\s\S]*?@next="\$emit\('nextPrompt'\)"/);
});

test("AI session turn navigation keeps accessible labels without redundant tooltips", () => {
  assert.match(navigator, /<button type="button" :aria-label="previousLabel \|\| t\('sessions\.actions\.previousMessage'/);
  assert.match(navigator, /<button type="button" :aria-label="nextLabel \|\| t\('sessions\.actions\.nextMessage'/);
  assert.doesNotMatch(navigator, /Tooltip/);
  assert.match(repositoryEnvironment, /<TooltipContent side="bottom"[^>]*>\{\{ triggerLabel \}\}/);
});

test("turn navigation stays in the sticky top-right actions before Environment", () => {
  const detailActions = panel.indexOf('ref="detailActionsEl"');
  const panelNavigator = panel.indexOf("<AiSessionTurnNavigator", detailActions);
  const environment = panel.indexOf("<RepositoryEnvironment", panelNavigator);
  const detailHeader = panel.indexOf('ref="detailHeaderEl"');
  assert.ok(detailActions >= 0);
  assert.ok(panelNavigator > detailActions);
  assert.ok(environment > panelNavigator);
  assert.ok(detailHeader > environment);
  assert.equal((panel.match(/<AiSessionTurnNavigator/g) || []).length, 1);
  assert.match(panel, /class="session-ai-detail-fixed-actions session-ai-detail-head-actions">[\s\S]*?<AiSessionTurnNavigator[\s\S]*?<template v-if="!detailHeadActionsInMenu">[\s\S]*?<RepositoryEnvironment/);
  assert.match(panelCss, /\.session-ai-detail-fixed-actions \{[\s\S]*?position: sticky;[\s\S]*?top: 0;[\s\S]*?justify-self: end;/);
  assert.doesNotMatch(panel, /session-ai-timeline-sticky-turn-navigator|has-turn-navigation/);
  assert.match(floatingDock, /class="ai-board-floating-head-actions" @pointerdown\.stop>\s*<slot name="actions"/);
  assert.match(floatingDock, /<template #actions>\s*<AiSessionTurnNavigator[\s\S]*?<CircleHelp/);
  assert.doesNotMatch(floatingDock, /ai-board-floating-turn-navigator|has-turn-navigator/);
  assert.equal((floatingDock.match(/<AiSessionTurnNavigator/g) || []).length, 1);
});

test("detail navigators reserve a stable latest-turn action", () => {
  assert.match(navigator, /v-if="stableLatest \|\| latestVisible"[\s\S]*class="ai-session-turn-navigator__latest"[\s\S]*:disabled="!latestVisible"/);
  assert.match(navigator, /stableLatest\?: boolean/);
  assert.match(navigator, /const latestText = computed\(\(\) => props\.latestLabel \|\| t\("sessions\.panel\.backLatestTurn"\)\)/);
  assert.match(navigator, /<SkipForward :size="13" \/>/);
  assert.match(navigator, /@click="\$emit\('latest'\)"/);
  assert.match(navigator, /\.ai-session-turn-navigator \{[\s\S]*?overflow: hidden;[\s\S]*?transform: translateX\(calc\(-50% \+ var\(--ai-session-turn-latest-offset, 0px\)\)\);/);
  assert.match(navigator, /\.ai-session-turn-navigator__controls \{[\s\S]*?display: inline-flex;/);
  assert.match(navigator, /button\.ai-session-turn-navigator__latest \{[\s\S]*?display: inline-flex;[\s\S]*?border-left: 1px solid var\(--line-subtle\);[\s\S]*?border-radius: 0;/);
  assert.match(navigator, /button\.ai-session-turn-navigator__latest \{[\s\S]*?background: var\(--brand-accent-soft\);[\s\S]*?color: var\(--brand-accent\);/);
  assert.match(navigator, /data-tone="panel"\] button\.ai-session-turn-navigator__latest \{[\s\S]*?background: transparent;[\s\S]*?color: inherit;/);
  assert.match(navigator, /data-tone="board"\] button\.ai-session-turn-navigator__latest \{[\s\S]*?background: var\(--ai-board-turn-hover-bg\);[\s\S]*?color: var\(--ai-board-active-text, var\(--brand-accent\)\);/);
  assert.match(navigator, /latestWidth\.value \/ 2/);
  assert.match(navigator, /new ResizeObserver\(\(\) => \{\s*latestWidth\.value = latestEl\.value\?\.getBoundingClientRect\(\)\.width/);
  assert.doesNotMatch(navigator, /latestWidth\.value = entry\?\.contentRect\.width/);
  assert.match(panel, /:latest-label="t\('sessions\.panel\.backLatestTurn'\)"[\s\S]*?@latest="backToLatestPrompt\(selectedSession\)"/);
  assert.match(panel, /<AiSessionTurnNavigator[\s\S]*?stable-latest/);
  assert.match(panel, /function backToLatestPrompt\(session: AiSessionSummary\) \{\s*void setPromptIndex\(session, latestPromptIndex\(session\)\);/);
  assert.match(floatingDock, /:latest-label="t\('sessions\.panel\.backLatestTurn'\)"[\s\S]*?@latest="\$emit\('latestPrompt'\)"/);
  assert.match(floatingDock, /<AiSessionTurnNavigator[\s\S]*?stable-latest/);
  assert.match(board, /@latest-prompt="backToLatestPrompt\(selectedCard\)"/);
  assert.match(board, /function backToLatestPrompt\(card: AiBoardCard\) \{\s*void setPromptIndex\(card, promptCount\(card\.session\) - 1\);/);
});

test("compact detail supports Ctrl-wheel turn navigation with a centered page overlay", () => {
  assert.match(panel, /@wheel\.capture="handleCompactTurnWheel"/);
  assert.match(panel, /v-if="compactTurnNavigationActive && effectiveTimelineViewMode === 'compact' && promptCount\(selectedSession\) > 1"/);
  assert.match(panel, /class="session-ai-compact-turn-overlay"[\s\S]*?\{\{ promptIndexFor\(selectedSession\) \+ 1 \}\}\/\{\{ promptCount\(selectedSession\) \}\}/);
  assert.match(panel, /function handleCompactTurnWheel\(event: WheelEvent\)[\s\S]*?event\.ctrlKey[\s\S]*?event\.preventDefault\(\)[\s\S]*?compactTurnWheelDelta[\s\S]*?setPromptIndex\(session, promptIndexFor\(session\) \+ direction\)/);
  assert.match(panel, /window\.addEventListener\("keydown", handleCompactTurnModifierDown\)[\s\S]*?window\.addEventListener\("keyup", handleCompactTurnModifierUp\)[\s\S]*?window\.addEventListener\("blur", deactivateCompactTurnNavigation\)/);
  assert.match(panel, /window\.removeEventListener\("keydown", handleCompactTurnModifierDown\)[\s\S]*?window\.removeEventListener\("keyup", handleCompactTurnModifierUp\)[\s\S]*?window\.removeEventListener\("blur", deactivateCompactTurnNavigation\)/);
  assert.match(panelCss, /\.session-ai-compact-turn-overlay \{[\s\S]*?position: absolute;[\s\S]*?top: 50%;[\s\S]*?left: 50%;[\s\S]*?min-width: 96px;[\s\S]*?border-radius: 8px;[\s\S]*?font-size: 24px;/);
});

test("all viewport sizes share one compact detail actions menu", () => {
  assert.doesNotMatch(panel, /compactDetailActions/);
  assert.match(panel, /compactAiSessionLayout = useMediaQuery\("\(max-width: 920px\)"\)/);
  assert.match(panel, /v-if="!detailHeadActionsInMenu"[\s\S]*?trigger-appearance="detail"[\s\S]*?sessions\.detail\.sessionDetails/);
  assert.match(panel, /<DropdownMenu :modal="false"[^>]*>[\s\S]*?<MoreHorizontal[\s\S]*?trigger-appearance="menu"/);
  assert.match(panel, /v-if="supportsAiSessionTimeline"[\s\S]*?<ToggleGroup[\s\S]*?class="session-ai-detail-actions-view-mode"[\s\S]*?:model-value="effectiveTimelineViewMode"[\s\S]*?value="compact"[\s\S]*?value="full"/);
  assert.match(panel, /<RepositoryEnvironment[\s\S]*?v-if="detailHeadActionsInMenu"[\s\S]*?trigger-appearance="menu"/);
  assert.match(panel, /<DropdownMenuSub v-if="detailHeadActionsInMenu">/);
  assert.match(panel, /@interact-outside="keepCompactActionsMenuOpenForRepository"/);
  assert.match(panel, /target\.closest\("\.repository-environment-popover"\)[\s\S]*?event\.preventDefault\(\)/);
  for (const action of ["openApp", "continueFromTurn", "closeSession"]) {
    assert.match(panel, new RegExp(`session-ai-detail-actions-menu-item[\\s\\S]*?sessions\\.actions\\.${action}`));
  }
});

test("conversation width options use one icon row with tooltip-only labels", () => {
  assert.match(panel, /<ToggleGroup[\s\S]*?class="session-ai-detail-actions-width-mode"[\s\S]*?:model-value="conversationWidth"[\s\S]*?value="full"[\s\S]*?value="bounded"/);
  assert.match(panel, /<ToggleGroupItem[\s\S]*?value="full"[\s\S]*?:data-selected="conversationWidth === 'full' \? 'true' : undefined"[\s\S]*?<rect[\s\S]*?<\/ToggleGroupItem>/);
  assert.match(panel, /<ToggleGroupItem[\s\S]*?value="bounded"[\s\S]*?:data-selected="conversationWidth === 'bounded' \? 'true' : undefined"[\s\S]*?<rect[\s\S]*?<\/ToggleGroupItem>/);
  assert.match(panel, /value="full"[\s\S]*?<TooltipContent[^>]*>\{\{ t\("sessions\.detail\.conversationWidth\.full"\) \}\}/);
  assert.match(panel, /value="bounded"[\s\S]*?<TooltipContent[^>]*>\{\{ t\("sessions\.detail\.conversationWidth\.bounded"\) \}\}/);
  assert.match(panel, /<TooltipContent side="top"[^>]*>\{\{ t\("sessions\.detail\.conversationWidth\.full"\) \}\}/);
  assert.match(panel, /<TooltipContent side="top"[^>]*>\{\{ t\("sessions\.detail\.conversationWidth\.bounded"\) \}\}/);
  assert.doesNotMatch(panel, /DropdownMenuLabel>\{\{ t\("sessions\.detail\.conversationWidth\.label"\)/);
  assert.doesNotMatch(panel, /<DropdownMenuRadioItem[^>]*value="(?:full|bounded)"/);
  assert.match(panelCss, /:global\(\.session-ai-detail-actions-width-mode\) \{[\s\S]*?display: flex;[\s\S]*?height: 28px;[\s\S]*?gap: 2px;/);
  assert.match(panelCss, /:global\(\.session-ai-detail-actions-width-mode button\[data-selected="true"\]\)/);
});

test("AI session details render messages without redundant section titles", () => {
  assert.match(panel, /<AiSessionCompactPrompt[\s\S]*?:content="displayedPromptSnapshot\.content"/);
  assert.match(panel, /<AiSessionConversationContent/);
  assert.match(floatingDock, /<AiSessionCompactPrompt[\s\S]*?:content="detailState === 'ready' \? displayAiSessionTitle/);
  assert.match(floatingDock, /<AiSessionConversationContent/);
  assert.match(compactPrompt, /<AiSessionUserMessageBlock\s+v-if="firstMessage"/);
  assert.match(compactPrompt, /v-for="message in middleAdjustments"/);
  assert.match(compactPrompt, /v-if="lastAdjustment"/);
  assert.match(userMessageBlock, /<AiSessionUserMessageContent\s+v-if="message\.text\.trim\(\) \|\| message\.trigger"\s+:content="message\.text"\s+:mentions="message\.mentions"\s+:trigger="message\.trigger"\s+:code-tools="codeTools"\s+:open-path="openPath"\s+:reference-action="referenceAction"/);
  assert.match(conversation, /<AiSessionResult[\s\S]*?:response-content="detailState === 'ready' \? compactResponseContent : ''"/);
  assert.match(conversation, /compactResponseContent = computed\(\(\) => displayAiSessionResponse/);
  for (const detail of [panel, floatingDock]) assert.doesNotMatch(detail, /message-section-title|response-section-title/);
});

test("AI session errors render as a semantic block outside assistant responses", () => {
  assert.match(conversation, /v-if="showSessionError" class="ai-session-conversation-error" role="alert"/);
  assert.match(conversation, /session\.error \|\| t\("sessions\.detail\.noErrorDetail"\)/);
  assert.match(conversation, /props\.session\.status === "failed"[\s\S]*?props\.mode === "full"[\s\S]*?props\.promptIndex >= props\.promptCount - 1/);
  assert.match(conversation, /\.ai-session-conversation-error \{[\s\S]*?background: var\(--status-danger-bg\);[\s\S]*?border: 1px solid var\(--status-danger-border\);/);
  assert.match(displayHelpers, /if \(session\.error\) \{\s*return includeProgress \? session\.error : "";/);
});

test("details count retained turns while cards consume bounded summary counts", () => {
  assert.match(panel, /const conversation = selectedConversationSession\.value\?\.id === session\.id[\s\S]*?conversation\.turns \? aiSessionTurns\(conversation\)\.length : conversation\.turnCount \?\? 0;/);
  assert.match(board, /return session\.turnCount \?\? aiSessionTurns\(session\)\.length;/);
  assert.match(displayHelpers, /const turns = aiSessionDisplayTurns\(session\);[\s\S]*?const turn = turns\[index\];[\s\S]*?const turnPrompt = aiSessionTurnDisplayPrompt\(turn\);[\s\S]*?if \(turn\?\.contextCompactions\?\.length\) return "\/compact";[\s\S]*?return session\.userPrompt\?\.trim\(\) \|\| "";/);
});

test("compact Turn navigation loads the target body before committing selection", () => {
  assert.match(panel, /async function setPromptIndex[\s\S]*?await loadSelectedSessionTurn\(targetTurn\.id\)[\s\S]*?promptIndexes\.value =/);
  assert.match(board, /async function setPromptIndex[\s\S]*?await loadSelectedCardTurn\(targetTurn\.id\)[\s\S]*?promptIndexes\.value =/);
  assert.match(panel, /watch\(selectedPromptCandidate, \(candidate\) => \{\s*if \(candidate\) retainedPromptSnapshot\.value = candidate;/);
  assert.match(panel, /const selectedPromptSnapshot = computed\(\(\) => \{[\s\S]*?snapshot\.turnId !== turn\.id/);
  assert.match(panel, /:content="displayedPromptSnapshot\.content"/);
  assert.match(floatingDock, /:content="detailState === 'ready' \? displayAiSessionTitle\(conversationSession, promptIndex, t\) : ''"/);
});

test("compact details surface the latest running turn above queue and goal controls", () => {
  assert.match(panel, /<AiSessionRunningTurnCapsule[\s\S]*?:prompt-count="promptCount\(selectedSession\)"[\s\S]*?:prompt-index="promptIndexFor\(selectedSession\)"[\s\S]*?:session="selectedConversationSession \|\| selectedSession"[\s\S]*?:timeline-mode="effectiveTimelineViewMode"[\s\S]*?@latest="backToLatestPrompt\(selectedSession\)"/);
  assert.match(floatingDock, /<AiSessionRunningTurnCapsule[\s\S]*?:prompt-count="promptCount"[\s\S]*?:prompt-index="promptIndex"[\s\S]*?:timeline-mode="timelineMode"[\s\S]*?@latest="\$emit\('latestPrompt'\)"/);
  const panelCapsule = panel.indexOf("<AiSessionRunningTurnCapsule");
  assert.ok(panelCapsule >= 0 && panelCapsule < panel.indexOf("<AiSessionQueue"));
  assert.ok(panelCapsule < panel.indexOf("<AiSessionGoalBadge"));
  const dockCapsule = floatingDock.indexOf("<AiSessionRunningTurnCapsule");
  assert.ok(dockCapsule >= 0 && dockCapsule < floatingDock.indexOf("<AiSessionQueue"));
  assert.ok(dockCapsule < floatingDock.indexOf("<AiSessionGoalBadge"));
  assert.match(runningTurnCapsule, /props\.timelineMode === "compact"[\s\S]*?props\.promptIndex < props\.promptCount - 1[\s\S]*?latestTurnRunning\.value/);
  assert.match(runningTurnCapsule, /latestTurn\.status === "running"/);
  assert.match(runningTurnCapsule, /aiSessionActivityText\(props\.session, t\)/);
  assert.match(runningTurnCapsule, /max-width: min\(calc\(100% - 40px\), 360px\)/);
  assert.match(runningTurnCapsule, /<AiSessionStatusIndicator[^>]*status="running"/);
  assert.match(runningTurnCapsule, /@click="\$emit\('latest'\)"/);
});

test("compact turn counter opens the complete turn list and jumps to the selected turn", () => {
  assert.match(navigator, /<DropdownMenu v-model:open="pickerOpen">/);
  assert.match(navigator, /data-testid="ai-session-turn-picker-trigger"/);
  assert.doesNotMatch(navigator, /DropdownMenuLabel|turnList/);
  assert.match(navigator, /v-model="turnQuery"[\s\S]*?sessions\.panel\.searchTurns/);
  assert.match(navigator, /const filteredMenuItems = computed[\s\S]*?\[item\.label, item\.subtitle\][\s\S]*?toLocaleLowerCase\(\)\.includes\(query\)/);
  assert.match(navigator, /!filteredMenuItems\.length[\s\S]*?sessions\.panel\.noMatchingTurns/);
  assert.match(navigator, /<ScrollArea ref="turnScrollEl" type="auto" :horizontal="false" class="ai-session-turn-menu__scroll">/);
  assert.match(navigator, /v-for="entry in filteredMenuItems"[\s\S]*?:key="entry\.item\.id"[\s\S]*?:data-current="entry\.index === index[\s\S]*?@select="\$emit\('select', entry\.index\)"/);
  assert.match(navigator, /watch\(pickerOpen, \(open\) => \{[\s\S]*?emit\("open"\);[\s\S]*?nextTick\(scheduleSelectedScroll\)/);
  assert.match(navigator, /function scheduleSelectedScroll[\s\S]*?\[0, 48, 160, 320\][\s\S]*?scrollSelectedIntoView\(0\)/);
  assert.match(navigator, /function scrollSelectedIntoView[\s\S]*?querySelector<HTMLElement>\('\[data-current="true"\]'\)[\s\S]*?viewport\.scrollTop/);
  assert.match(navigator, /\.ai-session-turn-menu__search-field\) \{[\s\S]*?display: flex[\s\S]*?gap: 6px/);
  assert.match(navigator, /\.ai-session-turn-menu__search-input\) \{[\s\S]*?min-width: 0[\s\S]*?width: auto/);
  assert.match(navigator, /\.ai-session-turn-menu__item:hover\),[\s\S]*?\.ai-session-turn-menu__item\[data-highlighted\][\s\S]*?background: var\(--surface-hover\)/);
  assert.match(displayHelpers, /export function aiSessionTurnMenuItems[\s\S]*?displayAiSessionTitle\(session, index, t\)[\s\S]*?const answer = \(turn\?\.summary \|\| turn\?\.lastMessage[\s\S]*?label: prompt \|\| t\("sessions\.panel\.turnNumber"[\s\S]*?subtitle: answer/);
  assert.match(panel, /:items="turnNavigatorItems\(selectedSession\)"[\s\S]*?@open="loadAllSelectedSessionTurns"[\s\S]*?@select="setPromptIndex\(selectedSession, \$event\)"/);
  assert.match(floatingDock, /:items="turnNavigatorItems"[\s\S]*?@open="\$emit\('loadTurnBodies'\)"[\s\S]*?@select="\$emit\('selectPrompt', \$event\)"/);
  assert.match(board, /@load-turn-bodies="loadAllSelectedCardTurns"[\s\S]*?@select-prompt="setPromptIndex\(selectedCard, \$event\)"/);
});

test("floating dock snaps to the nearest of three positions and breaks ties toward the center", () => {
  for (const travel of [100, 731.75]) {
    assert.equal(nearestDockPosition(0, travel), "left");
    assert.equal(nearestDockPosition(travel / 4 - 0.01, travel), "left");
    assert.equal(nearestDockPosition(travel / 4, travel), "center");
    assert.equal(nearestDockPosition(travel / 2, travel), "center");
    assert.equal(nearestDockPosition(travel * 0.75, travel), "center");
    assert.equal(nearestDockPosition(travel * 0.75 + 0.01, travel), "right");
    assert.equal(nearestDockPosition(travel, travel), "right");
  }
  assert.equal(nearestDockPosition(0, 0), "center");
});

test("floating dock restores only named positions and centers legacy size preferences", () => {
  for (const value of [undefined, null, 25, "unknown", {}, "center"]) assert.equal(readDockPosition(value), "center");
  for (const value of ["left", "right"]) assert.equal(readDockPosition(value), value);
});

test("floating dock restores the saved anchor before rendering its first frame", () => {
  assert.match(floatingDock, /onBeforeMount\(loadSavedSize\);/);
  assert.match(floatingDock, /onMounted\(\(\) => \{\s*clampCurrentSize\(\);/);
  assert.match(board, /<Transition name="ai-board-floating-dock-fade" type="animation">/);
  assert.match(board, /@media \(prefers-reduced-motion: no-preference\) \{\s*\.ai-board-floating-dock-fade-enter-active \{\s*animation: ai-board-dock-appear/);
  assert.match(board, /@keyframes ai-board-dock-appear \{\s*from \{ opacity: 0; translate: 0 \d+px; \}\s*to \{ opacity: 1; translate: 0 0; \}/);
});

test("resizing keeps the snapped edge fixed and grows symmetrically in the center", () => {
  assert.equal(dockWidthChange("center", "left", -35), 70);
  assert.equal(dockWidthChange("center", "right", 35), 70);
  assert.equal(dockWidthChange("left", "right", 35), 35);
  assert.equal(dockWidthChange("right", "left", 35), -35);
  for (const edge of ["left", "right"]) assert.equal(dockWidthChange(edge, edge, 35), 0);
});

test("floating details and composer share a bottom-anchored panel without remounting the scroll area", () => {
  assert.match(board, /\.ai-board-view \{[\s\S]*?height: 100%;[\s\S]*?min-height: 0;/);
  assert.match(floatingDock, /const DOCK_EDGE_GUTTER = 18;\s*const DOCK_HORIZONTAL_GUTTER = DOCK_EDGE_GUTTER \* 2;\s*const DOCK_VERTICAL_GUTTER = DOCK_EDGE_GUTTER \* 2;/);
  assert.match(floatingDock, /\.ai-board-floating-dock \{[\s\S]*?grid-template-rows: minmax\(0, 1fr\) auto;[\s\S]*?bottom: var\(--ai-board-floating-edge-gap, 18px\);[\s\S]*?width: min\(var\(--ai-board-floating-width, 760px\), calc\(100% - var\(--ai-board-floating-edge-gap, 18px\) \* 2\)\);/);
  assert.match(floatingDock, /--ai-board-floating-edge-gap": `\$\{DOCK_EDGE_GUTTER\}px`/);
  assert.match(floatingDock, /\[data-position="left"\] \{\s*left: var\(--ai-board-floating-edge-gap, 18px\);/);
  assert.match(floatingDock, /\[data-position="right"\] \{\s*left: calc\(100% - var\(--ai-board-floating-edge-gap, 18px\)\);/);
  assert.match(floatingDock, /\[data-mode="expanded"\] \{\s*height: var\(--ai-board-floating-height\)/);
  assert.match(floatingDock, /<ScrollArea class="ai-board-floating-scroll" :inert="collapsed">/);
  assert.doesNotMatch(floatingDock, /ai-board-floating-panel-fade|<button v-else[^>]+ai-board-floating-restore/);
  assert.match(floatingDock, /dockHeight\.value = parsed\.detailHeight \+ DEFAULT_COMPOSER_SPACE/);
  assert.match(floatingDock, /detailHeight: dockHeight\.value - DEFAULT_COMPOSER_SPACE/);
});

test("the collapsed dock only reveals its header for hover or keyboard and touch controls", () => {
  assert.equal((floatingDock.match(/<header class="ai-board-floating-head"/g) || []).length, 1);
  assert.match(floatingDock, /:aria-expanded="!collapsed"[\s\S]*?update:mode', collapsed \? 'expanded' : 'composer'/);
  assert.match(floatingDock, /props.mode === "composer" && \(headerHovered.value \|\| headerFocused.value\) \? "header" : props.mode/);
  assert.match(floatingDock, /:inert="mode === 'minimized'"/);
  assert.match(floatingDock, /@restore="\$emit\('update:mode', 'composer'\)"/);
  assert.match(floatingDock, /@pointerenter="previewHeader"[\s\S]*?@pointerleave="leaveDock"/);
  assert.match(floatingDock, /<template #before-actions>[\s\S]*?ai-board-floating-restore/);
  assert.match(floatingDock, /watch\(dockMode,[\s\S]*?foldMotion\?\.cancel\(\)[\s\S]*?prefers-reduced-motion: reduce[\s\S]*?dock\.animate\(/);
  assert.match(floatingDock, /function renderedDockRadius\(dock: HTMLElement, height: number\) \{\s*const radius = Number\.parseFloat\(getComputedStyle\(dock\)\.borderTopLeftRadius\);\s*return Number\.isFinite\(radius\) \? Math\.min\(radius, height \/ 2\) : 0;\s*\}/);
  assert.match(floatingDock, /const beforeRadius = renderedDockRadius\(dock, before\);[\s\S]*?const afterRadius = renderedDockRadius\(dock, after\);[\s\S]*?borderRadius: \[`\$\{beforeRadius\}px`, `\$\{afterRadius\}px`\]/);
});

test("composer focus expands the dock while pointer dismissal and marked focus targets collapse it", () => {
  assert.match(floatingDock, /const showsComposeQueue = computed\(\(\) => \(\s*!collapsed\.value\s*&& \(props\.timelineMode === "full" \|\| queuePlacement\.value === "composer"\)\s*&& props\.conversationSession\.queue\.items\.length > 0\s*\)\);/);
  assert.match(floatingDock, /\.ai-board-floating-dock\[data-mode="composer"\]\s*\{\s*border-radius: 999px;\s*\}/);
  assert.match(floatingDock, /@focusin="handleDockFocusIn"[\s\S]*?@focusout="handleDockFocusOut"/);
  assert.doesNotMatch(floatingDock, /markDockPointerDown|DOCK_POINTER_FOCUS_GRACE_MS|lastDockPointerDownAt/);
  assert.match(floatingDock, /function handleDockFocusIn\(event: FocusEvent\) \{\s*if \(props\.mode !== "composer"\) return;\s*if \(targetElement\(event\.target\)\?\.closest\("\.ai-session-composer__input"\)\) \{\s*emit\("update:mode", "expanded"\);/);
  assert.match(floatingDock, /const DOCK_DISMISS_FOCUS_SELECTOR = "\[data-floating-dock-dismiss-focus\]";/);
  assert.match(floatingDock, /function isDockDismissFocusTarget\(target: EventTarget \| null\) \{\s*return Boolean\(targetElement\(target\)\?\.closest\(DOCK_DISMISS_FOCUS_SELECTOR\)\);\s*\}/);
  assert.match(floatingDock, /function handleDockFocusOut\(event: FocusEvent\) \{\s*if \(props\.mode !== "expanded"\) return;\s*if \(!isDockDismissFocusTarget\(event\.relatedTarget\)\) return;\s*emit\("update:mode", "composer"\);\s*\}/);
  assert.match(floatingDock, /DOCK_INTERACTION_OVERLAY_SELECTOR = \[[\s\S]*?"\[data-ai-session-composer-overlay\]"[\s\S]*?"\.ai-session-model-menu"[\s\S]*?"\.ai-session-permission-menu"[\s\S]*?"\.ai-session-composer-options"[\s\S]*?"\.ai-session-image-preview"/);
  assert.match(floatingDock, /useEventListener\(document, "pointerdown", handleDocumentPointerDown, \{ capture: true \}\);/);
  assert.match(floatingDock, /function handleDocumentPointerDown\(event: PointerEvent\) \{\s*if \(props\.mode !== "expanded" \|\| isDockInteractionTarget\(event\.target\)\) return;\s*emit\("update:mode", "composer"\);/);
});

test("floating queues and goals only render while the detail is expanded", () => {
  assert.match(floatingDock, /const showsComposeQueue = computed\(\(\) => \(\s*!collapsed\.value\s*&& \(props\.timelineMode === "full" \|\| queuePlacement\.value === "composer"\)\s*&& props\.conversationSession\.queue\.items\.length > 0\s*\)\);/);
  assert.match(floatingDock, /<AiSessionGoalBadge\s+v-if="!collapsed && card\.session\.goal"/);
  assert.doesNotMatch(floatingDock, /data-stacked-content|hasStackedComposeContent/);
  assert.match(floatingDock, /\.ai-board-floating-compose-queue\s*\{\s*z-index: 0;\s*margin: 0 28px -1px;\s*\}/);
});

test("a floating panel at any snap position shrinks along an arc into the titlebar button", () => {
  const target = { left: 838, top: 6.5, width: 30, height: 30 };
  for (const left of [24, 495, 966]) {
    const panel = { left, top: 816, width: 492, height: 91 };
    const frames = floatingPanelFrames(panel, target).map((frame) => frame.shell);
    assert.equal(frames[0].transform, `translate3d(${left}px, 816px, 0)`);
    assert.equal(frames[0].width, "492px");
    assert.equal(frames.at(-1).transform, "translate3d(838px, 6.5px, 0)");
    assert.equal(frames.at(-1).width, "30px");
    assert.equal(frames.at(-1).height, "30px");
    const middle = frames.find((frame) => frame.offset === 0.5);
    const [middleLeft, middleTop] = middle.transform.slice("translate3d(".length).split(",").map(parseFloat);
    const center = middleLeft + parseFloat(middle.width) / 2;
    const travel = (861.5 - middleTop - parseFloat(middle.height) / 2) / (861.5 - 21.5);
    const straight = left + 246 + (853 - left - 246) * travel;
    assert.ok(Math.abs(center - straight) > 60);
    assert.ok(travel > 0.3 && travel < 0.45);
    assert.ok(parseFloat(middle.width) > 200);
    assert.match(middle.transform, /perspective\(.+rotateX\(.+skewX\(/);
    for (const [index, frame] of frames.entries()) {
      if (index === 0) continue;
      assert.ok(parseFloat(frame.width) < parseFloat(frames[index - 1].width));
      assert.ok(parseFloat(frame.height) < parseFloat(frames[index - 1].height));
    }
  }
});

test("restoring the composer reveals live content along the shell trajectory before landing", () => {
  const target = { left: 828.48, top: 6.5, width: 30, height: 30 };
  for (const [left, shift] of [[24, 0], [495, -246], [966, -492]]) {
    const bounds = { left, top: 786.7, width: 492, height: 80.3 };
    const anchor = `matrix(1, 0, 0, 1, ${shift}, 0)`;
    const frames = floatingPanelFrames(bounds, target, anchor).reverse();
    assert.equal(frames[0].panel.opacity, 0);
    assert.ok(frames[16].panel.opacity > 0.3);
    assert.equal(frames[24].panel.opacity, 1);
    assert.equal(frames.at(-1).panel.transform, `${anchor} translate3d(0px, 0px, 0) scale(1, 1)`);
    for (const [index, { panel, shell }] of frames.entries()) {
      assert.ok(panel.transform.startsWith(anchor));
      if (index) assert.ok(panel.opacity >= frames[index - 1].panel.opacity);
      if (!panel.opacity) continue;
      assert.equal(panel.opacity + shell.opacity, 1);
      const [deltaX, deltaY] = panel.transform.split("translate3d(")[1].split(",").map(parseFloat);
      const [scaleX, scaleY] = panel.transform.split("scale(")[1].split(",").map(parseFloat);
      const [shellLeft, shellTop] = shell.transform.slice("translate3d(".length).split(",").map(parseFloat);
      assert.ok(Math.abs(bounds.left + deltaX + bounds.width * (1 - scaleX) / 2 - shellLeft) < 0.001);
      assert.ok(Math.abs(bounds.top + deltaY + bounds.height * (1 - scaleY) / 2 - shellTop) < 0.001);
    }
  }
});

test("running turn capsule floats above the composer stack without contributing to its height", () => {
  assert.match(runningTurnCapsule, /\.ai-session-running-capsule \{[\s\S]*?position: absolute;[\s\S]*?bottom: calc\(100% \+ 16px\);[\s\S]*?width: max-content;[\s\S]*?margin: 0 auto;/);
  assert.doesNotMatch(runningTurnCapsule, /margin: 0 auto 16px;/);
  assert.match(floatingDock, /\.ai-board-floating-compose-stack \{[\s\S]*?position: relative;[\s\S]*?display: grid;/);
});

test("AI session prompt state exists before the timeline's immediate watcher", () => {
  const promptState = panel.indexOf("const promptIndexes = ref");
  const timelinePresentation = panel.indexOf("useAiSessionTimelinePresentation({");
  assert.ok(promptState >= 0);
  assert.ok(timelinePresentation >= 0);
  assert.ok(promptState < timelinePresentation);
});

test("current approval summary remains visible while navigating messages", () => {
  const explicitSelection = displayHelpers.indexOf("if (turns.length && promptIndex !== undefined)");
  const currentApproval = displayHelpers.indexOf('if (session.status === "waiting" && session.phase === "approval"');
  assert.ok(currentApproval >= 0);
  assert.ok(explicitSelection > currentApproval);
});

test("waiting approval state is the only source for approval actions", () => {
  for (const detail of [panel, floatingDock]) {
    assert.doesNotMatch(detail, /actions\?\.approval(?!Request)/);
  }
});

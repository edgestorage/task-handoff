import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

const conversation = fs.readFileSync(new URL("../src/components/ai-session/AiSessionConversationContent.vue", import.meta.url), "utf8");
const stickyContext = fs.readFileSync(new URL("../src/components/ai-session/AiSessionStickyContext.vue", import.meta.url), "utf8");
const panel = fs.readFileSync(new URL("../src/apps/control-plane/instance-detail/AiSessionPanel.vue", import.meta.url), "utf8");
const panelCss = fs.readFileSync(new URL("../src/apps/control-plane/instance-detail/AiSessionPanel.css", import.meta.url), "utf8");
const promptTransition = fs.readFileSync(new URL("../src/components/ai-session/AiSessionPromptTransition.vue", import.meta.url), "utf8");
const board = fs.readFileSync(new URL("../src/apps/control-plane/ai-board/AiSessionBoardView.vue", import.meta.url), "utf8");
const dock = fs.readFileSync(new URL("../src/apps/control-plane/ai-board/AiSessionFloatingDock.vue", import.meta.url), "utf8");
const projection = fs.readFileSync(new URL("../src/apps/control-plane/useAiSessionConversationProjection.ts", import.meta.url), "utf8");

test("AI Session detail does not render the list summary projection as conversation content", () => {
  assert.match(conversation, /class="ai-session-conversation-stage" :data-state="detailState"/);
  assert.match(conversation, /<Transition[\s\S]*?appear[\s\S]*?:css="false"[\s\S]*?@before-enter="beginSessionLayerEnter"[\s\S]*?@enter="enterSessionLayer"[\s\S]*?@after-enter="finishConversationTransition"/);
  assert.match(conversation, /@before-leave="beginSessionLayerLeave"[\s\S]*?@leave="leaveSessionLayer"[\s\S]*?@after-leave="finishConversationTransition"[\s\S]*?@leave-cancelled="cancelSessionLayerLeave"/);
  assert.doesNotMatch(conversation, /mode="out-in"/);
  assert.match(conversation, /\.ai-session-message-fade-enter-active,[\s\S]*?\.ai-session-message-fade-leave-active[\s\S]*?transition: opacity 180ms ease/);
  assert.match(conversation, /\.ai-session-message-fade-enter-from,[\s\S]*?\.ai-session-message-fade-leave-to[\s\S]*?opacity: 0/);
  assert.match(conversation, /v-if="mode === 'full'"/);
  assert.match(conversation, /detailState\?: AiSessionDetailState/);
  assert.match(conversation, /:key="`session:\$\{session\.id\}`" class="ai-session-conversation-layer"/);
  assert.doesNotMatch(conversation, /:key="[^\n]*detailState/);
  assert.doesNotMatch(conversation, /:key="[^\n]*(?:detailRevision|turnsRevision)/);
  assert.match(conversation, /class="ai-session-conversation-content-layer"/);
  assert.match(conversation, /:response-content="detailState === 'ready' \? compactResponseContent : ''"/);
  assert.match(conversation, /class="ai-session-conversation-detail-skeleton"/);
  assert.match(conversation, /ai-session-conversation-detail-reveal 120ms ease 250ms forwards/);
  assert.match(conversation, /prefers-reduced-motion: reduce/);
  assert.doesNotMatch(conversation, /translate(?:3d|X|Y)?\(/);
  assert.match(panel, /:detail-state="selectedSessionContentState"/);
  assert.match(panel, /@transitioning-change="setDetailConversationTransitioning"/);
  assert.match(panel, /detailScrollLayoutPending \|\| detailTransitioning\.value/);
  assert.match(panel, /return detailScrolled\.value && !detailTransitioning\.value/);
  const stickyRule = panelCss.match(/\.session-ai-timeline-sticky-prompt \{([^}]*)\}/);
  assert.ok(stickyRule);
  assert.doesNotMatch(stickyRule[1], /opacity:\s*0/);
  assert.match(panel, /<AiSessionPromptTransition[\s\S]*?:prompt-key="displayedPromptKey"[\s\S]*?@transitioning-change="setDetailPromptTransitioning"/);
  assert.match(panel, /v-if="displayedPromptSnapshot" ref="detailPromptSectionEl"/);
  assert.match(panel, /const displayedPromptKey = computed\(\(\) => \{[\s\S]*?`\$\{snapshot\.sessionId\}\\u0000\$\{snapshot\.turnId \|\| snapshot\.timestamp\}`/);
  assert.match(promptTransition, /const HEIGHT_DURATION_MS = 200;/);
  assert.match(promptTransition, /const OPACITY_DURATION_MS = 170;/);
  assert.match(promptTransition, /stage\.animate\(\s*\[\{ height:[\s\S]*?\{ height:/);
  assert.match(promptTransition, /content\.animate\(\s*\[\{ opacity: 0 \}, \{ opacity: 1 \}/);
  assert.match(promptTransition, /@media \(prefers-reduced-motion: reduce\)/);
  assert.doesNotMatch(panelCss, /session-ai-prompt-fade/);
  assert.match(board, /:detail-state="selectedCardContentState"/);
  assert.match(projection, /const hadRenderableContent = conversations\.hasRenderableProjection\(instanceId, summary\.id\) && boundaryReady/);
  assert.match(projection, /if \(!hadRenderableContent\) loadState\.value = "loading"/);
  assert.match(projection, /if \(next\[1\] !== previous\[1\]\) void refresh\(\{ detail: true \}\)/);
  assert.match(projection, /if \(next\[2\] !== previous\[2\]\) void refresh\(\{ index: true \}\)/);
  assert.match(dock, /:detail-state="detailState"/);
  assert.match(projection, /summary\?\.detailRevision,[\s\S]*?summary\?\.turnsRevision,[\s\S]*?summary\?\.latestTurnRef\?\.id/);
  assert.match(projection, /hasRenderableTurn\(instanceId, summary\.id, turnId\)/);
  assert.match(projection, /hasTurnBoundary\(instanceId, summary\)/);
  assert.match(projection, /const state = computed<"loading" \| "ready" \| "error">\(\(\) => \([\s\S]*?turnBoundaryReady\.value \? loadState\.value : "loading"/);
  assert.match(projection, /streamingMessages\.applyAuthoritativeTurnBody\(instanceId, currentSummary\.id, read\.body\.turn\)/);
  assert.match(panel, /hasRenderableSelectedSessionTurn\(turn\.id\) \? "ready" : "loading"/);
  assert.match(panel, /if \(!selectedSessionTurnBoundaryReady\.value\) return "loading"/);
  assert.match(board, /hasRenderableSelectedCardTurn\(turn\.id\) \? "ready" : "loading"/);
  for (const source of [panel, board]) assert.match(source, /useAiSessionConversationProjection/);
});

test("conversation content fades in when a new session resolves from loading", () => {
  assert.equal(conversation.match(/name="ai-session-message-fade"/g)?.length, 1);
  assert.match(conversation, /:css="false"[\s\S]*?@leave-cancelled="cancelSessionLayerLeave"[\s\S]*?<div v-if="detailState !== 'ready'" key="conversation-pending"/);
  assert.match(conversation, /v-else\s+key="conversation-ready"\s+class="ai-session-conversation-content-layer"\s+:class=/);
  assert.match(conversation, /'is-content-reveal-pending': !contentRevealed/);
  assert.match(conversation, /function startContentReveal\(\) \{[\s\S]*?requestAnimationFrame\(\(\) => \{\s*contentRevealFrame = requestAnimationFrame/);
  assert.match(conversation, /emit\("contentWillReveal"\);\s*contentRevealed\.value = true;/);
  assert.match(conversation, /function applySessionLayerCrossfade\(force = false\) \{[\s\S]*?if \(hasLeavingLayer && !sessionLayerContentReady && !force\) \{[\s\S]*?waitForSessionLayerCrossfade\(\);/);
  assert.match(conversation, /function markSessionLayerContentReady\(\) \{\s*sessionLayerContentReady = true;\s*clearSessionLayerReadyTimeout\(\);\s*scheduleSessionLayerCrossfade\(\);/);
  assert.match(conversation, /element\.animate\([\s\S]*?\[\{ opacity: [^\]]+\}, \{ opacity: targetOpacity \}\][\s\S]*?duration: SESSION_LAYER_FADE_DURATION_MS/);
  assert.match(conversation, /if \(prefersReducedMotion\(\) \|\| typeof element\.animate !== "function"\) \{/);
  assert.match(conversation, /watch\(\s*\[\(\) => props\.session\.id, \(\) => props\.detailState\] as const,\s*\(\) => startContentReveal\(\)/);
  assert.match(conversation, /\.ai-session-conversation-content-layer\.is-content-reveal-pending \{[\s\S]*?opacity: 0;/);
  assert.match(conversation, /\.ai-session-conversation-layer \{[\s\S]*?display: grid;[\s\S]*?grid-area: 1 \/ 1;/);
  assert.match(conversation, /\.ai-session-conversation-layer > \* \{[\s\S]*?grid-area: 1 \/ 1;[\s\S]*?align-self: start;/);
});

test("compact session switches start at the top while conversation mode follows the latest content", () => {
  assert.match(panel, /@content-will-reveal="applyDetailSessionStartPositionBeforeReveal"/);
  assert.match(panel, /function applyDetailSessionStartPositionBeforeReveal\(\) \{\s*applyPendingDetailSessionStartPosition\(true\);\s*\}/);
  assert.match(panel, /function applyPendingDetailSessionStartPosition\(ignoreTransition: boolean\) \{[\s\S]*?if \(!viewport \|\| !detailStartScrollPending \|\| detailScrollLayoutPending\) return;[\s\S]*?if \(detailTransitioning\.value && !ignoreTransition\) return;[\s\S]*?if \(effectiveTimelineViewMode\.value === "full"\) \{\s*scrollFollow\?\.jumpLatest\(\);\s*\} else \{\s*scrollFollow\?\.stopFollowing\(\);\s*viewport\.scrollTop = 0;\s*\}/);
  assert.match(panel, /function applyDetailTransitionState\(transitioning: boolean\) \{[\s\S]*?if \(detailTransitioning\.value \|\| detailScrollLayoutPending\) return;[\s\S]*?applyDetailSessionStartPosition\(\);/);
  assert.match(panel, /detailStartScrollPending = true;\s*detailScrollLayoutPending = true;/);
  assert.match(panel, /function commitDetailLayoutAnchor\(\) \{[\s\S]*?!userDetailLayoutGuard\.isActive\(\) && !detailScrollLayoutPending && !detailTransitioning\.value[\s\S]*?notifyContentResize\(\)/);
  assert.match(panel, /!userDetailLayoutGuard\.isActive\(\) && !detailScrollLayoutPending && !detailTransitioning\.value/);
  assert.match(panel, /v-if="detailCanScroll && !isFollowingLatest"/);
  assert.match(panel, /detailCanScroll\.value = Boolean\(viewport && viewport\.scrollHeight > viewport\.clientHeight \+ 1\)/);
});

test("sticky prompt context expands over the user message without changing its layout", () => {
  assert.equal(panel.match(/<AiSessionStickyContext/g)?.length, 1);
  assert.match(stickyContext, /<span class="ai-session-sticky-context-agent">[\s\S]*?<AiAgentIcon[\s\S]*?<span class="ai-session-sticky-context-details">/);
  assert.equal(stickyContext.match(/<TooltipTrigger as-child>/g)?.length, 4);
  assert.match(stickyContext, /<TooltipContent[^>]*>\{\{ folderPath \}\}<\/TooltipContent>/);
  assert.match(stickyContext, /<TooltipContent[^>]*>\{\{ nodeName \}\}<\/TooltipContent>/);
  assert.equal(panel.match(/:instance-context-menu-enabled="Boolean\(instanceActionMenu\)"/g)?.length, 1);
  assert.equal(panel.match(/:folder-path="selectedSessionFolderPath"/g)?.length, 1);
  assert.equal(panel.match(/:node-name="selectedSessionNodeName"/g)?.length, 1);
  assert.match(stickyContext, /\.ai-session-sticky-context \{[\s\S]*?position: absolute;[\s\S]*?width: max-content;/);
  assert.match(stickyContext, /left: var\(--ai-session-sticky-context-left, 0px\);/);
  assert.match(stickyContext, /\.ai-session-sticky-context-surface \{[\s\S]*?width: max-content;[\s\S]*?max-width: 18px;[\s\S]*?overflow: hidden;[\s\S]*?transition: max-width/);
  assert.match(stickyContext, /\.ai-session-sticky-context:hover \.ai-session-sticky-context-surface,[\s\S]*?\.ai-session-sticky-context:focus-within \.ai-session-sticky-context-surface \{[\s\S]*?max-width: min\(620px,/);
  assert.match(stickyContext, /\.ai-session-sticky-context::after \{[\s\S]*?left: 100%;[\s\S]*?linear-gradient\(90deg, var\(--workspace-bg\) 0%, transparent 100%\)/);
  assert.match(panelCss, /\.session-ai-timeline-sticky-message \{[\s\S]*?margin-left: 24px;/);
  assert.match(panelCss, /@media \(max-width: 920px\) \{[\s\S]*?\.session-ai-timeline-sticky-prompt \{[\s\S]*?--ai-session-sticky-context-left: 24px;/);
  assert.doesNotMatch(stickyContext, /display: none/);
});

test("conversation transition keeps outgoing content in layout while it fades", () => {
  assert.match(panelCss, /\.session-ai-detail-prompt-stage \{[\s\S]*?position: relative;[\s\S]*?display: grid;/);
  assert.match(promptTransition, /\.ai-session-prompt-transition-content \{[\s\S]*?grid-area: 1 \/ 1;[\s\S]*?align-self: start;/);
  assert.match(promptTransition, /\.ai-session-prompt-transition-ghost \{[\s\S]*?position: absolute;[\s\S]*?inset: 0 0 auto;[\s\S]*?pointer-events: none;/);
  assert.match(conversation, /\.ai-session-conversation-stage \{[\s\S]*?position: relative;[\s\S]*?display: grid;/);
  assert.match(conversation, /\.ai-session-conversation-layer \{[\s\S]*?grid-area: 1 \/ 1;[\s\S]*?align-self: start;/);
  const conversationLeaveRule = [...conversation.matchAll(/\.ai-session-message-fade-leave-active \{([^}]*)\}/g)]
    .map((match) => match[1])
    .find((rule) => /pointer-events: none;/.test(rule));
  assert.ok(conversationLeaveRule);
  assert.doesNotMatch(conversationLeaveRule, /position:\s*absolute|inset:|width:/);
  assert.match(panel, /if \(!summary \|\| selectedSessionContentState\.value === "loading"\) return undefined;/);
  assert.match(panel, /watch\(selectedPromptCandidate, \(candidate\) => \{\s*if \(candidate\) retainedPromptSnapshot\.value = candidate;/);
  assert.match(panel, /const selectedPromptSnapshot = computed\(\(\) => \{[\s\S]*?snapshot\.sessionId !== summary\.id[\s\S]*?!selectedSessionTurnBoundaryReady\.value[\s\S]*?snapshot\.turnId !== turn\.id/);
  assert.match(panel, /const displayedPromptSnapshot = computed\(\(\) => \{[\s\S]*?const snapshot = selectedPromptSnapshot\.value;[\s\S]*?if \(snapshot\) return snapshot;[\s\S]*?retained\.sessionId === summary\.id[\s\S]*?selectedSessionContentState\.value === "loading" \? retained : undefined/);
  assert.match(panel, /:content="displayedPromptSnapshot\.content"/);
  assert.match(panel, /:user-messages="displayedPromptSnapshot\.userMessages"/);
  assert.doesNotMatch(panel, /:content="selectedSessionContentState === 'ready' \? displayAiSessionTitle/);
});

test("both AI Session detail surfaces expose failed detail recovery", () => {
  assert.match(conversation, /detailState !== 'error'/);
  assert.match(conversation, /sessions\.detail\.loadFailed/);
  assert.match(conversation, /\$emit\('retryDetail'\)/);
  assert.match(panel, /@retry-detail="loadSelectedSessionDetail"/);
  assert.match(board, /@retry-detail="loadSelectedCardSessionDetail"/);
  assert.match(projection, /loadState\.value = renderable \? "ready" : currentBoundaryReady \? "error" : "loading"/);
  assert.match(projection, /scheduleRetry\(\)/);
});

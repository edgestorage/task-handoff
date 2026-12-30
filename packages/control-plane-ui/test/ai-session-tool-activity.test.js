import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

import { localizedAiSessionActivityTitle, localizedAiSessionToolName } from "@task-handoff/control-plane-client";
import { createControlPlaneI18nForTest } from "../src/i18n/testing.ts";

const activity = fs.readFileSync(new URL("../src/components/ai-session/AiSessionToolActivity.vue", import.meta.url), "utf8");
const activityText = fs.readFileSync(new URL("../src/components/ai-session/aiSessionActivityText.ts", import.meta.url), "utf8");
const activityGroup = fs.readFileSync(new URL("../src/components/ai-session/AiSessionActivityGroup.vue", import.meta.url), "utf8");
const result = fs.readFileSync(new URL("../src/components/ai-session/AiSessionResult.vue", import.meta.url), "utf8");
const queue = fs.readFileSync(new URL("../src/components/ai-session/AiSessionQueue.vue", import.meta.url), "utf8");
const panel = fs.readFileSync(new URL("../src/apps/control-plane/instance-detail/AiSessionPanel.vue", import.meta.url), "utf8");
const panelCss = fs.readFileSync(new URL("../src/apps/control-plane/instance-detail/AiSessionPanel.css", import.meta.url), "utf8");
const card = fs.readFileSync(new URL("../src/apps/control-plane/ai-board/AiSessionCard.vue", import.meta.url), "utf8");
const floatingDock = fs.readFileSync(new URL("../src/apps/control-plane/ai-board/AiSessionFloatingDock.vue", import.meta.url), "utf8");
const conversation = fs.readFileSync(new URL("../src/components/ai-session/AiSessionConversationContent.vue", import.meta.url), "utf8");
const compactPrompt = fs.readFileSync(new URL("../src/components/ai-session/AiSessionCompactPrompt.vue", import.meta.url), "utf8");
const userMessageBlock = fs.readFileSync(new URL("../src/components/ai-session/AiSessionUserMessageBlock.vue", import.meta.url), "utf8");
const sessions = fs.readFileSync(new URL("../src/apps/control-plane/useInstanceSessions.ts", import.meta.url), "utf8");
const types = fs.readFileSync(new URL("../src/api/types.ts", import.meta.url), "utf8");

test("tool activity uses the authoritative API projection", () => {
  assert.match(types, /AiSessionTool as ProtocolAiSessionTool/);
  assert.match(types, /export type AiSessionTool = ProtocolAiSessionTool/);
  assert.match(types, /export type AiSessionSummary = SharedControlPlaneAiSessionSummary/);
  assert.match(activity, /props\.toolCallsSinceLastMessage/);
  assert.match(activity, /props\.currentTool/);
  assert.match(activity, /props\.summary/);
  assert.match(activity, /aiSessionActivityText\(\{/);
  assert.doesNotMatch(activity, /watch\(\(\) => props/);
});

test("tool activity starts expansion only after its bounded window is ready", () => {
  const activity = fs.readFileSync(new URL("../src/components/ai-session/AiSessionToolActivity.vue", import.meta.url), "utf8");
  assert.doesNotMatch(activity, /requestExpand|activityRevision/);
  assert.match(activity, /const TOOL_ACTIVITY_EXPANDED_STORAGE_KEY = "task-handoff\.control-plane\.ai-session-tool-activity-expanded";/);
  assert.match(activity, /const RESTORED_EXPANSION_DELAY_MS = 200;/);
  assert.match(activity, /const expanded = ref\(restoredExpanded && !props\.deferRestoredExpansion && \(props\.contentLoaded \|\| props\.unavailable\)\);/);
  assert.match(activity, /const expandPending = ref\(restoredExpanded && !expanded\.value\);/);
  assert.match(activity, /const restoredExpansionPending = ref\(restoredExpanded && props\.deferRestoredExpansion\);/);
  assert.match(activity, /onMounted\(\(\) => \{\s*if \(!expandPending\.value\) return;[\s\S]*scheduleRestoredExpansion\(\);\s*\}\);/);
  assert.match(activity, /restoredExpansionTimer = setTimeout\([\s\S]*RESTORED_EXPANSION_DELAY_MS[\s\S]*expandPendingActivity\(\);/);
  assert.match(activity, /const emit = defineEmits<\{ addToConversation: \[content: string\]; load: \[\] \}>\(\);/);
  assert.match(activity, /if \(props\.contentLoaded \|\| props\.unavailable\) \{[\s\S]*expanded\.value = true;[\s\S]*return;/);
  assert.match(activity, /expandPending\.value = true;[\s\S]*if \(!props\.loading\) emit\("load"\)/);
  assert.match(activity, /watch\(\(\) => \[props\.contentLoaded, props\.loading, props\.error, props\.unavailable\][\s\S]*restoredExpansionTimer !== undefined[\s\S]*expandPendingActivity\(\);/);
  assert.match(activity, /function expandPendingActivity\(\)[\s\S]*beginDisclosureTransition\(trigger\);[\s\S]*expanded\.value = true;[\s\S]*expandPending\.value = false;/);
  assert.match(activity, /<div v-if="interactive && expanded" class="ai-session-tool-activity-expanded">/);
});

test("only compact detail defers restored tool activity expansion", () => {
  assert.match(activity, /deferRestoredExpansion\?: boolean;/);
  assert.match(result, /:defer-restored-expansion="deferActivityExpansion"/);
  assert.match(result, /deferActivityExpansion\?: boolean;/);
  assert.match(conversation, /:defer-activity-expansion="mode === 'compact'"/);
});

test("unhydrated tool activity shows loading until the bounded window arrives", () => {
  assert.match(activity, /v-if="loading \|\| \(!contentLoaded && !error && !unavailable\)"/);
  assert.match(activity, /t\("sessions\.timeline\.activityLoading"\)/);
  assert.match(activity, /v-else-if="unavailable"/);
  assert.match(activity, /t\("sessions\.timeline\.activityUnavailable"\)/);
  assert.match(activity, /v-else-if="displayNodes\.length"/);
  assert.match(activity, /v-else>\{\{ t\("sessions\.timeline\.noActivities"\) \}\}<\//);
});

test("reasoning activity stays collapsed inside the thinking disclosure and renders Markdown on demand", () => {
  assert.doesNotMatch(activity, /auto-expand-kinds|autoExpandKinds/);
  assert.doesNotMatch(activityGroup, /autoExpandKinds|autoExpandedActivityIds/);
  assert.match(activityGroup, /activity\.activityKind === 'reasoning'/);
  assert.match(activityGroup, /<MarkdownContent[\s\S]*:content="activity\.output"/);
  assert.match(activityGroup, /<ChevronRight v-if="activityIcon\(activity\)" class="ai-session-activity-disclosure-trailing"/);
  assert.match(activityGroup, /\.ai-session-activity-details :deep\(\.markdown-content\) \{[\s\S]*font-size: 14px;[\s\S]*line-height: 1\.55;/);
});

test("provider-neutral OpenCode activity kinds have dedicated Web icons", () => {
  for (const kind of ["fileRead", "fileSearch", "webFetch", "todoUpdate", "userQuestion", "skillLoad", "exitedPlanMode"]) {
    assert.match(activityGroup, new RegExp(`${kind}:`));
  }
});

test("background Timeline loading affects history without hiding authoritative live activity", () => {
  assert.match(conversation, /:activity-history-status="selectedTurnState\.status"/);
  assert.match(conversation, /:activity-history-error="selectedTurnState\.error"/);
  assert.doesNotMatch(conversation, /:activity-loading="selectedTurnState/);
});

test("tool activity projects the current execution into one line", () => {
  assert.match(activityText, /const toolName = localizedAiSessionToolName\(activity\.currentTool\.name, t\);/);
  assert.match(activityText, /`\$\{toolName\} · \$\{activity\.currentTool\.inputPreview\}`/);
  assert.match(activityText, /t\("sessions\.activity\.thinking"\)/);
  assert.match(activityText, /t\("sessions\.activity\.thinkingTools", \{ count \}\)/);
  assert.match(activityText, /t\("sessions\.activity\.waitingApproval"\)/);
  assert.match(activityText, /`\$\{t\("sessions\.status\.waitingApproval"\)\} · \$\{activity\.summary\}`/);
  assert.match(activityText, /t\("sessions\.activity\.responding"\)/);
  assert.match(activityText, /activity\.phase === "responding"[\s\S]*?count > 0[\s\S]*?t\("sessions\.activity\.respondingTools", \{ count \}\)/);
  assert.match(activity, /\.ai-session-tool-activity-trigger \{[\s\S]*?font-weight: 400;[\s\S]*?line-height: 1\.45;/);
  assert.match(activity, /\.ai-session-tool-activity-trigger > span \{ font-weight: 400; \}/);
  assert.match(activity, /text-overflow: ellipsis/);
  assert.match(activity, /white-space: nowrap/);
  assert.match(activity, /ai-session-tool-activity-detail \{[\s\S]*?font-size: 14px/);
  assert.match(activity, /ai-session-tool-activity-board \{[\s\S]*?font-size: 14px/);
  assert.match(card, /ai-board-question \{[\s\S]*?font-size: 14px/);
  assert.match(card, /ai-board-message \{[\s\S]*?font-size: 14px/);
  assert.match(floatingDock, /ai-board-floating-block > div \{[\s\S]*?font-size: 14px/);
  assert.match(panelCss, /session-ai-question \{[\s\S]*?font-size: 14px/);
  assert.match(panelCss, /session-ai-message \{[\s\S]*?font-size: 14px/);
});

test("backend activity and tool labels render in the active locale", () => {
  const chinese = createControlPlaneI18nForTest("zh-CN").global.t;
  assert.equal(localizedAiSessionActivityTitle({ activityKind: "commandExecution", title: "Command" }, chinese), "命令");
  assert.equal(localizedAiSessionActivityTitle({ activityKind: "fileChange", title: "File change" }, chinese), "文件变更");
  assert.equal(localizedAiSessionActivityTitle({ activityKind: "fileSearch", title: "Search" }, chinese), "搜索");
  assert.equal(localizedAiSessionActivityTitle({ activityKind: "fileRead", title: "Read" }, chinese), "读取");
  assert.equal(localizedAiSessionToolName("Search", chinese), "搜索");
  assert.equal(localizedAiSessionToolName("Read", chinese), "读取");
  assert.equal(localizedAiSessionToolName("server · custom_tool", chinese), "server · custom_tool");
});

test("tool activity follows the authoritative active lifecycle", () => {
  assert.match(activity, /const visible = computed\(\(\) => props\.status === "running" \|\| props\.status === "waiting"\)/);
  assert.match(activity, /<section[\s\S]*?v-if="visible"/);
});

test("turn-aware surfaces only attach current activity to the latest turn", () => {
  assert.match(result, /<AiSessionToolActivity\s+v-if="isLatest && active"/);
  assert.match(panel, /displayAiSessionMessage\(session, latestPromptIndex\(session\), t\)[\s\S]*<AiSessionToolActivity\s+v-if="!canResolveApproval\(session\)"/);
  assert.match(card, /<AiSessionToolActivity\s+v-if="promptIndex >= promptCount - 1 && !approvalDecisions\.length"/);
});

test("running tool activity shimmers without adding a separator", () => {
  assert.match(activity, /'ai-session-tool-activity-running': status === 'running'/);
  assert.match(activity, /ref="activityTextEl"/);
  assert.match(activity, /ResizeObserver/);
  assert.match(activity, /watch\(activityTextEl,[\s\S]*?flush: "post"/);
  assert.match(activity, /:data-status-text="statusText"/);
  assert.match(activity, /width: fit-content/);
  assert.match(activity, /ai-session-tool-activity-running > span::after/);
  assert.match(activity, /mask-size: 72px 100%/);
  assert.match(activity, /const sweepSeconds = \(width \+ 144\) \/ 200/);
  assert.match(activity, /const totalSeconds = sweepSeconds \+ 1\.5/);
  assert.match(activity, /--tool-activity-sweep-stop/);
  assert.match(activity, /animation: tool-activity-shimmer var\(--tool-activity-duration, 2\.2s\) infinite/);
  assert.match(activity, /animation-timing-function: linear\(0, 1 var\(--tool-activity-sweep-stop, 50%\), 1\)/);
  assert.match(activity, /mask-position: calc\(100% \+ 72px\) 0/);
  assert.match(activity, /@keyframes tool-activity-shimmer/);
  assert.match(activity, /prefers-reduced-motion: reduce/);
  assert.doesNotMatch(activity, /border-(?:top|bottom):/);
});

test("both detail surfaces share the complete AI result while cards remain unchanged", () => {
  for (const source of [panel, floatingDock]) {
    assert.match(source, /<AiSessionConversationContent/);
    assert.match(source, /:busy=/);
    assert.match(source, /:can-interrupt=/);
    assert.match(source, /:can-resolve-approval=/);
    assert.match(source, /:instance-id=/);
    assert.match(source, /:session=/);
    assert.match(source, /@steer-queued-message=/);
    assert.match(source, /@retry-queued-message=/);
    assert.match(source, /@remove-queued-message=/);
    assert.match(source, /@resolve-approval=/);
    assert.doesNotMatch(source, /<AiSessionSubAgents/);
  }
  assert.match(conversation, /<AiSessionResult/);
  assert.match(conversation, /:is-latest=/);
  assert.match(conversation, /:response-content=/);
  assert.match(result, /<AiSessionStreamingMarkdown/);
  assert.match(result, /<AiSessionToolActivity[\s\S]*?:current-tool="session\.currentTool"[\s\S]*?:phase="session\.phase"[\s\S]*?:status="session\.status"[\s\S]*?:summary="session\.summary"[\s\S]*?:tool-calls-since-last-message="session\.toolCallsSinceLastMessage"[\s\S]*?:tone="tone"/);
  assert.match(result, /<AiSessionSubAgents/);
  assert.match(result, /<AiSessionQueue/);
  assert.match(queue, /v-for="item in displayedQueueItems"/);
  assert.match(result, /v-if="isLatest && canResolveApproval"/);
  assert.match(result, /\$emit\('resolveApproval', 'allow'\)/);
  assert.doesNotMatch(conversation, /tone="board"/);
  assert.doesNotMatch(panel, /session-ai-card[\s\S]{0,180}toolCallsSinceLastMessage/);
});

test("context compaction uses the transient activity lane instead of a persistent turn result", () => {
  assert.match(sessions, /return session\?\.turns \|\| \[\]/);
  assert.doesNotMatch(result, /contextCompactions/);
  assert.doesNotMatch(result, /ai-session-context-compaction/);
  assert.match(result, /<AiSessionToolActivity/);
  for (const source of [panel, floatingDock]) {
    assert.doesNotMatch(source, /:context-compactions=/);
  }
});

test("detail surfaces omit the legacy running response placeholder", () => {
  assert.match(sessions, /export function displayAiSessionResponse[\s\S]*?displayAiSessionContent\(session, promptIndex, false, t\)/);
  assert.match(result, /v-if="displayContent"/);
  assert.doesNotMatch(result, /v-show="displayContent"/);
  assert.match(result, /const displayContent = computed\(\(\) => streamingContent\.value \|\| props\.responseContent\)/);
  assert.match(result, /props\.isLatest[\s\S]*?streamingMessages\.activeMessage\(props\.instanceId, props\.session\.id\)[\s\S]*?messageMatchesTurn/);
  assert.match(conversation, /:response-content="detailState === 'ready' \? compactResponseContent : ''"/);
  assert.match(conversation, /compactResponseContent = computed\(\(\) => displayAiSessionResponse\(props\.session, props\.promptIndex, t\)\)/);
  assert.match(sessions, /includeProgress \? aiSessionProgressText\(session, t\) : ""/);
});

test("active tool activity sits directly below the latest assistant response", () => {
  assert.match(result, /<section[\s\S]*'ai-session-detail-response-active': active[\s\S]*<AiSessionToolActivity/);
  assert.match(result, /ai-session-detail-response \{[\s\S]*?background: transparent;/);
  assert.match(result, /\.ai-session-result-detail \.ai-session-result-content \{\s*gap: 0;/);
  assert.match(result, /\.ai-session-result \{[\s\S]*?align-content: start;/);
  assert.match(result, /\.ai-session-result-detail > \.ai-session-result-content > \* \{\s*margin-top: 0;/);
  assert.match(result, /\.ai-session-result-detail > \.ai-session-result-content > \* \+ \* \{\s*margin-top: var\(--detail-activity-gap\);/);
  assert.match(result, /\.ai-session-result-detail \.ai-session-detail-response \{[\s\S]*padding-bottom: 0;/);
  assert.match(result, /\.ai-session-result-detail \.ai-session-detail-response-active \{\s*padding-bottom: 0;/);
  assert.doesNotMatch(result, /\.ai-session-result-detail\.has-response[\s\S]*margin-top: calc\(-1/);
  assert.match(panelCss, /\.session-ai-detail-content > \.ai-session-result \{\s*margin-top: 16px;/);
  assert.match(activity, /ai-session-tool-activity-board \{[\s\S]*?margin-top: -12px;/);
});

test("detail content reserves the visible bottom gap outside the floating composer", () => {
  assert.match(panelCss, /\.session-ai-panel \{[\s\S]*--session-ai-scrollbar-outset: 9px;[\s\S]*padding: 12px calc\(12px - var\(--session-ai-scrollbar-outset\)\) 12px 12px;/);
  assert.match(panelCss, /\.session-ai-detail \{[\s\S]*--session-ai-compose-bottom: 10px;[\s\S]*--session-ai-content-bottom-gap: 36px;/);
  assert.match(panelCss, /\.session-ai-detail \{[\s\S]*--session-ai-detail-left-inset: 8px;[\s\S]*--session-ai-detail-right-inset: calc\(6px \+ var\(--session-ai-scrollbar-outset, 0px\)\);/);
  assert.match(panelCss, /\.session-ai-detail-content \{[\s\S]*padding: 0 var\(--session-ai-detail-right-inset\) calc\([\s\S]*var\(--session-ai-compose-offset, 84px\)[\s\S]*\+ var\(--session-ai-compose-bottom\)[\s\S]*\+ var\(--session-ai-content-bottom-gap\)[\s\S]*\) var\(--session-ai-detail-content-left-inset\);/);
  assert.match(panelCss, /\.session-ai-compose \{[\s\S]*bottom: var\(--session-ai-compose-bottom\);/);
  assert.match(panelCss, /\.session-ai-follow-latest \{[\s\S]*bottom: calc\([\s\S]*var\(--session-ai-compose-offset, 84px\)[\s\S]*\+ var\(--session-ai-compose-bottom\)[\s\S]*\+ var\(--session-ai-content-bottom-gap\)[\s\S]*\);/);
});

test("shared detail responses preserve the previous 14px typography", () => {
  assert.match(result, /--detail-response-line-height: 1\.55/);
  assert.match(result, /ai-session-result-board \{[\s\S]*?--detail-response-line-height: 1\.5/);
  assert.match(result, /ai-session-detail-response :deep\(\.ai-session-streaming-markdown\),[\s\S]*?font-size: 14px;[\s\S]*?line-height: var\(--detail-response-line-height\);/);
});

test("floating detail spacing below the prompt divider does not depend on response content", () => {
  assert.match(floatingDock, /ai-board-floating-content \{[\s\S]*?gap: 0;/);
  assert.match(floatingDock, /ai-board-floating-block \+ \.ai-board-floating-conversation \{\s*margin-top: 16px;/);
  assert.match(conversation, /<AiSessionResult/);
  assert.doesNotMatch(floatingDock, /ai-board-floating-block-assistant/);
});

test("detail user prompts collapse to three lines with a local toggle", () => {
  assert.match(panel, /<AiSessionCompactPrompt[\s\S]*:timestamp="displayedPromptSnapshot\.timestamp"/);
  assert.match(panel, /timestamp: turn\?\.startedAt \|\| session\.startedAt/);
  assert.match(compactPrompt, /<AiSessionUserMessageBlock[\s\S]*v-if="firstMessage"[\s\S]*:show-meta="false"[\s\S]*collapsible/);
  assert.match(compactPrompt, /v-for="message in middleAdjustments"[\s\S]*:show-meta="false"[\s\S]*collapsible/);
  assert.match(compactPrompt, /<AiSessionUserMessageBlock\s+v-if="lastAdjustment"[\s\S]*:show-meta="false"[\s\S]*collapsible/);
  assert.match(userMessageBlock, /class="ai-session-user-message-block-content"[\s\S]*:class="\{ 'is-collapsible': collapsible, expanded, 'has-overflow': hasOverflow \}"/);
  assert.match(userMessageBlock, /<AiSessionMessageAttachments[\s\S]*v-if="attachmentsVisible"[\s\S]*:compact="compactAttachments"/);
  assert.match(userMessageBlock, /v-if="collapsible && hasOverflow"[\s\S]*:aria-expanded="expanded"[\s\S]*@click\.stop="toggleExpanded"/);
  assert.match(userMessageBlock, /max-height: calc\(1\.55em \* 3\)/);
  assert.match(userMessageBlock, /\.ai-session-user-message-block-content\.has-overflow:not\(\.expanded\) \{[\s\S]*-webkit-mask-image: linear-gradient\(to bottom, #000 calc\(100% - 12px\), transparent 100%\);[\s\S]*mask-image: linear-gradient\(to bottom, #000 calc\(100% - 12px\), transparent 100%\);/);
  assert.match(userMessageBlock, /collapsedHeight[\s\S]*if \(!opening\) element\.style\.maxHeight = "none";[\s\S]*expanded\.value = opening;[\s\S]*element\.animate\([\s\S]*duration: 180[\s\S]*fill: "both"/);
  assert.match(userMessageBlock, /animation\.finished\.then[\s\S]*element\.style\.maxHeight = "";[\s\S]*animation\.cancel\(\)/);
  assert.match(userMessageBlock, /class="ai-session-user-prompt-time"[\s\S]*\{\{ formattedTime \}\}/);
  assert.match(userMessageBlock, /\.ai-session-user-prompt-time \{[\s\S]*padding-inline: 0 3px;/);
  assert.match(userMessageBlock, /class="ai-session-user-prompt-copy"[\s\S]*@click\.stop="copyContent"/);
  assert.match(userMessageBlock, /navigator\.clipboard\.writeText\(props\.message\.text\)/);
  assert.match(userMessageBlock, /@mouseenter="activate"[\s\S]*@focusin="activate"[\s\S]*@click="activate"/);
  assert.match(userMessageBlock, /\.ai-session-user-message-block-actions-reveal \{[\s\S]*display: none;/);
  assert.match(userMessageBlock, /\.ai-session-user-message-block-actions-reveal\.is-active \{[\s\S]*display: block;/);
  assert.match(panel, /watch\(\(\) => `\$\{props\.instance\.id\}\\u0000\$\{selectedSession\.value\?\.id \|\| ""\}`/);
  assert.match(panel, /const stickyContextVisible = computed\(\(\) => \{[\s\S]*?return detailScrolled\.value && !detailTransitioning\.value;[\s\S]*?\}\);/);
  assert.match(panel, /<article\s+v-if="stickyContextVisible"[\s\S]*?class="session-ai-timeline-sticky-prompt"/);
  assert.doesNotMatch(panelCss, /session-ai-detail\.is-scrolled header/);
  assert.doesNotMatch(panel, /session-ai-detail-head-placeholder|detailHeaderPlaceholderHeight/);
});

test("detail context shows the registered folder, instance, agent, and lifecycle on one line", () => {
  assert.match(panel, /<TooltipProvider :delay-duration="120">[\s\S]*class="session-ai-detail-context"[\s\S]*<Folder :size="14"[\s\S]*\{\{ selectedSessionFolderName \}\}[\s\S]*<InstanceRuntimeIcon :runtime-type="instance\.runtime\?\.type"[\s\S]*\{\{ selectedSessionInstanceName \}\}[\s\S]*<AiAgentIcon :agent="selectedSessionAgentIcon" :size="14"[\s\S]*aiSessionStatusLabel\(selectedSession, t\)/);
  assert.match(panel, /class="session-ai-detail-agent" :aria-label="agentDisplayName\(selectedSession\.agent\)"[\s\S]*<TooltipContent side="top" :side-offset="8">\{\{ agentDisplayName\(selectedSession\.agent\) \}\}<\/TooltipContent>/);
  assert.match(panel, /import \{ isAiAgentId, type AiAgentId \} from "\.\.\/\.\.\/\.\.\/components\/aiAgentIcon";/);
  assert.match(panel, /selectedSessionAgentIcon = computed<AiAgentId \| undefined>\(\(\) => \{[\s\S]*return isAiAgentId\(agent\) \? agent : undefined;[\s\S]*\}\);/);
  assert.match(panel, /session\.cwdFolderId[\s\S]*props\.nodeLocalFolders[\s\S]*nodeLocalFolderDisplayName\(folder, locale\.value as string\)[\s\S]*aiSessionBasename\(session\.cwd\)/);
  assert.match(panel, /selectedSessionFolderPath[\s\S]*session\.cwd[\s\S]*find\(\(candidate\) => candidate\.id === session\.cwdFolderId\)\?\.path/);
  assert.match(panel, /props\.instance\.name \|\| props\.instance\.id/);
  assert.match(panel, /<TooltipTrigger as-child>[\s\S]*selectedSessionFolderName[\s\S]*<TooltipContent class="ai-session-path-tooltip"[\s\S]*selectedSessionFolderPath/);
  assert.match(panel, /selectedSessionInstanceName[\s\S]*<TooltipContent class="ai-session-path-tooltip"[\s\S]*selectedSessionNodeName/);
  assert.match(panel, /props\.instance\.node\?\.name \|\| props\.instance\.nodeId/);
  assert.doesNotMatch(panel, /class="session-ai-detail-context-item"[^>]*:title=/);
  assert.match(panelCss, /\.session-ai-detail-context \{[\s\S]*display: flex;[\s\S]*align-items: center;[\s\S]*font-size: 13px;[\s\S]*font-weight: 400;/);
  assert.match(panelCss, /\.session-ai-detail-agent \{[\s\S]*display: inline-flex;[\s\S]*align-items: center;[\s\S]*flex: 0 0 auto;/);
  assert.doesNotMatch(panel, /aiSessionAppDisplayName\(aiSessionAppTab\(instance, selectedSession\)/);
});

test("floating detail context shows the agent as an icon without visible text", () => {
  assert.match(floatingDock, /<template v-if="agentIcon">[\s\S]*class="ai-board-floating-agent" :aria-label="agentDisplayName"[\s\S]*<AiAgentIcon :agent="agentIcon" :size="14" \/>[\s\S]*<TooltipContent side="top" :side-offset="8">\{\{ agentDisplayName \}\}<\/TooltipContent>/);
  assert.doesNotMatch(floatingDock, /<span>\{\{ agentDisplayName \}\}<\/span>/);
  assert.match(floatingDock, /\.ai-board-floating-agent \{[\s\S]*display: inline-flex;[\s\S]*align-items: center;[\s\S]*flex: 0 0 auto;/);
});

test("detail context folder reuses the shared path menu for desktop-local open and copy path", () => {
  assert.match(panel, /<AiSessionPathContextMenu[\s\S]*:can-copy="canCopySelectedSessionFolderPath"[\s\S]*:can-open="canOpenSelectedSessionFolder"[\s\S]*:can-open-builtin="canOpenSelectedSessionFolderInFileManager"[\s\S]*:can-rename="false"[\s\S]*@copy="copySelectedSessionFolderPath"[\s\S]*@open="openSelectedSessionFolder"[\s\S]*@open-builtin="openSelectedSessionFolderInFileManager"/);
  assert.match(panel, /<button v-if="selectedSessionFolderMenuEnabled" type="button" class="session-ai-detail-folder" aria-haspopup="menu" @click="openContextMenuOnClick">[\s\S]*<TooltipTrigger as-child>[\s\S]*class="session-ai-detail-context-item"/);
  assert.match(panel, /<span v-else class="session-ai-detail-context-path">[\s\S]*<TooltipTrigger as-child>[\s\S]*class="session-ai-detail-context-item"/);
  assert.match(panel, /canOpenSelectedSessionFolderInFileManager = computed\(\(\) => Boolean\(selectedSession\.value && selectedSessionRuntimePath\.value\)\)/);
  assert.match(panel, /selectedSessionFolderMenuEnabled = computed\(\(\) => canCopySelectedSessionFolderPath\.value \|\| canOpenSelectedSessionFolder\.value \|\| canOpenSelectedSessionFolderInFileManager\.value\)/);
  assert.match(panel, /desktopRuntimePathAccess\(props\.instance\) === "desktop-local"[\s\S]*canOpenDesktopLocalPath\(\)/);
  assert.match(panel, /openDesktopLocalPath\(selectedSessionRuntimePath\.value\)[\s\S]*openInFileManagerFailed/);
  assert.match(panel, /function openSelectedSessionFolderInFileManager[\s\S]*openMarkdownFile\(selectedSession\.value, selectedSessionRuntimePath\.value\)/);
  assert.match(panel, /canCopySelectedSessionFolderPath = computed\(\(\) => selectedSessionRuntimePath\.value !== ""\)/);
  assert.match(panel, /function copySelectedSessionFolderPath[\s\S]*copyRuntimePathToClipboard\(selectedSessionRuntimePath\.value\)/);
  assert.match(panelCss, /\.session-ai-detail-folder:hover[\s\S]*\.session-ai-detail-folder:focus-visible/);
  assert.match(panelCss, /\.session-ai-detail-context-path \{[\s\S]*display: inline-flex;[\s\S]*min-width: 0;[\s\S]*max-width: 100%;/);
});

test("floating user prompts collapse to three lines and become compact when sticky", () => {
  assert.match(floatingDock, /<AiSessionCompactPrompt[\s\S]*:timestamp="promptTimestamp"[\s\S]*tone="board"/);
  assert.match(floatingDock, /const promptTurn = computed\(\(\) => aiSessionTurns\(props\.conversationSession\)\[props\.promptIndex\]\)/);
  assert.match(floatingDock, /promptTurn\.value\?\.startedAt \|\| props\.conversationSession\.startedAt/);
  assert.match(floatingDock, /promptStickyPlaceholderHeight/);
  assert.match(floatingDock, /\.ai-board-floating-scroll \[data-task-handoff-scroll-viewport\]/);
  assert.doesNotMatch(floatingDock, /data-reka-scroll-area-viewport/);
  assert.match(floatingDock, /viewport\.addEventListener\("scroll", handleDetailScroll, \{ passive: true \}\);\s*handleDetailScroll\(\);/);
  assert.match(floatingDock, /expandedDividerOffset - stickyHeight/);
  assert.match(floatingDock, /scrollTop > promptStickyThreshold/);
  assert.match(floatingDock, /scrollTop <= promptStickyThreshold/);
  assert.match(floatingDock, /\.ai-board-floating-block-user \{\s*position: relative;/);
  assert.match(floatingDock, /ai-board-floating-detail\.is-scrolled \.ai-board-floating-block-user \{[\s\S]*?position: sticky;[\s\S]*?top: 0;/);
  assert.match(floatingDock, /ai-board-floating-detail\.is-scrolled \.ai-board-floating-block-user \{[\s\S]*?background: var\(--ai-board-column-head-bg\);/);
  assert.match(floatingDock, /ai-board-floating-detail\.is-scrolled \.ai-board-floating-block-user :deep\(\.ai-session-user-prompt-content\) \{\s*max-height: 1\.55em;/);
  assert.match(floatingDock, /ai-board-floating-detail\.is-scrolled \.ai-board-floating-block-user :deep\(\.ai-session-user-prompt-content\) \{[\s\S]*-webkit-mask-image: none;[\s\S]*mask-image: none;/);
  assert.match(floatingDock, /ai-board-floating-detail\.is-scrolled \.ai-board-floating-block-user :deep\(\.ai-session-user-prompt-toggle\) \{\s*display: none;/);
});

test("detail sticky thresholds follow the complete user prompt height", () => {
  assert.doesNotMatch(floatingDock, /scrollTop > 24|scrollTop <= 24/);
  assert.doesNotMatch(panel, /scrollTop > 64|scrollTop <= 64/);
  assert.match(panel, /ref="detailPromptSectionEl"/);
  assert.match(panelCss, /--session-ai-sticky-prompt-height: 24px/);
  assert.match(panelCss, /\.session-ai-timeline-sticky-prompt \{[\s\S]*?display: flex;[\s\S]*?align-items: center;/);
  assert.match(panel, /expandedDividerOffset - stickyHeaderHeight/);
  assert.match(panel, /scrollTop > detailStickyThreshold/);
  assert.match(panel, /scrollTop <= detailStickyThreshold/);
  assert.doesNotMatch(panel, /detailScrollViewport\.scrollTop = previousScrollTop/);
});

test("all detail disclosures use one layout-change guard without scroll restoration", () => {
  assert.match(panel, /createUserLayoutChangeGuard/);
  assert.match(panel, /target\.closest<HTMLElement>\("summary, button\[aria-expanded\]"\)/);
  assert.match(panel, /scrollFollow\?\.stopFollowing\(\)[\s\S]*detailLayoutAnchor\.cancel\(\)[\s\S]*userDetailLayoutGuard\.begin\(\)/);
  assert.match(panel, /addEventListener\("click", handleDetailExpansionClick, true\)/);
  assert.match(panel, /if \(!userDetailLayoutGuard\.isActive\(\) && !detailScrollLayoutPending && !detailTransitioning\.value\) \{\s*scrollFollow\?\.notifyContentResize\(\)/);
  assert.match(panelCss, /\.session-ai-detail\.is-user-layout-changing \.session-ai-detail-content[\s\S]*overflow-anchor: none !important;/);
});

test("running activity fills the list card footer without competing with approval actions", () => {
  assert.match(panel, /v-if="!canResolveApproval\(session\)"[\s\S]*class="session-ai-card-activity"/);
  assert.match(panelCss, /\.session-ai-card-activity \{[\s\S]*right: 14px;[\s\S]*left: 14px;/);
  assert.match(card, /v-if="promptIndex >= promptCount - 1 && !approvalDecisions\.length"[\s\S]*class="ai-board-card-activity"/);
  assert.match(card, /\.ai-board-card-activity \{[\s\S]*right: 96px;[\s\S]*left: 14px;/);
});

test("card footer gradients provide an opaque backdrop for floating controls", () => {
  assert.match(panelCss, /session-ai-select::after \{[\s\S]*?height: 34px;[\s\S]*?84%[\s\S]*?58%/);
  assert.match(panelCss, /session-ai-row\[data-state="running"\][\s\S]*?height: 52px;[\s\S]*?var\(--ai-session-card-content-bg\) 70%/);
  assert.match(card, /ai-board-content::after \{[\s\S]*?height: 34px;[\s\S]*?84%[\s\S]*?58%/);
  assert.match(card, /ai-board-card\[data-state="running"\][\s\S]*?height: 52px;[\s\S]*?var\(--ai-session-card-content-bg\) 70%/);
  assert.doesNotMatch(panelCss, /session-ai-preview-field-assistant::after/);
  assert.doesNotMatch(card, /ai-board-preview-field-assistant::after/);
  assert.match(panelCss, /session-ai-message::after \{[\s\S]*?height: 34px;/);
  assert.match(panelCss, /session-ai-row\[data-state="running"\] \.session-ai-message::after \{\s*height: 52px;/);
  assert.match(card, /ai-board-message::after \{[\s\S]*?height: 34px;/);
  assert.match(card, /ai-board-card\[data-state="running"\] \.ai-board-message::after \{\s*height: 52px;/);
});

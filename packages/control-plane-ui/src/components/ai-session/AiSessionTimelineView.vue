<template>
  <section
    ref="timelineElement"
    class="ai-session-timeline"
    :class="{ 'is-disclosure-animating': disclosureAnimationActive }"
    :aria-label="t('sessions.timeline.full')"
    @click.capture="handleDisclosureClick"
  >
    <div class="ai-session-timeline-virtual-list" :style="{ height: `${virtualTotalSize}px` }">
      <section
        v-for="virtualTurn in virtualTurns"
        :key="turns[virtualTurn.index].id"
        :ref="measureVirtualTurn"
        @vue:before-unmount="releaseVirtualTurn"
        class="ai-session-timeline-turn"
        :data-index="virtualTurn.index"
        :style="{ transform: `translateY(${virtualTurn.start - scrollMargin}px)` }"
      >
        <div
          class="ai-session-timeline-turn-content"
          :class="{ 'has-turn-spacing': conversationMotion && virtualTurn.index > 0 }"
          :data-latest-turn-session="isLatestTurn(virtualTurn.index) ? session?.id : undefined"
        >
          <div
            v-if="promptTurns[virtualTurn.index].firstMessage"
            class="ai-session-timeline-user-message"
            data-role="user-message"
            :data-message-id="promptTurns[virtualTurn.index].id"
          >
            <article class="ai-session-timeline-message">
              <div class="ai-session-timeline-prompt-message">
                <AiSessionMessageAttachments
                  v-if="promptTurns[virtualTurn.index].firstMessage?.attachments?.length && conversationSessionId"
                  :instance-id="instanceId"
                  :session-id="conversationSessionId"
                  :message-id="promptTurns[virtualTurn.index].firstMessage?.id || ''"
                  :attachments="promptTurns[virtualTurn.index].firstMessage?.attachments || []"
                />
                <AiSessionUserMessageContent
                  v-if="promptTurns[virtualTurn.index].firstMessage?.text.trim() || promptTurns[virtualTurn.index].firstMessage?.trigger"
                  :content="promptTurns[virtualTurn.index].firstMessage?.text || ''"
                  :mentions="promptTurns[virtualTurn.index].firstMessage?.mentions"
                  :trigger="promptTurns[virtualTurn.index].firstMessage?.trigger"
                  :code-tools="markdownCodeTools"
                  :open-path="fileLinks ? (path) => emit('openFile', path) : undefined"
                  :reference-action="referenceAction"
                  :resolve-image-src="markdownImageSrc"
                />
              </div>
              <template v-if="promptTurns[virtualTurn.index].adjustments.length">
                <button
                  v-if="promptTurns[virtualTurn.index].middleAdjustments.length"
                  type="button"
                  class="ai-session-timeline-prompt-history-toggle"
                  :aria-expanded="promptTurns[virtualTurn.index].historyExpanded"
                  @click="togglePromptHistory($event, promptTurns[virtualTurn.index].id)"
                >
                  <span>{{ t("sessions.detail.adjustmentHistory") }}</span>
                  <ChevronDown :size="12" :class="{ open: promptTurns[virtualTurn.index].historyExpanded }" />
                </button>
                <span v-else class="ai-session-timeline-prompt-history-label">{{ t("sessions.detail.adjustmentHistory") }}</span>
                <Transition
                  name="prompt-history-disclosure"
                  @before-enter="prepareDisclosureEnter"
                  @enter="runDisclosureEnter"
                  @after-enter="finishDisclosureEnter"
                  @enter-cancelled="cancelDisclosureTransition"
                  @before-leave="prepareDisclosureLeave"
                  @leave="runDisclosureLeave"
                  @after-leave="finishDisclosureLeave"
                  @leave-cancelled="cancelDisclosureTransition"
                >
                  <div
                    v-if="promptTurns[virtualTurn.index].historyExpanded && promptTurns[virtualTurn.index].middleAdjustments.length"
                    class="ai-session-timeline-prompt-history"
                  >
                    <div class="ai-session-timeline-prompt-history-content">
                      <div
                        v-for="message in promptTurns[virtualTurn.index].middleAdjustments"
                        :key="message.id"
                        class="ai-session-timeline-prompt-message"
                      >
                        <AiSessionMessageAttachments
                          v-if="message.attachments?.length && conversationSessionId"
                          :instance-id="instanceId"
                          :session-id="conversationSessionId"
                          :message-id="message.id"
                          :attachments="message.attachments"
                        />
                        <AiSessionUserMessageContent
                          v-if="message.text.trim() || message.trigger"
                          :content="message.text"
                          :mentions="message.mentions"
                          :trigger="message.trigger"
                          :code-tools="markdownCodeTools"
                          :open-path="fileLinks ? (path) => emit('openFile', path) : undefined"
                          :reference-action="referenceAction"
                          :resolve-image-src="markdownImageSrc"
                        />
                      </div>
                    </div>
                  </div>
                </Transition>
                <div
                  v-if="promptTurns[virtualTurn.index].lastAdjustment"
                  class="ai-session-timeline-prompt-message"
                >
                  <AiSessionMessageAttachments
                    v-if="promptTurns[virtualTurn.index].lastAdjustment?.attachments?.length && conversationSessionId"
                    :instance-id="instanceId"
                    :session-id="conversationSessionId"
                    :message-id="promptTurns[virtualTurn.index].lastAdjustment?.id || ''"
                    :attachments="promptTurns[virtualTurn.index].lastAdjustment?.attachments || []"
                  />
                  <AiSessionUserMessageContent
                    v-if="promptTurns[virtualTurn.index].lastAdjustment?.text.trim() || promptTurns[virtualTurn.index].lastAdjustment?.trigger"
                    :content="promptTurns[virtualTurn.index].lastAdjustment?.text || ''"
                    :mentions="promptTurns[virtualTurn.index].lastAdjustment?.mentions"
                    :trigger="promptTurns[virtualTurn.index].lastAdjustment?.trigger"
                    :code-tools="markdownCodeTools"
                    :open-path="fileLinks ? (path) => emit('openFile', path) : undefined"
                    :reference-action="referenceAction"
                    :resolve-image-src="markdownImageSrc"
                  />
                </div>
              </template>
            </article>
            <footer class="ai-session-user-message-actions" :aria-label="t('sessions.timeline.turnActions')">
              <time
                v-if="promptTurns[virtualTurn.index].startedAt"
                class="ai-session-turn-time"
                :datetime="promptTurns[virtualTurn.index].startedAt"
                :title="formatTurnDateTime(promptTurns[virtualTurn.index].startedAt || '')"
              >{{ formatTurnTime(promptTurns[virtualTurn.index].startedAt || '') }}</time>
              <Button
                type="button"
                size="xs"
                variant="ghost"
                class="ai-session-user-message-copy"
                :aria-label="copiedPromptId === promptTurns[virtualTurn.index].id ? t('sessions.markdown.copied') : t('sessions.markdown.copy')"
                :title="copiedPromptId === promptTurns[virtualTurn.index].id ? t('sessions.markdown.copied') : t('sessions.markdown.copy')"
                @click="copyTurnPrompt(promptTurns[virtualTurn.index])"
              >
                <Check v-if="copiedPromptId === promptTurns[virtualTurn.index].id" :size="13" />
                <Copy v-else :size="13" />
              </Button>
            </footer>
          </div>
          <AiSessionGoalTriggerLabel
            v-else-if="turns[virtualTurn.index].goalObjective"
            class="justify-self-end"
            :objective="turns[virtualTurn.index].goalObjective!"
          />
          <div class="ai-session-timeline-response">
            <AiSessionResult
              v-if="session"
              :busy="busy"
              :can-interrupt="canInterrupt"
              :can-resolve-approval="canResolveApproval"
              :approval-decisions="approvalDecisions"
              :instance-id="instanceId"
              :file-links="fileLinks"
              :is-latest="isLatestTurn(virtualTurn.index)"
              :height-managed-by-timeline="Boolean(conversationMotion)"
              :provider-turn-id="completedTurn(turns[virtualTurn.index].id)?.providerTurnId"
              :response-content="turns[virtualTurn.index].latestResponse?.text || ''"
              :retry-warning="turns[virtualTurn.index].retryWarning"
              :runtime-path-access="runtimePathAccess"
              :runtime-files-supported="runtimeFilesSupported"
              :turn-started-at="turns[virtualTurn.index].startedAt"
              :turn-ended-at="turns[virtualTurn.index].endedAt"
              :session="session"
              :turn-id="completedTurn(turns[virtualTurn.index].id)?.id || turns[virtualTurn.index].id"
              :activities="turns[virtualTurn.index].toolActivityWindow.items"
              :activity-loaded="turns[virtualTurn.index].toolActivityWindow.status === 'ready'"
              :activity-loading="turns[virtualTurn.index].toolActivityWindow.status === 'loading'"
              :activity-error="turns[virtualTurn.index].toolActivityWindow.error"
              :activity-unavailable="!supportsToolActivity"
              :activity-history="turns[virtualTurn.index].history"
              :activity-history-status="turns[virtualTurn.index].timelineStatus"
              :activity-history-error="turns[virtualTurn.index].timelineError"
              activity-interactive
              @layout-will-change="$emit('layoutWillChange')"
              @layout-committed="commitVirtualTurnLayout(virtualTurn.index, $event)"
              @layout-animation-start="beginLayoutAnimation"
              @layout-animation-end="endLayoutAnimation"
              @edit-queued-message="$emit('editQueuedMessage', $event)"
              @open-file="$emit('openFile', $event)"
              @add-to-conversation="$emit('addToConversation', $event)"
              @steer-queued-message="$emit('steerQueuedMessage', $event)"
              @retry-queued-message="$emit('retryQueuedMessage', $event)"
              @remove-queued-message="$emit('removeQueuedMessage', $event)"
              @reorder-queued-messages="$emit('reorderQueuedMessages', $event)"
              @resolve-approval="$emit('resolveApproval', $event)"
              @load-activity-history="$emit('loadTurnTimeline', turns[virtualTurn.index].id)"
              @load-tool-activity="$emit('loadToolActivityWindow', turns[virtualTurn.index].id)"
              @retry-activity-history="$emit('loadTurnTimeline', turns[virtualTurn.index].id, true)"
            >
              <template #turn-footer>
                <AiSessionTurnActions
                  v-if="turns[virtualTurn.index].latestResponse && completedTurn(turns[virtualTurn.index].id)"
                  :allow-save-preset="allowSavePreset"
                  :busy="busy"
                  :can-continue="Boolean(continuableTurn(turns[virtualTurn.index].id))"
                  :content="turns[virtualTurn.index].latestResponse?.text || ''"
                  :timestamp="turnTime(turns[virtualTurn.index].id)"
                  @continue="continueFromTurn(turns[virtualTurn.index].id)"
                  @save-as-preset="$emit('saveAsPreset', { turnId: turns[virtualTurn.index].id, prompt: turnUserPrompt(virtualTurn.index) })"
                />
              </template>
            </AiSessionResult>
            <section
              v-else-if="turns[virtualTurn.index].latestResponse"
              class="ai-session-timeline-stored-response"
            >
              <MarkdownContent
                :content="turns[virtualTurn.index].latestResponse?.text || ''"
                :code-tools="markdownCodeTools"
              />
            </section>
          </div>
        </div>
      </section>
    </div>
  </section>
</template>

<script setup lang="ts">
import { elementScroll, useVirtualizer } from "@tanstack/vue-virtual";
import { computed, inject, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { conversationSendPromptKey } from "./conversationSendMotion";
import { observeLatestTurnHeight } from "../../lib/latest-turn-height";
import type { VNode } from "vue";
import { useI18n } from "vue-i18n";
import { Check, ChevronDown, Copy } from "@lucide/vue";
import MarkdownContent from "@task-handoff/web-theme/MarkdownContent.vue";
import type { AiSessionHistoryTurn, AiSessionMessageTrigger, AiSessionReference, AiSessionTurn, AiSessionMentionSpan } from "@task-handoff/protocol/ai-sessions";
import type { AiSessionSummary } from "../../api/types";
import type { AiSessionTurnTimelineState } from "../../apps/control-plane/useAiSessionTimelineStore";
import type { AiSessionToolActivityWindowState } from "../../apps/control-plane/useAiSessionToolActivityWindow";
import { Button } from "../ui/button";
import AiSessionResult from "./AiSessionResult.vue";
import AiSessionTurnActions from "./AiSessionTurnActions.vue";
import AiSessionMessageAttachments from "./AiSessionMessageAttachments.vue";
import AiSessionGoalTriggerLabel from "./AiSessionGoalTriggerLabel.vue";
import AiSessionUserMessageContent from "./AiSessionUserMessageContent.vue";
import { createRuntimeMarkdownImageResolver } from "./markdown-runtime-image";
import { aiSessionUserMessageSegments, joinAiSessionUserMessageText, turnGoalObjective } from "./aiSessionUserMessages";
import {
  beginDisclosureTransition,
  acquireTransitionScrollAnchor,
  releaseTransitionScrollAnchor,
  cancelDisclosureTransition,
  finishDisclosureEnter,
  finishDisclosureLeave,
  prepareDisclosureEnter,
  prepareDisclosureLeave,
  runDisclosureEnter,
  runDisclosureLeave,
} from "./disclosureTransition";
import type { AiSessionMentionReferenceAction } from "./resourceMentionNavigation";
import type { TimelineMessage, TimelineTurnNode } from "./timelineActivities";
import { compactTimelineForTurn, turnElapsedEnd } from "./timelineActivities";

const props = withDefaults(defineProps<{
  allowSavePreset?: boolean;
  busy?: boolean;
  canInterrupt?: boolean;
  canResolveApproval?: boolean;
  approvalDecisions?: Array<"allow" | "deny" | "skip">;
  fileLinks?: boolean;
  instanceId: string;
  initialTurnId?: string;
  conversationSessionId?: string;
  session?: AiSessionSummary;
  storedTurns?: AiSessionHistoryTurn[];
  stickyEnabled?: boolean;
  turnBodiesReady?: boolean;
  turnTimelines?: Record<string, AiSessionTurnTimelineState>;
  toolActivityWindows?: Record<string, AiSessionToolActivityWindowState>;
  supportsToolActivity?: boolean;
  runtimePathAccess?: "desktop-local";
  runtimeFilesSupported?: boolean;
  referenceAction?: (reference: AiSessionReference) => AiSessionMentionReferenceAction | undefined;
}>(), {
  allowSavePreset: true,
  approvalDecisions: () => ["allow", "deny", "skip"],
  storedTurns: () => [],
  stickyEnabled: true,
  runtimeFilesSupported: false,
  turnBodiesReady: true,
  turnTimelines: () => ({}),
  toolActivityWindows: () => ({}),
  supportsToolActivity: true,
});
const emit = defineEmits<{
  editQueuedMessage: [payload: { queueId: string; message: string }];
  openFile: [href: string];
  addToConversation: [content: string];
  removeQueuedMessage: [queueId: string];
  reorderQueuedMessages: [payload: { expectedRevision: number; queueIds: string[] }];
  resolveApproval: [decision: "allow" | "deny" | "skip"];
  retryQueuedMessage: [queueId: string];
  steerQueuedMessage: [queueId: string];
  stickyUserMessageChange: [message: { id: string; text: string } | undefined];
  continueFromTurn: [turnId: string];
  saveAsPreset: [payload: { turnId: string; prompt: string }];
  layoutWillChange: [];
  layoutCommitted: [];
  loadTurnTimeline: [turnId: string, force?: boolean];
  loadToolActivityWindow: [turnId: string];
}>();
const { locale, t } = useI18n();
const markdownCodeTools = computed(() => ({
  copiedLabel: t("sessions.markdown.copied"),
  copyLabel: t("sessions.markdown.copy"),
  plainTextLabel: t("sessions.markdown.plainText"),
}));
const markdownImageSrc = computed(() => createRuntimeMarkdownImageResolver({
  instanceId: props.instanceId,
  runtimeCwd: props.session?.cwd,
  runtimeFilesSupported: props.runtimeFilesSupported,
  sessionId: props.conversationSessionId,
}));

type DisplayConversationTurn = {
  id: string;
  goalObjective?: string;
  firstMessageId?: string;
  startedAt?: string;
  endedAt?: string;
  userMessages: (Extract<TimelineMessage, { type: "user-message" }> & { mentions?: AiSessionMentionSpan[]; trigger?: AiSessionMessageTrigger })[];
  history: TimelineTurnNode[];
  latestResponse?: TimelineMessage;
  toolActivityWindow: AiSessionToolActivityWindowState;
  timelineStatus: AiSessionTurnTimelineState["status"];
  timelineError?: string;
  retryWarning?: string;
};

const sourceTurns = computed(() => props.session?.turns || props.storedTurns);
const turns = computed<DisplayConversationTurn[]>(() => sourceTurns.value.map((turn) => {
  const state = props.turnTimelines[turn.id] || { status: "idle" as const, items: [] };
  const timeline = compactTimelineForTurn(state.items, turn, state.pendingResponseId);
  const toolActivityWindow = props.toolActivityWindows[turn.id] || { status: "idle" as const, items: [], total: 0, truncated: false };
  const retainedUserMessages = "userMessages" in turn && Array.isArray(turn.userMessages) ? turn.userMessages : [];
  const userMessages = aiSessionUserMessageSegments(retainedUserMessages, {
    id: `${turn.id}:user-summary`, text: turn.userPrompt?.trim(),
  }).map((message) => ({ ...message, turnId: turn.id, type: "user-message" as const }));
  const responseText = turn.lastMessage?.trim() || (!props.session ? turn.summary?.trim() : "");
  const lastMessageItemId = "lastMessageItemId" in turn && typeof turn.lastMessageItemId === "string"
    ? turn.lastMessageItemId
    : `${turn.id}:ai-summary`;
  const latestResponse = responseText
    ? {
        id: lastMessageItemId,
        turnId: turn.id,
        type: "ai-message" as const,
        text: responseText,
      }
    : undefined;
  return {
    id: turn.id,
    goalObjective: turnGoalObjective(props.session, turn),
    firstMessageId: retainedUserMessages.length ? userMessages[0]?.id : undefined,
    startedAt: turn.startedAt,
    endedAt: turnElapsedEnd(turn),
    userMessages,
    history: timeline.history,
    latestResponse,
    toolActivityWindow,
    timelineStatus: state.status,
    timelineError: state.error,
    retryWarning: timeline.retryWarning,
  };
}));
const expandedPromptTurns = ref<Record<string, boolean>>({});
const promptTurns = computed(() => turns.value.map((turn) => {
  const adjustments = turn.userMessages.slice(1);
  const historyExpanded = Boolean(expandedPromptTurns.value[turn.id]);
  return {
    id: turn.id,
    startedAt: turn.startedAt,
    firstMessage: turn.userMessages[0],
    adjustments,
    middleAdjustments: adjustments.slice(0, -1),
    lastAdjustment: adjustments[adjustments.length - 1],
    historyExpanded,
    text: joinAiSessionUserMessageText(turn.userMessages),
  };
}));
const copiedPromptId = ref("");
const timelineElement = ref<HTMLElement>();
const conversationMotion = inject(conversationSendPromptKey, undefined);
let latestHeight: ReturnType<typeof observeLatestTurnHeight> | undefined;
const scrollElement = ref<HTMLElement>();
const scrollMargin = ref(0);
const timelineOverscan = ref(1);
const disclosureAnimationActive = ref(false);
const layoutAnimationCount = ref(0);
let overscanRestoreTimer: ReturnType<typeof setTimeout> | undefined;
let stickyUserMessageId: string | undefined;
let stickyUserMessageFrame = 0;
let copiedTurnTimer: ReturnType<typeof setTimeout> | undefined;
let disclosureAnimationTimer: ReturnType<typeof setTimeout> | undefined;
const VIRTUALIZER_ANCHOR = "end" as const;
const scrollAdjustmentSuppressed = computed(() => disclosureAnimationActive.value || layoutAnimationCount.value > 0);
const turnVirtualizer = useVirtualizer(computed(() => ({
  count: turns.value.length,
  estimateSize: () => 420,
  // End anchoring queues per-frame height deltas behind scrollToFn; replaying
  // them after a layout animation looks like one late scroll jump.
  anchorTo: scrollAdjustmentSuppressed.value ? "start" : VIRTUALIZER_ANCHOR,
  gap: conversationMotion ? 0 : 24,
  initialOffset: () => {
    const estimatedHeight = turns.value.length * 420 + Math.max(0, turns.value.length - 1) * 24;
    const viewportHeight = typeof window === "undefined" ? 800 : Math.max(320, window.innerHeight);
    const overflow = estimatedHeight - viewportHeight;
    // A non-zero virtual offset survives until the scroll element reports its
    // real position. Only pre-anchor when the estimate proves the conversation
    // must scroll; otherwise a short conversation can render its first Turn
    // outside the viewport without ever emitting a corrective scroll event.
    return overflow > viewportHeight ? overflow : 0;
  },
  getItemKey: (index: number) => turns.value[index]?.id || index,
  getScrollElement: () => scrollElement.value || null,
  overscan: timelineOverscan.value,
  scrollEndThreshold: 48,
  scrollMargin: scrollMargin.value,
  measureElement: (element) => Math.ceil(element.getBoundingClientRect().height),
  scrollToFn: (offset, options, instance) => {
    const conversationStage = (timelineElement.value ?? scrollElement.value)?.closest(".ai-session-conversation-stage");
    if (conversationStage && conversationStage.querySelectorAll(":scope > .ai-session-conversation-layer:not(.is-outgoing-overlay)").length > 1) return;
    if (options.adjustments && (disclosureAnimationActive.value || scrollElement.value?.closest(".is-user-layout-changing"))) return;
    elementScroll(offset, options, instance);
  },
})));
const virtualTurns = computed(() => turnVirtualizer.value.getVirtualItems());
const virtualTotalSize = computed(() => turnVirtualizer.value.getTotalSize());

watch(scrollAdjustmentSuppressed, (active) => {
  turnVirtualizer.value.shouldAdjustScrollPositionOnItemSizeChange = active ? () => false : undefined;
}, { immediate: true, flush: "sync" });

function syncScrollElement() {
  const viewport = timelineElement.value?.closest<HTMLElement>("[data-task-handoff-scroll-viewport]");
  if (scrollElement.value !== viewport) {
    detachViewportListeners(scrollElement.value);
    attachViewportListeners(viewport);
  }
  scrollElement.value = viewport || undefined;
  if (!viewport || !timelineElement.value) {
    scrollMargin.value = 0;
    return;
  }
  scrollMargin.value = timelineElement.value.getBoundingClientRect().top
    - viewport.getBoundingClientRect().top
    + viewport.scrollTop;
  scheduleStickyUserMessageUpdate();
}

function attachViewportListeners(viewport?: HTMLElement | null) {
  viewport?.addEventListener("scroll", handleViewportScroll, { passive: true });
}

function detachViewportListeners(viewport?: HTMLElement) {
  viewport?.removeEventListener("scroll", handleViewportScroll);
}

function handleDisclosureClick(event: MouseEvent) {
  if (event.button !== 0 || event.defaultPrevented) return;
  const target = event.target;
  if (!(target instanceof Element) || !target.closest("button[aria-expanded]")) return;
  disclosureAnimationActive.value = true;
  clearTimeout(disclosureAnimationTimer);
  disclosureAnimationTimer = setTimeout(() => {
    disclosureAnimationActive.value = false;
  }, 240);
}

function beginLayoutAnimation() {
  layoutAnimationCount.value += 1;
}

function endLayoutAnimation() {
  layoutAnimationCount.value = Math.max(0, layoutAnimationCount.value - 1);
}

function handleViewportScroll() {
  scheduleStickyUserMessageUpdate();
}

function updateStickyUserMessage(turnId: string) {
  if (stickyUserMessageId === turnId) return;
  stickyUserMessageId = turnId;
  const turn = turns.value.find((item) => item.id === turnId);
  const text = turn ? joinAiSessionUserMessageText(turn.userMessages) : "";
  emit("stickyUserMessageChange", turn && text ? { id: turn.id, text } : undefined);
}

function scheduleStickyUserMessageUpdate() {
  cancelAnimationFrame(stickyUserMessageFrame);
  if (!props.stickyEnabled) return;
  stickyUserMessageFrame = requestAnimationFrame(() => {
    const timeline = timelineElement.value;
    const viewport = scrollElement.value;
    if (!timeline || !viewport || !props.stickyEnabled || !virtualTurns.value.length) return;

    const viewportTop = viewport.getBoundingClientRect().top;
    let nearestId = "";
    let nearestTop = Number.NEGATIVE_INFINITY;
    for (const node of timeline.querySelectorAll<HTMLElement>('[data-role="user-message"]')) {
      const naturalTop = node.getBoundingClientRect().top - viewportTop + viewport.scrollTop;
      if (naturalTop <= viewport.scrollTop + 0.5 && naturalTop > nearestTop) {
        nearestId = node.dataset.messageId || "";
        nearestTop = naturalTop;
      }
    }
    if (!nearestId && stickyUserMessageId === undefined && !props.turnBodiesReady) return;
    updateStickyUserMessage(nearestId);
  });
}

function releaseVirtualTurn(node: VNode) {
  if (latestHeight && latestHeight.row === node.el) {
    latestHeight.dispose();
    latestHeight = undefined;
  }
}

function syncTurnHeight(row: HTMLElement, index: number) {
  if (!conversationMotion || !props.session || typeof ResizeObserver === "undefined") return;
  if (!isLatestTurn(index)) {
    if (latestHeight?.row === row && !conversationMotion.motion.sendingFrom(props.session.id, turns.value[index].id)) {
      latestHeight.dispose();
      latestHeight = undefined;
    }
    return;
  }
  if (latestHeight?.row === row) {
    latestHeight.measure();
    return;
  }
  const entering = conversationMotion.motion.entering(props.session.id, turns.value[index].id);
  const previousRow = latestHeight?.row;
  const previousIndex = Number(previousRow?.dataset.index);
  const transfer = entering && previousRow && previousIndex >= 0 && previousIndex === index - 1
    && conversationMotion.motion.sendingFrom(props.session.id, turns.value[previousIndex].id);
  const before = transfer ? previousRow.getBoundingClientRect().height : 0;
  latestHeight?.dispose();
  const after = transfer ? previousRow.getBoundingClientRect().height : 0;
  latestHeight = observeLatestTurnHeight(row, row.firstElementChild as HTMLElement, {
    entering,
    initialHeight: Math.max(0, Math.round(before - after)),
    canAnimateGrowth: () => conversationMotion.following() && !disclosureAnimationActive.value,
    onAnimating(active) {
      if (active) {
        acquireTransitionScrollAnchor(row);
        beginLayoutAnimation();
      } else {
        releaseTransitionScrollAnchor(row);
        endLayoutAnimation();
      }
    },
  });
  if (before !== after) turnVirtualizer.value.resizeItem(previousIndex, Math.ceil(after));
}

watch(() => conversationMotion?.following(), (following) => {
  if (!following) latestHeight?.settle();
});

function measureVirtualTurn(element: unknown) {
  if (!(element instanceof HTMLElement)) return;
  const index = Number(element.dataset.index);
  if (!Number.isInteger(index)) return;
  syncTurnHeight(element, index);
  turnVirtualizer.value.measureElement(element);
  // TanStack deliberately skips its synchronous measurement path during a
  // user scroll and waits for ResizeObserver. For these dynamic Turn rows that
  // leaves the estimate in the DOM for one paint; the later correction then
  // looks like a jump on the first upward pass. The Vue ref runs after the row
  // is patched but before paint, so commit the first real size here while still
  // keeping measureElement registered for subsequent content changes.
  turnVirtualizer.value.resizeItem(index, Math.ceil(element.getBoundingClientRect().height));
  if (conversationMotion && isLatestTurn(index) && props.session) {
    const prompt = promptTurns.value[index];
    if (prompt.firstMessage) conversationMotion.motion.rendered({
      sessionId: props.session.id,
      turnId: prompt.id,
      messageId: turns.value[index].firstMessageId,
      hasAttachments: Boolean(prompt.firstMessage.attachments?.length),
      row: element,
    });
  }
}

function commitVirtualTurnLayout(index: number, element: HTMLElement) {
  const turn = element.closest<HTMLElement>(".ai-session-timeline-turn");
  if (turn && latestHeight?.row === turn) latestHeight.measure();
  if (turn) turnVirtualizer.value.resizeItem(index, Math.ceil(turn.getBoundingClientRect().height));
  void nextTick(() => emit("layoutCommitted"));
}

function isLatestTurn(index: number) {
  if (index !== turns.value.length - 1) return false;
  const currentId = props.session?.activeTurnId || props.session?.latestTurnRef?.id;
  const turn = props.session?.turns?.[index];
  return !currentId || turn?.id === currentId || turn?.providerTurnId === currentId;
}

function sessionTurn(turnId: string): AiSessionTurn | undefined {
  return props.session?.turns?.find((turn) => turn.id === turnId || turn.providerTurnId === turnId);
}

function continuableTurn(turnId: string): AiSessionTurn | undefined {
  const turn = completedTurn(turnId);
  return props.session?.actions?.fork === true && turn?.providerTurnId
    ? turn
    : undefined;
}

function completedTurn(turnId: string): AiSessionTurn | undefined {
  const turn = sessionTurn(turnId);
  return turn?.status === "completed" ? turn : undefined;
}

function turnTime(turnId: string) {
  const turn = sessionTurn(turnId);
  return turn?.completedAt || turn?.startedAt || "";
}

function formatTurnTime(value: string) {
  if (!value) return "";
  return new Intl.DateTimeFormat(locale.value, {
    weekday: "short",
    hour: "2-digit",
    minute: "2-digit",
  }).format(new Date(value));
}

function formatTurnDateTime(value: string) {
  if (!value) return "";
  return new Intl.DateTimeFormat(locale.value, {
    dateStyle: "medium",
    timeStyle: "medium",
  }).format(new Date(value));
}

function togglePromptHistory(event: MouseEvent, turnId: string) {
  if (expandedPromptTurns.value[turnId]) beginDisclosureTransition(event.currentTarget as Element);
  expandedPromptTurns.value = {
    ...expandedPromptTurns.value,
    [turnId]: !expandedPromptTurns.value[turnId],
  };
}

async function copyTurnPrompt(prompt?: { id: string; text: string }) {
  if (!prompt?.text || !navigator.clipboard?.writeText) return;
  try {
    await navigator.clipboard.writeText(prompt.text);
  } catch {
    return;
  }
  copiedPromptId.value = prompt.id;
  clearTimeout(copiedTurnTimer);
  copiedTurnTimer = setTimeout(() => {
    if (copiedPromptId.value === prompt.id) copiedPromptId.value = "";
  }, 1_500);
}

function turnUserPrompt(index: number) {
  return promptTurns.value[index]?.text || "";
}

function continueFromTurn(turnId: string) {
  const turn = continuableTurn(turnId);
  if (turn) emit("continueFromTurn", turn.id);
}

onMounted(() => {
  overscanRestoreTimer = setTimeout(() => {
    overscanRestoreTimer = undefined;
    timelineOverscan.value = 3;
  }, 360);
  void nextTick(() => {
    syncScrollElement();
  });
  window.addEventListener("resize", syncScrollElement);
});
onBeforeUnmount(() => {
  clearTimeout(copiedTurnTimer);
  clearTimeout(disclosureAnimationTimer);
  clearTimeout(overscanRestoreTimer);
  cancelAnimationFrame(stickyUserMessageFrame);
  detachViewportListeners(scrollElement.value);
  window.removeEventListener("resize", syncScrollElement);
});
watch([() => props.stickyEnabled, () => props.turnBodiesReady], scheduleStickyUserMessageUpdate, { flush: "post" });
watch(() => props.turnTimelines, () => void nextTick(scheduleStickyUserMessageUpdate), { flush: "post" });
watch(virtualTurns, () => void nextTick(scheduleStickyUserMessageUpdate), { flush: "post" });
watch(virtualTotalSize, () => void nextTick(() => emit("layoutCommitted")), { flush: "post" });
watch(() => turns.value.length, () => void nextTick(syncScrollElement));
watch([() => props.initialTurnId, () => turns.value.length], async ([turnId]) => {
  if (!turnId) return;
  await nextTick();
  requestAnimationFrame(() => {
    const index = turns.value.findIndex((turn) => turn.id === turnId);
    if (index >= 0) turnVirtualizer.value.scrollToIndex(index, { align: "center" });
  });
}, { flush: "post" });
</script>

<style scoped>
.ai-session-timeline {
  position: relative;
  min-width: 0;
}

.ai-session-timeline.is-disclosure-animating,
.ai-session-timeline.is-disclosure-animating * {
  overflow-anchor: none !important;
}

.ai-session-timeline-virtual-list {
  position: relative;
  width: 100%;
  min-width: 0;
}

.ai-session-timeline-turn {
  position: absolute;
  top: 0;
  left: 0;
  width: 100%;
}

.ai-session-timeline-turn-content {
  display: grid;
  gap: 24px;
  min-width: 0;
}

.ai-session-timeline-turn-content.has-turn-spacing { padding-top: 24px; }

.is-turn-entering :deep(.ai-session-turn-history),
.is-turn-entering :deep(.ai-session-turn-history-status) {
  animation: turn-status-enter 160ms ease-out 80ms backwards;
}

.is-turn-entering :deep(.ai-session-tool-activity) {
  animation: turn-status-enter 160ms ease-out 120ms backwards;
}

@keyframes turn-status-enter {
  from { opacity: 0; }
  to { opacity: 1; }
}

/* The outer TanStack list owns offscreen sizing for each mounted turn. */
.ai-session-timeline-turn :deep(.markdown-renderer) {
  content-visibility: visible;
  contain-intrinsic-size: none;
}

.ai-session-timeline-response {
  display: grid;
  gap: 8px;
  min-width: 0;
}

.ai-session-timeline-prompt-message {
  display: grid;
  gap: 7px;
  min-width: 0;
}

.ai-session-timeline-message {
  display: grid;
  gap: 7px;
  min-width: 0;
}

.ai-session-timeline-prompt-history {
  display: grid;
  padding-left: 7px;
}

.ai-session-timeline-prompt-history-content {
  display: grid;
  gap: 12px;
  padding: 0 0 0 12px;
  border-left: 1px solid var(--line-subtle);
}

.ai-session-timeline-prompt-history-toggle,
.ai-session-timeline-prompt-history-label {
  display: inline-flex;
  align-items: center;
  justify-self: start;
  gap: 3px;
  height: 20px;
  border: 0;
  padding: 0;
  background: transparent;
  color: var(--text-muted);
  font: inherit;
  font-size: 12px;
  letter-spacing: 0.02em;
  line-height: 20px;
  opacity: 0.6;
}

.ai-session-timeline-prompt-history-toggle {
  cursor: pointer;
}

.ai-session-timeline-prompt-history-label {
  cursor: default;
}

.ai-session-timeline-prompt-history-toggle:hover,
.ai-session-timeline-prompt-history-toggle:focus-visible {
  color: var(--text);
  opacity: 1;
  outline: none;
}

.ai-session-timeline-prompt-history-toggle svg {
  transition: transform 180ms ease;
}

.ai-session-timeline-prompt-history-toggle svg.open {
  transform: rotate(180deg);
}

.prompt-history-disclosure-enter-active,
.prompt-history-disclosure-leave-active {
  overflow: hidden;
  transition: height 180ms ease, opacity 180ms ease;
  will-change: height;
}

.prompt-history-disclosure-enter-from,
.prompt-history-disclosure-leave-to {
  opacity: 0;
}

.ai-session-timeline-prompt-message :deep(.ai-session-message-attachments) {
  margin-bottom: 0;
}

.ai-session-timeline-user-message {
  justify-self: end;
  display: grid;
  justify-items: end;
  width: fit-content;
  max-width: min(78%, 620px);
  min-width: 0;
}

.ai-session-timeline-message {
  max-width: 100%;
  transform-origin: bottom right;
  border-radius: 14px;
  background: var(--ai-session-user-message-bg, var(--surface-hover));
  padding: 12px 14px;
  color: var(--text);
  font-size: 14px;
  line-height: 1.55;
  user-select: text;
  -webkit-user-select: text;
}

.ai-session-timeline-message:has(> .ai-session-timeline-prompt-message:only-child .ai-session-trigger-message) {
  border-radius: 0;
  background: transparent;
  padding: 0;
}

.ai-session-user-message-actions {
  display: flex;
  min-height: 26px;
  align-items: center;
  margin-top: 8px;
  color: var(--text-muted);
  font-size: 13px;
  line-height: 20px;
  opacity: 0;
  pointer-events: none;
  transition: opacity 120ms ease;
}

.ai-session-timeline-user-message:hover .ai-session-user-message-actions,
.ai-session-timeline-user-message:focus-within .ai-session-user-message-actions {
  opacity: 1;
  pointer-events: auto;
}

.ai-session-user-message-actions :deep(.ai-session-user-message-copy) {
  width: 26px;
  height: 26px;
  padding: 0;
  color: inherit;
}

.ai-session-user-message-actions :deep(.ai-session-user-message-copy svg) {
  width: 13px;
  height: 13px;
}

.ai-session-user-message-actions .ai-session-turn-time {
  padding-inline: 6px;
  font-size: 13px;
  line-height: 20px;
  white-space: nowrap;
}

@media (hover: none) {
  .ai-session-user-message-actions {
    opacity: 1;
    pointer-events: auto;
  }
}

@media (prefers-reduced-motion: reduce) {
  .ai-session-timeline-prompt-history-toggle svg {
    transition-duration: 0ms;
  }

  .prompt-history-disclosure-enter-active,
  .prompt-history-disclosure-leave-active {
    transition-duration: 0ms;
  }
}

.ai-session-timeline-message :deep(.markdown-content),
.ai-session-timeline-message :deep(.markdown-content > *) {
  max-width: 100%;
  overflow-wrap: anywhere;
}

.ai-session-timeline-stored-response {
  min-width: 0;
  color: var(--text);
  font-size: 14px;
  line-height: 1.55;
  user-select: text;
  -webkit-user-select: text;
}

.ai-session-timeline-stored-response :deep(.markdown-content),
.ai-session-timeline-stored-response :deep(.markdown-content > *) {
  max-width: 100%;
  overflow-wrap: anywhere;
}

.ai-session-timeline-stored-response :deep(.markdown-content > :first-child) { margin-top: 0; }
.ai-session-timeline-stored-response :deep(.markdown-content > :last-child) { margin-bottom: 0; }
</style>

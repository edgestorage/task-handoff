<template>
  <div class="ai-session-conversation-stage" :data-state="detailState" :aria-busy="detailState === 'loading'">
    <Transition
      name="ai-session-message-fade"
      appear
      @before-enter="beginConversationTransition"
      @after-enter="finishConversationTransition"
      @enter-cancelled="finishConversationTransition"
      @before-leave="beginConversationTransition"
      @after-leave="finishConversationTransition"
      @leave-cancelled="finishConversationTransition"
    >
    <div :key="`session:${session.id}`" class="ai-session-conversation-layer">
    <Transition
      name="ai-session-message-fade"
      @before-enter="beginConversationTransition"
      @after-enter="finishConversationTransition"
      @enter-cancelled="finishConversationTransition"
      @before-leave="beginConversationTransition"
      @after-leave="finishConversationTransition"
      @leave-cancelled="finishConversationTransition"
    >
    <div v-if="detailState !== 'ready'" key="conversation-pending" class="ai-session-conversation-detail-state" :data-state="detailState">
      <div v-if="detailState !== 'error'" class="ai-session-conversation-detail-loading">
        <div class="ai-session-conversation-detail-skeleton" aria-hidden="true">
          <div class="ai-session-conversation-detail-skeleton-meta">
            <span class="is-dot" />
            <span class="is-meta" />
          </div>
          <div class="ai-session-conversation-detail-skeleton-body">
            <span class="is-wide" />
            <span class="is-medium" />
            <span class="is-long" />
            <span class="is-short" />
          </div>
          <div class="ai-session-conversation-detail-skeleton-activity">
            <span class="is-activity-icon" />
            <span class="is-activity" />
          </div>
        </div>
      </div>
      <div v-else class="ai-session-conversation-detail-state-label">
        <RotateCcw :size="16" aria-hidden="true" />
        <span>{{ t("sessions.detail.loadFailed") }}</span>
        <Button variant="outline" size="sm" @click="$emit('retryDetail')">
          {{ t("sessions.detail.retry") }}
        </Button>
      </div>
    </div>
    <div
      v-else
      key="conversation-ready"
      class="ai-session-conversation-content-layer"
      :class="{ 'is-content-reveal-pending': !contentRevealed }"
    >
      <div v-if="mode === 'full'" class="ai-session-conversation-timeline-state">
        <AiSessionTimelineView
          v-if="aiSessionTurns(session).length"
          :allow-save-preset="allowSavePreset"
          :busy="busy"
          :can-interrupt="canInterrupt"
          :can-resolve-approval="canResolveApproval"
          :approval-decisions="approvalDecisions"
          :instance-id="instanceId"
          :conversation-session-id="session.id"
          :file-links="fileLinks"
          :session="session"
          :turn-bodies-ready="turnBodiesReady"
          :turn-timelines="turnTimelines"
          :tool-activity-windows="toolActivityWindows"
          :supports-tool-activity="supportsToolActivity"
          :runtime-path-access="runtimePathAccess"
          :reference-action="referenceAction"
          @edit-queued-message="$emit('editQueuedMessage', $event)"
          @open-file="$emit('openFile', $event)"
          @add-to-conversation="$emit('addToConversation', $event)"
          @steer-queued-message="$emit('steerQueuedMessage', $event)"
          @retry-queued-message="$emit('retryQueuedMessage', $event)"
          @remove-queued-message="$emit('removeQueuedMessage', $event)"
          @reorder-queued-messages="$emit('reorderQueuedMessages', $event)"
          @resolve-approval="$emit('resolveApproval', $event)"
          @sticky-user-message-change="$emit('stickyUserMessageChange', $event)"
          @continue-from-turn="$emit('continueFromTurn', $event)"
          @save-as-preset="$emit('saveAsPreset', $event)"
          @layout-will-change="$emit('layoutWillChange')"
          @layout-committed="$emit('layoutCommitted')"
          @load-turn-timeline="(turnId, force) => $emit('loadTurnTimeline', turnId, force)"
          @load-tool-activity-window="(turnId) => $emit('loadToolActivityWindow', turnId)"
        />
        <span v-else>{{ t("sessions.timeline.noHistory") }}</span>
      </div>
      <AiSessionResult
        v-else
        :busy="busy"
        :can-interrupt="canInterrupt"
        :can-pause-queue="canPauseQueue"
        :can-resolve-approval="canResolveApproval"
        :approval-decisions="approvalDecisions"
        :instance-id="instanceId"
        :file-links="fileLinks"
        :is-latest="promptIndex >= promptCount - 1"
        :provider-turn-id="selectedTurn?.providerTurnId"
        :response-content="detailState === 'ready' ? compactResponseContent : ''"
        :retry-warning="selectedTimeline.retryWarning"
        :show-queue="queuePlacement === 'detail'"
        :turn-started-at="selectedTurn?.startedAt"
        :turn-ended-at="turnElapsedEnd(selectedTurn)"
        :session="session"
        :turn-id="selectedTurn?.id"
        :activities="selectedToolActivityWindow.items"
        :activity-history="selectedTimeline.history"
        :activity-history-status="selectedTurnState.status"
        :activity-history-error="selectedTurnState.error"
        :activity-interactive="activityInteractive"
        :activity-loaded="selectedToolActivityWindow.status === 'ready'"
        :activity-loading="selectedToolActivityWindow.status === 'loading'"
        :activity-error="selectedToolActivityWindow.error"
        :activity-unavailable="!supportsToolActivity"
        :runtime-path-access="runtimePathAccess"
        @layout-will-change="$emit('layoutWillChange')"
        @layout-committed="$emit('layoutCommitted')"
        @load-activity-history="$emit('loadTurnTimeline', selectedTurn?.id || '')"
        @load-tool-activity="$emit('loadToolActivityWindow', selectedTurn?.id || '')"
        @retry-activity-history="$emit('loadTurnTimeline', selectedTurn?.id || '', true)"
        @edit-queued-message="$emit('editQueuedMessage', $event)"
        @open-file="$emit('openFile', $event)"
        @add-to-conversation="$emit('addToConversation', $event)"
        @steer-queued-message="$emit('steerQueuedMessage', $event)"
        @retry-queued-message="$emit('retryQueuedMessage', $event)"
        @remove-queued-message="$emit('removeQueuedMessage', $event)"
        @reorder-queued-messages="$emit('reorderQueuedMessages', $event)"
        @set-queue-paused="$emit('setQueuePaused', $event)"
        @resolve-approval="$emit('resolveApproval', $event)"
      >
        <template #turn-footer>
          <AiSessionTurnActions
            v-if="compactCompletedTurn && compactResponseContent"
            :allow-save-preset="allowSavePreset"
            :busy="busy"
            :can-continue="compactCanContinue"
            :content="compactResponseContent"
            :timestamp="compactTurnTime"
            @continue="$emit('continueFromTurn', compactCompletedTurn.id)"
            @save-as-preset="$emit('saveAsPreset', { turnId: compactCompletedTurn.id, prompt: compactUserPrompt })"
          />
        </template>
      </AiSessionResult>
      <section v-if="showSessionError" class="ai-session-conversation-error" role="alert">
        <TriangleAlert :size="18" aria-hidden="true" />
        <div>
          <strong>{{ t("sessions.detail.sessionError") }}</strong>
          <p>{{ session.error || t("sessions.detail.noErrorDetail") }}</p>
        </div>
      </section>
    </div>
    </Transition>
    </div>
    </Transition>
  </div>
</template>

<script setup lang="ts">
import { RotateCcw, TriangleAlert } from "@lucide/vue";
import { computed, onBeforeUnmount, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import type { AiSessionSummary } from "../../api/types";
import type { AiSessionReference } from "@task-handoff/protocol/ai-sessions";
import type { AiSessionTurnTimelineState } from "../../apps/control-plane/useAiSessionTimelineStore";
import type { AiSessionToolActivityWindowState } from "../../apps/control-plane/useAiSessionToolActivityWindow";
import { aiSessionTurns, displayAiSessionResponse } from "../../apps/control-plane/useInstanceSessions";
import { compactTimelineForTurn, turnElapsedEnd } from "./timelineActivities";
import { useAiSessionQueuePlacement } from "../../apps/control-plane/useAiSessionQueuePlacement";
import AiSessionResult from "./AiSessionResult.vue";
import AiSessionTimelineView from "./AiSessionTimelineView.vue";
import AiSessionTurnActions from "./AiSessionTurnActions.vue";
import { Button } from "../ui/button";
import type { AiSessionMentionReferenceAction } from "./resourceMentionNavigation";

type AiSessionDetailState = "loading" | "ready" | "error";

const props = withDefaults(defineProps<{
  activityInteractive?: boolean;
  allowSavePreset?: boolean;
  busy?: boolean;
  canInterrupt?: boolean;
  canPauseQueue?: boolean;
  canResolveApproval?: boolean;
  approvalDecisions?: Array<"allow" | "deny" | "skip">;
  fileLinks?: boolean;
  detailState?: AiSessionDetailState;
  instanceId: string;
  mode: "compact" | "full";
  promptCount: number;
  promptIndex: number;
  session: AiSessionSummary;
  selectedTurnState?: AiSessionTurnTimelineState;
  turnBodiesReady?: boolean;
  turnTimelines?: Record<string, AiSessionTurnTimelineState>;
  toolActivityWindows?: Record<string, AiSessionToolActivityWindowState>;
  supportsToolActivity?: boolean;
  runtimePathAccess?: "desktop-local";
  referenceAction?: (reference: AiSessionReference) => AiSessionMentionReferenceAction | undefined;
}>(), {
  activityInteractive: true,
  allowSavePreset: true,
  busy: false,
  canInterrupt: false,
  canPauseQueue: false,
  canResolveApproval: false,
  approvalDecisions: () => ["allow", "deny", "skip"],
  fileLinks: false,
  detailState: "ready",
  selectedTurnState: () => ({ status: "ready", items: [] }),
  turnBodiesReady: true,
  turnTimelines: () => ({}),
  toolActivityWindows: () => ({}),
  supportsToolActivity: true,
});

const emit = defineEmits<{
  continueFromTurn: [turnId: string];
  saveAsPreset: [payload: { turnId: string; prompt: string }];
  editQueuedMessage: [payload: { queueId: string; message: string }];
  layoutCommitted: [];
  layoutWillChange: [];
  loadTurnTimeline: [turnId: string, force?: boolean];
  loadToolActivityWindow: [turnId: string];
  openFile: [href: string];
  addToConversation: [content: string];
  removeQueuedMessage: [queueId: string];
  reorderQueuedMessages: [payload: { expectedRevision: number; queueIds: string[] }];
  resolveApproval: [decision: "allow" | "deny" | "skip"];
  retryQueuedMessage: [queueId: string];
  setQueuePaused: [paused: boolean];
  retryDetail: [];
  steerQueuedMessage: [queueId: string];
  stickyUserMessageChange: [message: { id: string; text: string } | undefined];
  transitioningChange: [transitioning: boolean];
}>();

const { t } = useI18n();
const { queuePlacement } = useAiSessionQueuePlacement();
const selectedTurn = computed(() => aiSessionTurns(props.session)[props.promptIndex]);
const selectedToolActivityWindow = computed<AiSessionToolActivityWindowState>(() => (
  props.toolActivityWindows[selectedTurn.value?.id || ""] || { status: "idle", items: [], total: 0, truncated: false }
));
const compactResponseContent = computed(() => displayAiSessionResponse(props.session, props.promptIndex, t));
const showSessionError = computed(() => props.session.status === "failed"
  && (props.mode === "full" || props.promptIndex >= props.promptCount - 1));
const compactCompletedTurn = computed(() => selectedTurn.value?.status === "completed" ? selectedTurn.value : undefined);
const compactCanContinue = computed(() => Boolean(props.session.actions?.fork && compactCompletedTurn.value?.providerTurnId));
const compactTurnTime = computed(() => {
  const turn = compactCompletedTurn.value;
  return turn?.completedAt || turn?.startedAt || "";
});
const compactUserPrompt = computed(() => selectedTurn.value?.userPrompt?.trim() || "");
const selectedTimeline = computed(() => compactTimelineForTurn(props.selectedTurnState.items, selectedTurn.value));
let activeConversationTransitions = 0;
const CONTENT_REVEAL_DURATION_MS = 180;
const contentRevealed = ref(false);
let contentRevealFrame = 0;
let contentRevealFinishTimer: ReturnType<typeof setTimeout> | undefined;
let contentRevealTransitionActive = false;

function beginConversationTransition() {
  activeConversationTransitions += 1;
  if (activeConversationTransitions === 1) emit("transitioningChange", true);
}

function finishConversationTransition() {
  if (activeConversationTransitions <= 0) return;
  activeConversationTransitions -= 1;
  if (activeConversationTransitions === 0) emit("transitioningChange", false);
}

function finishContentReveal() {
  if (!contentRevealTransitionActive) return;
  contentRevealTransitionActive = false;
  finishConversationTransition();
}

function cancelContentReveal() {
  if (contentRevealFrame) cancelAnimationFrame(contentRevealFrame);
  contentRevealFrame = 0;
  if (contentRevealFinishTimer) clearTimeout(contentRevealFinishTimer);
  contentRevealFinishTimer = undefined;
  finishContentReveal();
}

function prefersReducedMotion() {
  return typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true;
}

function startContentReveal() {
  cancelContentReveal();
  contentRevealed.value = false;
  if (
    props.detailState !== "ready"
    || prefersReducedMotion()
    || (typeof document !== "undefined" && document.visibilityState === "hidden")
  ) {
    contentRevealed.value = true;
    return;
  }

  const sessionId = props.session.id;
  const stillCurrent = () => props.session.id === sessionId && props.detailState === "ready";
  contentRevealTransitionActive = true;
  beginConversationTransition();

  const reveal = () => {
    if (!stillCurrent()) {
      finishContentReveal();
      return;
    }
    contentRevealed.value = true;
    contentRevealFinishTimer = setTimeout(() => {
      contentRevealFinishTimer = undefined;
      finishContentReveal();
    }, CONTENT_REVEAL_DURATION_MS);
  };

  // Wait for an actual frame with the content painted at opacity 0 before
  // starting the fade. Long conversations can block the first render longer
  // than the transition itself, which otherwise makes the content appear at
  // full opacity in its first visible frame.
  contentRevealFrame = requestAnimationFrame(() => {
    contentRevealFrame = requestAnimationFrame(() => {
      contentRevealFrame = 0;
      reveal();
    });
  });
}

watch(
  [() => props.session.id, () => props.detailState] as const,
  () => startContentReveal(),
  { immediate: true, flush: "pre" },
);

onBeforeUnmount(cancelContentReveal);
</script>

<style scoped>
.ai-session-conversation-stage {
  position: relative;
  display: grid;
  min-width: 0;
}

.ai-session-conversation-layer {
  display: grid;
  grid-area: 1 / 1;
  align-self: start;
  min-width: 0;
}

.ai-session-conversation-layer > * {
  grid-area: 1 / 1;
  align-self: start;
  min-width: 0;
}

.ai-session-conversation-content-layer {
  transition: opacity 180ms ease;
}

.ai-session-conversation-content-layer.is-content-reveal-pending {
  opacity: 0;
}

.ai-session-message-fade-enter-active,
.ai-session-message-fade-leave-active {
  transition: opacity 180ms ease;
}

.ai-session-message-fade-enter-from,
.ai-session-message-fade-leave-to {
  opacity: 0;
}

.ai-session-message-fade-leave-active {
  pointer-events: none;
}

.ai-session-conversation-detail-state {
  align-content: start;
  color: var(--text-muted);
  display: grid;
  font-size: 12px;
  gap: 18px;
  min-height: clamp(150px, 24vh, 220px);
  padding: 16px 0 24px;
}

.ai-session-conversation-detail-state-label {
  align-items: center;
  display: flex;
  gap: 8px;
  min-height: 30px;
}

.ai-session-conversation-detail-loading {
  display: grid;
  gap: 18px;
}

.ai-session-conversation-detail-state-label > button {
  margin-left: 4px;
}

.ai-session-conversation-detail-skeleton {
  animation: ai-session-conversation-detail-reveal 120ms ease 250ms forwards;
  display: grid;
  gap: 20px;
  opacity: 0;
  width: min(820px, 88%);
}

.ai-session-conversation-detail-skeleton span {
  animation: ai-session-conversation-detail-pulse 1.2s ease-in-out infinite;
  background: var(--surface-hover);
  border-radius: 6px;
  display: block;
}

.ai-session-conversation-detail-skeleton-meta,
.ai-session-conversation-detail-skeleton-activity {
  align-items: center;
  display: flex;
  gap: 9px;
}

.ai-session-conversation-detail-skeleton-body {
  display: grid;
  gap: 10px;
}

.ai-session-conversation-detail-skeleton .is-dot {
  border-radius: 50%;
  height: 10px;
  width: 10px;
}

.ai-session-conversation-detail-skeleton .is-meta { height: 9px; width: 126px; }
.ai-session-conversation-detail-skeleton-body > span { height: 10px; }
.ai-session-conversation-detail-skeleton .is-wide { width: 96%; }
.ai-session-conversation-detail-skeleton .is-medium { width: 74%; }
.ai-session-conversation-detail-skeleton .is-long { width: 86%; }
.ai-session-conversation-detail-skeleton .is-short { width: 48%; }
.ai-session-conversation-detail-skeleton .is-activity-icon { height: 16px; width: 16px; }
.ai-session-conversation-detail-skeleton .is-activity { height: 9px; width: 184px; }

@keyframes ai-session-conversation-detail-reveal {
  to { opacity: 1; }
}

@keyframes ai-session-conversation-detail-pulse {
  0%, 100% { opacity: .38; }
  50% { opacity: .72; }
}

@media (prefers-reduced-motion: reduce) {
  .ai-session-message-fade-enter-active,
  .ai-session-message-fade-leave-active,
  .ai-session-conversation-content-layer,
  .ai-session-conversation-detail-skeleton,
  .ai-session-conversation-detail-skeleton span {
    animation: none;
    transition: none;
  }

  .ai-session-conversation-detail-skeleton { opacity: 1; }
}

.ai-session-conversation-timeline-state {
  min-width: 0;
}

.ai-session-conversation-timeline-state > span {
  color: var(--text-muted);
  font-size: 12px;
}

.ai-session-conversation-error {
  align-items: flex-start;
  background: var(--status-danger-bg);
  border: 1px solid var(--status-danger-border);
  border-radius: 8px;
  color: var(--status-danger);
  display: grid;
  gap: 10px;
  grid-template-columns: auto minmax(0, 1fr);
  margin-top: 16px;
  padding: 12px 14px;
}

.ai-session-conversation-error > svg {
  margin-top: 1px;
}

.ai-session-conversation-error > div {
  display: grid;
  gap: 6px;
  min-width: 0;
}

.ai-session-conversation-error strong {
  font-size: 13px;
  font-weight: 500;
  line-height: 1.4;
}

.ai-session-conversation-error p {
  color: var(--text-strong);
  font-size: 13px;
  font-weight: 400;
  line-height: 1.55;
  margin: 0;
  overflow-wrap: anywhere;
  white-space: pre-wrap;
}
</style>

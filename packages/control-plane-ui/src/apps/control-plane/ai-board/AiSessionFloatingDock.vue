<template>
  <aside ref="dockRoot" class="ai-board-floating-dock" :aria-label="t('sessions.detail.selected')" :style="dockStyle" @click.stop>
    <Transition name="ai-board-floating-panel-fade" mode="out-in">
      <section
        v-if="!collapsed"
        class="ai-board-floating-detail"
        :class="{ 'is-scrolled': detailScrolled }"
      >
        <div class="ai-board-floating-resize ai-board-floating-resize-top" @pointerdown.stop.prevent="startResize('top', $event)" />
        <div class="ai-board-floating-resize ai-board-floating-resize-left" @pointerdown.stop.prevent="startResize('left', $event)" />
        <div class="ai-board-floating-resize ai-board-floating-resize-right" @pointerdown.stop.prevent="startResize('right', $event)" />
        <div class="ai-board-floating-resize ai-board-floating-resize-top-left" @pointerdown.stop.prevent="startResize('top-left', $event)" />
        <div class="ai-board-floating-resize ai-board-floating-resize-top-right" @pointerdown.stop.prevent="startResize('top-right', $event)" />
        <header class="ai-board-floating-head">
          <TooltipProvider :delay-duration="120">
            <div class="ai-board-floating-context">
              <Tooltip>
                <TooltipTrigger as-child>
                  <span class="ai-board-floating-context-item">
                    <Folder :size="14" aria-hidden="true" />
                    <span>{{ folderName }}</span>
                  </span>
                </TooltipTrigger>
                <TooltipContent class="ai-session-path-tooltip" side="top" :side-offset="8">{{ card.session.cwd || t("sessions.board.unknownPath") }}</TooltipContent>
              </Tooltip>
              <span class="ai-board-floating-context-separator" aria-hidden="true">·</span>
              <Tooltip>
                <TooltipTrigger as-child>
                  <span class="ai-board-floating-context-item">
                    <Boxes :size="14" aria-hidden="true" />
                    <span>{{ instanceDisplayName(card.instance) }}</span>
                  </span>
                </TooltipTrigger>
                <TooltipContent class="ai-session-path-tooltip" side="top" :side-offset="8">{{ card.instance.node?.name || card.instance.nodeId }}</TooltipContent>
              </Tooltip>
              <template v-if="agentIcon">
                <span class="ai-board-floating-context-separator" aria-hidden="true">·</span>
                <Tooltip>
                  <TooltipTrigger as-child>
                    <span class="ai-board-floating-agent" :aria-label="agentDisplayName">
                      <AiAgentIcon :agent="agentIcon" :size="14" />
                    </span>
                  </TooltipTrigger>
                  <TooltipContent side="top" :side-offset="8">{{ agentDisplayName }}</TooltipContent>
                </Tooltip>
              </template>
            </div>
          </TooltipProvider>
          <div class="ai-board-floating-head-actions">
            <AiSessionTurnNavigator
              v-if="timelineMode === 'compact'"
              :count="promptCount"
              :index="promptIndex"
              :items="turnNavigatorItems"
              :aria-label="t('sessions.composer.navigation')"
              :latest-label="t('sessions.panel.backLatestTurn')"
              :previous-label="t('sessions.actions.previousMessage', { agent: card.session.agent })"
              :next-label="t('sessions.actions.nextMessage', { agent: card.session.agent })"
              stable-latest
              @open="$emit('loadTurnBodies')"
              @latest="$emit('latestPrompt')"
              @previous="$emit('previousPrompt')"
              @next="$emit('nextPrompt')"
              @select="$emit('selectPrompt', $event)"
            />
            <TooltipProvider :delay-duration="120">
              <Tooltip>
                <TooltipTrigger as-child>
                  <button type="button" :title="t('sessions.detail.sessionDetails')" :aria-label="t('sessions.detail.sessionDetails')">
                    <CircleHelp :size="15" />
                  </button>
                </TooltipTrigger>
                <TooltipContent class="ai-board-session-info-tooltip" align="end" side="bottom" :side-offset="8">
                  <dl>
                    <div>
                      <dt>{{ t("sessions.detail.workspace") }}</dt>
                      <dd>{{ card.session.cwd || t("sessions.detail.unknown") }}</dd>
                    </div>
                    <div>
                      <dt>{{ t("sessions.detail.session") }}</dt>
                      <dd>{{ card.session.providerSessionId || card.session.id }}</dd>
                    </div>
                    <div>
                      <dt>{{ t("sessions.detail.appBinding") }}</dt>
                      <dd>{{ card.session.appSessionId || t("sessions.detail.notBound") }}</dd>
                    </div>
                  </dl>
                </TooltipContent>
              </Tooltip>
            </TooltipProvider>
            <button type="button" :title="t('sessions.actions.openApp')" :aria-label="t('sessions.actions.openApp')" @click="$emit('openAiSessionApp', card.instance, card.session)">
              <ExternalLink :size="15" />
            </button>
            <button type="button" :title="t('sessions.detail.collapse')" @click="$emit('update:collapsed', true)">
              <ChevronDown :size="15" />
            </button>
          </div>
        </header>

        <ScrollArea class="ai-board-floating-scroll">
          <div class="ai-board-floating-content">
            <section v-if="timelineMode === 'compact'" ref="promptSectionEl" class="ai-board-floating-block ai-board-floating-block-user">
              <AiSessionCompactPrompt
                :content="detailState === 'ready' ? displayAiSessionTitle(conversationSession, promptIndex, t) : ''"
                :instance-id="card.instance.id"
                :session-id="conversationSession.id"
                :timestamp="promptTimestamp"
                tone="board"
                :user-messages="promptUserMessages"
                :open-path="(path) => emit('openFile', path)"
                :reference-action="resourceMentionReferenceAction"
              />
            </section>

            <div
              v-if="timelineMode === 'compact' && detailScrolled && promptStickyPlaceholderHeight > 0"
              class="ai-board-floating-prompt-placeholder"
              :style="{ height: `${promptStickyPlaceholderHeight}px` }"
              aria-hidden="true"
            />

            <AiSessionConversationContent
              class="ai-board-floating-conversation"
              :allow-save-preset="false"
              :busy="busy"
              :can-interrupt="canInterrupt"
              :can-pause-queue="canPauseQueue"
              :can-resolve-approval="canResolveApproval"
              :approval-decisions="approvalDecisions"
              :instance-id="card.instance.id"
              :detail-state="detailState"
              :mode="timelineMode"
              :prompt-count="promptCount"
              :prompt-index="promptIndex"
              :session="conversationSession"
              :selected-turn-state="selectedTurnState"
              :turn-bodies-ready="turnBodiesReady"
              :turn-timelines="turnTimelines"
              :tool-activity-windows="toolActivityWindows"
              :supports-tool-activity="supportsToolActivity"
              :runtime-path-access="desktopRuntimePathAccess(card.instance)"
              :runtime-files-supported="supportsControlledInstanceRuntimeFiles(card.instance.capabilities)"
              :reference-action="resourceMentionReferenceAction"
              file-links
              activity-interactive
              @edit-queued-message="$emit('editQueuedMessage', $event)"
              @open-file="$emit('openFile', $event)"
              @reorder-queued-messages="$emit('reorderQueuedMessages', $event)"
              @steer-queued-message="$emit('steerQueuedMessage', $event)"
              @retry-queued-message="$emit('retryQueuedMessage', $event)"
              @set-queue-paused="$emit('setQueuePaused', $event)"
              @retry-detail="$emit('retryDetail')"
              @remove-queued-message="$emit('removeQueuedMessage', $event)"
              @resolve-approval="$emit('resolveApproval', $event)"
              @continue-from-turn="$emit('continueFromTurn', $event)"
              @load-turn-timeline="(turnId, force) => $emit('loadTurnTimeline', turnId, force)"
              @load-tool-activity-window="(turnId) => $emit('loadToolActivityWindow', turnId)"
            />
          </div>
        </ScrollArea>
      </section>

      <button v-else type="button" class="ai-board-floating-restore" @click="$emit('update:collapsed', false)">
        <ChevronUp :size="14" />
        <span>{{ aiSessionAppDisplayName(card.appTab, card.session.agent, t) }} · {{ aiSessionBasename(card.session.cwd) || t("sessions.board.unknownFolder") }}</span>
      </button>
    </Transition>

    <div class="ai-board-floating-compose-stack">
      <AiSessionRunningTurnCapsule
        :prompt-count="promptCount"
        :prompt-index="promptIndex"
        :session="conversationSession"
        :timeline-mode="timelineMode"
        tone="board"
        @latest="$emit('latestPrompt')"
      />
      <AiSessionHeightTransition>
        <AiSessionQueue
          v-if="(timelineMode === 'full' || queuePlacement === 'composer') && conversationSession.queue.items.length"
          class="ai-board-floating-compose-queue"
          :busy="busy"
          :can-interrupt="canInterrupt"
          :can-pause="canPauseQueue"
          :instance-id="card.instance.id"
          :session-id="conversationSession.id"
          placement="composer"
          :queue="conversationSession.queue"
          tone="board"
          @edit-queued-message="$emit('editQueuedMessage', $event)"
          @remove-queued-message="$emit('removeQueuedMessage', $event)"
          @reorder-queued-messages="$emit('reorderQueuedMessages', $event)"
          @retry-queued-message="$emit('retryQueuedMessage', $event)"
          @set-queue-paused="$emit('setQueuePaused', $event)"
          @steer-queued-message="$emit('steerQueuedMessage', $event)"
        />
      </AiSessionHeightTransition>
      <AiSessionHeightTransition>
        <AiSessionGoalBadge
          v-if="card.session.goal"
          class="ai-board-floating-compose-goal"
          :goal="card.session.goal"
          :disabled="busy || Boolean(editingLabel)"
          tone="board"
          @command="executeGoalCommand"
          @edit="$emit('editGoal')"
        />
      </AiSessionHeightTransition>
      <AiSessionComposer
        ref="composerEl"
        class="ai-board-floating-compose"
        :model-value="draft"
        :attachments="attachments"
        :cancel-edit-label="cancelEditLabel"
        :editing-label="editingLabel"
        :mention-bindings="mentionBindings"
        :mention-context="mentionContext"
        :mention-trigger="mentionTrigger"
        :mention-open-path="(path) => emit('openFile', path)"
        :mention-reference-action="resourceMentionReferenceAction"
        :command-trigger="commandTrigger"
        :session-busy="sessionBusy"
        :busy="busy"
        :can-interrupt="canInterrupt"
        :provider="card.session.agent"
        :permission-modes="permissionModes"
        :model-groups="modelGroups"
        :model-selection="card.session.modelSelection"
        :model-selection-pending="modelSelectionPending"
        :model-selection-enabled="modelSelectionEnabled"
        :reasoning-effort="reasoningEffort"
        :reasoning-effort-enabled="reasoningEffortEnabled"
        :reasoning-effort-pending="reasoningEffortPending"
        :submit-label="submitLabel"
        :next-input-suggestion="nextInputSuggestion"
        :next-input-suggestion-error="nextInputSuggestionError"
        :suggestion-key="`${card.instance.id}:${card.session.id}`"
        :permission-key="aiSessionPermissionKey(card.instance.id, card.session.id)"
        :default-permission-mode="card.instance.config.defaultCodexPermissionMode"
        :max-file-attachment-bytes="card.instance.config.aiSessionMaxFileAttachmentBytes"
        @update:model-value="$emit('update:draft', $event)"
        @update:attachments="$emit('update:attachments', $event)"
        @update:mention-bindings="$emit('update:mentionBindings', $event)"
        @run="$emit('run', $event)"
        @cancel-edit="$emit('cancelEdit')"
        @steer="$emit('steer')"
        @command="$emit('command', $event)"
        @select-model="$emit('selectModel', $event)"
        @open-model-settings="$emit('openModelSettings')"
        @open-suggestion-settings="$emit('openSuggestionSettings')"
        @select-reasoning-effort="$emit('selectReasoningEffort', $event)"
      />
    </div>
  </aside>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { Boxes, ChevronDown, ChevronUp, CircleHelp, ExternalLink, Folder } from "@lucide/vue";
import MarkdownContent from "@task-handoff/web-theme/MarkdownContent.vue";
import type { AiSessionSummary, InstanceBoardItem, InstanceWithAiSessions } from "../../../api/types";
import AiSessionGoalBadge from "../../../components/ai-session/AiSessionGoalBadge.vue";
import { selectNextInputSuggestion, selectNextInputSuggestionError } from "../../../components/ai-session/next-input-suggestion";
import AiSessionComposer, { type AiSessionComposerAttachment } from "../../../components/ai-session/AiSessionComposer.vue";
import AiSessionHeightTransition from "../../../components/ai-session/AiSessionHeightTransition.vue";
import AiSessionRunningTurnCapsule from "../../../components/ai-session/AiSessionRunningTurnCapsule.vue";
import AiSessionQueue from "../../../components/ai-session/AiSessionQueue.vue";
import AiSessionCompactPrompt from "../../../components/ai-session/AiSessionCompactPrompt.vue";
import AiSessionConversationContent from "../../../components/ai-session/AiSessionConversationContent.vue";
import type { AiSessionTurnTimelineState } from "../useAiSessionTimelineStore";
import type { AiSessionToolActivityWindowState } from "../useAiSessionToolActivityWindow";
import type { AiSessionMentionBinding } from "../../../components/ai-session/mentions";
import type { AiSessionCommandInput, AiSessionModelSelection, AiSessionNextInputSuggestion, AiSessionNextInputSuggestionError, AiSessionPermissionMode, AiSessionReasoningEffort, AiSessionReference } from "@task-handoff/protocol/ai-sessions";
import type { AiSessionModelGroup } from "@task-handoff/control-plane-client";
import { directoryAiSessionProviderCapability } from "@task-handoff/protocol/control-plane-directory";
import { supportsControlledInstanceRuntimeFiles } from "@task-handoff/protocol/control-plane";
import type { AiSessionMentionContext } from "../../../components/ai-session/useAiSessionMentions";
import { desktopRuntimePathAccess } from "../../../components/ai-session/useAiSessionMentions";
import { aiSessionPermissionKey } from "../useAiSessionPermissionMode";
import { useAiSessionQueuePlacement } from "../useAiSessionQueuePlacement";
import AiSessionTurnNavigator from "../../../components/ai-session/AiSessionTurnNavigator.vue";
import AiAgentIcon from "../../../components/AiAgentIcon.vue";
import { isAiAgentId, type AiAgentId } from "../../../components/aiAgentIcon";
import { ScrollArea } from "../../../components/ui/scroll-area";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "../../../components/ui/tooltip";
import { distanceFromBottom, STREAMING_SCROLL_FOLLOW_THRESHOLD } from "../../../lib/streaming-scroll-follow";
import {
  aiSessionAppDisplayName,
  aiSessionBasename,
  aiSessionTurns,
  aiSessionTurnMenuItems,
  displayAiSessionTitle,
} from "../useInstanceSessions";
import type { AiBoardCard } from "./aiBoardTypes";
import { aiSessionMentionNavigationTarget, aiSessionMentionSessionId, browserTabMentionNavigationTarget, terminalMentionAppSessionId, type AiSessionMentionReferenceAction } from "../../../components/ai-session/resourceMentionNavigation";

const { t } = useI18n();
const { queuePlacement } = useAiSessionQueuePlacement();

type AiSessionDetailState = "loading" | "ready" | "error";

const props = defineProps<{
  busy: boolean;
  canInterrupt: boolean;
  canPauseQueue: boolean;
  canResolveApproval: boolean;
  approvalDecisions: Array<"allow" | "deny" | "skip">;
  card: AiBoardCard;
  conversationSession: AiSessionSummary;
  detailState: AiSessionDetailState;
  collapsed: boolean;
  attachments: AiSessionComposerAttachment[];
  cancelEditLabel?: string;
  draft: string;
  editingLabel?: string;
  folderName: string;
  mentionBindings: AiSessionMentionBinding[];
  mentionContext?: AiSessionMentionContext;
  mentionTrigger: string;
  commandTrigger: string;
  sessionBusy: boolean;
  submitLabel?: string;
  modelGroups: AiSessionModelGroup[];
  modelSelectionPending: boolean;
  modelSelectionEnabled: boolean;
  reasoningEffort?: AiSessionReasoningEffort;
  reasoningEffortEnabled: boolean;
  reasoningEffortPending: boolean;
  instanceDisplayName: (instance: InstanceBoardItem) => string;
  promptCount: number;
  promptIndex: number;
  selectedTurnState: AiSessionTurnTimelineState;
  timelineMode: "compact" | "full";
  turnBodiesReady: boolean;
  turnTimelines: Record<string, AiSessionTurnTimelineState>;
  toolActivityWindows: Record<string, AiSessionToolActivityWindowState>;
  supportsToolActivity: boolean;
}>();

const emit = defineEmits<{
  cancelEdit: [];
  continueFromTurn: [turnId: string];
  editQueuedMessage: [payload: { queueId: string; message: string }];
  editGoal: [];
  latestPrompt: [];
  latestVisibilityChange: [visible: boolean];
  loadTurnBodies: [];
  loadTurnTimeline: [turnId: string, force?: boolean];
  loadToolActivityWindow: [turnId: string];
  nextPrompt: [];
  openAiSessionApp: [instance: InstanceWithAiSessions, session?: AiSessionSummary];
  openAppSession: [sessionId: string];
  openBrowserTarget: [instanceId: string, targetId: string];
  selectAiSession: [instanceId: string, sessionId: string];
  openFile: [path: string];
  previousPrompt: [];
  selectPrompt: [index: number];
  removeQueuedMessage: [queueId: string];
  reorderQueuedMessages: [payload: { expectedRevision: number; queueIds: string[] }];
  resolveApproval: [decision: "allow" | "deny" | "skip"];
  retryQueuedMessage: [queueId: string];
  setQueuePaused: [paused: boolean];
  retryDetail: [];
  run: [permissionMode?: AiSessionPermissionMode];
  command: [input: AiSessionCommandInput];
  selectModel: [modelSelection: AiSessionModelSelection];
  openModelSettings: [];
  openSuggestionSettings: [];
  selectReasoningEffort: [reasoningEffort: AiSessionReasoningEffort];
  steer: [];
  steerQueuedMessage: [queueId: string];
  "update:collapsed": [value: boolean];
  "update:attachments": [value: AiSessionComposerAttachment[]];
  "update:draft": [value: string];
  "update:mentionBindings": [value: AiSessionMentionBinding[]];
}>();

function executeGoalCommand(argument: "pause" | "resume" | "clear") {
  emit("command", { command: "goal", argument });
}

type ResizeHandle = "top" | "left" | "right" | "top-left" | "top-right";

const MIN_DOCK_WIDTH = 420;
const DEFAULT_DOCK_WIDTH = 760;
const MIN_DETAIL_HEIGHT = 180;
const DEFAULT_DETAIL_HEIGHT = 420;
const DOCK_SIDE_GUTTER = 48;
const DOCK_VERTICAL_RESERVE = 260;
const DOCK_SIZE_STORAGE_KEY = "task-handoff:ai-board:floating-dock-size";

const dockWidth = ref(DEFAULT_DOCK_WIDTH);
const detailHeight = ref(DEFAULT_DETAIL_HEIGHT);
const dockRoot = ref<HTMLElement>();
const composerEl = ref<InstanceType<typeof AiSessionComposer>>();
const detailScrolled = ref(false);
const promptSectionEl = ref<HTMLElement>();
const promptTimestamp = computed(() => (
  aiSessionTurns(props.conversationSession)[props.promptIndex]?.startedAt
  || props.conversationSession.startedAt
));
const promptUserMessages = computed(() => (
  props.detailState === "ready" ? retainedPromptUserMessages() : []
));
const nextInputSuggestion = computed<AiSessionNextInputSuggestion | undefined>(() => {
  const session = props.conversationSession;
  const latestTurnId = session.latestTurnRef?.id || aiSessionTurns(session).at(-1)?.id;
  return selectNextInputSuggestion(session, latestTurnId);
});
const nextInputSuggestionError = computed<AiSessionNextInputSuggestionError | undefined>(() => {
  const session = props.conversationSession;
  const latestTurnId = session.latestTurnRef?.id || aiSessionTurns(session).at(-1)?.id;
  return selectNextInputSuggestionError(session, latestTurnId);
});
const turnNavigatorItems = computed(() => aiSessionTurnMenuItems(
  props.conversationSession,
  props.promptCount,
  t,
));
const agentIcon = computed<AiAgentId | undefined>(() => {
  const agent = props.card.session.agent;
  return isAiAgentId(agent) ? agent : undefined;
});
const agentDisplayName = computed(() => {
  const agent = props.card.session.agent;
  return isAiAgentId(agent)
    ? t(`common.products.${agent}`)
    : agent;
});

function retainedPromptUserMessages() {
  const turn = aiSessionTurns(props.conversationSession)[props.promptIndex];
  return turn && "userMessages" in turn && Array.isArray(turn.userMessages) ? turn.userMessages : [];
}

function resourceMentionReferenceAction(reference: AiSessionReference): AiSessionMentionReferenceAction | undefined {
  if (reference.kind === "terminal") {
    const sessionId = terminalMentionAppSessionId(props.card.instance, reference);
    return {
      available: Boolean(sessionId),
      ...(sessionId ? { open: () => emit("openAppSession", sessionId) } : {}),
    };
  }
  if (reference.kind === "ai-session") {
    const sessionId = aiSessionMentionSessionId(props.card.instance, reference);
    if (sessionId) {
      return { available: true, open: () => emit("selectAiSession", props.card.instance.id, sessionId) };
    }
    const target = aiSessionMentionNavigationTarget(reference);
    return {
      available: Boolean(target),
      ...(target ? { open: () => emit("selectAiSession", target.instanceId, target.sessionId) } : {}),
    };
  }
  if (reference.kind === "browser-tab") {
    const target = browserTabMentionNavigationTarget(reference);
    return {
      available: Boolean(target),
      ...(target ? { open: () => emit("openBrowserTarget", target.instanceId, target.targetId) } : {}),
    };
  }
  return undefined;
}
const permissionModes = computed(() => directoryAiSessionProviderCapability(
  props.card.instance.capabilities?.features,
  props.card.session.agent,
)?.permissionModes || []);
const promptStickyPlaceholderHeight = ref(0);
const detailAtLatest = ref(false);
const latestVisible = computed(() => props.timelineMode === "compact"
  ? props.promptCount > 0 && props.promptIndex >= props.promptCount - 1
  : detailAtLatest.value);
watch(latestVisible, (visible) => emit("latestVisibilityChange", visible), { immediate: true });
defineExpose({ focusComposer: () => composerEl.value?.focus() });
let detailScrollViewport: HTMLElement | undefined;
let detailScrollLayoutRevision = 0;
let detailScrollLayoutPending = false;
let promptStickyThreshold = 0;
let promptResizeObserver: ResizeObserver | undefined;
let contentResizeObserver: ResizeObserver | undefined;
let activeResize:
  | {
      handle: ResizeHandle;
      pointerId: number;
      startX: number;
      startY: number;
      startWidth: number;
      startHeight: number;
    }
  | undefined;

const dockStyle = computed(() => ({
  "--ai-board-floating-width": `${dockWidth.value}px`,
  "--ai-board-floating-detail-height": `${detailHeight.value}px`,
}));

function clamp(value: number, min: number, max: number) {
  return Math.min(Math.max(value, min), Math.max(min, max));
}

function maxDockWidth() {
  const parent = dockRoot.value?.offsetParent;
  const parentWidth = parent instanceof HTMLElement ? parent.clientWidth : window.innerWidth;
  return Math.max(MIN_DOCK_WIDTH, parentWidth - DOCK_SIDE_GUTTER);
}

function maxDetailHeight() {
  return Math.max(MIN_DETAIL_HEIGHT, window.innerHeight - DOCK_VERTICAL_RESERVE);
}

function clampCurrentSize() {
  dockWidth.value = clamp(dockWidth.value, MIN_DOCK_WIDTH, maxDockWidth());
  detailHeight.value = clamp(detailHeight.value, MIN_DETAIL_HEIGHT, maxDetailHeight());
}

function loadSavedSize() {
  try {
    const saved = window.localStorage.getItem(DOCK_SIZE_STORAGE_KEY);
    if (!saved) {
      return;
    }
    const parsed = JSON.parse(saved) as Partial<{ width: unknown; detailHeight: unknown }>;
    if (typeof parsed.width === "number" && Number.isFinite(parsed.width)) {
      dockWidth.value = parsed.width;
    }
    if (typeof parsed.detailHeight === "number" && Number.isFinite(parsed.detailHeight)) {
      detailHeight.value = parsed.detailHeight;
    }
  } catch {
    window.localStorage.removeItem(DOCK_SIZE_STORAGE_KEY);
  }
}

function saveSize() {
  window.localStorage.setItem(
    DOCK_SIZE_STORAGE_KEY,
    JSON.stringify({
      width: dockWidth.value,
      detailHeight: detailHeight.value,
    }),
  );
}

function startResize(handle: ResizeHandle, event: PointerEvent) {
  clampCurrentSize();
  activeResize = {
    handle,
    pointerId: event.pointerId,
    startX: event.clientX,
    startY: event.clientY,
    startWidth: dockWidth.value,
    startHeight: detailHeight.value,
  };
  document.body.dataset.aiBoardResizing = "true";
  window.addEventListener("pointermove", handleResizeMove);
  window.addEventListener("pointerup", stopResize);
  window.addEventListener("pointercancel", stopResize);
}

function handleResizeMove(event: PointerEvent) {
  if (!activeResize || event.pointerId !== activeResize.pointerId) {
    return;
  }
  const { handle, startHeight, startWidth, startX, startY } = activeResize;
  if (handle.includes("top")) {
    detailHeight.value = clamp(startHeight + startY - event.clientY, MIN_DETAIL_HEIGHT, maxDetailHeight());
  }
  if (handle.includes("left")) {
    dockWidth.value = clamp(startWidth + (startX - event.clientX) * 2, MIN_DOCK_WIDTH, maxDockWidth());
  } else if (handle.includes("right")) {
    dockWidth.value = clamp(startWidth + (event.clientX - startX) * 2, MIN_DOCK_WIDTH, maxDockWidth());
  }
}

function stopResize(event?: PointerEvent) {
  if (event && activeResize && event.pointerId !== activeResize.pointerId) {
    return;
  }
  activeResize = undefined;
  delete document.body.dataset.aiBoardResizing;
  window.removeEventListener("pointermove", handleResizeMove);
  window.removeEventListener("pointerup", stopResize);
  window.removeEventListener("pointercancel", stopResize);
  clampCurrentSize();
  saveSize();
}

function handleViewportResize() {
  clampCurrentSize();
}

function updatePromptStickyThreshold() {
  if (detailScrolled.value) return;
  const prompt = promptSectionEl.value;
  const viewport = detailScrollViewport;
  if (!prompt || !viewport) {
    promptStickyThreshold = 0;
    return;
  }
  const detail = dockRoot.value?.querySelector<HTMLElement>(".ai-board-floating-detail");
  if (!detail) {
    promptStickyThreshold = 0;
    return;
  }
  const expandedDividerOffset = prompt.getBoundingClientRect().bottom
    - viewport.getBoundingClientRect().top
    + viewport.scrollTop;
  detail.classList.add("is-scrolled");
  const stickyHeight = prompt.getBoundingClientRect().height;
  detail.classList.remove("is-scrolled");
  promptStickyThreshold = Math.max(0, Math.ceil(expandedDividerOffset - stickyHeight));
}

function updatePromptLayout() {
  updatePromptStickyThreshold();
}

function stopObservingDetailScroll() {
  detailScrollViewport?.removeEventListener("scroll", handleDetailScroll);
  contentResizeObserver?.disconnect();
  contentResizeObserver = undefined;
  detailScrollViewport = undefined;
  detailScrollLayoutRevision += 1;
  detailScrollLayoutPending = false;
  detailScrolled.value = false;
  detailAtLatest.value = false;
  promptStickyPlaceholderHeight.value = 0;
  promptStickyThreshold = 0;
}

function observeDetailScroll() {
  stopObservingDetailScroll();
  const viewport = dockRoot.value?.querySelector<HTMLElement>(".ai-board-floating-scroll [data-task-handoff-scroll-viewport]");
  if (!viewport) return;
  detailScrollViewport = viewport;
  if (typeof ResizeObserver !== "undefined") {
    const content = dockRoot.value?.querySelector<HTMLElement>(".ai-board-floating-content");
    if (content) {
      contentResizeObserver = new ResizeObserver(updateDetailAtLatest);
      contentResizeObserver.observe(content);
    }
  }
  updatePromptStickyThreshold();
  viewport.addEventListener("scroll", handleDetailScroll, { passive: true });
  handleDetailScroll();
}

function handleDetailScroll() {
  updateDetailAtLatest();
  if (detailScrollLayoutPending) return;
  const scrollTop = detailScrollViewport?.scrollTop || 0;
  if (!detailScrolled.value && promptStickyThreshold <= 0) {
    updatePromptStickyThreshold();
  }
  if (!detailScrolled.value && promptStickyThreshold > 0 && scrollTop > promptStickyThreshold) {
    void enterDetailStickyLayout();
  } else if (detailScrolled.value && scrollTop <= promptStickyThreshold) {
    detailScrollLayoutRevision += 1;
    promptStickyPlaceholderHeight.value = 0;
    detailScrolled.value = false;
  }
}

function updateDetailAtLatest() {
  const viewport = detailScrollViewport;
  detailAtLatest.value = Boolean(
    viewport
    && viewport.clientHeight > 0
    && viewport.scrollHeight > 0
    && distanceFromBottom(viewport) <= STREAMING_SCROLL_FOLLOW_THRESHOLD,
  );
}

async function enterDetailStickyLayout() {
  const prompt = promptSectionEl.value;
  if (!prompt || detailScrolled.value) return;
  const revision = ++detailScrollLayoutRevision;
  const previousScrollTop = detailScrollViewport?.scrollTop || 0;
  const expandedHeight = prompt.getBoundingClientRect().height;
  updatePromptStickyThreshold();
  detailScrollLayoutPending = true;
  detailScrolled.value = true;
  await nextTick();
  if (revision !== detailScrollLayoutRevision || !detailScrolled.value || !promptSectionEl.value) {
    detailScrollLayoutPending = false;
    return;
  }
  const stickyHeight = promptSectionEl.value.getBoundingClientRect().height;
  promptStickyPlaceholderHeight.value = Math.max(0, Math.ceil(expandedHeight - stickyHeight));
  await nextTick();
  if (revision === detailScrollLayoutRevision && detailScrollViewport) {
    detailScrollViewport.scrollTop = previousScrollTop;
  }
  detailScrollLayoutPending = false;
}

function observePrompt() {
  promptResizeObserver?.disconnect();
  promptResizeObserver = undefined;
  if (typeof ResizeObserver !== "undefined") {
    promptResizeObserver = new ResizeObserver(updatePromptLayout);
    if (promptSectionEl.value) promptResizeObserver.observe(promptSectionEl.value);
  }
  updatePromptLayout();
}

watch(
  [
    () => props.card.session.id,
    () => props.promptIndex,
    () => props.timelineMode,
    () => displayAiSessionTitle(props.card.session, props.promptIndex, t),
  ],
  () => {
    detailScrolled.value = false;
    promptStickyPlaceholderHeight.value = 0;
    promptStickyThreshold = 0;
    void nextTick(() => {
      observePrompt();
      observeDetailScroll();
    });
  },
);

watch(
  () => props.collapsed,
  () => void nextTick(() => {
    observePrompt();
    observeDetailScroll();
  }),
);

onMounted(() => {
  loadSavedSize();
  clampCurrentSize();
  window.addEventListener("resize", handleViewportResize);
  void nextTick(() => {
    observePrompt();
    observeDetailScroll();
  });
});

onBeforeUnmount(() => {
  stopResize();
  stopObservingDetailScroll();
  promptResizeObserver?.disconnect();
  contentResizeObserver?.disconnect();
  window.removeEventListener("resize", handleViewportResize);
});
</script>

<style scoped>
.ai-board-floating-dock {
  --ai-board-floating-radius: 20px;
  --ai-board-floating-surface-border: var(--line-strong);
  display: grid;
  position: absolute;
  bottom: 18px;
  left: 50%;
  z-index: 20;
  gap: 8px;
  width: min(var(--ai-board-floating-width, 760px), calc(100% - 48px));
  min-width: min(420px, calc(100% - 48px));
  color: var(--text);
  transform: translateX(-50%);
}

.ai-board-floating-detail,
.ai-board-floating-restore {
  overflow: hidden;
  border: 1px solid var(--ai-board-floating-surface-border);
  border-radius: var(--ai-board-floating-radius);
  background: color-mix(in srgb, var(--ai-board-column-bg) 82%, transparent);
  -webkit-backdrop-filter: blur(16px) saturate(1.24);
  backdrop-filter: blur(16px) saturate(1.24);
  box-shadow: var(--ai-board-floating-shadow, 0 18px 48px rgb(0 0 0 / 34%));
}

.ai-board-floating-detail {
  --ai-board-floating-sticky-padding-block: 10px;
  --ai-board-floating-sticky-border-width: 1px;
}

.ai-board-floating-detail {
  display: grid;
  position: relative;
  grid-template-rows: auto minmax(0, 1fr);
  height: min(var(--ai-board-floating-detail-height, 420px), calc(100vh - 260px));
  min-height: 180px;
  max-height: calc(100vh - 260px);
}

.ai-board-floating-panel-fade-enter-active,
.ai-board-floating-panel-fade-leave-active {
  transition: opacity 90ms ease;
}

.ai-board-floating-panel-fade-enter-from,
.ai-board-floating-panel-fade-leave-to {
  opacity: 0;
}

.ai-board-floating-resize {
  position: absolute;
  z-index: 5;
  background: transparent;
  touch-action: none;
}

.ai-board-floating-resize-top {
  top: 0;
  right: 14px;
  left: 14px;
  height: 10px;
  cursor: ns-resize;
}

.ai-board-floating-resize-left,
.ai-board-floating-resize-right {
  top: 12px;
  bottom: 12px;
  width: 10px;
  cursor: ew-resize;
}

.ai-board-floating-resize-left {
  left: 0;
}

.ai-board-floating-resize-right {
  right: 0;
}

.ai-board-floating-resize-top-left,
.ai-board-floating-resize-top-right {
  top: 0;
  width: 18px;
  height: 18px;
}

.ai-board-floating-resize-top-left {
  left: 0;
  cursor: nwse-resize;
}

.ai-board-floating-resize-top-right {
  right: 0;
  cursor: nesw-resize;
}

.ai-board-floating-resize:hover::after {
  content: "";
  position: absolute;
  inset: 3px;
  border-radius: 999px;
  background: color-mix(in srgb, var(--ai-board-active-border) 38%, transparent);
}

:global(body[data-ai-board-resizing="true"]) {
  user-select: none;
  cursor: ns-resize;
}

.ai-board-floating-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  min-width: 0;
  border-bottom: 1px solid var(--ai-board-column-border);
  background: var(--ai-board-column-head-bg);
  padding: 10px 12px;
}

.ai-board-floating-context {
  display: flex;
  align-items: center;
  flex: 1 1 auto;
  gap: 6px;
  min-width: 0;
  min-height: 26px;
  overflow: hidden;
  color: var(--ai-board-muted);
  font-size: 13px;
  font-weight: 400;
  line-height: 20px;
  white-space: nowrap;
}

.ai-board-floating-context-item {
  display: inline-flex;
  align-items: center;
  flex: 0 1 auto;
  gap: 5px;
  min-width: 0;
}

.ai-board-floating-context-item > span {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ai-board-floating-context-item > svg {
  flex: 0 0 auto;
}

.ai-board-floating-context-separator {
  flex: 0 0 auto;
  color: var(--ai-board-column-border);
}

.ai-board-floating-agent {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: 0 0 auto;
}

.ai-board-floating-head .ai-board-floating-head-actions {
  display: flex;
  align-items: center;
  flex: 0 0 auto;
  gap: 6px;
}

.ai-board-floating-head-actions button,
.ai-board-floating-restore {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: 1px solid var(--ai-board-floating-border);
  background: var(--ai-board-floating-bg);
  color: var(--ai-board-floating-text);
  cursor: pointer;
}

.ai-board-floating-head-actions button {
  width: 26px;
  height: 26px;
  border-radius: 6px;
}

.ai-board-floating-head-actions button:hover,
.ai-board-floating-head-actions button:focus-visible,
.ai-board-floating-restore:hover,
.ai-board-floating-restore:focus-visible {
  border-color: var(--ai-board-floating-hover-border);
  color: var(--ai-board-floating-hover-text);
  outline: none;
}

.ai-board-floating-scroll {
  min-height: 0;
}

.ai-board-floating-content {
  display: grid;
  gap: 0;
  min-width: 0;
  padding: 14px;
}

.ai-board-floating-block + .ai-board-floating-conversation {
  margin-top: 16px;
}

.ai-board-floating-block {
  display: grid;
  gap: 7px;
  min-width: 0;
  border-bottom: 1px solid var(--line-subtle);
  padding-bottom: 16px;
}

.ai-board-floating-block > span {
  color: var(--ai-board-muted);
  font-size: 12px;
  font-weight: 800;
}

.ai-board-floating-block > div {
  color: var(--text);
  font-size: 14px;
  line-height: 1.5;
  overflow-wrap: anywhere;
}

.ai-board-floating-block-user {
  position: relative;
}

.ai-board-floating-detail.is-scrolled .ai-board-floating-block-user {
  position: sticky;
  top: 0;
  z-index: 3;
  margin-inline: -14px;
  border-bottom: var(--ai-board-floating-sticky-border-width) solid var(--ai-board-column-border);
  background: var(--ai-board-column-head-bg);
  padding: var(--ai-board-floating-sticky-padding-block) 14px;
}

.ai-board-floating-detail.is-scrolled :deep(.ai-session-user-prompt-content) {
  max-height: 1.55em;
  -webkit-mask-image: none;
  mask-image: none;
}

.ai-board-floating-detail.is-scrolled :deep(.ai-session-user-prompt-content .markdown-content),
.ai-board-floating-detail.is-scrolled :deep(.ai-session-user-prompt-content .markdown-content > *) {
  display: block;
  max-width: 100%;
  margin-block: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ai-board-floating-detail.is-scrolled :deep(.ai-session-user-prompt-toggle) {
  display: none;
}

.ai-board-floating-prompt-placeholder {
  min-height: 0;
  margin-top: -8px;
  pointer-events: none;
}

.ai-board-floating-block :deep(code) {
  border-radius: 4px;
  background: var(--ai-board-code-bg);
  color: var(--ai-board-code-text);
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, "Liberation Mono", monospace;
  font-size: 0.92em;
  padding: 1px 4px;
}

.ai-board-floating-restore {
  gap: 8px;
  justify-self: center;
  min-width: 0;
  max-width: 100%;
  min-height: 34px;
  padding: 0 12px;
}

.ai-board-floating-restore span {
  overflow: hidden;
  font-size: 12px;
  font-weight: 800;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ai-board-floating-compose {
  --ai-composer-radius: var(--ai-board-floating-radius);
  --ai-composer-border: var(--ai-board-floating-surface-border);
  --ai-composer-bg: color-mix(in srgb, var(--ai-board-card-bg) 82%, transparent);
  --ai-composer-text: var(--ai-board-title);
  --ai-composer-muted: var(--ai-board-muted);
  --ai-composer-primary-bg: var(--ai-board-active-border);
  --ai-composer-primary-text: var(--ai-board-title);
  --ai-composer-danger: var(--status-danger);
  --ai-composer-shadow: var(--ai-board-floating-shadow, 0 18px 48px rgb(0 0 0 / 34%));
  max-height: min(280px, calc(100vh - 144px));
  -webkit-backdrop-filter: blur(16px) saturate(1.24);
  backdrop-filter: blur(16px) saturate(1.24);
}

.ai-board-floating-compose-stack {
  position: relative;
  display: grid;
  min-width: 0;
}

.ai-board-floating-compose-queue {
  z-index: 0;
  margin: 0 28px -1px;
}

.ai-board-floating-compose-goal {
  --ai-session-goal-radius: 18px 18px 0 0;
  z-index: 0;
  margin: -1px 28px -1px;
}

.ai-board-floating-compose-queue + .ai-board-floating-compose-goal {
  --ai-session-goal-radius: 0;
}

.ai-board-floating-compose-stack > .ai-board-floating-compose {
  position: relative;
  z-index: 1;
}

:global(.ai-board-session-info-tooltip) {
  max-width: min(520px, calc(100vw - 32px));
  border: 1px solid var(--ai-board-column-border) !important;
  background: color-mix(in srgb, var(--ai-board-column-bg) 92%, transparent) !important;
  color: var(--ai-board-message) !important;
  -webkit-backdrop-filter: blur(16px) saturate(1.18);
  backdrop-filter: blur(16px) saturate(1.18);
  box-shadow: 0 18px 48px rgba(0, 0, 0, 0.34);
  padding: 12px;
}

:global(.ai-board-session-info-tooltip dl) {
  display: grid;
  gap: 10px;
  margin: 0;
}

:global(.ai-board-session-info-tooltip div) {
  display: grid;
  gap: 3px;
  min-width: 0;
}

:global(.ai-board-session-info-tooltip dt) {
  color: var(--ai-board-muted) !important;
  font-size: 11px;
  font-weight: 800;
}

:global(.ai-board-session-info-tooltip dd) {
  min-width: 0;
  margin: 0;
  overflow-wrap: anywhere;
  color: var(--ai-board-message) !important;
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, "Liberation Mono", monospace;
  font-size: 12px;
  line-height: 1.35;
}

.ai-board-floating-compose {
  --ai-composer-input-chrome: 14px;
}

.ai-board-floating-compose :deep(.ai-session-composer-input) {
  --ai-session-composer-input-padding: 10px var(--ai-composer-input-padding-right, 14px) 4px 14px;
}

.ai-board-floating-compose :deep(.ai-session-composer__toolbar) {
  padding: 2px 8px 8px;
}

.ai-board-floating-compose :deep(.ai-session-composer__tool) {
  width: 28px;
  height: 28px;
}

.ai-board-floating-compose :deep(.ai-session-composer__primary) {
  width: 30px;
  height: 30px;
}

@media (max-width: 780px) {
  .ai-board-floating-dock {
    bottom: 12px;
    width: calc(100% - 24px);
    min-width: 0;
  }

  .ai-board-floating-detail {
    height: min(var(--ai-board-floating-detail-height, 380px), calc(100vh - 220px));
    max-height: calc(100vh - 220px);
  }
}
</style>

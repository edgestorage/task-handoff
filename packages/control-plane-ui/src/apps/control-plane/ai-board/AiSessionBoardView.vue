<template>
  <section class="ai-board-view" :class="{ 'dock-only': dockOnly }" :aria-label="t('sessions.board.label')" :style="{ '--ai-board-card-height': `${AI_BOARD_CARD_HEIGHT}px` }">
    <div v-if="!dockOnly && loading" class="ai-board-empty">{{ t("sessions.board.loading") }}</div>
    <div v-else-if="!dockOnly && error" class="ai-board-empty error">{{ error }}</div>
    <template v-else>
      <div v-if="!dockOnly" class="ai-board-toolbar">
        <div class="ai-board-filter-group">
          <span class="ai-board-layout-toggle" :aria-label="t('sessions.board.layout')">
            <button type="button" :aria-pressed="layoutMode === 'columns'" :title="t('sessions.board.columns')" @click="setLayoutMode('columns')">
              <Columns3 :size="14" />
            </button>
            <button type="button" :aria-pressed="layoutMode === 'grid'" :title="t('sessions.board.grid')" @click="setLayoutMode('grid')">
              <LayoutGrid :size="14" />
            </button>
          </span>
          <label class="ai-board-search">
            <Search :size="14" />
            <input :value="filter" :placeholder="t('sessions.board.search')" @input="emit('update:filter', ($event.target as HTMLInputElement).value)" />
          </label>
          <span class="ai-board-chips" :aria-label="t('sessions.board.counts')">
            <button
              v-for="filterOption in statusFilterOptions"
              :key="filterOption.key"
              type="button"
              :aria-pressed="visibleColumnKeys.has(filterOption.key)"
              :data-active="visibleColumnKeys.has(filterOption.key)"
              :data-tone="filterOption.tone"
              @click="toggleColumnVisibility(filterOption.key)"
            >
              {{ filterOption.count }} {{ filterOption.label }}
            </button>
            <strong data-tone="online">{{ t("sessions.board.instancesOnline", { count: summary.instancesOnline }) }}</strong>
          </span>
        </div>
        <div class="ai-board-toolbar-actions">
          <DropdownMenu v-if="layoutMode === 'grid'">
            <DropdownMenuTrigger as-child>
              <Button variant="outline" size="sm" class="ai-board-options-trigger" :aria-label="t('sessions.board.options')" :title="t('sessions.board.options')">
                <SlidersHorizontal :size="16" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent class="ai-board-options-menu" align="end" :side-offset="6">
              <DropdownMenuLabel class="ai-board-options-label">{{ t("sessions.board.sort") }}</DropdownMenuLabel>
              <DropdownMenuCheckboxItem class="ai-board-options-item option-item" :model-value="gridSortByStatus" @update:model-value="setGridSortByStatus(Boolean($event))">
                <ArrowUpDown class="ai-board-option-icon" :size="14" aria-hidden="true" />
                {{ t("sessions.board.sortByStatus") }}
              </DropdownMenuCheckboxItem>
              <DropdownMenuSeparator class="ai-board-options-separator" />
              <DropdownMenuLabel class="ai-board-options-label">{{ t("sessions.board.group") }}</DropdownMenuLabel>
              <DropdownMenuRadioGroup :model-value="gridGroupBy" @update:model-value="setGridGroupBy($event as AiBoardGridGroupBy)">
                <DropdownMenuRadioItem class="ai-board-options-item option-item" value="none"><Ungroup class="ai-board-option-icon" :size="14" aria-hidden="true" />{{ t("sessions.board.noGrouping") }}</DropdownMenuRadioItem>
                <DropdownMenuRadioItem class="ai-board-options-item option-item" value="path"><Folder class="ai-board-option-icon" :size="14" aria-hidden="true" />{{ t("sessions.board.groupPath") }}</DropdownMenuRadioItem>
                <DropdownMenuRadioItem class="ai-board-options-item option-item" value="instance"><Boxes class="ai-board-option-icon" :size="14" aria-hidden="true" />{{ t("sessions.board.groupInstance") }}</DropdownMenuRadioItem>
                <DropdownMenuRadioItem class="ai-board-options-item option-item" value="node"><NodeIcon class="ai-board-option-icon" :size="14" aria-hidden="true" />{{ t("sessions.board.groupNode") }}</DropdownMenuRadioItem>
                <DropdownMenuRadioItem class="ai-board-options-item option-item" value="agent"><Bot class="ai-board-option-icon" :size="14" aria-hidden="true" />{{ t("sessions.board.groupAgent") }}</DropdownMenuRadioItem>
              </DropdownMenuRadioGroup>
            </DropdownMenuContent>
          </DropdownMenu>
          <small>{{ t("sessions.board.boundTotal", { visible: layoutVisibleCards.length, total: totalBoundSessions }) }}</small>
        </div>
      </div>

      <ScrollArea v-if="!dockOnly && layoutMode === 'columns'" class="ai-board-columns-scroll">
        <div ref="columnsGrid" class="ai-board-columns" :style="boardColumnGridStyle">
          <section v-for="column in boardColumns" :key="column.key" :ref="(element) => setColumnSection(column.key, element)" class="ai-board-column" :data-tone="column.tone">
            <div class="ai-board-column-head-mask">
              <header class="ai-board-column-head">
                <span>
                  <strong>{{ column.title }}</strong>
                  <small>{{ column.description }}</small>
                </span>
                <b>{{ column.cards.length }}</b>
              </header>
            </div>

            <div class="ai-board-column-body-content">
              <div class="ai-board-column-rows">
                <AiSessionBoardColumnCards
                  v-if="column.cards.length"
                  :cards="column.cards"
                  :scroll-element="columnScrollMargins.has(column.key) ? columnsViewport : null"
                  :scroll-margin="columnScrollMargins.get(column.key) ?? 0"
                  v-slot="{ card }"
                >
                  <AiSessionCard
                    :approval-busy-key="approvalBusyKey"
                    :bound-triggers="boundTriggers"
                    :card="card"
                    :folder-name="aiBoardCardPath(card).folderName"
                    :instance-display-name="instanceDisplayName"
                    :is-trigger-bound="isTriggerBound"
                    :marking-unread-session-key="markingUnreadSessionKey"
                    :prompt-count="promptCount(card.session)"
                    :prompt-index="promptIndexFor(card)"
                    :selected="selectedCardKey === card.key"
                    :show-workspace="true"
                    :short-hash="shortTriggerHash"
                    :stopping-app-session-key="stoppingAppSessionKey"
                    :forking-session-key="forkingSessionKey"
                    :trigger-action-key="triggerActionKey"
                    :trigger-busy-key="triggerBusyKey"
                    :trigger-templates="triggerTemplates"
                    @next-prompt="nextPrompt"
                    @mark-unread="markCardUnread"
                    @open-ai-session-app="openCardApp"
                    @previous-prompt="previousPrompt"
                    @resolve-approval="(instance, session, decision) => emit('resolveApproval', instance, session, decision)"
                    @rename-session="renameSessionTarget = $event"
                    @select-card="selectCard"
                    @select-instance="emit('selectInstance', $event)"
                    @stop-app-session="stopCardAppSession"
                    @fork-session="forkCardSession"
                    @toggle-trigger="toggleTrigger"
                    @story-assigned="onStoryAssigned"
                    @story-assign-failed="onStoryAssignFailed"
                  />
                </AiSessionBoardColumnCards>

                <div v-else class="ai-board-column-empty">
                  {{ column.empty }}
                </div>
              </div>
            </div>
          </section>
        </div>
      </ScrollArea>

      <ScrollArea v-else-if="!dockOnly" class="ai-board-grid-scroll">
        <div class="ai-board-grid">
          <template v-for="group in gridGroups" :key="group.key">
            <div v-if="gridGroupBy !== 'none'" class="ai-board-grid-group-label">
              <span v-if="gridGroupBy === 'path'" class="ai-board-grid-group-workspace">
                <Folder :size="14" aria-hidden="true" />
                <TooltipProvider :delay-duration="120">
                  <Tooltip>
                    <TooltipTrigger as-child>
                      <b>{{ aiSessionBasename(group.label) || group.label }}</b>
                    </TooltipTrigger>
                    <TooltipContent class="ai-session-path-tooltip" side="top" :side-offset="8">{{ group.label }}</TooltipContent>
                  </Tooltip>
                </TooltipProvider>
              </span>
              <span v-else>{{ group.label }}</span>
              <strong>{{ group.cards.length }}</strong>
            </div>
            <AiSessionCard
              v-for="card in group.cards"
              :key="card.key"
              :approval-busy-key="approvalBusyKey"
              :bound-triggers="boundTriggers"
              :card="card"
              :folder-name="aiBoardCardPath(card).folderName"
              :instance-display-name="instanceDisplayName"
              :is-trigger-bound="isTriggerBound"
              :marking-unread-session-key="markingUnreadSessionKey"
              :prompt-count="promptCount(card.session)"
              :prompt-index="promptIndexFor(card)"
              :selected="selectedCardKey === card.key"
              :show-agent="gridGroupBy !== 'agent'"
              :show-instance="gridGroupBy !== 'instance'"
              :show-workspace="gridGroupBy !== 'path'"
              :short-hash="shortTriggerHash"
              :stopping-app-session-key="stoppingAppSessionKey"
              :forking-session-key="forkingSessionKey"
              :trigger-action-key="triggerActionKey"
              :trigger-busy-key="triggerBusyKey"
              :trigger-templates="triggerTemplates"
              @next-prompt="nextPrompt"
              @mark-unread="markCardUnread"
              @open-ai-session-app="openCardApp"
              @previous-prompt="previousPrompt"
              @resolve-approval="(instance, session, decision) => emit('resolveApproval', instance, session, decision)"
              @rename-session="renameSessionTarget = $event"
              @select-card="selectCard"
              @select-instance="emit('selectInstance', $event)"
              @stop-app-session="stopCardAppSession"
              @fork-session="forkCardSession"
              @toggle-trigger="toggleTrigger"
              @story-assigned="onStoryAssigned"
              @story-assign-failed="onStoryAssignFailed"
            />
          </template>

          <div v-if="!layoutVisibleCards.length" class="ai-board-grid-empty">
            {{ t("sessions.board.noMatches") }}
          </div>
        </div>
      </ScrollArea>

      <FloatingDockFrame
        v-if="appDockKey && !dockSession"
        v-model:mode="detailMode"
        creation
        app-dock
        :target-key="appDockKey"
        :label="t('sessions.panel.newSession')"
        :minimized-title="t('sessions.panel.newSession')"
      >
        <template #context>{{ t("sessions.panel.newSession") }}</template>
        <template #default="{ focusHeader }">
          <slot name="creation" :expanded="detailMode === 'expanded'" :expand="expandDock" :focus-header="focusHeader" />
        </template>
      </FloatingDockFrame>
      <Transition name="ai-board-floating-dock-fade" type="animation">
        <AiSessionFloatingDock
          ref="floatingDockEl"
          v-if="selectedCard"
          v-model:mode="detailMode"
          :app-dock="Boolean(appDockKey)"
          :busy="aiSessionActionBusy"
          :can-interrupt="canInterrupt(selectedCard.session)"
          :can-pause-queue="canPauseQueue(selectedCard.instance)"
          :can-resolve-approval="canResolveApproval(selectedCard.session, selectedCard.instance)"
          :approval-decisions="aiSessionApprovalDecisions(selectedCard.session, selectedCard.instance.capabilities?.features)"
          :card="selectedCard"
          :conversation-session="selectedCardConversationSession || selectedCard.session"
          :detail-state="selectedCardContentState"
          :attachments="messageAttachments"
          :cancel-edit-label="goalComposerEdit ? t('sessions.composer.cancelGoalEdit') : undefined"
          :draft="messageDraft"
          :editing-label="queueComposerEdit ? t('sessions.composer.editingQueuedMessage') : goalComposerEdit ? t('sessions.composer.editingGoal') : undefined"
          :folder-name="aiBoardCardPath(selectedCard).label"
          :mention-bindings="messageMentionBindings"
          :automatic-mention-id="automaticId"
          :mention-context="mentionContext"
          :mention-trigger="mentionTrigger"
          :command-trigger="commandTrigger"
          :session-busy="selectedCard.session.status === 'running' || selectedCard.session.status === 'waiting'"
          :submit-label="goalComposerEdit ? t('sessions.composer.saveGoal') : undefined"
          :model-groups="selectedCardModelGroups"
          :model-selection-pending="modelSelectionPendingSessionId === selectedCard.session.id"
          :model-selection-enabled="selectedCardModelSelectionEnabled"
          :reasoning-effort="selectedCard.session.reasoningEffort || (selectedCard.session.agent === 'codex' ? AI_SESSION_DEFAULT_REASONING_EFFORT : undefined)"
          :reasoning-effort-enabled="selectedCardReasoningEffortEnabled"
          :reasoning-effort-pending="reasoningEffortPending?.sessionId === selectedCard.session.id"
          :instance-display-name="instanceDisplayName"
          :prompt-count="promptCount(selectedCard.session)"
          :prompt-index="promptIndexFor(selectedCard)"
          :timeline-mode="effectiveTimelineViewMode"
          :selected-turn-state="selectedTurnTimelineState"
          :turn-bodies-ready="selectedCardTurnsReady"
          :turn-timelines="conversationTurnTimelines"
          :tool-activity-windows="conversationToolActivityWindows"
          :supports-tool-activity="supportsToolActivity"
          @latest-prompt="backToLatestPrompt(selectedCard)"
          @latest-visibility-change="selectedCardAtLatest = $event"
          @load-turn-bodies="loadAllSelectedCardTurns"
          @select-prompt="setPromptIndex(selectedCard, $event)"
          @next-prompt="nextPrompt(selectedCard)"
          @select-model="selectSelectedSessionModel"
          @open-model-settings="emit('openInstanceSettings', selectedCard.instance.id, 'models')"
          @open-suggestion-settings="emit('openInstanceSettings', selectedCard.instance.id, 'ai')"
          @select-reasoning-effort="selectSelectedSessionReasoningEffort"
          @open-ai-session-app="openCardApp"
          @open-app-session="(sessionId) => emit('openAppSession', selectedCard.instance.id, sessionId)"
          @open-browser-target="(instanceId, targetId) => emit('openBrowserTarget', instanceId, targetId)"
          @select-ai-session="selectCardBySession"
          @open-file="emit('openSessionFile', selectedCard.instance.id, selectedCard.session, $event)"
          @previous-prompt="previousPrompt(selectedCard)"
          @edit-queued-message="editSelectedQueuedMessage"
          @edit-goal="editSelectedGoal"
          @remove-queued-message="removeSelectedQueuedMessage"
          @reorder-queued-messages="reorderSelectedQueuedMessages"
          @resolve-approval="resolveSelectedApproval"
          @retry-queued-message="retrySelectedQueuedMessage"
          @set-queue-paused="setSelectedQueuePaused"
          @retry-detail="loadSelectedCardSessionDetail"
          @load-turn-timeline="loadTurnTimeline"
          @load-tool-activity-window="loadToolActivityWindow"
          @continue-from-turn="forkCardSession(selectedCard, 'current', $event)"
          @run="runSelectedSessionAction"
          @command="executeSelectedSessionCommand"
          @cancel-edit="cancelComposerEdit"
          @steer="steerMessageDraft"
          @steer-queued-message="steerSelectedQueuedMessage"
          @update:attachments="messageAttachments = $event"
          @update:draft="messageDraft = $event"
          @update:mention-bindings="messageMentionBindings = $event"
        />
      </Transition>
      <AiSessionForkConfirmDialog
        :open="Boolean(pendingBusyFork)"
        @update:open="(open) => !open && (pendingBusyFork = undefined)"
        @confirm="confirmBusyFork"
      />
      <AiSessionRenameDialog
        :instance-id="renameSessionTarget?.instance.id || ''"
        :open="Boolean(renameSessionTarget)"
        :session="renameSessionTarget?.session"
        @update:open="(open) => !open && (renameSessionTarget = undefined)"
      />
    </template>
  </section>
</template>

<script setup lang="ts">
import { computed, inject, nextTick, provide, ref, shallowReactive, shallowRef, useTemplateRef, watch } from "vue";
import { useI18n } from "vue-i18n";
import { compareNaturalText, compareTechnicalIdentifiers } from "../../../i18n/presentation";
import type { SupportedLocale } from "../../../i18n/locale";
import { translateApiError } from "../../../i18n/apiError";
import { useAiSessionFork, type AiSessionForkMode } from "../useAiSessionFork";
import { useEventListener, useResizeObserver } from "@vueuse/core";
import { ArrowUpDown, Bot, Boxes, Columns3, Folder, LayoutGrid, Search, SlidersHorizontal, Ungroup } from "@lucide/vue";
import { NodeIcon } from "../../../components/nodeIcon";
import { useQueryClient } from "@tanstack/vue-query";
import { closeAiSession, editAiSessionQueuedMessage, interruptAiSession, markAiSessionRead, markAiSessionUnread, openAiSessionApp, removeAiSessionQueuedMessage, reorderAiSessionQueuedMessages, resolveAiSessionApproval, retryAiSessionQueuedMessage, sendAiSessionMessage, setAiSessionQueuePaused, steerAiSessionQueuedMessage, updateAiSessionModelSelection, updateAiSessionReasoningEffort, uploadAiSessionAttachment, useControlPlaneSettingsQuery, useModelsQuery } from "../../../api/queries";
import { controlPlaneQueryKeys } from "../../../api/queryKeys.ts";
import { executeAiSessionCommand } from "../../../api/ai-session-commands";
import { AI_SESSION_DEFAULT_REASONING_EFFORT, isAiSessionSideChat, type AiSessionCommandInput, type AiSessionModelSelection, type AiSessionPermissionMode, type AiSessionReasoningEffort } from "@task-handoff/protocol/ai-sessions";
import { hasAiSessionMentions, normalizeAiSessionMentionCapabilities, normalizeAiSessionModelSelectionCapabilities, normalizeAiSessionReasoningEffortCapabilities } from "@task-handoff/protocol/ai-session-provider-capabilities";
import { directoryAiSessionProviderCapability } from "@task-handoff/protocol/control-plane-directory";
import { aiSessionModelSelectionAllowed, deriveAiSessionModelGroups } from "@task-handoff/control-plane-client";
import { aiSessionApprovalDecisions } from "../action-inbox/aiSessionApprovals";
import type { AiSessionSummary, InstanceBoardItem, InstanceWithAiSessions, NodeLocalFolder } from "../../../api/types";
import { supportsAiSessionAttachmentOnlyMessages, supportsAiSessionMessageMentions, supportsAiSessionQueuePause } from "@task-handoff/protocol/control-plane";
import type { AiSessionComposerAttachment } from "../../../components/ai-session/AiSessionComposer.vue";
import { prepareQueuedMessageEditAttachments, queuedMessageComposerAttachments, uploadAiSessionComposerAttachment } from "../../../components/ai-session/attachmentUpload";
import { mentionMessageForBindings, type AiSessionMentionBinding, type ComposerMentionCandidate } from "../../../components/ai-session/mentions";
import { useDockMention } from "./useDockMention";
import { restoreComposerDockKey } from "../../../components/ai-session/terminalSelection";
import { aiSessionSessionMentionContext, desktopRuntimePathAccess } from "../../../components/ai-session/useAiSessionMentions";
import { Button } from "../../../components/ui/button";
import AiSessionForkConfirmDialog from "../../../components/ai-session/AiSessionForkConfirmDialog.vue";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "../../../components/ui/dropdown-menu";
import { ScrollArea } from "../../../components/ui/scroll-area";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "../../../components/ui/tooltip";
import { showControlPlaneToast, showDelayedControlPlaneLoadingToast } from "../useControlPlaneToasts";
import { useAiSessionTimelinePresentation } from "../useAiSessionTimelinePresentation";
import { useNotificationSessionView } from "../notifications/useNotificationCenter";
import { useAiSessionTimelineViewMode } from "../useAiSessionTimelineViewMode";
import { useAiSessionConversationProjection } from "../useAiSessionConversationProjection";
import { useAiSessionMessageDeltaDemand, useAiSessionTimelineDemand } from "../useAiSessionEventDemand";
import { aiSessionMessageText, clearAiSessionDraft, loadAiSessionDraftPayload, persistAiSessionDraftPayload } from "../useAiSessionDraft";
import { useAiSessionAttachmentDraft } from "../useAiSessionAttachmentDraft";
import { repositoryComposerKey } from "../repositoryComposer";
import {
  aiSessionAppTab,
  aiSessionAppNavigationTarget,
  aiSessionBasename,
  aiSessionStableSortKey,
  aiSessionTurns,
  appDisplayName,
  compareAiSessionsByLastUserMessage,
  displayAiSessionMessage,
  displayAiSessionTitle,
  sessionDisplayName,
} from "../useInstanceSessions";
import AiSessionCard from "./AiSessionCard.vue";
import AiSessionBoardColumnCards from "./AiSessionBoardColumnCards.vue";
import AiSessionRenameDialog from "../../../components/ai-session/AiSessionRenameDialog.vue";
import AiSessionFloatingDock from "./AiSessionFloatingDock.vue";
import FloatingDockFrame from "./FloatingDockFrame.vue";
import type { FloatingPanelMode } from "../floatingPanelMotion";
import { initialFloatingDockMode, initialFloatingDockOnlyMode, persistFloatingDockMinimized } from "./floatingDockMode";
import { AI_BOARD_CARD_HEIGHT, type AiBoardCard, type AiBoardColumnKey } from "./aiBoardTypes";
import { useAiBoardTriggers } from "./useAiBoardTriggers";
import { shortTriggerHash } from "../triggerDisplay";
import { nodeLocalFolderDisplayName } from "../nodePath";
import { createBrowserUuid } from "../../../lib/random-id";
import { sameModelSelectionRef } from "../../../components/ai-session/modelSelectionRef";
import { persistAiSessionCreationPreferences } from "../instance-detail/aiSessionCreationPreferences";
import { aiSessionSubtreePostorder, deriveAiSessionForest } from "@task-handoff/protocol/ai-session-hierarchy";

const AI_BOARD_VISIBLE_COLUMNS_STORAGE_KEY = "task-handoff.control-plane.ai-board.visible-columns";
const AI_BOARD_LAYOUT_STORAGE_KEY = "task-handoff.control-plane.ai-board.layout";
const AI_BOARD_GRID_GROUP_BY_STORAGE_KEY = "task-handoff.control-plane.ai-board.grid-group-by";
const AI_BOARD_GRID_SORT_BY_STATUS_STORAGE_KEY = "task-handoff.control-plane.ai-board.grid-sort-by-status";
const DEFAULT_VISIBLE_COLUMN_KEYS: AiBoardColumnKey[] = ["running", "waiting", "idle-open", "problem"];
type AiBoardLayoutMode = "columns" | "grid";
type AiBoardGridGroupBy = "none" | "path" | "instance" | "node" | "agent";
type AiBoardGridGroup = {
  cards: AiBoardCard[];
  key: string;
  label: string;
};

const props = defineProps<{
  dockOnly?: boolean;
  dockSession?: { instanceId: string; sessionId: string };
  appDockKey?: string;
  dockMention?: ComposerMentionCandidate;
  error?: string;
  filter: string;
  approvalBusyKey?: string;
  instanceDisplayName: (instance: InstanceBoardItem) => string;
  instances: InstanceWithAiSessions[];
  loading: boolean;
  nodeLocalFoldersByNodeId: Record<string, NodeLocalFolder[]>;
}>();

const emit = defineEmits<{
  selectDockSession: [sessionId: string];
  openAiSessionApp: [instance: InstanceWithAiSessions, session?: AiSessionSummary];
  openAppSession: [instanceId: string, sessionId: string];
  openBrowserTarget: [instanceId: string, targetId: string];
  openSessionFile: [instanceId: string, session: AiSessionSummary, path: string];
  openInstanceSettings: [instanceId: string, section: "ai" | "models"];
  resolveApproval: [instance: InstanceWithAiSessions, session: AiSessionSummary, decision: "allow" | "deny" | "skip"];
  selectInstance: [instanceId: string];
  "update:filter": [value: string];
}>();
const { locale, t } = useI18n();

const promptIndexes = ref<Record<string, { index: number; count: number }>>({});
let promptSelectionRevision = 0;
const visibleColumnKeys = ref(loadVisibleColumnKeys());
const layoutMode = ref<AiBoardLayoutMode>(loadLayoutMode());
const gridGroupBy = ref<AiBoardGridGroupBy>(loadGridGroupBy());
const gridSortByStatus = ref(loadGridSortByStatus());
const selectedCardKey = ref("");
const detailMode = ref<FloatingPanelMode>(
  props.dockOnly ? initialFloatingDockOnlyMode() : initialFloatingDockMode(),
);
watch(detailMode, (mode) => persistFloatingDockMinimized(mode === "minimized"), { flush: "sync" });
if (props.dockOnly) provide(restoreComposerDockKey, () => {
  if (detailMode.value === "minimized") detailMode.value = "composer";
});
function expandDock() {
  detailMode.value = "expanded";
}
defineExpose({ expandDock });
const selectedCardAtLatest = ref(false);
const messageDraft = ref("");
const messageMentionBindings = ref<AiSessionMentionBinding[]>([]);
const floatingDockEl = ref<InstanceType<typeof AiSessionFloatingDock>>();
const queueComposerEdit = ref<{
  queueId: string;
  originalMessage: string;
  originalAttachmentIds: string[];
  previousDraft: string;
  previousAttachments: AiSessionComposerAttachment[];
  previousMentionBindings: AiSessionMentionBinding[];
}>();
const goalComposerEdit = ref<{
  sessionId: string;
  originalObjective: string;
  previousDraft: string;
  previousAttachments: AiSessionComposerAttachment[];
  previousMentionBindings: AiSessionMentionBinding[];
}>();
const aiSessionActionBusy = ref(false);
const modelSelectionPendingSessionId = ref("");
const reasoningEffortPending = ref<{ sessionId: string; target: AiSessionReasoningEffort }>();
const stoppingAppSessionKey = ref("");
const markingUnreadSessionKey = ref("");
const { forkingSessionKey, pendingBusyFork, confirmBusyFork, requestFork } = useAiSessionFork();
const renameSessionTarget = ref<AiBoardCard>();
const queryClient = useQueryClient();
const controlPlaneSettings = useControlPlaneSettingsQuery();
const mentionTrigger = computed(() => controlPlaneSettings.data.value?.mentionTrigger || "@");
const commandTrigger = computed(() => controlPlaneSettings.data.value?.commandTrigger || "/");
const mentionContext = computed(() => {
  const card = selectedCard.value;
  if (!card?.session.cwd) return undefined;
  return aiSessionSessionMentionContext({
    instanceId: card.instance.id,
    sessionId: card.session.id,
    provider: card.session.agent,
    cwd: card.session.cwd,
    capabilities: card.instance.capabilities,
    runtimeType: card.instance.runtime?.type,
    runtimePathAccess: desktopRuntimePathAccess(card.instance),
  });
});
const {
  boundTriggers,
  isTriggerBound,
  toggleTrigger,
  triggerActionKey,
  triggerBusyKey,
  triggerTemplates,
} = useAiBoardTriggers();

type StoryTarget = {
  nodeId: string;
  instanceId: string;
  sessionId: string;
  storyId?: string | null;
};

function onStoryAssigned(_card: AiBoardCard, _target: StoryTarget, moved: boolean) {
  showControlPlaneToast(t(moved ? "sessions.actions.storyMoved" : "sessions.actions.storyAssigned"), "success");
  void queryClient.invalidateQueries({ queryKey: controlPlaneQueryKeys.instanceBoard });
}

function onStoryAssignFailed(_card: AiBoardCard, _target: StoryTarget, error: unknown) {
  showControlPlaneToast(translateApiError(error, t, t("sessions.actions.storyAssignFailed")), "error");
}

const allCards = computed<AiBoardCard[]>(() => {
  const cards: AiBoardCard[] = [];
  const records = props.appDockKey ? boardSessionRecords.value : boardSessionForest.value.roots.map((root) => root.session);
  for (const session of records) {
    const instance = props.instances.find((candidate) => candidate.id === session.instanceId);
    if (!instance) continue;
    const appTab = aiSessionAppTab(instance, session);
    cards.push({
      appTab: appTab || { key: "ai-sessions", label: t("sessions.title"), status: session.status, kind: "ai" },
      instance,
      key: `${instance.id}:${session.id}`,
      session,
    });
  }
  return cards;
});

const boardSessionRecords = computed(() => props.instances.flatMap((instance) => (
  (instance.aiSessions?.sessions || []).filter((session) => !isAiSessionSideChat(session))
    .map((session) => ({ ...session, instanceId: instance.id }))
)));
const boardSessionForest = computed(() => deriveAiSessionForest(boardSessionRecords.value, { orderBy: "last-user-message" }));
const dockSessionKey = computed(() => props.dockSession
  ? `${props.dockSession.instanceId}:${props.dockSession.sessionId}`
  : "");

watch([() => props.dockOnly, dockSessionKey, allCards], ([dockOnly, key]) => {
  if (!dockOnly || !key || !allCards.value.some((card) => card.key === key) || selectedCardKey.value === key) return;
  selectedCardKey.value = key;
  selectedCardAtLatest.value = false;
  if (detailMode.value !== "minimized") detailMode.value = "composer";
}, { immediate: true });

const visibleCards = computed(() => {
  const term = props.filter.trim().toLowerCase();
  if (!term) {
    return allCards.value;
  }
  return allCards.value.filter((card) => {
    const matches = (session: AiSessionSummary) => {
    const haystack = [
      props.instanceDisplayName(card.instance),
      card.instance.project?.name,
      card.instance.node?.name,
      session.agent,
      session.status,
      session.phase,
      session.cwd,
      displayAiSessionTitle(session, undefined, t),
      displayAiSessionMessage(session, undefined, t),
      sessionDisplayName(card.appTab, t),
    ]
      .filter(Boolean)
      .join(" ")
      .toLowerCase();
      return haystack.includes(term);
    };
    return aiSessionSubtreePostorder(boardSessionForest.value, card.session.id)
      .some((node) => matches(node.session));
  });
});

const totalBoundSessions = computed(() => allCards.value.length);
const selectedCard = computed(() => allCards.value.find((card) => card.key === selectedCardKey.value));
const modelsQuery = useModelsQuery(computed(() => Boolean(selectedCard.value)));
const selectedCardModelCapability = computed(() => normalizeAiSessionModelSelectionCapabilities(
  directoryAiSessionProviderCapability(selectedCard.value?.instance.capabilities?.features, selectedCard.value?.session.agent || ""),
));
const selectedCardModelSelectionEnabled = computed(() => aiSessionModelSelectionAllowed(selectedCardModelCapability.value, "existing"));
const selectedCardModelGroups = computed(() => {
  const card = selectedCard.value;
  if (!card) return [];
  return deriveAiSessionModelGroups({
    entities: modelsQuery.data.value || [],
    assignment: card.instance.modelSelection,
    agent: card.session.agent,
    nodeId: card.instance.nodeId,
    mode: "existing",
    currentSelection: card.session.modelSelection,
    capability: selectedCardModelCapability.value,
  });
});
const selectedCardReasoningEffortEnabled = computed(() => normalizeAiSessionReasoningEffortCapabilities(
  directoryAiSessionProviderCapability(selectedCard.value?.instance.capabilities?.features, selectedCard.value?.session.agent || ""),
).updateDuringSession);
let attachmentDraftReady = Promise.resolve();
const messageAttachments = useAiSessionAttachmentDraft(
  computed(() => selectedCard.value?.session.id || ""),
  { persistWhen: () => !queueComposerEdit.value && !goalComposerEdit.value, onRestore: (ready) => { attachmentDraftReady = ready; } },
);
if (props.dockOnly && !props.appDockKey) inject(repositoryComposerKey, undefined)?.receive({
  surface: "floating",
  composer: floatingDockEl,
  mode: detailMode,
  target: () => {
    const card = selectedCard.value;
    if (!card || card.key !== dockSessionKey.value) return undefined;
    return { instanceId: card.instance.id, sessionId: card.session.id, cwd: card.session.cwd };
  },
  busy: () => aiSessionActionBusy.value || !!queueComposerEdit.value || !!goalComposerEdit.value,
  text: messageDraft,
  attachments: messageAttachments,
  attachmentsReady: () => attachmentDraftReady,
});
useAiSessionMessageDeltaDemand(computed(() => ({ instanceIds: props.instances.map((instance) => instance.id) })));
useAiSessionTimelineDemand(computed(() => selectedCard.value ? {
  instanceId: selectedCard.value.instance.id,
  sessionId: selectedCard.value.session.id,
} : undefined));
const {
  allTurnsReady: selectedCardTurnsReady,
  conversation: selectedCardConversationSession,
  loadAllTurns: loadAllSelectedCardTurns,
  hasCurrentTurn: hasCurrentSelectedCardTurn,
  hasRenderableTurn: hasRenderableSelectedCardTurn,
  loadTurn: loadSelectedCardTurn,
  refresh: loadSelectedCardSessionDetail,
  state: selectedCardSessionDetailState,
  timelineState: selectedCardTimelineState,
  turnIndexKey: selectedCardTurnIndexKey,
} = useAiSessionConversationProjection({
  consumer: "board-detail",
  instanceId: () => selectedCard.value?.instance.id || "",
  summary: () => selectedCard.value?.session,
});
const { viewMode: timelineViewMode } = useAiSessionTimelineViewMode();
const {
  conversationToolActivityWindows,
  conversationTurnTimelines,
  loadToolActivityWindow,
  loadTurnTimeline,
  selectedTurn: selectedTimelineTurn,
  selectedTurnState: selectedTurnTimelineState,
  supportsToolActivity,
  supportsTimeline: supportsAiSessionTimeline,
} = useAiSessionTimelinePresentation({
  instance: () => selectedCard.value?.instance,
  promptIndex: () => selectedCard.value ? promptIndexFor(selectedCard.value) : 0,
  session: selectedCardConversationSession,
});
const effectiveTimelineViewMode = computed(() => supportsAiSessionTimeline.value ? timelineViewMode.value : "compact");
const selectedCardContentState = computed(() => {
  if (effectiveTimelineViewMode.value === "full") return selectedCardTimelineState.value;
  if (selectedCardSessionDetailState.value !== "ready") return selectedCardSessionDetailState.value;
  const card = selectedCard.value;
  const conversation = selectedCardConversationSession.value;
  if (!card || !conversation) return "loading";
  const turn = aiSessionTurns(conversation)[promptIndexFor(card)];
  return !turn || hasRenderableSelectedCardTurn(turn.id) ? "ready" : "loading";
});
watch(
  () => selectedTimelineTurn.value ? `${selectedCard.value?.key || ""}:${selectedTimelineTurn.value.id}:${selectedTimelineTurn.value.status}:${selectedCardTurnIndexKey.value}` : "",
  () => {
    if (selectedTimelineTurn.value) void loadSelectedCardTurn(selectedTimelineTurn.value.id, false, undefined, "selected-turn-watcher");
  },
  { immediate: true },
);
watch(
  [effectiveTimelineViewMode, selectedCardTurnIndexKey],
  ([mode]) => { if (mode === "full") void loadAllSelectedCardTurns(); },
  { immediate: true },
);
const layoutVisibleCards = computed(() => visibleCards.value
  .filter((card) => visibleColumnKeys.value.has(cardColumnKey(card)))
  .sort((left, right) => compareAiBoardCards(left, right, layoutMode.value === "grid" && gridSortByStatus.value)));
const summary = computed(() => ({
  idleOpen: allCards.value.filter((card) => cardColumnKey(card) === "idle-open").length,
  instancesOnline: props.instances.filter((instance) => instance.connectionStatus === "online").length,
  problem: allCards.value.filter((card) => cardColumnKey(card) === "problem").length,
  running: allCards.value.filter((card) => cardColumnKey(card) === "running").length,
  waiting: allCards.value.filter((card) => cardColumnKey(card) === "waiting").length,
}));

const statusFilterOptions = computed<Array<{ count: number; key: AiBoardColumnKey; label: string; tone: string }>>(() => [
  { count: summary.value.running, key: "running", label: t("sessions.board.running"), tone: "active" },
  { count: summary.value.waiting, key: "waiting", label: t("sessions.board.waitingApproval"), tone: "waiting" },
  { count: summary.value.idleOpen, key: "idle-open", label: t("sessions.board.idleOpen"), tone: "idle" },
  { count: summary.value.problem, key: "problem", label: t("sessions.board.problem"), tone: "problem" },
]);

const boardColumns = computed(() => {
  const columns: Array<{
    cards: AiBoardCard[];
    description: string;
    empty: string;
    key: AiBoardColumnKey;
    title: string;
    tone: string;
  }> = [
    {
      cards: [],
      description: t("sessions.board.runningDescription"),
      empty: t("sessions.board.noRunning"),
      key: "running",
      title: t("sessions.board.running"),
      tone: "active",
    },
    {
      cards: [],
      description: t("sessions.board.waitingDescription"),
      empty: t("sessions.board.noWaiting"),
      key: "waiting",
      title: t("sessions.board.waiting"),
      tone: "waiting",
    },
    {
      cards: [],
      description: t("sessions.board.idleDescription"),
      empty: t("sessions.board.noIdle"),
      key: "idle-open",
      title: t("sessions.board.idleOpenTitle"),
      tone: "idle",
    },
    {
      cards: [],
      description: t("sessions.board.problemDescription"),
      empty: t("sessions.board.noProblem"),
      key: "problem",
      title: t("sessions.board.problem"),
      tone: "problem",
    },
  ];
  const byKey = new Map(columns.map((column) => [column.key, column]));
  for (const card of layoutVisibleCards.value) {
    byKey.get(cardColumnKey(card))?.cards.push(card);
  }
  return columns.filter((column) => visibleColumnKeys.value.has(column.key));
});

const gridGroups = computed<AiBoardGridGroup[]>(() => {
  if (gridGroupBy.value === "none") {
    return [{ key: "__all__", label: t("sessions.board.all"), cards: layoutVisibleCards.value }];
  }
  const groups = new Map<string, AiBoardGridGroup>();
  for (const card of layoutVisibleCards.value) {
    const { key, label } = aiBoardCardGroup(card, gridGroupBy.value);
    const current = groups.get(key) || { key, label, cards: [] };
    current.cards.push(card);
    groups.set(key, current);
  }
  return [...groups.values()];
});

const visibleColumnKeysSignature = computed(() => Array.from(visibleColumnKeys.value).sort().join(":"));
const boardColumnGridStyle = computed(() => ({
  "--ai-board-visible-column-count": String(Math.max(boardColumns.value.length, 1)),
}));
const columnsGrid = useTemplateRef<HTMLElement>("columnsGrid");
const columnSections = shallowReactive(new Map<AiBoardColumnKey, HTMLElement>());
const columnsViewport = computed(() => columnsGrid.value?.closest<HTMLElement>("[data-task-handoff-scroll-viewport]") ?? null);
const columnScrollMargins = shallowRef(new Map<AiBoardColumnKey, number>());

function setColumnSection(key: AiBoardColumnKey, element: unknown) {
  if (element instanceof HTMLElement) columnSections.set(key, element);
  else columnSections.delete(key);
}

useResizeObserver(() => [
  columnsViewport.value,
  ...Array.from(columnSections.values()).flatMap((section) => [
    section,
    section.querySelector<HTMLElement>(".ai-board-column-head-mask"),
  ]),
], () => {
  const viewport = columnsViewport.value;
  if (!viewport) return;
  const scrollOrigin = viewport.getBoundingClientRect().top + viewport.clientTop - viewport.scrollTop;
  const margins = new Map<AiBoardColumnKey, number>();
  for (const [key, section] of columnSections) {
    const rows = section.querySelector(".ai-board-column-rows");
    if (rows) margins.set(key, Math.round(rows.getBoundingClientRect().top - scrollOrigin));
  }
  const previous = columnScrollMargins.value;
  if (previous.size !== margins.size || [...margins].some(([key, margin]) => previous.get(key) !== margin)) {
    columnScrollMargins.value = margins;
  }
}, { box: "border-box" });

watch(columnsViewport, () => { columnScrollMargins.value = new Map(); });

function cardColumnKey(card: AiBoardCard): AiBoardColumnKey {
  const status = card.session.status;
  if (status === "waiting") {
    return "waiting";
  }
  if (status === "failed") {
    return "problem";
  }
  if (status === "running") {
    return "running";
  }
  return "idle-open";
}

function compareAiBoardCards(left: AiBoardCard, right: AiBoardCard, sortByStatus: boolean) {
  const sessionDelta = compareAiSessionsByLastUserMessage(left.session, right.session, sortByStatus);
  if (sortByStatus && sessionDelta) {
    return sessionDelta;
  }
  if (sessionDelta) return sessionDelta;
  const instanceDelta = compareNaturalText(props.instanceDisplayName(left.instance), props.instanceDisplayName(right.instance), locale.value as SupportedLocale)
    || compareTechnicalIdentifiers(left.instance.id, right.instance.id);
  return instanceDelta || compareTechnicalIdentifiers(aiSessionStableSortKey(left.session), aiSessionStableSortKey(right.session));
}

function aiBoardCardPath(card: AiBoardCard) {
  const path = card.session.cwd?.trim();
  const folders = props.nodeLocalFoldersByNodeId[card.instance.nodeId] || [];
  const normalizedPath = normalizeFolderPath(path);
  const folder = (card.session.cwdFolderId
    ? folders.find((candidate) => candidate.id === card.session.cwdFolderId)
    : undefined)
    || folders.find((candidate) => normalizeFolderPath(candidate.path) === normalizedPath);
  const folderName = folder ? nodeLocalFolderDisplayName(folder, locale.value as string) : undefined;
  return {
    key: normalizedPath || "__unknown_path__",
    label: folderName || path || t("sessions.board.unknownPath"),
    folderName,
  };
}

function normalizeFolderPath(value?: string) {
  const path = value?.trim() || "";
  if (/^[A-Za-z]:[\\/]/u.test(path)) return path.replace(/\\/gu, "/").replace(/\/+$/u, "").toLowerCase();
  return path.replace(/\/+$/u, "");
}

function aiBoardCardGroup(card: AiBoardCard, groupBy: Exclude<AiBoardGridGroupBy, "none">) {
  if (groupBy === "instance") {
    return { key: card.instance.id, label: props.instanceDisplayName(card.instance) };
  }
  if (groupBy === "node") {
    return { key: card.instance.nodeId || "__unknown_node__", label: card.instance.node?.name || card.instance.nodeId || t("sessions.board.unknownNode") };
  }
  if (groupBy === "agent") {
    return { key: card.session.agent, label: appDisplayName(card.session.agent, t) };
  }
  return aiBoardCardPath(card);
}

function toggleColumnVisibility(key: AiBoardColumnKey) {
  const next = new Set(visibleColumnKeys.value);
  if (next.has(key)) {
    next.delete(key);
  } else {
    next.add(key);
  }
  visibleColumnKeys.value = next;
  saveVisibleColumnKeys(next);
}

function loadVisibleColumnKeys() {
  if (typeof window === "undefined") {
    return new Set(DEFAULT_VISIBLE_COLUMN_KEYS);
  }
  try {
    const stored = window.localStorage?.getItem(AI_BOARD_VISIBLE_COLUMNS_STORAGE_KEY);
    const parsed = stored ? JSON.parse(stored) : undefined;
    if (!Array.isArray(parsed)) {
      return new Set(DEFAULT_VISIBLE_COLUMN_KEYS);
    }
    const valid = parsed.filter((key): key is AiBoardColumnKey => DEFAULT_VISIBLE_COLUMN_KEYS.includes(key));
    return valid.length ? new Set(valid) : new Set(DEFAULT_VISIBLE_COLUMN_KEYS);
  } catch {
    return new Set(DEFAULT_VISIBLE_COLUMN_KEYS);
  }
}

function saveVisibleColumnKeys(keys: Set<AiBoardColumnKey>) {
  if (typeof window === "undefined") {
    return;
  }
  try {
    window.localStorage?.setItem(
      AI_BOARD_VISIBLE_COLUMNS_STORAGE_KEY,
      JSON.stringify(DEFAULT_VISIBLE_COLUMN_KEYS.filter((key) => keys.has(key))),
    );
  } catch {
    // Storage can be unavailable in restricted browser contexts; the current selection still applies.
  }
}

function loadLayoutMode(): AiBoardLayoutMode {
  if (typeof window === "undefined") {
    return "columns";
  }
  try {
    return window.localStorage?.getItem(AI_BOARD_LAYOUT_STORAGE_KEY) === "grid" ? "grid" : "columns";
  } catch {
    return "columns";
  }
}

function setLayoutMode(mode: AiBoardLayoutMode) {
  layoutMode.value = mode;
  if (typeof window === "undefined") {
    return;
  }
  try {
    window.localStorage?.setItem(AI_BOARD_LAYOUT_STORAGE_KEY, mode);
  } catch {
    // Storage can be unavailable in restricted browser contexts; the current selection still applies.
  }
}

function loadGridGroupBy(): AiBoardGridGroupBy {
  if (typeof window === "undefined") {
    return "none";
  }
  try {
    const stored = window.localStorage?.getItem(AI_BOARD_GRID_GROUP_BY_STORAGE_KEY);
    return stored === "path" || stored === "instance" || stored === "node" || stored === "agent" ? stored : "none";
  } catch {
    return "none";
  }
}

function setGridGroupBy(value: AiBoardGridGroupBy) {
  gridGroupBy.value = value;
  if (typeof window === "undefined") {
    return;
  }
  try {
    window.localStorage?.setItem(AI_BOARD_GRID_GROUP_BY_STORAGE_KEY, value);
  } catch {
    // Storage can be unavailable in restricted browser contexts; the current grouping still applies.
  }
}

function loadGridSortByStatus() {
  if (typeof window === "undefined") {
    return true;
  }
  try {
    return window.localStorage?.getItem(AI_BOARD_GRID_SORT_BY_STATUS_STORAGE_KEY) !== "false";
  } catch {
    return true;
  }
}

function setGridSortByStatus(value: boolean) {
  gridSortByStatus.value = value;
  if (typeof window === "undefined") {
    return;
  }
  try {
    window.localStorage?.setItem(AI_BOARD_GRID_SORT_BY_STATUS_STORAGE_KEY, String(value));
  } catch {
    // Storage can be unavailable in restricted browser contexts; the current sorting still applies.
  }
}

function promptCount(session: AiSessionSummary) {
  return session.turnCount ?? aiSessionTurns(session).length;
}

function promptIndexFor(card: AiBoardCard) {
  const count = promptCount(card.session);
  if (!count) {
    return 0;
  }
  const saved = promptIndexes.value[card.key];
  if (!saved) {
    return count - 1;
  }
  const wasFollowingLatest = saved.index >= saved.count - 1;
  if (wasFollowingLatest && count !== saved.count) {
    return count - 1;
  }
  return Math.min(Math.max(saved.index, 0), count - 1);
}

async function setPromptIndex(card: AiBoardCard, index: number) {
  const count = promptCount(card.session);
  if (!count) {
    return;
  }
  const targetIndex = Math.min(Math.max(index, 0), count - 1);
  const conversation = selectedCard.value?.key === card.key ? selectedCardConversationSession.value : undefined;
  const targetTurn = conversation ? aiSessionTurns(conversation)[targetIndex] : undefined;
  if (targetTurn && !hasCurrentSelectedCardTurn(targetTurn.id)) {
    const requestRevision = ++promptSelectionRevision;
    const loaded = await loadSelectedCardTurn(targetTurn.id);
    if (!loaded || requestRevision !== promptSelectionRevision || selectedCard.value?.key !== card.key) return;
  } else {
    promptSelectionRevision += 1;
  }
  promptIndexes.value = {
    ...promptIndexes.value,
    [card.key]: { index: targetIndex, count },
  };
}

function previousPrompt(card: AiBoardCard) {
  void setPromptIndex(card, promptIndexFor(card) - 1);
}

function nextPrompt(card: AiBoardCard) {
  void setPromptIndex(card, promptIndexFor(card) + 1);
}

function backToLatestPrompt(card: AiBoardCard) {
  void setPromptIndex(card, promptCount(card.session) - 1);
}

function canResolveApproval(session: AiSessionSummary, instance: InstanceWithAiSessions) {
  return aiSessionApprovalDecisions(session, instance.capabilities?.features).length > 0;
}

function canInterrupt(session: AiSessionSummary) {
  return Boolean(session.actions?.interrupt);
}

function canPauseQueue(instance: InstanceWithAiSessions) {
  return supportsAiSessionQueuePause(instance.capabilities);
}

function selectCard(key: string) {
  if (props.appDockKey) {
    const card = allCards.value.find((candidate) => candidate.key === key);
    if (card) emit("selectDockSession", card.session.id);
    return;
  }
  if (selectedCardKey.value === key || detailMode.value === "minimized") {
    detailMode.value = "expanded";
  }
  if (selectedCardKey.value !== key) selectedCardAtLatest.value = false;
  selectedCardKey.value = key;
  void nextTick(() => floatingDockEl.value?.focusComposer());
}

function selectCardBySession(instanceId: string, sessionId: string) {
  const card = allCards.value.find((candidate) => (
    candidate.instance.id === instanceId && candidate.session.id === sessionId
  ));
  if (card) selectCard(card.key);
}

function clearSelectedCard() {
  queueComposerEdit.value = undefined;
  goalComposerEdit.value = undefined;
  selectedCardKey.value = "";
  selectedCardAtLatest.value = false;
  messageDraft.value = "";
  messageAttachments.value = [];
}

function closeBoardOverlays(event: MouseEvent) {
  if (props.dockOnly) return;
  if (detailMode.value === "minimized") return;
  const target = event.target instanceof Element ? event.target : undefined;
  if (!target) {
    return;
  }
  if (target.closest(".ai-board-card") || target.closest(".ai-board-floating-dock") || target.closest("[data-ai-session-composer-overlay]") || target.closest(".ai-session-model-menu")) {
    return;
  }
  clearSelectedCard();
}

async function refreshBoard() {
  await Promise.all([
    queryClient.invalidateQueries({ queryKey: controlPlaneQueryKeys.instanceBoard }),
    queryClient.invalidateQueries({ queryKey: ["control-plane-ai-sessions"] }),
  ]);
}

async function runSelectedSessionAction(permissionMode?: AiSessionPermissionMode) {
  const card = selectedCard.value;
  if (!card || aiSessionActionBusy.value || (!hasUserText.value && !messageAttachments.value.length && !canInterrupt(card.session))) {
    return;
  }
  if (queueComposerEdit.value) {
    await saveSelectedQueuedMessage();
    return;
  }
  if (goalComposerEdit.value) {
    await saveSelectedGoal();
    return;
  }
  if (hasUserText.value || messageAttachments.value.length) {
    await sendSelectedSessionMessage(permissionMode);
    return;
  }
  await interruptSelectedSession();
}

async function selectSelectedSessionModel(modelSelection: AiSessionModelSelection) {
  const card = selectedCard.value;
  if (!card || modelSelectionPendingSessionId.value
    || (card.session.modelSelection && sameModelSelectionRef(card.session.modelSelection, modelSelection))) return;
  modelSelectionPendingSessionId.value = card.session.id;
  try {
    await updateAiSessionModelSelection(card.instance.id, card.session.id, createBrowserUuid(), modelSelection);
    persistAiSessionCreationPreferences(card.session.agent, { modelSelection });
  } catch (error) {
    showControlPlaneToast(translateApiError(error, t, t("sessions.panel.modelSwitchFailed")), "error");
  } finally {
    if (modelSelectionPendingSessionId.value === card.session.id) modelSelectionPendingSessionId.value = "";
  }
}

async function selectSelectedSessionReasoningEffort(reasoningEffort: AiSessionReasoningEffort) {
  const card = selectedCard.value;
  if (!card || reasoningEffortPending.value || card.session.reasoningEffort === reasoningEffort) return;
  reasoningEffortPending.value = { sessionId: card.session.id, target: reasoningEffort };
  try {
    await updateAiSessionReasoningEffort(card.instance.id, card.session.id, createBrowserUuid(), reasoningEffort);
    persistAiSessionCreationPreferences(card.session.agent, { reasoningEffort });
  } catch (error) {
    if (reasoningEffortPending.value?.sessionId === card.session.id) reasoningEffortPending.value = undefined;
    showControlPlaneToast(translateApiError(error, t, t("sessions.panel.reasoningEffortFailed")), "error");
  }
}

async function uploadMessageAttachments(instanceId: string, sessionId: string) {
  return Promise.all(messageAttachments.value.map(async (attachment) => {
    return uploadAiSessionComposerAttachment(attachment, (onProgress) => {
      if (!attachment.dataUrl) throw new Error(t("sessions.panel.attachmentUnavailable", { name: attachment.name }));
      return uploadAiSessionAttachment({
        instanceId,
        sessionId,
        kind: attachment.kind,
        name: attachment.name,
        mime: attachment.mime,
        data: attachment.dataUrl,
      }, onProgress);
    });
  }));
}

async function sendSelectedSessionMessage(permissionMode?: AiSessionPermissionMode, mode?: "steer") {
  const card = selectedCard.value;
  if (!card || (!hasUserText.value && !messageAttachments.value.length) || aiSessionActionBusy.value) {
    return;
  }
  const { message, references, mentions } = mentionMessageForBindings(messageDraft.value, messageMentionBindings.value);
  aiSessionActionBusy.value = true;
  try {
    const attachments = await uploadMessageAttachments(card.instance.id, card.session.id);
    await sendAiSessionMessage(card.instance.id, card.session.id, aiSessionMessageText(message, supportsAiSessionAttachmentOnlyMessages(card.instance.capabilities)), mode, attachments, references, permissionMode, supportsAiSessionMessageMentions(card.instance.capabilities) ? mentions : undefined);
    clearAiSessionDraft(card.session.id);
    if (selectedCard.value?.key === card.key) {
      resetMessageDraft();
      messageAttachments.value = [];
    }
  } catch (error) {
    showControlPlaneToast(translateApiError(error, t, t(mode === "steer" ? "sessions.panel.steerFailed" : "sessions.panel.sendFailed")), "error");
  } finally {
    aiSessionActionBusy.value = false;
    floatingDockEl.value?.focusComposer();
  }
}

async function executeSelectedSessionCommand(input: AiSessionCommandInput) {
  const card = selectedCard.value;
  if (!card || aiSessionActionBusy.value) return;
  if (input.command === "rename" && !input.argument) {
    clearAiSessionDraft(card.session.id);
    resetMessageDraft();
    if (card.session.actions?.rename === true) renameSessionTarget.value = card;
    return;
  }
  aiSessionActionBusy.value = true;
  try {
    const result = await executeAiSessionCommand(card.instance.id, card.session.id, input);
    clearAiSessionDraft(card.session.id);
    if (selectedCard.value?.key === card.key) resetMessageDraft();
    if (input.command === "goal" && !input.argument) showControlPlaneToast(result.value || t("sessions.panel.noGoal"), "info");
  } catch (error) {
    showControlPlaneToast(translateApiError(error, t, t("sessions.panel.commandFailed")), "error");
  } finally {
    aiSessionActionBusy.value = false;
  }
}

function steerMessageDraft() {
  return sendSelectedSessionMessage(undefined, "steer");
}

async function interruptSelectedSession() {
  const card = selectedCard.value;
  if (!card || !canInterrupt(card.session) || aiSessionActionBusy.value || hasUserText.value || messageAttachments.value.length) {
    return;
  }
  aiSessionActionBusy.value = true;
  try {
    await interruptAiSession(card.instance.id, card.session.id);
  } catch (error) {
    showControlPlaneToast(translateApiError(error, t, t("sessions.panel.stopFailed")), "error");
  } finally {
    aiSessionActionBusy.value = false;
  }
}

async function resolveSelectedApproval(decision: "allow" | "deny" | "skip") {
  const card = selectedCard.value;
  if (!card || !aiSessionApprovalDecisions(card.session, card.instance.capabilities?.features).includes(decision) || aiSessionActionBusy.value) {
    return;
  }
  aiSessionActionBusy.value = true;
  try {
    await resolveAiSessionApproval(card.instance.id, card.session.id, decision, card.session.actions?.approvalRequest?.id);
  } catch (error) {
    showControlPlaneToast(translateApiError(error, t, t("sessions.panel.approvalFailed")), "error");
  } finally {
    aiSessionActionBusy.value = false;
  }
}

async function steerSelectedQueuedMessage(queueId: string) {
  await runSelectedQueueAction((card) => steerAiSessionQueuedMessage(card.instance.id, card.session.id, queueId), t("sessions.panel.steerQueuedFailed"));
}

async function retrySelectedQueuedMessage(queueId: string) {
  await runSelectedQueueAction((card) => retryAiSessionQueuedMessage(card.instance.id, card.session.id, queueId), t("sessions.panel.retryQueuedFailed"));
}

async function removeSelectedQueuedMessage(queueId: string) {
  await runSelectedQueueAction((card) => removeAiSessionQueuedMessage(card.instance.id, card.session.id, queueId), t("sessions.panel.removeQueuedFailed"));
}

function editSelectedQueuedMessage(payload: { queueId: string; message: string }) {
  const card = selectedCard.value;
  const session = selectedCardConversationSession.value || card?.session;
  const item = session?.queue.items.find((entry) => entry.id === payload.queueId);
  if (!card || !item) return;
  const goalEdit = goalComposerEdit.value;
  goalComposerEdit.value = undefined;
  const previous = queueComposerEdit.value;
  queueComposerEdit.value = {
    queueId: payload.queueId,
    originalMessage: payload.message,
    originalAttachmentIds: item.attachments.map((attachment) => attachment.id),
    previousDraft: previous?.previousDraft ?? goalEdit?.previousDraft ?? messageDraft.value,
    previousAttachments: previous?.previousAttachments ?? goalEdit?.previousAttachments ?? messageAttachments.value,
    previousMentionBindings: previous?.previousMentionBindings ?? goalEdit?.previousMentionBindings ?? messageMentionBindings.value,
  };
  messageDraft.value = payload.message;
  messageAttachments.value = queuedMessageComposerAttachments(card.instance.id, card.session.id, item);
  messageMentionBindings.value = [];
  detailMode.value = "expanded";
  void nextTick(() => floatingDockEl.value?.focusComposer());
}

function editSelectedGoal() {
  const card = selectedCard.value;
  if (!card || !card.session.goal || aiSessionActionBusy.value) return;
  const queueEdit = queueComposerEdit.value;
  queueComposerEdit.value = undefined;
  const previous = goalComposerEdit.value;
  goalComposerEdit.value = {
    sessionId: card.session.id,
    originalObjective: card.session.goal.objective,
    previousDraft: previous?.previousDraft ?? queueEdit?.previousDraft ?? messageDraft.value,
    previousAttachments: previous?.previousAttachments ?? queueEdit?.previousAttachments ?? messageAttachments.value,
    previousMentionBindings: previous?.previousMentionBindings ?? queueEdit?.previousMentionBindings ?? messageMentionBindings.value,
  };
  messageDraft.value = card.session.goal.objective;
  messageAttachments.value = [];
  messageMentionBindings.value = [];
  detailMode.value = "expanded";
  void nextTick(() => floatingDockEl.value?.focusComposer());
}

function cancelQueueComposerEdit() {
  const edit = queueComposerEdit.value;
  if (!edit) return;
  queueComposerEdit.value = undefined;
  messageDraft.value = edit.previousDraft;
  messageAttachments.value = edit.previousAttachments;
  messageMentionBindings.value = edit.previousMentionBindings;
}

function cancelGoalComposerEdit() {
  const edit = goalComposerEdit.value;
  if (!edit) return;
  goalComposerEdit.value = undefined;
  messageDraft.value = edit.previousDraft;
  messageAttachments.value = edit.previousAttachments;
  messageMentionBindings.value = edit.previousMentionBindings;
}

function cancelComposerEdit() {
  if (queueComposerEdit.value) cancelQueueComposerEdit();
  else cancelGoalComposerEdit();
}

function reconcileQueueComposerEdit() {
  const edit = queueComposerEdit.value;
  const session = selectedCardConversationSession.value || selectedCard.value?.session;
  if (!edit || !session) return;
  const item = session.queue.items.find((entry) => entry.id === edit.queueId);
  if (!item || item.status !== "queued") {
    cancelQueueComposerEdit();
  }
}

async function saveSelectedQueuedMessage() {
  const card = selectedCard.value;
  const edit = queueComposerEdit.value;
  const message = messageDraft.value.trim();
  if (!card || !edit || (!message && !messageAttachments.value.length) || aiSessionActionBusy.value) return;
  const attachmentIds = messageAttachments.value.map((attachment) => attachment.id);
  if (message === edit.originalMessage.trim() && attachmentIds.length === edit.originalAttachmentIds.length
    && attachmentIds.every((id, index) => id === edit.originalAttachmentIds[index])) {
    cancelQueueComposerEdit();
    return;
  }
  aiSessionActionBusy.value = true;
  try {
    const queueRevision = selectedCardConversationSession.value?.queue.revision ?? card.session.queue.revision;
    const attachments = await prepareQueuedMessageEditAttachments(messageAttachments.value, async (attachment) => {
      return uploadAiSessionComposerAttachment(attachment, (onProgress) => {
        if (!attachment.dataUrl) throw new Error(t("sessions.panel.attachmentUnavailable", { name: attachment.name }));
        return uploadAiSessionAttachment({
          instanceId: card.instance.id,
          sessionId: card.session.id,
          kind: attachment.kind,
          name: attachment.name,
          mime: attachment.mime,
          data: attachment.dataUrl,
        }, onProgress);
      });
    });
    await editAiSessionQueuedMessage(card.instance.id, card.session.id, edit.queueId, queueRevision, message, attachments);
    cancelQueueComposerEdit();
  } catch (error) {
    showControlPlaneToast(translateApiError(error, t, t("sessions.panel.editQueuedFailed")), "error");
  } finally {
    aiSessionActionBusy.value = false;
  }
}

async function saveSelectedGoal() {
  const card = selectedCard.value;
  const edit = goalComposerEdit.value;
  const objective = messageDraft.value.trim();
  if (!card || !edit || !objective || aiSessionActionBusy.value) return;
  if (edit.sessionId !== card.session.id) {
    cancelGoalComposerEdit();
    return;
  }
  if (objective === edit.originalObjective.trim()) {
    cancelGoalComposerEdit();
    return;
  }
  aiSessionActionBusy.value = true;
  try {
    await executeAiSessionCommand(card.instance.id, card.session.id, { command: "goal", argument: `edit ${objective}` });
    cancelGoalComposerEdit();
  } catch (error) {
    showControlPlaneToast(translateApiError(error, t, t("sessions.panel.editGoalFailed")), "error");
  } finally {
    aiSessionActionBusy.value = false;
  }
}

async function reorderSelectedQueuedMessages(payload: { expectedRevision: number; queueIds: string[] }) {
  await runSelectedQueueAction((card) => reorderAiSessionQueuedMessages(card.instance.id, card.session.id, payload.expectedRevision, payload.queueIds), t("sessions.panel.reorderQueuedFailed"));
}

async function setSelectedQueuePaused(paused: boolean) {
  await runSelectedQueueAction((card) => setAiSessionQueuePaused(card.instance.id, card.session.id, paused), t("sessions.panel.setQueuePausedFailed"));
}

async function stopCardAppSession(card: AiBoardCard) {
  if (stoppingAppSessionKey.value) return;
  stoppingAppSessionKey.value = card.key;
  const loadingToast = showDelayedControlPlaneLoadingToast(t("sessions.actions.closingSession"));
  try {
    await closeAiSession(card.instance.id, card.session.id, createBrowserUuid());
    if (selectedCardKey.value === card.key) {
      clearSelectedCard();
    }
  } catch (error) {
    loadingToast.dismiss();
    showControlPlaneToast(translateApiError(error, t, t("sessions.panel.closeSessionFailed")), "error");
    await refreshBoard();
  } finally {
    loadingToast.dismiss();
    stoppingAppSessionKey.value = "";
  }
}

async function markCardUnread(card: AiBoardCard) {
  if (markingUnreadSessionKey.value) return;
  markingUnreadSessionKey.value = card.key;
  try {
    await markAiSessionUnread(card.instance.id, card.session.id);
    showControlPlaneToast(t("sessions.actions.markedUnread"), "success");
  } catch (error) {
    showControlPlaneToast(translateApiError(error, t, t("sessions.actions.markUnreadFailed")), "error");
  } finally {
    markingUnreadSessionKey.value = "";
  }
}

function forkCardSession(card: AiBoardCard, mode: AiSessionForkMode, throughTurnId?: string) {
  return requestFork(card.instance.id, card.session, mode, (result) => allCards.value.find(
    (candidate) => candidate.instance.id === card.instance.id
      && candidate.session.id === result.aiSessionId
      && candidate.session.providerSessionId === result.providerSessionId,
  ), (forkedCard) => selectCard(forkedCard.key), throughTurnId);
}

async function openCardApp(instance: InstanceWithAiSessions, session?: AiSessionSummary) {
  if (!session) return;
  if (session.appSessionId) {
    emit("openAiSessionApp", instance, session);
    return;
  }
  try {
    emit("openAiSessionApp", instance, session);
    const result = await openAiSessionApp(instance.id, session.id, createBrowserUuid());
    emit("openAiSessionApp", instance, aiSessionAppNavigationTarget(session, result));
  } catch (error) {
    showControlPlaneToast(translateApiError(error, t, t("sessions.panel.openAppFailed")), "error");
    await refreshBoard();
  }
}

async function runSelectedQueueAction(action: (card: AiBoardCard) => Promise<unknown>, message: string) {
  const card = selectedCard.value;
  if (!card || aiSessionActionBusy.value) {
    return;
  }
  aiSessionActionBusy.value = true;
  try {
    await action(card);
  } catch (error) {
    showControlPlaneToast(translateApiError(error, t, message), "error");
  } finally {
    aiSessionActionBusy.value = false;
  }
}

function openSelectedAiSessionApp() {
  const card = selectedCard.value;
  if (card) {
    emit("openAiSessionApp", card.instance, card.session);
  }
}

watch(selectedCard, (card) => {
  if (!card && selectedCardKey.value) {
    clearSelectedCard();
  }
});

watch(() => props.instances, (instances) => {
  const pending = reasoningEffortPending.value;
  if (pending && instances.some((instance) => instance.aiSessions?.sessions.some((session) => session.id === pending.sessionId && session.reasoningEffort === pending.target))) {
    reasoningEffortPending.value = undefined;
  }
});

watch(visibleColumnKeysSignature, () => {
  if (props.dockOnly) return;
  const card = selectedCard.value;
  if (card && !visibleColumnKeys.value.has(cardColumnKey(card))) {
    clearSelectedCard();
  }
});

useEventListener(document, "click", closeBoardOverlays, { capture: true });

watch(() => selectedCard.value?.session.id, (sessionId) => {
  queueComposerEdit.value = undefined;
  goalComposerEdit.value = undefined;
  const draft = sessionId ? loadAiSessionDraftPayload(sessionId) : { value: "", bindings: [] };
  messageDraft.value = draft.value;
  messageMentionBindings.value = draft.bindings;
  if (sessionId && !props.dockOnly) void nextTick(() => floatingDockEl.value?.focusComposer());
}, { immediate: true });

const { automaticId, userDraft, hasUserText, reset: resetMessageDraft } = useDockMention({
  value: messageDraft,
  bindings: messageMentionBindings,
  candidate: () => props.dockOnly && selectedCard.value?.key === dockSessionKey.value ? props.dockMention : undefined,
  context: () => mentionContext.value,
  trigger: () => mentionTrigger.value,
  editing: () => Boolean(queueComposerEdit.value || goalComposerEdit.value),
});

watch(
  () => {
    const session = selectedCardConversationSession.value || selectedCard.value?.session;
    return session ? `${session.id}:${session.queue.revision}:${session.queue.items.map((item) => `${item.id}:${item.status}`).join(",")}` : "";
  },
  reconcileQueueComposerEdit,
  { immediate: true },
);

watch(() => selectedCard.value?.session.goal, (goal) => {
  if (goalComposerEdit.value && !goal) cancelGoalComposerEdit();
}, { immediate: true });

const selectedCardShowsLatest = computed(() => {
  const card = selectedCard.value;
  if (!card) return false;
  if (effectiveTimelineViewMode.value === "full") return selectedCardAtLatest.value;
  return promptIndexFor(card) >= promptCount(card.session) - 1;
});
useNotificationSessionView(() => {
  const card = selectedCard.value;
  if (!card || detailMode.value !== "expanded") return;
  return { nodeId: card.instance.nodeId, instanceId: card.instance.id, sessionId: card.session.id,
    canRead: selectedCardShowsLatest.value && selectedCardSessionDetailState.value === "ready" && selectedCardContentState.value === "ready" };
});
let markingReadSessionId = "";
watch(() => ({
  key: selectedCard.value?.key,
  unread: selectedCard.value?.session.unread,
  updatedAt: selectedCard.value?.session.updatedAt,
  showsLatest: detailMode.value === "expanded" && selectedCardShowsLatest.value,
}), (current) => {
  const card = selectedCard.value;
  if (!card || !current.unread || !current.showsLatest) return;
  if (markingReadSessionId === card.session.id) return;
  markingReadSessionId = card.session.id;
  void markAiSessionRead(card.instance.id, card.session.id).catch(() => undefined).finally(() => {
    if (markingReadSessionId === card.session.id) markingReadSessionId = "";
  });
}, { immediate: true });

watch([() => selectedCard.value?.session.id, userDraft], ([sessionId, draft]) => {
  if (sessionId && !queueComposerEdit.value && !goalComposerEdit.value) {
    persistAiSessionDraftPayload(sessionId, draft.value, draft.bindings);
  }
}, { deep: true });
</script>

<style scoped>
.ai-board-view {
  display: grid;
  position: relative;
  grid-template-rows: auto minmax(0, 1fr);
  gap: 10px;
  height: 100%;
  min-height: 0;
  overflow: hidden;
  background: var(--ai-board-background);
  padding: 10px;
}

.ai-board-view.dock-only {
  position: absolute;
  z-index: 24;
  inset: 0;
  display: block;
  overflow: visible;
  background: transparent;
  padding: 0;
  pointer-events: none;
}

.ai-board-view.dock-only :deep(.ai-board-floating-dock) {
  pointer-events: auto;
}

.ai-board-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  min-width: 0;
  padding: 0 0 2px;
}

.ai-board-toolbar-actions {
  display: flex;
  align-items: center;
  flex: 0 0 auto;
  gap: 8px;
}

.ai-board-toolbar-actions > small {
  flex: 0 0 auto;
  color: var(--ai-board-muted);
  font-size: 12px;
}

.ai-board-options-trigger {
  width: 30px;
  height: 30px;
  min-height: 0;
  border-color: var(--ai-board-control-border);
  border-radius: 7px;
  background: var(--ai-board-control-bg);
  color: var(--ai-board-muted);
  padding: 0;
}

.ai-board-options-trigger:hover,
.ai-board-options-trigger:focus-visible,
.ai-board-options-trigger[data-state="open"] {
  border-color: var(--ai-board-active-border);
  color: var(--ai-board-title);
}

.ai-board-options-menu {
  display: grid;
  width: 184px;
  gap: 2px;
  border: 1px solid var(--line-strong);
  border-radius: 8px;
  background: var(--surface-inset);
  box-shadow: var(--shadow-popover);
  padding: 5px;
}

.ai-board-options-label {
  color: var(--text-muted);
  font-size: 11px;
  font-weight: 750;
  line-height: 1;
  padding: 7px 8px 5px;
}

.ai-board-options-separator {
  margin: 4px;
  background: var(--line);
}

.ai-board-options-item {
  display: flex;
  align-items: center;
  width: 100%;
  min-height: 30px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--control-plane-menu-text);
  cursor: pointer;
  font-size: 12px;
  font-weight: 700;
  padding: 0 8px 0 28px;
  text-align: left;
}

.ai-board-options-item:hover,
.ai-board-options-item:focus-visible,
.ai-board-options-item[data-highlighted] {
  background: var(--surface-hover);
  color: var(--control-plane-menu-hover-text);
  outline: none;
}

.ai-board-options-item :deep(.absolute) {
  left: 8px;
  width: 12px;
  height: 12px;
}

.ai-board-options-item :deep(.absolute svg) {
  width: 9px;
  height: 9px;
}

.ai-board-filter-group,
.ai-board-chips {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  min-width: 0;
  gap: 6px;
}

.ai-board-layout-toggle {
  display: inline-flex;
  align-items: center;
  flex: 0 0 auto;
  height: 30px;
  overflow: hidden;
  border: 1px solid var(--ai-board-control-border);
  border-radius: 7px;
  background: var(--ai-board-control-bg);
}

.ai-board-layout-toggle button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  height: 100%;
  width: 32px;
  min-width: 0;
  border: 0;
  border-right: 1px solid var(--ai-board-control-border);
  background: transparent;
  color: var(--ai-board-muted);
  cursor: pointer;
  font-family: inherit;
  font-size: 11px;
  font-weight: 800;
  padding: 0;
  white-space: nowrap;
}

.ai-board-layout-toggle button:last-child {
  border-right: 0;
}

.ai-board-layout-toggle button[aria-pressed="true"] {
  background: var(--ai-board-chip-bg);
  color: var(--ai-board-active-text);
}

.ai-board-layout-toggle button:hover {
  color: var(--ai-board-title);
}

.ai-board-layout-toggle button:focus-visible {
  position: relative;
  z-index: 1;
  outline: 2px solid var(--ai-board-active-border);
  outline-offset: -2px;
}

.ai-board-search {
  display: grid;
  grid-template-columns: 18px minmax(0, 1fr);
  align-items: center;
  gap: 6px;
  width: min(260px, 30vw);
  min-width: 170px;
  height: 30px;
  border: 1px solid var(--ai-board-control-border);
  border-radius: 7px;
  background: var(--ai-board-control-bg);
  color: var(--ai-board-muted);
  padding: 0 9px;
}

.ai-board-search input {
  min-width: 0;
  border: 0;
  background: transparent;
  color: var(--ai-board-input-text);
  font-size: 12px;
  outline: none;
}

.ai-board-search input::placeholder {
  color: var(--ai-board-placeholder);
}

.ai-board-chips button,
.ai-board-chips strong {
  display: inline-flex;
  align-items: center;
  min-height: 22px;
  border: 1px solid var(--ai-board-chip-border);
  border-radius: 999px;
  background: var(--ai-board-chip-bg);
  color: var(--ai-board-chip-text);
  font-size: 11px;
  font-weight: 800;
  padding: 0 7px;
  white-space: nowrap;
}

.ai-board-chips button {
  cursor: pointer;
  font-family: inherit;
}

.ai-board-chips button[data-active="false"] {
  opacity: 0.45;
  text-decoration: line-through;
  text-decoration-thickness: 1px;
}

.ai-board-chips button:hover {
  opacity: 0.82;
}

.ai-board-chips button:focus-visible {
  outline: 2px solid var(--ai-board-active-border);
  outline-offset: 2px;
}

.ai-board-chips button[data-active="true"]:hover {
  opacity: 1;
}

.ai-board-chips button:active {
  transform: translateY(1px);
}

.ai-board-chips button[data-tone="active"],
.ai-board-chips strong[data-tone="active"] {
  border-color: var(--ai-board-active-border);
  color: var(--ai-board-active-text);
}

.ai-board-chips button[data-tone="waiting"],
.ai-board-chips strong[data-tone="waiting"] {
  border-color: var(--ai-board-waiting-border);
  color: var(--ai-board-waiting-text);
}

.ai-board-chips button[data-tone="problem"],
.ai-board-chips strong[data-tone="problem"] {
  border-color: var(--ai-board-stale-border);
  color: var(--ai-board-stale-text);
}

.ai-board-chips strong[data-tone="online"] {
  border-color: var(--ai-board-online-border);
  color: var(--ai-board-online-text);
}

.ai-board-columns-scroll {
  min-width: 0;
  min-height: 0;
}

.ai-board-grid-scroll {
  min-width: 0;
  min-height: 0;
}

.ai-board-columns {
  display: grid;
  grid-template-columns: repeat(var(--ai-board-visible-column-count), minmax(0, 1fr));
  gap: 12px;
  width: 100%;
  min-width: 0;
  min-height: 100%;
}

.ai-board-column {
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
  overflow: visible;
  border-radius: 8px;
  background: var(--ai-board-column-bg);
}

.ai-board-column-head-mask {
  position: sticky;
  top: 0;
  z-index: 3;
  background: var(--workspace-bg);
}

.ai-board-column-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 10px;
  min-width: 0;
  border: 1px solid var(--ai-board-column-border);
  border-radius: 8px 8px 0 0;
  background: var(--ai-board-column-head-bg);
  padding: 10px;
}

.ai-board-column[data-tone="waiting"] .ai-board-column-head {
  border-top-color: var(--ai-board-column-waiting-border);
  border-right-color: var(--ai-board-column-waiting-border);
  border-left-color: var(--ai-board-column-waiting-border);
  background: linear-gradient(var(--ai-board-waiting-head-bg), var(--ai-board-waiting-head-bg)), var(--ai-board-column-head-bg);
}

.ai-board-column[data-tone="problem"] .ai-board-column-head {
  border-top-color: var(--ai-board-column-problem-border);
  border-right-color: var(--ai-board-column-problem-border);
  border-left-color: var(--ai-board-column-problem-border);
  background: linear-gradient(var(--ai-board-problem-head-bg), var(--ai-board-problem-head-bg)), var(--ai-board-column-head-bg);
}

.ai-board-column-head span {
  display: grid;
  gap: 3px;
  min-width: 0;
}

.ai-board-column-head strong,
.ai-board-column-head small {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
}

.ai-board-column-head strong {
  color: var(--ai-board-title);
  font-size: 13px;
  font-weight: 850;
  line-height: 1.2;
  white-space: nowrap;
}

.ai-board-column-head small {
  display: -webkit-box;
  color: var(--ai-board-muted);
  font-size: 11px;
  line-height: 1.28;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
}

.ai-board-column-head b {
  display: grid;
  min-width: 24px;
  height: 22px;
  place-items: center;
  border-radius: 999px;
  background: var(--ai-board-column-count-bg);
  color: var(--ai-board-chip-text);
  font-size: 11px;
}

.ai-board-column[data-tone="waiting"] .ai-board-column-head b {
  background: var(--ai-board-column-waiting-count-bg);
  color: var(--ai-board-waiting-text);
}

.ai-board-column[data-tone="problem"] .ai-board-column-head b {
  background: var(--ai-board-column-problem-count-bg);
  color: var(--ai-board-stale-text);
}

.ai-board-column-body-content {
  display: flex;
  position: relative;
  z-index: 1;
  flex: 1 0 auto;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
  border: solid var(--ai-board-column-border);
  border-width: 0 1px 1px;
  border-radius: 0 0 8px 8px;
  padding: 8px 10px 190px;
}

.ai-board-column[data-tone="waiting"] .ai-board-column-body-content {
  border-color: var(--ai-board-column-waiting-border);
}

.ai-board-column[data-tone="problem"] .ai-board-column-body-content {
  border-color: var(--ai-board-column-problem-border);
}

.ai-board-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(320px, 1fr));
  align-content: start;
  gap: 10px;
  min-width: 0;
  min-height: 100%;
  padding: 0 0 190px;
}

.ai-board-grid-group-label {
  display: flex;
  grid-column: 1 / -1;
  align-items: center;
  justify-content: space-between;
  min-width: 0;
  border-bottom: 1px solid var(--ai-board-column-border);
  color: var(--ai-board-title);
  font-size: 12px;
  font-weight: 500;
  padding: 8px 2px 6px;
}

.ai-board-grid-group-label span {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ai-board-grid-group-workspace {
  display: flex;
  align-items: center;
  gap: 7px;
  min-width: 0;
}

.ai-board-grid-group-workspace > svg {
  flex: 0 0 auto;
}

.ai-board-grid-group-workspace b {
  flex: 0 1 auto;
  min-width: 0;
  overflow: hidden;
  color: var(--ai-board-title);
  font-size: 12px;
  font-weight: 500;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ai-board-grid-group-label strong {
  flex: 0 0 auto;
  color: var(--ai-board-muted);
  font-size: 11px;
  font-weight: 500;
}

:global(.ai-session-path-tooltip) {
  max-width: min(480px, calc(100vw - 24px));
  overflow-wrap: anywhere;
  border: 1px solid var(--line-strong);
  background: var(--surface-overlay) !important;
  box-shadow: var(--shadow-popover);
  color: var(--text) !important;
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, "Liberation Mono", monospace;
  font-size: 11px;
  font-weight: 450;
  line-height: 1.4;
  padding: 6px 9px;
  -webkit-backdrop-filter: none;
  backdrop-filter: none;
}

.ai-board-empty {
  display: grid;
  place-items: center;
  min-height: 260px;
  border: 1px dashed var(--ai-board-empty-border);
  border-radius: 8px;
  background: var(--ai-board-empty-bg);
  color: var(--ai-board-empty-text);
  font-size: 13px;
  padding: 28px;
  text-align: center;
}

.ai-board-empty.error {
  color: var(--ai-board-empty-error);
}

.ai-board-column-empty {
  box-sizing: border-box;
  display: grid;
  width: 100%;
  min-height: 120px;
  place-items: center;
  border: 1px dashed var(--ai-board-empty-border);
  border-radius: 8px;
  color: var(--ai-board-column-empty-text);
  font-size: 12px;
  text-align: center;
}

.ai-board-grid-empty {
  box-sizing: border-box;
  display: grid;
  min-height: 180px;
  place-items: center;
  border: 1px dashed var(--ai-board-empty-border);
  border-radius: 8px;
  color: var(--ai-board-column-empty-text);
  font-size: 12px;
  text-align: center;
}

@media (prefers-reduced-motion: no-preference) {
  .ai-board-floating-dock-fade-enter-active {
    animation: ai-board-dock-appear 230ms cubic-bezier(0.22, 0.75, 0.3, 1);
  }

  .ai-board-floating-dock-fade-leave-active {
    animation: ai-board-dock-appear 130ms ease-in reverse;
    pointer-events: none;
  }
}

@keyframes ai-board-dock-appear {
  from { opacity: 0; translate: 0 8px; }
  to { opacity: 1; translate: 0 0; }
}

@media (max-width: 780px) {
  .ai-board-toolbar {
    align-items: flex-start;
    flex-direction: column;
  }

  .ai-board-search {
    width: 100%;
  }

  .ai-board-columns {
    grid-template-columns: minmax(0, 1fr);
    min-width: 0;
  }

  .ai-board-grid {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>

<template>
  <ContextMenuContent class="ai-session-context-menu" :collision-padding="8">
    <ContextMenuItem v-if="canMarkUnread && !isUnread" class="ai-session-context-menu-item" :disabled="isMarkingUnread" @select="$emit('markUnread')">
      <Mail />
      <span>{{ t("sessions.actions.markUnread") }}</span>
    </ContextMenuItem>
    <ContextMenuItem v-if="canPin" class="ai-session-context-menu-item" :disabled="pinning" @select="togglePin">
      <Pin />
      <span>{{ isPinned ? t("sessions.actions.unpin") : t("sessions.actions.pin") }}</span>
    </ContextMenuItem>
    <ContextMenuItem v-if="canRename" class="ai-session-context-menu-item" @select="$emit('renameSession')">
      <Pencil />
      <span>{{ t("sessions.actions.rename") }}</span>
    </ContextMenuItem>
    <ContextMenuSub v-if="canFork">
      <ContextMenuSubTrigger class="ai-session-context-menu-item" :disabled="isForking">
        <Split />
        <span>{{ isForking ? t("sessions.actions.forking") : t("sessions.actions.fork") }}</span>
      </ContextMenuSubTrigger>
      <ContextMenuSubContent class="ai-session-context-menu">
        <ContextMenuItem class="ai-session-context-menu-item" @select="$emit('forkSession', 'current')">{{ t("sessions.actions.forkCurrent") }}</ContextMenuItem>
        <ContextMenuItem class="ai-session-context-menu-item" @select="$emit('forkSession', 'managed-worktree')">{{ t("sessions.actions.forkWorktree") }}</ContextMenuItem>
      </ContextMenuSubContent>
    </ContextMenuSub>
    <ContextMenuItem v-if="canOpenTerminal" class="ai-session-context-menu-item" :disabled="isOpeningTerminal" @select="$emit('openTerminal')">
      <SquareTerminal />
      <span>{{ t("sessions.actions.openTerminal") }}</span>
    </ContextMenuItem>
    <ContextMenuItem v-if="canOpenApp" class="ai-session-context-menu-item" @select="$emit('openApp')">
      <ExternalLink />
      <span>{{ t("sessions.actions.openApp") }}</span>
    </ContextMenuItem>
    <ContextMenuSub v-if="storyTarget" @update:open="onStoryMenuOpen">
      <ContextMenuSubTrigger class="ai-session-context-menu-item" :disabled="storyMenuBusy">
        <BookOpen />
        <span>{{ t(currentStoryId ? "sessions.actions.moveToStory" : "sessions.actions.addToStory") }}</span>
      </ContextMenuSubTrigger>
      <ContextMenuSubContent class="ai-session-context-menu ai-session-context-story-menu">
        <ContextMenuItem v-if="storyLoading" class="ai-session-context-menu-item muted" disabled>
          {{ t("sessions.actions.loadingStories") }}
        </ContextMenuItem>
        <ContextMenuItem v-else-if="storyError" class="ai-session-context-menu-item muted" disabled>
          {{ storyError }}
        </ContextMenuItem>
        <template v-else>
          <ContextMenuItem v-if="!availableStories.length" class="ai-session-context-menu-item muted" disabled>
            {{ t("sessions.actions.noStories") }}
          </ContextMenuItem>
          <template v-for="story in availableStories" :key="story.id">
            <ContextMenuItem
              class="ai-session-context-story-item"
              :disabled="storyMenuBusy"
              @select="assignToStory(story.id)"
            >
              <Check v-if="story.id === currentStoryId" />
              <BookOpen v-else />
              <span>
                <strong>{{ story.title }}</strong>
                <small>{{ storyTargetNodeLabel(storyTarget, story.ownerNodeId) }}</small>
              </span>
            </ContextMenuItem>
          </template>
        </template>
      </ContextMenuSubContent>
    </ContextMenuSub>
    <ContextMenuSub>
      <ContextMenuSubTrigger class="ai-session-context-menu-item">
        <Copy />
        <span>{{ t("sessions.actions.copy") }}</span>
      </ContextMenuSubTrigger>
      <ContextMenuSubContent class="ai-session-context-menu">
        <ContextMenuItem class="ai-session-context-menu-item" :disabled="!sessionPath" @select="copyValue(sessionPath)">
          <Folder />
          <span>{{ t("sessions.actions.copyPath") }}</span>
        </ContextMenuItem>
        <ContextMenuItem class="ai-session-context-menu-item" :disabled="!sessionName" @select="copyValue(sessionName)">
          <Type />
          <span>{{ t("sessions.actions.copyName") }}</span>
        </ContextMenuItem>
        <ContextMenuItem class="ai-session-context-menu-item" @select="copyValue(sessionId)">
          <Hash />
          <span>{{ t("sessions.actions.copySessionId") }}</span>
        </ContextMenuItem>
      </ContextMenuSubContent>
    </ContextMenuSub>
    <ContextMenuSub v-if="showTriggerActions">
      <ContextMenuSubTrigger class="ai-session-context-menu-item">
        <Zap />
        <span>{{ boundTriggerCount ? t("sessions.actions.triggersBound", { count: boundTriggerCount }) : t("sessions.actions.addTrigger") }}</span>
      </ContextMenuSubTrigger>
      <ContextMenuSubContent class="ai-session-context-menu ai-session-context-trigger-menu">
        <ContextMenuItem v-if="!triggerTemplates.length" class="ai-session-context-menu-item muted" disabled>
          {{ t("sessions.actions.noTriggers") }}
        </ContextMenuItem>
        <ContextMenuItem
          v-for="trigger in triggerTemplates"
          v-else
          :key="trigger.templateId"
          class="ai-session-context-trigger-item"
          :disabled="isTriggerBusy(trigger.definitionHash)"
          @select="$emit('toggleTrigger', trigger.definitionHash)"
        >
          <Check v-if="isTriggerBound(trigger.definitionHash)" />
          <Zap v-else />
          <span>
            <strong>{{ trigger.name }}</strong>
            <small>{{ trigger.source.type }} · {{ shortHash(trigger.definitionHash) }}</small>
          </span>
          <small>{{ isTriggerBound(trigger.definitionHash) ? t("sessions.actions.remove") : t("sessions.actions.add") }}</small>
        </ContextMenuItem>
      </ContextMenuSubContent>
    </ContextMenuSub>
    <template v-if="colorTarget && canEditColors">
      <ContextMenuSeparator />
      <ContextMenuGroup class="session-color-picker" :aria-label="t('sessions.colorTags.label')">
        <ContextMenuCheckboxItem
          v-for="color in AI_SESSION_TAG_COLORS"
          :key="color"
          class="session-color-choice"
          :model-value="colorTarget.session.colorTags?.includes(color) ?? false"
          :aria-label="t(`sessions.colorTags.${color}`)"
          :aria-disabled="pendingColors.has(color) || undefined"
          :title="t(`sessions.colorTags.${color}`)"
          @select.prevent="toggleColor(color)"
        >
          <template #indicator><Check class="session-color-check" :size="12" :stroke-width="3" /></template>
          <AiSessionColorDot :color="color" />
        </ContextMenuCheckboxItem>
      </ContextMenuGroup>
    </template>
    <ContextMenuSeparator v-if="canCloseSession" />
    <ContextMenuItem v-if="canCloseSession" class="ai-session-context-menu-item danger" :disabled="isStoppingAppSession" @select="$emit('closeSession')">
      <Square />
      <span>{{ isStoppingAppSession ? t("sessions.actions.closingSession") : t("sessions.actions.closeSession") }}</span>
    </ContextMenuItem>
  </ContextMenuContent>
</template>

<script setup lang="ts">
import { BookOpen, Check, Copy, ExternalLink, Folder, Hash, Mail, Pencil, Pin, Split, Square, SquareTerminal, Type, Zap } from "@lucide/vue";
import { computed, inject, reactive, ref, watch } from "vue";
import { waitForAiSessionAuthority } from "@task-handoff/control-plane-client";
import { useI18n } from "vue-i18n";
import type { ControlPlaneTriggerTemplate } from "../../api/types";
import { assignAiSessionToStory, listStories } from "../../api/queries";
import type { Story } from "@task-handoff/protocol/stories";
import { showControlPlaneToast } from "../../apps/control-plane/useControlPlaneToasts";
import { canManageAiSessionsKey, verifyAiSessionSnapshotKey } from "../../apps/control-plane/useAiSessionStore";
import { sharedAiSessionsApi } from "../../api/sharedClient";
import { ApiError } from "../../api/client";
import { AI_SESSION_TAG_COLORS, supportsAiSessionColorTags, supportsAiSessionPinned, type AiSessionSummary, type AiSessionTagColor } from "@task-handoff/protocol/ai-sessions";
import AiSessionColorDot from "./AiSessionColorDot.vue";
import { storyTargetNodeLabel, type AiSessionStoryTarget } from "./storyTarget";
import {
  ContextMenuContent,
  ContextMenuCheckboxItem,
  ContextMenuGroup,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
} from "../ui/context-menu";

const { t } = useI18n();

const props = withDefaults(defineProps<{
  boundTriggerCount: number;
  hasAppSession: boolean;
  canOpenApp: boolean;
  canOpenTerminal?: boolean;
  canFork?: boolean;
  canMarkUnread?: boolean;
  canRename?: boolean;
  isForking?: boolean;
  isMarkingUnread?: boolean;
  isOpeningTerminal?: boolean;
  isStoppingAppSession?: boolean;
  isUnread?: boolean;
  sessionId: string;
  sessionName?: string;
  sessionPath?: string;
  showTriggerActions?: boolean;
  canCloseSession?: boolean;
  colorTarget?: { instanceId: string; session: Pick<AiSessionSummary, "id" | "actions" | "colorTags"> };
  pinTarget?: { instanceId: string; session: Pick<AiSessionSummary, "id" | "actions" | "pinned"> };
  storyTarget?: AiSessionStoryTarget;
  isTriggerBound: (configHash: string) => boolean;
  isTriggerBusy: (configHash: string) => boolean;
  shortHash: (value: string) => string;
  triggerTemplates: ControlPlaneTriggerTemplate[];
}>(), {
  canCloseSession: true,
  canMarkUnread: true,
  showTriggerActions: true,
});

const emit = defineEmits<{
  closeSession: [];
  markUnread: [];
  openApp: [];
  openTerminal: [];
  renameSession: [];
  forkSession: [mode: "current" | "managed-worktree"];
  toggleTrigger: [configHash: string];
  storyAssigned: [target: AiSessionStoryTarget, moved: boolean];
  storyAssignFailed: [target: AiSessionStoryTarget, error: unknown];
}>();

const storyLoading = ref(false);
const storyError = ref("");
const stories = ref<Story[]>([]);
const assigningStoryId = ref<string>();
const storyMenuBusy = computed(() => Boolean(assigningStoryId.value));
const currentStoryId = computed(() => props.storyTarget?.storyId || undefined);
const availableStories = computed(() => stories.value.filter((story) => !story.archivedAt));
const verifySnapshot = inject(verifyAiSessionSnapshotKey, undefined);
const canManageAiSessions = inject(canManageAiSessionsKey, undefined);
const canEditColors = computed(() => canManageAiSessions?.value !== false && supportsAiSessionColorTags(props.colorTarget?.session.actions));
const pendingColors = reactive(new Set<AiSessionTagColor>());
const canPin = computed(() => canManageAiSessions?.value !== false && supportsAiSessionPinned(props.pinTarget?.session.actions));
const isPinned = computed(() => props.pinTarget?.session.pinned === true);
const pinning = ref(false);

async function toggleColor(color: AiSessionTagColor) {
  const target = props.colorTarget;
  if (!target || pendingColors.has(color) || !canEditColors.value) return;
  const selected = !target.session.colorTags?.includes(color);
  pendingColors.add(color);
  try {
    try {
      await sharedAiSessionsApi.setColorTag(target.instanceId, target.session.id, color, selected);
    } catch (error) {
      showControlPlaneToast(t("sessions.colorTags.failed"), "error");
      if (!(error instanceof ApiError) || !error.status || error.retryable || error.status >= 500) {
        await verifySnapshot?.(target.instanceId).catch(() => undefined);
      }
      return;
    }
    const matches = () => props.colorTarget?.instanceId !== target.instanceId
      || props.colorTarget?.session.id !== target.session.id
      || Boolean(props.colorTarget.session.colorTags?.includes(color)) === selected;
    if (!(await waitForAiSessionAuthority(matches, (notify) => watch(matches, notify)))) {
      await verifySnapshot?.(target.instanceId).catch(() => showControlPlaneToast(t("sessions.colorTags.failed"), "error"));
    }
  } finally {
    pendingColors.delete(color);
  }
}

async function togglePin() {
  const target = props.pinTarget;
  if (!target || pinning.value || !canPin.value) return;
  const pinned = target.session.pinned !== true;
  pinning.value = true;
  try {
    try {
      await sharedAiSessionsApi.setPinned(target.instanceId, target.session.id, pinned);
    } catch (error) {
      showControlPlaneToast(t("sessions.actions.pinFailed"), "error");
      if (!(error instanceof ApiError) || !error.status || error.retryable || error.status >= 500) {
        await verifySnapshot?.(target.instanceId).catch(() => undefined);
      }
      return;
    }
    const matches = () => props.pinTarget?.instanceId !== target.instanceId
      || props.pinTarget?.session.id !== target.session.id
      || (props.pinTarget.session.pinned === true) === pinned;
    if (!(await waitForAiSessionAuthority(matches, (notify) => watch(matches, notify)))) {
      await verifySnapshot?.(target.instanceId).catch(() => showControlPlaneToast(t("sessions.actions.pinFailed"), "error"));
    }
  } finally {
    pinning.value = false;
  }
}

async function copyValue(value: string | undefined) {
  if (!value || !navigator.clipboard?.writeText) {
    showControlPlaneToast(t("sessions.actions.copyFailed"), "error");
    return;
  }
  try {
    await navigator.clipboard.writeText(value);
    showControlPlaneToast(t("sessions.actions.copied"), "success");
  } catch {
    showControlPlaneToast(t("sessions.actions.copyFailed"), "error");
  }
}

async function loadStories() {
  const target = props.storyTarget;
  if (!target || storyLoading.value) return;
  storyLoading.value = true;
  storyError.value = "";
  stories.value = [];
  try {
    const payload = await listStories(target.nodeId);
    stories.value = payload.stories || [];
  } catch (cause) {
    const detail = cause instanceof Error ? ` (${cause.message})` : "";
    storyError.value = `${t("sessions.actions.storiesLoadFailed")}${detail}`;
  } finally {
    storyLoading.value = false;
  }
}

function onStoryMenuOpen(open: boolean) {
  if (open) void loadStories();
}

async function assignToStory(storyId: string) {
  const target = props.storyTarget;
  if (!target || assigningStoryId.value) return;
  if (target.storyId === storyId) return;
  const moved = Boolean(target.storyId);
  assigningStoryId.value = storyId;
  try {
    await assignAiSessionToStory(target.instanceId, target.sessionId, storyId);
    const updatedTarget = { ...target, storyId };
    await loadStories();
    emit("storyAssigned", updatedTarget, moved);
  } catch (cause) {
    storyError.value = t("sessions.actions.storyAssignFailed");
    emit("storyAssignFailed", target, cause);
  } finally {
    assigningStoryId.value = undefined;
  }
}
</script>

<style scoped>
:global(.ai-session-context-menu) {
  min-width: min(216px, var(--reka-context-menu-content-available-width, 216px));
  max-width: var(--reka-context-menu-content-available-width);
  border: 1px solid var(--ai-board-column-border);
  background: var(--surface-inset);
  color: var(--ai-board-title);
  padding: 6px;
}

.session-color-picker {
  --session-color-choice-size: 28px;
  display: flex;
  flex-wrap: wrap;
  gap: 1px;
}

.session-color-choice {
  --session-color-dot-size: 16px;
  flex: none;
  width: var(--session-color-choice-size);
  height: var(--session-color-choice-size);
  justify-content: center;
  padding: 0;
}

.session-color-choice:focus-visible {
  outline: 2px solid currentColor;
  outline-offset: -2px;
}

.session-color-choice[aria-disabled="true"] { opacity: 0.55; }
.session-color-choice > :deep(span:first-child) { left: auto; z-index: 1; }
.session-color-check { color: var(--surface-inset); }

:global(.ai-session-context-menu .ai-session-context-menu-item) {
  display: flex;
  align-items: center;
  min-height: 32px;
  border-radius: 6px;
  font-size: 13px;
  padding: 6px 8px;
}

:global(.ai-session-context-menu-item.muted) {
  color: var(--ai-board-muted);
}

:global(.ai-session-context-menu-item.danger) {
  color: var(--ai-board-stale-text);
}

:global(.ai-session-context-trigger-menu) {
  min-width: 250px;
}

:global(.ai-session-context-menu .ai-session-context-trigger-item) {
  display: grid;
  grid-template-columns: var(--control-plane-menu-icon-size) minmax(0, 1fr) auto;
  min-height: 34px;
  border-radius: 6px;
  font-size: 13px;
  padding: 6px 8px;
}

:global(.ai-session-context-trigger-item > span) {
  display: grid;
  min-width: 0;
}

:global(.ai-session-context-trigger-item strong),
:global(.ai-session-context-trigger-item small) {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

:global(.ai-session-context-trigger-item strong) {
  color: var(--ai-board-title);
  font-size: 13px;
  font-weight: 500;
  line-height: 1.2;
}

:global(.ai-session-context-trigger-item small) {
  color: var(--ai-board-muted);
  font-size: 12px;
  line-height: 1.2;
}

:global(.ai-session-context-story-menu) {
  min-width: 220px;
}

:global(.ai-session-context-menu .ai-session-context-story-item) {
  display: grid;
  grid-template-columns: var(--control-plane-menu-icon-size) minmax(0, 1fr);
  min-height: 34px;
  border-radius: 6px;
  font-size: 13px;
  padding: 6px 8px;
}

:global(.ai-session-context-story-item > span) {
  display: grid;
  min-width: 0;
}

:global(.ai-session-context-story-item strong),
:global(.ai-session-context-story-item small) {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

:global(.ai-session-context-story-item strong) {
  color: var(--ai-board-title);
  font-size: 13px;
  font-weight: 500;
  line-height: 1.2;
}

:global(.ai-session-context-story-item small) {
  color: var(--ai-board-muted);
  font-size: 12px;
  line-height: 1.2;
}
</style>

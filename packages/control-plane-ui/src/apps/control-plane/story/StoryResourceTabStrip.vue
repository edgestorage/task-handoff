<template>
  <ResourceTabStrip :items="visibleItems" :active-key="activeKey" @select="$emit('select', $event)" v-slot="{ onKeydown }">
  <ResourceTabViewport ref="viewport" :active-key="activeKey" :item-count="visibleItems.length">
  <TransitionGroup name="session-tab-reorder" tag="div" class="session-tab-strip-content" role="tablist" :aria-label="t('stories.resources.tabs')" @keydown="onKeydown" @enter="animateResourceTabEnter">
    <span
      v-for="item in visibleItems"
      :key="item.key"
      class="story-resource-tab-shell session-tab-sortable-shell"
    >
      <ContextMenu>
        <ContextMenuTrigger as-child>
          <ResourceTabItem
            :label="item.label"
            :active="item.key === activeKey"
            :drag-placeholder="draggingKey === item.key"
            :closing="item.closing"
            :close-label="item.closeLabel"
            :close-title="item.closeLabel"
            :data-resource-tab-key="item.key"
            :tabindex="item.key === (activeKey || items[0]?.key) ? 0 : -1"
            @select="handleSelect($event, item.key)"
            @close="$emit('close', item.key)"
            @pointerdown="startPointer($event, item)"
            @mouseenter="enterTab($event, item)"
            @pointermove="showTabDetail($event, item)"
            @mouseleave="leaveTab(item)"
            @focusin="showTabDetail($event, item)"
            @focusout="scheduleTabDetailClose"
          >
            <template #icon>
              <Terminal v-if="item.kind === 'terminal'" :size="14" class="session-tab-icon" />
              <Monitor v-else-if="item.kind === 'remote-desktop'" :size="14" class="session-tab-icon" />
              <BrowserTabIcon v-else-if="item.kind === 'embedded-browser'" :src="item.faviconUrl" :size="14" class="session-tab-icon" />
              <AppWindow v-else-if="item.kind === 'app'" :size="14" class="session-tab-icon" />
              <ThMiniAppIcon v-else-if="item.kind === 'th-mini-app'" :app="item.thMiniApp" :size="14" class="session-tab-icon" />
              <LayoutGrid v-else-if="item.kind === 'th-mini-app-catalog'" :size="14" class="session-tab-icon" />
              <FolderTree v-else-if="item.kind === 'files'" :size="14" class="session-tab-icon" />
              <FileDiff v-else-if="item.kind === 'changes-review'" :size="14" class="session-tab-icon" />
              <GitBranch v-else :size="14" class="session-tab-icon" />
            </template>
            <input
              v-if="editingKey === item.key"
              :ref="setRenameInput"
              v-model="titleDraft"
              class="session-tab-title-input"
              :aria-invalid="Boolean(renameError)"
              :disabled="renaming"
              :title="renameError"
              maxlength="120"
              @click.stop
              @blur="commitRename(item)"
              @keydown.enter.stop.prevent="commitRename(item)"
              @keydown.escape.stop.prevent="cancelRename"
            />
          </ResourceTabItem>
        </ContextMenuTrigger>
        <ContextMenuContent class="instance-action-menu story-resource-tab-menu" @close-auto-focus="holdRenameFocus">
          <ContextMenuItem
            v-if="item.rename"
            class="instance-action-item"
            :disabled="item.rename === 'unavailable' || item.closing"
            :title="item.rename === 'unavailable' ? t('sessions.tabs.renameUnavailable') : undefined"
            @select="beginRename(item)"
          >
            <Pencil :size="14" />
            <span>{{ t("sessions.tabs.rename") }}</span>
          </ContextMenuItem>
          <ThMiniAppSaveMenuItem v-if="item.thMiniApp" :app="item.thMiniApp" />
          <ContextMenuItem v-if="item.favorite" class="instance-action-item" :disabled="item.favorite.disabled" @select="item.favorite.toggle()">
            <Star :size="14" aria-hidden="true" />
            <span>{{ t(item.favorite.disabled ? 'stories.resources.websiteFavoritesFull' : item.favorite.selected ? 'stories.resources.removeFavorite' : 'stories.resources.addFavorite', { label: item.label }) }}</span>
          </ContextMenuItem>
          <ContextMenuSeparator v-if="item.rename || item.favorite || item.thMiniApp?.hasProject" />
          <ContextMenuItem class="instance-action-item" :disabled="item.closing" @select="$emit('close', item.key)">
            <X :size="14" />
            <span>{{ item.closeLabel }}</span>
          </ContextMenuItem>
        </ContextMenuContent>
      </ContextMenu>
    </span>
  </TransitionGroup>
  </ResourceTabViewport>
  </ResourceTabStrip>
  <Teleport to="body">
    <div v-if="pointerDrag" class="session-tab-pointer-overlay" :style="pointerOverlayStyle" aria-hidden="true">
      <ThMiniAppIcon v-if="pointerDrag.item.kind === 'th-mini-app'" :app="pointerDrag.item.thMiniApp" :size="14" class="session-tab-icon" />
      <component :is="dragIcon" v-else :size="14" class="session-tab-icon" />
      <strong>{{ pointerDrag.item.label }}</strong>
    </div>
    <Transition name="session-tab-detail">
      <div v-if="tabDetailVisible && tabDetailItem" class="session-tab-detail-tooltip" :style="tabDetailStyle" role="tooltip" @mouseenter="cancelTabDetailClose" @mouseleave="scheduleTabDetailClose">
        <strong class="session-tab-detail-title">{{ tabDetailItem.label }}</strong>
        <span class="session-tab-detail-subtitle">{{ tabDetailItem.description }}</span>
      </div>
    </Transition>
  </Teleport>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch, type ComponentPublicInstance } from "vue";
import { useI18n } from "vue-i18n";
import { AppWindow, FileDiff, FolderTree, GitBranch, Globe2, LayoutGrid, Monitor, Pencil, Star, Terminal, X } from "@lucide/vue";
import type { ComposerMentionCandidate } from "@task-handoff/control-plane-client";
import type { ThMiniAppRecord } from "@task-handoff/protocol/th-mini-apps";
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuSeparator, ContextMenuTrigger } from "../../../components/ui/context-menu";
import { composerHoverMentionKey, useComposerHoverMentionController } from "../../../components/ai-session/hoverMention";
import { translateApiError } from "../../../i18n/apiError";
import { showControlPlaneToast } from "../useControlPlaneToasts";
import BrowserTabIcon from "../shared/BrowserTabIcon.vue";
import ThMiniAppIcon from "../shared/ThMiniAppIcon.vue";
import ThMiniAppSaveMenuItem from "../shared/ThMiniAppSaveMenuItem.vue";
import ResourceTabItem from "../shared/ResourceTabItem.vue";
import { focusResourceTabTitleInput } from "../shared/resourceTabRename.ts";
import { animateResourceTabEnter } from "../shared/resourceTabEnter.ts";
import ResourceTabStrip from "../shared/ResourceTabStrip.vue";
import ResourceTabViewport from "../shared/ResourceTabViewport.vue";
import { reorderStoryResourceKeys, storyResourceDropTargetAt, type StoryResourceDropPlacement, type StoryResourceDropTarget } from "./storyResourceOrder.ts";

export type StoryResourceTabItem = {
  key: string;
  label: string;
  instanceLabel: string;
  description: string;
  closeLabel: string;
  kind: "terminal" | "app" | "th-mini-app" | "th-mini-app-catalog" | "remote-desktop" | "embedded-browser" | "files" | "changes-review" | "worktrees";
  status?: string;
  faviconUrl?: string;
  thMiniApp?: ThMiniAppRecord;
  mentionCandidate?: ComposerMentionCandidate;
  closing?: boolean;
  rename?: "enabled" | "unavailable";
  favorite?: { selected: boolean; disabled: boolean; toggle: () => void };
};

const props = defineProps<{
  items: StoryResourceTabItem[];
  activeKey: string;
  deferEnter?: boolean;
  renameResource?: (key: string, title: string) => Promise<void>;
}>();
const emit = defineEmits<{
  select: [key: string];
  close: [key: string];
  reorder: [sourceKey: string, targetKey: string, placement: StoryResourceDropPlacement];
}>();
const { t } = useI18n();
const hoverMentions = useComposerHoverMentionController();
const viewport = ref<InstanceType<typeof ResourceTabViewport>>();
const draggingKey = ref("");
const dropTarget = ref<StoryResourceDropTarget>();
const suppressClickUntil = ref(0);
const pointerDrag = ref<{ item: StoryResourceTabItem; x: number; y: number; width: number; height: number }>();
const DEFER_ENTER_DELAY_MS = 180;
const deferredEnterKey = ref("");
let deferredEnterTimer: ReturnType<typeof setTimeout> | undefined;
function clearDeferredEnterTimer() {
  clearTimeout(deferredEnterTimer);
  deferredEnterTimer = undefined;
}
watch(
  () => [props.deferEnter, props.activeKey, props.items.map((item) => item.key)] as const,
  ([deferEnter, key, keys], [, , previousKeys]) => {
    if (!deferEnter || !key || !keys.includes(key) || previousKeys.includes(key)) return;
    clearDeferredEnterTimer();
    deferredEnterKey.value = key;
    deferredEnterTimer = setTimeout(() => {
      deferredEnterKey.value = "";
      deferredEnterTimer = undefined;
    }, DEFER_ENTER_DELAY_MS);
  },
);
onBeforeUnmount(clearDeferredEnterTimer);
const tabDetailItem = ref<StoryResourceTabItem>();
const tabDetailVisible = ref(false);
const tabDetailPosition = ref({ left: 12, top: 12 });
const tabDetailStyle = computed(() => ({ left: `${tabDetailPosition.value.left}px`, top: `${tabDetailPosition.value.top}px` }));
const editingKey = ref("");
const titleDraft = ref("");
const renameError = ref("");
const renaming = ref(false);
const renameInput = ref<HTMLInputElement>();
const TAB_DETAIL_DELAY_MS = 1_000;
const TAB_DETAIL_SKIP_DELAY_MS = 800;
const TAB_DETAIL_CLOSE_DELAY_MS = 120;
let tabDetailOpenTimer: ReturnType<typeof setTimeout> | undefined;
let tabDetailCloseTimer: ReturnType<typeof setTimeout> | undefined;
let tabDetailClosedAt = 0;
let pending: { pointerId: number; item: StoryResourceTabItem; tab: HTMLElement; startX: number; startY: number; offsetX: number; offsetY: number; width: number; height: number } | undefined;
let moved = false;

function tabMentionKey(item: StoryResourceTabItem) {
  return composerHoverMentionKey("story-resource-tab", item.key);
}

function enterTab(event: Event, item: StoryResourceTabItem) {
  showTabDetail(event, item);
  if (item.mentionCandidate) hoverMentions?.schedule(tabMentionKey(item), item.mentionCandidate);
}

function leaveTab(item: StoryResourceTabItem) {
  hoverMentions?.cancel(tabMentionKey(item));
  scheduleTabDetailClose();
}

function cancelTabDetailClose() {
  if (tabDetailCloseTimer) clearTimeout(tabDetailCloseTimer);
  tabDetailCloseTimer = undefined;
}
function closeTabDetail() {
  if (tabDetailOpenTimer) clearTimeout(tabDetailOpenTimer);
  cancelTabDetailClose();
  tabDetailOpenTimer = undefined;
  if (tabDetailVisible.value) tabDetailClosedAt = Date.now();
  tabDetailVisible.value = false;
}
function scheduleTabDetailClose() {
  if (tabDetailOpenTimer) clearTimeout(tabDetailOpenTimer);
  tabDetailOpenTimer = undefined;
  cancelTabDetailClose();
  tabDetailCloseTimer = setTimeout(closeTabDetail, TAB_DETAIL_CLOSE_DELAY_MS);
}
function showTabDetail(event: Event, item: StoryResourceTabItem) {
  if (!(event.currentTarget instanceof HTMLElement)) return;
  cancelTabDetailClose();
  if (tabDetailOpenTimer) clearTimeout(tabDetailOpenTimer);
  const bounds = event.currentTarget.getBoundingClientRect();
  const cardWidth = Math.min(280, window.innerWidth - 24);
  tabDetailPosition.value = { left: Math.max(12, Math.min(bounds.left, window.innerWidth - cardWidth - 12)), top: bounds.bottom + 4 };
  tabDetailItem.value = item;
  if (tabDetailVisible.value || Date.now() - tabDetailClosedAt <= TAB_DETAIL_SKIP_DELAY_MS) {
    tabDetailVisible.value = true;
    return;
  }
  tabDetailOpenTimer = setTimeout(() => { tabDetailVisible.value = true; tabDetailOpenTimer = undefined; }, TAB_DETAIL_DELAY_MS);
}

function setRenameInput(element: Element | ComponentPublicInstance | null) {
  renameInput.value = element instanceof HTMLInputElement ? element : undefined;
}

async function beginRename(item: StoryResourceTabItem) {
  if (item.rename !== "enabled" || !props.renameResource || item.closing) return;
  editingKey.value = item.key;
  titleDraft.value = item.label;
  renameError.value = "";
  await focusResourceTabTitleInput(renameInput);
}

function holdRenameFocus(event: Event) {
  if (editingKey.value) event.preventDefault();
}

function cancelRename() {
  editingKey.value = "";
  titleDraft.value = "";
  renameError.value = "";
  renaming.value = false;
}

async function commitRename(item: StoryResourceTabItem) {
  if (editingKey.value !== item.key || renaming.value) return;
  const title = titleDraft.value.trim();
  if (!title) {
    renameError.value = t("sessions.tabs.titleRequired");
    await nextTick();
    renameInput.value?.focus();
    return;
  }
  if (title === item.label) {
    cancelRename();
    return;
  }
  renaming.value = true;
  renameError.value = "";
  try {
    await props.renameResource?.(item.key, title);
    cancelRename();
  } catch (error) {
    renaming.value = false;
    showControlPlaneToast(translateApiError(error, t, t("sessions.tabs.renameFailed")), "error");
    await nextTick();
    renameInput.value?.focus();
  }
}

function startPointer(event: PointerEvent, item: StoryResourceTabItem) {
  if (event.button !== 0 || item.closing) return;
  const target = event.target instanceof Element ? event.target : undefined;
  if (target?.closest("button, input")) return;
  const tab = event.currentTarget instanceof HTMLElement ? event.currentTarget : undefined;
  if (!tab) return;
  cancelPointer();
  const bounds = tab.getBoundingClientRect();
  pending = { pointerId: event.pointerId, item, tab, startX: event.clientX, startY: event.clientY, offsetX: event.clientX - bounds.left, offsetY: event.clientY - bounds.top, width: bounds.width, height: bounds.height };
  window.addEventListener("pointermove", movePointer, true);
  window.addEventListener("pointerup", finishPointer, true);
  window.addEventListener("pointercancel", cancelPointer, true);
  window.addEventListener("keydown", cancelEscape, true);
}
function movePointer(event: PointerEvent) {
  if (!pending || event.pointerId !== pending.pointerId) return;
  if (!draggingKey.value && Math.hypot(event.clientX - pending.startX, event.clientY - pending.startY) < 5) return;
  event.preventDefault();
  if (!draggingKey.value) {
    draggingKey.value = pending.item.key;
    try { pending.tab.setPointerCapture?.(pending.pointerId); } catch { /* Window listeners remain authoritative. */ }
    document.body.classList.add("session-tab-pointer-dragging");
  }
  pointerDrag.value = { item: pending.item, x: event.clientX - pending.offsetX, y: event.clientY - pending.offsetY, width: pending.width, height: pending.height };
  moved = true;
  const scope = pending?.tab.closest<HTMLElement>(".story-resource-sidebar, .instance-detail-titlebar-tabs") || document.body;
  const tabs = [...scope.querySelectorAll<HTMLElement>("[data-resource-tab-key]")].filter((tab) => tab.dataset.resourceTabKey !== draggingKey.value && tab.dataset.storyTab !== "true");
  dropTarget.value = storyResourceDropTargetAt(tabs.flatMap((tab) => {
    const key = tab.dataset.resourceTabKey;
    if (!key) return [];
    const bounds = tab.getBoundingClientRect();
    return [{ key, midpoint: bounds.left + bounds.width / 2 }];
  }), event.clientX);
  viewport.value?.scrollAtPointer(event.clientX);
}
function finishPointer(event: PointerEvent) {
  if (!pending || event.pointerId !== pending.pointerId) return;
  if (draggingKey.value && moved && dropTarget.value) emit("reorder", draggingKey.value, dropTarget.value.key, dropTarget.value.placement);
  cleanupPointer(Boolean(draggingKey.value));
}
function cancelEscape(event: KeyboardEvent) { if (event.key === "Escape") { event.preventDefault(); cancelPointer(); } }
function cancelPointer() { cleanupPointer(Boolean(draggingKey.value)); }
function cleanupPointer(suppressClick: boolean) {
  const current = pending;
  window.removeEventListener("pointermove", movePointer, true);
  window.removeEventListener("pointerup", finishPointer, true);
  window.removeEventListener("pointercancel", cancelPointer, true);
  window.removeEventListener("keydown", cancelEscape, true);
  if (current?.tab.hasPointerCapture?.(current.pointerId)) current.tab.releasePointerCapture(current.pointerId);
  pending = undefined;
  pointerDrag.value = undefined;
  draggingKey.value = "";
  dropTarget.value = undefined;
  moved = false;
  document.body.classList.remove("session-tab-pointer-dragging");
  if (suppressClick) suppressClickUntil.value = Date.now() + 250;
}
function handleSelect(event: MouseEvent | KeyboardEvent, key: string) {
  if (Date.now() < suppressClickUntil.value) {
    event.preventDefault();
    event.stopPropagation();
    return;
  }
  emit("select", key);
}
const renderedItems = computed(() => deferredEnterKey.value
  ? props.items.filter((item) => item.key !== deferredEnterKey.value)
  : props.items);
const visibleItems = computed(() => {
  if (!draggingKey.value || !dropTarget.value) return renderedItems.value;
  const byKey = new Map(renderedItems.value.map((item) => [item.key, item]));
  return reorderStoryResourceKeys([...byKey.keys()], draggingKey.value, dropTarget.value.key, dropTarget.value.placement)
    .map((key) => byKey.get(key)!);
});
const pointerOverlayStyle = computed(() => pointerDrag.value ? {
  width: `${pointerDrag.value.width}px`,
  height: `${pointerDrag.value.height}px`,
  transform: `translate3d(${pointerDrag.value.x}px, ${pointerDrag.value.y}px, 0)`,
} : undefined);
const dragIcon = computed(() => {
  const kind = pointerDrag.value?.item.kind;
  if (kind === "terminal") return Terminal;
  if (kind === "remote-desktop") return Monitor;
  if (kind === "embedded-browser") return Globe2;
  if (kind === "app") return AppWindow;
  if (kind === "th-mini-app-catalog") return LayoutGrid;
  if (kind === "files") return FolderTree;
  if (kind === "changes-review") return FileDiff;
  return GitBranch;
});
onBeforeUnmount(() => { cancelPointer(); closeTabDetail(); cancelRename(); });
</script>

<style scoped>
:global(.instance-action-menu.story-resource-tab-menu) {
  width: max-content;
  min-width: 158px;
  max-width: min(280px, calc(100vw - 24px));
}
.story-resource-tab-shell { -webkit-app-region:no-drag; }
</style>

<style src="../shared/InstanceActionMenu.css"></style>

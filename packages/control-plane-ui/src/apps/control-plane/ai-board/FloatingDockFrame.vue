<template>
  <aside
    ref="dockRoot"
    class="ai-board-floating-dock"
    :class="{ 'is-creation': creation }"
    :data-mode="dockMode"
    :inert="mode === 'minimized'"
    :data-position="dockPosition"
    :data-dragging="dragLeft !== undefined || undefined"
    :aria-label="label"
    :style="dockStyle"
    @focusin="handleDockFocusIn"
    @focusout="handleDockFocusOut"
    @pointerenter="previewHeader"
    @pointerleave="leaveDock"
    @click.stop
  >
    <FloatingPanelMinimizer
      v-if="collapsed"
      :panel="dockRoot"
      :target="appDock ? '#session-preview-floating-panel-actions' : '#workbench-floating-panel-actions'"
      :minimized="mode === 'minimized'"
      :busy="sessionBusy"
      :label="t('sessions.detail.restoreDock', { title: minimizedTitle })"
      :title="minimizedTitle"
      @restore="$emit('update:mode', 'composer')"
      @restored="$emit('restored')"
    />
    <div class="ai-board-floating-resize ai-board-floating-resize-left" @pointerdown.stop.prevent="startResize('left', $event)" />
    <div class="ai-board-floating-resize ai-board-floating-resize-right" @pointerdown.stop.prevent="startResize('right', $event)" />
    <template v-if="!collapsed && !creation">
      <div class="ai-board-floating-resize ai-board-floating-resize-top" @pointerdown.stop.prevent="startResize('top', $event)" />
      <div class="ai-board-floating-resize ai-board-floating-resize-top-left" @pointerdown.stop.prevent="startResize('top-left', $event)" />
      <div class="ai-board-floating-resize ai-board-floating-resize-top-right" @pointerdown.stop.prevent="startResize('top-right', $event)" />
    </template>
    <div class="ai-board-floating-detail-clip" :inert="dockMode === 'composer'">
      <section
        class="ai-board-floating-detail"
        :class="{ 'is-scrolled': detailScrolled }"
      >
        <header class="ai-board-floating-head" @pointerdown="startDockDrag" @focusout="leaveHeader">
          <TooltipProvider :delay-duration="120">
            <div
              class="ai-board-floating-context"
              role="slider"
              tabindex="0"
              :aria-label="t('sessions.detail.dockPosition')"
              :aria-valuemin="0"
              :aria-valuemax="dockPositions.length - 1"
              :aria-valuenow="dockPositions.indexOf(dockPosition)"
              :aria-valuetext="t(`sessions.detail.dockPositions.${dockPosition}`)"
              @keydown="handleDockKey"
            >
              <slot name="context" />
            </div>
          </TooltipProvider>
          <div class="ai-board-floating-head-actions" @pointerdown.stop>
            <slot name="actions" />
            <button
              type="button"
              class="ai-board-floating-toggle"
              :title="toggleLabel"
              :aria-label="toggleLabel"
              :aria-expanded="!collapsed"
              @click="$emit('update:mode', collapsed ? 'expanded' : 'composer')"
            >
              <ChevronDown v-if="!collapsed" :size="15" />
              <ChevronUp v-else :size="15" />
            </button>
            <button v-if="collapsed" type="button" :title="t('common.actions.minimize')" :aria-label="t('common.actions.minimize')" @click="$emit('update:mode', 'minimized')">
              <Minus :size="15" />
            </button>
          </div>
        </header>

        <slot name="detail" />
      </section>
    </div>

    <slot :focus-header="focusHeader" />
  </aside>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeMount, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useEventListener } from "@vueuse/core";
import { useI18n } from "vue-i18n";
import { ChevronDown, ChevronUp, Minus } from "@lucide/vue";
import { TooltipProvider } from "../../../components/ui/tooltip";
import FloatingPanelMinimizer from "../FloatingPanelMinimizer.vue";
import type { FloatingPanelMode } from "../floatingPanelMotion";
import { dockPositions, dockWidthChange, nearestDockPosition, readDockPosition, type DockPosition } from "./aiBoardDockPosition";

const { t } = useI18n();
const props = defineProps<{
  mode: FloatingPanelMode;
  label: string;
  minimizedTitle: string;
  sessionBusy?: boolean;
  detailScrolled?: boolean;
  creation?: boolean;
  targetKey: string;
  appDock?: boolean;
}>();
const emit = defineEmits<{ "update:mode": [mode: FloatingPanelMode]; restored: [] }>();
defineExpose({ element: () => dockRoot.value });

type ResizeHandle = "top" | "left" | "right" | "top-left" | "top-right";

const MIN_DOCK_WIDTH = 420;
const DEFAULT_DOCK_WIDTH = 760;
const DEFAULT_COMPOSER_SPACE = 100;
const MIN_DOCK_HEIGHT = 280;
const DEFAULT_DOCK_HEIGHT = 520;
const DOCK_EDGE_GUTTER = 18;
const DOCK_HORIZONTAL_GUTTER = DOCK_EDGE_GUTTER * 2;
const DOCK_VERTICAL_GUTTER = DOCK_EDGE_GUTTER * 2;
const DOCK_SIZE_STORAGE_KEY = "task-handoff:ai-board:floating-dock-size";
const DOCK_INTERACTION_OVERLAY_SELECTOR = [
  "[data-reka-popper-content-wrapper]",
  "[data-ai-session-composer-overlay]",
  ".ai-session-model-menu",
  ".ai-session-permission-menu",
  ".ai-session-session-trigger-menu",
  ".ai-session-composer-options",
  ".ai-session-image-preview",
].join(",");
const DOCK_DISMISS_FOCUS_SELECTOR = "[data-floating-dock-dismiss-focus]";

const dockWidth = ref(DEFAULT_DOCK_WIDTH);
const dockHeight = ref(DEFAULT_DOCK_HEIGHT);
const dockPosition = ref<DockPosition>(props.appDock ? "right" : "center");
const dragLeft = ref<number>();
const dockRoot = ref<HTMLElement>();
const collapsed = computed(() => props.mode !== "expanded");
const headerHovered = ref(false);
const headerFocused = ref(false);
const dockMode = computed(() => props.mode === "composer" && (headerHovered.value || headerFocused.value) ? "header" : props.mode);
const toggleLabel = computed(() => collapsed.value ? t("sessions.tabs.expand") : t("sessions.detail.collapse"));

async function focusHeader() {
  headerFocused.value = true;
  await nextTick();
  dockRoot.value?.querySelector<HTMLButtonElement>(".ai-board-floating-toggle")?.focus({ preventScroll: true });
}

function leaveHeader(event: FocusEvent) {
  if (!(event.currentTarget as HTMLElement).contains(event.relatedTarget as Node | null)) headerFocused.value = false;
}

function previewHeader(event: PointerEvent) {
  if (props.mode === "composer" && event.pointerType === "mouse") headerHovered.value = true;
}

function leaveDock() {
  if (!activeDrag) headerHovered.value = false;
}

function targetElement(target: EventTarget | null) {
  if (target instanceof Element) return target;
  return target instanceof Node ? target.parentElement : null;
}

function isDockInteractionTarget(target: EventTarget | null) {
  if (target instanceof Node && dockRoot.value?.contains(target)) return true;
  return Boolean(targetElement(target)?.closest(DOCK_INTERACTION_OVERLAY_SELECTOR));
}

function isDockDismissFocusTarget(target: EventTarget | null) {
  return Boolean(targetElement(target)?.closest(DOCK_DISMISS_FOCUS_SELECTOR));
}

function handleDockFocusIn(event: FocusEvent) {
  if (props.mode !== "composer") return;
  if (targetElement(event.target)?.closest(".ai-session-composer__input")) {
    emit("update:mode", "expanded");
  }
}

function handleDockFocusOut(event: FocusEvent) {
  if (props.mode !== "expanded") return;
  if (!isDockDismissFocusTarget(event.relatedTarget)) return;
  emit("update:mode", "composer");
}

function handleDocumentPointerDown(event: PointerEvent) {
  if (props.mode !== "expanded" || isDockInteractionTarget(event.target)) return;
  emit("update:mode", "composer");
}

useEventListener(document, "pointerdown", handleDocumentPointerDown, { capture: true });

watch([() => props.mode, () => props.targetKey], () => {
  headerFocused.value = false;
  headerHovered.value = false;
});

let foldMotion: Animation | undefined;
function renderedDockRadius(dock: HTMLElement, height: number) {
  const radius = Number.parseFloat(getComputedStyle(dock).borderTopLeftRadius);
  return Number.isFinite(radius) ? Math.min(radius, height / 2) : 0;
}

watch(dockMode, async (mode, previous) => {
  const dock = dockRoot.value;
  if (!dock?.animate) return;
  const before = dock.getBoundingClientRect().height;
  const beforeRadius = renderedDockRadius(dock, before);
  foldMotion?.cancel();
  if (mode === "minimized" || previous === "minimized") return;
  if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
  await nextTick();
  if (!dock.isConnected || dockMode.value !== mode) return;
  const after = dock.getBoundingClientRect().height;
  if (before === after) return;
  const afterRadius = renderedDockRadius(dock, after);
  foldMotion = dock.animate(
    {
      height: [`${before}px`, `${after}px`],
      minHeight: ["0px", "0px"],
      gridTemplateRows: ["minmax(0px, 1fr) auto", "minmax(0px, 1fr) auto"],
      borderRadius: [`${beforeRadius}px`, `${afterRadius}px`],
    },
    { duration: 220, easing: "cubic-bezier(0.22, 1, 0.36, 1)" },
  );
});
let activeDrag: { pointerId: number; startX: number; startLeft: number; travel: number } | undefined;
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
  "--ai-board-floating-height": `${dockHeight.value}px`,
  "--ai-board-floating-edge-gap": `${DOCK_EDGE_GUTTER}px`,
  ...(dragLeft.value === undefined ? {} : { left: `${dragLeft.value}px`, transform: "none" }),
}));

function clamp(value: number, min: number, max: number) {
  return Math.min(Math.max(value, min), Math.max(min, max));
}

function maxDockWidth() {
  const parent = dockRoot.value?.offsetParent;
  const parentWidth = parent instanceof HTMLElement ? parent.clientWidth : window.innerWidth;
  return Math.max(MIN_DOCK_WIDTH, parentWidth - DOCK_HORIZONTAL_GUTTER);
}

function maxDockHeight() {
  const available = dockRoot.value?.offsetParent?.clientHeight || window.innerHeight;
  return Math.max(MIN_DOCK_HEIGHT, available - DOCK_VERTICAL_GUTTER);
}

function clampCurrentSize() {
  dockWidth.value = clamp(dockWidth.value, MIN_DOCK_WIDTH, maxDockWidth());
  dockHeight.value = clamp(dockHeight.value, MIN_DOCK_HEIGHT, maxDockHeight());
}

function loadSavedSize() {
  try {
    const saved = window.localStorage.getItem(DOCK_SIZE_STORAGE_KEY);
    if (!saved) {
      return;
    }
    const parsed = JSON.parse(saved) as Partial<{ width: unknown; detailHeight: unknown; position: unknown }>;
    dockPosition.value = readDockPosition(parsed.position);
    if (typeof parsed.width === "number" && Number.isFinite(parsed.width)) {
      dockWidth.value = parsed.width;
    }
    if (typeof parsed.detailHeight === "number" && Number.isFinite(parsed.detailHeight)) {
      dockHeight.value = parsed.detailHeight + DEFAULT_COMPOSER_SPACE;
    }
  } catch {
    return;
  }
}

function saveSize() {
  try {
    window.localStorage.setItem(DOCK_SIZE_STORAGE_KEY, JSON.stringify({
      width: dockWidth.value,
      detailHeight: dockHeight.value - DEFAULT_COMPOSER_SPACE,
      position: dockPosition.value,
    }));
  } catch {
    return;
  }
}

function handleDockKey(event: KeyboardEvent) {
  if (activeDrag || activeResize) return;
  const index = dockPositions.indexOf(dockPosition.value);
  const last = dockPositions.length - 1;
  let next: number;
  switch (event.key) {
    case "ArrowLeft": next = Math.max(0, index - 1); break;
    case "ArrowRight": next = Math.min(last, index + 1); break;
    case "Home": next = 0; break;
    case "End": next = last; break;
    default: return;
  }
  event.preventDefault();
  event.stopPropagation();
  dockPosition.value = dockPositions[next];
  saveSize();
}

function startDockDrag(event: PointerEvent) {
  const dock = dockRoot.value;
  const parent = dock?.offsetParent;
  if (!dock || !parent || activeResize || activeDrag || event.button !== 0 || !event.isPrimary) return;
  const rect = dock.getBoundingClientRect();
  const travel = parent.clientWidth - rect.width - DOCK_HORIZONTAL_GUTTER;
  if (travel < 1) return;
  event.preventDefault();
  const startLeft = rect.left - parent.getBoundingClientRect().left - parent.clientLeft;
  activeDrag = { pointerId: event.pointerId, startX: event.clientX, startLeft, travel };
  window.addEventListener("pointermove", moveDock);
  window.addEventListener("pointerup", finishDockDrag);
  window.addEventListener("pointercancel", cancelDockDrag);
  window.addEventListener("blur", cancelDockDrag);
}

function moveDock(event: PointerEvent) {
  if (!activeDrag || event.pointerId !== activeDrag.pointerId) return;
  const distance = event.clientX - activeDrag.startX;
  if (dragLeft.value === undefined && Math.abs(distance) < 4) return;
  const inset = DOCK_EDGE_GUTTER;
  dragLeft.value = clamp(activeDrag.startLeft + distance, inset, inset + activeDrag.travel);
}

function finishDockDrag(event: PointerEvent) {
  if (!activeDrag || event.pointerId !== activeDrag.pointerId) return;
  moveDock(event);
  if (dragLeft.value !== undefined) {
    dockPosition.value = nearestDockPosition(dragLeft.value - DOCK_EDGE_GUTTER, activeDrag.travel);
    saveSize();
  }
  cancelDockDrag();
}

function cancelDockDrag(event?: Event) {
  if (!activeDrag || (event instanceof PointerEvent && event.pointerId !== activeDrag.pointerId)) return;
  activeDrag = undefined;
  dragLeft.value = undefined;
  window.removeEventListener("pointermove", moveDock);
  window.removeEventListener("pointerup", finishDockDrag);
  window.removeEventListener("pointercancel", cancelDockDrag);
  window.removeEventListener("blur", cancelDockDrag);
  if (!dockRoot.value?.matches(":hover")) headerHovered.value = false;
}

function startResize(handle: ResizeHandle, event: PointerEvent) {
  if (activeDrag || activeResize || event.button !== 0 || !event.isPrimary) return;
  foldMotion?.cancel();
  clampCurrentSize();
  activeResize = {
    handle,
    pointerId: event.pointerId,
    startX: event.clientX,
    startY: event.clientY,
    startWidth: dockWidth.value,
    startHeight: dockHeight.value,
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
    dockHeight.value = clamp(startHeight + startY - event.clientY, MIN_DOCK_HEIGHT, maxDockHeight());
  }
  if (handle !== "top") {
    const edge = handle.includes("left") ? "left" : "right";
    const change = dockWidthChange(dockPosition.value, edge, event.clientX - startX);
    dockWidth.value = clamp(startWidth + change, MIN_DOCK_WIDTH, maxDockWidth());
  }
}

function stopResize(event?: PointerEvent) {
  if (!activeResize || (event && event.pointerId !== activeResize.pointerId)) {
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
  cancelDockDrag();
  clampCurrentSize();
}

onBeforeMount(loadSavedSize);
onMounted(() => {
  clampCurrentSize();
  window.addEventListener("resize", handleViewportResize);
});
onBeforeUnmount(() => {
  foldMotion?.cancel();
  cancelDockDrag();
  stopResize();
  window.removeEventListener("resize", handleViewportResize);
});
</script>

<style scoped>
.ai-board-floating-dock {
  --ai-board-floating-radius: 20px;
  --ai-board-floating-surface-border: var(--line-strong);
  display: grid;
  grid-template-rows: minmax(0, 1fr) auto;
  grid-template-columns: minmax(0, 1fr);
  position: absolute;
  bottom: var(--ai-board-floating-edge-gap, 18px);
  left: 50%;
  z-index: 20;
  width: min(var(--ai-board-floating-width, 760px), calc(100% - var(--ai-board-floating-edge-gap, 18px) * 2));
  min-width: min(420px, calc(100% - var(--ai-board-floating-edge-gap, 18px) * 2));
  max-height: calc(100% - var(--ai-board-floating-edge-gap, 18px) * 2);
  color: var(--text);
  transform: translateX(-50%);
  overflow: clip;
  border: 1px solid var(--ai-board-floating-surface-border);
  border-radius: var(--ai-board-floating-radius);
  background: color-mix(in srgb, var(--ai-board-column-bg) 82%, transparent);
  -webkit-backdrop-filter: blur(16px) saturate(1.24);
  backdrop-filter: blur(16px) saturate(1.24);
  box-shadow: var(--ai-board-floating-shadow, 0 18px 48px rgb(0 0 0 / 34%));
}

.ai-board-floating-dock[data-mode="expanded"] {
  height: var(--ai-board-floating-height);
  min-height: min-content;
  grid-template-rows: minmax(96px, 1fr) auto;
}

.ai-board-floating-dock[data-mode="composer"] {
  border-radius: 999px;
}

.ai-board-floating-dock[data-position="left"] {
  left: var(--ai-board-floating-edge-gap, 18px);
  transform: none;
}

.ai-board-floating-dock[data-position="right"] {
  left: calc(100% - var(--ai-board-floating-edge-gap, 18px));
  transform: translateX(-100%);
}

.ai-board-floating-dock[data-position="left"] :is(.ai-board-floating-resize-left, .ai-board-floating-resize-top-left),
.ai-board-floating-dock[data-position="right"] :is(.ai-board-floating-resize-right, .ai-board-floating-resize-top-right) {
  display: none;
}

@media (prefers-reduced-motion: no-preference) {
  .ai-board-floating-dock:not([data-dragging]) {
    transition: left 180ms ease-out, transform 180ms ease-out;
  }
}

.ai-board-floating-detail-clip {
  min-height: 0;
  overflow: clip;
}

.ai-board-floating-dock[data-mode="minimized"] {
  visibility: hidden;
}

.ai-board-floating-dock[data-mode="composer"] .ai-board-floating-detail-clip {
  contain: size;
}

.ai-board-floating-detail {
  --ai-board-floating-sticky-padding-block: 10px;
  --ai-board-floating-sticky-border-width: 1px;
  display: grid;
  position: relative;
  height: 100%;
  grid-template-columns: minmax(0, 1fr);
  grid-template-rows: auto minmax(0, 1fr);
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
  cursor: grab;
  user-select: none;
}

.ai-board-floating-dock[data-dragging] .ai-board-floating-head {
  cursor: grabbing;
}

.ai-board-floating-context:focus-visible {
  outline: 2px solid var(--focus-ring);
  outline-offset: 2px;
  border-radius: 4px;
}

.ai-board-floating-context {
  touch-action: pan-y;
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

.ai-board-floating-head .ai-board-floating-head-actions {
  cursor: default;
  display: flex;
  align-items: center;
  flex: 0 0 auto;
  gap: 6px;
}

.ai-board-floating-head-actions > :deep(button) {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: 1px solid var(--ai-board-floating-border);
  background: var(--ai-board-floating-bg);
  color: var(--ai-board-floating-text);
  cursor: pointer;
  width: 26px;
  height: 26px;
  border-radius: 6px;
}

.ai-board-floating-head-actions > :deep(button:hover),
.ai-board-floating-head-actions > :deep(button:focus-visible) {
  border-color: var(--ai-board-floating-hover-border);
  color: var(--ai-board-floating-hover-text);
  outline: none;
}

.ai-board-floating-dock.is-creation[data-mode="expanded"] {
  height: auto;
  min-height: 0;
  grid-template-rows: auto minmax(0, 1fr);
}

@media (max-width: 780px) {
  .ai-board-floating-dock {
    --ai-board-floating-edge-gap: 12px;
    bottom: var(--ai-board-floating-edge-gap);
    width: calc(100% - var(--ai-board-floating-edge-gap) * 2);
    min-width: 0;
  }

  .ai-board-floating-dock[data-position] {
    left: var(--ai-board-floating-edge-gap);
    transform: none;
  }

  .ai-board-floating-head {
    cursor: default;
  }
}
</style>

<template>
  <Button variant="ghost" size="icon" class="repository-workspace-toolbar-button" :disabled="!canBack" :title="t('repository.fileManager.back')" :aria-label="t('repository.fileManager.back')" @click="emit('back')"><ArrowLeft :size="15" /></Button>
  <Button variant="ghost" size="icon" class="repository-workspace-toolbar-button" :disabled="!canForward" :title="t('repository.fileManager.forward')" :aria-label="t('repository.fileManager.forward')" @click="emit('forward')"><ArrowRight :size="15" /></Button>
  <Button
    type="button"
    variant="ghost"
    size="icon"
    class="repository-workspace-toolbar-button"
    :disabled="!canUp"
    :aria-label="t('repository.fileManager.goToParent')"
    :title="t('repository.fileManager.goToParent')"
    @click="emit('up')"
  ><ArrowUp :size="14" aria-hidden="true" /></Button>
  <slot name="places" />
  <form v-if="editingPath" class="repository-path-input" @submit.prevent="submitPath">
    <Input ref="pathInput" v-model="pathText" :aria-label="t('repository.fileManager.editPath')" @keydown.esc.stop="editingPath = false" @blur="editingPath = false" />
  </form>
  <div
    v-show="!editingPath"
    ref="pathBar"
    class="repository-workspace-path"
    :data-expanded="breadcrumbExpanded ? 'true' : undefined"
    :data-picker-open="openBreadcrumbIndex === undefined ? undefined : 'true'"
    @focusin="setBreadcrumbExpanded(true)"
    @focusout="setBreadcrumbExpanded(false)"
    @mouseenter="setBreadcrumbExpanded(true)"
    @mouseleave="setBreadcrumbExpanded(false)"
    @wheel="scrollBreadcrumb"
    @click.self="editPath"
  >
    <template v-for="(segment, index) in breadcrumbSegments" :key="`${index}:${segment.directoryPath}:${segment.label}`">
      <slot v-if="index" name="separator" :index="index" :collapsed="isCollapsedBreadcrumbSeparator(index)">
        <ChevronRight class="repository-workspace-path-separator" :data-collapsed="isCollapsedBreadcrumbSeparator(index) ? 'true' : undefined" :size="14" />
      </slot>
      <button
        type="button" class="repository-workspace-path-segment"
        :data-collapsed="isCollapsedBreadcrumb(index) ? 'true' : undefined"
        :data-collapsed-first="isCollapsedBreadcrumbFirst(index) ? 'true' : undefined"
        :data-current="index === breadcrumbSegments.length - 1 ? 'true' : undefined"
        :title="segment.title"
        @click="index === breadcrumbSegments.length - 1 ? editPath() : emit('navigate', segment.directoryPath)"
      >{{ segment.label }}</button>
    </template>
  </div>
</template>

<script setup lang="ts">
import { ArrowLeft, ArrowRight, ArrowUp, ChevronRight } from "@lucide/vue";
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { Button } from "../../../components/ui/button";
import { Input } from "../../../components/ui/input";

const props = defineProps<{
  canBack: boolean;
  canForward: boolean;
  canUp: boolean;
  path: string;
  segments: { directoryPath: string; label: string; title: string }[];
  pickerIndex?: number;
}>();
const emit = defineEmits<{ back: []; forward: []; up: []; navigate: [path: string]; submit: [path: string] }>();
const { t } = useI18n();
const editingPath = defineModel<boolean>("editing", { default: false });
const pathText = ref("");
const pathInput = ref<InstanceType<typeof Input>>();
const pathBar = ref<HTMLElement>();
const breadcrumbExpanded = ref(false);
const breadcrumbFirstCollapsedIndex = ref<number>();
const breadcrumbSegments = computed(() => props.segments);
const openBreadcrumbIndex = computed(() => props.pickerIndex);

function editPath() {
  pathText.value = props.path;
  editingPath.value = true;
  void nextTick(() => {
    const input = pathInput.value?.$el as HTMLInputElement | undefined;
    input?.focus();
    input?.select();
  });
}

function submitPath() {
  editingPath.value = false;
  if (pathText.value.trim()) emit("submit", pathText.value.trim());
}

defineExpose({ editPath });

function scrollBreadcrumb(event: WheelEvent) {
  const element = event.currentTarget as HTMLElement;
  if (element.scrollWidth <= element.clientWidth || Math.abs(event.deltaY) <= Math.abs(event.deltaX)) return;
  element.scrollLeft += event.deltaY;
  event.preventDefault();
}

function scrollBreadcrumbTo(offset: number) {
  void nextTick(() => {
    if (pathBar.value) pathBar.value.scrollLeft = offset;
  });
}

function setBreadcrumbExpanded(next: boolean) {
  if (breadcrumbExpanded.value === next) return;
  breadcrumbExpanded.value = next;
  if (next) scrollBreadcrumbTo(0);
}

// Collapsed breadcrumb segments are measured against the available width so that every
// segment that fits stays readable and only the overflowing middle collapses into an ellipsis.
const BREADCRUMB_SEGMENT_PADDING = 10;
const BREADCRUMB_SEPARATOR_WIDTH = 14;
const BREADCRUMB_ELLIPSIS_WIDTH = 34;

let breadcrumbMeasureElement: HTMLSpanElement | undefined;

function measureBreadcrumbLabel(label: string, sample: HTMLElement | undefined) {
  if (!breadcrumbMeasureElement) {
    breadcrumbMeasureElement = document.createElement("span");
    breadcrumbMeasureElement.setAttribute("aria-hidden", "true");
    breadcrumbMeasureElement.style.cssText = "position:absolute;top:0;left:-10000px;visibility:hidden;white-space:pre;pointer-events:none;";
    document.body.append(breadcrumbMeasureElement);
  }
  const style = sample ? getComputedStyle(sample) : undefined;
  const fontSize = style && Number.parseFloat(style.fontSize) > 0 ? style.fontSize : "12px";
  breadcrumbMeasureElement.style.fontFamily = style?.fontFamily || "system-ui";
  breadcrumbMeasureElement.style.fontSize = fontSize;
  breadcrumbMeasureElement.style.fontStyle = style?.fontStyle || "normal";
  breadcrumbMeasureElement.style.fontWeight = style?.fontWeight || "400";
  breadcrumbMeasureElement.style.letterSpacing = style?.letterSpacing || "normal";
  breadcrumbMeasureElement.textContent = label;
  return breadcrumbMeasureElement.getBoundingClientRect().width + BREADCRUMB_SEGMENT_PADDING;
}

function updateBreadcrumbCollapse() {
  const element = pathBar.value;
  const segments = breadcrumbSegments.value;
  if (!element || element.clientWidth <= 0) return;
  const lastIndex = segments.length - 1;
  if (segments.length <= 2) {
    breadcrumbFirstCollapsedIndex.value = undefined;
    return;
  }
  const rendered = element.querySelectorAll<HTMLElement>(".repository-workspace-path-segment");
  const widths = segments.map((segment, index) => measureBreadcrumbLabel(segment.label, rendered[index]));
  const available = element.clientWidth;
  const fullWidth = widths.reduce((total, width) => total + width, 0) + lastIndex * BREADCRUMB_SEPARATOR_WIDTH;
  if (fullWidth <= available) {
    breadcrumbFirstCollapsedIndex.value = undefined;
    return;
  }
  const tailWidth = BREADCRUMB_ELLIPSIS_WIDTH + 2 * BREADCRUMB_SEPARATOR_WIDTH + widths[lastIndex];
  let leadingWidth = 0;
  let firstCollapsed = 0;
  for (let index = 0; index < lastIndex; index += 1) {
    const nextWidth = leadingWidth + (index ? BREADCRUMB_SEPARATOR_WIDTH : 0) + widths[index];
    if (nextWidth + tailWidth > available) break;
    leadingWidth = nextWidth;
    firstCollapsed = index + 1;
  }
  breadcrumbFirstCollapsedIndex.value = firstCollapsed;
}

function isCollapsedBreadcrumb(index: number) {
  const first = breadcrumbFirstCollapsedIndex.value;
  return first !== undefined && index >= first && index < breadcrumbSegments.value.length - 1;
}

function isCollapsedBreadcrumbFirst(index: number) {
  return breadcrumbFirstCollapsedIndex.value === index;
}

function isCollapsedBreadcrumbSeparator(index: number) {
  const first = breadcrumbFirstCollapsedIndex.value;
  return first !== undefined && index > first && index < breadcrumbSegments.value.length - 1;
}

watch(openBreadcrumbIndex, (index) => {
  if (index !== undefined) scrollBreadcrumbTo(0);
});

watch(() => props.path, () => {
  if (!breadcrumbExpanded.value && openBreadcrumbIndex.value === undefined) scrollBreadcrumbTo(0);
}, { immediate: true });

watch(breadcrumbSegments, () => {
  void nextTick(updateBreadcrumbCollapse);
});

let breadcrumbResizeObserver: ResizeObserver | undefined;

onMounted(() => {
  updateBreadcrumbCollapse();
  if (document.fonts) void document.fonts.ready.then(() => updateBreadcrumbCollapse());
  if (typeof ResizeObserver === "undefined" || !pathBar.value) return;
  breadcrumbResizeObserver = new ResizeObserver(() => updateBreadcrumbCollapse());
  breadcrumbResizeObserver.observe(pathBar.value);
});

onBeforeUnmount(() => {
  breadcrumbResizeObserver?.disconnect();
  breadcrumbResizeObserver = undefined;
  breadcrumbMeasureElement?.remove();
  breadcrumbMeasureElement = undefined;
});
</script>

<style scoped>
.repository-workspace-toolbar-button { width: 30px; height: 30px; flex: 0 0 30px; color: var(--text-muted); }
.repository-workspace-path { display: flex; height: 30px; min-width: 0; flex: 1 1 auto; align-items: center; overflow-x: auto; overflow-y: hidden; color: var(--text-muted); scrollbar-width: none; }
.repository-workspace-path::-webkit-scrollbar { display: none; }
.repository-path-input { min-width: 0; flex: 1; }
.repository-path-input :deep(input) { height: 30px; padding-inline: 6px; font-size: 12px; }
:deep(.repository-workspace-path-separator) { display: grid; place-items: center; flex: 0 0 auto; width: 14px; height: 28px; padding: 0; border: 0; border-radius: 4px; background: transparent; color: inherit; opacity: 0.72; cursor: pointer; }
:deep(.repository-workspace-path-separator):hover, :deep(.repository-workspace-path-separator):focus-visible, :deep(.repository-workspace-path-separator)[data-state="open"] { background: var(--surface-subtle); opacity: 1; }
.repository-workspace-path-segment { height: 28px; min-width: max-content; flex: 0 0 auto; overflow: visible; border: 0; border-radius: 4px; outline: 0; background: transparent; color: inherit; cursor: pointer; font: inherit; font-size: 12px; line-height: 1; padding: 0 5px; white-space: nowrap; }
.repository-workspace-path-segment[data-collapsed="true"] { max-width: 0; min-width: 0; overflow: hidden; opacity: 0; padding-inline: 0; pointer-events: none; transition: max-width 180ms ease, padding-inline 180ms ease, opacity 140ms ease; }
.repository-workspace-path-segment[data-collapsed="true"][data-collapsed-first="true"] { max-width: 24px; padding-inline: 5px; opacity: 1; pointer-events: auto; font-size: 0; }
.repository-workspace-path-segment[data-collapsed="true"][data-collapsed-first="true"]::after { content: "..."; font-size: 12px; }
:deep(.repository-workspace-path-separator)[data-collapsed="true"] { width: 0; overflow: hidden; transition: width 180ms ease, opacity 140ms ease; }
.repository-workspace-path[data-picker-open] .repository-workspace-path-segment[data-collapsed="true"],
.repository-workspace-path[data-expanded] .repository-workspace-path-segment[data-collapsed="true"] { max-width: 320px; opacity: 1; padding-inline: 5px; pointer-events: auto; font-size: 12px; }
.repository-workspace-path[data-picker-open] .repository-workspace-path-segment[data-collapsed="true"][data-collapsed-first="true"]::after,
.repository-workspace-path[data-expanded] .repository-workspace-path-segment[data-collapsed="true"][data-collapsed-first="true"]::after { content: none; }
.repository-workspace-path[data-picker-open] :deep(.repository-workspace-path-separator)[data-collapsed="true"],
.repository-workspace-path[data-expanded] :deep(.repository-workspace-path-separator)[data-collapsed="true"] { width: 14px; opacity: 0.72; }
.repository-workspace-path-segment:hover, .repository-workspace-path-segment:focus-visible, .repository-workspace-path-segment[data-state="open"] { background: var(--surface-subtle); color: var(--text); }
.repository-workspace-path-segment[data-current="true"] { flex: 0 1 auto; color: var(--text-strong); font-weight: 500; }
.repository-workspace-path:not([data-expanded]):not([data-picker-open]) .repository-workspace-path-segment[data-current="true"] { min-width: 0; overflow: hidden; text-overflow: ellipsis; }
</style>

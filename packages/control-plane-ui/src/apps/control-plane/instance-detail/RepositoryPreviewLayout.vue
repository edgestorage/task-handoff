<template>
  <div ref="paneEl" class="preview-layout" :data-preview="preview || undefined" :data-collapsed="paneCollapsed || undefined" :data-resizing="paneResizing || undefined" :style="{ '--explorer-width': `${paneWidth}px` }">
    <div class="explorer-pane"><slot name="browser" /></div>
    <template v-if="preview">
      <button
        type="button" class="explorer-divider" :aria-expanded="!paneCollapsed"
        :title="t('repository.workspace.resizeSidebar')" :aria-label="t('repository.workspace.resizeSidebar')"
        @pointerdown="!paneCollapsed && startResize($event)" @click="toggleCollapsed"
        @keydown.left.prevent="paneWidth = Math.max(minWidth, paneWidth - 16)"
        @keydown.right.prevent="paneWidth = Math.min(maxWidth, paneWidth + 16)"
      ><component :is="paneCollapsed ? ChevronRight : ChevronLeft" :size="12" aria-hidden="true" /></button>
      <div class="preview-pane"><slot /></div>
    </template>
  </div>
</template>

<script setup lang="ts">
import { ChevronLeft, ChevronRight } from "@lucide/vue";
import { useI18n } from "vue-i18n";
import { useResizablePane } from "../shared/useResizablePane";

const props = defineProps<{ preview: boolean; review?: boolean }>();
const { t } = useI18n();
const minWidth = 240;
const maxWidth = 480;
const { paneEl, paneWidth, paneCollapsed, paneResizing, startResize, toggleCollapsed } = useResizablePane({
  widthStorageKey: props.review ? "task-handoff.review.width" : "task-handoff.explorer.width",
  collapseStorageKey: props.review ? "task-handoff.review.collapsed" : "task-handoff.explorer.collapsed",
  defaultWidth: props.review ? 320 : 300, minWidth, maxWidth, resizeDisabledQuery: "not all",
});
</script>

<style scoped>
.preview-layout, .explorer-pane, .preview-pane { display: grid; min-width: 0; min-height: 0; grid-template: minmax(0, 1fr) / minmax(0, 1fr); overflow: hidden; }
.explorer-divider, .preview-layout[data-preview] .explorer-pane { display: none; }
@container (min-width: 760px) {
  .preview-layout[data-preview] { grid-template-columns: min(var(--explorer-width), 46%) 12px minmax(0, 1fr); }
  .preview-layout[data-preview]:not([data-collapsed]) .explorer-pane { display: grid; }
  .preview-layout[data-preview][data-collapsed] { grid-template-columns: 16px minmax(0, 1fr); }
  .explorer-divider { display: grid; place-items: center; padding: 0; border: 0; background: linear-gradient(var(--line-subtle), var(--line-subtle)) center / 1px 100% no-repeat; color: var(--text-muted); touch-action: none; cursor: col-resize; }
  .explorer-divider svg { background: var(--workspace-bg); }
  [data-collapsed] .explorer-divider { cursor: pointer; }
  .explorer-divider:hover, .explorer-divider:focus-visible, [data-resizing] .explorer-divider { background-color: var(--surface-hover); color: var(--text); }
  [data-resizing] .preview-pane { pointer-events: none; user-select: none; }
}
</style>

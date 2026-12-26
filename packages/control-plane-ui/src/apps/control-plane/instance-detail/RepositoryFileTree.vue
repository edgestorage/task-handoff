<template>
  <div class="repository-file-tree" :role="grid ? 'listbox' : 'tree'" :aria-label="label" :data-grid="grid || undefined" :data-density="view ? (view.compact ? 'compact' : 'standard') : undefined" @click.self="emit('clear')">
    <DefineRow v-slot="{ node, index }">
    <button
      type="button"
      class="repository-file-tree-row"
      :role="grid ? 'option' : 'treeitem'"
      :aria-level="grid ? undefined : node.depth + 1"
      :aria-expanded="!grid && node.expandable ? Boolean(node.expanded) : undefined"
      :aria-selected="enabled(node) ? Boolean(node.active) : undefined"
      :data-active="node.active ? 'true' : undefined"
      :data-loading="node.loading ? 'true' : undefined"
      :aria-busy="node.loading ? 'true' : undefined"
      :data-kind="node.kind"
      :data-hidden-entry="view && node.name.startsWith('.') ? 'true' : undefined"
      :data-node-index="index"
      :tabindex="view ? (index === focusIndex ? 0 : -1) : undefined"
      :disabled="node.disabled || (!node.expandable && !node.selectable)"
      :title="grid ? undefined : node.path"
      @focus="focusedId = node.id"
      @keydown="handleKey($event, node, index)"
      @click.capture="enabled(node) && (!selectDirectory || !($event.target as Element).closest('.repository-file-tree-disclosure')) && emit('highlight', node)"
      @contextmenu="enabled(node) && emit('highlight', node)"
      @click="($slots.leading || !hasDisclosure(node)) && enabled(node) && $event.detail < 2 && emit('select', node)"
      @dblclick="node.kind === 'directory' && enabled(node) && emit('enterDirectory', node)"
    >
      <span v-if="!grid && !$slots.leading && hasDisclosure(node)" class="repository-file-tree-disclosure" :data-loading="node.loading ? 'true' : undefined" :title="node.loading ? t('repository.workspace.directoryLoading') : node.expandable ? undefined : t('repository.fileManager.enterDirectory')" @click.stop="activateDisclosure(node)" @dblclick.stop>
        <LoaderCircle v-if="node.loading" class="repository-file-tree-spin" :size="13" aria-hidden="true" />
        <ChevronRight v-else class="repository-file-tree-chevron" :class="{ open: node.expanded }" :size="13" />
      </span>
      <span v-else-if="!grid && !$slots.leading" class="repository-file-tree-spacer" />
      <RepositoryEntryIcon v-if="view || grid" :node="node" :grid="grid" />
      <Folder v-else-if="node.kind === 'directory'" :size="14" />
      <FileDiff v-else-if="node.icon === 'diff'" :size="14" />
      <FileCode2 v-else-if="node.kind === 'file'" :size="14" />
      <FolderLock v-else-if="node.kind === 'submodule' || node.kind === 'nested-repository'" :size="14" />
      <Link v-else-if="node.kind === 'symlink'" :size="14" />
      <FileWarning v-else :size="14" />
      <span class="repository-file-tree-label">
        <span>{{ node.name }}</span>
        <small v-if="!grid && node.description">{{ node.description }}</small>
      </span>
      <span v-if="!grid && view?.showSize && node.size !== undefined" class="repository-file-tree-size">{{ formatBytes(node.size, locale as SupportedLocale) }}</span>
      <span v-if="node.changes?.length" class="repository-file-tree-git">
        <span v-for="change in node.changes" :key="change.scope" :data-scope="change.scope" :data-status="change.status" :title="grid ? undefined : changeLabel(change)" :aria-label="changeLabel(change)">{{ change.symbol }}</span>
      </span>
      <span v-if="$slots.trailing" class="repository-file-tree-trailing"><slot name="trailing" :node="node" /></span>
    </button>
    </DefineRow>
    <TooltipProvider :delay-duration="350" ignore-non-keyboard-focus>
      <div v-for="(node, index) in nodes" :key="node.id" class="repository-tree-item" :data-tools="$slots.actions ? '' : undefined" :style="{ '--repository-tree-depth': node.depth }" role="none">
        <slot name="leading" :node="node" />
        <Tooltip v-if="grid">
          <TooltipTrigger as-child><FileRow :node="node" :index="index" /></TooltipTrigger>
          <TooltipContent class="repository-tile-details" :collision-padding="8" :side-offset="6">
            <div>{{ node.path }}</div>
            <div v-if="view?.showSize && node.size !== undefined">{{ formatBytes(node.size, locale as SupportedLocale) }}</div>
            <div v-for="change in node.changes" :key="change.scope">{{ changeLabel(change) }}</div>
          </TooltipContent>
        </Tooltip>
        <FileRow v-else :node="node" :index="index" />
        <div v-if="$slots.actions" class="repository-tree-actions"><slot name="actions" :node="node" /></div>
      </div>
    </TooltipProvider>
  </div>
</template>

<script setup lang="ts">
import type { RepositoryDirectoryEntry } from "@task-handoff/protocol/repository";
import { ChevronRight, FileCode2, FileDiff, FileWarning, Folder, FolderLock, Link, LoaderCircle } from "@lucide/vue";
import { createReusableTemplate } from "@vueuse/core";
import { computed, ref, type PropType } from "vue";
import { useI18n } from "vue-i18n";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "../../../components/ui/tooltip";
import { formatBytes } from "../../../i18n/presentation";
import type { SupportedLocale } from "../../../i18n/locale";
import type { ExplorerChange, ExplorerView } from "./fileExplorer";
import RepositoryEntryIcon from "./RepositoryEntryIcon.vue";

export type RepositoryFileTreeNode = {
  id: string;
  path: string;
  name: string;
  kind: RepositoryDirectoryEntry["kind"];
  depth: number;
  expandable?: boolean;
  expanded?: boolean;
  loading?: boolean;
  selectable?: boolean;
  active?: boolean;
  disabled?: boolean;
  description?: string;
  icon?: "file" | "diff";
  size?: number;
  editable?: boolean;
  changes?: ExplorerChange[];
};

const props = defineProps<{ label: string; nodes: RepositoryFileTreeNode[]; view?: ExplorerView; grid?: boolean; selectDirectory?: boolean }>();
const emit = defineEmits<{
  clear: [];
  highlight: [node: RepositoryFileTreeNode];
  select: [node: RepositoryFileTreeNode];
  enterDirectory: [node: RepositoryFileTreeNode];
  toggle: [node: RepositoryFileTreeNode];
  rename: [node: RepositoryFileTreeNode];
}>();
const { locale, t } = useI18n();
const [DefineRow, FileRow] = createReusableTemplate<{ node: RepositoryFileTreeNode; index: number }>({
  props: { node: Object as PropType<RepositoryFileTreeNode>, index: Number },
});
function changeLabel(change: ExplorerChange) {
  if (change.symbol === "●") return t(change.scope === "conflict" ? "repository.fileManager.hasConflicts" : "repository.fileManager.hasChanges");
  return `${t(`repository.diff.scope.${change.scope}`)} · ${t(`repository.diff.status.${change.status === "type-changed" ? "typeChanged" : change.status}`)}`;
}
const focusedId = ref("");
const enabled = (node: RepositoryFileTreeNode) => !node.disabled && (node.expandable || node.selectable);
const focusIndex = computed(() => {
  const focused = props.nodes.findIndex((node) => node.id === focusedId.value && enabled(node));
  if (focused >= 0) return focused;
  const active = props.nodes.findIndex((node) => node.active && enabled(node));
  return active >= 0 ? active : props.nodes.findIndex(enabled);
});

function hasDisclosure(node: RepositoryFileTreeNode) {
  return node.expandable || (node.kind === "directory" && node.selectable);
}

function activateDisclosure(node: RepositoryFileTreeNode) {
  if (node.disabled || node.loading) return;
  if (node.expandable) emit("toggle", node);
  else emit("select", node);
}

function handleKey(event: KeyboardEvent, node: RepositoryFileTreeNode, index: number) {
  if (event.metaKey || event.ctrlKey || event.altKey) return;
  if ((props.selectDirectory || props.grid) && event.key === " ") {
    event.preventDefault();
    emit("highlight", node);
    return;
  }
  if (hasDisclosure(node) && (event.key === " " || (!props.view && event.key === "Enter"))) {
    event.preventDefault();
    activateDisclosure(node);
    return;
  }
  if (!props.view) return;
  const rows = props.nodes;
  const tree = (event.currentTarget as HTMLElement).closest(".repository-file-tree");
  const columns = props.grid && tree && (event.key === "ArrowUp" || event.key === "ArrowDown")
    ? getComputedStyle(tree).gridTemplateColumns.split(" ").length : 1;
  let next = index;
  switch (event.key) {
    case "Enter": emit("select", node); break;
    case "F2": if (!props.selectDirectory) emit("rename", node); break;
    case "ArrowDown": next += columns; break;
    case "ArrowUp": next -= columns; break;
    case "Home": next = 0; break;
    case "End": next = rows.length - 1; break;
    case "ArrowRight":
      if (props.grid) { next++; break; }
      if (node.expandable && !node.expanded) {
        if (!node.loading) emit("toggle", node);
      }
      else if (rows[index + 1]?.depth > node.depth) next++;
      break;
    case "ArrowLeft":
      if (props.grid) { next--; break; }
      if (node.expanded) emit("toggle", node);
      else if (node.depth) while (next > 0 && rows[next].depth >= node.depth) next--;
      break;
    default: return;
  }
  event.preventDefault();
  event.stopPropagation();
  if (next === index) return;
  const direction = event.key === "Home" || event.key === "ArrowDown" ? 1 : -1;
  while (rows[next] && !enabled(rows[next])) {
    if (event.key === "ArrowRight") return;
    next += direction;
  }
  if (rows[next]) tree?.querySelector<HTMLElement>(`[data-node-index="${next}"]`)?.focus();
}
</script>

<style scoped>
.repository-file-tree { display: grid; min-width: 0; }
.repository-tree-item { display: contents; }
.repository-file-tree-row { display: flex; width: 100%; min-height: 31px; align-items: center; gap: 6px; border: 0; border-radius: 4px; background: transparent; color: var(--text); cursor: pointer; padding: 3px 6px 3px calc(6px + var(--repository-tree-depth) * 14px); text-align: left; }
.repository-file-tree-row:hover:not(:disabled), .repository-file-tree-row:focus-visible { background: var(--surface-subtle); color: var(--text); }
.repository-file-tree-row[data-active="true"] { background: color-mix(in srgb, var(--brand-accent) 10%, transparent); color: var(--text); }
.repository-file-tree-row:has(> .repository-file-tree-disclosure) { cursor: default; }
.repository-file-tree-row:disabled { cursor: not-allowed; opacity: 0.55; }
.repository-file-tree-row > svg { flex: 0 0 auto; }
.repository-file-tree-label { display: grid; min-width: 0; flex: 1 1 auto; font-size: 12px; font-weight: 400; line-height: 16px; }
.repository-file-tree-label > span, .repository-file-tree-label > small { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.repository-file-tree-label > small { color: var(--text-faint); font-size: 12px; font-weight: 400; }
.repository-file-tree-disclosure { display: grid; place-items: center; flex: 0 0 21px; margin: -3px -4px; align-self: stretch; cursor: pointer; }
.repository-file-tree-disclosure[data-loading="true"] { cursor: progress; }
.repository-file-tree-chevron { transition: transform 120ms ease; }
.repository-file-tree-chevron.open { transform: rotate(90deg); }
.repository-file-tree-spin { color: var(--text-muted); animation: repository-file-tree-spin 0.9s linear infinite; }
.repository-file-tree-spacer { width: 13px; flex: 0 0 13px; }
.repository-file-tree-trailing { display: flex; flex: 0 0 auto; align-items: center; gap: 3px; }
.repository-file-tree[data-density] { grid-template-columns: minmax(0, 1fr); }
.repository-file-tree[data-density] .repository-file-tree-row { position: relative; min-width: 0; min-height: 32px; padding-inline: calc(5px + var(--repository-tree-depth) * 16px) 10px; gap: 5px; }
.repository-file-tree[data-density="compact"] .repository-file-tree-row { min-height: 26px; }
.repository-file-tree[data-density] .repository-file-tree-row::before { content: ""; position: absolute; inset: 0 auto 0 11px; width: calc(var(--repository-tree-depth) * 16px); background: repeating-linear-gradient(to right, var(--line-subtle) 0 1px, transparent 1px 16px); pointer-events: none; }
.repository-file-tree[data-density] .repository-file-tree-row:focus-visible { outline: 1px solid var(--brand-accent); outline-offset: -1px; }
.repository-file-tree[data-density] .repository-file-tree-label { font-size: 13px; line-height: 18px; }
.repository-file-tree-row[data-hidden-entry]:not(:hover, :focus-visible, [data-active]) .repository-file-tree-label { color: var(--text-muted); }
.repository-file-tree-size { flex: none; color: var(--text-muted); font-size: 12px; font-variant-numeric: tabular-nums; }
.repository-file-tree-git { display: inline-flex; flex: none; justify-content: flex-end; gap: 3px; min-width: 14px; font: 500 12px/16px ui-monospace, monospace; color: var(--status-warning); }
.repository-file-tree-git [data-scope="staged"], .repository-file-tree-git [data-status="added"], .repository-file-tree-git [data-status="untracked"] { color: var(--status-success); }
.repository-file-tree-git [data-status="renamed"], .repository-file-tree-git [data-status="copied"] { color: var(--status-info); }
.repository-file-tree-git [data-scope="conflict"], .repository-file-tree-git [data-status="deleted"] { color: var(--status-danger); }
.repository-tree-item[data-tools] {
  --tree-indent: calc((var(--repository-tree-depth) + 1) * clamp(10px, 4cqi, 14px));
  position: relative;
  display: flex;
  align-items: center;
  min-width: calc(var(--tree-indent) + 164px);
  padding-inline: var(--tree-indent) 3px;
  border-radius: 4px;
  background: var(--tree-row-bg, transparent);
}
.repository-tree-item[data-tools]:is(:hover, :focus-within, :has([data-state="open"])) { --tree-row-bg: var(--sidebar-row-hover-bg); }
.repository-tree-item[data-tools]:has([data-active]) { --tree-row-bg: color-mix(in srgb, var(--brand-accent) 17%, var(--workspace-bg)); }
.repository-tree-item[data-tools] .repository-file-tree-row { flex: 1; padding-inline: 6px 0; background: transparent; cursor: pointer; }
.repository-tree-item[data-tools] .repository-file-tree-row::before, .repository-file-tree-trailing:empty { display: none; }
.repository-tree-item[data-tools] [data-kind="directory"] .repository-file-tree-label { flex: 0 1 auto; }
.repository-tree-actions { display: flex; align-items: center; flex: none; }
@media (hover: hover) {
  .repository-tree-actions { position: absolute; inset-inline-end: 3px; background: var(--tree-row-bg); }
  .repository-tree-actions:not(:empty)::before { content: ""; position: absolute; inset: 0 100% 0 -12px; background: linear-gradient(to right, transparent, var(--tree-row-bg)); pointer-events: none; }
  .repository-tree-item:not(:hover, :focus-within, :has([data-state="open"])) .repository-tree-actions { opacity: 0; pointer-events: none; }
}
.repository-file-tree[data-grid] { grid-template-columns: repeat(auto-fill, minmax(min(100%, 104px), 1fr)); gap: 6px; padding: 6px; align-content: start; }
.repository-file-tree[data-grid] .repository-file-tree-row { flex-direction: column; padding: 8px; gap: 6px; border-radius: 8px; text-align: center; cursor: pointer; }
.repository-file-tree[data-grid] .repository-file-tree-row::before { display: none; }
.repository-file-tree[data-grid] .repository-file-tree-label { width: 100%; align-content: start; }
.repository-file-tree[data-grid] .repository-file-tree-label > span { display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow-wrap: anywhere; white-space: normal; }
.repository-file-tree[data-grid] .repository-file-tree-git { position: absolute; top: 6px; right: 6px; }
:global(.repository-tile-details) {
  max-width: min(360px, var(--reka-tooltip-content-available-width));
  max-height: var(--reka-tooltip-content-available-height);
  overflow-wrap: anywhere;
}
.repository-file-tree[data-grid] .repository-file-tree-row[data-active] {
  background: color-mix(in srgb, var(--status-info) 10%, transparent);
  box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--status-info) 38%, transparent);
}
@container (max-width: 320px) { .repository-file-tree-size { display: none; } }
@media (pointer: coarse) { .repository-file-tree[data-density] .repository-file-tree-row { min-height: 44px; } }
@keyframes repository-file-tree-spin { to { transform: rotate(360deg); } }
@media (prefers-reduced-motion: reduce) { .repository-file-tree-chevron { transition: none; } .repository-file-tree-spin { animation: none; } }
</style>

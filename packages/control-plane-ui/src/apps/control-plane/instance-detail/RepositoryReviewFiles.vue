<template>
  <aside ref="root" class="review-files">
    <RepositoryFileSearchToolbar v-model:search="search" :search-label="t('repository.review.filter')" :search-placeholder="t('repository.review.filter')">
      <Button v-for="tool in tools" :key="tool.label" variant="ghost" size="icon-sm" :title="tool.label" :aria-label="tool.label" @click="tool.run"><component :is="tool.icon" /></Button>
    </RepositoryFileSearchToolbar>
    <ScrollArea type="auto" class="files-scroll">
      <div v-if="!entries.length" class="empty">{{ t('repository.review.noMatch') }}</div>
      <section v-for="group in sections" :key="group.key">
        <div class="group">
          <Button class="disclosure" variant="ghost" size="icon-sm" :aria-label="group.label" :aria-expanded="!closed.has(group.key)" @click="toggle(group.key)">
            <component :is="closed.has(group.key) ? ChevronRight : ChevronDown" />
          </Button>
          <Checkbox v-if="group.key !== 'conflict'" class="review-check" :aria-label="t('repository.reviewTools.select', { path: group.label })" :model-value="checked(group.entries)" @update:model-value="setChecked(group.entries, $event === true)">
            <component :is="group.selected.length === group.entries.length ? Check : Minus" :size="12" />
          </Checkbox>
          <Button class="group-label" variant="ghost" size="xs" :aria-expanded="!closed.has(group.key)" @click="toggle(group.key)">
            <span>{{ group.label }}</span><span class="count">{{ fileCount(group.entries.length) }}</span>
          </Button>
          <Button v-if="group.selected.length" variant="ghost" size="icon-sm" :title="t('repository.reviewTools.clear')" :aria-label="t('repository.reviewTools.clear')" @click="setChecked(group.entries, false)"><X /></Button>
          <Button v-if="group.key !== 'conflict'" class="batch" variant="ghost" size="xs" :disabled="busy" :title="group.action" :aria-label="group.action" @click="emit('batch', group.batch)">
            <component :is="group.key === 'staged' ? Minus : Plus" /><span v-if="group.selected.length">{{ group.selected.length }}</span>
          </Button>
        </div>
        <RepositoryFileTree v-if="!closed.has(group.key)" :label="group.label" :nodes="group.nodes" :view="view" @select="select" @toggle="toggle($event.id)">
          <template #leading="{ node }">
            <Button v-if="node.expandable" class="disclosure" variant="ghost" size="icon-sm" tabindex="-1" :aria-label="node.path" :aria-expanded="node.expanded" @click="toggle(node.id)">
              <component :is="node.expanded ? ChevronDown : ChevronRight" />
            </Button>
            <span v-else class="disclosure" aria-hidden="true" />
            <Checkbox v-if="group.key !== 'conflict'" class="review-check" :aria-label="t('repository.reviewTools.select', { path: node.path })" :model-value="checked(items(node))" @update:model-value="setChecked(items(node), $event === true)">
              <Check class="check-icon" :size="12" /><Minus class="partial-icon" :size="12" />
            </Checkbox>
          </template>
          <template #trailing="{ node }">
            <Check v-if="node.selectable && reviewed.has(versionKey(items(node)[0]))" :size="13" />
            <span v-if="node.expandable" class="count" :title="fileCount(items(node).length)"><span class="full-count">{{ fileCount(items(node).length) }}</span><span class="short-count">{{ items(node).length }}</span></span>
          </template>
          <template #actions="{ node }">
            <Button v-if="group.key !== 'conflict'" class="row-action" size="icon-sm" variant="ghost" :disabled="busy" :aria-label="actionLabel(group.key, items(node).length)" :title="actionLabel(group.key, items(node).length)" @click="emit('batch', items(node))"><component :is="group.key === 'staged' ? Minus : Plus" /></Button>
            <DropdownMenu v-if="node.selectable">
              <DropdownMenuTrigger as-child><Button class="row-action" size="icon-sm" variant="ghost" :title="t('repository.reviewTools.actions')" :aria-label="`${t('repository.reviewTools.actions')}: ${node.path}`"><Ellipsis /></Button></DropdownMenuTrigger>
              <DropdownMenuContent align="end" :collision-padding="8">
                <DropdownMenuItem v-if="items(node)[0].status !== 'deleted'" @select="emit('openFiles', items(node)[0])"><FileCode2 />{{ t('repository.diff.openFiles') }}</DropdownMenuItem>
                <DropdownMenuItem @select="emit('toggleReviewed', items(node)[0])"><CheckCheck />{{ t(reviewed.has(versionKey(items(node)[0])) ? 'repository.reviewTools.undoReview' : 'repository.reviewTools.reviewed') }}</DropdownMenuItem>
                <DropdownMenuItem v-if="items(node)[0].scope === 'unstaged'" class="text-destructive" :disabled="busy" @select="emit('discard', items(node)[0])"><RotateCcw />{{ t('repository.diff.discard') }}</DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </template>
        </RepositoryFileTree>
      </section>
    </ScrollArea>
  </aside>
</template>

<script setup lang="ts">
import type { RepositoryChangeEntry as Entry } from "@task-handoff/protocol/repository";
import { Check, CheckCheck, ChevronDown, ChevronRight, ChevronsDownUp, ChevronsUpDown, Ellipsis, FileCode2, List, ListTree, Minus, Plus, RotateCcw, X } from "@lucide/vue";
import { useStorage } from "@vueuse/core";
import { computed, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { Button } from "../../../components/ui/button";
import { Checkbox } from "../../../components/ui/checkbox";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "../../../components/ui/dropdown-menu";
import { ScrollArea } from "../../../components/ui/scroll-area";
import RepositoryFileSearchToolbar from "./RepositoryFileSearchToolbar.vue";
import RepositoryFileTree, { type RepositoryFileTreeNode } from "./RepositoryFileTree.vue";
import { defaultExplorerView, statusLetters } from "./fileExplorer";
import { groups, groupOf, reviewTree, versionKey, type ReviewGroup } from "./reviewModel";

const props = defineProps<{ entries: Entry[]; active: string; reviewed: Set<string>; busy: boolean; selected: Set<string>; closed: Set<string> }>();
const search = defineModel<string>("search", { required: true });
const emit = defineEmits<{ pick: [entry: Entry]; batch: [entries: Entry[]]; openFiles: [entry: Entry]; toggleReviewed: [entry: Entry]; discard: [entry: Entry] }>();
const { t } = useI18n();
const root = ref<HTMLElement>();
const view = defaultExplorerView();
const flat = useStorage("task-handoff.review.flat", false);
const tools = computed(() => [
  { label: t(flat.value ? "repository.reviewTools.tree" : "repository.reviewTools.flat"), icon: flat.value ? ListTree : List, run: () => { flat.value = !flat.value; } },
  { label: t("repository.reviewTools.expand"), icon: ChevronsUpDown, run: () => props.closed.clear() },
  { label: t("repository.reviewTools.collapse"), icon: ChevronsDownUp, run: () => sections.value.forEach(group => [group.key, ...group.directories].forEach(id => props.closed.add(id))) },
]);
const trees = computed(() => groups.map(key => {
  const entries = props.entries.filter(entry => groupOf(entry) === key);
  const tree = reviewTree(entries, flat.value, props.closed, () => props.active);
  for (const node of tree.nodes) {
    if (!node.selectable) continue;
    const { status, scope } = node.entries[0];
    node.changes = [{ scope, status, symbol: statusLetters[status] }];
  }
  return { ...tree, key, label: t(key === "conflict" ? "repository.review.conflicts" : key === "working" ? "repository.diff.scope.unstaged" : "repository.review.staged"), entries };
}).filter(group => group.entries.length));
const sections = computed(() => trees.value.map(group => {
  const selected = group.entries.filter(entry => props.selected.has(versionKey(entry)));
  const batch = selected.length ? selected : group.entries;
  return { ...group, selected, batch, action: actionLabel(group.key, batch.length) };
}));
function items(node: RepositoryFileTreeNode) { return (node as RepositoryFileTreeNode & { entries: Entry[] }).entries; }
function actionLabel(key: ReviewGroup, count: number) { return t(key === "staged" ? "repository.reviewTools.unstage" : "repository.reviewTools.stage", { count }); }
function fileCount(count: number) { return t("repository.reviewExtra.fileCount", { count }); }
function checked(entries: Entry[]) {
  const count = entries.filter(entry => props.selected.has(versionKey(entry))).length;
  return count === entries.length ? true : count ? "indeterminate" : false;
}
function setChecked(entries: Entry[], value: boolean) {
  for (const entry of entries) value ? props.selected.add(versionKey(entry)) : props.selected.delete(versionKey(entry));
}
function toggle(id: string) { if (!props.closed.delete(id)) props.closed.add(id); }
function select(node: RepositoryFileTreeNode) {
  if (node.expandable) toggle(node.id);
  else emit("pick", items(node)[0]);
}
watch(() => props.active, () => {
  root.value?.querySelector<HTMLElement>('[data-active="true"]')?.scrollIntoView({ block: "nearest" });
}, { flush: "post" });
</script>

<style scoped>
.review-files { display: grid; grid-template: auto minmax(0, 1fr) / minmax(0, 1fr); min-width: 0; min-height: 0; font-size: 12px; }
.files-scroll { min-height: 0; container: review-files / inline-size; }
section { contain: inline-size; padding: 4px 8px 4px 5px; }
section + section { border-top: 1px solid var(--line-subtle); }
.review-files :deep(button.size-8) { width: 24px; height: 26px; flex: none; padding: 0; color: var(--text-muted); }
.group { display: flex; align-items: center; min-height: 30px; border-radius: 4px; }
.group:is(:hover, :focus-within) { background: var(--sidebar-row-hover-bg); }
.group-label { flex: 1; min-width: 0; justify-content: flex-start; padding: 0 6px; gap: 6px; font-size: 13px; font-weight: 500; }
.group-label:hover { background: transparent; }
.group-label > :first-child { overflow: hidden; text-overflow: ellipsis; }
.batch { flex: none; min-width: 24px; padding: 0 4px; gap: 2px; font-size: 12px; color: var(--text-muted); }
.disclosure { display: inline-grid; place-items: center; flex: none; width: 24px; }
.review-check { width: 15px; height: 15px; border-radius: 3px; box-shadow: none; }
.review-check[data-state="checked"] .partial-icon, .review-check[data-state="indeterminate"] .check-icon { display: none; }
.review-check[data-state="unchecked"] { border-color: color-mix(in srgb, var(--text-muted) 70%, transparent); }
.review-check:is([data-state="checked"], [data-state="indeterminate"]) { background: var(--brand-accent-fill); border-color: var(--brand-accent-fill); color: var(--brand-accent-foreground); }
.count { color: var(--text-muted); font-size: 12px; font-weight: 400; font-variant-numeric: tabular-nums; white-space: nowrap; }
.short-count { display: none; }
@container review-files (max-width: 299px) {
  .full-count { display: none; }
  .short-count { display: inline; }
}
.empty { padding: 16px; color: var(--text-muted); }
</style>

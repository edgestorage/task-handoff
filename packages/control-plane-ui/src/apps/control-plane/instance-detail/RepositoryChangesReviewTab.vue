<template>
  <section class="repository-review-page" @keydown="onKey">
    <header class="review-bar">
      <GitBranch :size="15" /><span class="branch" :title="repositorySubtitle">{{ repositorySubtitle }}</span>
      <span :title="summaryLabel">{{ t('repository.reviewExtra.fileCount', { count: logicalFileCount }) }}</span>
      <span v-if="stats.known" :title="stats.partial ? t('repository.reviewTools.partial') : undefined" class="stats"><span>+{{ stats.additions }}</span> −{{ stats.deletions }}{{ stats.partial ? '*' : '' }}</span>
      <Button variant="ghost" size="icon-sm" :title="t('repository.review.openExplorer')" :aria-label="t('repository.review.openExplorer')" @click="openFiles()"><Files /></Button>
      <Button variant="ghost" size="icon-sm" :title="t('repository.common.refresh')" :aria-label="t('repository.common.refresh')" :disabled="busy" @click="refresh"><RefreshCw :class="{ 'animate-spin': loading }" /></Button>
    </header>
    <RepositoryPreviewLayout preview review>
      <template #browser><RepositoryReviewFiles v-if="wide" v-bind="treeProps" v-model:search="filter" v-on="treeActions" /></template>
      <div ref="reader" class="review-reader">
        <div class="review-bar">
          <Popover v-if="!wide" v-model:open="filesOpen">
            <PopoverTrigger as-child><Button variant="ghost" size="icon-sm" :aria-label="t('repository.review.files')" :title="t('repository.review.files')"><PanelLeftOpen /></Button></PopoverTrigger>
            <PopoverContent class="grid grid-rows-1 w-[min(340px,var(--reka-popover-content-available-width))] max-h-[var(--reka-popover-content-available-height)] overflow-hidden p-1" :collision-padding="8" align="start">
              <RepositoryReviewFiles v-bind="treeProps" v-model:search="filter" v-on="treeActions" />
            </PopoverContent>
          </Popover>
          <ToggleGroup type="single" :model-value="scope" class="scopes" :aria-label="t('repository.review.scope')" @update:model-value="value => { if (value) scope = value as ReviewScope; }">
            <ToggleGroupItem v-for="option in scopeOptions" :key="option.value" :value="option.value">{{ option.label }} {{ option.count }}</ToggleGroupItem>
          </ToggleGroup>
          <ToggleGroup type="single" :model-value="viewMode" :aria-label="t('repository.review.layout')" @update:model-value="setViewMode">
            <ToggleGroupItem value="unified" :aria-label="t('repository.review.unifiedDiff')" :title="t('repository.review.unifiedDiff')"><Rows3 /></ToggleGroupItem>
            <ToggleGroupItem value="split" :disabled="!splitAvailable" :aria-label="t('repository.review.splitDiff')" :title="t(splitAvailable ? 'repository.review.splitDiff' : 'repository.review.splitWide')"><Columns2 /></ToggleGroupItem>
          </ToggleGroup>
          <DropdownMenu>
            <DropdownMenuTrigger as-child><Button variant="ghost" size="icon-sm" :aria-label="t('repository.reviewTools.actions')" :title="t('repository.reviewTools.actions')"><Ellipsis /></Button></DropdownMenuTrigger>
            <DropdownMenuContent align="end" :collision-padding="8">
              <DropdownMenuCheckboxItem v-model="single">{{ t('repository.reviewTools.single') }}</DropdownMenuCheckboxItem>
              <DropdownMenuCheckboxItem v-model="unread">{{ t('repository.reviewTools.unread') }}</DropdownMenuCheckboxItem>
              <DropdownMenuItem @select="collapsedChanges.clear()"><ChevronsUpDown />{{ t('repository.reviewTools.expand') }}</DropdownMenuItem>
              <DropdownMenuItem @select="filteredEntries.forEach(entry => collapsedChanges.add(changeId(entry)))"><ChevronsDownUp />{{ t('repository.reviewTools.collapse') }}</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
        <div v-if="filter || unread || pageError || partialBatch" class="notices">
          <Button v-if="filter" variant="outline" size="xs" @click="filter = ''">{{ filter }} <X /></Button>
          <Button v-if="unread" variant="outline" size="xs" @click="unread = false">{{ t('repository.reviewTools.unread') }} <X /></Button>
          <span v-if="partialBatch">{{ t('repository.reviewTools.partialBatch') }}</span>
          <RepositoryErrorNotice v-if="pageError" :error="pageError" :fallback="t('repository.errors.changesLoad')" />
        </div>
        <ScrollArea type="auto" :horizontal="false" class="repository-review-content">
          <main ref="scrollContent" class="review-list" :style="{ height: virtualTotalSize + 'px' }">
            <div v-if="loading && !changes" class="empty"><LoaderCircle class="animate-spin" />{{ t('repository.review.loading') }}</div>
            <div v-else-if="!filteredEntries.length && !pageError" class="empty">{{ t(filter || unread ? 'repository.review.noMatch' : 'repository.review.noScope') }}</div>
            <div v-for="row in virtualRows" :key="row.key.toString()" :ref="measureVirtualRow" class="review-row" :data-index="row.index" :style="{ top: row.start + 'px' }">
              <RepositoryChangeDiffCard v-for="entry in [displayed[row.index]]" :key="changeId(entry)" :ref="element => registerCard(entry, element)"
                :entry="entry" :collapsed="collapsedChanges.has(changeId(entry))" :expanded-gaps="expandedGapsFor(entry)"
                :instance-id="instanceId" :session-id="sessionId" :session-kind="sessionKind" :snapshot-id="changes?.snapshotId || ''"
                :base="cacheBase" :start="row.start" :pending="mutationPending === changeId(entry)" :busy="busy" :stage-hunk-supported="stageHunkSupported"
                :view-mode="viewMode" :wrap="wrap" :reviewed="reviewed.has(versionKey(entry))" :viewport="scrollViewport"
                :active="current === entry" :landing="current === entry ? landing : 0" @landed="landing = 0" @scroll-block="rowVirtualizer.scrollToOffset($event)"
                @toggle-reviewed="toggleReviewed" @collapse-contexts="collapseContexts" @discard="confirmDiscard" @expand-context="expandContext"
                @open-files="openFiles" @stage="batch([$event])" @unstage="batch([$event])" @stage-hunk="stageHunk" @toggle-collapsed="toggleCollapsed" />
            </div>
          </main>
        </ScrollArea>
        <footer class="review-bar">
          <span>{{ activeIndex + 1 }} / {{ filteredEntries.length }}</span>
          <Button v-for="tool in navTools" :key="tool.label" size="icon-sm" variant="ghost" :disabled="tool.disabled" :aria-label="tool.label" :title="tool.label" @click="tool.run"><component :is="tool.icon" /></Button>
          <Toggle v-model="single" size="xs" :aria-label="t('repository.reviewTools.single')" :title="t(single ? 'repository.reviewTools.continuous' : 'repository.reviewTools.single')"><FileText /></Toggle>
          <Toggle v-model="wrap" size="xs" :aria-label="t('repository.sourcePreview.wrap')" :title="t('repository.sourcePreview.wrap')"><WrapText /></Toggle>
        </footer>
      </div>
    </RepositoryPreviewLayout>
    <Dialog v-model:open="discardOpen">
      <DialogContent class="repository-review-discard-dialog">
        <DialogHeader><DialogTitle>{{ t("repository.review.discardTitle") }}</DialogTitle><DialogDescription>{{ t("repository.review.discardDescription", { path: discardTarget?.path }) }}</DialogDescription></DialogHeader>
        <RepositoryErrorNotice v-if="pageError" :error="pageError" :fallback="t('repository.review.discardError')" />
        <DialogFooter><Button variant="outline" :disabled="Boolean(mutationPending)" @click="discardOpen = false">{{ t("repository.common.cancel") }}</Button><Button variant="destructive" :disabled="Boolean(mutationPending)" @click="discardEntry"><RotateCcw :size="13" /> {{ t("repository.review.discard") }}</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  </section>
</template>


<script setup lang="ts">
import type { RepositoryChangeEntry, RepositoryChanges, RepositoryContext, RepositoryMutationResult, RepositorySessionKind } from "@task-handoff/protocol/repository";
import { ArrowDown, ArrowUp, ChevronDown, ChevronUp, ChevronsDownUp, ChevronsUpDown, Columns2, Ellipsis, Files, FileText, GitBranch, LoaderCircle, PanelLeftOpen, RefreshCw, RotateCcw, Rows3, WrapText, X } from "@lucide/vue";
import { useElementSize, useEventListener, useStorage } from "@vueuse/core";
import { computed, nextTick, onMounted, reactive, ref, shallowRef, watch } from "vue";
import { useVirtualizer } from "@tanstack/vue-virtual";
import { DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "../../../components/ui/dropdown-menu";
import { Popover, PopoverContent, PopoverTrigger } from "../../../components/ui/popover";
import { Toggle } from "../../../components/ui/toggle";
import RepositoryPreviewLayout from "./RepositoryPreviewLayout.vue";
import RepositoryReviewFiles from "./RepositoryReviewFiles.vue";
import { changeId, compareEntries, groupOf, lineSummary, reviewFileHref, runReviewBatch, versionKey } from "./reviewModel";
import { showControlPlaneToast } from "../useControlPlaneToasts";
import { useI18n } from "vue-i18n";
import { useQueryClient } from "@tanstack/vue-query";
import { ApiError } from "../../../api/client";
import { discardRepositoryWorktree, getRepositoryChanges, getRepositoryContext, stageRepositoryHunk, stageRepositoryPaths, unstageRepositoryPaths } from "../../../api/repository";
import { Button } from "../../../components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "../../../components/ui/dialog";
import { ScrollArea } from "../../../components/ui/scroll-area";
import { ToggleGroup, ToggleGroupItem } from "../../../components/ui/toggle-group";
import RepositoryChangeDiffCard from "./RepositoryChangeDiffCard.vue";
import RepositoryErrorNotice from "./RepositoryErrorNotice.vue";
import { repositoryAvailabilityMessage } from "./repositoryAvailability";
import type { ContextDirection, GapExpansion } from "./repositoryDiffPresentation";

type ReviewScope = "all" | "working" | "staged" | "conflict";
type DiffViewMode = "unified" | "split";

const props = defineProps<{ instanceId: string; stageHunkSupported?: boolean; session: { source?: Record<string, unknown> } }>();
const { t } = useI18n();
const emit = defineEmits<{ openWorkspace: [target: { cwdFolderId?: string; filePath?: string; initialView: "files" | "changes"; page?: "workspace" | "changes-review"; sessionId: string; sessionKind: RepositorySessionKind }] }>();
const queryClient = useQueryClient();
const sessionId = computed(() => typeof props.session.source?.sessionId === "string" ? props.session.source.sessionId : "");
const sessionKind = computed<RepositorySessionKind>(() => props.session.source?.sessionKind === "ai-session" ? "ai-session" : "app-session");
const target = computed(() => ({ instanceId: props.instanceId, sessionId: sessionId.value, sessionKind: sessionKind.value }));
const context = ref<RepositoryContext>();
const changes = shallowRef<RepositoryChanges>();
const loading = ref(false);
const pageError = ref<unknown>();
const mutationPending = ref("");
const partialBatch = ref(false);
const scope = ref<ReviewScope>("all");
const filter = ref("");
const filesOpen = ref(false);

const reader = ref<HTMLElement>();
const { width: available } = useElementSize(reader);
const page = computed(() => reader.value?.closest<HTMLElement>(".repository-review-page"));
const { width } = useElementSize(page);
const wide = computed(() => width.value >= 760);
const splitAvailable = computed(() => available.value >= 640);
const preferredMode = useStorage<DiffViewMode>("task-handoff.review.diff", "unified");
const viewMode = computed(() => splitAvailable.value ? preferredMode.value : "unified");
const wrap = useStorage("task-handoff.review.wrap", false);
const single = useStorage("task-handoff.review.single", false);
const unread = ref(false);
const selected = reactive(new Set<string>());
const reviewed = reactive(new Set<string>());
const closed = reactive(new Set<string>());
const busy = computed(() => loading.value || !!mutationPending.value);
const activeChangeId = ref("");
const landing = ref(0);
const discardOpen = ref(false);
const discardTarget = ref<RepositoryChangeEntry>();

const scrollContent = ref<HTMLElement>();
const scrollViewport = ref<HTMLElement>();
const expandedGaps = reactive(new Map<string, Map<string, GapExpansion>>());
const emptyGaps = new Map<string, GapExpansion>();
const collapsedChanges = reactive(new Set<string>());

const allEntries = computed(() => changes.value?.entries || []);
const stats = computed(() => lineSummary(allEntries.value));
const cacheBase = computed(() => JSON.stringify([context.value?.repositoryRoot, context.value?.head?.oid]));
const filteredEntries = computed(() => {
  const query = filter.value.trim().toLowerCase();
  return allEntries.value.filter(entry => (scope.value === "all" || groupOf(entry) === scope.value)
    && (!unread.value || !reviewed.has(versionKey(entry)))
    && (!query || entry.path.toLowerCase().includes(query) || entry.oldPath?.toLowerCase().includes(query))).sort(compareEntries);
});
const activeIndex = computed(() => filteredEntries.value.length ? Math.max(0, filteredEntries.value.findIndex(entry => changeId(entry) === activeChangeId.value)) : -1);
const current = computed(() => filteredEntries.value[activeIndex.value]);
const displayed = computed(() => single.value && current.value ? [current.value] : filteredEntries.value);
const treeProps = computed(() => ({ entries: filteredEntries.value, active: current.value ? changeId(current.value) : "", reviewed, selected, closed, busy: busy.value }));
const treeActions = { pick: focusChange, batch, openFiles, toggleReviewed, discard: confirmDiscard };
const logicalFileCount = computed(() => new Set(allEntries.value.map((entry) => entry.path)).size);
const repositorySubtitle = computed(() => {
  const name = context.value?.displayName || t("repository.title");
  if (context.value && context.value.availability !== "available") {
    return [name, repositoryAvailabilityMessage(context.value.availability, t)].filter(Boolean).join(" · ");
  }
  const branch = context.value?.head?.state === "branch" ? context.value.head.branch : context.value?.head?.state === "detached" ? t("repository.workspace.detached", { commit: context.value.head.oid?.slice(0, 8) }) : t("repository.common.unbornBranch");
  return [name, branch, context.value?.cwdRelativePath ? t("repository.common.cwd", { path: context.value.cwdRelativePath }) : t("repository.common.repositoryRoot")].filter(Boolean).join(" · ");
});
const summaryLabel = computed(() => {
  const summary = changes.value?.summary;
  if (!summary) return t("repository.review.noSnapshot");
  return t("repository.reviewExtra.summary", { conflicts: summary.conflicts, staged: summary.staged, working: summary.unstaged + summary.untracked });
});
const scopeOptions = computed(() => {
  const summary = changes.value?.summary || { conflicts: 0, staged: 0, unstaged: 0, untracked: 0 };
  return [
    { value: "all" as const, label: t("repository.reviewExtra.all"), count: allEntries.value.length },
    { value: "working" as const, label: t("repository.review.working"), count: summary.unstaged + summary.untracked },
    { value: "staged" as const, label: t("repository.review.staged"), count: summary.staged },
    { value: "conflict" as const, label: t("repository.review.conflicts"), count: summary.conflicts },
  ];
});

const rowVirtualizer = useVirtualizer(computed(() => ({
  count: displayed.value.length, getScrollElement: () => scrollViewport.value || null,
  estimateSize: (index: number) => collapsedChanges.has(changeId(displayed.value[index])) ? 36 : 360,
  getItemKey: (index: number) => changeId(displayed.value[index]), overscan: 2,
})));
useEventListener(scrollViewport, "scroll", () => {
  const viewport = scrollViewport.value;
  if (!viewport || single.value) return;
  const atEnd = viewport.scrollTop + viewport.clientHeight >= viewport.scrollHeight - 1;
  const active = rowVirtualizer.value.measurementsCache[activeIndex.value];
  if (atEnd && active && active.start >= viewport.scrollTop - 1 && active.start < viewport.scrollTop + viewport.clientHeight) return;
  const row = rowVirtualizer.value.getVirtualItemForOffset(viewport.scrollTop + 1);
  const entry = row && displayed.value[row.index];
  if (entry && entry !== current.value) {
    landing.value = 0;
    activeChangeId.value = changeId(entry);
  }
}, { passive: true });
watch(allEntries, entries => {
  const valid = new Set(entries.map(versionKey));
  for (const collection of [reviewed, selected, expandedGaps]) {
    for (const key of collection.keys()) if (!valid.has(key)) collection.delete(key);
  }
});
const virtualRows = computed(() => rowVirtualizer.value.getVirtualItems());
const virtualTotalSize = computed(() => rowVirtualizer.value.getTotalSize());
const cards = new Map<string, InstanceType<typeof RepositoryChangeDiffCard>>();
function registerCard(entry: RepositoryChangeEntry, element: unknown) {
  if (element) cards.set(changeId(entry), element as InstanceType<typeof RepositoryChangeDiffCard>);
  else cards.delete(changeId(entry));
}
watch(scrollContent, syncScrollViewport, { flush: "post" });
watch([scope, filter, unread], () => { if (filteredEntries.value[0]) focusChange(filteredEntries.value[0], false); });
watch(single, () => { if (current.value) focusChange(current.value); });
watch(wide, () => { filesOpen.value = false; });
onMounted(() => void refresh());
let generation = 0;
watch([() => props.instanceId, sessionId, sessionKind], () => {
  generation++;
  loading.value = false;
  mutationPending.value = "";
  context.value = undefined;
  changes.value = undefined;
  discardOpen.value = false;
  selected.clear(); reviewed.clear(); collapsedChanges.clear(); expandedGaps.clear(); closed.clear();
  activeChangeId.value = "";
  void refresh();
});
function cacheContext(value: RepositoryContext) {
  context.value = value;
  queryClient.setQueryData(["repository-context", props.instanceId, sessionKind.value, sessionId.value], value);
}
async function refresh() {
  if (!props.instanceId || !sessionId.value || loading.value) return;
  const ticket = generation;
  loading.value = true;
  pageError.value = undefined;
  partialBatch.value = false;
  try {
    const [nextContext, nextChanges] = await Promise.all([getRepositoryContext(target.value), getRepositoryChanges(target.value)]);
    if (ticket !== generation) return;
    if (nextContext.snapshotId && nextContext.snapshotId !== nextChanges.snapshotId) throw new ApiError(t("repository.reviewTools.stale"), "REPOSITORY_STATE_STALE");
    const anchor = current.value && changeId(current.value);
    const anchorRow = virtualRows.value.find(row => row.key === anchor);
    const offset = (scrollViewport.value?.scrollTop || 0) - (anchorRow?.start || 0);
    cacheContext(nextContext);
    changes.value = nextChanges;
    await nextTick();
    if (ticket !== generation || !anchorRow || !anchor || !scrollViewport.value) return;
    const index = displayed.value.findIndex(entry => changeId(entry) === anchor);
    if (index >= 0 && index !== anchorRow.index) {
      const position = rowVirtualizer.value.measurementsCache[index];
      if (position) scrollViewport.value.scrollTop = position.start + offset;
    }
  } catch (cause) {
    if (ticket === generation) pageError.value = cause;
  } finally {
    if (ticket === generation) loading.value = false;
  }
}
function syncScrollViewport() {
  scrollViewport.value = scrollContent.value?.closest<HTMLElement>("[data-task-handoff-scroll-viewport]") || undefined;
}
function toggleCollapsed(entry: RepositoryChangeEntry) {
  const id = changeId(entry);
  if (collapsedChanges.has(id)) collapsedChanges.delete(id);
  else collapsedChanges.add(id);
}

function expandedGapsFor(entry: RepositoryChangeEntry) {
  return expandedGaps.get(versionKey(entry)) ?? emptyGaps;
}
function setViewMode(value: unknown) {
  if (value === "unified" || value === "split") preferredMode.value = value;
}
function expandContext(entry: RepositoryChangeEntry, gapId: string, direction: ContextDirection, lineCount: number) {
  const key = versionKey(entry);
  if (!expandedGaps.has(key)) expandedGaps.set(key, new Map());
  const gaps = expandedGaps.get(key)!;
  const current = gaps.get(gapId) || { fromStart: 0, fromEnd: 0 };
  gaps.set(gapId, direction === "up"
    ? { ...current, fromEnd: Math.min(3_000, current.fromEnd + lineCount) }
    : { ...current, fromStart: Math.min(3_000, current.fromStart + lineCount) });
}
function collapseContexts(entry: RepositoryChangeEntry) {
  expandedGaps.delete(versionKey(entry));
}
function measureVirtualRow(element: unknown) {
  if (element instanceof HTMLElement) rowVirtualizer.value.measureElement(element);
}

async function focusChange(entry: RepositoryChangeEntry, reveal = true, blockStep = 0) {
  const id = changeId(entry);
  landing.value = 0;
  activeChangeId.value = id;
  if (reveal) { filesOpen.value = false; collapsedChanges.delete(id); }
  await nextTick();
  const index = displayed.value.findIndex(candidate => changeId(candidate) === id);
  if (index < 0 || id !== activeChangeId.value) return;
  rowVirtualizer.value.scrollToIndex(index, { align: "start" });
  landing.value = blockStep;
}
function toggleReviewed(entry: RepositoryChangeEntry) {
  const key = versionKey(entry);
  const index = activeIndex.value;
  if (!reviewed.delete(key)) reviewed.add(key);
  if (unread.value && filteredEntries.value.length) focusChange(filteredEntries.value[Math.min(index, filteredEntries.value.length - 1)]);
}
function navigate(step: number, block = false) {
  if (block && current.value && cards.get(changeId(current.value))?.jumpBlock(step)) return;
  const next = filteredEntries.value[activeIndex.value + step];
  if (next) void focusChange(next, true, block ? step : 0);
}
const navTools = computed(() => [
  { label: t("repository.reviewTools.previous"), icon: ArrowUp, disabled: activeIndex.value <= 0, run: () => navigate(-1) },
  { label: t("repository.reviewTools.next"), icon: ArrowDown, disabled: activeIndex.value + 1 >= filteredEntries.value.length, run: () => navigate(1) },
  { label: t("repository.reviewTools.previousBlock"), icon: ChevronUp, disabled: !current.value, run: () => navigate(-1, true) },
  { label: t("repository.reviewTools.nextBlock"), icon: ChevronDown, disabled: !current.value, run: () => navigate(1, true) },
]);
function onKey(event: KeyboardEvent) {
  if (event.defaultPrevented || event.ctrlKey || event.metaKey || (event.target as HTMLElement).closest('input,textarea,[contenteditable=true]')) return;
  if (event.key === "F7" || (event.altKey && ["ArrowUp", "ArrowDown"].includes(event.key))) {
    event.preventDefault();
    navigate(event.shiftKey || event.key === "ArrowUp" ? -1 : 1, event.key === "F7");
  }
}
function batch(entries: RepositoryChangeEntry[]) {
  const first = entries[0];
  if (!first || entries.some(entry => groupOf(entry) !== groupOf(first)) || (first.scope === "conflict" && entries.length !== 1)) return;
  const unstage = first.scope === "staged";
  return mutateEntry(first, async () => {
    const ticket = generation;
    let processed = false;
    try {
      return await runReviewBatch(entries, requireSnapshotId(),
        input => unstage ? unstageRepositoryPaths(target.value, input) : stageRepositoryPaths(target.value, input),
        result => {
          if (ticket !== generation) return false;
          processed = true;
          if (result.changes) changes.value = result.changes;
          cacheContext(result.context);
          return true;
        });
    } catch (error) {
      if (ticket === generation) partialBatch.value = processed;
      throw error;
    }
  }, unstage ? "repository.review.unstagedSuccess" : first.scope === "conflict" ? "repository.review.markedResolved" : "repository.review.stagedSuccess");
}
function stageHunk(entry: RepositoryChangeEntry, hunkId: string) {
  if (!props.stageHunkSupported || entry.scope !== "unstaged") return;
  return mutateEntry(entry, () => stageRepositoryHunk(target.value, { file: { path: entry.path, expectedVersion: entry.version }, hunkId, expectedSnapshotId: requireSnapshotId() }), "repository.review.stagedSuccess", true);
}
function confirmDiscard(entry: RepositoryChangeEntry) {
  filesOpen.value = false;
  discardTarget.value = entry;
  pageError.value = undefined;
  discardOpen.value = true;
}

async function discardEntry() {
  const entry = discardTarget.value;
  if (!entry) return;
  await mutateEntry(entry, () => discardRepositoryWorktree(target.value, { paths: [{ path: entry.path, expectedVersion: entry.version }], expectedSnapshotId: requireSnapshotId(), confirm: true }), "repository.review.discardedSuccess");
  if (!pageError.value) discardOpen.value = false;
}


async function mutateEntry(entry: RepositoryChangeEntry, operation: () => Promise<RepositoryMutationResult>, successKey: string, keep = false) {
  if (busy.value) return;
  const ticket = generation;
  const order = filteredEntries.value;
  const index = order.findIndex(candidate => changeId(candidate) === changeId(entry));
  mutationPending.value = changeId(entry);
  pageError.value = undefined;
  partialBatch.value = false;
  try {
    const result = await operation();
    if (ticket !== generation) return;
    cacheContext(result.context);
    if (result.changes) changes.value = result.changes;
    else await refresh();
    if (ticket !== generation) return;
    showControlPlaneToast(t(successKey), "success");
    const remaining = new Map(filteredEntries.value.map(item => [changeId(item), item]));
    const next = order.slice(index + (keep ? 0 : 1)).find(item => remaining.has(changeId(item))) ?? filteredEntries.value[Math.min(index, filteredEntries.value.length - 1)];
    if (next && !(keep && changeId(entry) === changeId(next))) void focusChange(next);
  } catch (cause) {
    if (ticket !== generation) return;
    if (cause instanceof ApiError && cause.code === "REPOSITORY_STATE_STALE") {
      const partial = partialBatch.value;
      await refresh();
      if (ticket === generation) partialBatch.value = partial;
    }
    if (ticket === generation) pageError.value = cause;
  } finally {
    if (ticket === generation) mutationPending.value = "";
  }
}
function requireSnapshotId() {
  if (!changes.value?.snapshotId) throw new Error("Repository snapshot is unavailable.");
  return changes.value.snapshotId;
}

function openFiles(entry?: RepositoryChangeEntry, line?: number) {
  filesOpen.value = false;
  const cwdFolderId = props.session.source?.cwdFolderId;
  emit("openWorkspace", {
    initialView: "files",
    ...(entry && context.value?.repositoryRoot ? { filePath: reviewFileHref(context.value.repositoryRoot, entry.path, line) } : {}),
    page: "workspace",
    sessionId: sessionId.value,
    sessionKind: sessionKind.value,
    ...(typeof cwdFolderId === "string" && cwdFolderId ? { cwdFolderId } : {}),
  });
}


</script>

<style scoped>
.repository-review-page, .review-reader { display: grid; grid-template-columns: minmax(0, 1fr); grid-template-rows: auto minmax(0, 1fr); height: 100%; min-width: 0; min-height: 0; overflow: hidden; container-type: inline-size; font-size: 12px; background: var(--workspace-bg); color: var(--text); }
.review-reader { grid-template-rows: auto auto minmax(0, 1fr) auto; }
.review-bar { display: flex; align-items: center; gap: 5px; padding: 3px 7px; min-width: 0; border-bottom: 1px solid var(--line-subtle); background: var(--surface); color: var(--text-muted); white-space: nowrap; }
.review-bar :deep(button) { min-width: 26px; height: 27px; padding: 0 5px; font: inherit; }
.review-bar :deep(button[data-state=on]) { color: var(--brand-accent); background: var(--surface-active); }
.branch, .scopes { min-width: 0; margin-right: auto; }
.branch { overflow: hidden; text-overflow: ellipsis; color: var(--text); }
.scopes { overflow-x: auto; scrollbar-width: none; justify-content: flex-start; }
.scopes :deep(button) { flex: none; }
.stats { color: var(--status-danger); font-variant-numeric: tabular-nums; }
.stats span { color: var(--status-success); }
footer.review-bar { grid-row: 4; border-top: 1px solid var(--line-subtle); border-bottom: 0; gap: 1px; }
footer > span { margin-right: auto; font-variant-numeric: tabular-nums; }
.notices { display: flex; flex-wrap: wrap; gap: 4px; padding: 4px; }
.notices button { max-width: 100%; overflow: hidden; font-size: 12px; }
.repository-review-content { grid-row: 3; min-height: 0; min-width: 0; }
.review-list { position: relative; width: 100%; }
.review-row { position: absolute; width: 100%; }
.empty { display: flex; align-items: center; justify-content: center; gap: 6px; padding: 24px; color: var(--text-muted); }
</style>

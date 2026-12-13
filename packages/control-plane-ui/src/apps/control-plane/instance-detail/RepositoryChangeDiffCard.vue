<template>
  <article ref="card" class="repository-review-diff-card repository-syntax-highlight" :data-change-id="changeId" :data-wrap="wrap" :style="{ '--digits': digits + 'ch' }">
    <header class="repository-review-diff-head">
      <Button class="file-title" size="xs" variant="ghost" :aria-expanded="!collapsed" :title="entry.oldPath ? entry.oldPath + ' → ' + entry.path : entry.path" @click="emit('toggleCollapsed', entry)">
        <component :is="collapsed ? ChevronRight : ChevronDown" /><span>{{ filename }}</span><small>{{ directory }}</small>
      </Button>
      <span class="status" :title="scopeLabel + ' · ' + statusLabel">{{ scopeLabel }} · {{ statusLabel }}</span>
      <span v-if="entry.lineStats" class="line-count"><span>+{{ entry.lineStats.additions }}</span> −{{ entry.lineStats.deletions }}</span>
      <Toggle size="xs" :model-value="reviewed" :aria-label="reviewLabel" :title="reviewLabel" @update:model-value="emit('toggleReviewed', entry)"><CheckCheck /></Toggle>
      <Button v-if="entry.status !== 'deleted'" size="icon-sm" variant="ghost" :title="t('repository.diff.openFiles')" :aria-label="t('repository.diff.openFiles')" @click="emit('openFiles', entry)"><FileCode2 /></Button>
      <Button variant="ghost" size="icon-sm" :aria-label="actionLabel" :title="actionLabel" :disabled="busy" @click="entry.scope === 'staged' ? emit('unstage', entry) : emit('stage', entry)">
        <LoaderCircle v-if="pending" class="animate-spin" /><component v-else :is="entry.scope === 'staged' ? Minus : entry.scope === 'conflict' ? CheckCircle2 : Plus" />
      </Button>
      <DropdownMenu v-if="hasExpandedContexts || entry.scope === 'unstaged'">
        <DropdownMenuTrigger as-child><Button size="icon-sm" variant="ghost" :title="t('repository.reviewTools.actions')" :aria-label="t('repository.reviewTools.actions')"><Ellipsis /></Button></DropdownMenuTrigger>
        <DropdownMenuContent align="end" :collision-padding="8">
          <DropdownMenuItem v-if="hasExpandedContexts" @select="emit('collapseContexts', entry)"><FoldVertical />{{ t('repository.diff.collapse') }}</DropdownMenuItem>
          <DropdownMenuItem v-if="entry.scope === 'unstaged'" class="text-destructive" :disabled="busy" @select="emit('discard', entry)"><RotateCcw />{{ t('repository.diff.discard') }}</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </header>
    <template v-if="!collapsed">
      <div v-if="diffPending" class="state"><LoaderCircle class="animate-spin" :size="16" />{{ t('repository.diff.loading') }}</div>
      <div v-else-if="error?.message === 'REPOSITORY_STATE_STALE'" class="state">{{ t('repository.reviewTools.stale') }}</div>
      <RepositoryErrorNotice v-else-if="error" :error="error" :fallback="t('repository.errors.diffLoad')" />
      <div v-else-if="diff?.binary" class="state"><FileWarning :size="16" />{{ t('repository.diff.binary') }} · {{ t('repository.diff.binaryHint') }}</div>
      <template v-else-if="diff">
        <div v-if="diff.truncated" class="warning"><FileWarning :size="14" />{{ t('repository.diff.truncatedBytes', { count: diff.byteLimit }) }}</div>
        <div v-if="!rows.length" class="state">{{ t('repository.diff.noText') }}</div>
        <div v-else ref="table" class="diff-table" :class="{ separate }" role="table" :aria-label="t(viewMode === 'split' ? 'repository.diff.splitAria' : 'repository.diff.unifiedAria', { path: entry.path, scope: scopeLabel })">
          <ScrollArea v-for="pane in panes" :key="pane" type="auto" :horizontal="!wrap" class="diff-pane">
            <div class="diff-lines" :style="{ paddingTop: topSpace + 'px', paddingBottom: bottomSpace + 'px' }">
              <div v-for="item in visible" :key="item.index" :ref="measure" class="diff-row" role="row" :data-index="item.index" :data-hunk-id="item.row.hunk?.hunkId" :class="{ paired: !separate && viewMode === 'split' && !item.row.control }">
                <div v-if="item.row.control" class="block-head" :data-current="blockCursor?.index === item.index || undefined">
                  <span class="block-tools" v-if="pane !== 'new'">
                    <Button v-for="control in item.row.control.controls" :key="contextControlKey(control)" variant="ghost" size="xs" :data-context-key="contextControlKey(control)" :title="contextControlLabel(control)" :aria-label="contextControlLabel(control)" @click="expandContext(control)"><component :is="control.direction === 'up' ? ChevronUp : ChevronDown" /></Button>
                    <Button v-if="stageHunkSupported && entry.scope === 'unstaged' && entry.status === 'modified' && diff.complete && item.row.hunk?.hunkId" variant="ghost" size="xs" :disabled="busy" :title="t('repository.reviewTools.stageHunk')" :aria-label="t('repository.reviewTools.stageHunk')" @click="emit('stageHunk', entry, item.row.hunk.hunkId)"><Plus /></Button>
                  </span>
                  <code v-if="item.row.hunk" :title="hunkTitle(item.row.hunk)">{{ item.row.hunk.content }}</code>
                </div>
                <template v-else>
                  <div v-for="cell in cells(item.row, pane)" :key="cell.side" role="cell" class="diff-line" :data-kind="cell.line?.kind" :data-side="cell.side">
                    <span v-if="cell.side !== 'new'" class="number">{{ cell.line?.oldLine }}</span>
                    <button v-if="cell.side !== 'old' && cell.line?.newLine && entry.status !== 'deleted'" type="button" class="number jump" :aria-label="t('repository.reviewTools.line', { line: cell.line.newLine })" @click="emit('openFiles', entry, cell.line.newLine)">{{ cell.line.newLine }}</button>
                    <span v-else-if="cell.side !== 'old'" class="number">{{ cell.line?.newLine }}</span>
                    <span class="marker" aria-hidden="true">{{ cell.line ? lineMarker(cell.line.kind) : '' }}</span>
                    <code v-html="cell.line ? renderLine(cell.line) : ' '"></code>
                  </div>
                </template>
              </div>
            </div>
          </ScrollArea>
        </div>
      </template>
    </template>
  </article>
</template>

<script setup lang="ts">
import type { RepositoryChangeEntry, RepositoryDiff, RepositorySessionKind } from "@task-handoff/protocol/repository";
import { CheckCheck, CheckCircle2, ChevronDown, ChevronRight, ChevronUp, Ellipsis, FileCode2, FileWarning, FoldVertical, LoaderCircle, Minus, Plus, RotateCcw } from "@lucide/vue";
import { computed, nextTick, ref, watch } from "vue";
import { observeElementOffset, useVirtualizer } from "@tanstack/vue-virtual";
import { useElementSize } from "@vueuse/core";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "../../../components/ui/dropdown-menu";
import { Toggle } from "../../../components/ui/toggle";
import { markWords, wordChanges } from "./reviewWords";
import { useI18n } from "vue-i18n";
import { useRepositoryDiffQuery } from "../../../api/repository";
import { Button } from "../../../components/ui/button";
import { ScrollArea } from "../../../components/ui/scroll-area";
import RepositoryErrorNotice from "./RepositoryErrorNotice.vue";
import { createSplitRows, diffPresentationRows, highlightedLine, type ContextControl, type ContextDirection, type GapExpansion, type HighlightedDiffLine, type ContextControlRow } from "./repositoryDiffPresentation";
import { repositoryLanguageForPath } from "./repositorySyntaxHighlight";

const props = defineProps<{
  active: boolean;
  landing: number;
  collapsed: boolean;
  entry: RepositoryChangeEntry;
  expandedGaps: ReadonlyMap<string, GapExpansion>;
  instanceId: string;
  pending: boolean;
  busy: boolean;
  reviewed: boolean;
  wrap: boolean;
  viewport?: HTMLElement;
  start: number;
  base: string;
  stageHunkSupported?: boolean;
  sessionId: string;
  sessionKind: RepositorySessionKind;
  snapshotId: string;
  viewMode: "unified" | "split";
}>();
const { t } = useI18n();

const emit = defineEmits<{
  landed: [];
  scrollBlock: [offset: number];
  collapseContexts: [entry: RepositoryChangeEntry];
  discard: [entry: RepositoryChangeEntry];
  expandContext: [entry: RepositoryChangeEntry, gapId: string, direction: ContextDirection, lineCount: number];
  openFiles: [entry: RepositoryChangeEntry, line?: number];
  stage: [entry: RepositoryChangeEntry];
  toggleCollapsed: [entry: RepositoryChangeEntry];
  unstage: [entry: RepositoryChangeEntry];
  stageHunk: [entry: RepositoryChangeEntry, hunkId: string];
  toggleReviewed: [entry: RepositoryChangeEntry];
}>();


const card = ref<HTMLElement>();
const table = ref<HTMLElement>();
const filename = computed(() => props.entry.path.split("/").at(-1));
const directory = computed(() => props.entry.path.slice(0, Math.max(0, props.entry.path.lastIndexOf("/"))));
const reviewLabel = computed(() => t(props.reviewed ? "repository.reviewTools.undoReview" : "repository.reviewTools.reviewed"));
const actionLabel = computed(() => t(props.entry.scope === "staged" ? "repository.diff.unstage" : props.entry.scope === "conflict" ? "repository.diff.resolved" : "repository.diff.stage"));
const contextLineLimit = computed(() => Math.min(3_000, Math.max(20, Math.max(0, ...[...props.expandedGaps.values()].flatMap((gap) => [gap.fromStart, gap.fromEnd])) + 20)));

const { data: diff, error, isPending: diffPending, refetch } = useRepositoryDiffQuery(
  computed(() => ({ instanceId: props.instanceId, sessionId: props.sessionId, sessionKind: props.sessionKind })),
  computed(() => ({ path: props.entry.path, scope: props.entry.scope, snapshotId: props.snapshotId, version: props.entry.version, contextLines: contextLineLimit.value, base: props.base, enabled: !props.collapsed })),
);
watch(() => props.entry, () => {
  if (error.value && !props.collapsed) void refetch();
}, { flush: "post" });

const changeId = computed(() => `${props.entry.scope}:${props.entry.path}`);
const scopeLabel = computed(() => t(`repository.diff.scope.${props.entry.scope}`));
const statusLabel = computed(() => t(`repository.diff.status.${props.entry.status === "type-changed" ? "typeChanged" : props.entry.status}`));
const language = computed(() => repositoryLanguageForPath(props.entry.path));
const hasExpandedContexts = computed(() => [...props.expandedGaps.values()].some((gap) => gap.fromStart > 0 || gap.fromEnd > 0));

type Line = HighlightedDiffLine;
type Row = { control?: ContextControlRow; hunk?: Line; old?: Line; new?: Line; both?: Line };
type Side = "old" | "new" | "both";
const separate = computed(() => props.viewMode === "split" && !props.wrap);
const panes = computed<Side[]>(() => separate.value ? ["old", "new"] : ["both"]);
const source = computed(() => diffPresentationRows(diff.value, props.expandedGaps, true).filter(line => line.kind === "context-control" || !isPatchHeader(line)));
const paired = computed(() => createSplitRows(source.value));
const rows = computed<Row[]>(() => props.viewMode === "unified"
  ? source.value.map(line => line.kind === "context-control" ? { control: line, hunk: line.hunk } : { both: line })
  : paired.value.map(row => row.kind === "control" ? { control: row.control, hunk: row.control.hunk } : row.kind === "full" ? { old: row.line, new: row.line } : { old: row.oldLine, new: row.newLine }));
function cells(row: Row, pane: Side) {
  const sides: Side[] = pane === "both" && props.viewMode === "split" ? ["old", "new"] : [pane];
  return sides.map(side => ({ line: row[side], side }));
}
const digits = computed(() => {
  let largest = 99;
  for (const line of source.value) if (line.kind !== "context-control") largest = Math.max(largest, line.newLine || 0, line.oldLine || 0);
  return String(largest).length;
});
const rendered = computed(() => {
  const html = new WeakMap<Line, string>();
  const pairs = new WeakMap<Line, [Line, Line]>();
  for (const row of paired.value) {
    if (row.kind !== "pair" || row.oldLine?.kind !== "deletion" || !row.newLine) continue;
    const pair: [Line, Line] = [row.oldLine, row.newLine];
    pairs.set(row.oldLine, pair);
    pairs.set(row.newLine, pair);
  }
  return { pairs, html, language: language.value };
});
function renderLine(line: Line) {
  const { pairs, html, language } = rendered.value;
  const pair = pairs.get(line);
  if (!pair) return highlightedLine(line, language) || " ";
  if (!html.has(line)) {
    const spans = wordChanges(pair[0].content, pair[1].content);
    pair.forEach((part, index) => html.set(part, markWords(highlightedLine(part, language), spans[index], document)));
  }
  return html.get(line) || " ";
}
const { width } = useElementSize(table);
const margin = computed(() => props.start + 36 + (diff.value?.truncated ? 32 : 0));
const virtual = computed(() => rows.value.length > 250);
const lines = useVirtualizer<HTMLElement, HTMLElement>(computed(() => ({
  count: rows.value.length,
  getScrollElement: () => props.viewport ?? null,
  observeElementOffset: (instance, notify) => {
    if (instance.scrollElement) notify(instance.scrollElement.scrollTop, false);
    return observeElementOffset(instance, notify);
  },
  scrollToFn: () => {},
  scrollMargin: margin.value,
  estimateSize: (index: number) => rows.value[index]?.control ? 26 : 20,
  overscan: 18,
  enabled: virtual.value && !props.collapsed,
})));
watch([width, rows, () => props.wrap], () => lines.value.measure(), { flush: "post" });
const windowRows = computed(() => virtual.value ? lines.value.getVirtualItems() : []);
const visible = computed(() => virtual.value ? windowRows.value.map(item => ({ index: item.index, row: rows.value[item.index] })) : rows.value.map((row, index) => ({ row, index })));
const topSpace = computed(() => Math.max(0, (windowRows.value[0]?.start ?? 0) - margin.value));
const bottomSpace = computed(() => virtual.value ? Math.max(0, lines.value.getTotalSize() - ((windowRows.value.at(-1)?.end ?? margin.value) - margin.value)) : 0);
function measure(element: unknown) {
  if (virtual.value && props.wrap && element instanceof HTMLElement) lines.value.measureElement(element);
}
const blockCursor = ref<{ index: number; scrollTop: number }>();
watch([rows, () => props.active, () => props.collapsed], () => { blockCursor.value = undefined; });
watch([() => props.landing, table, diffPending, card], ([step, element, pending, mounted]) => {
  if (!step || pending || !mounted) return;
  if (element) jumpBlock(step, true);
  emit("landed");
}, { flush: "post" });
function jumpBlock(step: number, fromEdge = false) {
  if (!table.value || !props.viewport) return false;
  const viewport = props.viewport;
  const scrollTop = viewport.scrollTop;
  const cursor = blockCursor.value;
  const blocks = virtual.value
    ? rows.value.flatMap((row, index) => row.hunk && lines.value.measurementsCache[index] ? [lines.value.measurementsCache[index]] : [])
    : Array.from(table.value.querySelector(".diff-lines")?.querySelectorAll<HTMLElement>("[data-hunk-id]") ?? [], element => ({
        index: Number(element.dataset.index), start: element.getBoundingClientRect().top - viewport.getBoundingClientRect().top + scrollTop,
      }));
  if (step < 0) blocks.reverse();
  const target = blocks.find(block => {
    if (fromEdge) return true;
    if (cursor && Math.abs(cursor.scrollTop - scrollTop) < 2) return (block.index - cursor.index) * step > 0;
    return (block.start - scrollTop - 36) * step > 2;
  });
  if (!target) return false;
  emit("scrollBlock", target.start - 36);
  blockCursor.value = { index: target.index, scrollTop: viewport.scrollTop };
  return true;
}
defineExpose({ jumpBlock });

function lineMarker(kind: RepositoryDiff["lines"][number]["kind"]) {
  if (kind === "addition") return "+";
  if (kind === "deletion") return "−";
  return "";
}

function contextControlLabel(control: ContextControl) {
  return t(control.direction === "up" ? "repository.diff.expandEarlier" : "repository.diff.expandLater", { count: control.lineCount });
}

function contextControlKey(control: ContextControl) {
  return `${control.gapId}:${control.direction}`;
}

async function expandContext(control: ContextControl) {
  const scrollContainer = props.viewport;
  const anchor = contextControlElement(control.gapId, control.direction);
  const containingHunkId = anchor?.closest<HTMLElement>("[data-hunk-id]")?.dataset.hunkId;
  const anchorTop = anchor?.getBoundingClientRect().top;
  const cardHeight = card.value?.getBoundingClientRect().height;
  emit("expandContext", props.entry, control.gapId, control.direction, control.lineCount);
  await nextTick();
  if (control.direction === "up") return;
  requestAnimationFrame(() => {
    if (!scrollContainer || anchorTop === undefined) return;
    const nextAnchor = contextControlElement(control.gapId, control.direction)
      || (containingHunkId ? diffHunkElement(containingHunkId) : undefined);
    if (nextAnchor) {
      scrollContainer.scrollTop += nextAnchor.getBoundingClientRect().top - anchorTop;
    } else if (cardHeight !== undefined && card.value) {
      scrollContainer.scrollTop += card.value.getBoundingClientRect().height - cardHeight;
    }
  });
}

function contextControlElement(gapId: string, direction: ContextDirection) {
  return card.value?.querySelector<HTMLElement>(`[data-context-key="${CSS.escape(contextControlKey({ gapId, direction, lineCount: 0 }))}"]`);
}

function diffHunkElement(hunkId: string) {
  return [...(card.value?.querySelectorAll<HTMLElement>("[data-hunk-id]") || [])].find((element) => element.dataset.hunkId === hunkId);
}

function hunkTitle(line: RepositoryDiff["lines"][number]) {
  if (line.kind !== "hunk" || line.oldStart === undefined || line.oldCount === undefined || line.newStart === undefined || line.newCount === undefined) return line.content;
  return t("repository.diff.hunk", { old: rangeLabel(line.oldStart, line.oldCount), new: rangeLabel(line.newStart, line.newCount) });
}

function rangeLabel(start: number, count: number) {
  if (!count) return t("repository.diff.none");
  return count === 1 ? `${start}` : `${start}-${start + count - 1}`;
}

function isPatchHeader(line: RepositoryDiff["lines"][number]) {
  if (line.kind !== "metadata") return false;
  return /^(?:diff --git |index |--- |\+\+\+ |new file mode |deleted file mode |old mode |new mode |similarity index |dissimilarity index |rename from |rename to |copy from |copy to )/.test(line.content);
}


</script>

<style scoped>
.repository-review-diff-card { overflow: clip; background: var(--surface); border-bottom: 1px solid var(--line-subtle); container-type: inline-size; font-size: 12px; }
.repository-review-diff-head { position: sticky; top: 0; z-index: 3; display: flex; align-items: center; gap: 3px; height: 36px; padding: 0 6px; background: var(--surface-raised); border-bottom: 1px solid var(--line-subtle); }
.repository-review-diff-head button, .block-tools button { height: 26px; min-width: 24px; width: 26px; padding: 0 3px; font: inherit; }
.repository-review-diff-head .file-title { flex: 1; min-width: 0; justify-content: start; gap: 5px; }
.file-title span, .file-title small { text-overflow: ellipsis; overflow: hidden; white-space: nowrap; }
.file-title span { font-weight: 500; flex-shrink: 0; max-width: 75%; }
.file-title small, .status { color: var(--text-muted); font-size: 12px; }
.line-count { margin-inline: 5px; color: var(--status-danger); font-variant-numeric: tabular-nums; }
.line-count span { color: var(--status-success); }
.state, .warning { display: flex; align-items: center; gap: 6px; padding: 10px; color: var(--text-muted); }
.warning { padding: 6px; min-height: 32px; color: var(--status-warning); }
.diff-table { font: 12px/20px ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace; --gutter: calc(var(--digits) + 12px); }
.diff-table.separate, .paired { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); }
.diff-pane { min-width: 0; }
.diff-pane:has(> [data-orientation="horizontal"]) { padding-bottom: 0.625rem; }
.diff-lines { width: max-content; min-width: 100%; }
.diff-row { min-height: 20px; }
.diff-line { display: grid; grid-template-columns: var(--gutter) 18px minmax(0, 1fr); min-width: 0; background: var(--row-bg, var(--surface)); }
.diff-line[data-side="both"] { grid-template-columns: var(--gutter) var(--gutter) 18px minmax(0, 1fr); }
.diff-line[data-side="new"] { border-left: 1px solid var(--line-subtle); }
.diff-line[data-kind="addition"] { --tone: var(--status-success); --row-bg: color-mix(in srgb, var(--tone) 9%, var(--surface)); }
.diff-line[data-kind="deletion"] { --tone: var(--status-danger); --row-bg: color-mix(in srgb, var(--tone) 8%, var(--surface)); }
.diff-line :deep(mark) { color: inherit; background: color-mix(in srgb, var(--tone) 23%, transparent); border-radius: 2px; }
.diff-line code, .block-head code { font: inherit; padding-right: 12px; white-space: pre; cursor: text; -webkit-user-select: text; user-select: text; tab-size: 2; }
[data-wrap="true"] .diff-lines { width: 100%; }
[data-wrap="true"] .diff-line code { white-space: pre-wrap; overflow-wrap: anywhere; min-width: 0; }
.number, .marker, .block-tools { position: sticky; left: 0; z-index: 1; background: var(--row-bg, var(--surface)); user-select: none; -webkit-user-select: none; }
.number { display: flex; justify-content: end; align-items: start; border: 0; border-right: 1px solid var(--line-subtle); color: var(--text-subtle); padding: 0 5px; font: inherit; }
.jump:hover, .jump:focus-visible { text-decoration: underline; color: var(--brand-accent); cursor: pointer; }
.number + .number, .marker { left: var(--gutter); }
.marker { text-align: center; color: var(--tone, var(--text-muted)); }
[data-side="both"] .marker { left: calc(2 * var(--gutter)); }
.block-head { display: flex; align-items: center; height: 26px; color: var(--status-info); --row-bg: color-mix(in srgb, var(--status-info) 8%, var(--surface)); background: var(--row-bg); }
.block-tools { display: flex; min-width: calc(2 * var(--gutter) + 18px); justify-content: center; }
.block-head code { overflow: hidden; text-overflow: ellipsis; }
.block-head[data-current] { box-shadow: inset 3px 0 var(--brand-accent); --row-bg: color-mix(in srgb, var(--brand-accent) 14%, var(--surface)); }
@container (max-width: 530px) { .file-title small, .status { display: none; } }
@container (max-width: 340px) { .line-count { display: none; } }
</style>
<style scoped src="./RepositorySyntaxHighlight.css"></style>

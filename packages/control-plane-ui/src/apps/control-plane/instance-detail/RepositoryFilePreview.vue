<template>
  <div class="repository-file-preview">
    <ScrollArea type="auto" :horizontal="!wrapped" class="repository-file-preview-scroll" :data-wrap="wrapped">
      <pre class="repository-syntax-highlight" :data-language="language || undefined" :style="{ '--digits': `${Math.max(2, String(lineCount).length)}ch` }"><code ref="source" :class="{ hljs: language }"></code></pre>
    </ScrollArea>
    <div class="repository-preview-tools">
      <span class="repository-preview-language">{{ language || t('repository.workspace.text') }}</span>
      <Popover v-model:open="jumpOpen">
        <PopoverTrigger as-child>
          <Button variant="ghost" size="xs" :title="t('repository.sourcePreview.jump')" :aria-label="`${t('repository.sourcePreview.jump')}, ${lineLabel}`">
            <ListOrdered aria-hidden="true" />{{ lineLabel }}
          </Button>
        </PopoverTrigger>
        <PopoverContent side="top" align="end" :collision-padding="8" class="repository-preview-jump" :aria-label="t('repository.sourcePreview.jump')">
          <form @submit.prevent="jumpToLine">
            <Input v-model="jumpInput" type="text" inputmode="numeric" autocomplete="off" :aria-label="t('repository.sourcePreview.lineNumber', { count: lineCount })" :placeholder="`1–${lineCount}`" :aria-invalid="!!jumpInput && !canJump" />
            <Button type="submit" size="xs" :disabled="!canJump">{{ t('repository.sourcePreview.go') }}</Button>
          </form>
        </PopoverContent>
      </Popover>
      <Toggle size="xs" :model-value="wrapped" :title="t('repository.sourcePreview.wrap')" :aria-label="t('repository.sourcePreview.wrap')" @update:model-value="changeWrap">
        <WrapText aria-hidden="true" />
      </Toggle>
      <Button variant="ghost" size="icon-sm" :title="t('repository.sourcePreview.copy')" :aria-label="t('repository.sourcePreview.copy')" @click="copySource">
        <Copy aria-hidden="true" />
      </Button>
    </div>
  </div>
</template>

<script setup lang="ts">
import { Copy, ListOrdered, WrapText } from "@lucide/vue";
import { computed, nextTick, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { Button } from "../../../components/ui/button";
import { Input } from "../../../components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "../../../components/ui/popover";
import { ScrollArea } from "../../../components/ui/scroll-area";
import { Toggle } from "../../../components/ui/toggle";
import { showControlPlaneToast } from "../useControlPlaneToasts";
import { renderSourceLines, topSourceRow } from "./repositorySourceLines";
import { repositoryLanguageForPath } from "./repositorySyntaxHighlight";

const props = defineProps<{ content: string; line?: number; path: string }>();
const { t } = useI18n();
const source = ref<HTMLElement>();
const language = computed(() => repositoryLanguageForPath(props.path));
const wrapped = ref(language.value === "markdown");
const lineCount = ref(1);
const lineLabel = computed(() => t("repository.sourcePreview.lines", lineCount.value));
const jumpOpen = ref(false);
const jumpInput = ref("");
const canJump = computed(() => /^\d+$/.test(jumpInput.value) && Number(jumpInput.value) >= 1 && Number(jumpInput.value) <= lineCount.value);

function viewportElement() {
  return source.value?.closest<HTMLElement>("[data-task-handoff-scroll-viewport]");
}

function revealLine(line?: number) {
  const viewport = viewportElement();
  if (!source.value || !viewport) return;
  source.value.querySelector("[data-active]")?.removeAttribute("data-active");
  if (!line || !Number.isInteger(line)) return;
  const row = source.value.children[line - 1] as HTMLElement | undefined;
  if (!row) return;
  row.dataset.active = "true";
  viewport.scrollLeft = 0;
  viewport.scrollTop = Math.max(0, row.offsetTop - Math.max(0, viewport.clientHeight - row.offsetHeight) / 2);
}

function jumpToLine() {
  if (!canJump.value) return;
  revealLine(Number(jumpInput.value));
  jumpOpen.value = false;
}

async function changeWrap(value: boolean) {
  const viewport = viewportElement();
  if (!viewport || !source.value) return;
  const row = topSourceRow(source.value, viewport.scrollTop);
  const offset = viewport.scrollTop - (row?.offsetTop ?? 0);
  wrapped.value = value;
  await nextTick();
  viewport.scrollLeft = 0;
  if (row && row.parentElement === source.value) viewport.scrollTop = row.offsetTop + Math.min(offset, row.offsetHeight - 1);
}

async function copySource() {
  try {
    await navigator.clipboard.writeText(props.content);
    showControlPlaneToast(t("repository.sourcePreview.copied"), "success");
  } catch {
    showControlPlaneToast(t("repository.sourcePreview.copyError"), "error");
  }
}

watch(jumpOpen, () => { jumpInput.value = ""; });
watch(() => props.path, () => {
  wrapped.value = language.value === "markdown";
  jumpOpen.value = false;
});
watch([source, () => props.path, () => props.content], async ([element, path], [, previousPath]) => {
  if (!element) return;
  lineCount.value = renderSourceLines(element, props.content, language.value);
  const viewport = viewportElement();
  if (viewport && path !== previousPath) {
    viewport.scrollLeft = 0;
    viewport.scrollTop = 0;
  }
  await nextTick();
  revealLine(props.line);
}, { flush: "post" });
watch(() => props.line, revealLine, { flush: "post" });
</script>

<style scoped>
.repository-file-preview { display: grid; grid-template-rows: minmax(0, 1fr) auto; min-width: 0; min-height: 0; height: 100%; background: var(--workspace-bg); }
.repository-file-preview-scroll { min-width: 0; min-height: 0; }
.repository-file-preview-scroll:has(> [data-orientation="horizontal"]) :deep([data-task-handoff-scroll-viewport]) { height: calc(100% - 0.625rem); }
.repository-file-preview-scroll pre { position: relative; margin: 0; padding: 6px 12px 8px 0; color: var(--text); font: 12px/20px ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace; letter-spacing: 0; tab-size: 2; white-space: pre; cursor: text; -webkit-user-select: text; user-select: text; }
.repository-file-preview-scroll[data-wrap="false"] pre { width: max-content; min-width: 100%; }
.repository-file-preview-scroll[data-wrap="true"] pre { white-space: pre-wrap; overflow-wrap: anywhere; }
.repository-file-preview-scroll code { display: block; font: inherit; }
.repository-file-preview-scroll :deep([data-line]) { display: grid; grid-template-columns: calc(var(--digits) + 13px) minmax(0, 1fr); column-gap: 10px; }
.repository-file-preview-scroll :deep([data-line]::before) { content: attr(data-line); position: sticky; left: 0; z-index: 1; padding: 0 6px; border-right: 1px solid var(--line-subtle); color: var(--text-subtle); background: var(--workspace-bg); text-align: right; font-variant-numeric: tabular-nums; cursor: default; -webkit-user-select: none; user-select: none; }
.repository-file-preview-scroll :deep([data-active]) { background: color-mix(in srgb, var(--brand-accent) 10%, transparent); }
.repository-file-preview-scroll :deep([data-active]::before) { color: var(--brand-accent); border-right-color: var(--brand-accent); background: color-mix(in srgb, var(--brand-accent) 10%, var(--workspace-bg)); }
.repository-preview-tools { display: flex; align-items: center; gap: 2px; padding: 1px 6px; border-top: 1px solid var(--line-subtle); color: var(--text-muted); font-size: 12px; }
.repository-preview-language { margin-right: auto; padding-left: 4px; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
.repository-preview-tools button { height: 28px; font: inherit; gap: 5px; }
.repository-preview-tools button[data-state="on"] { color: var(--brand-accent); background: color-mix(in srgb, var(--brand-accent) 10%, transparent); }
:global(.repository-preview-jump) { width: min(200px, var(--reka-popover-content-available-width)); max-height: var(--reka-popover-content-available-height); padding: 8px; }
.repository-preview-jump form { display: flex; gap: 6px; align-items: center; }
.repository-preview-jump input { min-width: 0; height: 28px; font-size: 12px; }
</style>
<style scoped src="./RepositorySyntaxHighlight.css"></style>

<template>
  <iframe v-if="kind === 'html'" class="document-html" sandbox="" referrerpolicy="no-referrer" :title="path" :srcdoc="repositoryHtmlDocument(content)" />
  <RepositoryMediaPreview v-else-if="kind === 'svg'" kind="image" :src="`data:image/svg+xml;charset=utf-8,${encodeURIComponent(content)}`" :path="path" />
  <RepositoryFilePreview v-else-if="formatted !== undefined" :content="formatted" :path="path" />
  <ScrollArea v-else-if="table?.rows.length" horizontal class="document-grid">
    <div v-if="table.truncated" class="document-note" role="status">{{ t('repository.tableTruncated') }}</div>
    <table :aria-label="path">
      <thead><tr><th v-for="(cell, index) in table.rows[0]" :key="index" scope="col">{{ cell }}</th></tr></thead>
      <tbody><tr v-for="(row, rowIndex) in table.rows.slice(1)" :key="rowIndex"><td v-for="(cell, index) in row" :key="index">{{ cell }}</td></tr></tbody>
    </table>
  </ScrollArea>
  <div v-else class="document-note" role="status">{{ t(content ? 'repository.workspace.previewFailed' : 'repository.emptyFile') }}</div>
</template>

<script setup lang="ts">
import { computed } from "vue";
import { useI18n } from "vue-i18n";
import { repositoryFormattedJson, repositoryHtmlDocument, repositoryPreviewKind, repositoryTable } from "@task-handoff/control-plane-client";
import { ScrollArea } from "../../../components/ui/scroll-area";
import RepositoryFilePreview from "./RepositoryFilePreview.vue";
import RepositoryMediaPreview from "./RepositoryMediaPreview.vue";

const props = defineProps<{ path: string; content: string }>();
const { t } = useI18n();
const kind = computed(() => repositoryPreviewKind(props.path));
const formatted = computed(() => kind.value === "json" ? repositoryFormattedJson(props.path, props.content) : undefined);
const table = computed(() => kind.value === "table" ? repositoryTable(props.path, props.content) : undefined);
</script>

<style scoped>
.document-html, .document-grid { width: 100%; height: 100%; min-height: 0; min-width: 0; border: 0; }
.document-html { background: white; }
.document-grid table { border-spacing: 0; width: 100%; font-size: 13px; line-height: 20px; color: var(--text); user-select: text; }
.document-grid :is(th, td) { border: solid var(--line-subtle); border-width: 0 1px 1px 0; padding: 6px 12px; min-width: 88px; max-width: 400px; vertical-align: top; white-space: pre-wrap; overflow-wrap: anywhere; }
.document-grid th { position: sticky; top: 0; background: var(--surface); font-weight: 500; text-align: left; }
.document-grid tbody tr:hover { background: color-mix(in srgb, var(--brand-accent) 5%, transparent); }
.document-note { color: var(--text-muted); font-size: 13px; padding: 12px; }
</style>

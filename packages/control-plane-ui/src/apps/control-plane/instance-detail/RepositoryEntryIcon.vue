<template>
  <component
    :is="icon"
    :size="grid ? 36 : 16"
    :stroke-width="grid ? 1.5 : 1.75"
    :absolute-stroke-width="grid"
    :class="tone"
    aria-hidden="true"
  />
</template>

<script lang="ts">
import { Braces, Container, File, FileArchive, FileAudio, FileCode2, FileImage, FileJson, FileSpreadsheet, FileText, FileVideo, FileWarning, Folder, FolderCode, FolderLock, FolderOpen, GitBranch, Link, Settings2, Terminal, type LucideIcon } from "@lucide/vue";
const fileIcons: [RegExp, LucideIcon, string][] = [
  [/^\.git/i, GitBranch, "warm"], [/^dockerfile\b/i, Container, "blue"],
  [/\.(ts|tsx|mts|cts)$/i, FileCode2, "blue"], [/\.(js|jsx|mjs|cjs)$/i, FileCode2, "warm"],
  [/\.vue$/i, FileCode2, "green"], [/\.rs$/i, Braces, "warm"],
  [/\.(jsonc?|jsonl)$/i, FileJson, "warm"], [/\.(ya?ml|toml|ini|conf|lock|env|npmrc)$/i, Settings2, "muted"],
  [/\.(md|mdx|markdown|txt|pdf)$/i, FileText, "blue"], [/\.(csv|xlsx?|tsv)$/i, FileSpreadsheet, "green"],
  [/\.(sh|zsh|bash|ps1|bat)$/i, Terminal, "green"], [/\.(py|java|go|html?|css|scss|less|swift|c|cpp|h|rb|sql)$/i, FileCode2, "blue"],
  [/\.(avif|bmp|gif|ico|jpe?g|png|svg|webp)$/i, FileImage, "green"], [/\.(mp4|mov|webm|mkv|ogv|m4v)$/i, FileVideo, "blue"],
  [/\.(mp3|wav|ogg|m4a|aac|flac|opus)$/i, FileAudio, "warm"], [/\.(zip|gz|tgz|tar|rar|7z)$/i, FileArchive, "warm"],
];
</script>

<script setup lang="ts">
import { computed } from "vue";
import type { RepositoryFileTreeNode } from "./RepositoryFileTree.vue";

const props = defineProps<{ node: RepositoryFileTreeNode; grid?: boolean }>();
const presentation = computed<[LucideIcon, string]>(() => {
  const { kind, name, expanded } = props.node;
  if (kind === "directory") return [expanded ? FolderOpen : /^(src|packages|apps)$/.test(name) ? FolderCode : Folder, "folder"];
  if (kind === "symlink") return [Link, "muted"];
  if (kind === "submodule" || kind === "nested-repository") return [FolderLock, "muted"];
  if (kind !== "file") return [FileWarning, "muted"];
  const match = fileIcons.find(([pattern]) => pattern.test(name));
  return match ? [match[1], match[2]] : [File, "muted"];
});
const icon = computed(() => presentation.value[0]);
const tone = computed(() => presentation.value[1]);
</script>

<style scoped>
.folder, .blue { color: var(--status-info); }
.folder { fill: color-mix(in srgb, currentColor 16%, transparent); }
.green { color: var(--status-success); }
.warm { color: var(--status-warning); }
.muted { color: var(--text-muted); }
</style>

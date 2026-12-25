<template>
  <span class="ai-session-file-change-counts">
    <span v-if="partial">{{ t("sessions.timeline.previewCounts") }}</span>
    <span class="additions">+{{ counts.additions }}</span>
    <span class="deletions">-{{ counts.deletions }}</span>
  </span>
</template>

<script setup lang="ts">
import type { AiSessionFileChangeTotals } from "@task-handoff/protocol/ai-sessions";
import { useI18n } from "vue-i18n";

defineProps<{ counts: AiSessionFileChangeTotals; partial?: boolean }>();
const { t } = useI18n();
</script>

<style scoped>
.ai-session-file-change-counts { display: inline-flex; flex: 0 0 auto; gap: 5px; font: 12px/1 var(--font-mono, monospace); white-space: nowrap; }
.additions { color: var(--status-success); }
.deletions { color: var(--status-danger); }
</style>

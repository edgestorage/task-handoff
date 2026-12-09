<template>
  <AiSessionInlineList
    v-if="subAgents.length"
    v-model:open="expanded"
    :title="t('sessions.subAgents.label')"
    :summary="summary"
  >
    <template #icon>
      <Network :size="14" aria-hidden="true" />
    </template>
    <li v-for="agent in subAgents" :key="agent.threadId" class="ai-session-sub-agent" :data-state="agent.status">
      <strong :title="agent.threadId">{{ agent.path || agent.threadId }}</strong>
      <small class="ai-session-sub-agent-meta">
        <span class="ai-session-sub-agent-status">{{ statusLabel(agent.status) }}</span>
        <span v-if="agent.activity">{{ activityLabel(agent.activity) }}</span>
        <time v-if="agent.updatedAt" :datetime="agent.updatedAt" :title="agent.updatedAt">{{ formatUpdatedAt(agent.updatedAt) }}</time>
      </small>
      <p v-if="agent.message">{{ agent.message }}</p>
    </li>
  </AiSessionInlineList>
</template>

<script setup lang="ts">
import { Network } from "@lucide/vue";
import { useStorage } from "@vueuse/core";
import { computed } from "vue";
import { useI18n } from "vue-i18n";
import type { AiSessionSubAgent } from "../../api/types";
import { useControlPlaneLocale } from "../../i18n/index.ts";
import { formatTime } from "../../i18n/presentation.ts";
import AiSessionInlineList from "./AiSessionInlineList.vue";

const props = defineProps<{
  instanceId: string;
  sessionId: string;
  subAgents: AiSessionSubAgent[];
}>();
const { t } = useI18n();
const { locale } = useControlPlaneLocale();

function isActiveOrProblem(agent: AiSessionSubAgent) {
  return ["pending-init", "running", "interrupted", "errored"].includes(agent.status);
}

const expandedPreference = useStorage<boolean | null>(
  () => `task-handoff.control-plane.ai-session-sub-agents-expanded:${JSON.stringify([props.instanceId, props.sessionId])}`,
  null,
  undefined,
  {
    flush: "sync",
    serializer: {
      read: (value) => value === "true" ? true : value === "false" ? false : null,
      write: String,
    },
  },
);
const expanded = computed({
  get: () => expandedPreference.value ?? props.subAgents.some(isActiveOrProblem),
  set: (value) => { expandedPreference.value = value; },
});

const statusOrder: AiSessionSubAgent["status"][] = [
  "running",
  "pending-init",
  "errored",
  "interrupted",
  "completed",
  "shutdown",
  "not-found",
];

const summary = computed(() => {
  const counts = new Map<AiSessionSubAgent["status"], number>();
  for (const agent of props.subAgents) {
    counts.set(agent.status, (counts.get(agent.status) || 0) + 1);
  }
  const parts = statusOrder
    .filter((status) => counts.has(status))
    .map((status) => `${counts.get(status)} ${statusLabel(status).toLowerCase()}`);
  return parts.join(" · ");
});

function statusLabel(status: AiSessionSubAgent["status"]) {
  switch (status) {
    case "pending-init": return t("sessions.subAgents.pending");
    case "running": return t("sessions.subAgents.running");
    case "interrupted": return t("sessions.subAgents.interrupted");
    case "completed": return t("sessions.subAgents.completed");
    case "errored": return t("sessions.subAgents.errored");
    case "shutdown": return t("sessions.subAgents.shutdown");
    case "not-found": return t("sessions.subAgents.notFound");
  }
}

function activityLabel(activity: NonNullable<AiSessionSubAgent["activity"]>) {
  switch (activity) {
    case "started": return t("sessions.subAgents.started");
    case "interacted": return t("sessions.subAgents.interacted");
    case "interrupted": return t("sessions.subAgents.interrupted");
  }
}

function formatUpdatedAt(value: string) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return formatTime(date, locale.value);
}
</script>

<style scoped>
.ai-session-sub-agent-status {
  color: var(--sub-agent-status-color, var(--text-muted));
}

.ai-session-sub-agent[data-state="running"] {
  --sub-agent-status-color: var(--status-info);
}

.ai-session-sub-agent[data-state="completed"] {
  --sub-agent-status-color: var(--status-success);
}

.ai-session-sub-agent[data-state="interrupted"] {
  --sub-agent-status-color: var(--status-warning);
}

.ai-session-sub-agent[data-state="errored"] {
  --sub-agent-status-color: var(--status-danger);
}

.ai-session-sub-agent-meta {
  display: flex;
  flex-wrap: wrap;
  gap: 2px 8px;
}

.ai-session-sub-agent p {
  margin: 3px 0 0;
  color: var(--text);
  font-size: 12px;
  line-height: 1.4;
  overflow-wrap: anywhere;
}
</style>

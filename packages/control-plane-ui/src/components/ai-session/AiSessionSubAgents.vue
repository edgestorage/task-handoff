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
      <strong :title="agent.threadId">{{ aiSessionSubAgentLabel(agent) }}</strong>
      <small class="ai-session-sub-agent-meta">
        <span class="ai-session-sub-agent-status">{{ agent.status === 'running' ? t('sessions.subAgents.running') : t('sessions.subAgents.pending') }}</span>
        <span v-if="agent.activity">{{ activityLabel(agent.activity) }}</span>
        <time v-if="agent.updatedAt" :datetime="agent.updatedAt" :title="agent.updatedAt">{{ formatUpdatedAt(agent.updatedAt) }}</time>
      </small>
      <p v-if="agent.message">{{ agent.message }}</p>
    </li>
  </AiSessionInlineList>
</template>

<script setup lang="ts">
import { Network } from "@lucide/vue";
import { aiSessionSubAgentLabel, aiSessionSubAgentSummary } from "@task-handoff/control-plane-client";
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
  get: () => expandedPreference.value ?? true,
  set: (value) => { expandedPreference.value = value; },
});

const summary = computed(() => aiSessionSubAgentSummary(
  props.subAgents, t("sessions.subAgents.running"), t("sessions.subAgents.pending"),
));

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

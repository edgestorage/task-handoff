<script setup lang="ts">
import { Zap } from "@lucide/vue";
import { computed } from "vue";
import { useI18n } from "vue-i18n";
import type { AiSessionMessageTrigger } from "@task-handoff/protocol/ai-sessions";
import { HoverCard, HoverCardContent, HoverCardTrigger } from "../ui/hover-card";

const props = defineProps<{
  trigger: AiSessionMessageTrigger;
}>();

const { t } = useI18n();
const sourceLabel = computed(() => t(`sessions.triggerMessage.sourceTypes.${props.trigger.sourceType}`));
const ariaLabel = computed(() => [
  props.trigger.name,
  `${t("sessions.triggerMessage.source")}: ${sourceLabel.value}`,
  props.trigger.eventSummary,
].filter(Boolean).join(", "));
</script>

<template>
  <span class="ai-session-trigger">
    <HoverCard :open-delay="120" :close-delay="120">
      <HoverCardTrigger as-child>
        <span
          class="ai-session-trigger-label"
          :data-source-type="trigger.sourceType"
          tabindex="0"
          role="note"
          :aria-label="ariaLabel"
        >
          <Zap :size="12" aria-hidden="true" />
          <span>{{ trigger.name }}</span>
        </span>
      </HoverCardTrigger>
      <HoverCardContent class="ai-session-trigger-tooltip" side="top" align="start" :side-offset="8" :collision-padding="8">
        <span class="ai-session-trigger-tooltip__name">{{ trigger.name }}</span>
        <span class="ai-session-trigger-tooltip__meta">
          <span>{{ t("sessions.triggerMessage.source") }}</span>
          <span>{{ sourceLabel }}</span>
        </span>
        <span v-if="trigger.eventSummary" class="ai-session-trigger-tooltip__summary">{{ trigger.eventSummary }}</span>
      </HoverCardContent>
    </HoverCard>
  </span>
</template>

<style scoped>
.ai-session-trigger {
  display: inline-flex;
  align-items: stretch;
  max-inline-size: min(100%, 240px);
  height: 18px;
  vertical-align: top;
}
.ai-session-trigger-label {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 100%;
  min-inline-size: 0;
  max-inline-size: 100%;
  padding-inline: 4px;
  border: 1px solid var(--border);
  border-radius: 4px;
  background: var(--surface-hover);
  color: inherit;
  font: inherit;
  font-size: 12px;
  line-height: 1;
  outline: none;
}
.ai-session-trigger-label svg { flex: none; }
.ai-session-trigger-label > span { min-inline-size: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ai-session-trigger-label:focus-visible { outline: 1px solid var(--primary); }
:global(.ai-session-trigger-tooltip) {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  width: auto;
  min-width: min(200px, var(--reka-hover-card-content-available-width, 200px));
  max-width: min(360px, var(--reka-hover-card-content-available-width, calc(100vw - 24px)));
  max-height: var(--reka-hover-card-content-available-height, calc(100vh - 24px));
  padding: 10px 12px;
  gap: 4px;
  overflow-y: auto;
  overscroll-behavior: contain;
}
:global(.ai-session-trigger-tooltip__name) {
  min-width: 0;
  color: var(--text);
  font-size: 12px;
  font-weight: 500;
  line-height: 1.4;
  overflow-wrap: anywhere;
}
:global(.ai-session-trigger-tooltip__meta) {
  display: flex;
  flex-wrap: wrap;
  min-width: 0;
  gap: 6px;
  color: var(--text-muted);
  font-size: 12px;
  line-height: 1.4;
  overflow-wrap: anywhere;
}
:global(.ai-session-trigger-tooltip__summary) {
  min-width: 0;
  color: var(--text-muted);
  font-size: 12px;
  font-weight: 400;
  line-height: 1.45;
  overflow-wrap: anywhere;
  white-space: pre-wrap;
}
</style>

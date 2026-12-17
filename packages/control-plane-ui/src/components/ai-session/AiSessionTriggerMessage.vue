<script setup lang="ts">
import { Zap } from "@lucide/vue";
import { computed } from "vue";
import { useI18n } from "vue-i18n";
import type { AiSessionMessageTrigger } from "@task-handoff/protocol/ai-sessions";
import { HoverCard, HoverCardContent, HoverCardTrigger } from "../ui/hover-card";

const props = withDefaults(defineProps<{
  trigger: AiSessionMessageTrigger;
  prompt?: string;
}>(), {
  prompt: "",
});

const { t } = useI18n();
const sourceLabel = computed(() => t(`sessions.triggerMessage.sourceTypes.${props.trigger.sourceType}`));
const promptPreview = computed(() => props.prompt.replace(/\s+/g, " ").trim());
const hasPrompt = computed(() => Boolean(promptPreview.value));
const ariaLabel = computed(() => [
  props.trigger.name,
  `${t("sessions.triggerMessage.source")}: ${sourceLabel.value}`,
  props.trigger.eventSummary,
].filter(Boolean).join(", "));
</script>

<template>
  <div class="ai-session-trigger-message">
    <HoverCard :open-delay="120" :close-delay="120">
      <HoverCardTrigger as-child>
        <div
          class="ai-session-trigger-message__surface"
          :data-source-type="trigger.sourceType"
          tabindex="0"
          role="note"
          :aria-label="ariaLabel"
        >
          <span class="ai-session-trigger-message__icon" aria-hidden="true">
            <Zap :size="14" />
          </span>
          <span class="ai-session-trigger-message__name">{{ trigger.name }}</span>
          <span class="ai-session-trigger-message__source">{{ sourceLabel }}</span>
          <span v-if="hasPrompt" class="ai-session-trigger-message__prompt">{{ promptPreview }}</span>
        </div>
      </HoverCardTrigger>
      <HoverCardContent class="ai-session-trigger-tooltip" side="top" align="start" :side-offset="8" :collision-padding="8">
        <div class="ai-session-trigger-tooltip__name">{{ trigger.name }}</div>
        <div class="ai-session-trigger-tooltip__meta">
          <span>{{ t("sessions.triggerMessage.source") }}</span>
          <span>{{ sourceLabel }}</span>
        </div>
        <div v-if="trigger.eventSummary" class="ai-session-trigger-tooltip__summary">{{ trigger.eventSummary }}</div>
        <div v-if="hasPrompt" class="ai-session-trigger-tooltip__prompt">
          <div class="ai-session-trigger-tooltip__prompt-label">{{ t("sessions.triggerMessage.prompt") }}</div>
          <div class="ai-session-trigger-tooltip__prompt-body">{{ prompt }}</div>
        </div>
      </HoverCardContent>
    </HoverCard>
  </div>
</template>

<style scoped>
.ai-session-trigger-message {
  display: inline-flex;
  max-inline-size: 100%;
  min-inline-size: 0;
}

.ai-session-trigger-message__surface {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr) auto;
  grid-template-rows: auto auto;
  align-items: center;
  column-gap: 9px;
  row-gap: 2px;
  inline-size: max-content;
  min-inline-size: min(100%, 230px);
  max-inline-size: min(100%, 360px);
  padding: 8px 10px;
  border: 1px solid color-mix(in srgb, var(--brand-accent) 28%, var(--line));
  border-radius: 10px;
  background: color-mix(in srgb, var(--brand-accent) 7%, var(--surface-raised));
  color: var(--text);
  outline: none;
  transition: border-color 120ms ease, background-color 120ms ease;
}

.ai-session-trigger-message__surface:hover {
  border-color: color-mix(in srgb, var(--brand-accent) 48%, var(--line));
  background: color-mix(in srgb, var(--brand-accent) 10%, var(--surface-raised));
}

.ai-session-trigger-message__surface:focus-visible {
  outline: 2px solid var(--focus-ring);
  outline-offset: 2px;
}

.ai-session-trigger-message__icon {
  display: inline-flex;
  grid-row: 1 / span 2;
  align-items: center;
  justify-content: center;
  width: 26px;
  height: 26px;
  border-radius: 8px;
  background: color-mix(in srgb, var(--brand-accent) 14%, transparent);
  color: var(--brand-accent-muted);
}

.ai-session-trigger-message__icon svg {
  flex: none;
}

.ai-session-trigger-message__name {
  min-inline-size: 0;
  overflow: hidden;
  color: var(--text-strong);
  font-size: 13px;
  font-weight: 500;
  line-height: 1.4;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ai-session-trigger-message__source {
  padding: 1px 6px;
  border: 1px solid color-mix(in srgb, var(--brand-accent) 18%, var(--line-subtle));
  border-radius: 999px;
  background: color-mix(in srgb, var(--surface-raised) 82%, transparent);
  color: var(--text-muted);
  font-size: 12px;
  line-height: 1.4;
  white-space: nowrap;
}

.ai-session-trigger-message__prompt {
  grid-column: 2 / -1;
  min-inline-size: 0;
  overflow: hidden;
  color: var(--text-muted);
  font-size: 12px;
  line-height: 1.4;
  text-overflow: ellipsis;
  white-space: nowrap;
}

:global(.ai-session-trigger-tooltip) {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  width: auto;
  min-width: min(200px, var(--reka-hover-card-content-available-width, 200px));
  max-width: min(360px, var(--reka-hover-card-content-available-width, calc(100vw - 24px)));
  max-height: var(--reka-hover-card-content-available-height, calc(100vh - 24px));
  padding: 10px 12px;
  gap: 6px;
  overflow-y: auto;
  overscroll-behavior: contain;
}

:global(.ai-session-trigger-tooltip__name) {
  min-width: 0;
  color: var(--text);
  font-size: 13px;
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

:global(.ai-session-trigger-tooltip__prompt) {
  display: grid;
  gap: 4px;
  min-width: 0;
  margin-top: 2px;
  padding-top: 8px;
  border-top: 1px solid var(--line-subtle);
}

:global(.ai-session-trigger-tooltip__prompt-label) {
  color: var(--text-muted);
  font-size: 12px;
  line-height: 1.4;
}

:global(.ai-session-trigger-tooltip__prompt-body) {
  min-width: 0;
  color: var(--text);
  font-size: 12px;
  font-weight: 400;
  line-height: 1.55;
  overflow-wrap: anywhere;
  white-space: pre-wrap;
}

@media (prefers-reduced-motion: reduce) {
  .ai-session-trigger-message__surface {
    transition: none;
  }
}
</style>

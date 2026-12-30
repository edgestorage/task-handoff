<script setup lang="ts">
import { ArrowUpRight } from "@lucide/vue";
import type { Component } from "vue";
import { useI18n } from "vue-i18n";
import { Button } from "../ui/button";
import { HoverCard, HoverCardContent, HoverCardTrigger } from "../ui/hover-card";
import { tooltipSurface } from "../ui/tooltip";

defineProps<{
  icon: Component;
  kind: string;
  displayName: string;
  detail?: string;
  actionable?: boolean;
  unavailableLabel?: string;
}>();
const emit = defineEmits<{ activate: [] }>();
const { t } = useI18n();
</script>

<template>
  <span class="ai-session-mention">
    <HoverCard :open-delay="120" :close-delay="120">
      <HoverCardTrigger as-child>
        <component
          :is="actionable ? 'button' : 'span'"
          class="ai-session-mention-label"
          :data-kind="kind"
          :type="actionable ? 'button' : undefined"
          :tabindex="actionable ? undefined : 0"
          :aria-label="displayName"
          @click="emit('activate')"
        >
          <component :is="icon" :size="14" aria-hidden="true" />
          <span>{{ displayName }}</span>
        </component>
      </HoverCardTrigger>
      <HoverCardContent :class="[tooltipSurface, 'ai-session-mention-tooltip w-auto']" side="top" align="start" :side-offset="8" :collision-padding="8">
        <span class="flex items-center gap-2">
          <span class="min-w-0">{{ displayName }}</span>
          <Button v-if="actionable" type="button" variant="link" size="xs" class="ml-auto h-auto gap-0.5 p-0 text-xs font-normal" @click.stop="emit('activate')">
            {{ t("sessions.composer.goTo") }}<ArrowUpRight aria-hidden="true" />
          </Button>
        </span>
        <span v-if="unavailableLabel" class="text-muted-foreground" role="status">{{ unavailableLabel }}</span>
        <span v-else-if="detail" class="text-muted-foreground">{{ detail }}</span>
      </HoverCardContent>
    </HoverCard>
  </span>
</template>

<style scoped>
.ai-session-mention {
  display: inline-flex;
  align-items: stretch;
  max-inline-size: min(100%, 240px);
  height: 1lh;
  vertical-align: top;
}
.ai-session-mention-label {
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
}
.ai-session-mention-label svg { flex: none; }
.ai-session-mention-label > span { min-inline-size: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ai-session-mention-label[type="button"] { cursor: pointer; }
.ai-session-mention-label:focus-visible { outline: 1px solid var(--primary); }
:global(.ai-session-mention-tooltip) {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  max-width: min(360px, var(--reka-hover-card-content-available-width));
  max-height: var(--reka-hover-card-content-available-height);
  gap: 2px;
  overflow-wrap: anywhere;
  overflow-y: auto;
  overscroll-behavior: contain;
}
</style>

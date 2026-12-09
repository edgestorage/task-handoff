<template>
  <Collapsible
    as="section"
    class="ai-session-inline-list"
    :aria-label="title"
    :open="open ?? true"
    @update:open="$emit('update:open', $event)"
  >
    <component :is="open === undefined ? 'header' : CollapsibleTrigger" class="ai-session-inline-list__head">
      <span class="ai-session-inline-list__icon"><slot name="icon" /></span>
      <span class="ai-session-inline-list__heading">
        <strong>{{ title }}</strong>
        <small>{{ summary }}</small>
      </span>
      <ChevronRight v-if="open !== undefined" class="ai-session-inline-list__chevron" :size="14" aria-hidden="true" />
    </component>
    <CollapsibleContent class="motion-reduce:animate-none motion-reduce:transition-none">
      <ul class="ai-session-inline-list__items"><slot /></ul>
    </CollapsibleContent>
  </Collapsible>
</template>

<script setup lang="ts">
import { ChevronRight } from "@lucide/vue";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "../ui/collapsible";

withDefaults(defineProps<{
  title: string;
  summary: string;
  open?: boolean;
}>(), { open: undefined });

defineEmits<{ "update:open": [open: boolean] }>();
</script>

<style scoped>
.ai-session-inline-list {
  display: grid;
  min-width: 0;
  margin: 8px 0 0;
  padding: 8px 10px;
  border: 1px solid var(--line-subtle);
  border-radius: 10px;
  background: var(--surface-subtle);
}

.ai-session-inline-list__head {
  display: flex;
  align-items: flex-start;
  gap: 6px;
  min-width: 0;
  color: var(--text-muted);
}

button.ai-session-inline-list__head {
  width: 100%;
  padding: 0;
  border: 0;
  background: transparent;
  cursor: pointer;
  text-align: start;
}

.ai-session-inline-list__head:focus-visible {
  outline: 2px solid var(--brand-accent);
  outline-offset: 3px;
  border-radius: 3px;
}

.ai-session-inline-list__icon,
.ai-session-inline-list__chevron {
  flex: 0 0 auto;
  margin-top: 2px;
}

.ai-session-inline-list__icon {
  color: var(--brand-accent);
}

.ai-session-inline-list__head:hover .ai-session-inline-list__chevron {
  color: var(--text-strong);
}

.ai-session-inline-list__head[data-state="open"] .ai-session-inline-list__chevron {
  transform: rotate(90deg);
}

.ai-session-inline-list__heading {
  display: flex;
  align-items: baseline;
  flex: 1 1 auto;
  flex-wrap: wrap;
  gap: 2px 6px;
  min-width: 0;
}

.ai-session-inline-list__heading strong {
  color: var(--text-strong);
  font-size: 12px;
  font-weight: 500;
  line-height: 1.3;
}

.ai-session-inline-list__heading small {
  flex: 1 1 auto;
  min-width: 0;
  font-size: 12px;
  font-weight: 400;
  line-height: 1.3;
  overflow-wrap: anywhere;
}

.ai-session-inline-list__items {
  display: grid;
  margin: 8px 0 0;
  padding: 0;
  list-style: none;
}

:slotted(li) {
  display: grid;
  gap: 1px;
  min-width: 0;
  padding: 8px 0;
  border-top: 1px solid var(--line-subtle);
}

:slotted(li:last-child) {
  padding-bottom: 0;
}

:slotted(li) > strong {
  overflow: hidden;
  color: var(--text-strong);
  font-size: 13px;
  font-weight: 500;
  line-height: 1.3;
  text-overflow: ellipsis;
  white-space: nowrap;
}

:slotted(li) > small {
  color: var(--text-muted);
  font-size: 12px;
  font-weight: 400;
  line-height: 1.3;
}
</style>

<template>
  <TooltipProvider :delay-duration="120">
    <Tooltip>
      <TooltipTrigger as-child>
        <Button
          variant="ghost"
          size="icon"
          class="control-plane-icon-button action-inbox-trigger"
          :class="{
            'action-inbox-trigger-empty': !items.length,
            'action-inbox-trigger-compact': compact,
            'action-inbox-trigger-titlebar': titlebar,
            active: expanded,
          }"
          :aria-label="triggerLabel"
          :aria-expanded="expanded"
          :title="triggerLabel"
          @click="emit('toggle')"
        >
          <ClipboardCheck :size="16" />
          <span v-if="items.length" class="action-inbox-trigger-count" aria-hidden="true">{{ items.length }}</span>
        </Button>
      </TooltipTrigger>
      <TooltipContent side="bottom" :side-offset="8">
        <template v-if="items.length">
          <span v-for="item in items.slice(0, 2)" :key="item.key" class="action-inbox-preview-line">
            {{ preview(item) }}
          </span>
          <span v-if="items.length > 2">{{ t('navigation.moreApprovals', { count: items.length - 2 }) }}</span>
        </template>
        <span v-else>{{ t('navigation.noApprovals') }}</span>
      </TooltipContent>
    </Tooltip>
  </TooltipProvider>
</template>

<script setup lang="ts">
import { computed } from "vue";
import { useI18n } from "vue-i18n";
import { ClipboardCheck } from "@lucide/vue";
import { Button } from "../../../components/ui/button";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "../../../components/ui/tooltip";
import type { ActionInboxItem } from "./items";

const props = withDefaults(defineProps<{
  items: ActionInboxItem[];
  expanded?: boolean;
  compact?: boolean;
  titlebar?: boolean;
  preview: (item: ActionInboxItem) => string;
}>(), {
  expanded: false,
  compact: false,
  titlebar: false,
});
const emit = defineEmits<{ toggle: [] }>();
const { t } = useI18n();
const triggerLabel = computed(() => {
  const action = t(props.expanded ? "navigation.collapseApprovals" : "navigation.expandApprovals");
  return props.items.length ? `${action} · ${props.items.length}` : action;
});
</script>

<style scoped>
.action-inbox-preview-line {
  display: block;
  max-width: 280px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.action-inbox-trigger.inline-flex {
  -webkit-app-region: no-drag;
  position: relative;
  display: inline-flex;
  width: 30px;
  height: 30px;
  flex: 0 0 30px;
  align-items: center;
  justify-content: center;
  gap: 0;
  padding: 0;
  border: 1px solid transparent;
  border-radius: 6px;
  background: transparent;
  color: var(--text-muted);
  box-shadow: none;
  transition: background-color 0.15s ease, color 0.15s ease;
}

.action-inbox-trigger.inline-flex:not(.active):hover {
  background: var(--surface-hover);
  color: var(--text-strong);
}

.action-inbox-trigger.inline-flex.active {
  background: var(--surface-active);
  color: var(--workbench-view-selection-fg, var(--text-strong));
}

.action-inbox-trigger.inline-flex:focus-visible {
  outline: var(--focus-ring-width) solid var(--focus-ring-color);
  outline-offset: var(--focus-ring-offset);
}

.action-inbox-trigger.inline-flex.action-inbox-trigger-empty {
  color: var(--text-muted);
  opacity: 0.55;
}

.action-inbox-trigger.inline-flex.action-inbox-trigger-compact {
  width: 28px;
  height: 28px;
  flex: 0 0 28px;
  border-radius: 7px;
}

.action-inbox-trigger.inline-flex.action-inbox-trigger-titlebar:last-child {
  margin-right: 12px;
}

.action-inbox-trigger-count {
  position: absolute;
  top: -3px;
  right: -3px;
  min-width: 15px;
  height: 15px;
  padding: 0 4px;
  border-radius: 999px;
  background: var(--status-warning-bg);
  color: var(--text-strong);
  font-size: 10px;
  font-weight: 500;
  line-height: 15px;
  text-align: center;
}
</style>

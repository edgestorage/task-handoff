<template>
  <DialogContent class="node-setup-dialog">
    <header class="setup-head">
      <DialogTitle class="text-base tracking-normal">{{ title }}</DialogTitle>
      <DialogDescription class="sr-only">{{ description }}</DialogDescription>
      <DialogClose as-child>
        <Button type="button" variant="ghost" size="icon-sm" class="setup-close" :aria-label="t('common.actions.close')">
          <X aria-hidden="true" />
        </Button>
      </DialogClose>
      <ol v-if="steps?.length" class="setup-progress" :aria-label="progressLabel">
        <li v-for="(item, index) in steps" :key="item.id" :aria-current="item.id === step ? 'step' : undefined" :class="{ complete: index < stepIndex }">
          <span aria-hidden="true">
            <Check v-if="index < stepIndex" :size="13" />
            <template v-else>{{ index + 1 }}</template>
          </span>
          {{ item.label }}
        </li>
      </ol>
    </header>
    <ScrollArea :key="step" class="setup-scroll" :horizontal="false">
      <div class="setup-body"><slot /></div>
    </ScrollArea>
    <DialogFooter class="setup-footer"><slot name="footer" /></DialogFooter>
  </DialogContent>
</template>

<script setup lang="ts">
import { computed } from "vue";
import { Check, X } from "@lucide/vue";
import { useI18n } from "vue-i18n";
import { Button } from "../../../components/ui/button";
import { DialogClose, DialogContent, DialogDescription, DialogFooter, DialogTitle } from "../../../components/ui/dialog";
import { ScrollArea } from "../../../components/ui/scroll-area";

const props = defineProps<{
  title: string;
  description: string;
  steps?: { id: string; label: string }[];
  step?: string;
  progressLabel?: string;
}>();
const { t } = useI18n();
const stepIndex = computed(() => props.steps?.findIndex((item) => item.id === props.step) ?? -1);
</script>

<style scoped>
:global([role="dialog"].node-setup-dialog) {
  --setup-gutter: 20px;
  width: min(680px, calc(100vw - 32px));
  max-width: none;
  grid-template-columns: minmax(0, 1fr);
  grid-template-rows: auto minmax(0, 1fr) auto;
  overflow: hidden;
  gap: 0;
  padding: 0;
}

.setup-head {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  align-items: center;
  padding: 12px var(--setup-gutter);
  border-bottom: 1px solid var(--line);
}

.setup-close { color: var(--text-muted); margin-right: -6px; }
.setup-head:has(.setup-progress) { padding-bottom: 0; }
.setup-progress {
  grid-column: 1 / -1;
  display: grid;
  grid-auto-flow: column;
  grid-auto-columns: minmax(0, 1fr);
  margin: 4px 0 -1px;
}

.setup-progress li {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  min-height: 44px;
  padding: 8px 2px;
  border-bottom: 2px solid transparent;
  font-size: 13px;
  font-weight: 500;
  color: var(--text-muted);
  text-align: center;
  overflow-wrap: anywhere;
}

.setup-progress li > span {
  display: grid;
  place-items: center;
  width: 20px;
  height: 20px;
  flex: none;
  border-radius: 50%;
  font-size: 12px;
  background: var(--surface-hover);
}

.setup-progress [aria-current] { border-color: hsl(var(--primary)); color: var(--text-strong); }
.setup-progress [aria-current] > span { background: hsl(var(--primary)); color: hsl(var(--primary-foreground)); }
.setup-progress .complete { color: var(--brand-accent); }
.setup-scroll { min-height: 0; min-width: 0; }
.setup-body {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 16px;
  padding: 18px var(--setup-gutter) 20px;
  font-size: 13px;
  overflow-wrap: anywhere;
}

.setup-footer {
  flex-flow: row wrap;
  justify-content: flex-end;
  align-items: center;
  gap: 8px;
  padding: 12px var(--setup-gutter);
  border-top: 1px solid var(--line);
}

.setup-footer :deep(button) { white-space: normal; min-height: 32px; height: auto; }
@media (max-width: 560px) {
  :global([role="dialog"].node-setup-dialog) { --setup-gutter: 14px; }
  .setup-progress li { flex-direction: column; gap: 4px; font-size: 12px; }
}
</style>

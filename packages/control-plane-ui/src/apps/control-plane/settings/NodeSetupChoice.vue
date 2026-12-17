<template>
  <ToggleGroupItem :value="value" class="setup-choice">
    <component :is="icon" aria-hidden="true" />
    <span class="choice-copy">
      <strong>{{ title }}<Badge v-if="recommended" variant="secondary" class="choice-badge">{{ t('settings.nodeOnboarding.recommended') }}</Badge></strong>
      <small>{{ description }}</small>
    </span>
    <span class="choice-check" aria-hidden="true"><Check /></span>
  </ToggleGroupItem>
</template>

<script setup lang="ts">
import type { Component } from "vue";
import { Check } from "@lucide/vue";
import { useI18n } from "vue-i18n";
import { Badge } from "../../../components/ui/badge";
import { ToggleGroupItem } from "../../../components/ui/toggle-group";

defineProps<{ value: string; icon: Component; title: string; description: string; recommended?: boolean }>();
const { t } = useI18n();
</script>

<style scoped>
:global(.node-setup-dialog .setup-choice) {
  display: grid;
  grid-template-columns: 20px minmax(0, 1fr) 18px;
  align-items: center;
  gap: 10px;
  width: 100%;
  min-width: 0;
  height: auto;
  min-height: 60px;
  padding: 10px 12px;
  border: 1px solid var(--line);
  border-radius: 8px;
  color: var(--text-muted);
  text-align: left;
}
:global(.node-setup-dialog .setup-choice:hover) { background: var(--surface-hover); border-color: var(--line-strong); }
:global(.node-setup-dialog .setup-choice[data-state="on"]) { background: var(--surface-active); border-color: var(--brand-accent); color: var(--text-strong); }
.choice-copy { display: grid; gap: 3px; min-width: 0; }
.choice-copy strong { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; color: var(--text-strong); font-size: 13px; font-weight: 500; }
.choice-badge { font-weight: 400; padding: 0 6px; }
.choice-copy small { color: var(--text-muted); font-size: 12px; font-weight: 400; line-height: 1.45; }
.choice-check { display: grid; place-items: center; width: 18px; height: 18px; border: 1px solid var(--line-strong); border-radius: 50%; }
.choice-check svg { width: 12px; height: 12px; visibility: hidden; }
.setup-choice[data-state="on"] .choice-check { background: hsl(var(--primary)); border-color: transparent; color: hsl(var(--primary-foreground)); }
.setup-choice[data-state="on"] .choice-check svg { visibility: visible; }
</style>

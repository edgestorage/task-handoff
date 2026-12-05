<template>
  <div class="update-row" :class="`tone-${tone}`" tabindex="-1">
    <div class="row-copy">
      <span class="row-name">{{ name }}</span>
      <span v-if="owner" class="row-owner">{{ owner }}</span>
      <span v-if="currentVersion || availableVersion" class="row-version">
        <span>{{ currentVersion || t('settings.appearance.unknown') }}</span>
        <span v-if="availableVersion && availableVersion !== currentVersion" class="version-change">
          <ArrowRight :size="12" aria-hidden="true" />
          <span class="next-version">{{ availableVersion }}</span>
        </span>
      </span>
    </div>
    <div class="row-status" :class="{ 'sr-only': $slots.action && tone === 'available' }">
      <LoaderCircle v-if="tone === 'active'" class="spin" :size="13" aria-hidden="true" />
      <Check v-else-if="tone === 'success'" :size="13" aria-hidden="true" />
      <CircleAlert v-else-if="tone === 'error'" :size="13" aria-hidden="true" />
      <span>{{ status }}</span>
    </div>
    <div v-if="$slots.action" class="row-action"><slot name="action" /></div>
    <div v-if="percent !== undefined" class="row-progress" role="progressbar" :aria-label="status" :aria-valuenow="percent" :aria-valuemin="0" :aria-valuemax="100">
      <span :style="{ width: `${percent}%` }" />
    </div>
    <p v-if="message" class="row-message" :role="tone === 'error' ? 'alert' : undefined">{{ message }}</p>
  </div>
</template>

<script setup lang="ts">
import { ArrowRight, Check, CircleAlert, LoaderCircle } from "@lucide/vue";
import { useI18n } from "vue-i18n";
import type { UpdateTone } from "./updateCenterPresentation";

defineProps<{
  name: string;
  owner?: string;
  currentVersion?: string;
  availableVersion?: string;
  status: string;
  tone: UpdateTone;
  percent?: number;
  message?: string;
}>();
const { t } = useI18n();
</script>

<style scoped>
.update-row { position: relative; display: grid; grid-template-columns: minmax(0, 1fr) fit-content(45%); gap: 3px 12px; align-items: center; min-height: 42px; padding: 7px 8px; font-size: 13px; line-height: 1.45; }
.update-row + .update-row { border-top: 1px solid var(--line-subtle); }
.update-row:focus { outline: none; }
.update-row:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: -2px; border-radius: 4px; }
.row-copy { display: grid; gap: 2px; min-width: 0; overflow-wrap: anywhere; }
.row-name { font-weight: 500; }
.row-owner, .row-version, .row-message { color: hsl(var(--muted-foreground)); font-size: 12px; font-weight: 400; }
.row-version { display: flex; align-items: center; flex-wrap: wrap; gap: 6px; font-variant-numeric: tabular-nums; }
.row-version svg { flex-shrink: 0; }
.version-change { display: inline-flex; align-items: center; gap: 5px; min-width: 0; max-width: 100%; }
.next-version { color: hsl(var(--foreground)); }
.row-status { display: flex; align-items: center; justify-content: flex-end; gap: 5px; color: hsl(var(--muted-foreground)); font-size: 12px; overflow-wrap: anywhere; }
.row-status svg { flex-shrink: 0; }
.tone-active .row-status, .tone-available .row-status { color: hsl(var(--foreground)); }
.tone-error .row-status, .tone-error .row-message { color: hsl(var(--destructive)); }
.row-action { grid-column: 2; grid-row: 1; justify-self: end; }
.update-row:has(.row-action) .row-status:not(.sr-only) { grid-column: 1 / -1; grid-row: 2; justify-content: start; }
.row-progress { grid-column: 1 / -1; height: 3px; background: hsl(var(--muted)); border-radius: 2px; overflow: hidden; }
.row-progress span { display: block; height: 100%; background: hsl(var(--primary)); }
.row-message { grid-column: 1 / -1; margin: 0; overflow-wrap: anywhere; }
.spin { animation: update-row-spin 1s linear infinite; }
@keyframes update-row-spin { to { transform: rotate(360deg); } }
@media (prefers-reduced-motion: reduce) { .spin { animation: none; } }
</style>

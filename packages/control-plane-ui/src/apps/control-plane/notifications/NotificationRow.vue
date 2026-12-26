<script setup lang="ts">
import { CircleAlert, CircleCheck, Info, TriangleAlert } from "@lucide/vue";
import { useI18n } from "vue-i18n";
import type { CenterItem } from "./useNotificationCenter";

defineProps<{ item: CenterItem; source: string; banner?: boolean; timestamp?: string; fullTime?: string }>();
const emit = defineEmits<{ open: [] }>();
const { t } = useI18n();
const icons = { info: Info, success: CircleCheck, warning: TriangleAlert, error: CircleAlert };
</script>

<template>
  <button type="button" class="entry" :class="{ banner }" @click="emit('open')">
    <span class="meta">
      <component v-if="banner || item.level !== 'info'" :is="icons[item.level]" :size="14" :data-level="item.level" aria-hidden="true" />
      <span class="sr-only">{{ t(`navigation.notifications.${item.level}`) }}</span>
      <span class="source" :title="source">{{ source }}</span>
      <span class="title" :title="item.title">{{ item.title }}</span>
      <span v-if="!banner && !item.read" class="unread-label" :title="t('navigation.notifications.unread')">
        <span class="sr-only">{{ t('navigation.notifications.unread') }}</span>
      </span>
      <time v-if="!banner" :datetime="item.createdAt" :title="fullTime">{{ timestamp }}</time>
    </span>
    <span class="message">{{ item.message }}</span>
  </button>
</template>

<style scoped>
.entry { display: grid; grid-template-columns: minmax(0, 1fr); gap: 2px; width: 100%; min-width: 0; padding: 8px; text-align: start; outline-offset: -2px; color: var(--text-muted); font-size: 12px; line-height: 18px; }
.entry:not(.banner) { border-radius: var(--control-plane-menu-item-radius); }
.entry:not(.banner):is(:hover, :focus-visible) { background: var(--surface-hover); }
.banner { padding: 9px 4px 9px 11px; }
.meta { display: flex; align-items: center; gap: 6px; }
.source, .title, time { overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
.source { flex: none; max-width: 25%; }
.title { flex: 1; min-width: 0; color: var(--text-strong); font-size: 13px; font-weight: 500; }
.meta svg, time, .unread-label { flex: none; }
time { max-width: 34%; font-variant-numeric: tabular-nums; }
[data-level="info"] { color: var(--status-info); }
[data-level="error"] { color: var(--status-danger); }
[data-level="warning"] { color: var(--status-warning); }
[data-level="success"] { color: var(--status-success); }
.unread-label {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--status-info);
  box-shadow: 0 0 0 2px color-mix(in srgb, var(--status-info) 18%, transparent);
}
.message { display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; overflow-wrap: anywhere; white-space: pre-wrap; }
</style>

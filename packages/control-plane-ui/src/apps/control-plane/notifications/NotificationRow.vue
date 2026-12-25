<script setup lang="ts">
import { ref, useId } from "vue";
import { useResizeObserver } from "@vueuse/core";
import { ChevronDown, CircleAlert, CircleCheck, TriangleAlert } from "@lucide/vue";
import { useI18n } from "vue-i18n";
import { Badge } from "../../../components/ui/badge";
import { Button } from "../../../components/ui/button";
import type { CenterItem } from "./useNotificationCenter";

defineProps<{ item: CenterItem; source: string; timestamp: string; fullTime: string }>();
const emit = defineEmits<{ open: [] }>();
const { t } = useI18n();
const icons = { success: CircleCheck, warning: TriangleAlert, error: CircleAlert };
const messageId = useId();
const message = ref<HTMLElement>();
const expanded = ref(false);
const truncated = ref(false);
useResizeObserver(message, () => {
  if (message.value && !expanded.value) truncated.value = message.value.scrollHeight > message.value.clientHeight + 1;
});
</script>

<template>
  <li class="notification-row">
    <button type="button" class="entry" :class="{ unread: !item.read }" @click="emit('open')">
      <span class="meta">
        <component v-if="item.level !== 'info'" :is="icons[item.level]" :size="14" :data-level="item.level" aria-hidden="true" />
        <span class="sr-only">{{ t(`navigation.notifications.${item.level}`) }}</span>
        <span class="source" :title="source">{{ source }}</span>
        <Badge v-if="!item.read" variant="secondary" class="unread-label">{{ t('navigation.notifications.unread') }}</Badge>
        <time :datetime="item.createdAt" :title="fullTime">{{ timestamp }}</time>
      </span>
      <span class="title">{{ item.sessionCompletion ? t('navigation.notifications.completed') : item.title }}</span>
      <span :id="messageId" ref="message" class="message" :class="{ collapsed: !expanded }">{{ item.message }}</span>
    </button>
    <Button v-if="truncated" variant="ghost" size="sm" class="details-toggle" :aria-expanded="expanded"
      :aria-controls="messageId" @click="expanded = !expanded">
      {{ t(expanded ? 'navigation.notifications.collapse' : 'navigation.notifications.expand') }}
      <ChevronDown aria-hidden="true" />
    </Button>
  </li>
</template>

<style scoped>
.notification-row + .notification-row { border-top: 1px solid var(--line); }
.notification-row:hover, .notification-row:focus-within { background: var(--surface-hover); }
.entry { display: grid; grid-template-columns: minmax(0, 1fr); gap: 4px; width: 100%; padding: 12px; text-align: start; overflow-wrap: anywhere; outline-offset: -2px; }
.meta { display: flex; align-items: center; gap: 6px; color: var(--text-muted); font-size: 12px; line-height: 18px; }
.source { overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
.meta svg, time, .unread-label { flex: none; }
time { margin-inline-start: auto; }
[data-level="error"] { color: var(--status-danger); }
[data-level="warning"] { color: var(--status-warning); }
[data-level="success"] { color: var(--status-success); }
.unread-label { padding: 0 6px; line-height: 16px; font-weight: 400; color: var(--text-strong); background: var(--surface-active); }
.title { color: var(--text-strong); font-size: 14px; font-weight: 500; line-height: 20px; }
.message { color: var(--text-muted); font-size: 12px; line-height: 18px; white-space: pre-wrap; }
.collapsed { display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
.details-toggle { display: flex; margin: -8px 6px 8px; padding: 0 6px; height: 24px; gap: 3px; font-size: 12px; font-weight: 400; color: var(--text-muted); }
.details-toggle:hover { color: var(--text-strong); }
.details-toggle[aria-expanded="true"] svg { transform: rotate(180deg); }
</style>

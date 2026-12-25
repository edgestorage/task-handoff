<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch, watchEffect } from "vue";
import { useElementBounding, useWindowSize } from "@vueuse/core";
import { ToastProvider, ToastRoot, ToastViewport } from "reka-ui";
import { useI18n } from "vue-i18n";
import { Bell, CheckCheck, CircleAlert, CircleCheck, Info, Settings2, TriangleAlert, ArrowLeft, RefreshCw, X } from "@lucide/vue";
import { Button } from "../../../components/ui/button";
import { Popover, PopoverAnchor, PopoverContent, PopoverTrigger } from "../../../components/ui/popover";
import { ScrollArea } from "../../../components/ui/scroll-area";
import { Switch } from "../../../components/ui/switch";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "../../../components/ui/tooltip";
import { notificationBounds, visibleToastBounds } from "../../../components/ui/sonner/toastRegion";
import NotificationPolicy from "./NotificationPolicy.vue";
import NotificationRow from "./NotificationRow.vue";
import type { CenterItem, useNotificationCenter } from "./useNotificationCenter";
import type { useDesktopNotifications } from "./useDesktopNotifications";

const props = defineProps<{
  center: ReturnType<typeof useNotificationCenter>;
  desktop?: ReturnType<typeof useDesktopNotifications>;
  nodes: { id: string; name: string; supportsCompletion?: boolean }[];
  sources: { id: string; name: string }[];
  manage: boolean;
}>();
const emit = defineEmits<{ open: [item: CenterItem]; retry: [] }>();
const { t, locale } = useI18n();
const settings = ref(false);
const hasSettings = computed(() => props.manage || Boolean(props.desktop));
watch(hasSettings, (available) => { if (!available) settings.value = false; });
const stack = ref<HTMLElement>();
const panel = ref<HTMLElement>();
const { height } = useWindowSize();
const stackTop = computed(() => Math.max(68, ...visibleToastBounds.value.map((bounds) => bounds.bottom + 10)));
const stackLimit = computed(() => Math.max(1, Math.floor((height.value - stackTop.value - 8) / 118)));
watch(() => [props.center.banners.value, stackLimit.value] as const, ([banners, limit]) => {
  for (const item of banners.slice(0, -limit)) props.center.dismiss(item);
});
const bounds = useElementBounding(computed(() => props.center.expanded.value ? panel.value : stack.value));
watch(stackTop, () => bounds.update(), { flush: "post" });
watchEffect(() => {
  notificationBounds.value = bounds.height.value ? [{ top: bounds.top.value, bottom: bounds.bottom.value,
    left: bounds.left.value, right: bounds.right.value, height: bounds.height.value }] : [];
});
onBeforeUnmount(() => { notificationBounds.value = []; });
const icons = { info: Info, success: CircleCheck, warning: TriangleAlert, error: CircleAlert };
const label = computed(() => t("navigation.notifications.label", { count: props.center.unread.value }));
const sourceNames = computed(() => new Map(props.sources.map((source) => [source.id, source.name])));
const time = computed(() => ({
  today: new Intl.DateTimeFormat(locale.value, { timeStyle: "short" }),
  recent: new Intl.DateTimeFormat(locale.value, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }),
  full: new Intl.DateTimeFormat(locale.value, { dateStyle: "short", timeStyle: "short" }),
}));
function timestamp(value: string) {
  const date = new Date(value);
  const now = new Date();
  if (date.toDateString() === now.toDateString()) return time.value.today.format(date);
  return (date.getFullYear() === now.getFullYear() ? time.value.recent : time.value.full).format(date);
}
function open(item: CenterItem) {
  props.center.dismiss(item);
  void props.center.read(item);
  emit("open", item);
}
function toggle(value: boolean) {
  settings.value = false;
  props.center.setExpanded(value);
}
</script>

<template>
  <Teleport v-if="center.banners.value.length" to="body">
    <ToastProvider :duration="5000" :label="t('navigation.notifications.title')">
      <div ref="stack" class="notification-stack" :style="{ top: `${stackTop}px` }">
        <ToastViewport class="notification-viewport" :label="t('navigation.notifications.title')" />
      </div>
      <ToastRoot v-for="item in center.banners.value" :key="JSON.stringify([item.nodeId, item.instanceId, item.id])"
        type="background" class="notification-banner" @update:open="value => { if (!value) center.dismiss(item); }">
        <button type="button" class="entry" @click="open(item)">
          <component :is="icons[item.level]" :size="16" :data-level="item.level" aria-hidden="true" />
          <span class="content">
            <span class="sr-only">{{ t(`navigation.notifications.${item.level}`) }}</span>
            <span class="title">{{ item.sessionCompletion ? t('navigation.notifications.completed') : item.title }}</span>
            <span class="message">{{ item.message }}</span>
            <span class="meta">{{ sourceNames.get(item.instanceId) || item.instanceId }}</span>
          </span>
        </button>
        <Button variant="ghost" size="icon" class="dismiss" :aria-label="t('common.actions.close')" :title="t('common.actions.close')" @click="center.dismiss(item)"><X /></Button>
      </ToastRoot>
    </ToastProvider>
  </Teleport>
  <Popover :open="center.expanded.value" :modal="false" @update:open="toggle">
    <PopoverAnchor as="span" class="inline-flex shrink-0">
      <TooltipProvider :delay-duration="120">
        <Tooltip>
          <TooltipTrigger as-child>
            <PopoverTrigger as-child>
              <Button variant="ghost" size="icon" class="control-plane-icon-button notification-trigger" :class="{ active: center.expanded.value }" :aria-label="label">
                <Bell :size="16" aria-hidden="true" />
                <span v-if="center.unread.value" class="count" aria-hidden="true">{{ center.unread.value > 99 ? '99+' : center.unread.value }}</span>
              </Button>
            </PopoverTrigger>
          </TooltipTrigger>
          <TooltipContent v-if="!center.expanded.value" side="bottom" :side-offset="8">{{ label }}</TooltipContent>
        </Tooltip>
      </TooltipProvider>
    </PopoverAnchor>
    <PopoverContent class="w-[min(390px,var(--reka-popover-content-available-width))] p-0" align="end" :collision-padding="12" :side-offset="8" :aria-label="label"
      @open-auto-focus.prevent>
      <div ref="panel" class="notification-panel">
      <header>
        <Button v-if="settings" size="icon" variant="ghost" :title="t('navigation.notifications.title')" :aria-label="t('navigation.notifications.title')" @click="settings = false"><ArrowLeft /></Button>
        <h2>{{ t(settings ? 'navigation.notifications.settings' : 'navigation.notifications.title') }}</h2>
        <Button v-if="!settings" class="read-all" variant="ghost" size="sm" :disabled="!center.unread.value || center.loading.value" @click="center.readAll()">
          <CheckCheck aria-hidden="true" />{{ t('navigation.notifications.readAll') }}
        </Button>
        <Button v-if="!settings && hasSettings" size="icon" variant="ghost" :title="t('navigation.notifications.settings')" :aria-label="t('navigation.notifications.settings')" @click="settings = true"><Settings2 /></Button>
        <Button size="icon" variant="ghost" :title="t('common.actions.close')" :aria-label="t('common.actions.close')" @click="toggle(false)"><X /></Button>
      </header>
      <ScrollArea class="notification-scroll" :horizontal="false">
        <template v-if="settings && hasSettings">
          <template v-if="desktop">
            <label class="preference">{{ t('navigation.notifications.system') }}
              <Switch v-model="desktop.enabled.value" :aria-label="t('navigation.notifications.system')" />
            </label>
            <label class="preference">{{ t('navigation.notifications.preview') }}
              <Switch v-model="desktop.preview.value" :disabled="!desktop.enabled.value" :aria-label="t('navigation.notifications.preview')" />
            </label>
          </template>
          <template v-if="manage">
            <h3>{{ t('navigation.notifications.nodes') }}</h3>
            <ul>
              <NotificationPolicy v-for="node in nodes" :key="node.id" :node="node" :version="center.policyVersions.value[node.id]" />
            </ul>
          </template>
        </template>
        <template v-else>
          <p v-if="center.readAllFailed.value && center.unread.value" class="status" role="alert">{{ t('navigation.notifications.readAllFailed') }}</p>
          <div v-if="center.failed.value || center.partial.value" class="status" role="alert">
            {{ t('navigation.notifications.failed') }}
            <Button variant="ghost" size="sm" :disabled="center.loading.value" @click="emit('retry')"><RefreshCw />{{ t('navigation.notifications.retry') }}</Button>
          </div>
          <p v-else-if="!center.items.value.length" class="status" role="status">{{ t(center.loading.value ? 'navigation.notifications.loading' : 'navigation.notifications.empty') }}</p>
          <ul>
            <NotificationRow v-for="item in center.items.value" :key="JSON.stringify([item.nodeId, item.instanceId, item.id])"
              :item="item" :source="sourceNames.get(item.instanceId) || item.instanceId" :timestamp="timestamp(item.createdAt)"
              :full-time="time.full.format(new Date(item.createdAt))" @open="open(item)" />
          </ul>
          <Button v-if="center.hasMore.value" class="w-full" variant="ghost" size="sm" :disabled="center.loading.value" @click="center.earlier()">{{ t('navigation.notifications.more') }}</Button>
        </template>
      </ScrollArea>
      </div>
    </PopoverContent>
  </Popover>
</template>

<style scoped>
.notification-trigger { -webkit-app-region: no-drag; }
.notification-panel { display: flex; flex-direction: column; max-height: var(--reka-popover-content-available-height); font-size: 13px; color: var(--text-strong); }
.notification-stack { position: fixed; z-index: 49; right: 18px; width: min(360px, calc(100vw - 36px)); -webkit-app-region: no-drag; pointer-events: none; }
.notification-stack :deep(.notification-viewport) { display: flex; flex-direction: column-reverse; gap: 8px; list-style: none; margin: 0; padding: 0; outline: none; }
.notification-stack :deep(.notification-banner) { display: grid; grid-template-columns: minmax(0, 1fr) auto; align-items: start; background: var(--surface-overlay); color: var(--text-strong); border: 1px solid var(--line); border-radius: 8px; box-shadow: var(--shadow-soft); pointer-events: auto; overflow: hidden; font-size: 13px; line-height: 1.45; }
.notification-banner .entry { display: grid; grid-template-columns: 16px minmax(0,1fr); align-items: start; gap: 10px; width: 100%; padding: 12px 4px 12px 14px; text-align: start; }
.notification-banner .title, .notification-banner .meta { overflow: hidden; white-space: nowrap; text-overflow: ellipsis; display: block; }
.notification-banner .title { font-weight: 500; }
.notification-banner .message { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; overflow: hidden; }
.notification-banner .dismiss { width: 26px; height: 26px; margin: 7px 7px 0 0; color: var(--text-muted); }
.notification-stack :deep(.notification-banner[data-swipe="move"]) { transform: translateX(var(--reka-toast-swipe-move-x)); }
@media (prefers-reduced-motion: no-preference) {
  .notification-stack :deep(.notification-banner[data-state="open"]) { animation: notification-arrive 200ms ease-out; }
  @keyframes notification-arrive { from { opacity: 0; transform: translateX(calc(100% + 18px)); } }
}
.count { position: absolute; top: -2px; right: -3px; min-width: 15px; padding: 0 4px; border-radius: 10px; line-height: 15px; font-size: 10px; background: hsl(var(--primary)); color: hsl(var(--primary-foreground)); }
header, .status, .meta { display: flex; align-items: center; gap: 8px; }
header { flex: none; padding: 6px 8px 6px 12px; min-height: 42px; gap: 4px; border-bottom: 1px solid var(--line); }
h2 { flex: 1; min-width: 0; font-weight: 500; overflow-wrap: anywhere; }
h3 { padding: 10px 14px 4px; color: var(--text-muted); font-size: 12px; }
.preference { display: flex; align-items: center; justify-content: space-between; gap: 12px; min-height: 46px; padding: 8px 14px; }
.preference + h3 { border-top: 1px solid var(--line); }
header button { color: var(--text-muted); }
header button:hover { color: var(--text-strong); }
header button:not(.read-all) { width: 28px; height: 28px; }
.read-all { height: 28px; padding: 0 6px; gap: 4px; font-size: 12px; font-weight: 400; }
.notification-scroll { min-height: 0; max-height: min(440px, calc(var(--reka-popover-content-available-height) - 48px)); }
.notification-scroll :deep([data-task-handoff-scroll-viewport]) { max-height: inherit; }
.status { padding: 20px 12px; justify-content: center; color: var(--text-muted); }
.notification-scroll :deep([data-task-handoff-scroll-viewport] > div) { width: 100%; table-layout: fixed; }
.entry:hover, .entry:focus-visible { background: var(--surface-hover); outline-offset: -2px; }
.entry svg { margin-top: 2px; color: var(--text-muted); }
.entry svg[data-level="error"] { color: hsl(var(--destructive)); }
.entry svg[data-level="success"] { color: var(--status-success-fg, var(--brand-accent)); }
.entry svg[data-level="warning"] { color: var(--status-warning-fg, var(--brand-accent)); }
.content { display: grid; gap: 4px; overflow-wrap: anywhere; min-width: 0; }
.message { white-space: pre-wrap; }
.meta { color: var(--text-muted); font-size: 12px; justify-content: space-between; flex-wrap: wrap; }
</style>

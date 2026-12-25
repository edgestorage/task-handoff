<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch, watchEffect } from "vue";
import { useElementBounding, useWindowSize } from "@vueuse/core";
import { ToastProvider, ToastRoot, ToastViewport } from "reka-ui";
import { useI18n } from "vue-i18n";
import { Bell, BellOff, CheckCheck, MoreHorizontal, Settings2, ArrowLeft, RefreshCw, X } from "@lucide/vue";
import { Button } from "../../../components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "../../../components/ui/dropdown-menu";
import { Popover, PopoverAnchor, PopoverContent, PopoverTrigger } from "../../../components/ui/popover";
import { ScrollArea } from "../../../components/ui/scroll-area";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "../../../components/ui/tooltip";
import { notificationBounds, visibleToastBounds } from "../../../components/ui/sonner/toastRegion";
import NotificationSettings, { type NotificationPreferences } from "./NotificationSettings.vue";
import NotificationRow from "./NotificationRow.vue";
import type { CenterItem, useNotificationCenter } from "./useNotificationCenter";

const props = defineProps<{
  center: ReturnType<typeof useNotificationCenter>;
  preferences?: NotificationPreferences;
  sources: { id: string; name: string }[];
}>();
const emit = defineEmits<{ open: [item: CenterItem]; retry: [] }>();
const { t, locale } = useI18n();
const settings = ref(false);
const bannerMenu = ref<string>();
function bannerKey(item: CenterItem) {
  return JSON.stringify([item.nodeId, item.instanceId, item.id]);
}
function disableBanners() {
  if (props.preferences) props.preferences.bannersEnabled.value = false;
}
watch(() => props.preferences, (preferences) => { if (!preferences) settings.value = false; });
const stack = ref<HTMLElement>();
const panel = ref<HTMLElement>();
const { height } = useWindowSize();
const stackTop = computed(() => Math.max(68, ...visibleToastBounds.value.map((bounds) => bounds.bottom + 10)));
const stackLimit = computed(() => Math.max(1, Math.floor((height.value - stackTop.value - 8) / 118)));
watch(() => [props.center.banners.value, stackLimit.value] as const, ([banners, limit]) => {
  if (!banners.some(item => bannerKey(item) === bannerMenu.value)) bannerMenu.value = undefined;
  for (const item of banners.slice(0, -limit)) props.center.dismiss(item);
});
const bounds = useElementBounding(computed(() => props.center.expanded.value ? panel.value : stack.value));
watch(stackTop, () => bounds.update(), { flush: "post" });
watchEffect(() => {
  notificationBounds.value = bounds.height.value ? [{ top: bounds.top.value, bottom: bounds.bottom.value,
    left: bounds.left.value, right: bounds.right.value, height: bounds.height.value }] : [];
});
onBeforeUnmount(() => { notificationBounds.value = []; });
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
  if (props.center.expanded.value) toggle(false);
  else props.center.dismiss(item);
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
      <ToastRoot v-for="item in center.banners.value" :key="bannerKey(item)" :open="true"
        :duration="bannerMenu === bannerKey(item) ? Infinity : undefined"
        type="background" class="notification-banner" @update:open="value => { if (!value && bannerMenu !== bannerKey(item)) center.dismiss(item); }">
        <NotificationRow banner :item="item" :source="sourceNames.get(item.instanceId) || item.instanceId" @open="open(item)" />
        <div class="banner-actions">
          <DropdownMenu v-if="preferences" :modal="false" :open="bannerMenu === bannerKey(item)"
            @update:open="value => { bannerMenu = value ? bannerKey(item) : undefined; }">
            <DropdownMenuTrigger as-child>
              <Button variant="ghost" size="icon" :aria-label="t('navigation.notifications.bannerActions')" :title="t('navigation.notifications.bannerActions')">
                <MoreHorizontal />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" :collision-padding="8">
              <DropdownMenuItem @select="disableBanners">
                <BellOff class="mr-2 size-4" />{{ t('navigation.notifications.disableBanners') }}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
          <Button variant="ghost" size="icon" class="dismiss" :aria-label="t('common.actions.close')" :title="t('common.actions.close')" @click="center.dismiss(item)"><X /></Button>
        </div>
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
    <PopoverContent class="w-[min(390px,var(--reka-popover-content-available-width))] overflow-hidden rounded-[8px] p-0" align="end" :collision-padding="12" :side-offset="8" :aria-label="label"
      @open-auto-focus.prevent>
      <div ref="panel" class="notification-panel">
      <header>
        <Button v-if="settings" size="icon" variant="ghost" :title="t('navigation.notifications.title')" :aria-label="t('navigation.notifications.title')" @click="settings = false"><ArrowLeft /></Button>
        <h2>{{ t(settings ? 'navigation.notifications.settings' : 'navigation.notifications.title') }}</h2>
        <Button v-if="!settings" class="read-all" variant="ghost" size="sm" :disabled="!center.unread.value || center.loading.value" @click="center.readAll()">
          <CheckCheck aria-hidden="true" />{{ t('navigation.notifications.readAll') }}
        </Button>
        <Button v-if="!settings && preferences" size="icon" variant="ghost" :title="t('navigation.notifications.settings')" :aria-label="t('navigation.notifications.settings')" @click="settings = true"><Settings2 /></Button>
        <Button size="icon" variant="ghost" :title="t('common.actions.close')" :aria-label="t('common.actions.close')" @click="toggle(false)"><X /></Button>
      </header>
      <ScrollArea class="notification-scroll" :horizontal="false">
        <NotificationSettings v-if="settings && preferences" v-bind="preferences" />
        <template v-else>
          <p v-if="center.readAllFailed.value && center.unread.value" class="notice" role="alert">{{ t('navigation.notifications.readAllFailed') }}</p>
          <div v-if="center.failed.value || center.partial.value" class="notice" role="alert">
            {{ t('navigation.notifications.failed') }}
            <Button variant="ghost" size="sm" :disabled="center.loading.value" @click="emit('retry')"><RefreshCw />{{ t('navigation.notifications.retry') }}</Button>
          </div>
          <p v-else-if="!center.items.value.length" class="status" role="status">{{ t(center.loading.value ? 'navigation.notifications.loading' : 'navigation.notifications.empty') }}</p>
          <ul v-if="center.items.value.length" class="notification-list">
            <li v-for="item in center.items.value" :key="JSON.stringify([item.nodeId, item.instanceId, item.id])" class="notification-row">
              <NotificationRow :item="item" :source="sourceNames.get(item.instanceId) || item.instanceId" :timestamp="timestamp(item.createdAt)"
                :full-time="time.full.format(new Date(item.createdAt))" @open="open(item)" />
            </li>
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
.notification-stack :deep(.notification-banner:is(:hover, :focus-within)) { background: var(--surface-hover); }
.banner-actions { display: flex; gap: 2px; margin: 6px 6px 0 0; }
.banner-actions button { width: 24px; height: 24px; border-radius: var(--control-plane-menu-item-radius); color: var(--text-muted); }
.banner-actions button:hover, .banner-actions button[data-state="open"] { color: var(--text-strong); background: var(--surface-active); }
.notification-stack :deep(.notification-banner[data-swipe="move"]) { transform: translateX(var(--reka-toast-swipe-move-x)); }
@media (prefers-reduced-motion: no-preference) {
  .notification-stack :deep(.notification-banner[data-state="open"]) { animation: notification-arrive 200ms ease-out; }
  @keyframes notification-arrive { from { opacity: 0; transform: translateX(calc(100% + 18px)); } }
}
.count { position: absolute; top: -2px; right: -3px; min-width: 15px; padding: 0 4px; border-radius: 10px; line-height: 15px; font-size: 10px; background: hsl(var(--primary)); color: hsl(var(--primary-foreground)); }
header, .status, .notice { display: flex; align-items: center; gap: 8px; }
header { flex: none; padding: 4px 6px 4px 12px; gap: 4px; border-bottom: 1px solid var(--line); }
h2 { flex: 1; min-width: 0; font-weight: 500; overflow-wrap: anywhere; }
header button { color: var(--text-muted); }
header button:hover { color: var(--text-strong); }
header button:not(.read-all) { width: 28px; height: 28px; }
.read-all { height: 28px; padding: 0 6px; gap: 4px; font-size: 12px; font-weight: 400; }
.notification-scroll { min-height: 0; max-height: min(440px, calc(var(--reka-popover-content-available-height) - 48px)); }
.notification-scroll :deep([data-task-handoff-scroll-viewport]) { max-height: inherit; }
.status { padding: 20px 12px; justify-content: center; color: var(--text-muted); }
.notice { justify-content: space-between; padding: 4px 12px; min-height: 32px; border-bottom: 1px solid var(--line); color: var(--text-muted); font-size: 12px; line-height: 18px; overflow-wrap: anywhere; }
.notice button { flex: none; height: 24px; padding: 0 6px; gap: 4px; font-weight: 400; }
.notification-scroll :deep([data-task-handoff-scroll-viewport] > div) { width: 100%; table-layout: fixed; }
.notification-list { padding: 4px; }
.notification-row + .notification-row { border-top: 1px solid var(--line); }
</style>

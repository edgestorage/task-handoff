<template>
  <Popover v-model:open="downloadsOpen">
    <PopoverAnchor as-child>
      <div class="browser-tools">
        <PopoverTrigger v-if="active.length || unreadRevision" as-child>
          <Button variant="ghost" size="icon" class="download-trigger" :title="labels.title" :aria-label="labels.title">
            <template v-if="active.length">
              <span class="download-ring" :class="{ unknown: progress === null }" :style="{ '--progress': `${progress ?? 28}%` }" />
              <ArrowDown :size="15" />
            </template>
            <Download v-else :size="15" />
          </Button>
        </PopoverTrigger>
        <DropdownMenu v-model:open="moreOpen" :modal="false">
          <DropdownMenuTrigger as-child>
            <Button variant="ghost" size="icon" :title="labels.more" :aria-label="labels.more">
              <Ellipsis :size="16" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" :side-offset="6" :collision-padding="10" class="browser-more-menu" @close-auto-focus="onMenuClose">
            <DropdownMenuItem v-if="bridge" :disabled="!context" @select="downloadsOpen = true">
              <Download :size="15" />{{ labels.title }}
            </DropdownMenuItem>
            <DropdownMenuItem :disabled="deviceDisabled" @select="emit('toggleDevice')">
              <MonitorSmartphone :size="15" />{{ t(deviceMode ? 'sessions.browser.exitDeviceMode' : 'sessions.browser.deviceMode') }}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </PopoverAnchor>
    <PopoverContent class="browser-downloads p-0" align="end" :side-offset="6" :collision-padding="10" :aria-label="labels.title">
      <header>
        <strong>{{ labels.title }}</strong>
        <Button variant="ghost" size="icon" :title="labels.folder" :aria-label="labels.folder" @click="act('folder')"><FolderOpen :size="16" /></Button>
      </header>
      <p v-if="loadFailed" role="alert">{{ t('sessions.browserDownloads.loadFailed') }}</p>
      <p v-else-if="!items.length" role="status">{{ t('sessions.browserDownloads.empty') }}</p>
      <ScrollArea v-else class="download-scroll" :horizontal="false">
        <ul>
          <li v-for="item in rows" :key="item.guid">
            <span class="download-file" aria-hidden="true">
              <FileSpreadsheet v-if="/\.(csv|xlsx?|ods)$/i.test(item.filename)" :size="17" class="spreadsheet" />
              <File v-else :size="17" />
            </span>
            <div class="download-copy">
              <span :title="item.filename" dir="auto">{{ item.filename }}</span>
              <small :title="item.detail">{{ item.detail }}</small>
              <Progress v-if="item.active" class="download-progress" :model-value="item.percent" :aria-label="item.filename" />
            </div>
            <div class="download-actions">
              <Button v-if="item.active || item.state === 'completed'" variant="ghost" size="icon" :title="item.folderLabel" :aria-label="item.folderLabel" @click="act('reveal', item.guid)">
                <FolderOpen :size="15" />
              </Button>
              <template v-if="item.active">
                <Button variant="ghost" size="icon" :title="item.toggleLabel" :aria-label="item.toggleLabel" @click="act(item.toggle, item.guid)">
                  <CirclePlay v-if="item.state === 'paused'" :size="15" /><CirclePause v-else :size="15" />
                </Button>
                <Button variant="ghost" size="icon" :title="labels.cancel" :aria-label="labels.cancel" @click="act('cancel', item.guid)"><X :size="15" /></Button>
              </template>
            </div>
          </li>
        </ul>
      </ScrollArea>
    </PopoverContent>
  </Popover>
</template>

<script setup lang="ts">
import { computed, ref, shallowRef, watch } from "vue";
import { useI18n } from "vue-i18n";
import { ArrowDown, CirclePause, CirclePlay, Download, Ellipsis, File, FileSpreadsheet, FolderOpen, MonitorSmartphone, X } from "@lucide/vue";
import { Button } from "../../../components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "../../../components/ui/dropdown-menu";
import { Popover, PopoverAnchor, PopoverContent, PopoverTrigger } from "../../../components/ui/popover";
import { Progress } from "../../../components/ui/progress";
import { ScrollArea } from "../../../components/ui/scroll-area";
import { useControlPlaneLocale } from "../../../i18n/index.ts";
import { formatBytes } from "../../../i18n/presentation.ts";
import { desktopBrowserDownloads, type BrowserDownload, type BrowserDownloadAction, type BrowserDownloadChange } from "../../../lib/desktopBridge";
import { showControlPlaneToast } from "../useControlPlaneToasts";

const props = defineProps<{
  context?: { contextId: string; partition: string };
  inactive?: boolean;
  deviceMode: boolean;
  deviceDisabled: boolean;
}>();
const emit = defineEmits<{ toggleDevice: [] }>();
const { t } = useI18n();
const { locale } = useControlPlaneLocale();
const labels = computed(() => ({
  title: t("sessions.browserDownloads.title"), more: t("sessions.browserDownloads.more"),
  folder: t("sessions.browserDownloads.folder"), cancel: t("sessions.browserDownloads.cancel"),
}));
const bridge = desktopBrowserDownloads();
const moreOpen = ref(false);
const downloadsOpen = ref(false);
const unreadRevision = ref(0);
const loadFailed = ref(false);
const items = shallowRef<BrowserDownload[]>([]);
const isActive = (item: BrowserDownload) => item.state === "progressing" || item.state === "paused";
const active = computed(() => items.value.filter(isActive));
function percent(downloads: BrowserDownload[]) {
  if (!downloads.length || downloads.some(item => !item.totalBytes)) return null;
  const total = downloads.reduce((sum, item) => sum + item.totalBytes, 0);
  return Math.min(100, downloads.reduce((sum, item) => sum + item.receivedBytes, 0) * 100 / total);
}
const progress = computed(() => percent(active.value));
const rows = computed(() => [...active.value, ...items.value.filter(item => !isActive(item))].map(item => {
  const toggle: "resume" | "pause" = item.state === "paused" ? "resume" : "pause";
  return {
    ...item, active: isActive(item), percent: percent([item]), detail: describe(item), toggle,
    folderLabel: t(item.state === "completed" ? "sessions.browserDownloads.reveal" : "sessions.browserDownloads.destination"),
    toggleLabel: t(toggle === "pause" ? "sessions.browserDownloads.pause" : "sessions.browserDownloads.resume"),
  };
}));

function describe(item: BrowserDownload) {
  const bytes = (value: number) => formatBytes(value, locale.value);
  const parts = [item.state === "progressing"
    ? t("sessions.browserDownloads.speed", { speed: bytes(item.bytesPerSecond) })
    : t(`sessions.browserDownloads.${item.state}`)];
  const received = bytes(item.receivedBytes);
  parts.push(isActive(item) && item.totalBytes ? `${received} / ${bytes(item.totalBytes)}` : received);
  if (item.bytesPerSecond && item.totalBytes > item.receivedBytes) {
    parts.push(t("sessions.browserDownloads.remaining", { seconds: Math.ceil((item.totalBytes - item.receivedBytes) / item.bytesPerSecond) }));
  }
  return parts.join(" · ");
}

function onMenuClose(event: Event) {
  if (downloadsOpen.value) event.preventDefault();
}

async function act(action: BrowserDownloadAction, guid?: string) {
  if (!props.context || !bridge) return;
  const ok = await bridge.act(props.context.contextId, action, guid).catch(() => false);
  if (!ok) showControlPlaneToast(t("sessions.browserDownloads.failed"), "error");
}

watch([downloadsOpen, unreadRevision], async ([open, unread]) => {
  if (!open || !unread || !props.context || !bridge || loadFailed.value) return;
  const ok = await bridge.act(props.context.contextId, "markRead", unread).catch(() => false);
  if (!ok) showControlPlaneToast(t("sessions.browserDownloads.failed"), "error");
}, { flush: "post" });

watch(() => props.inactive ? undefined : props.context, (context, _, onCleanup) => {
  moreOpen.value = downloadsOpen.value = loadFailed.value = false;
  unreadRevision.value = 0;
  items.value = [];
  if (!context || !bridge) return;
  let disposed = false;
  let revision = -1;
  let syncing = false;
  const pending: BrowserDownloadChange[] = [];
  function receive(change: BrowserDownloadChange) {
    if (disposed || change.revision <= revision) return;
    if (syncing) { pending.push(change); return; }
    if (change.revision !== revision + 1) { void restore(); return; }
    revision = change.revision;
    unreadRevision.value = change.unreadRevision ?? 0;
    const { item } = change;
    if (!item) return;
    const next = items.value.filter(entry => entry.guid !== change.removedGuid);
    const index = next.findIndex(entry => entry.guid === item.guid);
    if (index < 0) next.unshift(item);
    else next[index] = item;
    items.value = next;
  }
  async function restore() {
    syncing = true;
    const snapshot = await bridge!.list(context!.contextId).catch(() => undefined);
    if (disposed) return;
    syncing = false;
    loadFailed.value = !snapshot;
    if (!snapshot) { pending.length = 0; return; }
    items.value = snapshot.items;
    revision = snapshot.revision;
    unreadRevision.value = snapshot.unreadRevision ?? 0;
    for (const change of pending.splice(0)) receive(change);
  }
  const unsubscribe = bridge.subscribe(context.partition, receive);
  onCleanup(() => { disposed = true; unsubscribe(); });
  void restore();
}, { immediate: true });
</script>

<style scoped>
.browser-tools, .download-actions { display: flex; align-items: center; gap: 2px; }
.browser-tools button, .browser-downloads button { width: 30px; height: 30px; flex: none; padding: 0; }
.browser-tools button[data-state="open"] { background: var(--surface-hover); }
.download-trigger { position: relative; color: var(--brand-accent); }
.download-trigger[data-state="open"]::after { position: absolute; bottom: 0; width: 12px; height: 2px; border-radius: 2px; background: currentColor; content: ""; }
.download-ring { position: absolute; width: 21px; height: 21px; border-radius: 50%; background: conic-gradient(currentColor var(--progress), var(--brand-accent-soft) 0); mask: radial-gradient(closest-side, transparent 78%, black 82%); }
:global(.browser-more-menu) { min-width: 0; width: min(190px, var(--reka-dropdown-menu-content-available-width)); max-height: var(--reka-dropdown-menu-content-available-height); }
.browser-more-menu [role="menuitem"] { gap: 8px; }
:global(.browser-downloads) { display: flex; flex-direction: column; width: min(370px, var(--reka-popover-content-available-width)); max-height: var(--reka-popover-content-available-height); overflow: hidden; border-radius: 8px; color: var(--text); }
.browser-downloads header { display: flex; flex: none; align-items: center; justify-content: space-between; padding: 5px 8px 2px 14px; }
.browser-downloads strong { font-size: 14px; font-weight: 500; }
.browser-downloads button, .browser-downloads p, .download-copy small { color: var(--text-muted); }
.browser-downloads button:hover { color: var(--text); }
.browser-downloads p { padding: 12px 14px 18px; text-align: center; font-size: 13px; }
.download-scroll { min-height: 0; }
.download-scroll :deep([data-task-handoff-scroll-viewport]) { max-height: min(380px, calc(var(--reka-popover-content-available-height) - 40px)); }
.download-scroll ul { margin: 0; padding: 0 6px 5px 14px; }
.download-scroll li { display: grid; grid-template-columns: 32px minmax(0, 1fr) auto; gap: 10px; align-items: center; padding: 8px 0; }
.download-file { display: grid; place-items: center; height: 32px; border-radius: 8px; background: var(--surface-hover); color: var(--text-muted); }
.spreadsheet { color: var(--status-success); }
.download-copy { display: grid; grid-template-columns: minmax(0, 1fr); gap: 2px; font-size: 13px; }
.download-copy span, .download-copy small { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.download-copy small { font-size: 12px; font-variant-numeric: tabular-nums; }
.download-progress { height: 4px; background: var(--line); }
.download-progress :deep(> div) { background: var(--brand-accent); border-radius: inherit; }
.download-progress[data-state="indeterminate"] :deep(> div) { width: 35%; translate: 100% 0; }
@media (prefers-reduced-motion: no-preference) {
  .download-ring.unknown { animation: download-spin 1.4s linear infinite; }
  .download-progress[data-state="indeterminate"] :deep(> div) { animation: download-sweep 1.4s ease-in-out infinite alternate; }
}
@keyframes download-spin { to { rotate: 360deg; } }
@keyframes download-sweep { from { translate: 100% 0; } to { translate: 285% 0; } }
</style>

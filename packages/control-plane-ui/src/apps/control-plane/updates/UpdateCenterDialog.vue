<template>
  <Dialog :open="open" @update:open="emit('update:open', $event)">
    <DialogContent class="update-center flex min-w-0 flex-col gap-0 overflow-hidden p-0" :style="{ maxHeight: 'min(640px, calc(100dvh - 24px))' }" @close-auto-focus="restoreFocus">
      <header class="center-header">
        <div class="center-heading">
          <DialogTitle class="center-title">{{ t('settings.updateCenter.title') }}</DialogTitle>
          <DialogDescription class="center-description">{{ summaryText }}</DialogDescription>
        </div>
        <div class="header-actions">
          <Button variant="outline" size="sm" :disabled="checking || !canCheck" @click="emit('check')">
            <RefreshCw :size="14" :class="{ spin: checking }" aria-hidden="true" />{{ t(checking ? 'settings.appearance.checking' : 'settings.updateCenter.checkAll') }}
          </Button>
          <DialogClose as-child>
            <Button variant="ghost" size="icon-sm" :aria-label="t('common.actions.close')"><X :size="16" aria-hidden="true" /></Button>
          </DialogClose>
        </div>
      </header>
      <div class="center-toolbar">
        <ToggleGroup type="single" :model-value="filter" class="center-filters" :aria-label="t('settings.updateCenter.filterLabel')" @update:model-value="setFilter">
          <ToggleGroupItem v-for="value in filters" :key="value" :value="value" class="center-filter">{{ t(`settings.updateCenter.filters.${value}`) }}</ToggleGroupItem>
        </ToggleGroup>
      </div>
      <ScrollArea :key="filter" class="center-list" :horizontal="false" :aria-busy="loading || syncing">
        <div class="center-list-content">
          <div v-if="syncing && supported !== false" role="status" class="center-notice">
            <LoaderCircle :size="14" class="spin" aria-hidden="true" />{{ t('settings.updateCenter.syncing') }}
          </div>
          <p v-if="supported === false" class="center-notice">{{ t('settings.updateCenter.unsupported') }}</p>
          <div v-if="error" class="center-notice center-error" role="alert">
            <span>{{ error }}</span>
            <Button v-if="syncing && supported !== false" variant="outline" size="sm" @click="emit('retry')">{{ t('settings.updateCenter.retrySync') }}</Button>
          </div>
          <section v-for="group in groups" :key="group.id" class="center-group" :aria-label="t(`settings.updateCenter.groups.${group.id}`)">
            <h3 class="group-title"><component :is="groupIcons[group.id]" :class="{ spin: group.id === 'active' }" :size="14" aria-hidden="true" />{{ t(`settings.updateCenter.groups.${group.id}`) }}</h3>
            <div v-for="bucket in group.buckets" :key="bucket.id" class="center-bucket">
              <h4 v-if="bucket.owner" class="bucket-title">{{ bucket.owner }}</h4>
              <div class="bucket-rows">
                <UpdateCenterRow
                  v-if="bucket.desktop && desktopState"
                  :ref="(element) => rememberRow(desktopTargetId, element)"
                  :name="t('settings.appearance.desktopProduct')"
                  :current-version="desktopState.currentVersion"
                  :available-version="desktopState.availableVersion"
                  :status="local.percent === undefined ? t(`settings.updateCenter.desktop.${desktopState.phase}`) : t('settings.updateCenter.downloadingPercent', { percent: local.percent })"
                  :tone="desktopTone"
                  :percent="local.percent"
                  :message="rowErrors.get(desktopTargetId) || desktopState.error?.message"
                >
                  <template v-if="local.available || local.ready" #action>
                    <Button size="sm" :disabled="pending.has(desktopTargetId)" @click="runDesktopAction">
                      <LoaderCircle v-if="pending.has(desktopTargetId)" :size="14" class="spin" aria-hidden="true" />
                      <Download v-else :size="14" aria-hidden="true" />
                      {{ t(local.ready ? 'settings.appearance.restartInstall' : 'settings.appearance.download') }}
                    </Button>
                  </template>
                </UpdateCenterRow>
                <UpdateCenterRow
                  v-for="target in bucket.targets" :key="target.id"
                  :ref="(element) => rememberRow(target.id, element)"
                  :name="target.name"
                  :owner="group.id === 'active' ? target.owner : undefined"
                  :current-version="target.currentVersion"
                  :available-version="target.availableVersion"
                  :status="updateStatusLabel(t, target)"
                  :tone="rowErrors.has(target.id) ? 'error' : updateTargetTone(target)"
                  :percent="target.task?.state === 'active' ? target.task.percent : undefined"
                  :message="rowErrors.get(target.id) || target.task?.message"
                >
                  <template v-if="canApplyUpdate(target)" #action>
                    <Button size="sm" :disabled="syncing || pending.has(target.id)" :aria-label="t('settings.updateCenter.updateTarget', { name: target.name, owner: target.owner || target.name })" @click="prepareUpdate(target)">
                      <LoaderCircle v-if="pending.has(target.id)" :size="14" class="spin" aria-hidden="true" />
                      <Download v-else :size="14" aria-hidden="true" />
                      {{ t(pending.has(target.id) ? 'settings.updateCenter.preparing' : 'common.actions.update') }}
                    </Button>
                  </template>
                </UpdateCenterRow>
              </div>
            </div>
          </section>
          <div v-if="!loading && !syncing && !groups.length && !error && supported !== false" class="center-empty" role="status">
            <PackageCheck :size="24" aria-hidden="true" />
            <p>{{ t(filter === 'all' ? 'settings.updateCenter.empty' : hasMore ? 'settings.updateCenter.noLoadedMatches' : 'settings.updateCenter.noMatches') }}</p>
            <Button v-if="filter !== 'all'" variant="outline" size="sm" @click="filter = 'all'">{{ t('settings.updateCenter.showAll') }}</Button>
          </div>
        </div>
      </ScrollArea>
      <footer class="center-footer">
        <span role="status">{{ t(loading ? 'settings.updateCenter.loading' : 'settings.updateCenter.loadedCount', { count: targets.length + Number(Boolean(desktopState)) }) }}</span>
        <Button v-if="hasMore" variant="ghost" size="sm" :disabled="loading || syncing" @click="emit('more')">{{ t('settings.updateCenter.more') }}</Button>
      </footer>
    </DialogContent>
    <AlertDialog :open="Boolean(confirmation)" @update:open="(value) => { if (!value) confirmation = undefined; }">
      <AlertDialogContent class="update-confirm grid-rows-[auto_minmax(0,1fr)_auto] overflow-hidden" @close-auto-focus="restoreConfirmationFocus">
        <AlertDialogHeader>
          <AlertDialogTitle>{{ t('settings.updateCenter.confirmTitle') }}</AlertDialogTitle>
        </AlertDialogHeader>
        <ScrollArea class="confirm-body" :horizontal="false">
          <AlertDialogDescription class="confirm-description">{{ confirmation?.message }}</AlertDialogDescription>
        </ScrollArea>
        <AlertDialogFooter>
          <AlertDialogCancel>{{ t('common.actions.cancel') }}</AlertDialogCancel>
          <Button size="sm" @click="confirmUpdate">{{ t('settings.updateCenter.confirmInstall') }}</Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  </Dialog>
</template>

<script setup lang="ts">
import { computed, nextTick, reactive, ref, watch, type ComponentPublicInstance } from "vue";
import { useI18n } from "vue-i18n";
import { AppWindow, Download, Laptop, LoaderCircle, PackageCheck, RefreshCw, Server, X } from "@lucide/vue";
import { NodeIcon } from "../../../components/nodeIcon";
import type { UpdateCenterSummary, UpdateCenterTarget } from "@task-handoff/protocol/update-center";
import { checkNodeUpdate, applyNodeUpdate, updateInstanceApp } from "../../../api/queries";
import { translateApiError } from "../../../i18n/apiError";
import { createBrowserUuid } from "../../../lib/random-id";
import { Button } from "../../../components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogTitle } from "../../../components/ui/dialog";
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "../../../components/ui/alert-dialog";
import { ScrollArea } from "../../../components/ui/scroll-area";
import { ToggleGroup, ToggleGroupItem } from "../../../components/ui/toggle-group";
import type { useDesktopUpdates } from "../settings/useDesktopUpdates";
import { canApplyUpdate, desktopTargetId, desktopUpdateStatus, groupUpdateTargets, isUpdateSelectionCurrent, updateIndicator, updateStatusLabel, updateTargetTone, type UpdateFilter, type UpdateTone } from "./updateCenterPresentation";
import UpdateCenterRow from "./UpdateCenterRow.vue";

const props = defineProps<{
  open: boolean;
  supported?: boolean;
  targets: UpdateCenterTarget[];
  summary?: UpdateCenterSummary;
  desktop: ReturnType<typeof useDesktopUpdates>;
  syncing: boolean;
  checking: boolean;
  canCheck: boolean;
  loading: boolean;
  hasMore: boolean;
  focusId?: string;
  error?: string;
  returnFocus: () => void;
}>();
const emit = defineEmits<{ "update:open": [boolean]; check: []; more: []; retry: [] }>();
const { t } = useI18n();
const desktopState = computed(() => props.desktop.state.value);
const local = computed(() => desktopUpdateStatus(desktopState.value));
const pending = reactive(new Set<string>());
const rowErrors = reactive(new Map<string, string>());
const rows = new Map<string, HTMLElement>();
const groupIcons = { active: LoaderCircle, desktop: Laptop, server: Server, node: NodeIcon, app: AppWindow };
const filters: UpdateFilter[] = ["updates", "attention", "all"];
const filter = ref<UpdateFilter>("all");
type Confirmation = { target: UpdateCenterTarget; message: string; check?: Awaited<ReturnType<typeof checkNodeUpdate>> };
const confirmation = ref<Confirmation>();
let confirmationFocusId: string | undefined;
let viewGeneration = 0;

const summaryText = computed(() => {
  const { active, available } = updateIndicator(props.summary, desktopState.value);
  return [available && t('settings.updateCenter.availableCount', { count: available }), active && t('settings.updateCenter.activeCount', { count: active })]
    .filter(Boolean).join(' · ') || t('settings.updateCenter.description');
});
const desktopTone = computed<UpdateTone>(() => local.value.active ? "active"
  : local.value.available || local.value.ready ? "available"
  : desktopState.value?.phase === "error" ? "error"
  : desktopState.value?.phase === "up-to-date" ? "success" : "neutral");
const groups = computed(() => {
  const result: { id: keyof typeof groupIcons; buckets: { id: string; owner?: string; desktop?: boolean; targets: UpdateCenterTarget[] }[] }[] = groupUpdateTargets(props.targets, filter.value);
  const showDesktop = desktopState.value && (filter.value === "all"
    || (filter.value === "updates" && (local.value.active || local.value.available || local.value.ready))
    || (filter.value === "attention" && desktopTone.value === "error"));
  if (showDesktop) {
    const bucket = { id: desktopTargetId, desktop: true, targets: [] };
    const active = result.find((group) => group.id === "active");
    if (local.value.active && active) active.buckets.unshift(bucket);
    else result.splice(active ? 1 : 0, 0, { id: local.value.active ? "active" : "desktop", buckets: [bucket] });
  }
  return result;
});

function setFilter(value: unknown) {
  if (value === "all" || value === "updates" || value === "attention") filter.value = value;
}

function rememberRow(id: string, element: Element | ComponentPublicInstance | null) {
  const row = element && "$el" in element ? element.$el : element;
  if (row instanceof HTMLElement) rows.set(id, row);
  else rows.delete(id);
}

watch(() => props.open, (open) => {
  viewGeneration++;
  if (open) {
    rowErrors.clear();
    const { active, available } = updateIndicator(props.summary, desktopState.value);
    filter.value = props.focusId || !(active || available) ? "all" : "updates";
  }
  else confirmation.value = undefined;
}, { flush: "sync", immediate: true });
let focusedId: string | undefined;
watch(() => [props.open, props.focusId, props.targets, desktopState.value] as const, async ([open, id]) => {
  if (!open) { focusedId = undefined; return; }
  if (!id || id === focusedId) return;
  filter.value = "all";
  await nextTick();
  const row = rows.get(id);
  if (props.open && props.focusId === id && row) {
    focusedId = id;
    row.focus({ preventScroll: true });
    row.scrollIntoView?.({ block: "nearest" });
  }
}, { flush: "post" });

function restoreFocus(event: Event) {
  event.preventDefault();
  props.returnFocus();
}

function restoreConfirmationFocus(event: Event) {
  event.preventDefault();
  if (!props.open || !confirmationFocusId) return;
  const row = rows.get(confirmationFocusId);
  (row?.querySelector<HTMLElement>('button:not(:disabled)') ?? row)?.focus({ preventScroll: true });
}

async function run(id: string, action: () => Promise<unknown>) {
  if (pending.has(id)) return;
  const generation = viewGeneration;
  pending.add(id);
  rowErrors.delete(id);
  try { await action(); }
  catch (error) { if (props.open && generation === viewGeneration) rowErrors.set(id, translateApiError(error, t)); }
  finally { pending.delete(id); }
}

function runDesktopAction() {
  return run(desktopTargetId, local.value.ready ? props.desktop.install : props.desktop.download);
}

function selectionCurrent(target: UpdateCenterTarget) {
  return props.open && !props.syncing && isUpdateSelectionCurrent(target, props.targets.find(({ id }) => id === target.id));
}

function showConfirmation(target: UpdateCenterTarget, message: string, check?: Confirmation["check"]) {
  if (!selectionCurrent(target)) {
    if (props.open) rowErrors.set(target.id, t('settings.updateCenter.preflightChanged'));
    return;
  }
  confirmationFocusId = target.id;
  confirmation.value = { target, message, check };
}

function prepareUpdate(target: UpdateCenterTarget) {
  if (!selectionCurrent(target)) return;
  const generation = viewGeneration;
  return run(target.id, async () => {
    if (target.instanceId && target.appId) {
      showConfirmation(target, t('settings.updateCenter.confirmApp', { name: target.name, owner: target.owner || target.instanceId, version: target.availableVersion ?? "" }));
      return;
    }
    if (!target.channel) return;
    const check = await checkNodeUpdate(target.nodeId, target.channel);
    if (generation !== viewGeneration) return;
    if (!selectionCurrent(target) || !check.supported || !check.updateAvailable || !check.preflightToken
      || check.currentVersion !== target.currentVersion || check.availableVersion !== target.availableVersion || check.channel !== target.channel) {
      if (props.open) rowErrors.set(target.id, t('settings.updateCenter.preflightChanged'));
      return;
    }
    showConfirmation(target, t(target.kind === 'server' ? 'settings.nodeDetail.updateServerConfirm' : 'settings.nodeDetail.updateNodeAgentConfirm', {
      name: target.name, current: check.currentVersion || t('settings.appearance.unknown'), available: check.availableVersion,
      restarting: check.impact.restartInstanceCount, active: check.impact.activeInstanceCount, stopped: check.impact.stoppedInstanceCount,
    }), check);
  });
}

function confirmUpdate() {
  const selected = confirmation.value;
  confirmation.value = undefined;
  if (!selected) return;
  const { target, check } = selected;
  if (!selectionCurrent(target)) {
    rowErrors.set(target.id, t('settings.updateCenter.preflightChanged'));
    return;
  }
  return run(target.id, async () => {
    if (target.instanceId && target.appId) {
      await updateInstanceApp(target.instanceId, target.appId, createBrowserUuid());
    } else if (check?.supported && check.updateAvailable && check.preflightToken) {
      await applyNodeUpdate(target.nodeId, { channel: check.channel, targetVersion: check.availableVersion, preflightToken: check.preflightToken });
    }
  });
}
</script>

<style scoped>
:global([role="dialog"].update-center) { width: min(680px, calc(100% - 24px)); max-width: none; border-radius: 8px; }
.center-header { flex: none; display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 16px 18px 12px; }
.header-actions { display: flex; flex: none; align-items: center; gap: 6px; }
.center-heading { display: grid; gap: 2px; min-width: 0; }
.center-title { font-size: 16px; font-weight: 500; line-height: 1.4; letter-spacing: 0; }
.center-description { font-size: 12px; line-height: 1.5; }
.center-toolbar { flex: none; display: flex; padding: 0 18px 10px; border-bottom: 1px solid var(--line); }
.center-toolbar :deep(.center-filters) { height: 36px; min-height: 36px; gap: 1px; padding: 2px; border: 1px solid var(--line); border-radius: 7px; background: var(--surface-raised); }
.center-toolbar :deep(.center-filter) { height: 30px; min-height: 30px; min-width: 0; padding: 0 10px; font-size: 12px; font-weight: 500; border-radius: 5px; color: var(--text-muted); }
.center-toolbar :deep(.center-filter:not([data-state="on"]):hover) { background: var(--surface-hover); color: var(--text-strong); }
.center-toolbar :deep(.center-filter[data-state="on"]) { background: var(--surface-active); color: var(--text-strong); box-shadow: none; }
.center-list { display: grid; grid-template: minmax(0, 1fr) / minmax(0, 1fr); min-height: 0; min-width: 0; }
.center-list :deep([data-task-handoff-scroll-viewport]) { min-height: 0; height: auto; overscroll-behavior: contain; }
.center-list :deep([data-task-handoff-scroll-viewport] > div) { display: block !important; }
.center-list-content { padding: 4px 18px 10px; }
.center-group + .center-group { border-top: 1px solid var(--line); }
.group-title { display: flex; align-items: center; gap: 7px; margin: 0; padding: 11px 0 4px; color: var(--text-muted); font-size: 12px; font-weight: 500; }
.bucket-title { margin: 6px 0 0; padding: 4px 8px; border-radius: 4px; background: var(--surface-raised); color: var(--text-muted); font-size: 12px; font-weight: 400; overflow-wrap: anywhere; }
.center-notice { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; margin: 8px 0; padding: 10px 12px; border-radius: 6px; background: hsl(var(--muted)); color: hsl(var(--muted-foreground)); font-size: 12px; line-height: 1.5; overflow-wrap: anywhere; }
.center-error { color: hsl(var(--destructive)); }
.center-error span { flex: 1 1 12rem; }
.center-empty { display: grid; justify-items: center; gap: 12px; padding: 48px 16px; color: hsl(var(--muted-foreground)); font-size: 13px; text-align: center; }
.center-empty p { margin: 0; }
.center-footer { flex: none; display: flex; align-items: center; justify-content: space-between; gap: 8px; min-height: 32px; padding: 4px 18px; border-top: 1px solid var(--line); background: var(--surface-raised); color: var(--text-muted); font-size: 12px; }
:global([role="alertdialog"].update-confirm) { width: min(32rem, calc(100% - 24px)); }
.confirm-body { min-height: 0; }
.confirm-description { white-space: pre-line; overflow-wrap: anywhere; font-size: 13px; line-height: 1.6; }
.spin { animation: update-center-spin 1s linear infinite; }
@keyframes update-center-spin { to { transform: rotate(360deg); } }
@media (max-width: 560px) {
  .center-header { padding: 16px 12px 12px; }
  .center-toolbar { padding: 0 12px 12px; }
  .center-list-content { padding: 4px 12px 12px; }
  .center-footer { padding-inline: 12px; }
}
@media (prefers-reduced-motion: reduce) { .spin { animation: none; } }
</style>

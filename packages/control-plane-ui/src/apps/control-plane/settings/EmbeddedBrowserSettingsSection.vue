<template>
  <ScrollArea class="basic-settings-scroll settings-page-scroll" :horizontal="false">
    <div class="basic-settings-page settings-content-page">
      <section class="settings-group" aria-labelledby="browser-automation-heading">
        <header class="group-heading">
          <h3 id="browser-automation-heading">{{ label('automation') }}</h3>
          <p>{{ label('automationScope') }}</p>
        </header>
        <p v-if="settings.isPending.value" class="group-surface setting-message" role="status">{{ t('common.states.loading') }}</p>
        <div v-else-if="!policy" class="group-surface setting-row compact-row">
          <p class="setting-note" role="alert">{{ label('unavailable') }}</p>
          <div class="row-actions"><Button size="sm" variant="outline" @click="settings.refetch()">{{ t('common.actions.retry') }}</Button></div>
        </div>
        <div v-else class="group-surface">
          <label class="setting-row toggle-row">
            <span class="setting-copy"><strong>{{ label('enabled') }}</strong></span>
            <Checkbox :model-value="policy.automationEnabled" :disabled="!manage || busy" @update:model-value="changePolicy({ automationEnabled: $event === true })" />
          </label>
          <div class="setting-row compact-row">
            <div class="setting-copy"><strong>{{ label('mode') }}</strong></div>
            <div class="row-control browser-select">
              <ControlPlaneSelect :model-value="policy.authorizationMode" :aria-label="label('mode')" :disabled="!manage || busy || !policy.automationEnabled" @update:model-value="selectMode">
                <ControlPlaneSelectItem v-for="mode in modes" :key="mode" :value="mode">{{ label(mode) }}</ControlPlaneSelectItem>
              </ControlPlaneSelect>
            </div>
          </div>
          <label class="setting-row toggle-row">
            <span class="setting-copy"><strong>{{ label('create') }}</strong></span>
            <Checkbox :model-value="policy.allowPageCreation" :disabled="!manage || busy || !policy.automationEnabled" @update:model-value="changePolicy({ allowPageCreation: $event === true })" />
          </label>
        </div>
      </section>

      <section v-if="access" class="settings-group" aria-labelledby="browser-access-heading">
        <header class="group-heading group-heading-with-action">
          <div class="group-heading-copy">
            <h3 id="browser-access-heading">{{ label('access') }}</h3>
            <p>{{ label('accessScope') }}</p>
          </div>
          <div class="row-actions">
            <Button v-if="rows.length" size="sm" variant="outline" :disabled="busy || !granted.length" @click="confirmAction('revokeAll', revokeAll)">{{ label('revokeAll') }}</Button>
            <Button size="icon" variant="ghost" :aria-label="label('refresh')" :title="label('refresh')" :disabled="busy" @click="run(() => access!.recover())"><RefreshCw :size="14" /></Button>
          </div>
        </header>
        <div class="group-surface">
          <p v-if="!rows.length" class="setting-message">{{ label('empty') }}</p>
          <div v-for="row in rows" :key="row.instance.id" class="setting-row compact-row">
            <div class="setting-copy">
              <strong>{{ row.instance.name }}</strong>
              <small class="access-state" :data-state="row.state">{{ label(row.state) }}</small>
            </div>
            <div v-if="row.item && policy?.automationEnabled" class="row-actions">
              <Button size="sm" variant="outline" :disabled="busy" @click="run(() => access!.approve(row.item!))">{{ label('approve') }}</Button>
              <Button size="sm" variant="ghost" :disabled="busy" @click="run(() => access!.deny(row.item!))">{{ label('deny') }}</Button>
            </div>
            <div v-else-if="row.snapshot" class="row-actions">
              <Button size="sm" variant="outline" :disabled="busy || (!row.snapshot.active && !policy?.automationEnabled)" @click="setAccess(row.instance, !row.snapshot.active)">
                {{ label(row.snapshot.active ? 'revoke' : 'grant') }}
              </Button>
            </div>
          </div>
        </div>
      </section>

      <section class="settings-group" aria-labelledby="browser-preferences-heading">
        <header class="group-heading">
          <h3 id="browser-preferences-heading">{{ label('preferences') }}</h3>
          <p>{{ t('settings.appearance.preferencesDescription') }}</p>
        </header>
        <div class="group-surface">
          <div class="setting-row compact-row">
            <div class="setting-copy"><strong>{{ label('engine') }}</strong></div>
            <div class="setting-form row-control browser-select">
              <ControlPlaneSelect v-model="preferences.engine" :aria-label="label('engine')">
                <ControlPlaneSelectItem v-for="engine in Object.keys(browserSearchEngines)" :key="engine" :value="engine">{{ engine === 'Baidu' ? label('baidu') : engine }}</ControlPlaneSelectItem>
                <ControlPlaneSelectItem value="custom">{{ label('custom') }}</ControlPlaneSelectItem>
              </ControlPlaneSelect>
              <template v-if="preferences.engine === 'custom'">
                <ControlPlaneInput v-model="preferences.searchUrl" :aria-label="label('searchUrl')" :placeholder="label('searchUrl')" />
                <p v-if="!validBrowserPreferenceUrl(preferences.searchUrl, true)" class="settings-error" role="alert">{{ label('invalidSearch') }}</p>
              </template>
            </div>
          </div>
          <div class="setting-row compact-row">
            <div class="setting-copy"><strong>{{ label('newTab') }}</strong></div>
            <div class="setting-form row-control browser-select">
              <ControlPlaneSelect v-model="preferences.newTab" :aria-label="label('newTab')">
                <ControlPlaneSelectItem v-for="choice in ['home', 'blank', 'custom']" :key="choice" :value="choice">{{ label(choice) }}</ControlPlaneSelectItem>
              </ControlPlaneSelect>
              <template v-if="preferences.newTab === 'custom'">
                <ControlPlaneInput v-model="preferences.homeUrl" :aria-label="label('homeUrl')" :placeholder="label('homeUrl')" />
                <p v-if="!validBrowserPreferenceUrl(preferences.homeUrl)" class="settings-error" role="alert">{{ t('sessions.browser.invalidUrl') }}</p>
              </template>
            </div>
          </div>
          <div class="setting-row compact-row">
            <div class="setting-copy"><strong>{{ label('zoom') }}</strong></div>
            <div class="row-control browser-select">
              <ControlPlaneSelect :model-value="String(preferences.zoom)" :aria-label="label('zoom')" @update:model-value="preferences.zoom = Number($event)">
                <ControlPlaneSelectItem v-for="level in browserZoomLevels" :key="level" :value="String(level)">{{ level }}%</ControlPlaneSelectItem>
              </ControlPlaneSelect>
            </div>
          </div>
          <label class="setting-row toggle-row">
            <span class="setting-copy"><strong>{{ label('restore') }}</strong></span>
            <Checkbox v-model="preferences.restore" />
          </label>
        </div>
      </section>

      <section class="settings-group" aria-labelledby="browser-privacy-heading">
        <header class="group-heading">
          <h3 id="browser-privacy-heading">{{ label('privacy') }}</h3>
          <p>{{ label('privacyScope') }}</p>
        </header>
        <div class="group-surface">
          <label v-for="key in privacyKeys" :key="key" class="setting-row toggle-row">
            <span class="setting-copy"><strong>{{ label(key) }}</strong></span>
            <Checkbox v-model="preferences[key]" />
          </label>
          <template v-if="selected">
            <div class="setting-row compact-row">
              <div class="setting-copy"><strong>{{ label('scope') }}</strong></div>
              <div class="row-control browser-select">
                <ControlPlaneSelect v-model="selectedId" :aria-label="label('scope')" :disabled="busy">
                  <ControlPlaneSelectItem v-for="instance in instances" :key="instance.id" :value="instance.id">{{ instance.name }}</ControlPlaneSelectItem>
                </ControlPlaneSelect>
              </div>
            </div>
            <div class="setting-row compact-row">
              <div class="setting-copy"><strong>{{ label('history') }}</strong></div>
              <div class="row-actions"><Button size="sm" variant="outline" :disabled="busy || !recent.length" @click="confirmAction('clearHistory', clearHistory)">{{ label('clearHistory') }}</Button></div>
            </div>
            <div v-if="canClearBrowserSiteData()" class="setting-row compact-row">
              <div class="setting-copy"><strong>{{ label('siteData') }}</strong></div>
              <div class="row-actions"><Button size="sm" variant="outline" :disabled="busy" @click="confirmAction('clearData', clearData)">{{ label('clearData') }}</Button></div>
            </div>
          </template>
        </div>
      </section>
      <AlertDialog :open="!!confirmation" @update:open="open => { if (!open) confirmation = undefined }">
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{{ label(confirmation?.key || 'automation') }}</AlertDialogTitle>
            <AlertDialogDescription>{{ t(`settings.browser.${confirmation?.key || 'automation'}Confirm`, { name: confirmation?.name || '' }) }}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{{ t('common.actions.cancel') }}</AlertDialogCancel>
            <Button :disabled="busy" @click="accept">{{ t('common.actions.confirm') }}</Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  </ScrollArea>
</template>

<script setup lang="ts">
import { computed, inject, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { useQueryClient } from "@tanstack/vue-query";
import { RefreshCw } from "@lucide/vue";
import type { BrowserAutomationPolicy } from "@task-handoff/protocol/embedded-browser-control";
import type { InstanceBoardItem } from "../../../api/types";
import { controlPlaneQueryKeys, updateControlPlaneSettings, useControlPlaneSettingsQuery } from "../../../api/queries";
import { grantBrowserControlAccess, revokeBrowserControlAccess } from "../../../api/browserControl";
import { canClearBrowserSiteData, clearBrowserSiteData } from "../../../lib/desktopBridge";
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "../../../components/ui/alert-dialog";
import { ScrollArea } from "../../../components/ui/scroll-area";
import { Checkbox } from "../../../components/ui/checkbox";
import { Button } from "../../../components/ui/button";
import ControlPlaneSelect from "../shared/ControlPlaneSelect.vue";
import ControlPlaneSelectItem from "../shared/ControlPlaneSelectItem.vue";
import ControlPlaneInput from "../shared/ControlPlaneInput.vue";
import { browserAccessKey } from "../action-inbox/useBrowserAccessRequests";
import { isBrowserAccessRequestEligible } from "../action-inbox/browserAccessRecovery";
import { browserSearchEngines, browserZoomLevels, useBrowserPreferences, validBrowserPreferenceUrl } from "../instance-detail/browserPreferences";
import { useBrowserStartPageData } from "../instance-detail/useBrowserStartPageData";
import { showControlPlaneToast } from "../useControlPlaneToasts";

const props = defineProps<{ instances: InstanceBoardItem[]; manage: boolean }>();
const { t } = useI18n();
const label = (key: string) => t(`settings.browser.${key}`);
const settings = useControlPlaneSettingsQuery();
const client = useQueryClient();
const policy = computed(() => settings.data.value?.embeddedBrowser);
const access = inject(browserAccessKey, undefined);
const preferences = useBrowserPreferences();
const modes = ["automatic", "approval", "manual"] as const;
const privacyKeys = ["record", "recent", "suggest"] as const;
const busy = ref(false);
const selectedId = ref("");
const selected = computed(() => props.instances.find(instance => instance.id === selectedId.value));
watch(() => props.instances, instances => {
  if (!selected.value) selectedId.value = instances[0]?.id || "";
}, { immediate: true });
const { recent, update } = useBrowserStartPageData(selectedId);
const rows = computed(() => props.instances.filter(isBrowserAccessRequestEligible).map(instance => {
  const snapshot = access?.snapshots.get(instance.id);
  const item = access?.items.value.find(entry => entry.instanceId === instance.id);
  const state = instance.connectionStatus === "offline" ? "offline" : snapshot === null ? "unknown" : !snapshot ? "loading" : item ? "pending" : snapshot.active ? "granted" : "inactive";
  return { instance, snapshot: state === "offline" ? undefined : snapshot, state, item: state === "pending" ? item : undefined };
}));
const granted = computed(() => rows.value.filter(row => row.snapshot?.active));
type Action = () => Promise<void>;
const confirmation = ref<{ key: string; name?: string; action: Action }>();
function confirmAction(key: string, action: Action) {
  const instanceId = selected.value?.id;
  const scoped = key === "clearData" || key === "clearHistory";
  confirmation.value = { key, name: selected.value?.name, action: async () => {
    if (scoped && (!instanceId || instanceId !== selected.value?.id)) throw new Error("Browser instance changed");
    await action();
  } };
}
function accept() {
  const pending = confirmation.value;
  confirmation.value = undefined;
  if (pending) void run(pending.action);
}
async function run(action: Action) {
  if (busy.value) return;
  busy.value = true;
  try { await action(); }
  catch { showControlPlaneToast(label("failed"), "error"); }
  finally { busy.value = false; }
}
function changePolicy(patch: Partial<BrowserAutomationPolicy>) {
  if (!policy.value || !props.manage) return;
  const next = { ...policy.value, ...patch };
  const save = async () => {
    try {
      const result = await updateControlPlaneSettings({ embeddedBrowser: next });
      client.setQueryData(controlPlaneQueryKeys.settings, result);
      await access?.recover();
    } catch (error) {
      await settings.refetch();
      throw error;
    }
  };
  confirmAction(!next.automationEnabled ? "disable" : next.authorizationMode === "automatic" ? "automatic" : "automation", save);
}
function selectMode(value: string) {
  const mode = modes.find(entry => entry === value);
  if (mode && mode !== policy.value?.authorizationMode) changePolicy({ authorizationMode: mode });
}
async function revoke(instance: InstanceBoardItem) {
  await revokeBrowserControlAccess(instance.id);
  await access?.refreshInstance(instance, { force: true });
}
function setAccess(instance: InstanceBoardItem, grant: boolean) {
  if (!grant) return run(() => revoke(instance));
  confirmation.value = { key: "grant", name: instance.name, action: async () => {
    await grantBrowserControlAccess(instance.id);
    await access?.refreshInstance(instance, { force: true });
  } };
}
async function revokeAll() {
  const queue = [...granted.value];
  const failed: string[] = [];
  await Promise.all(Array.from({ length: Math.min(4, queue.length) }, async () => {
    while (queue.length) {
      const { instance } = queue.shift()!;
      try { await revoke(instance); } catch { failed.push(instance.name); }
    }
  }));
  if (failed.length) showControlPlaneToast(t("settings.browser.partial", { names: failed.join(", ") }), "error");
}
async function clearHistory() {
  update({ recent: [] });
}
async function clearData() {
  if (!selected.value || !(await clearBrowserSiteData(selected.value.id)).ok) throw new Error("Site data cleanup failed");
  showControlPlaneToast(label("cleared"), "success");
}
</script>

<style scoped src="./SettingsFormLayout.css"></style>
<style scoped>
.browser-select { width: min(100%, 300px); grid-template-columns: minmax(0, 1fr); }
.access-state[data-state="granted"] { color: var(--status-success); }
.access-state[data-state="pending"] { color: var(--status-warning); }
.settings-error { color: var(--status-danger); }
@media (max-width: 760px) { .browser-select { width: 100%; } }
</style>

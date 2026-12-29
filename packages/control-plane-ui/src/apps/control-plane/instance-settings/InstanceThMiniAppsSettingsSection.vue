<template>
  <section class="instance-th-mini-apps">
    <Tabs v-model="view" class="mini-tabs">
      <header class="mini-header">
        <TabsList class="mini-groups" :aria-label="t('instances.settings.thMiniApps')">
          <TabsTrigger v-for="group in groups" :key="group.key" :value="group.key">
            <component :is="group.icon" :size="14" aria-hidden="true" />{{ t(group.labelKey) }}
            <span class="mini-count">{{ grouped[group.key].length }}</span>
          </TabsTrigger>
          <TabsTrigger value="store"><Store :size="14" aria-hidden="true" />{{ t('instances.settings.thMiniAppStoreTabStore') }}</TabsTrigger>
        </TabsList>
        <label class="mini-search">
          <Search :size="14" aria-hidden="true" />
          <ControlPlaneInput v-model="search" type="search" :placeholder="searchLabel" :aria-label="searchLabel" />
        </label>
      </header>
      <TabsContent v-for="group in groups" :key="group.key" :value="group.key" class="instance-th-mini-apps-view">
        <div v-if="!snapshot && loading" class="mini-state" role="status">
          <LoaderCircle class="animate-spin motion-reduce:animate-none" :size="18" />{{ t('instances.settings.thMiniAppsLoading') }}
        </div>
        <div v-else-if="!snapshot" class="mini-state mini-error" role="alert">
          <span>{{ error || t('instances.settings.thMiniAppsUnavailable') }}</span>
          <Button size="sm" variant="outline" @click="refreshSnapshot">{{ t('instances.settings.retry') }}</Button>
        </div>
        <template v-else>
          <div class="mini-tools">
            <span>{{ t('instances.settings.thMiniAppStoreCandidateCount', { count: visibleCount }) }}</span>
            <Button size="icon-sm" variant="ghost" :title="t('instances.settings.thMiniAppsRefresh')" :aria-label="t('instances.settings.thMiniAppsRefresh')" :disabled="loading" @click="refreshSnapshot">
              <RefreshCw :size="15" :class="{ 'animate-spin motion-reduce:animate-none': loading }" />
            </Button>
            <Button size="sm" variant="ghost" @click="openPolicy"><Settings2 :size="15" />{{ t('instances.settings.miniPolicy') }}</Button>
          </div>
          <p v-if="error || refreshError" role="alert" class="mini-error">{{ error || refreshError }}</p>
          <template v-if="sections.length">
          <section v-for="section in sections" :key="section.key" class="mini-list">
            <h3 v-if="section.key !== 'archived'"><component :is="section.key === 'saved' ? Star : History" :size="15" aria-hidden="true" />{{ t(section.key === 'saved' ? 'instances.settings.miniMine' : 'instances.settings.miniHistory') }}<span class="mini-count">{{ section.apps.length }}</span></h3>
            <ThMiniAppCard v-for="app in section.apps" :key="app.id" v-slot="{ canOpen }" management :app="app" @open="emit('open-app', app.id)" @update-package="beginUpdate(app)">
              <div class="mini-details">
                <span class="mini-icon"><ThMiniAppIcon :app="app" :size="34" :fallback-size="18" /></span>
                <div class="mini-copy">
                  <div class="mini-name">
                    <strong :title="app.name">{{ app.name }}</strong>
                    <span v-if="app.storeOrigin">{{ t('instances.settings.thMiniAppStoreTabStore') }} · {{ app.storeOrigin.version }}</span>
                    <span v-else-if="app.status === 'archived'">{{ t(app.retention === 'temporary' ? 'instances.settings.miniHistory' : 'instances.settings.miniSaved') }}</span>
                  </div>
                  <p v-if="app.description" :title="app.description">{{ app.description }}</p>
                  <div class="mini-meta">
                    <span v-if="!canOpen">{{ t('instances.settings.miniWidgetOnly') }}</span>
                    <span v-if="app.hasProject === false">{{ t('instances.settings.miniRuntimeOnly') }}</span>
                    <span>{{ t(app.hasBackend ? 'instances.settings.thMiniAppBackend' : 'instances.settings.thMiniAppFrontendOnly') }}</span>
                    <span>{{ t('instances.settings.thMiniAppVersion', { revision: app.revision }) }}</span>
                    <span>{{ t('instances.settings.thMiniAppArtifact', { files: app.frontend.fileCount, size: formatBytes(app.frontend.sizeBytes, locale) }) }}</span>
                    <span>{{ lastOpenedLabel(app) }}</span>
                  </div>
                </div>
              </div>
            </ThMiniAppCard>
          </section>
          </template>
          <div v-else class="mini-state" role="status">
            <component :is="search.trim() ? Search : group.icon" :size="22" aria-hidden="true" />
            {{ t(search.trim() ? 'instances.settings.thMiniAppStoreCandidatesNoMatch' : group.empty) }}
            <Button v-if="search.trim()" size="sm" variant="outline" @click="search = ''">{{ t('instances.settings.miniClearSearch') }}</Button>
            <Button v-else-if="group.key === 'library'" size="sm" variant="outline" @click="view = 'store'"><Store :size="14" />{{ t('instances.settings.miniBrowseStore') }}</Button>
          </div>
        </template>
      </TabsContent>
      <TabsContent value="store" class="instance-th-mini-apps-view">
        <InstanceThMiniAppsStoreSection
          v-model:search="search"
          embedded
          :instance="instance"
          @open="emit('open-app', $event)"
          :installed-apps="snapshot?.apps || []"
          :store-snapshot="storeSnapshot"
          :store-loading="storeLoading"
          :store-error="storeError"
          :ensure-store="ensureStore"
          :refresh-store="refreshStore"
          :add-source="addStoreSource"
          :update-source="updateStoreSource"
          :refresh-source="refreshStoreSource"
          :remove-source="removeStoreSource"
          :install="installFromStore"
        />
      </TabsContent>
    </Tabs>

    <Dialog :open="Boolean(editor)" @update:open="open => { if (!open && !busy) closeEditor() }">
      <DialogContent v-if="editor" :style="{ gridTemplateRows: 'auto minmax(0, 1fr) auto' }" @interact-outside.prevent>
        <DialogHeader>
          <DialogTitle>{{ editTarget ? t('instances.settings.miniUpdateTitle', { name: editTarget.name }) : t('instances.settings.miniPolicy') }}</DialogTitle>
          <DialogDescription>{{ t(editTarget ? 'instances.settings.thMiniAppsUpdateDescription' : 'instances.settings.thMiniAppsPolicyDescription') }}</DialogDescription>
        </DialogHeader>
        <ScrollArea :horizontal="false" class="min-w-0 min-h-0">
          <form id="mini-settings-editor" class="mini-editor" @submit.prevent="submitEditor">
            <template v-if="editTarget">
              <label>
                {{ t('instances.settings.thMiniAppsProjectPath') }}
                <ControlPlaneInput v-model="updateDraft.projectPath" autocomplete="off" :spellcheck="false" maxlength="4096" :disabled="busy || staleTarget" :placeholder="t('instances.settings.thMiniAppsProjectPathPlaceholder')" />
              </label>
              <p v-if="staleTarget" class="mini-error" role="alert">{{ t('instances.settings.miniUpdateChanged') }}</p>
            </template>
            <template v-else-if="snapshot">
              <div class="mini-controls">
                <label>
                  {{ t('instances.settings.thMiniAppsMaxActive') }}
                  <ControlPlaneInput :model-value="maxTemporaryApps" type="number" min="1" max="1000" inputmode="numeric" :disabled="busy" :aria-invalid="!validPolicy" @update:model-value="maxTemporaryApps = String($event)" />
                </label>
                <label>
                  {{ t('instances.settings.thMiniAppsIdleArchive') }}
                  <ControlPlaneSelect v-model="idleArchive" :aria-label="t('instances.settings.thMiniAppsIdleArchive')" :disabled="busy">
                    <ControlPlaneSelectItem v-for="option in idleOptions" :key="option.value" :value="option.value">{{ t(option.labelKey) }}</ControlPlaneSelectItem>
                    <ControlPlaneSelectItem v-if="!idleOptions.some(option => option.value === idleArchive)" :value="idleArchive">{{ t('instances.settings.miniIdleMinutes', { count: Number(idleArchive) / 60000 }) }}</ControlPlaneSelectItem>
                  </ControlPlaneSelect>
                </label>
              </div>
              <p v-if="!validPolicy" role="alert" class="mini-error">{{ t('instances.settings.miniLimitHint') }}</p>
              <div class="mini-cleanup">
                <span>{{ t('instances.settings.thMiniAppsActiveCount', { active: snapshot.temporaryAppCount, limit: snapshot.settings.maxTemporaryApps }) }}</span>
                <Button type="button" size="sm" variant="ghost" :disabled="busy || !snapshot.temporaryAppCount" @click="clearOpen = true">
                  <Trash2 :size="14" />{{ t('instances.settings.miniClear') }}
                </Button>
              </div>
            </template>
            <p v-if="operationError && !clearOpen" class="mini-error" role="alert">{{ operationError }}</p>
          </form>
        </ScrollArea>
        <DialogFooter>
          <Button type="button" variant="outline" :disabled="busy" @click="closeEditor">{{ t('instances.settings.cancel') }}</Button>
          <Button type="submit" form="mini-settings-editor" :disabled="!canSubmit">
            <LoaderCircle v-if="busy" class="animate-spin motion-reduce:animate-none" :size="14" />
            {{ t(editTarget ? 'instances.settings.thMiniAppsUpdatePackage' : 'instances.settings.thMiniAppsSavePolicy') }}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
    <AlertDialog :open="clearOpen" @update:open="open => { if (!busy) clearOpen = open }">
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{{ t('instances.settings.miniClear') }}</AlertDialogTitle>
          <AlertDialogDescription>{{ t('instances.settings.miniClearWarning') }}</AlertDialogDescription>
        </AlertDialogHeader>
        <p v-if="operationError" role="alert" class="mini-error">{{ operationError }}</p>
        <AlertDialogFooter>
          <AlertDialogCancel :disabled="busy">{{ t('instances.settings.cancel') }}</AlertDialogCancel>
          <Button variant="destructive" :disabled="busy || !snapshot?.temporaryAppCount" @click="clearTemporary">{{ t('instances.settings.miniClear') }}</Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  </section>
</template>

<script setup lang="ts">
import { computed, reactive, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { Archive, Boxes, History, LoaderCircle, RefreshCw, Search, Settings2, Star, Store, Trash2 } from "@lucide/vue";
import type {
  ThMiniAppCatalogMutationResult,
  ThMiniAppCatalogSnapshot,
  ThMiniAppCatalogSourceCreateInput,
  ThMiniAppCatalogSourceUpdateInput,
  ThMiniAppStoreInstallInput,
  ThMiniAppStoreInstallResult,
} from "@task-handoff/protocol/th-mini-app-catalog";
import type { ThMiniAppRecord, ThMiniAppSettingsUpdateInput, ThMiniAppSnapshot } from "@task-handoff/protocol/th-mini-apps";
import type { InstanceBoardItem } from "../../../api/types";
import { sharedControlPlaneClient } from "../../../api/sharedClient.ts";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "../../../components/ui/dialog";
import { ScrollArea } from "../../../components/ui/scroll-area";
import { Button } from "../../../components/ui/button";
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "../../../components/ui/alert-dialog";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "../../../components/ui/tabs";
import { formatBytes, formatDateTime } from "../../../i18n/presentation";
import { translateApiError } from "../../../i18n/apiError";
import { useControlPlaneLocale } from "../../../i18n/index";
import ControlPlaneInput from "../shared/ControlPlaneInput.vue";
import ControlPlaneSelect from "../shared/ControlPlaneSelect.vue";
import ControlPlaneSelectItem from "../shared/ControlPlaneSelectItem.vue";
import InstanceThMiniAppsStoreSection from "./InstanceThMiniAppsStoreSection.vue";
import ThMiniAppCard from "../shared/ThMiniAppCard.vue";
import ThMiniAppIcon from "../shared/ThMiniAppIcon.vue";
import { thMiniAppLibrarySections } from "../shared/thMiniAppLaunch";
import { showControlPlaneToast } from "../useControlPlaneToasts";

const props = defineProps<{
  instance: InstanceBoardItem;
  snapshot?: ThMiniAppSnapshot;
  loading: boolean;
  error: string;
  refresh: (instanceId: string) => Promise<unknown>;
  updateSettings: (instanceId: string, input: ThMiniAppSettingsUpdateInput) => Promise<unknown>;
  storeSnapshot?: ThMiniAppCatalogSnapshot;
  storeLoading: boolean;
  storeError: string;
  ensureStore: () => Promise<unknown>;
  refreshStore: () => Promise<unknown>;
  addStoreSource: (input: ThMiniAppCatalogSourceCreateInput) => Promise<ThMiniAppCatalogMutationResult>;
  updateStoreSource: (sourceId: string, input: ThMiniAppCatalogSourceUpdateInput) => Promise<ThMiniAppCatalogMutationResult>;
  refreshStoreSource: (sourceId: string) => Promise<ThMiniAppCatalogMutationResult>;
  removeStoreSource: (sourceId: string) => Promise<ThMiniAppCatalogMutationResult>;
  installFromStore: (instanceId: string, input: Omit<ThMiniAppStoreInstallInput, "instanceId">) => Promise<ThMiniAppStoreInstallResult>;
}>();

const emit = defineEmits<{
  "open-app": [appId: string];
}>();
const dirty = defineModel<boolean>("dirty", { default: false });

const { t } = useI18n();
const { locale } = useControlPlaneLocale();
const groups = [
  { key: "library", labelKey: "sessions.tabs.allThMiniApps", icon: Boxes, empty: "instances.settings.thMiniAppsEmptyTitle" },
  { key: "archived", labelKey: "instances.settings.thMiniAppStatusArchived", icon: Archive, empty: "instances.settings.miniArchivedEmpty" },
] as const;
const idleOptions = [
  { value: "never", labelKey: "instances.settings.thMiniAppsIdleNever" },
  { value: "3600000", labelKey: "instances.settings.thMiniAppsIdleHour" },
  { value: "86400000", labelKey: "instances.settings.thMiniAppsIdleDay" },
  { value: "604800000", labelKey: "instances.settings.thMiniAppsIdleWeek" },
  { value: "2592000000", labelKey: "instances.settings.thMiniAppsIdleMonth" },
];
type Group = typeof groups[number]["key"];
const view = ref<Group | "store">("library");
const queries = ref<Record<string, string>>({});
const search = computed({
  get: () => queries.value[view.value] ?? "",
  set: (value: string) => { queries.value[view.value] = value; },
});
const searchLabel = computed(() => t(view.value === "store" ? "instances.settings.miniSearchStore" : "instances.settings.miniSearch"));
const grouped = computed(() => {
  const result: Record<Group, ThMiniAppRecord[]> = { library: [], archived: [] };
  for (const app of props.snapshot?.apps ?? []) result[app.status === "archived" ? "archived" : "library"].push(app);
  return result;
});
const sections = computed(() => {
  if (view.value === "store") return [];
  if (view.value === "library") return thMiniAppLibrarySections(grouped.value.library, search.value, locale.value);
  const query = search.value.trim().toLocaleLowerCase(locale.value);
  const apps = grouped.value.archived.filter(app => [app.name, app.description].some(text => text?.toLocaleLowerCase(locale.value).includes(query)))
    .sort((left, right) => Date.parse(right.updatedAt) - Date.parse(left.updatedAt));
  return apps.length ? [{ key: "archived" as const, apps }] : [];
});
const visibleCount = computed(() => sections.value.reduce((count, section) => count + section.apps.length, 0));
const editor = ref<"policy" | ThMiniAppRecord>();
const editTarget = computed(() => editor.value === "policy" ? undefined : editor.value);
const staleTarget = computed(() => {
  const target = editTarget.value;
  return Boolean(target && !props.snapshot?.apps.some(app => app.id === target.id && app.status === "active" && app.revision === target.revision));
});
const updateDraft = reactive({ projectPath: "" });
const clearOpen = ref(false);
const busy = ref(false);
const operationError = ref("");
const refreshError = ref("");
const maxTemporaryApps = ref("");
const idleArchive = ref("never");
const idleMs = computed(() => idleArchive.value === "never" ? null : Number(idleArchive.value));
const settingsDirty = computed(() => editor.value === "policy" && (Number(maxTemporaryApps.value) !== props.snapshot?.settings.maxTemporaryApps
  || idleMs.value !== props.snapshot?.settings.temporaryIdleAfterMs));
const draftDirty = computed(() => settingsDirty.value || Boolean(updateDraft.projectPath.trim()));
watch(draftDirty, (value) => { dirty.value = value; }, { immediate: true });
const validPolicy = computed(() => {
  const max = Number(maxTemporaryApps.value);
  return Number.isInteger(max) && max >= 1 && max <= 1_000;
});
const canSubmit = computed(() => !busy.value && !!props.snapshot && draftDirty.value && (editTarget.value ? !staleTarget.value : validPolicy.value));
watch(clearOpen, () => { operationError.value = ""; });
watch(() => props.instance.id, () => {
  view.value = "library";
  queries.value = {};
  refreshError.value = "";
  closeEditor();
});

function lastOpenedLabel(app: ThMiniAppRecord) {
  if (app.archivedAt) return t("instances.settings.thMiniAppsArchivedAt", { time: formatDateTime(app.archivedAt, locale.value) });
  if (app.lastOpenedAt) return t("instances.settings.thMiniAppsLastOpened", { time: formatDateTime(app.lastOpenedAt, locale.value) });
  return t("instances.settings.thMiniAppsNeverOpened");
}

function errorText(error: unknown) {
  return translateApiError(error, t, t("instances.settings.thMiniAppsOperationFailed"));
}

async function refreshSnapshot() {
  refreshError.value = "";
  try {
    await props.refresh(props.instance.id);
  } catch (error) {
    refreshError.value = errorText(error);
  }
}

function openPolicy() {
  if (!props.snapshot) return;
  const settings = props.snapshot.settings;
  maxTemporaryApps.value = String(settings.maxTemporaryApps);
  idleArchive.value = settings.temporaryIdleAfterMs === null ? "never" : String(settings.temporaryIdleAfterMs);
  editor.value = "policy";
}

function beginUpdate(app: ThMiniAppRecord) {
  editor.value = app;
}

function closeEditor() {
  editor.value = undefined;
  clearOpen.value = false;
  updateDraft.projectPath = "";
  operationError.value = "";
}

async function submitEditor() {
  if (!canSubmit.value) return;
  busy.value = true;
  operationError.value = "";
  const app = editTarget.value;
  const instanceId = props.instance.id;
  try {
    if (app) {
      await sharedControlPlaneClient.thMiniApps.update(instanceId, app.id, {
        expectedRevision: app.revision,
        projectPath: updateDraft.projectPath.trim(),
      });
    } else {
      await props.updateSettings(instanceId, { maxTemporaryApps: Number(maxTemporaryApps.value), temporaryIdleAfterMs: idleMs.value });
    }
    closeEditor();
    showControlPlaneToast(t(app ? "instances.settings.thMiniAppsUpdated" : "instances.settings.thMiniAppsPolicySaved"), "success");
  } catch (error) {
    operationError.value = errorText(error);
  } finally {
    busy.value = false;
  }
}

async function clearTemporary() {
  if (busy.value || !props.snapshot?.temporaryAppCount) return;
  busy.value = true;
  operationError.value = "";
  try {
    const { removed } = await sharedControlPlaneClient.thMiniApps.clearTemporary(props.instance.id);
    clearOpen.value = false;
    showControlPlaneToast(t("instances.settings.miniCleared", { count: removed }), "success");
  } catch (error) {
    operationError.value = errorText(error);
  } finally {
    busy.value = false;
  }
}
</script>

<style scoped>
.instance-th-mini-apps { container: mini-settings / inline-size; min-width: 0; }
.mini-tabs { display: grid; grid-template-columns: minmax(0, 1fr); gap: 12px; }
.mini-header, .mini-tools, .mini-cleanup { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; }
.mini-header, .mini-cleanup { justify-content: space-between; }
.mini-groups { width: fit-content; max-width: 100%; height: auto; padding: 2px; gap: 2px; border: 1px solid var(--line); background: var(--surface-inset); border-radius: 7px; }
.mini-groups :deep(button) { min-width: 0; height: 28px; padding: 0 9px; border-radius: 5px; font-size: 12px; font-weight: 500; }
.mini-groups :deep(.truncate) { display: inline-flex; align-items: center; gap: 5px; }
.mini-count { color: var(--text-muted); font-size: 11px; font-weight: 400; font-variant-numeric: tabular-nums; }
.mini-search { position: relative; display: flex; align-items: center; width: 200px; min-width: 0; color: var(--text-muted); }
.mini-search > svg { position: absolute; left: 10px; pointer-events: none; }
.mini-search :deep(input) { min-width: 0; padding-left: 30px; }
.instance-th-mini-apps-view { min-width: 0; margin: 0; }
.mini-tools, .mini-cleanup, .mini-meta, .mini-state, .mini-name span { font-size: 12px; color: var(--text-muted); }
.mini-tools { gap: 4px; padding-bottom: 8px; border-bottom: 1px solid var(--line); }
.mini-tools > span { margin-right: auto; }
.mini-list h3 { display: flex; align-items: center; gap: 7px; margin: 16px 8px 0; font-size: 14px; font-weight: 500; color: var(--text-strong); }
.mini-details { display: grid; grid-template-columns: auto minmax(0, 1fr); gap: 10px; align-items: start; min-width: 0; }
.mini-icon { display: grid; place-items: center; width: 34px; height: 34px; border-radius: 8px; background: var(--surface-inset); color: var(--brand-accent); }
.mini-copy { display: grid; gap: 4px; min-width: 0; }
.mini-name, .mini-meta { display: flex; align-items: center; flex-wrap: wrap; gap: 4px 12px; }
.mini-name strong { min-width: 0; color: var(--text-strong); font-size: 14px; font-weight: 500; overflow-wrap: anywhere; }
.mini-copy p { margin: 0; color: var(--text-muted); font-size: 13px; line-height: 1.5; overflow-wrap: anywhere; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
.mini-meta span { overflow-wrap: anywhere; }
.mini-state { display: grid; justify-items: center; align-content: center; gap: 10px; min-height: 180px; text-align: center; }
.mini-editor { display: grid; gap: 14px; min-width: 0; padding: 3px; }
.mini-controls { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 175px), 1fr)); gap: 12px; }
.mini-editor label { display: grid; min-width: 0; gap: 6px; font-size: 13px; }
.mini-editor :deep(input) { min-width: 0; }
.mini-cleanup { border-top: 1px solid var(--line); padding-top: 12px; }
.mini-error { color: var(--status-danger); font-size: 12px; overflow-wrap: anywhere; }
@container mini-settings (max-width: 660px) {
  .mini-search { width: 100%; }
  .mini-groups { width: 100%; }
  .mini-groups :deep(button) { flex: 1; padding: 0 4px; }
}
@container mini-settings (max-width: 460px) {
  .mini-groups :deep(svg), .mini-count { display: none; }
}
@container mini-settings (max-width: 340px) {
  .mini-groups { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); }
}
</style>

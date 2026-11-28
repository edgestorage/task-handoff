<template>
  <section class="instance-mini-apps">
    <div class="instance-mini-apps-toolbar">
      <div class="instance-mini-apps-heading-copy">
        <h3>{{ t("instances.settings.miniAppsTitle") }}</h3>
        <p>{{ t("instances.settings.miniAppsDescription") }}</p>
      </div>
      <div class="instance-mini-apps-toolbar-actions">
        <Button size="sm" variant="outline" :disabled="loading" @click="refreshSnapshot">
          <RefreshCw :class="{ 'animate-spin motion-reduce:animate-none': loading }" :size="13" />
          {{ t("instances.settings.miniAppsRefresh") }}
        </Button>
      </div>
    </div>

    <div v-if="!snapshot && loading" class="instance-mini-apps-state" role="status">
      <LoaderCircle class="animate-spin motion-reduce:animate-none" :size="18" />
      {{ t("instances.settings.miniAppsLoading") }}
    </div>
    <div v-else-if="!snapshot" class="instance-mini-apps-state instance-mini-apps-state-error" role="alert">
      <span>{{ error || t("instances.settings.miniAppsUnavailable") }}</span>
      <Button size="sm" variant="outline" @click="refreshSnapshot">{{ t("instances.settings.retry") }}</Button>
    </div>
    <template v-else>
      <div v-if="error" class="instance-mini-apps-warning" role="alert">{{ error }}</div>

      <section class="instance-mini-apps-policy">
        <div class="instance-mini-apps-policy-copy">
          <strong>{{ t("instances.settings.miniAppsPolicyTitle") }}</strong>
          <small>{{ t("instances.settings.miniAppsPolicyDescription") }}</small>
        </div>
        <div class="instance-mini-apps-policy-stats">
          <span>{{ t("instances.settings.miniAppsActiveCount", { active: snapshot.activeAppCount, limit: snapshot.settings.maxActiveApps }) }}</span>
          <span>{{ t("instances.settings.miniAppsArchivedCount", { count: archivedCount }) }}</span>
        </div>
        <div class="instance-mini-apps-policy-controls">
          <label>
            <span>{{ t("instances.settings.miniAppsMaxActive") }}</span>
            <ControlPlaneInput v-model="maxActiveApps" type="number" min="1" max="1000" inputmode="numeric" :disabled="Boolean(operation)" @input="settingsDirty = true" />
          </label>
          <label>
            <span>{{ t("instances.settings.miniAppsIdleArchive") }}</span>
            <ControlPlaneSelect v-model="idleArchive" :aria-label="t('instances.settings.miniAppsIdleArchive')" :disabled="Boolean(operation)" @update:model-value="settingsDirty = true">
              <ControlPlaneSelectItem value="never">{{ t("instances.settings.miniAppsIdleNever") }}</ControlPlaneSelectItem>
              <ControlPlaneSelectItem value="3600000">{{ t("instances.settings.miniAppsIdleHour") }}</ControlPlaneSelectItem>
              <ControlPlaneSelectItem value="86400000">{{ t("instances.settings.miniAppsIdleDay") }}</ControlPlaneSelectItem>
              <ControlPlaneSelectItem value="604800000">{{ t("instances.settings.miniAppsIdleWeek") }}</ControlPlaneSelectItem>
              <ControlPlaneSelectItem value="2592000000">{{ t("instances.settings.miniAppsIdleMonth") }}</ControlPlaneSelectItem>
            </ControlPlaneSelect>
          </label>
          <Button size="sm" :disabled="Boolean(operation) || !settingsDirty || !validPolicy" @click="saveSettings">
            <LoaderCircle v-if="operation === 'settings'" class="animate-spin motion-reduce:animate-none" :size="13" />
            {{ operation === "settings" ? t("instances.settings.miniAppsSavingPolicy") : t("instances.settings.miniAppsSavePolicy") }}
          </Button>
        </div>
      </section>

      <div v-if="orderedApps.length" class="instance-mini-apps-list">
        <article v-for="app in orderedApps" :key="app.id" class="instance-mini-app-row" :data-status="app.status">
          <div class="instance-mini-app-main">
            <span class="instance-mini-app-icon" aria-hidden="true"><Boxes :size="17" /></span>
            <div class="instance-mini-app-copy">
              <div class="instance-mini-app-title">
                <strong>{{ app.name }}</strong>
                <Badge :variant="app.status === 'active' ? 'default' : 'secondary'">{{ app.status === "active" ? t("instances.settings.miniAppStatusActive") : t("instances.settings.miniAppStatusArchived") }}</Badge>
                <Badge variant="outline">{{ app.hasBackend ? t("instances.settings.miniAppBackend") : t("instances.settings.miniAppFrontendOnly") }}</Badge>
              </div>
              <p>{{ app.description || t("instances.settings.miniAppsNoDescription") }}</p>
              <div class="instance-mini-app-meta">
                <span>{{ t("instances.settings.miniAppVersion", { revision: app.revision }) }}</span>
                <span>{{ t("instances.settings.miniAppArtifact", { files: app.frontend.fileCount, size: formatBytes(app.frontend.sizeBytes, locale) }) }}</span>
                <span>{{ lastOpenedLabel(app) }}</span>
              </div>
            </div>
            <div class="instance-mini-app-actions">
              <template v-if="app.status === 'active'">
                <Button size="sm" variant="outline" :disabled="Boolean(operation)" @click="emit('open-app', app.id)">
                  <Play :size="13" />
                  {{ t("instances.settings.miniAppOpen") }}
                </Button>
                <Button size="sm" variant="ghost" :disabled="Boolean(operation)" @click="beginUpdate(app)">
                  <PackageOpen :size="13" />
                  {{ t("instances.settings.miniAppUpdate") }}
                </Button>
                <Button size="sm" variant="ghost" :disabled="Boolean(operation)" @click="archiveMiniApp(app)">
                  <Archive :size="13" />
                  {{ t("instances.settings.miniAppArchive") }}
                </Button>
              </template>
              <Button v-else size="sm" variant="outline" :disabled="Boolean(operation)" @click="restoreMiniApp(app)">
                <RotateCcw :size="13" />
                {{ t("instances.settings.miniAppRestore") }}
              </Button>
              <Button size="sm" variant="ghost" class="instance-mini-app-delete" :disabled="Boolean(operation)" @click="openDelete(app)">
                <Trash2 :size="13" />
                {{ t("instances.settings.miniAppDelete") }}
              </Button>
            </div>
          </div>

          <div v-if="editTargetId === app.id" class="instance-mini-apps-editor instance-mini-apps-editor-inline">
            <div class="instance-mini-apps-editor-heading">
              <strong>{{ t("instances.settings.miniAppsUpdateTitle") }}</strong>
              <small>{{ t("instances.settings.miniAppsUpdateDescription") }}</small>
            </div>
            <div class="instance-mini-apps-form-grid">
              <label class="instance-mini-apps-form-wide">
                <span>{{ t("instances.settings.miniAppsProjectPath") }}</span>
                <ControlPlaneInput v-model="updateDraft.projectPath" autocomplete="off" :spellcheck="false" maxlength="4096" :disabled="Boolean(operation)" :placeholder="t('instances.settings.miniAppsProjectPathPlaceholder')" />
              </label>
            </div>
            <div class="instance-mini-apps-editor-actions">
              <Button size="sm" variant="ghost" :disabled="Boolean(operation)" @click="closeUpdate">{{ t("instances.settings.cancel") }}</Button>
              <Button size="sm" :disabled="Boolean(operation) || !canUpdate(app)" @click="updateMiniApp(app)">
                <LoaderCircle v-if="operation === 'update' && operationAppId === app.id" class="animate-spin motion-reduce:animate-none" :size="13" />
                {{ operation === "update" && operationAppId === app.id ? t("instances.settings.miniAppsUpdating") : t("instances.settings.miniAppsUpdatePackage") }}
              </Button>
            </div>
          </div>

          <div v-if="operationAppId === app.id && operation && operation !== 'update'" class="instance-mini-app-operation" role="status">
            <LoaderCircle class="animate-spin motion-reduce:animate-none" :size="13" />
            {{ operation === "archive" ? t("instances.settings.miniAppsArchiving") : t("instances.settings.miniAppsRestoring") }}
          </div>
        </article>
      </div>
      <div v-else class="instance-mini-apps-empty">
        <Boxes :size="22" />
        <strong>{{ t("instances.settings.miniAppsEmptyTitle") }}</strong>
        <span>{{ t("instances.settings.miniAppsEmptyDescription") }}</span>
      </div>

      <p v-if="operationError" class="instance-mini-apps-error" role="alert">{{ operationError }}</p>
    </template>

    <AlertDialog :open="Boolean(deleteTarget)" @update:open="(open) => { if (!open && operation !== 'delete') deleteTarget = undefined }">
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{{ t("instances.settings.miniAppsDeleteTitle", { name: deleteTarget?.name || "" }) }}</AlertDialogTitle>
          <AlertDialogDescription>{{ t("instances.settings.miniAppsDeleteDescription") }}</AlertDialogDescription>
        </AlertDialogHeader>
        <p v-if="operationError" class="instance-mini-apps-dialog-error" role="alert">{{ operationError }}</p>
        <AlertDialogFooter>
          <AlertDialogCancel :disabled="operation === 'delete'">{{ t("instances.settings.cancel") }}</AlertDialogCancel>
          <Button variant="destructive" :disabled="operation === 'delete'" @click="removeMiniApp">
            <LoaderCircle v-if="operation === 'delete'" class="animate-spin motion-reduce:animate-none" :size="13" />
            {{ operation === "delete" ? t("instances.settings.miniAppsDeleting") : t("instances.settings.miniAppDelete") }}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  </section>
</template>

<script setup lang="ts">
import { computed, reactive, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { Archive, Boxes, LoaderCircle, PackageOpen, Play, RefreshCw, RotateCcw, Trash2 } from "@lucide/vue";
import type { MiniAppRecord, MiniAppSettingsUpdateInput, MiniAppSnapshot } from "@task-handoff/protocol/mini-apps";
import type { InstanceBoardItem } from "../../../api/types";
import { sharedControlPlaneClient } from "../../../api/sharedClient.ts";
import { Badge } from "../../../components/ui/badge";
import { Button } from "../../../components/ui/button";
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "../../../components/ui/alert-dialog";
import { formatBytes, formatDateTime } from "../../../i18n/presentation";
import { translateApiError } from "../../../i18n/apiError";
import { useControlPlaneLocale } from "../../../i18n/index";
import ControlPlaneInput from "../shared/ControlPlaneInput.vue";
import ControlPlaneSelect from "../shared/ControlPlaneSelect.vue";
import ControlPlaneSelectItem from "../shared/ControlPlaneSelectItem.vue";
import { showControlPlaneToast } from "../useControlPlaneToasts";

const props = defineProps<{
  instance: InstanceBoardItem;
  snapshot?: MiniAppSnapshot;
  loading: boolean;
  error: string;
  refresh: (instanceId: string) => Promise<unknown>;
  updateSettings: (instanceId: string, input: MiniAppSettingsUpdateInput) => Promise<unknown>;
}>();

const emit = defineEmits<{
  "open-app": [appId: string];
}>();

const { t } = useI18n();
const { locale } = useControlPlaneLocale();
const editTargetId = ref("");
const updateDraft = reactive({ projectPath: "" });
const deleteTarget = ref<MiniAppRecord>();
const operation = ref<"update" | "archive" | "restore" | "delete" | "settings" | "">("");
const operationAppId = ref("");
const operationError = ref("");
const maxActiveApps = ref("");
const idleArchive = ref("never");
const settingsDirty = ref(false);
const busy = computed(() => Boolean(operation.value));
const archivedCount = computed(() => props.snapshot?.apps.filter((app) => app.status === "archived").length || 0);
const orderedApps = computed(() => [...(props.snapshot?.apps || [])].sort((left, right) => {
  if (left.status !== right.status) return left.status === "active" ? -1 : 1;
  return Date.parse(right.updatedAt) - Date.parse(left.updatedAt);
}));
const validPolicy = computed(() => {
  const max = Number(maxActiveApps.value);
  return Number.isInteger(max) && max >= 1 && max <= 1_000;
});

watch(
  () => props.snapshot?.settings,
  (settings) => {
    if (!settings || settingsDirty.value) return;
    maxActiveApps.value = String(settings.maxActiveApps);
    idleArchive.value = settings.idleArchiveAfterMs === null ? "never" : String(settings.idleArchiveAfterMs);
  },
  { immediate: true },
);

watch(
  () => props.instance.id,
  () => {
    closeUpdate();
    deleteTarget.value = undefined;
    operationError.value = "";
    settingsDirty.value = false;
    if (props.snapshot?.settings) {
      maxActiveApps.value = String(props.snapshot.settings.maxActiveApps);
      idleArchive.value = props.snapshot.settings.idleArchiveAfterMs === null ? "never" : String(props.snapshot.settings.idleArchiveAfterMs);
    }
  },
);

function lastOpenedLabel(app: MiniAppRecord) {
  if (app.lastOpenedAt) return t("instances.settings.miniAppsLastOpened", { time: formatDateTime(app.lastOpenedAt, locale.value) });
  if (app.archivedAt) return t("instances.settings.miniAppsArchivedAt", { time: formatDateTime(app.archivedAt, locale.value) });
  return t("instances.settings.miniAppsNeverOpened");
}

function errorText(error: unknown) {
  return translateApiError(error, t, t("instances.settings.miniAppsOperationFailed"));
}

function resetOperation() {
  operation.value = "";
  operationAppId.value = "";
}

async function refreshSnapshot() {
  operationError.value = "";
  try {
    await props.refresh(props.instance.id);
  } catch (error) {
    operationError.value = errorText(error);
  }
}

function beginUpdate(app: MiniAppRecord) {
  editTargetId.value = app.id;
  updateDraft.projectPath = "";
  operationError.value = "";
}

function closeUpdate() {
  editTargetId.value = "";
  updateDraft.projectPath = "";
}

function openDelete(app: MiniAppRecord) {
  operationError.value = "";
  deleteTarget.value = app;
}

function canUpdate(app: MiniAppRecord) {
  return Boolean(updateDraft.projectPath.trim());
}

async function updateMiniApp(app: MiniAppRecord) {
  if (!canUpdate(app) || busy.value) return;
  operation.value = "update";
  operationAppId.value = app.id;
  operationError.value = "";
  try {
    await sharedControlPlaneClient.miniApps.update(props.instance.id, app.id, {
      expectedRevision: app.revision,
      projectPath: updateDraft.projectPath.trim(),
    });
    closeUpdate();
    await props.refresh(props.instance.id).catch(() => undefined);
    showControlPlaneToast(t("instances.settings.miniAppsUpdated"), "success");
  } catch (error) {
    operationError.value = errorText(error);
  } finally {
    resetOperation();
  }
}

async function archiveMiniApp(app: MiniAppRecord) {
  if (busy.value) return;
  operation.value = "archive";
  operationAppId.value = app.id;
  operationError.value = "";
  try {
    await sharedControlPlaneClient.miniApps.archive(props.instance.id, app.id);
    await props.refresh(props.instance.id).catch(() => undefined);
    showControlPlaneToast(t("instances.settings.miniAppsArchived", { name: app.name }), "success");
  } catch (error) {
    operationError.value = errorText(error);
  } finally {
    resetOperation();
  }
}

async function restoreMiniApp(app: MiniAppRecord) {
  if (busy.value) return;
  operation.value = "restore";
  operationAppId.value = app.id;
  operationError.value = "";
  try {
    await sharedControlPlaneClient.miniApps.restore(props.instance.id, app.id);
    await props.refresh(props.instance.id).catch(() => undefined);
    showControlPlaneToast(t("instances.settings.miniAppsRestored", { name: app.name }), "success");
  } catch (error) {
    operationError.value = errorText(error);
  } finally {
    resetOperation();
  }
}

async function removeMiniApp() {
  const app = deleteTarget.value;
  if (!app || busy.value) return;
  operation.value = "delete";
  operationAppId.value = app.id;
  operationError.value = "";
  try {
    await sharedControlPlaneClient.miniApps.remove(props.instance.id, app.id);
    deleteTarget.value = undefined;
    await props.refresh(props.instance.id).catch(() => undefined);
    showControlPlaneToast(t("instances.settings.miniAppsDeleted", { name: app.name }), "success");
  } catch (error) {
    operationError.value = errorText(error);
  } finally {
    resetOperation();
  }
}

async function saveSettings() {
  if (!validPolicy.value || busy.value) return;
  operation.value = "settings";
  operationError.value = "";
  try {
    await props.updateSettings(props.instance.id, {
      maxActiveApps: Number(maxActiveApps.value),
      idleArchiveAfterMs: idleArchive.value === "never" ? null : Number(idleArchive.value),
    });
    settingsDirty.value = false;
    showControlPlaneToast(t("instances.settings.miniAppsPolicySaved"), "success");
  } catch (error) {
    operationError.value = errorText(error);
  } finally {
    resetOperation();
  }
}
</script>

<style scoped>
.instance-mini-apps {
  display: grid;
  gap: 12px;
}

.instance-mini-apps-toolbar,
.instance-mini-apps-policy,
.instance-mini-app-main,
.instance-mini-apps-editor-actions {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
}

.instance-mini-apps-heading-copy,
.instance-mini-apps-policy-copy,
.instance-mini-apps-editor-heading,
.instance-mini-app-copy {
  display: grid;
  min-width: 0;
  gap: 3px;
}

.instance-mini-apps-heading-copy h3,
.instance-mini-apps-policy-copy strong,
.instance-mini-apps-editor-heading strong {
  margin: 0;
  font-size: 13px;
  font-weight: 500;
}

.instance-mini-apps-heading-copy p,
.instance-mini-apps-policy-copy small,
.instance-mini-apps-editor-heading small,
.instance-mini-app-copy p {
  margin: 0;
  color: var(--text-muted);
  font-size: 12px;
}

.instance-mini-apps-toolbar-actions {
  display: flex;
  flex: 0 0 auto;
  align-items: center;
  gap: 6px;
}

.instance-mini-apps-state,
.instance-mini-apps-empty {
  display: flex;
  min-height: 132px;
  align-items: center;
  justify-content: center;
  flex-direction: column;
  gap: 8px;
  border: 1px solid var(--line);
  border-radius: 8px;
  background: var(--surface-inset);
  color: var(--text-muted);
  font-size: 12px;
  padding: 20px;
  text-align: center;
}

.instance-mini-apps-state-error,
.instance-mini-apps-error,
.instance-mini-apps-warning {
  color: var(--status-danger);
}

.instance-mini-apps-warning {
  border: 1px solid color-mix(in srgb, var(--status-danger) 35%, var(--line));
  border-radius: 6px;
  padding: 8px 10px;
  font-size: 12px;
}

.instance-mini-apps-empty strong {
  color: var(--text-strong);
  font-size: 13px;
  font-weight: 500;
}

.instance-mini-apps-empty span {
  max-width: 460px;
}

.instance-mini-apps-policy {
  flex-wrap: wrap;
  align-items: center;
  border: 1px solid var(--line);
  border-radius: 8px;
  background: var(--surface-inset);
  padding: 12px;
}

.instance-mini-apps-policy-stats {
  display: flex;
  flex-wrap: wrap;
  gap: 6px 12px;
  color: var(--text-muted);
  font-size: 12px;
}

.instance-mini-apps-policy-controls {
  display: flex;
  flex: 1 1 100%;
  align-items: end;
  gap: 8px;
}

.instance-mini-apps-policy-controls label,
.instance-mini-apps-form-grid label,
.instance-mini-apps-checkbox {
  display: grid;
  min-width: 0;
  gap: 5px;
  color: var(--text-muted);
  font-size: 12px;
}

.instance-mini-apps-policy-controls label:first-child {
  width: 132px;
}

.instance-mini-apps-policy-controls label:nth-child(2) {
  width: 190px;
}

.instance-mini-apps-policy-controls :deep(input) {
  max-width: 132px;
}

.instance-mini-apps-editor {
  display: grid;
  gap: 12px;
  border: 1px solid var(--line);
  border-radius: 8px;
  background: var(--surface-inset);
  padding: 12px;
}

.instance-mini-apps-editor-inline {
  margin-top: 10px;
}

.instance-mini-apps-form-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px;
}

.instance-mini-apps-form-wide {
  grid-column: 1 / -1;
}

.instance-mini-apps-form-grid small {
  color: var(--text-subtle);
  font-size: 12px;
  overflow-wrap: anywhere;
}

.instance-mini-apps-checkbox {
  display: flex;
  align-items: center;
}

.instance-mini-apps-editor-actions {
  align-items: center;
  justify-content: flex-end;
}

.instance-mini-apps-list {
  display: grid;
  gap: 8px;
}

.instance-mini-app-row {
  display: grid;
  gap: 10px;
  border: 1px solid var(--line);
  border-radius: 8px;
  background: var(--surface-raised);
  padding: 12px;
}

.instance-mini-app-row[data-status="archived"] {
  background: var(--surface-inset);
}

.instance-mini-app-main {
  align-items: center;
}

.instance-mini-app-icon {
  display: grid;
  width: 30px;
  height: 30px;
  flex: 0 0 auto;
  place-items: center;
  border-radius: 7px;
  background: var(--surface-inset);
  color: var(--text-muted);
}

.instance-mini-app-title {
  display: flex;
  min-width: 0;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
}

.instance-mini-app-title strong {
  overflow: hidden;
  color: var(--text-strong);
  font-size: 13px;
  font-weight: 500;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.instance-mini-app-copy {
  flex: 1 1 auto;
}

.instance-mini-app-meta {
  display: flex;
  flex-wrap: wrap;
  gap: 4px 12px;
  color: var(--text-subtle);
  font-size: 12px;
}

.instance-mini-app-actions {
  display: flex;
  flex: 0 0 auto;
  align-items: center;
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: 3px;
}

.instance-mini-app-delete {
  color: var(--status-danger);
}

.instance-mini-app-operation {
  display: flex;
  align-items: center;
  gap: 6px;
  color: var(--text-muted);
  font-size: 12px;
}

.instance-mini-apps-error {
  margin: 0;
  font-size: 12px;
}

.instance-mini-apps-dialog-error {
  margin: 0;
  color: var(--status-danger);
  font-size: 12px;
}

@media (max-width: 760px) {
  .instance-mini-apps-toolbar,
  .instance-mini-app-main,
  .instance-mini-apps-policy-controls {
    align-items: stretch;
    flex-direction: column;
  }

  .instance-mini-apps-toolbar-actions,
  .instance-mini-app-actions {
    justify-content: flex-start;
  }

  .instance-mini-apps-policy-controls label:first-child,
  .instance-mini-apps-policy-controls label:nth-child(2) {
    width: 100%;
  }

  .instance-mini-apps-form-grid {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>

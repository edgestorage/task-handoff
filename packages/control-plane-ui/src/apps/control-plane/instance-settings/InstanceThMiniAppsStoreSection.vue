<template>
  <section class="th-mini-app-store">
    <div v-if="!storeSnapshot && storeLoading" class="th-mini-app-store-state" role="status">
      <LoaderCircle class="animate-spin motion-reduce:animate-none" :size="18" />
      {{ t("instances.settings.thMiniAppStoreLoading") }}
    </div>
    <div v-else-if="!storeSnapshot" class="th-mini-app-store-state th-mini-app-store-state-error" role="alert">
      <span>{{ storeError || t("instances.settings.thMiniAppStoreUnavailable") }}</span>
      <Button size="sm" variant="outline" :disabled="storeLoading" @click="reloadStore">{{ t("instances.settings.retry") }}</Button>
    </div>
    <template v-else>
      <Dialog v-model:open="sourcesOpen">
        <div class="th-mini-app-store-toolbar">
          <label v-if="!embedded" class="th-mini-app-store-search">
            <Search :size="14" aria-hidden="true" />
            <ControlPlaneInput v-model="searchQuery" type="search" :aria-label="t('instances.settings.miniSearchStore')" :placeholder="t('instances.settings.miniSearchStore')" />
          </label>
          <span v-else class="th-mini-app-store-count">
            {{ unavailable ? t('instances.settings.thMiniAppStoreTitle') : t('instances.settings.thMiniAppStoreCandidateCount', { count: filteredCandidates.length }) }}
          </span>
          <div class="th-mini-app-store-toolbar-actions">
            <Button v-if="!unavailable" size="icon-sm" variant="ghost" :disabled="controlsDisabled" :title="t('instances.settings.thMiniAppStoreRefresh')" :aria-label="t('instances.settings.thMiniAppStoreRefresh')" @click="refreshStoreSnapshot">
              <RefreshCw :class="{ 'animate-spin motion-reduce:animate-none': storeLoading || operation === 'refresh-store' }" :size="15" />
            </Button>
            <DialogTrigger as-child>
              <Button size="sm" variant="ghost">
                <Settings2 :size="14" />{{ t('instances.settings.miniManageSources') }}
              </Button>
            </DialogTrigger>
          </div>
        </div>
        <div v-if="displayedError && !sourcesOpen" class="th-mini-app-store-error" role="alert">{{ displayedError }}</div>
        <div v-else-if="!unavailable && (failedSourceCount || staleSourceCount)" class="th-mini-app-store-stale-notice" role="status">
          <TriangleAlert :size="15" aria-hidden="true" />
          <span v-if="failedSourceCount">{{ t('instances.settings.miniSourcesFailed', { count: failedSourceCount }) }}</span>
          <span v-if="staleSourceCount">{{ t('instances.settings.thMiniAppStoreStaleSourceNotice', { count: staleSourceCount }) }}</span>
        </div>
        <DialogContent class="mini-app-sources-dialog" :style="{ width: 'min(640px, calc(100% - 32px))', maxWidth: 'none', gridTemplateRows: 'auto minmax(0, 1fr)' }">
          <DialogHeader>
            <DialogTitle>{{ t('instances.settings.miniManageSources') }}</DialogTitle>
            <DialogDescription>{{ t('instances.settings.thMiniAppStoreSourcesDescription') }}</DialogDescription>
          </DialogHeader>
          <DialogClose as-child>
            <Button class="absolute right-3 top-3" variant="ghost" size="icon-sm" :aria-label="t('common.actions.close')"><X :size="16" /></Button>
          </DialogClose>
          <ScrollArea :horizontal="false" class="min-h-0 min-w-0">
            <section class="th-mini-app-store-sources">
              <div class="th-mini-app-store-trust">
                <ShieldAlert :size="15" aria-hidden="true" />
                <span>{{ t('instances.settings.thMiniAppStoreTrustNotice') }}</span>
              </div>
              <div v-if="operationError && !removeSourceTarget" class="th-mini-app-store-error" role="alert">{{ operationError }}</div>
              <form class="th-mini-app-store-source-add" @submit.prevent="addSource">
                <ControlPlaneInput
                  v-model="sourceUrlDraft"
                  autocomplete="off"
                  :spellcheck="false"
                  maxlength="4096"
                  :disabled="controlsDisabled"
                  :aria-label="t('instances.settings.thMiniAppStoreSourceAddLabel')"
                  :placeholder="t('instances.settings.thMiniAppStoreSourceAddPlaceholder')"
                />
                <Button type="submit" size="sm" :disabled="controlsDisabled || !sourceUrlDraft.trim()">
                  <LoaderCircle v-if="operation === 'add'" class="animate-spin motion-reduce:animate-none" :size="13" />
                  <Plus v-else :size="13" />
                  {{ operation === "add" ? t("instances.settings.thMiniAppStoreSourceAdding") : t("instances.settings.thMiniAppStoreSourceAdd") }}
                </Button>
              </form>

              <div class="th-mini-app-store-source-list">
                <article v-for="source in orderedSources" :key="source.id" class="th-mini-app-store-source-card" :data-enabled="source.enabled">
                  <div class="th-mini-app-store-source-main">
                    <span class="th-mini-app-store-icon" aria-hidden="true"><Store :size="16" /></span>
                    <div class="th-mini-app-store-source-copy">
                      <div class="th-mini-app-store-source-title">
                        <strong>{{ source.kind === "official" ? t("instances.settings.thMiniAppStoreSourceOfficial") : t("instances.settings.thMiniAppStoreSourceThirdParty") }}</strong>
                        <Badge :variant="sourceStatusVariant(source.status)">{{ sourceStatusLabel(source.status) }}</Badge>
                        <Badge v-if="source.kind !== 'official'" :variant="source.enabled ? 'default' : 'secondary'">
                          {{ source.enabled ? t("common.status.enabled") : t("common.status.disabled") }}
                        </Badge>
                      </div>
                      <span class="th-mini-app-store-source-url">{{ source.url }}</span>
                      <div v-if="source.lastSuccessAt || source.lastAttemptAt" class="th-mini-app-store-meta">
                        <span v-if="source.lastSuccessAt && source.status === 'ready'">{{ t("instances.settings.thMiniAppStoreSourceLastSuccess", { time: formatDateTime(source.lastSuccessAt, locale) }) }}</span>
                        <span v-else-if="source.lastAttemptAt">{{ t("instances.settings.thMiniAppStoreSourceLastAttempt", { time: formatDateTime(source.lastAttemptAt, locale) }) }}</span>
                      </div>
                      <p v-if="source.lastError" class="th-mini-app-store-source-error">{{ t("instances.settings.thMiniAppStoreSourceLastError", { error: source.lastError }) }}</p>
                    </div>
                    <div class="th-mini-app-store-actions">
                      <Button
                        v-if="source.kind !== 'official'"
                        size="sm"
                        variant="ghost"
                        :disabled="controlsDisabled"
                        @click="toggleSource(source)"
                      >
                        <LoaderCircle v-if="sourceBusy(source, 'toggle')" class="animate-spin motion-reduce:animate-none" :size="13" />
                        <Pause v-else-if="source.enabled" :size="13" />
                        <Play v-else :size="13" />
                        {{ source.enabled ? t("instances.settings.thMiniAppStoreSourceDisable") : t("instances.settings.thMiniAppStoreSourceEnable") }}
                      </Button>
                      <Button size="sm" variant="ghost" :disabled="controlsDisabled" @click="refreshSource(source)">
                        <LoaderCircle v-if="sourceBusy(source, 'refresh')" class="animate-spin motion-reduce:animate-none" :size="13" />
                        <RefreshCw v-else :size="13" />
                        {{ sourceBusy(source, "refresh") ? t("instances.settings.thMiniAppStoreSourceRefreshing") : t("instances.settings.thMiniAppStoreSourceRefresh") }}
                      </Button>
                      <Button
                        v-if="source.kind !== 'official'"
                        size="sm"
                        variant="ghost"
                        class="th-mini-app-store-remove"
                        :disabled="controlsDisabled"
                        @click="openRemoveSource(source)"
                      >
                        <Trash2 :size="13" />
                        {{ t("instances.settings.thMiniAppStoreSourceRemove") }}
                      </Button>
                    </div>
                  </div>
                </article>
              </div>
            </section>
          </ScrollArea>
        </DialogContent>
      </Dialog>

      <section class="th-mini-app-store-candidates" :aria-busy="controlsDisabled">
        <div v-if="unavailable" class="th-mini-app-store-empty" role="status">
          <CloudOff :size="24" aria-hidden="true" />
          <span>{{ t('instances.settings.miniStoreLoadFailed') }}</span>
          <Button size="sm" variant="outline" :disabled="controlsDisabled" @click="refreshStoreSnapshot">
            <RefreshCw :size="14" :class="{ 'animate-spin motion-reduce:animate-none': operation === 'refresh-store' }" />{{ t('instances.settings.retry') }}
          </Button>
        </div>
        <div v-else-if="!filteredCandidates.length" class="th-mini-app-store-empty" role="status">
          <component :is="searchQuery.trim() ? Search : Boxes" :size="24" aria-hidden="true" />
          <span>{{ searchQuery.trim() ? t("instances.settings.thMiniAppStoreCandidatesNoMatch") : t("instances.settings.thMiniAppStoreCandidatesEmpty") }}</span>
          <Button v-if="searchQuery.trim()" size="sm" variant="outline" @click="searchQuery = ''">{{ t('instances.settings.miniClearSearch') }}</Button>
        </div>
        <div v-else class="th-mini-app-store-candidate-list">
          <article v-for="view in filteredCandidates" :key="view.candidate.miniAppId" class="th-mini-app-store-candidate-card">
            <div class="th-mini-app-store-candidate-main">
              <span class="th-mini-app-store-icon" aria-hidden="true">
                <img v-if="view.selected?.iconUrl && !failedImages.has(view.selected.iconUrl)" :key="view.selected.iconUrl" :src="view.selected.iconUrl"
                  alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer" @error="failedImages.add(view.selected.iconUrl)" />
                <Boxes v-else :size="18" />
              </span>
              <div class="th-mini-app-store-candidate-copy">
                <div class="th-mini-app-store-candidate-title">
                  <strong>{{ view.name }}</strong>
                  <Badge variant="outline">{{ t("instances.settings.thMiniAppStoreCandidateVersion", { version: view.versionLabel }) }}</Badge>
                  <Badge v-if="view.installed" variant="secondary">{{ t("instances.settings.thMiniAppStoreCandidateInstalled") }}</Badge>
                  <Badge v-if="view.installed?.storeOrigin?.locallyModified" variant="secondary">{{ t("instances.settings.thMiniAppStoreCandidateLocalModified") }}</Badge>
                  <Badge v-if="view.hasStaleSource" variant="outline">{{ t("instances.settings.thMiniAppStoreCandidateStaleSource") }}</Badge>
                </div>
                <p>{{ view.description || t("instances.settings.thMiniAppStoreCandidateNoDescription") }}</p>
                <div class="th-mini-app-store-meta">
                  <span v-if="view.selected">{{ formatBytes(view.selected.sizeBytes, locale) }}</span>
                  <span v-if="view.installed?.storeOrigin">{{ t("instances.settings.thMiniAppStoreInstalledVersion", { version: view.installed.storeOrigin.version }) }}</span>
                  <span v-if="view.sources.length" :title="sourceSummary(view.sources)">{{ sourceSummary(view.sources, true) }}</span>
                </div>
                <p v-if="view.candidate.conflict" class="th-mini-app-store-conflict" role="alert">{{ view.candidate.conflict.message }}</p>
              </div>
              <img v-if="view.selected?.imageUrl && !failedImages.has(view.selected.imageUrl)" :key="view.selected.imageUrl" class="th-mini-app-store-preview"
                :src="view.selected.imageUrl" :alt="view.name" loading="lazy" decoding="async" referrerpolicy="no-referrer" @error="failedImages.add(view.selected.imageUrl)" />
              <div class="th-mini-app-store-candidate-actions">
                <Button v-if="canAct(view.state)" size="sm" :disabled="controlsDisabled" @click="openInstall(view)">
                  <Download v-if="view.state === 'install'" :size="13" />
                  <RefreshCw v-else :size="13" />
                  {{ candidateStateLabel(view.state) }}
                </Button>
                <Button v-else-if="embedded && view.state === 'current' && view.installed && canOpenThMiniAppTab(view.installed)" size="sm" variant="outline" @click="$emit('open', view.installed.id)">
                  <ExternalLink :size="13" />{{ t('common.actions.open') }}
                </Button>
                <span v-else class="th-mini-app-store-state-label" :data-state="view.state">{{ candidateStateLabel(view.state) }}</span>
              </div>
            </div>
          </article>
        </div>
      </section>
    </template>

    <AlertDialog :open="Boolean(removeSourceTarget)" @update:open="(open) => { if (!open && !removeSourcePending) closeRemoveSource() }">
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{{ t("instances.settings.thMiniAppStoreSourceRemoveTitle") }}</AlertDialogTitle>
          <AlertDialogDescription>{{ t("instances.settings.thMiniAppStoreSourceRemoveDescription") }}</AlertDialogDescription>
        </AlertDialogHeader>
        <p v-if="removeSourceTarget" class="th-mini-app-store-dialog-source">{{ removeSourceTarget.url }}</p>
        <p v-if="operationError" class="th-mini-app-store-dialog-error" role="alert">{{ operationError }}</p>
        <AlertDialogFooter>
          <AlertDialogCancel :disabled="removeSourcePending">{{ t("instances.settings.cancel") }}</AlertDialogCancel>
          <Button variant="destructive" :disabled="removeSourcePending" @click="confirmRemoveSource">
            <LoaderCircle v-if="removeSourcePending" class="animate-spin motion-reduce:animate-none" :size="13" />
            {{ removeSourcePending ? t("instances.settings.thMiniAppStoreSourceRemoving") : t("instances.settings.thMiniAppStoreSourceRemoveConfirm") }}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>

    <AlertDialog :open="installOpen" @update:open="(open) => { if (!open && !installPending) closeInstall() }">
      <AlertDialogContent class="th-mini-app-store-dialog">
        <AlertDialogHeader>
          <AlertDialogTitle>{{ installDialogTitle }}</AlertDialogTitle>
          <AlertDialogDescription>{{ installDialogDescription }}</AlertDialogDescription>
        </AlertDialogHeader>
        <template v-if="installCandidateView && installVersion">
          <dl class="th-mini-app-store-dialog-summary">
            <div><dt>{{ t("instances.settings.thMiniAppStoreTargetInstance") }}</dt><dd>{{ instance.name }}</dd></div>
            <div><dt>{{ t("instances.settings.thMiniAppStoreMiniAppId") }}</dt><dd><code>{{ installCandidateView.candidate.miniAppId }}</code></dd></div>
            <div><dt>{{ t("instances.settings.thMiniAppStoreVersionLabel") }}</dt><dd>{{ installVersion.version }}</dd></div>
            <div><dt>{{ t("instances.settings.thMiniAppStorePackageSize") }}</dt><dd>{{ formatBytes(installVersion.sizeBytes, locale) }}</dd></div>
          </dl>
          <div class="th-mini-app-store-dialog-provenance">
            <span>{{ t("instances.settings.thMiniAppStoreProvenance") }}</span>
            <strong>{{ sourceSummary(installSources) || t("instances.settings.thMiniAppStoreSourceOfficial") }}</strong>
          </div>
          <p v-if="installCandidateView.candidate.conflict" class="th-mini-app-store-dialog-error" role="alert">
            {{ t("instances.settings.thMiniAppStoreConflictBlocked") }} · {{ installCandidateView.candidate.conflict.message }}
          </p>
          <label v-if="installRequiresOverwrite" class="th-mini-app-store-overwrite">
            <Checkbox :model-value="overwriteConfirmed" :disabled="installPending" @update:model-value="overwriteConfirmed = $event === true" />
            <span>
              <strong>{{ t("instances.settings.thMiniAppStoreOverwriteLocalChanges") }}</strong>
              <small>{{ t("instances.settings.thMiniAppStoreLocalModificationWarning") }}</small>
            </span>
          </label>
        </template>
        <p v-if="installError" class="th-mini-app-store-dialog-error" role="alert">{{ installError }}</p>
        <AlertDialogFooter>
          <AlertDialogCancel :disabled="installPending">{{ t("instances.settings.cancel") }}</AlertDialogCancel>
          <Button :disabled="!installCanConfirm" @click="confirmInstall">
            <LoaderCircle v-if="installPending" class="animate-spin motion-reduce:animate-none" :size="13" />
            {{ installConfirmLabel }}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  </section>
</template>

<script setup lang="ts">
import { computed, onMounted, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { Boxes, CloudOff, Download, ExternalLink, LoaderCircle, Pause, Play, Plus, RefreshCw, Search, Settings2, ShieldAlert, Store, Trash2, TriangleAlert, X } from "@lucide/vue";
import type {
  ThMiniAppCatalogMutationResult,
  ThMiniAppCatalogSnapshot,
  ThMiniAppCatalogSource,
  ThMiniAppCatalogSourceCreateInput,
  ThMiniAppCatalogSourceStatus,
  ThMiniAppCatalogSourceUpdateInput,
  ThMiniAppStoreInstallInput,
  ThMiniAppStoreInstallResult,
} from "@task-handoff/protocol/th-mini-app-catalog";
import { canOpenThMiniAppTab, type ThMiniAppRecord } from "@task-handoff/protocol/th-mini-apps";
import type { InstanceBoardItem } from "../../../api/types";
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "../../../components/ui/alert-dialog";
import { Badge } from "../../../components/ui/badge";
import { Button } from "../../../components/ui/button";
import { Checkbox } from "../../../components/ui/checkbox";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "../../../components/ui/dialog";
import { ScrollArea } from "../../../components/ui/scroll-area";
import { translateApiError } from "../../../i18n/apiError";
import { useControlPlaneLocale } from "../../../i18n/index";
import { formatBytes, formatDateTime } from "../../../i18n/presentation";
import ControlPlaneInput from "../shared/ControlPlaneInput.vue";
import { showControlPlaneToast } from "../useControlPlaneToasts";
import {
  canActOnThMiniAppStoreCandidate,
  findInstalledStoreApp,
  selectedThMiniAppStoreVersion,
  thMiniAppStoreCandidateLabel,
  thMiniAppStoreCandidateSources,
  thMiniAppStoreCandidateState,
  type ThMiniAppStoreCandidateState,
} from "../thMiniAppStoreModel";

const props = defineProps<{
  embedded?: boolean;
  instance: InstanceBoardItem;
  installedApps: readonly ThMiniAppRecord[];
  storeSnapshot?: ThMiniAppCatalogSnapshot;
  storeLoading: boolean;
  storeError: string;
  ensureStore: () => Promise<unknown>;
  refreshStore: () => Promise<unknown>;
  addSource: (input: ThMiniAppCatalogSourceCreateInput) => Promise<ThMiniAppCatalogMutationResult>;
  updateSource: (sourceId: string, input: ThMiniAppCatalogSourceUpdateInput) => Promise<ThMiniAppCatalogMutationResult>;
  refreshSource: (sourceId: string) => Promise<ThMiniAppCatalogMutationResult>;
  removeSource: (sourceId: string) => Promise<ThMiniAppCatalogMutationResult>;
  install: (instanceId: string, input: Omit<ThMiniAppStoreInstallInput, "instanceId">) => Promise<ThMiniAppStoreInstallResult>;
}>();

const { t } = useI18n();
const { locale } = useControlPlaneLocale();
const sourceUrlDraft = ref("");
defineEmits<{ open: [appId: string] }>();
const searchQuery = defineModel<string>("search", { default: "" });
const sourcesOpen = ref(false);
const operation = ref("");
const operationError = ref("");
const installError = ref("");
const removeSourceTarget = ref<ThMiniAppCatalogSource>();
const installTarget = ref("");
const installPending = ref(false);
const overwriteConfirmed = ref(false);
const forceOverwriteRequired = ref(false);

const orderedSources = computed(() => [...(props.storeSnapshot?.sources || [])].sort((left, right) => {
  if (left.kind !== right.kind) return left.kind === "official" ? -1 : 1;
  return left.url.localeCompare(right.url);
}));

const failedImages = ref(new Set<string>());
watch(() => props.storeSnapshot, () => failedImages.value.clear());
const allCandidateViews = computed(() => (props.storeSnapshot?.candidates || []).map((candidate) => {
  const selected = selectedThMiniAppStoreVersion(candidate);
  const installed = findInstalledStoreApp(props.installedApps, candidate.miniAppId);
  const label = thMiniAppStoreCandidateLabel(candidate, locale.value);
  const sources = thMiniAppStoreCandidateSources(candidate, props.storeSnapshot?.sources || []);
  return {
    candidate,
    installed,
    selected,
    sources,
    state: thMiniAppStoreCandidateState(candidate, installed),
    versionLabel: selected?.version || candidate.conflict?.version || candidate.versions[0]?.version || "",
    hasStaleSource: sources.some((source) => source.status === "stale" || source.status === "error"),
    name: label.name,
    description: label.description,
  };
}));

const filteredCandidates = computed(() => {
  const query = searchQuery.value.trim().toLocaleLowerCase(locale.value);
  if (!query) return allCandidateViews.value;
  return allCandidateViews.value.filter((view) => [
    view.name,
    view.description,
    view.candidate.miniAppId,
    view.selected?.version || "",
    view.installed?.storeOrigin?.version || "",
    ...view.sources.map((source) => source.url),
  ].some((value) => value?.toLocaleLowerCase(locale.value).includes(query)));
});

const enabledSources = computed(() => orderedSources.value.filter((source) => source.enabled));
const staleSourceCount = computed(() => enabledSources.value.filter((source) => source.status === "stale").length);
const failedSourceCount = computed(() => enabledSources.value.filter((source) => source.status === "error").length);
const unavailable = computed(() => !allCandidateViews.value.length && enabledSources.value.length > 0
  && failedSourceCount.value + staleSourceCount.value === enabledSources.value.length);
const displayedError = computed(() => operationError.value || props.storeError);
const controlsDisabled = computed(() => props.storeLoading || Boolean(operation.value) || installPending.value);
const removeSourcePending = computed(() => Boolean(
  removeSourceTarget.value && operation.value === sourceOperationKey(removeSourceTarget.value, "remove"),
));
const installCandidateView = computed(() => allCandidateViews.value.find((view) => view.candidate.miniAppId === installTarget.value));
const installVersion = computed(() => installCandidateView.value ? selectedThMiniAppStoreVersion(installCandidateView.value.candidate) : undefined);
const installSources = computed(() => installCandidateView.value
  ? thMiniAppStoreCandidateSources(installCandidateView.value.candidate, props.storeSnapshot?.sources || [])
  : []);
const installOpen = computed(() => Boolean(installTarget.value && installCandidateView.value));
const installRequiresOverwrite = computed(() => forceOverwriteRequired.value || Boolean(installCandidateView.value?.installed?.storeOrigin?.locallyModified));
const installCanConfirm = computed(() => Boolean(
  installCandidateView.value
  && canActOnThMiniAppStoreCandidate(installCandidateView.value.state)
  && !installPending.value
  && (!installRequiresOverwrite.value || overwriteConfirmed.value),
));
const installDialogTitle = computed(() => {
  const name = installCandidateView.value?.name || installTarget.value;
  return t(installCandidateView.value?.state === "update"
    ? "instances.settings.thMiniAppStoreUpdateTitle"
    : "instances.settings.thMiniAppStoreInstallTitle", { name });
});
const installDialogDescription = computed(() => t(installCandidateView.value?.state === "update"
  ? "instances.settings.thMiniAppStoreUpdateDescription"
  : "instances.settings.thMiniAppStoreInstallDescription"));
const installConfirmLabel = computed(() => {
  const update = installCandidateView.value?.state === "update";
  if (installPending.value) return t(update
    ? "instances.settings.thMiniAppStoreConfirmingUpdate"
    : "instances.settings.thMiniAppStoreConfirmingInstall");
  return t(update
    ? "instances.settings.thMiniAppStoreConfirmUpdate"
    : "instances.settings.thMiniAppStoreConfirmInstall");
});

onMounted(() => { void props.ensureStore(); });
watch(sourcesOpen, () => { operationError.value = ""; });
watch(() => props.instance.id, () => {
  sourcesOpen.value = false;
  sourceUrlDraft.value = "";
  searchQuery.value = "";
  operation.value = "";
  operationError.value = "";
  installError.value = "";
  removeSourceTarget.value = undefined;
  installTarget.value = "";
  installPending.value = false;
  overwriteConfirmed.value = false;
  forceOverwriteRequired.value = false;
});

watch(allCandidateViews, (views) => {
  if (installTarget.value && !views.some((view) => view.candidate.miniAppId === installTarget.value)) closeInstall();
});

function sourceOperationKey(source: ThMiniAppCatalogSource, action: "toggle" | "refresh" | "remove") {
  return `source:${source.id}:${action}`;
}

function sourceBusy(source: ThMiniAppCatalogSource, action: "toggle" | "refresh") {
  return operation.value === sourceOperationKey(source, action);
}

function errorText(error: unknown) {
  return translateApiError(error, t, t("instances.settings.thMiniAppStoreOperationFailed"));
}

function sourceStatusLabel(status: ThMiniAppCatalogSourceStatus) {
  switch (status) {
    case "ready": return t("instances.settings.thMiniAppStoreSourceStatusReady");
    case "stale": return t("instances.settings.thMiniAppStoreSourceStatusStale");
    case "error": return t("instances.settings.thMiniAppStoreSourceStatusError");
    case "pending": return t("instances.settings.thMiniAppStoreSourceStatusPending");
  }
}

function sourceStatusVariant(status: ThMiniAppCatalogSourceStatus): "default" | "secondary" | "destructive" | "outline" {
  if (status === "ready") return "default";
  if (status === "error") return "destructive";
  if (status === "stale") return "outline";
  return "secondary";
}

function sourceSummary(sources: readonly ThMiniAppCatalogSource[], compact = false) {
  return sources.map((source) => {
    if (source.kind === "official") return t("instances.settings.thMiniAppStoreSourceOfficial");
    return compact ? new URL(source.url).host : source.url;
  }).join(" · ");
}

function candidateStateLabel(state: ThMiniAppStoreCandidateState) {
  switch (state) {
    case "install": return t("instances.settings.thMiniAppStoreCandidateInstall");
    case "update": return t("instances.settings.thMiniAppStoreCandidateUpdate");
    case "current": return t("instances.settings.thMiniAppStoreCandidateCurrent");
    case "conflict": return t("instances.settings.thMiniAppStoreCandidateConflict");
    case "downgrade": return t("instances.settings.thMiniAppStoreCandidateDowngrade");
    case "archived": return t("instances.settings.thMiniAppStoreCandidateArchived");
    case "unavailable": return t("instances.settings.thMiniAppStoreCandidateUnavailable");
  }
}

function canAct(state: ThMiniAppStoreCandidateState) {
  return canActOnThMiniAppStoreCandidate(state);
}

async function reloadStore() {
  operationError.value = "";
  await props.ensureStore();
}

async function refreshStoreSnapshot() {
  if (controlsDisabled.value) return;
  operation.value = "refresh-store";
  operationError.value = "";
  try {
    for (const source of enabledSources.value) await props.refreshSource(source.id);
    if (!enabledSources.value.length) await props.refreshStore();
  } catch (error) {
    operationError.value = errorText(error);
  } finally {
    operation.value = "";
  }
}

async function addSource() {
  const url = sourceUrlDraft.value.trim();
  if (!url || controlsDisabled.value) return;
  const knownSourceIds = new Set((props.storeSnapshot?.sources || []).map((source) => source.id));
  operation.value = "add";
  operationError.value = "";
  try {
    const result = await props.addSource({ url });
    sourceUrlDraft.value = "";
    const added = result.snapshot.sources.find((source) => !knownSourceIds.has(source.id));
    if (added?.status === "error") {
      operationError.value = added.lastError || t("instances.settings.thMiniAppStoreSourceRefreshFailed");
      showControlPlaneToast(t("instances.settings.thMiniAppStoreSourceAddedRefreshFailed"), "error");
    } else {
      showControlPlaneToast(t("instances.settings.thMiniAppStoreSourceAdded"), "success");
    }
  } catch (error) {
    operationError.value = errorText(error);
  } finally {
    operation.value = "";
  }
}

async function toggleSource(source: ThMiniAppCatalogSource) {
  if (controlsDisabled.value) return;
  operation.value = sourceOperationKey(source, "toggle");
  operationError.value = "";
  try {
    await props.updateSource(source.id, { enabled: !source.enabled });
    showControlPlaneToast(t("instances.settings.thMiniAppStoreSourceUpdated"), "success");
  } catch (error) {
    operationError.value = errorText(error);
  } finally {
    operation.value = "";
  }
}

async function refreshSource(source: ThMiniAppCatalogSource) {
  if (controlsDisabled.value) return;
  operation.value = sourceOperationKey(source, "refresh");
  operationError.value = "";
  try {
    const result = await props.refreshSource(source.id);
    const refreshed = result.snapshot.sources.find((entry) => entry.id === source.id);
    if (refreshed && (refreshed.status === "error" || refreshed.status === "stale")) {
      operationError.value = refreshed.lastError || t("instances.settings.thMiniAppStoreSourceRefreshFailed");
      showControlPlaneToast(t("instances.settings.thMiniAppStoreSourceRefreshFailed"), "error");
    } else {
      showControlPlaneToast(t("instances.settings.thMiniAppStoreSourceRefreshed"), "success");
    }
  } catch (error) {
    operationError.value = errorText(error);
  } finally {
    operation.value = "";
  }
}

function openRemoveSource(source: ThMiniAppCatalogSource) {
  operationError.value = "";
  removeSourceTarget.value = source;
}

function closeRemoveSource() {
  if (operation.value) return;
  removeSourceTarget.value = undefined;
  operationError.value = "";
}

async function confirmRemoveSource() {
  const source = removeSourceTarget.value;
  if (!source || operation.value) return;
  operation.value = sourceOperationKey(source, "remove");
  operationError.value = "";
  try {
    await props.removeSource(source.id);
    removeSourceTarget.value = undefined;
    showControlPlaneToast(t("instances.settings.thMiniAppStoreSourceRemoved"), "success");
  } catch (error) {
    operationError.value = errorText(error);
  } finally {
    operation.value = "";
  }
}

function openInstall(view: (typeof allCandidateViews.value)[number]) {
  if (!canAct(view.state) || controlsDisabled.value) return;
  installTarget.value = view.candidate.miniAppId;
  overwriteConfirmed.value = false;
  forceOverwriteRequired.value = false;
  installError.value = "";
}

function closeInstall() {
  if (installPending.value) return;
  installTarget.value = "";
  overwriteConfirmed.value = false;
  forceOverwriteRequired.value = false;
  installError.value = "";
}

async function confirmInstall() {
  const view = installCandidateView.value;
  const version = installVersion.value;
  if (!view || !version || !installCanConfirm.value) return;
  installPending.value = true;
  installError.value = "";
  try {
    const result = await props.install(props.instance.id, {
      miniAppId: view.candidate.miniAppId,
      clientRequestId: crypto.randomUUID(),
      overwriteLocalChanges: installRequiresOverwrite.value && overwriteConfirmed.value,
      ...(view.installed?.storeOrigin ? { expectedRevision: view.installed.revision } : {}),
    });
    const name = view.name;
    installTarget.value = "";
    overwriteConfirmed.value = false;
    forceOverwriteRequired.value = false;
    showControlPlaneToast(t(result.created
      ? "instances.settings.thMiniAppStoreInstallSucceeded"
      : "instances.settings.thMiniAppStoreUpdateSucceeded", { name }), "success");
  } catch (error) {
    const code = error && typeof error === "object" ? (error as { code?: unknown }).code : undefined;
    if (code === "TH_MINI_APP_STORE_LOCAL_MODIFICATIONS") forceOverwriteRequired.value = true;
    installError.value = errorText(error);
  } finally {
    installPending.value = false;
  }
}
</script>

<style scoped>
.th-mini-app-store {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  container: store / inline-size;
  gap: 12px;
}

.th-mini-app-store-toolbar,
.th-mini-app-store-source-main,
.th-mini-app-store-candidate-main {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
}

.th-mini-app-store-toolbar {
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}

.th-mini-app-store-source-copy,
.th-mini-app-store-candidate-copy {
  display: grid;
  min-width: 0;
  gap: 3px;
}

.th-mini-app-store-source-title strong,
.th-mini-app-store-candidate-title strong {
  margin: 0;
  color: var(--text-strong);
  font-size: 13px;
  font-weight: 500;
}

.th-mini-app-store-candidate-copy p {
  margin: 0;
  color: var(--text-muted);
  font-size: 12px;
  line-height: 1.5;
  overflow-wrap: anywhere;
}

.th-mini-app-store-toolbar-actions,
.th-mini-app-store-actions,
.th-mini-app-store-candidate-actions {
  display: flex;
  flex: 0 0 auto;
  align-items: center;
  flex-wrap: wrap;
  gap: 4px;
}

.th-mini-app-store-trust,
.th-mini-app-store-stale-notice,
.th-mini-app-store-error {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  border: 1px solid var(--line);
  border-radius: 8px;
  background: var(--surface-inset);
  padding: 9px 11px;
  color: var(--text-muted);
  font-size: 12px;
}

.th-mini-app-store-trust svg,
.th-mini-app-store-stale-notice svg {
  flex: 0 0 auto;
  margin-top: 1px;
}

.th-mini-app-store-stale-notice {
  border-color: color-mix(in srgb, var(--status-warning) 35%, var(--line));
  background: var(--status-warning-bg);
  color: var(--status-warning);
}

.th-mini-app-store-error,
.th-mini-app-store-source-error,
.th-mini-app-store-conflict,
.th-mini-app-store-dialog-error {
  color: var(--status-danger);
}

.th-mini-app-store-error {
  border-color: color-mix(in srgb, var(--status-danger) 35%, var(--line));
  background: var(--status-danger-bg);
}

.th-mini-app-store-state,
.th-mini-app-store-empty {
  display: flex;
  min-height: 220px;
  align-items: center;
  justify-content: center;
  flex-direction: column;
  gap: 8px;
  color: var(--text-muted);
  font-size: 13px;
  padding: 20px;
  text-align: center;
}

.th-mini-app-store-sources,
.th-mini-app-store-candidates {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 10px;
}

.th-mini-app-store-sources {
  container: sources / inline-size;
  padding: 2px 8px 2px 2px;
}

.th-mini-app-store-count {
  flex: 0 0 auto;
  color: var(--text-muted);
  font-size: 12px;
}

.th-mini-app-store-source-add {
  display: flex;
  align-items: center;
  gap: 8px;
}

.th-mini-app-store-source-add :deep(input) {
  flex: 1 1 auto;
  min-width: 0;
}

.th-mini-app-store-source-list,
.th-mini-app-store-candidate-list {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 8px;
}

.th-mini-app-store-candidate-list {
  grid-template-columns: repeat(auto-fill, minmax(min(100%, 336px), 1fr));
  align-items: start;
  gap: 12px;
}

.th-mini-app-store-source-card,
.th-mini-app-store-candidate-card {
  border: 1px solid var(--line);
  border-radius: 8px;
  background: var(--surface-raised);
  padding: 11px 12px;
}

.th-mini-app-store-source-card[data-enabled="false"] {
  background: var(--surface-inset);
}

.th-mini-app-store-source-main,
.th-mini-app-store-candidate-main {
  align-items: center;
}

.th-mini-app-store-source-main { flex-wrap: wrap; }
.th-mini-app-store-source-main .th-mini-app-store-source-copy { flex: 1 1 240px; }
.th-mini-app-store-candidate-main {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr);
  grid-template-rows: 1fr auto;
  gap: 10px;
  align-items: start;
  height: 100%;
}
.th-mini-app-store-candidate-title strong { overflow-wrap: anywhere; }
.th-mini-app-store-candidate-main > .th-mini-app-store-icon { width: 38px; height: 38px; overflow: hidden; }
.th-mini-app-store-icon img { display: block; width: 100%; height: 100%; object-fit: contain; }
.th-mini-app-store-preview {
  grid-column: 1 / -1;
  display: block;
  width: 100%;
  aspect-ratio: 16 / 9;
  object-fit: contain;
  border-radius: 6px;
  background: var(--surface-inset);
}

.th-mini-app-store-icon {
  display: grid;
  width: 30px;
  height: 30px;
  flex: 0 0 auto;
  place-items: center;
  border-radius: 7px;
  background: var(--surface-inset);
  color: var(--text-muted);
}

.th-mini-app-store-source-copy,
.th-mini-app-store-candidate-copy {
  flex: 1 1 auto;
}

.th-mini-app-store-source-title,
.th-mini-app-store-candidate-title {
  display: flex;
  min-width: 0;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
}

.th-mini-app-store-source-url {
  color: var(--text-subtle);
  font-size: 12px;
  overflow-wrap: anywhere;
}

.th-mini-app-store-meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px 12px;
  color: var(--text-subtle);
  font-size: 12px;
  overflow-wrap: anywhere;
}

.th-mini-app-store-meta code {
  color: var(--text-muted);
  font-size: 12px;
}

.th-mini-app-store-source-error,
.th-mini-app-store-conflict {
  margin: 0;
  font-size: 12px;
  overflow-wrap: anywhere;
}

.th-mini-app-store-remove {
  color: var(--status-danger);
}

.th-mini-app-store-search {
  display: flex;
  align-items: center;
  position: relative;
  width: min(100%, 260px);
  color: var(--text-muted);
}

.th-mini-app-store-search > svg { position: absolute; left: 10px; pointer-events: none; }

.th-mini-app-store-search :deep(input) {
  min-width: 0;
  padding-left: 31px;
  min-height: 32px;
}

.th-mini-app-store-candidate-actions {
  grid-column: 1 / -1;
  justify-content: flex-end;
}

.th-mini-app-store-state-label {
  color: var(--text-subtle);
  font-size: 12px;
}

.th-mini-app-store-state-label[data-state="conflict"] {
  color: var(--status-danger);
}

.th-mini-app-store-dialog-source {
  margin: 0;
  border: 1px solid var(--line);
  border-radius: 6px;
  background: var(--surface-inset);
  color: var(--text-muted);
  font-size: 12px;
  overflow-wrap: anywhere;
  padding: 8px 10px;
}

.th-mini-app-store-dialog-error {
  margin: 0;
  font-size: 12px;
  overflow-wrap: anywhere;
}

.th-mini-app-store-overwrite {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  border: 1px solid color-mix(in srgb, var(--status-warning) 35%, var(--line));
  border-radius: 6px;
  background: var(--status-warning-bg);
  padding: 9px 10px;
  color: var(--text);
  font-size: 12px;
}

.th-mini-app-store-overwrite span {
  display: grid;
  min-width: 0;
  gap: 2px;
}

.th-mini-app-store-overwrite strong {
  font-weight: 500;
}

.th-mini-app-store-overwrite small {
  color: var(--text-muted);
  font-size: 12px;
  line-height: 1.45;
}

:global(.th-mini-app-store-dialog-summary) {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px 14px;
  margin: 0;
}

:global(.th-mini-app-store-dialog-summary div) {
  display: grid;
  min-width: 0;
  gap: 2px;
}

:global(.th-mini-app-store-dialog-summary dt) {
  color: var(--text-muted);
  font-size: 12px;
}

:global(.th-mini-app-store-dialog-summary dd) {
  margin: 0;
  color: var(--text-strong);
  font-size: 12px;
  overflow-wrap: anywhere;
}

:global(.th-mini-app-store-dialog-provenance) {
  display: grid;
  gap: 2px;
  border: 1px solid var(--line);
  border-radius: 6px;
  background: var(--surface-inset);
  padding: 8px 10px;
  font-size: 12px;
}

:global(.th-mini-app-store-dialog-provenance span) {
  color: var(--text-muted);
}

:global(.th-mini-app-store-dialog-provenance strong) {
  color: var(--text);
  font-weight: 400;
  overflow-wrap: anywhere;
}

@container sources (max-width: 420px) {
  .th-mini-app-store-source-add {
    align-items: stretch;
    flex-direction: column;
  }
  .th-mini-app-store-source-main .th-mini-app-store-source-copy { flex-basis: 160px; }
}
@container store (max-width: 460px) {
  .th-mini-app-store-search { width: 100%; }
  .th-mini-app-store-toolbar-actions { margin-left: auto; }
}
</style>

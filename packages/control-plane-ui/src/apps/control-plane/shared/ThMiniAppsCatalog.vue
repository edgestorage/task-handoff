<template>
  <section class="th-mini-apps-catalog" :aria-label="t('sessions.tabs.allThMiniApps')">
    <header class="th-mini-apps-catalog-header">
      <Tabs v-model="view" class="catalog-tabs">
        <TabsList class="catalog-tab-list" :aria-label="t('sessions.tabs.allThMiniApps')">
          <TabsTrigger value="saved"><Star :size="14" aria-hidden="true" />{{ t('instances.settings.miniMine') }}</TabsTrigger>
          <TabsTrigger value="temporary"><History :size="14" aria-hidden="true" />{{ t('instances.settings.miniHistory') }}</TabsTrigger>
          <TabsTrigger v-if="catalog && instance" value="store"><Store :size="14" aria-hidden="true" />{{ t('instances.settings.thMiniAppStoreTabStore') }}</TabsTrigger>
        </TabsList>
      </Tabs>
      <label class="catalog-search">
        <Search :size="14" aria-hidden="true" />
        <ControlPlaneInput v-model="search" type="search" :placeholder="searchLabel" :aria-label="searchLabel" />
      </label>
    </header>
    <ScrollArea v-if="view === 'store' && catalog && instance" type="auto" :horizontal="false" class="th-mini-apps-catalog-scroll">
      <InstanceThMiniAppsStoreSection v-model:search="search" embedded class="catalog-store" :instance="instance" :installed-apps="catalog.snapshots[instance.id]?.apps || apps"
        :store-snapshot="catalog.storeSnapshot.value" :store-loading="catalog.storeLoading.value" :store-error="catalog.storeError.value"
        :ensure-store="catalog.ensureStore" :refresh-store="catalog.refreshStore" :add-source="catalog.addStoreSource"
        :update-source="catalog.updateStoreSource" :refresh-source="catalog.refreshStoreSource" :remove-source="catalog.removeStoreSource"
        :install="catalog.installFromStore" @open="$emit('open', $event)" />
    </ScrollArea>
    <ScrollArea v-else-if="orderedApps.length" type="auto" :horizontal="false" class="th-mini-apps-catalog-scroll">
      <div class="th-mini-apps-catalog-list">
        <ThMiniAppCard v-for="app in orderedApps" :key="app.id" v-slot="{ canOpen }" :app="app" @open="$emit('open', app.id)">
          <Button type="button" variant="ghost" class="catalog-open" :disabled="!canOpen" @click="$emit('open', app.id)">
            <span class="catalog-icon" aria-hidden="true"><Boxes :size="19" /></span>
            <span class="catalog-copy">
              <strong :title="app.name">{{ app.name }}</strong>
              <span class="catalog-description" :title="app.description">{{ canOpen ? app.description || t('sessions.tabs.thMiniAppNoDescription') : t('instances.settings.miniWidgetOnly') }}</span>
            </span>
            <span class="catalog-meta">
              <span>{{ app.storeOrigin ? `${t('instances.settings.thMiniAppStoreTabStore')} · ${app.storeOrigin.version}` : t('instances.settings.miniLocal') }}</span>
              <span v-if="app.hasProject === false">{{ t('instances.settings.miniRuntimeOnly') }}</span>
              <span v-else-if="app.storeOrigin?.locallyModified">{{ t('instances.settings.thMiniAppStoreCandidateLocalModified') }}</span>
              <span v-else>{{ app.hasBackend ? t('sessions.tabs.thMiniAppWithBackend') : t('sessions.tabs.thMiniAppFrontendOnly') }}</span>
              <span>{{ lastOpenedLabel(app) }}</span>
            </span>
          </Button>
        </ThMiniAppCard>
      </div>
    </ScrollArea>
    <div v-else class="th-mini-apps-catalog-empty" role="status">
      <component :is="search.trim() ? Search : view === 'saved' ? Star : History" :size="24" aria-hidden="true" />
      <span>{{ t(search.trim() ? 'instances.settings.thMiniAppStoreCandidatesNoMatch' : view === 'saved' ? 'instances.settings.miniSavedEmpty' : 'instances.settings.miniHistoryEmpty') }}</span>
      <Button v-if="search.trim()" size="sm" variant="outline" @click="search = ''">{{ t('instances.settings.miniClearSearch') }}</Button>
      <Button v-else-if="apps.length" size="sm" variant="outline" @click="view = view === 'saved' ? 'temporary' : 'saved'">
        <component :is="view === 'saved' ? History : Star" :size="14" aria-hidden="true" />
        {{ t(view === 'saved' ? 'instances.settings.miniHistory' : 'instances.settings.miniMine') }}
      </Button>
      <Button v-else-if="catalog && instance" size="sm" variant="outline" @click="view = 'store'">
        <Store :size="14" aria-hidden="true" />{{ t('instances.settings.miniBrowseStore') }}
      </Button>
    </div>
  </section>
</template>

<script setup lang="ts">
import { computed, inject, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { Boxes, History, Search, Star, Store } from "@lucide/vue";
import { Tabs, TabsList, TabsTrigger } from "../../../components/ui/tabs";
import type { InstanceBoardItem } from "../../../api/types";
import { thMiniAppCatalogKey } from "../useThMiniAppCatalog";
import InstanceThMiniAppsStoreSection from "../instance-settings/InstanceThMiniAppsStoreSection.vue";
import ThMiniAppCard from "./ThMiniAppCard.vue";
import ControlPlaneInput from "./ControlPlaneInput.vue";
import type { ThMiniAppRecord } from "@task-handoff/protocol/th-mini-apps";
import { Button } from "../../../components/ui/button";
import { ScrollArea } from "../../../components/ui/scroll-area";
import { formatDateTime } from "../../../i18n/presentation";
import { useControlPlaneLocale } from "../../../i18n";
import { compareThMiniAppsForLaunch } from "./thMiniAppLaunch";

const props = defineProps<{
  apps: ThMiniAppRecord[];
  instance?: InstanceBoardItem;
}>();

defineEmits<{
  open: [appId: string];
}>();

const { t } = useI18n();
const { locale } = useControlPlaneLocale();
const catalog = inject(thMiniAppCatalogKey, undefined);
const view = ref("saved");
const queries = ref<Record<string, string>>({});
const search = computed({
  get: () => queries.value[view.value] ?? "",
  set: (value: string) => { queries.value[view.value] = value; },
});
const searchLabel = computed(() => t(view.value === "store" ? "instances.settings.miniSearchStore" : "instances.settings.miniSearch"));
watch(() => props.instance?.id, () => {
  view.value = "saved";
  queries.value = {};
});
const orderedApps = computed(() => {
  const query = search.value.trim().toLocaleLowerCase(locale.value);
  return props.apps.filter((app) => app.retention === view.value &&
    `${app.name} ${app.description || ""}`.toLocaleLowerCase(locale.value).includes(query)).sort(compareThMiniAppsForLaunch);
});

function lastOpenedLabel(app: ThMiniAppRecord) {
  return app.lastOpenedAt
    ? t("sessions.tabs.thMiniAppLastOpened", { time: formatDateTime(app.lastOpenedAt, locale.value) })
    : t("sessions.tabs.thMiniAppNeverOpened");
}
</script>

<style scoped>
.th-mini-apps-catalog {
  container: mini-catalog / inline-size;
  display: grid;
  grid-template: auto minmax(0, 1fr) / minmax(0, 1fr);
  width: 100%;
  height: 100%;
  min-width: 0;
  min-height: 0;
  background: var(--terminal-bg);
  color: var(--text);
}
.th-mini-apps-catalog-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px 16px;
  border-bottom: 1px solid var(--line);
  background: var(--surface-raised);
  padding: 10px 16px;
}
.catalog-tabs { min-width: 0; flex: 0 0 auto; }
.catalog-tab-list { gap: 2px; padding: 2px; height: 32px; background: var(--surface-inset); border: 1px solid var(--line); border-radius: 7px; }
.catalog-tab-list :deep(button) { height: 26px; padding: 0 10px; font-size: 12px; font-weight: 500; color: var(--text-muted); border-radius: 5px; }
.catalog-tab-list :deep(.truncate) { display: inline-flex; align-items: center; gap: 6px; }
.catalog-tab-list :deep(button:hover) { color: var(--text-strong); background: var(--surface-hover); }
.catalog-tab-list :deep(button[data-state="active"]) { color: var(--text-strong); background: var(--surface-active); box-shadow: none; }
.catalog-search { display: flex; position: relative; align-items: center; min-width: 0; width: 260px; }
.catalog-search > svg { position: absolute; left: 10px; color: var(--text-muted); pointer-events: none; }
.catalog-search :deep(input) { min-width: 0; min-height: 32px; padding-left: 31px; }
.th-mini-apps-catalog-scroll { min-width: 0; min-height: 0; }
.catalog-store, .th-mini-apps-catalog-list { padding: 16px; }
.th-mini-apps-catalog-list {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(min(100%, 336px), 1fr));
  gap: 12px;
}
.catalog-open, .catalog-open:hover {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr);
  justify-content: stretch;
  align-content: space-between;
  gap: 12px 10px;
  width: 100%;
  height: 100%;
  padding: 14px;
  background: transparent;
  color: var(--text-muted);
  font-size: 12px;
  font-weight: 400;
  text-align: left;
  white-space: normal;
}
.catalog-icon { display: grid; align-self: start; place-items: center; width: 36px; height: 36px; border-radius: 8px; background: var(--surface-inset); color: var(--brand-accent); }
.catalog-copy { display: grid; min-width: 0; gap: 4px; }
.catalog-copy strong { min-width: 0; padding-right: var(--card-actions-width); overflow: hidden; white-space: nowrap; text-overflow: ellipsis; color: var(--text-strong); font-size: 14px; font-weight: 500; }
.catalog-description { display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; overflow-wrap: anywhere; line-height: 1.5; }
.catalog-meta { grid-column: 1 / -1; display: flex; flex-wrap: wrap; align-items: center; gap: 4px 8px; color: var(--text-muted); line-height: 1.5; overflow-wrap: anywhere; }
.catalog-meta > :last-child { margin-left: auto; }
@container mini-catalog (max-width: 520px) {
  .th-mini-apps-catalog-header { flex-direction: column; align-items: stretch; padding: 10px; }
  .catalog-tab-list, .catalog-search { width: 100%; }
  .catalog-tab-list :deep(button) { flex: 1; min-width: 0; padding: 0 4px; }
  .catalog-store, .th-mini-apps-catalog-list { padding: 10px; }
}
@container mini-catalog (max-width: 310px) {
  .catalog-tab-list :deep(svg) { display: none; }
}
.th-mini-apps-catalog-empty { display:grid; place-items:center; align-content:center; gap:8px; min-height:0; color:var(--text-muted); font-size:12px; padding:24px; text-align:center; }
</style>

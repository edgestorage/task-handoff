<template>
  <section class="mini-apps-catalog" :aria-label="t('sessions.tabs.allMiniApps')">
    <header class="mini-apps-catalog-header">
      <span class="mini-apps-catalog-icon" aria-hidden="true"><Boxes :size="18" /></span>
      <div>
        <strong>{{ t("sessions.tabs.allMiniApps") }}</strong>
        <small>{{ t("sessions.tabs.miniAppCatalogCount", { count: apps.length }) }}</small>
      </div>
    </header>
    <ScrollArea v-if="apps.length" type="auto" :horizontal="false" class="mini-apps-catalog-scroll">
      <div class="mini-apps-catalog-list">
        <Button
          v-for="app in orderedApps"
          :key="app.id"
          type="button"
          variant="ghost"
          class="mini-apps-catalog-row"
          @click="$emit('open', app.id)"
        >
          <span class="mini-apps-catalog-row-icon" aria-hidden="true"><Boxes :size="16" /></span>
          <span class="mini-apps-catalog-row-copy">
            <strong>{{ app.name }}</strong>
            <small>{{ app.description || t("sessions.tabs.miniAppNoDescription") }}</small>
            <span class="mini-apps-catalog-meta">
              <span>{{ t("sessions.tabs.miniAppRevision", { revision: app.revision }) }}</span>
              <span>{{ app.hasBackend ? t("sessions.tabs.miniAppWithBackend") : t("sessions.tabs.miniAppFrontendOnly") }}</span>
              <span>{{ lastOpenedLabel(app) }}</span>
            </span>
          </span>
          <ChevronRight :size="15" aria-hidden="true" />
        </Button>
      </div>
    </ScrollArea>
    <div v-else class="mini-apps-catalog-empty">
      <Boxes :size="26" aria-hidden="true" />
      <span>{{ t("sessions.tabs.miniAppCatalogEmpty") }}</span>
    </div>
  </section>
</template>

<script setup lang="ts">
import { computed } from "vue";
import { useI18n } from "vue-i18n";
import { Boxes, ChevronRight } from "@lucide/vue";
import type { MiniAppRecord } from "@task-handoff/protocol/mini-apps";
import { Button } from "../../../components/ui/button";
import { ScrollArea } from "../../../components/ui/scroll-area";
import { formatDateTime } from "../../../i18n/presentation";
import { useControlPlaneLocale } from "../../../i18n";
import { compareMiniAppsForLaunch } from "./miniAppLaunch";

const props = defineProps<{
  apps: MiniAppRecord[];
}>();

defineEmits<{
  open: [appId: string];
}>();

const { t } = useI18n();
const { locale } = useControlPlaneLocale();
const orderedApps = computed(() => [...props.apps].sort(compareMiniAppsForLaunch));

function lastOpenedLabel(app: MiniAppRecord) {
  return app.lastOpenedAt
    ? t("sessions.tabs.miniAppLastOpened", { time: formatDateTime(app.lastOpenedAt, locale.value) })
    : t("sessions.tabs.miniAppNeverOpened");
}
</script>

<style scoped>
.mini-apps-catalog { display:grid; grid-template-rows:auto minmax(0,1fr); width:100%; height:100%; min-width:0; min-height:0; background:var(--terminal-bg); color:var(--terminal-text); }
.mini-apps-catalog-header { display:flex; align-items:center; gap:10px; min-height:52px; border-bottom:1px solid var(--line); background:var(--surface-raised); padding:8px 14px; }
.mini-apps-catalog-icon { display:grid; place-items:center; width:30px; height:30px; flex:0 0 auto; border:1px solid var(--line); border-radius:7px; background:var(--surface-inset); color:var(--brand-accent); }
.mini-apps-catalog-header > div { display:grid; min-width:0; gap:2px; }
.mini-apps-catalog-header strong { color:var(--text); font-size:13px; font-weight:500; }
.mini-apps-catalog-header small { color:var(--text-muted); font-size:12px; font-weight:400; }
.mini-apps-catalog-scroll { min-width:0; min-height:0; }
.mini-apps-catalog-list { display:grid; gap:2px; padding:8px; }
.mini-apps-catalog-row { display:grid; width:100%; height:auto; min-height:64px; grid-template-columns:auto minmax(0,1fr) auto; align-items:center; justify-content:stretch; gap:10px; border-radius:7px; color:var(--terminal-text); padding:8px 10px; text-align:left; white-space:normal; }
.mini-apps-catalog-row:hover, .mini-apps-catalog-row:focus-visible { background:var(--surface-hover); color:var(--terminal-text); }
.mini-apps-catalog-row-icon { display:grid; place-items:center; width:28px; height:28px; border:1px solid var(--line); border-radius:6px; background:var(--surface-inset); color:var(--brand-accent); }
.mini-apps-catalog-row-copy { display:grid; min-width:0; gap:3px; }
.mini-apps-catalog-row-copy > strong, .mini-apps-catalog-row-copy > small { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.mini-apps-catalog-row-copy > strong { color:var(--text); font-size:13px; font-weight:500; }
.mini-apps-catalog-row-copy > small { color:var(--text-muted); font-size:12px; font-weight:400; }
.mini-apps-catalog-meta { display:flex; min-width:0; align-items:center; gap:5px; overflow:hidden; color:var(--text-muted); font-size:12px; font-weight:400; }
.mini-apps-catalog-meta > span { min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.mini-apps-catalog-meta > span + span::before { content:"·"; padding-right:5px; color:var(--line-strong); }
.mini-apps-catalog-row > svg { color:var(--text-muted); }
.mini-apps-catalog-empty { display:grid; place-items:center; align-content:center; gap:8px; min-height:0; color:var(--text-muted); font-size:12px; padding:24px; text-align:center; }
</style>

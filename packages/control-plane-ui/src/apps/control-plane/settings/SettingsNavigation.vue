<template>
  <nav class="settings-directory" :class="{ 'settings-rail': rail }" :aria-label="t('settings.sections')">
    <TooltipProvider :delay-duration="150">
    <div class="settings-nav-tools">
      <div v-if="!rail" ref="searchField" class="settings-search">
        <Search :size="15" aria-hidden="true" />
        <ControlPlaneInput v-model="query" type="search" :aria-label="t('settings.directory.search')" :placeholder="t('settings.directory.search')" @keydown.enter="selectFirst" />
      </div>
      <Tooltip v-if="mode !== 'drawer'">
        <TooltipTrigger as-child>
          <Button variant="ghost" size="icon-sm" :aria-label="toggleLabel" :aria-expanded="!rail" @click="emit('toggle', $event)">
            <PanelLeftOpen v-if="rail" aria-hidden="true" />
            <PanelLeftClose v-else aria-hidden="true" />
          </Button>
        </TooltipTrigger>
        <TooltipContent side="right">{{ toggleLabel }}</TooltipContent>
      </Tooltip>
      <Tooltip v-if="rail">
        <TooltipTrigger as-child>
          <Button variant="ghost" size="icon-sm" :aria-label="t('settings.directory.search')" @click="emit('search', $event)"><Search aria-hidden="true" /></Button>
        </TooltipTrigger>
        <TooltipContent side="right">{{ t('settings.directory.search') }}</TooltipContent>
      </Tooltip>
    </div>
    <ScrollArea class="settings-nav-scroll" :horizontal="false">
      <div ref="list" class="settings-nav">
        <div v-for="group in results" :key="group.label" class="settings-nav-group">
          <h2 :class="rail ? 'sr-only' : 'settings-nav-label'">{{ group.label }}</h2>
          <Tooltip v-for="item in group.items" :key="item.id" :disabled="!rail">
            <TooltipTrigger as-child>
              <Button variant="ghost" :data-section="item.id" :aria-current="item.id === active ? 'page' : undefined" @click="select(item.id)">
                <component :is="item.icon" aria-hidden="true" />
                <span :class="{ 'sr-only': rail }">{{ item.label }}</span>
              </Button>
            </TooltipTrigger>
            <TooltipContent v-if="rail" side="right" :side-offset="10">{{ group.label }} · {{ item.label }}</TooltipContent>
          </Tooltip>
        </div>
        <p v-if="!results.length" class="settings-nav-label" role="status">{{ t('settings.directory.empty') }}</p>
      </div>
    </ScrollArea>
    </TooltipProvider>
  </nav>
</template>

<script setup lang="ts">
import { PanelLeftClose, PanelLeftOpen, Search } from "@lucide/vue";
import { computed, nextTick, ref, watch, watchPostEffect } from "vue";
import { useI18n } from "vue-i18n";
import { Button } from "../../../components/ui/button";
import { ScrollArea } from "../../../components/ui/scroll-area";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "../../../components/ui/tooltip";
import ControlPlaneInput from "../shared/ControlPlaneInput.vue";
import { filterSettingsSections, type SettingsGroup, type SettingsNavigationMode, type SettingsSection } from "./settingsSections";

const props = defineProps<{ groups: SettingsGroup[]; active: SettingsSection; mode: SettingsNavigationMode }>();
const emit = defineEmits<{ select: [section: SettingsSection]; toggle: [event: MouseEvent]; search: [event: MouseEvent] }>();
const { t } = useI18n();
const rail = computed(() => props.mode === "rail");
const toggleLabel = computed(() => rail.value ? t("settings.directory.expand") : t("settings.directory.collapse"));
const searchField = ref<HTMLElement>();
const query = ref("");
const list = ref<HTMLElement>();
const results = computed(() => filterSettingsSections(props.groups, query.value));

watch(rail, () => { query.value = ""; });

defineExpose({
  focusSearch: () => searchField.value?.querySelector("input")?.focus(),
  focusActive: () => list.value?.querySelector<HTMLElement>('[aria-current="page"]')?.focus(),
});

watchPostEffect(() => {
  const selector = !rail.value && query.value.trim() ? "button" : `[data-section="${props.active}"]`;
  list.value?.querySelector(selector)?.scrollIntoView({ block: "nearest" });
});

function select(section: SettingsSection) {
  query.value = "";
  emit("select", section);
}

function selectFirst(event: KeyboardEvent) {
  const first = results.value[0]?.items[0];
  if (event.isComposing || !query.value.trim() || !first) return;
  select(first.id);
  if (props.mode !== "drawer") void nextTick(() => list.value?.querySelector<HTMLElement>('[aria-current="page"]')?.focus());
}
</script>

<style scoped src="./SettingsNavigation.css"></style>
<style scoped>
.settings-directory {
  display: grid;
  grid-template-rows: auto minmax(0, 1fr);
  min-height: 0;
  height: 100%;
  background: var(--surface-raised);
}

.settings-nav-tools {
  display: flex;
  align-items: center;
  gap: 4px;
  margin: 16px 12px 4px;
}

.settings-search {
  position: relative;
  display: flex;
  align-items: center;
  flex: 1;
  min-width: 0;
}

.settings-search svg {
  position: absolute;
  left: 10px;
  color: var(--text-muted);
  pointer-events: none;
}

.settings-search input {
  padding-inline-start: 32px;
  border-radius: 7px;
}

.settings-nav-scroll {
  min-height: 0;
}

.settings-rail .settings-nav-tools {
  flex-direction: column;
  margin: 12px 0 0;
  padding-bottom: 8px;
  border-bottom: 1px solid var(--line);
}

.settings-rail .settings-nav {
  gap: 7px;
  padding: 8px 9px 12px;
}

.settings-rail .settings-nav-group + .settings-nav-group {
  border-top: 1px solid var(--line);
  padding-top: 7px;
}

.settings-rail .settings-nav-group :deep(button) {
  justify-content: center;
  min-height: 36px;
  padding: 0;
}

.settings-rail .settings-nav-group :deep(svg) {
  width: 17px;
  height: 17px;
}
</style>

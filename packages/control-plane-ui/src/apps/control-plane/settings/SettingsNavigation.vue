<template>
  <nav class="settings-directory" :class="{ 'settings-rail': rail }" :aria-label="t('settings.sections')">
    <TooltipProvider :delay-duration="150">
    <div class="settings-nav-tools">
      <div ref="searchField" class="settings-search" :aria-hidden="rail || undefined" :inert="rail || undefined">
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
          <Button variant="ghost" size="icon-sm" class="settings-rail-search" :aria-label="t('settings.directory.search')" @click="emit('search', $event)"><Search aria-hidden="true" /></Button>
        </TooltipTrigger>
        <TooltipContent side="right">{{ t('settings.directory.search') }}</TooltipContent>
      </Tooltip>
    </div>
    <ScrollArea class="settings-nav-scroll" :horizontal="false">
      <div ref="list" class="settings-nav">
        <div v-for="group in results" :key="group.label" class="settings-nav-group">
          <h2 class="settings-nav-label settings-nav-group-label"><span>{{ group.label }}</span></h2>
          <Tooltip v-for="item in group.items" :key="item.id" :disabled="!rail">
            <TooltipTrigger as-child>
              <Button variant="ghost" :data-section="item.id" :aria-current="item.id === active ? 'page' : undefined" @click="select(item.id)">
                <component :is="item.icon" aria-hidden="true" />
                <span class="settings-nav-item-label">{{ item.label }}</span>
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
  grid-template-columns: minmax(0, 1fr);
  grid-template-rows: auto minmax(0, 1fr);
  min-width: 0;
  min-height: 0;
  height: 100%;
  overflow: hidden;
  background: var(--surface-raised);
}

.settings-directory .settings-nav {
  min-width: 0;
  transition: padding 180ms cubic-bezier(.2, 0, 0, 1), gap 180ms cubic-bezier(.2, 0, 0, 1);
}

.settings-directory .settings-nav-group {
  min-width: 0;
}

.settings-nav-label.settings-nav-group-label {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  grid-template-rows: 1fr;
  padding: 0;
  opacity: 1;
  transition: grid-template-rows 180ms cubic-bezier(.2, 0, 0, 1), opacity 120ms ease;
}

.settings-nav-group-label > span {
  min-height: 0;
  overflow: hidden;
  padding: 0 10px 4px;
  white-space: nowrap;
  text-overflow: ellipsis;
  transition: padding-bottom 180ms cubic-bezier(.2, 0, 0, 1);
}

.settings-nav-item-label {
  display: block;
  flex: 1;
  min-width: 0;
  overflow: hidden;
  opacity: 1;
  text-overflow: ellipsis;
  transition: opacity 120ms ease;
  white-space: nowrap;
}

.settings-directory .settings-nav-group :deep(button) {
  justify-content: center;
  overflow: hidden;
  transition: gap 180ms cubic-bezier(.2, 0, 0, 1), min-height 180ms cubic-bezier(.2, 0, 0, 1), background-color 120ms ease, color 120ms ease;
}

.settings-directory .settings-nav-group :deep(svg) {
  transition: width 180ms cubic-bezier(.2, 0, 0, 1), height 180ms cubic-bezier(.2, 0, 0, 1);
}

.settings-nav-tools {
  position: relative;
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  grid-template-rows: auto 0px;
  justify-content: center;
  align-items: center;
  column-gap: 4px;
  padding: 16px 12px 4px;
  transition: grid-template-columns 180ms cubic-bezier(.2, 0, 0, 1), grid-template-rows 180ms cubic-bezier(.2, 0, 0, 1), column-gap 180ms cubic-bezier(.2, 0, 0, 1), padding 180ms cubic-bezier(.2, 0, 0, 1);
}

.settings-nav-tools::after {
  position: absolute;
  right: 0;
  bottom: 0;
  left: 0;
  height: 1px;
  background: var(--line);
  content: "";
  opacity: 0;
  transition: opacity 140ms ease;
}

.settings-search {
  position: relative;
  display: flex;
  align-items: center;
  min-width: 0;
  overflow: clip;
  transition: opacity 120ms ease;
}

.settings-search:only-child {
  grid-column: 1 / -1;
}

.settings-search:focus-within {
  overflow: visible;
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
  grid-template-columns: minmax(0, 0fr) auto;
  grid-template-rows: auto 36px;
  column-gap: 0;
  padding: 12px 0 9px;
}

.settings-rail .settings-nav-tools::after {
  opacity: 1;
}

.settings-rail .settings-search {
  opacity: 0;
  pointer-events: none;
}

.settings-rail-search {
  grid-area: 2 / 1 / 3 / -1;
  place-self: end center;
  animation: settings-rail-search-in 120ms ease 60ms both;
}

.settings-rail .settings-nav {
  gap: 7px;
  padding: 8px 9px 12px;
}

.settings-nav-group + .settings-nav-group {
  position: relative;
  padding-top: 0;
  transition: padding-top 180ms cubic-bezier(.2, 0, 0, 1);
}

.settings-nav-group + .settings-nav-group::before {
  position: absolute;
  top: 0;
  right: 0;
  left: 0;
  height: 1px;
  background: var(--line);
  content: "";
  opacity: 0;
  transition: opacity 140ms ease;
}

.settings-rail .settings-nav-group + .settings-nav-group {
  padding-top: 8px;
}

.settings-rail .settings-nav-group + .settings-nav-group::before {
  opacity: 1;
}

.settings-rail .settings-nav-label.settings-nav-group-label {
  grid-template-rows: 0fr;
  opacity: 0;
}

.settings-rail .settings-nav-group-label > span {
  padding-bottom: 0;
}

.settings-rail .settings-nav-group :deep(button) {
  gap: 0;
  min-height: 36px;
}

.settings-rail .settings-nav-item-label {
  opacity: 0;
}

.settings-rail .settings-nav-group :deep(svg) {
  width: 17px;
  height: 17px;
}

@keyframes settings-rail-search-in {
  from {
    opacity: 0;
    transform: translateY(-3px) scale(.94);
  }
  to {
    opacity: 1;
    transform: none;
  }
}

@media (prefers-reduced-motion: reduce) {
  .settings-nav-tools,
  .settings-nav-tools::after,
  .settings-search,
  .settings-nav-group + .settings-nav-group,
  .settings-nav-group + .settings-nav-group::before,
  .settings-directory .settings-nav,
  .settings-nav-label.settings-nav-group-label,
  .settings-nav-group-label > span,
  .settings-nav-item-label,
  .settings-directory .settings-nav-group :deep(button),
  .settings-directory .settings-nav-group :deep(svg) {
    transition: none;
  }

  .settings-rail-search {
    animation: none;
  }
}
</style>

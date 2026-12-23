<template>
  <div class="control-plane-menu-item preference-theme-row min-h-8 px-2" :class="itemClass">
    <Contrast :size="15" aria-hidden="true" />
    <span aria-hidden="true">{{ t("settings.appearance.title") }}</span>
    <DropdownMenuRadioGroup
      class="preference-theme-options"
      :aria-label="t('settings.appearance.theme')"
      :model-value="themePreference"
      @update:model-value="selectThemePreference"
    >
      <TooltipProvider :delay-duration="200">
        <Tooltip v-for="option in themeOptions" :key="option.value">
          <TooltipTrigger as-child>
            <DropdownMenuRadioItem
              class="preference-theme-option"
              :value="option.value"
              :aria-label="option.label"
              :text-value="option.label"
              @keydown.left.prevent.stop="focusAdjacentMenuItem($event, 'previousElementSibling')"
              @keydown.right.prevent.stop="focusAdjacentMenuItem($event, 'nextElementSibling')"
              @select.prevent
            >
              <component :is="option.icon" :size="14" aria-hidden="true" />
            </DropdownMenuRadioItem>
          </TooltipTrigger>
          <TooltipContent>{{ option.label }}</TooltipContent>
        </Tooltip>
      </TooltipProvider>
    </DropdownMenuRadioGroup>
  </div>
  <DropdownMenuSub>
    <DropdownMenuSubTrigger :class="itemClass">
      <Languages :size="15" aria-hidden="true" />
      <span>{{ t("common.language.label") }}</span>
    </DropdownMenuSubTrigger>
    <DropdownMenuSubContent class="preference-language-menu min-w-0 p-0" :collision-padding="12">
      <ScrollArea class="preference-language-scroll" type="auto" :horizontal="false">
        <DropdownMenuRadioGroup
          :aria-label="t('common.language.label')"
          :model-value="localePreference"
          @update:model-value="setLocalePreference(sanitizeLocalePreference($event))"
        >
          <DropdownMenuRadioItem value="system">{{ t("common.language.system") }}</DropdownMenuRadioItem>
          <DropdownMenuRadioItem value="en-US" lang="en-US">{{ t("common.language.enUS") }}</DropdownMenuRadioItem>
          <DropdownMenuRadioItem value="zh-CN" lang="zh-CN">{{ t("common.language.zhCN") }}</DropdownMenuRadioItem>
        </DropdownMenuRadioGroup>
      </ScrollArea>
    </DropdownMenuSubContent>
  </DropdownMenuSub>
</template>

<script setup lang="ts">
import { computed } from "vue";
import { useI18n } from "vue-i18n";
import { Contrast, Languages, Moon, SlidersHorizontal, Sun } from "@lucide/vue";
import { DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger } from "../../../components/ui/dropdown-menu";
import { ScrollArea } from "../../../components/ui/scroll-area";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "../../../components/ui/tooltip";
import { useControlPlaneLocale } from "../../../i18n";
import { sanitizeLocalePreference } from "../../../i18n/locale";
import { saveThemePreference, useSelectedThemePreference } from "../../../utils/theme";
import { focusAdjacentMenuItem } from "./focusAdjacentMenuItem";

defineProps<{ itemClass?: string }>();
const { t } = useI18n();
const { preference: localePreference, setPreference: setLocalePreference } = useControlPlaneLocale();
const themePreference = useSelectedThemePreference();
const themeOptions = computed(() => [
  { value: "system", label: t("settings.appearance.system"), icon: SlidersHorizontal },
  { value: "light", label: t("settings.appearance.light"), icon: Sun },
  { value: "dark", label: t("settings.appearance.dark"), icon: Moon },
] as const);

function selectThemePreference(value: unknown) {
  const option = themeOptions.value.find((option) => option.value === value);
  if (option && option.value !== themePreference.value) saveThemePreference(option.value);
}
</script>

<style scoped>
:global(.preference-language-menu) {
  width: min(158px, var(--reka-dropdown-menu-content-available-width));
  max-height: var(--reka-dropdown-menu-content-available-height);
}

:global(.preference-language-scroll [data-task-handoff-scroll-viewport]) {
  max-height: max(0px, calc(var(--reka-dropdown-menu-content-available-height) - 2px));
  padding: 4px;
}

:global(.preference-language-menu .control-plane-menu-item) {
  min-height: 32px;
  border-radius: 6px;
}

.control-plane-menu-item.preference-theme-row {
  display: flex;
  align-items: center;
  padding-block: 1px;
  padding-inline-end: 3px;
  font-size: 13px;
  user-select: none;
}

.preference-theme-row > span {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.preference-theme-options {
  display: flex;
  flex: none;
  margin-inline-start: auto;
  padding: 2px;
  border-radius: 7px;
  background: var(--surface-subtle);
}

.preference-theme-options .preference-theme-option {
  justify-content: center;
  width: 24px;
  height: 24px;
  padding: 0;
  border-radius: 5px;
  cursor: pointer;
  color: var(--text-muted);
}

.preference-theme-option > :deep(span) {
  display: none;
}

.preference-theme-options .preference-theme-option[data-highlighted] {
  background: var(--surface-active);
  color: var(--text-strong);
}

.preference-theme-options .preference-theme-option[aria-checked="true"] {
  background: var(--surface-inset);
  box-shadow: 0 0 0 1px var(--line), 0 1px 2px var(--line-strong);
  color: var(--text-strong);
}

.preference-theme-option:focus-visible {
  outline: var(--focus-ring-width) solid var(--focus-ring-color);
  outline-offset: -1px;
}
</style>

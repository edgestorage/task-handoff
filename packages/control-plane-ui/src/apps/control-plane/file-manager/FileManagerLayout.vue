<template>
  <ToggleGroup type="single" size="xs" :model-value="layout" :aria-label="t('repository.fileManager.view')" @update:model-value="choose">
    <ToggleGroupItem value="tree" :aria-label="t('repository.fileManager.tree')" :title="t('repository.fileManager.tree')"><ListTree :size="15" /></ToggleGroupItem>
    <ToggleGroupItem value="grid" :aria-label="t('repository.fileManager.grid')" :title="t('repository.fileManager.grid')"><LayoutGrid :size="15" /></ToggleGroupItem>
  </ToggleGroup>
</template>

<script setup lang="ts">
import { LayoutGrid, ListTree } from "@lucide/vue";
import { useStorage } from "@vueuse/core";
import { watch } from "vue";
import { useI18n } from "vue-i18n";
import { ToggleGroup, ToggleGroupItem } from "../../../components/ui/toggle-group";

const props = defineProps<{ mode: "browse" | "select-directory" }>();
const layout = defineModel<"tree" | "grid">({ required: true });
const { t } = useI18n();
const preference = useStorage<string>(`file-manager.layout.${props.mode}`, layout.value);
watch(preference, (value) => {
  if (value === "tree" || value === "grid") layout.value = value;
}, { immediate: true });

function choose(value: unknown) {
  if (value === "tree" || value === "grid") preference.value = value;
}
</script>

<template>
  <DropdownMenu>
    <DropdownMenuTrigger as-child>
      <Button variant="ghost" size="icon" class="view-trigger" :aria-label="t('repository.fileManager.view')" :title="t('repository.fileManager.view')"><ListFilter :size="16" /></Button>
    </DropdownMenuTrigger>
    <DropdownMenuContent align="end" :collision-padding="8" class="explorer-view-menu">
      <ScrollArea type="auto" :horizontal="false" class="view-scroll">
        <DropdownMenuLabel class="font-normal">{{ t('repository.fileManager.sort') }}</DropdownMenuLabel>
        <DropdownMenuRadioGroup v-model="view.sort">
          <DropdownMenuRadioItem value="name">{{ t('repository.fileManager.name') }}</DropdownMenuRadioItem>
          <DropdownMenuRadioItem value="type">{{ t('repository.fileManager.type') }}</DropdownMenuRadioItem>
          <DropdownMenuRadioItem value="size">{{ t('repository.fileManager.size') }}</DropdownMenuRadioItem>
        </DropdownMenuRadioGroup>
        <DropdownMenuSeparator />
        <DropdownMenuCheckboxItem v-model="view.foldersFirst" @select.prevent>{{ t('repository.fileManager.foldersFirst') }}</DropdownMenuCheckboxItem>
        <DropdownMenuCheckboxItem v-model="view.showHidden" @select.prevent>{{ t('repository.fileManager.showHidden') }}</DropdownMenuCheckboxItem>
        <DropdownMenuCheckboxItem v-model="view.showSize" @select.prevent>{{ t('repository.fileManager.showSize') }}</DropdownMenuCheckboxItem>
        <DropdownMenuCheckboxItem v-if="gitAvailable" v-model="view.showGit" @select.prevent>{{ t('repository.fileManager.showGit') }}</DropdownMenuCheckboxItem>
        <DropdownMenuCheckboxItem v-model="view.compact" @select.prevent>{{ t('repository.fileManager.compact') }}</DropdownMenuCheckboxItem>
      </ScrollArea>
    </DropdownMenuContent>
  </DropdownMenu>
</template>

<script setup lang="ts">
import { ListFilter } from "@lucide/vue";
import { useI18n } from "vue-i18n";
import { Button } from "../../../components/ui/button";
import { DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent, DropdownMenuLabel, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSeparator, DropdownMenuTrigger } from "../../../components/ui/dropdown-menu";
import { ScrollArea } from "../../../components/ui/scroll-area";
import type { ExplorerView } from "./fileExplorer";

const view = defineModel<ExplorerView>({ required: true });
defineProps<{ gitAvailable: boolean }>();
const { t } = useI18n();
</script>

<style scoped>
.view-trigger { width: 30px; height: 30px; flex: none; color: var(--text-muted); }
:global(.explorer-view-menu) { width: min(192px, var(--reka-dropdown-menu-content-available-width)); min-width: 0; }
.view-scroll :deep([data-task-handoff-scroll-viewport]) { max-height: max(0px, calc(var(--reka-dropdown-menu-content-available-height) - 10px)); }
</style>

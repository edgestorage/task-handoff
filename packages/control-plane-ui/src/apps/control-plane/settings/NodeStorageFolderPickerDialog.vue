<template>
  <Dialog :open="browser.dialogOpen" @update:open="!$event && !browser.submitting && emit('cancel')">
    <DialogContent
      class="node-folder-picker w-[calc(100%-clamp(24px,8vw,96px))] max-w-[880px] rounded-lg"
      :style="{ maxHeight: 'calc(100dvh - clamp(24px, 10dvh, 96px))' }"
      @escape-key-down="editing && $event.preventDefault()"
    >
      <DialogHeader>
        <DialogTitle>{{ t(chooseOnly ? 'repository.fileManager.chooseTitle' : 'settings.nodeDialogs.addLocalFolder', { name: browser.targetNode?.name }) }}</DialogTitle>
        <DialogDescription class="sr-only">{{ t('settings.nodeDialogs.selectDirectory') }}</DialogDescription>
      </DialogHeader>
      <section class="folder-manager" :inert="browser.submitting">
        <header>
          <FileManagerNavigation
            v-model:editing="editing"
            :path="browser.currentPath" :segments="browser.breadcrumbs"
            :can-back="!!browser.back.length" :can-forward="!!browser.forward.length" :can-up="!!browser.parent"
            @back="browser.travel('back')" @forward="browser.travel('forward')" @up="browser.goUp"
            @navigate="browser.navigateTo" @submit="browser.navigateTo"
          >
            <template #places>
              <DropdownMenu>
                <DropdownMenuTrigger as-child>
                  <Button class="places-trigger" variant="ghost" size="icon" :aria-label="t('instances.create.folders.quickLocations')" :title="t('instances.create.folders.quickLocations')"><HardDrive :size="16" /></Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="start" :collision-padding="8">
                  <ScrollArea class="places-menu" :horizontal="false">
                    <DropdownMenuItem v-for="place in locations" :key="place.id" @select="browser.navigateTo(place.path)">
                      <Home v-if="place.kind === 'home'" /><HardDrive v-else />{{ place.label }}
                    </DropdownMenuItem>
                  </ScrollArea>
                </DropdownMenuContent>
              </DropdownMenu>
            </template>
          </FileManagerNavigation>
          <Button variant="ghost" size="icon" :disabled="browser.loading" :title="t('repository.common.refresh')" :aria-label="t('repository.common.refresh')" @click="browser.refresh"><RefreshCw :size="15" /></Button>
        </header>
        <ScrollArea class="places" :horizontal="false">
          <nav :aria-label="t('instances.create.folders.quickLocations')">
            <span>{{ t('instances.create.folders.quickLocations') }}</span>
            <Button v-for="place in locations" :key="place.id" size="sm" variant="ghost" :title="place.path" :aria-current="activePlace === place.id ? 'location' : undefined" @click="browser.navigateTo(place.path)">
              <Home v-if="place.kind === 'home'" :size="15" /><HardDrive v-else :size="15" />{{ place.label }}
            </Button>
          </nav>
        </ScrollArea>
        <main>
          <RepositoryFileSearchToolbar :search="browser.search" :search-disabled="!browser.currentPath" :search-label="t('repository.fileManager.searchFolders')" :search-placeholder="t('repository.fileManager.searchFolders')" @update:search="browser.setSearch">
            <FileManagerLayout v-model="layout" mode="select-directory" />
            <Button variant="ghost" size="icon" :disabled="!selectedChild" :title="t('repository.fileManager.enterDirectory')" :aria-label="t('repository.fileManager.enterDirectory')" @click="browser.navigateTo(browser.selectedPath)"><FolderOpen :size="16" /></Button>
          </RepositoryFileSearchToolbar>
          <ScrollArea :key="browser.currentPath" class="folder-entries" :horizontal="false" type="auto">
            <div class="folder-content" @click.self="browser.selectFolder()">
              <div v-if="browser.loading" class="notice" role="status"><LoaderCircle class="animate-spin" :size="16" />{{ t('instances.create.folders.loadingFolders') }}</div>
              <div v-else-if="browser.error" class="notice control-plane-error" role="alert">{{ browser.error }}</div>
              <template v-else>
                <div v-if="root?.limited" class="notice">{{ t('repository.fileManager.limitedFolders') }}</div>
                <RepositoryFileTree v-if="nodes.length" :label="t('instances.create.folders.title')" :nodes="nodes" :grid="layout === 'grid'" :view="view" select-directory
                  @clear="browser.selectFolder()" @highlight="browser.selectFolder" @toggle="browser.toggle" @select="browser.navigateTo($event.path)" @enter-directory="browser.navigateTo($event.path)" />
                <div v-else class="notice">{{ t(browser.search ? 'repository.workspace.noSearchResults' : 'instances.create.folders.emptyDirectory') }}</div>
                <Button v-for="path in morePaths" :key="path" variant="ghost" size="sm" class="more" :disabled="browser.pending.has(path)" :title="path" @click="browser.readBranch(path)">
                  <LoaderCircle v-if="browser.pending.has(path)" class="animate-spin" :size="14" /><ChevronDown v-else :size="14" />
                  <span>{{ t('repository.fileManager.moreFolders') }}{{ path === browser.currentPath ? '' : ` · ${path}` }}</span>
                </Button>
              </template>
            </div>
          </ScrollArea>
        </main>
      </section>
      <div class="selection">
        <p v-if="browser.submitError" role="alert" class="control-plane-error">{{ browser.submitError }}</p>
        <output :title="browser.selectedPath">{{ t('repository.fileManager.selectedFolder') }}: {{ browser.selectedPath }}</output>
        <DialogFooter>
          <Button type="button" variant="outline" :disabled="browser.submitting" @click="emit('cancel')">{{ t('settings.nodeDialogs.cancel') }}</Button>
          <Button type="button" :disabled="!browser.canConfirm || editing" @click="emit('confirm')">
            <FolderCheck :size="15" />{{ t(browser.submitting ? 'settings.nodeDialogs.adding' : chooseOnly ? 'repository.fileManager.chooseFolder' : 'settings.nodeDialogs.addFolder') }}
          </Button>
        </DialogFooter>
      </div>
    </DialogContent>
  </Dialog>
</template>

<script setup lang="ts">
import { ChevronDown, FolderCheck, FolderOpen, HardDrive, Home, LoaderCircle, RefreshCw } from "@lucide/vue";
import { computed, reactive, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { Button } from "../../../components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "../../../components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "../../../components/ui/dropdown-menu";
import { ScrollArea } from "../../../components/ui/scroll-area";
import FileManagerLayout from "../file-manager/FileManagerLayout.vue";
import FileManagerNavigation from "../file-manager/FileManagerNavigation.vue";
import RepositoryFileSearchToolbar from "../instance-detail/RepositoryFileSearchToolbar.vue";
import RepositoryFileTree from "../instance-detail/RepositoryFileTree.vue";
import { defaultExplorerView } from "../instance-detail/fileExplorer";
import { isSameOrChildNodePath } from "../nodePath";
import type { useNodeStorageFolderPicker } from "./useNodeStorageFolderPicker";

const props = defineProps<{ picker: ReturnType<typeof useNodeStorageFolderPicker>; chooseOnly?: boolean }>();
const emit = defineEmits<{ confirm: []; cancel: [] }>();
const { t } = useI18n();
const browser = reactive(props.picker);
const layout = ref<"tree" | "grid">("grid");
const editing = ref(false);
const view = defaultExplorerView();
const root = computed(() => browser.branches.get(browser.currentPath));
const selectedChild = computed(() => browser.selectedPath && browser.selectedPath !== browser.currentPath);
const locations = computed(() => browser.places.map((place) => ({
  ...place, id: `${place.kind}:${place.path}`, label: place.kind === "home" ? t("instances.create.folders.home") : place.name,
})));
const activePlace = computed(() => locations.value.filter((place) => isSameOrChildNodePath(browser.currentPath, place.path))
  .sort((left, right) => right.path.length - left.path.length)[0]?.id);
const nodes = computed(() => browser.rows.filter((row) => layout.value === "tree" || row.depth === 0).map((row) => ({
  ...row, id: row.path, kind: "directory" as const, expandable: true, expanded: layout.value === "tree" && row.expanded, active: browser.selectedPath === row.path,
})));
const morePaths = computed(() => [browser.currentPath, ...nodes.value.filter((node) => node.expanded).map((node) => node.path)]
  .filter((path) => browser.branches.get(path)?.nextOffset));
watch(layout, () => {
  if (selectedChild.value && !nodes.value.some((node) => node.active)) browser.selectFolder();
});
watch(() => browser.dialogOpen, () => { editing.value = false; });
</script>

<style scoped>
:global(.node-folder-picker) {
  height: 600px;
  grid-template: auto minmax(0, 1fr) auto / minmax(0, 1fr);
  overflow: hidden;
  container-type: inline-size;
}
.folder-manager { min-height: 0; display: grid; grid-template: auto minmax(0, 1fr) / 168px minmax(0, 1fr); border: 1px solid var(--line-subtle); border-radius: 6px; overflow: hidden; }
header { display: flex; min-width: 0; grid-column: 1 / -1; align-items: center; gap: 4px; padding: 4px 6px; border-bottom: 1px solid var(--line-subtle); }
header > button, main :deep(.repository-file-search-toolbar > button) { width: 30px; height: 30px; flex: none; }
.places { min-height: 0; background: var(--surface-inset); border-right: 1px solid var(--line-subtle); }
nav { display: grid; gap: 3px; padding: 8px; }
nav > span { font-size: 12px; color: var(--text-muted); padding: 4px 8px; }
nav button { justify-content: flex-start; font-weight: 400; }
nav button[aria-current] { background: var(--sidebar-row-hover-bg); color: var(--brand-accent); }
.places-trigger { display: none; }
.places-menu :deep([data-task-handoff-scroll-viewport]) { max-height: calc(var(--reka-dropdown-menu-content-available-height) - 12px); }
main { display: grid; min-height: 0; grid-template-rows: auto minmax(0, 1fr); grid-template-columns: minmax(0, 1fr); }
.folder-entries { min-height: 0; container-type: inline-size; }
.folder-entries :deep([data-task-handoff-scroll-viewport] > div) { height: 100%; }
.folder-content { min-height: 100%; padding: 6px; }
.notice, .more { display: flex; gap: 6px; align-items: center; justify-content: center; width: 100%; color: var(--text-muted); font-size: 12px; padding: 12px; overflow-wrap: anywhere; }
.more span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.selection { display: flex; gap: 10px; align-items: center; flex-wrap: wrap; font-size: 13px; }
.selection p { width: 100%; margin: 0; overflow-wrap: anywhere; }
output { flex: 1 1 240px; overflow-wrap: anywhere; max-height: 4.5em; overflow: auto; }
@container (max-width: 580px) {
  .folder-manager { grid-template-columns: minmax(0, 1fr); }
  .places { display: none; }
  .places-trigger { display: inline-flex; }
  .selection > div { flex-direction: row; margin-left: auto; }
}
</style>

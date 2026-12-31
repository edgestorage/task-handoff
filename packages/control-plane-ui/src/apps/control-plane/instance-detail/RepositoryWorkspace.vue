<template>
  <section class="repository-workspace">
    <div class="repository-workspace-content">
      <header class="repository-workspace-head">
        <FileManagerNavigation
          ref="navigation"
          v-model:editing="editingPath"
          :can-back="!!backStack.length && !fileActionPending"
          :can-forward="!!forwardStack.length && !fileActionPending"
          :can-up="!!parentDirectoryPath && !loadingWorkspace && !loadingDirectoryPath && !fileActionPending"
          :path="currentFilePath || currentDirectoryPath"
          :segments="breadcrumbSegments"
          :picker-index="openBreadcrumbIndex"
          @back="travel(-1)"
          @forward="travel(1)"
          @up="goToParentDirectory"
          @navigate="revealDirectory($event, true)"
          @submit="submitPath"
        >
          <template #places>
            <DropdownMenu v-if="showDriveSwitcher">
              <DropdownMenuTrigger as-child>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  class="repository-workspace-toolbar-button"
                  :disabled="drivesLoading || fileActionPending"
                  :aria-label="t('repository.fileManager.drives')"
                  :title="`${t('repository.fileManager.drives')} · ${activeDriveLabel}`"
                ><HardDrive :size="15" aria-hidden="true" /></Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent class="repository-workspace-menu repository-drive-menu" align="start" :collision-padding="8">
                <ScrollArea class="repository-workspace-menu-scroll" type="auto" :horizontal="false">
                  <DropdownMenuItem
                    v-for="drive in drives"
                    :key="drive.path"
                    :aria-label="t('repository.fileManager.switchToDrive', { drive: drive.name })"
                    @select="switchDrive(drive)"
                  >
                    <HardDrive aria-hidden="true" />
                    <span>{{ drive.name }}</span>
                    <Check v-if="drive.path.toLowerCase() === activeDrivePath.toLowerCase()" class="repository-drive-check" :size="14" aria-hidden="true" />
                  </DropdownMenuItem>
                  <div v-if="!drivesLoading && !drives.length && !drivesError" class="repository-drive-menu-empty">{{ t('repository.fileManager.drivesEmpty') }}</div>
                  <template v-if="drivesError">
                    <DropdownMenuSeparator />
                    <div class="repository-drive-menu-error" role="alert">{{ t('repository.fileManager.drivesLoadError') }}</div>
                    <DropdownMenuItem @select="loadRuntimeDrives"><RefreshCw aria-hidden="true" />{{ t('repository.common.refresh') }}</DropdownMenuItem>
                  </template>
                </ScrollArea>
              </DropdownMenuContent>
            </DropdownMenu>
          </template>
          <template #separator="{ index, collapsed }">
            <RepositoryFilePicker
              :open="openBreadcrumbIndex === index"
              :search="pickerSearch"
              :search-disabled="!pathSearchSupported"
              :search-label="t('repository.workspace.searchFiles')"
              :search-placeholder="t(pathSearchSupported ? 'repository.workspace.searchFiles' : 'repository.workspace.searchUnavailable')"
              @update:open="updateBreadcrumbPicker(index, breadcrumbSegments[index - 1], $event)"
              @update:search="pickerSearch = $event"
            >
              <template #trigger>
                <button
                  type="button"
                  class="repository-workspace-path-separator"
                  :data-collapsed="collapsed ? 'true' : undefined"
                  :aria-label="t('repository.fileManager.browseDirectory', { path: breadcrumbSegments[index - 1].title })"
                  :title="breadcrumbSegments[index - 1].title"
                ><ChevronRight :size="14" /></button>
              </template>
              <template #actions>
                <Button variant="ghost" size="icon" :aria-label="t('repository.workspace.newFile')" :title="t('repository.workspace.newFile')" @click="openNewFileDialog(popupRoot)"><FilePlus2 :size="14" /></Button>
              </template>
              <RepositoryWorkspaceFileList
                :directory-loading="popupLoading && !pickerLoading"
                :directory-load-error="popupError"
                :loading="popupLoading || pickerLoading"
                :nodes="popupNodes"
                :view="view"
                :search-error="pickerError"
                :searching="pickerLoading"
                :search-query="pickerSearch.trim()"
                :search-truncated="pickerResult?.truncated"
                @highlight="selectedPath = $event.path"
                @select="selectWorkspaceTreeNode"
                @toggle="toggleWorkspaceTreeNode"
              />
            </RepositoryFilePicker>
          </template>
        </FileManagerNavigation>
        <span class="repository-workspace-head-actions">
          <Button v-if="!currentFilePath" variant="ghost" size="icon" class="repository-workspace-toolbar-button" :disabled="refreshing || loadingWorkspace || Boolean(loadingDirectoryPath)" :title="t('repository.common.refresh')" :aria-label="t('repository.common.refresh')" @click="refreshBrowser"><RefreshCw :class="{ 'repository-workspace-spin': refreshing }" :size="14" /></Button>
          <Button v-else variant="ghost" size="icon" class="repository-workspace-toolbar-button" :title="t('repository.workspace.closeFile', { path: currentFilePath })" :aria-label="t('repository.workspace.closeFile', { path: currentFilePath })" @click="closePreview"><X :size="15" /></Button>
          <ToggleGroup v-if="activeTabHasPreview && !openingFilePath && !fileOpenError" type="single" :model-value="fileView" size="xs" :aria-label="t('repository.workspace.fileView')" @update:model-value="setFileView">
            <ToggleGroupItem value="preview">{{ t("repository.workspace.preview") }}</ToggleGroupItem>
            <ToggleGroupItem value="source">{{ t("repository.workspace.source") }}</ToggleGroupItem>
          </ToggleGroup>
          <DropdownMenu>
            <DropdownMenuTrigger as-child>
              <Button ref="actionsTrigger" type="button" variant="ghost" size="icon" class="repository-workspace-toolbar-button" :aria-label="t('repository.fileManager.actions')" :title="t('repository.fileManager.actions')">
                <MoreHorizontal :size="16" aria-hidden="true" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent class="repository-workspace-menu" align="end" :collision-padding="8" @close-auto-focus="holdFileDialogFocus">
              <ScrollArea class="repository-workspace-menu-scroll" type="auto" :horizontal="false">
                <DropdownMenuItem @select="navigation?.editPath()"><PencilLine />{{ t('repository.fileManager.editPath') }}</DropdownMenuItem>
                <DropdownMenuItem v-if="desktopPath" @select="openInSystemFileManager">
                  <FolderOpen aria-hidden="true" />{{ t('repository.fileManager.openInSystemFileManager') }}
                </DropdownMenuItem>
                <DropdownMenuItem @select="copyCurrentPath">
                  <Copy aria-hidden="true" />{{ t('repository.fileManager.copyPath') }}
                </DropdownMenuItem>
                <template v-if="composerSession && activeTab && !openingFilePath">
                  <DropdownMenuItem v-if="canAttachRuntimeFile(composerSession.cwd, activeTab.path)" @select="sendToComposer(activeTab.path, true)"><Paperclip />{{ t('repository.fileManager.attach') }}</DropdownMenuItem>
                  <DropdownMenuItem @select="sendToComposer(activeTab.path, false)"><MessageSquarePlus />{{ t('repository.fileManager.insertPath') }}</DropdownMenuItem>
                </template>
                <DropdownMenuItem v-if="gitBacked" @select="openChangesReview">
                  <GitCompareArrows aria-hidden="true" />{{ t('repository.workspace.openChanges') }}
                  <span v-if="changeCount" class="repository-workspace-view-count">{{ changeCount }}</span>
                </DropdownMenuItem>
                <DropdownMenuSeparator v-if="actionFile" />
                <DropdownMenuItem v-if="actionFile" :disabled="fileActionPending" @select="openRenameDialog(actionFile)">
                  <PencilLine aria-hidden="true" />{{ t('repository.workspace.rename') }}
                </DropdownMenuItem>
                <DropdownMenuItem v-if="actionFile" class="repository-workspace-menu-delete" :disabled="fileActionPending" @select="openDeleteDialog(actionFile)">
                  <Trash2 aria-hidden="true" />{{ t('repository.workspace.delete') }}
                </DropdownMenuItem>
              </ScrollArea>
            </DropdownMenuContent>
          </DropdownMenu>
        </span>
      </header>

      <div class="repository-workspace-body" tabindex="-1">
        <main class="repository-workspace-main">
          <RepositoryPreviewLayout :preview="Boolean(currentFilePath)">
          <template #default>
          <section v-if="fileOpenError" class="repository-workspace-editor repository-workspace-file-error">
            <div class="repository-workspace-editor-body repository-workspace-file-error-body">
              <RepositoryErrorNotice :error="fileOpenError.error" :fallback="t('repository.errors.fileLoad')" />
            </div>
          </section>
          <section v-else-if="openingFilePath" class="repository-workspace-editor repository-workspace-file-loading">
            <div class="repository-workspace-editor-body repository-workspace-file-loading-body">
              <LoaderCircle class="repository-workspace-spin" :size="20" />
              <span>{{ t("repository.workspace.fileLoading") }}</span>
              <small>{{ openingFilePath }}</small>
            </div>
          </section>
          <section v-else-if="activeTab" class="repository-workspace-editor">
            <div class="repository-workspace-editor-body">
              <RepositoryMediaPreview v-if="activeTab.kind === 'media'" :key="activeTab.path" :kind="activeTab.previewKind" :path="activeTab.path" :src="runtimeFileContentUrl(target, activeTab.path)" />
              <template v-else>
                <RepositoryMarkdownPreview v-if="repositoryPreviewKind(activeTab.path) === 'markdown' && fileView === 'preview'" :content="activeTab.content" :context="context" :path="activeTab.path" path-model="runtime" :target="target" :file-content-supported="fileContentSupported" @open-file="openFile" />
                <RepositoryDocumentPreview v-else-if="activeTabHasPreview && fileView === 'preview'" :key="activeTab.path" :path="activeTab.path" :content="activeTab.content" />
                <RepositoryFilePreview :content="activeTab.content" :line="activeTab.line" :path="activeTab.path" v-else />
              </template>
            </div>
          </section>
          </template>
          <template #browser>
          <section class="repository-workspace-browser" :aria-label="t('repository.workspace.explorer')">
            <RepositoryFileSearchToolbar
              v-model:search="fileSearch"
              :search-disabled="!pathSearchSupported"
              :search-label="t('repository.workspace.searchFiles')"
              :search-placeholder="t(pathSearchSupported ? 'repository.workspace.searchFiles' : 'repository.workspace.searchUnavailable')"
            >
              <Button variant="ghost" size="icon" class="repository-workspace-toolbar-button" :title="t('repository.workspace.newFile')" :aria-label="t('repository.workspace.newFile')" @click="openNewFileDialog(pickerRootPath)"><FilePlus2 :size="16" /></Button>
              <Button v-if="layout === 'tree'" variant="ghost" size="icon" class="repository-workspace-toolbar-button" :disabled="!expandedPaths.size || !!normalizedFileSearch" :title="t('repository.fileManager.collapse')" :aria-label="t('repository.fileManager.collapse')" @click="collapseAll"><ChevronsDownUp :size="16" /></Button>
              <FileManagerLayout v-model="layout" mode="browse" />
              <RepositoryViewMenu v-model="view" :git-available="browserGitBacked" />
            </RepositoryFileSearchToolbar>
            <ScrollArea type="always" :horizontal="false" class="repository-workspace-browser-scroll">
              <ContextMenu>
              <ContextMenuTrigger as-child>
              <div ref="browserContent" class="repository-workspace-browser-content" @contextmenu.capture="identifyRow" @pointerdown.capture="identifyRow">
                <RepositoryWorkspaceFileList
                  :view="view"
                  :directory-loading="Boolean(loadingDirectoryPath)"
                  :directory-load-error="directoryLoadError"
                  :loading="loadingWorkspace || Boolean(loadingDirectoryPath) || searchLoading"
                  :nodes="workspaceTreeNodes"
                  :grid="layout === 'grid'"
                  :search-error="searchError"
                  :searching="searchLoading && !loadingDirectoryPath"
                  :search-query="normalizedFileSearch"
                  :search-truncated="searchResult?.truncated"
                  :workspace-load-error="workspaceLoadError"
                  @highlight="selectedPath = $event.path"
                  @select="selectWorkspaceTreeNode"
                  @toggle="toggleWorkspaceTreeNode"
                  @rename="prepareMutation($event, 'rename')"
                />
              </div>
              </ContextMenuTrigger>
              <ContextMenuContent v-if="menuNode" class="repository-row-menu" :collision-padding="8" @close-auto-focus="holdFileDialogFocus">
                <ScrollArea class="repository-row-menu-scroll" type="auto" :horizontal="false">
                  <ContextMenuItem @select="selectWorkspaceTreeNode(menuNode)"><FolderOpen />{{ t(menuNode.kind === 'directory' ? 'repository.fileManager.enterDirectory' : 'repository.workspace.openFile') }}</ContextMenuItem>
                  <ContextMenuItem v-if="menuNode.kind === 'directory'" @select="openNewFileDialog(menuNode.path)"><FilePlus2 />{{ t('repository.fileManager.createHere') }}</ContextMenuItem>
                  <ContextMenuItem v-if="menuNode.kind === 'file' && fileContentSupported" as-child>
                    <a :href="runtimeFileContentUrl(target, menuNode.path)" :download="menuNode.name"><Download />{{ t('repository.workspace.download') }}</a>
                  </ContextMenuItem>
                  <template v-if="composerSession">
                    <ContextMenuSeparator />
                    <ContextMenuItem v-if="menuNode.kind === 'file' && canAttachRuntimeFile(composerSession.cwd, menuNode.path)" @select="sendToComposer(menuNode.path, true)"><Paperclip />{{ t('repository.fileManager.attach') }}</ContextMenuItem>
                    <ContextMenuItem @select="sendToComposer(menuNode.path, false)"><MessageSquarePlus />{{ t('repository.fileManager.insertPath') }}</ContextMenuItem>
                  </template>
                  <ContextMenuSeparator />
                  <ContextMenuItem @select="copyText(menuNode.name)"><Copy />{{ t('repository.fileManager.copyName') }}</ContextMenuItem>
                  <ContextMenuItem @select="copyText(menuNode.path)"><Copy />{{ t('repository.fileManager.copyPath') }}</ContextMenuItem>
                  <ContextMenuItem v-if="relativeMenuPath" @select="copyText(relativeMenuPath)"><Copy />{{ t('repository.fileManager.copyRelative') }}</ContextMenuItem>
                  <ContextMenuItem v-if="rowDesktopPath" @select="openDesktopPath(rowDesktopPath)"><FolderOpen />{{ t('repository.fileManager.openInSystemFileManager') }}</ContextMenuItem>
                  <template v-if="canMutate(menuNode)">
                    <ContextMenuSeparator />
                    <ContextMenuItem :disabled="fileActionPending" @select="prepareMutation(menuNode, 'rename')"><PencilLine />{{ t('repository.workspace.rename') }}</ContextMenuItem>
                    <ContextMenuItem class="repository-row-delete" :disabled="fileActionPending" @select="prepareMutation(menuNode, 'delete')"><Trash2 />{{ t('repository.workspace.delete') }}</ContextMenuItem>
                  </template>
                </ScrollArea>
              </ContextMenuContent>
              </ContextMenu>
            </ScrollArea>
          </section>
          </template>
          </RepositoryPreviewLayout>
        </main>
      </div>

      <Dialog v-model:open="newFileDialogOpen">
        <DialogContent class="repository-file-action-dialog">
          <DialogHeader><DialogTitle>{{ t("repository.fileManager.newTitle") }}</DialogTitle><DialogDescription>{{ t("repository.fileManager.newLocation", { path: newFileDirectory }) }}</DialogDescription></DialogHeader>
          <form class="repository-file-action-form" @submit.prevent="createFile">
            <label for="repository-new-file-path">{{ t("repository.workspace.filePath") }}</label>
            <!-- i18n-audit-allow-next-line code-token: example repository-relative path -->
            <Input id="repository-new-file-path" v-model="newFilePath" autocomplete="off" placeholder="src/new-file.ts" />
            <RepositoryErrorNotice v-if="newFileError" :error="newFileError" :fallback="t('repository.workspace.createError')" />
            <DialogFooter><Button type="button" variant="outline" :disabled="fileActionPending" @click="newFileDialogOpen = false">{{ t("repository.common.cancel") }}</Button><Button type="submit" :disabled="fileActionPending || !newFilePath.trim()"><LoaderCircle v-if="fileActionPending" class="repository-workspace-spin" :size="13" /><FilePlus2 v-else :size="13" />{{ t(fileActionPending ? "repository.workspace.creating" : "repository.workspace.create") }}</Button></DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <Dialog v-model:open="renameDialogOpen">
        <DialogContent class="repository-file-action-dialog" @close-auto-focus="restoreFileActionsFocus">
          <DialogHeader><DialogTitle>{{ t("repository.fileManager.renameTitle") }}</DialogTitle><DialogDescription>{{ t("repository.workspace.renameDescription") }}</DialogDescription></DialogHeader>
          <form class="repository-file-action-form" @submit.prevent="renameFile">
            <label for="repository-rename-file-path">{{ t("repository.workspace.newPath") }}</label>
            <Input id="repository-rename-file-path" v-model="renameDestination" autocomplete="off" />
            <RepositoryErrorNotice v-if="renameError" :error="renameError" :fallback="t('repository.workspace.renameError')" />
            <DialogFooter><Button type="button" variant="outline" :disabled="fileActionPending" @click="renameDialogOpen = false">{{ t("repository.common.cancel") }}</Button><Button type="submit" :disabled="fileActionPending || !renameDestination.trim()"><LoaderCircle v-if="fileActionPending" class="repository-workspace-spin" :size="13" /><PencilLine v-else :size="13" />{{ t(fileActionPending ? "repository.workspace.renaming" : "repository.workspace.renameFile") }}</Button></DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <Dialog v-model:open="deleteDialogOpen">
        <DialogContent class="repository-file-action-dialog" @close-auto-focus="restoreFileActionsFocus">
          <DialogHeader><DialogTitle>{{ t("repository.fileManager.deleteTitle") }}</DialogTitle><DialogDescription>{{ t("repository.workspace.deleteDescription", { path: deleteTarget?.path }) }}</DialogDescription></DialogHeader>
          <RepositoryErrorNotice v-if="deleteError" :error="deleteError" :fallback="t('repository.workspace.deleteError')" />
          <DialogFooter><Button variant="outline" :disabled="fileActionPending" @click="deleteDialogOpen = false">{{ t("repository.common.cancel") }}</Button><Button variant="destructive" :disabled="fileActionPending" @click="deleteFile"><LoaderCircle v-if="fileActionPending" class="repository-workspace-spin" :size="13" /><Trash2 v-else :size="13" />{{ t(fileActionPending ? "repository.workspace.deleting" : "repository.workspace.deleteFile") }}</Button></DialogFooter>
        </DialogContent>
      </Dialog>

    </div>
  </section>
</template>

<script setup lang="ts">
import type {
  RepositoryContext,
  RepositorySessionKind,
} from "@task-handoff/protocol/repository";
import type {
  RuntimeFileContent,
  RuntimeFileDirectoryEntry,
  RuntimeFileDirectoryListing,
  RuntimeFileDrive,
  RuntimeFileMutationResult,
  RuntimeFileSearchResult,
} from "@task-handoff/protocol/runtime-files";
import { Check, ChevronRight, ChevronsDownUp, Copy, Download, FilePlus2, FolderOpen, GitCompareArrows, HardDrive, LoaderCircle, MessageSquarePlus, MoreHorizontal, Paperclip, PencilLine, RefreshCw, Trash2, X } from "@lucide/vue";
import FileManagerNavigation from "../file-manager/FileManagerNavigation.vue";
import FileManagerLayout from "../file-manager/FileManagerLayout.vue";
import { useQueryClient } from "@tanstack/vue-query";
import { computed, inject, nextTick, onBeforeUnmount, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { ApiError } from "../../../api/client";
import { createRuntimeFile, deleteRuntimeFile, getRepositoryChanges, getRepositoryContext, getRuntimeFile, getRuntimeFileContentHeaders, getRuntimeFileDirectory, getRuntimeFileDrives, renameRuntimeFile, runtimeFileContentUrl, searchRuntimeFiles } from "../../../api/repository";
import { Button } from "../../../components/ui/button";
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuSeparator, ContextMenuTrigger } from "../../../components/ui/context-menu";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "../../../components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "../../../components/ui/dropdown-menu";
import { Input } from "../../../components/ui/input";
import { ScrollArea } from "../../../components/ui/scroll-area";
import { ToggleGroup, ToggleGroupItem } from "../../../components/ui/toggle-group";
import { canOpenDesktopLocalPath, canRevealDesktopLocalPath, openDesktopLocalPath, revealDesktopLocalPath } from "../../../lib/desktopBridge";
import { showControlPlaneToast } from "../useControlPlaneToasts";
import RepositoryErrorNotice from "./RepositoryErrorNotice.vue";
import RepositoryFilePicker from "./RepositoryFilePicker.vue";
import RepositoryDocumentPreview from "./RepositoryDocumentPreview.vue";
import RepositoryFilePreview from "./RepositoryFilePreview.vue";
import RepositoryFileSearchToolbar from "./RepositoryFileSearchToolbar.vue";
import type { RepositoryFileTreeNode } from "./RepositoryFileTree.vue";
import RepositoryMarkdownPreview from "./RepositoryMarkdownPreview.vue";
import RepositoryMediaPreview from "./RepositoryMediaPreview.vue";
import RepositoryWorkspaceFileList from "./RepositoryWorkspaceFileList.vue";
import RepositoryViewMenu from "./RepositoryViewMenu.vue";
import RepositoryPreviewLayout from "./RepositoryPreviewLayout.vue";
import { defaultExplorerView, explorerChanges, relativeExplorerPath, visibleEntries } from "./fileExplorer";
import { hasRepositorySourceView, repositoryPreviewKind, isRepositoryMediaPath, repositoryMediaKind, type RepositoryMediaKind } from "./repositoryPreview";
import { isRuntimeFileUnsupportedError, joinRuntimePath, normalizeRuntimePath, parentRuntimePath, runtimeFileLocation, runtimePathWithin } from "./runtimeFilePath";
import { useWorkbenchOpenFiles } from "../workbenchSearch";
import { canAttachRuntimeFile, repositoryComposerKey, runtimeAttachment } from "../repositoryComposer";

type FileTab = RuntimeFileContent & {
  id: string;
  kind: "file";
  line?: number;
};

type MediaTab = { id: string; kind: "media"; path: string; previewKind: RepositoryMediaKind; line?: undefined };

type ScopedRepositoryError = {
  path: string;
  error: unknown;
};

type RepositoryBreadcrumbSegment = {
  directoryPath: string;
  label: string;
  title: string;
};

const props = defineProps<{
  context: RepositoryContext;
  instanceId: string;
  initialFilePath?: string;
  initialFileRequestId?: number;
  pathSearchSupported: boolean;
  fileContentSupported: boolean;
  runtimeFileDrivesSupported?: boolean;
  runtimePathAccess?: "desktop-local";
  sessionId: string;
  sessionKind: RepositorySessionKind;
}>();
const { t } = useI18n();

const emit = defineEmits<{
  openChanges: [target: { initialView: "changes"; page: "changes-review"; sessionId: string; sessionKind: RepositorySessionKind }];
}>();

function openChangesReview() {
  emit("openChanges", { initialView: "changes", page: "changes-review", sessionId: props.sessionId, sessionKind: props.sessionKind });
}

const queryClient = useQueryClient();
const target = computed(() => ({ instanceId: props.instanceId, sessionKind: props.sessionKind, sessionId: props.sessionId }));
const composer = inject(repositoryComposerKey, undefined);
const composerSession = computed(() => props.sessionKind === "ai-session" ? composer?.findSession(target.value) : undefined);
let handingOffMenuFocus = false;

async function sendToComposer(path: string, attach: boolean) {
  if (!composer || !composerSession.value) return;
  handingOffMenuFocus = true;
  const destination = target.value;
  try {
    let attachment;
    if (attach) {
      const parent = await ensureDirectory(parentPath(path));
      const entry = parent.entries.find((item) => item.path === path && item.kind === "file");
      if (!entry) throw new Error();
      attachment = runtimeAttachment(entry, props.fileContentSupported ? runtimeFileContentUrl(destination, path) : undefined);
      if (!attachment) {
        showControlPlaneToast(t(entry.size === 0 ? "sessions.composer.emptyFile" : "repository.fileManager.attachFailed"), "error");
        return;
      }
    }
    const error = await composer.deliver({ ...destination, path, attachment });
    if (error) showControlPlaneToast(t(error), "error");
  } catch {
    showControlPlaneToast(t("repository.fileManager.attachFailed"), "error");
  }
}
const runtimeRoot = computed(() => {
  const root = props.context.repositoryRoot || "";
  if (!root) return "/";
  if (!props.context.cwdRelativePath) return normalizeRuntimePath(root);
  return joinRuntimePath(root, props.context.cwdRelativePath);
});
const directories = ref<Map<string, RuntimeFileDirectoryListing>>(new Map());
const drives = ref<RuntimeFileDrive[]>([]);
const drivesLoading = ref(false);
const drivesError = ref<unknown>();
let drivesRevision = 0;
const expandedPaths = ref<Set<string>>(new Set());
const changes = ref<Awaited<ReturnType<typeof getRepositoryChanges>>>();
let changesRequest = 0;
let loadedContextSnapshot: string | undefined;
const tabs = ref<(FileTab | MediaTab)[]>([]);
useWorkbenchOpenFiles(() => ({ target: target.value, files: tabs.value.map((tab) => tab.path).reverse() }));
const activeTabId = ref("");
const pickerRootPath = ref("");
const openBreadcrumbIndex = ref<number>();
const navigation = ref<InstanceType<typeof FileManagerNavigation>>();
const layout = ref<"tree" | "grid">("tree");
const actionsTrigger = ref<InstanceType<typeof Button>>();
const view = ref(defaultExplorerView());
const browserContent = ref<HTMLElement>();
const editingPath = ref(false);
const menuNode = ref<RepositoryFileTreeNode>();
const popupRoot = ref("");
const popupLoading = ref(false);
const popupError = ref<ScopedRepositoryError>();
const refreshing = ref(false);
const searchRevision = ref(0);
const { query: fileSearch, result: searchResult, loading: searchLoading, error: searchError } = usePathSearch(pickerRootPath);
const { query: pickerSearch, result: pickerResult, loading: pickerLoading, error: pickerError } = usePathSearch(popupRoot);
const loadingWorkspace = ref(false);
const loadingDirectoryPath = ref<string>();
const loadingDirectoryPaths = ref<Set<string>>(new Set());
const workspaceLoadError = ref<unknown>();
const directoryLoadError = ref<ScopedRepositoryError>();
const fileOpenError = ref<ScopedRepositoryError>();
// Path of the file whose content is being fetched, so the editor can show a loading state instead of the previous file.
const openingFilePath = ref<string>();
const loadRevision = ref(0);
let fileOpenRevision = 0;
let directoryNavigationRevision = 0;
const newFileDialogOpen = ref(false);
const newFileDirectory = ref("");
const newFilePath = ref("");
const newFileError = ref<unknown>();
const renameDialogOpen = ref(false);
const renameTarget = ref<FileTab>();
const renameDestination = ref("");
const renameError = ref<unknown>();
const deleteDialogOpen = ref(false);
const deleteTarget = ref<FileTab>();
const deleteError = ref<unknown>();
const fileActionPending = ref(false);
const activeTab = computed(() => tabs.value.find((tab) => tab.id === activeTabId.value));
const activeTabHasPreview = computed(() => activeTab.value?.kind === "file" && hasRepositorySourceView(activeTab.value.path));
const fileView = ref<"preview" | "source">("preview");

function setFileView(value: unknown) {
  if (value === "preview" || value === "source") fileView.value = value;
}

watch(() => [activeTab.value?.path, activeTab.value?.line], () => {
  fileView.value = activeTab.value?.line ? "source" : "preview";
});
const currentFilePath = computed(() => openingFilePath.value || activeTab.value?.path || fileOpenError.value?.path || "");
const currentDirectoryPath = computed(() => currentFilePath.value ? parentPath(currentFilePath.value) : pickerRootPath.value || runtimeRoot.value);
const parentDirectoryPath = computed(() => {
  const current = currentFilePath.value || currentDirectoryPath.value;
  const parent = parentPath(current);
  return parent.replace(/\/+$/, "") === current.replaceAll("\\", "/").replace(/\/+$/, "") ? undefined : parent;
});
const actionFile = computed(() => !openingFilePath.value && !fileOpenError.value && activeTab.value?.kind === "file" ? activeTab.value : undefined);
const desktopPath = computed(() => {
  if (props.runtimePathAccess !== "desktop-local" || openingFilePath.value || fileOpenError.value) return;
  if (activeTab.value) return canRevealDesktopLocalPath() ? { path: activeTab.value.path, kind: "file" as const } : undefined;
  const directory = directories.value.get(currentDirectoryPath.value);
  return directory && canOpenDesktopLocalPath() ? { path: directory.path, kind: "directory" as const } : undefined;
});
const activeDrivePath = computed(() => runtimeDriveRoot(currentDirectoryPath.value));
const activeDriveLabel = computed(() => drives.value.find((drive) => drive.path.toLowerCase() === activeDrivePath.value.toLowerCase())?.name || activeDrivePath.value.replace(/\/$/, "") || "/");
const showDriveSwitcher = computed(() => Boolean(props.runtimeFileDrivesSupported)
  && (activeDrivePath.value !== "/" || drives.value.some((drive) => drive.path !== "/")));

function runtimeDriveRoot(value: string) {
  const normalized = normalizeRuntimePath(value);
  const drive = /^([a-zA-Z]:)\//.exec(normalized);
  return drive ? `${drive[1]}/` : "/";
}

async function loadRuntimeDrives() {
  if (!props.runtimeFileDrivesSupported) {
    drivesRevision += 1;
    drives.value = [];
    drivesError.value = undefined;
    drivesLoading.value = false;
    return;
  }
  const revision = ++drivesRevision;
  drivesLoading.value = true;
  drivesError.value = undefined;
  try {
    const result = await getRuntimeFileDrives(target.value);
    if (revision !== drivesRevision) return;
    drives.value = result.drives;
  } catch (error) {
    if (revision !== drivesRevision) return;
    drives.value = [];
    drivesError.value = error;
  } finally {
    if (revision === drivesRevision) drivesLoading.value = false;
  }
}

async function switchDrive(drive: RuntimeFileDrive) {
  if (fileActionPending.value) return;
  await revealDirectory(drive.path, true);
}

async function openInSystemFileManager() {
  await openDesktopPath(desktopPath.value);
}

async function openDesktopPath(destination: typeof desktopPath.value) {
  if (!destination) return;
  try {
    const open = destination.kind === "file" ? revealDesktopLocalPath : openDesktopLocalPath;
    if ((await open(destination.path)).ok) return;
  } catch {}
  showControlPlaneToast(t("repository.fileManager.openInSystemFileManagerError"), "error");
}

async function copyCurrentPath() {
  await copyText(currentFilePath.value || currentDirectoryPath.value);
}

async function copyText(value: string) {
  try {
    await navigator.clipboard.writeText(value);
    showControlPlaneToast(t("repository.fileManager.pathCopied"), "success");
  } catch {
    showControlPlaneToast(t("repository.fileManager.copyPathError"), "error");
  }
}

function goToParentDirectory() {
  if (parentDirectoryPath.value && !loadingWorkspace.value && !loadingDirectoryPath.value && !fileActionPending.value) return revealDirectory(parentDirectoryPath.value, true);
}

function holdFileDialogFocus(event: Event) {
  if (handingOffMenuFocus || editingPath.value || newFileDialogOpen.value || renameDialogOpen.value || deleteDialogOpen.value) event.preventDefault();
  handingOffMenuFocus = false;
}

function restoreFileActionsFocus(event: Event) {
  const trigger = actionsTrigger.value?.$el as HTMLElement | undefined;
  if (!trigger?.isConnected) return;
  event.preventDefault();
  trigger.focus();
}
// Git actions describe the worktree containing the current directory, not a
// session-wide mode. Browsing outside the repository must hide them entirely.
const gitBacked = computed(() => props.context.availability === "available"
  && Boolean(props.context.repositoryRoot)
  && runtimePathWithin(props.context.repositoryRoot!, currentDirectoryPath.value));
const breadcrumbSegments = computed<RepositoryBreadcrumbSegment[]>(() => {
  const viewingFile = !loadingDirectoryPath.value && Boolean(currentFilePath.value);
  const current = loadingDirectoryPath.value || currentFilePath.value || pickerRootPath.value || runtimeRoot.value;
  const normalized = normalizeRuntimePath(current);
  const root = normalized.match(/^\/\/[^/]+\/[^/]+|^[a-z]:\//i)?.[0] || "/";
  const relative = normalized.slice(root.length);
  const parts = relative.split("/").filter(Boolean);
  const segments: RepositoryBreadcrumbSegment[] = [{ directoryPath: root, label: root, title: root }];
  let accumulated = root.endsWith("/") ? root.slice(0, -1) : root;
  for (let index = 0; index < parts.length; index += 1) {
    accumulated = `${accumulated}/${parts[index]}` || "/";
    const isLast = index === parts.length - 1;
    const directoryPath = isLast && viewingFile ? parentPath(accumulated) : accumulated;
    segments.push({ directoryPath: directoryPath || root, label: parts[index], title: accumulated });
  }
  return segments;
});
const changeCount = computed(() => changes.value?.entries.length || 0);
const browserGitBacked = computed(() => props.context.availability === "available" && !!props.context.repositoryRoot
  && runtimePathWithin(props.context.repositoryRoot, pickerRootPath.value));
const gitVisible = computed(() => gitBacked.value || browserGitBacked.value);
const changeIndex = computed(() => view.value.showGit && gitVisible.value && changes.value && props.context.repositoryRoot
  ? explorerChanges(props.context.repositoryRoot, changes.value.entries) : undefined);
const normalizedFileSearch = computed(() => fileSearch.value.trim());
const selectedPath = ref("");
type ExplorerLocation = { root: string; file: string; line?: number; search: string; expanded: Set<string>; selected: string; scroll: number };
const backStack = ref<ExplorerLocation[]>([]);
const forwardStack = ref<ExplorerLocation[]>([]);
const pendingScroll = ref<number>();
const relativeMenuPath = computed(() => menuNode.value && relativeExplorerPath(pickerRootPath.value, menuNode.value.path));
const rowDesktopPath = computed(() => {
  const node = menuNode.value;
  if (!node || props.runtimePathAccess !== "desktop-local") return;
  if (node.kind === "directory" && canOpenDesktopLocalPath()) return { path: node.path, kind: "directory" as const };
  if (node.kind === "file" && canRevealDesktopLocalPath()) return { path: node.path, kind: "file" as const };
});

function identifyRow(event: Event) {
  const row = (event.target as Element).closest<HTMLButtonElement>("[data-node-index]");
  menuNode.value = row && !row.disabled ? workspaceTreeNodes.value[Number(row.dataset.nodeIndex)] : undefined;
  if (!menuNode.value) event.stopPropagation();
}

function canMutate(node: RepositoryFileTreeNode) {
  return node.kind === "file" && node.editable !== false && !isRepositoryMediaPath(node.path);
}

async function prepareMutation(node: RepositoryFileTreeNode, action: "rename" | "delete") {
  if (!canMutate(node) || fileActionPending.value) return;
  const revision = directoryNavigationRevision;
  fileActionPending.value = true;
  try {
    const file = await getRuntimeFile(target.value, node.path);
    if (revision !== directoryNavigationRevision) return;
    const tab: FileTab = { ...file, id: `file:${file.path}`, kind: "file" };
    if (action === "rename") openRenameDialog(tab);
    else openDeleteDialog(tab);
  } catch {
    if (revision === directoryNavigationRevision) showControlPlaneToast(t("repository.fileManager.readFailed"), "error");
  } finally {
    fileActionPending.value = false;
  }
}

function browserViewport() {
  return browserContent.value?.closest<HTMLElement>("[data-task-handoff-scroll-viewport]");
}

function locationSnapshot(): ExplorerLocation {
  const tab = activeTab.value;
  return {
    root: pickerRootPath.value, file: currentFilePath.value, line: tab?.kind === "file" ? tab.line : undefined,
    search: fileSearch.value, expanded: expandedPaths.value, selected: selectedPath.value,
    scroll: browserViewport()?.scrollTop ?? 0,
  };
}

function rememberLocation() {
  backStack.value.push(locationSnapshot());
  if (backStack.value.length > 100) backStack.value.shift();
  forwardStack.value = [];
}

function closePreview() {
  if (!currentFilePath.value) return;
  rememberLocation();
  directoryNavigationRevision++;
  loadingDirectoryPath.value = undefined;
  closePicker();
  selectTab("");
}

async function travel(direction: -1 | 1) {
  if (fileActionPending.value) return;
  const source = direction < 0 ? backStack : forwardStack;
  const destination = direction < 0 ? forwardStack : backStack;
  const location = source.value.pop();
  if (!location) return;
  destination.value.push(locationSnapshot());
  directoryNavigationRevision++;
  loadingDirectoryPath.value = undefined;
  closePicker();
  directoryLoadError.value = undefined;
  pickerRootPath.value = location.root;
  expandedPaths.value = location.expanded;
  selectedPath.value = location.selected;
  fileSearch.value = location.search;
  if (location.file) return openFile({ path: location.file, line: location.line }, false);
  selectTab("");
  pendingScroll.value = location.scroll;
}

watch([pendingScroll, searchLoading, loadingWorkspace, browserContent], () => {
  const viewport = browserViewport();
  if (!viewport || searchLoading.value || loadingWorkspace.value || pendingScroll.value === undefined) return;
  viewport.scrollTop = pendingScroll.value;
  browserContent.value?.querySelector<HTMLButtonElement>('[data-node-index][data-active="true"]')?.focus({ preventScroll: true });
  pendingScroll.value = undefined;
}, { flush: "post" });


async function submitPath(value: string) {
  if (!value) return;
  const path = joinRuntimePath(currentDirectoryPath.value, value);
  if (path === currentFilePath.value) return;
  const revision = ++directoryNavigationRevision;
  loadingDirectoryPath.value = directories.value.has(path) ? undefined : path;
  try {
    const parent = parentPath(path);
    if (parent !== path && !directories.value.has(path)) {
      const listing = await ensureDirectory(parent);
      if (revision !== directoryNavigationRevision) return;
      const entry = listing.entries.find((item) => item.name === path.split("/").at(-1));
      if (entry?.kind === "file") return openFile(entry);
    }
  } catch {
    if (revision !== directoryNavigationRevision) return;
  }
  if (revision !== directoryNavigationRevision) return;
  return revealDirectory(path, true);
}
const workspaceTreeNodes = computed(() => treeNodes(pickerRootPath.value || runtimeRoot.value, normalizedFileSearch.value, searchResult.value, layout.value === "grid"));
const popupNodes = computed(() => treeNodes(popupRoot.value, pickerSearch.value.trim(), pickerResult.value));

function treeNodes(root: string, query: string, result?: RuntimeFileSearchResult, grid = false): RepositoryFileTreeNode[] {
  if (query && props.pathSearchSupported) {
    return (result?.entries || []).filter((entry) => view.value.showHidden || !relativeExplorerPath(root, entry.path)?.split("/").some((part) => part.startsWith("."))).map((entry) => ({
      id: `search:${entry.path}`,
      path: entry.path,
      name: entry.name,
      description: parentPath(entry.path),
      changes: changeIndex.value?.get(entry.path.replaceAll("\\", "/")),
      kind: entry.kind,
      depth: 0,
      selectable: true,
      active: entry.path === selectedPath.value,
    }));
  }
  return flattenLoadedDirectories(root, 0, [], grid);
}

async function updateBreadcrumbPicker(index: number, segment: RepositoryBreadcrumbSegment, nextOpen: boolean) {
  if (!nextOpen) {
    if (openBreadcrumbIndex.value === index) closePicker();
    return;
  }
  popupRoot.value = segment.directoryPath;
  openBreadcrumbIndex.value = index;
  pickerSearch.value = "";
  popupError.value = undefined;
  popupLoading.value = !directories.value.has(segment.directoryPath);
  try {
    await ensureDirectory(segment.directoryPath);
  } catch (error) {
    if (popupRoot.value === segment.directoryPath) popupError.value = { path: segment.directoryPath, error };
  } finally {
    if (popupRoot.value === segment.directoryPath) popupLoading.value = false;
  }
}

function closePicker() {
  openBreadcrumbIndex.value = undefined;
  pickerSearch.value = "";
  popupRoot.value = "";
}


watch(() => `${props.instanceId}:${props.sessionKind}:${props.sessionId}`, () => {
  void loadWorkspace();
}, { immediate: true });

watch(() => props.runtimeFileDrivesSupported, () => {
  void loadRuntimeDrives();
});

watch([gitVisible, () => props.context.repositoryRoot, () => props.context.snapshotId], ([insideRepository, root, snapshot], [wasInside, previousRoot]) => {
  if (!insideRepository) {
    changesRequest++;
    changes.value = undefined;
    return;
  }
  if (root !== previousRoot) changes.value = undefined;
  if (wasInside && root === previousRoot && snapshot === loadedContextSnapshot) return;
  void refreshRepositoryState();
});

function usePathSearch(root: typeof pickerRootPath) {
  const query = ref("");
  const result = ref<RuntimeFileSearchResult>();
  const loading = ref(false);
  const error = ref<unknown>();
  watch([query, root, searchRevision, () => props.pathSearchSupported], ([value, path, , supported], _previous, onCleanup) => {
    result.value = undefined;
    error.value = undefined;
    loading.value = Boolean(value.trim() && path && supported);
    if (!loading.value) return;
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      try {
        const response = await searchRuntimeFiles(target.value, path, value.trim(), 100, { signal: controller.signal });
        if (!controller.signal.aborted) result.value = response;
      } catch (failure) {
        if (!controller.signal.aborted) error.value = failure;
      } finally {
        if (!controller.signal.aborted) loading.value = false;
      }
    }, 180);
    onCleanup(() => {
      window.clearTimeout(timer);
      controller.abort();
    });
  });
  return { query, result, loading, error };
}

async function loadWorkspace() {
  const revision = ++loadRevision.value;
  directoryNavigationRevision += 1;
  loadingDirectoryPath.value = undefined;
  loadingDirectoryPaths.value = new Set();
  backStack.value = [];
  forwardStack.value = [];
  selectedPath.value = "";
  loadingWorkspace.value = true;
  workspaceLoadError.value = undefined;
  directoryLoadError.value = undefined;
  fileOpenError.value = undefined;
  fileOpenRevision += 1;
  openingFilePath.value = undefined;
  void loadRuntimeDrives();
  try {
    const rootPath = runtimeRoot.value;
    pickerRootPath.value = rootPath;
    if (gitBacked.value) void refreshRepositoryState();
    const root = await getRuntimeFileDirectory(target.value, rootPath);
    if (revision !== loadRevision.value) return;
    directories.value = new Map(directories.value).set(rootPath, root).set(root.path, root);
    pickerRootPath.value = root.path;
  } catch (error) {
    if (revision === loadRevision.value) workspaceLoadError.value = error;
  } finally {
    if (revision === loadRevision.value) loadingWorkspace.value = false;
  }
}

let expansionRevision = 0;
function collapseAll() {
  expansionRevision++;
  expandedPaths.value = new Set();
}

function setDirectoryPathLoading(path: string, active: boolean) {
  if (loadingDirectoryPaths.value.has(path) === active) return;
  const next = new Set(loadingDirectoryPaths.value);
  if (active) next.add(path);
  else next.delete(path);
  loadingDirectoryPaths.value = next;
}

async function toggleDirectory(entry: RuntimeFileDirectoryEntry) {
  directoryLoadError.value = undefined;
  const revision = expansionRevision;
  const navigation = directoryNavigationRevision;
  if (expandedPaths.value.has(entry.path)) {
    const next = new Set(expandedPaths.value);
    next.delete(entry.path);
    expandedPaths.value = next;
    return;
  }
  if (loadingDirectoryPaths.value.has(entry.path)) return;
  if (!directories.value.has(entry.path)) {
    setDirectoryPathLoading(entry.path, true);
    try {
      await ensureDirectory(entry.path);
    } catch (error) {
      if (navigation !== directoryNavigationRevision || revision !== expansionRevision) return;
      if (openBreadcrumbIndex.value !== undefined) popupError.value = { path: entry.path, error };
      else directoryLoadError.value = { path: entry.path, error };
      return;
    } finally {
      setDirectoryPathLoading(entry.path, false);
    }
  }
  if (navigation === directoryNavigationRevision && revision === expansionRevision) expandedPaths.value = new Set(expandedPaths.value).add(entry.path);
}

function flattenLoadedDirectories(path = runtimeRoot.value, depth = 0, result: RepositoryFileTreeNode[] = [], grid = false) {
  for (const entry of visibleEntries(directories.value.get(path)?.entries || [], view.value)) {
    result.push({
      id: `browse:${entry.path}`,
      path: entry.path,
      name: entry.name,
      kind: entry.kind,
      size: entry.size,
      editable: entry.editable,
      changes: changeIndex.value?.get(entry.path.replaceAll("\\", "/")),
      depth,
      expandable: entry.traversable,
      expanded: !grid && entry.traversable && expandedPaths.value.has(entry.path),
      loading: entry.traversable && loadingDirectoryPaths.value.has(entry.path),
      selectable: entry.kind === "file",
      active: entry.path === selectedPath.value,
    });
    if (!grid && entry.traversable && expandedPaths.value.has(entry.path)) flattenLoadedDirectories(entry.path, depth + 1, result);
  }
  return result;
}

function toggleWorkspaceTreeNode(node: RepositoryFileTreeNode) {
  const entry = directoryEntry(node.path);
  if (entry) void toggleDirectory(entry);
}

function selectWorkspaceTreeNode(node: RepositoryFileTreeNode) {
  if (node.kind === "directory") {
    void revealDirectory(node.path, true);
    return;
  }
  closePicker();
  selectedPath.value = node.path;
  void openFile({ path: node.path });
}

async function revealDirectory(absolutePath: string, leavePreview = false, remember = true) {
  const revision = ++directoryNavigationRevision;
  const cached = directories.value.has(absolutePath);
  directoryLoadError.value = undefined;
  loadingDirectoryPath.value = cached ? undefined : absolutePath;
  try {
    const listing = await ensureDirectory(absolutePath);
    if (revision !== directoryNavigationRevision) return;
    if (remember && (currentFilePath.value || pickerRootPath.value !== listing.path || fileSearch.value)) rememberLocation();
    selectedPath.value = currentFilePath.value;
    pickerRootPath.value = listing.path;
    pendingScroll.value = 0;
    fileSearch.value = "";
    if (leavePreview) {
      closePicker();
      workspaceLoadError.value = undefined;
      selectTab("");
    }
  } catch (error) {
    if (revision !== directoryNavigationRevision) return;
    directoryLoadError.value = { path: absolutePath, error };
    if (leavePreview && (currentFilePath.value || normalizedFileSearch.value)) {
      showControlPlaneToast(t("repository.errors.directoryLoad"), "error");
    }
  } finally {
    if (revision === directoryNavigationRevision) loadingDirectoryPath.value = undefined;
  }
}

async function revealUnsupportedFileAsDirectory(path: string, fileRevision: number, navigationRevision: number) {
  let listing: RuntimeFileDirectoryListing;
  try {
    listing = await ensureDirectory(path);
  } catch {
    return false;
  }
  if (fileRevision !== fileOpenRevision || navigationRevision !== directoryNavigationRevision) return true;
  openingFilePath.value = undefined;
  await revealDirectory(listing.path, true, false);
  selectedPath.value = "";
  return true;
}

const loadingDirectories = new Map<string, Promise<RuntimeFileDirectoryListing>>();
async function ensureDirectory(absolutePath: string) {
  const existing = directories.value.get(absolutePath);
  if (existing) return existing;
  const pending = loadingDirectories.get(absolutePath);
  if (pending) return pending;
  const request = getRuntimeFileDirectory(target.value, absolutePath);
  loadingDirectories.set(absolutePath, request);
  try {
    const listing = await request;
    directories.value = new Map(directories.value).set(absolutePath, listing).set(listing.path, listing);
    return listing;
  } finally {
    loadingDirectories.delete(absolutePath);
  }
}

async function ensureAncestorDirectoryForCreate(path: string) {
  let directory = parentPath(path);
  for (;;) {
    try {
      return await ensureDirectory(directory);
    } catch (error) {
      if (!(error instanceof ApiError && error.code === "RUNTIME_PATH_NOT_FOUND")) throw error;
      const parent = parentPath(directory);
      if (parent === directory) throw error;
      directory = parent;
    }
  }
}

function directoryEntry(relativePath: string) {
  const parent = parentPath(relativePath);
  return directories.value.get(parent)?.entries.find((entry) => entry.path === relativePath);
}

function parentPath(absolutePath: string) {
  return parentRuntimePath(absolutePath);
}

async function openFile(entry: RuntimeFileDirectoryEntry | { path: string; line?: number }, remember = true) {
  if (remember && entry.path !== currentFilePath.value) rememberLocation();
  if (remember) selectedPath.value = entry.path;
  closePicker();
  directoryNavigationRevision += 1;
  const navigationRevision = directoryNavigationRevision;
  loadingDirectoryPath.value = undefined;
  const revision = ++fileOpenRevision;
  const id = `file:${entry.path}`;
  const line = "line" in entry ? entry.line : undefined;
  fileOpenError.value = undefined;
  const existing = tabs.value.find((tab) => tab.id === id);
  if (existing) {
    if (existing.kind === "file") existing.line = line;
    selectTab(id, revision);
    return;
  }
  openingFilePath.value = entry.path;
  try {
    const tab = await readFileTab(entry.path, id, line);
    if (revision !== fileOpenRevision) return;
    tabs.value.push(tab);
    activeTabId.value = id;
  } catch (error) {
    if (revision !== fileOpenRevision) return;
    if (isRuntimeFileUnsupportedError(error) && await revealUnsupportedFileAsDirectory(entry.path, revision, navigationRevision)) return;
    if (revision !== fileOpenRevision || navigationRevision !== directoryNavigationRevision) return;
    activeTabId.value = "";
    fileOpenError.value = { path: entry.path, error };
  } finally {
    if (revision === fileOpenRevision) openingFilePath.value = undefined;
  }
}

async function readFileTab(path: string, id: string, line?: number): Promise<FileTab | MediaTab> {
  const fileTarget = target.value;
  const contentSupported = props.fileContentSupported;
  if (!contentSupported || !isRepositoryMediaPath(path)) {
    try {
      const file = await getRuntimeFile(fileTarget, path);
      return { ...file, id, kind: "file", line };
    } catch (error) {
      const binaryOrLarge = error instanceof ApiError && (
        error.code === "REPOSITORY_FILE_BINARY"
        || error.code === "REPOSITORY_FILE_TOO_LARGE"
        || error.code === "RUNTIME_FILES_FILE_BINARY"
        || error.code === "RUNTIME_FILES_FILE_TOO_LARGE"
      );
      if (!contentSupported || !binaryOrLarge) throw error;
    }
  }
  const headers = await getRuntimeFileContentHeaders(fileTarget, path);
  return { id, kind: "media", path, previewKind: repositoryMediaKind(headers.get("content-type")) };
}

function selectTab(id: string, revision = ++fileOpenRevision) {
  if (revision !== fileOpenRevision) return;
  fileOpenError.value = undefined;
  openingFilePath.value = undefined;
  activeTabId.value = id;
  fileView.value = activeTab.value?.line ? "source" : "preview";
}

watch(
  [() => props.initialFileRequestId, () => props.initialFilePath, () => props.context.repositoryRoot, () => props.context.cwdRelativePath],
  ([, href]) => {
    if (!href) return;
    const location = runtimeFileLocation(href, runtimeRoot.value);
    if (location) void openFile(location);
  },
  { immediate: true },
);

function openNewFileDialog(directory: string) {
  newFileDirectory.value = directory;
  closePicker();
  newFilePath.value = "";
  newFileError.value = undefined;
  newFileDialogOpen.value = true;
}

async function createFile() {
  const input = newFilePath.value.trim();
  if (!input || fileActionPending.value) return;
  fileActionPending.value = true;
  newFileError.value = undefined;
  try {
    const path = joinRuntimePath(newFileDirectory.value, input);
    const listing = await ensureAncestorDirectoryForCreate(path);
    const result = await createRuntimeFile(target.value, {
      path,
      content: "",
      expectedSnapshotId: listing.snapshotId,
    });
    const file = requireMutationFile(result);
    await applyFileMutation(result);
    const id = `file:${file.path}`;
    rememberLocation();
    tabs.value.push({ ...file, id, kind: "file" });
    selectedPath.value = file.path;
    selectTab(id);
    newFileDialogOpen.value = false;
  } catch (error) {
    newFileError.value = error;
    if (isStale(error)) await refreshLoadedDirectories();
  } finally {
    fileActionPending.value = false;
  }
}

function openRenameDialog(tab: FileTab) {
  renameTarget.value = tab;
  renameDestination.value = tab.path;
  renameError.value = undefined;
  renameDialogOpen.value = true;
}

async function renameFile() {
  const tab = renameTarget.value;
  const destination = renameDestination.value.trim();
  if (!tab || !destination || destination === tab.path || fileActionPending.value) return;
  fileActionPending.value = true;
  renameError.value = undefined;
  const oldId = tab.id;
  try {
    const listing = await ensureDirectory(parentPath(tab.path));
    const result = await renameRuntimeFile(target.value, {
      path: tab.path,
      destination: joinRuntimePath(parentPath(tab.path), destination),
      expectedVersion: tab.version,
      expectedSnapshotId: listing.snapshotId,
    });
    const file = requireMutationFile(result);
    await applyFileMutation(result);
    const cached = tabs.value.find((item) => item.id === oldId);
    updateFileHistory(tab.path, file.path);
    Object.assign(tab, file, { id: `file:${file.path}`, kind: "file" });
    if (cached && cached !== tab) Object.assign(cached, tab);
    if (activeTabId.value === oldId) activeTabId.value = tab.id;
    renameDialogOpen.value = false;
  } catch (error) {
    renameError.value = error;
    if (isStale(error)) {
      await Promise.all([refreshLoadedDirectories(), refreshOpenFile(tab)]);
    }
  } finally {
    fileActionPending.value = false;
  }
}

function openDeleteDialog(tab: FileTab) {
  deleteTarget.value = tab;
  deleteError.value = undefined;
  deleteDialogOpen.value = true;
}

async function deleteFile() {
  const tab = deleteTarget.value;
  if (!tab || fileActionPending.value) return;
  fileActionPending.value = true;
  deleteError.value = undefined;
  try {
    const listing = await ensureDirectory(parentPath(tab.path));
    const result = await deleteRuntimeFile(target.value, {
      path: tab.path,
      expectedVersion: tab.version,
      expectedSnapshotId: listing.snapshotId,
      confirm: true,
    });
    await applyFileMutation(result);
    updateFileHistory(tab.path);
    closeTab(tab.id);
    deleteDialogOpen.value = false;
  } catch (error) {
    deleteError.value = error;
    if (isStale(error)) {
      await Promise.all([refreshLoadedDirectories(), refreshOpenFile(tab)]);
    }
  } finally {
    fileActionPending.value = false;
  }
}

async function refreshOpenFile(tab: FileTab) {
  try {
    Object.assign(tab, await getRuntimeFile(target.value, tab.path));
  } catch {}
}

async function refreshRepositoryState() {
  if (!gitVisible.value) return;
  const request = ++changesRequest;
  try {
    const [nextContext, nextChanges] = await Promise.all([
      getRepositoryContext(target.value),
      getRepositoryChanges(target.value),
    ]);
    if (request !== changesRequest) return;
    loadedContextSnapshot = nextContext.snapshotId;
    changes.value = nextChanges;
    queryClient.setQueryData(repositoryContextQueryKey(), nextContext);
  } catch {
    if (request === changesRequest) changes.value = undefined;
  }
}

async function applyFileMutation(_result: RuntimeFileMutationResult) {
  searchRevision.value++;
  if (gitVisible.value) await refreshRepositoryState();
  await refreshLoadedDirectories();
}

function updateFileHistory(path: string, destination?: string) {
  if (selectedPath.value === path) selectedPath.value = destination || "";
  for (const stack of [backStack, forwardStack]) {
    if (!destination) stack.value = stack.value.filter((location) => location.file !== path);
    for (const location of stack.value) {
      if (location.file === path) location.file = destination || "";
      if (location.selected === path) location.selected = destination || "";
    }
  }
}

async function refreshBrowser() {
  if (refreshing.value || loadingDirectoryPath.value) return;
  const revision = directoryNavigationRevision;
  const root = pickerRootPath.value;
  refreshing.value = true;
  if (props.runtimeFileDrivesSupported) void loadRuntimeDrives();
  try {
    const listing = await getRuntimeFileDirectory(target.value, root);
    if (revision !== directoryNavigationRevision) return;
    directories.value = new Map(directories.value).set(root, listing).set(listing.path, listing);
    tabs.value = tabs.value.filter((tab) => parentPath(tab.path) !== root);
    workspaceLoadError.value = undefined;
    directoryLoadError.value = undefined;
    searchRevision.value++;
    if (gitBacked.value) void refreshRepositoryState();
  } catch (error) {
    if (revision === directoryNavigationRevision) showControlPlaneToast(t("repository.errors.directoryLoad"), "error");
  } finally {
    refreshing.value = false;
  }
}

async function refreshLoadedDirectories() {
  const paths = [...directories.value.keys()];
  const refreshed = await Promise.allSettled(paths.map(async (path) => [path, await getRuntimeFileDirectory(target.value, path)] as const));
  const next = new Map(directories.value);
  for (const item of refreshed) if (item.status === "fulfilled") next.set(item.value[0], item.value[1]);
  directories.value = next;
}

function repositoryContextQueryKey() {
  return ["repository-context", props.instanceId, props.sessionKind, props.sessionId];
}

function requireMutationFile(result: RuntimeFileMutationResult) {
  if (!result.file) throw new Error("The server did not return the updated file.");
  return result.file;
}

function isStale(error: unknown) {
  return error instanceof ApiError && (error.code === "RUNTIME_FILES_FILE_STALE" || error.code === "RUNTIME_FILES_STATE_STALE" || error.code === "REPOSITORY_FILE_STALE" || error.code === "REPOSITORY_STATE_STALE");
}

function closeTab(id: string) {
  const closed = tabs.value.find((tab) => tab.id === id);
  tabs.value = tabs.value.filter((tab) => tab.id !== id);
  if (closed && activeTabId.value === id && !openingFilePath.value) {
    pickerRootPath.value = parentPath(closed.path);
    fileSearch.value = "";
    selectTab("");
  }
}

</script>

<style scoped>
.repository-workspace { display: block; width: 100%; height: 100%; min-width: 0; min-height: 0; container-type: inline-size; }
.repository-workspace-content { display: grid; width: 100%; height: 100%; min-width: 0; min-height: 0; grid-template-rows: auto minmax(0, 1fr); overflow: hidden; background: var(--workspace-bg, var(--background)); color: var(--text); }
.repository-workspace-head { display: flex; min-width: 0; min-height: 40px; align-items: center; gap: 4px; border-bottom: 1px solid var(--line-subtle); padding: 4px 6px 4px 10px; }
.repository-workspace-head-actions { display: flex; min-width: max-content; flex: 0 0 auto; align-items: center; gap: 2px; }
.repository-workspace-toolbar-button { width: 30px; height: 30px; flex: 0 0 30px; color: var(--text-muted); }
:global(.repository-workspace-menu) { min-width: min(180px, var(--reka-dropdown-menu-content-available-width)); max-width: var(--reka-dropdown-menu-content-available-width); }
:global(.repository-drive-menu) { min-width: min(148px, var(--reka-dropdown-menu-content-available-width)); }
:global(.repository-workspace-menu .repository-workspace-menu-delete) { color: var(--status-danger); }
.repository-drive-check { margin-inline-start: auto; color: var(--text-strong); }
.repository-drive-menu-empty, .repository-drive-menu-error { padding: 6px 8px; font-size: 12px; line-height: 1.4; }
.repository-drive-menu-empty { color: var(--text-muted); }
.repository-drive-menu-error { color: var(--status-danger); }
.repository-workspace-menu-scroll :deep([data-task-handoff-scroll-viewport]) { max-height: max(0px, calc(var(--reka-dropdown-menu-content-available-height) - 10px)); }
:global(.repository-row-menu) { min-width: 0; width: min(218px, var(--reka-context-menu-content-available-width)); }
.repository-row-menu-scroll :deep([data-task-handoff-scroll-viewport]) { max-height: max(0px, calc(var(--reka-context-menu-content-available-height) - 10px)); }
.repository-workspace-menu-scroll :deep([role="menuitem"]),
.repository-row-menu-scroll :deep([role="menuitem"]) { font-size: 13px; font-weight: 400; overflow-wrap: anywhere; }
.repository-row-menu-scroll :deep(.repository-row-delete) { color: var(--status-danger); }
.repository-workspace-view-count { display: inline-flex; min-width: 19px; height: 18px; margin-inline-start: auto; align-items: center; justify-content: center; border: 1px solid var(--line-subtle); border-radius: 999px; background: var(--surface-subtle); color: var(--text); font-size: 11px; line-height: 1; padding: 0 5px; }
.repository-workspace-body { min-width: 0; min-height: 0; overflow: hidden; }
.repository-workspace-main { display: grid; width: 100%; height: 100%; min-width: 0; min-height: 0; grid-template-rows: minmax(0, 1fr); }
.repository-workspace-editor { display: grid; min-height: 0; grid-template-rows: minmax(0, 1fr); }
.repository-workspace-editor-body { display: flex; min-height: 0; overflow: hidden; flex-direction: column; background: var(--workspace-bg); }
.repository-workspace-file-error-body { align-items: center; justify-content: center; padding: 24px; }
.repository-workspace-file-error-body :deep(.repository-error-notice) { width: min(680px, 100%); }
.repository-workspace-file-loading-body { align-items: center; justify-content: center; gap: 8px; padding: 24px; color: var(--text-muted); font-size: 12px; }
.repository-workspace-file-loading-body > small { max-width: min(680px, 100%); overflow: hidden; font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace; font-size: 12px; text-overflow: ellipsis; white-space: nowrap; }
.repository-workspace-browser { display: grid; min-width: 0; min-height: 0; grid-template-rows: auto minmax(0, 1fr); }
.repository-workspace-browser-scroll { min-width: 0; min-height: 0; }
.repository-workspace-browser-content { padding: 4px 6px; min-width: 0; container-type: inline-size; }
@container (max-width: 420px) {
  .repository-workspace-head { gap: 1px; padding-inline: 3px; }
  .repository-workspace-toolbar-button { width: 26px; flex-basis: 26px; }
}
.repository-workspace-spin { animation: repository-workspace-spin 0.9s linear infinite; }
:global([role="dialog"].repository-file-action-dialog) { width: min(480px, calc(100vw - 32px)); gap: 14px; border-color: var(--line-subtle); background: hsl(var(--background)); color: var(--text); }
.repository-file-action-form { display: grid; gap: 9px; }
.repository-file-action-form > label { color: var(--text-muted); font-size: 12px; font-weight: 700; }
.repository-file-action-form > p, .repository-file-action-error { margin: 0; color: var(--status-danger); font-size: 12px; }
.repository-file-action-form :deep(input) { font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace; font-size: 12px; }
.repository-file-action-form :deep(button), :global([role="dialog"].repository-file-action-dialog button) { gap: 6px; }
@keyframes repository-workspace-spin { to { transform: rotate(360deg); } }
@media (prefers-reduced-motion: reduce) { .repository-workspace-spin { animation: none; } }
</style>

<template>
  <section class="workspace-fields">
    <div class="section-head">
      <span>{{ t("instances.create.workspace") }}</span>
      <Button v-if="canSelectGit && sourceDraft.mode === 'project'" type="button" variant="ghost" size="xs" class="field-action" @click="$emit('update:newProjectOpen', !newProjectOpen)">
        <Plus v-if="!newProjectOpen" aria-hidden="true" />
        {{ newProjectOpen ? t("instances.create.useExisting") : t("instances.create.addRepository") }}
      </Button>
    </div>

    <ToggleGroup
      v-if="[canSelectManaged, canSelectLocalFolder, canSelectGit].filter(Boolean).length > 1"
      type="single"
      class="source-modes"
      :aria-label="t('instances.create.workspaceSource')"
      :model-value="sourceDraft.mode"
      @update:model-value="selectMode"
    >
      <ToggleGroupItem v-if="canSelectManaged" value="managed" size="xs"><HardDrive aria-hidden="true" />{{ t("instances.create.managedWorkspace") }}</ToggleGroupItem>
      <ToggleGroupItem v-if="canSelectLocalFolder" value="local-folder" size="xs"><Folder aria-hidden="true" />{{ t("instances.create.localFolder") }}</ToggleGroupItem>
      <ToggleGroupItem v-if="canSelectGit" value="project" size="xs"><GitBranch aria-hidden="true" />{{ t("instances.create.initializeFromGit") }}</ToggleGroupItem>
    </ToggleGroup>

    <p v-if="canSelectManaged && sourceDraft.mode === 'managed'" class="workspace-note">{{ t('instances.create.managedWorkspaceHint') }}</p>
    <div v-else-if="canSelectGit && sourceDraft.mode === 'project' && !newProjectOpen" class="step-fields">
      <label>
        <span>{{ t("instances.create.repository") }}</span>
        <ControlPlaneSelect v-model="sourceDraft.projectId" :placeholder="t('instances.create.selectProject')">
          <ControlPlaneSelectItem v-for="project in projects" :key="project.id" :value="project.id">{{ project.name }}</ControlPlaneSelectItem>
        </ControlPlaneSelect>
      </label>
    </div>

    <div v-else-if="canSelectGit && sourceDraft.mode === 'project'" class="step-fields">
      <label>
        <span>{{ t("instances.create.name") }}</span>
        <ControlPlaneInput v-model="newProject.name" :placeholder="t('instances.create.repositoryName')" />
      </label>
      <label>
        <span>{{ t("instances.create.gitUrl") }}</span>
        <!-- i18n-audit-allow-next-line code-token: example Git remote URL -->
        <ControlPlaneInput v-model="newProject.url" placeholder="https://github.com/org/repo" />
      </label>
      <label v-if="canManageSecrets">
        <span>{{ t("instances.create.gitCredential") }}</span>
        <ControlPlaneSelect :model-value="newProject.gitCredentialId || noCredentialValue" :placeholder="t('instances.create.noGitCredential')" @update:model-value="newProject.gitCredentialId = $event === noCredentialValue ? '' : $event">
          <ControlPlaneSelectItem :value="noCredentialValue">{{ t("instances.create.noGitCredential") }}</ControlPlaneSelectItem>
          <ControlPlaneSelectItem v-for="credential in enabledGitCredentials" :key="credential.id" :value="credential.id">{{ credential.name }} · {{ credential.scope.host }}{{ credential.scope.pathPrefix }}</ControlPlaneSelectItem>
        </ControlPlaneSelect>
      </label>
      <Button variant="outline" size="sm" :disabled="!canCreateProject || creatingProject" @click="$emit('create-project')">
        <Plus :size="15" />
        <span>{{ creatingProject ? t("instances.create.creating") : t("instances.create.createRepository") }}</span>
      </Button>
    </div>

    <div v-else-if="canSelectLocalFolder && sourceDraft.mode === 'local-folder'" class="step-fields">
      <div class="field-group">
        <div class="field-head">
          <span class="field-label">{{ t("instances.create.projectFolder") }}</span>
          <TooltipProvider :delay-duration="120">
            <Tooltip>
              <TooltipTrigger as-child>
                <button type="button" class="field-label-hint" :aria-label="t('instances.create.projectFolderHint')">
                  <CircleQuestionMark :size="13" aria-hidden="true" />
                </button>
              </TooltipTrigger>
              <TooltipContent class="field-hint-tooltip" side="top" :side-offset="8">{{ t("instances.create.projectFolderHint") }}</TooltipContent>
            </Tooltip>
          </TooltipProvider>
        </div>
        <ControlPlaneSelect :aria-label="t('instances.create.projectFolder')" :model-value="localFolderSelectValue" :placeholder="t('instances.create.selectLocalFolder')" @update:model-value="$emit('select-local-folder', $event)">
          <ControlPlaneSelectItem v-for="folder in localFolders" :key="folder.id" :value="folder.id">{{ nodeLocalFolderDisplayName(folder, locale) }} · {{ folder.path }}</ControlPlaneSelectItem>
          <ControlPlaneSelectItem :value="chooseFolderValue">{{ t("instances.create.chooseFolder") }}</ControlPlaneSelectItem>
        </ControlPlaneSelect>
      </div>
      <span v-if="localPathOpen || sourceDraft.localPath" class="field-with-action">
        <ControlPlaneInput :model-value="sourceDraft.localPath" :placeholder="localPathPlaceholder" @update:model-value="$emit('set-local-folder-path', $event)" />
        <Button v-if="canBrowseProjectFolder" variant="outline" size="sm" :disabled="creatingLocalFolder" @click="$emit('choose-project-folder-path')">
          <FolderOpen :size="14" />
          <span>{{ creatingLocalFolder ? t("instances.create.choosing") : t("instances.create.browse") }}</span>
        </Button>
      </span>
      <NodeFolderTree
        v-if="showNodeFolderTree"
        :error="nodeFolderTreeError"
        :loading="loadingNodeFolderTree"
        :rows="nodeFolderTreeRows"
        :selected-path="sourceDraft.localPath"
        @refresh="$emit('load-node-folder-roots')"
        @select="$emit('select-node-folder-path', $event)"
      />
    </div>

    <p v-if="projectCreateError" class="control-plane-error">{{ projectCreateError }}</p>
  </section>
</template>

<script setup lang="ts">
import { CircleQuestionMark, Folder, FolderOpen, GitBranch, HardDrive, Plus } from "@lucide/vue";
import { computed } from "vue";
import { useI18n } from "vue-i18n";
import type { NodeLocalFolder, Project } from "../../../api/types";
import type { GitCredentialPublic } from "@task-handoff/protocol/managed-git-credentials";
import { nodeLocalFolderDisplayName } from "../nodePath";
import { Button } from "../../../components/ui/button";
import { ToggleGroup, ToggleGroupItem } from "../../../components/ui/toggle-group";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "../../../components/ui/tooltip";
import ControlPlaneInput from "../shared/ControlPlaneInput.vue";
import ControlPlaneSelect from "../shared/ControlPlaneSelect.vue";
import ControlPlaneSelectItem from "../shared/ControlPlaneSelectItem.vue";
import NodeFolderTree from "./NodeFolderTree.vue";
import type { NodeFolderTreeNode } from "./nodeFolderTree";
import type { NewProjectDraft, SourceDraft, SourceMode } from "./newInstanceTypes";

const { locale, t } = useI18n();
const noCredentialValue = "__none__";

const props = defineProps<{
  canBrowseProjectFolder: boolean;
  canCreateProject: boolean;
  canManageSecrets: boolean;
  canSelectLocalFolder: boolean;
  chooseFolderValue: string;
  creatingLocalFolder: boolean;
  creatingProject: boolean;
  gitCredentials: GitCredentialPublic[];
  loadingNodeFolderTree: boolean;
  localFolderSelectValue: string;
  localFolders: NodeLocalFolder[];
  localPathOpen: boolean;
  localPathPlaceholder: string;
  newProject: NewProjectDraft;
  newProjectOpen: boolean;
  nodeFolderTreeError: string;
  nodeFolderTreeRows: NodeFolderTreeNode[];
  canSelectManaged: boolean;
  projectCreateError: string;
  projects: Project[];
  showNodeFolderTree: boolean;
  sourceDraft: SourceDraft;
  canSelectGit: boolean;
}>();

const enabledGitCredentials = computed(() => props.gitCredentials.filter((credential) => credential.status === "enabled"));

const emit = defineEmits<{
  "choose-project-folder-path": [];
  "create-project": [];
  "load-node-folder-roots": [];
  "select-local-folder": [value: string];
  "select-node-folder-path": [folder: NodeFolderTreeNode];
  "select-source-mode": [mode: SourceMode];
  "set-local-folder-path": [value: string];
  "update:newProjectOpen": [open: boolean];
}>();

function selectMode(mode: unknown) {
  if (mode === "managed" || mode === "local-folder" || mode === "project") emit("select-source-mode", mode);
}
</script>

<style scoped src="./WizardFields.css"></style>
<style scoped>
.workspace-note {
  margin: 0;
  font-size: 12px;
  line-height: 1.5;
  color: var(--text-muted);
}

.workspace-fields > .step-fields {
  margin-top: 6px;
}

.field-with-action {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  align-items: center;
  gap: 8px;
}

.field-with-action .inline-flex {
  min-height: 34px;
}

.control-plane-error {
  color: var(--status-danger);
  font-size: 12px;
}

@media (max-width: 560px) {
  .source-modes {
    grid-auto-flow: row;
  }

  .source-modes > button {
    justify-content: flex-start;
    padding-inline: 10px;
  }
}
</style>

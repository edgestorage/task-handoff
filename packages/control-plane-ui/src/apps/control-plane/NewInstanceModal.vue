<template>
  <Dialog :open="true" @update:open="requestClose">
    <DialogContent class="new-instance-modal" :aria-busy="creating">
      <div class="modal-head">
        <DialogTitle class="text-base tracking-normal">{{ t("instances.create.title") }}</DialogTitle>
        <DialogDescription class="sr-only">{{ t("instances.create.description") }}</DialogDescription>
        <DialogClose as-child>
          <Button type="button" variant="ghost" size="icon-sm" class="panel-close" :aria-label="t('instances.create.close')" :disabled="creating">
            <X :size="16" aria-hidden="true" />
          </Button>
        </DialogClose>
      </div>

      <div class="new-instance-body">
        <fieldset class="new-instance-fields" :disabled="creating">
          <div class="wizard-layout">
            <nav class="wizard-steps" :aria-label="t('instances.create.stepsLabel')">
              <button
                v-for="(item, index) in wizardSteps"
                :key="item.id"
                type="button"
                :class="{ complete: index < activeStepIndex }"
                :aria-current="step === item.id ? 'step' : undefined"
                :disabled="index > activeStepIndex && !canContinue"
                @click="goToStep(item.id)"
              >
                <span class="step-marker" aria-hidden="true">
                  <Check v-if="index < activeStepIndex" :size="13" />
                  <template v-else>{{ index + 1 }}</template>
                </span>
                {{ item.label }}
              </button>
            </nav>

            <ScrollArea class="wizard-panel-scroll" :horizontal="false">
              <div class="wizard-panel">
                <RuntimeStep
                  :step="step"
                  :nodes="nodes.data.value || []"
                  v-model:new-image-open="newImageOpen"
                  :can-create-image="canCreateImage"
                  :can-retain-git-credential="canManageSecrets"
                  :creating-image="creatingImage"
                  :docker-runtime-check-message="dockerRuntimeCheckMessage"
                  :docker-runtime-check-state="dockerRuntimeCheck.state"
                  :environment-templates="environmentTemplates.data.value || []"
                  :images="imageOptions.data.value || []"
                  :image-availability="imageAvailability.data.value || []"
                  :instance-draft="instanceDraft"
                  :git-credential="selectedProjectGitCredential"
                  :git-credential-id="selectedProjectGitCredentialId"
                  :git-credential-provisioning-supported="gitCredentialProvisioningSupported"
                  :git-source="selectedProject?.source.type === 'git-repository'"
                  :models="models.data.value || []"
                  :new-image="newImage"
                  :node-name="workspaceNodeName"
                  :runtime-draft="runtimeDraft"
                  :runtimes-for-selected-node="runtimesForSelectedNode"
                  :selected-runtime="selectedRuntime"
                  :selected-runtime-requires-image="selectedRuntimeRequiresImage"
                  :selected-node-platform="dockerRuntimeCheck.platform || selectedNodePlatform"
                  @check-docker-runtime="checkSelectedDockerRuntime"
                  @create-image="createQuickImage"
                  @open-model-settings="$emit('open-model-settings')"
                >
                  <SourceStep
                    v-model:new-project-open="newProjectOpen"
                    :can-browse-project-folder="canBrowseProjectFolder"
                    :can-create-project="canCreateProject"
                    :can-manage-secrets="canManageSecrets"
                    :can-select-local-folder="canSelectLocalFolder"
                    :choose-folder-value="chooseFolderValue"
                    :creating-local-folder="creatingLocalFolder"
                    :creating-project="creatingProject"
                    :loading-node-folder-tree="loadingNodeFolderTree"
                    :local-folder-select-value="localFolderSelectValue"
                    :local-folders="localFolders.data.value || []"
                    :local-path-open="localPathOpen"
                    :local-path-placeholder="localPathPlaceholder"
                    :git-credentials="gitCredentials.data.value || []"
                    :new-project="newProject"
                    :node-folder-tree-error="nodeFolderTreeError"
                    :node-folder-tree-rows="nodeFolderTreeRows"
                    :project-create-error="projectCreateError"
                    :projects="workspaceProjects"
                    :show-node-folder-tree="showNodeFolderTree"
                    :source-draft="sourceDraft"
                    :can-select-managed="workspaceOptions.managed"
                    :can-select-git="workspaceOptions.git"
                    @choose-project-folder-path="chooseProjectFolderPath"
                    @create-project="createQuickProject"
                    @load-node-folder-roots="loadNodeFolderRoots"
                    @select-local-folder="selectLocalFolder"
                    @select-node-folder-path="selectNodeFolderPath"
                    @select-source-mode="selectSourceMode"
                    @set-local-folder-path="setLocalFolderPath"
                  />
                </RuntimeStep>
              </div>
            </ScrollArea>
          </div>
        </fieldset>
      </div>

      <div class="modal-actions">
        <span v-if="currentBlockedReason" class="create-blocked-reason" role="status">{{ currentBlockedReason }}</span>
        <Button variant="outline" size="sm" :disabled="creating" @click="step === 'runtime' ? $emit('close') : previousStep()">{{ step === "runtime" ? t("instances.create.cancel") : t("instances.create.back") }}</Button>
        <Button v-if="step === 'runtime'" size="sm" :disabled="!canContinue || creating" @click="nextStep">
          <span>{{ t("instances.create.continue") }}</span>
          <ArrowRight :size="15" aria-hidden="true" />
        </Button>
        <Button v-else size="sm" :disabled="!canCreateInstance || creating" :aria-label="t(creating ? 'instances.create.creating' : 'instances.create.create')" @click="createInstance">
          <LoaderCircle v-if="creating" class="animate-spin motion-reduce:animate-none" :size="15" />
          <Plus v-else :size="15" />
          <span>{{ creating ? t("instances.create.creating") : t("instances.create.create") }}</span>
        </Button>
      </div>
    </DialogContent>
  </Dialog>
</template>

<script setup lang="ts">
import { runtimeWorkspaceCapabilities, supportsNodeRuntimeOperation } from "@task-handoff/protocol/control-plane";
import { computed, reactive, ref, watch } from "vue";
import { useQueryClient } from "@tanstack/vue-query";
import { ArrowRight, Check, LoaderCircle, Plus, X } from "@lucide/vue";
import { useI18n } from "vue-i18n";
import { supportsNodeGitWorkspaceProvisioning, supportsNodeManagedGitCredentialRegistry } from "@task-handoff/protocol/control-plane";
import { translateApiError } from "../../i18n/apiError";
import { checkNodeRuntime, createControlledInstance, createImage, createProject, listNodeFolderTree, useAuthSessionQuery, useCurrentAccessQuery, useEnvironmentTemplatesQuery, useGitCredentialsQuery, useImageOptionsQuery, useModelsQuery, useNodeImageAvailabilityQuery, useNodeLocalFoldersQuery, useNodeRuntimesPayloadQuery, useNodesQuery, useProjectsQuery } from "../../api/queries";
import { controlPlaneQueryKeys } from "../../api/queryKeys.ts";
import type { CreateControlledInstanceResult, InstanceBoardItem } from "../../api/types";
import { Button } from "../../components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogTitle } from "../../components/ui/dialog";
import { ScrollArea } from "../../components/ui/scroll-area";
import RuntimeStep from "./new-instance/RuntimeStep.vue";
import SourceStep from "./new-instance/SourceStep.vue";
import { dockerDaemonDetails, nodePlatform, type DockerRuntimeCheckState } from "./new-instance/dockerRuntimeGuidance";
import { defaultImageTag, resolveImageTag } from "./new-instance/imageTagSelection";
import type { NodeFolderTreeNode } from "./new-instance/nodeFolderTree";
import type { InstanceDraft, NewImageDraft, NewProjectDraft, ProjectFolderSelection, RuntimeDraft, SourceDraft, SourceMode, WizardStep } from "./new-instance/newInstanceTypes";
import { nodeFolderSelectionMode, nodePathName } from "./nodePath";
import { useNodeFolderBrowser } from "./useNodeFolderBrowser";
import { showControlPlaneToast } from "./useControlPlaneToasts";

const { t } = useI18n();

const emit = defineEmits<{
  close: [];
  created: [instance: InstanceBoardItem];
  "open-model-settings": [];
}>();

const props = defineProps<{
  chooseProjectFolder?: () => Promise<ProjectFolderSelection | undefined>;
}>();

const wizardSteps = computed<Array<{ id: WizardStep; label: string }>>(() => [
  { id: "runtime", label: t("instances.create.runtime") },
  { id: "source", label: t("instances.create.configuration") },
]);
const chooseFolderValue = "__choose_folder__";
const CONTROL_PLANE_LOCAL_NODE_LABEL = "task-handoff.control-plane.local";

const queryClient = useQueryClient();
const authSession = useAuthSessionQuery();
const currentAccess = useCurrentAccessQuery(computed(() => Boolean(authSession.data.value?.authenticated)));
const canManageSecrets = computed(() => authSession.data.value?.enabled !== true || currentAccess.data.value?.permissionIds.includes("secrets:manage") === true);
const projects = useProjectsQuery();
const models = useModelsQuery();
const imageOptions = useImageOptionsQuery();
const nodes = useNodesQuery();
const nodeRuntimes = useNodeRuntimesPayloadQuery();

const step = ref<WizardStep>("runtime");
const newProjectOpen = ref(false);
const newImageOpen = ref(false);
const projectCreateError = ref("");
const creating = ref(false);
const creatingProject = ref(false);
const creatingImage = ref(false);
const creatingLocalFolder = ref(false);
const localPathOpen = ref(false);

function requestClose(open: boolean) {
  if (!open && !creating.value) {
    emit("close");
  }
}

const dockerRuntimeCheck = reactive<{ key: string; state: DockerRuntimeCheckState; rawMessage: string; serverVersion: string; platform: string }>({
  key: "",
  state: "idle",
  rawMessage: "",
  serverVersion: "",
  platform: "",
});

const sourceDraft = reactive<SourceDraft>({
  mode: "managed",
  projectId: "",
  localFolderId: "",
  localPath: "",
});
const {
  error: nodeFolderTreeError,
  loadRoots: loadNodeFolderRootsForNode,
  loading: loadingNodeFolderTree,
  reset: resetNodeFolderTree,
  rows: nodeFolderTreeRows,
  selectFolder: expandNodeFolder,
} = useNodeFolderBrowser({
  errorText,
  load: listNodeFolderTree,
  onSelect: setLocalFolderPath,
});
const runtimeDraft = reactive<RuntimeDraft>({
  nodeId: "",
  runtimeId: "",
  environmentSourceType: "image",
  environmentTemplateId: "",
  imageId: "",
  imageTag: "",
});
const imageAvailability = useNodeImageAvailabilityQuery(() => runtimeDraft.nodeId);
const environmentTemplates = useEnvironmentTemplatesQuery(() => runtimeDraft.nodeId);
const instanceDraft = reactive<InstanceDraft>({
  name: "",
  modelEntityIds: [],
  retainGitCredential: false,
});
const newProject = reactive<NewProjectDraft>({
  name: "",
  url: "",
  gitCredentialId: "",
});
const newImage = reactive<NewImageDraft>({
  name: "",
  reference: "",
});
const activeStepIndex = computed(() => stepIndex(step.value));
const workspaceRuntimes = computed(() => (nodeRuntimes.data.value?.data || []).filter((runtime) => runtime.nodeId === runtimeDraft.nodeId));
const selectedRuntime = computed(() => workspaceRuntimes.value.find((runtime) => runtime.id === runtimeDraft.runtimeId));
const workspaceOptions = computed(() => selectedRuntime.value
  ? runtimeWorkspaceCapabilities(selectedRuntime.value)
  : { managed: false, localFolder: false, git: false });
const canSelectLocalFolder = computed(() => workspaceOptions.value.localFolder);
const workspaceProjects = computed(() => workspaceOptions.value.git
  ? (projects.data.value || []).filter((project) => project.source.type !== "local-folder") : []);
const selectedProject = computed(() => sourceDraft.mode === "project"
  ? workspaceProjects.value.find((project) => project.id === sourceDraft.projectId) : undefined);
const localFolders = useNodeLocalFoldersQuery(() => runtimeDraft.nodeId, computed(() => canSelectLocalFolder.value && sourceDraft.mode === "local-folder"));
const gitCredentials = useGitCredentialsQuery(computed(() => sourceDraft.mode === "project" && canManageSecrets.value));
const selectedProjectGitCredentialId = computed(() => selectedProject.value?.source.type === "git-repository"
  ? selectedProject.value.source.auth?.secretId || ""
  : "");
const selectedProjectGitCredential = computed(() => (gitCredentials.data.value || [])
  .find((credential) => credential.id === selectedProjectGitCredentialId.value));
watch(() => selectedProject.value?.id, () => {
  instanceDraft.retainGitCredential = false;
});
const selectedNode = computed(() => (nodes.data.value || []).find((node) => node.id === runtimeDraft.nodeId));
const selectedLocalFolder = computed(() => (localFolders.data.value || []).find((folder) => folder.id === sourceDraft.localFolderId));
const localFolderPath = computed(() => sourceDraft.localPath.trim());
const localFolderSelectValue = computed(() => (localPathOpen.value || localFolderPath.value ? chooseFolderValue : sourceDraft.localFolderId));
const selectedWorkspaceNodeIsControlPlaneLocal = computed(() => selectedNode.value?.labels[CONTROL_PLANE_LOCAL_NODE_LABEL] === "true");
const folderSelectionMode = computed(() => nodeFolderSelectionMode(selectedWorkspaceNodeIsControlPlaneLocal.value, Boolean(props.chooseProjectFolder)));
const canBrowseProjectFolder = computed(() => folderSelectionMode.value === "native");
const showNodeFolderTree = computed(() => sourceDraft.mode === "local-folder" && localPathOpen.value && Boolean(runtimeDraft.nodeId) && folderSelectionMode.value === "node");
const localPathPlaceholder = computed(() => (folderSelectionMode.value === "native" ? "/Users/me/project" : "/path/to/project/on-node"));
const runtimesForSelectedNode = workspaceRuntimes;
const selectedNodePlatform = computed(() => nodePlatform(selectedNode.value));
const controlPlaneDefaultNodeId = computed(() => {
  const items = nodes.data.value || [];
  return items.find((node) => node.labels[CONTROL_PLANE_LOCAL_NODE_LABEL] === "true")?.id || items[0]?.id || "";
});
const workspaceNodeName = computed(() => selectedNode.value?.name || "");
const selectedImageOption = computed(() => (imageOptions.data.value || []).find((image) => image.id === runtimeDraft.imageId));
const selectedNodeAgentCapabilities = computed(() => {
  const agent = selectedNode.value?.capabilities.agent;
  return agent && typeof agent === "object" && !Array.isArray(agent)
    ? (agent as Record<string, unknown>).capabilities
    : undefined;
});
const gitCredentialProvisioningSupported = computed(() => Boolean(
  selectedRuntime.value
  && supportsNodeManagedGitCredentialRegistry(selectedNodeAgentCapabilities.value)
  && supportsNodeGitWorkspaceProvisioning(selectedNodeAgentCapabilities.value, selectedRuntime.value.type),
));
watch(gitCredentialProvisioningSupported, (supported) => {
  if (supported) return;
  instanceDraft.retainGitCredential = false;
});
const selectedDockerRuntimeKey = computed(() => selectedRuntime.value?.type === "docker" ? `${runtimeDraft.nodeId}:${selectedRuntime.value.id}` : "");
const dockerRuntimeCheckMessage = computed(() => {
  if (dockerRuntimeCheck.rawMessage) return dockerRuntimeCheck.rawMessage;
  if (dockerRuntimeCheck.state === "checking") return t("instances.create.docker.checkingDaemon");
  if (dockerRuntimeCheck.state === "online") {
    return dockerRuntimeCheck.serverVersion
      ? t("instances.create.docker.daemonVersionAvailable", { version: dockerRuntimeCheck.serverVersion })
      : t("instances.create.docker.daemonAvailable");
  }
  if (dockerRuntimeCheck.state === "offline") return t("instances.create.docker.daemonUnavailable");
  return "";
});
const selectedRuntimeRequiresImage = computed(() => {
  if (!selectedRuntime.value) {
    return true;
  }
  const requiresImage = selectedRuntime.value.capabilities.requiresImage;
  return typeof requiresImage === "boolean" ? requiresImage : selectedRuntime.value.type !== "local";
});
const sourceBlockedReason = computed(() => {
  if (sourceDraft.mode === "managed" && workspaceOptions.value.managed) return "";
  if (sourceDraft.mode === "project" && workspaceOptions.value.git) {
    return selectedProject.value && !newProjectOpen.value ? "" : t("instances.create.blocked.repository");
  }
  if (sourceDraft.mode === "local-folder" && canSelectLocalFolder.value) {
    return selectedLocalFolder.value || localFolderPath.value ? "" : t("instances.create.blocked.localFolder");
  }
  return t("instances.create.blocked.workspaceUnavailable");
});
const runtimeBlockedReason = computed(() => {
  if (!runtimeDraft.nodeId) return t("instances.create.blocked.node");
  if (!workspaceRuntimes.value.length) {
    const phase = nodeRuntimes.data.value?.meta?.nodeStates?.find((state) => state.nodeId === runtimeDraft.nodeId)?.phase;
    const loading = nodeRuntimes.isFetching.value || phase === "uninitialized" || phase === "loading";
    return t(loading ? "instances.create.blocked.loadingRuntimes" : "instances.create.blocked.noNodeRuntimes");
  }
  const runtime = selectedRuntime.value;
  if (!runtime) {
    return t("instances.create.blocked.runtime");
  }
  if (!Object.values(workspaceOptions.value).some(Boolean)) return t("instances.create.blocked.workspaceUnavailable");
  if (runtime.type === "kubernetes") {
    if (!supportsNodeRuntimeOperation(selectedNodeAgentCapabilities.value, runtime, "create")) return t("instances.create.blocked.kubernetesUnavailable");
    if (runtimeDraft.environmentSourceType === "template") return t("instances.create.blocked.kubernetesEnvironment");
  }
  if (runtime.type === "docker") {
    if (dockerRuntimeCheck.key !== selectedDockerRuntimeKey.value || dockerRuntimeCheck.state === "idle" || dockerRuntimeCheck.state === "checking") {
      return t("instances.create.blocked.dockerChecking");
    }
    if (dockerRuntimeCheck.state !== "online") {
      return t("instances.create.blocked.dockerUnavailable");
    }
  }
  if (selectedRuntimeRequiresImage.value && runtimeDraft.environmentSourceType === "image" && !runtimeDraft.imageId) {
    return t("instances.create.blocked.image");
  }
  if (selectedRuntimeRequiresImage.value && runtimeDraft.environmentSourceType === "template" && !runtimeDraft.environmentTemplateId) {
    return t("instances.create.blocked.environmentTemplate");
  }
  return "";
});
const currentBlockedReason = computed(() => runtimeBlockedReason.value || (step.value === "source" ? sourceBlockedReason.value : ""));
const canContinue = computed(() => !currentBlockedReason.value);
const canCreateInstance = computed(() => !sourceBlockedReason.value && !runtimeBlockedReason.value);
const canCreateProject = computed(() => Boolean(newProject.name.trim() && newProject.url.trim()));
const canCreateImage = computed(() => Boolean(newImage.name.trim() && newImage.reference.trim()));

watch(
  [() => runtimeDraft.nodeId, () => runtimeDraft.runtimeId, workspaceOptions],
  ([nodeId, runtimeId, options], [previousNode, previousRuntime]) => {
    const changed = nodeId !== previousNode || runtimeId !== previousRuntime;
    const available = sourceDraft.mode === "managed" ? options.managed : sourceDraft.mode === "project" ? options.git : options.localFolder;
    if (changed || !available) {
      selectSourceMode(options.managed ? "managed" : options.localFolder ? "local-folder" : "project");
      sourceDraft.projectId = "";
      sourceDraft.localFolderId = "";
      sourceDraft.localPath = "";
      newProjectOpen.value = false;
      localPathOpen.value = false;
      instanceDraft.retainGitCredential = false;
      if (changed) step.value = "runtime";
    }
    if (selectedRuntime.value?.type !== "docker") runtimeDraft.environmentSourceType = "image";
  },
  { immediate: true },
);

watch(
  () => nodes.data.value,
  (items) => {
    if (!items?.some((node) => node.id === runtimeDraft.nodeId)) runtimeDraft.nodeId = controlPlaneDefaultNodeId.value;
  },
  { immediate: true },
);

watch(
  () => runtimeDraft.nodeId,
  () => {
    resetNodeFolderTree();
  },
);

watch(
  showNodeFolderTree,
  (open) => {
    if (open && !nodeFolderTreeRows.value.length) {
      void loadNodeFolderRoots();
    }
  },
);

watch(
  () => imageOptions.data.value,
  (items) => {
    const imageItems = items || [];
    if (runtimeDraft.imageId && !imageItems.some((image) => image.id === runtimeDraft.imageId)) {
      runtimeDraft.imageId = "";
    }
    if (selectedRuntimeRequiresImage.value && !runtimeDraft.imageId && imageItems[0]) {
      runtimeDraft.imageId = imageItems[0].id;
    }
    runtimeDraft.imageTag = resolveImageTag(imageItems.find((image) => image.id === runtimeDraft.imageId), runtimeDraft.imageTag);
  },
  { immediate: true },
);

watch(
  () => runtimeDraft.imageId,
  (imageId) => {
    runtimeDraft.imageTag = defaultImageTag((imageOptions.data.value || []).find((image) => image.id === imageId));
  },
);

watch(
  runtimesForSelectedNode,
  () => {
    ensureRuntimeForNode();
  },
  { immediate: true },
);

watch(
  () => localFolders.data.value,
  (items) => {
    if (sourceDraft.localFolderId && !(items || []).some((folder) => folder.id === sourceDraft.localFolderId)) {
      sourceDraft.localFolderId = "";
    }
  },
  { immediate: true },
);

watch(
  () => sourceDraft.localFolderId,
  (folderId) => {
    if (folderId) {
      sourceDraft.localPath = "";
    }
  },
);

watch(
  () => runtimeDraft.nodeId,
  () => {
    ensureRuntimeForNode();
    runtimeDraft.environmentTemplateId = "";
  },
);

watch(
  () => environmentTemplates.data.value,
  (items) => {
    const ready = (items || []).filter((template) => template.status === "ready");
    if (runtimeDraft.environmentTemplateId && !ready.some((template) => template.id === runtimeDraft.environmentTemplateId)) {
      runtimeDraft.environmentTemplateId = "";
    }
    if (runtimeDraft.environmentSourceType === "template" && !runtimeDraft.environmentTemplateId) {
      runtimeDraft.environmentTemplateId = ready[0]?.id || "";
    }
  },
  { immediate: true },
);

watch(
  () => runtimeDraft.runtimeId,
  () => {
    if (!selectedRuntimeRequiresImage.value) {
      runtimeDraft.imageId = "";
      newImageOpen.value = false;
      return;
    }
    if (!runtimeDraft.imageId) {
      runtimeDraft.imageId = imageOptions.data.value?.[0]?.id || "";
    }
  },
);

watch(
  selectedDockerRuntimeKey,
  (key) => {
    dockerRuntimeCheck.key = key;
    dockerRuntimeCheck.state = "idle";
    dockerRuntimeCheck.rawMessage = "";
    dockerRuntimeCheck.serverVersion = "";
    dockerRuntimeCheck.platform = "";
    if (key) {
      void checkSelectedDockerRuntime();
    }
  },
  { immediate: true },
);

watch(
  () => models.data.value,
  (items) => {
    const modelIds = new Set((items || []).map((model) => model.id));
    instanceDraft.modelEntityIds = instanceDraft.modelEntityIds.filter((id) => modelIds.has(id));
  },
  { immediate: true },
);

function stepIndex(value: WizardStep) {
  return wizardSteps.value.findIndex((item) => item.id === value);
}

function selectSourceMode(mode: SourceMode) {
  sourceDraft.mode = mode;
  projectCreateError.value = "";
  if (mode !== "project") {
    newProjectOpen.value = false;
  }
}

function selectLocalFolder(value: string) {
  projectCreateError.value = "";
  if (value === chooseFolderValue) {
    sourceDraft.localFolderId = "";
    localPathOpen.value = true;
    if (canBrowseProjectFolder.value) {
      void chooseProjectFolderPath();
    } else {
      void loadNodeFolderRoots();
    }
    return;
  }
  sourceDraft.localFolderId = value;
  sourceDraft.localPath = "";
  localPathOpen.value = false;
}

function goToStep(target: WizardStep) {
  if (target === "runtime" || !runtimeBlockedReason.value) step.value = target;
}

function nextStep() {
  goToStep("source");
}

function previousStep() {
  const index = activeStepIndex.value;
  if (index > 0) {
    step.value = wizardSteps.value[index - 1].id;
  }
}

function ensureRuntimeForNode() {
  if (!runtimeDraft.nodeId) {
    runtimeDraft.runtimeId = "";
    return;
  }
  runtimeDraft.runtimeId = compatibleRuntimeId(runtimeDraft.runtimeId);
  if (!selectedRuntimeRequiresImage.value) {
    runtimeDraft.imageId = "";
    newImageOpen.value = false;
  }
}

function compatibleRuntimeId(preferredId: string) {
  const runtimes = runtimesForSelectedNode.value;
  return runtimes.some((runtime) => runtime.id === preferredId) ? preferredId : runtimes[0]?.id || "";
}

async function checkSelectedDockerRuntime() {
  const runtime = selectedRuntime.value;
  const key = selectedDockerRuntimeKey.value;
  if (!runtime || runtime.type !== "docker" || !key || dockerRuntimeCheck.state === "checking") {
    return;
  }
  dockerRuntimeCheck.key = key;
  dockerRuntimeCheck.state = "checking";
  dockerRuntimeCheck.rawMessage = "";
  dockerRuntimeCheck.serverVersion = "";
  try {
    const checked = await checkNodeRuntime(runtimeDraft.nodeId, runtime.id);
    if (selectedDockerRuntimeKey.value !== key) return;
    const details = dockerDaemonDetails(checked);
    dockerRuntimeCheck.platform = details.hostPlatform || "";
    if (checked.status === "online") {
      dockerRuntimeCheck.state = "online";
      dockerRuntimeCheck.serverVersion = details.serverVersion || "";
    } else {
      dockerRuntimeCheck.state = "offline";
      dockerRuntimeCheck.rawMessage = details.error || "";
    }
  } catch (error) {
    if (selectedDockerRuntimeKey.value !== key) return;
    dockerRuntimeCheck.state = "error";
    dockerRuntimeCheck.rawMessage = errorText(error);
  }
}

async function refresh() {
  await Promise.all([
    queryClient.invalidateQueries({ queryKey: ["control-plane-status"] }),
    queryClient.invalidateQueries({ queryKey: ["control-plane-projects"] }),
    queryClient.invalidateQueries({ queryKey: ["control-plane-models"] }),
    queryClient.invalidateQueries({ queryKey: ["control-plane-images"] }),
    queryClient.invalidateQueries({ queryKey: ["control-plane-nodes"] }),
    queryClient.invalidateQueries({ queryKey: ["control-plane-node-local-folders"] }),
    queryClient.invalidateQueries({ queryKey: controlPlaneQueryKeys.nodeRuntimes }),
    queryClient.invalidateQueries({ queryKey: controlPlaneQueryKeys.instanceBoard }),
  ]);
}

async function refreshAfterMutation(description: string) {
  try {
    await refresh();
  } catch (error) {
    showControlPlaneToast(t("instances.create.feedback.refreshFailed", { description, error: errorText(error) }), "error");
  }
}

async function createInstance() {
  if (!canCreateInstance.value || creating.value) {
    return;
  }
  creating.value = true;
  runtimeDraft.imageTag = resolveImageTag(selectedImageOption.value, runtimeDraft.imageTag);
  let created: CreateControlledInstanceResult;
  try {
    created = await createControlledInstance({
      ...(sourceDraft.mode === "managed"
        ? { source: { type: "managed" as const } }
        : sourceDraft.mode === "project"
        ? { projectId: sourceDraft.projectId }
        : {
            source: {
              type: "local-folder",
              ...(selectedLocalFolder.value ? { localFolderId: selectedLocalFolder.value.id } : {}),
              path: selectedLocalFolder.value?.path || localFolderPath.value,
              ownerNodeId: runtimeDraft.nodeId,
            },
            sourceSnapshot: selectedLocalFolder.value
              ? { ...selectedLocalFolder.value }
              : {
                  name: nodePathName(localFolderPath.value),
                  path: localFolderPath.value,
                },
          }),
      ...(selectedRuntimeRequiresImage.value
        ? {
            environmentSource: runtimeDraft.environmentSourceType === "template"
              ? { type: "template" as const, environmentTemplateId: runtimeDraft.environmentTemplateId }
              : { type: "image" as const, imageSelection: { imageId: runtimeDraft.imageId, ...(runtimeDraft.imageTag ? { tag: runtimeDraft.imageTag } : {}) } },
          }
        : {}),
      nodeId: runtimeDraft.nodeId,
      runtimeId: runtimeDraft.runtimeId,
      config: {
        autoImportAgentConfigs: false,
      },
      modelSelection: { modelEntityIds: [...instanceDraft.modelEntityIds] },
      ...(selectedProjectGitCredentialId.value && instanceDraft.retainGitCredential
        ? { gitCredentialRetention: "instance-retained" as const }
        : {}),
      start: true,
      ...(instanceDraft.name.trim() ? { name: instanceDraft.name.trim() } : {}),
    });
    instanceDraft.name = "";
    instanceDraft.modelEntityIds = [];
    instanceDraft.retainGitCredential = false;
  } catch (error) {
    showControlPlaneToast(errorText(error), "error");
    return;
  } finally {
    creating.value = false;
  }
  emit("created", created);
  emit("close");
  await refreshAfterMutation(t("instances.create.feedback.instanceCreated"));
  if (created.startOutcome.status === "failed") {
    showControlPlaneToast(t("instances.create.feedback.createdButStartFailed", { error: created.startOutcome.error?.message || t("common.status.unknown") }), "error");
  }
}

async function createQuickProject() {
  if (!canCreateProject.value || creatingProject.value) {
    return;
  }
  creatingProject.value = true;
  projectCreateError.value = "";
  let createdProjectName = t("instances.create.feedback.projectCreated");
  try {
    const defaultNodeId = runtimeDraft.nodeId;
    const credential = (gitCredentials.data.value || []).find((item) => item.id === newProject.gitCredentialId && item.status === "enabled");
    const project = await createProject({
      name: newProject.name.trim(),
      source: {
        type: "git-repository",
        url: newProject.url.trim(),
        ref: { type: "branch", name: "main" },
        auth: credential ? { type: credential.kind, secretId: credential.id } : { type: "none" },
        clone: { submodules: false, lfs: false, subdirectory: "" },
      },
      defaultImageSelection: runtimeDraft.imageId ? { imageId: runtimeDraft.imageId } : undefined,
      defaultNodeId,
    });
    newProject.name = "";
    newProject.url = "";
    newProject.gitCredentialId = "";
    newProjectOpen.value = false;
    sourceDraft.mode = "project";
    sourceDraft.projectId = project.id;
    createdProjectName = t("instances.create.feedback.namedCreated", { name: project.name });
  } catch (error) {
    showControlPlaneToast(errorText(error), "error");
    return;
  } finally {
    creatingProject.value = false;
  }
  await refreshAfterMutation(createdProjectName);
}

async function chooseProjectFolderPath() {
  if (!canBrowseProjectFolder.value) {
    localPathOpen.value = true;
    return;
  }
  const nodeId = runtimeDraft.nodeId;
  const runtimeId = runtimeDraft.runtimeId;
  const selected = await props.chooseProjectFolder?.();
  if (!selected || nodeId !== runtimeDraft.nodeId || runtimeId !== runtimeDraft.runtimeId || sourceDraft.mode !== "local-folder") {
    return;
  }
  const path = typeof selected === "string" ? selected : selected.path;
  const ownerNodeId = typeof selected === "string" ? runtimeDraft.nodeId : selected.ownerNodeId || runtimeDraft.nodeId;
  if (!ownerNodeId || ownerNodeId !== nodeId) {
    projectCreateError.value = t("instances.create.blocked.node");
    return;
  }
  creatingLocalFolder.value = true;
  try {
    sourceDraft.localFolderId = "";
    sourceDraft.localPath = path;
  } catch (error) {
    showControlPlaneToast(errorText(error), "error");
  } finally {
    creatingLocalFolder.value = false;
  }
}

function setLocalFolderPath(value: string) {
  sourceDraft.localPath = value;
  localPathOpen.value = true;
  if (value.trim()) {
    sourceDraft.localFolderId = "";
  }
}

async function loadNodeFolderRoots() {
  await loadNodeFolderRootsForNode(runtimeDraft.nodeId);
}

async function selectNodeFolderPath(folder: NodeFolderTreeNode) {
  await expandNodeFolder(folder);
}

async function createQuickImage() {
  if (!canCreateImage.value || creatingImage.value) {
    return;
  }
  creatingImage.value = true;
  let createdImageName = t("instances.create.feedback.imageCreated");
  try {
    const image = await createImage({
      name: newImage.name.trim(),
      reference: newImage.reference.trim(),
      pullPolicy: "if-not-present",
      capabilities: [],
      optionalApps: [],
      defaultEnv: {},
      labels: {},
    });
    newImage.name = "";
    newImage.reference = "";
    newImageOpen.value = false;
    runtimeDraft.imageId = image.id;
    createdImageName = t("instances.create.feedback.namedCreated", { name: image.name });
  } catch (error) {
    showControlPlaneToast(errorText(error), "error");
    return;
  } finally {
    creatingImage.value = false;
  }
  await refreshAfterMutation(createdImageName);
}

function errorText(error: unknown) {
  return translateApiError(error, t);
}
</script>

<style scoped>
:global([role="dialog"].new-instance-modal) {
  width: min(680px, calc(100vw - 32px));
  max-width: none;
  grid-template-columns: minmax(0, 1fr);
  grid-template-rows: auto minmax(0, 1fr) auto;
  overflow: hidden;
  gap: 0;
  padding: 0;
}

.new-instance-body {
  min-height: 0;
  overflow: hidden;
}

.modal-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 14px 14px 4px 20px;
}

.panel-close {
  color: var(--text-muted);
}

.new-instance-fields {
  height: 100%;
  min-width: 0;
  min-height: 0;
  margin: 0;
  border: 0;
  padding: 0;
}

.wizard-layout {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  grid-template-rows: auto minmax(0, 1fr);
  height: 100%;
}

.wizard-steps {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  border-bottom: 1px solid var(--line);
  padding: 0 20px;
}

.wizard-steps button {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  min-height: 44px;
  margin-bottom: -1px;
  border-bottom: 2px solid transparent;
  color: var(--text-muted);
  font-size: 13px;
  font-weight: 500;
  padding: 8px 4px;
}

.wizard-steps button:enabled:hover,
.wizard-steps button[aria-current] {
  color: var(--text-strong);
}

.wizard-steps button:focus-visible {
  outline: 2px solid var(--focus-ring-color);
  outline-offset: -3px;
}

.wizard-steps button[aria-current] {
  border-bottom-color: hsl(var(--primary));
}

.wizard-steps button.complete {
  color: var(--brand-accent);
}

.step-marker {
  display: grid;
  flex: 0 0 20px;
  height: 20px;
  place-items: center;
  border-radius: 50%;
  background: var(--surface-hover);
  font-size: 12px;
}

[aria-current] .step-marker {
  background: hsl(var(--primary));
  color: hsl(var(--primary-foreground));
}

.wizard-panel {
  min-width: 0;
  padding: 18px 20px 20px;
}

.wizard-panel-scroll {
  min-width: 0;
  min-height: 0;
}

.modal-actions {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
  border-top: 1px solid var(--line);
  padding: 12px 20px;
}

.create-blocked-reason {
  min-width: 0;
  margin-right: auto;
  color: var(--text-muted);
  font-size: 12px;
  overflow-wrap: anywhere;
}

@media (max-width: 560px) {
  .modal-head, .wizard-steps, .wizard-panel, .modal-actions {
    padding-inline: 14px;
  }

  .modal-actions {
    flex-wrap: wrap;
  }

  .create-blocked-reason {
    width: 100%;
  }
}
</style>

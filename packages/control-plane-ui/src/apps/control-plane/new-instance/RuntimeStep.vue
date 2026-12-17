<template>
  <section class="wizard-section">
    <template v-if="step === 'runtime'">
      <div class="step-fields runtime-fields">
        <label>
          <span>{{ t("instances.create.node") }}</span>
          <ControlPlaneSelect v-model="runtimeDraft.nodeId" :placeholder="t('instances.create.selectNode')">
            <ControlPlaneSelectItem v-for="node in nodes" :key="node.id" :value="node.id">{{ node.name }}</ControlPlaneSelectItem>
          </ControlPlaneSelect>
        </label>
        <div class="field-group">
          <span class="field-head">
            <span class="field-label">{{ t("instances.create.runtime") }}</span>
            <TooltipProvider :delay-duration="120">
              <Tooltip>
                <TooltipTrigger as-child>
                  <button type="button" class="field-label-hint" :aria-label="t('instances.create.runtimeHint')">
                    <CircleQuestionMark :size="13" aria-hidden="true" />
                  </button>
                </TooltipTrigger>
                <TooltipContent class="field-hint-tooltip" side="top" :side-offset="8">{{ t("instances.create.runtimeHint") }}</TooltipContent>
              </Tooltip>
            </TooltipProvider>
          </span>
          <ControlPlaneSelect v-model="runtimeDraft.runtimeId" :aria-label="t('instances.create.runtime')" :placeholder="t('instances.create.selectRuntime')">
            <ControlPlaneSelectItem v-for="runtime in runtimesForSelectedNode" :key="runtime.id" :value="runtime.id">{{ runtimeDisplayName(runtime, t) }}</ControlPlaneSelectItem>
          </ControlPlaneSelect>
        </div>
        <div v-if="selectedRuntime?.type === 'docker'" class="environment-source-field">
          <span>{{ t("instances.create.environmentSource") }}</span>
          <ToggleGroup type="single" class="source-modes" :aria-label="t('instances.create.environmentSource')" :model-value="runtimeDraft.environmentSourceType" @update:model-value="selectEnvironmentSource">
            <ToggleGroupItem value="image" size="xs"><Image aria-hidden="true" />{{ t("instances.create.image") }}</ToggleGroupItem>
            <ToggleGroupItem value="template" size="xs"><Package aria-hidden="true" />{{ t("instances.create.environmentTemplate") }}</ToggleGroupItem>
          </ToggleGroup>
        </div>
        <div v-if="selectedRuntimeRequiresImage && runtimeDraft.environmentSourceType === 'image'" class="image-picker-field">
          <div class="section-head">
            <span>{{ t("instances.create.image") }}</span>
            <Button type="button" variant="ghost" size="xs" class="field-action" @click="$emit('update:newImageOpen', !newImageOpen)">
              <Plus v-if="!newImageOpen" aria-hidden="true" />
              {{ newImageOpen ? t("instances.create.useExisting") : t("instances.create.addImage") }}
            </Button>
          </div>
          <Popover v-if="!newImageOpen" v-model:open="imagePickerOpen">
            <PopoverTrigger as-child>
              <button type="button" class="image-picker-trigger">
                <template v-if="selectedImage">
                  <ImageArtwork compact class="image-picker-trigger-artwork" :cover="selectedImage.cover" :icon-size="14" :name="selectedImage.name" />
                  <span class="image-picker-trigger-copy">
                    <strong>{{ selectedImage.name }}</strong>
                    <small :data-status="availabilityStatus(selectedImage.id)">{{ availabilityLabel(selectedImage.id) }}</small>
                  </span>
                </template>
                <span v-else class="image-picker-placeholder">{{ t("instances.create.selectImage") }}</span>
                <ChevronDown :size="16" />
              </button>
            </PopoverTrigger>
            <PopoverContent
              class="image-picker-popover"
              align="start"
              :collision-padding="12"
              :side-offset="6"
              :style="{ width: 'var(--reka-popover-trigger-width)', padding: '4px' }"
            >
              <label class="image-picker-search">
                <Search :size="14" />
                <input
                  ref="imageSearchInput"
                  v-model="imageSearch"
                  type="search"
                  :placeholder="t('instances.create.searchImages')"
                  :aria-label="t('instances.create.searchImages')"
                />
              </label>
              <ScrollArea class="image-picker-list">
                <div class="image-picker-list-content" role="listbox" :aria-label="t('instances.create.image')">
                  <section v-for="group in filteredImageGroups" :key="group.key" class="image-picker-group" role="group" :aria-label="group.label">
                    <div class="image-picker-group-label">{{ group.label }} · {{ group.images.length }}</div>
                    <div class="image-picker-options">
                      <button
                        v-for="image in group.images"
                        :key="image.id"
                        type="button"
                        role="option"
                        class="image-picker-option"
                        :class="{ selected: image.id === runtimeDraft.imageId }"
                        :aria-selected="image.id === runtimeDraft.imageId"
                        @click="selectImage(image.id)"
                      >
                        <ImageArtwork compact class="image-picker-option-artwork" :cover="image.cover" :icon-size="16" :name="image.name" />
                        <span class="image-picker-option-copy">
                          <span class="image-picker-option-head">
                            <strong>{{ image.name }}</strong>
                            <small :data-status="availabilityStatus(image.id)">{{ availabilityLabel(image.id) }}</small>
                          </span>
                          <span v-if="localizedImageDescription(image)" class="image-picker-option-description">{{ localizedImageDescription(image) }}</span>
                          <span class="image-picker-option-meta">
                            <code>{{ image.reference }}</code>
                            <span class="image-picker-option-capabilities">
                              <small v-for="capability in image.capabilities.slice(0, 3)" :key="capability">{{ capabilityLabel(capability) }}</small>
                              <small v-if="image.capabilities.length > 3">+{{ image.capabilities.length - 3 }}</small>
                            </span>
                          </span>
                        </span>
                        <Check v-if="image.id === runtimeDraft.imageId" :size="15" />
                      </button>
                    </div>
                  </section>
                  <div v-if="!filteredImageGroups.length" class="image-picker-empty">{{ t("instances.create.noImagesFound") }}</div>
                </div>
              </ScrollArea>
            </PopoverContent>
          </Popover>
        </div>
        <div v-if="selectedRuntimeRequiresImage && runtimeDraft.environmentSourceType === 'template'" class="image-picker-field">
          <span>{{ t("instances.create.environmentTemplate") }}</span>
          <Popover v-model:open="templatePickerOpen">
            <PopoverTrigger as-child>
              <button type="button" class="image-picker-trigger template-picker-trigger">
                <Package :size="20" />
                <span v-if="selectedTemplate" class="image-picker-trigger-copy">
                  <strong>{{ selectedTemplate.name }}</strong>
                  <small>{{ templateMeta(selectedTemplate) }}</small>
                </span>
                <span v-else class="image-picker-placeholder">{{ t("instances.create.selectEnvironmentTemplate") }}</span>
                <ChevronDown :size="16" />
              </button>
            </PopoverTrigger>
            <PopoverContent class="image-picker-popover" align="start" :collision-padding="12" :side-offset="6" :style="{ width: 'var(--reka-popover-trigger-width)', padding: '4px' }">
              <label class="image-picker-search">
                <Search :size="14" />
                <input ref="templateSearchInput" v-model="templateSearch" type="search" :placeholder="t('instances.create.searchEnvironmentTemplates')" :aria-label="t('instances.create.searchEnvironmentTemplates')" />
              </label>
              <ScrollArea class="image-picker-list">
                <div class="image-picker-list-content" role="listbox" :aria-label="t('instances.create.environmentTemplate')">
                  <div class="image-picker-options">
                    <button v-for="template in filteredTemplates" :key="template.id" type="button" role="option" class="image-picker-option template-picker-option" :class="{ selected: template.id === runtimeDraft.environmentTemplateId }" :aria-selected="template.id === runtimeDraft.environmentTemplateId" @click="selectTemplate(template.id)">
                      <Package :size="18" />
                      <span class="image-picker-option-copy">
                        <span class="image-picker-option-head"><strong>{{ template.name }}</strong><small data-status="available">{{ t("instances.create.templateReady") }}</small></span>
                        <span class="image-picker-option-meta"><code>{{ template.imageId }}</code><small>{{ templateMeta(template) }}</small></span>
                      </span>
                      <Check v-if="template.id === runtimeDraft.environmentTemplateId" :size="15" />
                    </button>
                  </div>
                  <div v-if="!filteredTemplates.length" class="image-picker-empty">{{ t("instances.create.noEnvironmentTemplates") }}</div>
                </div>
              </ScrollArea>
            </PopoverContent>
          </Popover>
        </div>
        <label v-if="selectedRuntimeRequiresImage && runtimeDraft.environmentSourceType === 'image' && selectedImage?.origin === 'market' && selectedImage.availableTags.length > 1 && !newImageOpen" class="image-tag-field">
          <span>{{ t("instances.create.imageTag") }}</span>
          <ControlPlaneSelect v-model="runtimeDraft.imageTag" :placeholder="t('instances.create.selectImageTag')">
            <ControlPlaneSelectItem v-for="tag in selectableTags" :key="tag.name" :value="tag.name">
              {{ tag.name }}<template v-if="tag.status !== 'active'"> · {{ lifecycleLabel(tag.status) }}</template>
            </ControlPlaneSelectItem>
          </ControlPlaneSelect>
        </label>
      </div>

      <div v-if="selectedRuntimeRequiresImage && runtimeDraft.environmentSourceType === 'image' && newImageOpen" class="step-fields inline-create">
        <label>
          <span>{{ t("instances.create.name") }}</span>
          <ControlPlaneInput v-model="newImage.name" :placeholder="t('instances.create.imageName')" />
        </label>
        <label>
          <span>{{ t("instances.create.imageReference") }}</span>
          <!-- i18n-audit-allow-next-line code-token: example OCI image reference -->
          <ControlPlaneInput v-model="newImage.reference" placeholder="docker.io/example/image:v1" />
        </label>
        <Button variant="outline" size="sm" :disabled="!canCreateImage || creatingImage" @click="$emit('create-image')">
          <Plus :size="15" />
          <span>{{ creatingImage ? t("instances.create.creating") : t("instances.create.createImage") }}</span>
        </Button>
      </div>

      <div v-if="selectedRuntime?.type === 'kubernetes'" class="runtime-notice" role="status">
        <Info :size="16" aria-hidden="true" />
        <span>{{ t('settings.kubernetes.requirements') }}</span>
      </div>
      <div v-if="selectedRuntime?.type === 'docker'" class="runtime-notice" :data-state="dockerRuntimeCheckState">
        <CircleCheck v-if="dockerRuntimeCheckState === 'online'" :size="16" aria-hidden="true" />
        <LoaderCircle v-else-if="dockerRuntimeCheckState === 'checking'" class="animate-spin motion-reduce:animate-none" :size="16" aria-hidden="true" />
        <CircleAlert v-else :size="16" aria-hidden="true" />
        <div class="runtime-check-copy" role="status">
          <strong>{{ dockerCheckTitle }}</strong>
          <span>{{ dockerRuntimeCheckMessage || dockerCheckFallback }}</span>
          <span v-if="dockerRuntimeCheckState === 'offline'">{{ installGuidanceMessage }}</span>
        </div>
        <div v-if="dockerRuntimeCheckState === 'idle' || dockerRuntimeCheckState === 'offline' || dockerRuntimeCheckState === 'error'" class="runtime-check-actions">
          <Button v-if="dockerRuntimeCheckState === 'offline'" as-child variant="outline" size="sm">
            <a :href="installGuidance.url" target="_blank" rel="noopener noreferrer">
              <ExternalLink :size="14" />
              <span>{{ installGuidanceLabel }}</span>
            </a>
          </Button>
          <Button variant="outline" size="sm" @click="$emit('check-docker-runtime')">
            <RefreshCw :size="14" />
            <span>{{ dockerRuntimeCheckState === "idle" ? t("instances.create.docker.check") : t("instances.create.docker.retry") }}</span>
          </Button>
        </div>
      </div>
    </template>
    <template v-else>
      <div class="runtime-summary">
        <div v-if="nodeName"><span>{{ t("instances.create.node") }}</span><strong :title="nodeName">{{ nodeName }}</strong></div>
        <div v-if="selectedRuntime"><span>{{ t("instances.create.runtime") }}</span><strong :title="runtimeDisplayName(selectedRuntime, t)">{{ runtimeDisplayName(selectedRuntime, t) }}</strong></div>
      </div>

      <div class="step-fields">
        <label class="instance-name-field">
          <span>{{ t("instances.create.name") }}</span>
          <ControlPlaneInput v-model="instanceDraft.name" :placeholder="t('instances.create.optionalInstanceName')" />
        </label>
      </div>
      <slot />

      <div v-if="gitSource && gitCredentialId && gitCredentialProvisioningSupported" class="git-credential-selection">
        <div class="git-credential-summary">
          <span>{{ t("instances.create.gitCredential") }}</span>
          <strong>{{ gitCredential?.name || gitCredentialId }}</strong>
          <small v-if="gitCredential">{{ gitCredential.scope.host }}{{ gitCredential.scope.pathPrefix }}</small>
        </div>
        <label class="config-check-field git-retention-field">
          <Checkbox :model-value="instanceDraft.retainGitCredential" :disabled="!canRetainGitCredential" @update:model-value="(value) => instanceDraft.retainGitCredential = value === true" />
          <span>
            {{ t("instances.create.retainGitCredential") }}
            <small>{{ t(instanceDraft.retainGitCredential ? "instances.create.retainedGitCredentialDescription" : "instances.create.operationOnlyGitCredentialDescription") }}</small>
          </span>
        </label>
      </div>
      <p v-else-if="gitSource && gitCredentialId" class="git-credential-unavailable" role="status">{{ t("instances.create.gitCredentialUnsupported") }}</p>

      <div class="instance-model-fields">
        <span class="instance-model-fields-title">{{ t("instances.settings.modelSelection") }}</span>
        <ModelEntitySelection v-model="instanceDraft.modelEntityIds" :models="models" :node-id="runtimeDraft.nodeId" context="create" @open-model-settings="$emit('open-model-settings')" />
      </div>
    </template>
  </section>
</template>

<script setup lang="ts">
import { Check, ChevronDown, CircleAlert, CircleCheck, CircleQuestionMark, ExternalLink, Image, Info, LoaderCircle, Package, Plus, RefreshCw, Search } from "@lucide/vue";
import { computed, nextTick, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import type { EnvironmentTemplate, ModelConfig, Node, NodeImageAvailability, NodeRuntime, SelectableImage } from "../../../api/types";
import type { GitCredentialPublic } from "@task-handoff/protocol/managed-git-credentials";
import { Button } from "../../../components/ui/button";
import { Checkbox } from "../../../components/ui/checkbox";
import { Popover, PopoverContent, PopoverTrigger } from "../../../components/ui/popover";
import { ScrollArea } from "../../../components/ui/scroll-area";
import { ToggleGroup, ToggleGroupItem } from "../../../components/ui/toggle-group";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "../../../components/ui/tooltip";
import ImageArtwork from "../shared/ImageArtwork.vue";
import { resolveImageDescription } from "../shared/imageDescription";
import { runtimeDisplayName } from "../shared/runtimeDisplay";
import { resolveImageTag, selectableImageTags } from "./imageTagSelection";
import ControlPlaneInput from "../shared/ControlPlaneInput.vue";
import ControlPlaneSelect from "../shared/ControlPlaneSelect.vue";
import ControlPlaneSelectItem from "../shared/ControlPlaneSelectItem.vue";
import ModelEntitySelection from "../../../components/models/ModelEntitySelection.vue";
import type { InstanceDraft, NewImageDraft, RuntimeDraft } from "./newInstanceTypes";
import { dockerInstallGuidance, type DockerRuntimeCheckState } from "./dockerRuntimeGuidance";

const { locale, t } = useI18n();

const props = defineProps<{
  canCreateImage: boolean;
  canRetainGitCredential: boolean;
  creatingImage: boolean;
  dockerRuntimeCheckMessage: string;
  dockerRuntimeCheckState: DockerRuntimeCheckState;
  images: SelectableImage[];
  environmentTemplates: EnvironmentTemplate[];
  imageAvailability: NodeImageAvailability[];
  instanceDraft: InstanceDraft;
  gitCredential?: GitCredentialPublic;
  gitCredentialId: string;
  gitCredentialProvisioningSupported: boolean;
  gitSource: boolean;
  models: ModelConfig[];
  newImage: NewImageDraft;
  newImageOpen: boolean;
  nodeName: string;
  runtimeDraft: RuntimeDraft;
  runtimesForSelectedNode: NodeRuntime[];
  selectedRuntime?: NodeRuntime;
  selectedRuntimeRequiresImage: boolean;
  selectedNodePlatform: string;
  nodes: Node[];
  step: "source" | "runtime";
}>();

const imagePickerOpen = ref(false);
const imageSearch = ref("");
const imageSearchInput = ref<HTMLInputElement>();
const templatePickerOpen = ref(false);
const templateSearch = ref("");
const templateSearchInput = ref<HTMLInputElement>();
const normalizedImageSearch = computed(() => imageSearch.value.trim().toLocaleLowerCase());
const imageMatchesSearch = (image: SelectableImage) => !normalizedImageSearch.value || [
  image.name,
  image.description,
  ...Object.values(image.localizedDescriptions || {}),
  image.reference,
  image.repository,
  image.market?.publisher,
  ...image.capabilities,
  ...image.optionalApps,
].filter(Boolean).join(" ").toLocaleLowerCase().includes(normalizedImageSearch.value);
const imageGroups = computed(() => [
  { key: "market", label: t("instances.create.marketImages"), images: props.images.filter((image) => image.origin === "market") },
  { key: "custom", label: t("instances.create.customImages"), images: props.images.filter((image) => image.origin === "custom") },
]);
const filteredImageGroups = computed(() => imageGroups.value
  .map((group) => ({ ...group, images: group.images.filter(imageMatchesSearch) }))
  .filter((group) => group.images.length));
const selectedImage = computed(() => props.images.find((image) => image.id === props.runtimeDraft.imageId));
const readyTemplates = computed(() => props.environmentTemplates.filter((template) => template.status === "ready"));
const selectedTemplate = computed(() => readyTemplates.value.find((template) => template.id === props.runtimeDraft.environmentTemplateId));
const filteredTemplates = computed(() => {
  const search = templateSearch.value.trim().toLocaleLowerCase();
  return readyTemplates.value.filter((template) => !search || `${template.name} ${template.imageId || ""} ${template.platform || ""} ${template.architecture || ""}`.toLocaleLowerCase().includes(search));
});
const templateMeta = (template: EnvironmentTemplate) => [template.platform, template.architecture, formatBytes(template.sizeBytes)].filter(Boolean).join(" · ");
const formatBytes = (bytes?: number) => {
  if (bytes === undefined) return "";
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${Math.round(bytes / 1024 / 1024)} MB`;
  return `${(bytes / 1024 / 1024 / 1024).toFixed(1)} GB`;
};
const localizedImageDescription = (image: SelectableImage) => resolveImageDescription(image, locale.value);
const selectableTags = computed(() => selectableImageTags(selectedImage.value));
const lifecycleLabel = (status: string) => t(`instances.create.lifecycle.${status}`);
const selectImage = (imageId: string) => {
  props.runtimeDraft.imageId = imageId;
  imagePickerOpen.value = false;
};
const selectTemplate = (templateId: string) => {
  props.runtimeDraft.environmentTemplateId = templateId;
  templatePickerOpen.value = false;
};
const selectEnvironmentSource = (type: unknown) => {
  if (type !== "image" && type !== "template") return;
  props.runtimeDraft.environmentSourceType = type;
  if (type === "template") {
    props.runtimeDraft.environmentTemplateId ||= readyTemplates.value[0]?.id || "";
    props.runtimeDraft.imageTag = "";
  }
  if (type === "image") {
    props.runtimeDraft.imageId ||= props.images[0]?.id || "";
    props.runtimeDraft.imageTag = resolveImageTag(selectedImage.value, props.runtimeDraft.imageTag);
  }
};
const installGuidance = computed(() => dockerInstallGuidance(props.selectedNodePlatform));
const installGuidanceLabel = computed(() => t(`instances.create.docker.install.${installGuidance.value.kind}Label`));
const installGuidanceMessage = computed(() => t(`instances.create.docker.install.${installGuidance.value.kind}Message`));
const dockerCheckTitle = computed(() => props.dockerRuntimeCheckState === "online"
  ? t("instances.create.docker.ready")
  : props.dockerRuntimeCheckState === "checking"
    ? t("instances.create.docker.checking")
    : props.dockerRuntimeCheckState === "offline"
      ? t("instances.create.docker.unavailable")
      : props.dockerRuntimeCheckState === "error"
        ? t("instances.create.docker.failed")
        : t("instances.create.docker.required"));
const dockerCheckFallback = computed(() => props.dockerRuntimeCheckState === "idle"
  ? t("instances.create.docker.mustCheck")
  : t("instances.create.docker.unverified"));
const availabilityStatus = (imageId: string) => props.imageAvailability.find((item) => item.image.id === imageId)?.status || "unknown";
const availabilityLabel = (imageId: string) => {
  const status = availabilityStatus(imageId);
  return status === "available"
    ? t("instances.create.availability.available")
    : status === "pull-required"
      ? t("instances.create.availability.pullRequired")
      : t("instances.create.availability.unknown");
};
const capabilityLabel = (capability: string) => t(`common.imageCapabilities.${capability}`, capability);
watch(imagePickerOpen, async (open) => {
  if (!open) {
    imageSearch.value = "";
    return;
  }
  await nextTick();
  imageSearchInput.value?.focus();
});
watch(templatePickerOpen, async (open) => {
  if (!open) {
    templateSearch.value = "";
    return;
  }
  await nextTick();
  templateSearchInput.value?.focus();
});

defineEmits<{
  "check-docker-runtime": [];
  "create-image": [];
  "open-model-settings": [];
  "update:newImageOpen": [open: boolean];
}>();
</script>

<style scoped src="./WizardFields.css"></style>
<style scoped>
.wizard-section {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 16px;
}

.instance-model-fields {
  overflow: hidden;
  border: 1px solid var(--line);
  border-radius: 8px;
  background: var(--surface-raised);
}

.instance-model-fields-title {
  display: block;
  border-bottom: 1px solid var(--line);
  padding: 10px 16px;
  color: var(--text-strong);
  font-size: 13px;
  font-weight: 500;
}

.runtime-fields {
  grid-template-columns: repeat(6, minmax(0, 1fr));
  gap: 16px 12px;
}

.runtime-fields > * {
  grid-column: span 3;
}

.runtime-fields > .environment-source-field,
.runtime-fields > .image-picker-field {
  grid-column: 1 / -1;
}

.runtime-fields:has(.image-tag-field) > .image-picker-field {
  grid-column: span 4;
}

.runtime-fields > .image-tag-field {
  grid-column: span 2;
}

.template-picker-trigger > svg:first-child {
  justify-self: center;
  color: var(--text-muted);
}

.template-picker-option {
  grid-template-columns: 28px minmax(0, 1fr) 15px;
  min-height: 58px;
}

.template-picker-option > svg:first-child {
  justify-self: center;
  color: var(--text-muted);
}

.image-picker-trigger {
  display: grid;
  grid-template-columns: 24px minmax(0, 1fr) auto;
  align-items: center;
  width: 100%;
  min-width: 0;
  min-height: 36px;
  gap: 8px;
  border: 1px solid var(--control-plane-select-border);
  border-radius: 6px;
  background: var(--control-plane-select-bg);
  color: var(--control-plane-select-text);
  cursor: pointer;
  padding: 5px 9px 5px 6px;
  text-align: left;
}

.image-picker-trigger > svg:last-child {
  opacity: 0.5;
}

.image-picker-trigger:not(.template-picker-trigger) .image-picker-placeholder {
  grid-column: 1 / 3;
  padding-left: 3px;
}

.image-picker-trigger:hover,
.image-picker-trigger:focus-visible,
.image-picker-trigger[data-state="open"] {
  border-color: var(--line-strong);
  background: var(--surface-hover);
  outline: none;
}

.image-picker-trigger-artwork {
  width: 24px;
  height: 24px;
  border-radius: 5px;
}

.image-picker-trigger-copy {
  display: flex;
  align-items: center;
  min-width: 0;
  gap: 8px;
}

.image-picker-trigger-copy strong,
.image-picker-trigger-copy small,
.image-picker-option strong,
.image-picker-option small,
.image-picker-placeholder {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.image-picker-trigger-copy strong {
  color: var(--text-strong);
  font-size: 13px;
  font-weight: 500;
}

.image-picker-trigger-copy small,
.image-picker-placeholder {
  color: var(--text-muted);
  font-size: 12px;
  font-weight: 400;
}

.image-picker-trigger-copy small {
  flex: 0 0 auto;
  max-width: 45%;
  margin-left: auto;
}

.image-picker-trigger-copy small[data-status="available"] {
  color: var(--status-success);
}

:global(.image-picker-popover) {
  display: grid;
  grid-template-rows: auto minmax(0, 1fr);
  width: var(--reka-popover-trigger-width);
  max-width: var(--reka-popover-content-available-width);
  max-height: min(440px, var(--reka-popover-content-available-height));
  overflow: hidden;
  border-color: var(--line);
  background: var(--surface-raised);
  padding: 4px;
}

.image-picker-search {
  display: flex;
  height: 34px;
  align-items: center;
  gap: 7px;
  margin: 2px 2px 4px;
  border: 1px solid var(--line-subtle);
  border-radius: 7px;
  background: var(--surface-inset);
  color: var(--text-muted);
  padding: 0 9px;
}

.image-picker-search:focus-within {
  border-color: var(--focus-ring);
}

.image-picker-search input {
  width: 100%;
  min-width: 0;
  border: 0;
  outline: 0;
  background: transparent;
  color: var(--text);
  font-size: 12px;
}

.image-picker-search input::placeholder {
  color: var(--text-subtle);
}

.image-picker-list {
  min-height: 0;
  max-height: none;
}

.image-picker-list-content {
  min-width: 0;
  padding-right: 8px;
}

.image-picker-group {
  display: grid;
}

.image-picker-group + .image-picker-group {
  border-top: 1px solid var(--line-subtle);
}

.image-picker-group-label {
  color: var(--text-muted);
  font-size: 12px;
  font-weight: 500;
  padding: 7px 8px 3px;
}

.image-picker-options {
  display: grid;
  gap: 2px;
}

.image-picker-option {
  display: grid;
  grid-template-columns: 36px minmax(0, 1fr) 15px;
  align-items: center;
  min-width: 0;
  min-height: 66px;
  gap: 10px;
  border: 0;
  border-radius: 7px;
  background: transparent;
  color: var(--text);
  cursor: pointer;
  padding: 7px 9px;
  text-align: left;
}

.image-picker-option:hover,
.image-picker-option:focus-visible {
  background: var(--surface-active);
  outline: none;
}

.image-picker-option.selected {
  background: var(--surface-active);
  color: var(--status-success);
}

.image-picker-option-artwork {
  width: 36px;
  height: 36px;
  min-height: 36px;
  border-radius: 7px;
}

.image-picker-option-copy {
  display: grid;
  min-width: 0;
  gap: 3px;
}

.image-picker-option-head,
.image-picker-option-meta {
  display: flex;
  min-width: 0;
  align-items: center;
  gap: 7px;
}

.image-picker-option-head strong {
  min-width: 0;
  flex: 1 1 auto;
  color: var(--text-strong);
  font-size: 13px;
  font-weight: 500;
}

.image-picker-option-head small {
  flex: 0 0 auto;
  border-radius: 999px;
  background: var(--surface-subtle);
  color: var(--text-muted);
  font-size: 10px;
  padding: 2px 6px;
}

.image-picker-option-head small[data-status="available"] {
  background: var(--status-success-bg);
  color: var(--status-success);
}

.image-picker-option-description {
  overflow: hidden;
  color: var(--text-muted);
  font-size: 12px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.image-picker-option-meta code {
  min-width: 0;
  flex: 1 1 auto;
  overflow: hidden;
  color: var(--text-subtle);
  font: 12px ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.image-picker-option-capabilities {
  display: flex;
  flex: 0 0 auto;
  gap: 3px;
}

.image-picker-option-capabilities small {
  border: 1px solid var(--line-subtle);
  border-radius: 4px;
  color: var(--text-muted);
  font-size: 10px;
  line-height: 16px;
  padding: 0 4px;
}

.image-picker-empty {
  color: var(--text-muted);
  font-size: 12px;
  padding: 24px 12px;
  text-align: center;
}

.runtime-notice {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr);
  align-items: start;
  gap: 8px;
  padding: 10px 12px;
  border-radius: 6px;
  background: var(--surface-raised);
  color: var(--text-muted);
  font-size: 12px;
  line-height: 1.5;
  overflow-wrap: anywhere;
}

.runtime-notice > svg {
  margin-top: 1px;
}

.runtime-notice[data-state="online"] > svg {
  color: var(--status-success);
}

.runtime-notice:is([data-state="offline"], [data-state="error"]) > svg {
  color: var(--status-warning);
}

.runtime-check-copy {
  display: flex;
  flex-wrap: wrap;
  gap: 4px 10px;
}

.runtime-check-copy strong {
  color: var(--text-strong);
  font-weight: 500;
}

.runtime-check-actions {
  grid-column: 2;
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.config-check-field {
  display: flex;
  align-items: center;
  gap: 9px;
  color: var(--text-strong);
  font-size: 12px;
  font-weight: 400;
}

.git-credential-selection {
  border-top: 1px solid var(--line);
  display: grid;
  gap: 12px;
  padding-top: 14px;
}

.git-credential-unavailable {
  color: var(--text-muted);
  font-size: 12px;
  line-height: 1.5;
  margin: 0;
}

.git-credential-summary {
  display: grid;
  gap: 3px;
}

.git-credential-summary > span,
.git-credential-summary > small {
  color: var(--text-muted);
  font-size: 12px;
  font-weight: 400;
}

.git-credential-summary > strong {
  color: var(--text-strong);
  font-size: 13px;
  font-weight: 500;
}

.git-retention-field {
  align-items: flex-start;
  font-weight: 400;
}

.git-retention-field > span {
  display: grid;
  gap: 3px;
}

.git-retention-field small {
  color: var(--text-muted);
  font-size: 12px;
  font-weight: 400;
  line-height: 1.45;
}

.runtime-summary {
  display: flex;
  gap: 12px;
  min-width: 0;
  border-radius: 6px;
  background: var(--surface-raised);
  padding: 10px 12px;
}

.runtime-summary > div {
  display: flex;
  align-items: center;
  flex: 1;
  gap: 8px;
  min-width: 0;
}

.runtime-summary span {
  flex-shrink: 0;
  color: var(--text-muted);
  font-size: 12px;
}

.runtime-summary strong {
  font-weight: 500;
  min-width: 0;
  overflow: hidden;
  color: var(--text-strong);
  font-size: 13px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

@media (max-width: 560px) {
  .runtime-fields {
    grid-template-columns: minmax(0, 1fr);
  }

  .runtime-fields > *,
  .runtime-fields > .image-tag-field,
  .runtime-fields:has(.image-tag-field) > .image-picker-field {
    grid-column: 1 / -1;
  }

  .runtime-summary {
    flex-direction: column;
    gap: 6px;
  }
}
</style>

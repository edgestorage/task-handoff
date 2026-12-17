<template>
  <div class="helm-install-panel">
    <ToggleGroup type="single" class="setup-modes" :disabled="disabled" :model-value="modelValue" :aria-label="t('settings.kubernetes.installMethod')" @update:model-value="choose">
      <ToggleGroupItem value="host"><Server aria-hidden="true" />{{ t('settings.kubernetes.host') }}</ToggleGroupItem>
      <ToggleGroupItem value="kubernetes"><Boxes aria-hidden="true" />{{ t('settings.kubernetes.helm') }}</ToggleGroupItem>
    </ToggleGroup>
    <template v-if="modelValue === 'kubernetes'">
      <div v-if="!release.data.value" class="helm-status" role="status">
        <LoaderCircle v-if="release.isFetching.value" class="animate-spin motion-reduce:animate-none" :size="16" aria-hidden="true" />
        <CircleAlert v-else :size="16" aria-hidden="true" />
        <p>{{ t(release.isFetching.value ? 'settings.kubernetes.checkingRelease' : 'settings.kubernetes.unavailable') }}</p>
        <Button v-if="!release.isFetching.value" type="button" size="sm" variant="outline" @click="release.refetch()">
          <RefreshCw aria-hidden="true" />{{ t('common.actions.retry') }}
        </Button>
      </div>
      <template v-else>
        <label class="helm-field" :for="`${fieldId}-storage-class`">
          <span>{{ t('settings.kubernetes.storageClassName') }}</span>
          <ControlPlaneInput :id="`${fieldId}-storage-class`" v-model.trim="settings.storageClassName" required :disabled="installed"
            :aria-invalid="!!storageError" :aria-describedby="storageError ? `${fieldId}-storage-error` : undefined" @blur="storageTouched = true" />
          <span v-if="storageError" :id="`${fieldId}-storage-error`" class="field-error">{{ t(`settings.kubernetes.${storageError}`) }}</span>
        </label>
        <Collapsible v-model:open="advancedOpen">
          <CollapsibleTrigger as-child>
            <Button type="button" size="sm" variant="ghost" :aria-describedby="advancedError && !advancedOpen ? `${fieldId}-advanced-error` : undefined">
              {{ t('settings.kubernetes.advanced') }}
              <ChevronDown :size="14" aria-hidden="true" :class="{ 'helm-chevron-open': advancedOpen }" />
            </Button>
          </CollapsibleTrigger>
          <p v-if="advancedError && !advancedOpen" :id="`${fieldId}-advanced-error`" class="field-error" role="status">{{ t('settings.kubernetes.advancedInvalid') }}</p>
          <CollapsibleContent>
            <div class="helm-advanced">
              <p>{{ t('settings.kubernetes.requirements') }}</p>
              <p>{{ t('settings.kubernetes.chartDefaults') }}</p>
              <div class="helm-fields">
                <label v-for="key in advancedFields" :key="key" class="helm-field" :for="`${fieldId}-${key}`">
                  <span>{{ t(`settings.kubernetes.${key}`) }}</span>
                  <ControlPlaneInput :id="`${fieldId}-${key}`" v-model="settings[key]" :disabled="installed"
                    :aria-invalid="!!validation[key]" :aria-describedby="validation[key] ? `${fieldId}-${key}-error` : undefined" />
                  <span v-if="validation[key]" :id="`${fieldId}-${key}-error`" class="field-error">{{ t(`settings.kubernetes.${validation[key]}`) }}</span>
                </label>
              </div>
            </div>
          </CollapsibleContent>
        </Collapsible>
        <template v-if="command && !installed">
          <p>{{ t('settings.kubernetes.namespacesHint', { workload: settings.workloadNamespace }) }}</p>
          <Collapsible v-model:open="commandOpen">
            <div class="helm-actions">
              <Button type="button" size="sm" variant="outline" @click="copy(command)">
                <Check v-if="copiedCommand === command" :size="15" aria-hidden="true" />
                <Copy v-else :size="15" aria-hidden="true" />
                <span aria-live="polite">{{ t(copiedCommand === command ? 'settings.nodeDialogs.copied' : 'settings.nodeDialogs.copyCommand') }}</span>
              </Button>
              <CollapsibleTrigger as-child>
                <Button type="button" size="sm" variant="ghost">
                  {{ t(commandOpen ? 'settings.kubernetes.hideCommand' : 'settings.kubernetes.showCommand') }}
                  <ChevronDown :size="14" aria-hidden="true" :class="{ 'helm-chevron-open': commandOpen }" />
                </Button>
              </CollapsibleTrigger>
            </div>
            <CollapsibleContent>
              <ScrollArea class="helm-code" :horizontal="false"><pre><code>{{ command }}</code></pre></ScrollArea>
            </CollapsibleContent>
          </Collapsible>
        <Button type="button" size="sm" variant="outline" @click="emit('installed')"><Check aria-hidden="true" />{{ t('settings.kubernetes.installed') }}</Button>
        </template>
        <p v-else-if="installed" role="status">{{ t('settings.kubernetes.connectAfterInstall') }}</p>
      </template>
      <p v-if="error" role="alert">{{ error }}</p>
    </template>
  </div>
</template>

<script setup lang="ts">
import { computed, ref, useId } from "vue";
import { useQuery } from "@tanstack/vue-query";
import { useI18n } from "vue-i18n";
import { Boxes, Check, ChevronDown, CircleAlert, Copy, LoaderCircle, RefreshCw, Server } from "@lucide/vue";
import { Button } from "../../../components/ui/button";
import { ToggleGroup, ToggleGroupItem } from "../../../components/ui/toggle-group";
import { ScrollArea } from "../../../components/ui/scroll-area";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "../../../components/ui/collapsible";
import ControlPlaneInput from "../shared/ControlPlaneInput.vue";
import { sharedControlPlaneClient } from "../../../api/sharedClient";
import { nodeAgentHelmCommand, helmInstallErrors, type HelmInstallSettings } from "./nodeAgentHelmInstall";
const props = defineProps<{ modelValue: 'host' | 'kubernetes'; installed?: boolean; disabled?: boolean }>();
const settings = defineModel<HelmInstallSettings>('settings', { required: true });
const emit = defineEmits<{ 'update:modelValue': [value: 'host' | 'kubernetes']; installed: [] }>();
const { t } = useI18n();
const error = ref('');
const copiedCommand = ref('');
const fieldId = useId();
const storageTouched = ref(false);
const advancedOpen = ref(false);
const commandOpen = ref(false);
const release = useQuery({ queryKey: ['nodeAgentKubernetesInstallation'],
  queryFn: ({ signal }) => sharedControlPlaneClient.admin.nodeAgentKubernetesInstallation(signal),
  enabled: () => props.modelValue === 'kubernetes', staleTime: Infinity, retry: false });
const validation = computed(() => helmInstallErrors(settings.value, release.data.value?.architectures));
const advancedFields = ['release', 'namespace', 'workloadNamespace', 'agentCapacity', 'instanceCapacity', 'existingClaim',
  'imagePullSecrets', 'nodeSelector', 'requestCpu', 'requestMemory', 'limitCpu', 'limitMemory'] as const;
const storageError = computed(() => storageTouched.value ? validation.value.storageClassName : undefined);
const advancedError = computed(() => advancedFields.some((key) => validation.value[key]));
const command = computed(() => release.data.value ? nodeAgentHelmCommand(release.data.value, settings.value) : '');
function choose(value: unknown) { if (value === 'host' || value === 'kubernetes') emit('update:modelValue', value); }
async function copy(value: string) {
  try { await navigator.clipboard.writeText(value); copiedCommand.value = value; error.value = ''; }
  catch { copiedCommand.value = ''; error.value = t('settings.nodeDialogs.copyCommandFailed'); }
}
</script>
<style scoped src="./NodeSetupModes.css"></style>
<style scoped>
.helm-install-panel { display: grid; grid-template-columns: minmax(0, 1fr); gap: 14px; min-width: 0; font-size: 12px; }
.helm-status { display: grid; grid-template-columns: auto minmax(0, 1fr) auto; gap: 10px; align-items: center; padding: 12px; background: var(--surface-raised); border-radius: 6px; }
.helm-status > svg { color: var(--text-muted); }
.helm-status > svg:not(.animate-spin) { color: var(--status-warning); }
.helm-install-panel p { margin: 0; color: var(--text-muted); line-height: 1.5; }
.helm-fields { display: grid; gap: 10px; grid-template-columns: repeat(auto-fit, minmax(min(180px, 100%), 1fr)); }
.helm-field { display: grid; align-content: start; gap: 6px; min-width: 0; font-weight: 400; }
.helm-field > span:first-child { color: var(--text-strong); font-weight: 500; }
.helm-advanced { display: grid; gap: 10px; padding-block: 6px; }
.helm-chevron-open { transform: rotate(180deg); }
.helm-install-panel .field-error, .helm-install-panel [role="alert"] { color: var(--status-danger); font-size: 12px; }
.helm-actions { display: flex; flex-wrap: wrap; gap: 8px; }
.helm-code { max-height: 160px; margin-top: 8px; border: 1px solid var(--line); border-radius: 6px; }
.helm-code pre { margin: 0; padding: 10px; white-space: pre-wrap; overflow-wrap: anywhere; font-size: 12px; }
@media (max-width: 480px) {
  .helm-status { grid-template-columns: auto minmax(0, 1fr); align-items: start; }
  .helm-status > button { grid-column: 2; justify-self: start; }
}
</style>

<template>
  <div class="helm-install-panel">
    <ToggleGroup type="single" class="setup-modes" :disabled="disabled || locked" :model-value="modelValue" :aria-label="t('settings.kubernetes.installMethod')" @update:model-value="choose">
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
        <p>{{ t('settings.kubernetes.target', { release: settings.release, namespace: settings.namespace, version: release.data.value.chart.version }) }}</p>
        <label v-if="!managed" class="helm-field" :for="`${fieldId}-storage-class`">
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
                  <ControlPlaneInput :id="`${fieldId}-${key}`" v-model="settings[key]" :disabled="installed || locked"
                    :aria-invalid="!!validation[key]" :aria-describedby="validation[key] ? `${fieldId}-${key}-error` : undefined" />
                  <span v-if="validation[key]" :id="`${fieldId}-${key}-error`" class="field-error">{{ t(`settings.kubernetes.${validation[key]}`) }}</span>
                </label>
              </div>
            </div>
          </CollapsibleContent>
        </Collapsible>
        <template v-if="checkClaim && !identity.data.value">
          <p role="status">{{ t(identity.isError.value ? 'settings.installClaim.unavailable' : 'settings.kubernetes.checkingRelease') }}</p>
          <Button v-if="identity.isError.value" size="sm" variant="outline" @click="identity.refetch()"><RefreshCw aria-hidden="true" />{{ t('common.actions.retry') }}</Button>
        </template>
        <template v-else-if="claimMode && !pending">
          <p v-if="view" role="status">{{ t(`settings.installClaim.${view.status}`) }}</p>
          <Button type="button" size="sm" :disabled="busy || !!Object.keys(validation).length" @click="start(installOrigin!)">
            <RefreshCw v-if="view" aria-hidden="true" /><ArrowRight v-else aria-hidden="true" />{{ t(view ? 'settings.installClaim.reissue' : 'settings.installClaim.start') }}
          </Button>
        </template>
        <template v-else-if="install && !installed">
          <p v-if="!managed">{{ t('settings.kubernetes.namespacesHint', { workload: settings.workloadNamespace || legacyWorkloadNamespace }) }}</p>
          <p v-else-if="settings.workloadNamespace">{{ t('settings.kubernetes.externalNamespace', { workload: settings.workloadNamespace, owner: `${settings.namespace}/${settings.release}` }) }}</p>
          <p v-else>{{ t('settings.kubernetes.managedNamespace') }}</p>
          <p v-if="managed && settings.existingClaim">{{ t('settings.kubernetes.externalClaim', { claim: settings.existingClaim, owner: `${settings.namespace}/${settings.release}` }) }}</p>
          <Collapsible v-model:open="commandOpen">
            <div class="helm-actions">
              <Button type="button" size="sm" variant="outline" @click="copy(install.command)">
                <Check v-if="copiedCommand === install.command" :size="15" aria-hidden="true" />
                <Copy v-else :size="15" aria-hidden="true" />
                <span aria-live="polite">{{ t(copiedCommand === install.command ? 'settings.nodeDialogs.copied' : 'settings.nodeDialogs.copyCommand') }}</span>
              </Button>
              <Button as-child size="sm" variant="outline">
                <a :href="`data:application/json;charset=utf-8,${encodeURIComponent(install.values)}`" :download="`${settings.release}-values.json`">
                  <Download :size="15" aria-hidden="true" />{{ t('settings.kubernetes.downloadValues') }}
                </a>
              </Button>
              <CollapsibleTrigger as-child>
                <Button type="button" size="sm" variant="ghost">
                  {{ t(commandOpen ? 'settings.kubernetes.hideCommand' : 'settings.kubernetes.showCommand') }}
                  <ChevronDown :size="14" aria-hidden="true" :class="{ 'helm-chevron-open': commandOpen }" />
                </Button>
              </CollapsibleTrigger>
            </div>
            <CollapsibleContent>
              <ScrollArea class="helm-code" :horizontal="false"><pre><code>{{ install.command }}</code></pre></ScrollArea>
              <p class="helm-diagnostics">{{ t('settings.kubernetes.timeout', { namespace: settings.namespace, claim: install.claim }) }}</p>
            </CollapsibleContent>
          </Collapsible>
          <NodeInstallReview v-if="claimMode && view" :snapshot="view" :connected="connected" :logs="install.logs" :busy="busy" @decide="decide" />
          <Button v-else type="button" size="sm" variant="outline" :disabled="disabled" @click="emit('installed')">
            {{ t('settings.kubernetes.installed') }}<ArrowRight aria-hidden="true" />
          </Button>
        </template>
        <p v-else-if="installed" role="status">{{ t('settings.kubernetes.connectAfterInstall') }}</p>
        <template v-if="failed">
          <p role="alert">{{ translateApiError(failed, t, t('settings.installClaim.unavailable')) }}</p>
          <Button v-if="pending" type="button" size="sm" variant="outline" :disabled="busy" @click="reconnect"><RefreshCw aria-hidden="true" />{{ t('common.actions.retry') }}</Button>
        </template>
      </template>
      <p v-if="error" role="alert">{{ error }}</p>
    </template>
  </div>
</template>

<script setup lang="ts">
import { computed, ref, useId, watch } from "vue";
import { useQuery } from "@tanstack/vue-query";
import { useI18n } from "vue-i18n";
import { ArrowRight, Boxes, Check, ChevronDown, CircleAlert, Copy, Download, LoaderCircle, RefreshCw, Server } from "@lucide/vue";
import { Button } from "../../../components/ui/button";
import { ToggleGroup, ToggleGroupItem } from "../../../components/ui/toggle-group";
import { ScrollArea } from "../../../components/ui/scroll-area";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "../../../components/ui/collapsible";
import ControlPlaneInput from "../shared/ControlPlaneInput.vue";
import { sharedControlPlaneClient } from "../../../api/sharedClient";
import { translateApiError } from '../../../i18n/apiError';
import { supportsNodeInstallClaims } from '@task-handoff/protocol/control-plane-access';
import { supportsKubernetesInstallClaim, type NodeInstallTarget } from '@task-handoff/protocol/control-plane';
import { useNodeInstallClaim } from './useNodeInstallClaim';
import NodeInstallReview from './NodeInstallReview.vue';
import { nodeAgentHelmInstall, helmInstallErrors, legacyWorkloadNamespace, type HelmInstallSettings } from "./nodeAgentHelmInstall";
const props = withDefaults(defineProps<{ modelValue: 'host' | 'kubernetes'; installed?: boolean; disabled?: boolean; installOrigin?: string; target?: NodeInstallTarget }>(), { target: 'direct' });
const settings = defineModel<HelmInstallSettings>('settings', { required: true });
const emit = defineEmits<{ 'update:modelValue': [value: 'host' | 'kubernetes']; installed: []; approved: [nodeId: string, fingerprint?: string]; claimMode: [active: boolean] }>();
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
const managed = computed(() => release.data.value?.chart.managedDeployment === true);
const checkClaim = computed(() => props.modelValue === 'kubernetes' && Boolean(props.installOrigin) && supportsKubernetesInstallClaim(release.data.value, props.target));
const identity = useQuery({ queryKey: ['nodeInstallControlPlaneIdentity'], enabled: checkClaim, retry: false, gcTime: 0, refetchOnWindowFocus: false,
  queryFn: () => sharedControlPlaneClient.auth.identity({ extendedCapabilities: true }) });
const { view, busy, connected, failed, pending, start, decide, reconnect } = useNodeInstallClaim(sharedControlPlaneClient.nodeAdmin,
  (nodeId, fingerprint) => emit('approved', nodeId, fingerprint), props.target);
const locked = computed(() => pending.value || busy.value);
const claimMode = computed(() => checkClaim.value && (Boolean(view.value) || supportsNodeInstallClaims(identity.data.value?.data.payload.capabilities, props.target)));
watch(claimMode, active => emit('claimMode', active), { immediate: true });
const validation = computed(() => helmInstallErrors(settings.value, release.data.value));
const fields = ['release', 'namespace', 'workloadNamespace', 'storageClassName', 'agentCapacity', 'instanceCapacity', 'existingClaim',
  'imagePullSecrets', 'nodeSelector', 'requestCpu', 'requestMemory', 'limitCpu', 'limitMemory'] as const;
const advancedFields = computed(() => fields.filter(key => managed.value || key !== 'storageClassName'));
const storageError = computed(() => storageTouched.value ? validation.value.storageClassName : undefined);
const advancedError = computed(() => advancedFields.value.some((key) => validation.value[key]));
const install = computed(() => {
  if (!release.data.value) return;
  if (!claimMode.value) return nodeAgentHelmInstall(release.data.value, settings.value);
  if (pending.value && view.value && props.installOrigin) return nodeAgentHelmInstall(release.data.value, settings.value,
    { mode: props.target, origin: props.installOrigin, installId: view.value.installId });
});
watch([install, () => props.modelValue], () => { copiedCommand.value = ''; error.value = ''; });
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
.helm-install-panel p { margin: 0; color: var(--text-muted); line-height: 1.5; overflow-wrap: anywhere; }
.helm-install-panel .helm-diagnostics { margin-top: 8px; }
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

<template>
  <Dialog :open="open" @update:open="(nextOpen) => !nextOpen && emit('close')">
    <NodeSetupContent :title="t('settings.nodeDialogs.installTitle')" :description="t('settings.nodeDialogs.installMethods')">
      <NodeAgentHelmInstallPanel v-model="installMethod" v-model:settings="helmSettings" :installed="helmInstalled" :disabled="busy" @installed="helmInstalled = true" />
      <template v-if="installMethod === 'host'">
        <div class="host-requirements">
          <Info :size="16" aria-hidden="true" />
          <div>
            <strong>{{ t('settings.nodeDialogs.checkHost') }}</strong>
            <p>{{ t('settings.nodeDialogs.requirements') }}</p>
          </div>
        </div>
      </template>
      <template v-if="ready">
        <label class="install-field" for="node-agent-install-base-url">
          <span>{{ t('settings.nodeDialogs.publicUrl') }}</span>
          <!-- i18n-audit-allow-next-line code-token: example control-plane URL -->
          <ControlPlaneInput id="node-agent-install-base-url" v-model="controlPlaneUrl" :disabled="busy" placeholder="https://control-plane.example.com" />
          <small>{{ t('settings.nodeDialogs.reachableUrl') }}</small>
        </label>
        <NodeAgentInstallerSourceToggle v-if="installMethod === 'host'" v-model="installerSource" />
        <section v-if="joinToken && !expired && command" class="command-section">
          <div class="command-head">
            <strong>{{ t('settings.nodeDialogs.runCommand') }}</strong>
            <Button type="button" size="sm" variant="outline" :disabled="busy" @click="copyValue('command')">
              <Check v-if="copied === 'command'" /><Copy v-else />
              {{ t(copied === 'command' ? 'settings.nodeDialogs.copied' : 'settings.nodeDialogs.copyCommand') }}
            </Button>
          </div>
          <pre tabindex="0"><code>{{ command }}</code></pre>
          <Button v-if="installMethod === 'kubernetes'" type="button" size="sm" variant="outline" :disabled="busy" @click="copyValue('code')">
            <Check v-if="copied === 'code'" /><KeyRound v-else />
            {{ t(copied === 'code' ? 'settings.nodeDialogs.copied' : 'settings.kubernetes.copyCode') }}
          </Button>
        </section>
        <p v-if="joinToken" class="expiry" role="status" :class="{ expired }">
          <Clock3 :size="15" aria-hidden="true" />
          {{ expired ? t('settings.nodeOnboarding.reverse.expired') : t('settings.nodeDialogs.expiresHint', { time: formattedExpiry }) }}
        </p>
      </template>
      <template #footer>
        <Button type="button" variant="outline" @click="emit('close')">{{ t('settings.nodeDialogs.close') }}</Button>
        <Button v-if="ready" type="button" :disabled="busy || !validUrl" @click="emit('request-invite')">
          <LoaderCircle v-if="busy" class="animate-spin motion-reduce:animate-none" />
          <RefreshCw v-else-if="joinToken" />
          <Terminal v-else />
          {{ t(joinToken ? 'settings.nodeDialogs.regenerate' : installMethod === 'host' ? 'settings.nodeDialogs.generateCommand' : 'settings.kubernetes.generateCode') }}
        </Button>
      </template>
    </NodeSetupContent>
  </Dialog>
</template>

<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { useNow } from "@vueuse/core";
import { Check, Clock3, Copy, Info, KeyRound, LoaderCircle, RefreshCw, Terminal } from "@lucide/vue";
import { DEFAULT_NODE_AGENT_INSTALLER_SOURCE, type NodeAgentInstallerSource } from "@task-handoff/protocol/control-plane";
import { Button } from "../../../components/ui/button";
import { Dialog } from "../../../components/ui/dialog";
import { useControlPlaneLocale } from "../../../i18n/index";
import { formatDateTime } from "../../../i18n/presentation";
import ControlPlaneInput from "../shared/ControlPlaneInput.vue";
import { showControlPlaneToast } from "../useControlPlaneToasts";
import { isHttpUrl, nodeAgentInstallCommand, normalizeControlPlaneBaseUrl } from "./nodeAgentInstallCommand";
import { createHelmInstallSettings, nodeAgentKubernetesConnectCommand } from "./nodeAgentHelmInstall";
import NodeAgentHelmInstallPanel from "./NodeAgentHelmInstallPanel.vue";
import NodeAgentInstallerSourceToggle from "./NodeAgentInstallerSourceToggle.vue";
import NodeSetupContent from "./NodeSetupContent.vue";

const { t } = useI18n();
const { locale } = useControlPlaneLocale();
const props = defineProps<{
  expiresAt: string;
  initialControlPlaneUrl: string;
  joinToken: string;
  open: boolean;
  version?: string;
  busy?: boolean;
}>();
const emit = defineEmits<{ close: []; "request-invite": [] }>();
const controlPlaneUrl = ref(props.initialControlPlaneUrl);
const installMethod = ref<'host' | 'kubernetes'>('host');
const helmInstalled = ref(false);
const helmSettings = ref(createHelmInstallSettings());
const installerSource = ref<NodeAgentInstallerSource>(DEFAULT_NODE_AGENT_INSTALLER_SOURCE);
const copied = ref<'command' | 'code'>();
const ready = computed(() => installMethod.value === 'host' || helmInstalled.value);
const normalizedUrl = computed(() => normalizeControlPlaneBaseUrl(controlPlaneUrl.value));
const validUrl = computed(() => isHttpUrl(normalizedUrl.value));
const now = useNow({ interval: 1000 });
const expiresAt = computed(() => new Date(props.expiresAt));
const expired = computed(() => !(expiresAt.value.getTime() > now.value.getTime()));
const formattedExpiry = computed(() => formatDateTime(expiresAt.value, locale.value));
const command = computed(() => {
  if (!props.joinToken || expired.value || !validUrl.value || !ready.value) return '';
  if (installMethod.value === 'kubernetes') return nodeAgentKubernetesConnectCommand(helmSettings.value, { controlPlaneUrl: normalizedUrl.value });
  return nodeAgentInstallCommand({
    controlPlaneUrl: normalizedUrl.value,
    joinToken: props.joinToken,
    installerSource: installerSource.value,
    version: props.version,
  });
});

watch([command, () => props.joinToken], () => { copied.value = undefined; });

async function copyValue(kind: 'command' | 'code') {
  if (!command.value || expiresAt.value.getTime() <= Date.now()) return;
  try {
    const value = kind === 'command' ? command.value : props.joinToken;
    await navigator.clipboard.writeText(value);
    if (value === (kind === 'command' ? command.value : props.joinToken)) copied.value = kind;
  } catch {
    showControlPlaneToast(t('settings.nodeOnboarding.clipboardFailed'), 'error');
  }
}
</script>

<style scoped>
.host-requirements, .expiry, .command-head { display: flex; align-items: center; gap: 8px; }
.host-requirements { align-items: flex-start; border-radius: 6px; background: var(--surface-raised); padding: 10px 12px; }
.host-requirements > svg, .expiry > svg { flex: none; color: var(--text-muted); margin-top: 2px; }
.host-requirements strong, .command-head strong, .install-field > span { font-size: 12px; font-weight: 500; color: var(--text-strong); }
.host-requirements p, .install-field small, .expiry { color: var(--text-muted); font-size: 12px; line-height: 1.5; margin: 0; }
.host-requirements p { margin-top: 4px; }
.install-field, .command-section { display: grid; grid-template-columns: minmax(0, 1fr); gap: 6px; }
.command-head { justify-content: space-between; flex-wrap: wrap; }
.command-section pre { margin: 0; padding: 12px; background: var(--surface-raised); border: 1px solid var(--line); border-radius: 6px; font-size: 12px; line-height: 1.55; white-space: pre-wrap; overflow-wrap: anywhere; }
.command-section > button { justify-self: end; }
.expiry.expired { color: var(--status-warning); }
</style>

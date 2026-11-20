<template>
  <Dialog :open="open" @update:open="(value) => !value && closeDialog()">
    <DialogContent class="cloud-node-onboarding-dialog">
      <DialogHeader>
        <DialogTitle>{{ t("settings.nodeRelay.onboardingTitle") }}</DialogTitle>
        <DialogDescription>{{ t("settings.nodeRelay.onboardingDescription") }}</DialogDescription>
      </DialogHeader>

      <ol class="cloud-node-onboarding-progress" :aria-label="t('settings.nodeRelay.onboardingProgress')">
        <li
          v-for="(item, index) in steps"
          :key="item.id"
          :aria-current="item.id === step ? 'step' : undefined"
          :class="{ active: item.id === step, complete: stepIndex > index }"
        >
          <span>{{ stepIndex > index ? "✓" : index + 1 }}</span>
          <small>{{ item.label }}</small>
        </li>
      </ol>

      <ScrollArea class="cloud-node-onboarding-scroll" :horizontal="false">
        <div class="cloud-node-onboarding-content">
          <section v-if="step === 'source'" class="cloud-node-onboarding-section">
            <h3>{{ t("settings.nodeRelay.chooseSourceTitle") }}</h3>
            <p>{{ t("settings.nodeRelay.chooseSourceHint") }}</p>

            <div v-if="!cloudRelayUsable" class="cloud-node-onboarding-unavailable" role="status">
              <Cloud :size="20" />
              <span>
                <strong>{{ cloudRelayUnavailableReason }}</strong>
                <small>{{ t("settings.nodeRelay.onboardingUnavailableHint") }}</small>
              </span>
              <Button type="button" size="sm" variant="outline" @click="emit('open-cloud-settings')">{{ t("settings.nodeRelay.openSettings") }}</Button>
            </div>

            <ToggleGroup v-else type="single" orientation="vertical" class="cloud-node-onboarding-choice-list" :model-value="source" :aria-label="t('settings.nodeRelay.chooseSourceTitle')" @update:model-value="selectSource">
              <ToggleGroupItem
                value="existing"
                class="cloud-node-onboarding-choice"
                variant="outline"
              >
                <Cloud :size="18" aria-hidden="true" />
                <span class="cloud-node-onboarding-choice-copy">
                  <strong>{{ t("settings.nodeRelay.sourceExisting") }}</strong>
                  <small>{{ t("settings.nodeRelay.sourceExistingHint") }}</small>
                </span>
                <span class="cloud-node-onboarding-choice-indicator" aria-hidden="true"><Check v-if="source === 'existing'" :size="12" /></span>
              </ToggleGroupItem>
              <ToggleGroupItem
                value="new"
                class="cloud-node-onboarding-choice"
                variant="outline"
              >
                <Download :size="18" aria-hidden="true" />
                <span class="cloud-node-onboarding-choice-copy">
                  <strong>{{ t("settings.nodeRelay.sourceNew") }}</strong>
                  <small>{{ t("settings.nodeRelay.sourceNewHint") }}</small>
                </span>
                <span class="cloud-node-onboarding-choice-indicator" aria-hidden="true"><Check v-if="source === 'new'" :size="12" /></span>
              </ToggleGroupItem>
            </ToggleGroup>
          </section>

          <section v-else-if="step === 'connect' && source === 'existing'" class="cloud-node-onboarding-section">
            <h3>{{ t("settings.nodeRelay.directoryTitle") }}</h3>
            <p>{{ t("settings.nodeRelay.directoryHint") }}</p>

            <div v-if="accountNodes.isLoading.value" class="cloud-node-onboarding-status" role="status">
              <LoaderCircle class="spin" :size="15" />
              <span>{{ t("settings.nodeRelay.directoryLoading") }}</span>
            </div>
            <ul v-else-if="accountNodeItems.length" class="cloud-node-onboarding-account-list">
              <li v-for="item in accountNodeItems" :key="item.nodeHandle" class="cloud-node-onboarding-account-item" :class="{ 'is-trust-entry': item.trust }">
                <CloudNodeTrustEntry
                  v-if="item.trust"
                  :trust="item.trust"
                  :display-name="item.displayName"
                  @select="emit('show-trust', $event)"
                />
                <template v-else>
                  <span
                    class="cloud-node-onboarding-status-dot"
                    :class="{
                      'status-pending': accountNodeClaimed(item.nodeHandle),
                    }"
                  />
                  <span class="cloud-node-onboarding-account-copy">
                    <strong>{{ item.displayName || t("settings.nodeRelay.unnamedNode") }}</strong>
                    <small>{{ accountNodeStatus(item) }} · {{ accountNodeAccess(item) }}</small>
                  </span>
                  <span class="cloud-node-onboarding-account-meta">
                    <Badge v-if="accountNodeClaimed(item.nodeHandle)" variant="secondary">{{ t("settings.nodeRelay.waiting") }}</Badge>
                    <Button v-else type="button" size="sm" variant="outline" :disabled="Boolean(relayBusyHandle)" @click="connectAccountNode(item.nodeHandle)">
                      <LoaderCircle v-if="relayBusyHandle === item.nodeHandle" class="spin" :size="14" />
                      <span>{{ relayBusyHandle === item.nodeHandle ? t("settings.nodeRelay.connecting") : t("settings.nodeRelay.connect") }}</span>
                    </Button>
                  </span>
                </template>
              </li>
            </ul>
            <p v-else-if="!accountNodes.error.value" class="cloud-node-onboarding-instruction">{{ t("settings.nodeRelay.directoryEmpty") }}</p>
            <div v-if="accountNodes.error.value" class="cloud-node-onboarding-error" role="alert">
              <span>{{ t("settings.nodeRelay.directoryFailed") }} {{ translateApiError(accountNodes.error.value, t) }}</span>
              <Button type="button" size="sm" variant="outline" @click="accountNodes.refetch()">{{ t("settings.nodeRelay.directoryRetry") }}</Button>
            </div>
            <p v-if="relayAccountError" class="cloud-node-onboarding-error" role="alert">{{ t("settings.nodeRelay.statusError", { message: relayAccountError }) }}</p>
          </section>

          <section v-else-if="step === 'connect' && source === 'new'" class="cloud-node-onboarding-section">
            <h3>{{ t("settings.nodeRelay.installTitle") }}</h3>
            <NodeAgentHelmInstallPanel v-model="installMethod" v-model:settings="helmSettings" :installed="helmInstalled" @installed="helmInstalled = true" />
            <p>{{ t("settings.nodeRelay.installHint") }}</p>

            <ul v-if="trust" class="cloud-node-onboarding-account-list">
              <li class="cloud-node-onboarding-account-item is-trust-entry">
                <CloudNodeTrustEntry :trust="trust" :display-name="attempt?.displayName" @select="emit('show-trust', $event)" />
              </li>
            </ul>
            <template v-else-if="!bindingToken">
              <label v-if="installMethod === 'host'" class="cloud-node-onboarding-field" for="cloud-node-onboarding-name">
                <span>{{ t("settings.nodeRelay.displayName") }}</span>
                <ControlPlaneInput id="cloud-node-onboarding-name" v-model="displayName" :maxlength="160" :placeholder="t('settings.nodeDetail.hostnameNamePlaceholder')" />
              </label>
              <Tabs v-if="installMethod === 'host'" v-model="commandMode">
                <TabsList class="cloud-node-onboarding-mode-tabs" :aria-label="t('settings.nodeRelay.commandMode')">
                  <TabsTrigger value="install">{{ t("settings.nodeRelay.installMode") }}</TabsTrigger>
                  <TabsTrigger value="bind">{{ t("settings.nodeRelay.bindMode") }}</TabsTrigger>
                </TabsList>
              </Tabs>
              <p v-if="installMethod === 'host'" class="cloud-node-onboarding-instruction">{{ t(commandMode === "install" ? "settings.nodeRelay.installModeHint" : "settings.nodeRelay.bindModeHint") }}</p>
            </template>

            <template v-else>
              <p v-if="installMethod === 'kubernetes' && !bindingToken?.bindingToken" role="status">{{ t('settings.kubernetes.bindingUnavailable') }}</p>
              <label v-if="installMethod === 'kubernetes' && bindingToken?.bindingToken" class="cloud-node-onboarding-field">
                <span>{{ t('settings.kubernetes.connectionCode') }}</span>
                <ControlPlaneInput :model-value="bindingToken.bindingToken" type="password" readonly autocomplete="off" />
                <Button type="button" size="sm" variant="outline" @click="copyBindingCode">{{ t('settings.nodeDialogs.copyCommand') }}</Button>
              </label>
              <div class="cloud-node-onboarding-command-card">
                <div class="cloud-node-onboarding-command-head">
                  <div class="cloud-node-onboarding-command-title">
                    <span>{{ t(commandMode === "install" ? "settings.nodeRelay.installCommand" : "settings.nodeRelay.bindCommand") }}</span>
                    <small><KeyRound :size="13" aria-hidden="true" />{{ t("settings.nodeRelay.commandOnce") }}</small>
                  </div>
                  <Button type="button" size="sm" variant="outline" :disabled="bindingTokenExpired" @click="copyCommand">
                    <Check v-if="copied" :size="14" /><Copy v-else :size="14" />
                    <span>{{ copied ? t("settings.nodeRelay.copied") : t("settings.nodeRelay.copy") }}</span>
                  </Button>
                </div>
                <NodeAgentInstallerSourceToggle v-if="installMethod === 'host' && commandMode === 'install'" v-model="installerSource" />
                <ScrollArea class="cloud-node-onboarding-command-code">
                  <pre tabindex="0"><code>{{ generatedCommand }}</code></pre>
                </ScrollArea>
                <div class="cloud-node-onboarding-command-footer">
                  <div class="cloud-node-onboarding-status" :class="{ expired: bindingTokenExpired }" role="status">
                    <Clock3 :size="15" />
                    <span>{{ bindingTokenExpired ? t("settings.nodeRelay.expired") : t("settings.nodeRelay.expiresIn", { time: formattedExpiry }) }}</span>
                  </div>
                  <Button type="button" size="sm" variant="ghost" class="cloud-node-onboarding-command-cancel" :disabled="busy" @click="cancelBindingToken">{{ t("settings.nodeRelay.cancelToken") }}</Button>
                </div>
              </div>
              <div v-if="cloudRelayWaitingForNode" class="cloud-node-onboarding-waiting" role="status">
                <LoaderCircle class="spin" :size="15" />
                <span>{{ t("settings.nodeRelay.waitingForInstall") }}</span>
              </div>
            </template>
            <p v-if="attempt?.phase === 'failed' && cloudRelayError" class="cloud-node-onboarding-error" role="alert">{{ cloudRelayError }}</p>
          </section>

          <section v-else-if="step === 'approval' && attempt" class="cloud-node-onboarding-section">
            <CloudNodeTrustStatus
              :phase="attempt.phase"
              :trust="trust"
              :display-name="attempt.displayName"
              :node-handle="attempt.nodeHandle"
              :error="cloudRelayError"
              @reapply="reapplyOnboarding"
              @retry="retryOnboardingPoll"
              @cancel="cancelBindingToken"
            />
            <p v-if="attemptCanGoBack" class="cloud-node-onboarding-approval-hint">
              {{ t("settings.nodeRelay.approvalBackgroundHint") }}
            </p>
          </section>

          <section v-else-if="step === 'complete'" class="cloud-node-onboarding-complete" role="status">
            <CircleCheck :size="34" />
            <h3>{{ t("settings.nodeOnboarding.complete.title") }}</h3>
            <p>{{ t("settings.nodeOnboarding.complete.description", { name: completedNode?.name || completedNode?.id || "" }) }}</p>
          </section>
        </div>
      </ScrollArea>

      <DialogFooter class="cloud-node-onboarding-footer">
        <Button v-if="step === 'source'" type="button" variant="outline" @click="closeDialog">{{ t("common.actions.cancel") }}</Button>
        <Button v-else-if="step === 'connect' && !attempt" type="button" variant="outline" :disabled="busy" @click="goBack">
          <ArrowLeft :size="14" /><span>{{ t("common.actions.back") }}</span>
        </Button>
        <Button v-if="step === 'source'" type="button" :disabled="!source || !cloudRelayUsable" @click="step = 'connect'">{{ t("common.actions.continue") }}</Button>
        <Button v-else-if="step === 'connect' && source === 'new' && !trust" type="button" :disabled="busy || (installMethod === 'kubernetes' && !helmInstalled)" @click="generateBindingToken">
          <LoaderCircle v-if="busy" class="spin" :size="14" /><Download v-else :size="14" />
          <span>{{ bindingToken ? t("settings.nodeRelay.regenerate") : t("settings.nodeRelay.generate") }}</span>
        </Button>
        <template v-else-if="step === 'approval'">
          <Button v-if="attemptCanGoBack" type="button" variant="outline" @click="goBackFromApproval">
            <ArrowLeft :size="14" /><span>{{ t("common.actions.back") }}</span>
          </Button>
          <Button type="button" variant="outline" @click="closeDialog">{{ t("common.actions.close") }}</Button>
        </template>
        <Button v-else-if="step === 'complete'" type="button" @click="closeDialog">{{ t("common.actions.done") }}</Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { useQueryClient } from "@tanstack/vue-query";
import { ArrowLeft, Check, CircleCheck, Clock3, Cloud, Copy, Download, KeyRound, LoaderCircle } from "@lucide/vue";
import { Badge } from "../../../components/ui/badge";
import { Button } from "../../../components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "../../../components/ui/dialog";
import { ScrollArea } from "../../../components/ui/scroll-area";
import { Tabs, TabsList, TabsTrigger } from "../../../components/ui/tabs";
import { ToggleGroup, ToggleGroupItem } from "../../../components/ui/toggle-group";
import {
  cancelCloudNodeBindingToken,
  claimCloudAccountNode,
  controlPlaneQueryKeys,
  createCloudNodeBindingToken,
  reapplyCloudAccountNodeClaim,
  useCloudAccountNodesQuery,
  useCloudAccountQuery,
  useCloudConnectivityQuery,
} from "../../../api/queries";
import type { CloudAccountNode, Node } from "../../../api/types";
import { translateApiError } from "../../../i18n/apiError";
import { useControlPlaneLocale } from "../../../i18n/index";
import { formatDateTime } from "../../../i18n/presentation";
import ControlPlaneInput from "../shared/ControlPlaneInput.vue";
import CloudNodeTrustStatus from "./CloudNodeTrustStatus.vue";
import CloudNodeTrustEntry from "./CloudNodeTrustEntry.vue";
import { cloudAccountNodeCandidates } from "./cloudAccountNodeCandidates";
import { cancelCloudNodeJoin } from "./cloudNodeJoinActions";
import { connectCloudAccountNodeWithTrustRetry } from "./cloudAccountNodeConnection";
import { withNodeAgentInstallerSource } from "./nodeAgentInstallCommand";
import NodeAgentHelmInstallPanel from "./NodeAgentHelmInstallPanel.vue";
import { createHelmInstallSettings, nodeAgentKubernetesConnectCommand } from "./nodeAgentHelmInstall";
import NodeAgentInstallerSourceToggle from "./NodeAgentInstallerSourceToggle.vue";
import {
  beginCloudNodeOnboarding,
  clearCloudNodeOnboardingCode,
  completeCloudNodeOnboarding,
  expireCloudNodeReapplyWait,
  failCloudNodeOnboarding,
  rejectCloudNodeOnboarding,
  resetCloudNodeOnboarding,
  reapplyCloudNodeOnboarding,
  resumeCloudNodeOnboarding,
  setCloudNodeOnboardingNodeHandle,
  setCloudNodeOnboardingToken,
  syncCloudNodeOnboarding,
  useCloudNodeOnboardingAttempt,
} from "./cloudNodeOnboardingAttempt";
import { DEFAULT_NODE_AGENT_INSTALLER_SOURCE, type NodeAgentInstallerSource } from "@task-handoff/protocol/control-plane";

type Step = "source" | "connect" | "approval" | "complete";
type NodeSource = "existing" | "new";
type CommandMode = "install" | "bind";

const props = defineProps<{
  open: boolean;
  nodes: Node[];
  controlPlaneUrl: string;
}>();
const emit = defineEmits<{ close: []; created: [node: Node]; "show-trust": [nodeHandle: string]; "open-cloud-settings": [] }>();
const { t } = useI18n();
const { locale } = useControlPlaneLocale();
const queryClient = useQueryClient();
const step = ref<Step>("source");
const source = ref<NodeSource>();
function selectSource(value: unknown) {
  if (value === "existing" || value === "new") source.value = value;
}
const commandMode = ref<CommandMode>("install");
const installMethod = ref<'host' | 'kubernetes'>('host');
const helmInstalled = ref(false);
const helmSettings = ref(createHelmInstallSettings());
const installerSource = ref<NodeAgentInstallerSource>(DEFAULT_NODE_AGENT_INSTALLER_SOURCE);
const displayNameDraft = ref("");
const copied = ref(false);
const busy = ref(false);
const relayBusyHandle = ref("");
const nowMs = ref(Date.now());
const onboarding = useCloudNodeOnboardingAttempt();
const attempt = onboarding.attempt;
const displayName = computed({
  // The input is always editable on the connect step; restore and detach sync
  // the persisted attempt name back into this draft.
  get: () => displayNameDraft.value,
  set: (value: string) => { displayNameDraft.value = value; },
});
const bindingToken = computed(() => attempt.value?.token);
const completedNode = computed(() => attempt.value?.nodeId ? props.nodes.find((node) => node.id === attempt.value?.nodeId) : undefined);
const cloudRelayError = computed(() => attempt.value?.error || "");
const trust = computed(() => attempt.value?.trust);
// Only attempts that stay observable without this wizard (an unconsumed token
// or a trust entry in the pending list) may be left behind by "back".
const attemptCanGoBack = computed(() => Boolean(attempt.value
  && ["submitting", "waiting-node-trust"].includes(attempt.value.phase)));
const attemptHasJoinIdentity = computed(() => Boolean(attempt.value?.nodeHandle || attempt.value?.trust));
const account = useCloudAccountQuery();
const connectivity = useCloudConnectivityQuery();
const cloudRelaySignedIn = computed(() => Boolean(account.data.value?.signedIn));
const cloudRelayBound = computed(() => connectivity.data.value?.status === "active");
const cloudRelayUsable = computed(() => cloudRelaySignedIn.value && cloudRelayBound.value);
const accountNodes = useCloudAccountNodesQuery({
  enabled: () => cloudRelayUsable.value && (props.open || onboarding.active.value),
});
let clock: ReturnType<typeof setInterval> | undefined;

const steps = computed(() => [
  { id: "source" as const, label: t("settings.nodeRelay.onboardingSteps.source") },
  { id: "connect" as const, label: t("settings.nodeRelay.onboardingSteps.connect") },
  { id: "approval" as const, label: t("settings.nodeRelay.onboardingSteps.approval") },
  { id: "complete" as const, label: t("settings.nodeRelay.onboardingSteps.complete") },
]);
const stepIndex = computed(() => steps.value.findIndex((item) => item.id === step.value));
const cloudRelayUnavailableReason = computed(() => !cloudRelaySignedIn.value
  ? t("settings.nodeRelay.unavailableSignedIn")
  : t("settings.nodeRelay.unavailableUnbound"));
const accountNodeItems = computed(() => {
  const snapshot = accountNodes.data.value;
  return cloudAccountNodeCandidates(snapshot, props.nodes).map((item) => ({
    ...item,
    trust: snapshot?.nodeRelay.trust.find((trust) => trust.nodeHandle === item.nodeHandle),
  }));
});
const accountNodeClaimed = (nodeHandle: string) => Boolean(accountNodes.data.value?.nodeRelay.claims.some((claim) => claim.nodeHandle === nodeHandle));
const accountNodeStatus = (item: CloudAccountNode) => t(`settings.nodeRelay.accountStatus.${item.status}`);
const accountNodeAccess = (item: CloudAccountNode) => item.access?.kind === 'shared'
  ? t("settings.nodeRelay.accountAccessShared", { expiresAt: formatDateTime(new Date(item.access.expiresAt), locale.value) })
  : t("settings.nodeRelay.accountAccessOwner");
const relayAccountError = computed(() => accountNodes.data.value?.nodeRelay.errors[0]?.message || "");
const generatedCommand = computed(() => {
  if (installMethod.value === 'kubernetes') return bindingToken.value?.bindingToken
    ? nodeAgentKubernetesConnectCommand(helmSettings.value, { cloud: true, cloudOrigin: connectivity.data.value?.serviceOrigin }) : '';
  if (commandMode.value === "bind") return bindingToken.value?.command ?? "";
  const command = bindingToken.value?.installCommand ?? "";
  return command
    ? withNodeAgentInstallerSource(command, { controlPlaneUrl: props.controlPlaneUrl, installerSource: installerSource.value })
    : "";
});
const bindingTokenExpired = computed(() => Boolean(bindingToken.value && Date.parse(bindingToken.value.expiresAt) <= nowMs.value));
const cloudRelayWaitingForNode = computed(() => {
  if (!bindingToken.value || bindingTokenExpired.value) return false;
  const consumed = accountNodes.data.value?.nodeRelay.onboarding.some((item) => item.tokenId === bindingToken.value?.tokenId) ?? false;
  return !consumed;
});
const formattedExpiry = computed(() => bindingToken.value ? formatDateTime(new Date(bindingToken.value.expiresAt), locale.value) : "");

watch(() => props.open, (open) => {
  if (!open) {
    stopClock();
    return;
  }
  if (attempt.value) restoreAttemptView();
  else resetView();
  void account.refetch();
  void connectivity.refetch();
  if (cloudRelayUsable.value) void accountNodes.refetch();
  clock = setInterval(() => {
    const now = Date.now();
    nowMs.value = now;
    expireCloudNodeReapplyWait(now, t("settings.nodeRelay.nodeTrust.reapplyNoResponse"));
  }, 1_000);
});

watch(() => accountNodes.data.value, (data) => {
  syncCloudNodeOnboarding(data);
  applyOnboardingState();
});

watch(() => accountNodes.error.value, (error) => {
  if (error && onboarding.active.value) {
    syncCloudNodeOnboarding(undefined, translateApiError(error, t));
    applyOnboardingState();
  }
});

watch(installerSource, () => {
  copied.value = false;
});

watch(() => props.nodes, applyOnboardingState, { deep: false });

onBeforeUnmount(stopClock);

function resetView() {
  stopClock();
  step.value = "source";
  source.value = undefined;
  commandMode.value = "install";
  installerSource.value = DEFAULT_NODE_AGENT_INSTALLER_SOURCE;
  displayNameDraft.value = "";
  copied.value = false;
  busy.value = false;
  relayBusyHandle.value = "";
  nowMs.value = Date.now();
}

function restoreAttemptView() {
  if (!attempt.value) return;
  source.value = attempt.value.source;
  displayNameDraft.value = attempt.value.displayName;
  // A token request that failed or is still in flight has no join identity yet;
  // it belongs to the connect step, not to the approval step.
  const hasJoinIdentity = Boolean(attempt.value.nodeHandle || attempt.value.trust);
  step.value = attempt.value.phase === "complete" ? "complete" : hasJoinIdentity ? "approval" : "connect";
  if (attempt.value.phase === "complete") applyOnboardingState();
}

function stopClock() {
  if (clock) clearInterval(clock);
  clock = undefined;
}

async function connectAccountNode(nodeHandle: string) {
  if (relayBusyHandle.value || !accountNodeItems.value.some((item) => item.nodeHandle === nodeHandle)) return;
  relayBusyHandle.value = nodeHandle;
  beginCloudNodeOnboarding("existing");
  setCloudNodeOnboardingNodeHandle(nodeHandle);
  try {
    await connectCloudAccountNodeWithTrustRetry({
      reapply: () => reapplyCloudAccountNodeClaim(nodeHandle),
      claim: () => claimCloudAccountNode(nodeHandle),
    });
    await accountNodes.refetch();
    syncCloudNodeOnboarding(accountNodes.data.value);
    applyOnboardingState();
  } catch (error) {
    failCloudNodeOnboarding(translateApiError(error, t));
    applyOnboardingState();
  } finally {
    relayBusyHandle.value = "";
  }
}

async function generateBindingToken() {
  if (installMethod.value === 'kubernetes' && !helmInstalled.value) return;
  if (busy.value) return;
  busy.value = true;
  const name = installMethod.value === 'host' ? displayName.value.trim() : "";
  beginCloudNodeOnboarding("new", name);
  try {
    if (bindingToken.value) await cancelCloudNodeBindingToken(bindingToken.value.tokenId).catch(() => undefined);
    setCloudNodeOnboardingToken(await createCloudNodeBindingToken(name ? { displayName: name } : {}));
    copied.value = false;
  } catch (error) {
    failCloudNodeOnboarding(translateApiError(error, t));
  } finally {
    busy.value = false;
  }
}

async function cancelBindingToken(): Promise<boolean> {
  if (busy.value) return false;
  busy.value = true;
  try {
    if (attempt.value?.nodeHandle) {
      const nodeId = attempt.value.nodeId || props.nodes.find((node) => node.connectionPath?.kind === "cloud-relay" && node.connectionPath.nodeHandle === attempt.value?.nodeHandle)?.id;
      await cancelCloudNodeJoin({ nodeHandle: attempt.value.nodeHandle, nodeId });
    } else if (bindingToken.value) await cancelCloudNodeBindingToken(bindingToken.value.tokenId);
    await queryClient.invalidateQueries({ queryKey: controlPlaneQueryKeys.nodes });
    resetCloudNodeOnboarding();
    resetView();
    void queryClient.invalidateQueries({ queryKey: controlPlaneQueryKeys.cloudNodeRelay });
    await accountNodes.refetch();
    copied.value = false;
    return true;
  } catch (error) {
    failCloudNodeOnboarding(translateApiError(error, t));
    return false;
  } finally {
    busy.value = false;
  }
}

async function copyBindingCode() {
  try { if (bindingToken.value?.bindingToken) await navigator.clipboard.writeText(bindingToken.value.bindingToken); }
  catch { failCloudNodeOnboarding(t('settings.nodeRelay.clipboardFailed')); }
}
async function copyCommand() {
  if (!generatedCommand.value || !navigator.clipboard?.writeText) return;
  try {
    await navigator.clipboard.writeText(generatedCommand.value);
    copied.value = true;
  } catch {
    failCloudNodeOnboarding(t("settings.nodeRelay.clipboardFailed"));
  }
}

let completedAttemptId = 0;

function applyOnboardingState() {
  if (!attempt.value) {
    if (step.value === "approval") step.value = "connect";
    return;
  }
  if (attempt.value.phase === "waiting-node-trust" && attempt.value.trust) {
    const node = props.nodes.find((item) => item.id === attempt.value?.trust?.nodeId);
    if (!node) {
      void queryClient.invalidateQueries({ queryKey: controlPlaneQueryKeys.nodes });
    }
  }
  if (attempt.value.phase === "complete") {
    const node = props.nodes.find((item) => item.id === attempt.value?.nodeId);
    if (node && completedAttemptId !== attempt.value.id) {
      completedAttemptId = attempt.value.id;
      completeCloudNodeOnboarding(node);
      void queryClient.invalidateQueries({ queryKey: controlPlaneQueryKeys.nodes });
      step.value = "complete";
      copied.value = false;
      emit("created", node);
    }
    return;
  }
  if (step.value === "connect" && attempt.value.phase !== "submitting" && attemptHasJoinIdentity.value) {
    step.value = "approval";
  }
}

function goBack() {
  step.value = "source";
}

/** Returning to the previous step keeps the join in the cloud queue; only cancel removes it. */
function goBackFromApproval() {
  if (attempt.value) displayNameDraft.value = attempt.value.displayName || displayNameDraft.value;
  resetCloudNodeOnboarding();
  copied.value = false;
  step.value = "connect";
}

function closeDialog() {
  clearCloudNodeOnboardingCode();
  stopClock();
  if (attempt.value?.phase === "complete") resetCloudNodeOnboarding();
  emit("close");
}

function retryOnboardingPoll() {
  resumeCloudNodeOnboarding();
  void accountNodes.refetch();
}

async function reapplyOnboarding() {
  const nodeHandle = attempt.value?.nodeHandle;
  if (!nodeHandle || busy.value) return;
  busy.value = true;
  reapplyCloudNodeOnboarding();
  try {
    await reapplyCloudAccountNodeClaim(nodeHandle);
  } catch (error) {
    rejectCloudNodeOnboarding(translateApiError(error, t));
    busy.value = false;
    return;
  }
  try {
    // The reapply acknowledgement is authoritative. A transient snapshot
    // failure must not turn an accepted queue entry into a user-visible failure;
    // the WebSocket revision will refresh the snapshot, and the bounded wait
    // still ends in a retryable state if the node never responds.
    await accountNodes.refetch();
    syncCloudNodeOnboarding(accountNodes.data.value);
    applyOnboardingState();
  } catch {
    // Keep waiting for the authoritative snapshot or the bounded timeout.
  } finally {
    busy.value = false;
  }
}
</script>

<style scoped>
:global(.cloud-node-onboarding-dialog) {
  display: grid;
  grid-template-rows: auto auto minmax(0, 1fr) auto;
  width: min(680px, calc(100vw - 32px));
  max-width: 680px;
  max-height: min(720px, calc(100dvh - 32px));
  overflow: hidden;
}

.cloud-node-onboarding-progress {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  margin: 2px 0 4px;
  padding: 0 24px;
  list-style: none;
}

.cloud-node-onboarding-progress li {
  position: relative;
  display: grid;
  grid-template-rows: 28px auto;
  justify-items: center;
  gap: 5px;
  min-width: 0;
  color: var(--text-muted);
}

.cloud-node-onboarding-progress li:not(:last-child)::after {
  position: absolute;
  top: 13px;
  left: calc(50% + 18px);
  z-index: 0;
  width: calc(100% - 36px);
  height: 2px;
  border-radius: 2px;
  background: var(--line-strong);
  content: "";
}

.cloud-node-onboarding-progress li.complete::after {
  background: hsl(var(--primary));
}

.cloud-node-onboarding-progress li > span {
  position: relative;
  z-index: 1;
  display: grid;
  width: 28px;
  height: 28px;
  place-items: center;
  border: 1px solid var(--line-strong);
  border-radius: 50%;
  background: var(--surface);
  font-size: 12px;
  line-height: 1;
}

.cloud-node-onboarding-progress li small {
  width: 100%;
  overflow: hidden;
  font-size: 12px;
  line-height: 1.3;
  text-align: center;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.cloud-node-onboarding-progress li.active,
.cloud-node-onboarding-progress li.complete {
  color: var(--text-strong);
}

.cloud-node-onboarding-progress li.active > span,
.cloud-node-onboarding-progress li.complete > span {
  border-color: hsl(var(--primary));
  background: hsl(var(--primary));
  color: hsl(var(--primary-foreground));
}

.cloud-node-onboarding-progress li.active > span {
  box-shadow: 0 0 0 4px hsl(var(--primary) / 0.16);
}

.cloud-node-onboarding-scroll {
  min-height: 0;
}

.cloud-node-onboarding-content,
.cloud-node-onboarding-section {
  display: grid;
  gap: 14px;
  min-width: 0;
}

.cloud-node-onboarding-content {
  padding: 2px 14px 2px 0;
}

.cloud-node-onboarding-section h3,
.cloud-node-onboarding-complete h3 {
  margin: 0;
  color: var(--text-strong);
  font-size: 15px;
  font-weight: 600;
}

.cloud-node-onboarding-section > p,
.cloud-node-onboarding-complete p {
  margin: 0;
  color: var(--text-muted);
  font-size: 13px;
  line-height: 1.5;
}

.cloud-node-onboarding-choice-list {
  display: grid;
  gap: 8px;
  justify-content: stretch;
}

.cloud-node-onboarding-choice-list :deep(.cloud-node-onboarding-choice) {
  display: grid;
  grid-template-columns: 20px minmax(0, 1fr) 18px;
  align-items: center;
  gap: 12px;
  width: 100%;
  height: auto;
  min-height: 68px;
  padding: 12px;
  border: 1px solid var(--line-strong);
  border-radius: 8px;
  background: var(--surface-raised);
  box-shadow: none;
  color: var(--text);
  font-weight: 400;
  text-align: left;
  white-space: normal;
  cursor: pointer;
}

.cloud-node-onboarding-choice-list :deep(.cloud-node-onboarding-choice:hover) {
  border-color: var(--brand-accent);
  background: var(--surface-hover);
}

.cloud-node-onboarding-choice-list :deep(.cloud-node-onboarding-choice:focus-visible) {
  outline: 2px solid var(--brand-accent);
  outline-offset: -3px;
  box-shadow: none;
}

.cloud-node-onboarding-choice-list :deep(.cloud-node-onboarding-choice[data-state="on"]) {
  border-color: var(--brand-accent);
  background: var(--surface-active);
}

.cloud-node-onboarding-choice-list :deep(.cloud-node-onboarding-choice[data-state="on"] > svg) {
  color: var(--brand-accent);
}

.cloud-node-onboarding-choice-copy,
.cloud-node-onboarding-unavailable > span,
.cloud-node-onboarding-account-copy {
  display: grid;
  gap: 3px;
  min-width: 0;
}

.cloud-node-onboarding-choice-indicator {
  display: grid;
  place-items: center;
  width: 18px;
  height: 18px;
  border: 1px solid var(--line-strong);
  border-radius: 50%;
  background: var(--surface);
}

.cloud-node-onboarding-choice-list :deep(.cloud-node-onboarding-choice[data-state="on"] .cloud-node-onboarding-choice-indicator) {
  border-color: var(--brand-accent);
  background: var(--brand-accent-fill);
  color: var(--brand-accent-fill-foreground);
}

.cloud-node-onboarding-choice strong,
.cloud-node-onboarding-unavailable strong,
.cloud-node-onboarding-account-copy strong {
  color: var(--text-strong);
  font-size: 13px;
  font-weight: 500;
}

.cloud-node-onboarding-choice small,
.cloud-node-onboarding-unavailable small,
.cloud-node-onboarding-account-copy small {
  color: var(--text-muted);
  font-size: 12px;
  font-weight: 400;
  line-height: 1.4;
}

.cloud-node-onboarding-unavailable {
  display: grid;
  grid-template-columns: 24px minmax(0, 1fr) auto;
  align-items: center;
  gap: 10px;
  border: 1px solid var(--line);
  border-radius: 8px;
  background: var(--surface-raised);
  padding: 12px;
}

.cloud-node-onboarding-account-list {
  display: grid;
  margin: 0;
  padding: 0;
  overflow: hidden;
  border: 1px solid var(--line);
  border-radius: 8px;
  background: var(--surface-raised);
  list-style: none;
}

.cloud-node-onboarding-account-item {
  display: grid;
  grid-template-columns: 12px minmax(0, 1fr) auto;
  align-items: center;
  gap: 9px;
  min-width: 0;
  padding: 10px 12px;
}

.cloud-node-onboarding-account-item + .cloud-node-onboarding-account-item {
  border-top: 1px solid var(--line);
}

.cloud-node-onboarding-account-item.is-trust-entry {
  display: block;
  padding: 0;
}

.cloud-node-onboarding-account-copy strong,
.cloud-node-onboarding-account-copy small {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.cloud-node-onboarding-status-dot {
  width: 9px;
  height: 9px;
  border-radius: 999px;
  background: var(--text-subtle);
  box-shadow: 0 0 0 3px var(--surface-subtle);
}

.cloud-node-onboarding-status-dot.status-pending {
  background: var(--status-warning);
  box-shadow: 0 0 0 3px var(--status-warning-bg);
}

.cloud-node-onboarding-account-meta {
  display: flex;
  align-items: center;
  gap: 6px;
}

.cloud-node-onboarding-field {
  display: grid;
  gap: 6px;
  color: var(--text-strong);
  font-size: 13px;
  font-weight: 400;
}

.cloud-node-onboarding-mode-tabs {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  width: 100%;
  height: 32px;
  min-height: 32px;
  gap: 1px;
  padding: 2px;
  border: 1px solid var(--line);
  border-radius: 7px;
  background: var(--surface-inset);
}

.cloud-node-onboarding-mode-tabs :deep(button) {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  height: 26px;
  min-height: 26px;
  border: 0;
  border-radius: 5px;
  background: transparent;
  color: var(--text-muted);
  font-size: 12px;
  font-weight: 500;
  padding: 0 10px;
  white-space: nowrap;
  cursor: pointer;
}

.cloud-node-onboarding-mode-tabs :deep(button:hover),
.cloud-node-onboarding-mode-tabs :deep(button:focus-visible),
.cloud-node-onboarding-mode-tabs :deep(button[data-state="active"]) {
  background: var(--surface-active);
  color: var(--text-strong);
  box-shadow: none;
  outline: none;
}

.cloud-node-onboarding-status,
.cloud-node-onboarding-instruction {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 0;
  color: var(--text-muted);
  font-size: 12px;
  line-height: 1.45;
}

.cloud-node-onboarding-status.expired {
  color: var(--status-warning);
}

.cloud-node-onboarding-approval-hint {
  margin: 0;
  color: var(--text-muted);
  font-size: 12px;
  line-height: 1.45;
}

.cloud-node-onboarding-command-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
}

.cloud-node-onboarding-command-card {
  display: grid;
  gap: 10px;
  min-width: 0;
  padding: 12px;
  border: 1px solid var(--line);
  border-radius: 8px;
  background: var(--surface-raised);
}

.cloud-node-onboarding-command-title {
  display: grid;
  gap: 4px;
  min-width: 0;
}

.cloud-node-onboarding-command-title > span {
  color: var(--text-strong);
  font-size: 13px;
  font-weight: 500;
}

.cloud-node-onboarding-command-title small {
  display: flex;
  align-items: flex-start;
  gap: 6px;
  color: var(--text-muted);
  font-size: 12px;
  font-weight: 400;
  line-height: 1.4;
}

.cloud-node-onboarding-command-title small > svg {
  flex: 0 0 auto;
  margin-top: 1px;
  color: var(--brand-accent);
}

.cloud-node-onboarding-command-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  min-width: 0;
  border-top: 1px solid var(--line);
  padding-top: 10px;
}

.cloud-node-onboarding-command-cancel {
  flex: 0 0 auto;
  color: var(--text-muted);
}

.cloud-node-onboarding-command-cancel:hover {
  background: var(--status-danger-bg);
  color: var(--status-danger);
}

.cloud-node-onboarding-waiting {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 9px 11px;
  border: 1px solid var(--line);
  border-radius: 7px;
  background: var(--surface-inset);
  color: var(--text-muted);
  font-size: 12px;
  line-height: 1.45;
}

.cloud-node-onboarding-waiting > svg {
  flex: 0 0 auto;
  color: var(--brand-accent);
}

.cloud-node-onboarding-command-code {
  min-width: 0;
  overflow: hidden;
  border: 1px solid var(--line);
  border-radius: 6px;
  background: var(--surface-inset);
}

.cloud-node-onboarding-command-code :deep(pre) {
  width: max-content;
  min-width: 100%;
  margin: 0;
  padding: 12px 12px 18px;
  overflow: visible;
  color: var(--text);
  font-size: 12px;
  line-height: 1.55;
  white-space: pre;
}

.cloud-node-onboarding-error {
  margin: 0;
  color: var(--status-danger);
  font-size: 12px;
  line-height: 1.45;
}

.cloud-node-onboarding-complete {
  display: grid;
  justify-items: center;
  gap: 10px;
  padding: 36px 12px;
  text-align: center;
}

.cloud-node-onboarding-complete > svg {
  color: var(--status-success);
}

.cloud-node-onboarding-footer {
  flex-wrap: nowrap;
}

.spin { animation: cloud-node-onboarding-spin 0.9s linear infinite; }
@keyframes cloud-node-onboarding-spin { to { transform: rotate(360deg); } }

@media (max-width: 560px) {
  :global(.cloud-node-onboarding-dialog) {
    width: calc(100vw - 20px);
    max-height: calc(100dvh - 20px);
  }

  .cloud-node-onboarding-progress {
    padding: 0 12px;
  }

  .cloud-node-onboarding-unavailable {
    grid-template-columns: 22px minmax(0, 1fr);
  }

  .cloud-node-onboarding-unavailable > button {
    grid-column: 2;
    justify-self: start;
  }

  .cloud-node-onboarding-command-head {
    align-items: stretch;
    flex-direction: column;
  }

  .cloud-node-onboarding-command-footer {
    align-items: flex-start;
    flex-direction: column;
  }
}
</style>

<template>
  <section class="cloud-relay-panel" :class="{ 'cloud-relay-panel-embedded': embedded }">
    <header class="cloud-relay-panel-head">
      <span>{{ t("settings.nodeDetail.cloudRelayBindTitle") }}</span>
      <Badge v-if="linkedHandle" variant="secondary" class="cloud-relay-panel-status">
        <Check :size="14" aria-hidden="true" />
        {{ t("settings.cloud.nodeAdded") }}
      </Badge>
      <Badge v-else-if="available && !publication.actionable" variant="secondary">{{ t(`settings.cloud.${publication.label}`) }}</Badge>
      <Button v-else variant="outline" size="sm" :disabled="busy || account.isLoading.value || connectivity.isLoading.value" @click="primaryAction">
        <Cloud :size="14" aria-hidden="true" />
        <span>{{ primaryActionLabel }}</span>
      </Button>
    </header>
    <div class="cloud-relay-panel-body">
      <p v-if="bindingLabel(selectedNode)" class="cloud-relay-panel-hint">{{ bindingLabel(selectedNode) }}</p>
      <template v-if="linkedHandle">
        <dl class="cloud-relay-panel-identity">
          <dt>{{ t("settings.nodeDetail.cloudRelayNodeHandle") }}</dt>
          <dd><code>{{ linkedHandle }}</code></dd>
        </dl>
        <p class="cloud-relay-panel-hint">{{ t("settings.nodeDetail.cloudRelayBindLinkedHint") }}</p>
      </template>
      <p v-else-if="!available || publication.actionable" class="cloud-relay-panel-hint">{{ available ? t("settings.nodeDetail.cloudRelayBindHint") : unavailableReason }}</p>
      <Button v-else-if="directory.error.value" variant="outline" size="sm" @click="directory.refetch()">{{ t("common.actions.retry") }}</Button>
      <p v-if="error" class="cloud-relay-panel-error" role="alert">{{ error }}</p>
    </div>
  </section>
  <CloudNodeReplacementDialog v-if="confirmation && confirmation.node.id === selectedNode.id" :confirmation="confirmation" @cancel="confirmation = undefined" @confirm="({ replacement }) => bind(replacement)" />
</template>

<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { useQueryClient } from "@tanstack/vue-query";
import { Check, Cloud } from "@lucide/vue";
import { cloudNodePublication } from "./cloudAccountNodeCandidates";
import CloudNodeReplacementDialog from "./CloudNodeReplacementDialog.vue";
import { useCloudNodeBindings, type Replacement } from "./useCloudNodeBindings";
import { Button } from "../../../components/ui/button";
import { Badge } from "../../../components/ui/badge";
import { bindCloudRelayNode, controlPlaneQueryKeys, useCloudAccountNodesQuery, useCloudAccountQuery, useCloudConnectivityQuery } from "../../../api/queries";
import type { Node } from "../../../api/types";
import { translateApiError } from "../../../i18n/apiError";
import { showControlPlaneToast } from "../useControlPlaneToasts";

const props = defineProps<{ selectedNode: Node; embedded?: boolean }>();
const emit = defineEmits<{ "open-cloud-settings": [] }>();
const { t } = useI18n();
const queryClient = useQueryClient();
const busy = ref(false);
const error = ref("");
const account = useCloudAccountQuery();
const connectivity = useCloudConnectivityQuery();
const available = computed(() => Boolean(account.data.value?.signedIn)
  && connectivity.data.value?.status === "active" && !connectivity.data.value.originConflict);
const directory = useCloudAccountNodesQuery({ enabled: () => available.value });
const { bindings, label: bindingLabel, confirmation, confirm, refreshBinding } = useCloudNodeBindings(
  () => [props.selectedNode], () => account.data.value);
const publication = computed(() => {
  const binding = bindings.value.get(props.selectedNode.id);
  return cloudNodePublication(props.selectedNode, binding && available.value && !directory.error.value && !directory.isFetching.value ? directory.data.value : undefined, binding);
});
const linkedHandle = computed(() => publication.value.handle);
watch(() => props.selectedNode.id, () => {
  confirmation.value = undefined;
  error.value = "";
});
const primaryActionLabel = computed(() => {
  if (busy.value) return t("settings.nodeDetail.cloudRelayBindBusy");
  if (account.isLoading.value || connectivity.isLoading.value) return t("settings.nodeDetail.cloudRelayBindLoading");
  if (available.value && publication.value.label === "nodeForceBind") return t("settings.cloud.nodeForceBind");
  if (available.value) return publication.value.label === "nodeRebind" ? t("settings.cloud.nodeRebind") : t("settings.nodeDetail.cloudRelayBindAction");
  if (!account.data.value?.signedIn) return t("settings.nodeDetail.cloudRelayBindSignInAction");
  return t("settings.nodeDetail.cloudRelayBindSetupAction");
});
const unavailableReason = computed(() => !account.data.value?.signedIn
  ? t("settings.nodeDetail.cloudRelayBindRequiresSignIn")
  : t("settings.nodeDetail.cloudRelayBindRequiresBinding"));

async function primaryAction() {
  if (busy.value || account.isLoading.value || connectivity.isLoading.value) return;
  if (available.value) {
    if (publication.value.label === "nodeForceBind") return confirm(props.selectedNode);
    await bind();
    return;
  }
  emit("open-cloud-settings");
}

async function bind(replacement?: Replacement) {
  confirmation.value = undefined;
  if (!available.value || !publication.value.actionable || busy.value) return;
  busy.value = true;
  error.value = "";
  try {
    const nodeId = props.selectedNode.id;
    const result = await bindCloudRelayNode(nodeId, replacement);
    await Promise.all([directory.refetch(), refreshBinding(nodeId), queryClient.invalidateQueries({ queryKey: controlPlaneQueryKeys.nodes })]);
    if (props.selectedNode.id !== nodeId) return;
    if (!result.bound || result.rebindRequired || !result.nodeHandle || result.nodeHandle !== linkedHandle.value) throw new Error(t("settings.cloud.nodeAddFailed"));
    showControlPlaneToast(t("settings.nodeDetail.cloudRelayBindDone", { handle: result.nodeHandle }), "success");
  } catch (failure) {
    error.value = `${t("settings.nodeDetail.cloudRelayBindFailed")} ${translateApiError(failure, t)}`;
  } finally {
    busy.value = false;
  }
}
</script>

<style scoped>
.cloud-relay-panel {
  display: grid;
  gap: 0;
  min-width: 0;
  overflow: hidden;
  border: 1px solid var(--line);
  border-radius: 8px;
  background: var(--surface-raised);
}

.cloud-relay-panel-embedded {
  overflow: visible;
  border: 0;
  border-radius: 0;
  background: transparent;
}

.cloud-relay-panel-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  min-height: 38px;
  border-bottom: 1px solid var(--line);
  padding: 8px 12px;
}

.cloud-relay-panel-head > span {
  min-width: 0;
  color: var(--text-strong);
  font-size: 13px;
  font-weight: 500;
  line-height: 1.5;
  overflow-wrap: anywhere;
}

.cloud-relay-panel-head > :deep(button),
.cloud-relay-panel-status {
  flex-shrink: 0;
}

.cloud-relay-panel-status {
  color: var(--status-success);
  font-weight: 400;
}

.cloud-relay-panel-body {
  display: grid;
  gap: 8px;
  min-width: 0;
  padding: 12px;
}

.cloud-relay-panel-hint,
.cloud-relay-panel-error {
  margin: 0;
  font-size: 12px;
  line-height: 1.5;
  overflow-wrap: anywhere;
}

.cloud-relay-panel-hint { color: var(--text-muted); }
.cloud-relay-panel-error { color: var(--status-danger); }

.cloud-relay-panel-identity {
  display: flex;
  flex-wrap: wrap;
  gap: 4px 12px;
  min-width: 0;
  margin: 0;
  font-size: 12px;
  line-height: 1.5;
}

.cloud-relay-panel-identity dt { color: var(--text-muted); }
.cloud-relay-panel-identity dd { min-width: 0; margin: 0; color: var(--text-strong); overflow-wrap: anywhere; }
.cloud-relay-panel-identity code { font-size: inherit; }
</style>

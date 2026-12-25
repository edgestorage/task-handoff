<script setup lang="ts">
import { onBeforeUnmount, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { LoaderCircle, RefreshCw } from "@lucide/vue";
import type { NotificationPolicy } from "@task-handoff/protocol/node-notifications";
import { sharedControlPlaneClient } from "../../../api/sharedClient";
import { Button } from "../../../components/ui/button";
import { Switch } from "../../../components/ui/switch";

const props = defineProps<{ node: { id: string; name: string }; version?: number }>();
const { t } = useI18n();
const policy = ref<NotificationPolicy>();
const busy = ref(false);
const error = ref("");
let controller: AbortController | undefined;

async function request(enabled?: boolean) {
  controller?.abort();
  controller = new AbortController();
  const { signal } = controller;
  const api = sharedControlPlaneClient.nodeAdmin;
  const nodeId = props.node.id;
  busy.value = true;
  error.value = "";
  try {
    if (enabled !== undefined && policy.value) {
      try {
        const result = await api.updateNotificationPolicy(nodeId, { enabled, expectedRevision: policy.value.revision });
        if (!signal.aborted) policy.value = result;
        return;
      } catch {
        if (signal.aborted) return;
        error.value = "updateFailed";
      }
    }
    const result = await api.getNotificationPolicy(nodeId, signal);
    if (!signal.aborted) policy.value = result;
  } catch {
    if (signal.aborted) return;
    policy.value = undefined;
    error.value = "policyFailed";
  } finally {
    if (!signal.aborted) busy.value = false;
  }
}
watch(() => props.version, (revision) => {
  if (revision === undefined || !policy.value || revision > policy.value.revision) void request();
}, { immediate: true });
onBeforeUnmount(() => controller?.abort());
</script>

<template>
  <li class="policy" :aria-busy="busy">
    <div class="name">
      <span>{{ node.name || node.id }}</span>
      <span v-if="error" class="error" role="alert">{{ t(`navigation.notifications.${error}`) }}</span>
    </div>
    <Switch v-if="policy" :model-value="policy.enabled" :disabled="busy"
      :aria-label="t('navigation.notifications.nodeEnabled', { name: node.name || node.id })" @update:model-value="request" />
    <LoaderCircle v-else-if="busy" class="animate-spin" :size="16" aria-hidden="true" />
    <Button v-else variant="ghost" size="sm" @click="request()"><RefreshCw />{{ t('navigation.notifications.retry') }}</Button>
  </li>
</template>

<style scoped>
.policy { display: flex; align-items: center; justify-content: space-between; gap: 12px; min-height: 46px; padding: 8px 14px; }
.name { min-width: 0; display: grid; gap: 3px; overflow-wrap: anywhere; font-weight: 500; }
.error { font-size: 12px; font-weight: 400; color: hsl(var(--destructive)); }
</style>

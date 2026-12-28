<script setup lang="ts">
import { onBeforeUnmount, ref, useId, watch } from "vue";
import { useI18n } from "vue-i18n";
import { LoaderCircle, RefreshCw } from "@lucide/vue";
import type { NotificationPolicy } from "@task-handoff/protocol/node-notifications";
import { Button } from "../../../components/ui/button";
import { Switch } from "../../../components/ui/switch";
import { sharedControlPlaneClient } from "../../../api/sharedClient";

const props = defineProps<{ node: { id: string; name: string }; version?: number; legacy?: boolean }>();
const { t } = useI18n();
const switchId = useId();
const policy = ref<NotificationPolicy>();
const error = ref<string>();
const busy = ref(false);
let controller: AbortController | undefined;
async function request(change?: Partial<Pick<NotificationPolicy, 'enabled' | 'sessionCompletion'>>) {
  controller?.abort();
  controller = new AbortController();
  const { signal } = controller;
  const api = sharedControlPlaneClient.nodeAdmin;
  const id = props.node.id;
  busy.value = true;
  error.value = undefined;
  try {
    if (change && policy.value) {
      try {
        const result = await api.updateNotificationPolicy(id, { enabled: policy.value.enabled, ...change, expectedRevision: policy.value.revision });
        if (!signal.aborted) policy.value = result;
        return;
      } catch {
        if (signal.aborted) return;
        error.value = 'updateFailed';
      }
    }
    const result = await api.getNotificationPolicy(id, signal);
    if (!signal.aborted) policy.value = result;
  } catch {
    if (signal.aborted) return;
    policy.value = undefined;
    error.value = 'policyFailed';
  } finally {
    if (!signal.aborted) busy.value = false;
  }
}
watch(() => props.version, version => {
  if (!policy.value || version === undefined || version > policy.value.revision) void request();
}, { immediate: true });
onBeforeUnmount(() => controller?.abort());
</script>

<template>
  <div class="policy" :aria-busy="busy">
    <div class="name">
      <label :for="policy ? switchId : undefined">{{ t('navigation.notifications.allowAgent') }}</label>
      <span v-if="error" class="error" role="alert">{{ t(`navigation.notifications.${error}`) }}</span>
    </div>
    <Switch v-if="policy" :id="switchId" :model-value="policy.enabled" :disabled="busy"
      :aria-label="t('navigation.notifications.nodeEnabled', { name: node.name || node.id })" @update:model-value="request({ enabled: $event })" />
    <LoaderCircle v-else-if="busy" class="animate-spin" :size="16" aria-hidden="true" />
    <Button v-else class="retry" variant="ghost" size="sm" @click="request()"><RefreshCw />{{ t('navigation.notifications.retry') }}</Button>
  </div>
  <label v-if="legacy && policy?.sessionCompletion !== undefined" class="policy">
    {{ t('navigation.notifications.legacyGeneration') }}
    <Switch :disabled="busy" :model-value="policy.sessionCompletion" :aria-label="t('navigation.notifications.legacyGeneration')"
      @update:model-value="request({ sessionCompletion: $event })" />
  </label>
</template>

<style scoped>
.policy { display: flex; align-items: center; justify-content: space-between; gap: 12px; min-height: 38px; font-size: 13px; }
.name { min-width: 0; display: grid; gap: 2px; }
.error { font-size: 12px; color: hsl(var(--destructive)); }
.retry { height: 28px; padding-inline: 6px; margin-inline-end: -6px; gap: 4px; font-size: 12px; font-weight: 400; }
.policy > svg { margin-inline: 10px; color: var(--text-muted); }
</style>

<script setup lang="ts">
import { useId } from "vue";
import { useI18n } from "vue-i18n";
import { LoaderCircle, RefreshCw } from "@lucide/vue";
import type { NotificationPolicy } from "@task-handoff/protocol/node-notifications";
import { Button } from "../../../components/ui/button";
import { Switch } from "../../../components/ui/switch";

defineProps<{ node: { id: string; name: string }; policy?: NotificationPolicy; error?: string; busy: boolean }>();
defineEmits<{ retry: []; updateEnabled: [enabled: boolean] }>();
const { t } = useI18n();
const switchId = useId();
</script>

<template>
  <li class="policy" :aria-busy="busy">
    <div class="name">
      <label :for="policy ? switchId : undefined">{{ node.name || node.id }}</label>
      <span v-if="error" class="error" role="alert">{{ t(`navigation.notifications.${error}`) }}</span>
    </div>
    <Switch v-if="policy" :id="switchId" :model-value="policy.enabled" :disabled="busy"
      :aria-label="t('navigation.notifications.nodeEnabled', { name: node.name || node.id })" @update:model-value="$emit('updateEnabled', $event)" />
    <LoaderCircle v-else-if="busy" class="animate-spin" :size="16" aria-hidden="true" />
    <Button v-else class="retry" variant="ghost" size="sm" @click="$emit('retry')"><RefreshCw />{{ t('navigation.notifications.retry') }}</Button>
  </li>
</template>

<style scoped>
.name { min-width: 0; display: grid; gap: 2px; }
.error { font-size: 12px; color: hsl(var(--destructive)); }
.retry { height: 28px; padding-inline: 6px; margin-inline-end: -6px; gap: 4px; font-size: 12px; font-weight: 400; }
.policy > svg { margin-inline: 10px; color: var(--text-muted); }
</style>

<template>
  <span
    class="connection-status-icon"
    :data-state="state"
    :role="label ? 'img' : undefined"
    :aria-label="label"
    :aria-hidden="label ? undefined : true"
    :title="label"
  >
    <NodeIcon v-if="kind === 'node'" :size="14" aria-hidden="true" />
    <InstanceRuntimeIcon v-else :runtime-type="runtimeType" />
  </span>
</template>

<script setup lang="ts">
import { NodeIcon } from "./nodeIcon";
import { computed } from "vue";
import { useI18n } from "vue-i18n";
import { connectionStatusKeys, runtimeTypeKeys, translateStatus } from "../i18n/status";
import InstanceRuntimeIcon from "./InstanceRuntimeIcon.vue";

const props = defineProps<{
  kind: "instance" | "node";
  runtimeType?: string;
  state?: string;
}>();
const { t } = useI18n();
const label = computed(() => {
  if (!props.state) return undefined;
  const status = translateStatus(connectionStatusKeys, props.state, t);
  return props.runtimeType ? `${translateStatus(runtimeTypeKeys, props.runtimeType, t)} · ${status}` : status;
});
</script>

<style scoped>
.connection-status-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
  color: var(--text-subtle);
}

.connection-status-icon[data-state="online"] {
  color: var(--control-plane-status-online);
}

.connection-status-icon[data-state="offline"],
.connection-status-icon[data-state="degraded"] {
  color: var(--control-plane-status-offline);
}

.connection-status-icon[data-state="endpoint-unreachable"],
.connection-status-icon[data-state="failed"] {
  color: var(--control-plane-status-danger);
}
</style>

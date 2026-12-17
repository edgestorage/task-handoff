<template>
  <div class="node-agent-installer-source">
    <span class="node-agent-installer-source-label">{{ t("settings.nodeDialogs.installerSource") }}</span>
    <ToggleGroup
      type="single"
      :model-value="modelValue"
      :aria-label="t('settings.nodeDialogs.installerSource')"
      class="setup-modes"
      @update:model-value="updateSource"
    >
      <ToggleGroupItem value="github" size="sm">
        <FileCode2 :size="13" aria-hidden="true" />
        <span>{{ t("settings.nodeDialogs.installerSourceGitHub") }}</span>
      </ToggleGroupItem>
      <ToggleGroupItem value="control-plane" size="sm">
        <ServerCog :size="13" aria-hidden="true" />
        <span>{{ t("settings.nodeDialogs.installerSourceControlPlane") }}</span>
      </ToggleGroupItem>
    </ToggleGroup>
  </div>
</template>

<script setup lang="ts">
import { FileCode2, ServerCog } from "@lucide/vue";
import { useI18n } from "vue-i18n";
import { isNodeAgentInstallerSource, type NodeAgentInstallerSource } from "@task-handoff/protocol/control-plane";
import { ToggleGroup, ToggleGroupItem } from "../../../components/ui/toggle-group";

defineProps<{ modelValue: NodeAgentInstallerSource }>();
const emit = defineEmits<{ "update:modelValue": [value: NodeAgentInstallerSource] }>();
const { t } = useI18n();

function updateSource(value: unknown) {
  if (isNodeAgentInstallerSource(value)) emit("update:modelValue", value);
}
</script>

<style scoped src="./NodeSetupModes.css"></style>
<style scoped>
.node-agent-installer-source { display: grid; grid-template-columns: minmax(0, 1fr); gap: 6px; }
.node-agent-installer-source-label { color: var(--text-strong); font-size: 12px; font-weight: 500; }
</style>

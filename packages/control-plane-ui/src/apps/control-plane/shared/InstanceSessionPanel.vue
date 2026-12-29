<template>
  <AiSessionPanel
    ref="panel"
    v-bind="$attrs"
    :active-action-label="instanceActionMenu.activeActionLabel"
    :active-session="activeSession"
    :can-export-config="instanceActionMenu.canExportConfig"
    :instance="instance"
    :is-closing-all-sessions="instanceActionMenu.isClosingAllSessions"
    :is-instance-action-busy="instanceActionMenu.isInstanceActionBusy"
    :selected-ai-session="selectedAiSession"
    :side-chat-available="sideChatAvailable"
    @create-side-chat="(instanceId, sessionId, message) => emit('createSideChat', instanceId, sessionId, message)"
    @instance-context-menu-command="forwardCommand"
    @open-app-session="(instanceId, sessionId) => emit('openAppSession', instanceId, sessionId)"
    @open-browser="(instanceId, url) => emit('openBrowser', instanceId, url)"
    @open-browser-target="(instanceId, targetId) => emit('openBrowserTarget', instanceId, targetId)"
    @open-th-mini-app="(instanceId, appId, aiSessionId) => emit('openThMiniApp', instanceId, appId, aiSessionId)"
    @select-ai-session="(instanceId, sessionId) => emit('selectAiSession', instanceId, sessionId)"
  />
</template>

<script setup lang="ts">
import { inject, ref, watch } from "vue";
import type { AiSessionSummary, InstanceBoardItem, InstanceWithAiSessions } from "../../../api/types";
import { newWorkbenchSession } from "../workbenchSearch";
import AiSessionPanel from "../instance-detail/AiSessionPanel.vue";
import type { SessionTab } from "../useInstanceSessions";
import type {
  InstanceActionMenuBindings,
  InstanceContextMenuCommand,
  InstanceContextMenuCommandEvent,
} from "./instanceContextMenu";

defineOptions({ inheritAttrs: false });

const props = defineProps<{
  activeSession: SessionTab;
  instance: InstanceWithAiSessions;
  instanceActionMenu: InstanceActionMenuBindings;
  selectedAiSession: (instance: InstanceBoardItem, sessions?: AiSessionSummary[]) => AiSessionSummary | undefined;
  sideChatAvailable?: boolean;
}>();

const emit = defineEmits<{
  createSideChat: [instanceId: string, sessionId: string, initialMessage?: string];
  instanceContextMenuCommand: [event: InstanceContextMenuCommandEvent];
  openAppSession: [instanceId: string, sessionId: string];
  openBrowser: [instanceId: string, url?: string];
  openBrowserTarget: [instanceId: string, targetId: string];
  openThMiniApp: [instanceId: string, appId: string, aiSessionId?: string];
  selectAiSession: [instanceId: string, sessionId: string];
}>();

function forwardCommand(command: InstanceContextMenuCommand) {
  emit("instanceContextMenuCommand", { command, instance: props.instance });
}

const panel = ref<InstanceType<typeof AiSessionPanel>>();
const workbenchNewSession = inject(newWorkbenchSession, undefined);
watch([panel, () => workbenchNewSession?.value], ([composer, request]) => {
  if (!workbenchNewSession || !composer || request?.instanceId !== props.instance.id) return;
  workbenchNewSession.value = undefined;
  composer.openNewSession();
}, { flush: "post" });
</script>

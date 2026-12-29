<template>
  <DropdownMenuContent
    :class="target ? 'instance-action-menu switcher-actions' : 'control-plane-instance-menu'"
    :reference="anchor?.reference"
    :side="target ? 'right' : 'bottom'"
    align="start"
    :collision-padding="12"
    :side-offset="target ? 2 : 8"
  >
    <template v-if="target">
      <DropdownMenuLabel class="switcher-action-title" :title="instanceName(target)">{{ instanceName(target) }}</DropdownMenuLabel>
      <ScrollArea class="switcher-action-scroll" :horizontal="false">
        <div ref="items" class="switcher-action-items">
          <InstanceActionMenuItems
            v-if="boardTarget"
            v-bind="actions"
            :instance="boardTarget"
            variant="dropdown"
            @close-all-sessions="dispatch({ type: 'close-all-sessions' })"
            @open-config-sync="(direction) => dispatch({ type: 'open-config-sync', direction })"
            @open-settings="dispatch({ type: 'open-settings' })"
            @open-window="dispatch({ type: 'open-window' })"
            @run-action="(action) => dispatch({ type: 'run-action', action })"
            @save-template="dispatch({ type: 'save-template' })"
          />
          <DropdownMenuItem v-else class="instance-action-item" @select="emit('openWindow', target)">
            <ExternalLink />
            <span>{{ t("instances.window.openInNewWindow") }}</span>
          </DropdownMenuItem>
        </div>
      </ScrollArea>
    </template>
    <slot v-else :open-actions="openActions" />
  </DropdownMenuContent>
</template>

<script setup lang="ts">
import { computed, nextTick, ref, shallowRef, watch } from "vue";
import { useI18n } from "vue-i18n";
import { ExternalLink } from "@lucide/vue";
import type { ControlPlaneInstanceResourceEntry } from "@task-handoff/control-plane-client";
import type { InstanceBoardItem } from "../../../api/types";
import { DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel } from "../../../components/ui/dropdown-menu";
import { ScrollArea } from "../../../components/ui/scroll-area";
import type { InstanceActionMenuState, InstanceContextMenuCommand, InstanceContextMenuCommandEvent } from "../shared/instanceContextMenu";
import InstanceActionMenuItems from "./InstanceActionMenuItems.vue";

type Entry = InstanceBoardItem | ControlPlaneInstanceResourceEntry;
const props = defineProps<{
  open: boolean;
  instances: Entry[];
  boardInstances: InstanceBoardItem[];
  instanceName: (instance: Entry) => string;
  actions: InstanceActionMenuState;
}>();
const emit = defineEmits<{
  command: [event: InstanceContextMenuCommandEvent];
  openWindow: [instance: Entry];
  dismiss: [];
}>();
const { t } = useI18n();
const items = ref<HTMLElement>();
const anchor = shallowRef<{ id: string; reference: { getBoundingClientRect: () => DOMRect } }>();
const target = computed(() => anchor.value && props.instances.find((entry) => entry.id === anchor.value?.id));
const boardTarget = computed(() => target.value && props.boardInstances.find((entry) => entry.id === target.value?.id));

watch(() => props.open, () => { anchor.value = undefined; });
watch(target, (entry) => {
  if (!entry && anchor.value) emit("dismiss");
});

async function openActions(id: string, event: MouseEvent | KeyboardEvent) {
  const rect = event instanceof MouseEvent && (event.clientX || event.clientY)
    ? new DOMRect(event.clientX, event.clientY)
    : (event.currentTarget as HTMLElement).getBoundingClientRect();
  anchor.value = { id, reference: { getBoundingClientRect: () => rect } };
  await nextTick();
  items.value?.querySelector<HTMLElement>('[role="menuitem"]:not([data-disabled])')?.focus();
}

function dispatch(command: InstanceContextMenuCommand) {
  if (boardTarget.value) emit("command", { command, instance: boardTarget.value });
}
</script>

<style src="../shared/InstanceActionMenu.css"></style>
<style scoped>
:global(.instance-action-menu.switcher-actions) {
  width: max-content;
  min-width: min(180px, var(--reka-dropdown-menu-content-available-width));
  max-width: min(280px, var(--reka-dropdown-menu-content-available-width));
  grid-template-columns: minmax(0, 1fr);
}

.switcher-action-title {
  height: 30px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 13px;
  font-weight: 500;
}

.switcher-action-scroll :deep([data-task-handoff-scroll-viewport]) {
  max-height: calc(var(--reka-dropdown-menu-content-available-height) - 44px);
}

.switcher-action-items {
  display: grid;
  gap: 2px;
}
</style>

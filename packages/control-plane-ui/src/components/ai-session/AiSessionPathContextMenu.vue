<template>
  <ContextMenu v-if="canCopy || canOpen || canOpenBuiltin || canRename">
    <ContextMenuTrigger as-child>
      <slot />
    </ContextMenuTrigger>
    <ContextMenuContent class="ai-session-context-menu">
      <ContextMenuItem v-if="canOpen" class="ai-session-path-group-menu-item" @select="emit('open')">
        <FolderOpen />
        <span>{{ t("sessions.markdown.openDesktopFile") }}</span>
      </ContextMenuItem>
      <ContextMenuItem v-if="canOpenBuiltin" class="ai-session-path-group-menu-item" @select="emit('openBuiltin')">
        <FolderTree />
        <span>{{ t("sessions.markdown.openFile") }}</span>
      </ContextMenuItem>
      <ContextMenuItem v-if="canCopy" class="ai-session-path-group-menu-item" @select="emit('copy')">
        <Copy />
        <span>{{ t("sessions.markdown.copyPath") }}</span>
      </ContextMenuItem>
      <ContextMenuSeparator v-if="canRename && (canCopy || canOpen || canOpenBuiltin)" />
      <ContextMenuItem v-if="canRename" class="ai-session-path-group-menu-item" @select="emit('rename')">
        <Pencil />
        <span>{{ t("sessions.panel.renameProject") }}</span>
      </ContextMenuItem>
    </ContextMenuContent>
  </ContextMenu>
  <slot v-else />
</template>

<script setup lang="ts">
import { Copy, FolderOpen, FolderTree, Pencil } from "@lucide/vue";
import { useI18n } from "vue-i18n";
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuSeparator, ContextMenuTrigger } from "../ui/context-menu";

defineProps<{
  canCopy: boolean;
  canOpen: boolean;
  canOpenBuiltin: boolean;
  canRename: boolean;
}>();

const emit = defineEmits<{
  copy: [];
  open: [];
  openBuiltin: [];
  rename: [];
}>();
const { t } = useI18n();
</script>

<style scoped>
:global(.ai-session-context-menu .ai-session-path-group-menu-item) {
  font-size: 13px;
}
</style>

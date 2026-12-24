<template>
  <ContextMenuItem v-if="desktopPath" class="markdown-link-context-menu-item" @select="revealDesktopLocalPath(desktopPath)">
    <FolderOpen :size="14" />{{ t("sessions.markdown.openDesktopFile") }}
  </ContextMenuItem>
  <ContextMenuItem v-if="onOpenFile" class="markdown-link-context-menu-item" @select="onOpenFile(target)">
    <FolderTree :size="14" />{{ t("sessions.markdown.openFile") }}
  </ContextMenuItem>
</template>

<script setup lang="ts">
import { computed } from "vue";
import { useI18n } from "vue-i18n";
import { FolderOpen, FolderTree } from "@lucide/vue";
import { ContextMenuItem } from "../ui/context-menu";
import { canRevealDesktopLocalPath, revealDesktopLocalPath } from "../../lib/desktopBridge";
import { resolveRuntimeFilePath, type MarkdownLinkTarget } from "./markdown-link-target";

const props = defineProps<{
  target: Extract<MarkdownLinkTarget, { kind: "file" }>;
  runtimeCwd?: string;
  runtimePathAccess?: "desktop-local";
  onOpenFile?: (target: Extract<MarkdownLinkTarget, { kind: "file" }>) => void | Promise<void>;
}>();
const { t } = useI18n();
const desktopPath = computed(() => {
  if (props.runtimePathAccess !== "desktop-local" || !canRevealDesktopLocalPath()) return undefined;
  return resolveRuntimeFilePath(props.target.path, props.runtimeCwd);
});
</script>

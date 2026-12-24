<template>
  <ContextMenu v-model:open="open">
    <ContextMenuTrigger as-child @contextmenu="captureSelection">
      <slot />
    </ContextMenuTrigger>
    <ContextMenuContent v-if="text" class="ai-session-response-context-menu">
      <ContextMenuItem @select="emit('addToConversation', text)">
        <MessageSquarePlus :size="14" />{{ t("sessions.actions.addToConversation") }}
      </ContextMenuItem>
      <ContextMenuItem @select="copySelection"><Copy :size="14" />{{ t("sessions.markdown.copy") }}</ContextMenuItem>
      <template v-if="files && target">
        <ContextMenuSeparator />
        <MarkdownFileOpenItems :target="target" :runtime-cwd="files.runtimeCwd" :runtime-path-access="files.runtimePathAccess" :on-open-file="files.openFile" />
      </template>
    </ContextMenuContent>
  </ContextMenu>
</template>

<script lang="ts">
import type { ComputedRef, InjectionKey } from "vue";

type SelectionFiles = {
  runtimeCwd?: string;
  runtimePathAccess?: "desktop-local";
  openFile: (target: { href: string }) => void;
};
export const selectionFilesKey: InjectionKey<ComputedRef<SelectionFiles | undefined>> = Symbol("selectionFiles");
</script>

<script setup lang="ts">
import { computed, inject, ref } from "vue";
import { useI18n } from "vue-i18n";
import { Copy, MessageSquarePlus } from "@lucide/vue";
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuSeparator, ContextMenuTrigger } from "../ui/context-menu";
import MarkdownFileOpenItems from "./MarkdownFileOpenItems.vue";
import { selectedFileTarget } from "./markdown-link-target";

const emit = defineEmits<{ addToConversation: [content: string] }>();
const { t } = useI18n();
const files = inject(selectionFilesKey, undefined);
const open = ref(false);
const text = ref("");
const target = computed(() => selectedFileTarget(text.value));

function captureSelection(event: MouseEvent) {
  const selection = window.getSelection();
  const host = event.currentTarget;
  text.value = host instanceof HTMLElement && selection?.anchorNode && host.contains(selection.anchorNode)
    ? selection.toString().trim() : "";
  if (!text.value) {
    event.preventDefault();
    open.value = false;
  }
}

async function copySelection() {
  try { await navigator.clipboard?.writeText(text.value); } catch {}
}
</script>

<style scoped>
:global(.ai-session-response-context-menu) {
  min-width: 180px;
  border: 1px solid var(--line-subtle);
  border-radius: 8px;
  background: var(--surface-raised);
  color: var(--text-strong);
  padding: 5px;
  box-shadow: 0 12px 28px var(--shadow-color);
}

:global(.ai-session-response-context-menu [role="menuitem"]) {
  display: flex;
  align-items: center;
  min-height: 32px;
  border-radius: 5px;
  color: inherit;
  cursor: pointer;
  font-size: 13px;
  font-weight: 400;
  padding: 6px 8px;
}

:global(.ai-session-response-context-menu [role="menuitem"]:hover),
:global(.ai-session-response-context-menu [role="menuitem"]:focus-visible) {
  background: var(--surface-hover);
  outline: none;
}
</style>

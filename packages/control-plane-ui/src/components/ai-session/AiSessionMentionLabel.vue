<script setup lang="ts">
import { AppWindow, File, Folder, Puzzle, WandSparkles } from "@lucide/vue";
import type { AiSessionReference } from "@task-handoff/protocol/ai-sessions";
import { computed } from "vue";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "../ui/tooltip";

const props = defineProps<{ reference: AiSessionReference; openPath?: (path: string) => void }>();

const icons = { app: AppWindow, directory: Folder, file: File, plugin: Puzzle, skill: WandSparkles };
const openable = computed(() => Boolean(props.openPath && props.reference.kind === "file"));
function activate() {
  if (openable.value) props.openPath?.(props.reference.path);
}
</script>

<template>
  <span class="ai-session-mention">
    <TooltipProvider :delay-duration="120">
      <Tooltip>
        <TooltipTrigger as-child>
          <component
            :is="openable ? 'button' : 'span'"
            class="ai-session-mention-label"
            :type="openable ? 'button' : undefined"
            :tabindex="openable ? undefined : 0"
            @click="activate"
          >
            <component :is="icons[reference.kind]" :size="14" aria-hidden="true" />
            <span>{{ reference.name }}</span>
          </component>
        </TooltipTrigger>
        <TooltipContent class="ai-session-mention-tooltip" side="top" align="start" :side-offset="8">
          <span class="ai-session-mention-tooltip__name">{{ reference.name }}</span>
          <span class="ai-session-mention-tooltip__path">{{ reference.path }}</span>
        </TooltipContent>
      </Tooltip>
    </TooltipProvider>
  </span>
</template>

<style scoped>
.ai-session-mention {
  display: inline-flex;
  align-items: stretch;
  max-inline-size: 100%;
  height: 1lh;
  vertical-align: top;
}
.ai-session-mention-label {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 100%;
  max-inline-size: 100%;
  padding-inline: 4px;
  border: 1px solid var(--border);
  border-radius: 4px;
  background: var(--surface-hover);
  color: inherit;
  font: inherit;
  font-size: 12px;
  line-height: 1;
}
.ai-session-mention-label svg { flex: none; }
.ai-session-mention-label span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ai-session-mention-label[type="button"] { cursor: pointer; }
.ai-session-mention-label:focus-visible { outline: 1px solid var(--primary); }
:global(.ai-session-mention-tooltip) {
  display: grid;
  max-width: min(360px, calc(100vw - 24px));
  gap: 2px;
}
:global(.ai-session-mention-tooltip__name) {
  color: var(--text);
  font-size: 12px;
  font-weight: 500;
  line-height: 1.4;
}
:global(.ai-session-mention-tooltip__path) {
  color: var(--text-muted);
  font-size: 12px;
  font-weight: 400;
  line-height: 1.45;
  overflow-wrap: anywhere;
}
</style>

<script setup lang="ts">
import { AppWindow, File, Folder, Puzzle, WandSparkles, X } from "@lucide/vue";
import { PopoverClose } from "reka-ui";
import { useI18n } from "vue-i18n";
import type { AiSessionReference } from "@task-handoff/protocol/ai-sessions";
import { Button } from "../ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "../ui/popover";

defineProps<{ reference: AiSessionReference; openPath?: (path: string) => void }>();

const { t } = useI18n();
const icons = { app: AppWindow, directory: Folder, file: File, plugin: Puzzle, skill: WandSparkles };
</script>

<template>
  <Popover>
    <PopoverTrigger class="ai-session-mention-label" :title="reference.path">
      <component :is="icons[reference.kind]" :size="14" aria-hidden="true" />
      <span>{{ reference.name }}</span>
    </PopoverTrigger>
    <PopoverContent align="start" :collision-padding="8" class="ai-session-mention-label__details" :aria-label="reference.name">
      <div class="ai-session-mention-label__header">
        <div class="ai-session-mention-label__name">{{ reference.name }}</div>
        <PopoverClose as-child>
          <Button variant="ghost" size="icon-sm" :aria-label="t('common.actions.close')" :title="t('common.actions.close')">
            <X :size="14" aria-hidden="true" />
          </Button>
        </PopoverClose>
      </div>
      <div class="ai-session-mention-label__path">{{ reference.path }}</div>
      <PopoverClose v-if="openPath && reference.kind === 'file'" as-child>
        <Button class="ai-session-mention-label__open" variant="outline" size="sm" @click="openPath(reference.path)">
          {{ t('sessions.markdown.openFile') }}
        </Button>
      </PopoverClose>
    </PopoverContent>
  </Popover>
</template>

<style scoped>
.ai-session-mention-label {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  max-inline-size: 100%;
  padding-inline: 4px;
  border: 1px solid var(--border);
  border-radius: 4px;
  background: var(--surface-hover);
  font-size: 12px;
  line-height: 1.35;
  vertical-align: baseline;
  cursor: pointer;
}
.ai-session-mention-label svg { flex: none; }
.ai-session-mention-label span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ai-session-mention-label:focus-visible { outline: 1px solid var(--primary); }
.ai-session-mention-label__details {
  max-inline-size: var(--reka-popover-content-available-width);
  overflow-wrap: anywhere;
}
.ai-session-mention-label__header { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.ai-session-mention-label__header button { flex: none; }
.ai-session-mention-label__name { font-size: 14px; font-weight: 500; }
.ai-session-mention-label__path { color: var(--muted-foreground); font-size: 12px; }
.ai-session-mention-label__open { margin-top: 8px; }
</style>

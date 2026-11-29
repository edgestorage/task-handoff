<template>
  <ContextMenuContent class="ai-session-context-menu">
    <ContextMenuItem class="ai-session-context-menu-item" :disabled="!canNewSession" @select="$emit('new-session')">
      <MessageSquarePlus :size="14" /><span>{{ t("stories.newSession") }}</span>
    </ContextMenuItem>
    <ContextMenuItem class="ai-session-context-menu-item" :disabled="!canAddExisting" @select="$emit('add-existing')">
      <Link :size="14" /><span>{{ t("stories.addExisting") }}</span>
    </ContextMenuItem>
    <ContextMenuItem class="ai-session-context-menu-item" :disabled="Boolean(story.archivedAt)" @select="$emit('add-action')">
      <Play :size="14" /><span>{{ t("stories.addAction") }}</span>
    </ContextMenuItem>
    <ContextMenuItem class="ai-session-context-menu-item" :disabled="Boolean(story.archivedAt)" @select="$emit('add-automation')">
      <CalendarClock :size="14" /><span>{{ t("stories.automation.add") }}</span>
    </ContextMenuItem>
    <ContextMenuItem class="ai-session-context-menu-item" @select="$emit('edit')">
      <Pencil :size="14" /><span>{{ t("common.actions.edit") }}</span>
    </ContextMenuItem>
    <ContextMenuSeparator />
    <ContextMenuItem class="ai-session-context-menu-item danger" :disabled="!sessionCount || closingAllSessions" @select="$emit('close-all-sessions')">
      <CircleX :size="14" /><span>{{ t(closingAllSessions ? "stories.closingAllSessions" : "stories.closeAllSessions") }}</span>
    </ContextMenuItem>
    <ContextMenuItem v-if="assistant" class="ai-session-context-menu-item" @select="$emit('hide')">
      <EyeOff :size="14" /><span>{{ t("stories.assistant.hide") }}</span>
    </ContextMenuItem>
    <template v-else>
      <ContextMenuItem class="ai-session-context-menu-item" @select="$emit('toggle-archive')">
        <Archive v-if="!story.archivedAt" :size="14" /><RotateCcw v-else :size="14" /><span>{{ t(story.archivedAt ? "common.actions.restore" : "common.actions.archive") }}</span>
      </ContextMenuItem>
      <ContextMenuItem class="ai-session-context-menu-item danger" @select="$emit('delete')">
        <Trash2 :size="14" /><span>{{ t("common.actions.delete") }}</span>
      </ContextMenuItem>
    </template>
  </ContextMenuContent>
</template>

<script setup lang="ts">
import { Archive, CalendarClock, CircleX, EyeOff, Link, MessageSquarePlus, Pencil, Play, RotateCcw, Trash2 } from "@lucide/vue";
import type { Story } from "@task-handoff/protocol/stories";
import { useI18n } from "vue-i18n";
import { ContextMenuContent, ContextMenuItem, ContextMenuSeparator } from "../../../components/ui/context-menu";

defineProps<{
  story: Story;
  assistant?: boolean;
  canNewSession: boolean;
  canAddExisting: boolean;
  sessionCount: number;
  closingAllSessions: boolean;
}>();

defineEmits<{
  "new-session": [];
  "add-existing": [];
  "add-action": [];
  "add-automation": [];
  edit: [];
  "close-all-sessions": [];
  "toggle-archive": [];
  delete: [];
  hide: [];
}>();

const { t } = useI18n();
</script>

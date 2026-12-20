<template>
  <Sheet v-model:open="open">
    <SheetContent
      side="left"
      class="flex w-[min(360px,95vw)] flex-col gap-3 p-3"
      overlay-class="bg-black/20"
      :style="bounds"
      :overlay-style="bounds"
      :show-close="false"
    >
      <div class="flex items-center gap-1">
        <SheetTitle class="mr-auto text-sm font-medium">{{ t('sessions.panel.sessionList') }}</SheetTitle>
        <SheetDescription class="sr-only">{{ t('sessions.panel.sessionListDescription') }}</SheetDescription>
        <Button variant="ghost" size="icon" :title="t('sessions.panel.newSession')" :aria-label="t('sessions.panel.newSession')" @click="emit('select')">
          <Plus :size="16" />
        </Button>
        <Button variant="ghost" size="icon" :title="t('sessions.panel.collapseList')" :aria-label="t('sessions.panel.collapseList')" @click="open = false">
          <X :size="16" />
        </Button>
      </div>
      <Input v-model="query" type="search" :aria-label="t('sessions.board.search')" :placeholder="t('sessions.board.search')" />
      <ScrollArea class="min-h-0 flex-1">
        <section v-for="group in groups" :key="group.label" class="mb-3">
          <h3 class="group-label">{{ group.label }}</h3>
          <Button
            v-for="session in group.items"
            :key="session.id"
            variant="ghost"
            class="session-choice"
            :aria-pressed="session.id === sessionId"
            @click="emit('select', session.id)"
          >
            <AiSessionStatusIndicator :status="session.status" size="compact" />
            <span class="min-w-0 flex-1 text-left">
              <span class="block truncate font-medium">{{ session.title || displayAiSessionTitle(session, undefined, t) || t('sessions.panel.unnamedConversation') }}</span>
              <span class="session-path block truncate">{{ session.agent }} · {{ session.cwd || session.id }}</span>
            </span>
            <AiSessionMarks :unread="session.unread" :pinned="session.pinned" :tags="session.colorTags" />
            <Check v-if="session.id === sessionId" :size="15" />
          </Button>
        </section>
        <p v-if="!groups.length" class="group-label text-center">{{ t(query.trim() ? 'sessions.board.noMatches' : 'sessions.panel.noConversations') }}</p>
      </ScrollArea>
    </SheetContent>
  </Sheet>
</template>

<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { Check, Plus, X } from "@lucide/vue";
import { matchAiSessionPreview } from "@task-handoff/control-plane-client";
import type { AiSessionSummary } from "../../../api/types";
import AiSessionMarks from "../../../components/ai-session/AiSessionMarks.vue";
import AiSessionStatusIndicator from "../../../components/ai-session/AiSessionStatusIndicator.vue";
import { Button } from "../../../components/ui/button";
import { Input } from "../../../components/ui/input";
import { ScrollArea } from "../../../components/ui/scroll-area";
import { Sheet, SheetContent, SheetDescription, SheetTitle } from "../../../components/ui/sheet";
import { displayAiSessionTitle } from "../useInstanceSessions";

const props = defineProps<{ sessions: readonly AiSessionSummary[]; sessionId?: string; top: number }>();
const emit = defineEmits<{ select: [sessionId?: string] }>();
const open = defineModel<boolean>("open", { required: true });
const { t } = useI18n();
const bounds = computed(() => ({ top: `${props.top}px`, height: "auto" }));
const query = ref("");
watch(open, () => { query.value = ""; });
const groups = computed(() => {
  if (!open.value) return [];
  const term = query.value.trim().toLowerCase();
  const matches = props.sessions.filter((session) => !term
    || [session.title, session.agent, session.cwd, session.id].some((value) => value?.toLowerCase().includes(term))
    || matchAiSessionPreview(session, term));
  matches.sort((left, right) => right.updatedAt.localeCompare(left.updatedAt));
  return [
    { label: t("sessions.pinned"), items: matches.filter((session) => session.pinned) },
    { label: t("navigation.search.recentSessions"), items: matches.filter((session) => !session.pinned) },
  ].filter((group) => group.items.length);
});
</script>

<style scoped>
.group-label, .session-path {
  color: var(--text-muted);
  font-size: 12px;
  font-weight: 400;
}

.group-label {
  padding: 6px 8px;
}

.session-choice {
  width: 100%;
  height: auto;
  gap: 8px;
  padding: 8px;
  font-size: 13px;
}

.session-choice[aria-pressed="true"] {
  color: var(--brand-accent);
  background: var(--brand-accent-soft);
}
</style>

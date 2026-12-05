<script setup lang="ts">
import { AppWindow, File, Folder, Globe2, MessagesSquare, Puzzle, SquareTerminal, WandSparkles, X } from "@lucide/vue";
import { PopoverClose } from "reka-ui";
import { computed } from "vue";
import { useI18n } from "vue-i18n";
import { parseAiSessionBrowserTargetMentionPath, type AiSessionReference } from "@task-handoff/protocol/ai-sessions";
import { Button } from "../ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "../ui/popover";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "../ui/tooltip";
import type { AiSessionMentionPreview } from "./mentions";
import type { AiSessionMentionReferenceAction } from "./resourceMentionNavigation";

const props = defineProps<{
  reference: AiSessionReference;
  preview?: AiSessionMentionPreview;
  openPath?: (path: string) => void;
  referenceAction?: (reference: AiSessionReference) => AiSessionMentionReferenceAction | undefined;
}>();

const { t } = useI18n();
const usesPopover = computed(() => props.reference.kind === "terminal" || props.reference.kind === "browser-tab");
const resourceAction = computed(() => props.reference.kind === "terminal" || props.reference.kind === "ai-session"
  ? props.referenceAction?.(props.reference)
  : undefined);
const unavailableLabel = computed(() => props.reference.kind === "ai-session"
  ? t("sessions.composer.aiSessionUnavailable")
  : props.reference.kind === "browser-tab"
  ? t("sessions.composer.browserTabUnavailable")
  : t("sessions.composer.terminalUnavailable"));
const openLabel = computed(() => props.reference.kind === "ai-session"
  ? t("sessions.composer.openAiSession")
  : t("sessions.composer.openTerminal"));
const openable = computed(() => Boolean(props.openPath && props.reference.kind === "file"));
const actionable = computed(() => openable.value || (props.reference.kind === "ai-session"
  && Boolean(resourceAction.value?.available && resourceAction.value.open)));
const aiSessionUnavailable = computed(() => props.reference.kind === "ai-session"
  && Boolean(resourceAction.value && !resourceAction.value.available));
const browserTargetId = computed(() => props.reference.kind === "browser-tab"
  ? parseAiSessionBrowserTargetMentionPath(props.reference.path)?.resourceId
  : undefined);
const icons = {
  app: AppWindow,
  directory: Folder,
  file: File,
  plugin: Puzzle,
  skill: WandSparkles,
  terminal: SquareTerminal,
  "ai-session": MessagesSquare,
  "browser-tab": Globe2,
};

function activate() {
  if (openable.value) props.openPath?.(props.reference.path);
  else if (props.reference.kind === "ai-session" && resourceAction.value?.available) resourceAction.value.open?.();
}
</script>

<template>
  <span class="ai-session-mention">
    <Popover v-if="usesPopover">
      <PopoverTrigger class="ai-session-mention-label" :data-kind="reference.kind" :title="preview ? `${reference.name} · ${preview.status} · ${preview.url || preview.cwd || ''}` : reference.path">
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
        <div v-if="preview" class="ai-session-mention-label__preview">
          <span>{{ preview.status }}</span>
          <span v-if="preview.pageHost">{{ preview.pageHost }}</span>
          <span v-if="preview.url || preview.cwd">{{ preview.url || preview.cwd }}</span>
        </div>
        <div v-if="reference.kind === 'browser-tab' && browserTargetId" class="ai-session-mention-label__preview">
          <span>{{ t("sessions.composer.browserTargetId", { targetId: browserTargetId }) }}</span>
        </div>
        <div class="ai-session-mention-label__path">{{ reference.path }}</div>
        <span v-if="resourceAction && !resourceAction.available" class="ai-session-mention-label__unavailable" role="status">
          {{ unavailableLabel }}
        </span>
        <PopoverClose v-else-if="resourceAction?.available && resourceAction.open" as-child>
          <Button class="ai-session-mention-label__open" variant="outline" size="sm" @click="resourceAction.open()">
            {{ openLabel }}
          </Button>
        </PopoverClose>
      </PopoverContent>
    </Popover>
    <TooltipProvider v-else :delay-duration="120">
      <Tooltip>
        <TooltipTrigger as-child>
          <component
            :is="actionable ? 'button' : 'span'"
            class="ai-session-mention-label"
            :type="actionable ? 'button' : undefined"
            :tabindex="actionable ? undefined : 0"
            @click="activate"
          >
            <component :is="icons[reference.kind]" :size="14" aria-hidden="true" />
            <span>{{ reference.name }}</span>
          </component>
        </TooltipTrigger>
        <TooltipContent class="ai-session-mention-tooltip" side="top" align="start" :side-offset="8">
          <span class="ai-session-mention-tooltip__name">{{ reference.name }}</span>
          <span class="ai-session-mention-tooltip__path">{{ reference.path }}</span>
          <span v-if="aiSessionUnavailable" class="ai-session-mention-tooltip__unavailable" role="status">{{ unavailableLabel }}</span>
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
:global(.ai-session-mention-tooltip__unavailable) {
  color: hsl(var(--destructive));
  font-size: 12px;
  line-height: 1.45;
}
.ai-session-mention-label__details {
  max-inline-size: var(--reka-popover-content-available-width);
  overflow-wrap: anywhere;
}
.ai-session-mention-label__header { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.ai-session-mention-label__header button { flex: none; }
.ai-session-mention-label__name { font-size: 14px; font-weight: 500; }
.ai-session-mention-label__preview { display: grid; gap: 2px; color: var(--muted-foreground); font-size: 12px; }
.ai-session-mention-label__path { color: var(--muted-foreground); font-size: 12px; }
.ai-session-mention-label__unavailable { color: hsl(var(--destructive)); font-size: 12px; }
.ai-session-mention-label__open { margin-top: 8px; }
</style>

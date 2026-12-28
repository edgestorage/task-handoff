<script setup lang="ts">
import { AppWindow, ArrowUpRight, Boxes, File, Folder, Globe2, MessagesSquare, Puzzle, SquareTerminal, WandSparkles } from "@lucide/vue";
import { computed, inject } from "vue";
import { useI18n } from "vue-i18n";
import { parseAiSessionInstanceMentionPath, type AiSessionReference } from "@task-handoff/protocol/ai-sessions";
import { aiSessionMentionInstancesKey } from "./useAiSessionMentions";
import { Button } from "../ui/button";
import { HoverCard, HoverCardContent, HoverCardTrigger } from "../ui/hover-card";
import { tooltipSurface } from "../ui/tooltip";
import { mentionDisplayName, mentionTooltipDetail } from "./mentionPresentation";
import type { AiSessionMentionPreview } from "./mentions";
import type { AiSessionMentionReferenceAction } from "./resourceMentionNavigation";

const props = defineProps<{
  reference: AiSessionReference;
  preview?: AiSessionMentionPreview;
  openPath?: (path: string) => void;
  referenceAction?: (reference: AiSessionReference) => AiSessionMentionReferenceAction | undefined;
}>();

const { t } = useI18n();
const instances = inject(aiSessionMentionInstancesKey, undefined);
const targetInstance = computed(() => {
  if (props.reference.kind !== "instance") return undefined;
  const id = parseAiSessionInstanceMentionPath(props.reference.path);
  return instances?.value.find((instance) => instance.id === id);
});
const resourceAction = computed(() => props.reference.kind === "terminal"
  || props.reference.kind === "ai-session"
  || props.reference.kind === "browser-tab"
  ? props.referenceAction?.(props.reference)
  : undefined);
const unavailableLabel = computed(() => props.reference.kind === "instance"
  ? t("sessions.composer.instanceUnavailable")
  : props.reference.kind === "ai-session"
  ? t("sessions.composer.aiSessionUnavailable")
  : props.reference.kind === "browser-tab"
  ? t("sessions.composer.browserTabUnavailable")
  : t("sessions.composer.terminalUnavailable"));
const openable = computed(() => Boolean(props.openPath && props.reference.kind === "file"));
const canGoToResource = computed(() => Boolean(resourceAction.value?.available && resourceAction.value.open));
const actionable = computed(() => openable.value || canGoToResource.value);
const resourceUnavailable = computed(() => props.reference.kind === "instance"
  ? !targetInstance.value
  : resourceAction.value?.available === false);
const displayName = computed(() => mentionDisplayName(props.reference, t));
const detail = computed(() => mentionTooltipDetail(props.reference, props.preview, targetInstance.value, t));
const icons = {
  app: AppWindow,
  directory: Folder,
  file: File,
  plugin: Puzzle,
  skill: WandSparkles,
  terminal: SquareTerminal,
  instance: Boxes,
  "ai-session": MessagesSquare,
  "browser-tab": Globe2,
};

function activate() {
  if (openable.value) props.openPath?.(props.reference.path);
  else if (canGoToResource.value) resourceAction.value?.open?.();
}
</script>

<template>
  <span class="ai-session-mention">
    <HoverCard :open-delay="120" :close-delay="120">
      <HoverCardTrigger as-child>
        <component
          :is="actionable ? 'button' : 'span'"
          class="ai-session-mention-label"
          :data-kind="reference.kind"
          :type="actionable ? 'button' : undefined"
          :tabindex="actionable ? undefined : 0"
          :aria-label="displayName"
          @click="activate"
        >
          <component :is="icons[reference.kind]" :size="14" aria-hidden="true" />
          <span>{{ displayName }}</span>
        </component>
      </HoverCardTrigger>
      <HoverCardContent :class="[tooltipSurface, 'ai-session-mention-tooltip w-auto']" side="top" align="start" :side-offset="8" :collision-padding="8">
        <span class="flex items-center gap-2">
          <span class="min-w-0">{{ displayName }}</span>
          <Button v-if="actionable" type="button" variant="link" size="xs" class="ml-auto h-auto gap-0.5 p-0 text-xs font-normal" @click.stop="activate">
            {{ t("sessions.composer.goTo") }}<ArrowUpRight aria-hidden="true" />
          </Button>
        </span>
        <span v-if="resourceUnavailable" class="text-muted-foreground" role="status">{{ unavailableLabel }}</span>
        <span v-else-if="detail" class="text-muted-foreground">{{ detail }}</span>
      </HoverCardContent>
    </HoverCard>
  </span>
</template>

<style scoped>
.ai-session-mention {
  display: inline-flex;
  align-items: stretch;
  max-inline-size: min(100%, 240px);
  height: 1lh;
  vertical-align: top;
}
.ai-session-mention-label {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 100%;
  min-inline-size: 0;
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
.ai-session-mention-label > span { min-inline-size: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ai-session-mention-label[type="button"] { cursor: pointer; }
.ai-session-mention-label:focus-visible { outline: 1px solid var(--primary); }
:global(.ai-session-mention-tooltip) {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  max-width: min(360px, var(--reka-hover-card-content-available-width));
  max-height: var(--reka-hover-card-content-available-height);
  gap: 2px;
  overflow-wrap: anywhere;
  overflow-y: auto;
  overscroll-behavior: contain;
}
</style>

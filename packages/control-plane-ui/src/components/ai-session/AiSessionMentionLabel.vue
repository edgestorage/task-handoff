<script setup lang="ts">
import { AppWindow, Boxes, File, Folder, Globe2, MessagesSquare, Puzzle, SquareTerminal, WandSparkles } from "@lucide/vue";
import { computed, inject } from "vue";
import { useI18n } from "vue-i18n";
import { parseAiSessionBrowserTargetMentionPath, parseAiSessionInstanceMentionPath, type AiSessionReference } from "@task-handoff/protocol/ai-sessions";
import { instanceMentionCandidate } from "@task-handoff/control-plane-client";
import { aiSessionMentionInstancesKey } from "./useAiSessionMentions";
import { Button } from "../ui/button";
import { HoverCard, HoverCardContent, HoverCardTrigger } from "../ui/hover-card";
import type { AiSessionMentionPreview } from "./mentions";
import { instanceMentionDescription, type AiSessionMentionReferenceAction } from "./resourceMentionNavigation";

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
          :aria-label="reference.name"
          @click="activate"
        >
          <component :is="icons[reference.kind]" :size="14" aria-hidden="true" />
          <span>{{ reference.name }}</span>
        </component>
      </HoverCardTrigger>
      <HoverCardContent class="ai-session-mention-tooltip" side="top" align="start" :side-offset="8" :collision-padding="8">
        <span class="ai-session-mention-tooltip__name">{{ reference.name }}</span>
        <span v-if="targetInstance" class="ai-session-mention-tooltip__meta">{{ instanceMentionDescription(instanceMentionCandidate(targetInstance), t) }}</span>
        <span v-if="preview?.status || preview?.pageHost" class="ai-session-mention-tooltip__meta">
          <span v-if="preview?.status">{{ preview.status }}</span>
          <span v-if="preview?.pageHost">{{ preview.pageHost }}</span>
        </span>
        <span v-if="browserTargetId" class="ai-session-mention-tooltip__meta">
          {{ t("sessions.composer.browserTargetId", { targetId: browserTargetId }) }}
        </span>
        <span class="ai-session-mention-tooltip__path">{{ reference.path }}</span>
        <span v-if="resourceUnavailable" class="ai-session-mention-tooltip__unavailable" role="status">{{ unavailableLabel }}</span>
        <span v-if="actionable" class="ai-session-mention-tooltip__actions">
          <Button variant="outline" size="sm" @click.stop="activate">{{ t("sessions.composer.goTo") }}</Button>
        </span>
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
  width: auto;
  min-width: min(200px, var(--reka-hover-card-content-available-width, 200px));
  max-width: min(360px, var(--reka-hover-card-content-available-width, calc(100vw - 24px)));
  max-height: var(--reka-hover-card-content-available-height, calc(100vh - 24px));
  padding: 10px 12px;
  gap: 4px;
  overflow-y: auto;
  overscroll-behavior: contain;
}
:global(.ai-session-mention-tooltip__name) {
  min-width: 0;
  color: var(--text);
  font-size: 12px;
  font-weight: 500;
  line-height: 1.4;
  overflow-wrap: anywhere;
}
:global(.ai-session-mention-tooltip__meta) {
  display: flex;
  flex-wrap: wrap;
  min-width: 0;
  gap: 6px;
  color: var(--text-muted);
  font-size: 12px;
  line-height: 1.4;
  overflow-wrap: anywhere;
}
:global(.ai-session-mention-tooltip__path) {
  min-width: 0;
  color: var(--text-muted);
  font-size: 12px;
  font-weight: 400;
  line-height: 1.45;
  overflow-wrap: anywhere;
}
:global(.ai-session-mention-tooltip__unavailable) {
  min-width: 0;
  color: hsl(var(--destructive));
  font-size: 12px;
  line-height: 1.45;
  overflow-wrap: anywhere;
}
:global(.ai-session-mention-tooltip__actions) {
  display: flex;
  flex-wrap: wrap;
  min-width: 0;
  justify-content: flex-end;
  margin-top: 4px;
}
</style>

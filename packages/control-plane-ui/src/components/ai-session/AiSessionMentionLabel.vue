<script setup lang="ts">
import { AppWindow, Boxes, File, Folder, Globe2, MessagesSquare, Puzzle, SquareTerminal, WandSparkles } from "@lucide/vue";
import { computed, inject } from "vue";
import type { ComposerReference } from "@task-handoff/control-plane-client";
import { useI18n } from "vue-i18n";
import { parseAiSessionInstanceMentionPath, type AiSessionReference } from "@task-handoff/protocol/ai-sessions";
import { aiSessionMentionInstancesKey } from "./useAiSessionMentions";
import AiSessionInlineLabel from "./AiSessionInlineLabel.vue";
import { mentionDisplayName, mentionTooltipDetail } from "./mentionPresentation";
import type { AiSessionMentionPreview } from "./mentions";
import type { AiSessionMentionReferenceAction } from "./resourceMentionNavigation";

const props = defineProps<{
  reference: ComposerReference;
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
  "th-mini-app": AppWindow,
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
  <AiSessionInlineLabel
    :icon="icons[reference.kind]"
    :kind="reference.kind"
    :display-name="displayName"
    :detail="detail"
    :actionable="actionable"
    :unavailable-label="resourceUnavailable ? unavailableLabel : undefined"
    @activate="activate"
  />
</template>

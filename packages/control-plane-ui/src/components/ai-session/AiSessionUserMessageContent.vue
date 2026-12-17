<template>
  <div v-if="trigger" class="ai-session-user-message-trigger">
    <AiSessionTriggerBadge :trigger="trigger" />
  </div>
  <MarkdownContent v-if="content" :content="content" :code-tools="codeTools" :inline-slots="mentions" :resolve-image-src="resolveImageSrc" @image-click="imagePreview = $event" @inline-targets="targets = $event" />
  <Teleport v-for="target in targets" :key="target.index" :to="target.element">
    <AiSessionMentionLabel
      v-if="mentions[target.index]"
      :reference="mentions[target.index].reference"
      :open-path="openMentionPath"
      :reference-action="referenceAction"
    />
  </Teleport>
  <AiSessionImagePreview
    :open="Boolean(imagePreview)"
    :src="imagePreview?.src"
    :alt="imagePreview?.alt"
    @update:open="(open) => { if (!open) imagePreview = undefined; }"
  />
</template>

<script setup lang="ts">
import MarkdownContent from "@task-handoff/web-theme/MarkdownContent.vue";
import type { MarkdownCodeTools } from "@task-handoff/web-theme/markdown";
import type { AiSessionMentionSpan, AiSessionMessageTrigger, AiSessionReference } from "@task-handoff/protocol/ai-sessions";
import { computed, ref, shallowRef } from "vue";
import AiSessionMentionLabel from "./AiSessionMentionLabel.vue";
import AiSessionTriggerBadge from "./AiSessionTriggerBadge.vue";
import AiSessionImagePreview from "./AiSessionImagePreview.vue";
import type { AiSessionMentionReferenceAction } from "./resourceMentionNavigation";

const props = withDefaults(defineProps<{
  content: string;
  codeTools?: MarkdownCodeTools;
  mentions?: AiSessionMentionSpan[];
  trigger?: AiSessionMessageTrigger;
  openPath?: (path: string) => void;
  referenceAction?: (reference: AiSessionReference) => AiSessionMentionReferenceAction | undefined;
  resolveImageSrc?: (href: string) => string | undefined;
}>(), { mentions: () => [] });
const targets = shallowRef<Array<{ index: number; element: HTMLElement }>>([]);
const imagePreview = ref<{ alt: string; src: string }>();
const openMentionPath = computed(() => props.openPath
  ? (path: string) => props.openPath?.(path.split("/").map(encodeURIComponent).join("/"))
  : undefined);
</script>

<style scoped>
.ai-session-user-message-trigger { display: flex; min-width: 0; margin-bottom: 6px; }
:deep(.markdown-content img) { cursor: zoom-in; }
</style>

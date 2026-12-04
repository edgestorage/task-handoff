<template>
  <MarkdownContent :content="content" :code-tools="codeTools" :inline-slots="mentions" @inline-targets="targets = $event" />
  <Teleport v-for="target in targets" :key="target.index" :to="target.element">
    <AiSessionMentionLabel
      v-if="mentions[target.index]"
      :reference="mentions[target.index].reference"
      :open-path="openMentionPath"
      :reference-action="referenceAction"
    />
  </Teleport>
</template>

<script setup lang="ts">
import MarkdownContent from "@task-handoff/web-theme/MarkdownContent.vue";
import type { MarkdownCodeTools } from "@task-handoff/web-theme/markdown";
import type { AiSessionMentionSpan, AiSessionReference } from "@task-handoff/protocol/ai-sessions";
import { computed, shallowRef } from "vue";
import AiSessionMentionLabel from "./AiSessionMentionLabel.vue";
import type { AiSessionMentionReferenceAction } from "./resourceMentionNavigation";

const props = withDefaults(defineProps<{
  content: string;
  codeTools?: MarkdownCodeTools;
  mentions?: AiSessionMentionSpan[];
  openPath?: (path: string) => void;
  referenceAction?: (reference: AiSessionReference) => AiSessionMentionReferenceAction | undefined;
}>(), { mentions: () => [] });
const targets = shallowRef<Array<{ index: number; element: HTMLElement }>>([]);
const openMentionPath = computed(() => props.openPath
  ? (path: string) => props.openPath?.(path.split("/").map(encodeURIComponent).join("/"))
  : undefined);
</script>

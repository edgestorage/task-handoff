<script setup lang="ts">
import { computed, inject } from "vue";
import { NodeViewWrapper, nodeViewProps } from "@tiptap/vue-3";
import type { AiSessionReference } from "@task-handoff/protocol/ai-sessions";
import AiSessionMentionLabel from "./AiSessionMentionLabel.vue";
import type { AiSessionMentionPreview } from "./mentions";
import { composerMentionNavigationKey } from "./resourceMentionNavigation";

const props = defineProps(nodeViewProps);
const navigation = inject(composerMentionNavigationKey, undefined);
const reference = computed(() => props.node.attrs.reference as AiSessionReference);
const preview = computed(() => props.node.attrs.preview as AiSessionMentionPreview | undefined);
const openPath = computed(() => navigation?.value?.openPath);
const referenceAction = computed(() => navigation?.value?.referenceAction);
</script>

<template>
  <NodeViewWrapper as="span" class="ai-session-composer-mention" contenteditable="false">
    <AiSessionMentionLabel :reference="reference" :preview="preview" :open-path="openPath" :reference-action="referenceAction" />
  </NodeViewWrapper>
</template>

<style scoped>
.ai-session-composer-mention {
  display: inline-flex;
  align-items: stretch;
  max-inline-size: 100%;
  height: 1lh;
  vertical-align: top;
}
.ProseMirror-selectednode .ai-session-composer-mention { outline: 1px solid var(--primary); }
</style>

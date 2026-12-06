<template>
  <div class="ai-session-compact-prompt" :class="`ai-session-compact-prompt-${tone}`">
    <div ref="contentElement" class="ai-session-user-prompt-content">
      <AiSessionUserMessageBlock
        v-for="message in messages"
        :key="message.id"
        :active="activeMessageId === message.id"
        :code-tools="codeTools"
        :compact-attachments="true"
        :instance-id="instanceId"
        :message="message"
        :open-path="openPath"
        :reference-action="referenceAction"
        :session-id="sessionId"
        :timestamp="timestamp"
        collapsible
        @activate="activateMessage(message.id)"
      />
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, ref, watch } from "vue";
import type { AiSessionReference, AiSessionUserMessageDetail } from "@task-handoff/protocol/ai-sessions";
import AiSessionUserMessageBlock from "./AiSessionUserMessageBlock.vue";
import { animateAiSessionUserMessagePositions, captureAiSessionUserMessagePositions } from "./aiSessionUserMessageFlip";
import { aiSessionUserMessageSegments } from "./aiSessionUserMessages";
import type { AiSessionMentionReferenceAction } from "./resourceMentionNavigation";

const props = withDefaults(defineProps<{
  codeTools?: { copiedLabel: string; copyLabel: string; plainTextLabel: string };
  content: string;
  instanceId?: string;
  sessionId?: string;
  userMessages?: AiSessionUserMessageDetail[];
  openPath?: (path: string) => void;
  referenceAction?: (reference: AiSessionReference) => AiSessionMentionReferenceAction | undefined;
  timestamp: string;
  tone?: "detail" | "board";
}>(), {
  codeTools: undefined,
  instanceId: "",
  sessionId: "",
  userMessages: () => [],
  tone: "detail",
});

const activeMessageId = ref("");
const contentElement = ref<HTMLElement>();
const messages = computed(() => aiSessionUserMessageSegments(props.userMessages, {
  id: "compact-user-prompt",
  text: props.content,
}));

async function activateMessage(messageId: string) {
  if (activeMessageId.value === messageId) return;
  const previous = captureAiSessionUserMessagePositions(contentElement.value);
  activeMessageId.value = messageId;
  await nextTick();
  animateAiSessionUserMessagePositions(contentElement.value, previous);
}

watch(() => messages.value.map((message) => message.id), () => {
  if (!messages.value.some((message) => message.id === activeMessageId.value)) {
    activeMessageId.value = messages.value[0]?.id || "";
  }
}, { immediate: true });
</script>

<style scoped>
.ai-session-compact-prompt {
  display: grid;
  gap: 6px;
  min-width: 0;
}

.ai-session-user-prompt-content {
  display: grid;
  min-width: 0;
  overflow: hidden;
  color: var(--text);
  font-size: 14px;
  line-height: 1.55;
  user-select: text;
  -webkit-user-select: text;
  white-space: normal;
}

.ai-session-compact-prompt-board .ai-session-user-prompt-content {
  color: var(--ai-board-title);
}
</style>

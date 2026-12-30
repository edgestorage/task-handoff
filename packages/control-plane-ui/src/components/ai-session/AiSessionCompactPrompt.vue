<template>
  <div class="ai-session-compact-prompt" :class="`ai-session-compact-prompt-${tone}`">
    <div class="ai-session-user-prompt-content">
      <AiSessionUserMessageBlock
        v-if="firstMessage"
        :active="true"
        :code-tools="codeTools"
        :compact-attachments="true"
        :instance-id="instanceId"
        :message="firstMessage"
        :open-path="openPath"
        :reference-action="referenceAction"
        :resolve-image-src="imageSrc"
        :session-id="sessionId"
        :show-meta="false"
        :timestamp="timestamp"
        collapsible
      />
      <AiSessionGoalTriggerLabel
        v-else-if="goalObjective"
        class="justify-self-start"
        :objective="goalObjective"
      />
      <template v-if="adjustments.length">
        <button
          v-if="middleAdjustments.length"
          type="button"
          class="ai-session-user-prompt-history-toggle"
          :aria-expanded="historyExpanded"
          @click="toggleHistory"
        >
          <span>{{ t("sessions.detail.adjustmentHistory") }}</span>
          <ChevronDown :size="12" :class="{ open: historyExpanded }" />
        </button>
        <span v-else class="ai-session-user-prompt-history-label">{{ t("sessions.detail.adjustmentHistory") }}</span>
        <Transition
          name="prompt-history-disclosure"
          @before-enter="prepareDisclosureEnter"
          @enter="runDisclosureEnter"
          @after-enter="finishDisclosureEnter"
          @enter-cancelled="cancelDisclosureTransition"
          @before-leave="prepareDisclosureLeave"
          @leave="runDisclosureLeave"
          @after-leave="finishDisclosureLeave"
          @leave-cancelled="cancelDisclosureTransition"
        >
          <div v-if="historyExpanded && middleAdjustments.length" class="ai-session-user-prompt-history">
            <div class="ai-session-user-prompt-history-content">
              <AiSessionUserMessageBlock
                v-for="message in middleAdjustments"
                :key="message.id"
                :active="true"
                :code-tools="codeTools"
                :compact-attachments="true"
                :instance-id="instanceId"
                :message="message"
                :open-path="openPath"
                :reference-action="referenceAction"
                :resolve-image-src="imageSrc"
                :session-id="sessionId"
                :show-meta="false"
                :timestamp="timestamp"
                collapsible
              />
            </div>
          </div>
        </Transition>
        <AiSessionUserMessageBlock
          v-if="lastAdjustment"
          :active="true"
          :code-tools="codeTools"
          :compact-attachments="true"
          :instance-id="instanceId"
          :message="lastAdjustment"
          :open-path="openPath"
          :reference-action="referenceAction"
          :resolve-image-src="imageSrc"
          :session-id="sessionId"
          :show-meta="false"
          :timestamp="timestamp"
          collapsible
        />
      </template>
      <footer
        v-if="messages.length"
        class="ai-session-compact-prompt-actions"
        :aria-label="t('sessions.timeline.turnActions')"
      >
        <time
          v-if="timestamp"
          class="ai-session-compact-prompt-time"
          :datetime="timestamp"
          :title="formattedDateTime"
        >{{ formattedTime }}</time>
        <Button
          type="button"
          size="xs"
          variant="ghost"
          class="ai-session-compact-prompt-copy"
          :aria-label="copied ? t('sessions.markdown.copied') : t('sessions.markdown.copy')"
          :title="copied ? t('sessions.markdown.copied') : t('sessions.markdown.copy')"
          @click="copyPrompt"
        >
          <Check v-if="copied" :size="13" />
          <Copy v-else :size="13" />
        </Button>
      </footer>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { Check, ChevronDown, Copy } from "@lucide/vue";
import type { AiSessionReference, AiSessionUserMessageDetail } from "@task-handoff/protocol/ai-sessions";
import { Button } from "../ui/button";
import AiSessionGoalTriggerLabel from "./AiSessionGoalTriggerLabel.vue";
import AiSessionUserMessageBlock from "./AiSessionUserMessageBlock.vue";
import {
  beginDisclosureTransition,
  cancelDisclosureTransition,
  finishDisclosureEnter,
  finishDisclosureLeave,
  prepareDisclosureEnter,
  prepareDisclosureLeave,
  runDisclosureEnter,
  runDisclosureLeave,
} from "./disclosureTransition";
import { aiSessionUserMessageSegments, joinAiSessionUserMessageText } from "./aiSessionUserMessages";
import type { AiSessionMentionReferenceAction } from "./resourceMentionNavigation";
import { createRuntimeMarkdownImageResolver } from "./markdown-runtime-image";

const props = withDefaults(defineProps<{
  codeTools?: { copiedLabel: string; copyLabel: string; plainTextLabel: string };
  content: string;
  goalObjective?: string;
  instanceId?: string;
  runtimeCwd?: string;
  runtimeFilesSupported?: boolean;
  sessionId?: string;
  userMessages?: AiSessionUserMessageDetail[];
  openPath?: (path: string) => void;
  referenceAction?: (reference: AiSessionReference) => AiSessionMentionReferenceAction | undefined;
  timestamp: string;
  tone?: "detail" | "board";
}>(), {
  codeTools: undefined,
  instanceId: "",
  runtimeFilesSupported: false,
  sessionId: "",
  userMessages: () => [],
  tone: "detail",
});

const imageSrc = computed(() => createRuntimeMarkdownImageResolver({
  instanceId: props.instanceId,
  runtimeCwd: props.runtimeCwd,
  runtimeFilesSupported: props.runtimeFilesSupported,
  sessionId: props.sessionId,
}));

const { locale, t } = useI18n();
const historyExpanded = ref(false);
const copied = ref(false);
const messages = computed(() => aiSessionUserMessageSegments(props.userMessages, {
  id: "compact-user-prompt",
  text: props.content,
}));
const firstMessage = computed(() => messages.value[0]);
const adjustments = computed(() => messages.value.slice(1));
const middleAdjustments = computed(() => adjustments.value.slice(0, -1));
const lastAdjustment = computed(() => adjustments.value[adjustments.value.length - 1]);
const formattedTime = computed(() => formatTimestamp(props.timestamp, {
  weekday: "short",
  hour: "2-digit",
  minute: "2-digit",
}));
const formattedDateTime = computed(() => formatTimestamp(props.timestamp, {
  dateStyle: "medium",
  timeStyle: "medium",
}));
let copiedTimer: ReturnType<typeof setTimeout> | undefined;

function toggleHistory(event: MouseEvent) {
  if (!middleAdjustments.value.length) return;
  if (historyExpanded.value) beginDisclosureTransition(event.currentTarget as Element);
  historyExpanded.value = !historyExpanded.value;
}

function formatTimestamp(value: string, options: Intl.DateTimeFormatOptions) {
  return value ? new Intl.DateTimeFormat(locale.value, options).format(new Date(value)) : "";
}

async function copyPrompt() {
  const text = joinAiSessionUserMessageText(messages.value);
  if (!text || !navigator.clipboard?.writeText) return;
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    return;
  }
  copied.value = true;
  clearTimeout(copiedTimer);
  copiedTimer = setTimeout(() => {
    copied.value = false;
  }, 1_500);
}

watch(
  () => messages.value.map((message) => `${message.id}\u0000${message.text}`).join("\u0001"),
  () => {
    historyExpanded.value = false;
  },
);

onBeforeUnmount(() => {
  clearTimeout(copiedTimer);
});
</script>

<style scoped>
.ai-session-compact-prompt {
  display: grid;
  gap: 6px;
  min-width: 0;
}

.ai-session-user-prompt-content {
  display: grid;
  gap: 6px;
  min-width: 0;
  overflow: hidden;
  color: var(--text);
  font-size: 14px;
  line-height: 1.55;
  user-select: text;
  -webkit-user-select: text;
  white-space: normal;
}

.ai-session-user-prompt-history-toggle,
.ai-session-user-prompt-history-label {
  display: inline-flex;
  align-items: center;
  justify-self: start;
  gap: 3px;
  height: 20px;
  border: 0;
  padding: 0;
  background: transparent;
  color: var(--text-muted);
  font: inherit;
  font-size: 12px;
  letter-spacing: 0.02em;
  line-height: 20px;
  opacity: 0.6;
}

.ai-session-user-prompt-history-toggle {
  cursor: pointer;
}

.ai-session-user-prompt-history-label {
  cursor: default;
}

.ai-session-user-prompt-history-toggle:hover,
.ai-session-user-prompt-history-toggle:focus-visible {
  color: var(--text);
  opacity: 1;
  outline: none;
}

.ai-session-user-prompt-history-toggle svg {
  transition: transform 180ms ease;
}

.ai-session-user-prompt-history-toggle svg.open {
  transform: rotate(180deg);
}

.ai-session-user-prompt-history {
  display: grid;
  padding-left: 7px;
}

.ai-session-user-prompt-history-content {
  display: grid;
  gap: 12px;
  padding: 0 0 0 12px;
  border-left: 1px solid var(--line-subtle);
}

.prompt-history-disclosure-enter-active,
.prompt-history-disclosure-leave-active {
  overflow: hidden;
  transition: height 180ms ease, opacity 180ms ease;
  will-change: height;
}

.prompt-history-disclosure-enter-from,
.prompt-history-disclosure-leave-to {
  opacity: 0;
}

.ai-session-compact-prompt-actions {
  display: flex;
  align-items: center;
  gap: 3px;
  min-height: 26px;
  color: var(--text-muted);
  font-size: 12px;
  line-height: 20px;
}

.ai-session-compact-prompt-time {
  padding-inline: 0 3px;
  white-space: nowrap;
}

.ai-session-compact-prompt-actions :deep(.ai-session-compact-prompt-copy) {
  width: 26px;
  height: 26px;
  padding: 0;
  color: inherit;
}

.ai-session-compact-prompt-actions :deep(.ai-session-compact-prompt-copy svg) {
  width: 13px;
  height: 13px;
}

.ai-session-compact-prompt-board .ai-session-user-prompt-content {
  color: var(--ai-board-title);
}

@media (prefers-reduced-motion: reduce) {
  .ai-session-user-prompt-history-toggle svg {
    transition-duration: 0ms;
  }

  .prompt-history-disclosure-enter-active,
  .prompt-history-disclosure-leave-active {
    transition-duration: 0ms;
  }
}
</style>

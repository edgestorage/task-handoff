<template>
  <article
    class="ai-session-user-message-block"
    :class="{ 'is-active': active }"
    :data-user-message-id="message.id"
    @mouseenter="activate"
    @focusin="activate"
    @click="activate"
  >
    <AiSessionMessageAttachments
      v-if="attachmentsVisible"
      :instance-id="instanceId"
      :session-id="sessionId"
      :message-id="message.id"
      :attachments="message.attachments"
      :compact="compactAttachments"
    />
    <div
      ref="contentElement"
      class="ai-session-user-message-block-content"
      :class="{ 'is-collapsible': collapsible, expanded, 'has-overflow': hasOverflow }"
    >
      <AiSessionUserMessageContent
        v-if="message.text.trim() || message.trigger"
        :content="message.text"
        :mentions="message.mentions"
        :trigger="message.trigger"
        :code-tools="codeTools"
        :open-path="openPath"
        :reference-action="referenceAction"
        :resolve-image-src="resolveImageSrc"
      />
    </div>
    <div
      v-if="showMeta || (collapsible && hasOverflow)"
      class="ai-session-user-message-block-actions-reveal"
      :class="{ 'is-active': active }"
      :aria-hidden="!active"
      :inert="!active || undefined"
    >
      <footer
        class="ai-session-user-prompt-actions ai-session-user-message-block-actions"
        :aria-label="t('sessions.timeline.turnActions')"
      >
        <button
          v-if="collapsible && hasOverflow"
          type="button"
          class="ai-session-user-prompt-toggle"
          :aria-expanded="expanded"
          @click.stop="toggleExpanded"
        >
          <span>{{ expanded ? t("sessions.detail.collapsePrompt") : t("sessions.detail.expand") }}</span>
          <ChevronDown :size="13" :class="{ open: expanded }" />
        </button>
        <time
          v-if="showMeta && timestamp"
          class="ai-session-user-prompt-time"
          :datetime="timestamp"
          :title="formattedDateTime"
        >{{ formattedTime }}</time>
        <Button
          v-if="showMeta"
          type="button"
          size="xs"
          variant="ghost"
          class="ai-session-user-prompt-copy"
          :disabled="!message.text.trim()"
          :aria-label="copied ? t('sessions.markdown.copied') : t('sessions.markdown.copy')"
          :title="copied ? t('sessions.markdown.copied') : t('sessions.markdown.copy')"
          @click.stop="copyContent"
        >
          <Check v-if="copied" :size="13" />
          <Copy v-else :size="13" />
        </Button>
      </footer>
    </div>
  </article>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { Check, ChevronDown, Copy } from "@lucide/vue";
import type { AiSessionMentionSpan, AiSessionReference, AiSessionUserMessageDetail } from "@task-handoff/protocol/ai-sessions";
import { Button } from "../ui/button";
import AiSessionMessageAttachments from "./AiSessionMessageAttachments.vue";
import AiSessionUserMessageContent from "./AiSessionUserMessageContent.vue";
import type { AiSessionMentionReferenceAction } from "./resourceMentionNavigation";

const props = withDefaults(defineProps<{
  active: boolean;
  collapsible?: boolean;
  compactAttachments?: boolean;
  codeTools?: { copiedLabel: string; copyLabel: string; plainTextLabel: string };
  instanceId?: string;
  message: Pick<AiSessionUserMessageDetail, "id" | "text" | "attachments" | "mentions" | "trigger">;
  openPath?: (path: string) => void;
  referenceAction?: (reference: AiSessionReference) => AiSessionMentionReferenceAction | undefined;
  resolveImageSrc?: (href: string) => string | undefined;
  sessionId?: string;
  showMeta?: boolean;
  timestamp?: string;
}>(), {
  collapsible: false,
  compactAttachments: false,
  codeTools: undefined,
  instanceId: "",
  resolveImageSrc: undefined,
  sessionId: "",
  showMeta: true,
});

const emit = defineEmits<{
  activate: [];
}>();

const { locale, t } = useI18n();
const contentElement = ref<HTMLElement>();
const copied = ref(false);
const expanded = ref(false);
const hasOverflow = ref(false);
let copiedTimer: ReturnType<typeof setTimeout> | undefined;
let heightAnimation: Animation | undefined;
let resizeObserver: ResizeObserver | undefined;

const attachmentsVisible = computed(() => Boolean(props.instanceId && props.sessionId && props.message.attachments.length));
const formattedTime = computed(() => formatTimestamp(props.timestamp || "", {
  weekday: "short",
  hour: "2-digit",
  minute: "2-digit",
}));
const formattedDateTime = computed(() => formatTimestamp(props.timestamp || "", {
  dateStyle: "medium",
  timeStyle: "medium",
}));

function activate() {
  emit("activate");
}

function formatTimestamp(value: string, options: Intl.DateTimeFormatOptions) {
  return value ? new Intl.DateTimeFormat(locale.value, options).format(new Date(value)) : "";
}

function updateOverflow() {
  const element = contentElement.value;
  if (!element || !props.collapsible) {
    hasOverflow.value = false;
    return;
  }
  if (expanded.value) return;
  hasOverflow.value = element.scrollHeight > element.clientHeight + 1;
}

function collapsedHeight(element: HTMLElement) {
  const lineHeight = Number.parseFloat(window.getComputedStyle(element).lineHeight);
  return Number.isFinite(lineHeight) ? lineHeight * 3 : element.getBoundingClientRect().height;
}

async function toggleExpanded() {
  const element = contentElement.value;
  if (!element || !props.collapsible) return;
  const opening = !expanded.value;
  const fromHeight = element.getBoundingClientRect().height;
  const toHeight = opening ? element.scrollHeight : collapsedHeight(element);
  heightAnimation?.cancel();
  heightAnimation = undefined;
  if (!opening) element.style.maxHeight = "none";
  expanded.value = opening;
  await nextTick();
  if (contentElement.value !== element || window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
    element.style.maxHeight = "";
    return;
  }
  const animation = element.animate(
    [{ height: `${fromHeight}px` }, { height: `${toHeight}px` }],
    { duration: 180, easing: "ease", fill: "both" },
  );
  heightAnimation = animation;
  void animation.finished.then(() => {
    if (heightAnimation !== animation) return;
    element.style.maxHeight = "";
    animation.cancel();
    heightAnimation = undefined;
  }).catch(() => undefined);
}

async function copyContent() {
  if (!props.message.text.trim() || !navigator.clipboard?.writeText) return;
  try {
    await navigator.clipboard.writeText(props.message.text);
  } catch {
    return;
  }
  copied.value = true;
  clearTimeout(copiedTimer);
  copiedTimer = setTimeout(() => {
    copied.value = false;
  }, 1_500);
}

function resetDisclosure() {
  heightAnimation?.cancel();
  heightAnimation = undefined;
  if (contentElement.value) contentElement.value.style.maxHeight = "";
  expanded.value = false;
}

watch([() => props.message.id, () => props.message.text, () => props.collapsible], resetDisclosure, { flush: "pre" });

// The prompt transition samples the stage height in nextTick after the message
// patch. Measure overflow in the post-flush phase so the expand action row is
// already part of that height instead of mounting one frame later and pushing
// the timestamp (and the conversation below) down by a full row.
watch(
  [() => props.message.id, () => props.message.text, () => props.collapsible],
  updateOverflow,
  { flush: "post" },
);

onMounted(() => {
  if (typeof ResizeObserver !== "undefined") {
    resizeObserver = new ResizeObserver(updateOverflow);
    if (contentElement.value) resizeObserver.observe(contentElement.value);
  }
  updateOverflow();
});

onBeforeUnmount(() => {
  clearTimeout(copiedTimer);
  heightAnimation?.cancel();
  if (contentElement.value) contentElement.value.style.maxHeight = "";
  resizeObserver?.disconnect();
});
</script>

<style scoped>
.ai-session-user-message-block {
  display: grid;
  gap: 6px;
  min-width: 0;
}

.ai-session-user-message-block-content {
  min-width: 0;
  font-size: 14px;
  line-height: 1.55;
  user-select: text;
  -webkit-user-select: text;
  white-space: normal;
}

.ai-session-user-message-block-content.is-collapsible {
  max-height: calc(1.55em * 3);
  overflow: hidden;
}

.ai-session-user-message-block-content.expanded {
  max-height: none;
}

.ai-session-user-message-block-content.has-overflow:not(.expanded) {
  -webkit-mask-image: linear-gradient(to bottom, #000 calc(100% - 12px), transparent 100%);
  mask-image: linear-gradient(to bottom, #000 calc(100% - 12px), transparent 100%);
}

.ai-session-user-message-block-content :deep(.markdown-content),
.ai-session-user-message-block-content :deep(.markdown-content > *) {
  max-width: 100%;
  overflow-wrap: anywhere;
}

.ai-session-user-prompt-actions {
  display: flex;
  align-items: center;
  gap: 3px;
  color: var(--text-muted);
  font-size: 12px;
  line-height: 20px;
}

.ai-session-user-message-block-actions-reveal {
  display: none;
}

.ai-session-user-message-block-actions-reveal.is-active {
  display: block;
  animation: ai-session-user-message-actions-in 140ms ease-out;
}

@keyframes ai-session-user-message-actions-in {
  from {
    opacity: 0;
    transform: translateY(-2px);
  }

  to {
    opacity: 1;
    transform: translateY(0);
  }
}

.ai-session-user-prompt-toggle {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  height: 26px;
  border: 0;
  background: transparent;
  color: inherit;
  cursor: pointer;
  font: inherit;
  padding: 0;
}

.ai-session-user-prompt-toggle:hover,
.ai-session-user-prompt-toggle:focus-visible {
  color: var(--text);
  outline: none;
}

.ai-session-user-prompt-toggle svg {
  transition: transform 180ms ease;
}

.ai-session-user-prompt-toggle svg.open {
  transform: rotate(180deg);
}

.ai-session-user-prompt-time {
  padding-inline: 0 3px;
  white-space: nowrap;
}

.ai-session-user-prompt-copy {
  width: 26px;
  height: 26px;
  padding: 0;
  color: inherit;
}

.ai-session-user-prompt-copy :deep(svg) {
  width: 13px;
  height: 13px;
}

@media (prefers-reduced-motion: reduce) {
  .ai-session-user-message-block-actions-reveal.is-active {
    animation: none;
  }

  .ai-session-user-prompt-toggle svg {
    transition-duration: 0ms;
  }
}
</style>

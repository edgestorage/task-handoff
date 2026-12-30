<template>
  <section
    v-if="visible"
    class="ai-session-tool-activity"
    :class="[
      `ai-session-tool-activity-${tone}`,
      { 'ai-session-tool-activity-running': status === 'running' },
    ]"
    :aria-label="statusText"
    :style="{
      '--tool-activity-duration': `${shimmerDuration}s`,
      '--tool-activity-sweep-stop': shimmerSweepStop,
    }"
  >
    <button
      v-if="interactive"
      type="button"
      class="ai-session-tool-activity-trigger"
      :aria-expanded="expanded"
      :aria-busy="awaitingContent"
      @click="toggleExpanded"
    >
      <ListTree class="ai-session-tool-activity-icon" :size="15" aria-hidden="true" />
      <span ref="activityTextEl" :data-status-text="statusText">{{ statusText }}</span>
      <LoaderCircle v-if="awaitingContent" class="ai-session-tool-activity-loading-icon" :size="15" :aria-label="t('sessions.timeline.loading')" />
      <ChevronDown v-else class="ai-session-tool-activity-chevron" :class="{ open: expanded }" :size="15" aria-hidden="true" />
    </button>
    <span v-else ref="activityTextEl" :data-status-text="statusText">{{ statusText }}</span>
    <span v-if="loadFailed && !expanded" class="ai-session-tool-activity-error" role="alert">{{ t("sessions.timeline.activityLoadFailed") }}</span>
    <Transition
      name="tool-activity-expand"
      @before-enter="prepareDisclosureEnter"
      @enter="runDisclosureEnter"
      @after-enter="finishDisclosureEnter"
      @enter-cancelled="cancelDisclosureTransition"
      @before-leave="prepareDisclosureLeave"
      @leave="runDisclosureLeave"
      @after-leave="finishDisclosureLeave"
      @leave-cancelled="cancelDisclosureTransition"
    >
      <div v-if="interactive && expanded" class="ai-session-tool-activity-expanded">
        <ScrollArea class="ai-session-tool-activity-scroll" :horizontal="false" fade-top fade-bottom>
          <div ref="activityContent" class="ai-session-tool-activity-expanded-content">
            <span v-if="loading || (!contentLoaded && !error && !unavailable)">{{ t("sessions.timeline.activityLoading") }}</span>
            <span v-else-if="error" role="alert">{{ error }}</span>
            <span v-else-if="unavailable">{{ t("sessions.timeline.activityUnavailable") }}</span>
            <template v-else-if="displayNodes.length">
              <template v-for="node in displayNodes" :key="node.id">
                <article
                  v-if="node.type === 'message'"
                  class="ai-session-tool-activity-message"
                  :class="{ 'ai-session-tool-activity-message-user': node.message.type === 'user-message' }"
                >
                  <MarkdownContent :content="node.message.text" :code-tools="markdownCodeTools" />
                </article>
                <AiSessionActivityGroup v-else :activities="node.activities" :instance-id="instanceId" :session-id="sessionId" open :summary-visible="false" @add-to-conversation="$emit('addToConversation', $event)" />
              </template>
            </template>
            <span v-else>{{ t("sessions.timeline.noActivities") }}</span>
          </div>
        </ScrollArea>
      </div>
    </Transition>
  </section>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { ChevronDown, ListTree, LoaderCircle } from "@lucide/vue";
import type { AiSessionTimelineActivity } from "@task-handoff/protocol/ai-sessions";
import type { AiSessionLifecycle, AiSessionPhase, AiSessionTool } from "../../api/types";
import MarkdownContent from "@task-handoff/web-theme/MarkdownContent.vue";
import { ScrollArea } from "../ui/scroll-area";
import { aiSessionActivityText } from "./aiSessionActivityText";
import AiSessionActivityGroup from "./AiSessionActivityGroup.vue";
import type { TimelineTurnNode } from "./timelineActivities";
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

const props = withDefaults(defineProps<{
  currentTool?: AiSessionTool;
  phase?: AiSessionPhase;
  status?: AiSessionLifecycle;
  summary?: string;
  toolCallsSinceLastMessage?: number;
  tone?: "detail" | "board";
  activities?: AiSessionTimelineActivity[];
  instanceId?: string;
  sessionId?: string;
  nodes?: TimelineTurnNode[];
  error?: string;
  interactive?: boolean;
  loading?: boolean;
  contentLoaded?: boolean;
  unavailable?: boolean;
  deferRestoredExpansion?: boolean;
}>(), {
  currentTool: undefined,
  phase: "unknown",
  status: "idle",
  summary: undefined,
  toolCallsSinceLastMessage: 0,
  tone: "detail",
  activities: () => [],
  nodes: () => [],
  error: "",
  interactive: false,
  loading: false,
  contentLoaded: true,
  unavailable: false,
  deferRestoredExpansion: false,
});
const emit = defineEmits<{ addToConversation: [content: string]; load: [] }>();
const { t } = useI18n();
const markdownCodeTools = computed(() => ({
  copiedLabel: t("sessions.markdown.copied"),
  copyLabel: t("sessions.markdown.copy"),
  plainTextLabel: t("sessions.markdown.plainText"),
}));
const displayNodes = computed<TimelineTurnNode[]>(() => props.nodes.length
  ? props.nodes
  : props.activities.length
    ? [{ id: `activities:${props.activities[0].id}`, type: "activities", activities: props.activities }]
    : []);

const activityContent = ref<HTMLElement>();
const latestItemId = computed(() => {
  const last = displayNodes.value.at(-1);
  return last?.type === "activities" ? last.activities.at(-1)?.id : last?.id;
});
watch([activityContent, latestItemId], async ([content], [previousContent]) => {
  const viewport = content?.closest<HTMLElement>("[data-task-handoff-scroll-viewport]");
  if (!viewport) return;
  if (content === previousContent && viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop > 2) return;
  await nextTick();
  viewport.scrollTop = viewport.scrollHeight;
});

const count = computed(() => Math.max(0, props.toolCallsSinceLastMessage));
const visible = computed(() => props.status === "running" || props.status === "waiting");
const TOOL_ACTIVITY_EXPANDED_STORAGE_KEY = "task-handoff.control-plane.ai-session-tool-activity-expanded";
const RESTORED_EXPANSION_DELAY_MS = 200;

function readExpandedPreference() {
  try {
    return typeof window !== "undefined"
      && window.localStorage.getItem(TOOL_ACTIVITY_EXPANDED_STORAGE_KEY) === "true";
  } catch {
    return false;
  }
}

function persistExpandedPreference(value: boolean) {
  try {
    if (typeof window !== "undefined") {
      window.localStorage.setItem(TOOL_ACTIVITY_EXPANDED_STORAGE_KEY, String(value));
    }
  } catch {
    // The disclosure still works when storage is unavailable.
  }
}

const restoredExpanded = props.interactive && readExpandedPreference();
const expanded = ref(restoredExpanded && !props.deferRestoredExpansion && (props.contentLoaded || props.unavailable));
const expandPending = ref(restoredExpanded && !expanded.value);
const restoredExpansionPending = ref(restoredExpanded && props.deferRestoredExpansion);
const triggerElement = ref<HTMLElement>();
const shimmerDuration = ref(2.2);
const shimmerSweepStop = ref("50%");
const activityTextEl = ref<HTMLElement>();
let resizeObserver: ResizeObserver | undefined;
let restoredExpansionTimer: ReturnType<typeof setTimeout> | undefined;

function updateShimmerDuration() {
  const width = activityTextEl.value?.clientWidth || 0;
  if (!width) return;
  const sweepSeconds = (width + 144) / 200;
  const totalSeconds = sweepSeconds + 1.5;
  shimmerDuration.value = totalSeconds;
  shimmerSweepStop.value = `${(sweepSeconds / totalSeconds) * 100}%`;
}

watch(activityTextEl, (element) => {
  resizeObserver?.disconnect();
  resizeObserver = undefined;
  if (!element) return;
  updateShimmerDuration();
  if (typeof ResizeObserver !== "undefined") {
    resizeObserver = new ResizeObserver(updateShimmerDuration);
    resizeObserver.observe(element);
  }
}, { flush: "post" });

function clearRestoredExpansionTimer() {
  if (restoredExpansionTimer === undefined) return;
  clearTimeout(restoredExpansionTimer);
  restoredExpansionTimer = undefined;
}

function disclosureTrigger() {
  return triggerElement.value || activityTextEl.value;
}

function expandPendingActivity() {
  if (!expandPending.value || (!props.contentLoaded && !props.unavailable)) return;
  const trigger = disclosureTrigger();
  if (trigger) beginDisclosureTransition(trigger);
  expanded.value = true;
  expandPending.value = false;
  restoredExpansionPending.value = false;
}

function scheduleRestoredExpansion() {
  if (!restoredExpansionPending.value || restoredExpansionTimer !== undefined) return;
  restoredExpansionTimer = setTimeout(() => {
    restoredExpansionTimer = undefined;
    if (!expandPending.value) return;
    if (props.contentLoaded || props.unavailable) {
      expandPendingActivity();
      return;
    }
    if (!props.loading && !props.error) emit("load");
  }, RESTORED_EXPANSION_DELAY_MS);
}

onBeforeUnmount(() => {
  resizeObserver?.disconnect();
  clearRestoredExpansionTimer();
});
onMounted(() => {
  if (!expandPending.value) return;
  if (!props.contentLoaded && !props.unavailable && !props.loading && !props.error) emit("load");
  scheduleRestoredExpansion();
});
const loadFailed = computed(() => Boolean(props.error) && !props.contentLoaded && !props.loading && !props.unavailable);
const awaitingContent = computed(() => expandPending.value && !loadFailed.value);
watch(() => [props.contentLoaded, props.loading, props.error, props.unavailable] as const, () => {
  if (!expandPending.value || (!props.contentLoaded && !props.unavailable)) return;
  if (restoredExpansionTimer !== undefined) return;
  expandPendingActivity();
});
function toggleExpanded(event: MouseEvent) {
  const trigger = event.currentTarget as HTMLElement;
  triggerElement.value = trigger;
  if (expanded.value) {
    beginDisclosureTransition(trigger);
    expanded.value = false;
    persistExpandedPreference(false);
    return;
  }
  const forcingRestoredExpansion = restoredExpansionPending.value;
  if (forcingRestoredExpansion) {
    restoredExpansionPending.value = false;
    clearRestoredExpansionTimer();
  }
  if (expandPending.value && !forcingRestoredExpansion) {
    if (loadFailed.value) emit("load");
    else {
      expandPending.value = false;
      persistExpandedPreference(false);
    }
    return;
  }
  if (props.contentLoaded || props.unavailable) {
    beginDisclosureTransition(trigger);
    expanded.value = true;
    expandPending.value = false;
    persistExpandedPreference(true);
    return;
  }
  expandPending.value = true;
  persistExpandedPreference(true);
  if (!props.loading) emit("load");
}
const statusText = computed(() => {
  return aiSessionActivityText({
    currentTool: props.currentTool,
    phase: props.phase,
    status: props.status,
    summary: props.summary,
    toolCallsSinceLastMessage: count.value,
  }, t);
});
</script>

<style scoped>
.ai-session-tool-activity {
  --tool-activity-color: var(--text-muted);
  --tool-activity-highlight: var(--text-strong);
  display: flex;
  align-items: center;
  min-width: 0;
  flex-wrap: wrap;
}

.ai-session-tool-activity > span,
.ai-session-tool-activity-trigger > span {
  position: relative;
  display: block;
  width: fit-content;
  max-width: 100%;
  min-width: 0;
  overflow: hidden;
  color: var(--text-muted);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ai-session-tool-activity-trigger {
  display: flex;
  align-items: center;
  gap: 5px;
  min-width: 0;
  padding: 0;
  border: 0;
  background: transparent;
  color: inherit;
  font: inherit;
  font-weight: 400;
  line-height: 1.45;
  cursor: pointer;
  text-align: left;
}
.ai-session-tool-activity-trigger > span { font-weight: 400; }
.ai-session-tool-activity-trigger > svg { flex: 0 0 auto; color: var(--text-muted); transition: transform 120ms ease; }
.ai-session-tool-activity-trigger > .ai-session-tool-activity-chevron { transform: rotate(-90deg); }
.ai-session-tool-activity-trigger > .ai-session-tool-activity-chevron.open { transform: none; }
.ai-session-tool-activity-loading-icon { animation: tool-activity-spin 800ms linear infinite; }
.ai-session-tool-activity-error {
  flex: 0 0 100%;
  color: var(--text-muted);
  font-size: 12px;
  line-height: 1.45;
}
.ai-session-tool-activity-expanded {
  --tool-activity-gap: 6px;
  --tool-activity-line-height: 1.45;
  flex: 0 0 100%;
  min-width: 0;
  transition: height 180ms ease, opacity 180ms ease;
  will-change: height;
}
.ai-session-tool-activity-scroll > :deep([data-task-handoff-scroll-viewport]) {
  --activity-step: calc(1lh + var(--tool-activity-gap));
  --activity-peek: 18px;
  line-height: var(--tool-activity-line-height);
  max-height: min(228px, 35dvh);
  @supports (max-height: round(down, 100px, 1lh)) {
    --full-rows-limit: min(35dvh - var(--activity-peek), 8 * var(--activity-step));
    max-height: calc(round(down, var(--full-rows-limit), var(--activity-step)) + var(--activity-peek));
  }
}
.ai-session-tool-activity-expanded-content {
  display: grid;
  gap: var(--tool-activity-gap);
  min-width: 0;
  padding-top: var(--tool-activity-gap);
  padding-inline-end: var(--scrollbar-track-size);
}
.tool-activity-expand-enter-active,
.tool-activity-expand-leave-active { overflow: hidden; }
.tool-activity-expand-enter-from,
.tool-activity-expand-leave-to { opacity: 0; }
.ai-session-tool-activity-expanded-content > span { color: var(--text-muted); font-size: 12px; }
.ai-session-tool-activity-message { min-width: 0; color: var(--text); font-size: 14px; line-height: 1.55; }
.ai-session-tool-activity-message-user {
  justify-self: end;
  margin-left: auto;
  width: fit-content;
  max-width: min(78%, 620px);
  border-radius: 14px;
  background: var(--ai-session-user-message-bg, var(--surface-hover));
  padding: 12px 14px;
}
.ai-session-tool-activity-message :deep(.markdown-content),
.ai-session-tool-activity-message :deep(.markdown-content > *) { max-width: 100%; overflow-wrap: anywhere; }

.ai-session-tool-activity-detail {
  font-size: 14px;
  padding: 0;
}

.ai-session-tool-activity-board {
  --tool-activity-color: var(--ai-board-muted);
  --tool-activity-highlight: var(--ai-board-title);
  font-size: 14px;
  margin-top: -12px;
  padding: 0;
}

.ai-session-tool-activity-board > span {
  color: var(--ai-board-muted);
}

.ai-session-tool-activity-running > span::after,
.ai-session-tool-activity-running .ai-session-tool-activity-trigger > span::after {
  position: absolute;
  inset: 0;
  color: var(--tool-activity-highlight);
  content: attr(data-status-text);
  pointer-events: none;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  mask-image: linear-gradient(90deg, transparent, #000 50%, transparent);
  mask-position: -72px 0;
  mask-repeat: no-repeat;
  mask-size: 72px 100%;
  animation: tool-activity-shimmer var(--tool-activity-duration, 2.2s) infinite;
  animation-timing-function: linear(0, 1 var(--tool-activity-sweep-stop, 50%), 1);
  -webkit-mask-image: linear-gradient(90deg, transparent, #000 50%, transparent);
  -webkit-mask-position: -72px 0;
  -webkit-mask-repeat: no-repeat;
  -webkit-mask-size: 72px 100%;
}

@keyframes tool-activity-shimmer {
  from {
    mask-position: -72px 0;
    -webkit-mask-position: -72px 0;
  }

  to {
    mask-position: calc(100% + 72px) 0;
    -webkit-mask-position: calc(100% + 72px) 0;
  }
}

@keyframes tool-activity-spin { to { transform: rotate(360deg); } }

@media (prefers-reduced-motion: reduce) {
  .ai-session-tool-activity-expanded { transition-duration: 0ms; }
  .ai-session-tool-activity-running > span::after {
    animation: none;
    content: none;
  }

  .ai-session-tool-activity-running > span {
    color: var(--tool-activity-color);
  }
}
</style>

<template>
  <section class="ai-session-activity-group">
    <button v-if="summaryAvailable" type="button" class="ai-session-activity-group-summary" :aria-expanded="groupOpen" @click="toggleGroup">
      <ListTree class="ai-session-activity-group-icon" :size="15" aria-hidden="true" />
      <span>{{ summaryLabel }}</span>
      <small v-if="latest">{{ activityLabel(latest) }}</small>
      <ChevronDown class="ai-session-activity-group-chevron" :size="15" aria-hidden="true" />
    </button>
    <Transition
      name="activity-disclosure"
      @before-enter="prepareDisclosureEnter"
      @enter="runDisclosureEnter"
      @after-enter="finishDisclosureEnter"
      @enter-cancelled="cancelDisclosureTransition"
      @before-leave="prepareDisclosureLeave"
      @leave="runDisclosureLeave"
      @after-leave="finishDisclosureLeave"
      @leave-cancelled="cancelDisclosureTransition"
    >
      <div v-if="groupVisible" class="ai-session-activity-list">
        <div class="ai-session-activity-list-content">
          <div
            v-for="activity in activities"
            :key="activity.id"
            class="ai-session-activity-item"
            :data-status="activity.status"
          >
            <AiSessionToolImagePreview v-if="toolImageUrl(activity)" :key="toolImageUrl(activity)" :url="toolImageUrl(activity)!" :name="runtimePathBasename(activity.paths![0])" v-slot="{ openPreview }">
              <button type="button" class="ai-session-activity-item-head ai-session-activity-image-trigger" aria-haspopup="dialog" @click="openPreview">
                <ImageIcon class="ai-session-activity-kind-icon" :size="15" aria-hidden="true" />
                <span class="ai-session-activity-title">{{ activityLabel(activity) }}</span>
                <span class="ai-session-activity-summary">{{ activitySummary(activity) }}</span>
              </button>
            </AiSessionToolImagePreview>
            <button v-else-if="hasDetails(activity)" type="button" class="ai-session-activity-item-head" :aria-expanded="activityOpen(activity)" @click="toggleActivity(activity.id, $event)">
              <ChevronRight v-if="!activityIcon(activity)" class="ai-session-activity-disclosure-icon" :size="15" aria-hidden="true" />
              <component :is="activityIcon(activity)" v-else class="ai-session-activity-kind-icon" :size="15" aria-hidden="true" />
              <span class="ai-session-activity-title">{{ activityLabel(activity) }}</span>
              <span v-if="activitySummary(activity)" class="ai-session-activity-summary" :title="activityHoverText(activity)">{{ activitySummary(activity) }}</span>
              <AiSessionDiffCounts v-if="fileSummary(activity)?.totals" :counts="fileSummary(activity)!.totals!" :partial="fileSummary(activity)?.partial" />
              <span v-if="activity.outputTruncated && activity.activityKind === 'reasoning'" class="ai-session-activity-truncated">{{ t("sessions.timeline.outputTruncated") }}</span>
              <small v-if="!isCommandActivity(activity) && visibleStatus(activity.status)">{{ statusLabel(activity.status!) }}</small>
              <ChevronRight v-if="activityIcon(activity)" class="ai-session-activity-disclosure-trailing" :size="15" aria-hidden="true" />
            </button>
            <div v-else class="ai-session-activity-item-head">
              <component :is="activityIcon(activity)" v-if="activityIcon(activity)" class="ai-session-activity-kind-icon" :size="15" aria-hidden="true" />
              <span class="ai-session-activity-title">{{ activityLabel(activity) }}</span>
              <span v-if="activitySummary(activity)" class="ai-session-activity-summary" :title="activityHoverText(activity)">{{ activitySummary(activity) }}</span>
              <small v-if="!isCommandActivity(activity) && visibleStatus(activity.status)">{{ statusLabel(activity.status!) }}</small>
            </div>
            <Transition name="activity-disclosure" @before-enter="prepareDisclosureEnter" @enter="runDisclosureEnter" @after-enter="finishDisclosureEnter" @enter-cancelled="cancelDisclosureTransition" @before-leave="prepareDisclosureLeave" @leave="runDisclosureLeave" @after-leave="finishDisclosureLeave" @leave-cancelled="cancelDisclosureTransition">
              <div v-if="hasDetails(activity) && activityOpen(activity)" class="ai-session-activity-details">
                <div class="ai-session-activity-details-content">
                  <AiSessionFileChanges v-if="fileChanges(activity).length" :changes="fileChanges(activity)" />
                  <template v-else-if="activity.activityKind === 'reasoning' && activity.output">
                    <AiSessionActivityResult v-if="activity.input || activity.exitCode !== undefined" :title="activityLabel(activity)" :input="activity.input" :exit-code="activity.exitCode" />
                    <AiSessionSelectionMenu @add-to-conversation="emit('addToConversation', $event)">
                      <div><MarkdownContent :content="activity.output" :code-tools="markdownCodeTools" /></div>
                    </AiSessionSelectionMenu>
                  </template>
                  <AiSessionActivityResult v-else :title="activityLabel(activity)" :shell="isCommandActivity(activity)" :input="aiSessionActivityDetailInput(activity)" :output="activity.output" :output-truncated="activity.activityKind !== 'fileChange' && activity.outputTruncated" :exit-code="activity.exitCode" />
                  <span v-if="activity.activityKind === 'fileChange' && activity.outputTruncated" class="ai-session-activity-truncated">{{ t("sessions.timeline.outputTruncated") }}</span>
                </div>
              </div>
            </Transition>
          </div>
        </div>
      </div>
    </Transition>
  </section>
</template>

<script setup lang="ts">
import { computed, ref, watch, type Component } from "vue";
import { useI18n } from "vue-i18n";
import MarkdownContent from "@task-handoff/web-theme/MarkdownContent.vue";
import {
  Bot,
  BookOpen,
  Brain,
  ChevronDown,
  ChevronRight,
  CircleHelp,
  ClipboardCheck,
  Clock3,
  FilePenLine,
  FileSearch,
  FolderOpen,
  Image as ImageIcon,
  ListTree,
  ListTodo,
  Minimize2,
  Download,
  Plug,
  Search,
  Sparkles,
  SquareTerminal,
  Users,
  Wrench,
} from "@lucide/vue";
import type { AiSessionTimelineActivity } from "@task-handoff/protocol/ai-sessions";
import { aiSessionActivityDetailInput, aiSessionFileChangeSummary, localizedAiSessionActivityTitle } from "@task-handoff/control-plane-client";
import AiSessionSelectionMenu from "./AiSessionSelectionMenu.vue";
import AiSessionActivityResult from "./AiSessionActivityResult.vue";
import AiSessionFileChanges from "./AiSessionFileChanges.vue";
import AiSessionDiffCounts from "./AiSessionDiffCounts.vue";
import AiSessionToolImagePreview from "./AiSessionToolImagePreview.vue";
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

const activityIcons: Record<string, Component> = {
  reasoning: Brain,
  plan: ListTodo,
  hookPrompt: CircleHelp,
  commandExecution: SquareTerminal,
  fileChange: FilePenLine,
  mcpToolCall: Plug,
  dynamicToolCall: Wrench,
  collabAgentToolCall: Users,
  subAgentActivity: Bot,
  webSearch: Search,
  imageView: ImageIcon,
  sleep: Clock3,
  imageGeneration: Sparkles,
  enteredReviewMode: ClipboardCheck,
  exitedReviewMode: ClipboardCheck,
  contextCompaction: Minimize2,
  fileRead: BookOpen,
  fileSearch: FileSearch,
  fileList: FolderOpen,
  explore: Search,
  webFetch: Download,
  todoUpdate: ListTodo,
  userQuestion: CircleHelp,
  skillLoad: Brain,
  exitedPlanMode: ClipboardCheck,
};

const props = withDefaults(defineProps<{
  activities: AiSessionTimelineActivity[];
  instanceId?: string;
  sessionId?: string;
  open?: boolean;
  summaryVisible?: boolean;
}>(), { open: false, summaryVisible: true });
const emit = defineEmits<{ "update:open": [open: boolean]; addToConversation: [content: string] }>();
const { t } = useI18n();
const markdownCodeTools = computed(() => ({
  copiedLabel: t("sessions.markdown.copied"),
  copyLabel: t("sessions.markdown.copy"),
  plainTextLabel: t("sessions.markdown.plainText"),
}));
const latest = computed(() => props.activities.at(-1));
const summaryLabel = computed(() => t("sessions.timeline.activityCount", { count: props.activities.length }));
const summaryAvailable = computed(() => props.summaryVisible && props.activities.length > 1);
const fileSummaries = computed(() => new Map(props.activities
  .filter((activity) => activity.activityKind === "fileChange")
  .map((activity) => [activity.id, aiSessionFileChangeSummary(activity)])));
const groupOpen = ref(props.summaryVisible ? props.open : true);
const groupVisible = computed(() => !summaryAvailable.value || groupOpen.value);
const openActivities = ref(new Set<string>());
watch(() => props.open, (value) => { if (props.summaryVisible) groupOpen.value = value; });
function toggleGroup(event: MouseEvent) { beginDisclosureTransition(event.currentTarget as Element); groupOpen.value = !groupOpen.value; emit("update:open", groupOpen.value); }
function activityOpen(activity: AiSessionTimelineActivity) { return openActivities.value.has(activity.id); }
function toggleActivity(id: string, event: MouseEvent) { beginDisclosureTransition(event.currentTarget as Element); const next = new Set(openActivities.value); next.has(id) ? next.delete(id) : next.add(id); openActivities.value = next; }
function hasDetails(activity: AiSessionTimelineActivity) {
  return Boolean(aiSessionActivityDetailInput(activity) || activity.output || activity.exitCode !== undefined);
}
function toolImageUrl(activity: AiSessionTimelineActivity) {
  const { instanceId, sessionId } = props;
  if (!instanceId || !sessionId || activity.activityKind !== "imageView" || !activity.paths?.[0]
    || activity.status === "running" || activity.status === "failed") return;
  return `/api/controlled-instances/${encodeURIComponent(instanceId)}/ai-sessions/${encodeURIComponent(sessionId)}/turns/${encodeURIComponent(activity.turnId)}/tool-activity/${encodeURIComponent(activity.id)}/image`;
}
function fileSummary(activity: AiSessionTimelineActivity) { return fileSummaries.value.get(activity.id); }
function fileChanges(activity: AiSessionTimelineActivity) { return fileSummary(activity)?.changes ?? []; }
function statusLabel(status: NonNullable<AiSessionTimelineActivity["status"]>) {
  return t(`sessions.timeline.status.${status}`);
}
function visibleStatus(status: AiSessionTimelineActivity["status"]) {
  return status === "running" || status === "failed";
}
function isCommandActivity(activity: AiSessionTimelineActivity) {
  return activity.activityKind === "commandExecution";
}
function activityIcon(activity: AiSessionTimelineActivity) {
  return activityIcons[activity.activityKind];
}
function activityLabel(activity: AiSessionTimelineActivity) {
  if (!isCommandActivity(activity)) return localizedAiSessionActivityTitle(activity, t);
  return t(`sessions.timeline.commandStatus.${activity.status || "unknown"}`);
}
function activitySummary(activity: AiSessionTimelineActivity) {
  if (isCommandActivity(activity)) return activity.input?.trim() || "";
  if (activity.activityKind === "fileChange" && activity.paths?.length) {
    return activity.paths.map(runtimePathBasename).join(", ");
  }
  return activity.summary || activity.paths?.join(", ") || "";
}
function activityHoverText(activity: AiSessionTimelineActivity) {
  if (isCommandActivity(activity)) return activity.input?.trim() || undefined;
  return activity.activityKind === "fileChange" && activity.paths?.length
    ? activity.paths.join("\n")
    : undefined;
}
function runtimePathBasename(path: string) {
  return path.replace(/[\\/]+$/, "").split(/[\\/]/).at(-1) || path;
}
</script>

<style scoped>
.ai-session-activity-group {
  --ai-session-activity-gap: var(--tool-activity-gap, 6px);
  display: grid;
  gap: var(--ai-session-activity-gap);
  min-width: 0;
  color: var(--text-muted);
}
.ai-session-activity-group-summary {
  display: flex;
  align-items: center;
  gap: 5px;
  width: fit-content;
  max-width: 100%;
  cursor: pointer;
  list-style: none;
  user-select: none;
  border: 0;
  padding: 0;
  background: transparent;
  color: inherit;
  font: inherit;
  font-size: 14px;
  text-align: left;
}
.ai-session-activity-group-summary svg {
  flex: 0 0 auto;
  transition: transform 120ms ease;
}
.ai-session-activity-group-summary[aria-expanded="false"] .ai-session-activity-group-chevron { transform: rotate(-90deg); }
.ai-session-activity-group-summary span {
  color: var(--text-muted);
  font-weight: 400;
}
.ai-session-activity-group-summary small {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  font-size: inherit;
  line-height: inherit;
  white-space: nowrap;
}
.ai-session-activity-group-summary small::before { content: "\00b7"; margin-right: 5px; }
.ai-session-activity-list {
  min-width: 0;
}
.ai-session-activity-list-content {
  display: grid;
  gap: var(--ai-session-activity-gap);
}
.ai-session-activity-item {
  display: grid;
  gap: 0;
  min-width: 0;
}
.ai-session-activity-item-head {
  display: flex;
  align-items: baseline;
  gap: 5px;
  min-width: 0;
  color: var(--text-muted);
  font-size: 14px;
  line-height: var(--tool-activity-line-height, 1.45);
  list-style: none;
  white-space: nowrap;
}
.ai-session-activity-item > button {
  cursor: pointer;
  user-select: none;
  border: 0;
  padding: 0;
  background: transparent;
  font-family: inherit;
  text-align: left;
}
.ai-session-activity-item > .ai-session-activity-image-trigger { width: fit-content; max-width: 100%; cursor: zoom-in; }
.ai-session-activity-image-trigger:is(:hover, :focus-visible) > .ai-session-activity-summary { color: var(--text); text-decoration: underline; }
.ai-session-activity-item-head > svg {
  flex: 0 0 auto;
  align-self: center;
  transition: transform 120ms ease;
}
.ai-session-activity-item-head > .ai-session-activity-kind-icon {
  color: var(--text-muted);
  transition: none;
}
.ai-session-activity-item > button[aria-expanded="true"] > .ai-session-activity-disclosure-icon { transform: rotate(90deg); }
.ai-session-activity-item-head > .ai-session-activity-title {
  flex: 0 0 auto;
  color: var(--text-muted);
  font-size: inherit;
  font-weight: 400;
}
.ai-session-activity-item-head > .ai-session-activity-summary {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.ai-session-activity-item-head > .ai-session-activity-disclosure-trailing { flex: 0 0 auto; margin-left: auto; transition: transform 120ms ease; }
.ai-session-activity-item-head small + .ai-session-activity-disclosure-trailing { margin-left: 0; }
.ai-session-activity-item-head[aria-expanded="true"] > .ai-session-activity-disclosure-trailing { transform: rotate(90deg); }
.ai-session-activity-item-head > .ai-session-activity-summary::before { content: "\00b7"; margin-right: 5px; }
.ai-session-activity-truncated { color: color-mix(in srgb, var(--status-warning) 74%, var(--text)); font-size: 12px; white-space: normal; }
.ai-session-activity-details-content > .ai-session-activity-truncated { justify-self: center; padding: 4px 0; }
.ai-session-activity-item-head small {
  flex: 0 0 auto;
  margin-left: auto;
  font-size: inherit;
}
.ai-session-activity-item[data-status="failed"] .ai-session-activity-item-head small { color: var(--status-danger); }
.ai-session-activity-item[data-status="failed"] .ai-session-activity-kind-icon,
.ai-session-activity-item[data-status="failed"] .ai-session-activity-title { color: var(--status-danger); }
.ai-session-activity-details {
  min-width: 0;
}
.ai-session-activity-details-content {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 4px;
  padding-top: 9px;
  background-image: linear-gradient(var(--line-subtle), var(--line-subtle));
  background-repeat: no-repeat;
  background-position: 0 4px;
  background-size: 100% 1px;
}
.ai-session-activity-details :deep(.markdown-content) {
  font-size: 14px;
  line-height: 1.55;
  -webkit-user-select: text;
  user-select: text;
}
.ai-session-activity-details :deep(.markdown-content > :first-child) { margin-top: 0; }
.ai-session-activity-details :deep(.markdown-content > :last-child) { margin-bottom: 0; }
.activity-disclosure-enter-active,
.activity-disclosure-leave-active { overflow: hidden; transition: height 180ms ease, opacity 180ms ease; will-change: height; }
.activity-disclosure-enter-from,
.activity-disclosure-leave-to { opacity: 0; }
@media (prefers-reduced-motion: reduce) {
  .activity-disclosure-enter-active,
  .activity-disclosure-leave-active { transition-duration: 0ms; }
}
</style>

<template>
  <div class="story-automations">
    <div class="story-automations-heading">
      <div><h3>{{ t("stories.automation.title") }}</h3><span>{{ automations.length }}</span></div>
      <Button variant="ghost" size="icon-sm" :disabled="disabled" :aria-label="t('stories.automation.add')" :title="t('stories.automation.add')" @click="openCreate"><Plus :size="16" /></Button>
    </div>
    <div v-if="loading" class="story-automation-state" role="status"><LoaderCircle class="story-automation-spin" :size="14" /> {{ t("stories.automation.loading") }}</div>
    <div v-else-if="error" class="story-automation-state story-automation-error" role="alert">{{ error }}</div>
    <div v-else-if="!automations.length" class="story-automation-state story-automation-empty-state">
      <span>{{ t("stories.automation.empty") }}</span>
      <Button variant="link" size="sm" :disabled="disabled" @click="openCreate">{{ t("stories.automation.add") }}</Button>
    </div>
    <div v-for="entry in automations" :key="entry.automation.id" class="story-automation-row" :data-automation-id="entry.automation.id" tabindex="-1">
      <CalendarClock :size="15" />
      <div class="story-automation-copy">
        <div class="story-automation-primary">
          <span>{{ scheduleLabel(entry.automation.schedule) }}</span>
          <small>{{ t(`stories.automation.status.${entry.effectiveStatus}`) }}<template v-if="entry.nextRunAt"> · {{ formatTime(entry.nextRunAt) }}</template></small>
        </div>
        <div class="story-automation-meta">
          <small class="story-automation-action">{{ actionTitle(entry.automation.actionId) }}</small>
          <span aria-hidden="true">·</span>
          <Popover>
            <PopoverTrigger as-child>
              <button type="button" class="story-automation-history-trigger" :aria-label="t('stories.automation.historyCount', { count: entry.recentRuns.length })">
                <History :size="13" aria-hidden="true" />
                <span>{{ t("stories.automation.historyCount", { count: entry.recentRuns.length }) }}</span>
                <ChevronDown :size="13" aria-hidden="true" />
              </button>
            </PopoverTrigger>
            <PopoverContent class="story-automation-history-popover p-0" align="start" :collision-padding="12" :side-offset="6">
              <header class="story-automation-history-head">
                <strong>{{ t("stories.automation.history") }}</strong>
                <span>{{ t("stories.automation.historyCount", { count: entry.recentRuns.length }) }}</span>
              </header>
              <ScrollArea v-if="entry.recentRuns.length" class="story-automation-history-scroll" :horizontal="false">
                <div class="story-automation-history-list">
                  <div v-for="runEntry in entry.recentRuns" :key="runEntry.id" class="story-automation-history-row">
                    <span>{{ t(`stories.automation.runStatus.${runEntry.status}`) }}</span>
                    <time>{{ formatTime(runEntry.queuedAt) }}</time>
                    <TooltipProvider v-if="runEntry.aiSessionId" :delay-duration="120">
                      <Tooltip>
                        <TooltipTrigger as-child>
                          <Button variant="ghost" size="icon-sm" :disabled="!automationSessionExists(runEntry)" :aria-label="t(automationSessionExists(runEntry) ? 'stories.automation.openRunSession' : 'stories.automation.sessionUnavailable')" @click="emit('open-session', runEntry.targetInstanceId, runEntry.aiSessionId)"><ExternalLink :size="12" /></Button>
                        </TooltipTrigger>
                        <TooltipContent side="bottom" :side-offset="8">{{ t(automationSessionExists(runEntry) ? 'stories.automation.openRunSession' : 'stories.automation.sessionUnavailable') }}</TooltipContent>
                      </Tooltip>
                    </TooltipProvider>
                  </div>
                </div>
              </ScrollArea>
              <p v-else class="story-automation-history-empty">{{ t("stories.automation.historyEmpty") }}</p>
            </PopoverContent>
          </Popover>
        </div>
        <small v-if="entry.blockedReason || entry.lastRun?.error" class="story-automation-error">{{ automationErrorText(entry) }}</small>
      </div>
      <TooltipProvider :delay-duration="120">
        <div class="story-automation-actions">
          <Tooltip>
            <TooltipTrigger as-child><Button variant="ghost" size="icon-sm" :disabled="busyId === entry.automation.id" :aria-label="t('stories.automation.run')" @click="run(entry)"><Play :size="13" /></Button></TooltipTrigger>
            <TooltipContent side="bottom" :side-offset="8">{{ t("stories.automation.run") }}</TooltipContent>
          </Tooltip>
          <Tooltip>
            <TooltipTrigger as-child><Button variant="ghost" size="icon-sm" :disabled="busyId === entry.automation.id" :aria-label="t(entry.automation.enabled ? 'stories.automation.disable' : 'stories.automation.enable')" @click="toggle(entry)"><Pause v-if="entry.automation.enabled" :size="13" /><Power v-else :size="13" /></Button></TooltipTrigger>
            <TooltipContent side="bottom" :side-offset="8">{{ t(entry.automation.enabled ? "stories.automation.disable" : "stories.automation.enable") }}</TooltipContent>
          </Tooltip>
          <Tooltip>
            <TooltipTrigger as-child><Button variant="ghost" size="icon-sm" :disabled="busyId === entry.automation.id" :aria-label="t('common.actions.edit')" @click="openEdit(entry)"><Pencil :size="13" /></Button></TooltipTrigger>
            <TooltipContent side="bottom" :side-offset="8">{{ t("common.actions.edit") }}</TooltipContent>
          </Tooltip>
          <Tooltip>
            <TooltipTrigger as-child><Button variant="ghost" size="icon-sm" :disabled="busyId === entry.automation.id" :aria-label="t('common.actions.delete')" @click="remove(entry)"><Trash2 :size="13" /></Button></TooltipTrigger>
            <TooltipContent side="bottom" :side-offset="8">{{ t("common.actions.delete") }}</TooltipContent>
          </Tooltip>
        </div>
      </TooltipProvider>
    </div>
  </div>

  <Dialog v-model:open="editorOpen">
    <DialogContent class="story-automation-dialog" :class="{ 'story-automation-dialog-with-action': !editingId && actionMode === 'new' }">
      <DialogHeader class="story-automation-dialog-header space-y-0" :class="{ 'story-automation-dialog-header-create': !editingId }">
        <div class="story-automation-dialog-heading">
          <DialogTitle>{{ t(editingId ? "stories.automation.edit" : "stories.automation.add") }}</DialogTitle>
          <DialogDescription>{{ !editingId && actionMode === "new" ? t("stories.actionEditor.description") : selectedAction?.title || t("stories.automation.selectAction") }}</DialogDescription>
        </div>
        <div v-if="!editingId" class="story-automation-action-mode">
          <Tabs v-model="actionMode">
            <TabsList class="story-automation-action-tabs">
              <TabsTrigger value="existing">{{ t("stories.automation.useExistingAction") }}</TabsTrigger>
              <TabsTrigger value="new">{{ t("stories.automation.createAction") }}</TabsTrigger>
            </TabsList>
          </Tabs>
        </div>
      </DialogHeader>
      <ScrollArea class="story-automation-dialog-scroll" :horizontal="false">
      <div class="story-automation-dialog-body">
        <StoryActionEditorContent
          v-if="!editingId && actionMode === 'new'"
          ref="actionCreationPanel"
          v-model:mode="newActionMode"
          v-model:target-instance-id="newActionTargetId"
          v-model:title="newActionTitle"
          :initial-preset="initialPreset"
          initial-prompt=""
          :instances="instances"
          :node-local-folders-by-node-id="nodeLocalFoldersByNodeId"
          :revision="actionEditorRevision"
          :submitting="saving"
          :workspace-locked="workspaceLocked"
          @submit="saveWithNewAction"
          @update:submit-ready="actionSubmitReady = $event"
        />
        <div class="story-automation-fields">
          <label v-if="!editingId && actionMode === 'existing'">{{ t("stories.automation.action") }}<ControlPlaneSelect v-model="selectedActionId" :placeholder="t('stories.automation.selectAction')"><ControlPlaneSelectItem v-for="candidate in schedulableActions" :key="candidate.id" :value="candidate.id">{{ candidate.title }}</ControlPlaneSelectItem></ControlPlaneSelect></label>
        <fieldset class="story-automation-schedule">
          <legend>{{ t("stories.automation.scheduleKind") }}</legend>
          <ToggleGroup type="single" :model-value="scheduleKind" class="story-automation-schedule-kinds" @update:model-value="setScheduleKind">
            <ToggleGroupItem value="interval">{{ t("stories.automation.interval") }}</ToggleGroupItem>
            <ToggleGroupItem value="daily">{{ t("stories.automation.daily") }}</ToggleGroupItem>
            <ToggleGroupItem value="weekly">{{ t("stories.automation.weekly") }}</ToggleGroupItem>
            <ToggleGroupItem value="monthly">{{ t("stories.automation.monthly") }}</ToggleGroupItem>
          </ToggleGroup>
          <div v-if="scheduleKind === 'interval'" class="story-automation-schedule-sentence story-automation-interval-sentence">
            <span>{{ t("stories.automation.intervalEvery") }}</span>
            <Input v-model.number="intervalValue" type="number" min="1" step="1" inputmode="numeric" :aria-label="t('stories.automation.intervalEvery')" />
            <ControlPlaneSelect v-model="intervalUnit" :aria-label="t('stories.automation.intervalUnit')">
              <ControlPlaneSelectItem value="minute">{{ t("stories.automation.unitMinute") }}</ControlPlaneSelectItem>
              <ControlPlaneSelectItem value="hour">{{ t("stories.automation.unitHour") }}</ControlPlaneSelectItem>
              <ControlPlaneSelectItem value="day">{{ t("stories.automation.unitDay") }}</ControlPlaneSelectItem>
              <ControlPlaneSelectItem value="week">{{ t("stories.automation.unitWeek") }}</ControlPlaneSelectItem>
            </ControlPlaneSelect>
            <span>{{ t("stories.automation.intervalRunOnce") }}</span>
          </div>
          <template v-else>
            <div v-if="scheduleKind === 'weekly'" class="story-automation-weekday-field">
              <span>{{ t("stories.automation.weekdays") }}</span>
              <ToggleGroup type="multiple" :model-value="weekdays" class="story-automation-weekdays" @update:model-value="setWeekdays">
                <ToggleGroupItem v-for="weekday in weekdayOptions" :key="weekday.value" :value="weekday.value">{{ weekday.label }}</ToggleGroupItem>
              </ToggleGroup>
            </div>
            <div class="story-automation-timing-row" :class="{ 'story-automation-monthly-timing-row': scheduleKind === 'monthly' }">
              <div class="story-automation-schedule-sentence" :class="`story-automation-${scheduleKind}-sentence`">
                <span v-if="scheduleKind === 'daily'">{{ t("stories.automation.daily") }}</span>
                <span v-else-if="scheduleKind === 'weekly'">{{ t("stories.automation.at") }}</span>
                <template v-else>
                  <span>{{ t("stories.automation.monthly") }}</span>
                  <ControlPlaneSelect v-model="dayOfMonthOption" :aria-label="t('stories.automation.dayOfMonth')">
                    <ControlPlaneSelectItem v-for="option in dayOfMonthOptions" :key="option.value" :value="option.value">{{ option.label }}</ControlPlaneSelectItem>
                  </ControlPlaneSelect>
                </template>
                <ControlPlaneTimePicker v-model="timeOfDay" :hour-label="t('stories.automation.hour')" :minute-label="t('stories.automation.minute')" :open-label="t('stories.automation.openTimePicker')" />
              </div>
              <div class="story-automation-timezone-row">
                <span>{{ t("stories.automation.timezonePrefix") }}</span>
                <ControlPlaneTimezonePicker v-model="timezone" :empty-label="t('stories.automation.timezoneEmpty')" :label="t('stories.automation.timezone')" :options="availableTimezoneOptions" :placeholder="t('stories.automation.timezone')" :search-placeholder="t('stories.automation.timezoneSearch')" />
                <span>{{ t("stories.automation.timezoneSuffix") }}</span>
              </div>
            </div>
          </template>
        </fieldset>
        <div class="story-automation-policy-heading">{{ t("stories.automation.runPolicy") }}</div>
        <fieldset v-if="sessionModeSupported" class="story-automation-schedule">
          <legend>{{ t("stories.automation.sessionMode") }}</legend>
          <ToggleGroup type="single" :aria-label="t('stories.automation.sessionMode')" :model-value="sessionMode" class="story-automation-schedule-kinds" @update:model-value="setSessionMode">
            <ToggleGroupItem value="reuse">{{ t("stories.automation.reuseSession") }}</ToggleGroupItem>
            <ToggleGroupItem value="new">{{ t("stories.automation.newSession") }}</ToggleGroupItem>
          </ToggleGroup>
        </fieldset>
        <label>{{ t("stories.automation.whenBusy") }}<ControlPlaneSelect v-model="whenBusy"><ControlPlaneSelectItem value="skip">{{ t("stories.automation.skip") }}</ControlPlaneSelectItem><ControlPlaneSelectItem value="queue">{{ t("stories.automation.queue") }}</ControlPlaneSelectItem></ControlPlaneSelect></label>
        <label v-if="!sessionModeSupported || sessionMode === 'new'">{{ t("stories.automation.maxConcurrentRuns") }}<Input v-model.number="maxConcurrentRuns" type="number" min="1" max="20" /></label>
        <label>{{ t("stories.automation.cooldownMinutes") }}<Input v-model.number="cooldownMinutes" type="number" min="0" max="1440" /></label>
        <label class="story-automation-enabled"><Checkbox v-model="enabled" />{{ t("stories.automation.enabled") }}</label>
        <div v-if="editorError" class="story-automation-error" role="alert">{{ editorError }}</div>
        </div>
      </div>
      </ScrollArea>
      <DialogFooter><Button variant="outline" :disabled="saving" @click="editorOpen = false">{{ t("common.actions.cancel") }}</Button><Button :disabled="saving || (!editingId && actionMode === 'new' && !actionSubmitReady)" @click="save">{{ t("common.actions.save") }}</Button></DialogFooter>
    </DialogContent>
  </Dialog>
</template>

<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { isAiSessionSideChat } from "@task-handoff/protocol/ai-sessions";
import { useI18n } from "vue-i18n";
import { useQuery } from "@tanstack/vue-query";
import { CalendarClock, ChevronDown, ExternalLink, History, LoaderCircle, Pause, Pencil, Play, Plus, Power, Trash2 } from "@lucide/vue";
import { storyAutomationPolicy, type Story, type StoryAction, type StoryAutomationRun, type StoryAutomationSchedule, type StoryAutomationStatus, type StoryAutomationWithActionInput, type StorySessionPreset } from "@task-handoff/protocol/stories";
import type { InstanceWithAiSessions, NodeLocalFolder } from "../../../api/types";
import { sharedControlPlaneClient } from "../../../api/sharedClient.ts";
import { controlPlaneQueryKeys } from "../../../api/queryKeys.ts";
import { createBrowserUuid } from "../../../lib/random-id";
import { currentTimezone, timezoneOptions } from "../../../lib/timezones";
import { translateApiError } from "../../../i18n/apiError";
import { Button } from "../../../components/ui/button";
import { Checkbox } from "../../../components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "../../../components/ui/dialog";
import { Popover, PopoverContent, PopoverTrigger } from "../../../components/ui/popover";
import { ScrollArea } from "../../../components/ui/scroll-area";
import { Tabs, TabsList, TabsTrigger } from "../../../components/ui/tabs";
import { ToggleGroup, ToggleGroupItem } from "../../../components/ui/toggle-group";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "../../../components/ui/tooltip";
import Input from "../../../components/ui/input/Input.vue";
import ControlPlaneSelect from "../shared/ControlPlaneSelect.vue";
import ControlPlaneSelectItem from "../shared/ControlPlaneSelectItem.vue";
import ControlPlaneTimePicker from "../shared/ControlPlaneTimePicker.vue";
import ControlPlaneTimezonePicker from "../shared/ControlPlaneTimezonePicker.vue";
import type { AiSessionCreationPresetDraft } from "../instance-detail/AiSessionPanel.vue";
import StoryActionEditorContent from "./StoryActionEditorContent.vue";
import { isEditingAutomationMissing, storyAutomationDayOfMonthLabel } from "./storyAutomationPresentation";

type AutomationView = StoryAutomationStatus & { recentRuns: StoryAutomationRun[] };
type AutomationConfig = StoryAutomationWithActionInput["automation"];
const props = defineProps<{
  actions: StoryAction[];
  createWithAction: (payload: { action: StoryAction; config: AutomationConfig }) => Promise<void>;
  disabled?: boolean;
  initialPreset?: StorySessionPreset;
  instances: InstanceWithAiSessions[];
  nodeLocalFoldersByNodeId: Record<string, NodeLocalFolder[]>;
  sessionModeSupported: boolean;
  story: Story;
  workspaceLocked?: boolean;
}>();
const emit = defineEmits<{
  "open-session": [instanceId: string, sessionId: string];
  loaded: [entries: AutomationView[]];
}>();
const { locale, t } = useI18n();
const mutationError = ref("");
const busyId = ref("");
const editorOpen = ref(false);
const editingId = ref("");
const saving = ref(false);
const editorError = ref("");
const scheduleKind = ref<"interval" | "daily" | "weekly" | "monthly">("interval");
type IntervalUnit = "minute" | "hour" | "day" | "week";
const intervalUnitMs: Record<IntervalUnit, number> = { minute: 60_000, hour: 3_600_000, day: 86_400_000, week: 604_800_000 };
const intervalValue = ref(1);
const intervalUnit = ref<IntervalUnit>("hour");
const dayOfMonth = ref(1);
const timeOfDay = ref("09:00");
const timezone = ref(currentTimezone());
const weekdays = ref<number[]>([1]);
const whenBusy = ref<"skip" | "queue">("skip");
const sessionMode = ref<NonNullable<AutomationConfig["policy"]["sessionMode"]>>("reuse");
const maxConcurrentRuns = ref(1);
const cooldownMinutes = ref(0);
const enabled = ref(true);
const selectedActionId = ref("");
const actionMode = ref<"existing" | "new">("existing");
const actionEditorRevision = ref(0);
const actionCreationPanel = ref<InstanceType<typeof StoryActionEditorContent>>();
const actionSubmitReady = ref(false);
const newActionTitle = ref("");
const newActionTargetId = ref("");
const newActionMode = ref<StorySessionPreset["mode"] | "">("");
const weekdayOptions = [0, 1, 2, 3, 4, 5, 6].map((value) => ({ value, label: new Intl.DateTimeFormat(locale.value, { weekday: "short", timeZone: "UTC" }).format(new Date(Date.UTC(2026, 7, 2 + value))) }));
const schedulableActions = computed(() => props.actions.filter((action) => Boolean(action.targetInstanceId)));
const selectedAction = computed(() => props.actions.find((action) => action.id === selectedActionId.value));
const availableTimezoneOptions = computed(() => timezoneOptions(timezone.value));
const dayOfMonthOption = computed({
  get: () => String(dayOfMonth.value),
  set: (value: string) => { dayOfMonth.value = Number(value); },
});
const dayOfMonthOptions = computed(() => [
  ...Array.from({ length: 31 }, (_, index) => ({ value: String(index + 1), label: storyAutomationDayOfMonthLabel(index + 1, t) })),
  ...[-3, -2, -1].map((day) => ({ value: String(day), label: storyAutomationDayOfMonthLabel(day, t) })),
]);
const automationQuery = useQuery({
  queryKey: computed(() => [...controlPlaneQueryKeys.stories(props.story.ownerNodeId), props.story.id, "automations"]),
  queryFn: async () => {
    const statuses = (await sharedControlPlaneClient.stories.listAutomations(props.story.id, props.story.ownerNodeId)).automations
    return Promise.all(statuses.map(async (entry): Promise<AutomationView> => ({
      ...entry,
      recentRuns: (await sharedControlPlaneClient.stories.automationRuns(props.story.id, entry.automation.id, props.story.ownerNodeId)).runs,
    })));
  },
  retry: false,
});
const automations = computed(() => automationQuery.data.value || []);
const loading = computed(() => automationQuery.isPending.value);
const error = computed(() => mutationError.value || (automationQuery.error.value ? translateApiError(automationQuery.error.value, t, t("errors.unknown")) : ""));
watch(automations, (entries) => {
  emit("loaded", entries);
  if (isEditingAutomationMissing(editingId.value, entries)) {
    editorOpen.value = false;
    resetEditor();
  }
}, { immediate: true });

async function load() {
  await automationQuery.refetch();
}

function resetEditor() {
  actionMode.value = "existing";
  actionEditorRevision.value += 1;
  actionSubmitReady.value = false;
  newActionTitle.value = "";
  newActionTargetId.value = props.instances[0]?.id || "";
  newActionMode.value = "";
  editingId.value = "";
  scheduleKind.value = "interval";
  intervalValue.value = 1;
  intervalUnit.value = "hour";
  dayOfMonth.value = 1;
  timeOfDay.value = "09:00";
  timezone.value = currentTimezone();
  weekdays.value = [1];
  whenBusy.value = "skip";
  sessionMode.value = "reuse";
  maxConcurrentRuns.value = 1;
  cooldownMinutes.value = 0;
  enabled.value = true;
  selectedActionId.value = schedulableActions.value[0]?.id || "";
  editorError.value = "";
}
function openCreate() { resetEditor(); editorOpen.value = true; }
defineExpose({ openCreate });
function openEdit(entry: StoryAutomationStatus) {
  resetEditor();
  editingId.value = entry.automation.id;
  selectedActionId.value = entry.automation.actionId;
  const schedule = entry.automation.schedule;
  scheduleKind.value = schedule.scheduleKind;
  if (schedule.scheduleKind === "interval") setIntervalFromMilliseconds(schedule.intervalMs);
  else { timeOfDay.value = schedule.timeOfDay; timezone.value = schedule.timezone; if (schedule.scheduleKind === "weekly") weekdays.value = [...schedule.weekdays]; else if (schedule.scheduleKind === "monthly") dayOfMonth.value = schedule.dayOfMonth; }
  whenBusy.value = entry.automation.policy.whenBusy;
  sessionMode.value = entry.automation.policy.sessionMode ?? "new";
  maxConcurrentRuns.value = entry.automation.policy.maxConcurrentRuns;
  cooldownMinutes.value = (entry.automation.policy.cooldownMs || 0) / 60_000;
  enabled.value = entry.automation.enabled;
  editorOpen.value = true;
}
function setScheduleKind(value: unknown) {
  if (value === "interval" || value === "daily" || value === "weekly" || value === "monthly") scheduleKind.value = value;
}
function setSessionMode(value: unknown) {
  if (value === "reuse" || value === "new") sessionMode.value = value;
}
function setWeekdays(value: unknown) {
  if (!Array.isArray(value)) return;
  const next = value.filter((entry): entry is number => typeof entry === "number" && Number.isInteger(entry) && entry >= 0 && entry <= 6);
  if (next.length) weekdays.value = [...new Set(next)].sort();
}
function setIntervalFromMilliseconds(intervalMs: number) {
  const unit = (["week", "day", "hour", "minute"] as IntervalUnit[]).find((candidate) => intervalMs % intervalUnitMs[candidate] === 0) || "minute";
  intervalUnit.value = unit;
  intervalValue.value = intervalMs / intervalUnitMs[unit];
}
function scheduleInput(): StoryAutomationSchedule {
  if (scheduleKind.value === "interval") {
    const numericValue = Number(intervalValue.value);
    const normalizedValue = Number.isFinite(numericValue) ? Math.max(1, Math.round(numericValue)) : 1;
    return { scheduleKind: "interval", intervalMs: normalizedValue * intervalUnitMs[intervalUnit.value] };
  }
  if (scheduleKind.value === "daily") return { scheduleKind: "daily", timeOfDay: timeOfDay.value, timezone: timezone.value.trim() };
  if (scheduleKind.value === "weekly") return { scheduleKind: "weekly", weekdays: weekdays.value, timeOfDay: timeOfDay.value, timezone: timezone.value.trim() };
  const roundedDay = Math.round(dayOfMonth.value);
  const normalizedDay = roundedDay === 0 ? 1 : Math.min(31, Math.max(-3, roundedDay));
  return { scheduleKind: "monthly", dayOfMonth: normalizedDay, timeOfDay: timeOfDay.value, timezone: timezone.value.trim() };
}
function automationConfig(): AutomationConfig {
  const policy = {
    maxConcurrentRuns: maxConcurrentRuns.value,
    whenBusy: whenBusy.value,
    ...(cooldownMinutes.value ? { cooldownMs: Math.round(cooldownMinutes.value * 60_000) } : {}),
  };
  return {
    schedule: scheduleInput(), enabled: enabled.value,
    policy: props.sessionModeSupported ? storyAutomationPolicy({ ...policy, sessionMode: sessionMode.value }) : policy,
  };
}
async function save() {
  if (!editingId.value && actionMode.value === "new") {
    actionCreationPanel.value?.submitCreation();
    return;
  }
  const action = selectedAction.value;
  if (!action) { editorError.value = t("stories.automation.selectAction"); return; }
  saving.value = true;
  editorError.value = "";
  const config = automationConfig();
  try {
    if (editingId.value) await sharedControlPlaneClient.stories.updateAutomation(props.story.id, editingId.value, props.story.ownerNodeId, config);
    else await sharedControlPlaneClient.stories.createAutomation(props.story.id, props.story.ownerNodeId, { storyId: props.story.id, actionId: action.id, ...config });
    editorOpen.value = false;
    await load();
  } catch (cause) {
    editorError.value = translateApiError(cause, t);
  } finally {
    saving.value = false;
  }
}
async function saveWithNewAction(draft: AiSessionCreationPresetDraft) {
  if (saving.value) return;
  const title = newActionTitle.value.trim();
  const promptTemplate = draft.prompt.trim();
  if (!title || !promptTemplate) { editorError.value = t("stories.actionEditor.validationRequired"); return; }
  if (!draft.instanceId) { editorError.value = t("stories.actionEditor.validationTarget"); return; }
  const sessionPreset: StorySessionPreset = { ...draft.sessionPreset, ...(newActionMode.value ? { mode: newActionMode.value } : {}) };
  const action: StoryAction = { id: createBrowserUuid(), title, promptTemplate, targetInstanceId: draft.instanceId, sessionPreset };
  saving.value = true;
  editorError.value = "";
  try {
    await props.createWithAction({ action, config: automationConfig() });
    editorOpen.value = false;
    await load();
  } catch (cause) {
    editorError.value = translateApiError(cause, t);
  } finally {
    saving.value = false;
  }
}
async function run(entry: StoryAutomationStatus) { await mutate(entry, () => sharedControlPlaneClient.stories.runAutomation(props.story.id, entry.automation.id, props.story.ownerNodeId, { clientRequestId: createBrowserUuid() })); }
async function toggle(entry: StoryAutomationStatus) { await mutate(entry, () => sharedControlPlaneClient.stories.setAutomationEnabled(props.story.id, entry.automation.id, props.story.ownerNodeId, !entry.automation.enabled)); }
async function remove(entry: StoryAutomationStatus) {
  if (!window.confirm(t("stories.automation.confirmDelete"))) return;
  await mutate(entry, () => sharedControlPlaneClient.stories.removeAutomation(props.story.id, entry.automation.id, props.story.ownerNodeId));
}
async function mutate(entry: StoryAutomationStatus, operation: () => Promise<unknown>) {
  busyId.value = entry.automation.id;
  mutationError.value = "";
  try { await operation(); await load(); } catch (cause) { mutationError.value = translateApiError(cause, t); } finally { busyId.value = ""; }
}
function automationErrorText(entry: StoryAutomationStatus) {
  return translateApiError(entry.blockedReason || entry.lastRun?.error, t);
}
function scheduleLabel(schedule: StoryAutomationSchedule) {
  if (schedule.scheduleKind === "interval") return t("stories.automation.everyMinutes", { count: schedule.intervalMs / 60_000 });
  if (schedule.scheduleKind === "daily") return t("stories.automation.dailyAt", { time: schedule.timeOfDay, timezone: schedule.timezone });
  if (schedule.scheduleKind === "weekly") return t("stories.automation.weeklyAt", { days: schedule.weekdays.map((day) => weekdayOptions.find((entry) => entry.value === day)?.label).join(", "), time: schedule.timeOfDay, timezone: schedule.timezone });
  return t("stories.automation.monthlyAt", { day: storyAutomationDayOfMonthLabel(schedule.dayOfMonth, t), time: schedule.timeOfDay, timezone: schedule.timezone });
}
function actionTitle(actionId: string) { return props.actions.find((action) => action.id === actionId)?.title || actionId; }
function automationSessionExists(run: StoryAutomationRun) {
  return Boolean(run.aiSessionId && props.instances.some((instance) => instance.id === run.targetInstanceId
    && instance.aiSessions.sessions.some((session) => session.id === run.aiSessionId && !isAiSessionSideChat(session))));
}
function formatTime(value: string) { return new Intl.DateTimeFormat(locale.value, { dateStyle: "short", timeStyle: "short" }).format(new Date(value)); }

</script>

<style scoped>
.story-automations { background:var(--surface-raised); }
.story-automations-heading,.story-automation-row { display:flex; align-items:center; gap:8px; min-height:34px; padding:4px 12px; }
.story-automations-heading { min-height:38px; justify-content:space-between; border-bottom:1px solid var(--line); color:var(--text-muted); font-size:12px; }
.story-automations-heading > div { display:flex; align-items:baseline; gap:7px; }
.story-automations-heading h3 { margin:0; color:var(--text-strong); font-size:13px; font-weight:500; }
.story-automation-row { min-height:54px; border-top:1px solid var(--line); color:var(--text-muted); padding-top:6px; padding-bottom:6px; }
.story-automation-row > svg { flex:0 0 auto; }
.story-automation-row:focus { background:var(--surface-active); outline:none; }
.story-automations-heading + .story-automation-row { border-top:0; }
.story-automation-copy { display:grid; min-width:0; flex:1; gap:3px; font-size:12px; }
.story-automation-primary,.story-automation-meta { display:flex; min-width:0; align-items:center; gap:7px; }
.story-automation-primary > span { overflow:hidden; color:var(--text-strong); font-size:12px; font-weight:500; text-overflow:ellipsis; white-space:nowrap; }
.story-automation-primary > small { overflow:hidden; color:var(--text-muted); font-size:12px; text-overflow:ellipsis; white-space:nowrap; }
.story-automation-meta { color:var(--text-muted); }
.story-automation-action { overflow:hidden; color:var(--text-strong); font-size:13px; font-weight:500; text-overflow:ellipsis; white-space:nowrap; }
.story-automation-actions { display:flex; flex:0 0 auto; gap:2px; }
.story-automation-state { display:flex; min-height:38px; align-items:center; gap:8px; color:var(--text-muted); font-size:12px; padding:11px 12px; }
.story-automation-empty-state { justify-content:center; min-height:64px; padding:16px 12px; }
.story-automation-error { color:var(--status-danger); font-size:12px; }
.story-automation-spin { animation:story-automation-spin .9s linear infinite; }
.story-automation-history-trigger { display:flex; width:max-content; align-items:center; gap:5px; border:0; background:transparent; color:var(--text-muted); cursor:pointer; font-size:12px; padding:0; }
.story-automation-history-trigger:hover,.story-automation-history-trigger:focus-visible,.story-automation-history-trigger[data-state="open"] { color:var(--text-strong); outline:none; }
.story-automation-history-trigger > svg:last-child { transition:transform 140ms ease; }
.story-automation-history-trigger[data-state="open"] > svg:last-child { transform:rotate(180deg); }
:global(.story-automation-history-popover) { display:grid; width:min(360px,var(--reka-popover-content-available-width)); max-height:min(320px,var(--reka-popover-content-available-height)); grid-template-rows:auto minmax(0,1fr); overflow:hidden; padding:0; }
:global(.story-automation-history-head) { display:flex; align-items:center; justify-content:space-between; gap:8px; border-bottom:1px solid var(--line); padding:7px 9px; }
:global(.story-automation-history-head strong) { color:var(--text-strong); font-size:12px; font-weight:500; }
:global(.story-automation-history-head span),:global(.story-automation-history-empty) { color:var(--text-muted); font-size:12px; }
:global(.story-automation-history-scroll) { min-height:0; }
:global(.story-automation-history-scroll [data-task-handoff-scroll-viewport]) { padding-right:7px; }
:global(.story-automation-history-list) { display:grid; gap:2px; padding:3px; }
:global(.story-automation-history-row) { display:grid; min-height:34px; grid-template-columns:minmax(0,1fr) auto 28px; align-items:center; gap:8px; border-radius:5px; padding:3px 4px 3px 7px; font-size:12px; }
:global(.story-automation-history-row:hover) { background:var(--surface-hover); }
:global(.story-automation-history-row > span) { overflow:hidden; color:var(--text-strong); text-overflow:ellipsis; white-space:nowrap; }
:global(.story-automation-history-row time) { color:var(--text-muted); white-space:nowrap; }
:global(.story-automation-history-row > button) { width:28px; height:28px; }
:global(.story-automation-history-empty) { margin:0; padding:11px 9px; }
.story-automation-fields { display:grid; gap:12px; }
.story-automation-fields > label { display:grid; gap:6px; color:var(--text-muted); font-size:12px; }
.story-automation-schedule { display:grid; justify-items:start; gap:8px; min-width:0; margin:0; border:0; padding:0; }
.story-automation-schedule > legend { margin-bottom:6px; color:var(--text-muted); font-size:12px; }
.story-automation-schedule-kinds { display:inline-flex; width:fit-content; height:32px; min-height:32px; align-items:center; gap:1px; border:1px solid var(--line); border-radius:7px; background:var(--surface-active); padding:2px; }
.story-automation-schedule-kinds :deep(button) { min-width:48px; height:26px; min-height:26px; border-radius:5px; color:var(--text-muted); font-size:12px; font-weight:500; padding:0 10px; }
.story-automation-schedule-kinds :deep(button[data-state="on"]) { background:var(--surface-raised); color:var(--text-strong); box-shadow:0 1px 2px rgb(0 0 0 / 18%); }
.story-automation-timing-row { display:flex; max-width:100%; align-items:center; gap:12px; color:var(--text-muted); font-size:12px; }
.story-automation-monthly-timing-row { flex-wrap:wrap; }
.story-automation-timing-row span { white-space:nowrap; }
.story-automation-schedule-sentence { display:grid; min-width:0; grid-template-columns:auto minmax(132px,180px); align-items:center; gap:7px; color:inherit; font-size:inherit; }
.story-automation-schedule-sentence :deep(input),.story-automation-schedule-sentence :deep(.control-plane-select),.story-automation-schedule-sentence :deep(.control-plane-time-picker) { height:32px; min-height:32px; }
.story-automation-monthly-sentence { grid-template-columns:auto minmax(112px,160px) minmax(132px,180px); }
.story-automation-interval-sentence { grid-template-columns:auto 72px 104px auto; color:var(--text-muted); font-size:12px; }
.story-automation-interval-sentence > span { white-space:nowrap; }
.story-automation-weekday-field { display:grid; gap:6px; color:var(--text-muted); font-size:12px; }
.story-automation-weekdays { display:grid; width:100%; grid-template-columns:repeat(7,minmax(0,1fr)); gap:5px; }
.story-automation-weekdays :deep(button) { min-width:0; height:32px; min-height:32px; border:1px solid var(--line); border-radius:6px; color:var(--text-muted); font-size:12px; font-weight:400; }
.story-automation-weekdays :deep(button[data-state="on"]) { border-color:hsl(var(--accent)); background:hsl(var(--accent)); color:hsl(var(--accent-foreground)); }
.story-automation-timezone-row { display:grid; min-width:0; grid-template-columns:auto minmax(180px,1fr) auto; align-items:center; gap:7px; color:inherit; font-size:inherit; }
.story-automation-policy-heading { margin-top:2px; border-top:1px solid var(--line); color:var(--text-muted); font-size:12px; padding-top:12px; }
.story-automation-dialog-body { display:grid; gap:14px; padding-right:8px; }
.story-automation-dialog-header-create { display:grid; grid-template-columns:minmax(0,1fr) auto minmax(0,1fr); align-items:center; column-gap:20px; }
.story-automation-dialog-header.story-automation-dialog-header-create > :not([hidden]) ~ :not([hidden]) { margin-top:0; margin-bottom:0; }
.story-automation-dialog-heading { display:grid; min-width:0; gap:4px; text-align:left; }
.story-automation-dialog-header-create .story-automation-dialog-heading { grid-column:1; grid-row:1; align-self:center; }
.story-automation-action-mode { grid-column:2; grid-row:1; display:flex; align-self:center; justify-self:center; }
.story-automation-action-tabs { width:100%; }
.story-automation-enabled { display:flex !important; align-items:center; }
:global(.story-automation-dialog) { max-width:480px; }
:global(.story-automation-dialog.story-automation-dialog-with-action) { max-width:840px; grid-template-rows:auto minmax(0,1fr) auto; overflow:hidden; }
.story-automation-dialog-scroll { min-height:0; }
@keyframes story-automation-spin { to { transform:rotate(360deg); } }
@media (prefers-reduced-motion:reduce) { .story-automation-spin { animation:none; } }
@media (max-width:720px) {
  .story-automation-dialog-header-create { grid-template-columns:minmax(0,1fr); grid-template-rows:auto auto; row-gap:12px; }
  .story-automation-dialog-header-create .story-automation-dialog-heading { grid-column:1; grid-row:1; }
  .story-automation-action-mode { grid-column:1; grid-row:2; width:100%; justify-content:center; justify-self:center; }
  .story-automation-schedule-kinds { display:grid; width:100%; grid-template-columns:repeat(4,minmax(0,1fr)); }
  .story-automation-schedule-kinds :deep(button) { min-width:0; padding:0 6px; }
  .story-automation-timing-row { flex-wrap:wrap; }
  .story-automation-interval-sentence { grid-template-columns:auto 64px minmax(96px,120px); }
  .story-automation-interval-sentence > span:last-child { grid-column:1 / -1; }
  .story-automation-weekdays { grid-template-columns:repeat(4,minmax(0,1fr)); }
}
</style>

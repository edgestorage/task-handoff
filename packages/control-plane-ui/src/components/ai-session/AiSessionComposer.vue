<script setup lang="ts">
import { computed, inject, nextTick, onBeforeUnmount, onMounted, provide, ref, watch } from "vue";
import { createReusableTemplate } from "@vueuse/core";
import { useI18n } from "vue-i18n";
import { Boxes } from "@lucide/vue";
import { aiSessionMentionDescription } from "@task-handoff/control-plane-client";
import { aiSessionStatusKeys, translateStatus } from "../../i18n/status.ts";
import { instanceMentionDescription } from "./resourceMentionNavigation";
import { supportsAiSessionMentionReferenceKind } from "@task-handoff/protocol/ai-session-provider-capabilities";
import { formatBytes, formatNumber } from "../../i18n/presentation";
import type { SupportedLocale } from "../../i18n/locale";
import { AppWindow, ArrowUp, Box, Check, Copy, CornerDownRight, File, FileDiff, FileText, Folder, Globe2, Hand, History, LoaderCircle, MessagesSquare, Minimize2, Pencil, Plus, Puzzle, ScanSearch, ShieldAlert, ShieldCheck, SlidersHorizontal, Split, Square, SquareTerminal, Target, Trash2, TriangleAlert, WandSparkles, Waypoints, X, Zap } from "@lucide/vue";
import { PopoverAnchor } from "reka-ui";
import type { AiSessionCommandInput, AiSessionPermissionMode, AiSessionReference } from "@task-handoff/protocol/ai-sessions";
import type { AiSessionModelSelection, AiSessionNextInputSuggestion, AiSessionNextInputSuggestionError, AiSessionReasoningEffort } from "@task-handoff/protocol/ai-sessions";
import type { AiSessionBuiltinModelGroup, AiSessionModelGroup } from "@task-handoff/control-plane-client";
import type { SessionTriggerView } from "@task-handoff/protocol/triggers";
import type { ControlPlaneTriggerTemplate } from "../../api/types";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger, DropdownMenuTrigger } from "../ui/dropdown-menu";
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuTrigger } from "../ui/context-menu";
import { Popover, PopoverContent } from "../ui/popover";
import { ScrollArea } from "../ui/scroll-area";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "../ui/tooltip";
import { insertMentionCandidate, mentionCandidateKey, mentionTokenAt, replaceMentionToken, withoutAutomaticMention, type AiSessionMentionBinding, type ComposerMentionCandidate } from "./mentions";
import { parseAiSessionCommand } from "@task-handoff/control-plane-client";
import { commandTokenAt } from "@task-handoff/control-plane-client";
import {
  matchingComposerCommands,
  parseComposerLocalCommand,
  type AiSessionComposerCommandCandidate,
  type AiSessionComposerLocalActionName,
  type AiSessionComposerLocalCommand,
} from "./composerCommandActions";
import { useAiSessionMentions, type AiSessionMentionContext } from "./useAiSessionMentions";
import { useAiSessionPermissionMode } from "../../apps/control-plane/useAiSessionPermissionMode";
import { AI_SESSION_COMPOSER_MAX_ROWS, useAiSessionComposerMinRows } from "../../apps/control-plane/useAiSessionComposerMinRows";
import { sameModelSelectionRef } from "./modelSelectionRef";
import { showControlPlaneToast } from "../../apps/control-plane/useControlPlaneToasts";
import { classifyAiSessionPastedText, type AiSessionPastedTextPresentation } from "@task-handoff/control-plane-client";
import { AI_SESSION_DEFAULT_MAX_FILE_ATTACHMENT_BYTES } from "@task-handoff/protocol/ai-sessions";
import { scrollHorizontalOverflow, updateHorizontalOverflowFromEvent, vHorizontalOverflow } from "../../lib/horizontalOverflow";
import AiSessionImagePreview from "./AiSessionImagePreview.vue";
import AiSessionModelMenu from "./AiSessionModelMenu.vue";
import type { CodexMenuSubscription } from "./codexMenuSubscription";
import AiSessionComposerInput from "./AiSessionComposerInput.vue";
import type { composerDraft } from "./composerDocument";
import { composerInputOverflowsSingleRow, fitComposerInputHeight } from "./composerInputLayout";
import { composerHoverMentionSupported, hoverMentionListEntries, useComposerHoverMentionController } from "./hoverMention";
import { composerMentionNavigationKey, type AiSessionMentionReferenceAction, type ComposerMentionNavigation } from "./resourceMentionNavigation";
import { registerComposerTypeToFocus } from "./composerTypeToFocus";
import { inputReplacement, sessionInputTargets } from "./thMiniAppInput";
import { appendTerminalSelection, restoreComposerDockKey, terminalSelectionKey } from "./terminalSelection";

export type AiSessionComposerAttachment = {
  id: string;
  kind: "image" | "file";
  name: string;
  mime: string;
  size: number;
  source: { type: "inline" } | { type: "runtime-path"; path: string } | { type: "retained" };
  dataUrl?: string;
  previewUrl?: string;
  file?: File;
  uploadProgress?: number;
  uploadState?: "uploading" | "uploaded" | "failed";
  textPresentation?: AiSessionPastedTextPresentation;
};

type DesktopFileBridge = {
  getPathForFile?: (file: File) => string;
};

const props = defineProps<{
  modelValue: string;
  floating?: boolean;
  attachments?: AiSessionComposerAttachment[];
  busy?: boolean;
  disabled?: boolean;
  canInterrupt?: boolean;
  placeholder?: string;
  mentionBindings?: AiSessionMentionBinding[];
  automaticMentionId?: string;
  mentionContext?: AiSessionMentionContext;
  inputScope?: readonly [string, string];
  maxFileAttachmentBytes?: number;
  mentionTrigger?: string;
  mentionOpenPath?: (path: string) => void;
  mentionReferenceAction?: (reference: AiSessionReference) => AiSessionMentionReferenceAction | undefined;
  commandTrigger?: string;
  localActions?: AiSessionComposerLocalActionName[];
  sessionBusy?: boolean;
  provider?: string;
  permissionKey?: string;
  permissionMode?: AiSessionPermissionMode;
  defaultPermissionMode?: AiSessionPermissionMode;
  permissionModes?: AiSessionPermissionMode[];
  editingLabel?: string;
  cancelEditLabel?: string;
  modelGroups?: AiSessionModelGroup[];
  builtinModelGroups?: AiSessionBuiltinModelGroup[];
  codexSubscription?: CodexMenuSubscription;
  builtinProviderSupported?: boolean;
  builtinProviderState?: "authenticated" | "signed-out" | "pending" | "reload" | "unavailable" | "loading";
  modelSelection?: AiSessionModelSelection;
  modelSelectionPending?: boolean;
  modelSelectionEnabled?: boolean;
  reasoningEffort?: AiSessionReasoningEffort;
  reasoningEffortEnabled?: boolean;
  reasoningEffortPending?: boolean;
  attachmentsDisabled?: boolean;
  submitKind?: "send" | "save";
  submitLabel?: string;
  submitHidden?: boolean;
  nextInputSuggestion?: AiSessionNextInputSuggestion;
  nextInputSuggestionError?: AiSessionNextInputSuggestionError;
  suggestionKey?: string;
  sessionTriggers?: SessionTriggerView[];
  sessionTriggerTemplates?: ControlPlaneTriggerTemplate[];
  sessionTriggersBusy?: boolean;
  sessionTriggersCanMutate?: boolean;
}>();

const emit = defineEmits<{
  (event: "update:modelValue", value: string): void;
  (event: "update:attachments", value: AiSessionComposerAttachment[]): void;
  (event: "update:mentionBindings", value: AiSessionMentionBinding[]): void;
  (event: "update:permissionMode", value: AiSessionPermissionMode): void;
  (event: "run", permissionMode?: AiSessionPermissionMode): void;
  (event: "steer"): void;
  (event: "command", value: AiSessionCommandInput): void;
  (event: "localCommand", value: AiSessionComposerLocalCommand): void;
  (event: "cancelEdit"): void;
  (event: "selectModel", value: AiSessionModelSelection): void;
  (event: "openModelSettings"): void;
  (event: "openSubscriptionSettings"): void;
  (event: "openSuggestionSettings"): void;
  (event: "selectReasoningEffort", value: AiSessionReasoningEffort): void;
  (event: "removeSessionTrigger", sessionTriggerId: string): void;
  (event: "applySessionTriggerTemplate", templateId: string): void;
}>();
const { locale, t } = useI18n();

const MAX_ATTACHMENTS = 6;
const MAX_ATTACHMENT_BYTES = 20 * 1024 * 1024;
const MAX_TOTAL_ATTACHMENT_BYTES = 40 * 1024 * 1024;
const SUPPORTED_IMAGE_MIME = new Set(["image/bmp", "image/gif", "image/jpeg", "image/png", "image/webp"]);
const composerEl = ref<HTMLFormElement>();
const commandButton = ref<HTMLButtonElement>();
const submitButton = ref<HTMLButtonElement>();
const inputEl = ref<InstanceType<typeof AiSessionComposerInput>>();
const mentionNavigation = computed<ComposerMentionNavigation | undefined>(() => {
  if (!props.mentionOpenPath && !props.mentionReferenceAction) return undefined;
  return {
    openPath: props.mentionOpenPath
      ? (path) => props.mentionOpenPath?.(path.split("/").map(encodeURIComponent).join("/"))
      : undefined,
    referenceAction: props.mentionReferenceAction,
  };
});
provide(composerMentionNavigationKey, mentionNavigation);
const inputFocused = ref(false);
const inputKey = computed(() => {
  const context = props.mentionContext;
  return JSON.stringify([props.suggestionKey || props.permissionKey, props.editingLabel,
    context?.instanceId, context?.provider, context?.cwd,
    context?.kind === "session" ? context.sessionId : context?.cwdFolderId]);
});
const { composerMinRows, compact, heightStep, minHeightStep, setHeightStep } = useAiSessionComposerMinRows(() => props.floating);
const compactOverflowExpanded = ref(false);
const compactLayout = computed(() => compact.value && !compactOverflowExpanded.value);
const heightLabel = computed(() => compact.value
  ? t("sessions.composer.resizeCompactHeight")
  : t("sessions.composer.resizeMinimumHeight", { count: composerMinRows.value }));
const [DefinePermissions, PermissionItems] = createReusableTemplate();
const [DefineTriggers, TriggerItems] = createReusableTemplate();
const [DefineModels, ModelMenu] = createReusableTemplate();
const attachments = computed(() => props.attachments || []);
const mentionBindings = computed(() => props.mentionBindings || []);
const automaticMention = computed(() => mentionBindings.value.find((binding) => binding.id === props.automaticMentionId));
const userText = computed(() => withoutAutomaticMention(props.modelValue, mentionBindings.value, props.automaticMentionId).value);
const mentionTrigger = computed(() => props.mentionTrigger || "@");
const commandTrigger = computed(() => props.commandTrigger || "/");
const mentions = useAiSessionMentions(() => props.mentionContext, t);
const activeMentionKey = ref("");
const commandOpen = ref(false);
const commandQuery = ref("");
const activeCommandIndex = ref(0);
const providerCommandsEnabled = computed(() => props.mentionContext?.provider === "codex");
const localActions = computed(() => props.localActions || []);
const commandCandidates = computed(() => matchingComposerCommands(commandQuery.value, props.mentionContext?.provider, localActions.value));
const previewAttachment = ref<AiSessionComposerAttachment>();
const pastedTextSequence = ref(0);
const editing = computed(() => Boolean(props.editingLabel));
const overlayOpen = computed(() => !editing.value && !props.busy && (mentions.open.value || commandOpen.value));
const hoverMentions = useComposerHoverMentionController();
const hoverMentionCandidate = computed(() => hoverMentions?.candidate.value);
const recentHoverMentionCandidate = computed(() => {
  const candidate = hoverMentions?.recentCandidate.value;
  return candidate && composerHoverMentionSupported(candidate, props.mentionContext) ? candidate : undefined;
});
const mentionListEntries = computed(() => hoverMentionListEntries(
  mentions.candidates.value,
  recentHoverMentionCandidate.value,
));
const activeMentionIndex = computed(() => {
  if (!activeMentionKey.value) return 0;
  const index = mentionListEntries.value.findIndex((entry) => entry.key === activeMentionKey.value);
  return index >= 0 ? index : 0;
});
const activeMentionEntry = computed(() => mentionListEntries.value[activeMentionIndex.value]);
const hoverMentionEntry = computed(() => mentionListEntries.value.find((entry) => entry.hovered));
const hoverMentionVisible = computed(() => Boolean(
  inputFocused.value
  && hoverMentionCandidate.value
  && hoverMentionCandidate.value.path !== automaticMention.value?.reference.path
  && !props.busy
  && !overlayOpen.value
  && composerHoverMentionSupported(hoverMentionCandidate.value, props.mentionContext),
));
const suggestionHintId = `ai-session-suggestion-hint-${Math.random().toString(36).slice(2)}`;
const hoverMentionHintId = `ai-session-hover-mention-hint-${Math.random().toString(36).slice(2)}`;
const consumedSuggestions = new Set<string>();
function sessionTriggerStateLabel(state: string) {
  return t(`triggers.session.state.${state}` as never);
}
function rememberConsumedSuggestion(key: string) {
  consumedSuggestions.add(key);
  if (consumedSuggestions.size <= 2_000) return;
  for (const entry of consumedSuggestions) {
    consumedSuggestions.delete(entry);
    if (consumedSuggestions.size <= 1_500) break;
  }
}
const suggestionIdentity = computed(() => props.suggestionKey
  || (props.mentionContext?.kind === "session" ? props.mentionContext.sessionId : ""));
const nextInputSuggestionKey = computed(() => props.nextInputSuggestion
  ? `${suggestionIdentity.value}\u0000${props.nextInputSuggestion.turnId}`
  : "");
const suggestionVisible = computed(() => Boolean(
  !props.placeholder
  && props.nextInputSuggestion?.text
  && !props.busy
  && !props.sessionBusy
  && !editing.value
  && !props.modelValue
  && !attachments.value.length
  && !consumedSuggestions.has(nextInputSuggestionKey.value),
));
const suggestionErrorVisible = computed(() => Boolean(
  !props.placeholder
  && props.nextInputSuggestionError?.message
  && !props.nextInputSuggestion?.text
  && !props.busy
  && !props.sessionBusy
  && !editing.value
  && !props.modelValue
  && !attachments.value.length
));
const suggestionBadgeVisible = computed(() => suggestionVisible.value || suggestionErrorVisible.value);
const inputHintBadgeMode = computed<"hover-mention" | "suggestion-error" | "suggestion" | undefined>(() => {
  if (hoverMentionVisible.value) return "hover-mention";
  if (suggestionErrorVisible.value) return "suggestion-error";
  if (suggestionVisible.value) return "suggestion";
  return undefined;
});
const inputHintBadgeVisible = computed(() => Boolean(inputHintBadgeMode.value));
const inputHintBadgeActive = ref(false);
const displayedPlaceholder = computed(() => (
  props.placeholder
  || (suggestionVisible.value && !hoverMentionVisible.value ? props.nextInputSuggestion!.text : t("sessions.composer.followUp"))
));
const inputHintDescribedBy = computed(() => [
  suggestionVisible.value && !hoverMentionVisible.value ? suggestionHintId : "",
  hoverMentionVisible.value ? hoverMentionHintId : "",
].filter(Boolean).join(" ") || undefined);
const INPUT_HINT_BADGE_FALLBACK_WIDTH = 132;
const INPUT_HINT_BADGE_WIDTH_ANIMATION_MS = 140;
const inputHintBadgeEl = ref<HTMLElement>();
const hoverMentionNameEl = ref<HTMLElement>();
const inputHintBadgeWidth = ref(0);
const inputHintReservesInputSpace = computed(() => (
  inputHintBadgeMode.value === "suggestion" || inputHintBadgeMode.value === "suggestion-error"
));
const suggestionInputStyle = computed(() => inputHintBadgeActive.value && inputHintReservesInputSpace.value
  ? { "--ai-composer-input-padding-right": `${(inputHintBadgeWidth.value || INPUT_HINT_BADGE_FALLBACK_WIDTH) + 28}px` }
  : undefined);
let stopInputHintBadgeResize: (() => void) | undefined;
let hoverMentionNameWidthAnimation: Animation | undefined;

function measureInputHintBadge() {
  const width = inputHintBadgeEl.value?.getBoundingClientRect().width ?? 0;
  inputHintBadgeWidth.value = width > 0 ? Math.ceil(width) : 0;
}

function bindInputHintBadgeMeasure() {
  stopInputHintBadgeResize?.();
  stopInputHintBadgeResize = undefined;
  measureInputHintBadge();
  if (typeof ResizeObserver === "undefined" || !inputHintBadgeEl.value) return;
  const observer = new ResizeObserver(measureInputHintBadge);
  observer.observe(inputHintBadgeEl.value);
  stopInputHintBadgeResize = () => observer.disconnect();
}

const inputHintBadgeLayoutKey = computed(() => [
  inputHintBadgeMode.value || "",
  hoverMentionCandidate.value?.name || "",
].join("\u0000"));

function animateHoverMentionNameWidth(from: number, to: number) {
  const el = hoverMentionNameEl.value;
  if (!el || from <= 0 || Math.abs(to - from) < 1) return;
  hoverMentionNameWidthAnimation?.cancel();
  hoverMentionNameWidthAnimation = el.animate(
    [{ width: `${from}px` }, { width: `${to}px` }],
    { duration: INPUT_HINT_BADGE_WIDTH_ANIMATION_MS, easing: "ease" },
  );
}

watch(inputHintBadgeLayoutKey, async () => {
  const el = hoverMentionNameEl.value;
  const previousWidth = el?.getBoundingClientRect().width ?? 0;
  await nextTick();
  const nextEl = hoverMentionNameEl.value;
  if (!nextEl) return;
  animateHoverMentionNameWidth(previousWidth, nextEl.getBoundingClientRect().width);
}, { flush: "pre" });

function releaseInputHintBadgeMeasure() {
  stopInputHintBadgeResize?.();
  stopInputHintBadgeResize = undefined;
  // mode="out-in" also emits after-leave while switching between two visible
  // hint variants; keep the current padding until the replacement is measured.
  if (inputHintBadgeVisible.value) return;
  inputHintBadgeWidth.value = 0;
  inputHintBadgeActive.value = false;
}

watch(inputHintBadgeVisible, (visible) => {
  if (visible) inputHintBadgeActive.value = true;
}, { immediate: true });

onMounted(async () => {
  if (!inputHintBadgeVisible.value) return;
  await nextTick();
  bindInputHintBadgeMeasure();
});

onBeforeUnmount(() => {
  stopInputHintBadgeResize?.();
  hoverMentionNameWidthAnimation?.cancel();
});
const mentionGroups = [
  { kind: "plugin", labelKey: "sessions.composer.plugins", diagnosticCategory: "plugins" },
  { kind: "skill", labelKey: "sessions.composer.skills", diagnosticCategory: "skills" },
  { kind: "file", labelKey: "sessions.composer.files", diagnosticCategory: "files" },
  { kind: "directory", labelKey: "sessions.composer.directories", diagnosticCategory: "files" },
  { kind: "app", labelKey: "sessions.composer.apps", diagnosticCategory: "apps" },
  { kind: "th-mini-app", labelKey: "sessions.tabs.thMiniApps" },
  { kind: "terminal", labelKey: "sessions.composer.terminal" },
  { kind: "instance", labelKey: "sessions.composer.instances" },
  { kind: "ai-session", labelKey: "sessions.composer.aiSessions" },
  { kind: "browser-tab", labelKey: "sessions.composer.browserTabs" },
] as const;
const groupedMentionCandidates = computed(() => mentionGroups.map((group) => ({
  kind: group.kind,
  label: t(group.labelKey),
  candidates: mentions.candidates.value.filter((candidate) => candidate.kind === group.kind),
  diagnostics: "diagnosticCategory" in group
    ? mentions.diagnostics.value.filter((diagnostic) => diagnostic.category === group.diagnosticCategory)
    : [],
})).filter((group) => group.candidates.length || group.diagnostics.length));
const overlayListHeight = computed(() => {
  if (commandOpen.value) return commandCandidates.value.length ? 30 + commandCandidates.value.length * 36 : 40;
  const hoverEntryHeight = hoverMentionEntry.value ? 36 : 0;
  if (!groupedMentionCandidates.value.length) return hoverEntryHeight || 40;
  return hoverEntryHeight + groupedMentionCandidates.value.reduce((height, group) => (
    height + 30 + group.candidates.length * 36 + group.diagnostics.length * 40
  ), 0);
});
const hasDraft = computed(() => userText.value.trim().length > 0 || attachments.value.length > 0);
const actionKind = computed(() => editing.value || props.submitKind === "save" ? "save" : hasDraft.value || !props.canInterrupt ? "send" : "stop");
const canRun = computed(() => !props.disabled && (editing.value ? props.modelValue.trim().length > 0 : hasDraft.value || (!props.busy && props.canInterrupt)));
const canSteer = computed(() => !editing.value && props.sessionBusy && hasDraft.value);
const actionTitle = computed(() => {
  if (props.busy) {
    return actionKind.value === "stop"
      ? t("sessions.composer.stopping")
      : actionKind.value === "save"
        ? t("sessions.composer.saving")
        : t("sessions.composer.sending");
  }
  if (props.submitLabel) return props.submitLabel;
  return actionKind.value === "stop"
    ? t("sessions.composer.stopTurn")
    : actionKind.value === "save"
      ? t("sessions.composer.saveQueuedMessage")
      : t("sessions.composer.send");
});
const commandLauncherDisabled = computed(() => Boolean(
  editing.value
  || props.busy
  || userText.value.length
  || (!providerCommandsEnabled.value && !localActions.value.length)
));
const permissionProvider = computed(() => props.provider || props.mentionContext?.provider);
const storedPermissionMode = useAiSessionPermissionMode(
  () => props.permissionKey || (props.mentionContext?.kind === "session" ? props.mentionContext.sessionId : ""),
  () => props.defaultPermissionMode || "ask",
);
const permissionMode = computed<AiSessionPermissionMode>({
  get: () => props.permissionMode ?? storedPermissionMode.value,
  set: (value) => {
    if (props.permissionMode !== undefined) emit("update:permissionMode", value);
    else storedPermissionMode.value = value;
  },
});
const permissionOptions = computed(() => {
  const options: Array<{ value: AiSessionPermissionMode; label: string; description: string; icon: typeof Hand; danger?: boolean }> = [
    { value: "ask", label: t("sessions.permission.ask"), description: t("sessions.composer.askDescription"), icon: Hand },
    { value: "auto-review", label: t("sessions.permission.autoReview"), description: t("sessions.composer.autoReviewDescription"), icon: ShieldCheck },
    { value: "full-access", label: t("sessions.permission.fullAccess"), description: t("sessions.composer.fullAccessDescription"), icon: ShieldAlert, danger: true },
  ];
  return options.filter((option) => (props.permissionModes || []).includes(option.value));
});
const selectedPermission = computed(() => permissionOptions.value.find((option) => option.value === permissionMode.value) || permissionOptions.value[0]);
const modelGroups = computed(() => props.modelGroups || []);
const modelOptions = computed(() => [
  ...modelGroups.value.flatMap((group) => group.models),
  ...(props.builtinModelGroups || []).flatMap((group) => group.models),
]);
const displayedModelSelection = computed(() => props.modelSelection || modelOptions.value[0]);
// Resolve the catalog option so a stored selection shows the entry's current
// display label after a rename; the stored label is only the last resort.
const displayedModelOption = computed(() => {
  const selection = displayedModelSelection.value;
  return selection ? modelOptions.value.find((model) => sameModelSelectionRef(model, selection)) : undefined;
});
const displayedModelName = computed(() => displayedModelOption.value?.modelName
  || displayedModelSelection.value?.modelName
  || (props.reasoningEffortEnabled ? t("sessions.composer.reasoningEffort") : undefined)
  || (showSubscriptionEntry.value ? t("sessions.composer.noModelConfigured") : undefined)
  || t("sessions.composer.modelSelectionUnavailable"));
// The trigger may fall back to the reasoning-effort label when nothing is
// selected, but the summary keeps the model row truthful.
const displayedModelLabel = computed(() => displayedModelOption.value?.modelName
  || displayedModelSelection.value?.modelName
  || t("sessions.composer.selectionNotSet"));
const displayedProviderName = computed(() => displayedModelOption.value?.providerName
  || t("sessions.composer.selectionNotSet"));
const modelTriggerEl = ref<HTMLButtonElement>();
const modelMenuOpen = ref(false);
const modelSummaryTooltipOpen = ref(false);
const showSubscriptionEntry = computed(() => props.builtinProviderSupported && !props.builtinModelGroups?.length && props.modelSelectionEnabled !== false);
const modelMenuDisabled = computed(() => Boolean(
  props.busy
  || props.sessionBusy
  || props.modelSelectionPending
  || props.reasoningEffortPending
  || (modelOptions.value.length <= 1 && !props.reasoningEffortEnabled && !showSubscriptionEntry.value),
));
const noModelAvailable = computed(() => modelOptions.value.length === 0 && !props.reasoningEffortEnabled && !showSubscriptionEntry.value);
// An empty catalog with nothing selected means no model is configured, so the
// menu offers a direct path to the instance model settings.
const noModelConfigured = computed(() => modelOptions.value.length === 0 && !displayedModelSelection.value);
// An empty catalog means "no model configured" only when the provider actually
// offers in-session model selection; otherwise the session keeps its current
// model and the trigger stays read-only.
const modelSelectionLocked = computed(() => noModelAvailable.value && props.modelSelectionEnabled === false);

function showModelSummaryTooltip(event?: Event) {
  if (event instanceof PointerEvent && event.pointerType === "touch") return;
  if (!modelMenuOpen.value) modelSummaryTooltipOpen.value = true;
}

function hideModelSummaryTooltip() {
  modelSummaryTooltipOpen.value = false;
}

function updateModelMenuOpen(open: boolean) {
  modelMenuOpen.value = open;
  if (open) hideModelSummaryTooltip();
}

let composerInputResizeObserver: ResizeObserver | undefined;
let observedComposerInput: HTMLElement | undefined;
let observedComposerInputContentWidth: number | undefined;
let measuredCompactToolWidth = 28;

function observeComposerInputWidth(element: HTMLElement) {
  if (typeof ResizeObserver === "undefined" || observedComposerInput === element) return;
  composerInputResizeObserver?.disconnect();
  observedComposerInput = element;
  observedComposerInputContentWidth = undefined;
  composerInputResizeObserver = new ResizeObserver((entries) => {
    const entry = entries[entries.length - 1];
    if (!entry) return;
    const width = entry.contentRect.width;
    if (observedComposerInputContentWidth !== undefined && Math.abs(width - observedComposerInputContentWidth) < 0.5) return;
    observedComposerInputContentWidth = width;
    resizeInput();
  });
  composerInputResizeObserver.observe(element);
}

function compactComposerInputContentWidth(composer: HTMLFormElement, element: HTMLElement) {
  const composerWidth = composer.clientWidth;
  if (composerWidth <= 0) return 0;
  const measuredToolWidth = commandButton.value?.getBoundingClientRect().width
    || composer.querySelector<HTMLElement>(".ai-session-composer__tool")?.getBoundingClientRect().width
    || 0;
  if (measuredToolWidth > 0) measuredCompactToolWidth = measuredToolWidth;
  const toolWidth = measuredToolWidth || measuredCompactToolWidth;
  const editing = composer.querySelector<HTMLElement>(".ai-session-composer__editing");
  let leadingWidth = 6 + toolWidth;
  if (editing) {
    const labelWidth = editing.querySelector<HTMLElement>("span")?.scrollWidth ?? 0;
    const editingContentWidth = 6 + 15 + 7 + labelWidth + 7 + 28;
    leadingWidth = Math.min(editingContentWidth, Math.min(composerWidth * 0.35, 180));
  }
  const actions = composer.querySelector<HTMLElement>(".ai-session-composer__actions");
  let actionsWidth = 0;
  if (actions) {
    const widths = Array.from(actions.children)
      .filter((child): child is HTMLElement => child instanceof HTMLElement)
      .filter((child) => !child.matches(".ai-session-composer__model-trigger, .ai-session-model-tooltip-anchor"))
      .filter((child) => {
        const position = getComputedStyle(child).position;
        return position !== "absolute" && position !== "fixed";
      })
      .map((child) => child.getBoundingClientRect().width)
      .filter((width) => width > 0);
    widths.push(toolWidth);
    actionsWidth = 6 + widths.reduce((sum, width) => sum + width, 0) + Math.max(0, widths.length - 1) * 4;
  }
  const inputPaddingRight = Number.parseFloat(getComputedStyle(element).getPropertyValue("--ai-composer-input-padding-right")) || 4;
  return Math.max(0, composerWidth - leadingWidth - actionsWidth - 6 - inputPaddingRight);
}

function composerInputFitsCompactWidth(element: HTMLElement, width: number, lineHeight: number) {
  if (width <= 0 || !Number.isFinite(lineHeight) || lineHeight <= 0) return false;
  const parent = element.parentElement;
  if (!parent) return false;
  const probe = element.cloneNode(true) as HTMLElement;
  probe.removeAttribute("id");
  probe.removeAttribute("role");
  probe.removeAttribute("aria-label");
  probe.removeAttribute("aria-describedby");
  probe.setAttribute("aria-hidden", "true");
  probe.setAttribute("contenteditable", "false");
  probe.style.position = "absolute";
  probe.style.left = "0";
  probe.style.top = "0";
  probe.style.width = `${width}px`;
  probe.style.height = `${lineHeight}px`;
  probe.style.minHeight = "0";
  probe.style.maxHeight = "none";
  probe.style.padding = "0";
  probe.style.border = "0";
  probe.style.overflow = "hidden";
  probe.style.visibility = "hidden";
  probe.style.pointerEvents = "none";
  probe.style.whiteSpace = "pre-wrap";
  probe.style.overflowWrap = "anywhere";
  parent.appendChild(probe);
  try {
    return !composerInputOverflowsSingleRow(probe, lineHeight);
  } finally {
    probe.remove();
  }
}

function resizeInput() {
  const element = inputEl.value?.element();
  if (!element) {
    return;
  }
  observeComposerInputWidth(element);
  const lineHeight = Number.parseFloat(getComputedStyle(element).lineHeight);
  if (compact.value && !compactOverflowExpanded.value) {
    element.style.height = "1lh";
    element.style.overflowY = "auto";
    if (composerInputOverflowsSingleRow(element, lineHeight)) {
      compactOverflowExpanded.value = true;
    }
    return;
  }
  if (compact.value) {
    const composer = composerEl.value;
    const compactWidth = composer ? compactComposerInputContentWidth(composer, element) : 0;
    if (composerInputFitsCompactWidth(element, Math.max(0, compactWidth - 1), lineHeight)) {
      compactOverflowExpanded.value = false;
      return;
    }
  }
  const minInputHeight = Number.parseFloat(getComputedStyle(element).minHeight) || 42;
  const composer = composerEl.value;
  const maxComposerHeight = composer ? composerMaxHeight(composer) : 0;
  const reservedHeight = composer
    ? Array.from(composer.children).reduce((sum, child) => child === element || child.contains(element) ? sum : sum + child.getBoundingClientRect().height, 0)
    : 0;
  const availableHeight = maxComposerHeight > 0 ? Math.max(minInputHeight, maxComposerHeight - reservedHeight) : Number.POSITIVE_INFINITY;
  fitComposerInputHeight(element, availableHeight);
}

let stopComposerHeightResize: (() => void) | undefined;

function startComposerHeightResize(event: PointerEvent) {
  if (event.button !== 0) return;
  const element = inputEl.value?.element();
  if (!element) return;
  const lineHeight = Number.parseFloat(getComputedStyle(element).lineHeight);
  if (!Number.isFinite(lineHeight) || lineHeight <= 0) return;
  event.preventDefault();
  event.stopPropagation();
  stopComposerHeightResize?.();
  const handle = event.currentTarget instanceof HTMLElement ? event.currentTarget : undefined;
  try {
    handle?.setPointerCapture?.(event.pointerId);
  } catch {
    // Window-level listeners keep resizing functional when pointer capture is unavailable.
  }
  const startY = event.clientY;
  const startStep = heightStep.value;
  document.body.classList.add("ai-session-composer-height-resizing");
  const resize = (moveEvent: PointerEvent) => {
    if (moveEvent.pointerId !== event.pointerId) return;
    setHeightStep(startStep + (startY - moveEvent.clientY) / lineHeight);
  };
  const stop = () => {
    document.body.classList.remove("ai-session-composer-height-resizing");
    try {
      if (handle?.hasPointerCapture?.(event.pointerId)) handle.releasePointerCapture(event.pointerId);
    } catch {
      // The pointer may already have been released by the browser or WebView host.
    }
    window.removeEventListener("pointermove", resize, true);
    window.removeEventListener("pointerup", stop, true);
    window.removeEventListener("pointercancel", stop, true);
    stopComposerHeightResize = undefined;
  };
  stopComposerHeightResize = stop;
  window.addEventListener("pointermove", resize, true);
  window.addEventListener("pointerup", stop, true);
  window.addEventListener("pointercancel", stop, true);
}

function handleComposerHeightKeydown(event: KeyboardEvent) {
  if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
  event.preventDefault();
  event.stopPropagation();
  setHeightStep(heightStep.value + (event.key === "ArrowUp" ? 1 : -1));
}

onBeforeUnmount(() => {
  stopComposerHeightResize?.();
  composerInputResizeObserver?.disconnect();
  composerInputResizeObserver = undefined;
  observedComposerInput = undefined;
});

function focus() {
  void nextTick(() => inputEl.value?.focus());
}

let sendResetMotion: Animation | undefined;
function animateSendReset() {
  const form = composerEl.value;
  if (!form?.animate || window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
  sendResetMotion?.cancel();
  const before = form.getBoundingClientRect().height;
  const key = inputKey.value;
  requestAnimationFrame(() => {
    if (!form.isConnected || inputKey.value !== key || props.modelValue) return;
    const after = form.getBoundingClientRect().height;
    if (before <= after) return;
    sendResetMotion = form.animate([{ minHeight: `${before}px` }, { minHeight: `${after}px` }], {
      duration: 180, easing: "cubic-bezier(0.22, 1, 0.36, 1)",
    });
  });
}
watch(inputKey, () => sendResetMotion?.cancel());
onBeforeUnmount(() => sendResetMotion?.cancel());
defineExpose({ focus, animateSendReset });

const restoreDock = inject(restoreComposerDockKey, undefined);
watch(() => props.inputScope, (scope, _, cleanup) => {
  if (!scope) return;
  cleanup(sessionInputTargets.register(scope, (edit) => {
    const input = inputEl.value;
    const draft = input?.editableSelection();
    if (!input || !draft || props.busy || editing.value) return false;
    const replacement = inputReplacement(edit, draft, mentionTrigger.value);
    if (!replacement) return false;
    if (edit.focus) restoreDock?.();
    return input.replaceRange(replacement.start, replacement.end, replacement.text, replacement.bindings, edit.focus) === true;
  }));
}, { immediate: true });
const unregisterTerminalSelection = inject(terminalSelectionKey, undefined)?.register({
  floating: () => Boolean(props.floating),
  context: () => !props.busy && !editing.value && inputEl.value?.element()?.isConnected ? props.mentionContext : undefined,
  append(candidate, selection) {
    const input = inputEl.value;
    const draft = input?.read();
    if (!input || !draft) return;
    const next = appendTerminalSelection(draft, props.automaticMentionId, mentionTrigger.value, candidate, selection);
    if (!next) return;
    restoreDock?.();
    input.replaceRange(0, draft.value.length, next.value, next.bindings);
    hoverMentions?.clear();
    focus();
  },
});
onBeforeUnmount(() => unregisterTerminalSelection?.());

let stopComposerTypeToFocus: (() => void) | undefined;

onMounted(() => {
  stopComposerTypeToFocus = registerComposerTypeToFocus({
    element: () => composerEl.value,
    canFocus: () => Boolean(inputEl.value?.read()) && !props.busy,
    focus: () => inputEl.value?.focus(),
    insertText: (text) => {
      const draft = inputEl.value?.read();
      const cursor = draft?.cursor ?? props.modelValue.length;
      inputEl.value?.replaceRange(cursor, cursor, text);
    },
  });
});

onBeforeUnmount(() => {
  stopComposerTypeToFocus?.();
  stopComposerTypeToFocus = undefined;
});

let restoreFocusAfterAction = false;

function retainFocusAfterAction() {
  restoreFocusAfterAction = true;
  void nextTick(() => {
    if (!props.busy && restoreFocusAfterAction) {
      restoreFocusAfterAction = false;
      inputEl.value?.focus();
    }
  });
}

function composerMaxHeight(composer: HTMLFormElement) {
  const maxHeight = Number.parseFloat(getComputedStyle(composer).maxHeight);
  if (Number.isFinite(maxHeight) && maxHeight > 0) {
    return maxHeight;
  }
  if (composer.scrollHeight > composer.clientHeight) {
    return composer.getBoundingClientRect().height;
  }
  return 0;
}

watch(() => props.modelValue, () => {
  void nextTick(resizeInput);
}, { immediate: true });

watch(heightStep, resizeInput, { flush: "post" });
watch(compactLayout, resizeInput, { flush: "post" });
watch(inputKey, () => {
  compactOverflowExpanded.value = false;
  restoreFocusAfterAction = false;
});
watch(compact, (isCompact) => {
  if (!isCompact) compactOverflowExpanded.value = false;
});

let buttonMotions: Animation[] = [];
function cancelButtonMotions() {
  for (const motion of buttonMotions) motion.cancel();
  buttonMotions = [];
}

watch(compact, async (isCompact) => {
  const buttons = [commandButton.value, submitButton.value].filter((button): button is HTMLButtonElement => Boolean(button?.animate));
  const before = buttons.map((button) => button.getBoundingClientRect());
  cancelButtonMotions();
  if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
  await nextTick();
  if (compact.value !== isCompact) return;
  for (const [index, button] of buttons.entries()) {
    if (!button.isConnected) continue;
    const after = button.getBoundingClientRect();
    const deltaX = before[index].left - after.left;
    const deltaY = before[index].top - after.top;
    if (!deltaX && !deltaY) continue;
    buttonMotions.push(button.animate(
      [{ translate: `${deltaX}px ${deltaY}px` }, { translate: "0px 0px" }],
      { duration: 180, easing: "cubic-bezier(0.22, 1, 0.36, 1)" },
    ));
  }
});
onBeforeUnmount(cancelButtonMotions);

watch(attachments, (next, previous) => {
  for (const attachment of previous || []) {
    if (attachment.previewUrl && attachment.source.type !== "retained" && !next.some((item) => item.id === attachment.id)) URL.revokeObjectURL(attachment.previewUrl);
  }
  if (previewAttachment.value && !next.some((item) => item.id === previewAttachment.value?.id)) closeImagePreview();
  void nextTick(resizeInput);
});

function attachmentKind(file: File): "image" | "file" {
  return file.type.startsWith("image/") || /\.(?:bmp|gif|jpe?g|png|webp)$/i.test(file.name) ? "image" : "file";
}

function validateFiles(files: File[], runtimePathFiles: Set<File>, outsideWorkspaceFiles: Set<File> = new Set()) {
  const accepted: File[] = [];
  const currentBytes = attachments.value.reduce((sum, attachment) => sum + (attachment.source.type === "inline" ? attachment.size : 0), 0);
  let nextBytes = currentBytes;
  for (const file of files) {
    const kind = attachmentKind(file);
    const mime = file.type || (kind === "image" ? "image/png" : "application/octet-stream");
    const usesRuntimePath = runtimePathFiles.has(file);
    if (kind === "image" && !SUPPORTED_IMAGE_MIME.has(mime)) {
      showControlPlaneToast(t("sessions.composer.supportedImages"), "error");
      continue;
    }
    if (file.size <= 0) {
      showControlPlaneToast(t("sessions.composer.emptyFile"), "error");
      continue;
    }
    if (!usesRuntimePath && kind === "image" && file.size > MAX_ATTACHMENT_BYTES) {
      showControlPlaneToast(t("sessions.composer.imageTooLarge"), "error");
      continue;
    }
    if (!usesRuntimePath && kind === "file" && file.size >= (props.maxFileAttachmentBytes || AI_SESSION_DEFAULT_MAX_FILE_ATTACHMENT_BYTES)) {
      showControlPlaneToast(outsideWorkspaceFiles.has(file)
        ? t("sessions.composer.runtimePathOutside")
        : props.mentionContext?.runtimeType === "local"
          ? t("sessions.composer.browserPathUnavailable")
        : t("sessions.composer.fileTooLarge"), "error");
      continue;
    }
    if (attachments.value.length + accepted.length >= MAX_ATTACHMENTS) {
      showControlPlaneToast(t("sessions.composer.tooManyAttachments"), "error");
      continue;
    }
    if (!usesRuntimePath && nextBytes + file.size > MAX_TOTAL_ATTACHMENT_BYTES) {
      showControlPlaneToast(t("sessions.composer.totalTooLarge"), "error");
      continue;
    }
    if (!usesRuntimePath) nextBytes += file.size;
    accepted.push(file);
  }
  return accepted;
}

async function addFiles(files: File[], textPresentations = new Map<File, AiSessionPastedTextPresentation>()) {
  if (props.busy) {
    return;
  }
  const bridge = (window as Window & { taskHandoffDesktop?: DesktopFileBridge }).taskHandoffDesktop;
  const runtimePaths = new Map<File, string>();
  const outsideWorkspaceFiles = new Set<File>();
  if (props.mentionContext?.runtimePathAccess === "desktop-local" && bridge?.getPathForFile) {
    for (const file of files) {
      try {
        const filePath = await Promise.resolve(bridge.getPathForFile(file));
        if (filePath && runtimePathWithinWorkspace(filePath, props.mentionContext.cwd)) runtimePaths.set(file, filePath);
        else if (filePath) outsideWorkspaceFiles.add(file);
      } catch {
        // Files synthesized by the browser do not have a filesystem path and use inline rules.
      }
    }
  }
  const accepted = validateFiles(files, new Set(runtimePaths.keys()), outsideWorkspaceFiles);
  if (!accepted.length) {
    return;
  }
  void Promise.all(accepted.map((file) => readAttachment(file, runtimePaths.get(file), textPresentations.get(file)))).then((items) => {
    emit("update:attachments", [...attachments.value, ...items]);
  });
}

function runtimePathWithinWorkspace(filePath: string, workspacePath: string) {
  const candidate = normalizeAbsoluteRuntimePath(filePath);
  const root = normalizeAbsoluteRuntimePath(workspacePath);
  return Boolean(candidate && root && (root === "/" || candidate === root || candidate.startsWith(`${root}/`)));
}

function normalizeAbsoluteRuntimePath(value: string) {
  if (!value.startsWith("/")) return "";
  const segments: string[] = [];
  for (const segment of value.split("/")) {
    if (!segment || segment === ".") continue;
    if (segment === "..") segments.pop();
    else segments.push(segment);
  }
  return `/${segments.join("/")}`;
}

function readAttachment(file: File, runtimePath?: string, textPresentation?: AiSessionPastedTextPresentation): Promise<AiSessionComposerAttachment> {
  const kind = attachmentKind(file);
  const common = {
    id: `local_${Date.now()}_${Math.random().toString(16).slice(2)}`,
    kind,
    name: file.name || (kind === "image" ? "image.png" : "attachment"),
    mime: file.type || (kind === "image" ? "image/png" : "application/octet-stream"),
    size: file.size,
  };
  if (runtimePath) {
    return Promise.resolve({
      ...common,
      source: { type: "runtime-path", path: runtimePath },
      ...(kind === "image" ? { file } : {}),
      ...(kind === "image" ? { previewUrl: URL.createObjectURL(file) } : {}),
    });
  }
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.addEventListener("load", () => {
      resolve({
        ...common,
        source: { type: "inline" },
        dataUrl: String(reader.result || ""),
        file,
        textPresentation,
      });
    });
    reader.addEventListener("error", () => reject(reader.error || new Error(t("sessions.composer.readFailed"))));
    reader.readAsDataURL(file);
  });
}

function removeAttachment(id: string) {
  if (props.busy) {
    return;
  }
  emit("update:attachments", attachments.value.filter((attachment) => attachment.id !== id));
}

function formatAttachmentSize(size: number) {
  return formatBytes(size, locale.value as SupportedLocale);
}

function formatTextLength(length: number) {
  return t("sessions.composer.textLength", { count: formatNumber(length, locale.value as SupportedLocale, { maximumFractionDigits: 0 }) });
}

function openImagePreview(attachment: AiSessionComposerAttachment) {
  if (attachment.kind === "image") previewAttachment.value = attachment;
}

function closeImagePreview() {
  previewAttachment.value = undefined;
}

function attachmentProgressLabel(attachment: AiSessionComposerAttachment) {
  return t("sessions.composer.uploadProgress", { progress: Math.round((attachment.uploadProgress || 0) * 100) });
}

async function copyAttachmentImage(attachment: AiSessionComposerAttachment) {
  const source = attachment.previewUrl || attachment.dataUrl;
  if (!source || !navigator.clipboard?.write || typeof ClipboardItem === "undefined") {
    showControlPlaneToast(t("sessions.composer.copyImageFailed"), "error");
    return;
  }
  try {
    const sourceBlob = await fetch(source).then((response) => response.blob());
    const blob = sourceBlob.type === "image/png" ? sourceBlob : await imageBlobAsPng(sourceBlob);
    await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
    showControlPlaneToast(t("sessions.composer.imageCopied"), "success");
  } catch {
    showControlPlaneToast(t("sessions.composer.copyImageFailed"), "error");
  }
}

async function imageBlobAsPng(blob: Blob) {
  const bitmap = await createImageBitmap(blob);
  try {
    const canvas = document.createElement("canvas");
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Canvas is unavailable.");
    context.drawImage(bitmap, 0, 0);
    return await new Promise<Blob>((resolve, reject) => canvas.toBlob((png) => {
      if (png) resolve(png);
      else reject(new Error("Image conversion failed."));
    }, "image/png"));
  } finally {
    bitmap.close();
  }
}

function handlePaste(event: ClipboardEvent) {
  if (editing.value || props.attachmentsDisabled) return;
  if (props.busy) {
    return;
  }
  const files = Array.from(event.clipboardData?.files || []);
  if (files.length) {
    event.preventDefault();
    void addFiles(files);
    return;
  }
  const text = event.clipboardData?.getData("text/plain") || "";
  const decision = classifyAiSessionPastedText(text, pastedTextSequence.value + 1, props.maxFileAttachmentBytes || AI_SESSION_DEFAULT_MAX_FILE_ATTACHMENT_BYTES);
  if (decision.disposition === "inline") return;
  event.preventDefault();
  if (decision.disposition === "rejected") {
    showControlPlaneToast(t("sessions.composer.fileTooLarge"), "error");
    return;
  }
  pastedTextSequence.value += 1;
  const file = new globalThis.File([decision.file.text], decision.file.name, { type: decision.file.mime });
  void addFiles([file], new Map([[file, decision.file.presentation]]));
}

function handleDrop(event: DragEvent) {
  if (props.attachmentsDisabled) {
    if (event.dataTransfer?.files.length) event.preventDefault();
    return;
  }
  if (props.busy || editing.value) {
    return;
  }
  const files = Array.from(event.dataTransfer?.files || []);
  if (!files.length) {
    return;
  }
  event.preventDefault();
  void addFiles(files);
}

function submit() {
  if (props.submitHidden) return;
  if (!props.busy && canRun.value) {
    const localCommand = editing.value ? undefined : parseComposerLocalCommand(userText.value, commandTrigger.value, localActions.value);
    if (localCommand) {
      emit("localCommand", localCommand);
      retainFocusAfterAction();
      return;
    }
    const command = editing.value ? undefined : parseAiSessionCommand(userText.value, commandTrigger.value, props.mentionContext?.provider);
    if (command) {
      emit("command", command);
    } else {
      emit("run", selectedPermission.value?.value);
    }
    retainFocusAfterAction();
  }
}

function handleInputKeydown(event: KeyboardEvent) {
  if (props.busy) return;
  if (event.isComposing) return;
  const automatic = automaticMention.value;
  if (automatic && event.key === "Backspace" && !event.altKey && !event.ctrlKey && !event.metaKey) {
    const cursor = inputEl.value?.read()?.cursor;
    if (cursor === automatic.end || (cursor === automatic.end + 1 && props.modelValue[automatic.end] === " ")) {
      event.preventDefault();
      inputEl.value?.replaceRange(automatic.start, cursor, "");
      return;
    }
  }
  if (
    event.key === "Enter"
    && event.ctrlKey
    && !event.metaKey
    && !event.altKey
    && !event.shiftKey
    && canSteer.value
  ) {
    event.preventDefault();
    event.stopPropagation();
    emit("steer");
    return;
  }
  if (event.key === "ArrowDown" || event.key === "ArrowUp") {
    const moved = moveActiveMention(event.key === "ArrowDown" ? 1 : -1);
    if (moved) {
      event.preventDefault();
      event.stopPropagation();
    }
    return;
  }
  const selectActive = (event.key === "Enter" || event.key === "Tab")
    && !event.shiftKey && !event.altKey && !event.ctrlKey && !event.metaKey;
  if (commandOpen.value) {
    const command = commandCandidates.value[activeCommandIndex.value];
    if (selectActive) {
      if (command && !(props.sessionBusy && command.kind === "provider" && command.requiresIdle)) {
        event.preventDefault();
        selectComposerCommand(command);
      } else if (event.key === "Enter") {
        event.preventDefault();
      }
      return;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      commandOpen.value = false;
      return;
    }
    if (event.key === "Tab") return;
  }
  if (mentions.open.value) {
    const candidate = activeMentionEntry.value?.candidate;
    if (selectActive) {
      if (candidate) {
        event.preventDefault();
        selectMention(candidate);
      } else if (event.key === "Enter") {
        event.preventDefault();
      }
      return;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      mentions.close();
      return;
    }
    if (event.key === "Tab") return;
  }
  if (
    event.key === "Tab"
    && !event.shiftKey
    && !event.altKey
    && !event.ctrlKey
    && !event.metaKey
    && !event.isComposing
    && suggestionVisible.value
    && !hoverMentionVisible.value
  ) {
    event.preventDefault();
    event.stopPropagation();
    acceptNextInputSuggestion();
    return;
  }
  if (
    event.key === "Tab"
    && !event.shiftKey
    && !event.altKey
    && !event.ctrlKey
    && !event.metaKey
    && !event.isComposing
    && hoverMentionVisible.value
  ) {
    event.preventDefault();
    event.stopPropagation();
    acceptHoverMention();
    return;
  }
  if (event.key !== "Enter" || event.shiftKey || event.isComposing) {
    return;
  }
  if (props.submitHidden) return;
  event.preventDefault();
  if (editing.value ? !props.modelValue.trim() : !hasDraft.value) {
    return;
  }
  submit();
}

function acceptNextInputSuggestion() {
  if (!suggestionVisible.value) return;
  rememberConsumedSuggestion(nextInputSuggestionKey.value);
  inputEl.value?.replaceRange(0, props.modelValue.length, props.nextInputSuggestion!.text);
}

function acceptHoverMention() {
  const candidate = hoverMentionCandidate.value;
  if (!hoverMentionVisible.value || !candidate) return;
  const draft = inputEl.value?.read();
  if (draft?.cursor === undefined) return;
  const result = insertMentionCandidate({
    value: draft.value,
    cursor: draft.cursor,
    trigger: mentionTrigger.value,
    candidate,
    bindReference: props.mentionContext && candidate.kind !== "th-mini-app"
      ? supportsAiSessionMentionReferenceKind(props.mentionContext.mentions, candidate.kind)
      : false,
  });
  if (!result) return;
  const binding = result.binding
    ? { ...result.binding, start: result.binding.start - draft.cursor, end: result.binding.end - draft.cursor }
    : undefined;
  inputEl.value?.replaceRange(draft.cursor, draft.cursor, result.inserted, binding ? [binding] : []);
  hoverMentions?.clear();
}

function moveActiveMention(direction: 1 | -1) {
  if (props.busy) return false;
  if (commandOpen.value) {
    const length = commandCandidates.value.length;
    if (!length) return false;
    activeCommandIndex.value = (activeCommandIndex.value + direction + length) % length;
    void nextTick(() => document.querySelector(".ai-session-mention-popover__item--active")?.scrollIntoView({ block: "nearest" }));
    return true;
  }
  if (!mentions.open.value) return false;
  const entries = mentionListEntries.value;
  const length = entries.length;
  if (!length) return false;
  const nextIndex = (activeMentionIndex.value + direction + length) % length;
  activeMentionKey.value = entries[nextIndex]!.key;
  void nextTick(() => document.querySelector(".ai-session-mention-popover__item--active")?.scrollIntoView({ block: "nearest" }));
  return true;
}

function handleComposerInput(draft: ReturnType<typeof composerDraft>) {
  emit("update:modelValue", draft.value);
  emit("update:mentionBindings", draft.bindings);
  resizeInput();
}

function updateOverlayMenu({ value, cursor, bindings }: ReturnType<typeof composerDraft>) {
  if (props.busy || cursor === undefined) {
    mentions.close();
    commandOpen.value = false;
    return;
  }
  const commandText = withoutAutomaticMention(value, bindings, props.automaticMentionId).value;
  const commandToken = commandTokenAt(commandText, cursor - (value.length - commandText.length), commandTrigger.value);
  if (commandToken && (providerCommandsEnabled.value || localActions.value.length > 0)) {
    mentions.close();
    if (!commandOpen.value || commandQuery.value !== commandToken.query) activeCommandIndex.value = 0;
    commandOpen.value = true;
    commandQuery.value = commandToken.query;
    return;
  }
  commandOpen.value = false;
  const token = mentionTokenAt(value, cursor, mentionTrigger.value);
  if (!token || bindings.some((binding) => binding.start < token.end && binding.end > token.start)) {
    mentions.close();
    return;
  }
  if (!mentions.open.value) activeMentionKey.value = "";
  void mentions.show(token.query);
}

function openCommandMenu() {
  if (commandLauncherDisabled.value) return;
  const trigger = commandTrigger.value;
  inputEl.value?.replaceRange(props.modelValue.length, props.modelValue.length, trigger);
  mentions.close();
  commandOpen.value = true;
  commandQuery.value = "";
  activeCommandIndex.value = 0;
}

function selectComposerCommand(command: AiSessionComposerCommandCandidate, event?: Event) {
  event?.preventDefault();
  if (props.busy) return;
  if (props.sessionBusy && command.kind === "provider" && command.requiresIdle) return;
  commandOpen.value = false;
  commandQuery.value = "";
  activeCommandIndex.value = 0;
  if (command.selection === "complete") {
    const trigger = commandTrigger.value;
    const text = userText.value;
    const token = commandTokenAt(text, trigger.length, trigger);
    if (!token) return;
    const offset = props.modelValue.length - text.length;
    const end = token.end + Number(text[token.end] === " ");
    inputEl.value?.replaceRange(offset + token.start, offset + end, `${trigger}${command.name} `);
    return;
  }
  inputEl.value?.replaceRange(0, props.modelValue.length, "");
  if (command.kind === "local") emit("localCommand", { action: command.name });
  else emit("command", { command: command.name });
  retainFocusAfterAction();
}

function commandIcon(command: AiSessionComposerCommandCandidate) {
  if (command.kind === "provider") {
    if (command.name === "review") return ScanSearch;
    if (command.name === "rename") return Pencil;
    if (command.name === "goal") return Target;
    return Minimize2;
  }
  if (command.name === "side") return MessagesSquare;
  if (command.name === "browser") return Globe2;
  if (command.name === "files") return Folder;
  if (command.name === "diff") return FileDiff;
  if (command.name === "resume") return History;
  if (command.name === "terminal") return SquareTerminal;
  if (command.name === "fork") return Split;
  return Plus;
}

function selectMention(candidate: ComposerMentionCandidate, event?: Event) {
  event?.preventDefault();
  if (props.busy) return;
  const draft = inputEl.value?.read();
  if (draft?.cursor === undefined) return;
  const active = mentionTokenAt(draft.value, draft.cursor, mentionTrigger.value);
  if (!active || draft.bindings.some((binding) => binding.start < active.end && binding.end > active.start)) return;
  const result = replaceMentionToken({
    value: draft.value,
    cursor: draft.cursor,
    trigger: mentionTrigger.value,
    candidate,
    bindings: [],
    bindReference: props.mentionContext && candidate.kind !== "th-mini-app"
      ? supportsAiSessionMentionReferenceKind(props.mentionContext.mentions, candidate.kind)
      : false,
  });
  if (!result) return;
  inputEl.value?.replaceRange(active.start, active.end, result.value.slice(active.start, result.cursor),
    result.bindings.map((binding) => ({ ...binding, start: binding.start - active.start, end: binding.end - active.start })));
  mentions.close();
}

function mentionIcon(candidate: ComposerMentionCandidate) {
  if (candidate.kind === "plugin") return Puzzle;
  if (candidate.kind === "skill") return WandSparkles;
  if (candidate.kind === "file") return File;
  if (candidate.kind === "directory") return Folder;
  if (candidate.kind === "app" || candidate.kind === "th-mini-app") return AppWindow;
  if (candidate.kind === "terminal") return SquareTerminal;
  if (candidate.kind === "instance") return Boxes;
  if (candidate.kind === "ai-session") return MessagesSquare;
  if (candidate.kind === "browser-tab") return Globe2;
  return Box;
}

function mentionIconUrl(candidate: ComposerMentionCandidate) {
  return "icon" in candidate ? candidate.icon : undefined;
}

function mentionCandidatePreview(candidate: ComposerMentionCandidate) {
  if (candidate.kind === "instance") return instanceMentionDescription(candidate, t);
  if (candidate.kind === "ai-session") return aiSessionMentionDescription(candidate, translateStatus(aiSessionStatusKeys, candidate.status, t));
  if (candidate.kind === "terminal") {
    return [candidate.status, candidate.cwd].filter(Boolean).join(" · ");
  }
  if (candidate.kind === "browser-tab") {
    return [candidate.status, candidate.pageHost, candidate.url].filter(Boolean).join(" · ");
  }
  return candidate.description || candidate.path;
}

function activateMentionCandidate(candidate: ComposerMentionCandidate) {
  const key = mentionCandidateKey(candidate);
  if (mentionListEntries.value.some((entry) => entry.key === key)) activeMentionKey.value = key;
}

function isActiveMention(candidate: ComposerMentionCandidate) {
  return activeMentionEntry.value?.key === mentionCandidateKey(candidate);
}

watch(mentionTrigger, () => mentions.close());
watch(commandTrigger, () => { commandOpen.value = false; });
watch(() => props.busy, (busy) => {
  if (busy) {
    mentions.close();
    commandOpen.value = false;
  } else if (restoreFocusAfterAction) {
    restoreFocusAfterAction = false;
    focus();
  }
});
</script>

<template>
  <form ref="composerEl" class="ai-session-composer" :class="{ 'is-compact': compactLayout }" :style="{ '--ai-composer-min-rows': composerMinRows }" :aria-busy="busy" @drop="handleDrop" @dragover.prevent @submit.prevent="submit">
    <div class="ai-session-composer__height-hover-zone">
      <button
        type="button"
        class="ai-session-composer__height-handle"
        role="separator"
        aria-orientation="horizontal"
        :aria-label="heightLabel"
        :title="heightLabel"
        :aria-valuemin="minHeightStep"
        :aria-valuemax="AI_SESSION_COMPOSER_MAX_ROWS"
        :aria-valuenow="heightStep"
        :aria-valuetext="heightLabel"
        @pointerdown="startComposerHeightResize"
        @keydown="handleComposerHeightKeydown"
      />
    </div>
    <div
      v-if="attachments.length"
      v-horizontal-overflow
      class="ai-session-composer__attachments"
      @scroll="updateHorizontalOverflowFromEvent"
      @wheel="scrollHorizontalOverflow"
    >
      <figure v-for="attachment in attachments" :key="attachment.id" :class="{ 'ai-session-composer__file': attachment.kind === 'file' || !(attachment.previewUrl || attachment.dataUrl) }">
        <ContextMenu v-if="attachment.kind === 'image' && (attachment.previewUrl || attachment.dataUrl)">
          <ContextMenuTrigger as-child>
            <button
              type="button"
              class="ai-session-composer__image-trigger"
              :title="t('sessions.composer.previewImage', { name: attachment.name })"
              :aria-label="t('sessions.composer.previewImage', { name: attachment.name })"
              @click="openImagePreview(attachment)"
            >
              <img :alt="attachment.name" :src="attachment.previewUrl || attachment.dataUrl" />
            </button>
          </ContextMenuTrigger>
          <ContextMenuContent>
            <ContextMenuItem @select="copyAttachmentImage(attachment)">
              <Copy />
              <span>{{ t("sessions.composer.copyImage") }}</span>
            </ContextMenuItem>
          </ContextMenuContent>
        </ContextMenu>
        <template v-else>
          <span class="ai-session-composer__file-icon">
            <FileText v-if="attachment.textPresentation" :size="22" />
            <File v-else :size="22" />
          </span>
          <figcaption>
            <strong :title="attachment.name">{{ attachment.name }}</strong>
            <span v-if="attachment.textPresentation" class="ai-session-composer__file-summary" :title="attachment.textPresentation.summary || t('sessions.composer.blankPastedText')">
              {{ attachment.textPresentation.summary || t("sessions.composer.blankPastedText") }}
            </span>
            <span>
              <template v-if="attachment.textPresentation">{{ formatTextLength(attachment.textPresentation.codePointLength) }} · </template>{{ formatAttachmentSize(attachment.size) }}<template v-if="attachment.source.type === 'runtime-path'"> · {{ t("sessions.composer.localPath") }}</template>
            </span>
          </figcaption>
        </template>
        <div
          v-if="attachment.uploadState === 'uploading'"
          class="ai-session-composer__upload-progress"
          role="progressbar"
          :aria-label="attachmentProgressLabel(attachment)"
          aria-valuemin="0"
          aria-valuemax="100"
          :aria-valuenow="Math.round((attachment.uploadProgress || 0) * 100)"
        >
          <span>{{ Math.round((attachment.uploadProgress || 0) * 100) }}%</span>
          <i :style="{ width: `${Math.round((attachment.uploadProgress || 0) * 100)}%` }" />
        </div>
        <button class="ai-session-composer__remove" type="button" :title="t('sessions.composer.removeAttachment')" :aria-label="t('sessions.composer.removeAttachment')" :disabled="busy" @click="removeAttachment(attachment.id)">
          <X :size="14" />
        </button>
      </figure>
    </div>
    <AiSessionImagePreview
      :open="Boolean(previewAttachment)"
      :src="previewAttachment?.previewUrl || previewAttachment?.dataUrl"
      :alt="previewAttachment?.name"
      :copyable="Boolean(previewAttachment)"
      @update:open="(open) => { if (!open) closeImagePreview(); }"
      @copy="previewAttachment && copyAttachmentImage(previewAttachment)"
    />
    <Popover :open="overlayOpen" @update:open="(open) => { if (!open) { mentions.close(); commandOpen = false; } }">
      <PopoverAnchor as-child>
        <div class="ai-session-composer__input-anchor">
          <AiSessionComposerInput
            :key="inputKey"
            ref="inputEl"
            :value="modelValue"
            :bindings="mentionBindings"
            :style="suggestionInputStyle"
            :disabled="busy"
            :placeholder="displayedPlaceholder"
            :described-by="inputHintDescribedBy"
            @focusin="inputFocused = true"
            @focusout="inputFocused = false"
            @keydown="handleInputKeydown"
            @edit="handleComposerInput"
            @cursor="updateOverlayMenu"
            @ready="resizeInput"
            @paste="handlePaste"
          />
          <span v-if="suggestionVisible" :id="suggestionHintId" class="ai-session-composer__suggestion-hint">
            {{ t('sessions.composer.acceptSuggestionHint') }}
          </span>
          <span v-if="hoverMentionVisible" :id="hoverMentionHintId" class="ai-session-composer__suggestion-hint">
            {{ t('sessions.composer.acceptHoverMentionHint', { name: hoverMentionCandidate!.name }) }}
          </span>
          <Transition
            name="ai-session-composer__input-hint"
            mode="out-in"
            @after-enter="bindInputHintBadgeMeasure"
            @after-leave="releaseInputHintBadgeMeasure"
          >
            <div v-if="inputHintBadgeMode" :key="inputHintBadgeMode" class="ai-session-composer__input-hint">
              <button
                v-if="inputHintBadgeMode === 'hover-mention'"
                ref="inputHintBadgeEl"
                type="button"
                class="ai-session-composer__suggestion-badge ai-session-composer__mention-hint"
                :aria-label="t('sessions.composer.acceptHoverMentionHint', { name: hoverMentionCandidate!.name })"
                :title="t('sessions.composer.acceptHoverMentionHint', { name: hoverMentionCandidate!.name })"
                @mousedown.prevent
                @click="acceptHoverMention"
              >
                <component :is="mentionIcon(hoverMentionCandidate!)" :size="12" class="ai-session-composer__suggestion-icon" />
                <span ref="hoverMentionNameEl" class="ai-session-composer__mention-hint-name">{{ hoverMentionCandidate!.name }}</span>
                <kbd class="ai-session-composer__suggestion-key">{{ t('sessions.composer.suggestionKey') }}</kbd>
              </button>
              <TooltipProvider v-else-if="inputHintBadgeMode === 'suggestion-error'" :delay-duration="200">
                <Tooltip>
                  <TooltipTrigger as-child>
                    <button
                      ref="inputHintBadgeEl"
                      type="button"
                      class="ai-session-composer__suggestion-badge ai-session-composer__suggestion-badge--error"
                      :aria-label="t('sessions.composer.suggestionErrorAria', { reason: nextInputSuggestionError!.message })"
                      :title="nextInputSuggestionError!.message"
                      @click="emit('openSuggestionSettings')"
                    >
                      <TriangleAlert :size="12" class="ai-session-composer__suggestion-icon" />
                      <span class="ai-session-composer__suggestion-label">{{ t('sessions.composer.suggestionErrorLabel') }}</span>
                    </button>
                  </TooltipTrigger>
                  <TooltipContent class="ai-session-composer__suggestion-error-tooltip" side="top" align="end" :side-offset="8">
                    <strong>{{ t('sessions.composer.suggestionErrorLabel') }}</strong>
                    <span>{{ nextInputSuggestionError!.message }}</span>
                    <small>{{ t('sessions.composer.suggestionErrorHint') }}</small>
                  </TooltipContent>
                </Tooltip>
              </TooltipProvider>
              <button
                v-else
                ref="inputHintBadgeEl"
                type="button"
                class="ai-session-composer__suggestion-badge"
                :aria-label="t('sessions.composer.acceptSuggestionHint')"
                :title="t('sessions.composer.acceptSuggestionHint')"
                @click="acceptNextInputSuggestion"
              >
                <WandSparkles :size="12" class="ai-session-composer__suggestion-icon" />
                <span class="ai-session-composer__suggestion-label">{{ t('sessions.composer.suggestionLabel') }}</span>
                <kbd class="ai-session-composer__suggestion-key">{{ t('sessions.composer.suggestionKey') }}</kbd>
              </button>
            </div>
          </Transition>
        </div>
      </PopoverAnchor>
      <PopoverContent
        class="ai-session-mention-popover"
        data-ai-session-composer-overlay
        :data-active-index="activeMentionIndex"
        side="top"
        align="start"
        :side-offset="8"
        @open-auto-focus.prevent
        @close-auto-focus.prevent
      >
        <ScrollArea
          type="auto"
          :horizontal="false"
          class="ai-session-mention-popover__list"
          role="listbox"
          :style="{ '--ai-session-mention-list-height': `${overlayListHeight}px` }"
        >
          <template v-if="commandOpen">
            <div v-if="!commandCandidates.length" class="ai-session-mention-popover__state">{{ t("sessions.composer.noMatches") }}</div>
            <section v-else class="ai-session-mention-popover__group" role="group" :aria-label="t('sessions.composer.commands')">
              <div class="ai-session-mention-popover__group-label">{{ t("sessions.composer.commands") }}</div>
              <button
                v-for="(command, index) in commandCandidates"
                :key="command.key"
                type="button"
                role="option"
                class="ai-session-mention-popover__item"
                :class="{ 'ai-session-mention-popover__item--active': activeCommandIndex === index }"
                :disabled="sessionBusy && command.kind === 'provider' && command.requiresIdle"
                :aria-selected="activeCommandIndex === index"
                @mouseenter="activeCommandIndex = index"
                @mousedown.prevent
                @click="selectComposerCommand(command, $event)"
              >
                <span class="ai-session-mention-popover__icon"><component :is="commandIcon(command)" :size="12" /></span>
                <span class="ai-session-mention-popover__copy">
                  <strong>{{ commandTrigger }}{{ command.name }}</strong>
                  <span>{{ t(command.descriptionKey) }}<template v-if="sessionBusy && command.kind === 'provider' && command.requiresIdle"> · {{ t("sessions.composer.availableIdle") }}</template></span>
                </span>
              </button>
            </section>
          </template>
          <div v-else-if="mentions.loading.value && !mentions.candidates.value.length && !hoverMentionEntry" class="ai-session-mention-popover__state">{{ t("sessions.composer.loading") }}</div>
          <div v-else-if="mentions.error.value && !mentions.candidates.value.length && !hoverMentionEntry" class="ai-session-mention-popover__state ai-session-mention-popover__state--error">{{ mentions.error.value }}</div>
          <div v-else-if="mentions.resourceError.value && !groupedMentionCandidates.length && !hoverMentionEntry" class="ai-session-mention-popover__state ai-session-mention-popover__state--error">{{ mentions.resourceError.value }}</div>
          <div v-else-if="!groupedMentionCandidates.length && !hoverMentionEntry" class="ai-session-mention-popover__state">{{ t("sessions.composer.noMatches") }}</div>
          <button
            v-if="hoverMentionEntry"
            type="button"
            role="option"
            class="ai-session-mention-popover__item ai-session-mention-popover__item--hover"
            :class="{ 'ai-session-mention-popover__item--active': activeMentionEntry?.key === hoverMentionEntry.key }"
            :aria-selected="activeMentionEntry?.key === hoverMentionEntry.key"
            @mouseenter="activeMentionKey = hoverMentionEntry.key"
            @mousedown.prevent
            @click="selectMention(hoverMentionEntry.candidate, $event)"
          >
            <span class="ai-session-mention-popover__icon">
              <img v-if="mentionIconUrl(hoverMentionEntry.candidate)" :src="mentionIconUrl(hoverMentionEntry.candidate)" alt="" />
              <component :is="mentionIcon(hoverMentionEntry.candidate)" v-else :size="12" />
            </span>
            <span class="ai-session-mention-popover__copy">
              <strong>{{ hoverMentionEntry.candidate.name }}</strong>
              <span>{{ mentionCandidatePreview(hoverMentionEntry.candidate) }}</span>
            </span>
          </button>
          <section v-for="group in groupedMentionCandidates" :key="group.kind" class="ai-session-mention-popover__group" role="group" :aria-label="group.label">
            <div class="ai-session-mention-popover__group-label">{{ group.label }}</div>
              <button
                v-for="candidate in group.candidates"
                :key="`${candidate.kind}:${candidate.path}`"
                type="button"
                role="option"
                class="ai-session-mention-popover__item"
                :class="{ 'ai-session-mention-popover__item--active': isActiveMention(candidate) }"
                :aria-selected="isActiveMention(candidate)"
                @mouseenter="activateMentionCandidate(candidate)"
                @mousedown.prevent
                @click="selectMention(candidate, $event)"
              >
                <span class="ai-session-mention-popover__icon">
                  <img v-if="mentionIconUrl(candidate)" :src="mentionIconUrl(candidate)" alt="" />
                  <component :is="mentionIcon(candidate)" v-else :size="12" />
                </span>
                <span class="ai-session-mention-popover__copy">
                  <strong>{{ candidate.name }}</strong>
                  <span>{{ mentionCandidatePreview(candidate) }}</span>
                </span>
              </button>
            <p v-for="diagnostic in group.diagnostics" :key="diagnostic.code" class="ai-session-mention-popover__diagnostic">{{ diagnostic.message }}</p>
          </section>
          <p v-if="mentions.resourceError.value && groupedMentionCandidates.length" class="ai-session-mention-popover__diagnostic">{{ mentions.resourceError.value }}</p>
        </ScrollArea>
      </PopoverContent>
    </Popover>
    <DefinePermissions>
      <ScrollArea class="ai-session-composer-menu-scroll" type="auto" :horizontal="false">
        <DropdownMenuItem
          v-for="option in permissionOptions"
          :key="option.value"
          class="ai-session-permission-menu__item"
          :data-danger="option.danger || undefined"
          @select="permissionMode = option.value"
        >
          <component :is="option.icon" />
          <span class="ai-session-permission-menu__copy">
            <strong>{{ option.label }}</strong>
            <small>{{ option.description }}</small>
          </span>
          <Check v-if="permissionMode === option.value" class="ai-session-permission-menu__check" />
        </DropdownMenuItem>
      </ScrollArea>
    </DefinePermissions>
    <DefineTriggers>
      <template v-if="sessionTriggers">
        <DropdownMenuLabel>{{ t("triggers.session.current") }}</DropdownMenuLabel>
        <ScrollArea class="ai-session-composer-menu-scroll" type="auto" :horizontal="false">
          <DropdownMenuItem v-if="!sessionTriggers.length" disabled>{{ t("triggers.session.empty") }}</DropdownMenuItem>
          <template v-for="trigger in sessionTriggers" :key="trigger.sessionTriggerId">
            <DropdownMenuItem
              class="ai-session-session-trigger-menu__item"
              :disabled="sessionTriggersBusy || sessionTriggersCanMutate === false"
            >
              <Zap />
              <span class="ai-session-session-trigger-menu__copy">
                <strong>{{ trigger.name }}</strong>
                <small>{{ sessionTriggerStateLabel(trigger.state) }}</small>
              </span>
              <button
                type="button"
                class="ai-session-session-trigger-menu__delete"
                :aria-label="t('triggers.session.remove')"
                :title="t('triggers.session.remove')"
                :disabled="sessionTriggersBusy || sessionTriggersCanMutate === false"
                @click.stop="emit('removeSessionTrigger', trigger.sessionTriggerId)"
                @pointerdown.stop
              >
                <Trash2 :size="14" />
              </button>
            </DropdownMenuItem>
          </template>
        </ScrollArea>
        <DropdownMenuSeparator v-if="sessionTriggerTemplates?.length" />
        <DropdownMenuSub v-if="sessionTriggerTemplates?.length">
          <DropdownMenuSubTrigger>{{ t("triggers.session.applyTemplate") }}</DropdownMenuSubTrigger>
          <DropdownMenuSubContent class="ai-session-session-trigger-template-menu" :collision-padding="12">
            <ScrollArea class="ai-session-composer-menu-scroll" type="auto" :horizontal="false">
              <DropdownMenuItem
                v-for="template in sessionTriggerTemplates"
                :key="template.templateId"
                :disabled="sessionTriggersBusy || sessionTriggersCanMutate === false || !template.templateId"
                @select="template.templateId && emit('applySessionTriggerTemplate', template.templateId)"
              >
                <Zap />
                <span>{{ template.name }}</span>
              </DropdownMenuItem>
            </ScrollArea>
          </DropdownMenuSubContent>
        </DropdownMenuSub>
      </template>
    </DefineTriggers>
    <DefineModels>
      <AiSessionModelMenu
        :agent="provider"
        :model-groups="modelGroups"
        :builtin-model-groups="builtinModelGroups"
        :codex-subscription="codexSubscription"
        :builtin-provider-supported="builtinProviderSupported"
        :builtin-provider-state="builtinProviderState"
        :model-selection="displayedModelSelection"
        :reasoning-effort="reasoningEffort"
        :reasoning-effort-enabled="reasoningEffortEnabled"
        :no-model-configured="noModelConfigured"
        :submenu="compactLayout"
        @select-model="emit('selectModel', $event)"
        @select-reasoning-effort="emit('selectReasoningEffort', $event)"
        @open-model-settings="emit('openModelSettings')"
        @open-subscription-settings="emit('openSubscriptionSettings')"
      />
    </DefineModels>
    <div class="ai-session-composer__toolbar">
      <div v-if="editingLabel" class="ai-session-composer__editing">
        <Pencil :size="15" />
        <span>{{ editingLabel }}</span>
        <button type="button" :title="cancelEditLabel || t('sessions.composer.cancelQueuedEdit')" :aria-label="cancelEditLabel || t('sessions.composer.cancelQueuedEdit')" :disabled="busy" @click="emit('cancelEdit')">
          <X :size="15" />
        </button>
      </div>
      <div v-else class="ai-session-composer__leading">
        <button
          ref="commandButton"
          type="button"
          class="ai-session-composer__tool"
          :title="t('sessions.composer.commands')"
          :aria-label="t('sessions.composer.openCommands')"
          :disabled="commandLauncherDisabled"
          @click="openCommandMenu"
        >
          <Plus :size="18" />
        </button>
        <template v-if="!compactLayout">
          <DropdownMenu v-if="permissionOptions.length">
            <DropdownMenuTrigger as-child>
              <button
                type="button"
                class="ai-session-composer__permission-trigger"
                :data-danger="selectedPermission.danger || undefined"
                :disabled="busy || sessionBusy"
                :aria-label="t('sessions.composer.permissionMode', { mode: selectedPermission.label })"
                :title="t('sessions.composer.choosePermission')"
              >
                <component :is="selectedPermission.icon" :size="16" />
                <span>{{ selectedPermission.label }}</span>
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent class="ai-session-permission-menu" side="top" align="start" :side-offset="8">
              <PermissionItems />
            </DropdownMenuContent>
          </DropdownMenu>
          <DropdownMenu v-if="sessionTriggers">
            <DropdownMenuTrigger as-child>
              <button
                type="button"
                class="ai-session-composer__session-trigger-trigger"
                :class="{ 'has-count': sessionTriggers.length }"
                :aria-label="t('triggers.session.entry', { count: sessionTriggers.length })"
                :title="t('triggers.session.entry', { count: sessionTriggers.length })"
              >
                <Zap :size="16" />
                <span v-if="sessionTriggers.length" class="ai-session-composer__session-trigger-count">{{ sessionTriggers.length }}</span>
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent class="ai-session-session-trigger-menu" side="top" align="start" :side-offset="8">
              <TriggerItems />
            </DropdownMenuContent>
          </DropdownMenu>
        </template>
      </div>
      <div class="ai-session-composer__actions">
        <slot name="before-actions" />
        <button
          v-if="canSteer"
          type="button"
          class="ai-session-composer__tool"
          :title="t('sessions.composer.steerTurnShortcut')"
          :aria-label="t('sessions.composer.steerTurnShortcut')"
          :disabled="busy"
          @click="emit('steer')"
        >
          <CornerDownRight :size="18" />
        </button>
        <DropdownMenu v-if="compactLayout">
          <DropdownMenuTrigger as-child>
            <button
              type="button"
              class="ai-session-composer__tool"
              :aria-label="t('sessions.composer.options')"
              :title="t('sessions.composer.options')"
            >
              <SlidersHorizontal :size="16" />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent class="ai-session-composer-options" side="top" align="end" :side-offset="8" :collision-padding="12">
            <slot name="options" />
            <DropdownMenuSub v-if="!editingLabel && sessionTriggers">
              <DropdownMenuSubTrigger>
                <Zap />
                <span>{{ t('triggers.session.entry', { count: sessionTriggers.length }) }}</span>
              </DropdownMenuSubTrigger>
              <DropdownMenuSubContent class="ai-session-session-trigger-menu" :collision-padding="12">
                <TriggerItems />
              </DropdownMenuSubContent>
            </DropdownMenuSub>
            <DropdownMenuSub v-if="!editingLabel && permissionOptions.length">
              <DropdownMenuSubTrigger :disabled="busy || sessionBusy" :data-danger="selectedPermission.danger || undefined">
                <component :is="selectedPermission.icon" />
                <span>{{ t('sessions.composer.permissionMode', { mode: selectedPermission.label }) }}</span>
              </DropdownMenuSubTrigger>
              <DropdownMenuSubContent class="ai-session-permission-menu" :collision-padding="12">
                <PermissionItems />
              </DropdownMenuSubContent>
            </DropdownMenuSub>
            <DropdownMenuItem v-if="modelSelectionLocked" disabled :title="t('sessions.composer.modelSelectionUnavailable')">
              <Waypoints />
              <span>{{ t('sessions.composer.modelSelectionTitle', { model: displayedModelName }) }}</span>
            </DropdownMenuItem>
            <DropdownMenuItem v-else-if="noModelAvailable" :disabled="busy || sessionBusy || modelSelectionPending" @select="emit('openModelSettings')">
              <Waypoints />
              <span>{{ t('sessions.composer.noModelConfigured') }} · {{ t('sessions.composer.openModelSettings') }}</span>
            </DropdownMenuItem>
            <DropdownMenuSub v-else>
              <DropdownMenuSubTrigger :disabled="modelMenuDisabled">
                <LoaderCircle v-if="modelSelectionPending" class="animate-spin motion-reduce:animate-none" />
                <Waypoints v-else />
                <span>{{ t('sessions.composer.modelSelectionTitle', { model: displayedModelName }) }}</span>
              </DropdownMenuSubTrigger>
              <ModelMenu />
            </DropdownMenuSub>
          </DropdownMenuContent>
        </DropdownMenu>
        <template v-else>
          <TooltipProvider v-if="modelSelectionLocked" :delay-duration="200">
            <Tooltip>
              <TooltipTrigger as-child>
                <button
                  type="button"
                  class="ai-session-composer__model-trigger"
                  disabled
                  :aria-label="t('sessions.composer.modelSelectionTitle', { model: displayedModelName })"
                >
                  <span>{{ displayedModelName }}</span>
                </button>
              </TooltipTrigger>
              <TooltipContent side="top" :side-offset="8">{{ t("sessions.composer.modelSelectionUnavailable") }}</TooltipContent>
            </Tooltip>
          </TooltipProvider>
          <TooltipProvider v-else-if="noModelAvailable" :delay-duration="200">
            <Tooltip>
              <TooltipTrigger as-child>
                <button
                  type="button"
                  class="ai-session-composer__model-trigger"
                  :aria-label="t('sessions.composer.noModelConfigured')"
                  :disabled="busy || sessionBusy || modelSelectionPending"
                  @click="emit('openModelSettings')"
                >
                  <span>{{ t("sessions.composer.noModelConfigured") }}</span>
                </button>
              </TooltipTrigger>
              <TooltipContent side="top" :side-offset="8">{{ t("sessions.composer.openModelSettings") }}</TooltipContent>
            </Tooltip>
          </TooltipProvider>
          <DropdownMenu v-else-if="modelOptions.length || reasoningEffortEnabled || showSubscriptionEntry" @update:open="updateModelMenuOpen">
            <DropdownMenuTrigger as-child>
              <button
                ref="modelTriggerEl"
                type="button"
                class="ai-session-composer__model-trigger"
                :disabled="modelMenuDisabled"
                :aria-label="t('sessions.composer.modelSelectionTitle', { model: displayedModelName })"
                :aria-busy="modelSelectionPending || undefined"
                @pointerenter="showModelSummaryTooltip"
                @pointerleave="hideModelSummaryTooltip"
              >
                <LoaderCircle v-if="modelSelectionPending" class="animate-spin motion-reduce:animate-none" :size="14" />
                <span>{{ displayedModelName }}</span>
              </button>
            </DropdownMenuTrigger>
            <TooltipProvider :delay-duration="200">
              <Tooltip :open="modelSummaryTooltipOpen">
                <TooltipTrigger
                  :reference="modelTriggerEl"
                  as="span"
                  aria-hidden="true"
                  class="ai-session-composer__model-tooltip-anchor"
                />
                <TooltipContent class="ai-session-model-summary-tooltip" align="end" side="top" :side-offset="8">
                  <dl>
                    <div>
                      <dt>{{ t("sessions.composer.provider") }}</dt>
                      <dd>{{ displayedProviderName }}</dd>
                    </div>
                    <div>
                      <dt>{{ t("sessions.composer.model") }}</dt>
                      <dd>{{ displayedModelLabel }}</dd>
                    </div>
                    <div>
                      <dt>{{ t("sessions.composer.reasoningEffort") }}</dt>
                      <dd>{{ reasoningEffort || t("sessions.composer.selectionNotSet") }}</dd>
                    </div>
                  </dl>
                </TooltipContent>
              </Tooltip>
            </TooltipProvider>
            <ModelMenu />
          </DropdownMenu>
        </template>
        <button
          v-if="!submitHidden"
          ref="submitButton"
          type="submit"
          class="ai-session-composer__primary"
          :data-action="actionKind"
          :disabled="busy || !canRun"
          :title="actionTitle"
          :aria-label="actionTitle"
        >
          <LoaderCircle v-if="busy" class="animate-spin motion-reduce:animate-none" :size="18" />
          <ArrowUp v-else-if="actionKind === 'send'" :size="18" />
          <Check v-else-if="actionKind === 'save'" :size="17" />
          <Square v-else :size="16" />
        </button>
      </div>
    </div>
  </form>
</template>

<style scoped>
.ai-session-composer {
  container: ai-session-composer / inline-size;
  position: relative;
  display: flex;
  flex-direction: column;
  min-width: 0;
  max-height: min(360px, calc(100vh - 96px));
  overflow: hidden;
  border: 1px solid var(--ai-composer-border, var(--border));
  border-radius: var(--ai-composer-radius, 20px);
  background: var(--ai-composer-bg, var(--background));
  box-shadow: var(--ai-composer-shadow, none);
  --ai-composer-stop-bg: color-mix(in srgb, var(--ai-composer-text, currentColor) 10%, transparent);
  --ai-composer-stop-text: var(--ai-composer-text, currentColor);
  --ai-composer-input-chrome: 20px;
  --ai-composer-input-font-size: 14px;
  --ai-composer-input-line-height: 1.45;
}

.ai-session-composer.is-compact {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr) auto;
  grid-template-rows: auto minmax(42px, auto);
  grid-template-areas: "files files files" "leading input actions";
  align-items: center;
}

.is-compact .ai-session-composer__attachments {
  grid-area: files;
}

.is-compact .ai-session-composer__toolbar {
  display: contents;
}

.is-compact :is(.ai-session-composer__leading, .ai-session-composer__editing) {
  grid-area: leading;
  padding-left: 6px;
}

.is-compact .ai-session-composer__editing {
  max-width: min(35cqi, 180px);
}

.is-compact .ai-session-composer__input-anchor {
  grid-area: input;
  --ai-composer-input-chrome: 0px;
}

.is-compact .ai-session-composer__input-anchor :deep(.ai-session-composer-input) {
  --ai-session-composer-input-padding: 0 var(--ai-composer-input-padding-right, 4px) 0 6px;
}

.is-compact .ai-session-composer__input-hint {
  top: 50%;
  right: 4px;
  max-width: calc(100% - 8px);
  transform: translateY(-50%);
}

.is-compact .ai-session-composer__actions {
  grid-area: actions;
  gap: 4px;
  padding-right: 6px;
}

:global(.ai-session-composer-options) {
  width: min(256px, var(--reka-dropdown-menu-content-available-width));
}

:global(.ai-session-composer-options [role="menuitem"] > span) {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

:global(.ai-session-composer-options [data-danger="true"]) {
  color: var(--status-danger);
}

.ai-session-composer__attachments {
  display: flex;
  box-sizing: border-box;
  align-items: center;
  flex: 0 0 auto;
  gap: 8px;
  width: 100%;
  min-width: 0;
  max-width: 100%;
  overflow-x: auto;
  overflow-y: hidden;
  padding: 10px 12px 0;
  scrollbar-width: none;
  overscroll-behavior-x: contain;
  contain: inline-size;
}

.ai-session-composer__attachments[data-overflow-start="true"][data-overflow-end="false"] {
  -webkit-mask-image: linear-gradient(90deg, transparent, #000 26px);
  mask-image: linear-gradient(90deg, transparent, #000 26px);
}

.ai-session-composer__attachments[data-overflow-start="false"][data-overflow-end="true"] {
  -webkit-mask-image: linear-gradient(270deg, transparent, #000 26px);
  mask-image: linear-gradient(270deg, transparent, #000 26px);
}

.ai-session-composer__attachments[data-overflow-start="true"][data-overflow-end="true"] {
  -webkit-mask-image: linear-gradient(90deg, transparent 0, #000 26px, #000 calc(100% - 26px), transparent 100%);
  mask-image: linear-gradient(90deg, transparent 0, #000 26px, #000 calc(100% - 26px), transparent 100%);
}

.ai-session-composer__attachments::-webkit-scrollbar {
  display: none;
}

.ai-session-composer__attachments figure {
  position: relative;
  flex: 0 0 auto;
  width: 72px;
  height: 72px;
  overflow: hidden;
  border: 1px solid var(--ai-composer-border, var(--border));
  border-radius: 12px;
  background: var(--surface-subtle);
  margin: 0;
}

.ai-session-composer__attachments .ai-session-composer__file {
  display: flex;
  align-items: center;
  gap: 10px;
  width: min(280px, 72vw);
  padding: 10px 34px 10px 10px;
}

.ai-session-composer__file-icon {
  display: grid;
  flex: 0 0 auto;
  width: 38px;
  height: 38px;
  place-items: center;
  border-radius: 9px;
  background: color-mix(in srgb, var(--ai-composer-text, currentColor) 9%, transparent);
}

.ai-session-composer__file figcaption {
  display: grid;
  min-width: 0;
  gap: 3px;
  text-align: left;
}

.ai-session-composer__file strong,
.ai-session-composer__file figcaption span {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ai-session-composer__file .ai-session-composer__file-summary {
  color: var(--ai-composer-text, currentColor);
  font-size: 12px;
}

.ai-session-composer__file strong {
  font-size: 13px;
  font-weight: 600;
}

.ai-session-composer__file figcaption span {
  color: var(--muted-foreground);
  font-size: 11px;
}

.ai-session-composer__attachments img {
  width: 100%;
  height: 100%;
  object-fit: contain;
}

.ai-session-composer__image-trigger {
  display: block;
  width: 100%;
  height: 100%;
  border: 0;
  background: transparent;
  cursor: zoom-in;
  padding: 0;
}

.ai-session-composer__attachments .ai-session-composer__remove {
  position: absolute;
  top: 4px;
  right: 4px;
  display: grid;
  width: 22px;
  height: 22px;
  place-items: center;
  border: 0;
  border-radius: 999px;
  background: rgb(0 0 0 / 72%);
  color: white;
  cursor: pointer;
  padding: 0;
}

.ai-session-composer__upload-progress {
  position: absolute;
  inset: auto 4px 4px;
  z-index: 1;
  height: 18px;
  overflow: hidden;
  border-radius: 5px;
  background: rgb(0 0 0 / 72%);
  color: white;
  font-size: 11px;
  font-variant-numeric: tabular-nums;
  line-height: 18px;
  text-align: center;
}

.ai-session-composer__upload-progress span {
  position: relative;
  z-index: 1;
}

.ai-session-composer__upload-progress i {
  position: absolute;
  inset: auto 0 0;
  height: 3px;
  background: var(--primary);
  transition: width 0.12s linear;
}

.ai-session-composer__attachments button:disabled,
.ai-session-composer__tool:disabled {
  cursor: not-allowed;
  opacity: 0.55;
}

.ai-session-composer__input-anchor {
  position: relative;
  min-width: 0;
  min-height: calc(
    var(--ai-composer-min-rows, 2) * var(--ai-composer-input-line-height) * var(--ai-composer-input-font-size)
    + var(--ai-composer-input-chrome)
  );
  flex: 0 0 auto;
}

@media (prefers-reduced-motion: no-preference) {
  .ai-session-composer.is-sending-conversation .ai-session-composer__input-anchor {
    opacity: 0;
    transition: opacity 100ms ease-out;
  }
}

.ai-session-composer__suggestion-hint {
  position: absolute;
  width: 1px;
  height: 1px;
  padding: 0;
  margin: -1px;
  overflow: hidden;
  clip: rect(0, 0, 0, 0);
  white-space: nowrap;
  border: 0;
}

.ai-session-composer__input-hint {
  position: absolute;
  top: 8px;
  right: 14px;
  display: flex;
  align-items: center;
}

.ai-session-composer__input-hint-enter-active,
.ai-session-composer__input-hint-leave-active {
  transition: opacity 140ms ease;
}

.ai-session-composer__input-hint-enter-from,
.ai-session-composer__input-hint-leave-to {
  opacity: 0;
}

.ai-session-composer__suggestion-badge {
  display: inline-flex;
  height: 24px;
  align-items: center;
  gap: 6px;
  border: 0;
  border-radius: 7px;
  background: var(--surface-inset, color-mix(in srgb, var(--ai-composer-bg, var(--background)) 84%, #000));
  color: var(--ai-composer-muted, currentColor);
  cursor: pointer;
  font-family: inherit;
  font-size: 12px;
  font-weight: 400;
  line-height: 1;
  overflow: hidden;
  padding: 0 4px 0 8px;
  transition: background-color 140ms ease;
  white-space: nowrap;
}

.ai-session-composer__suggestion-badge:is(:hover, :focus-visible) {
  background: var(--surface-hover, color-mix(in srgb, var(--ai-composer-bg, var(--background)) 76%, #000));
  outline: none;
}

.ai-session-composer__mention-hint {
  border: 1px solid color-mix(in srgb, var(--ai-composer-text, currentColor) 14%, transparent);
  color: var(--ai-composer-muted, currentColor);
}

.ai-session-composer__mention-hint:is(:hover, :focus-visible) {
  color: var(--ai-composer-text, currentColor);
}

.ai-session-composer__mention-hint .ai-session-composer__suggestion-icon {
  color: currentColor;
}

.ai-session-composer__mention-hint-name {
  flex: 0 0 auto;
  max-width: min(180px, 36vw);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ai-session-composer__suggestion-label {
  flex: 0 0 auto;
}

.ai-session-composer__suggestion-badge:focus-visible {
  outline: 2px solid var(--focus-ring, var(--brand-accent, currentColor));
  outline-offset: 2px;
}

.ai-session-composer__suggestion-icon {
  flex: 0 0 auto;
  color: var(--ai-composer-primary-text, currentColor);
}

.ai-session-composer__suggestion-badge--error {
  background: hsl(var(--destructive) / 0.1);
  color: hsl(var(--destructive));
}

.ai-session-composer__suggestion-badge--error:is(:hover, :focus-visible) {
  background: hsl(var(--destructive) / 0.16);
}

.ai-session-composer__suggestion-badge--error .ai-session-composer__suggestion-icon {
  color: currentColor;
}

.ai-session-composer__suggestion-key {
  display: inline-grid;
  flex: 0 0 auto;
  min-width: 30px;
  height: 17px;
  place-items: center;
  border: 1px solid color-mix(in srgb, var(--ai-composer-text, currentColor) 18%, transparent);
  border-radius: 4px;
  background: color-mix(in srgb, var(--ai-composer-text, currentColor) 8%, transparent);
  color: var(--ai-composer-text, currentColor);
  font-family: inherit;
  font-size: 12px;
  font-weight: 500;
  line-height: 1;
  padding: 0 5px;
}

.ai-session-composer__height-hover-zone {
  position: absolute;
  top: 0;
  left: 50%;
  z-index: 3;
  width: min(320px, 60%);
  height: 12px;
  opacity: 0;
  transform: translateX(-50%);
  transition: opacity 120ms ease;
}

.ai-session-composer__height-handle {
  position: absolute;
  top: 0;
  left: 50%;
  width: 40px;
  height: 12px;
  border: 0;
  border-radius: 999px;
  background: transparent;
  color: var(--ai-composer-muted, currentColor);
  cursor: ns-resize;
  padding: 0;
  touch-action: none;
  transform: translateX(-50%);
}

.ai-session-composer__height-handle::before {
  position: absolute;
  top: 3px;
  left: 50%;
  width: 22px;
  height: 3px;
  border-radius: 999px;
  background: currentColor;
  content: "";
  transform: translateX(-50%);
}

.ai-session-composer__height-hover-zone:is(:hover, :focus-within),
:global(body.ai-session-composer-height-resizing) .ai-session-composer__height-hover-zone {
  opacity: 1;
  transition-delay: 50ms;
}

.ai-session-composer__height-handle:focus-visible {
  outline: 2px solid var(--focus-ring);
  outline-offset: -2px;
}

:global(body.ai-session-composer-height-resizing) {
  cursor: ns-resize;
  user-select: none;
}

:deep(.ai-session-composer__input)::-webkit-scrollbar-thumb {
  min-height: 32px;
}

:deep(.ai-session-composer__input):focus-visible {
  outline: none;
  box-shadow: none;
}

.ai-session-composer__toolbar {
  display: flex;
  margin-top: auto;
  flex: 0 0 auto;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  min-width: 0;
  padding: 8px 10px 10px;
}

.ai-session-composer__actions {
  display: inline-flex;
  align-items: center;
  min-width: 0;
  gap: 8px;
}

.ai-session-composer__leading {
  display: inline-flex;
  min-width: 0;
  align-items: center;
  gap: 4px;
}

.ai-session-composer__editing {
  display: flex;
  min-width: 0;
  align-items: center;
  gap: 7px;
  padding-left: 8px;
  color: var(--ai-composer-muted, currentColor);
  font-size: 12px;
  font-weight: 600;
}

.ai-session-composer__editing span {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ai-session-composer__editing button {
  display: grid;
  width: 28px;
  height: 28px;
  flex: 0 0 auto;
  border: 0;
  border-radius: 50%;
  background: transparent;
  color: inherit;
  cursor: pointer;
  place-items: center;
}

.ai-session-composer__editing button:hover {
  background: var(--ai-composer-hover, color-mix(in srgb, currentColor 8%, transparent));
}

.ai-session-composer__permission-trigger {
  display: inline-flex;
  max-width: min(220px, 45vw);
  height: 32px;
  align-items: center;
  gap: 7px;
  border: 0;
  border-radius: 999px;
  background: transparent;
  color: var(--ai-composer-muted, currentColor);
  cursor: pointer;
  padding: 0 11px;
  font-size: 12px;
  font-weight: 500;
  transition: background-color 140ms ease;
}

.ai-session-composer__permission-trigger span {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ai-session-composer__permission-trigger[data-danger="true"] {
  color: var(--status-danger);
}

.ai-session-composer__permission-trigger:disabled {
  cursor: not-allowed;
  opacity: 0.55;
}

.ai-session-composer__session-trigger-trigger {
  display: inline-flex;
  width: 32px;
  height: 32px;
  align-items: center;
  justify-content: center;
  flex: 0 0 auto;
  gap: 5px;
  border: 0;
  border-radius: 999px;
  background: transparent;
  color: var(--ai-composer-muted, currentColor);
  cursor: pointer;
  padding: 0;
  font-size: 12px;
  font-weight: 500;
}

.ai-session-composer__session-trigger-trigger.has-count {
  width: auto;
  padding: 0 9px;
}

.ai-session-composer__session-trigger-trigger:is(:hover, :focus-visible) {
  background: var(--ai-composer-hover, color-mix(in srgb, currentColor 8%, transparent));
}

.ai-session-composer__session-trigger-count {
  display: inline-grid;
  min-width: 16px;
  height: 16px;
  border-radius: 999px;
  background: color-mix(in srgb, currentColor 14%, transparent);
  font-size: 11px;
  line-height: 16px;
  place-items: center;
}

:global(.ai-session-session-trigger-menu) {
  width: min(280px, var(--reka-dropdown-menu-content-available-width));
}

:global(.ai-session-session-trigger-template-menu) {
  max-width: var(--reka-dropdown-menu-content-available-width);
}

:global(:is(.ai-session-session-trigger-menu, .ai-session-session-trigger-template-menu, .ai-session-permission-menu)) {
  display: flex;
  flex-direction: column;
  max-height: var(--reka-dropdown-menu-content-available-height);
}

.ai-session-composer-menu-scroll {
  min-height: 0;
}

.ai-session-session-trigger-menu__copy {
  display: grid;
  flex: 1 1 auto;
  min-width: 0;
  gap: 2px;
}

.ai-session-session-trigger-menu__delete {
  display: inline-flex;
  width: 22px;
  height: 22px;
  align-items: center;
  justify-content: center;
  flex: 0 0 auto;
  border: 0;
  border-radius: 5px;
  background: transparent;
  color: var(--text-muted);
  cursor: pointer;
  opacity: 0;
  padding: 0;
  pointer-events: none;
  transition: opacity 120ms ease, background-color 120ms ease, color 120ms ease;
}

.ai-session-session-trigger-menu__item:hover .ai-session-session-trigger-menu__delete,
.ai-session-session-trigger-menu__delete:focus-visible {
  opacity: 1;
  pointer-events: auto;
}

.ai-session-session-trigger-menu__delete:is(:hover, :focus-visible) {
  background: var(--surface-hover);
  color: var(--status-danger);
}

.ai-session-session-trigger-menu__delete:disabled {
  display: none;
}

@media (hover: none) {
  .ai-session-session-trigger-menu__delete {
    opacity: 1;
    pointer-events: auto;
  }
}

@media (prefers-reduced-motion: reduce) {
  .ai-session-session-trigger-menu__delete {
    transition: none;
  }
}

.ai-session-session-trigger-menu__copy strong,
.ai-session-session-trigger-menu__copy small {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ai-session-session-trigger-menu__copy strong {
  font-size: 12px;
  font-weight: 500;
}

.ai-session-session-trigger-menu__copy small {
  color: var(--text-muted);
  font-size: 12px;
  font-weight: 400;
}

@container ai-session-composer (max-width: 420px) {
  .ai-session-composer__permission-trigger {
    flex: 0 0 auto;
    padding: 0 8px;
  }

  .ai-session-composer__permission-trigger span {
    display: none;
  }
}

.ai-session-composer__model-trigger {
  display: inline-flex;
  min-width: 0;
  max-width: min(180px, 30vw);
  height: 32px;
  flex: 0 1 auto;
  align-items: center;
  gap: 6px;
  overflow: hidden;
  border: 0;
  border-radius: 999px;
  background: transparent;
  color: var(--ai-composer-muted, currentColor);
  cursor: pointer;
  padding: 0 10px;
  font-size: 12px;
  font-weight: 500;
}

.ai-session-composer__model-trigger span {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ai-session-composer__model-trigger:disabled {
  cursor: default;
  opacity: 0.62;
}

.ai-session-composer__model-tooltip-anchor {
  position: absolute;
  width: 0;
  height: 0;
  pointer-events: none;
}

:global(.ai-session-model-summary-tooltip) {
  max-width: min(360px, calc(100vw - 24px));
  padding: 9px 11px;
}

:global(.ai-session-model-summary-tooltip dl) {
  display: grid;
  gap: 6px;
  margin: 0;
}

:global(.ai-session-model-summary-tooltip div) {
  display: grid;
  grid-template-columns: max-content minmax(0, 1fr);
  gap: 12px;
  align-items: baseline;
}

:global(.ai-session-model-summary-tooltip dt) {
  color: hsl(var(--muted-foreground));
  font-size: 12px;
  font-weight: 400;
}

:global(.ai-session-model-summary-tooltip dd) {
  min-width: 0;
  margin: 0;
  overflow-wrap: anywhere;
  font-size: 12px;
  font-weight: 500;
  text-align: right;
}

.ai-session-composer__model-trigger:not(:disabled):is(:hover, :focus-visible) {
  background: color-mix(in srgb, var(--ai-composer-muted, currentColor) 10%, transparent);
  outline: none;
}

:global(.ai-session-permission-menu) {
  width: min(460px, var(--reka-dropdown-menu-content-available-width));
  padding: 6px;
}

:global(.ai-session-permission-menu__item) {
  min-height: 58px;
  align-items: flex-start;
  border-radius: 10px;
  padding: 9px 10px;
}

:global(.ai-session-permission-menu__item[data-danger="true"]) {
  color: var(--status-danger);
}

:global(.ai-session-permission-menu__item[data-danger="true"]:is(:hover, :focus, [data-highlighted])) {
  color: var(--status-danger) !important;
}

:global(.ai-session-permission-menu__copy) {
  display: grid;
  min-width: 0;
  flex: 1;
  gap: 2px;
}

:global(.ai-session-permission-menu__copy strong) {
  font-size: 13px;
  font-weight: 600;
  line-height: 18px;
}

:global(.ai-session-permission-menu__copy small) {
  color: hsl(var(--muted-foreground));
  font-size: 12px;
  line-height: 16px;
}

:global(.ai-session-permission-menu__item[data-danger="true"] .ai-session-permission-menu__copy small) {
  color: color-mix(in srgb, var(--status-danger) 72%, hsl(var(--muted-foreground)));
}

:global(.ai-session-permission-menu__check) {
  flex: 0 0 auto;
  margin-top: 1px;
}

.ai-session-composer__tool,
.ai-session-composer__primary {
  display: inline-grid;
  flex: 0 0 auto;
  place-items: center;
  border: 0;
  border-radius: 999px;
  cursor: pointer;
}

.ai-session-composer__tool {
  width: 32px;
  height: 32px;
  background: transparent;
  color: var(--ai-composer-muted, currentColor);
  transition: background-color 140ms ease;
}

.ai-session-composer__tool:not(:disabled):is(:hover, :focus-visible),
.ai-session-composer__permission-trigger:not(:disabled):is(:hover, :focus-visible) {
  background: color-mix(in srgb, var(--ai-composer-muted, currentColor) 10%, transparent);
  outline: none;
}

.ai-session-composer[aria-busy="true"] {
  cursor: wait;
}

.ai-session-composer__primary {
  width: 34px;
  height: 34px;
  background: var(--ai-composer-primary-bg, var(--primary));
  color: var(--ai-composer-primary-text, var(--primary-foreground));
}

.ai-session-composer__primary[data-action="stop"] {
  background: var(--ai-composer-stop-bg);
  color: var(--ai-composer-stop-text);
}

.ai-session-composer__primary:disabled {
  cursor: not-allowed;
  opacity: 0.55;
}

:global(.ai-session-mention-popover[data-ai-session-composer-overlay]) {
  width: var(--reka-popover-trigger-width);
  max-width: calc(100vw - 24px);
  overflow: hidden;
  border-radius: 20px;
  padding: 4px;
}

:global(.ai-session-mention-popover__list) {
  height: min(var(--ai-session-mention-list-height), 360px, 48vh, var(--reka-popover-content-available-height, 100vh));
  min-width: 0;
  padding: 0;
}

:global(.ai-session-mention-popover__group-label) {
  padding: 8px 10px 4px;
  color: hsl(var(--muted-foreground));
  font-size: 12px;
  font-weight: 500;
}

:global(.ai-session-mention-popover__item) {
  display: flex;
  width: 100%;
  min-height: 36px;
  align-items: center;
  gap: 8px;
  border: 0;
  border-radius: 16px;
  background: transparent;
  color: inherit;
  cursor: pointer;
  padding: 5px 8px;
  text-align: left;
}

:global(.ai-session-mention-popover__item--active) {
  background: hsl(var(--accent));
  color: hsl(var(--accent-foreground));
}

:global(.ai-session-mention-popover__item:disabled) {
  cursor: not-allowed;
  opacity: 0.45;
}

:global(.ai-session-mention-popover__icon) {
  display: grid;
  width: 20px;
  height: 20px;
  flex: 0 0 20px;
  place-items: center;
  overflow: hidden;
  border-radius: 6px;
  color: hsl(var(--muted-foreground));
}

:global(.ai-session-mention-popover__icon img) {
  width: 12px;
  height: 12px;
  object-fit: contain;
}

:global(.ai-session-mention-popover__copy) {
  display: flex;
  min-width: 0;
  flex: 1;
  align-items: baseline;
  gap: 8px;
}

:global(.ai-session-mention-popover__copy strong) {
  flex: 0 0 auto;
  max-width: 55%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 12px;
  font-weight: 500;
  line-height: 18px;
}

:global(.ai-session-mention-popover__copy > span) {
  min-width: 0;
  overflow: hidden;
  color: hsl(var(--muted-foreground));
  font-size: 12px;
  line-height: 18px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

:global(.ai-session-mention-popover__state),
:global(.ai-session-mention-popover__diagnostic) {
  margin: 0;
  padding: 12px;
  color: hsl(var(--muted-foreground));
  font-size: 12px;
  line-height: 1.4;
}

:global(.ai-session-mention-popover__state--error),
:global(.ai-session-mention-popover__diagnostic) {
  color: var(--status-danger);
}

:global(.ai-session-composer__suggestion-error-tooltip) {
  display: grid;
  max-width: 320px;
  gap: 4px;
  font-size: 12px;
  line-height: 1.45;
}

:global(.ai-session-composer__suggestion-error-tooltip strong) {
  font-weight: 500;
}

:global(.ai-session-composer__suggestion-error-tooltip span) {
  overflow-wrap: anywhere;
}

:global(.ai-session-composer__suggestion-error-tooltip small) {
  color: hsl(var(--muted-foreground));
  font-size: 12px;
}

</style>

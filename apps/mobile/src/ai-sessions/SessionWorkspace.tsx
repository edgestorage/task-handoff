import { useCallback, useContext, useEffect, useImperativeHandle, useMemo, useRef, useState, type ReactNode, type Ref } from 'react';
import { AI_SESSION_MAX_MESSAGE_ATTACHMENTS } from '@task-handoff/protocol/ai-sessions';
import { appendRepositoryPath, canAttachRuntimeFile, isAbsoluteRuntimePath, runtimeFileAttachment } from '@task-handoff/control-plane-client';
import * as Crypto from 'expo-crypto';
import { File } from 'expo-file-system';
import { CircleHelp, CornerDownRight, GripVertical, Pause, Pencil, Play, RotateCcw, Trash2, type LucideIcon } from 'lucide-react-native';
import { Alert, FlatList, Keyboard, KeyboardAvoidingView, Platform, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import Animated, { Easing, interpolate, ReduceMotion, useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { MarkdownPlaybackContext } from '../components/useStreamingMarkdown';
import { subscribeToAppLifecycle } from '../platform/lifecycle';
import Svg, { Defs, LinearGradient, Rect, Stop } from 'react-native-svg';
import { aiSessionCommandRequiresIdle, aiSessionMessageText, canInterruptAiSession, isAiSessionApprovalPending, parseAiSessionCommand, type ControlPlaneAiSessionSummary, type ControlPlaneClient } from '@task-handoff/control-plane-client';
import type { MobileModelGroup } from './model-selection';
import { AI_SESSION_DEFAULT_REASONING_EFFORT, AiSessionCommandInputSchema, type AiSessionCommandInput, type AiSessionGoal, type AiSessionMentionCandidate, type AiSessionPermissionMode, type AiSessionQueuedMessage, type AiSessionReasoningEffort } from '@task-handoff/protocol/ai-sessions';
import { composerMessage } from '@task-handoff/control-plane-client';
import type { ComposerMentionContext } from './use-composer-mentions';
import { directoryAiSessionComposerMentionCapabilities, directoryAiSessionProviderCapability, supportsDirectoryAiSessionAttachmentOnlyMessages, supportsDirectoryAiSessionMessageMentions, supportsDirectoryAiSessionQueuePause, supportsDirectoryAiSessionSendIdempotency, supportsDirectoryAiSessionTimelineCapability, supportsDirectoryRuntimeFiles, type ControlPlaneInstanceDirectoryEntry } from '@task-handoff/protocol/control-plane-directory';
import { hasAiSessionMentions, normalizeAiSessionReasoningEffortCapabilities } from '@task-handoff/protocol/ai-session-provider-capabilities';
import { StoryDecisionChangedEventType, type StoryDecision } from '@task-handoff/protocol/stories';
import type { SessionTriggerView } from '@task-handoff/protocol/triggers';

import { mobileAiSessionBusyKey, MobileAiSessionActionCoordinator, MobileAiSessionDraftStore, type MobileActionResult, type MobileAiSessionDraft, type MobileAiSessionGoalCommand } from './actions';
import { rememberAiSessionCreationPreferences } from './creation-preferences';
import { useToolActivityWindow } from './use-tool-activity-window';
import { aiSessionDisplayTurns, latestAiSessionMessage, sessionActivityText, SESSION_SCROLL_CONTROL_HEIGHT, SessionDetail, type SessionDetailMode } from './SessionDetail';
import { ResourceDockAccessories, ResourceDockContext, SessionResourceDock } from './SessionResourceDock';
import { mobileAiSessionStore, type MobileStreamingMessage, type MobileTurnTimelineState } from './store';
import { isCameraPermissionDeniedError, pickCamera, pickDocument, pickImage, type MobileLocalFile } from '../platform/file-picker';
import { mobilePastedImage, mobilePastedText, runtimeAttachmentFromServerCandidate, uploadingMobileAttachment, uploadMobileAttachment, usableQueueEditRefs, usableUploadRefs, type MobilePendingAttachment } from './attachments';
import { useMobileTheme } from '../components/theme';
import { ADAPTIVE_READING_MAX_WIDTH, useAdaptiveContentLayout } from '../components/adaptive-layout';
import { Icon, type IconName } from '../components/Icon';
import { ComposerAttachments } from './ComposerAttachments';
import { SessionComposer } from './SessionComposer';
import { SessionNextInputSuggestionCard } from './SessionNextInputSuggestionCard';
import { SessionNextInputSuggestionErrorCard } from './SessionNextInputSuggestionErrorCard';
import { consumeNextInputSuggestion, nextInputSuggestionErrorForSession, nextInputSuggestionForSession, nextInputSuggestionKey, visibleNextInputSuggestion } from './next-input-suggestion';
import { RunningTurnCapsule } from './RunningTurnCapsule';
import { SessionGoalBar } from './SessionGoalBar';
import {
  SESSION_COMPOSER_COLLAPSED_HEIGHT,
  SESSION_COMPOSER_COLLAPSE_DURATION_MS,
  SESSION_COMPOSER_EXPAND_DURATION_MS,
  SESSION_COMPOSER_FOCUSED_MIN_HEIGHT,
} from './composer-metrics';
import { useI18n, type Translate } from '../i18n';
import type { MobileAiSessionPermissionStore } from './permission-store';
import { useMobileToast } from '../components/MobileToast';
import { mobileWebMetric, mobileWebType } from '../components/mobile-web-typography';
import { useApprovalCenterOcclusion } from '../approval-center/use-mobile-approval-center';
import { ReorderDragHandle } from '../components/ReorderDragHandle';
import { StoryDecisionAnswer } from '../stories/StoryDecisionAnswer';
import { useStoryEvents } from '../stories/use-story-events';
import { isStoryDecisionResumePending, pendingStoryDecisionsForSession, type StoryDecisionAnswerInput } from '../stories/story-decision';

export const OFFLINE_NOTICE_DELAY_MS = 2_000;

const timelineSyncUnsupportedInstances = new Set<string>();
const emptyDraft: MobileAiSessionDraft = { text: '' };

export function appendConversationText(current: string, addition: string) {
  const next = addition.trim();
  if (!next) return current;
  const existing = current.trimEnd();
  return existing ? `${existing}\n\n${next}` : next;
}

function timelineSyncKey(controlPlaneId: string, instanceId: string) {
  return JSON.stringify([controlPlaneId, instanceId]);
}

function missingTimelineSyncRoute(error: unknown) {
  if (!error || typeof error !== 'object') return false;
  const candidate = error as { status?: unknown; statusCode?: unknown; code?: unknown };
  const status = candidate.statusCode ?? candidate.status;
  return status === 404
    || status === 405
    || candidate.code === 'HTTP_404'
    || candidate.code === 'ROUTE_NOT_FOUND';
}

export type RepositoryComposerInput = { instanceId: string; sessionId: string; path: string; file?: { name: string; size?: number } };
export type RepositoryComposer = (input: RepositoryComposerInput) => boolean;

export function SessionWorkspace({
  repositoryComposerRef,
  controlPlaneId,
  instanceId,
  instanceName,
  directory,
  onOpenInstance,
  initialTurnId,
  nodeId,
  session,
  sessionTriggers,
  messages,
  appSessions,
  aiSessions,
  timelines = {},
  instanceCapabilities,
  miniApps,
  actions,
  drafts,
  permissions,
  defaultPermissionMode,
  maxFileAttachmentBytes,
  modelGroups = [],
  workspaceName,
  client,
  refresh,
  onLatestVisibilityChange,
  onOpenBuiltinBrowser,
  onOpenFile,
  onOpenTerminal,
  onOpenAiSession,
  onOpenRemoteDesktopPreview,
  onOpenRemoteDesktopDetail,
  onChangeRemoteDesktopSource,
  onRemoveRemoteDesktop,
  onOpenSession,
  remoteDesktopTarget,
  remoteDesktopSourceEnded,
  renderRemoteDesktopInlinePreview,
  detailMode: controlledDetailMode,
  onDetailModeChange,
  focused = true,
  syncPhase = 'ready',
  loadError,
  onRetryLoad,
}: {
  repositoryComposerRef?: Ref<RepositoryComposer>;
  controlPlaneId: string;
  instanceId: string;
  instanceName?: string;
  directory?: import('../directories/store').MobileDirectoryProfileState;
  onOpenInstance?(instanceId: string): void;
  initialTurnId?: string;
  nodeId?: string;
  session?: ControlPlaneAiSessionSummary;
  sessionTriggers?: readonly SessionTriggerView[];
  messages: readonly MobileStreamingMessage[];
  appSessions?: readonly Record<string, unknown>[];
  aiSessions?: readonly Record<string, unknown>[];
  timelines?: Readonly<Record<string, MobileTurnTimelineState>>;
  instanceCapabilities?: ControlPlaneInstanceDirectoryEntry['capabilities'];
  miniApps?: ComposerMentionContext['miniApps'];
  actions?: MobileAiSessionActionCoordinator;
  drafts?: MobileAiSessionDraftStore;
  permissions?: MobileAiSessionPermissionStore;
  defaultPermissionMode?: AiSessionPermissionMode;
  maxFileAttachmentBytes?: number;
  modelGroups?: MobileModelGroup[];
  workspaceName?: string;
  client?: ControlPlaneClient;
  refresh?(): Promise<void>;
  onLatestVisibilityChange?(visible: boolean): void;
  onOpenBuiltinBrowser?(url: string): void | Promise<void>;
  onOpenFile?(href: string): void | Promise<void>;
  onOpenTerminal?(sessionId: string): void | Promise<void>;
  onOpenAiSession?(instanceId: string, sessionId: string): void | Promise<void>;
  onOpenRemoteDesktopPreview?(): void;
  onOpenRemoteDesktopDetail?(): void;
  onChangeRemoteDesktopSource?(): void;
  onRemoveRemoteDesktop?(): void;
  onOpenSession?(sessionId: string): void;
  remoteDesktopTarget?: import('../remote-desktop/preferences').PersistedCaptureTarget;
  remoteDesktopSourceEnded?: boolean;
  renderRemoteDesktopInlinePreview?(input: { instanceId: string; onOpenDetail(): void; sessionId: string }): ReactNode;
  detailMode?: SessionDetailMode;
  onDetailModeChange?(mode: SessionDetailMode): void;
  focused?: boolean;
  syncPhase?: 'idle' | 'loading' | 'ready' | 'stale' | 'offline' | 'error';
  loadError?: string;
  onRetryLoad?(): void;
}) {
  const insets = useSafeAreaInsets();
  const dock = useContext(ResourceDockContext);
  const detailVisible = !dock || dock.mode === 'expanded';
  const reportVisibility = useCallback((visible: boolean) => onLatestVisibilityChange?.(detailVisible && visible), [detailVisible, onLatestVisibilityChange]);
  const openResourceFile = useCallback((href: string) => {
    dock?.setMode('composer');
    return onOpenFile?.(href);
  }, [dock, onOpenFile]);
  const composerBottomInset = Math.max(insets.bottom, 8);
  const [appActive, setAppActive] = useState(true);
  useEffect(() => subscribeToAppLifecycle((phase) => setAppActive(phase === 'active')), []);
  const { colors } = useMobileTheme();
  const { t } = useI18n();
  const adaptive = useAdaptiveContentLayout(ADAPTIVE_READING_MAX_WIDTH);
  const toast = useMobileToast();
  const [composerSettings, setComposerSettings] = useState<{ client: ControlPlaneClient; controlPlaneId: string; commandTrigger: string; mentionTrigger: string }>();
  useEffect(() => {
    if (!client?.admin?.getSettings || syncPhase !== 'ready') return;
    const abort = new AbortController();
    void client.admin.getSettings(abort.signal).then((settings) => {
      if (!abort.signal.aborted) setComposerSettings({ client, controlPlaneId, commandTrigger: settings.commandTrigger, mentionTrigger: settings.mentionTrigger });
    }).catch(() => undefined);
    return () => abort.abort();
  }, [client, controlPlaneId, syncPhase]);
  const [composerDraft, setDraft] = useState(emptyDraft);
  const draft = composerDraft.text;
  const latestDraft = useRef(emptyDraft);
  const restoringDraft = useRef(false);
  const draftTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const [permissionSelection, setPermissionSelection] = useState<{
    key: string;
    mode: AiSessionPermissionMode;
    resolved: boolean;
  }>();
  const [composerFocused, setComposerFocused] = useState(false);
  const [keyboardViewportRevision, setKeyboardViewportRevision] = useState(0);
  const composerExpansion = useSharedValue(0);
  const composerExpandedHeight = useSharedValue(SESSION_COMPOSER_FOCUSED_MIN_HEIGHT);
  useEffect(() => {
    composerExpansion.value = withTiming(composerFocused ? 1 : 0, {
      duration: composerFocused ? SESSION_COMPOSER_EXPAND_DURATION_MS : SESSION_COMPOSER_COLLAPSE_DURATION_MS,
      easing: Easing.out(Easing.cubic),
      reduceMotion: ReduceMotion.System,
    });
  }, [composerExpansion, composerFocused]);
  const updateComposerExpandedHeight = useCallback((height: number) => {
    composerExpandedHeight.value = height;
  }, [composerExpandedHeight]);
  const [composerOverlayHeight, setComposerOverlayHeight] = useState(
    () => SESSION_COMPOSER_COLLAPSED_HEIGHT + 16 + composerBottomInset,
  );
  useApprovalCenterOcclusion('composer', focused && Boolean(session) && dock?.mode !== 'minimized', composerOverlayHeight + SESSION_SCROLL_CONTROL_HEIGHT);
  const [, rerender] = useState(0);
  const [attachments, setAttachments] = useState<MobilePendingAttachment[]>([]);
  const attachmentsRef = useRef(attachments);
  useEffect(() => { attachmentsRef.current = attachments; }, [attachments]);
  const previewTemporaryUris = useRef(new Set<string>());
  const pastedTextSequence = useRef(0);
  useEffect(() => () => {
    for (const uri of previewTemporaryUris.current) {
      try { new File(uri).delete(); } catch { /* The device may evict cache files. */ }
    }
    for (const attachment of attachmentsRef.current) {
      if (!attachment.retryLocal?.temporary) continue;
      try { new File(attachment.retryLocal.uri).delete(); } catch { /* Temporary paste cache may already be gone. */ }
    }
  }, []);
  const [runtimeCandidates, setRuntimeCandidates] = useState<AiSessionMentionCandidate[]>([]);
  const [queueEdit, setQueueEdit] = useState<{
    sessionId: string;
    queueId: string;
    originalMessage: string;
    originalAttachmentIds: string[];
    previousDraft: MobileAiSessionDraft;
    previousAttachments: MobilePendingAttachment[];
    previousRuntimeCandidates: AiSessionMentionCandidate[];
  }>();
  const [goalEdit, setGoalEdit] = useState<{
    sessionId: string;
    originalObjective: string;
    previousDraft: MobileAiSessionDraft;
    previousAttachments: MobilePendingAttachment[];
    previousRuntimeCandidates: AiSessionMentionCandidate[];
  }>();
  useEffect(() => {
    const visibleUris = new Set([...attachments, ...(queueEdit?.previousAttachments ?? []), ...(goalEdit?.previousAttachments ?? [])]
      .map((attachment) => attachment.previewUri ?? attachment.retryLocal?.uri).filter(Boolean));
    for (const uri of previewTemporaryUris.current) {
      if (visibleUris.has(uri)) continue;
      try { new File(uri).delete(); } catch { /* A removed preview no longer owns its cache copy. */ }
      previewTemporaryUris.current.delete(uri);
    }
  }, [attachments, goalEdit, queueEdit]);
  const queueEditRef = useRef(queueEdit);
  queueEditRef.current = queueEdit;
  const goalEditRef = useRef(goalEdit);
  goalEditRef.current = goalEdit;
  const [composerFocusRequest, setComposerFocusRequest] = useState(0);
  const [composerBlurRequest, setComposerBlurRequest] = useState(0);
  useEffect(() => {
    if (!detailVisible) setComposerBlurRequest((value) => value + 1);
  }, [detailVisible]);
  const [composerSelectionEnd, setComposerSelectionEnd] = useState<number>();
  const [composerSelectionRequestKey, setComposerSelectionRequestKey] = useState<number>();
  const [queueOrderPreview, setQueueOrderPreview] = useState<string[]>();
  const [draggingQueueId, setDraggingQueueId] = useState<string>();
  const queueDragOffsetY = useSharedValue(0);
  const [storyDecisionList, setStoryDecisionList] = useState<readonly StoryDecision[]>([]);
  const [decisionBusyId, setDecisionBusyId] = useState('');
  const [decisionError, setDecisionError] = useState<{ decisionId: string; message: string }>();
  const [decisionResume, setDecisionResume] = useState<{ decisionId: string; input: StoryDecisionAnswerInput }>();
  const [offlineNoticeVisible, setOfflineNoticeVisible] = useState(false);
  const queueOrderPreviewRef = useRef<string[] | undefined>(undefined);
  const queueRowHeights = useRef(new Map<string, number>());
  const queueDrag = useRef<{ queueId: string; sourceCenter: number; sourceIds: string[]; targets: { index: number; center: number }[] } | undefined>(undefined);
  const [selectedTurnIndex, setSelectedTurnIndex] = useState(() => Math.max(0, aiSessionDisplayTurns(session).length - 1));
  const [pendingTurnIndex, setPendingTurnIndex] = useState<number>();
  const turnSelectionRequest = useRef(0);
  const turnBodyRequests = useRef(new Map<string, Promise<boolean>>());
  const timelineRequests = useRef(new Map<string, symbol>());
  const [turnBodyRetry, setTurnBodyRetry] = useState(0);
  const turnBodyRetryAttempt = useRef(0);
  const [turnBodyFailure, setTurnBodyFailure] = useState<{ sessionId: string; turnId: string; message: string }>();
  useEffect(() => {
    if (syncPhase === 'ready') {
      setOfflineNoticeVisible(false);
      return;
    }
    const timer = setTimeout(() => setOfflineNoticeVisible(true), OFFLINE_NOTICE_DELAY_MS);
    return () => clearTimeout(timer);
  }, [syncPhase]);
  const [localDetailMode, setLocalDetailMode] = useState<SessionDetailMode>('turn');
  const detailMode = controlledDetailMode ?? localDetailMode;
  const setDetailMode = (next: SessionDetailMode) => {
    if (controlledDetailMode === undefined) setLocalDetailMode(next);
    onDetailModeChange?.(next);
  };
  const selectionSessionScope = useRef<string | undefined>(undefined);
  const knownTurnCount = useRef(0);
  const sessionId = session?.id;
  const turnScope = JSON.stringify([controlPlaneId, instanceId, sessionId]);
  const currentTurnScope = useRef(turnScope);
  currentTurnScope.current = turnScope;
  const currentSessionId = useRef(sessionId);
  currentSessionId.current = sessionId;
  const activeQueueEdit = queueEdit?.sessionId === sessionId ? queueEdit : undefined;
  const activeGoalEdit = goalEdit?.sessionId === sessionId ? goalEdit : undefined;
  useEffect(() => {
    const subscription = Keyboard.addListener('keyboardDidShow', () => {
      setKeyboardViewportRevision((revision) => revision + 1);
    });
    return () => subscription?.remove?.();
  }, []);
  const permissionKey = sessionId ? `${controlPlaneId}\u0000${instanceId}\u0000${sessionId}` : undefined;
  const requestedPermissionMode = permissionSelection && permissionSelection.key === permissionKey
    ? permissionSelection.mode
    : defaultPermissionMode ?? 'ask';
  const providerCapability = session ? directoryAiSessionProviderCapability(instanceCapabilities, session.agent) : undefined;
  const permissionModes = providerCapability?.permissionModes || [];
  const permissionMode = permissionModes.includes(requestedPermissionMode) ? requestedPermissionMode : permissionModes[0] ?? requestedPermissionMode;
  const turnCount = session?.turnCount ?? aiSessionDisplayTurns(session).length;
  const latestTurnIndex = Math.max(0, turnCount - 1);
  const timelineTurnSignature = (session?.turns ?? []).map((turn) => (
    `${turn.id}:${turn.providerTurnId || ''}:${turn.status}:${(turn as { bodyRevision?: string }).bodyRevision || ''}`
  )).join('|');
  const supportsTurnTimeline = session ? supportsDirectoryAiSessionTimelineCapability(instanceCapabilities, session.agent, 'turn-read') : false;
  const supportsSessionTimeline = session ? supportsDirectoryAiSessionTimelineCapability(instanceCapabilities, session.agent, 'session-read') : false;
  const supportsLiveTimeline = session ? supportsDirectoryAiSessionTimelineCapability(instanceCapabilities, session.agent, 'live-items') : false;
  const timelineRecoveryRevision = mobileAiSessionStore.timelineRecoveryRevision(controlPlaneId);
  const supportsToolActivity = session ? supportsDirectoryAiSessionTimelineCapability(instanceCapabilities, session.agent, 'tool-activity') : false;
  const toolActivity = useToolActivityWindow({ controlPlaneId, instanceId, sessionId, turns: session?.turns ?? [], client, enabled: supportsToolActivity, recoveryRevision: timelineRecoveryRevision });
  const timelineLoadInputs = useRef({ session, timelines });
  const timelineRefreshScope = useRef<string | undefined>(undefined);
  const requestedTimelineTurns = useRef(new Set<string>());
  const [timelineLoadRevision, setTimelineLoadRevision] = useState(0);
  const requestTimelineLoad = useCallback((turn: { id: string; providerTurnId?: string }) => {
    if (!sessionId || (!supportsTurnTimeline && !supportsSessionTimeline)) return;
    const key = JSON.stringify([controlPlaneId, instanceId, sessionId, turn.id]);
    if (requestedTimelineTurns.current.has(key)) return;
    requestedTimelineTurns.current.add(key);
    setTimelineLoadRevision((value) => value + 1);
  }, [controlPlaneId, instanceId, sessionId, supportsSessionTimeline, supportsTurnTimeline]);
  useEffect(() => actions?.subscribe(() => rerender((value) => value + 1)), [actions]);
  useEffect(() => {
    let live = true;
    latestDraft.current = emptyDraft;
    setDraft(emptyDraft);
    restoringDraft.current = Boolean(sessionId && drafts);
    if (sessionId && drafts) void drafts.read(controlPlaneId, instanceId, sessionId).then((loaded) => {
      if (live && latestDraft.current === emptyDraft) { latestDraft.current = loaded; setDraft(loaded); }
    }).finally(() => { if (live) restoringDraft.current = false; });
    return () => {
      live = false;
      if (draftTimer.current) clearTimeout(draftTimer.current);
      if (sessionId && drafts) void drafts.write(controlPlaneId, instanceId, sessionId, latestDraft.current);
    };
  }, [controlPlaneId, drafts, instanceId, sessionId]);
  useEffect(() => {
    if (!sessionId || !permissionModes.length || !defaultPermissionMode) return;
    let live = true;
    const key = `${controlPlaneId}\u0000${instanceId}\u0000${sessionId}`;
    setPermissionSelection((current) => current?.key === key
      ? current
      : { key, mode: defaultPermissionMode, resolved: !permissions });
    if (permissions) void permissions.read(controlPlaneId, instanceId, sessionId, defaultPermissionMode).then((stored) => {
      if (live) setPermissionSelection((current) => current?.key === key && !current.resolved
        ? { key, mode: stored, resolved: true }
        : current);
    });
    return () => { live = false; };
  }, [controlPlaneId, defaultPermissionMode, instanceId, permissionModes.length, permissions, sessionId]);
  useEffect(() => {
    const sameSession = selectionSessionScope.current === turnScope;
    const previousCount = knownTurnCount.current;
    setSelectedTurnIndex((current) => !sameSession || current >= previousCount - 1 ? latestTurnIndex : Math.min(current, latestTurnIndex));
    if (!sameSession) {
      turnSelectionRequest.current += 1;
      setPendingTurnIndex(undefined);
      turnBodyRequests.current.clear();
      setTurnBodyFailure(undefined);
    }
    selectionSessionScope.current = turnScope;
    knownTurnCount.current = turnCount;
  }, [latestTurnIndex, turnCount, turnScope]);
  const ensureTurnBody = useCallback((turnId: string) => {
    if (!client?.aiSessions.turnBody || !sessionId) return Promise.resolve(false);
    const needed = mobileAiSessionStore.neededSessionTurn(controlPlaneId, instanceId, sessionId, turnId);
    if (!needed) return Promise.resolve(true);
    const requestScope = turnScope;
    const requestKey = JSON.stringify([requestScope, needed.id, needed.bodyRevision]);
    const existing = turnBodyRequests.current.get(requestKey);
    if (existing) return existing;
    const cachedRevision = mobileAiSessionStore.sessionTurnRevision(controlPlaneId, instanceId, sessionId, needed.id);
    const request = client.aiSessions.turnBody(instanceId, sessionId, needed.id, cachedRevision, undefined, true, true, false, true).then((read) => {
      if (currentTurnScope.current !== requestScope) return false;
      const currentIndex = mobileAiSessionStore.sessionTurnIndex(controlPlaneId, instanceId, sessionId)?.turns
        .find((candidate) => candidate.id === needed.id || candidate.providerTurnId === needed.id);
      if (read.kind === 'updated' && currentIndex?.bodyRevision === read.revision) {
        mobileAiSessionStore.setSessionTurn(controlPlaneId, instanceId, sessionId, read.revision, read.body.turn);
      }
      turnBodyRetryAttempt.current = 0;
      return !mobileAiSessionStore.neededSessionTurn(controlPlaneId, instanceId, sessionId, needed.id);
    }).finally(() => {
      if (turnBodyRequests.current.get(requestKey) === request) turnBodyRequests.current.delete(requestKey);
    });
    turnBodyRequests.current.set(requestKey, request);
    return request;
  }, [client, controlPlaneId, instanceId, sessionId, turnScope]);
  const requestTurnSelection = useCallback((requestedIndex: number) => {
    if (!sessionId || !session) return;
    const turns = session.turns || [];
    const nextIndex = Math.min(Math.max(requestedIndex, 0), Math.max(0, turns.length - 1));
    const target = turns[nextIndex];
    if (!target) return;
    const request = turnSelectionRequest.current + 1;
    turnSelectionRequest.current = request;
    const needed = mobileAiSessionStore.neededSessionTurn(controlPlaneId, instanceId, sessionId, target.id);
    if (!needed) {
      setPendingTurnIndex(undefined);
      setSelectedTurnIndex(nextIndex);
      return;
    }
    setPendingTurnIndex(nextIndex);
    void ensureTurnBody(target.id).then((ready) => {
      if (turnSelectionRequest.current !== request || currentTurnScope.current !== turnScope) return;
      setPendingTurnIndex(undefined);
      if (ready) setSelectedTurnIndex(nextIndex);
      else toast.show({ detail: t('sessions.turnLoadFailed'), title: t('toast.actionFailed', { action: t('sessions.turn') }), tone: 'error' });
    }).catch(() => {
      if (turnSelectionRequest.current !== request || currentTurnScope.current !== turnScope) return;
      setPendingTurnIndex(undefined);
      toast.show({ detail: t('sessions.turnLoadFailed'), title: t('toast.actionFailed', { action: t('sessions.turn') }), tone: 'error' });
    });
  }, [controlPlaneId, ensureTurnBody, instanceId, session, sessionId, t, toast, turnScope]);
  const handledInitialTurn = useRef('');
  useEffect(() => {
    if (!initialTurnId || !session || !sessionId) return;
    const key = `${sessionId}:${initialTurnId}`;
    if (handledInitialTurn.current === key) return;
    const index = (session.turns || []).findIndex((turn) => turn.id === initialTurnId || turn.providerTurnId === initialTurnId);
    if (index < 0) return;
    handledInitialTurn.current = key;
    requestTurnSelection(index);
  }, [initialTurnId, requestTurnSelection, session, sessionId]);
  const loadTurnPickerSummaries = useCallback(() => {
    if (!sessionId || !session || !client?.aiSessions.turnBody) return;
    void Promise.allSettled((session.turns || []).map((turn) => ensureTurnBody(turn.id)));
  }, [client?.aiSessions.turnBody, ensureTurnBody, session, sessionId]);
  useEffect(() => {
    if (!sessionId || !session || !client?.aiSessions.turnBody) return;
    const turns = session.turns || [];
    const indexes = detailMode === 'conversation'
      ? turns.map((_turn, index) => index)
      : [selectedTurnIndex, selectedTurnIndex - 1, selectedTurnIndex + 1, pendingTurnIndex]
        .filter((index): index is number => index !== undefined && index >= 0 && index < turns.length);
    let selectedFailed = false;
    for (const index of new Set(indexes)) {
      const target = turns[index];
      if (!target) continue;
      if (!mobileAiSessionStore.neededSessionTurn(controlPlaneId, instanceId, sessionId, target.id)) {
        if (index === selectedTurnIndex) setTurnBodyFailure((current) => current?.sessionId === sessionId && current.turnId === target.id ? undefined : current);
        continue;
      }
      void ensureTurnBody(target.id).then((ready) => {
        if (index === selectedTurnIndex && ready) {
          setTurnBodyFailure((current) => current?.sessionId === sessionId && current.turnId === target.id ? undefined : current);
        }
      }).catch((cause) => {
        if (index !== selectedTurnIndex || selectedFailed) return;
        selectedFailed = true;
        setTurnBodyFailure({
          sessionId,
          turnId: target.id,
          message: cause instanceof Error ? cause.message : t('sessions.unavailableDescription'),
        });
        const delay = Math.min(4_000, 400 * (2 ** turnBodyRetryAttempt.current));
        turnBodyRetryAttempt.current = Math.min(turnBodyRetryAttempt.current + 1, 4);
        setTimeout(() => {
          if (currentTurnScope.current === turnScope) setTurnBodyRetry((value) => value + 1);
        }, delay);
      });
    }
  }, [client, controlPlaneId, detailMode, ensureTurnBody, instanceId, pendingTurnIndex, selectedTurnIndex, session, sessionId, t, timelineTurnSignature, turnBodyRetry, turnScope]);
  useEffect(() => {
    timelineLoadInputs.current = { session, timelines };
  }, [session, timelines]);
  useEffect(() => {
    if (!focused) {
      timelineRefreshScope.current = undefined;
      return;
    }
    const timelineSession = timelineLoadInputs.current.session;
    const timelineStates = timelineLoadInputs.current.timelines;
    if (!client || !timelineSession || (!supportsTurnTimeline && !supportsSessionTimeline)) return;
    const refreshScope = JSON.stringify([controlPlaneId, instanceId, timelineSession.id, timelineRecoveryRevision]);
    const resumed = timelineRefreshScope.current !== refreshScope;
    timelineRefreshScope.current = refreshScope;
    const turns = aiSessionDisplayTurns(timelineSession);
    const visibleTurns = detailMode === 'conversation' ? turns : turns.slice(selectedTurnIndex, selectedTurnIndex + 1);
    const resumedTurns = resumed ? turns.filter((turn) => {
      const status = timelineStates[turn.id]?.status;
      return Boolean(status && status !== 'idle' && status !== 'loading');
    }) : [];
    const candidateTurns = [...new Map([...visibleTurns, ...resumedTurns].map((turn) => [turn.id, turn])).values()];
    const loadableTurns = candidateTurns.filter((turn) => {
      const state = timelineStates[turn.id];
      if (state?.status === 'loading') return false;
      if (resumed) return Boolean(state && state.status !== 'idle');
      return !state || state.status === 'idle' || state.status === 'stale';
    });
    if (!loadableTurns.length) return;
    if (supportsTurnTimeline) {
      for (const turn of loadableTurns) {
        const requestKey = JSON.stringify([controlPlaneId, instanceId, timelineSession.id, turn.id]);
        const requestToken = Symbol(requestKey);
        timelineRequests.current.set(requestKey, requestToken);
        mobileAiSessionStore.beginTurnTimeline(controlPlaneId, instanceId, timelineSession.id, turn);
        const revision = timelineStates[turn.id]?.revision;
        const syncKey = timelineSyncKey(controlPlaneId, instanceId);
        const knownItems = mobileAiSessionStore.turnTimelineSyncItems(controlPlaneId, instanceId, timelineSession.id, turn);
        const syncSupported = !timelineSyncUnsupportedInstances.has(syncKey) && Boolean(client.aiSessions.syncTurnTimeline);
        const request = syncSupported
          ? client.aiSessions.syncTurnTimeline(instanceId, timelineSession.id, turn.id, knownItems).catch((cause) => {
            if (!missingTimelineSyncRoute(cause)) throw cause;
            timelineSyncUnsupportedInstances.add(syncKey);
            return client.aiSessions.turnTimeline(
              instanceId,
              timelineSession.id,
              turn.id,
              revision,
            );
          })
          : revision
            ? client.aiSessions.turnTimeline(instanceId, timelineSession.id, turn.id, revision)
            : client.aiSessions.turnTimeline(instanceId, timelineSession.id, turn.id);
        void request.then((read) => {
          if (timelineRequests.current.get(requestKey) !== requestToken) return;
          if (read.kind === 'not-modified') {
            mobileAiSessionStore.resolveTurnTimelineNotModified(controlPlaneId, instanceId, timelineSession.id, turn, read.revision);
          } else if (read.kind === 'snapshot') {
            mobileAiSessionStore.resolveTurnTimelineSyncSnapshot(controlPlaneId, instanceId, timelineSession.id, turn, read.items, read.revision);
          } else if (read.kind === 'delta') {
            mobileAiSessionStore.applyTurnTimelineSyncDelta(controlPlaneId, instanceId, timelineSession.id, turn, read);
          } else {
            mobileAiSessionStore.resolveTurnTimeline(controlPlaneId, instanceId, timelineSession.id, turn, read.timeline.items, read.revision);
          }
        }).catch((cause) => {
          if (timelineRequests.current.get(requestKey) === requestToken) {
            mobileAiSessionStore.rejectTurnTimeline(controlPlaneId, instanceId, timelineSession.id, turn, cause instanceof Error ? cause.message : 'Could not load the turn timeline.');
          }
        }).finally(() => {
          if (timelineRequests.current.get(requestKey) === requestToken) timelineRequests.current.delete(requestKey);
        });
      }
    } else {
      const requestKey = JSON.stringify([controlPlaneId, instanceId, timelineSession.id, '']);
      const requestToken = Symbol(requestKey);
      timelineRequests.current.set(requestKey, requestToken);
      const sessionRevision = mobileAiSessionStore.timelineSessionRevision(controlPlaneId, instanceId, timelineSession.id);
      const revision = sessionRevision && turns.every((turn) => timelineStates[turn.id]?.revision === sessionRevision)
        ? sessionRevision
        : undefined;
      const syncKey = timelineSyncKey(controlPlaneId, instanceId);
      const knownItems = mobileAiSessionStore.timelineSyncItems(controlPlaneId, instanceId, timelineSession.id, turns);
      const syncSupported = !timelineSyncUnsupportedInstances.has(syncKey) && Boolean(client.aiSessions.syncTimeline);
      const request = syncSupported
        ? client.aiSessions.syncTimeline(instanceId, timelineSession.id, knownItems).catch((cause) => {
          if (!missingTimelineSyncRoute(cause)) throw cause;
          timelineSyncUnsupportedInstances.add(syncKey);
          return client.aiSessions.timeline(instanceId, timelineSession.id, revision);
        })
        : revision
          ? client.aiSessions.timeline(instanceId, timelineSession.id, revision)
          : client.aiSessions.timeline(instanceId, timelineSession.id);
      void request.then((read) => {
        if (timelineRequests.current.get(requestKey) !== requestToken) return;
        if (read.kind === 'not-modified') {
          mobileAiSessionStore.resolveSessionTimelineNotModified(controlPlaneId, instanceId, timelineSession.id, read.revision);
        } else if (read.kind === 'snapshot') {
          mobileAiSessionStore.resolveSessionTimelineSyncSnapshot(controlPlaneId, instanceId, timelineSession.id, turns, read.items, read.revision);
        } else if (read.kind === 'delta') {
          mobileAiSessionStore.applySessionTimelineSyncDelta(controlPlaneId, instanceId, timelineSession.id, turns, read);
        } else {
          mobileAiSessionStore.resolveSessionTimeline(controlPlaneId, instanceId, timelineSession.id, turns, read.timeline.items, read.revision);
        }
      }).catch((cause) => {
        if (timelineRequests.current.get(requestKey) !== requestToken) return;
        for (const turn of turns) mobileAiSessionStore.rejectTurnTimeline(controlPlaneId, instanceId, timelineSession.id, turn, cause instanceof Error ? cause.message : 'Could not load the session timeline.');
      }).finally(() => {
        if (timelineRequests.current.get(requestKey) === requestToken) timelineRequests.current.delete(requestKey);
      });
    }
    // Timeline store transitions deliberately do not restart in-flight reads.
  }, [client, controlPlaneId, detailMode, focused, instanceId, selectedTurnIndex, session?.id, supportsSessionTimeline, supportsTurnTimeline, timelineLoadRevision, timelineRecoveryRevision, timelineTurnSignature]);
  useEffect(() => {
    queueOrderPreviewRef.current = undefined;
    setQueueOrderPreview(undefined);
    setDraggingQueueId(undefined);
    queueDragOffsetY.set(0);
    queueDrag.current = undefined;
  }, [queueDragOffsetY, session?.queue.revision, sessionId]);
  // 决策的权威归属是 sessionId：只拉取当前会话自己的待决策。列表在打开会话/切换故事
  // 时拉取，之后在故事决策改变或所属节点恢复时刷新，不随会话快照重拉。
  const decisionsSessionId = session?.id;
  const decisionsStoryId = session?.storyId;
  const refreshStoryDecisions = useCallback(async (signal: AbortSignal) => {
    if (!client || !nodeId || !decisionsStoryId) {
      setStoryDecisionList([]);
      return;
    }
    try {
      const list = await client.stories.listDecisions(decisionsStoryId, nodeId, signal);
      if (!signal.aborted) setStoryDecisionList(list.decisions);
    } catch (error) {
      if (!signal.aborted) setStoryDecisionList([]);
      throw error;
    }
  }, [client, decisionsStoryId, nodeId]);
  useStoryEvents(refreshStoryDecisions, { storyId: decisionsStoryId, nodeId, acceptsEvent: (event) => event.type === StoryDecisionChangedEventType });
  const storyDecisions = useMemo(
    () => (decisionsSessionId ? pendingStoryDecisionsForSession(storyDecisionList, decisionsSessionId) : []),
    [decisionsSessionId, storyDecisionList],
  );
  const composerFadeBackdropStyle = useAnimatedStyle(() => ({
    bottom: interpolate(composerExpansion.value, [0, 1], [SESSION_COMPOSER_COLLAPSED_HEIGHT, composerExpandedHeight.value]) + composerBottomInset,
  }));
  const composerBackdropStyle = useAnimatedStyle(() => ({
    height: interpolate(composerExpansion.value, [0, 1], [SESSION_COMPOSER_COLLAPSED_HEIGHT, composerExpandedHeight.value]),
  }));
  useImperativeHandle(repositoryComposerRef, () => (input: RepositoryComposerInput) => {
    if (!session || session.id !== input.sessionId || instanceId !== input.instanceId || syncPhase !== 'ready' || !isAbsoluteRuntimePath(input.path)
      || activeQueueEdit || activeGoalEdit || restoringDraft.current) return false;
    const phase = actions?.state(mobileAiSessionBusyKey(controlPlaneId, instanceId, session.id, 'send'))?.phase;
    if (phase === 'busy' || phase === 'result-unknown') return false;
    if (input.file) {
      if (!canAttachRuntimeFile(session.cwd, input.path) || attachments.length >= AI_SESSION_MAX_MESSAGE_ATTACHMENTS
        || attachments.some(({ uploadRef }) => uploadRef?.source.type === 'runtime-path' && uploadRef.source.path === input.path)) return false;
      const uploadRef = runtimeFileAttachment({ ...input.file, path: input.path }, `local_${Crypto.randomUUID()}`);
      if (!uploadRef || (maxFileAttachmentBytes && uploadRef.kind === 'file' && uploadRef.size > maxFileAttachmentBytes)) return false;
      setAttachments((current) => [...current, { localId: uploadRef.id, kind: uploadRef.kind, name: uploadRef.name, mime: uploadRef.mime, size: uploadRef.size, phase: 'uploaded', uploadRef }]);
    } else {
      const current = latestDraft.current;
      const next = { ...current, text: appendRepositoryPath(current.text, input.path) };
      latestDraft.current = next;
      setDraft(next);
      if (draftTimer.current) clearTimeout(draftTimer.current);
      if (drafts) void drafts.write(controlPlaneId, instanceId, session.id, next);
    }
    dock?.setMode('expanded');
    return true;
  });
  const queueDragStyle = useAnimatedStyle(() => ({
    transform: [{ translateY: queueDragOffsetY.value }],
  }));
  if (!session) return <View style={[styles.fill, adaptive.contentStyle]}><SessionDetail aiSessions={aiSessions} appSessions={appSessions} instanceId={instanceId} instanceName={instanceName} messages={messages} onOpenAiSession={onOpenAiSession} onOpenBuiltinBrowser={onOpenBuiltinBrowser} onOpenFile={onOpenFile} onOpenTerminal={onOpenTerminal} recovering={syncPhase !== 'ready'} session={session} workspaceName={workspaceName} /></View>;
  const selectedTurn = session.turns?.[selectedTurnIndex];
  const selectedTurnBodyFailure = selectedTurn && turnBodyFailure && turnBodyFailure.sessionId === sessionId && turnBodyFailure.turnId === selectedTurn.id
    ? turnBodyFailure.message
    : undefined;
  const selectedTimeline = selectedTurn ? timelines?.[selectedTurn.id] : undefined;
  const selectedTimelineFailed = Boolean(selectedTurnBodyFailure || selectedTimeline?.status === 'error');
  const contentReadFailed = Boolean(loadError && !selectedTurn);
  const selectedTurnHasBody = Boolean(selectedTurn && mobileAiSessionStore.sessionTurnRevision(
    controlPlaneId,
    instanceId,
    session.id,
    selectedTurn.id,
  ));
  const initialTurnLoading = Boolean(
    session.turnsRevision
    && (session.turnCount ?? session.turns?.length ?? 0) > 0
    && !contentReadFailed
    && !selectedTimelineFailed
    && (!selectedTurn || !selectedTurnHasBody)
  );
  const selectedTurnRefreshing = initialTurnLoading || Boolean(!contentReadFailed && !selectedTimelineFailed && selectedTurn && mobileAiSessionStore.neededSessionTurn(
    controlPlaneId,
    instanceId,
    session.id,
    selectedTurn.id,
  ));
  const effectiveTimelines = selectedTurn && selectedTurnBodyFailure && selectedTimeline?.status !== 'error'
    ? {
      ...timelines,
      [selectedTurn.id]: {
        ...(selectedTimeline ?? { items: [] }),
        status: 'error' as const,
        error: selectedTurnBodyFailure,
      },
    }
    : timelines;
  const authoritativeActionsEnabled = syncPhase === 'ready';
  const isLatestTurn = detailMode === 'conversation' || selectedTurnIndex >= latestTurnIndex;
  const latestTurn = session.turns?.[latestTurnIndex];
  const latestVisibleTurnId = latestTurn?.id || aiSessionDisplayTurns(session).at(-1)?.id;
  const visibleSuggestion = visibleNextInputSuggestion({
    controlPlaneId,
    instanceId,
    sessionId: session.id,
    suggestion: nextInputSuggestionForSession(session, latestVisibleTurnId),
    draft,
    attachmentCount: attachments.length,
    editing: Boolean(activeQueueEdit || activeGoalEdit),
    actionsEnabled: authoritativeActionsEnabled,
  });
  const visibleSuggestionError = authoritativeActionsEnabled
    ? nextInputSuggestionErrorForSession(session, latestVisibleTurnId)
    : undefined;
  const latestTurnRunning = session.status === 'running' && (latestTurn ? latestTurn.status === 'running' : true);
  const showLatestTurnCapsule = detailMode === 'turn'
    && selectedTurnIndex < latestTurnIndex
    && (latestTurnRunning || session.unread);
  const latestTurnActivity = latestTurnRunning ? sessionActivityText(session, t) : undefined;
  const latestTurnRunningLabel = latestTurnActivity || t('sessions.thinking');
  const latestTurnCapsuleLabel = latestTurnRunning ? latestTurnRunningLabel : t('sessions.backToLatestMessage');
  const canInterrupt = canInterruptAiSession(session);
  const canPauseQueue = supportsDirectoryAiSessionQueuePause(instanceCapabilities);
  const supportsSendIdempotency = supportsDirectoryAiSessionSendIdempotency(instanceCapabilities);
  const queuePaused = session.queue.paused === true;
  const approvalPending = isAiSessionApprovalPending(session);
  const reasoningCapability = normalizeAiSessionReasoningEffortCapabilities(providerCapability);
  // Compatibility for v0.0.21: older directory responses do not publish provider decision capabilities.
  const approvalDecisions: ('allow' | 'deny' | 'skip')[] = session.actions?.approvalRequest?.decisions ?? providerCapability?.actions.approvalDecisions
    ?? (session.agent === 'codex' || session.agent === 'claude' ? ['allow', 'skip', 'deny'] : []);
  const state = (action: Parameters<typeof mobileAiSessionBusyKey>[3], queueId?: string) => actions?.state(mobileAiSessionBusyKey(controlPlaneId, instanceId, session.id, action, queueId));
  const sendState = state('send');
  const modelSelectionState = state('model-selection');
  const goalState = state('goal');
  const performAction = async <T,>(label: string, operation: () => Promise<MobileActionResult<T>>) => {
    const result = await operation();
    if (result.disposition === 'failed' || result.disposition === 'result-unknown') {
      toast.show({ detail: result.error, title: t('toast.actionFailed', { action: label }), tone: 'error' });
    }
    return result;
  };
  const setQueuePaused = async (paused: boolean) => {
    if (!actions || !authoritativeActionsEnabled) return;
    await performAction(t(paused ? 'workspace.resumeQueue' : 'workspace.pauseQueue'), () => actions.pauseQueue(instanceId, session.id, paused));
  };
  const executeGoalCommand = async (command: MobileAiSessionGoalCommand) => {
    if (!actions || !authoritativeActionsEnabled) return;
    const label = t(command === 'pause' ? 'sessions.goal.pause' : command === 'resume' ? 'sessions.goal.resume' : 'sessions.goal.clear');
    await performAction(label, () => actions.goal(instanceId, session.id, command));
  };
  // 决策答复只有一套提交/重试状态机：提交后把权威响应写回会话内的待决策列表。
  const submitStoryDecision = async (decision: StoryDecision, input: StoryDecisionAnswerInput, retry = false) => {
    if (!client || !session.storyId || !nodeId) return;
    setDecisionBusyId(decision.id);
    setDecisionError(undefined);
    try {
      const updated = await client.stories.decideStory(session.storyId, decision.id, nodeId, {
        expectedRevision: decision.revision,
        ...input,
        ...(retry ? { retry: true } : {}),
      });
      setStoryDecisionList((current) => current
        .map((candidate) => (candidate.id === updated.id ? updated : candidate))
        .filter((candidate) => candidate.status === 'pending'));
      setDecisionResume(undefined);
    } catch (cause) {
      setDecisionError({ decisionId: decision.id, message: cause instanceof Error ? cause.message : String(cause) });
      setDecisionResume(isStoryDecisionResumePending(cause) ? { decisionId: decision.id, input } : undefined);
    } finally {
      setDecisionBusyId('');
    }
  };
  const cancelStoryDecision = async (decision: StoryDecision) => {
    if (!client || !session.storyId || !nodeId) return;
    setDecisionBusyId(decision.id);
    setDecisionError(undefined);
    try {
      const updated = await client.stories.cancelDecision(session.storyId, decision.id, nodeId, { expectedRevision: decision.revision });
      setStoryDecisionList((current) => current.filter((candidate) => candidate.id !== updated.id));
      setDecisionResume(undefined);
    } catch (cause) {
      setDecisionError({ decisionId: decision.id, message: cause instanceof Error ? cause.message : String(cause) });
    } finally {
      setDecisionBusyId('');
    }
  };
  const retryStoryDecision = (decision: StoryDecision) => {
    const pending = decisionResume;
    if (pending?.decisionId === decision.id) void submitStoryDecision(decision, pending.input, true);
  };
  const continueFromTurn = async (turn: { id: string }) => {
    if (!actions || !authoritativeActionsEnabled) return;
    const result = await performAction(t('sessions.continueFromTurn'), () => actions.fork(instanceId, session.id, turn.id, Crypto.randomUUID()));
    if (result.disposition === 'accepted') onOpenSession?.(result.result.aiSessionId);
  };
  const updateModelSelection = async (selection: NonNullable<typeof session.modelSelection>) => {
    if (!actions || !authoritativeActionsEnabled || modelSelectionState?.phase === 'busy') return;
    const result = await performAction(t('sessions.model'), () => actions.updateModelSelection(instanceId, session.id, Crypto.randomUUID(), selection));
    if (result.disposition === 'accepted') {
      void rememberAiSessionCreationPreferences(controlPlaneId, session.agent, { modelSelection: selection });
      void refresh?.().catch(() => undefined);
    }
    if (result.disposition !== 'accepted') rerender((value) => value + 1);
  };
  const updateReasoningEffort = async (effort: AiSessionReasoningEffort) => {
    if (!actions || !authoritativeActionsEnabled || reasoningState?.phase === 'busy') return;
    const result = await performAction(t('sessions.reasoningEffort'), () => actions.updateReasoningEffort(instanceId, session.id, Crypto.randomUUID(), effort));
    if (result.disposition === 'accepted') {
      void rememberAiSessionCreationPreferences(controlPlaneId, session.agent, { reasoningEffort: effort });
      void refresh?.().catch(() => undefined);
    }
    if (result.disposition !== 'accepted') rerender((value) => value + 1);
  };
  const reasoningState = state('reasoning-effort');
  const queuedItems = session.queue.items.filter((item) => item.status === 'queued');
  const displayedQueueItems = queueItemsWithQueuedOrder(session.queue.items, queueOrderPreview);
  const commitQueueOrder = async (queueIds: string[]) => {
    if (!actions || arraysEqual(queueIds, queuedItems.map((item) => item.id))) return;
    const result = await performAction(t('workspace.reorderAction'), () => actions.reorderQueue(instanceId, session.id, session.queue.revision, queueIds));
    if (result.disposition !== 'accepted') {
      queueOrderPreviewRef.current = undefined;
      setQueueOrderPreview(undefined);
    }
  };
  const moveQueuedMessage = (queueId: string, offset: -1 | 1) => {
    const queueIds = queuedItems.map((item) => item.id);
    const index = queueIds.indexOf(queueId);
    const target = index + offset;
    if (index < 0 || target < 0 || target >= queueIds.length) return;
    const reordered = moveQueueId(queueIds, index, target);
    queueOrderPreviewRef.current = reordered;
    setQueueOrderPreview(reordered);
    void commitQueueOrder(reordered);
  };
  const beginQueueDrag = (queueId: string) => {
    const sourceIds = queuedItems.map((item) => item.id);
    let cursor = 0;
    const targets = sourceIds.flatMap((id, index) => {
      const height = queueRowHeights.current.get(id);
      if (!height) return [];
      const target = { index, center: cursor + height / 2 };
      cursor += height + StyleSheet.hairlineWidth;
      return [target];
    });
    const source = targets.find((target) => sourceIds[target.index] === queueId);
    if (!source || targets.length < 2) return;
    queueDrag.current = { queueId, sourceCenter: source.center, sourceIds, targets };
    queueOrderPreviewRef.current = sourceIds;
    setQueueOrderPreview(sourceIds);
    setDraggingQueueId(queueId);
    queueDragOffsetY.set(0);
  };
  const updateQueueDrag = (queueId: string, dy: number) => {
    const drag = queueDrag.current;
    if (!drag || drag.queueId !== queueId) return;
    const preview = queueDragPreview(drag.sourceIds, queueId, drag.sourceCenter, drag.targets, dy);
    queueDragOffsetY.set(preview.offsetY);
    if (!arraysEqual(preview.queueIds, queueOrderPreviewRef.current)) {
      queueOrderPreviewRef.current = preview.queueIds;
      setQueueOrderPreview(preview.queueIds);
    }
  };
  const finishQueueDrag = (queueId: string) => {
    const drag = queueDrag.current;
    if (!drag || drag.queueId !== queueId) return;
    const reordered = queueOrderPreviewRef.current || drag.sourceIds;
    queueDrag.current = undefined;
    setDraggingQueueId(undefined);
    queueDragOffsetY.set(0);
    if (arraysEqual(reordered, drag.sourceIds)) {
      queueOrderPreviewRef.current = undefined;
      setQueueOrderPreview(undefined);
      return;
    }
    void commitQueueOrder(reordered);
  };
  const cancelQueueDrag = (queueId: string) => {
    if (queueDrag.current?.queueId !== queueId) return;
    queueDrag.current = undefined;
    queueOrderPreviewRef.current = undefined;
    setQueueOrderPreview(undefined);
    setDraggingQueueId(undefined);
    queueDragOffsetY.set(0);
  };
  const restoreDraftAfterQueueEdit = (edit: NonNullable<typeof activeQueueEdit>) => {
    if (queueEditRef.current !== edit) return;
    if (edit.sessionId !== currentSessionId.current) {
      setQueueEdit((current) => current === edit ? undefined : current);
      return;
    }
    setQueueEdit(undefined);
    setDraft(edit.previousDraft);
    latestDraft.current = edit.previousDraft;
    setAttachments(edit.previousAttachments);
    setRuntimeCandidates(edit.previousRuntimeCandidates);
    if (draftTimer.current) clearTimeout(draftTimer.current);
    void drafts?.write(controlPlaneId, instanceId, session.id, edit.previousDraft);
  };
  const restoreDraftAfterGoalEdit = (edit: NonNullable<typeof activeGoalEdit>) => {
    if (goalEditRef.current !== edit) return;
    if (edit.sessionId !== currentSessionId.current) {
      setGoalEdit((current) => current === edit ? undefined : current);
      return;
    }
    setGoalEdit(undefined);
    setDraft(edit.previousDraft);
    latestDraft.current = edit.previousDraft;
    setAttachments(edit.previousAttachments);
    setRuntimeCandidates(edit.previousRuntimeCandidates);
    if (draftTimer.current) clearTimeout(draftTimer.current);
    void drafts?.write(controlPlaneId, instanceId, session.id, edit.previousDraft);
  };
  const beginQueueEdit = (item: AiSessionQueuedMessage) => {
    const previous = activeQueueEdit;
    const goal = activeGoalEdit;
    if (goal) setGoalEdit(undefined);
    setQueueEdit({
      sessionId: session.id,
      queueId: item.id,
      originalMessage: item.message,
      originalAttachmentIds: item.attachments.map((attachment) => attachment.id),
      previousDraft: previous?.previousDraft ?? goal?.previousDraft ?? composerDraft,
      previousAttachments: previous?.previousAttachments ?? goal?.previousAttachments ?? attachments,
      previousRuntimeCandidates: previous?.previousRuntimeCandidates ?? goal?.previousRuntimeCandidates ?? runtimeCandidates,
    });
    setDraft({ text: item.message });
    setAttachments(item.attachments.map((attachment) => ({
      localId: attachment.id,
      kind: attachment.kind,
      name: attachment.name,
      mime: attachment.mime,
      size: attachment.size,
      phase: 'uploaded',
      retained: true,
    })));
    setRuntimeCandidates([]);
    setComposerFocused(true);
    setComposerFocusRequest((value) => value + 1);
  };
  const beginGoalEdit = (goal: AiSessionGoal) => {
    const previous = activeGoalEdit;
    const queue = activeQueueEdit;
    if (queue) setQueueEdit(undefined);
    setGoalEdit({
      sessionId: session.id,
      originalObjective: goal.objective,
      previousDraft: previous?.previousDraft ?? queue?.previousDraft ?? composerDraft,
      previousAttachments: previous?.previousAttachments ?? queue?.previousAttachments ?? attachments,
      previousRuntimeCandidates: previous?.previousRuntimeCandidates ?? queue?.previousRuntimeCandidates ?? runtimeCandidates,
    });
    setDraft({ text: goal.objective });
    setAttachments([]);
    setRuntimeCandidates([]);
    setComposerFocused(true);
    setComposerFocusRequest((value) => value + 1);
  };
  const saveQueueEdit = async () => {
    if (!actions || !activeQueueEdit || (!draft.trim() && !attachments.length)) return;
    const attachmentIds = attachments.map((attachment) => attachment.localId);
    if (draft.trim() === activeQueueEdit.originalMessage.trim()
      && attachmentIds.length === activeQueueEdit.originalAttachmentIds.length
      && attachmentIds.every((id, index) => id === activeQueueEdit.originalAttachmentIds[index])) {
      restoreDraftAfterQueueEdit(activeQueueEdit);
      return;
    }
    let refs;
    try { refs = usableQueueEditRefs(attachments); }
    catch (cause) { setAttachments((current) => [...current, { localId: 'validation', kind: 'file', name: 'Attachment', mime: 'application/octet-stream', size: 0, phase: 'failed', error: cause instanceof Error ? cause.message : 'Attachment invalid.' }]); return; }
    const result = await performAction(t('workspace.saveAction'), () => actions.editQueue(instanceId, session.id, activeQueueEdit.queueId, session.queue.revision, draft.trim(), refs));
    if (result.disposition === 'accepted') restoreDraftAfterQueueEdit(activeQueueEdit);
  };
  const saveGoalEdit = async () => {
    if (!actions || !activeGoalEdit || !draft.trim()) return;
    if (draft.trim() === activeGoalEdit.originalObjective.trim()) {
      restoreDraftAfterGoalEdit(activeGoalEdit);
      return;
    }
    const result = await performAction(t('sessions.goal.saveEdit'), () => actions.goal(instanceId, session.id, `edit ${draft.trim()}`));
    if (result.disposition === 'accepted') restoreDraftAfterGoalEdit(activeGoalEdit);
  };
  const clearMessageDraft = async () => {
    if (currentTurnScope.current === turnScope) {
      setDraft(emptyDraft);
      latestDraft.current = emptyDraft;
      if (draftTimer.current) clearTimeout(draftTimer.current);
    }
    await drafts?.write(controlPlaneId, instanceId, session.id, emptyDraft);
  };
  const runCommand = async (input: AiSessionCommandInput) => {
    if (!actions) return;
    const result = await performAction(t('sessions.composer.runCommand'), () => actions.executeCommand(instanceId, session.id, input));
    if (result.disposition !== 'accepted') return;
    await clearMessageDraft();
    if (input.command === 'goal' && !input.argument) toast.show({ title: result.result.value || t('sessions.composer.noGoal') });
  };
  const send = async () => {
    if (!actions || (!draft.trim() && !attachments.length)) return;
    let refs;
    try { refs = usableUploadRefs(attachments); }
    catch (cause) { setAttachments((current) => [...current, { localId: 'validation', kind: 'file', name: 'Attachment', mime: 'application/octet-stream', size: 0, phase: 'failed', error: cause instanceof Error ? cause.message : 'Attachment invalid.' }]); return; }
    const requestedPermissionMode = permissionSelection && permissionSelection.key === permissionKey && permissionSelection.resolved
      ? permissionSelection.mode
      : defaultPermissionMode;
    const selectedPermissionMode = requestedPermissionMode && permissionModes.includes(requestedPermissionMode)
      ? requestedPermissionMode
      : permissionModes[0];
    const { message, mentions, references } = composerMessage(draft, composerDraft.mentions ?? []);
    const annotation = mentions.length && supportsDirectoryAiSessionMessageMentions(instanceCapabilities) ? { mentions } : {};
    const result = await performAction(t('composer.send'), () => actions.send(instanceId, session.id, aiSessionMessageText(message, supportsDirectoryAiSessionAttachmentOnlyMessages(instanceCapabilities)), selectedPermissionMode, refs, 'auto', { idempotent: supportsSendIdempotency, ...(references.length ? { references } : {}), ...annotation }));
    if (result.disposition === 'accepted') {
      if (currentTurnScope.current === turnScope) setAttachments([]);
      await clearMessageDraft();
    } else if (result.disposition === 'result-unknown' && !supportsSendIdempotency) setAttachments([]);
  };
  const selectLocal = async (source: 'camera' | 'image' | 'file') => {
    if (!client) return;
    const kind = source === 'file' ? 'file' : 'image';
    try {
      const local = await (source === 'camera' ? pickCamera() : source === 'image' ? pickImage() : pickDocument());
      if (!local) return;
      await uploadLocalAttachment(local);
    } catch (cause) {
      setAttachments((current) => [...current, { localId: `failed:${Date.now()}`, kind, name: 'Attachment', mime: 'application/octet-stream', size: 0, phase: 'failed', error: isCameraPermissionDeniedError(cause) ? t('composer.cameraPermissionRequired') : cause instanceof Error ? cause.message : 'Could not select attachment.' }]);
    }
  };
  const uploadLocalAttachment = async (local: MobileLocalFile, replaceLocalId?: string) => {
    if (!client) return;
    const pending = uploadingMobileAttachment(local, maxFileAttachmentBytes);
    if (local.kind === 'image' && local.temporary) previewTemporaryUris.current.add(local.uri);
    setAttachments((current) => replaceLocalId
      ? current.map((item) => item.localId === replaceLocalId ? pending : item)
      : [...current.filter((item) => item.localId !== pending.localId), pending]);
    const uploaded = await uploadMobileAttachment(client, { instanceId, sessionId: session.id }, local, {
      maxFileAttachmentBytes,
      retainImagePreview: true,
      onProgress: (progress) => setAttachments((current) => current.map((item) => (
        item.localId === pending.localId && item.phase === 'uploading' ? { ...item, progress } : item
      ))),
    });
    setAttachments((current) => current.map((item) => item.localId === pending.localId ? uploaded : item));
    return uploaded;
  };
  const pasteImages = async (uris: string[]) => {
    if (!client || activeGoalEdit) return;
    await Promise.all(uris.map(async (uri, index) => {
      try {
        await uploadLocalAttachment(mobilePastedImage(uri));
      } catch (cause) {
        try { new File(uri).delete(); } catch { /* The native wrapper owns only temporary paste files. */ }
        const failed: MobilePendingAttachment = {
          error: cause instanceof Error ? cause.message : 'Could not paste image.',
          kind: 'image',
          localId: `clipboard-failed:${Date.now()}:${index}`,
          mime: 'application/octet-stream',
          name: 'Clipboard image',
          phase: 'failed',
          size: 0,
        };
        setAttachments((current) => [...current, failed]);
      }
    }));
  };
  const pasteText = async (text: string) => {
    if (!client || activeQueueEdit || activeGoalEdit) return;
    try {
      if (attachments.length >= 6) throw new Error('You can attach at most 6 files.');
      const nextSequence = pastedTextSequence.current + 1;
      const local = mobilePastedText(text, nextSequence, maxFileAttachmentBytes);
      pastedTextSequence.current = nextSequence;
      await uploadLocalAttachment(local);
    } catch (cause) {
      toast.show({ detail: cause instanceof Error ? cause.message : 'Could not attach pasted text.', title: t('composer.addAttachment'), tone: 'error' });
    }
  };
  const retryAttachment = async (attachment: MobilePendingAttachment) => {
    if (!client || !attachment.retryLocal) return;
    await uploadLocalAttachment(attachment.retryLocal, attachment.localId);
  };
  const removeAttachment = (attachment: MobilePendingAttachment) => {
    if (attachment.previewTemporary && attachment.previewUri) {
      try { new File(attachment.previewUri).delete(); } catch { /* Cache may already be gone. */ }
      previewTemporaryUris.current.delete(attachment.previewUri);
    }
    if (attachment.retryLocal?.temporary) {
      try { new File(attachment.retryLocal.uri).delete(); } catch { /* Temporary paste cache may already be gone. */ }
    }
    setAttachments((current) => current.filter((item) => item.localId !== attachment.localId));
  };
  const loadRuntimeFiles = async () => {
    if (!client) return;
    try {
      const catalog = await client.aiSessions.mentionCatalog(instanceId, session.id);
      setRuntimeCandidates(catalog.candidates.filter((candidate) => candidate.kind === 'file').slice(0, 20));
    } catch { setRuntimeCandidates([]); }
  };
  const updateDraft = (next: MobileAiSessionDraft) => {
    setDraft(next);
    if (activeQueueEdit || activeGoalEdit) return;
    latestDraft.current = next;
    if (draftTimer.current) clearTimeout(draftTimer.current);
    if (drafts) draftTimer.current = setTimeout(() => { void drafts.write(controlPlaneId, instanceId, session.id, next); }, 150);
  };
  const acceptNextInputSuggestion = () => {
    if (!visibleSuggestion) return;
    consumeNextInputSuggestion(nextInputSuggestionKey(controlPlaneId, instanceId, session.id, visibleSuggestion.turnId));
    const text = visibleSuggestion.text;
    const next = { text };
    setDraft(next);
    latestDraft.current = next;
    if (draftTimer.current) clearTimeout(draftTimer.current);
    if (drafts) void drafts.write(controlPlaneId, instanceId, session.id, next);
    setComposerFocused(true);
    const nextFocusRequest = composerFocusRequest + 1;
    setComposerSelectionEnd(text.length);
    setComposerSelectionRequestKey(nextFocusRequest);
    setComposerFocusRequest(nextFocusRequest);
    rerender((value) => value + 1);
  };
  const dismissNextInputSuggestion = () => {
    if (!visibleSuggestion) return;
    consumeNextInputSuggestion(nextInputSuggestionKey(controlPlaneId, instanceId, session.id, visibleSuggestion.turnId));
    rerender((value) => value + 1);
  };
  const openNextInputSuggestionError = () => {
    if (!visibleSuggestionError) return;
    Alert.alert(
      t('suggestion.errorLabel'),
      `${visibleSuggestionError.message}\n\n${t('suggestion.errorSettingsHint')}`,
      [{ text: t('common.cancel'), style: 'cancel' }],
    );
  };
  const addTextToConversation = (text: string) => {
    const current = latestDraft.current;
    const value = appendConversationText(current.text, text);
    if (value === current.text) return;
    const next = { ...current, text: value };
    setDraft(next);
    latestDraft.current = next;
    if (!queueEditRef.current && !goalEditRef.current) {
      if (draftTimer.current) clearTimeout(draftTimer.current);
      if (drafts) void drafts.write(controlPlaneId, instanceId, session.id, next);
    }
    setComposerFocused(true);
    setComposerFocusRequest((value) => value + 1);
  };
  const currentSettings = composerSettings?.client === client && composerSettings?.controlPlaneId === controlPlaneId ? composerSettings : undefined;
  const commandTrigger = session.agent === 'codex' ? currentSettings?.commandTrigger : undefined;
  const mentionCapabilities = session ? directoryAiSessionComposerMentionCapabilities(instanceCapabilities, session.agent) : undefined;
  const mentionContext = client && session.cwd && mentionCapabilities && (miniApps || hasAiSessionMentions(mentionCapabilities))
    ? { client, instanceId, sessionId: session.id, cwd: session.cwd, capabilities: mentionCapabilities, directory, miniApps } : undefined;
  const command = commandTrigger && !activeQueueEdit && !activeGoalEdit ? parseAiSessionCommand(draft, commandTrigger, session.agent) : undefined;
  const parsedCommand = command ? AiSessionCommandInputSchema.safeParse(command) : undefined;
  const sessionBusy = session.status === 'running' || session.status === 'waiting';
  const commandUnavailable = Boolean(command && sessionBusy && aiSessionCommandRequiresIdle(command.command));
  const hasDraft = Boolean(draft.trim() || attachments.length);
  const queueEditUnchanged = Boolean(activeQueueEdit
    && draft.trim() === activeQueueEdit.originalMessage.trim()
    && attachments.length === activeQueueEdit.originalAttachmentIds.length
    && attachments.every((attachment, index) => attachment.localId === activeQueueEdit.originalAttachmentIds[index]));
  const composerAction = activeQueueEdit || activeGoalEdit ? 'save' : !hasDraft && canInterrupt ? 'stop' : 'send';
  const composerOperationState = composerAction === 'stop' ? state('interrupt')
    : activeQueueEdit ? state('queue-edit', activeQueueEdit.queueId)
      : activeGoalEdit || command?.command === 'goal' ? goalState : command ? state('command') : sendState;
  const composerBusy = composerOperationState?.phase === 'busy';
  const attachmentUploading = attachments.some((attachment) => attachment.phase === 'uploading');
  const composerDisabled = !authoritativeActionsEnabled || !actions || attachmentUploading || ['busy', 'result-unknown'].includes(composerOperationState?.phase || '')
    || (composerAction === 'stop' ? !canInterrupt : composerAction === 'save'
      ? !hasDraft || (activeQueueEdit ? queueEditUnchanged : draft.trim() === activeGoalEdit?.originalObjective?.trim())
      : command ? commandUnavailable || !parsedCommand?.success : !session.actions?.send || !hasDraft);
  const runComposerAction = () => {
    if (composerDisabled) return;
    if (composerAction === 'stop' && actions) void performAction(t('composer.stop'), () => actions.interrupt(instanceId, session.id));
    else if (composerAction === 'save' && activeQueueEdit) void saveQueueEdit();
    else if (composerAction === 'save' && activeGoalEdit) void saveGoalEdit();
    else if (command) {
      if (parsedCommand?.success) void runCommand(parsedCommand.data);
    }
    else void send();
  };
  const setComposerFocus = (focused: boolean) => {
    if (focused) dock?.setMode('expanded');
    if (!focused && activeQueueEdit) restoreDraftAfterQueueEdit(activeQueueEdit);
    setComposerFocused(focused);
  };
  const dismissKeyboard = () => {
    Keyboard.dismiss();
    setComposerBlurRequest((value) => value + 1);
  };
  const updatePermissionMode = (mode: AiSessionPermissionMode) => {
    if (!permissionModes.includes(mode)) return;
    if (permissionKey) setPermissionSelection({ key: permissionKey, mode, resolved: true });
    if (sessionId && permissions) void permissions.write(controlPlaneId, instanceId, sessionId, mode).catch(() => undefined);
  };
  const bottomBackdrop = composerBottomBackdropGeometry(composerBottomInset);
  const overlayInsetStyle = adaptive.contentInsets.left || adaptive.contentInsets.right
    ? { left: adaptive.contentInsets.left, right: adaptive.contentInsets.right }
    : undefined;
  return (
    <View pointerEvents="box-none" style={[styles.fill, !dock && { backgroundColor: colors.background }]} testID="session-workspace-background">
      <KeyboardAvoidingView pointerEvents="box-none" behavior={sessionKeyboardAvoidingBehavior(Platform.OS)} style={[styles.fill, !dock && { backgroundColor: colors.background }]} testID="session-workspace">
      <SessionResourceDock
        title={session.title || workspaceName || session.agent}
        activity={approvalPending ? t('sessions.approvalNeeded') : sessionActivityText(session, t)}
        lastMessage={dock?.mode === 'composer' ? latestAiSessionMessage(session, messages) : undefined}
        running={session.status === 'running'} queueCount={session.queue.items.length}
        onDetailTouchStart={dismissKeyboard}
        detail={<MarkdownPlaybackContext.Provider value={focused && appActive && detailVisible}>
        <SessionDetail
          aiSessions={aiSessions}
          appSessions={appSessions}
          client={client}
          instanceId={instanceId}
          runtimeFilesSupported={supportsDirectoryRuntimeFiles(instanceCapabilities)}
          bottomInset={dock ? 0 : composerOverlayHeight}
          contentLoading={initialTurnLoading}
          keyboardViewportRevision={keyboardViewportRevision}
          onScrollBeginDrag={dismissKeyboard}
          instanceName={instanceName}
          messages={messages}
          mode={detailMode}
          onAddToConversation={addTextToConversation}
          onModeChange={setDetailMode}
          onLoadTimeline={requestTimelineLoad}
          onLoadToolActivity={toolActivity.load}
          onTurnPickerOpen={loadTurnPickerSummaries}
          toolActivityEnabled={supportsToolActivity}
          toolActivityWindows={toolActivity.windows}
          onOpenBuiltinBrowser={onOpenBuiltinBrowser}
          onOpenFile={onOpenFile && openResourceFile}
          onOpenTerminal={onOpenTerminal}
          onOpenAiSession={onOpenAiSession}
          onOpenInstance={onOpenInstance}
          instances={directory?.instances}
          onOpenRemoteDesktopPreview={onOpenRemoteDesktopPreview}
          onOpenRemoteDesktopDetail={onOpenRemoteDesktopDetail}
          onChangeRemoteDesktopSource={onChangeRemoteDesktopSource}
          onRemoveRemoteDesktop={onRemoveRemoteDesktop}
          onRetryTimeline={(turn) => {
            if (selectedTurnBodyFailure) {
              setTurnBodyFailure(undefined);
              setTurnBodyRetry((value) => value + 1);
            }
            mobileAiSessionStore.retryTurnTimeline(controlPlaneId, instanceId, session.id, turn);
          }}
          onRetryContent={onRetryLoad}
          onContinueFromTurn={continueFromTurn}
          onLatestVisibilityChange={reportVisibility}
          onTurnIndexChange={requestTurnSelection}
          pendingTurnIndex={pendingTurnIndex}
          remoteDesktopTarget={remoteDesktopTarget}
          remoteDesktopSourceEnded={remoteDesktopSourceEnded}
          renderRemoteDesktopInlinePreview={renderRemoteDesktopInlinePreview}
          session={session}
          sessionTriggers={sessionTriggers}
          showModePicker={controlledDetailMode === undefined}
          timelineEnabled={supportsTurnTimeline || supportsSessionTimeline || supportsLiveTimeline}
          timelineHistoryEnabled={supportsTurnTimeline || supportsSessionTimeline}
          timelines={effectiveTimelines}
          turnLoading={pendingTurnIndex !== undefined || selectedTurnRefreshing}
          turnIndex={selectedTurnIndex}
          contentError={loadError}
          workspaceName={workspaceName}
        />
        </MarkdownPlaybackContext.Provider>}
      >
      {!dock ? <>
        <Animated.View pointerEvents="none" style={[styles.composerBackdrop, overlayInsetStyle, { height: 16 }, composerFadeBackdropStyle]} testID="session-composer-fade-backdrop">
          <Svg height="100%" width="100%">
            <Defs>
              <LinearGradient id="session-composer-gradient" x1="0" x2="0" y1="0" y2="100%">
                <Stop offset={0} stopColor={colors.background} stopOpacity={COMPOSER_BACKDROP_OPACITIES.fade[0]} />
                <Stop offset={1} stopColor={colors.background} stopOpacity={COMPOSER_BACKDROP_OPACITIES.fade[1]} />
              </LinearGradient>
            </Defs>
            <Rect fill="url(#session-composer-gradient)" height="100%" width="100%" />
          </Svg>
        </Animated.View>
        <Animated.View pointerEvents="none" style={[styles.composerBackdrop, overlayInsetStyle, { backgroundColor: colors.background, bottom: composerBottomInset, opacity: COMPOSER_BACKDROP_OPACITIES.composer }, composerBackdropStyle]} testID="session-composer-backdrop" />
        <View pointerEvents="none" style={[styles.composerBackdrop, overlayInsetStyle, { bottom: 0, height: bottomBackdrop.height }]} testID="session-composer-bottom-backdrop">
          <Svg height="100%" width="100%">
            <Defs>
              <LinearGradient id="session-composer-bottom-gradient" x1="0" x2="0" y1="0" y2="100%">
                <Stop offset={bottomBackdrop.locations[0]} stopColor={colors.background} stopOpacity={COMPOSER_BACKDROP_OPACITIES.bottom[0]} />
                <Stop offset={bottomBackdrop.locations[1]} stopColor={colors.background} stopOpacity={COMPOSER_BACKDROP_OPACITIES.bottom[1]} />
                <Stop offset={bottomBackdrop.locations[2]} stopColor={colors.background} stopOpacity={COMPOSER_BACKDROP_OPACITIES.bottom[2]} />
              </LinearGradient>
            </Defs>
            <Rect fill="url(#session-composer-bottom-gradient)" height="100%" width="100%" />
          </Svg>
        </View>
      </> : null}
      <View onLayout={(event) => setComposerOverlayHeight(event.nativeEvent.layout.height)} style={dock ? styles.dockActions : [styles.actions, overlayInsetStyle, { paddingBottom: composerBottomInset }]} testID="session-actions">
        <ResourceDockAccessories dragging={Boolean(draggingQueueId)}>
        {detailVisible ? <>
        {!authoritativeActionsEnabled && offlineNoticeVisible ? (
          <View style={[styles.notice, { backgroundColor: colors.notice }]}> 
            <Icon color={colors.noticeText} name="cloud-offline-outline" size={16} />
            <Text accessibilityLiveRegion="polite" style={[styles.noticeText, { color: colors.noticeText }]}>{t('workspace.offline')}</Text>
          </View>
        ) : null}
        {isLatestTurn && approvalPending && approvalDecisions.length ? (
          <View style={[styles.approval, { backgroundColor: colors.notice }]}> 
            <View style={styles.approvalTitleRow}>
              <Icon color={colors.noticeText} name="hand-left" size={17} />
              <Text style={[styles.approvalTitle, { color: colors.noticeText }]}>{t('sessions.approvalNeeded')}</Text>
            </View>
            <View style={styles.actionRow}>
              {approvalDecisions.map((decision) => (
                <ApprovalButton key={decision} decision={decision} label={t(`workspace.${decision}` as 'workspace.allow')} disabled={!authoritativeActionsEnabled || !actions || ['busy', 'result-unknown'].includes(state('approval')?.phase || '')} onPress={() => {
                  const decisionLabel = t(`workspace.${decision}` as 'workspace.allow');
                  Alert.alert(t('workspace.resolveApproval'), t('workspace.sendDecision', { decision: decisionLabel }), [
                    { text: t('common.cancel'), style: 'cancel' },
                    { text: decisionLabel, onPress: () => { if (actions) void performAction(decisionLabel, () => actions.approval(instanceId, session.id, decision, session.actions?.approvalRequest?.id)); } },
                  ]);
                }} />
              ))}
            </View>
          </View>
        ) : null}
        {storyDecisions.length ? <View style={[styles.decisionsFrame, { backgroundColor: colors.surface, borderColor: colors.border }]} testID="session-decisions">
          <View style={[styles.decisionsHeader, { borderBottomColor: colors.border }]}>
            <CircleHelp color={colors.textMuted} size={mobileWebMetric(14)} />
            <Text style={[styles.decisionsTitle, { color: colors.text }]}>{t('stories.decisions')}</Text>
            <Text style={[styles.decisionsCount, { color: colors.textMuted }]}>{storyDecisions.length}</Text>
          </View>
          <ScrollView contentContainerStyle={styles.decisionsContent} keyboardShouldPersistTaps="handled" nestedScrollEnabled style={styles.decisionsList}>
          {storyDecisions.map((decision, index) => (
            <View key={decision.id} style={[styles.decision, index ? { borderTopColor: colors.border, borderTopWidth: StyleSheet.hairlineWidth } : null]} testID={`session-decision-${decision.id}`}>
              <Text style={[styles.decisionQuestion, { color: colors.text }]}>{decision.question}</Text>
              {decision.context ? <Text style={[styles.decisionContext, { color: colors.textMuted }]}>{t('stories.decisionContext')}: {decision.context}</Text> : null}
              <StoryDecisionAnswer
                busy={decisionBusyId === decision.id}
                decision={decision}
                disabled={!authoritativeActionsEnabled}
                key={decision.id}
                onCancel={() => { void cancelStoryDecision(decision); }}
                onSubmit={(input) => { void submitStoryDecision(decision, input); }}
              />
              {decisionError?.decisionId === decision.id ? <Text accessibilityLiveRegion="polite" style={[styles.decisionError, { color: colors.error }]}>{decisionError.message}</Text> : null}
              {decisionResume?.decisionId === decision.id ? (
                <View style={styles.decisionResume}>
                  <Text style={[styles.decisionResumeText, { color: colors.textMuted }]}>{t('stories.decisionResumePending')}</Text>
                  <Pressable accessibilityRole="button" onPress={() => retryStoryDecision(decision)} style={({ pressed }) => [styles.decisionRetry, pressed && styles.pressed]}>
                    <Text style={[styles.decisionRetryText, { color: colors.primary }]}>{t('stories.decisionRetry')}</Text>
                  </Pressable>
                </View>
              ) : null}
            </View>
          ))}
          </ScrollView>
        </View> : null}
        {showLatestTurnCapsule ? <RunningTurnCapsule label={latestTurnCapsuleLabel} onPress={() => requestTurnSelection(latestTurnIndex)} unread={!latestTurnRunning && session.unread} /> : null}
        {isLatestTurn && session.queue.items.length ? <View style={[styles.queueListFrame, { backgroundColor: colors.surface, borderColor: colors.border }]}>
          <View style={[styles.queueHeader, { borderBottomColor: colors.border }]}>
            <Text style={[styles.queueHeaderTitle, { color: colors.textMuted }]}>{t('workspace.queuedMessages')}</Text>
            {canPauseQueue ? <QueueActionButton
              disabled={!authoritativeActionsEnabled || !actions || ['busy', 'result-unknown'].includes(state('queue-pause')?.phase || '')}
              icon={queuePauseIcon(queuePaused)}
              label={t(queuePaused ? 'workspace.resumeQueue' : 'workspace.pauseQueue')}
              onPress={() => { void setQueuePaused(!queuePaused); }}
            /> : null}
          </View>
          <FlatList
          accessibilityLabel={t('workspace.queuedMessages')}
          data={displayedQueueItems}
          keyExtractor={(item) => item.id}
          keyboardShouldPersistTaps="handled"
          nestedScrollEnabled
          scrollEnabled={!dock && queueListScrollEnabled(draggingQueueId)}
          style={dock ? undefined : styles.queueList}
          testID="queued-message-list"
          ItemSeparatorComponent={() => <View style={[styles.queueSeparator, { backgroundColor: colors.border }]} />}
          renderItem={({ item }) => {
            const metadata = [
              item.status === 'failed' ? t('workspace.queueFailed') : undefined,
              item.permissionMode ? queuePermissionLabel(item.permissionMode, t) : undefined,
              item.attachments.length ? t('workspace.queueAttachments', { count: item.attachments.length }) : undefined,
              item.references.length ? t('workspace.queueReferences', { count: item.references.length }) : undefined,
            ].filter(Boolean).join(' · ');
            return (
              <Animated.View
                onLayout={(event) => queueRowHeights.current.set(item.id, event.nativeEvent.layout.height)}
                style={[styles.queueRow, draggingQueueId === item.id && styles.queueRowDragging, draggingQueueId === item.id && queueDragStyle]}
                testID={`queued-message-row-${item.id}`}
              >
                <View style={styles.queueContent}>
                  {item.status === 'queued' ? <ReorderDragHandle
                    disabled={!authoritativeActionsEnabled || !actions || ['busy', 'result-unknown'].includes(state('queue-reorder')?.phase || '')}
                    dragTranslationY={queueDragOffsetY}
                    label={t('workspace.reorderAction')}
                    moveDownLabel={t('workspace.moveDownAction')}
                    moveUpLabel={t('workspace.moveUpAction')}
                    onDragCancel={() => cancelQueueDrag(item.id)}
                    onDragEnd={() => finishQueueDrag(item.id)}
                    onDragMove={(dy) => updateQueueDrag(item.id, dy)}
                    onDragStart={() => beginQueueDrag(item.id)}
                    onMoveDown={() => moveQueuedMessage(item.id, 1)}
                    onMoveUp={() => moveQueuedMessage(item.id, -1)}
                    testID="queue-drag-handle"
                  /> : <GripVertical color={colors.error} size={mobileWebMetric(17)} strokeWidth={1.8} />}
                  <View style={styles.queueCopy}>
                    <Text ellipsizeMode="tail" numberOfLines={1} style={[styles.queueText, { color: colors.text }]}>{item.message}</Text>
                    {metadata ? <Text numberOfLines={1} style={[styles.queueMeta, { color: colors.textMuted }]}>{metadata}</Text> : null}
                    {item.error ? <Text numberOfLines={2} style={[styles.error, styles.queueError, { color: colors.error }]}>{item.error}</Text> : null}
                  </View>
                </View>
                <View style={styles.queueActions}>
                  {item.status === 'queued' ? <QueueActionButton icon={queueActionIcon('edit')} label={t('workspace.editAction')} disabled={!authoritativeActionsEnabled || !actions || ['busy', 'result-unknown'].includes(state('queue-edit', item.id)?.phase || '')} onPress={() => beginQueueEdit(item)} /> : null}
                  <QueueActionButton icon={queueActionIcon('steer')} label={t('workspace.steerAction')} disabled={!authoritativeActionsEnabled || !actions || !canInterrupt || ['busy', 'result-unknown'].includes(state('queue-steer', item.id)?.phase || '')} onPress={() => { if (actions) void performAction(t('workspace.steerAction'), () => actions.queue(instanceId, session.id, item.id, 'steer')); }} showLabel />
                  {item.status === 'failed' ? <QueueActionButton icon={queueActionIcon('retry')} label={t('workspace.retryAction')} disabled={!authoritativeActionsEnabled || !actions || ['busy', 'result-unknown'].includes(state('queue-retry', item.id)?.phase || '')} onPress={() => { if (actions) void performAction(t('workspace.retryAction'), () => actions.queue(instanceId, session.id, item.id, 'retry')); }} /> : null}
                  <QueueActionButton destructive icon={queueActionIcon('remove')} label={t('workspace.removeAction')} disabled={!authoritativeActionsEnabled || !actions || ['busy', 'result-unknown'].includes(state('queue-remove', item.id)?.phase || '')} onPress={() => { if (actions) void performAction(t('workspace.removeAction'), () => actions.queue(instanceId, session.id, item.id, 'remove')); }} />
                </View>
              </Animated.View>
            );
          }}
        /></View> : null}
        {runtimeCandidates.length ? <FlatList accessibilityLabel="Runtime files" data={runtimeCandidates} keyExtractor={(candidate) => candidate.path} keyboardShouldPersistTaps="handled" nestedScrollEnabled scrollEnabled={!dock} style={[!dock && styles.runtimeFiles, { backgroundColor: colors.background }]} contentContainerStyle={styles.runtimeFilesContent} renderItem={({ item: candidate }) => <Pressable accessibilityLabel={`${candidate.name}, ${candidate.path}`} accessibilityRole="button" onPress={() => {
          if (!session.cwd) return;
          try {
            const uploadRef = runtimeAttachmentFromServerCandidate(candidate, session.cwd);
            setAttachments((current) => [...current, { localId: uploadRef.id, kind: 'file', name: candidate.name, mime: 'application/octet-stream', size: 0, phase: 'uploaded', uploadRef }]);
            setRuntimeCandidates([]);
          } catch { setRuntimeCandidates([]); }
        }}><Text style={[styles.runtimeFile, { color: colors.primary }]}>{candidate.name} · {candidate.path}</Text></Pressable>} /> : null}
        {session.goal ? <SessionGoalBar
          disabled={!authoritativeActionsEnabled || !actions || goalState?.phase === 'busy'}
          goal={session.goal}
          onCommand={(command) => { void executeGoalCommand(command); }}
          onEdit={() => { if (session.goal) beginGoalEdit(session.goal); }}
        /> : null}
        {visibleSuggestion ? <SessionNextInputSuggestionCard
          onDismiss={dismissNextInputSuggestion}
          onUse={acceptNextInputSuggestion}
          text={visibleSuggestion.text}
        /> : null}
        {visibleSuggestionError ? <SessionNextInputSuggestionErrorCard
          message={visibleSuggestionError.message}
          onOpen={openNextInputSuggestionError}
        /> : null}
        </> : null}
        <ComposerAttachments attachments={attachments} onRemove={removeAttachment} onRetry={(attachment) => { void retryAttachment(attachment); }} />
        </ResourceDockAccessories>
        <SessionComposer
          key={turnScope}
          provider={session.agent}
          action={composerAction}
          actionLabel={activeGoalEdit ? t('composer.saveGoalEdit') : command ? t('sessions.composer.runCommand') : undefined}
          actionBusy={composerBusy}
          actionDisabled={composerDisabled}
          blurRequestKey={composerBlurRequest}
          cancelEditLabel={activeGoalEdit ? t('composer.cancelGoalEdit') : undefined}
          commandTrigger={commandTrigger}
          editable={authoritativeActionsEnabled}
          editingLabel={activeQueueEdit ? t('workspace.editMessage') : activeGoalEdit ? t('workspace.editGoal') : undefined}
          embedded={Boolean(dock)}
          expandedHeight={composerExpandedHeight}
          expansion={composerExpansion}
          fileDisabled={!authoritativeActionsEnabled || !client}
          focused={composerFocused}
          focusRequestKey={composerFocusRequest}
          imageDisabled={!authoritativeActionsEnabled || !client}
          mentionContext={mentionContext}
          inputScope={[controlPlaneId, instanceId, session.id]}
          screenFocused={focused}
          mentions={composerDraft.mentions}
          mentionTrigger={currentSettings?.mentionTrigger}
          onAction={runComposerAction}
          onAddCamera={() => { void selectLocal('camera'); }}
          onAddFile={() => { void selectLocal('file'); }}
          onAddImage={() => { void selectLocal('image'); }}
          onAddRuntimeFile={() => { dock?.setMode('expanded'); void loadRuntimeFiles(); }}
          onPasteImages={(uris) => { void pasteImages(uris); }}
          onPasteText={(text) => { void pasteText(text); }}
          onCancelEdit={() => {
            if (activeQueueEdit) restoreDraftAfterQueueEdit(activeQueueEdit);
            else if (activeGoalEdit) restoreDraftAfterGoalEdit(activeGoalEdit);
          }}
          onExpandedHeightChange={updateComposerExpandedHeight}
          onFocusChange={setComposerFocus}
          onPermissionModeChange={updatePermissionMode}
          onValueChange={(text, mentions) => updateDraft({ text, mentions })}
          permissionMode={permissionMode}
          permissionModes={permissionModes}
          modelGroups={modelGroups}
          modelSelection={session.modelSelection}
          modelSelectionBusy={modelSelectionState?.phase === 'busy'}
          onModelSelectionChange={(selection) => { void updateModelSelection(selection); }}
          reasoningEffort={session.reasoningEffort || (session.agent === 'codex' ? AI_SESSION_DEFAULT_REASONING_EFFORT : undefined)}
          reasoningEffortEnabled={reasoningCapability.updateDuringSession}
          reasoningEffortBusy={reasoningState?.phase === 'busy'}
          onReasoningEffortChange={(effort) => { void updateReasoningEffort(effort); }}
          runtimeFileDisabled={!authoritativeActionsEnabled || !client || !session.cwd}
          selectionEnd={composerSelectionEnd}
          selectionRequestKey={composerSelectionRequestKey}
          sessionBusy={sessionBusy}
          value={draft}
        />
      </View>
      </SessionResourceDock>
      </KeyboardAvoidingView>
    </View>
  );
}

export function sessionKeyboardAvoidingBehavior(platform: string): 'height' | undefined {
  return platform === 'ios' ? 'height' : undefined;
}

export const COMPOSER_BACKDROP_OPACITIES = {
  fade: [0, 0.8],
  composer: 0.8,
  bottom: [0.8, 1, 1],
} as const;

export function composerBottomBackdropGeometry(bottomInset: number) {
  if (bottomInset <= 0) return { height: 0, locations: [0, 1, 1] as const };
  return {
    height: bottomInset,
    locations: [0, Math.max(0, 1 - 8 / bottomInset), 1] as const,
  };
}

function ApprovalButton({ label, decision, disabled, onPress }: { label: string; decision: 'allow' | 'skip' | 'deny'; disabled?: boolean; onPress(): void }) {
  const { colors } = useMobileTheme();
  const color = decision === 'deny' ? colors.error : decision === 'allow' ? colors.primary : colors.textMuted;
  const icon: IconName = decision === 'allow' ? 'checkmark' : decision === 'skip' ? 'ban-outline' : 'close';
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled: Boolean(disabled) }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [styles.approvalButton, { backgroundColor: colors.surface, borderColor: colors.border }, disabled && styles.disabled, pressed && styles.pressed]}
    >
      <Icon color={color} name={icon} size={14} />
      <Text style={[styles.approvalButtonText, { color }]}>{label}</Text>
    </Pressable>
  );
}

function QueueActionButton({ label, icon: Icon, destructive = false, disabled, onPress, showLabel = false }: { label: string; icon: LucideIcon; destructive?: boolean; disabled?: boolean; onPress(): void; showLabel?: boolean }) {
  const { colors } = useMobileTheme();
  const color = destructive ? colors.error : colors.primary;
  return <Pressable accessibilityLabel={label} accessibilityRole="button" accessibilityState={{ disabled: Boolean(disabled) }} disabled={disabled} hitSlop={5} onPress={onPress} style={({ pressed }) => [styles.queueAction, disabled && styles.disabled, pressed && styles.pressed]}><Icon color={color} size={mobileWebMetric(15)} />{showLabel ? <Text style={[styles.queueActionText, { color }]}>{label}</Text> : null}</Pressable>;
}

export function queueActionIcon(action: 'edit' | 'steer' | 'retry' | 'remove'): LucideIcon {
  if (action === 'edit') return Pencil;
  if (action === 'steer') return CornerDownRight;
  if (action === 'retry') return RotateCcw;
  return Trash2;
}

/** 暂停态显示“继续”图标，运行态显示“暂停”图标；图标表达点击后的动作。 */
export function queuePauseIcon(paused: boolean): LucideIcon {
  return paused ? Play : Pause;
}

export function moveQueueId(queueIds: readonly string[], source: number, target: number) {
  if (source < 0 || target < 0 || source >= queueIds.length || target >= queueIds.length || source === target) return [...queueIds];
  const reordered = [...queueIds];
  const [item] = reordered.splice(source, 1);
  reordered.splice(target, 0, item);
  return reordered;
}

export function queueDragPreview(
  sourceIds: readonly string[],
  queueId: string,
  sourceCenter: number,
  targets: readonly { index: number; center: number }[],
  dy: number,
) {
  const pointerCenter = sourceCenter + dy;
  const target = targets.reduce((closest, candidate) => (
    Math.abs(candidate.center - pointerCenter) < Math.abs(closest.center - pointerCenter) ? candidate : closest
  ));
  return {
    queueIds: moveQueueId(sourceIds, sourceIds.indexOf(queueId), target.index),
    offsetY: pointerCenter - target.center,
  };
}

export function queueListScrollEnabled(draggingQueueId?: string) {
  return !draggingQueueId;
}

export function queueItemsWithQueuedOrder<T extends { id: string; status: string }>(items: readonly T[], queueIds?: readonly string[]) {
  if (!queueIds) return [...items];
  const queuedById = new Map(items.filter((item) => item.status === 'queued').map((item) => [item.id, item]));
  const ordered = queueIds.map((id) => queuedById.get(id)).filter((item): item is T => Boolean(item));
  let queuedIndex = 0;
  return items.map((item) => item.status === 'queued' ? ordered[queuedIndex++] || item : item);
}

function arraysEqual(left: readonly string[] | undefined, right: readonly string[] | undefined) {
  return left?.length === right?.length && left?.every((value, index) => value === right?.[index]);
}

function queuePermissionLabel(mode: AiSessionPermissionMode, t: Translate) {
  if (mode === 'auto-review') return t('composer.autoReview');
  if (mode === 'full-access') return t('composer.fullAccess');
  return t('composer.ask');
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  dockActions: { flexShrink: 1, gap: 2, paddingHorizontal: 2, paddingBottom: 2 },
  actions: { bottom: 0, gap: 8, left: 0, paddingHorizontal: 12, paddingTop: 16, position: 'absolute', right: 0, zIndex: 10 },
  composerBackdrop: { left: 0, position: 'absolute', right: 0, zIndex: 9 },
  actionRow: { alignItems: 'center', flexDirection: 'row', gap: 6 },
  approval: { borderRadius: 14, gap: 8, padding: 10 },
  approvalTitleRow: { alignItems: 'center', flexDirection: 'row', gap: 7, paddingHorizontal: 2 },
  approvalTitle: { fontSize: 14, fontWeight: '700', lineHeight: 19 },
  approvalButton: { alignItems: 'center', borderRadius: 9, borderWidth: StyleSheet.hairlineWidth, flex: 1, flexDirection: 'row', gap: 5, justifyContent: 'center', minHeight: 38, paddingHorizontal: 8 },
  approvalButtonText: { fontSize: mobileWebType.small, fontWeight: '700', lineHeight: mobileWebType.smallLine },
  disabled: { opacity: 0.4 },
  pressed: { opacity: 0.7 },
  queueListFrame: { borderRadius: 16, borderWidth: StyleSheet.hairlineWidth, overflow: 'hidden' },
  queueList: { maxHeight: 224 },
  queueHeader: { alignItems: 'center', borderBottomWidth: StyleSheet.hairlineWidth, flexDirection: 'row', gap: 7, justifyContent: 'space-between', minHeight: 38, paddingLeft: 12, paddingRight: 4 },
  queueHeaderTitle: { flex: 1, fontSize: mobileWebType.small, fontWeight: '500', lineHeight: mobileWebType.smallLine },
  queueSeparator: { height: StyleSheet.hairlineWidth, marginLeft: 30 },
  queueRow: { alignItems: 'center', flexDirection: 'row', gap: 8, minHeight: 52, paddingHorizontal: 7, paddingVertical: 8 },
  queueRowDragging: { elevation: 4, opacity: 0.72, zIndex: 1 },
  queueContent: { alignItems: 'center', flex: 1, flexDirection: 'row', gap: 4, minWidth: 0 },
  queueCopy: { flex: 1, gap: 1, minWidth: 0 },
  queueText: { fontSize: mobileWebType.meta, fontWeight: '500', lineHeight: mobileWebType.metaLine },
  queueMeta: { fontSize: mobileWebType.small, lineHeight: mobileWebType.smallLine },
  queueError: { marginTop: 1 },
  queueActions: { alignItems: 'center', flexDirection: 'row', gap: 2 },
  queueAction: { alignItems: 'center', borderRadius: 8, flexDirection: 'row', gap: 4, height: 34, justifyContent: 'center', minWidth: 34, paddingHorizontal: 6 },
  queueActionText: { fontSize: mobileWebType.small, fontWeight: '400', lineHeight: mobileWebType.smallLine },
  decisionsFrame: { borderRadius: 16, borderWidth: StyleSheet.hairlineWidth, overflow: 'hidden' },
  decisionsHeader: { alignItems: 'center', borderBottomWidth: StyleSheet.hairlineWidth, flexDirection: 'row', gap: 7, minHeight: 38, paddingHorizontal: 12 },
  decisionsList: { maxHeight: 260 },
  decisionsContent: { flexGrow: 0 },
  decisionsTitle: { flex: 1, fontSize: mobileWebType.small, fontWeight: '500', lineHeight: mobileWebType.smallLine },
  decisionsCount: { fontSize: mobileWebType.small, lineHeight: mobileWebType.smallLine },
  decision: { gap: 8, paddingHorizontal: 12, paddingVertical: 10 },
  decisionQuestion: { fontSize: mobileWebType.meta, fontWeight: '500', lineHeight: mobileWebType.metaLine },
  decisionContext: { fontSize: mobileWebType.small, lineHeight: mobileWebType.smallLine },
  decisionError: { fontSize: mobileWebType.small, lineHeight: mobileWebType.smallLine },
  decisionResume: { alignItems: 'center', flexDirection: 'row', gap: 8, justifyContent: 'space-between' },
  decisionResumeText: { flex: 1, fontSize: mobileWebType.small, lineHeight: mobileWebType.smallLine },
  decisionRetry: { alignItems: 'center', borderRadius: 8, justifyContent: 'center', minHeight: 34, paddingHorizontal: 10 },
  decisionRetryText: { fontSize: mobileWebType.small, fontWeight: '500', lineHeight: mobileWebType.smallLine },
  notice: { alignItems: 'flex-start', borderRadius: 10, flexDirection: 'row', gap: 8, padding: 12 },
  noticeText: { flex: 1, fontSize: mobileWebType.meta, lineHeight: mobileWebType.metaLine },
  error: { color: '#b91c1c', fontSize: mobileWebType.meta, lineHeight: mobileWebType.metaLine },
  runtimeFiles: { backgroundColor: '#f8fafc', borderRadius: 10, maxHeight: 128 }, runtimeFilesContent: { gap: 8, padding: 10 },
  runtimeFile: { color: '#2563eb', fontSize: mobileWebType.meta, lineHeight: mobileWebType.metaLine },
});

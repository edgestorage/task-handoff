import { useCallback, useMemo, useRef, useState, type ReactNode } from 'react';
import * as Crypto from 'expo-crypto';
import { router, Stack, type NativeStackHeaderItem } from 'expo-router';
import { MenuView, type MenuAction } from '../components/MenuView';
import { ActivityIndicator, Alert, Pressable, ScrollView, StyleSheet, Text, View, type LayoutChangeEvent, type NativeScrollEvent, type NativeSyntheticEvent } from 'react-native';
import type { Story, StoryAction, StoryAutomationRun, StoryAutomationSchedule, StoryAutomationStatus, StoryDecision } from '@task-handoff/protocol/stories';
import { aiSessionStatusGroup } from '@task-handoff/control-plane-client';
import { nodeAgentCapabilitiesFromPublicNode, nodeStoryAgentToolCapabilities } from '@task-handoff/protocol/node-agent-capabilities';

import { SessionStatusIndicator } from '../ai-sessions/SessionStatusIndicator';
import { AiSessionActionsMenu } from '../ai-sessions/AiSessionActionsMenu';
import { AiSessionMarks } from '../ai-sessions/AiSessionMarks';
import { mobileAiSessionStatusLabel } from '../ai-sessions/SessionDetail';
import { storyAiSessionCreationDefaults } from '../ai-sessions/new-session-types';
import { useActiveAiSessions, useActiveAiSessionsSnapshot } from '../ai-sessions/use-active-sessions';
import { AnimatedSegmentedControl } from '../components/AnimatedSegmentedControl';
import { EmptyState } from '../components/EmptyState';
import { EmbeddedPaneHeaderOptions } from '../components/EmbeddedPaneHeader';
import { Icon, type IconName } from '../components/Icon';
import {
  adaptiveContentContainerStyle,
  useAdaptiveContentLayout,
} from '../components/adaptive-layout';
import { useMobileTheme } from '../components/theme';
import { useMobileControlPlaneRuntime } from '../control-plane/use-mobile-control-plane-runtime';
import { useActiveDirectories } from '../directories/use-directories';
import { useI18n, type Translate } from '../i18n';
import { PaneHeaderRestore } from '../master-detail/use-pane-header-restore';
import { sessionTriggerPresenceKey } from '../triggers/presence';
import { useStoryEvents } from './use-story-events';
import { groupStoryTreeSessions, storyTreeKey, storyTreeSessionForest } from './story-tree-model';
import { StoryDecisionAnswer } from './StoryDecisionAnswer';
import { StorySessionHistory } from './StorySessionHistory';
import { isStoryDecisionResumePending, splitStoryDecisions, storyDecisionInstanceId, storyDecisionMeta, type StoryDecisionAnswerInput } from './story-decision';
import {
  localAssistantSessionDefaults,
  localAssistantSessionMatchesBinding,
  localAssistantSnapshotForStory,
} from './local-assistant-story';
import { useActiveStories } from './use-active-stories';

type AutomationView = StoryAutomationStatus & { recentRuns: StoryAutomationRun[] };
type StorySection = 'actions' | 'documents' | 'sessions' | 'automations' | 'decisions';
type StorySessionView = 'current' | 'history';
const storySections: StorySection[] = ['actions', 'documents', 'sessions', 'automations', 'decisions'];

export function StoryDetail({ activeSessionTriggerKeys, storyId, nodeId, embeddedHeader = false, onDeleted, onOpenSession, pane = false }: {
  activeSessionTriggerKeys?: ReadonlySet<string>;
  embeddedHeader?: boolean;
  storyId?: string;
  nodeId?: string;
  onDeleted?(): void;
  onOpenSession(instanceId: string, sessionId: string): void;
  pane?: boolean;
}) {
  const { colors } = useMobileTheme();
  const { t } = useI18n();
  const adaptive = useAdaptiveContentLayout();
  const runtime = useMobileControlPlaneRuntime();
  const { actions: aiSessionActions, refresh: refreshAiSessions } = useActiveAiSessions();
  const { state: directory } = useActiveDirectories();
  const sessions = useActiveAiSessionsSnapshot();
  const { controller: storyList, state: storyListState } = useActiveStories();
  const [story, setStory] = useState<Story>();
  const [automations, setAutomations] = useState<AutomationView[]>([]);
  const [decisions, setDecisions] = useState<readonly StoryDecision[]>([]);
  const [decisionSupported, setDecisionSupported] = useState(false);
  const [decisionBusyId, setDecisionBusyId] = useState('');
  const [decisionError, setDecisionError] = useState<{ decisionId: string; message: string }>();
  const [decisionResume, setDecisionResume] = useState<{ decisionId: string; input: StoryDecisionAnswerInput }>();
  const [decisionHistoryExpanded, setDecisionHistoryExpanded] = useState(false);
  const [error, setError] = useState<string>();
  const [automationError, setAutomationError] = useState('');
  const [loading, setLoading] = useState(true);
  const [storyMutation, setStoryMutation] = useState<'archive' | 'delete' | 'close-sessions' | 'hide-assistant'>();
  const [runningActionId, setRunningActionId] = useState<string>();
  const [busyAutomationId, setBusyAutomationId] = useState<string>();
  const scrollRef = useRef<ScrollView>(null);
  const [sectionOffsets, setSectionOffsets] = useState<Partial<Record<StorySection, number>>>({});
  const [sectionNavHeight, setSectionNavHeight] = useState(0);
  const [activeSection, setActiveSection] = useState<StorySection>('actions');
  const [expandedSessionIds, setExpandedSessionIds] = useState<Set<string>>(() => new Set());
  const [historyStoryKey, setHistoryStoryKey] = useState<string>();

  const loadAutomations = useCallback(async () => {
    if (!runtime.api || !storyId || !nodeId) return;
    const statuses = (await runtime.api.stories.listAutomations(storyId, nodeId)).automations;
    const values = await Promise.all(statuses.map(async (status): Promise<AutomationView> => ({
      ...status,
      recentRuns: (await runtime.api!.stories.automationRuns(storyId, status.automation.id, nodeId)).runs.slice(0, 3),
    })));
    setAutomations(values);
  }, [nodeId, runtime.api, storyId]);

  // 决策只在声明责任的节点上存在：能力缺失即该节点不出决策区，拉取失败按不可用处理。
  const loadDecisions = useCallback(async (story: Story, signal?: AbortSignal) => {
    if (!runtime.api) return;
    try {
      const ownerNode = await runtime.api.resources.node(story.ownerNodeId, signal);
      if (signal?.aborted) return;
      const supported = nodeStoryAgentToolCapabilities(nodeAgentCapabilitiesFromPublicNode(ownerNode.capabilities)).decisions;
      setDecisionSupported(supported);
      if (!supported) {
        setDecisions([]);
        return;
      }
      const list = await runtime.api.stories.listDecisions(story.id, story.ownerNodeId, signal);
      if (!signal?.aborted) setDecisions(list.decisions);
    } catch {
      if (!signal?.aborted) {
        setDecisionSupported(false);
        setDecisions([]);
      }
    }
  }, [runtime.api]);

  const refresh = useCallback(async (signal?: AbortSignal) => {
    if (!runtime.api || !storyId || !nodeId) return;
    setLoading(true);
    setError(undefined);
    setAutomationError('');
    try {
      const [storyValue, list] = await Promise.all([runtime.api.stories.get(storyId, nodeId), runtime.api.stories.listAutomations(storyId, nodeId)]);
      const values = await Promise.all(list.automations.map(async (status): Promise<AutomationView> => ({
        ...status,
        recentRuns: (await runtime.api!.stories.automationRuns(storyId, status.automation.id, nodeId)).runs.slice(0, 3),
      })));
      if (signal?.aborted) return;
      setStory(storyValue);
      setAutomations(values);
      void loadDecisions(storyValue, signal);
    } catch (cause) {
      if (signal?.aborted) return;
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, [loadDecisions, nodeId, runtime.api, storyId]);
  useStoryEvents(refresh, { storyId, nodeId });

  const nodeNames = useMemo(() => new Map(directory.nodes.map((node) => [node.id, node.name])), [directory.nodes]);
  const instanceNames = useMemo(() => new Map(directory.instances.map((item) => [item.id, item.name])), [directory.instances]);
  const storyNodeId = story?.ownerNodeId || nodeId || '';
  const assistantSnapshot = useMemo(
    () => localAssistantSnapshotForStory(storyListState.localAssistant, story),
    [story, storyListState.localAssistant],
  );
  const assistantBinding = assistantSnapshot?.assistant;
  const storyDisplayTitle = assistantBinding ? t('stories.assistant.title') : story?.title || '';
  const assistantLookupPending = !assistantSnapshot
    && Boolean(runtime.storyCapability)
    && (storyListState.localAssistantPhase === 'idle' || storyListState.localAssistantPhase === 'loading');
  const storyInstances = useMemo(() => directory.instances.filter((instance) => instance.nodeId === storyNodeId), [directory.instances, storyNodeId]);
  const storyInstanceIds = useMemo(() => new Set(storyInstances.map((instance) => instance.id)), [storyInstances]);
  const linkedSessions = useMemo(() => story
    ? groupStoryTreeSessions([story], directory.instances, storyTreeSessionForest(sessions), expandedSessionIds).get(storyTreeKey(story)) ?? []
    : [], [directory.instances, expandedSessionIds, sessions, story]);
  const linkedSessionRootCount = useMemo(() => linkedSessions.filter((entry) => entry.depth === 0).length, [linkedSessions]);
  const allLinkedSessions = useMemo(() => story ? (sessions?.instances ?? []).flatMap((entry) => (
    storyInstanceIds.has(entry.instanceId)
      ? entry.aiSessions.sessions.filter((session) => session.storyId === story.id && session.actions?.close !== false).map((session) => ({ instanceId: entry.instanceId, sessionId: session.id }))
      : []
  )) : [], [sessions, story, storyInstanceIds]);
  const hasUnassignedSessions = useMemo(() => {
    if (assistantLookupPending) return false;
    return storyTreeSessionForest(sessions).roots.some(({ session }) => {
      if (session.storyId || !storyInstanceIds.has(session.instanceId)) return false;
      return assistantBinding
        ? localAssistantSessionMatchesBinding(assistantSnapshot, session.instanceId, session)
        : true;
    });
  }, [assistantBinding, assistantLookupPending, assistantSnapshot, sessions, storyInstanceIds]);
  const decisionSplits = useMemo(() => splitStoryDecisions(decisions), [decisions]);
  const newSessionDefaults = useMemo<{ instanceId?: string; sessionId?: string; cwd?: string; cwdFolderId?: string; agent?: string }>(() => {
    if (assistantBinding) return localAssistantSessionDefaults(assistantSnapshot, directory.instances, storyNodeId, sessions) || {};
    if (assistantLookupPending) return {};
    return storyAiSessionCreationDefaults(directory.instances, sessions, storyId || '', storyNodeId);
  }, [assistantBinding, assistantLookupPending, assistantSnapshot, directory.instances, sessions, storyId, storyNodeId]);
  const automationCount = (actionId: string) => automations.filter((entry) => entry.automation.actionId === actionId).length;
  const automationPath = (automationId: string) => ({ pathname: `/stories/${story!.id}/automations/${automationId}` as never, params: { storyId: story!.id, automationId, nodeId: story!.ownerNodeId } });

  const runAction = async (action: StoryAction) => {
    if (!runtime.api || !story || story.archivedAt || runningActionId) return;
    if (!action.targetInstanceId) { Alert.alert(t('stories.actionFailed'), t('stories.noAvailableInstance')); return; }
    setRunningActionId(action.id);
    try {
      const result = await runtime.api.stories.runAction(story.id, action.id, story.ownerNodeId, `story-action-${Crypto.randomUUID()}`);
      onOpenSession(result.targetInstanceId, result.aiSessionId);
    } catch (cause) {
      Alert.alert(t('stories.actionFailed'), cause instanceof Error ? cause.message : String(cause));
    } finally {
      setRunningActionId(undefined);
    }
  };
  const confirmAction = (action: StoryAction) => Alert.alert(t('stories.executeActionTitle', { name: action.title }), t('stories.executeActionDescription'), [{ text: t('common.cancel'), style: 'cancel' }, { text: t('stories.executeAction'), onPress: () => { void runAction(action); } }]);
  const mutateAutomation = async (automationId: string, operation: () => Promise<unknown>) => {
    setBusyAutomationId(automationId);
    setAutomationError('');
    try { await operation(); await loadAutomations(); } catch (cause) { setAutomationError(cause instanceof Error ? cause.message : String(cause)); } finally { setBusyAutomationId(undefined); }
  };
  const confirmRunAutomation = (entry: AutomationView) => Alert.alert(t('stories.automationRunTitle'), t('stories.automationRunDescription'), [{ text: t('common.cancel'), style: 'cancel' }, { text: t('stories.automationRun'), onPress: () => { if (runtime.api && story) void mutateAutomation(entry.automation.id, () => runtime.api!.stories.runAutomation(story.id, entry.automation.id, story.ownerNodeId, { clientRequestId: `story-automation-${Crypto.randomUUID()}` })); } }]);
  const confirmDeleteAutomation = (entry: AutomationView) => Alert.alert(t('stories.automationDeleteTitle'), t('stories.automationDeleteDescription'), [{ text: t('common.cancel'), style: 'cancel' }, { text: t('common.remove'), style: 'destructive', onPress: () => { if (runtime.api && story) void mutateAutomation(entry.automation.id, () => runtime.api!.stories.removeAutomation(story.id, entry.automation.id, story.ownerNodeId)); } }]);
  // 决策答复只有一套提交/重试状态机，提交后统一把权威响应写回决策列表。
  const submitDecision = async (decision: StoryDecision, input: StoryDecisionAnswerInput, retry = false) => {
    if (!runtime.api || !story) return;
    const target = { storyId: story.id, nodeId: story.ownerNodeId };
    setDecisionBusyId(decision.id);
    setDecisionError(undefined);
    try {
      const updated = await runtime.api.stories.decideStory(target.storyId, decision.id, target.nodeId, {
        expectedRevision: decision.revision,
        ...input,
        ...(retry ? { retry: true } : {}),
      });
      setDecisions((current) => current.map((candidate) => (candidate.id === updated.id ? updated : candidate)));
      setDecisionResume(undefined);
    } catch (cause) {
      setDecisionError({ decisionId: decision.id, message: cause instanceof Error ? cause.message : String(cause) });
      setDecisionResume(isStoryDecisionResumePending(cause) ? { decisionId: decision.id, input } : undefined);
    } finally {
      setDecisionBusyId('');
    }
  };
  const cancelDecision = async (decision: StoryDecision) => {
    if (!runtime.api || !story) return;
    setDecisionBusyId(decision.id);
    setDecisionError(undefined);
    try {
      const updated = await runtime.api.stories.cancelDecision(story.id, decision.id, story.ownerNodeId, { expectedRevision: decision.revision });
      setDecisions((current) => current.map((candidate) => (candidate.id === updated.id ? updated : candidate)));
      setDecisionResume(undefined);
    } catch (cause) {
      setDecisionError({ decisionId: decision.id, message: cause instanceof Error ? cause.message : String(cause) });
    } finally {
      setDecisionBusyId('');
    }
  };
  const retryDecision = (decision: StoryDecision) => {
    const pending = decisionResume;
    if (pending?.decisionId === decision.id) void submitDecision(decision, pending.input, true);
  };
  const openDecisionSession = (decision: StoryDecision) => {
    const instanceId = storyDecisionInstanceId(sessions?.instances ?? [], decision);
    if (instanceId) onOpenSession(instanceId, decision.sessionId);
    else Alert.alert(t('stories.decisions'), t('stories.decisionSessionUnavailable'));
  };
  const recordSectionOffset = useCallback((section: StorySection, event: LayoutChangeEvent) => {
    const layout = layoutFromEvent(event);
    if (!layout) return;
    setSectionOffsets((current) => ({ ...current, [section]: layout.y }));
  }, []);
  const updateActiveSection = useCallback((event: NativeSyntheticEvent<NativeScrollEvent>) => {
    const position = event.nativeEvent.contentOffset.y + sectionNavHeight + 8;
    let next: StorySection = 'actions';
    for (const section of storySections) {
      const offset = sectionOffsets[section];
      if (offset !== undefined && offset <= position) next = section;
    }
    setActiveSection(next);
  }, [sectionNavHeight, sectionOffsets]);
  const scrollToSection = useCallback((section: StorySection) => {
    setActiveSection(section);
    const offset = sectionOffsets[section];
    if (offset !== undefined) scrollRef.current?.scrollTo({ animated: true, y: Math.max(0, offset - sectionNavHeight) });
  }, [sectionNavHeight, sectionOffsets]);

  const openNewSession = () => {
    if (!story || !newSessionDefaults.instanceId) return;
    router.push({
      pathname: '/sessions/new',
      params: {
        instanceId: newSessionDefaults.instanceId,
        storyId: story.id,
        ...(newSessionDefaults.cwd ? { cwd: newSessionDefaults.cwd } : {}),
        ...(newSessionDefaults.cwdFolderId ? { cwdFolderId: newSessionDefaults.cwdFolderId } : {}),
        ...(newSessionDefaults.agent ? { agent: newSessionDefaults.agent } : {}),
        ...(newSessionDefaults.sessionId ? { worktreeSessionId: newSessionDefaults.sessionId } : {}),
      },
    });
  };
  const openStoryRoute = (path: 'sessions/assign' | 'actions/new' | 'automations/new') => {
    if (!story) return;
    router.push({ pathname: `/stories/${story.id}/${path}` as never, params: { storyId: story.id, nodeId: story.ownerNodeId } });
  };
  const toggleArchive = async () => {
    if (!runtime.api || !story || storyMutation) return;
    setStoryMutation('archive');
    try {
      setStory(story.archivedAt
        ? await runtime.api.stories.restore(story.id, story.ownerNodeId)
        : await runtime.api.stories.archive(story.id, story.ownerNodeId));
    } catch (cause) {
      Alert.alert(t('stories.saveError'), cause instanceof Error ? cause.message : String(cause));
    } finally {
      setStoryMutation(undefined);
    }
  };
  const confirmRemoveStory = () => {
    if (!story || storyMutation) return;
    Alert.alert(t('stories.deleteTitle', { name: story.title }), t('stories.deleteDescription'), [
      { text: t('common.cancel'), style: 'cancel' },
      { text: t('common.remove'), style: 'destructive', onPress: () => {
        if (!runtime.api) return;
        setStoryMutation('delete');
        void runtime.api.stories.remove(story.id, story.ownerNodeId).then(() => {
          if (onDeleted) onDeleted();
          else router.back();
        }).catch((cause) => {
          Alert.alert(t('stories.saveError'), cause instanceof Error ? cause.message : String(cause));
        }).finally(() => setStoryMutation(undefined));
      } },
    ]);
  };
  const hideAssistant = async () => {
    if (!runtime.api || !assistantSnapshot || storyMutation) return;
    setStoryMutation('hide-assistant');
    try {
      const snapshot = await runtime.api.stories.hideLocalAssistant({ expectedRevision: assistantSnapshot.assistant.revision });
      storyList?.replaceLocalAssistant(snapshot);
      router.back();
    } catch (cause) {
      Alert.alert(t('stories.saveError'), cause instanceof Error ? cause.message : String(cause));
    } finally {
      setStoryMutation(undefined);
    }
  };
  const confirmCloseAllSessions = () => {
    if (!story || !aiSessionActions || !allLinkedSessions.length || storyMutation) return;
    Alert.alert(t('sessions.closeAllConfirmTitle'), t('sessions.closeAllConfirmDescription', { count: allLinkedSessions.length, name: storyDisplayTitle }), [
      { text: t('common.cancel'), style: 'cancel' },
      { text: t('sessions.closeAll'), style: 'destructive', onPress: () => {
        setStoryMutation('close-sessions');
        void aiSessionActions.closeMany(allLinkedSessions, Crypto.randomUUID).then(async ({ failed, total }) => {
          await refreshAiSessions().catch(() => undefined);
          Alert.alert(failed ? t('sessions.closeAllPartial', { failed, total }) : t('sessions.closeAllSuccess', { count: total }));
        }).finally(() => setStoryMutation(undefined));
      } },
    ]);
  };
  const handleStoryMenuAction = (action: string) => {
    if (action === 'new-session') openNewSession();
    else if (action === 'add-existing') openStoryRoute('sessions/assign');
    else if (action === 'add-action') openStoryRoute('actions/new');
    else if (action === 'add-automation') openStoryRoute('automations/new');
    else if (action === 'close-sessions') confirmCloseAllSessions();
    else if (action === 'hide-assistant') void hideAssistant();
    else if (action === 'archive') void toggleArchive();
    else if (action === 'delete') confirmRemoveStory();
  };

  if (loading && !story) return <ActivityIndicator accessibilityLabel={t('common.loading')} style={styles.loading} />;
  if (!story) return <EmptyState icon="alert-circle-outline" iconColor={colors.error} message={error || t('stories.loadError')} style={styles.errorState} />;
  const archived = Boolean(story.archivedAt);
  const menuDisabled = Boolean(storyMutation);
  const managementActions: MenuAction[] = assistantBinding
    ? [{ id: 'hide-assistant', image: 'eye.slash', title: t('stories.assistant.hide'), attributes: { disabled: menuDisabled } }]
    : [
        { id: 'archive', image: archived ? 'arrow.uturn.backward' : 'archivebox', title: t(archived ? 'stories.restore' : 'stories.archive'), attributes: { disabled: menuDisabled } },
        { id: 'delete', image: 'trash', title: t('common.delete'), attributes: { destructive: true, disabled: menuDisabled } },
      ];
  const menuActions: MenuAction[] = [
    { id: 'new-session', image: 'plus.bubble', title: t('sessions.new'), attributes: { disabled: archived || !newSessionDefaults.instanceId || menuDisabled } },
    { id: 'add-existing', image: 'link', title: t('stories.addExisting'), attributes: { disabled: archived || !hasUnassignedSessions || menuDisabled } },
    { id: 'add-action', image: 'play.fill', title: t('stories.addAction'), attributes: { disabled: archived || menuDisabled } },
    { id: 'add-automation', image: 'calendar.badge.clock', title: t('stories.addAutomation'), attributes: { disabled: archived || menuDisabled } },
    { id: 'close-sessions', image: 'xmark.circle', title: t(storyMutation === 'close-sessions' ? 'sessions.closingAll' : 'sessions.closeAll'), attributes: { destructive: true, disabled: !allLinkedSessions.length || menuDisabled } },
    ...managementActions,
  ];
  const decisionStatusPresentation = (decision: StoryDecision) => {
    if (decision.status === 'pending') return { background: colors.sessionWaitingSoft, color: colors.sessionWaiting, label: t('stories.decisionPending') };
    if (decision.status === 'decided') return { background: colors.sessionActiveSoft, color: colors.sessionActive, label: t('stories.decisionDecided') };
    return { background: colors.surface, color: colors.textMuted, label: t(decision.status === 'cancelled' ? 'stories.decisionCancelled' : 'stories.decisionExpired') };
  };
  const storyDecisionRow = (decision: StoryDecision) => {
    const status = decisionStatusPresentation(decision);
    const meta = storyDecisionMeta(decision, t);
    return <View key={decision.id} style={[styles.decision, { backgroundColor: colors.surface, borderColor: colors.border }]} testID={`story-decision-${decision.id}`}>
      <View style={styles.decisionHeader}>
        <View style={[styles.statusBadge, { backgroundColor: status.background }]}><Text style={[styles.statusText, { color: status.color }]}>{status.label}</Text></View>
        <Pressable accessibilityLabel={t('stories.decisionOpenSession')} accessibilityRole="button" hitSlop={6} onPress={() => openDecisionSession(decision)} style={({ pressed }) => [styles.decisionOpen, pressed && styles.pressed]}>
          <Icon color={colors.primary} name="open-outline" size={17} />
        </Pressable>
      </View>
      <Text style={[styles.itemTitle, { color: colors.text }]}>{decision.question}</Text>
      {decision.context ? <Text style={[styles.meta, { color: colors.textMuted }]}>{t('stories.decisionContext')}: {decision.context}</Text> : null}
      {decision.status === 'pending'
        ? <StoryDecisionAnswer
          busy={decisionBusyId === decision.id}
          decision={decision}
          disabled={archived}
          key={decision.id}
          onCancel={() => { void cancelDecision(decision); }}
          onSubmit={(input) => { void submitDecision(decision, input); }}
        />
        : meta ? <Text style={[styles.meta, { color: colors.textMuted }]}>{meta}</Text> : null}
      {decisionError?.decisionId === decision.id ? <Text accessibilityLiveRegion="polite" style={[styles.meta, { color: colors.error }]}>{decisionError.message}</Text> : null}
      {decisionResume?.decisionId === decision.id ? (
        <View style={styles.decisionResume}>
          <Text style={[styles.meta, { color: colors.textMuted }]}>{t('stories.decisionResumePending')}</Text>
          <Pressable accessibilityRole="button" onPress={() => retryDecision(decision)} style={({ pressed }) => [styles.decisionRetry, pressed && styles.pressed]}>
            <Text style={[styles.decisionRetryText, { color: colors.primary }]}>{t('stories.decisionRetry')}</Text>
          </Pressable>
        </View>
      ) : null}
    </View>;
  };
  const nativeHeaderRightItems = () => [{
    accessibilityLabel: t('stories.moreActions'),
    icon: { name: 'ellipsis' as const, type: 'sfSymbol' as const },
    identifier: 'story-detail-actions',
    label: t('stories.moreActions'),
    type: 'menu' as const,
    menu: {
      title: storyDisplayTitle,
      items: [
        { type: 'action' as const, label: t('sessions.new'), icon: { name: 'plus.bubble' as const, type: 'sfSymbol' as const }, disabled: archived || !newSessionDefaults.instanceId || menuDisabled, onPress: openNewSession },
        { type: 'action' as const, label: t('stories.addExisting'), icon: { name: 'link' as const, type: 'sfSymbol' as const }, disabled: archived || !hasUnassignedSessions || menuDisabled, onPress: () => openStoryRoute('sessions/assign') },
        { type: 'action' as const, label: t('stories.addAction'), icon: { name: 'play.fill' as const, type: 'sfSymbol' as const }, disabled: archived || menuDisabled, onPress: () => openStoryRoute('actions/new') },
        { type: 'action' as const, label: t('stories.addAutomation'), icon: { name: 'calendar.badge.clock' as const, type: 'sfSymbol' as const }, disabled: archived || menuDisabled, onPress: () => openStoryRoute('automations/new') },
        { type: 'action' as const, label: t(storyMutation === 'close-sessions' ? 'sessions.closingAll' : 'sessions.closeAll'), icon: { name: 'xmark.circle' as const, type: 'sfSymbol' as const }, destructive: true, disabled: !allLinkedSessions.length || menuDisabled, onPress: confirmCloseAllSessions },
        {
          type: 'submenu' as const,
          label: '',
          inline: true,
          items: assistantBinding
            ? [{ type: 'action' as const, label: t('stories.assistant.hide'), icon: { name: 'eye.slash' as const, type: 'sfSymbol' as const }, disabled: menuDisabled, onPress: () => { void hideAssistant(); } }]
            : [
                { type: 'action' as const, label: t(archived ? 'stories.restore' : 'stories.archive'), icon: { name: archived ? 'arrow.uturn.backward' as const : 'archivebox' as const, type: 'sfSymbol' as const }, disabled: menuDisabled, onPress: () => { void toggleArchive(); } },
                { type: 'action' as const, label: t('common.delete'), icon: { name: 'trash' as const, type: 'sfSymbol' as const }, destructive: true, disabled: menuDisabled, onPress: confirmRemoveStory },
              ],
        },
      ],
    },
  }] satisfies NativeStackHeaderItem[];
  const storyMenu = <MenuView actions={menuActions} onPressAction={({ nativeEvent }) => handleStoryMenuAction(nativeEvent.event)} title={storyDisplayTitle}>
    <Pressable accessibilityLabel={t('stories.moreActions')} accessibilityRole="button" hitSlop={10} style={({ pressed }) => [styles.menuButton, pressed && styles.pressed]}>
      <Icon color={colors.primary} name="ellipsis-horizontal" size={23} />
    </Pressable>
  </MenuView>;
  return <>
    {embeddedHeader
      ? <EmbeddedPaneHeaderOptions enabled headerRight={storyMenu} headerRightItems={nativeHeaderRightItems} title={storyDisplayTitle} />
      : <><Stack.Screen options={{ unstable_headerRightItems: nativeHeaderRightItems, headerRight: () => storyMenu }} /><PaneHeaderRestore pane={pane} /></>}
    <ScrollView contentInsetAdjustmentBehavior="automatic" contentContainerStyle={adaptiveContentContainerStyle([styles.content, { backgroundColor: colors.background }], adaptive.contentInsets)} onScroll={updateActiveSection} ref={scrollRef} scrollEventThrottle={16} scrollIndicatorInsets={adaptive.scrollIndicatorInsets} stickyHeaderIndices={[1]} style={[styles.screen, { backgroundColor: colors.background }]}>
    <View style={styles.header}><View style={styles.titleRow}><Text style={[styles.title, { color: colors.text }]}>{storyDisplayTitle}</Text><Pressable accessibilityLabel={t('stories.edit')} onPress={() => router.push({ pathname: `/stories/${story.id}/edit` as never, params: { storyId: story.id, nodeId: story.ownerNodeId } })}><Icon color={colors.primary} name="pencil" size={20} /></Pressable></View><Text style={[styles.meta, { color: colors.textMuted }]}>{nodeNames.get(story.ownerNodeId) || story.ownerNodeId} · {new Date(story.updatedAt).toLocaleString()}</Text>{story.description ? <Text style={[styles.description, { color: colors.textMuted }]}>{story.description}</Text> : null}<Pressable accessibilityRole="button" accessibilityLabel={t('sessions.new')} disabled={archived || !newSessionDefaults.instanceId} onPress={openNewSession} style={[styles.newSession, { backgroundColor: colors.primary, opacity: archived || !newSessionDefaults.instanceId ? 0.5 : 1 }]}><Icon color="#fff" name="add-circle-outline" size={18} /><Text style={styles.newSessionText}>{t('sessions.new')}</Text></Pressable></View>
    <View onLayout={(event) => { const layout = layoutFromEvent(event); if (layout) setSectionNavHeight(layout.height); }} style={[styles.sectionNav, { backgroundColor: colors.background, borderBottomColor: colors.border }]}><ScrollView contentContainerStyle={styles.sectionNavContent} horizontal showsHorizontalScrollIndicator={false}>{storySections.filter((section) => section !== 'decisions' || decisionSupported).map((section) => <Pressable accessibilityRole="tab" accessibilityState={{ selected: activeSection === section }} key={section} onPress={() => scrollToSection(section)} style={({ pressed }) => [styles.sectionTab, activeSection === section && { borderBottomColor: colors.primary }, pressed && styles.pressed]}><Text style={[styles.sectionTabText, { color: activeSection === section ? colors.primary : colors.textMuted }]}>{t(`stories.${section}Tab` as Parameters<Translate>[0])}</Text></Pressable>)}</ScrollView></View>
    <Section onLayout={(event) => recordSectionOffset('actions', event)} title={t('stories.actions')}>{story.actions.length ? story.actions.map((action) => <View key={action.id} style={[styles.action, { backgroundColor: colors.surface, borderColor: colors.border }]}><Pressable accessibilityLabel={action.title} accessibilityRole="button" accessibilityState={{ busy: runningActionId === action.id, disabled: archived || Boolean(runningActionId) }} disabled={archived || Boolean(runningActionId)} onPress={() => confirmAction(action)} style={[styles.actionMain, archived && styles.disabled]}>{runningActionId === action.id ? <ActivityIndicator color={colors.primary} size="small" /> : <Icon color={colors.primary} name="play" size={18} />}<Text style={[styles.itemTitle, { color: colors.text }]}>{action.title}</Text></Pressable><View style={[styles.countBadge, { backgroundColor: colors.surface }]}><Icon color={colors.textMuted} name="time-outline" size={13} /><Text style={[styles.countText, { color: colors.textMuted }]}>{automationCount(action.id)}</Text></View></View>) : <Text style={[styles.muted, { color: colors.textMuted }]}>{t('stories.noActions')}</Text>}</Section>
    <Section onLayout={(event) => recordSectionOffset('documents', event)} title={`${story.documents.length} ${t('stories.documents')}`}>{story.documents.length ? story.documents.map((document) => <Pressable accessibilityRole="button" key={document.storyPath} onPress={() => router.push({ pathname: `/stories/${story.id}/documents/preview` as never, params: { storyId: story.id, nodeId: story.ownerNodeId, storyPath: document.storyPath, title: document.title } })} style={[styles.item, { backgroundColor: colors.surface, borderColor: colors.border }]}><Icon color={colors.primary} name="document-text-outline" size={19} /><View style={styles.itemCopy}><Text style={[styles.itemTitle, { color: colors.text }]}>{document.title}</Text><Text numberOfLines={1} style={[styles.meta, { color: colors.textMuted }]}>{document.storyPath}</Text></View><Icon color={colors.textMuted} name="chevron-forward" size={17} /></Pressable>) : <Text style={[styles.muted, { color: colors.textMuted }]}>{t('stories.noDocuments')}</Text>}</Section>
    <Section onLayout={(event) => recordSectionOffset('sessions', event)} title={historyStoryKey === storyTreeKey(story) ? t('stories.sessionsTab') : `${linkedSessionRootCount} ${t('stories.sessions')}`}>
      <AnimatedSegmentedControl<StorySessionView>
        accessibilityLabel={t('stories.sessionsTab')}
        onChange={(view) => setHistoryStoryKey(view === 'history' ? storyTreeKey(story) : undefined)}
        options={[{ label: t('stories.currentSessions'), value: 'current' }, { label: t('stories.historySessions'), value: 'history' }]}
        value={historyStoryKey === storyTreeKey(story) ? 'history' : 'current'}
      />
      {historyStoryKey === storyTreeKey(story) ? <StorySessionHistory
        instances={storyInstances}
        key={storyTreeKey(story)}
        nodeOnline={directory.nodes.some((node) => node.id === story.ownerNodeId && node.status === 'online' && node.connectionEnabled !== false)}
        readHistory={runtime.api?.aiSessions?.history}
        storyId={story.id}
      /> : linkedSessions.length ? linkedSessions.map((entry) => {
        const session = entry.session;
        const triggerActive = activeSessionTriggerKeys?.has(sessionTriggerPresenceKey(entry.instanceId, session.id)) ?? false;
        const statusGroup = aiSessionStatusGroup(session);
        const statusLabel = mobileAiSessionStatusLabel(session, t);
        const expanded = expandedSessionIds.has(session.id);
        return <AiSessionActionsMenu
          actions={aiSessionActions}
          instanceId={entry.instanceId}
          key={`${entry.instanceId}:${session.id}`}
          onOpen={() => onOpenSession(entry.instanceId, session.id)}
          session={session}
        >
          <Pressable accessibilityRole="button" onPress={() => onOpenSession(entry.instanceId, session.id)} style={[styles.item, entry.depth ? { marginLeft: entry.depth * 14 } : null, { backgroundColor: colors.surface, borderColor: colors.border }]}>
            {entry.hasChildren ? <Pressable accessibilityLabel={t(expanded ? 'sessions.collapseSubSessions' : 'sessions.expandSubSessions')} accessibilityRole="button" accessibilityState={{ expanded }} hitSlop={8} onPress={(event) => { event.stopPropagation(); setExpandedSessionIds((current) => { const next = new Set(current); if (next.has(session.id)) next.delete(session.id); else next.add(session.id); return next; }); }} style={styles.sessionLeading} testID="story-detail-session-disclosure"><Icon color={colors.textMuted} name={expanded ? 'chevron-down' : 'chevron-forward'} size={19} /></Pressable> : session.status === 'running' ? <View style={styles.sessionLeading}><SessionStatusIndicator group={statusGroup} label={statusLabel} size={20} /></View> : <View style={[styles.sessionIcon, styles.sessionLeading]}><Icon color={colors.textMuted} name="chatbubble-outline" size={18} /><View style={styles.sessionIconStatus}><SessionStatusIndicator group={statusGroup} label={statusLabel} /></View></View>}
            <View style={styles.itemCopy} testID="story-detail-session-copy"><Text ellipsizeMode="tail" numberOfLines={2} style={[styles.itemTitle, { color: colors.text }]}>{session.title || session.userPrompt || session.summary || session.lastMessage || t('sessions.untitled')}</Text><Text style={[styles.meta, { color: colors.textMuted }]}>{instanceNames.get(entry.instanceId) || entry.instanceId}</Text></View><AiSessionMarks pinned={session.pinned === true} tags={session.colorTags} triggered={triggerActive} unread={session.unread} />
          </Pressable>
        </AiSessionActionsMenu>;
      }) : <Text style={[styles.muted, { color: colors.textMuted }]}>{t('stories.noSessions')}</Text>}
    </Section>
    <Section onLayout={(event) => recordSectionOffset('automations', event)} headerAction={<Pressable accessibilityLabel={t('stories.addAutomation')} disabled={Boolean(story.archivedAt)} onPress={() => router.push({ pathname: `/stories/${story.id}/automations/new` as never, params: { storyId: story.id, nodeId: story.ownerNodeId } })}><Icon color={colors.primary} name="add-circle-outline" size={24} /></Pressable>} title={`${automations.length} ${t('stories.automations')}`}>
      {automationError ? <Text style={[styles.muted, { color: colors.error }]}>{automationError}</Text> : null}
      {!automations.length ? <Text style={[styles.muted, { color: colors.textMuted }]}>{t('stories.noAutomations')}</Text> : automations.map((entry) => {
        const action = story.actions.find((candidate) => candidate.id === entry.automation.actionId);
        const busy = busyAutomationId === entry.automation.id;
        return <View key={entry.automation.id} style={[styles.automation, { backgroundColor: colors.surface, borderColor: colors.border }]}>
          <View style={styles.automationHeader}><View style={styles.itemCopy}><Text style={[styles.itemTitle, { color: colors.text }]}>{automationScheduleLabel(entry.automation.schedule, t)}</Text><Text style={[styles.meta, { color: colors.textMuted }]}>{action?.title || entry.automation.actionId}</Text></View><View style={[styles.statusBadge, { backgroundColor: entry.effectiveStatus === 'error' || entry.effectiveStatus === 'blocked' ? colors.errorSoft : colors.primarySoft }]}><Text style={[styles.statusText, { color: entry.effectiveStatus === 'error' || entry.effectiveStatus === 'blocked' ? colors.error : colors.primary }]}>{t(`stories.automation.status.${entry.effectiveStatus}` as Parameters<Translate>[0])}</Text></View></View>
          {entry.nextRunAt ? <Text style={[styles.meta, { color: colors.textMuted }]}>{t('stories.nextRun', { time: new Date(entry.nextRunAt).toLocaleString() })}</Text> : null}
          {entry.blockedReason || entry.lastRun?.error ? <Text style={[styles.meta, { color: colors.error }]}>{(entry.blockedReason || entry.lastRun?.error)?.message}</Text> : null}
          {entry.recentRuns.map((run) => <Pressable disabled={!run.aiSessionId} key={run.id} onPress={() => { if (run.aiSessionId) onOpenSession(run.targetInstanceId, run.aiSessionId); }} style={styles.runRow}><Text style={[styles.meta, { color: run.status === 'failed' ? colors.error : colors.textMuted }]}>{t(`stories.automation.runStatus.${run.status}` as Parameters<Translate>[0])} · {new Date(run.queuedAt).toLocaleString()}</Text>{run.aiSessionId ? <Icon color={colors.primary} name="open-outline" size={15} /> : null}</Pressable>)}
          <View style={[styles.automationActions, { borderTopColor: colors.border }]}>
            <IconAction busy={busy} icon="play-circle" label={t('stories.automationRun')} onPress={() => confirmRunAutomation(entry)} />
            <IconAction busy={busy} icon={entry.automation.enabled ? 'pause-circle' : 'power-outline'} label={t(entry.automation.enabled ? 'stories.automationDisable' : 'stories.automationEnable')} onPress={() => { if (runtime.api) void mutateAutomation(entry.automation.id, () => runtime.api!.stories.setAutomationEnabled(story.id, entry.automation.id, story.ownerNodeId, !entry.automation.enabled)); }} />
            <IconAction busy={busy} icon="pencil" label={t('stories.editAutomation')} onPress={() => router.push(automationPath(entry.automation.id))} />
            <IconAction busy={busy} destructive icon="trash-outline" label={t('stories.automationDelete')} onPress={() => confirmDeleteAutomation(entry)} />
          </View>
        </View>;
      })}
    </Section>
    {decisionSupported ? <Section onLayout={(event) => recordSectionOffset('decisions', event)} title={`${decisionSplits.visible.length} ${t('stories.decisions')}`}>
      {decisionError && !decisionSplits.visible.some((decision) => decision.id === decisionError.decisionId) && !decisionSplits.history.some((decision) => decision.id === decisionError.decisionId) ? <Text style={[styles.muted, { color: colors.error }]}>{decisionError.message}</Text> : null}
      {!decisions.length ? <Text style={[styles.muted, { color: colors.textMuted }]}>{t('stories.noDecisions')}</Text> : <>
        {decisionSplits.visible.map(storyDecisionRow)}
        {decisionSplits.history.length ? <Pressable accessibilityRole="button" onPress={() => setDecisionHistoryExpanded((current) => !current)} style={({ pressed }) => [styles.decisionHistoryToggle, pressed && styles.pressed]}>
          <Icon color={colors.textMuted} name={decisionHistoryExpanded ? 'chevron-up' : 'chevron-down'} size={17} />
          <Text style={[styles.meta, { color: colors.textMuted }]}>{t(decisionHistoryExpanded ? 'stories.decisionHideHistory' : 'stories.decisionShowHistory')} · {t('stories.decisionHistoryCount', { count: decisionSplits.history.length })}</Text>
        </Pressable> : null}
        {decisionHistoryExpanded ? decisionSplits.history.map(storyDecisionRow) : null}
      </>}
    </Section> : null}
    </ScrollView>
  </>;
}

function Section({ children, headerAction, onLayout, title }: { children: ReactNode; headerAction?: ReactNode; onLayout?: (event: LayoutChangeEvent) => void; title: string }) {
  const { colors } = useMobileTheme();
  return <View onLayout={onLayout} style={styles.section}><View style={styles.sectionHeader}><Text style={[styles.sectionTitle, { color: colors.text }]}>{title}</Text>{headerAction}</View>{children}</View>;
}

function IconAction({ busy, destructive, icon, label, onPress }: { busy?: boolean; destructive?: boolean; icon: IconName; label: string; onPress(): void }) {
  const { colors } = useMobileTheme();
  return <Pressable accessibilityLabel={label} accessibilityRole="button" disabled={busy} onPress={onPress} style={({ pressed }) => [styles.iconAction, pressed && styles.pressed]}>{busy ? <ActivityIndicator color={colors.primary} size="small" /> : <Icon color={destructive ? colors.error : colors.primary} name={icon} size={21} />}</Pressable>;
}

function automationScheduleLabel(schedule: StoryAutomationSchedule, t: Translate) {
  if (schedule.scheduleKind === 'interval') return t('stories.everyMinutes', { count: schedule.intervalMs / 60_000 });
  if (schedule.scheduleKind === 'daily') return t('stories.dailyAt', { time: schedule.timeOfDay, timezone: schedule.timezone });
  if (schedule.scheduleKind === 'monthly') return t('stories.monthlyAt', { day: schedule.dayOfMonth, time: schedule.timeOfDay, timezone: schedule.timezone });
  const days = schedule.weekdays.map((day) => t(`triggers.form.weekday.${['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'][day]}` as Parameters<Translate>[0])).join(', ');
  return t('stories.weeklyAt', { days, time: schedule.timeOfDay, timezone: schedule.timezone });
}

export function layoutFromEvent(event: LayoutChangeEvent | null | undefined) {
  return event?.nativeEvent?.layout;
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  loading: { flex: 1 }, errorState: { flex: 1 }, content: { gap: 22, padding: 16, paddingBottom: 32 }, header: { gap: 7 }, titleRow: { alignItems: 'center', flexDirection: 'row', gap: 12, justifyContent: 'space-between' }, title: { flex: 1, fontSize: 24, fontWeight: '700' }, description: { fontSize: 15, lineHeight: 21 }, meta: { fontSize: 13, lineHeight: 18 },
  newSession: { alignItems: 'center', borderRadius: 10, flexDirection: 'row', gap: 8, justifyContent: 'center', marginTop: 5, minHeight: 44, paddingHorizontal: 14 }, newSessionText: { color: '#fff', fontSize: 15, fontWeight: '500' },
  section: { gap: 10 }, sectionHeader: { alignItems: 'center', flexDirection: 'row', justifyContent: 'space-between', minHeight: 28 }, sectionTitle: { fontSize: 18, fontWeight: '600' }, sectionNav: { borderBottomWidth: StyleSheet.hairlineWidth, minHeight: 46 }, sectionNavContent: { gap: 22, paddingHorizontal: 2 }, sectionTab: { borderBottomWidth: 2, borderBottomColor: 'transparent', justifyContent: 'center', minHeight: 46, paddingHorizontal: 2 }, sectionTabText: { fontSize: 14, fontWeight: '600' },
  item: { alignItems: 'center', borderRadius: 12, borderWidth: StyleSheet.hairlineWidth, flexDirection: 'row', gap: 11, padding: 14 }, itemCopy: { flex: 1, gap: 4 }, itemTitle: { flexShrink: 1, fontSize: 15, fontWeight: '500', minWidth: 0 }, sessionLeading: { alignItems: 'center', height: 28, justifyContent: 'center', width: 28 }, sessionIcon: { alignItems: 'center', height: 20, justifyContent: 'center', position: 'relative', width: 20 }, sessionIconStatus: { bottom: -3, position: 'absolute', right: -4, transform: [{ scale: 0.65 }] },
  action: { alignItems: 'center', borderRadius: 12, borderWidth: StyleSheet.hairlineWidth, flexDirection: 'row', gap: 8, paddingRight: 10 }, actionMain: { alignItems: 'center', flex: 1, flexDirection: 'row', gap: 10, minHeight: 48, paddingHorizontal: 14 }, countBadge: { alignItems: 'center', borderRadius: 9, flexDirection: 'row', gap: 4, minHeight: 30, paddingHorizontal: 8 }, countText: { fontSize: 12, fontWeight: '600' },
  automation: { borderRadius: 12, borderWidth: StyleSheet.hairlineWidth, gap: 8, overflow: 'hidden', paddingHorizontal: 14, paddingTop: 13 }, automationHeader: { alignItems: 'flex-start', flexDirection: 'row', gap: 10 }, statusBadge: { borderRadius: 8, paddingHorizontal: 8, paddingVertical: 5 }, statusText: { fontSize: 12, fontWeight: '600' }, runRow: { alignItems: 'center', flexDirection: 'row', gap: 6, justifyContent: 'space-between' }, automationActions: { borderTopWidth: StyleSheet.hairlineWidth, flexDirection: 'row', justifyContent: 'flex-end', marginTop: 3, minHeight: 48 }, iconAction: { alignItems: 'center', justifyContent: 'center', minHeight: 44, width: 44 },
  muted: { fontSize: 14 }, disabled: { opacity: 0.45 }, pressed: { opacity: 0.62 },
  decision: { borderRadius: 12, borderWidth: StyleSheet.hairlineWidth, gap: 8, padding: 14 }, decisionHeader: { alignItems: 'center', flexDirection: 'row', gap: 8, justifyContent: 'space-between' }, decisionOpen: { alignItems: 'center', justifyContent: 'center', minHeight: 32, width: 32 }, decisionHistoryToggle: { alignItems: 'center', flexDirection: 'row', gap: 6, minHeight: 40, paddingHorizontal: 4 }, decisionResume: { alignItems: 'center', flexDirection: 'row', gap: 8, justifyContent: 'space-between' }, decisionRetry: { alignItems: 'center', borderRadius: 8, justifyContent: 'center', minHeight: 34, paddingHorizontal: 10 }, decisionRetryText: { fontSize: 14, fontWeight: '500' },
  menuButton: { alignItems: 'center', height: 34, justifyContent: 'center', width: 34 },
});

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { Alert, FlatList, Modal, Pressable, StyleSheet, Text, TextInput, View, type LayoutChangeEvent, type StyleProp, type ViewStyle } from 'react-native';
import Animated, {
  Easing,
  FadeIn,
  FadeOut,
  LinearTransition,
  ReduceMotion,
  type SharedValue,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from 'react-native-reanimated';
import { MenuView, type MenuAction } from '../components/InlineMenuView';
import { BookOpen, MessageSquare } from 'lucide-react-native';
import { aiSessionStatusGroup, nodeIsVisible, normalizeManualStoryOrder, reorderStoryKeys, storySessionAttentionByKey } from '@task-handoff/control-plane-client';
import type { Story, StoryDocument } from '@task-handoff/protocol/stories';

import { mobileAiSessionStatusLabel } from '../ai-sessions/SessionDetail';
import { AiSessionActionsMenu } from '../ai-sessions/AiSessionActionsMenu';
import { AiSessionTaggedTitle } from '../ai-sessions/AiSessionTaggedTitle';
import { SessionStatusIndicator } from '../ai-sessions/SessionStatusIndicator';
import { storyAiSessionCreationDefaults } from '../ai-sessions/new-session-types';
import { useActiveAiSessionsRuntime, useActiveAiSessionsSnapshot } from '../ai-sessions/use-active-sessions';
import { EmptyState } from '../components/EmptyState';
import { InitialSyncLoading } from '../components/InitialSyncLoading';
import { ReorderDragHandle } from '../components/ReorderDragHandle';
import { Icon } from '../components/Icon';
import { ThAssistantIcon } from '../components/ThAssistantIcon';
import {
  adaptiveContentContainerStyle,
  useAdaptiveContentLayout,
} from '../components/adaptive-layout';
import { useMobileTheme } from '../components/theme';
import { usePullToRefresh } from '../components/use-pull-to-refresh';
import { useMobileControlPlaneRuntime } from '../control-plane/use-mobile-control-plane-runtime';
import { useActiveDirectories } from '../directories/use-directories';
import { nodeDisplayName } from '../directories/presentation';
import { useI18n } from '../i18n';
import { isMobileFeatureEnabled } from '../platform/build-variant';
import { getExpandedStoryKeys, subscribeExpandedStoryKeys, toggleExpandedStoryKey } from './story-expansion-preferences';
import {
  groupStoryTreeSessions,
  replaceVisibleStoryOrder,
  sortStoryTree,
  storyDragRowHeight,
  storyDragShifts,
  storyDragPreview,
  storyTreeKey,
  storyTreeSessionForest,
  visibleStoryTreeDocuments,
  STORY_TREE_DOCUMENT_LIMIT,
  STORY_TREE_ROW_GAP,
  unassignedStoryRootInstanceIds,
} from './story-tree-model';
import { getStoryViewPreferences, subscribeStoryViewPreferences, updateStoryViewPreferences } from './story-view-preferences';
import { useActiveStories } from './use-active-stories';
import {
  excludeLocalAssistantStory,
  localAssistantSessionDefaults,
  mobileLocalAssistantPresentation,
} from './local-assistant-story';
import { useStoryNodeFilter } from './use-story-node-filter';

type StoryInboxProps = {
  onOpen(story: Story): void;
  onOpenDocument(story: Story, document: StoryDocument): void;
  onOpenSession(story: Story, instanceId: string, sessionId: string): void;
  onEdit(story: Story): void;
  onNewSession(story: Story, defaults: { instanceId: string; sessionId?: string; cwd?: string; cwdFolderId?: string }): void;
  onAddExisting?(story: Story): void;
  onAddAction?(story: Story): void;
  onAddAutomation?(story: Story): void;
  selected?: { nodeId: string; storyId: string; instanceId?: string; sessionId?: string };
};

const storyAttentionLabels = {
  approval: 'sessions.statusWaitingApproval',
  failed: 'sessions.statusFailed',
  running: 'sessions.statusRunning',
  unread: 'sessions.unread',
} as const;

export function StoryInbox({ onAddAction, onAddAutomation, onAddExisting, onEdit, onNewSession, onOpen, onOpenDocument, onOpenSession, selected }: StoryInboxProps) {
  const { colors } = useMobileTheme();
  const { locale, t } = useI18n();
  const adaptive = useAdaptiveContentLayout();
  const runtime = useMobileControlPlaneRuntime();
  const { state: directory } = useActiveDirectories();
  const sessions = useActiveAiSessionsSnapshot();
  const aiSessionRuntime = useActiveAiSessionsRuntime();
  const { filter: nodeFilter } = useStoryNodeFilter();
  const preferences = useSyncExternalStore(subscribeStoryViewPreferences, getStoryViewPreferences, getStoryViewPreferences);
  const { controller: storyList, state: storyState } = useActiveStories();
  const { stories, unavailableNodeIds, phase, error, localAssistant } = storyState;
  const savedExpandedStoryKeys = useSyncExternalStore(subscribeExpandedStoryKeys, getExpandedStoryKeys, getExpandedStoryKeys);
  const expandedStoryKeys = useMemo(() => new Set(savedExpandedStoryKeys), [savedExpandedStoryKeys]);
  const [expandedDocumentKeys, setExpandedDocumentKeys] = useState<Set<string>>(() => new Set());
  const [expandedSessionIds, setExpandedSessionIds] = useState<Set<string>>(() => new Set());
  const [manualOrderPreview, setManualOrderPreview] = useState<string[]>();
  const [reorderedStoryKeys, setReorderedStoryKeys] = useState<string[]>();
  const [storyDragShiftsByKey, setStoryDragShiftsByKey] = useState<Map<string, number>>();
  const [draggingStoryKey, setDraggingStoryKey] = useState<string>();
  const [settlingStoryKey, setSettlingStoryKey] = useState<string>();
  const [pressedStoryKey, setPressedStoryKey] = useState<string>();
  const storyDragOffsetY = useSharedValue(0);
  const storyDropSettleY = useSharedValue(0);
  const manualOrderPreviewRef = useRef<string[] | undefined>(undefined);
  const storyGroupHeights = useRef(new Map<string, number>());
  const storyHeaderHeights = useRef(new Map<string, number>());
  const storyDrag = useRef<{
    activeTargetKey: string;
    key: string;
    sourceCenter: number;
    sourceOrder: string[];
    translationY: number;
    baseManualOrder: string[];
    targets: { key: string; center: number; height: number }[];
  } | undefined>(undefined);
  const [renamingDocument, setRenamingDocument] = useState<{ story: Story; document: StoryDocument; title: string }>();
  const nodesById = useMemo(() => new Map(directory.nodes.map((node) => [node.id, node])), [directory.nodes]);
  const nodeLabel = useCallback((nodeId: string) => {
    const node = nodesById.get(nodeId);
    return node ? nodeDisplayName(node, t) : nodeId;
  }, [nodesById, t]);
  const thAssistantEnabled = isMobileFeatureEnabled('thAssistant');
  const assistantPresentation = useMemo(
    () => thAssistantEnabled ? mobileLocalAssistantPresentation(localAssistant) : { kind: 'none' as const },
    [localAssistant, thAssistantEnabled],
  );
  const assistantStory = assistantPresentation.kind === 'visible' ? assistantPresentation.story : undefined;
  const assistantSnapshot = assistantPresentation.kind === 'visible' || assistantPresentation.kind === 'hidden' ? assistantPresentation.snapshot : undefined;
  const assistantPlaceholder = assistantPresentation.kind === 'unavailable';
  const allStories = useMemo(() => excludeLocalAssistantStory(stories, localAssistant), [localAssistant, stories]);
  const sessionStories = useMemo(() => assistantStory ? [assistantStory, ...allStories] : allStories, [allStories, assistantStory]);
  const visibleStories = useMemo(() => allStories.filter((story) => nodeIsVisible(nodeFilter, story.ownerNodeId)), [allStories, nodeFilter]);
  const visibleUnavailableNodeIds = useMemo(() => unavailableNodeIds.filter((nodeId) => nodeIsVisible(nodeFilter, nodeId)), [nodeFilter, unavailableNodeIds]);
  const sessionForest = useMemo(() => storyTreeSessionForest(sessions), [sessions]);
  const sessionAttention = useMemo(() => {
    const nodeIds = new Map(directory.instances.map((instance) => [instance.id, instance.nodeId]));
    return storySessionAttentionByKey(sessionForest, (instanceId) => nodeIds.get(instanceId));
  }, [directory.instances, sessionForest]);
  const sessionsByStory = useMemo(
    () => groupStoryTreeSessions(sessionStories, directory.instances, sessionForest, expandedSessionIds),
    [directory.instances, expandedSessionIds, sessionForest, sessionStories],
  );
  const nodesWithUnassignedSessions = useMemo(() => {
    const unassignedInstanceIds = unassignedStoryRootInstanceIds(sessions);
    const result = new Set<string>();
    for (const instance of directory.instances) {
      if (unassignedInstanceIds.has(instance.id)) result.add(instance.nodeId);
    }
    return result;
  }, [directory.instances, sessions]);
  const displayedManualKeys = reorderedStoryKeys ?? preferences.manualKeys;
  const sortedStories = useMemo(() => sortStoryTree(visibleStories, locale, preferences.sortMode, sessionsByStory, displayedManualKeys), [displayedManualKeys, locale, preferences.sortMode, sessionsByStory, visibleStories]);
  const displayedStories = useMemo(() => assistantStory ? [assistantStory, ...sortedStories] : sortedStories, [assistantStory, sortedStories]);
  const assistantStoryKey = assistantStory ? storyTreeKey(assistantStory) : undefined;
  const storyListExtraData = useMemo(() => ({ assistantPresentation, draggingStoryKey, expandedStoryKeys, reorderedStoryKeys, settlingStoryKey, storyDragShiftsByKey }), [assistantPresentation, draggingStoryKey, expandedStoryKeys, reorderedStoryKeys, settlingStoryKey, storyDragShiftsByKey]);
  useEffect(() => {
    if (!settlingStoryKey) return;
    const timer = setTimeout(() => {
      storyDragOffsetY.set(0);
      storyDropSettleY.set(0);
      setSettlingStoryKey(undefined);
      setReorderedStoryKeys(undefined);
    }, STORY_DROP_SETTLE_DURATION);
    return () => clearTimeout(timer);
  }, [settlingStoryKey, storyDragOffsetY, storyDropSettleY]);
  useEffect(() => {
    if (!reorderedStoryKeys || settlingStoryKey) return;
    const frame = requestAnimationFrame(() => {
      storyDragOffsetY.set(0);
      setReorderedStoryKeys(undefined);
    });
    return () => cancelAnimationFrame(frame);
  }, [reorderedStoryKeys, settlingStoryKey, storyDragOffsetY]);
  useEffect(() => {
    if (!allStories.length || manualOrderPreview) return;
    const manualKeys = preferences.sortMode === 'manual'
      ? normalizeManualStoryOrder(allStories, preferences.manualKeys)
      : sortStoryTree(allStories, locale, preferences.sortMode, sessionsByStory).map(storyTreeKey);
    if (!sameStringOrder(manualKeys, preferences.manualKeys)) updateStoryViewPreferences({ manualKeys });
  }, [allStories, locale, manualOrderPreview, preferences.manualKeys, preferences.sortMode, sessionsByStory]);
  const refresh = useCallback(async () => { await storyList?.refresh().catch(() => undefined); }, [storyList]);
  const pullToRefresh = usePullToRefresh(refresh);
  const replaceStory = useCallback((updated: Story) => storyList?.replaceStory(updated), [storyList]);
  const hideAssistant = useCallback(async () => {
    if (!runtime.api || !assistantSnapshot) return;
    try {
      const snapshot = await runtime.api.stories.hideLocalAssistant({ expectedRevision: assistantSnapshot.assistant.revision });
      storyList?.replaceLocalAssistant(snapshot);
    } catch (cause) { Alert.alert(t('stories.saveError'), cause instanceof Error ? cause.message : String(cause)); }
  }, [assistantSnapshot, runtime.api, storyList, t]);
  const toggleArchive = useCallback(async (story: Story) => {
    if (!runtime.api) return;
    try { replaceStory(story.archivedAt ? await runtime.api.stories.restore(story.id, story.ownerNodeId) : await runtime.api.stories.archive(story.id, story.ownerNodeId)); }
    catch (cause) { Alert.alert(t('stories.saveError'), cause instanceof Error ? cause.message : String(cause)); }
  }, [replaceStory, runtime.api, t]);
  const removeStory = useCallback((story: Story) => Alert.alert(t('stories.deleteTitle', { name: story.title }), t('stories.deleteDescription'), [
    { text: t('common.cancel'), style: 'cancel' },
    { text: t('common.remove'), style: 'destructive', onPress: () => { void runtime.api?.stories.remove(story.id, story.ownerNodeId).then(() => storyList?.removeStory(story)).catch((cause) => Alert.alert(t('stories.saveError'), cause instanceof Error ? cause.message : String(cause))); } },
  ]), [runtime.api, storyList, t]);
  const removeDocument = useCallback((story: Story, document: StoryDocument) => Alert.alert(t('stories.deleteDocumentTitle', { name: document.title }), t('stories.deleteDocumentDescription'), [
    { text: t('common.cancel'), style: 'cancel' },
    { text: t('common.remove'), style: 'destructive', onPress: () => { void runtime.api?.stories.removeDocument(story.id, story.ownerNodeId, document.storyPath).then(() => refresh()).catch((cause) => Alert.alert(t('stories.saveError'), cause instanceof Error ? cause.message : String(cause))); } },
  ]), [refresh, runtime.api, t]);
  const saveDocumentTitle = useCallback(async () => {
    const target = renamingDocument;
    if (!runtime.api || !target?.title.trim()) return;
    try {
      replaceStory(await runtime.api.stories.updateDocument(target.story.id, target.story.ownerNodeId, target.document.storyPath, { title: target.title.trim() }));
      setRenamingDocument(undefined);
    } catch (cause) { Alert.alert(t('stories.saveError'), cause instanceof Error ? cause.message : String(cause)); }
  }, [renamingDocument, replaceStory, runtime.api, t]);
  const moveStory = (key: string, offset: -1 | 1) => {
    const index = sortedStories.findIndex((story) => storyTreeKey(story) === key);
    const target = sortedStories[index + offset];
    if (index < 0 || !target) return;
    const manualKeys = normalizeManualStoryOrder(allStories, preferences.manualKeys);
    updateStoryViewPreferences({ manualKeys: reorderStoryKeys(manualKeys, key, storyTreeKey(target), offset < 0 ? 'before' : 'after') });
  };
  const settleDraggedStory = (key: string, offsetY: number) => {
    if (Math.abs(offsetY) < 0.5) {
      storyDropSettleY.set(0);
      setSettlingStoryKey(undefined);
      return;
    }
    storyDropSettleY.set(offsetY);
    storyDropSettleY.set(withTiming(0, {
      duration: STORY_DROP_SETTLE_DURATION,
      easing: Easing.out(Easing.cubic),
      reduceMotion: ReduceMotion.System,
    }));
    setSettlingStoryKey(key);
  };
  const beginStoryDrag = (key: string) => {
    const sourceOrder = sortedStories.map(storyTreeKey);
    const baseManualOrder = normalizeManualStoryOrder(allStories, preferences.manualKeys);
    let cursor = assistantStoryKey ? (storyGroupHeights.current.get(assistantStoryKey) ?? 0) + STORY_TREE_ROW_GAP : 0;
    const targets = sourceOrder.flatMap((candidateKey) => {
      const height = storyDragRowHeight(
        expandedStoryKeys.has(candidateKey),
        storyGroupHeights.current.get(candidateKey),
        storyHeaderHeights.current.get(candidateKey),
        STORY_GROUP_BORDER_WIDTH,
      );
      if (!height) return [];
      const target = { key: candidateKey, center: cursor + height / 2, height };
      cursor += height + STORY_TREE_ROW_GAP;
      return [target];
    });
    const source = targets.find((target) => target.key === key);
    if (!source || targets.length !== sourceOrder.length || targets.length < 2) return;
    storyDrag.current = { activeTargetKey: key, baseManualOrder, key, sourceCenter: source.center, sourceOrder, targets, translationY: 0 };
    manualOrderPreviewRef.current = sourceOrder;
    setReorderedStoryKeys(undefined);
    setSettlingStoryKey(undefined);
    setManualOrderPreview(sourceOrder);
    setStoryDragShiftsByKey(undefined);
    setDraggingStoryKey(key);
    storyDropSettleY.set(0);
    storyDragOffsetY.set(0);
  };
  const updateStoryDrag = (key: string, dy: number) => {
    const drag = storyDrag.current;
    if (!drag || drag.key !== key) return;
    drag.translationY = dy;
    const pointerCenter = drag.sourceCenter + dy;
    const target = drag.targets.reduce((closest, candidate) => (
      Math.abs(candidate.center - pointerCenter) < Math.abs(closest.center - pointerCenter) ? candidate : closest
    ));
    if (target.key === drag.activeTargetKey) return;
    drag.activeTargetKey = target.key;
    const preview = storyDragPreview(drag.sourceOrder, key, drag.sourceCenter, drag.targets, dy, STORY_TREE_ROW_GAP);
    setStoryDragShiftsByKey(storyDragShifts(drag.sourceOrder, preview.keys, drag.targets, STORY_TREE_ROW_GAP));
    if (!sameStringOrder(preview.keys, manualOrderPreviewRef.current)) {
      manualOrderPreviewRef.current = preview.keys;
      setManualOrderPreview(preview.keys);
    }
  };
  const finishStoryDrag = (key: string) => {
    const drag = storyDrag.current;
    if (!drag || drag.key !== key) return;
    const preview = storyDragPreview(drag.sourceOrder, key, drag.sourceCenter, drag.targets, drag.translationY, STORY_TREE_ROW_GAP);
    const manualKeys = preview.keys;
    const orderChanged = !sameStringOrder(manualKeys, drag.sourceOrder);
    storyDrag.current = undefined;
    manualOrderPreviewRef.current = undefined;
    setManualOrderPreview(undefined);
    setStoryDragShiftsByKey(undefined);
    setDraggingStoryKey(undefined);
    if (orderChanged) {
      setReorderedStoryKeys(manualKeys);
      updateStoryViewPreferences({ manualKeys: replaceVisibleStoryOrder(drag.baseManualOrder, manualKeys) });
    }
    settleDraggedStory(key, preview.offsetY);
  };
  const cancelStoryDrag = (key: string) => {
    const drag = storyDrag.current;
    if (!drag || drag.key !== key) return;
    storyDrag.current = undefined;
    manualOrderPreviewRef.current = undefined;
    setManualOrderPreview(undefined);
    setStoryDragShiftsByKey(undefined);
    setDraggingStoryKey(undefined);
    settleDraggedStory(key, drag.translationY);
  };


  const hasPinnedAssistant = Boolean(assistantStory || assistantPlaceholder);
  const loadingInitialStories = sortedStories.length === 0 && !hasPinnedAssistant && (phase === 'idle' || phase === 'loading' || phase === 'offline');
  const emptyUnavailable = sortedStories.length === 0 && !hasPinnedAssistant && visibleUnavailableNodeIds.length > 0;
  const emptyError = phase === 'error' || emptyUnavailable;
  if (loadingInitialStories) return <InitialSyncLoading
    connection={{ phase: runtime.phase, relay: runtime.profile?.access.kind === 'cloud-relay' }}
    resource="stories"
    testID="story-inbox-loading"
  />;
  return <><FlatList
    contentContainerStyle={adaptiveContentContainerStyle(
      [styles.content, sortedStories.length === 0 && !hasPinnedAssistant && styles.emptyContent],
      adaptive.contentInsets,
    )}
    contentInsetAdjustmentBehavior="automatic"
    data={displayedStories}
    extraData={storyListExtraData}
    keyExtractor={storyTreeKey}
    ListEmptyComponent={assistantPlaceholder ? null : <EmptyState
      icon={emptyError ? 'alert-circle-outline' : 'book-outline'}
      iconColor={emptyError ? colors.error : undefined}
      message={error || (emptyUnavailable ? t('stories.loadError') : t('stories.empty'))}
      style={styles.emptyState}
    />}
    ListHeaderComponent={assistantPlaceholder ? <View style={[styles.storyGroup, { backgroundColor: colors.surface, borderColor: colors.workbenchCardBorder }]} testID="story-assistant-unavailable">
      <View style={styles.storyRow}>
        <View style={styles.disclosure} />
        <View style={styles.storyLink}>
          <View style={styles.storyIcon}><ThAssistantIcon color={colors.textMuted} size={18} /></View>
          <View style={styles.rowCopy}>
            <Text numberOfLines={1} style={[styles.title, { color: colors.textMuted }]}>{t('stories.assistant.title')}</Text>
            <Text style={[styles.unavailable, { color: colors.noticeText }]}>{t('stories.assistant.unavailable')}</Text>
          </View>
        </View>
      </View>
    </View> : null}
    onRefresh={pullToRefresh.onRefresh}
    refreshing={pullToRefresh.refreshing}
    scrollIndicatorInsets={adaptive.scrollIndicatorInsets}
    scrollEnabled={!draggingStoryKey}
    style={[styles.screen, { backgroundColor: colors.background }]}
    testID="story-list"
    renderItem={({ item: story }) => {
        const key = storyTreeKey(story);
        const isAssistant = assistantStoryKey === key;
        const displayTitle = isAssistant ? t('stories.assistant.title') : story.title;
        const expanded = expandedStoryKeys.has(key);
        const unavailable = unavailableNodeIds.includes(story.ownerNodeId);
        const storyUnavailable = unavailable || nodesById.get(story.ownerNodeId)?.status !== 'online';
        const storyMuted = storyUnavailable || Boolean(story.archivedAt);
        const storySessions = sessionsByStory.get(key) ?? [];
        const attention = sessionAttention.get(key);
        const attentionColor = attention === 'approval' ? colors.sessionWaiting : attention === 'failed' ? colors.error : colors.primary;
        const documents = visibleStoryTreeDocuments(story.documents, expandedDocumentKeys.has(key));
        const newSessionDefaults = isAssistant
          ? localAssistantSessionDefaults(assistantSnapshot, directory.instances, story.ownerNodeId) || {}
          : storyAiSessionCreationDefaults(directory.instances, sessions, story.id, story.ownerNodeId);
        const isSelected = Boolean(
          selected
          && !selected.instanceId
          && !selected.sessionId
          && selected.storyId === story.id
          && selected.nodeId === story.ownerNodeId,
        );
        const isPressed = pressedStoryKey === key;
        const storyIconColor = storyMuted ? colors.textMuted : colors.text;
        const dragShift = draggingStoryKey ? storyDragShiftsByKey?.get(key) ?? 0 : 0;
        return <StoryDragFrame
          dragging={draggingStoryKey === key}
          dragTranslationY={storyDragOffsetY}
          dragActive={Boolean(draggingStoryKey)}
          dropSettleTranslationY={storyDropSettleY}
          layoutTransitionSuspended={Boolean(reorderedStoryKeys)}
          onLayout={(event) => storyGroupHeights.current.set(key, event.nativeEvent.layout.height)}
          settling={settlingStoryKey === key}
          style={[styles.storyGroup, {
            backgroundColor: colors.surface,
            borderColor: colors.workbenchCardBorder,
          }, storyUnavailable && styles.storyGroupUnavailable, (draggingStoryKey === key || settlingStoryKey === key) && styles.storyGroupDragging]}
          shift={dragShift}
          testID={`story-row-${key}`}
        >
        <View
          onLayout={(event) => storyHeaderHeights.current.set(key, event.nativeEvent.layout.height)}
          style={[styles.storyRow, { backgroundColor: isPressed || isSelected ? colors.workbenchSelectionBackground : 'transparent' }, expanded && styles.storyRowExpanded, expanded && { borderBottomColor: colors.border }]}
          testID={`story-node-${key}`}
        >
          <StoryDisclosure
            accessibilityLabel={t(expanded ? 'stories.collapse' : 'stories.expand', { name: displayTitle })}
            color={colors.textMuted}
            expanded={expanded}
            onPress={() => { void toggleExpandedStoryKey(key); }}
          />
          <MenuView
            actions={[
              { id: 'new-session', image: 'plus.bubble', title: t('sessions.new'), attributes: { disabled: Boolean(story.archivedAt) || !newSessionDefaults.instanceId } },
              { id: 'add-existing', image: 'link', title: t('stories.addExistingSession'), attributes: { disabled: Boolean(story.archivedAt) || !nodesWithUnassignedSessions.has(story.ownerNodeId) } },
              { id: 'add-action', image: 'play.fill', title: t('stories.createAction'), attributes: { disabled: Boolean(story.archivedAt) } },
              { id: 'add-automation', image: 'calendar.badge.clock', title: t('stories.addAutomation'), attributes: { disabled: Boolean(story.archivedAt) } },
              { id: 'edit', image: 'pencil', title: t('stories.edit') },
              ...(isAssistant ? [
                { id: 'hide-assistant', image: 'eye.slash', title: t('stories.assistant.hide') },
              ] : [
                { id: 'archive', image: story.archivedAt ? 'arrow.uturn.backward' : 'archivebox', title: t(story.archivedAt ? 'stories.restore' : 'stories.archive') },
                { id: 'delete', image: 'trash', title: t('common.remove'), attributes: { destructive: true } },
              ]),
            ] as MenuAction[]}
            onPressAction={({ nativeEvent }) => {
              if (nativeEvent.event === 'new-session' && newSessionDefaults.instanceId) {
                onNewSession(story, { ...newSessionDefaults, instanceId: newSessionDefaults.instanceId });
              }
              else if (nativeEvent.event === 'add-existing') onAddExisting?.(story);
              else if (nativeEvent.event === 'add-action') onAddAction?.(story);
              else if (nativeEvent.event === 'add-automation') onAddAutomation?.(story);
              else if (nativeEvent.event === 'edit') onEdit(story);
              else if (nativeEvent.event === 'hide-assistant') void hideAssistant();
              else if (nativeEvent.event === 'archive') void toggleArchive(story);
              else if (nativeEvent.event === 'delete') removeStory(story);
            }}
            shouldOpenOnLongPress
            style={styles.storyMenu}
            title={displayTitle}
          >
          <Pressable accessibilityLabel={attention ? `${displayTitle}, ${t(storyAttentionLabels[attention])}` : undefined} accessibilityRole="button" accessibilityState={{ disabled: storyUnavailable, selected: isSelected }} disabled={storyUnavailable} onPress={() => onOpen(story)} onPressIn={() => setPressedStoryKey(key)} onPressOut={() => setPressedStoryKey((current) => current === key ? undefined : current)} style={styles.storyLink}>
            <View style={styles.storyIcon} testID={`story-icon-${key}`}>
              {isAssistant ? <ThAssistantIcon color={storyIconColor} size={18} /> : <BookOpen color={storyIconColor} size={18} />}
              {attention ? <View style={[styles.storyAttentionBadge, { backgroundColor: attention === 'running' ? colors.surface : attentionColor, borderColor: colors.surface }]} testID={`story-attention-${key}`}>
                {attention === 'running' ? <View style={[styles.storyAttentionRing, { borderColor: attentionColor }]} testID={`story-attention-ring-${key}`} /> : null}
              </View> : null}
            </View>
            <View style={styles.rowCopy}>
              <View style={styles.titleRow}>
                <Text numberOfLines={1} style={[styles.title, { color: storyMuted ? colors.textMuted : colors.text }]}>{displayTitle}</Text>
                {story.archivedAt ? <Text style={[styles.archived, { backgroundColor: colors.surface, color: colors.textMuted }]}>{t('stories.archived')}</Text> : null}
              </View>
              {preferences.viewMode === 'detailed' ? <Text numberOfLines={1} style={[styles.meta, { color: colors.textMuted }]}>{nodeLabel(story.ownerNodeId)}</Text> : null}
              {unavailable ? <Text style={[styles.unavailable, { color: colors.noticeText }]}>{t('stories.nodeUnavailable')}</Text> : null}
            </View>
          </Pressable>
          </MenuView>
          {!isAssistant && preferences.sortMode === 'manual' ? <ReorderDragHandle
            disabled={sortedStories.length < 2}
            dragTranslationY={storyDragOffsetY}
            label={t('stories.sort.reorder', { name: story.title })}
            moveDownLabel={t('stories.sort.moveDown')}
            moveUpLabel={t('stories.sort.moveUp')}
            onDragCancel={() => cancelStoryDrag(key)}
            onDragEnd={() => finishStoryDrag(key)}
            onDragMove={(dy) => updateStoryDrag(key, dy)}
            onDragStart={() => beginStoryDrag(key)}
            onMoveDown={() => moveStory(key, 1)}
            onMoveUp={() => moveStory(key, -1)}
            testID="story-drag-handle"
          /> : null}
        </View>
        <StoryChildren expanded={expanded}>
          {documents.map((document) => <MenuView actions={[
            { id: 'open', image: 'doc.text', title: t('common.open') },
            { id: 'rename', image: 'pencil', title: t('common.rename'), attributes: { disabled: Boolean(story.archivedAt) } },
            { id: 'delete', image: 'trash', title: t('common.remove'), attributes: { destructive: true, disabled: Boolean(story.archivedAt) } },
          ] as MenuAction[]} key={document.storyPath} onPressAction={({ nativeEvent }) => {
            if (nativeEvent.event === 'open') onOpenDocument(story, document);
            else if (nativeEvent.event === 'rename') setRenamingDocument({ story, document, title: document.title });
            else if (nativeEvent.event === 'delete') removeDocument(story, document);
          }} shouldOpenOnLongPress style={styles.childMenu} title={document.title}>
          <Pressable accessibilityRole="button" onPress={() => onOpenDocument(story, document)} style={({ pressed }) => [styles.childRow, pressed && { backgroundColor: colors.workbenchSelectionBackground }]} testID={`story-document-${key}:${document.storyPath}`}>
            <View style={styles.nodeIcon}><Icon color={colors.textMuted} name="document-text-outline" size={18} /></View>
            <View style={styles.rowCopy}><Text numberOfLines={1} style={[styles.childTitle, { color: colors.text }]}>{document.title}</Text>{preferences.viewMode === 'detailed' ? <Text numberOfLines={1} style={[styles.meta, { color: colors.textMuted }]}>{document.storyPath}</Text> : null}</View>
          </Pressable></MenuView>)}
          {story.documents.length > STORY_TREE_DOCUMENT_LIMIT && !expandedDocumentKeys.has(key) ? <Pressable accessibilityRole="button" onPress={() => setExpandedDocumentKeys((current) => new Set(current).add(key))} style={({ pressed }) => [styles.moreRow, pressed && styles.pressed]}><Text style={[styles.moreText, { color: colors.primary }]}>{t('stories.moreDocuments')}</Text></Pressable> : null}
          {storySessions.map((entry) => {
            const statusGroup = aiSessionStatusGroup(entry.session);
            const isSessionSelected = Boolean(
              selected
              && selected.storyId === story.id
              && selected.nodeId === story.ownerNodeId
              && selected.instanceId === entry.instanceId
              && selected.sessionId === entry.session.id,
            );
            return <AiSessionActionsMenu
              actions={aiSessionRuntime.actions}
              instanceId={entry.instanceId}
              key={`${entry.instanceId}:${entry.session.id}`}
              onOpen={() => onOpenSession(story, entry.instanceId, entry.session.id)}
              session={entry.session}
              style={styles.childMenu}
            >
              <Pressable accessibilityRole="button" accessibilityState={{ selected: isSessionSelected }} onPress={() => onOpenSession(story, entry.instanceId, entry.session.id)} style={({ pressed }) => [styles.childRow, entry.depth ? { paddingLeft: STORY_CHILD_ROW_INSET - STORY_CHILD_SPACING + entry.depth * 14 } : null, (isSessionSelected || pressed) && { backgroundColor: colors.workbenchSelectionBackground }]} testID={`story-session-${key}:${entry.instanceId}:${entry.session.id}`}>
                {entry.hasChildren ? <Pressable
                  accessibilityLabel={t(expandedSessionIds.has(entry.session.id) ? 'sessions.collapseSubSessions' : 'sessions.expandSubSessions')}
                  accessibilityRole="button"
                  accessibilityState={{ expanded: expandedSessionIds.has(entry.session.id) }}
                  hitSlop={8}
                  onPress={(event) => {
                    event.stopPropagation();
                    setExpandedSessionIds((current) => {
                      const next = new Set(current);
                      if (next.has(entry.session.id)) next.delete(entry.session.id); else next.add(entry.session.id);
                      return next;
                    });
                  }}
                  style={styles.nodeIcon}
                  testID="story-session-disclosure"
                ><Icon color={colors.textMuted} name={expandedSessionIds.has(entry.session.id) ? 'chevron-down' : 'chevron-forward'} size={18} /></Pressable> : entry.session.status === 'running'
                  ? <View style={styles.nodeIcon}><SessionStatusIndicator group={statusGroup} label={mobileAiSessionStatusLabel(entry.session, t)} size={18} /></View>
                  : <View style={styles.sessionIcon}><MessageSquare color={colors.textMuted} size={18} />{entry.session.status !== 'idle' ? <View style={styles.sessionIconStatus}><SessionStatusIndicator group={statusGroup} label={mobileAiSessionStatusLabel(entry.session, t)} size={16} /></View> : null}</View>}
                <View style={styles.rowCopy}><View style={styles.sessionTitleRow}><AiSessionTaggedTitle tags={entry.session.colorTags}><Text numberOfLines={1} style={[styles.childTitle, { color: colors.text }]}>{entry.session.title || entry.session.userPrompt || entry.session.id}</Text></AiSessionTaggedTitle>{entry.session.unread ? <View accessibilityLabel={t('sessions.unread')} style={[styles.unread, { backgroundColor: colors.primary }]} /> : null}</View>{preferences.viewMode === 'detailed' ? <Text numberOfLines={1} style={[styles.meta, { color: colors.textMuted }]}>{entry.instanceName} · {mobileAiSessionStatusLabel(entry.session, t)}</Text> : null}</View>
              </Pressable>
            </AiSessionActionsMenu>;
          })}
          {!storySessions.length ? <Text style={[styles.emptyChild, { color: colors.textMuted }]}>{t('stories.noSessions')}</Text> : null}
        </StoryChildren>
      </StoryDragFrame>;
    }}
  />
  <Modal animationType="fade" onRequestClose={() => setRenamingDocument(undefined)} transparent visible={Boolean(renamingDocument)}>
    <View style={styles.modalBackdrop}><View style={[styles.renameDialog, { backgroundColor: colors.surface }]}>
      <Text style={[styles.renameTitle, { color: colors.text }]}>{t('common.rename')}</Text>
      <TextInput autoFocus maxLength={240} onChangeText={(title) => setRenamingDocument((current) => current ? { ...current, title } : current)} selectTextOnFocus style={[styles.renameInput, { borderColor: colors.border, color: colors.text }]} value={renamingDocument?.title || ''} />
      <View style={styles.renameActions}><Pressable accessibilityRole="button" onPress={() => setRenamingDocument(undefined)} style={styles.renameAction}><Text style={[styles.renameActionText, { color: colors.textMuted }]}>{t('common.cancel')}</Text></Pressable><Pressable accessibilityRole="button" disabled={!renamingDocument?.title.trim()} onPress={() => { void saveDocumentTitle(); }} style={styles.renameAction}><Text style={[styles.renameActionText, { color: colors.primary, opacity: renamingDocument?.title.trim() ? 1 : 0.4 }]}>{t('common.save')}</Text></Pressable></View>
    </View></View>
  </Modal>
  </>;
}

const STORY_CHILD_ROW_INSET = 34;
const STORY_CHILD_SPACING = 4;
const STORY_GROUP_BORDER_WIDTH = 1;
const STORY_GROUP_RADIUS = 16;
const STORY_CHILD_RADIUS = STORY_GROUP_RADIUS - STORY_CHILD_SPACING;

const styles = StyleSheet.create({
  screen: { flex: 1 },
  content: { paddingBottom: 24, paddingHorizontal: 16, paddingTop: 12 },
  emptyContent: { paddingTop: 32 },
  emptyState: { minHeight: 180 },
  storyGroup: { borderRadius: STORY_GROUP_RADIUS, borderWidth: STORY_GROUP_BORDER_WIDTH, marginBottom: STORY_TREE_ROW_GAP, overflow: 'hidden' },
  storyGroupUnavailable: { opacity: 0.5 },
  storyGroupDragging: { elevation: 4, opacity: 0.72, zIndex: 1 },
  storyRow: { alignItems: 'center', flexDirection: 'row', minHeight: 48, paddingRight: 6 },
  storyRowExpanded: { borderBottomWidth: StyleSheet.hairlineWidth },
  storyMenu: { alignSelf: 'stretch', flex: 1, justifyContent: 'center' },
  disclosure: { alignItems: 'center', alignSelf: 'stretch', justifyContent: 'center', width: 34 },
  storyLink: { alignItems: 'center', borderRadius: 10, flex: 1, flexDirection: 'row', gap: 6, minHeight: 46, paddingRight: 5, paddingVertical: 5 },
  storyIcon: { alignItems: 'center', height: 22, justifyContent: 'center', position: 'relative', width: 24 },
  storyAttentionBadge: { borderRadius: 5, borderWidth: 1, height: 9, position: 'absolute', right: 0, top: 0, width: 9 },
  storyAttentionRing: { borderRadius: 4, borderWidth: 1.5, flex: 1 },
  children: { gap: STORY_CHILD_SPACING, marginBottom: STORY_CHILD_SPACING, overflow: 'hidden', paddingHorizontal: STORY_CHILD_SPACING, paddingTop: STORY_CHILD_SPACING },
  childRow: { alignItems: 'center', borderRadius: STORY_CHILD_RADIUS, flexDirection: 'row', gap: 6, minHeight: 38, paddingLeft: STORY_CHILD_ROW_INSET - STORY_CHILD_SPACING, paddingRight: 4, paddingVertical: 4, width: '100%' },
  childMenu: { alignSelf: 'stretch' },
  moreRow: { borderRadius: 7, justifyContent: 'center', minHeight: 40, paddingLeft: STORY_CHILD_ROW_INSET - STORY_CHILD_SPACING, paddingRight: 4 },
  emptyChild: { fontSize: 13, lineHeight: 40, minHeight: 40, paddingLeft: STORY_CHILD_ROW_INSET - STORY_CHILD_SPACING, paddingRight: 4 },
  nodeIcon: { alignItems: 'center', height: 22, justifyContent: 'center', width: 24 },
  rowCopy: { flex: 1, gap: 1, justifyContent: 'center', minWidth: 0 },
  titleRow: { alignItems: 'center', flexDirection: 'row', gap: 7 },
  sessionTitleRow: { alignItems: 'center', flexDirection: 'row', gap: 7 },
  title: { flexShrink: 1, fontSize: 16, fontWeight: '400', lineHeight: 21 },
  childTitle: { flexShrink: 1, fontSize: 15, fontWeight: '500', lineHeight: 20 },
  archived: { borderRadius: 6, fontSize: 11, fontWeight: '600', overflow: 'hidden', paddingHorizontal: 6, paddingVertical: 2 },
  meta: { fontSize: 12, lineHeight: 16 },
  unavailable: { fontSize: 12, lineHeight: 16 },
  moreText: { fontSize: 14, fontWeight: '600', lineHeight: 20 },
  unread: { borderRadius: 4, height: 8, width: 8 },
  sessionIcon: { alignItems: 'center', height: 22, justifyContent: 'center', position: 'relative', width: 24 },
  sessionIconStatus: { bottom: -4, position: 'absolute', right: -3, transform: [{ scale: 0.62 }] },
  pressed: { opacity: 0.62 },
  modalBackdrop: { alignItems: 'center', backgroundColor: 'rgba(0, 0, 0, 0.36)', flex: 1, justifyContent: 'center', padding: 24 },
  renameDialog: { borderRadius: 12, gap: 16, maxWidth: 420, padding: 18, width: '100%' },
  renameTitle: { fontSize: 17, fontWeight: '600' },
  renameInput: { borderRadius: 9, borderWidth: StyleSheet.hairlineWidth, fontSize: 15, minHeight: 44, paddingHorizontal: 12 },
  renameActions: { flexDirection: 'row', justifyContent: 'flex-end' },
  renameAction: { alignItems: 'center', justifyContent: 'center', minHeight: 44, minWidth: 72, paddingHorizontal: 10 },
  renameActionText: { fontSize: 15, fontWeight: '500' },
});

function sameStringOrder(left: readonly string[] | undefined, right: readonly string[] | undefined) {
  return left?.length === right?.length && left?.every((value, index) => value === right?.[index]);
}

const DISCLOSURE_ROTATION_DURATION = 200;
const STORY_DRAG_SHIFT_DURATION = 160;
const STORY_DROP_SETTLE_DURATION = 180;
const STORY_CHILDREN_EXPAND_DURATION = 220;
const STORY_CHILDREN_COLLAPSE_DURATION = 170;
const STORY_GROUP_LAYOUT = LinearTransition
  .duration(STORY_CHILDREN_EXPAND_DURATION)
  .easing(Easing.out(Easing.cubic))
  .reduceMotion(ReduceMotion.System);
const STORY_CHILDREN_ENTERING = FadeIn
  .duration(STORY_CHILDREN_EXPAND_DURATION)
  .easing(Easing.out(Easing.cubic))
  .reduceMotion(ReduceMotion.System);
const STORY_CHILDREN_EXITING = FadeOut
  .duration(STORY_CHILDREN_COLLAPSE_DURATION)
  .easing(Easing.in(Easing.cubic))
  .reduceMotion(ReduceMotion.System);

function StoryDragFrame({ children, dragActive, dragging, dragTranslationY, dropSettleTranslationY, layoutTransitionSuspended, onLayout, settling, shift, style, testID }: {
  children: ReactNode;
  dragActive: boolean;
  dragging: boolean;
  dragTranslationY: SharedValue<number>;
  dropSettleTranslationY: SharedValue<number>;
  layoutTransitionSuspended: boolean;
  onLayout(event: LayoutChangeEvent): void;
  settling: boolean;
  shift: number;
  style: StyleProp<ViewStyle>;
  testID: string;
}) {
  const shiftY = useSharedValue(0);
  useLayoutEffect(() => {
    shiftY.value = dragActive
      ? withTiming(shift, {
        duration: STORY_DRAG_SHIFT_DURATION,
        easing: Easing.out(Easing.cubic),
        reduceMotion: ReduceMotion.System,
      })
      : 0;
  }, [dragActive, shift, shiftY]);
  const dragStyle = useAnimatedStyle(() => ({
    transform: [{ translateY: dragging ? dragTranslationY.value : settling ? dropSettleTranslationY.value : dragActive ? shiftY.value : 0 }],
  }));
  return <Animated.View
    layout={dragging || settling || layoutTransitionSuspended ? undefined : STORY_GROUP_LAYOUT}
    onLayout={onLayout}
    style={[style, dragStyle]}
    testID={testID}
  >{children}</Animated.View>;
}

function StoryDisclosure({ accessibilityLabel, color, expanded, onPress }: {
  accessibilityLabel: string;
  color: string;
  expanded: boolean;
  onPress(): void;
}) {
  const rotation = useSharedValue(expanded ? 1 : 0);
  useEffect(() => {
    rotation.value = withTiming(expanded ? 1 : 0, {
      duration: DISCLOSURE_ROTATION_DURATION,
      easing: Easing.out(Easing.cubic),
      reduceMotion: ReduceMotion.System,
    });
  }, [expanded, rotation]);
  const rotationStyle = useAnimatedStyle(() => ({
    transform: [{ rotate: `${rotation.value * 90}deg` }],
  }));
  return <Pressable
    accessibilityLabel={accessibilityLabel}
    accessibilityRole="button"
    accessibilityState={{ expanded }}
    hitSlop={8}
    onPress={onPress}
    style={({ pressed }) => [styles.disclosure, pressed && styles.pressed]}
  >
    <Animated.View style={rotationStyle}>
      <Icon color={color} name="chevron-forward" size={17} />
    </Animated.View>
  </Pressable>;
}

function StoryChildren({ children, expanded }: { children: ReactNode; expanded: boolean }) {
  if (!expanded) return null;
  return <Animated.View entering={STORY_CHILDREN_ENTERING} exiting={STORY_CHILDREN_EXITING} style={styles.children}>{children}</Animated.View>;
}

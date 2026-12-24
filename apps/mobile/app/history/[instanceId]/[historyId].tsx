import { router, Stack, useLocalSearchParams } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { AI_SESSION_DEFAULT_REASONING_EFFORT, isAiSessionBuiltinModelSelection, type AiSessionHistoryDetail, type AiSessionModelSelection, type AiSessionReasoningEffort } from '@task-handoff/protocol/ai-sessions';
import type { AiSessionCatalogModelEntity } from '@task-handoff/control-plane-client';
import { directoryAiSessionProviderCapability } from '@task-handoff/protocol/control-plane-directory';
import { normalizeAiSessionReasoningEffortCapabilities } from '@task-handoff/protocol/ai-session-provider-capabilities';

import { SafeMarkdown } from '../../../src/components/SafeMarkdown';
import { Screen } from '../../../src/components/Screen';
import { Icon, type IconName } from '../../../src/components/Icon';
import { EmptyState } from '../../../src/components/EmptyState';
import { useMobileToast } from '../../../src/components/MobileToast';
import { AiAgentIcon } from '../../../src/components/AiAgentIcon';
import { createMobileControlPlaneClient } from '../../../src/control-plane/client';
import { mobileProfileStore, mobileSecureStore } from '../../../src/control-plane/runtime';
import { lifecycleGuidance } from '../../../src/ai-sessions/session-lifecycle';
import { resolveAiSessionCreationModelSelection } from '../../../src/ai-sessions/model-selection';
import { useSessionModelGroups } from '../../../src/ai-sessions/use-session-model-groups';
import { useMobileTheme } from '../../../src/components/theme';
import { useAdaptiveContentLayout } from '../../../src/components/adaptive-layout';
import { NativePrimaryButton } from '../../../src/ai-sessions/NativeSessionControls';
import { ModelSettingsMenu } from '../../../src/ai-sessions/SessionComposerMenus';
import { SessionUserMessageContent } from '../../../src/ai-sessions/SessionUserMessageContent';
import { useActiveDirectories } from '../../../src/directories/use-directories';
import { useI18n } from '../../../src/i18n';

export default function HistoryDetailRoute() {
  const insets = useSafeAreaInsets();
  const { colors } = useMobileTheme();
  const { locale, t } = useI18n();
  const adaptive = useAdaptiveContentLayout();
  const toast = useMobileToast();
  const directories = useActiveDirectories();
  const { instanceId, historyId, turnId } = useLocalSearchParams<{ instanceId: string; historyId: string; turnId?: string }>();
  const targetTurnId = Array.isArray(turnId) ? turnId[0] : turnId;
  const [detail, setDetail] = useState<AiSessionHistoryDetail>();
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [modelEntities, setModelEntities] = useState<AiSessionCatalogModelEntity[]>([]);
  const [modelSelection, setModelSelection] = useState<AiSessionModelSelection>();
  const [reasoningEffort, setReasoningEffort] = useState<AiSessionReasoningEffort>();
  const [actionsHeight, setActionsHeight] = useState(0);
  const [turnOffsets, setTurnOffsets] = useState<Record<string, number>>({});
  const scrollRef = useRef<ScrollView>(null);
  const scrolledTurn = useRef('');
  const actionsBottom = Math.max(insets.bottom, 12);
  useEffect(() => {
    let live = true;
    void withClient((api) => api.aiSessions.historyDetail(instanceId, historyId, undefined, true, true, false, undefined, true)).then((result) => { if (live) { setDetail(result); setModelSelection(result.item.modelSelection); setReasoningEffort(result.item.reasoningEffort || (result.item.agent === 'codex' ? AI_SESSION_DEFAULT_REASONING_EFFORT : undefined)); } }).catch((cause) => { if (live) setError(lifecycleGuidance(cause).message); });
    return () => { live = false; };
  }, [historyId, instanceId]);
  useEffect(() => {
    const offset = targetTurnId ? turnOffsets[targetTurnId] : undefined;
    if (!detail || !targetTurnId || offset === undefined || scrolledTurn.current === targetTurnId) return;
    scrolledTurn.current = targetTurnId;
    requestAnimationFrame(() => scrollRef.current?.scrollTo({ animated: false, y: Math.max(0, offset - 16) }));
  }, [detail, targetTurnId, turnOffsets]);
  useEffect(() => {
    const abort = new AbortController();
    void withClient((api) => api.resources.models(abort.signal)).then((registry) => {
      if (!abort.signal.aborted) setModelEntities(registry.models.map((group) => ({ ...group.model, locations: group.locations })));
    }).catch(() => { if (!abort.signal.aborted) setModelEntities([]); });
    return () => abort.abort();
  }, [directories.controlPlaneId]);
  const instance = directories.state.instances.find((candidate) => candidate.id === instanceId);
  const { modelGroups, builtinLoading } = useSessionModelGroups(
    instance, detail?.item.creationSource === 'ai-session' ? detail.item.agent : undefined, modelEntities, 'resume', detail?.item.modelSelection,
  );
  const resolvedModelSelection = resolveAiSessionCreationModelSelection(modelGroups, { modelSelection }, builtinLoading);
  const reasoningEnabled = Boolean(instance && detail?.item.creationSource === 'ai-session'
    && normalizeAiSessionReasoningEffortCapabilities(directoryAiSessionProviderCapability(instance.capabilities, detail.item.agent)).selectAtCreate);
  const resume = async () => {
    setBusy(true);
    try {
      const result = await withClient((api) => api.aiSessions.resume(instanceId, historyId, {
        ...(resolvedModelSelection ? { modelSelection: resolvedModelSelection } : {}),
        ...(reasoningEnabled && reasoningEffort ? { reasoningEffort } : {}),
      }));
      router.replace({ pathname: '/sessions/[instanceId]/[sessionId]', params: { instanceId, sessionId: result.aiSessionId } });
    } catch (cause) {
      toast.show({ detail: lifecycleGuidance(cause).message, title: t('toast.actionFailed', { action: t('history.resume') }), tone: 'error' });
    }
    finally { setBusy(false); }
  };
  return <>
  <Stack.Screen options={{ title: detail?.item.title || t('nav.sessionHistory') }} />
  <View style={[styles.page, { backgroundColor: colors.background }]}>
  <Screen contentContainerStyle={detail ? { paddingBottom: actionsHeight + actionsBottom + 16 } : undefined} scrollRef={scrollRef} testID="history-detail-scroll">
    {detail ? <>
      <View style={styles.header}>
        <View style={[styles.historyIcon, { backgroundColor: colors.primarySoft }]}>
          <Icon color={colors.primary} name="time-outline" size={22} />
        </View>
        <View style={styles.headerText}>
          <Text accessibilityRole="header" style={[styles.title, { color: colors.text }]}>{detail.item.title || detail.item.userPrompt || t('nav.sessionHistory')}</Text>
          <Text style={[styles.meta, { color: colors.textMuted }]}>{detail.item.agent} · {t('history.archivedAt', { date: new Date(detail.item.archivedAt).toLocaleString(locale) })}</Text>
        </View>
      </View>
      <View style={[styles.infoCard, { backgroundColor: colors.surface, borderColor: colors.border }]}> 
        <InfoRow icon="folder-outline" label={t('history.workspace')} value={detail.item.cwd} />
        <View style={[styles.divider, { backgroundColor: colors.border }]} />
        <InfoRow icon="pricetag-outline" label={t('history.providerSession')} value={detail.item.providerSessionId} />
      </View>
      <View style={styles.sectionHeader}>
        <Text style={[styles.sectionTitle, { color: colors.text }]}>{t('history.conversation')}</Text>
        <Text style={[styles.count, { color: colors.textMuted }]}>{t('history.turnCount', { count: detail.turns.length })}</Text>
      </View>
      {detail.turns.length ? detail.turns.map((turn) => <View
        key={turn.id}
        onLayout={(event) => {
          const y = event.nativeEvent.layout.y;
          setTurnOffsets((offsets) => offsets[turn.id] === y ? offsets : { ...offsets, [turn.id]: y });
        }}
        style={[styles.turn, turn.id === targetTurnId && { backgroundColor: colors.workbenchSelectionBackground, borderRadius: 14, padding: 10 }]}
        testID={`history-turn-${turn.id}`}
      >
        {(turn.userMessages?.length ? turn.userMessages : turn.userPrompt ? [{ id: turn.id, text: turn.userPrompt, mentions: undefined }] : [])
          .filter((message) => message.text.trim()).map((message) => <View key={message.id} style={styles.userMessage}>
            <Text style={[styles.role, { color: colors.textMuted }]}>{t('history.you')}</Text>
            <View style={[styles.bubble, styles.userBubble, { backgroundColor: colors.primarySoft }]}>
              <SessionUserMessageContent mentions={message.mentions} text={message.text} />
            </View>
          </View>)}
        {turn.lastMessage || turn.summary ? <View style={styles.assistantRow}><View style={[styles.avatar, { backgroundColor: colors.surface }]}><Icon color={colors.primary} name="sparkles" size={15} /></View><View style={styles.assistantMessage}><Text style={[styles.role, { color: colors.textMuted }]}>{detail.item.agent}</Text><View style={[styles.bubble, styles.assistantBubble, { backgroundColor: colors.surface, borderColor: colors.border }]}><SafeMarkdown trimEnd>{turn.lastMessage || turn.summary!}</SafeMarkdown></View></View></View> : null}
      </View>) : <EmptyState icon="time-outline" iconSize={26} message={t('history.empty')} style={styles.empty} />}
    </> : <View style={styles.loading}><ActivityIndicator /><Text style={[styles.meta, { color: colors.textMuted }]}>{error ? t('history.loadError') : t('history.loading')}</Text></View>}
    {!detail && error ? <View style={[styles.errorCard, { backgroundColor: colors.errorSoft }]}><Icon color={colors.error} name="alert-circle" size={17} /><Text accessibilityLiveRegion="polite" style={[styles.error, { color: colors.error }]}>{error}</Text></View> : null}
  </Screen>
  {detail ? <View
    onLayout={(event) => setActionsHeight(event.nativeEvent.layout.height)}
    style={[styles.actions, {
      bottom: actionsBottom,
      left: adaptive.contentInsets.left + 16,
      right: adaptive.contentInsets.right + 16,
    }]}
    testID="history-resume-actions"
  >
    {modelGroups.length || reasoningEnabled ? <ModelSettingsMenu
      cancelLabel={t('common.cancel')}
      disabled={busy}
      formatModelGroupSummary={(model, count) => t('sessions.modelGroupSummary', { model, count })}
      modelGroups={modelGroups}
      modelSelection={resolvedModelSelection}
      onModelChange={setModelSelection}
      onReasoningChange={setReasoningEffort}
      provider={detail.item.agent}
      reasoningEffort={reasoningEffort}
      reasoningEnabled={reasoningEnabled}
      reasoningTitle={t('sessions.reasoningEffort')}
      title={modelGroups.length ? t('sessions.model') : t('sessions.reasoningEffort')}
    >{(onPress) => <Pressable accessibilityRole="button" disabled={!onPress} onPress={onPress} style={[styles.modelButton, { backgroundColor: colors.surface, borderColor: colors.border }]}>
      {resolvedModelSelection && isAiSessionBuiltinModelSelection(resolvedModelSelection)
        ? <AiAgentIcon agent="codex" color={colors.primary} label={t('sessions.codexSubscription')} size={16} />
        : <Icon color={colors.primary} name="options-outline" size={16} />}
      <Text numberOfLines={1} style={[styles.modelButtonText, { color: colors.text }]}>{resolvedModelSelection?.modelName || t(modelGroups.length ? 'sessions.model' : 'sessions.reasoningEffort')}</Text>
      <Icon color={colors.textMuted} name="chevron-down" size={12} />
    </Pressable>}</ModelSettingsMenu> : null}
    <NativePrimaryButton busy={busy} disabled={busy} label={busy ? t('composer.resuming') : t('history.resume')} icon="play" onPress={() => { void resume(); }} />
  </View> : null}
  </View>
  </>;
}

function InfoRow({ icon, label, value }: { icon: IconName; label: string; value: string }) {
  const { colors } = useMobileTheme();
  return <View style={styles.infoRow}>
    <Icon color={colors.textMuted} name={icon} size={17} />
    <View style={styles.infoText}><Text style={[styles.infoLabel, { color: colors.textMuted }]}>{label}</Text><Text numberOfLines={2} selectable style={[styles.infoValue, { color: colors.text }]}>{value}</Text></View>
  </View>;
}

async function withClient<T>(operation: (client: ReturnType<typeof createMobileControlPlaneClient>['api']) => Promise<T>) {
  const profile = await mobileProfileStore.active();
  if (!profile) throw new Error('No active Control Plane.');
  return operation(createMobileControlPlaneClient(profile, mobileSecureStore).api);
}

const styles = StyleSheet.create({
  page: { flex: 1 },
  actions: { gap: 8, left: 0, paddingHorizontal: 16, position: 'absolute', right: 0, zIndex: 10 },
  modelButton: { alignItems: 'center', borderRadius: 12, borderWidth: StyleSheet.hairlineWidth, flexDirection: 'row', gap: 8, minHeight: 44, paddingHorizontal: 14 },
  modelButtonText: { flex: 1, fontSize: 14, lineHeight: 20 },
  header: { alignItems: 'flex-start', flexDirection: 'row', gap: 12 },
  historyIcon: { alignItems: 'center', borderRadius: 12, height: 44, justifyContent: 'center', width: 44 },
  headerText: { flex: 1, gap: 6 },
  title: { fontSize: 22, fontWeight: '700', letterSpacing: -0.3, lineHeight: 28 },
  meta: { fontSize: 13, lineHeight: 19, textTransform: 'capitalize' },
  infoCard: { borderRadius: 14, borderWidth: StyleSheet.hairlineWidth, paddingHorizontal: 14 },
  infoRow: { alignItems: 'center', flexDirection: 'row', gap: 12, minHeight: 58 },
  infoText: { flex: 1, gap: 3 },
  infoLabel: { fontSize: 12, lineHeight: 17 },
  infoValue: { fontSize: 14, lineHeight: 20 },
  divider: { height: StyleSheet.hairlineWidth, marginLeft: 27 },
  sectionHeader: { alignItems: 'baseline', flexDirection: 'row', justifyContent: 'space-between', marginTop: 8 },
  sectionTitle: { fontSize: 18, fontWeight: '700', lineHeight: 24 },
  count: { fontSize: 13, lineHeight: 18 },
  turn: { gap: 16 },
  userMessage: { alignSelf: 'flex-end', gap: 6, maxWidth: '90%' },
  assistantRow: { alignItems: 'flex-start', flexDirection: 'row', gap: 10, maxWidth: '100%' },
  assistantMessage: { flexShrink: 1, gap: 6 },
  avatar: { alignItems: 'center', borderRadius: 10, height: 28, justifyContent: 'center', width: 28 },
  role: { fontSize: 13, fontWeight: '600', lineHeight: 18, textTransform: 'capitalize' },
  bubble: { borderRadius: 18, paddingHorizontal: 14, paddingVertical: 12 },
  userBubble: { borderTopRightRadius: 6 },
  assistantBubble: { borderTopLeftRadius: 6, borderWidth: StyleSheet.hairlineWidth },
  empty: { paddingVertical: 28 },
  loading: { alignItems: 'center', flex: 1, gap: 12, justifyContent: 'center', minHeight: 240 },
  errorCard: { alignItems: 'flex-start', borderRadius: 12, flexDirection: 'row', gap: 8, padding: 12 },
  error: { flex: 1, fontSize: 13, lineHeight: 19 },
});

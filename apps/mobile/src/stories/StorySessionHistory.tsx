import { router, useFocusEffect } from 'expo-router';
import { useCallback, useMemo, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import { loadStorySessionHistory, storySessionHistoryTitle } from '@task-handoff/control-plane-client';
import type { AiSessionHistoryItem, AiSessionHistoryList } from '@task-handoff/protocol/ai-sessions';
import { AiSessionMarks } from '../ai-sessions/AiSessionMarks';
import type { ControlPlaneInstanceDirectoryEntry } from '@task-handoff/protocol/control-plane-directory';

import { Icon } from '../components/Icon';
import { useMobileTheme } from '../components/theme';
import { useI18n } from '../i18n';

const PAGE_SIZE = 10;

type HistoryEntry = { instanceId: string; item: AiSessionHistoryItem };
type HistoryResult = { attempt: number; entries: readonly HistoryEntry[]; failedCount: number };

export function StorySessionHistory({ instances, nodeOnline, readHistory, storyId }: {
  instances: readonly ControlPlaneInstanceDirectoryEntry[];
  nodeOnline: boolean;
  readHistory?: (instanceId: string, signal?: AbortSignal) => Promise<AiSessionHistoryList>;
  storyId: string;
}) {
  const { colors } = useMobileTheme();
  const { locale, t } = useI18n();
  const [result, setResult] = useState<HistoryResult>();
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE);
  const [attempt, setAttempt] = useState(0);
  const instanceById = useMemo(() => new Map(instances.map((instance) => [instance.id, instance])), [instances]);
  const onlineInstanceKey = useMemo(() => (
    nodeOnline
      ? [...new Set(instances.filter((instance) => instance.connectionStatus === 'online').map((instance) => instance.id))].sort().join('\u0000')
      : ''
  ), [instances, nodeOnline]);
  const unreachable = Boolean(readHistory) && instances.length > 0 && !onlineInstanceKey;

  useFocusEffect(useCallback(() => {
    if (!readHistory) return;
    const controller = new AbortController();
    const onlineInstanceIds = onlineInstanceKey ? onlineInstanceKey.split('\u0000') : [];
    if (!onlineInstanceIds.length) {
      setResult({ attempt, entries: [], failedCount: 0 });
      return () => controller.abort();
    }
    setResult(undefined);
    void loadStorySessionHistory(storyId, onlineInstanceIds.map((id) => ({ id })), (instanceId) => readHistory(instanceId, controller.signal)).then((next) => {
      if (controller.signal.aborted) return;
      setResult({
        attempt,
        entries: next.entries.map(({ instance, item }) => ({ instanceId: instance.id, item })),
        failedCount: next.failedCount,
      });
    });
    return () => controller.abort();
  }, [attempt, onlineInstanceKey, readHistory, storyId]));

  if (readHistory && result?.attempt !== attempt) return <ActivityIndicator accessibilityLabel={t('history.loading')} color={colors.primary} />;
  const entries = result?.entries ?? [];
  const failed = !readHistory || unreachable || Boolean(result?.failedCount);
  return <>
    {failed ? <View style={[styles.notice, { backgroundColor: colors.errorSoft }]}>
      <Text accessibilityLiveRegion="polite" style={[styles.meta, styles.noticeText, { color: colors.error }]}>{t(entries.length ? 'stories.historyPartialError' : 'history.loadError')}</Text>
      {readHistory ? <Pressable accessibilityRole="button" onPress={() => setAttempt((current) => current + 1)} style={styles.button}><Text style={[styles.buttonLabel, { color: colors.primary }]}>{t('common.retry')}</Text></Pressable> : null}
    </View> : null}
    {!failed && !entries.length ? <Text style={[styles.meta, { color: colors.textMuted }]}>{t('stories.noHistorySessions')}</Text> : null}
    {entries.slice(0, visibleCount).map(({ instanceId, item }) => {
      const instance = instanceById.get(instanceId);
      if (!instance) return null;
      const online = nodeOnline && instance.connectionStatus === 'online';
      const agent = instance.availableAgents.find((candidate) => candidate.id === item.agent)?.name ?? item.agent;
      return <Pressable
        accessibilityRole="button"
        accessibilityState={{ disabled: !online }}
        disabled={!online}
        key={JSON.stringify([instance.id, item.id])}
        onPress={() => router.push({ pathname: '/history/[instanceId]/[historyId]', params: { instanceId: instance.id, historyId: item.id } })}
        style={({ pressed }) => [styles.row, { backgroundColor: colors.surface, borderColor: colors.border }, pressed && styles.pressed]}
      >
        <Icon color={colors.textMuted} name="time-outline" size={18} style={styles.icon} />
        <View style={styles.copy}>
          <View style={styles.sessionTitleRow}><Text numberOfLines={2} style={[styles.title, { color: colors.text }]}>{storySessionHistoryTitle(item) || t('sessions.untitled')}</Text><AiSessionMarks pinned={item.pinned === true} tags={item.colorTags} /></View>
          <Text style={[styles.meta, { color: colors.textMuted }]}>{[instance.name, agent, new Date(item.lastActiveAt).toLocaleString(locale), !online && t('status.offline')].filter(Boolean).join(' · ')}</Text>
        </View>
        {online ? <Icon color={colors.textMuted} name="chevron-forward" size={17} /> : null}
      </Pressable>;
    })}
    {visibleCount < entries.length ? <Pressable accessibilityRole="button" onPress={() => setVisibleCount((current) => current + PAGE_SIZE)} style={styles.button}>
      <Text style={[styles.buttonLabel, { color: colors.primary }]}>{t('stories.showMoreHistorySessions')}</Text>
    </Pressable> : null}
  </>;
}

const styles = StyleSheet.create({
  row: { alignItems: 'center', borderRadius: 12, borderWidth: StyleSheet.hairlineWidth, flexDirection: 'row', gap: 11, padding: 14 },
  icon: { textAlign: 'center', width: 28 },
  copy: { flex: 1, gap: 4 },
  sessionTitleRow: { alignItems: 'center', flexDirection: 'row', gap: 4, minWidth: 0 },
  title: { flexShrink: 1, fontSize: 15, fontWeight: '500', minWidth: 0 },
  meta: { fontSize: 12, lineHeight: 17 },
  notice: { alignItems: 'center', borderRadius: 8, flexDirection: 'row', gap: 10, paddingHorizontal: 12 },
  noticeText: { flex: 1, paddingVertical: 10 },
  button: { alignItems: 'center', justifyContent: 'center', minHeight: 44, paddingHorizontal: 8 },
  buttonLabel: { fontSize: 14, fontWeight: '500' },
  pressed: { opacity: 0.72 },
});

import { useMemo, useState, type ReactNode } from 'react';
import { Alert, Pressable, StyleSheet, Text, View } from 'react-native';
import type { AppSessionRecord } from '@task-handoff/protocol/app-sessions';

import { useMobileTheme } from '../components/theme';
import { EmptyState } from '../components/EmptyState';
import { InitialSyncLoading, type InitialSyncConnection } from '../components/InitialSyncLoading';
import { SwipeActionList } from '../components/SwipeActionList';
import { usePullToRefresh } from '../components/use-pull-to-refresh';
import type { MobileDirectoryProfileState } from '../directories/store';
import type { AiSessionScope } from '../ai-sessions/store';
import { useI18n } from '../i18n';
import type { MobileAppSessionProfileState } from './store';
import { canCloseAppSession, canOpenAppSession } from './status';
import { formatSessionUpdatedTime } from '../session-time';
import { ThMiniAppEntry } from '../th-mini-apps/ThMiniAppEntry';

type Entry = { instanceId: string; instanceName: string; session: AppSessionRecord };
type Props = {
  connection?: InitialSyncConnection;
  directory: MobileDirectoryProfileState;
  onCloseSession(instanceId: string, sessionId: string): Promise<void>;
  onOpen?(instanceId: string, sessionId: string): void;
  onRefresh?: () => Promise<void>;
  scope: Extract<AiSessionScope, { kind: 'all' | 'instance' }>;
  selected?: { instanceId: string; sessionId: string };
  state: MobileAppSessionProfileState;
  header?: ReactNode;
};

export function AppSessionList({ connection, state, directory, onCloseSession, onOpen, onRefresh, scope, selected, header }: Props) {
  const { colors } = useMobileTheme();
  const { locale, t } = useI18n();
  const [closingKey, setClosingKey] = useState('');
  const pullToRefresh = usePullToRefresh(onRefresh);
  const entries = useMemo(() => {
    const names = new Map(directory.instances.map((instance) => [instance.id, instance.name]));
    return (state.snapshot?.instances ?? []).flatMap((entry) => scope.kind === 'instance' && scope.instanceId !== entry.instanceId ? [] : entry.appSessions.sessions.map((session) => ({ instanceId: entry.instanceId, instanceName: names.get(entry.instanceId) || entry.instanceId, session })))
      .sort((left, right) => (right.session.updatedAt || right.session.createdAt || '').localeCompare(left.session.updatedAt || left.session.createdAt || ''));
  }, [directory.instances, scope, state.snapshot]);
  const requestClose = (entry: Entry) => {
    const title = entry.session.title || entry.session.appId || entry.session.id;
    Alert.alert(t('appSessions.closeConfirmTitle', { name: title }), t('appSessions.closeConfirmDescription'), [
      { text: t('common.cancel'), style: 'cancel' },
      {
        text: t('appSessions.close'),
        style: 'destructive',
        onPress: () => {
          const key = `${entry.instanceId}:${entry.session.id}`;
          setClosingKey(key);
          void onCloseSession(entry.instanceId, entry.session.id)
            .catch((cause) => Alert.alert(t('appSessions.closeFailed'), cause instanceof Error ? cause.message : undefined))
            .finally(() => setClosingKey((current) => current === key ? '' : current));
        },
      },
    ]);
  };
  if (!state.snapshot && (state.sync.phase === 'idle' || state.sync.phase === 'loading')) return <InitialSyncLoading
    connection={connection}
    resource="appSessions"
    testID="app-session-list-loading"
  />;
  const statusMessage = state.sync.phase === 'offline' || state.sync.phase === 'stale'
    ? t('appSessions.cached')
    : state.sync.error;
  return <SwipeActionList
    contentContainerStyle={styles.list}
    data={entries}
    itemContainerStyle={styles.cardContainer}
    keyExtractor={(entry) => `${entry.instanceId}:${entry.session.id}`}
    ListHeaderComponent={<>
      {header}
      <ThMiniAppEntry instances={directory.instances} instanceId={scope.kind === 'instance' ? scope.instanceId : undefined} />
      {statusMessage ? <Text accessibilityLiveRegion="polite" style={[styles.notice, { backgroundColor: colors.notice, color: colors.noticeText }]}>{statusMessage}</Text> : null}
    </>}
    ListEmptyComponent={<EmptyState
      icon={state.sync.phase === 'error' ? 'alert-circle-outline' : 'layers-outline'}
      iconColor={state.sync.phase === 'error' ? colors.error : undefined}
      message={state.sync.phase === 'error' ? t('appSessions.loadError') : t('appSessions.empty')}
      style={styles.empty}
    />}
    onRefresh={pullToRefresh.onRefresh}
    refreshing={pullToRefresh.refreshing}
    swipeAction={(item) => canCloseAppSession(item.session.status) ? {
      disabled: state.sync.phase !== 'ready' || Boolean(closingKey) || item.session.status === 'stopping',
      label: closingKey === `${item.instanceId}:${item.session.id}` || item.session.status === 'stopping' ? t('appSessions.closing') : t('appSessions.close'),
      onPress: () => requestClose(item),
    } : null}
    renderItem={({ item }) => <AppSessionCard
      entry={item}
      locale={locale}
      onPress={canOpenAppSession(item.session) && onOpen ? () => onOpen(item.instanceId, item.session.id) : undefined}
      selected={selected?.instanceId === item.instanceId && selected.sessionId === item.session.id}
    />}
    style={{ backgroundColor: colors.background }}
  />;
}

function AppSessionCard({ entry, locale, onPress, selected }: { entry: Entry; locale: string; onPress?: () => void; selected: boolean }) {
  const { colors } = useMobileTheme();
  const { t } = useI18n();
  const value = entry.session.updatedAt || entry.session.createdAt;
  const title = entry.session.title || entry.session.appId || entry.session.id;
  const statusColor = entry.session.status === 'failed' ? colors.error : entry.session.status === 'running' ? colors.primary : colors.textMuted;
  return <View style={[styles.card, {
    backgroundColor: selected ? colors.workbenchSelectionBackground : colors.surface,
    borderColor: selected ? colors.workbenchSelectionBorder : colors.workbenchCardBorder,
  }]}>
    <Pressable accessibilityRole={onPress ? 'button' : undefined} accessibilityState={{ selected }} disabled={!onPress} onPress={onPress} style={({ pressed }) => [styles.cardContent, pressed && styles.pressed]}>
      <View style={styles.heading}>
        <Text numberOfLines={1} style={[styles.title, { color: colors.text }]}>{title}</Text>
        <View style={[styles.badge, { backgroundColor: colors.surface }]}><View style={[styles.dot, { backgroundColor: statusColor }]} /><Text style={[styles.status, { color: statusColor }]}>{entry.session.status}</Text></View>
      </View>
      <Text numberOfLines={1} style={[styles.meta, { color: colors.textMuted }]}>{entry.session.appId || t('appSessions.unknownApp')} · {entry.instanceName}</Text>
      {entry.session.workspace?.cwd || value ? <View style={styles.footer}>
        {entry.session.workspace?.cwd ? <Text numberOfLines={1} style={[styles.cwd, { color: colors.textMuted }]}>{entry.session.workspace.cwd}</Text> : null}
        {value ? <Text style={[styles.time, { color: colors.textMuted }]}>{formatSessionUpdatedTime(value, locale, t('sessions.yesterday'))}</Text> : null}
      </View> : null}
    </Pressable>
  </View>;
}

const styles = StyleSheet.create({
  list: { paddingTop: 16 }, cardContainer: { marginBottom: 12, marginHorizontal: 20 }, empty: { minHeight: 240 }, notice: { borderRadius: 10, fontSize: 13, lineHeight: 18, marginBottom: 12, marginHorizontal: 20, padding: 12 }, card: { borderRadius: 16, borderWidth: 1, overflow: 'hidden' }, cardContent: { gap: 8, paddingHorizontal: 16, paddingVertical: 12 }, pressed: { opacity: 0.6 }, heading: { alignItems: 'center', flexDirection: 'row', gap: 10 }, title: { flex: 1, fontSize: 17, fontWeight: '700', lineHeight: 22 }, badge: { alignItems: 'center', borderRadius: 999, flexDirection: 'row', gap: 5, paddingHorizontal: 7, paddingVertical: 4 }, dot: { borderRadius: 4, height: 7, width: 7 }, status: { fontSize: 12, fontWeight: '600', lineHeight: 17, textTransform: 'capitalize' }, meta: { fontSize: 14, lineHeight: 19 }, footer: { alignItems: 'center', flexDirection: 'row', gap: 12, minHeight: 19 }, cwd: { flex: 1, fontFamily: 'monospace', fontSize: 14, lineHeight: 19, minWidth: 0 }, time: { flexShrink: 0, fontSize: 12, lineHeight: 17, marginLeft: 'auto' },
});

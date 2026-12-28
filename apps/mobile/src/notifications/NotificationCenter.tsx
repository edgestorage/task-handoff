import { createNotificationCenter, type CenterItem } from '@task-handoff/control-plane-client';
import { router } from 'expo-router';
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { ActivityIndicator, Alert, FlatList, Modal, Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { EmptyState } from '../components/EmptyState';
import { Icon } from '../components/Icon';
import { useMobileTheme } from '../components/theme';
import { useMobileControlPlaneRuntime, type MobileControlPlaneRuntimeValue } from '../control-plane/use-mobile-control-plane-runtime';
import { useActiveDirectories } from '../directories/use-directories';
import { useI18n } from '../i18n';
import { formatSessionUpdatedTime } from '../session-time';
import { nativePush } from './devices';
import { NotificationSettings } from './NotificationSettings';

export function NotificationCenter({ closeDrawer }: { closeDrawer(): void }) {
  const { api, coordinator, notificationCapability, profile } = useMobileControlPlaneRuntime();
  const { colors } = useMobileTheme();
  const { t } = useI18n();
  const [opened, setOpened] = useState<typeof coordinator>();
  if (!notificationCapability || !profile || !api || !coordinator) return null;
  return <>
    <Pressable accessibilityRole="button" accessibilityLabel={t('notifications.center')} onPress={() => setOpened(coordinator)}
      style={({ pressed }) => [styles.trigger, { backgroundColor: colors.workbenchSelectionBackground }, pressed && styles.pressed]}>
      <Icon name="notifications-outline" color={colors.text} size={21} />
    </Pressable>
    {opened === coordinator && <CenterSheet api={api} coordinator={coordinator} close={() => setOpened(undefined)}
      openSession={({ instanceId, sessionId }) => {
        setOpened(undefined);
        closeDrawer();
        router.push({ pathname: '/sessions/[instanceId]/[sessionId]', params: { instanceId, sessionId } });
      }} />}
  </>;
}

type SheetProps = {
  api: NonNullable<MobileControlPlaneRuntimeValue['api']>;
  coordinator: NonNullable<MobileControlPlaneRuntimeValue['coordinator']>;
  close(): void;
  openSession(item: CenterItem): void;
};

function CenterSheet({ api, coordinator, close, openSession }: SheetProps) {
  const { colors } = useMobileTheme();
  const { t, locale } = useI18n();
  const { state: { instances } } = useActiveDirectories();
  const sources = useMemo(() => new Map(instances.map(instance => [instance.id, instance.name])), [instances]);
  const center = useMemo(() => createNotificationCenter(api.aiSessions, undefined, undefined, () => false), [api]);
  const state = useSyncExternalStore(center.subscribe, center.snapshot);
  const personal = useSyncExternalStore(center.preferences.subscribe, center.preferences.snapshot);
  const [settings, setSettings] = useState(false);
  const [phase, setPhase] = useState<'loading' | 'ready' | 'offline'>('loading');
  const opening = useRef<AbortController | undefined>(undefined);
  useEffect(() => {
    const reset = () => {
      opening.current?.abort();
      opening.current = undefined;
      center.reset();
      setPhase('offline');
    };
    const unregister = coordinator.register({
      key: 'notification-center', scope: 'page', topics: ['ai.sessions'], snapshotTopics: [],
      async start(signal) {
        setPhase('loading');
        await center.recover();
        if (!signal.aborted) setPhase('ready');
      },
      onEvent: center.applyEvent, stop: reset, offline: reset, onConnectionError: reset,
    });
    return () => { unregister(); reset(); };
  }, [center, coordinator]);

  const open = async (item: CenterItem) => {
    if (opening.current) return;
    const request = new AbortController();
    opening.current = request;
    try {
      await Promise.all([center.read(item), api.aiSessions.detail(item.instanceId, item.sessionId, undefined, request.signal)]);
      if (!request.signal.aborted) openSession(item);
    } catch {
      if (!request.signal.aborted) Alert.alert(t('notifications.center'), t('notifications.unavailable'));
    } finally {
      if (opening.current === request) opening.current = undefined;
    }
  };
  const failed = state.failed || state.partial;
  const busy = phase !== 'ready' || state.loading;
  const back = () => settings ? setSettings(false) : close();
  const icons = { info: 'information-circle-outline', success: 'checkmark-circle-outline', warning: 'warning-outline', error: 'alert-circle-outline' } as const;
  const tones = { info: colors.textMuted, success: colors.sessionActive, warning: colors.sessionWaiting, error: colors.error };
  return <Modal visible presentationStyle="pageSheet" animationType="slide" onRequestClose={back}>
    <SafeAreaView edges={Platform.OS === 'ios' ? ['left', 'right', 'bottom'] : undefined} style={[styles.screen, { backgroundColor: colors.surface }]}>
      <View style={[styles.header, { borderBottomColor: colors.border }]}>
        <Pressable accessibilityRole="button" accessibilityLabel={t(settings ? 'common.back' : 'notifications.done')} onPress={back}
          style={({ pressed }) => [styles.action, pressed && styles.pressed]}>
          <Icon name={settings ? 'chevron-back' : 'close'} size={23} color={colors.text} />
        </Pressable>
        <Text accessibilityRole="header" style={[styles.heading, { color: colors.text }]}>{t(settings ? 'notifications.settings' : 'notifications.center')}</Text>
        {!settings && (nativePush?.configured || personal.value) ? <Pressable accessibilityRole="button" accessibilityLabel={t('notifications.settings')}
          onPress={() => setSettings(true)} style={({ pressed }) => [styles.action, pressed && styles.pressed]}>
          <Icon name="settings-outline" size={21} color={colors.text} />
        </Pressable> : <View style={styles.action} />}
      </View>
      {settings && <NotificationSettings drawer personal={center.preferences} />}
      <View style={settings ? styles.hidden : styles.screen}>
        {!!state.unread && <View style={[styles.bar, { borderBottomColor: colors.border }]}>
          <Text style={[styles.meta, { color: colors.textMuted }]}>{t('notifications.count', { count: state.unread })}</Text>
          <Pressable accessibilityRole="button" disabled={busy} onPress={() => void center.readAll()}
            style={({ pressed }) => [styles.command, (pressed || busy) && styles.pressed]}>
            <Icon name="checkmark-done-outline" size={18} color={colors.primary} />
            <Text style={[styles.link, { color: colors.primary }]}>{t('notifications.readAll')}</Text>
          </Pressable>
        </View>}
        {state.readAllFailed && !!state.unread && <Text accessibilityRole="alert" style={[styles.notice, { color: colors.error }]}>{t('notifications.readAllFailed')}</Text>}
        {failed && <View style={[styles.bar, { borderBottomColor: colors.border }]}>
          <Text accessibilityRole="alert" style={[styles.meta, { color: colors.error }]}>{t('notifications.loadFailed')}</Text>
          <Pressable accessibilityRole="button" disabled={busy} onPress={() => void center.recover()}
            style={({ pressed }) => [styles.command, (pressed || busy) && styles.pressed]}>
            <Text style={[styles.link, { color: colors.primary }]}>{t('common.retry')}</Text>
          </Pressable>
        </View>}
        <FlatList testID="notification-history" data={state.items} keyExtractor={item => JSON.stringify([item.nodeId, item.instanceId, item.id])}
          ListEmptyComponent={phase === 'offline' ? <EmptyState icon="cloud-offline-outline" message={t('status.offline')} style={styles.notice} />
            : busy ? <ActivityIndicator accessibilityLabel={t('common.loading')} style={styles.notice} />
            : failed ? null : <EmptyState icon="notifications-outline" message={t('notifications.empty')} style={styles.notice} />}
          ListFooterComponent={state.hasMore ? <Pressable accessibilityRole="button" disabled={busy} onPress={() => void center.earlier()}
            style={({ pressed }) => [styles.command, (pressed || busy) && styles.pressed]}>
            <Text style={[styles.link, { color: colors.primary }]}>{t('notifications.more')}</Text>
          </Pressable> : null}
          renderItem={({ item }) => <Pressable accessibilityRole="button" onPress={() => void open(item)}
            style={({ pressed }) => [styles.row, { borderBottomColor: colors.border }, pressed && { backgroundColor: colors.workbenchSelectionBackground }]}>
            <View style={styles.metaRow}>
              <Icon name={icons[item.level]} color={tones[item.level]} size={16} />
              <Text numberOfLines={1} style={[styles.meta, styles.screen, { color: colors.textMuted }]}>{sources.get(item.instanceId) || item.instanceId}</Text>
              {!item.read && <View accessible accessibilityLabel={t('notifications.unread')} style={[styles.dot, { backgroundColor: colors.primary }]} />}
              <Text style={[styles.meta, { color: colors.textMuted }]}>{formatSessionUpdatedTime(item.createdAt, locale, t('sessions.yesterday'))}</Text>
            </View>
            <Text numberOfLines={1} ellipsizeMode="tail" style={[styles.title, { color: colors.text }]}>{item.title}</Text>
            <Text numberOfLines={3} ellipsizeMode="tail" style={[styles.message, { color: colors.textMuted }]}>{item.message}</Text>
          </Pressable>} />
      </View>
    </SafeAreaView>
  </Modal>;
}

const styles = StyleSheet.create({
  trigger: { width: 44, height: 44, borderRadius: 22, justifyContent: 'center', alignItems: 'center' },
  screen: { flex: 1 }, hidden: { display: 'none' },
  header: { alignItems: 'center', borderBottomWidth: StyleSheet.hairlineWidth, flexDirection: 'row', minHeight: 52, paddingHorizontal: 6 },
  action: { alignItems: 'center', justifyContent: 'center', height: 48, width: 48 },
  heading: { flex: 1, fontSize: 16, fontWeight: '600', textAlign: 'center' },
  bar: { alignItems: 'center', flexDirection: 'row', justifyContent: 'space-between', gap: 8, paddingHorizontal: 18, borderBottomWidth: StyleSheet.hairlineWidth },
  command: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', minHeight: 48, gap: 5 },
  link: { fontSize: 14 }, notice: { fontSize: 14, padding: 18 },
  row: { paddingHorizontal: 18, paddingVertical: 14, gap: 4, borderBottomWidth: StyleSheet.hairlineWidth },
  metaRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  meta: { fontSize: 12, flexShrink: 1 }, dot: { width: 7, height: 7, borderRadius: 4 },
  title: { fontSize: 16, fontWeight: '500' }, message: { fontSize: 14, lineHeight: 20 },
  pressed: { opacity: 0.6 },
});

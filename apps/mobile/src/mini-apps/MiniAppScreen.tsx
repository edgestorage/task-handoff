import { router, Stack } from 'expo-router';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import { supportsControlledInstanceMiniApps } from '@task-handoff/protocol/control-plane';

import { EmptyState } from '../components/EmptyState';
import { useMobileTheme } from '../components/theme';
import { useActiveDirectories } from '../directories/use-directories';
import { useI18n } from '../i18n';
import { isMobileFeatureEnabled } from '../platform/build-variant';
import { MiniAppRenderer } from './MiniAppRenderer';
import { useInstanceMiniApps } from './use-instance-mini-apps';

export function MiniAppScreen({ appId, instanceId }: { appId: string; instanceId: string }) {
  const { colors } = useMobileTheme();
  const { t } = useI18n();
  const { state } = useActiveDirectories();
  const instance = state.instances.find((candidate) => candidate.id === instanceId);
  const supported = Boolean(isMobileFeatureEnabled('miniApps') && instance && supportsControlledInstanceMiniApps(instance.capabilities));
  const miniApps = useInstanceMiniApps(instanceId, `open:${appId}`, supported);
  const app = miniApps.snapshot?.apps.find((candidate) => candidate.id === appId);

  const title = app?.name || t('miniApps.title');
  return <>
    <Stack.Screen options={{ title }} />
    {!instance ? <EmptyState icon="layers-outline" message={t('instance.notFound')} style={styles.state} />
      : !supported ? <EmptyState icon="apps-outline" message={t('miniApps.unavailable')} style={styles.state} />
        : app?.status === 'active' ? <MiniAppRenderer key={`${app.id}:${app.revision}:${app.frontend.digest}`} app={app} instanceId={instanceId} onCancel={() => router.back()} />
          : miniApps.loading ? <View style={styles.state}><ActivityIndicator color={colors.primary} /><Text style={[styles.loadingText, { color: colors.textMuted }]}>{t('miniApps.loading')}</Text></View>
            : <View style={styles.state}>
              <EmptyState icon="alert-circle-outline" iconColor={colors.error} message={miniApps.error || (app?.status === 'archived' ? t('miniApps.archived') : t('miniApps.notFound'))} />
              <Pressable accessibilityRole="button" onPress={() => router.back()} style={({ pressed }) => [styles.action, { borderColor: colors.border }, pressed && styles.pressed]}><Text style={[styles.actionText, { color: colors.primary }]}>{t('common.back')}</Text></Pressable>
            </View>}
  </>;
}

const styles = StyleSheet.create({
  state: { alignItems: 'center', flex: 1, gap: 12, justifyContent: 'center', padding: 24 },
  loadingText: { fontSize: 13, lineHeight: 19 },
  action: { alignItems: 'center', borderRadius: 10, borderWidth: StyleSheet.hairlineWidth, justifyContent: 'center', minHeight: 40, minWidth: 88, paddingHorizontal: 14 },
  actionText: { fontSize: 15, fontWeight: '500' },
  pressed: { opacity: 0.65 },
});

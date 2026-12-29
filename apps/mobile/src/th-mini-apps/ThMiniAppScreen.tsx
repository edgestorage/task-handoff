import { router, Stack } from 'expo-router';
import { useState } from 'react';
import { ActivityIndicator, Alert, Pressable, StyleSheet, Text, View } from 'react-native';
import { useMobileControlPlaneRuntime } from '../control-plane/use-mobile-control-plane-runtime';
import { supportsDirectoryThMiniApps } from '@task-handoff/protocol/control-plane-directory';
import { canOpenThMiniAppTab } from '@task-handoff/protocol/th-mini-apps';

import { EmptyState } from '../components/EmptyState';
import { useMobileTheme } from '../components/theme';
import { useActiveDirectories } from '../directories/use-directories';
import { useI18n } from '../i18n';
import { isMobileFeatureEnabled } from '../platform/build-variant';
import { ThMiniAppRenderer } from './ThMiniAppRenderer';
import { useInstanceThMiniApps } from './use-instance-th-mini-apps';

export function ThMiniAppScreen({ appId, instanceId }: { appId: string; instanceId: string }) {
  const { colors } = useMobileTheme();
  const { t } = useI18n();
  const { state } = useActiveDirectories();
  const instance = state.instances.find((candidate) => candidate.id === instanceId);
  const supported = Boolean(isMobileFeatureEnabled('thMiniApps') && instance && supportsDirectoryThMiniApps(instance.capabilities));
  const thMiniApps = useInstanceThMiniApps(instanceId, `open:${appId}`, supported);
  const app = thMiniApps.snapshot?.apps.find((candidate) => candidate.id === appId);

  const title = app?.name || t('thMiniApps.title');
  const { api } = useMobileControlPlaneRuntime();
  const [saving, setSaving] = useState(false);
  async function save() {
    if (!api || !app?.hasProject || saving || app.retention !== 'temporary') return;
    setSaving(true);
    try {
      await api.thMiniApps.lifecycle(instanceId, app.id, { action: 'save', expectedRevision: app.revision });
      await thMiniApps.refresh();
    } catch (error) {
      Alert.alert(t('thMiniApps.saveFailed'), error instanceof Error ? error.message : String(error));
    } finally {
      setSaving(false);
    }
  }
  return <>
    <Stack.Screen options={{ title, headerRight: () => app?.status === 'active' && app.hasProject && canOpenThMiniAppTab(app) ? (
      <Pressable accessibilityRole="button" disabled={saving || !api || app.retention === 'saved'} hitSlop={10} onPress={save}>
        {saving ? <ActivityIndicator color={colors.primary} /> : <Text style={{ color: app.retention === 'saved' ? colors.textMuted : colors.primary }}>
          {app.retention === 'saved' ? t('thMiniApps.saved') : t('thMiniApps.save')}
        </Text>}
      </Pressable>
    ) : null }} />
    {!instance ? <EmptyState icon="layers-outline" message={t('instance.notFound')} style={styles.state} />
      : !supported ? <EmptyState icon="apps-outline" message={t('thMiniApps.unavailable')} style={styles.state} />
        : app?.status === 'active' && !canOpenThMiniAppTab(app) ? <EmptyState icon="apps-outline" message={t('thMiniApps.widgetOnly')} style={styles.state} />
        : app?.status === 'active' ? <ThMiniAppRenderer key={`${app.id}:${app.revision}:${app.frontend.digest}`} app={app} instanceId={instanceId} />
          : thMiniApps.loading ? <View style={styles.state}><ActivityIndicator color={colors.primary} /><Text style={[styles.loadingText, { color: colors.textMuted }]}>{t('thMiniApps.loading')}</Text></View>
            : <View style={styles.state}>
              <EmptyState icon="alert-circle-outline" iconColor={colors.error} message={thMiniApps.error || (app?.status === 'archived' ? t('thMiniApps.archived') : t('thMiniApps.notFound'))} />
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

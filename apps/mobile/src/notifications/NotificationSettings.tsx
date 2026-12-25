import { useEffect, useState } from 'react';
import { Alert, Linking, Modal, Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Icon } from '../components/Icon';
import { useMobileTheme } from '../components/theme';
import { useOptionalMobileControlPlaneRuntime, type MobileControlPlaneRuntimeValue } from '../control-plane/use-mobile-control-plane-runtime';
import { useI18n } from '../i18n';
import { isMobileStagingMode } from '../platform/build-variant';
import { nativePush, removeSubscriptions, subscribeDevice, subscriptions, watchSubscriptions, type Subscription } from './devices';
import { NotificationSection } from './NotificationSection';

export function NotificationSettings({ drawer = false }: { drawer?: boolean }) {
  const runtime = useOptionalMobileControlPlaneRuntime();
  if (!nativePush?.configured || !runtime?.notificationCapability || !runtime.profile || !runtime.api) return null;
  const { profile, api } = runtime;
  return <DeviceSettings key={`${profile.access.kind}:${profile.identity.controlPlaneId}:${profile.identity.publicKeyFingerprint}`}
    drawer={drawer} profile={profile} api={api} />;
}

function DeviceSettings({ drawer, profile, api }: { drawer: boolean; profile: NonNullable<MobileControlPlaneRuntimeValue['profile']>; api: NonNullable<MobileControlPlaneRuntimeValue['api']> }) {
  const { colors } = useMobileTheme();
  const { t } = useI18n();
  const name = profile.access.kind === 'direct' ? profile.access.origin : profile.identity.displayName || t('profiles.defaultName');
  const [visible, setVisible] = useState(false);
  const close = () => setVisible(false);
  const [busy, setBusy] = useState(false);
  const [loaded, setLoaded] = useState<{ profile: typeof profile; item?: Subscription }>();
  const ready = loaded?.profile === profile;
  const item = ready ? loaded.item : undefined;
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let revision = 0;
    const refresh = async () => {
      const request = ++revision;
      try {
        const [entry] = await subscriptions(profile);
        if (request !== revision) return;
        setFailed(false);
        setLoaded({ profile, item: entry });
      } catch {
        if (request !== revision) return;
        setLoaded(undefined);
        setFailed(true);
      }
    };
    void refresh();
    const unsubscribe = watchSubscriptions(refresh);
    return () => { revision++; unsubscribe(); };
  }, [profile, visible, attempt]);

  const update = async (key: 'enabled' | 'preview' | 'sound' | 'test', value: boolean) => {
    if (!ready || busy || !nativePush || (!item && key !== 'enabled')) return;
    setBusy(true);
    setFailed(false);
    try {
      if (key === 'enabled' && !value) await removeSubscriptions(profile, true, api);
      else if (key === 'test') await nativePush.test(t('notifications.testBody'), item?.sound ?? true);
      else await subscribeDevice(api, profile, {
        preview: key === 'preview' ? value : item?.preview ?? false,
        sound: key === 'sound' ? value : item?.sound ?? true,
      });
    } catch (error) {
      if ((error as { code?: string }).code === 'PUSH_DENIED') {
        Alert.alert(t('notifications.title'), t('notifications.denied'), [
          { text: t('common.cancel'), style: 'cancel' }, { text: t('nav.settings'), onPress: () => void Linking.openSettings() },
        ]);
      } else setFailed(true);
    } finally { setBusy(false); }
  };
  const section = <NotificationSection drawer={drawer} name={name} busy={busy} ready={ready} failed={failed}
    retry={() => setAttempt((value) => value + 1)} test={isMobileStagingMode && item ? () => void update('test', true) : undefined}
    rows={(['enabled', 'preview', 'sound'] as const).map((key) => ({
      key, label: t(`notifications.${key}`), value: key === 'enabled' ? !!item : !!item?.[key],
      disabled: busy || (!item && key !== 'enabled'), change: (value) => void update(key, value),
    }))} />;
  if (!drawer) return section;
  return <>
    <Pressable style={({ pressed }) => [styles.trigger, { backgroundColor: colors.workbenchSelectionBackground }, pressed && styles.pressed]}
      accessibilityRole="button" accessibilityLabel={t('notifications.title')} onPress={() => setVisible(true)}>
      <Icon name={item ? 'notifications' : 'notifications-outline'} color={colors.text} size={21} />
    </Pressable>
    <Modal visible={visible} presentationStyle="pageSheet" animationType="slide" onRequestClose={close}>
      <SafeAreaView edges={Platform.OS === 'ios' ? ['left', 'right'] : undefined} style={[styles.screen, { backgroundColor: colors.background }]}>
        <View style={[styles.header, { borderBottomColor: colors.border, backgroundColor: colors.surface }]}>
          <View style={styles.action} />
          <Text accessibilityRole="header" style={[styles.title, { color: colors.text }]}>{t('notifications.title')}</Text>
          <Pressable style={({ pressed }) => [styles.action, pressed && styles.pressed]} accessibilityRole="button" onPress={close}>
            <Text style={[styles.done, { color: colors.primary }]}>{t('notifications.done')}</Text>
          </Pressable>
        </View>
        {section}
      </SafeAreaView>
    </Modal>
  </>;
}

const styles = StyleSheet.create({
  trigger: { width: 44, height: 44, borderRadius: 22, justifyContent: 'center', alignItems: 'center' },
  screen: { flex: 1 },
  header: { alignItems: 'center', borderBottomWidth: StyleSheet.hairlineWidth, flexDirection: 'row', minHeight: 52, paddingHorizontal: 8 },
  action: { alignItems: 'center', justifyContent: 'center', minHeight: 44, width: 64 },
  done: { fontSize: 16 },
  pressed: { opacity: 0.65 },
  title: { flex: 1, fontSize: 16, fontWeight: '600', textAlign: 'center' },
});

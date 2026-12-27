import { useEffect, useState } from 'react';
import { Alert, Linking } from 'react-native';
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
  const { t } = useI18n();
  const name = profile.access.kind === 'direct' ? profile.access.origin : profile.identity.displayName || t('profiles.defaultName');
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
  }, [profile, attempt]);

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
  return <NotificationSection drawer={drawer} name={name} busy={busy} ready={ready} failed={failed}
    retry={() => setAttempt((value) => value + 1)} test={isMobileStagingMode && item ? () => void update('test', true) : undefined}
    rows={(['enabled', 'preview', 'sound'] as const).map((key) => ({
      key, label: t(`notifications.${key}`), value: key === 'enabled' ? !!item : !!item?.[key],
      disabled: busy || (!item && key !== 'enabled'), change: (value) => void update(key, value),
    }))} />;
}

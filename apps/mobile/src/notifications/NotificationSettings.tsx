import { createNotificationPreferences } from '@task-handoff/control-plane-client';
import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { Alert, Linking } from 'react-native';
import { useOptionalMobileControlPlaneRuntime, type MobileControlPlaneRuntimeValue } from '../control-plane/use-mobile-control-plane-runtime';
import { useI18n } from '../i18n';
import { isMobileStagingMode } from '../platform/build-variant';
import { nativePush, removeSubscriptions, subscribeDevice, subscriptions, watchSubscriptions, type Subscription } from './devices';
import { NotificationSection } from './NotificationSection';

type Personal = ReturnType<typeof createNotificationPreferences>;

export function NotificationSettings({ drawer = false, personal }: { drawer?: boolean; personal?: Personal }) {
  const runtime = useOptionalMobileControlPlaneRuntime();
  if (!runtime?.notificationCapability || !runtime.profile || !runtime.api || !runtime.coordinator) return null;
  const { profile, api, coordinator } = runtime;
  return <DeviceSettings key={`${profile.access.kind}:${profile.identity.controlPlaneId}:${profile.identity.publicKeyFingerprint}`}
    drawer={drawer} profile={profile} api={api} coordinator={coordinator} personal={personal} />;
}

function DeviceSettings({ drawer, profile, api, coordinator, personal }: {
  drawer: boolean; profile: NonNullable<MobileControlPlaneRuntimeValue['profile']>;
  api: NonNullable<MobileControlPlaneRuntimeValue['api']>; coordinator: NonNullable<MobileControlPlaneRuntimeValue['coordinator']>;
  personal?: Personal;
}) {
  const { t } = useI18n();
  const store = useMemo(() => personal ?? createNotificationPreferences(api.aiSessions), [api, personal]);
  const preferences = useSyncExternalStore(store.subscribe, store.snapshot);
  useEffect(() => {
    if (personal) return;
    const unregister = coordinator.register({
      key: 'notification-preferences', scope: 'page', topics: ['ai.sessions'], snapshotTopics: [],
      start: store.refresh, onEvent: store.applyEvent, stop: store.reset, offline: store.reset, onConnectionError: store.reset,
    });
    return () => { unregister(); store.reset(); };
  }, [coordinator, personal, store]);
  const name = profile.access.kind === 'direct' ? profile.access.origin : profile.identity.displayName || t('profiles.defaultName');
  const [busy, setBusy] = useState(false);
  const [loaded, setLoaded] = useState<{ profile: typeof profile; item?: Subscription }>();
  const ready = loaded?.profile === profile;
  const item = ready ? loaded.item : undefined;
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!nativePush?.configured) return;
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
  if (!nativePush?.configured && !preferences.value && !preferences.failed) return null;
  return <NotificationSection drawer={drawer} name={name} busy={busy || preferences.busy} ready={ready || !nativePush?.configured} failed={failed || preferences.failed}
    retry={() => { if (preferences.failed) void store.refresh(); if (failed) setAttempt((value) => value + 1); }}
    test={isMobileStagingMode && item ? () => void update('test', true) : undefined}
    personal={preferences.value ? (['sessionCompletion', 'agent'] as const).map(key => ({
      key, label: t(`notifications.${key}`), value: preferences.value![key], disabled: preferences.busy,
      change: value => void store.change(key, value),
    })) : []}
    rows={!nativePush?.configured ? [] : (['enabled', 'preview', 'sound'] as const).map((key) => ({
      key, label: t(`notifications.${key}`), value: key === 'enabled' ? !!item : !!item?.[key],
      disabled: busy || (!item && key !== 'enabled'), change: (value) => void update(key, value),
    }))} />;
}

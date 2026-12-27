import { router } from 'expo-router';
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Alert, AppState, Pressable, StyleSheet, Text } from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Animated, { Easing, SlideInUp, useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { scheduleOnRN } from 'react-native-worklets';
import { NotificationChangedEvent, NotificationChangedSchema } from '@task-handoff/protocol/node-notifications';
import { useMobileTheme } from '../components/theme';
import { createMobileControlPlaneClient } from '../control-plane/client';
import { mobileProfileStore, mobileSecureStore } from '../control-plane/runtime';
import type { MobileControlPlaneProfile } from '../control-plane/profile';
import { useMobileControlPlaneRuntime } from '../control-plane/use-mobile-control-plane-runtime';
import { useI18n } from '../i18n';
import { diagnosticErrorDetails, diagnosticLog } from '../observability/diagnostic-logs';
import { subscribeToAppLifecycle } from '../platform/lifecycle';
import { nativePush, originatingSubscription, reportDevice, retryNotificationRevocations, selectNotificationProfile, subscribeDevice, subscriptions, watchSubscriptions,
  type OpenedNotification, type Subscription } from './devices';
import { notificationProfiles, sameNotificationProfile } from './navigation';
import { currentNotificationSessionView, subscribeNotificationSessionView, type NotificationSessionView } from './session-view';

type Banner = { item: Subscription; route: OpenedNotification; title: string; message: string; revision: number; sessionCompletion: boolean; read: boolean };
type PendingRead = { instanceId: string; notificationId: string; revision: number; read?: boolean };
const empty: Subscription[] = [];

export function NotificationSurface() {
  const { api, controlPlaneId, profile, coordinator, phase, notificationCapability } = useMobileControlPlaneRuntime();
  const { t } = useI18n();
  const [loaded, setLoaded] = useState<{ profile: typeof profile; entries: Subscription[] }>();
  const entries = loaded && loaded.profile === profile ? loaded.entries : empty;
  const [banner, setBanner] = useState<Banner>();
  const visible = useRef<Banner | undefined>(undefined);
  const confirming = useRef<Banner | undefined>(undefined);
  const opening = useRef(false);
  const pendingReads = useRef(new Map<string, PendingRead>());
  const [destination, setDestination] = useState<{ candidate: MobileControlPlaneProfile; route: OpenedNotification }>();
  const connected = phase === 'connected';
  const viewedSession = useSyncExternalStore(subscribeNotificationSessionView, currentNotificationSessionView, currentNotificationSessionView);

  useEffect(() => {
    if (!nativePush?.configured) return;
    const retry = () => void retryNotificationRevocations().catch(() => undefined);
    retry();
    return subscribeToAppLifecycle((state) => { if (state === 'active') retry(); });
  }, [connected]);

  const suppressNativePresentation = useCallback(async (item: Subscription, route: OpenedNotification) => {
    const push = nativePush;
    if (!push?.configured) return;
    const identity = `${item.grant.senderPublicKey}:${route.id}`;
    if (await push.presented(identity).catch(() => false)) return;
    const claimed = await push.claim(identity).catch(() => false);
    if (claimed && api) await reportDevice(api, item, 'presented', route.id).catch(() => undefined);
  }, [api]);

  const registerViewedCompletion = useCallback(async (view: NotificationSessionView, target: PendingRead) => {
    if (target.read || !api) return;
    if (view.canRead) {
      await api.aiSessions.readNotification({
        instanceId: target.instanceId,
        notificationId: target.notificationId,
        revision: target.revision,
      }).catch(() => undefined);
      return;
    }
    const key = `${view.controlPlaneId}:${view.instanceId}:${view.sessionId}:${target.notificationId}`;
    pendingReads.current.set(key, target);
    if (pendingReads.current.size > 100) {
      const oldest = pendingReads.current.keys().next().value;
      if (oldest !== undefined) pendingReads.current.delete(oldest);
    }
  }, [api]);

  const open = useCallback(async (route: OpenedNotification) => {
    if (opening.current) return;
    opening.current = true;
    try {
      const profiles = await mobileProfileStore.list();
      const origin = await originatingSubscription(route, profiles);
      if (!origin) return;
      const active = await mobileProfileStore.active();
      for (const candidate of notificationProfiles(origin.profile, profiles, active)) {
        const controller = new AbortController();
        const deadline = setTimeout(() => controller.abort(), 8000);
        try {
          const client = createMobileControlPlaneClient(candidate, mobileSecureStore).api;
          const { instanceId, sessionId } = route;
          const page = await client.aiSessions.notifications({ instanceId, limit: 1 }, controller.signal);
          if (!page.shards.some((shard) => shard.instanceId === instanceId)) continue;
          await client.aiSessions.detail(instanceId, sessionId, undefined, controller.signal);
          if (!await originatingSubscription(route, await mobileProfileStore.list())) return;
          if (!active || !sameNotificationProfile(active, candidate)) return;
          setDestination({ candidate, route });
          return;
        } catch { continue; } finally { clearTimeout(deadline); }
      }
      Alert.alert(t('notifications.title'), t('notifications.unavailable'));
    } finally { opening.current = false; }
  }, [t]);

  useEffect(() => {
    if (!destination) return;
    const timeout = setTimeout(() => {
      setDestination(undefined);
      Alert.alert(t('notifications.title'), t('notifications.unavailable'));
    }, 15000);
    return () => clearTimeout(timeout);
  }, [destination, t]);

  useEffect(() => {
    if (!destination || !profile || !sameNotificationProfile(profile, destination.candidate)) return;
    let disposed = false;
    const { route } = destination;
    void Promise.all([mobileProfileStore.active(), mobileProfileStore.list()]).then(async ([active, profiles]) => {
      const origin = await originatingSubscription(route, profiles);
      if (disposed || !origin || !active || !sameNotificationProfile(active, profile)) return;
      setDestination(undefined);
      router.push({ pathname: '/sessions/[instanceId]/[sessionId]', params: { instanceId: route.instanceId, sessionId: route.sessionId } });
    }).catch(() => undefined);
    return () => { disposed = true; };
  }, [profile, destination]);

  useEffect(() => {
    const push = nativePush;
    if (!push?.configured) return;
    let disposed = false;
    const consume = () => void push.takeOpened().then((route) => {
      if (!disposed && route) return open(route);
    }).catch(() => undefined);
    const listener = push.addListener('opened', consume);
    consume();
    return () => { disposed = true; listener.remove(); };
  }, [open]);

  useEffect(() => {
    if (!nativePush?.configured || !profile) return;
    let disposed = false;
    void selectNotificationProfile(profile).catch(() => undefined);
    const refresh = () => void subscriptions(profile).then((current) => {
      if (!disposed) setLoaded({ profile, entries: current });
    }).catch(() => undefined);
    const unsubscribe = watchSubscriptions(refresh);
    refresh();
    return () => { disposed = true; unsubscribe(); };
  }, [profile]);

  useEffect(() => {
    const push = nativePush;
    if (!push?.configured || !profile || !api || !connected) return;
    let refreshing = false;
    let disposed = false;
    const renew = async () => {
      if (refreshing || disposed || AppState.currentState !== 'active') return;
      refreshing = true;
      try {
        if (!notificationCapability) return;
        const current = await subscriptions(profile);
        if (disposed) return;
        if (!current.length) {
          await subscribeDevice(api, profile, undefined, undefined, () => !disposed);
          return;
        }
        const version = await push.tokenVersion();
        for (const item of current) {
          if (disposed || AppState.currentState !== 'active') break;
          const remaining = Date.parse(item.grant.expiresAt) - Date.now();
          if (remaining <= 0 || ((!version || item.tokenVersion === version) && remaining > 86_400_000)) continue;
          await subscribeDevice(api, profile, { preview: item.preview, sound: item.sound }, item, () => !disposed).catch(() => undefined);
        }
      } finally { refreshing = false; }
    };
    const refresh = () => void renew().catch((error) => {
      if (disposed) return;
      const { errorCode, errorName, status } = diagnosticErrorDetails(error);
      diagnosticLog.warn('notifications.registration.failed', { errorCode, errorName, status });
    });
    refresh();
    const listener = push.addListener('tokenChanged', refresh);
    const unsubscribe = subscribeToAppLifecycle((state) => { if (state === 'active') refresh(); });
    return () => { disposed = true; listener.remove(); unsubscribe(); };
  }, [api, profile, connected, notificationCapability]);

  useEffect(() => {
    if (!notificationCapability || !api || !coordinator || !entries.length) return;
    let generation = 0;
    let active = false;
    const revisions = new Map<string, number>();
    const renewals = new Map<Subscription, ReturnType<typeof setTimeout>>();
    const announce = async (item: Subscription, epoch: number) => {
      const current = () => active && epoch === generation && AppState.currentState === 'active'
        && coordinator.snapshot().phase === 'connected';
      if (!current()) return;
      const result = await reportDevice(api, item, 'foreground').catch(() => undefined);
      if (!current() || result?.status !== 'recorded' || !result.renewForegroundAfterMs) return;
      const schedule = (remaining: number) => {
        const delay = Math.min(remaining, 2_147_483_647);
        renewals.set(item, setTimeout(() => {
          if (!current()) return;
          if (remaining > delay) schedule(remaining - delay);
          else void announce(item, epoch);
        }, delay));
      };
      schedule(result.renewForegroundAfterMs);
    };
    const clear = () => { visible.current = undefined; setBanner(undefined); };
    const leave = () => {
      generation++;
      for (const timer of renewals.values()) clearTimeout(timer);
      renewals.clear();
      clear();
      if (!active) return;
      active = false;
      for (const item of entries) void reportDevice(api, item, 'background').catch(() => undefined);
    };
    const enter = () => {
      if (active || AppState.currentState !== 'active' || coordinator.snapshot().phase !== 'connected') return;
      active = true;
      for (const item of entries) void announce(item, generation);
    };
    const unregister = coordinator.register({
      key: 'agent-notifications', topics: ['ai.sessions'], snapshotTopics: [],
      async start(signal) {
        revisions.clear();
        let cursor: string | undefined;
        try {
          do {
            const page = await api.aiSessions.notifications({ cursor, limit: 1 }, signal);
            if (signal.aborted) return;
            for (const shard of page.shards) revisions.set(shard.instanceId, shard.revision);
            cursor = page.nextCursor;
          } while (cursor);
        } catch { revisions.clear(); }
      },
      stop: leave, offline: leave, onConnectionError: leave,
      onEvent(event) {
        if (!active || event.replay || event.type !== NotificationChangedEvent) return;
        const { nodeId, instanceId } = event.scope ?? {};
        const item = entries.find((entry) => Date.parse(entry.grant.expiresAt) > Date.now());
        const parsed = NotificationChangedSchema.safeParse(event.payload);
        if (!instanceId || !item || !parsed.success) return;
        const { revision, notificationId } = parsed.data;
        if ((revisions.get(instanceId) ?? 0) >= revision) return;
        const epoch = generation;
        const arrivalView = currentNotificationSessionView();
        void api.aiSessions.notifications({ instanceId, after: revision - 1, limit: 1 }).then(async (page) => {
          const shard = page.shards[0];
          const record = shard?.items[0];
          if (!active || epoch !== generation || AppState.currentState !== 'active' || shard?.nodeId !== nodeId
            || shard.instanceId !== instanceId || record?.revision !== revision || record.id !== notificationId
            || (revisions.get(instanceId) ?? 0) >= revision) return;
          const route = { senderPublicKey: item.grant.senderPublicKey, grantRevision: String(item.grant.grantRevision),
            instanceId, sessionId: record.sessionId, id: record.id };
          const viewedCompletion = record.sessionCompletion
            ? [arrivalView, currentNotificationSessionView()].find((view) => view
              && view.controlPlaneId === controlPlaneId
              && view.instanceId === instanceId
              && view.sessionId === record.sessionId)
            : undefined;
          if (viewedCompletion) {
            revisions.set(instanceId, revision);
            void registerViewedCompletion(viewedCompletion, {
              instanceId, notificationId: record.id, revision: record.revision, read: record.read,
            });
            await suppressNativePresentation(item, route);
            return;
          }
          if (await nativePush?.presented(`${item.grant.senderPublicKey}:${notificationId}`)) return;
          if (!active || epoch !== generation || AppState.currentState !== 'active') return;
          revisions.set(instanceId, revision);
          const next = {
            item, route, title: record.title, message: record.message,
            revision: record.revision, sessionCompletion: record.sessionCompletion === true, read: record.read,
          };
          visible.current = next;
          setBanner(next);
        }).catch(() => undefined);
      },
    });
    const unsubscribe = coordinator.subscribe(() => coordinator.snapshot().phase === 'connected' ? enter() : leave());
    const lifecycle = subscribeToAppLifecycle((state) => state === 'active' ? enter() : leave());
    return () => { unsubscribe(); lifecycle(); unregister(); leave(); };
  }, [api, controlPlaneId, coordinator, entries, notificationCapability, registerViewedCompletion, suppressNativePresentation]);

  useEffect(() => {
    const view = viewedSession;
    if (!view || !api || !controlPlaneId || view.controlPlaneId !== controlPlaneId || AppState.currentState !== 'active') return;
    const currentBanner = visible.current;
    if (currentBanner?.sessionCompletion
      && currentBanner.route.instanceId === view.instanceId
      && currentBanner.route.sessionId === view.sessionId) {
      visible.current = undefined;
      confirming.current = undefined;
      setBanner(undefined);
      void registerViewedCompletion(view, {
        instanceId: currentBanner.route.instanceId,
        notificationId: currentBanner.route.id,
        revision: currentBanner.revision,
        read: currentBanner.read,
      });
      void suppressNativePresentation(currentBanner.item, currentBanner.route);
    }
    if (!view.canRead) return;
    const prefix = `${view.controlPlaneId}:${view.instanceId}:${view.sessionId}:`;
    for (const [key, target] of [...pendingReads.current.entries()]) {
      if (!key.startsWith(prefix)) continue;
      pendingReads.current.delete(key);
      void registerViewedCompletion(view, target);
    }
  }, [api, controlPlaneId, registerViewedCompletion, suppressNativePresentation, viewedSession]);

  useEffect(() => {
    if (!banner) return;
    const timer = setTimeout(() => { visible.current = undefined; setBanner(undefined); }, 5000);
    return () => clearTimeout(timer);
  }, [banner]);

  if (!banner || !api || !connected || !entries.includes(banner.item)) return null;
  const { route, item } = banner;
  const identity = `${route.senderPublicKey}:${route.id}`;
  const dismiss = () => {
    if (visible.current !== banner) return;
    visible.current = undefined;
    setBanner(undefined);
  };
  return <NotificationBanner key={identity} banner={banner} dismiss={dismiss}
    onPress={() => { if (visible.current === banner) { dismiss(); void open(route).catch(() => undefined); } }}
    onDisplay={() => requestAnimationFrame(() => {
      if (visible.current !== banner || confirming.current === banner || AppState.currentState !== 'active') return;
      confirming.current = banner;
      void nativePush?.claim(identity).then(async (claimed) => {
        if (visible.current !== banner || AppState.currentState !== 'active') return;
        if (claimed) await reportDevice(api, item, 'presented', route.id);
        else { visible.current = undefined; setBanner(undefined); }
      }).catch(() => undefined);
    })} />;
}

const slideIn = SlideInUp.withInitialValues({ originY: -160 }).duration(240).easing(Easing.out(Easing.cubic));

function NotificationBanner({ banner, dismiss, onPress, onDisplay }: {
  banner: Banner; dismiss(): void; onPress(): void; onDisplay(): void;
}) {
  const { colors } = useMobileTheme();
  const { t } = useI18n();
  const top = useSafeAreaInsets().top + 8;
  const offset = useSharedValue(0);
  const height = useSharedValue(0);
  const motion = useAnimatedStyle(() => ({ transform: [{ translateY: offset.get() }] }));
  const pan = Gesture.Pan().withTestId('notification-swipe').activeOffsetY(-8).failOffsetX([-20, 20])
    .onUpdate(event => { offset.set(Math.min(0, event.translationY)); })
    .onEnd((event, success) => {
      if (success && (event.translationY <= -36 || (event.translationY < -8 && event.velocityY < -550))) {
        offset.set(withTiming(Math.min(offset.get(), -top - height.get() - 12), { duration: 140 }, finished => {
          if (finished) scheduleOnRN(dismiss);
        }));
      } else offset.set(withTiming(0, { duration: 160 }));
    });
  return <GestureDetector gesture={pan}>
    <Animated.View entering={slideIn} style={[styles.banner, { top, backgroundColor: colors.surface, borderColor: colors.border }, motion]}>
      <Pressable accessibilityRole="button" accessibilityLiveRegion="polite" onPress={onPress}
        onAccessibilityEscape={dismiss} accessibilityActions={[{ name: 'dismiss', label: t('notifications.dismiss') }]}
        onAccessibilityAction={({ nativeEvent }) => { if (nativeEvent.actionName === 'dismiss') dismiss(); }}
        style={({ pressed }) => [styles.content, pressed && styles.pressed]}
        onLayout={({ nativeEvent }) => { height.set(nativeEvent.layout.height); onDisplay(); }}>
        <Text numberOfLines={1} style={[styles.title, { color: colors.text }]}>{banner.item.preview ? banner.title : t('notifications.generic')}</Text>
        {banner.item.preview && <Text numberOfLines={2} style={[styles.message, { color: colors.textMuted }]}>{banner.message}</Text>}
      </Pressable>
    </Animated.View>
  </GestureDetector>;
}

const styles = StyleSheet.create({
  banner: { position: 'absolute', zIndex: 1000, elevation: 8, alignSelf: 'center', width: '92%', maxWidth: 520,
    borderRadius: 14, borderWidth: StyleSheet.hairlineWidth },
  content: { paddingHorizontal: 16, paddingVertical: 12, gap: 3, minHeight: 48, justifyContent: 'center' },
  pressed: { opacity: 0.65 },
  title: { fontSize: 15, fontWeight: '600' }, message: { fontSize: 14, lineHeight: 19 },
});

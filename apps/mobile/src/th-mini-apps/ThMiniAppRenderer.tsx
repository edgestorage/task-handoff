import { useCallback, useEffect, useRef, useState } from 'react';
import * as Crypto from 'expo-crypto';
import { ActivityIndicator, Alert, AppState, Pressable, StyleSheet, Text, View } from 'react-native';
import { useIsFocused } from 'expo-router/react-navigation';
import { router } from 'expo-router';
import { mobileSessionInputs } from './session-input';
import { SafeAreaView } from 'react-native-safe-area-context';
import { WebView } from 'react-native-webview';
import {
  createThMiniAppBridgeHost,
  createThMiniAppStandaloneBootstrapScript,
  createThMiniAppWebViewBootstrapScript,
  createThMiniAppWebViewResponseScript,
  type ThMiniAppSessionHost,
} from '@task-handoff/control-plane-client';
import type { ThMiniAppBackendStatus, ThMiniAppRecord } from '@task-handoff/protocol/th-mini-apps';

import { Icon } from '../components/Icon';
import { mobileAiSessionStore } from '../ai-sessions/store';
import { useMobileTheme } from '../components/theme';
import { useMobileControlPlaneRuntime } from '../control-plane/use-mobile-control-plane-runtime';
import { useI18n } from '../i18n';
import {
  createThMiniAppHostDocument,
  materializeThMiniAppFrontend,
  thMiniAppNavigationAllowed,
  readThMiniAppEntry,
} from './frontend-package';

const LEASE_RENEW_INTERVAL_MS = 60_000;

export function ThMiniAppRenderer({ app, instanceId, origin }: { app: ThMiniAppRecord; instanceId: string; origin?: { controlPlaneId: string; sessionId: string } }) {
  const runtime = useMobileControlPlaneRuntime();
  const focused = useIsFocused();
  const isFocused = useRef(focused);
  useEffect(() => { isFocused.current = focused; }, [focused]);
  const controlPlaneId = runtime.controlPlaneId;
  const sessionId = origin?.controlPlaneId === controlPlaneId ? origin?.sessionId : undefined;
  const { colors } = useMobileTheme();
  const { t } = useI18n();
  const frontendDigest = app.frontend.digest;
  const frontendFileCount = app.frontend.fileCount;
  const frontendKind = app.frontend.kind;
  const frontendSizeBytes = app.frontend.sizeBytes;
  const webView = useRef<WebView>(null);
  const lastTouch = useRef(0);
  const [document, setDocument] = useState('');
  const [baseUrl, setBaseUrl] = useState('');
  const [readAccessUri, setReadAccessUri] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const generation = useRef(0);
  const leaseId = useRef('');
  const leaseTimer = useRef<ReturnType<typeof setInterval> | undefined>(undefined);
  const bridgeSessionId = useRef('');
  const bridgeHost = useRef<ReturnType<typeof createThMiniAppBridgeHost> | undefined>(undefined);
  const controller = useRef<AbortController | undefined>(undefined);

  const releaseLease = useCallback(async (current = leaseId.current) => {
    if (leaseId.current === current) leaseId.current = '';
    if (!current || !runtime.api) return;
    await runtime.api.thMiniApps.releaseOpening(instanceId, app.id, current).catch(() => undefined);
  }, [app.id, instanceId, runtime.api]);

  const closeBridgeSession = useCallback(async (current = bridgeSessionId.current) => {
    if (bridgeSessionId.current === current) {
      bridgeSessionId.current = '';
      bridgeHost.current?.close();
      bridgeHost.current = undefined;
    }
    if (!current || !runtime.api) return;
    await runtime.api.thMiniApps.closeBridgeSession(instanceId, app.id, current).catch(() => undefined);
  }, [app.id, instanceId, runtime.api]);

  const load = useCallback(async () => {
    if (!runtime.api) {
      setError(t('thMiniApps.noControlPlane'));
      setLoading(false);
      return;
    }
    const current = ++generation.current;
    controller.current?.abort();
    controller.current = new AbortController();
    setDocument('');
    setBaseUrl('');
    setError('');
    setLoading(true);
    if (leaseTimer.current) clearInterval(leaseTimer.current);
    leaseTimer.current = undefined;
    await closeBridgeSession();
    await releaseLease();
    const signal = controller.current.signal;
    try {
      const lease = await runtime.api.thMiniApps.acquireOpening(instanceId, app.id, {
        clientRequestId: `th-mini-app-open-${Crypto.randomUUID()}`,
        expectedRevision: app.revision,
        frontendDigest,
      });
      if (current !== generation.current || signal.aborted) {
        await runtime.api.thMiniApps.releaseOpening(instanceId, app.id, lease.leaseId).catch(() => undefined);
        return;
      }
      leaseId.current = lease.leaseId;
      leaseTimer.current = setInterval(() => {
        if (signal.aborted || !leaseId.current) return;
        void runtime.api!.thMiniApps.renewOpening(instanceId, app.id, leaseId.current).catch(() => undefined);
      }, LEASE_RENEW_INTERVAL_MS);

      const token = `${Crypto.randomUUID()}${Crypto.randomUUID()}`;
      let bridgeCapabilities = { invoke: false, cancel: false, catalog: false };
      let frontendTools: string[] = [];
      let backendCatalog: ThMiniAppBackendStatus = { available: false, methods: [], capabilities: [] };
      try {
        const session = await runtime.api.thMiniApps.createBridgeSession(instanceId, app.id, {
          viewId: `th-mini-app-view-${Crypto.randomUUID()}`,
          expectedRevision: app.revision,
          frontendDigest,
        });
        if (current !== generation.current || signal.aborted) {
          await runtime.api.thMiniApps.closeBridgeSession(instanceId, app.id, session.id).catch(() => undefined);
          return;
        }
        bridgeSessionId.current = session.id;
        bridgeCapabilities = session.bridge;
        frontendTools = session.frontendTools ?? [];
        backendCatalog = session.backend;
        const api = runtime.api;
        const active = () => current === generation.current && !signal.aborted && isFocused.current && AppState.currentState === 'active';
        const aiSession: ThMiniAppSessionHost | undefined = controlPlaneId && sessionId ? {
          id: sessionId,
          current: () => mobileAiSessionStore.sessionSummary(controlPlaneId, instanceId, sessionId),
          subscribe: listener => mobileAiSessionStore.subscribeSession(controlPlaneId, instanceId, sessionId, listener),
          async setInput(edit) {
            if (!active() || !lastTouch.current || Date.now() - lastTouch.current > 5000) return false;
            lastTouch.current = 0;
            const applied = await mobileSessionInputs.write([controlPlaneId, instanceId, sessionId], edit);
            if (applied && edit.focus && active() && router.canGoBack()) router.back();
            return applied === true;
          },
          confirm: ({ text, mode }, abort) => new Promise(resolve => {
            if (!active() || abort.aborted) return resolve(false);
            const target = mobileAiSessionStore.sessionSummary(controlPlaneId, instanceId, sessionId);
            const cancel = () => finish(false);
            const finish = (allow: boolean) => {
              abort.removeEventListener('abort', cancel);
              subscription.remove();
              resolve(allow && active());
            };
            const subscription = AppState.addEventListener('change', state => { if (state === 'background') cancel(); });
            abort.addEventListener('abort', cancel, { once: true });
            Alert.alert(t('thMiniApps.sendTitle', { name: lease.app.name }), `${target?.title || ''} · ${sessionId} · ${t(`thMiniApps.send.${mode}`)}\n\n${text}`, [
              { text: t('common.cancel'), style: 'cancel', onPress: cancel },
              { text: t('thMiniApps.sendOnce'), onPress: () => finish(true) },
            ], { cancelable: true, onDismiss: cancel });
          }),
          send: ({ text, mode }) => api.aiSessions.sendMessage(instanceId, sessionId, { message: text, mode, clientRequestId: Crypto.randomUUID() }),
        } : undefined;
        bridgeHost.current = createThMiniAppBridgeHost({
          aiSession,
          hostPermissions: session.hostPermissions,
          expiresAt: session.expiresAt,
          onSessionStateScript: script => {
            if (current === generation.current && !signal.aborted) webView.current?.injectJavaScript(script);
          },
          instanceId,
          appId: app.id,
          appName: lease.app.name,
          sessionId: session.id,
          token,
          capabilities: session.bridge,
          api: runtime.api.thMiniApps,
        });
      } catch {
        // Apps without Bridge access still render. Any attempted call remains denied.
      }

      const frontend = await materializeThMiniAppFrontend({
        api: runtime.api.thMiniApps,
        appId: app.id,
        expectedRef: { kind: frontendKind, digest: frontendDigest, sizeBytes: frontendSizeBytes, fileCount: frontendFileCount },
        instanceId,
        revision: app.revision,
        signal,
      });
      const html = await readThMiniAppEntry(frontend);
      if (current !== generation.current || signal.aborted) return;
      setReadAccessUri(frontend.directory.uri);
      setBaseUrl(frontend.baseUrl);
      const identity = { id: lease.app.id, name: lease.app.name, revision: lease.app.revision };
      const script = bridgeHost.current
        ? createThMiniAppWebViewBootstrapScript(backendCatalog, bridgeCapabilities, token, frontendTools, identity)
        : createThMiniAppStandaloneBootstrapScript(identity);
      setDocument(createThMiniAppHostDocument(html, script));
    } catch (cause) {
      if (current !== generation.current || signal.aborted) return;
      setError(cause instanceof Error ? cause.message : String(cause));
      setLoading(false);
      await closeBridgeSession();
      await releaseLease();
    }
  }, [app.id, app.revision, closeBridgeSession, controlPlaneId, frontendDigest, frontendFileCount, frontendKind, frontendSizeBytes, instanceId, releaseLease, runtime.api, sessionId, t]);

  useEffect(() => {
    let cancelled = false;
    queueMicrotask(() => {
      if (!cancelled) void load();
    });
    return () => {
      cancelled = true;
      generation.current += 1;
      controller.current?.abort();
      if (leaseTimer.current) clearInterval(leaseTimer.current);
      leaseTimer.current = undefined;
      void closeBridgeSession();
      void releaseLease();
    };
  }, [closeBridgeSession, load, releaseLease]);

  const handleBridgeMessage = useCallback(async (data: string) => {
    if (!bridgeHost.current) return;
    let message: unknown;
    try { message = JSON.parse(data); } catch { return; }
    const host = bridgeHost.current;
    const response = await host.handleMessage(message);
    if (response && bridgeHost.current === host) webView.current?.injectJavaScript(createThMiniAppWebViewResponseScript(response));
  }, []);

  return <SafeAreaView edges={['left', 'right']} style={[styles.safeArea, { backgroundColor: colors.background }]}>
    {document && !error ? <WebView
      ref={webView}
      onTouchStart={() => { lastTouch.current = Date.now(); }}
      allowFileAccess
      allowFileAccessFromFileURLs={false}
      allowingReadAccessToURL={readAccessUri}
      allowUniversalAccessFromFileURLs={false}
      allowsBackForwardNavigationGestures={false}
      allowsLinkPreview={false}
      bounces={false}
      cacheEnabled={false}
      cacheMode="LOAD_NO_CACHE"
      contentInsetAdjustmentBehavior="never"
      dataDetectorTypes="none"
      domStorageEnabled
      incognito
      javaScriptCanOpenWindowsAutomatically={false}
      javaScriptEnabled
      mixedContentMode="never"
      onContentProcessDidTerminate={() => { void load(); }}
      onError={({ nativeEvent }) => {
        setError(nativeEvent.description || t('thMiniApps.openFailed'));
        setLoading(false);
      }}
      onLoadEnd={() => setLoading(false)}
      onMessage={({ nativeEvent }) => { void handleBridgeMessage(nativeEvent.data); }}
      onShouldStartLoadWithRequest={({ url }) => thMiniAppNavigationAllowed(url, readAccessUri)}
      originWhitelist={['file://*', 'about:blank']}
      setSupportMultipleWindows={false}
      sharedCookiesEnabled={false}
      source={{ html: document, baseUrl }}
      style={[styles.webView, { backgroundColor: colors.background }]}
      testID="th-mini-app-webview"
      thirdPartyCookiesEnabled={false}
    /> : <View accessibilityLiveRegion="polite" style={styles.state}>
      {error ? <Icon color={colors.error} name="alert-circle-outline" size={28} /> : <ActivityIndicator color={colors.primary} />}
      <Text style={[styles.title, { color: colors.text }]}>{error ? t('thMiniApps.openFailed') : t('thMiniApps.opening')}</Text>
      {error ? <Text style={[styles.detail, { color: colors.textMuted }]}>{error}</Text> : null}
      {error ? <View style={styles.actions}>
        <Pressable accessibilityRole="button" onPress={() => { void load(); }} style={({ pressed }) => [styles.action, { borderColor: colors.border }, pressed && styles.pressed]}><Text style={[styles.actionText, { color: colors.primary }]}>{t('common.retry')}</Text></Pressable>
      </View> : null}
    </View>}
    {loading && document && !error ? <View pointerEvents="none" style={[styles.overlay, { backgroundColor: colors.background }]}><ActivityIndicator color={colors.primary} /><Text style={[styles.title, { color: colors.text }]}>{t('thMiniApps.opening')}</Text></View> : null}
  </SafeAreaView>;
}

const styles = StyleSheet.create({
  safeArea: { flex: 1 },
  webView: { flex: 1 },
  state: { alignItems: 'center', flex: 1, gap: 10, justifyContent: 'center', padding: 24 },
  title: { fontSize: 16, fontWeight: '500', lineHeight: 22, textAlign: 'center' },
  detail: { fontSize: 13, lineHeight: 19, maxWidth: 440, textAlign: 'center' },
  actions: { flexDirection: 'row', gap: 10, marginTop: 4 },
  action: { alignItems: 'center', borderRadius: 10, borderWidth: StyleSheet.hairlineWidth, justifyContent: 'center', minHeight: 40, minWidth: 88, paddingHorizontal: 14 },
  actionText: { fontSize: 15, fontWeight: '500' },
  overlay: { alignItems: 'center', bottom: 0, gap: 10, justifyContent: 'center', left: 0, position: 'absolute', right: 0, top: 0 },
  pressed: { opacity: 0.65 },
});

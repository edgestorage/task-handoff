import { useCallback, useEffect, useRef, useState } from 'react';
import * as Crypto from 'expo-crypto';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { WebView } from 'react-native-webview';
import {
  createMiniAppBridgeHost,
  createMiniAppWebViewBootstrapScript,
  createMiniAppWebViewResponseScript,
} from '@task-handoff/control-plane-client';
import type { MiniAppBackendStatus, MiniAppRecord } from '@task-handoff/protocol/mini-apps';

import { Icon } from '../components/Icon';
import { useMobileTheme } from '../components/theme';
import { useMobileControlPlaneRuntime } from '../control-plane/use-mobile-control-plane-runtime';
import { useI18n } from '../i18n';
import {
  createMiniAppHostDocument,
  materializeMiniAppFrontend,
  miniAppNavigationAllowed,
  readMiniAppEntry,
} from './frontend-package';

const LEASE_RENEW_INTERVAL_MS = 60_000;

export function MiniAppRenderer({ app, instanceId, onCancel }: { app: MiniAppRecord; instanceId: string; onCancel(): void }) {
  const runtime = useMobileControlPlaneRuntime();
  const { colors } = useMobileTheme();
  const { t } = useI18n();
  const webView = useRef<WebView>(null);
  const [document, setDocument] = useState('');
  const [baseUrl, setBaseUrl] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const generation = useRef(0);
  const directoryUri = useRef('');
  const leaseId = useRef('');
  const leaseTimer = useRef<ReturnType<typeof setInterval> | undefined>(undefined);
  const bridgeSessionId = useRef('');
  const bridgeHost = useRef<ReturnType<typeof createMiniAppBridgeHost> | undefined>(undefined);
  const controller = useRef<AbortController | undefined>(undefined);

  const releaseLease = useCallback(async (current = leaseId.current) => {
    if (leaseId.current === current) leaseId.current = '';
    if (!current || !runtime.api) return;
    await runtime.api.miniApps.releaseOpening(instanceId, app.id, current).catch(() => undefined);
  }, [app.id, instanceId, runtime.api]);

  const closeBridgeSession = useCallback(async (current = bridgeSessionId.current) => {
    if (bridgeSessionId.current === current) {
      bridgeSessionId.current = '';
      bridgeHost.current = undefined;
    }
    if (!current || !runtime.api) return;
    await runtime.api.miniApps.closeBridgeSession(instanceId, app.id, current).catch(() => undefined);
  }, [app.id, instanceId, runtime.api]);

  const load = useCallback(async () => {
    if (!runtime.api) {
      setError(t('miniApps.noControlPlane'));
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
      const lease = await runtime.api.miniApps.acquireOpening(instanceId, app.id, {
        clientRequestId: `mini-app-open-${Crypto.randomUUID()}`,
        expectedRevision: app.revision,
        frontendDigest: app.frontend.digest,
      });
      if (current !== generation.current || signal.aborted) {
        await runtime.api.miniApps.releaseOpening(instanceId, app.id, lease.leaseId).catch(() => undefined);
        return;
      }
      leaseId.current = lease.leaseId;
      leaseTimer.current = setInterval(() => {
        if (signal.aborted || !leaseId.current) return;
        void runtime.api!.miniApps.renewOpening(instanceId, app.id, leaseId.current).catch(() => undefined);
      }, LEASE_RENEW_INTERVAL_MS);

      const token = `${Crypto.randomUUID()}${Crypto.randomUUID()}`;
      let bridgeCapabilities = { invoke: false, cancel: false, catalog: false };
      let backendCatalog: MiniAppBackendStatus = { available: false, methods: [], capabilities: [] };
      try {
        const session = await runtime.api.miniApps.createBridgeSession(instanceId, app.id, {
          viewId: `mini-app-view-${Crypto.randomUUID()}`,
          expectedRevision: app.revision,
          frontendDigest: app.frontend.digest,
        });
        if (current !== generation.current || signal.aborted) {
          await runtime.api.miniApps.closeBridgeSession(instanceId, app.id, session.id).catch(() => undefined);
          return;
        }
        bridgeSessionId.current = session.id;
        bridgeCapabilities = session.bridge;
        backendCatalog = session.backend;
        bridgeHost.current = createMiniAppBridgeHost({
          instanceId,
          appId: app.id,
          sessionId: session.id,
          token,
          capabilities: session.bridge,
          api: runtime.api.miniApps,
        });
      } catch {
        // Apps without Bridge access still render. Any attempted call remains denied.
      }

      const frontend = await materializeMiniAppFrontend({
        api: runtime.api.miniApps,
        appId: app.id,
        expectedRef: app.frontend,
        instanceId,
        revision: app.revision,
        signal,
      });
      const html = await readMiniAppEntry(frontend);
      if (current !== generation.current || signal.aborted) return;
      directoryUri.current = frontend.directory.uri;
      setBaseUrl(frontend.baseUrl);
      setDocument(createMiniAppHostDocument(html, createMiniAppWebViewBootstrapScript(backendCatalog, bridgeCapabilities, token)));
    } catch (cause) {
      if (current !== generation.current || signal.aborted) return;
      setError(cause instanceof Error ? cause.message : String(cause));
      setLoading(false);
      await closeBridgeSession();
      await releaseLease();
    }
  }, [app.frontend, app.id, app.revision, closeBridgeSession, instanceId, releaseLease, runtime.api, t]);

  useEffect(() => {
    void load();
    return () => {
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
    const response = await bridgeHost.current.handleMessage(message);
    if (response) webView.current?.injectJavaScript(createMiniAppWebViewResponseScript(response));
  }, []);

  return <SafeAreaView edges={['bottom', 'left', 'right']} style={[styles.safeArea, { backgroundColor: colors.background }]}>
    {document && !error ? <WebView
      ref={webView}
      allowFileAccess
      allowFileAccessFromFileURLs={false}
      allowingReadAccessToURL={directoryUri.current}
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
        setError(nativeEvent.description || t('miniApps.openFailed'));
        setLoading(false);
      }}
      onLoadEnd={() => setLoading(false)}
      onMessage={({ nativeEvent }) => { void handleBridgeMessage(nativeEvent.data); }}
      onShouldStartLoadWithRequest={({ url }) => miniAppNavigationAllowed(url, directoryUri.current)}
      originWhitelist={['file://*', 'about:blank']}
      setSupportMultipleWindows={false}
      sharedCookiesEnabled={false}
      source={{ html: document, baseUrl }}
      style={[styles.webView, { backgroundColor: colors.background }]}
      testID="mini-app-webview"
      thirdPartyCookiesEnabled={false}
    /> : <View accessibilityLiveRegion="polite" style={styles.state}>
      {error ? <Icon color={colors.error} name="alert-circle-outline" size={28} /> : <ActivityIndicator color={colors.primary} />}
      <Text style={[styles.title, { color: colors.text }]}>{error ? t('miniApps.openFailed') : t('miniApps.opening')}</Text>
      {error ? <Text style={[styles.detail, { color: colors.textMuted }]}>{error}</Text> : null}
      <View style={styles.actions}>
        {error ? <Pressable accessibilityRole="button" onPress={() => { void load(); }} style={({ pressed }) => [styles.action, { borderColor: colors.border }, pressed && styles.pressed]}><Text style={[styles.actionText, { color: colors.primary }]}>{t('common.retry')}</Text></Pressable> : null}
        <Pressable accessibilityRole="button" onPress={onCancel} style={({ pressed }) => [styles.action, { borderColor: colors.border }, pressed && styles.pressed]}><Text style={[styles.actionText, { color: colors.textMuted }]}>{t('common.cancel')}</Text></Pressable>
      </View>
    </View>}
    {loading && document && !error ? <View pointerEvents="none" style={[styles.overlay, { backgroundColor: colors.background }]}><ActivityIndicator color={colors.primary} /><Text style={[styles.title, { color: colors.text }]}>{t('miniApps.opening')}</Text></View> : null}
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

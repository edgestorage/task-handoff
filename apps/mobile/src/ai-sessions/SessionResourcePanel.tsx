import { useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { RECENT_TH_MINI_APP_LIMIT, type ControlPlaneInstanceResourceEntry } from '@task-handoff/control-plane-client';
import { directoryFileCapabilities, directoryRemoteDesktopCapabilities } from '@task-handoff/protocol/control-plane-directory';

import { AppSessionDetailScreen } from '../app-sessions/AppSessionDetailScreen';
import { appLaunchIcon } from '../app-sessions/app-launch-icon';
import { useActiveAppSessions } from '../app-sessions/use-active-app-sessions';
import { mobileAppSessionStore } from '../app-sessions/store';
import { BrowserTabScreen } from '../browser/BrowserTabScreen';
import { mobileBrowserController } from '../browser/controller';
import { openEmbeddedWebBrowserLink } from '../browser/link-opener';
import { mobileBrowserTabStore } from '../browser/store';
import { EmptyState } from '../components/EmptyState';
import { Icon, type IconName } from '../components/Icon';
import { MenuView, type MenuAction } from '../components/MenuView';
import { useMobileTheme } from '../components/theme';
import { mobileBrowserCapability } from '../control-plane/browser-context';
import { useMobileControlPlaneRuntime } from '../control-plane/use-mobile-control-plane-runtime';
import { useI18n } from '../i18n';
import { RepositoryResourceView } from '../repository/RepositoryResourceView';
import { mobileThMiniAppsAvailable, openThMiniApp, openThMiniAppCatalog } from '../th-mini-apps/launch';
import { useInstanceThMiniApps } from '../th-mini-apps/use-instance-th-mini-apps';
import type { RepositoryComposer } from './SessionWorkspace';
import { ResourceDockContext } from './SessionResourceDock';
import { mobileResourceWorkspaceStore, openRepositoryFileResource, openSessionResource, removeSessionResource, sessionResourceKey, type SessionResource } from './resource-workspace-model';

export function SessionResourcePanel({ contextKey, controlPlaneId, expanded, instance, instanceId, onCompose, onFractionChange, onOpenRemoteDesktop, session, sessionId, syncReady }: {
  onCompose?: RepositoryComposer;
  contextKey: string;
  controlPlaneId: string;
  expanded: boolean;
  instance?: ControlPlaneInstanceResourceEntry;
  instanceId: string;
  onFractionChange(value: number): void;
  onOpenRemoteDesktop?(): void;
  session?: { cwd?: string; cwdFolderId?: string };
  sessionId: string;
  syncReady: boolean;
}) {
  const runtime = useMobileControlPlaneRuntime();
  const dock = useContext(ResourceDockContext);
  const appSessions = useActiveAppSessions();
  const { colors } = useMobileTheme();
  const { t } = useI18n();
  const state = useSyncExternalStore(
    useCallback((listener) => mobileResourceWorkspaceStore.subscribe(contextKey, listener), [contextKey]),
    useCallback(() => mobileResourceWorkspaceStore.snapshot(contextKey), [contextKey]),
  );
  const browsers = useSyncExternalStore(mobileBrowserTabStore.subscribe, mobileBrowserTabStore.snapshot, mobileBrowserTabStore.snapshot);
  const [browserSupport, setBrowserSupport] = useState<{ key: string; supported: boolean }>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [actionTokens, setActionTokens] = useState<Record<string, number>>({});
  const currentContext = useRef(contextKey);
  useLayoutEffect(() => {
    currentContext.current = contextKey;
    return () => { currentContext.current = ''; };
  }, [contextKey]);
  const ready = Boolean(syncReady && runtime.api && instance?.ready && instance.connectionStatus === 'online');
  const instanceCapabilities = instance?.capabilities;
  const miniAppsAvailable = mobileThMiniAppsAvailable(instanceCapabilities);
  const miniApps = useInstanceThMiniApps(instanceId, `resources:${sessionId}`, miniAppsAvailable && expanded && ready);
  const recentApps = miniApps.activeApps.slice(0, RECENT_TH_MINI_APP_LIMIT);
  const remoteDesktopAvailable = directoryRemoteDesktopCapabilities(instanceCapabilities)?.available !== false;
  const apps = appSessions.controlPlaneId === controlPlaneId ? appSessions.state.snapshot?.instances.find((item) => item.instanceId === instanceId)?.appSessions.sessions || [] : [];
  const tabs = browsers.tabs.filter((tab) => tab.controlPlaneId === controlPlaneId && tab.instanceId === instanceId);
  const canBrowse = browserSupport?.key === contextKey && browserSupport.supported;
  useEffect(() => {
    let live = true;
    if (!runtime.profile) return;
    void mobileBrowserCapability(runtime.profile, instance?.capabilities).then((capability) => {
      if (live) setBrowserSupport({ key: contextKey, supported: capability.supported });
    }).catch(() => { if (live) setBrowserSupport({ key: contextKey, supported: false }); });
    return () => { live = false; };
  }, [contextKey, instance?.capabilities, runtime.profile]);
  const open = useCallback((resource: SessionResource) => {
    mobileResourceWorkspaceStore.update(contextKey, openSessionResource(mobileResourceWorkspaceStore.snapshot(contextKey), resource));
  }, [contextKey]);
  const remove = useCallback((key: string) => {
    mobileResourceWorkspaceStore.update(contextKey, removeSessionResource(mobileResourceWorkspaceStore.snapshot(contextKey), key));
  }, [contextKey]);
  const openRepositoryFile = useCallback((href: string, basePath?: string) => {
    mobileResourceWorkspaceStore.update(contextKey, openRepositoryFileResource(mobileResourceWorkspaceStore.snapshot(contextKey), href, basePath));
  }, [contextKey]);
  const openFiles = useCallback(() => {
    open({ kind: 'repository', page: 'files' });
  }, [open]);
  const openBuiltinBrowser = useCallback(async (url: string) => {
    try {
      const target = await openEmbeddedWebBrowserLink({
        api: runtime.api,
        capabilities: instanceCapabilities,
        instanceId,
        profile: runtime.profile,
        url,
      });
      if (target.kind === 'tab') open({ kind: 'browser', tabId: target.tabId });
    } catch {
      setError(t('sessionResources.launchFailed'));
    }
  }, [instanceCapabilities, instanceId, open, runtime.api, runtime.profile, t]);
  const active = state.resources.find((item) => sessionResourceKey(item) === state.activeKey);
  const activeKey = active ? sessionResourceKey(active) : undefined;
  const activeMenuActions: MenuAction[] = active ? [
    ...(active.kind === 'repository'
      ? [{ id: 'refresh', title: t('sessionResources.refresh'), image: 'arrow.clockwise' as const }]
      : active.kind === 'browser'
        ? [{ id: 'reload', title: t('browser.reload'), image: 'arrow.clockwise' as const, attributes: { disabled: !ready } }]
        : []),
    { id: 'close-tab', title: t('sessionResources.closeTab'), image: 'xmark.circle' as const, attributes: { destructive: true } },
  ] : [];
  const runActiveMenuAction = (id: string) => {
    if (!activeKey) return;
    if (id === 'refresh' || id === 'reload') {
      setActionTokens((current) => ({ ...current, [activeKey]: (current[activeKey] ?? 0) + 1 }));
    } else if (id === 'close-tab') {
      remove(activeKey);
    }
  };
  const selectedBrowser = active?.kind === 'browser' ? active : state.resources.find((item) => item.kind === 'browser');
  const [retainedBrowser, setRetainedBrowser] = useState<Extract<SessionResource, { kind: 'browser' }>>();
  const browser = selectedBrowser || retainedBrowser;
  useEffect(() => {
    if (!selectedBrowser) return;
    // Retain the native browser host after its local workspace tab is removed.
    const frame = requestAnimationFrame(() => setRetainedBrowser(selectedBrowser));
    return () => cancelAnimationFrame(frame);
  }, [selectedBrowser]);
  const target = useMemo(() => ({ instanceId, sessionKind: 'ai-session' as const, sessionId }), [instanceId, sessionId]);
  const title = (resource: SessionResource) => resource.kind === 'repository' ? t(`sessionResources.${resource.page}`)
    : resource.kind === 'app-session' ? apps.find((app) => app.id === resource.sessionId)?.title || apps.find((app) => app.id === resource.sessionId)?.appId || t('nav.appSessions')
      : tabs.find((tab) => tab.id === resource.tabId)?.title || t('browser.browser');
  const icon = (resource: SessionResource): IconName => resource.kind === 'repository' ? (resource.page === 'files' ? 'folder-outline' : resource.page === 'changes' ? 'git-compare-outline' : 'git-branch-outline')
    : resource.kind === 'browser' ? 'globe-outline' : appLaunchIcon(apps.find((app) => app.id === resource.sessionId)?.appId);
  const launch = async (appId?: string) => {
    if (!ready || !runtime.api || !runtime.profile || busy || (!appId && !canBrowse) || (appId && !session?.cwd)) return;
    const startedContext = contextKey;
    setBusy(true);
    setError('');
    try {
      if (appId) {
        const result = await runtime.api.appSessions.launch(instanceId, { appId, cwd: session!.cwd });
        mobileAppSessionStore.upsertSession(controlPlaneId, instanceId, result);
        if (currentContext.current === startedContext) open({ kind: 'app-session', sessionId: result.id });
      } else {
        const result = await mobileBrowserController.create({ api: runtime.api, profile: runtime.profile, instanceId });
        if (currentContext.current === startedContext) open({ kind: 'browser', tabId: result.id });
      }
    } catch {
      if (currentContext.current === startedContext) setError(t('sessionResources.launchFailed'));
    } finally {
      if (currentContext.current === startedContext) setBusy(false);
    }
  };
  const menuActions: MenuAction[] = [
    { id: 'repository', title: t('sessionResources.repository'), subactions: [
      { id: 'files', title: t('sessionResources.files'), image: 'folder', attributes: { disabled: !ready || !session?.cwd } },
      { id: 'changes', title: t('sessionResources.changes'), image: 'doc.text.magnifyingglass', attributes: { disabled: !ready || !session?.cwd } },
      { id: 'worktrees', title: t('sessionResources.worktrees'), image: 'arrow.triangle.branch', attributes: { disabled: !ready || !session?.cwd } },
    ] },
    { id: 'apps', title: t('sessionResources.instanceApps'), subactions: [
      ...(instance?.availableApps || []).map<MenuAction>((app) => ({ id: `launch:${app.id}`, title: app.name, image: 'plus.app', attributes: { disabled: !ready || !session?.cwd || busy } })),
      ...apps.map<MenuAction>((app) => ({ id: `app:${app.id}`, title: app.title || app.appId || app.id, image: 'rectangle.on.rectangle' })),
      ...(!instance?.availableApps.length && !apps.length ? [{ id: 'no-apps', title: t('appSessions.noApps'), attributes: { disabled: true } }] : []),
    ] },
    ...(miniAppsAvailable ? [{
      id: 'mini-apps', title: t('thMiniApps.title'), image: 'square.grid.2x2', attributes: { disabled: !ready },
      subactions: [
        ...recentApps.map<MenuAction>((app) => ({ id: `mini-app:${app.id}`, title: app.name, image: 'square.grid.2x2' })),
        { id: 'mini-app-catalog', title: t('thMiniApps.all'), image: 'square.grid.3x3' },
      ],
    } satisfies MenuAction] : []),
    { id: 'browser', title: t('browser.browser'), subactions: [
      { id: 'new-browser', title: t('browser.new'), image: 'plus', attributes: { disabled: !ready || !canBrowse || busy } },
      ...tabs.map<MenuAction>((tab) => ({ id: `browser:${tab.id}`, title: tab.title || tab.currentUrl || t('browser.browser'), image: 'globe' })),
    ] },
    ...(remoteDesktopAvailable && onOpenRemoteDesktop ? [{
      id: 'remote-desktop',
      title: t('remoteDesktop.open'),
      image: 'display',
      attributes: { disabled: !ready },
    } satisfies MenuAction] : []),
  ];
  const handleMenu = (id: string) => {
    if (id === 'files' || id === 'changes' || id === 'worktrees') open({ kind: 'repository', page: id });
    else if (id.startsWith('launch:')) void launch(id.slice(7));
    else if (id.startsWith('app:')) open({ kind: 'app-session', sessionId: id.slice(4) });
    else if (miniAppsAvailable && ready && id === 'mini-app-catalog') openThMiniAppCatalog(instanceId);
    else if (id.startsWith('mini-app:')) {
      const target = recentApps.find((app) => `mini-app:${app.id}` === id);
      if (target) openThMiniApp(instanceId, target.id, { controlPlaneId, sessionId });
    }
    else if (id.startsWith('browser:')) open({ kind: 'browser', tabId: id.slice(8) });
    else if (id === 'new-browser') void launch();
    else if (id === 'remote-desktop') onOpenRemoteDesktop?.();
  };
  const tabScroll = useRef<ScrollView>(null);
  const tabPositions = useRef(new Map<string, { x: number; width: number }>());
  const viewportWidth = useRef(0);
  const scrollOffset = useRef(0);
  const revealTab = useCallback(() => {
    const position = state.activeKey ? tabPositions.current.get(state.activeKey) : undefined;
    if (!position || !viewportWidth.current) return;
    const right = position.x + position.width;
    if (position.x < scrollOffset.current) tabScroll.current?.scrollTo({ x: position.x, animated: true });
    else if (right > scrollOffset.current + viewportWidth.current) tabScroll.current?.scrollTo({ x: right - viewportWidth.current, animated: true });
  }, [state.activeKey]);
  useLayoutEffect(revealTab, [expanded, revealTab]);
  const actionButton = (label: string, name: IconName, onPress?: () => void) => <Pressable accessibilityRole="button" accessibilityLabel={label} onPress={onPress} style={({ pressed }) => [styles.button, pressed && styles.pressed]}><Icon color={colors.primary} name={name} /></Pressable>;
  return <View style={styles.root}>
    <View style={[styles.header, { backgroundColor: colors.surface }]} testID="session-resource-header">
      {state.resources.length ? <ScrollView horizontal ref={tabScroll} showsHorizontalScrollIndicator={false} style={styles.tabs}
        onLayout={(event) => { viewportWidth.current = event.nativeEvent.layout.width; revealTab(); }}
        onScroll={(event) => { scrollOffset.current = event.nativeEvent.contentOffset.x; }} scrollEventThrottle={16}
        onContentSizeChange={revealTab}>
        <View accessibilityRole="tablist" style={styles.tabRow}>
          {state.resources.map((resource) => {
            const key = sessionResourceKey(resource);
            const selected = key === state.activeKey;
            return <Pressable key={key} accessibilityRole="tab" accessibilityState={{ selected }} accessibilityLabel={title(resource)} onPress={() => open(resource)}
              onLayout={(event) => { tabPositions.current.set(key, event.nativeEvent.layout); revealTab(); }}
              style={({ pressed }) => [styles.tab, pressed && styles.pressed]}>
              <View style={[styles.tabPill, { backgroundColor: selected ? colors.surfaceHover : 'transparent' }]}>
                <Icon name={icon(resource)} size={16} color={selected ? colors.primary : colors.textMuted} />
                <Text numberOfLines={1} style={[styles.tabText, { color: selected ? colors.text : colors.textMuted }]}>{title(resource)}</Text>
              </View>
            </Pressable>;
          })}
        </View>
      </ScrollView> : <View style={styles.tabs} />}
      {dock?.mode === 'minimized' ? actionButton(t('sessionResources.restoreDock'), 'chatbubble-outline', () => dock.setMode('composer')) : null}
      <MenuView actions={menuActions} onPressAction={({ nativeEvent }) => handleMenu(nativeEvent.event)} title={t('sessionResources.add')}>
        {actionButton(t('sessionResources.add'), 'add')}
      </MenuView>
      {active ? <MenuView actions={activeMenuActions} onPressAction={({ nativeEvent }) => runActiveMenuAction(nativeEvent.event)} title={t('sessionResources.options')}>
        {actionButton(t('sessionResources.options'), 'ellipsis-horizontal')}
      </MenuView> : null}
    </View>
    {busy ? <ActivityIndicator style={styles.busy} /> : null}
    {error ? <Text accessibilityLiveRegion="polite" style={[styles.error, { color: colors.error, backgroundColor: colors.errorSoft }]}>{error}</Text> : null}
    <View style={styles.content}>
      {!state.resources.length ? <ScrollView contentContainerStyle={styles.emptyContent}>
        <EmptyState icon="albums-outline" message={t('sessionResources.empty')} />
        <Text style={[styles.hint, { color: colors.textMuted }]}>{t('sessionResources.emptyHint')}</Text>
        {(['files', 'changes', 'worktrees'] as const).map((page) => <Pressable key={page} accessibilityRole="button" disabled={!ready || !session?.cwd} onPress={() => open({ kind: 'repository', page })} style={[styles.quickAction, { borderColor: colors.border }]}><Icon color={colors.primary} name={page === 'files' ? 'folder-outline' : page === 'changes' ? 'git-compare-outline' : 'git-branch-outline'} /><Text style={[styles.quickLabel, { color: colors.text }]}>{t(`sessionResources.${page}`)}</Text></Pressable>)}
        {!ready ? <Text style={[styles.hint, { color: colors.textMuted }]}>{t('sessionResources.unavailable')}</Text> : null}
      </ScrollView> : null}
      {state.resources.filter((resource) => resource.kind !== 'browser').map((resource) => {
        const key = sessionResourceKey(resource);
        const visible = expanded && state.activeKey === key;
        return <View key={key} accessibilityElementsHidden={!visible} importantForAccessibility={visible ? 'auto' : 'no-hide-descendants'} pointerEvents={visible ? 'auto' : 'none'} style={[styles.layer, !visible && styles.hidden]}>
          {resource.kind === 'repository' ? <RepositoryResourceView
            key={`${contextKey}:${session?.cwd || ''}:${session?.cwdFolderId || ''}:${resource.page}`}
            active={visible} client={runtime.api} cwdFolderId={session?.cwdFolderId} fileRequest={resource.fileRequest}
            onOpenBuiltinBrowser={openBuiltinBrowser} onOpenFile={openRepositoryFile} onOpenFiles={openFiles}
            {...directoryFileCapabilities(instanceCapabilities)}
            onCompose={onCompose}
            page={resource.page} ready={ready} refreshToken={actionTokens[key] ?? 0} runtimeRoot={session?.cwd}
            target={target} workspaceIdentity={JSON.stringify([contextKey, session?.cwd || '', session?.cwdFolderId || ''])}
          /> : apps.some((app) => app.id === resource.sessionId) ? <AppSessionDetailScreen resource active={visible && ready} instanceId={instanceId} sessionId={resource.sessionId} onClosed={() => remove(key)} />
            : <EmptyState icon="alert-circle-outline" message={t('sessionResources.unavailable')} />}
        </View>;
      })}
      {browser?.kind === 'browser' ? <View accessibilityElementsHidden={!expanded || active?.kind !== 'browser'} importantForAccessibility={expanded && active?.kind === 'browser' ? 'auto' : 'no-hide-descendants'} pointerEvents={expanded && active?.kind === 'browser' ? 'auto' : 'none'} style={[styles.layer, (!expanded || active?.kind !== 'browser') && styles.hidden]}>
        {tabs.some((tab) => tab.id === browser.tabId) && canBrowse ? <BrowserTabScreen resource active={ready} pane instanceId={instanceId} browserTabId={browser.tabId}
          reloadToken={actionTokens[sessionResourceKey(browser)] ?? 0}
          onSelectTab={(tab) => {
            const current = mobileResourceWorkspaceStore.snapshot(contextKey);
            const next = openSessionResource(current, { kind: 'browser', tabId: tab.id });
            mobileResourceWorkspaceStore.update(contextKey, active?.kind === 'browser' ? next : { ...next, activeKey: current.activeKey });
          }} onClosed={() => remove(sessionResourceKey(browser))} /> : <EmptyState icon="alert-circle-outline" message={t('sessionResources.unavailable')} />}
      </View> : null}
    </View>
  </View>;
}

const styles = StyleSheet.create({
  root: { flex: 1, minWidth: 0 }, header: { alignItems: 'center', flexDirection: 'row', gap: 4, minHeight: 48, paddingHorizontal: 8 },
  button: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' }, tabs: { flex: 1, minWidth: 0 }, tabRow: { alignItems: 'center', flexDirection: 'row', gap: 4 },
  tab: { justifyContent: 'center', minHeight: 44, minWidth: 44, maxWidth: 180, paddingVertical: 5 },
  tabPill: { alignItems: 'center', borderRadius: 999, flexDirection: 'row', gap: 7, minHeight: 34, paddingHorizontal: 12, paddingVertical: 6 },
  tabText: { flexShrink: 1, fontSize: 14, fontWeight: '500', lineHeight: 20 },
  content: { flex: 1, minHeight: 0 }, layer: { position: 'absolute', top: 0, bottom: 0, left: 0, right: 0 }, hidden: { opacity: 0 },
  emptyContent: { flexGrow: 1, justifyContent: 'center', padding: 20, gap: 12 }, hint: { fontSize: 13, lineHeight: 19, textAlign: 'center' },
  quickAction: { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 48, borderRadius: 10, borderWidth: StyleSheet.hairlineWidth, paddingHorizontal: 14 }, quickLabel: { fontSize: 15 },
  error: { fontSize: 13, lineHeight: 18, paddingHorizontal: 12, paddingVertical: 8 }, busy: { padding: 8 }, pressed: { opacity: 0.6 },
});

import { diagnosticAppContext, diagnosticLog, initializeDiagnosticLogs, installFatalErrorDiagnosticHandler, setDiagnosticAppPhase, setDiagnosticRoute } from '../src/observability/diagnostic-logs';
import { DarkTheme, DefaultTheme, SplashScreen, Stack, ThemeProvider, usePathname } from 'expo-router';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { StatusBar } from 'expo-status-bar';
import { useEffect, useMemo } from 'react';
import { MobileThemeProvider, useMobileTheme } from '../src/components/theme';
import { iosSessionHeaderOptions, iosTransparentHeaderOptions } from '../src/components/navigation-header';
import { ActiveAiSessionsProvider } from '../src/ai-sessions/use-active-sessions';
import { ActiveAppSessionsProvider } from '../src/app-sessions/use-active-app-sessions';
import { MobileApprovalCenterLayout } from '../src/approval-center/MobileApprovalCenterLayout';
import { ActiveDirectoriesProvider } from '../src/directories/use-directories';
import { InstanceScopeProvider } from '../src/instance-scope/use-instance-scope';
import { MobileI18nProvider, useI18n } from '../src/i18n';
import { TaskStatusSurface } from '../src/task-status/TaskStatusSurface';
import { TaskStatusSettingsProvider } from '../src/task-status/settings';
import { CarPlaySurface } from '../src/carplay/CarPlaySurface';
import { MobileControlPlaneRuntimeProvider } from '../src/control-plane/use-mobile-control-plane-runtime';
import { MobileSessionRecovery } from '../src/control-plane/MobileSessionRecovery';
import { NotificationSurface } from '../src/notifications/NotificationSurface';
import { MobileToastProvider } from '../src/components/MobileToast';
import { ActiveTriggersProvider } from '../src/triggers/use-active-triggers';
import { StoryNodeFilterProvider } from '../src/stories/use-story-node-filter';
import { mobileCloudDiscovery } from '../src/cloud-discovery';
import { subscribeToNetworkState } from '../src/platform/network';
import { subscribeToAppLifecycle } from '../src/platform/lifecycle';

void initializeDiagnosticLogs();
installFatalErrorDiagnosticHandler();
diagnosticLog.info('app.start', diagnosticAppContext());
void SplashScreen.preventAutoHideAsync();

export default function RootLayout() {
  useEffect(() => {
    return subscribeToAppLifecycle(setDiagnosticAppPhase);
  }, []);
  useEffect(() => {
    if (!mobileCloudDiscovery.enabled) return;
    void mobileCloudDiscovery.initialize();
    return subscribeToNetworkState((state) => {
      if (state.connected) void mobileCloudDiscovery.refresh();
    });
  }, []);
  return <MobileThemeProvider><MobileI18nProvider><TaskStatusSettingsProvider><LocalizedRootLayout /></TaskStatusSettingsProvider></MobileI18nProvider></MobileThemeProvider>;
}

function LocalizedRootLayout() {
  const { colors, dark } = useMobileTheme();
  const { t } = useI18n();
  const pathname = usePathname();
  useEffect(() => {
    setDiagnosticRoute(pathname);
  }, [pathname]);
  useEffect(() => {
    if (pathname === '/') return;
    const frame = requestAnimationFrame(() => { void SplashScreen.hideAsync(); });
    return () => cancelAnimationFrame(frame);
  }, [pathname]);
  const navigationTheme = useMemo(() => {
    const base = dark ? DarkTheme : DefaultTheme;
    return {
      ...base,
      colors: {
        ...base.colors,
        background: colors.background,
        border: colors.border,
        card: colors.surface,
        notification: colors.error,
        primary: colors.primary,
        text: colors.text,
      },
    };
  }, [colors, dark]);
  return (
    <GestureHandlerRootView style={{ backgroundColor: colors.background, flex: 1 }}>
      <SafeAreaProvider>
        <MobileToastProvider>
          <StatusBar animated style={dark ? 'light' : 'dark'} />
          <ThemeProvider value={navigationTheme}>
          <MobileControlPlaneRuntimeProvider>
            <MobileSessionRecovery />
            <ActiveDirectoriesProvider>
              <StoryNodeFilterProvider>
              <InstanceScopeProvider>
                <ActiveAiSessionsProvider>
                  <ActiveAppSessionsProvider>
                  <ActiveTriggersProvider>
                  <TaskStatusSurface />
                  <CarPlaySurface />
                  <MobileApprovalCenterLayout>
                  <Stack
                    screenOptions={{
                      contentStyle: { backgroundColor: colors.background },
                      headerBackButtonDisplayMode: 'minimal',
                      headerShadowVisible: false,
                      headerStyle: { backgroundColor: colors.surface },
                      headerTintColor: colors.primary,
                      headerTitleStyle: { color: colors.text, fontSize: 17, fontWeight: '600' },
                    }}
                  >
                    <Stack.Screen name="index" options={{ headerShown: false }} />
                    <Stack.Screen name="(tabs)" options={{ headerShown: false }} />
                    <Stack.Screen name="workbench-search" options={{ headerShown: false, presentation: 'fullScreenModal' }} />
                    <Stack.Screen name="profiles" options={{ title: t('nav.settings'), ...iosTransparentHeaderOptions(dark) }} />
                    <Stack.Screen name="about" options={{ title: t('about.title'), ...iosTransparentHeaderOptions(dark) }} />
                    <Stack.Screen name="licenses/index" options={{ title: t('about.licenses'), ...iosTransparentHeaderOptions(dark) }} />
                    <Stack.Screen name="licenses/[licenseId]" options={{ title: t('about.licenses'), ...iosTransparentHeaderOptions(dark) }} />
                    <Stack.Screen name="control-planes/add" options={{ title: t('nav.addControlPlane'), ...iosTransparentHeaderOptions(dark) }} />
                    <Stack.Screen name="control-planes/[controlPlaneId]" options={{ title: t('nav.controlPlane'), ...iosTransparentHeaderOptions(dark) }} />
                    <Stack.Screen name="cloud-account" options={{ headerStyle: { backgroundColor: colors.background }, title: '' }} />
                    <Stack.Screen name="cloud-account-totp" options={{ headerStyle: { backgroundColor: colors.background }, title: '' }} />
                    <Stack.Screen name="cloud-account-security" options={{ title: t('cloudAccount.settings'), ...iosTransparentHeaderOptions(dark) }} />
                    <Stack.Screen name="cloud-account-security-actions" options={{ title: t('cloudAccount.securityActionsTitle'), ...iosTransparentHeaderOptions(dark) }} />
                    <Stack.Screen name="cloud-account-two-step" options={{ title: t('cloudAccount.totpTitle'), ...iosTransparentHeaderOptions(dark) }} />
                    <Stack.Screen name="cloud-account-delete" options={{ title: t('cloudAccount.deleteAccountTitle'), ...iosTransparentHeaderOptions(dark) }} />
                    <Stack.Screen name="cloud-control-planes" options={{ title: t('nav.controlPlanes'), ...iosTransparentHeaderOptions(dark) }} />
                    <Stack.Screen name="nodes/[nodeId]" options={{ title: t('nav.node') }} />
                    <Stack.Screen name="instances/[instanceId]" options={{ title: t('nav.instance'), ...iosTransparentHeaderOptions(dark) }} />
                    <Stack.Screen name="instances/[instanceId]/worktrees" options={{ title: t('repository.worktrees.sectionTitle'), ...iosTransparentHeaderOptions(dark) }} />
                    <Stack.Screen name="instances/[instanceId]/th-mini-app-store" options={{ title: t('thMiniApps.store.title'), ...iosTransparentHeaderOptions(dark) }} />
                    <Stack.Screen name="sessions/new" options={{ headerStyle: { backgroundColor: colors.background }, title: '' }} />
                    <Stack.Screen name="sessions/[instanceId]/[sessionId]" options={{ title: t('nav.aiSession'), ...iosSessionHeaderOptions(dark) }} />
                    <Stack.Screen name="stories/[storyId]" options={{ title: t('nav.stories'), ...iosTransparentHeaderOptions(dark) }} />
                    <Stack.Screen name="stories/new" options={{ title: t('stories.create'), ...iosTransparentHeaderOptions(dark) }} />
                    <Stack.Screen name="stories/[storyId]/edit" options={{ title: t('stories.edit'), ...iosTransparentHeaderOptions(dark) }} />
                    <Stack.Screen name="stories/[storyId]/documents/preview" options={{ title: t('stories.document'), ...iosTransparentHeaderOptions(dark) }} />
                    <Stack.Screen name="stories/[storyId]/actions/new" options={{ title: t('stories.createAction'), ...iosTransparentHeaderOptions(dark) }} />
                    <Stack.Screen name="stories/[storyId]/actions/[actionId]" options={{ title: t('stories.startAction'), ...iosTransparentHeaderOptions(dark) }} />
                    <Stack.Screen name="stories/[storyId]/sessions/assign" options={{ title: t('stories.assignSession'), ...iosTransparentHeaderOptions(dark) }} />
                    <Stack.Screen name="stories/[storyId]/automations/new" options={{ title: t('stories.addAutomation'), ...iosTransparentHeaderOptions(dark) }} />
                    <Stack.Screen name="stories/[storyId]/automations/[automationId]" options={{ title: t('stories.editAutomation'), ...iosTransparentHeaderOptions(dark) }} />
                    <Stack.Screen name="app-sessions/new" options={{ title: '', ...iosTransparentHeaderOptions(dark) }} />
                    <Stack.Screen name="app-sessions/[instanceId]/[sessionId]" options={{ title: t('nav.terminal') }} />
                    <Stack.Screen name="th-mini-apps/[instanceId]/[appId]" options={{ title: t('thMiniApps.title') }} />
                    <Stack.Screen name="browser/[instanceId]/[browserTabId]" options={{ headerShown: false, title: t('browser.browser') }} />
                    <Stack.Screen name="remote-desktop/[instanceId]" options={{ headerShown: false, gestureEnabled: false }} />
                    <Stack.Screen name="history/[instanceId]/index" options={{ title: t('nav.history'), ...iosTransparentHeaderOptions(dark) }} />
                    <Stack.Screen name="history/[instanceId]/[historyId]" options={{ title: t('nav.sessionHistory'), ...iosTransparentHeaderOptions(dark) }} />
                    <Stack.Screen name="triggers/index" options={{ title: t('triggers.title'), ...iosTransparentHeaderOptions(dark) }} />
                    <Stack.Screen name="triggers/new" options={{ title: t('triggers.create'), ...iosTransparentHeaderOptions(dark) }} />
                    <Stack.Screen name="triggers/[configHash]" options={{ title: t('triggers.title'), ...iosTransparentHeaderOptions(dark) }} />
                    <Stack.Screen name="sessions/[instanceId]/[sessionId]/triggers" options={{ title: t('triggers.sessionTitle'), ...iosTransparentHeaderOptions(dark) }} />
                    <Stack.Screen name="icon-gallery" options={{ title: 'Ionicons 图标选择' }} />
                    <Stack.Screen name="markdown-demo" options={{ title: 'Markdown Demo', ...iosTransparentHeaderOptions(dark) }} />
                  </Stack>
                  </MobileApprovalCenterLayout>
                  <NotificationSurface />
                  </ActiveTriggersProvider>
                  </ActiveAppSessionsProvider>
                </ActiveAiSessionsProvider>
              </InstanceScopeProvider>
              </StoryNodeFilterProvider>
            </ActiveDirectoriesProvider>
          </MobileControlPlaneRuntimeProvider>
          </ThemeProvider>
        </MobileToastProvider>
      </SafeAreaProvider>
    </GestureHandlerRootView>
  );
}

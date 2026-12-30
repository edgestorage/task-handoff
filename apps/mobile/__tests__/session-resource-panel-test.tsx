import { act, fireEvent, render, waitFor } from '@testing-library/react-native';
import type { ControlPlaneInstanceResourceEntry } from '@task-handoff/control-plane-client';
import { TH_MINI_APP_PROTOCOL_VERSION } from '@task-handoff/protocol/th-mini-apps';
import { ThMiniAppEntry } from '../src/th-mini-apps/ThMiniAppEntry';
import { takeMiniAppOrigin } from '../src/th-mini-apps/launch';

import { SessionResourcePanel } from '../src/ai-sessions/SessionResourcePanel';
import { ResourceDockContext } from '../src/ai-sessions/SessionResourceDock';
import { mobileResourceWorkspaceStore, openSessionResource, resourceContextKey } from '../src/ai-sessions/resource-workspace-model';

jest.mock('expo-crypto', () => ({ randomUUID: () => 'launch-token' }));
const mockLaunch = jest.fn();
const mockOpenRemoteDesktop = jest.fn();
const mockUpsert = jest.fn();
const mockPush = jest.fn();
const mockMiniSnapshot = jest.fn();
const mockRuntime = { api: { appSessions: { launch: mockLaunch }, thMiniApps: { snapshot: mockMiniSnapshot } }, profile: { id: 'cp-panel' } };
jest.mock('expo-router', () => ({ router: { push: (...args: unknown[]) => mockPush(...args) } }));
jest.mock('../src/platform/build-variant', () => ({ isMobileFeatureEnabled: (flag: string) => flag === 'thMiniApps' }));
const mockAppState = { controlPlaneId: 'cp-panel', state: { snapshot: { instances: [
  { instanceId: 'instance-1', appSessions: { sessions: [{ id: 'existing', title: 'Instance terminal', appId: 'terminal' }] } },
  { instanceId: 'other-instance', appSessions: { sessions: [{ id: 'foreign', title: 'Foreign terminal', appId: 'terminal' }] } },
] } } };
jest.mock('../src/control-plane/use-mobile-control-plane-runtime', () => ({ useMobileControlPlaneRuntime: () => mockRuntime }));
jest.mock('../src/app-sessions/use-active-app-sessions', () => ({ useActiveAppSessions: () => mockAppState }));
jest.mock('../src/app-sessions/store', () => ({ mobileAppSessionStore: { upsertSession: (...args: unknown[]) => mockUpsert(...args) } }));
jest.mock('../src/control-plane/browser-context', () => ({ mobileBrowserCapability: async () => ({ supported: false }) }));
jest.mock('../src/browser/controller', () => ({ mobileBrowserController: {} }));
jest.mock('../src/app-sessions/AppSessionDetailScreen', () => ({ AppSessionDetailScreen: () => null }));
jest.mock('../src/browser/BrowserTabScreen', () => ({ BrowserTabScreen: () => null }));
jest.mock('../src/repository/RepositoryResourceView', () => ({ RepositoryResourceView: () => null }));
jest.mock('../src/components/MenuView', () => ({
  MenuView: ({ actions, onPressAction }: { actions: { id: string; title: string; attributes?: { disabled?: boolean }; subactions?: unknown[] }[]; onPressAction(event: unknown): void }) => {
    const { Pressable, Text } = jest.requireActual('react-native');
    const flatten = (items: typeof actions): typeof actions => items.flatMap((item) => item.subactions ? flatten(item.subactions as typeof actions) : [item]);
    return <>{flatten(actions).map((action) => <Pressable key={action.id} testID={action.id} disabled={action.attributes?.disabled} onPress={() => onPressAction({ nativeEvent: { event: action.id } })}><Text>{action.title}</Text></Pressable>)}</>;
  },
}));

const instance = { ready: true, connectionStatus: 'online', availableApps: [{ id: 'terminal', name: 'Terminal' }] } as ControlPlaneInstanceResourceEntry;
function props(sessionId: string) {
  return { contextKey: resourceContextKey('cp-panel', 'instance-1', sessionId), controlPlaneId: 'cp-panel', expanded: true, instance, instanceId: 'instance-1', onFractionChange: jest.fn(), onOpenRemoteDesktop: mockOpenRemoteDesktop, session: { cwd: '/authoritative/worktree' }, sessionId, syncReady: true };
}
beforeEach(() => { mockLaunch.mockReset(); mockOpenRemoteDesktop.mockReset(); mockUpsert.mockReset(); mobileResourceWorkspaceStore.clearProfile('cp-panel'); });

test('instance app selection is scoped to the target instance and launch uses the session cwd', async () => {
  mockLaunch.mockResolvedValue({ id: 'launched', appId: 'terminal' });
  const current = props('session-launch');
  const screen = await render(<SessionResourcePanel {...current} />);
  expect(screen.queryByText('Foreign terminal')).toBeNull();
  await fireEvent.press(screen.getByTestId('app:existing'));
  expect(mobileResourceWorkspaceStore.snapshot(current.contextKey).activeKey).toBe('app-session:existing');
  await fireEvent.press(screen.getByTestId('launch:terminal'));
  await waitFor(() => expect(mockUpsert).toHaveBeenCalledWith('cp-panel', 'instance-1', { id: 'launched', appId: 'terminal' }));
  expect(mockLaunch).toHaveBeenCalledWith('instance-1', { appId: 'terminal', cwd: '/authoritative/worktree' });
  expect(mobileResourceWorkspaceStore.snapshot(current.contextKey).activeKey).toBe('app-session:launched');
  await screen.unmount();
});

test('a launch finishing after a context change updates its authoritative store without selecting a resource in the new session', async () => {
  let resolve!: (value: { id: string }) => void;
  mockLaunch.mockReturnValue(new Promise((done) => { resolve = done; }));
  const old = props('old');
  const next = props('next');
  const screen = await render(<SessionResourcePanel key={old.contextKey} {...old} />);
  await fireEvent.press(screen.getByTestId('launch:terminal'));
  await screen.rerender(<SessionResourcePanel key={next.contextKey} {...next} />);
  await act(async () => { resolve({ id: 'late-launch' }); });
  expect(mockUpsert).toHaveBeenCalledWith('cp-panel', 'instance-1', { id: 'late-launch' });
  expect(mobileResourceWorkspaceStore.snapshot(next.contextKey).resources).toHaveLength(0);
  expect(mobileResourceWorkspaceStore.snapshot(old.contextKey).resources).toHaveLength(0);
  await screen.unmount();
});

test('resource header uses tabs without a resource title or back button', async () => {
  const current = props('session-tabs');
  mobileResourceWorkspaceStore.update(current.contextKey, openSessionResource(mobileResourceWorkspaceStore.snapshot(current.contextKey), { kind: 'repository', page: 'files' }));
  const screen = await render(<SessionResourcePanel {...current} />);
  expect(screen.queryByText(/Resources|资源/)).toBeNull();
  expect(screen.queryByLabelText(/Back to session|返回会话/)).toBeNull();
  expect(screen.getByRole('tab', { name: /Files|文件/ })).toBeTruthy();
  await screen.unmount();
});

test('the resource header restores a minimized session to composer mode', async () => {
  const setMode = jest.fn();
  const screen = await render(<ResourceDockContext.Provider value={{ mode: 'minimized', setMode, onClose: jest.fn(), topInset: 0, compactHeight: 0, setCompactHeight: jest.fn() }}>
    <SessionResourcePanel {...props('session-minimized')} />
  </ResourceDockContext.Provider>);
  await fireEvent.press(screen.getByRole('button', { name: 'Restore composer' }));
  expect(setMode).toHaveBeenCalledWith('composer');
  await screen.unmount();
});

test('resource actions follow the active tab and include closing that tab', async () => {
  const current = props('session-tab-actions');
  mobileResourceWorkspaceStore.update(current.contextKey, openSessionResource(mobileResourceWorkspaceStore.snapshot(current.contextKey), { kind: 'repository', page: 'files' }));
  const screen = await render(<SessionResourcePanel {...current} />);
  expect(screen.queryByTestId('fullscreen')).toBeNull();
  expect(screen.queryByTestId('balanced')).toBeNull();
  expect(screen.queryByTestId('conversation')).toBeNull();
  expect(screen.queryByTestId('resource')).toBeNull();
  expect(screen.getByTestId('refresh')).toBeTruthy();
  await fireEvent.press(screen.getByTestId('close-tab'));
  expect(mobileResourceWorkspaceStore.snapshot(current.contextKey).resources).toHaveLength(0);
  expect(screen.queryByTestId('close-tab')).toBeNull();
  await screen.unmount();
});

test('resource menu exposes remote desktop as a standalone action', async () => {
  const current = props('session-remote-desktop');
  const screen = await render(<SessionResourcePanel {...current} />);
  await fireEvent.press(screen.getByTestId('remote-desktop'));
  expect(mockOpenRemoteDesktop).toHaveBeenCalledTimes(1);
  await screen.unmount();
});

const miniCapabilities = { thMiniApps: { protocolVersion: TH_MINI_APP_PROTOCOL_VERSION, renderers: ['web'] } };

test('session resources launch the five most recent supported apps and the full library', async () => {
  const current = props('session-mini-apps');
  const apps = Array.from({ length: 7 }, (_, index) => ({
    id: `app-${index}`, status: 'active', supportsTab: index !== 6, name: `Mini ${index}`, lastOpenedAt: `2026-12-0${index + 1}T10:00:00Z`,
  }));
  mockMiniSnapshot.mockResolvedValue({ instanceId: current.instanceId, apps });
  const screen = await render(<SessionResourcePanel {...current} />);
  expect(screen.queryByTestId('mini-app-catalog')).toBeNull();
  await screen.rerender(<SessionResourcePanel {...current} instance={{ ...instance, capabilities: miniCapabilities } as ControlPlaneInstanceResourceEntry} />);
  await fireEvent.press(await screen.findByTestId('mini-app:app-5'));
  expect(screen.queryByTestId('mini-app:app-6')).toBeNull();
  expect(screen.queryByTestId('mini-app:app-0')).toBeNull();
  expect(mockPush).toHaveBeenLastCalledWith({ pathname: '/th-mini-apps/[instanceId]/[appId]', params: { instanceId: current.instanceId, appId: 'app-5', launch: expect.any(String) } });
  expect(takeMiniAppOrigin(current.instanceId, 'other', 'launch-token')).toBeUndefined();
  expect(takeMiniAppOrigin(current.instanceId, 'app-5', 'launch-token')).toEqual({ controlPlaneId: 'cp-panel', sessionId: current.sessionId });
  expect(takeMiniAppOrigin(current.instanceId, 'app-5', 'launch-token')).toBeUndefined();
  await fireEvent.press(screen.getByTestId('mini-app-catalog'));
  expect(mockPush).toHaveBeenLastCalledWith({ pathname: '/instances/[instanceId]/th-mini-apps', params: { instanceId: current.instanceId } });
  expect(mockLaunch).not.toHaveBeenCalled();
});

test('apps entry picks a supported instance or opens the selected instance directly', async () => {
  const instances = [{ id: 'one', name: 'One', capabilities: miniCapabilities }, { id: 'two', name: 'Two', capabilities: miniCapabilities }, { id: 'three', name: 'Three' }];
  const screen = await render(<ThMiniAppEntry instances={instances} />);
  expect(screen.queryByText('Three')).toBeNull();
  await fireEvent.press(screen.getByText('Two'));
  expect(mockPush).toHaveBeenLastCalledWith({ pathname: '/instances/[instanceId]/th-mini-apps', params: { instanceId: 'two' } });
  await screen.rerender(<ThMiniAppEntry instances={instances} instanceId="one" />);
  await fireEvent.press(screen.getByText('TH Apps'));
  expect(mockPush).toHaveBeenLastCalledWith({ pathname: '/instances/[instanceId]/th-mini-apps', params: { instanceId: 'one' } });
  await screen.rerender(<ThMiniAppEntry instances={instances} instanceId="three" />);
  expect(screen.queryByText('TH Apps')).toBeNull();
});

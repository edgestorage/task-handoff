import { act, fireEvent, render, within } from '@testing-library/react-native';
import { router } from 'expo-router';
import { useState } from 'react';
import { Alert, StyleSheet } from 'react-native';
import { DirectoryNotificationCapability } from '@task-handoff/protocol/control-plane-directory';
import { nativePush, removeSubscriptions, subscribeDevice, subscriptions, type Subscription } from '../src/notifications/devices';

import { InstanceDrawerContent } from '../src/instance-scope/InstanceDrawerContent';
import { mobileDarkColors, mobileLightColors } from '../src/components/theme';
import { useMobileControlPlaneRuntime, type MobileControlPlaneDomain } from '../src/control-plane/use-mobile-control-plane-runtime';
import { useCloudAccountState } from '../src/control-plane/use-cloud-account-state';
import { useActiveDirectories } from '../src/directories/use-directories';
import { useInstanceScope } from '../src/instance-scope/use-instance-scope';
import { useStoryNodeFilter } from '../src/stories/use-story-node-filter';

let mockPathname = '/stories';
let mockCloudRelayEnabled = false;
let mockDarkTheme = false;
let mockStaging = true;
jest.mock('../src/notifications/devices', () => ({
  nativePush: { configured: true, test: jest.fn() }, subscriptions: jest.fn(), watchSubscriptions: () => () => {},
  subscribeDevice: jest.fn(), removeSubscriptions: jest.fn(),
}));
jest.mock('../src/notifications/NotificationSection', () => jest.requireActual('../src/notifications/NotificationSection.tsx'));
jest.mock('../src/components/theme', () => {
  const actual = jest.requireActual<typeof import('../src/components/theme')>('../src/components/theme');
  return {
    ...actual,
    useMobileTheme: () => ({ colors: mockDarkTheme ? actual.mobileDarkColors : actual.mobileLightColors, dark: mockDarkTheme, preference: 'system', setPreference: async () => undefined }),
  };
});
jest.mock('expo-router', () => ({ router: { navigate: jest.fn(), push: jest.fn() }, usePathname: () => mockPathname }));
jest.mock('expo-router/drawer', () => {
  const React = jest.requireActual<typeof import('react')>('react');
  const { View } = jest.requireActual<typeof import('react-native')>('react-native');
  return { DrawerContentScrollView: ({ children }: { children: React.ReactNode }) => React.createElement(View, null, children) };
});
jest.mock('../src/control-plane/use-mobile-control-plane-runtime', () => { const useMobileControlPlaneRuntime = jest.fn(); return { useMobileControlPlaneRuntime, useOptionalMobileControlPlaneRuntime: useMobileControlPlaneRuntime }; });
jest.mock('../src/control-plane/use-cloud-account-state', () => ({ useCloudAccountState: jest.fn() }));
jest.mock('../src/platform/build-variant', () => ({
  get isMobileStagingMode() { return mockStaging; },
  isMobileFeatureEnabled: () => mockCloudRelayEnabled,
}));
jest.mock('../src/directories/use-directories', () => ({ useActiveDirectories: jest.fn() }));
jest.mock('../src/instance-scope/use-instance-scope', () => ({ useInstanceScope: jest.fn() }));
jest.mock('../src/stories/use-story-node-filter', () => ({ useStoryNodeFilter: jest.fn() }));

const mockRuntime = jest.mocked(useMobileControlPlaneRuntime);
const mockCloudAccount = jest.mocked(useCloudAccountState);
const mockDirectories = jest.mocked(useActiveDirectories);
const mockInstanceScope = jest.mocked(useInstanceScope);
const mockStoryNodeFilter = jest.mocked(useStoryNodeFilter);
const closeDrawer = jest.fn();
const notifications = jest.fn();
const notificationPreferences = jest.fn();
const updateNotificationPreferences = jest.fn();
const readNotification = jest.fn();
const readAllNotifications = jest.fn();
let domain: MobileControlPlaneDomain;
const coordinator = { register(next: MobileControlPlaneDomain) {
  domain = next;
  void next.start(new AbortController().signal);
  return jest.fn();
} };
const source = { instanceId: 'instance-a', nodeId: 'node-a' };
function page(revision: number, entries: number[], hasMore = false) {
  return { unavailable: [], shards: [{ ...source, revision, readRevision: 0, hasMore, items: entries.map(value => ({
    id: `notice-${value}`, revision: value, sessionId: `session-${value}`, title: `Title ${value}`, message: `Message ${value}`,
    createdAt: new Date(value * 1000).toISOString(), level: 'info', read: false,
  })) }] };
}
const drawerProps = { navigation: { closeDrawer } } as unknown as Parameters<typeof InstanceDrawerContent>[0];

beforeEach(() => {
  jest.clearAllMocks();
  mockPathname = '/stories';
  mockCloudRelayEnabled = false;
  mockDarkTheme = false;
  mockStaging = true;
  nativePush!.configured = true;
  jest.mocked(subscriptions).mockResolvedValue([]);
  notifications.mockResolvedValue({ unavailable: [], shards: [] });
  mockRuntime.mockReturnValue({ triggerCapability: false, notificationCapability: true, coordinator,
    api: { aiSessions: { notifications, notificationPreferences, updateNotificationPreferences, readNotification, readAllNotifications, detail: jest.fn() } },
    profile: { identity: { controlPlaneId: 'cp_a' }, access: { kind: 'direct', origin: 'https://control.example' } },
  } as unknown as ReturnType<typeof useMobileControlPlaneRuntime>);
  mockCloudAccount.mockReturnValue({ phase: 'signed-out' } as ReturnType<typeof useCloudAccountState>);
  mockDirectories.mockReturnValue({ controlPlaneOrigin: 'https://control.example', state: {
    phase: 'ready',
    nodes: [
      { id: 'node-a', name: 'Node A', status: 'online', health: 'ok', capabilities: [DirectoryNotificationCapability] },
      { id: 'node-b', name: 'Node B', status: 'offline', health: 'unknown' },
    ],
    instances: [{ id: 'instance-a', nodeId: 'node-a', name: 'Instance A' }],
  } } as unknown as ReturnType<typeof useActiveDirectories>);
  mockInstanceScope.mockReturnValue({ scope: { kind: 'all' }, setScope: jest.fn() });
  mockStoryNodeFilter.mockReturnValue({ filter: { kind: 'all' }, setFilter: jest.fn() });
});

test.each(['/stories', '/inbox'])('the bell on %s opens history first and links to settings without subscribing', async (pathname) => {
  mockPathname = pathname;
  const screen = await render(<InstanceDrawerContent {...drawerProps} />);
  expect(screen.queryByLabelText('Agent notifications · Node B')).toBeNull();
  await fireEvent.press(screen.getByLabelText('Notification center'));
  expect(screen.getByText('No notifications yet')).toBeTruthy();
  expect(screen.queryByText('Notify this device')).toBeNull();
  await fireEvent.press(screen.getByLabelText('Notification settings'));
  expect(screen.getByText('Notify this device')).toBeTruthy();
  expect(screen.getByText('Notification settings')).toBeTruthy();
  expect(screen.getByRole('header', { name: 'https://control.example' })).toBeTruthy();
  expect(screen.getByLabelText('Sound')).toBeDisabled();
  expect(mockStoryNodeFilter.mock.results[0].value.setFilter).not.toHaveBeenCalled();
  expect(subscribeDevice).not.toHaveBeenCalled();
  await fireEvent.press(screen.getByRole('button', { name: 'Back' }));
  expect(screen.getByText('No notifications yet')).toBeTruthy();
  await fireEvent.press(screen.getByRole('button', { name: 'Done' }));
  expect(screen.queryByText('Notify this device')).toBeNull();
  if (pathname === '/inbox') expect(screen.getByText('Instance A')).toBeTruthy();
  await screen.unmount();
});

test('the bell preserves sound when changing previews and uses the current profile for removal', async () => {
  jest.mocked(subscriptions).mockResolvedValue([{ preview: false, sound: false } as Subscription]);
  const screen = await render(<InstanceDrawerContent {...drawerProps} />);
  await fireEvent.press(screen.getByLabelText('Notification center'));
  await fireEvent.press(screen.getByLabelText('Notification settings'));
  const { api, profile } = mockRuntime.mock.results[0].value;
  await fireEvent(screen.getByLabelText('Show message previews'), 'valueChange', true);
  expect(subscribeDevice).toHaveBeenCalledWith(api, profile, { preview: true, sound: false });
  await fireEvent.press(screen.getByLabelText('Test on this device'));
  expect(nativePush!.test).toHaveBeenCalledWith('This is a local test notification.', false);
  await fireEvent(screen.getByLabelText('Notify this device'), 'valueChange', false);
  expect(removeSubscriptions).toHaveBeenCalledWith(profile, true, api);
});

test('the bell omits local testing outside staging even with an active subscription', async () => {
  mockStaging = false;
  jest.mocked(subscriptions).mockResolvedValue([{ preview: true, sound: true } as Subscription]);
  const screen = await render(<InstanceDrawerContent {...drawerProps} />);
  await fireEvent.press(screen.getByLabelText('Notification center'));
  await fireEvent.press(screen.getByLabelText('Notification settings'));
  expect(screen.getByLabelText('Show message previews')).toBeEnabled();
  expect(screen.queryByLabelText('Test on this device')).toBeNull();
});

test('permission denial offers system settings without changing the subscription', async () => {
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
  jest.mocked(subscribeDevice).mockRejectedValueOnce({ code: 'PUSH_DENIED' });
  const screen = await render(<InstanceDrawerContent {...drawerProps} />);
  await fireEvent.press(screen.getByLabelText('Notification center'));
  await fireEvent.press(screen.getByLabelText('Notification settings'));
  await fireEvent(screen.getByLabelText('Notify this device'), 'valueChange', true);
  expect(alert).toHaveBeenCalledWith('Agent notifications', 'Notifications are off in system settings.',
    expect.arrayContaining([expect.objectContaining({ text: 'Settings' })]));
  expect(screen.queryByLabelText('Test on this device')).toBeNull();
  alert.mockRestore();
});

test('notification history truncates titles to one line and previews to three lines at the tail', async () => {
  const history = page(1, [1]);
  const item = history.shards[0].items[0];
  item.title = 'First line\nSecond line';
  item.message = 'One\nTwo\nThree\nFour';
  notifications.mockResolvedValueOnce(history);
  const screen = await render(<InstanceDrawerContent {...drawerProps} />);
  await fireEvent.press(screen.getByLabelText('Notification center'));
  expect(screen.getByText(item.title).props).toMatchObject({ numberOfLines: 1, ellipsizeMode: 'tail' });
  expect(screen.getByText(item.message).props).toMatchObject({ numberOfLines: 3, ellipsizeMode: 'tail' });
});

test('personal preferences work without device push and follow remote changes', async () => {
  nativePush!.configured = false;
  const preferences = { agent: true, sessionCompletion: true, revision: 0 };
  notifications.mockResolvedValueOnce({ ...page(0, []), preferences });
  updateNotificationPreferences.mockResolvedValueOnce({ ...preferences, sessionCompletion: false, revision: 1 });
  const screen = await render(<InstanceDrawerContent {...drawerProps} />);
  await fireEvent.press(screen.getByLabelText('Notification center'));
  await fireEvent.press(screen.getByLabelText('Notification settings'));
  const completion = () => screen.getByLabelText('Add completed sessions to the notification center');
  expect(completion().props.value).toBe(true);
  await fireEvent(completion(), 'valueChange', false);
  expect(updateNotificationPreferences).toHaveBeenCalledWith({ sessionCompletion: false, agent: true, expectedRevision: 0 }, expect.anything());
  expect(completion().props.value).toBe(false);
  notificationPreferences.mockResolvedValueOnce({ ...preferences, revision: 3 });
  await act(async () => domain.onEvent({ type: 'ai-session.notification.preferences-changed', payload: { revision: 3 } }));
  expect(completion().props.value).toBe(true);
  expect(screen.queryByText('Notify this device')).toBeNull();
  expect(subscribeDevice).not.toHaveBeenCalled();
});

test('history works without native push and opens an older notification in the right session', async () => {
  nativePush!.configured = false;
  notifications.mockResolvedValueOnce(page(2, [2], true)).mockResolvedValueOnce(page(2, [1]));
  readNotification.mockResolvedValueOnce({ notificationId: 'notice-1', readRevision: 1 });
  const screen = await render(<InstanceDrawerContent {...drawerProps} />);
  expect(notifications).not.toHaveBeenCalled();
  await fireEvent.press(screen.getByLabelText('Notification center'));
  expect(screen.queryByLabelText('Notification settings')).toBeNull();
  expect(screen.getByText('2 unread')).toBeTruthy();
  expect(screen.getByText('Message 2')).toBeTruthy();
  await fireEvent.press(screen.getByText('Load earlier notifications'));
  expect(notifications).toHaveBeenLastCalledWith(expect.objectContaining({ instanceId: 'instance-a', before: 2 }), expect.anything());
  await fireEvent.press(screen.getByText('Title 1'));
  expect(readNotification).toHaveBeenCalledWith({ notificationId: 'notice-1', revision: 1, instanceId: 'instance-a' }, expect.anything());
  expect(closeDrawer).toHaveBeenCalled();
  expect(router.push).toHaveBeenCalledWith({ pathname: '/sessions/[instanceId]/[sessionId]', params: { instanceId: 'instance-a', sessionId: 'session-1' } });
  await screen.unmount();
});

test('history recovers after failure, merges a live delta and marks all through the latest revision', async () => {
  notifications.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(page(1, [1])).mockResolvedValueOnce(page(2, [2]));
  const screen = await render(<InstanceDrawerContent {...drawerProps} />);
  await fireEvent.press(screen.getByLabelText('Notification center'));
  await fireEvent.press(screen.getByText('Retry'));
  await act(async () => domain.onEvent({ type: 'ai-session.notification.changed', scope: source,
    payload: { revision: 2, notificationId: 'notice-2' } }));
  expect(notifications).toHaveBeenLastCalledWith(expect.objectContaining({ instanceId: 'instance-a', after: 1 }), expect.anything());
  expect(screen.getByText('Title 1')).toBeTruthy();
  expect(screen.getByText('Title 2')).toBeTruthy();
  readAllNotifications.mockResolvedValueOnce({ notificationId: 'notice-2', readRevision: 2, throughRevision: 2 });
  await fireEvent.press(screen.getByText('Mark all as read'));
  expect(readAllNotifications).toHaveBeenCalledWith({ notificationId: 'notice-2', revision: 2, instanceId: 'instance-a' }, expect.anything());
  expect(screen.queryByText('2 unread')).toBeNull();
  expect(screen.getByText('Title 1')).toBeTruthy();
  await screen.unmount();
});

test('read events update the list and reconnect replaces the offline snapshot', async () => {
  notifications.mockResolvedValueOnce(page(1, [1])).mockResolvedValueOnce(page(2, [2]));
  const screen = await render(<InstanceDrawerContent {...drawerProps} />);
  await fireEvent.press(screen.getByLabelText('Notification center'));
  expect(screen.getByText('1 unread')).toBeTruthy();
  await act(async () => domain.onEvent({ type: 'ai-session.notification.read', scope: source,
    payload: { notificationId: 'notice-1', readRevision: 1 } }));
  expect(screen.queryByText('1 unread')).toBeNull();
  expect(screen.getByText('Title 1')).toBeTruthy();
  await act(async () => domain.offline?.());
  expect(screen.queryByText('Title 1')).toBeNull();
  expect(within(screen.getByTestId('notification-history')).getByText('Offline')).toBeTruthy();
  await act(async () => { await domain.start(new AbortController().signal); });
  expect(screen.getByText('Title 2')).toBeTruthy();
  expect(notifications).toHaveBeenCalledTimes(2);
});

test('switching Control Planes aborts the previous history request and closes its sheet', async () => {
  let complete!: (value: ReturnType<typeof page>) => void;
  notifications.mockReturnValueOnce(new Promise(resolve => { complete = resolve; }));
  const screen = await render(<InstanceDrawerContent {...drawerProps} />);
  await fireEvent.press(screen.getByLabelText('Notification center'));
  const signal = notifications.mock.calls[0][1] as AbortSignal;
  const runtime = mockRuntime();
  mockRuntime.mockReturnValue({ ...runtime, coordinator: { ...coordinator } as unknown as typeof runtime.coordinator });
  await screen.rerender(<InstanceDrawerContent {...drawerProps} />);
  expect(signal.aborted).toBe(true);
  await act(async () => complete(page(1, [1])));
  expect(screen.queryByText('Title 1')).toBeNull();
  expect(screen.queryByRole('header', { name: 'Notification center' })).toBeNull();
});

test('older Control Planes without the notification capability do not request history', async () => {
  const runtime = mockRuntime();
  mockRuntime.mockReturnValue({ ...runtime, notificationCapability: false });
  const screen = await render(<InstanceDrawerContent {...drawerProps} />);
  expect(screen.queryByLabelText('Notification center')).toBeNull();
  expect(notifications).not.toHaveBeenCalled();
  await screen.unmount();
});

test('drawer hides the Thandoff account entry unless cloud Relay is enabled', async () => {
  const hidden = await render(<InstanceDrawerContent {...drawerProps} />);
  expect(hidden.queryByText('Sign in to Thandoff account')).toBeNull();
  await hidden.unmount();

  mockCloudRelayEnabled = true;
  const enabled = await render(<InstanceDrawerContent {...drawerProps} />);
  expect(enabled.getByText('Sign in to Thandoff account')).toBeTruthy();
  await enabled.unmount();
});

test('drawer shows the Control Plane name for a cloud Relay profile', async () => {
  mockRuntime.mockReturnValue({
    profile: {
      access: { kind: 'cloud-relay' },
      identity: { displayName: 'Relay Studio' },
    },
    triggerCapability: false,
  } as unknown as ReturnType<typeof useMobileControlPlaneRuntime>);

  const screen = await render(<InstanceDrawerContent {...drawerProps} />);
  expect(screen.getByText('Relay Studio')).toBeTruthy();
  expect(screen.queryByText('https://control.example')).toBeNull();
  await screen.unmount();
});

test('drawer top-right search icon closes the drawer and opens global search', async () => {
  const screen = await render(<InstanceDrawerContent {...drawerProps} />);
  const button = screen.getByRole('button', { name: 'Global search' });

  expect(button.props.testID).toBe('drawer-search-button');
  await fireEvent.press(button);
  expect(closeDrawer).toHaveBeenCalledTimes(1);
  expect(router.navigate).toHaveBeenCalledWith('/workbench-search');
  await screen.unmount();
});

test('Story drawer selects only the tapped node and closes without changing instance scope', async () => {
  const setFilter = jest.fn();
  mockStoryNodeFilter.mockReturnValue({ filter: { kind: 'all' }, setFilter });
  const storyScreen = await render(<InstanceDrawerContent {...drawerProps} />);

  expect(storyScreen.getByText('All Nodes')).toBeTruthy();
  expect(StyleSheet.flatten(storyScreen.getByTestId('drawer-all-nodes').props.style).backgroundColor).toBe(mobileLightColors.workbenchSelectionBackground);
  expect(storyScreen.getAllByRole('checkbox')).toHaveLength(2);
  expect(storyScreen.queryByText('Instance A')).toBeNull();
  mockStoryNodeFilter.mockReturnValue({ filter: { kind: 'selected', nodeIds: ['node-b'] }, setFilter });
  await storyScreen.rerender(<InstanceDrawerContent {...drawerProps} />);
  await fireEvent.press(storyScreen.getByText('Node A'));
  expect(setFilter).toHaveBeenCalledWith({ kind: 'selected', nodeIds: ['node-a'] });
  expect(closeDrawer).toHaveBeenCalledTimes(1);
  await storyScreen.unmount();

  mockPathname = '/inbox';
  const instanceScreen = await render(<InstanceDrawerContent {...drawerProps} />);
  expect(instanceScreen.getByText('All Instances')).toBeTruthy();
  expect(instanceScreen.getByText('Instance A')).toBeTruthy();
  expect(instanceScreen.queryByText('All Nodes')).toBeNull();
  expect(instanceScreen.queryByRole('checkbox')).toBeNull();
  await fireEvent.press(instanceScreen.getByText('Node A'));
  expect(instanceScreen.queryByText('Instance A')).toBeNull();
  await instanceScreen.unmount();
});

test('Story drawer circles add and remove nodes without closing, including the last selection', async () => {
  const directories = mockDirectories();
  const nodes = [...directories.state.nodes, { ...directories.state.nodes[0], id: 'node-c', name: 'Node C' }];
  mockDirectories.mockReturnValue({ ...directories, state: { ...directories.state, nodes } });
  mockStoryNodeFilter.mockImplementation(function useTestFilter() {
    const [filter, setFilter] = useState<ReturnType<typeof useStoryNodeFilter>['filter']>({ kind: 'all' });
    return { filter, setFilter };
  });
  const screen = await render(<InstanceDrawerContent {...drawerProps} />);
  const circle = (name: string) => screen.getByRole('checkbox', { name });
  await fireEvent.press(circle('Node A'));
  await fireEvent.press(circle('Node B'));
  expect(circle('Node A')).toBeChecked();
  expect(circle('Node B')).toBeChecked();
  expect(screen.getByText('Nodes · 2 selected')).toBeTruthy();
  await fireEvent.press(circle('Node A'));
  expect(circle('Node A')).not.toBeChecked();
  expect(circle('Node B')).toBeChecked();
  expect(screen.queryByText('Nodes · 2 selected')).toBeNull();
  await fireEvent.press(circle('Node B'));
  expect(screen.getByRole('button', { name: /All Nodes/, selected: true })).toBeTruthy();
  expect(closeDrawer).not.toHaveBeenCalled();
  await fireEvent.press(circle('Node A'));
  await fireEvent.press(screen.getByText('All Nodes'));
  expect(circle('Node A')).not.toBeChecked();
});

test('Story drawer node checkboxes share the workbench selection background', async () => {
  mockStoryNodeFilter.mockReturnValue({ filter: { kind: 'selected', nodeIds: ['node-a'] }, setFilter: jest.fn() });
  const screen = await render(<InstanceDrawerContent {...drawerProps} />);

  expect(StyleSheet.flatten(screen.getByTestId('drawer-node-row-node-a').props.style).backgroundColor).toBe(mobileLightColors.workbenchSelectionBackground);
  expect(StyleSheet.flatten(screen.getByTestId('drawer-node-row-node-b').props.style).backgroundColor).toBeUndefined();
  await screen.unmount();
});

test('drawer footer circles reuse the workbench selection token', async () => {
  mockCloudRelayEnabled = true;
  mockCloudAccount.mockReturnValue({ phase: 'signed-in', profile: { email: 'test@example.com' } } as ReturnType<typeof useCloudAccountState>);

  for (const [colors, dark] of [[mobileLightColors, false], [mobileDarkColors, true]] as const) {
    mockDarkTheme = dark;
    const screen = await render(<InstanceDrawerContent {...drawerProps} />);
    expect(StyleSheet.flatten(screen.getByTestId('drawer-all-nodes').props.style).backgroundColor).toBe(colors.workbenchSelectionBackground);
    expect(StyleSheet.flatten(screen.getByTestId('drawer-account-avatar').props.style).backgroundColor).toBe(colors.workbenchSelectionBackground);
    expect(StyleSheet.flatten(screen.getByTestId('drawer-settings-button').props.style).backgroundColor).toBe(colors.workbenchSelectionBackground);
    await screen.unmount();
  }
});

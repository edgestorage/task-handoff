import 'react-native-gesture-handler/jestSetup';
import { act, fireEvent, render, waitFor } from '@testing-library/react-native';
import { Alert, AppState } from 'react-native';
import { State, type PanGesture } from 'react-native-gesture-handler';
import { fireGestureHandler, getByGestureTestId } from 'react-native-gesture-handler/jest-utils';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { NotificationCenterPageSchema } from '@task-handoff/protocol/notification-center';

const mockProfile = { identity: { controlPlaneId: 'home', publicKeyFingerprint: 'key' }, access: { kind: 'direct', secureSessionKey: 'session' } };
const mockRoute = { senderPublicKey: 'sender', grantRevision: '7', instanceId: 'inst', sessionId: 'session', id: 'notification' };
const mockItem = { preview: true, grant: { senderPublicKey: 'sender', grantRevision: 7,
  expiresAt: new Date(Date.now() + 2 * 86400000).toISOString() } };
const mockNative = { configured: true, takeOpened: jest.fn(), tokenVersion: async () => null,
  addListener: () => ({ remove: jest.fn() }), presented: jest.fn(), claim: jest.fn() };
const mockProfiles = { list: async () => [mockProfile], active: jest.fn(), setActive: jest.fn() };
const mockReport = jest.fn(async (..._args: unknown[]): Promise<unknown> => undefined);
const mockRouter = { push: jest.fn() };
const mockApi = { aiSessions: { notifications: jest.fn(), detail: jest.fn(), readNotification: jest.fn() } };
const mockTranslate = (key: string) => key;
const mockOrigin = jest.fn();
const mockSubscribe = jest.fn();
const mockSubscriptions = jest.fn(async () => [mockItem]);
let mockLifecycle: (state: string) => void;
let mockDomain: { onEvent(event: object): void; start(signal: AbortSignal): Promise<void> };
const mockRuntime = { notificationCapability: true, api: mockApi, controlPlaneId: 'home', profile: mockProfile, phase: 'connected', coordinator: {
  register: (domain: typeof mockDomain) => { mockDomain = domain; return jest.fn(); },
  subscribe: () => jest.fn(), snapshot: () => ({ phase: 'connected' }),
} };
jest.mock('expo-router', () => ({ router: mockRouter }));
jest.mock('../src/control-plane/client', () => ({ createMobileControlPlaneClient: () => ({ api: mockApi }) }));
jest.mock('../src/control-plane/runtime', () => ({ mobileProfileStore: mockProfiles }));
jest.mock('../src/control-plane/use-mobile-control-plane-runtime', () => ({
  useMobileControlPlaneRuntime: () => mockRuntime, useOptionalMobileControlPlaneRuntime: () => mockRuntime,
}));
jest.mock('../src/i18n', () => ({ useI18n: () => ({ t: mockTranslate }) }));
jest.mock('../src/components/theme', () => ({ useMobileTheme: () => ({ colors: {} }) }));
jest.mock('../src/platform/lifecycle', () => ({ subscribeToAppLifecycle: (listener: typeof mockLifecycle) => {
  mockLifecycle = listener; listener('active'); return jest.fn();
} }));
jest.mock('../src/notifications/devices', () => ({ nativePush: mockNative, originatingSubscription: mockOrigin,
  selectNotificationProfile: async () => undefined, retryNotificationRevocations: async () => undefined,
  reportDevice: mockReport, subscriptions: mockSubscriptions, subscribeDevice: mockSubscribe, watchSubscriptions: () => jest.fn() }));
const { NotificationSurface } = jest.requireActual<typeof import('../src/notifications/NotificationSurface')>('../src/notifications/NotificationSurface');
const { NotificationSettings } = jest.requireActual<typeof import('../src/notifications/NotificationSettings')>('../src/notifications/NotificationSettings');
const sessionView = jest.requireActual<typeof import('../src/notifications/session-view')>('../src/notifications/session-view');
const event = { type: 'ai-session.notification.changed', scope: { instanceId: 'inst', nodeId: 'node' },
  payload: { revision: 2, notificationId: 'notification' } };
const record = { id: mockRoute.id, sessionId: mockRoute.sessionId, revision: 2, title: 'Title', message: 'Message',
  createdAt: new Date().toISOString(), read: false, level: 'info' };
const page = NotificationCenterPageSchema.parse({ unavailable: [], shards: [
  { ...event.scope, revision: 2, readRevision: 0, hasMore: false, items: [record] },
] });
function completionPage(sessionId = record.sessionId) {
  return NotificationCenterPageSchema.parse({ unavailable: [], shards: [
    { ...event.scope, revision: 2, readRevision: 0, hasMore: false,
      items: [{ ...record, sessionId, sessionCompletion: true }] },
  ] });
}
const metrics = { frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 47, right: 0, bottom: 34, left: 0 } };
const surface = () => <SafeAreaProvider initialMetrics={metrics}><NotificationSurface /></SafeAreaProvider>;
const emit = async (value: object = event) => act(async () => mockDomain.onEvent(value));
const frames: FrameRequestCallback[] = [];
const layout = { nativeEvent: { layout: { height: 80 } } };
const originalState = AppState.currentState;

beforeEach(() => {
  jest.clearAllMocks();
  AppState.currentState = 'active';
  sessionView.setNotificationSessionView(undefined);
  mockRuntime.profile = mockProfile;
  mockNative.configured = true;
  mockProfiles.active.mockResolvedValue(mockProfile);
  mockOrigin.mockResolvedValue({ profile: mockProfile, item: mockItem });
  mockNative.takeOpened.mockResolvedValue(null);
  mockNative.presented.mockResolvedValue(false);
  mockNative.claim.mockResolvedValue(true);
  mockApi.aiSessions.notifications.mockResolvedValue(page);
  mockApi.aiSessions.readNotification.mockResolvedValue({ notificationId: record.id, readRevision: 2 });
  jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
  jest.spyOn(global, 'requestAnimationFrame').mockImplementation((callback) => frames.push(callback));
});

afterEach(() => {
  frames.length = 0;
  AppState.currentState = originalState;
  jest.restoreAllMocks();
  jest.useRealTimers();
});

test('unavailable system push hides device settings and skips automatic registration', async () => {
  mockNative.configured = false;
  const screen = await render(<SafeAreaProvider initialMetrics={metrics}>
    <NotificationSurface /><NotificationSettings /><NotificationSettings drawer />
  </SafeAreaProvider>);
  expect(screen.queryByRole('button')).toBeNull();
  expect(mockSubscriptions).not.toHaveBeenCalled();
  expect(mockSubscribe).not.toHaveBeenCalled();
  expect(mockNative.takeOpened).not.toHaveBeenCalled();
  expect(mockReport).not.toHaveBeenCalled();
  expect(Alert.alert).not.toHaveBeenCalled();
});

test('a supported device with no subscription automatically starts registration', async () => {
  mockSubscriptions.mockResolvedValueOnce([]).mockResolvedValueOnce([]);
  await render(surface());
  expect(mockSubscribe).toHaveBeenCalledTimes(1);
});

test('foreground renews at the Control Plane deadline only while active, without polling notification history', async () => {
  jest.useFakeTimers();
  mockReport.mockResolvedValueOnce({ status: 'recorded', renewForegroundAfterMs: 7300 })
    .mockResolvedValueOnce({ status: 'recorded', renewForegroundAfterMs: 8200 });
  await render(surface());
  await act(async () => { await jest.advanceTimersByTimeAsync(7299); });
  expect(mockReport).toHaveBeenCalledTimes(1);
  await act(async () => { await jest.advanceTimersByTimeAsync(1); });
  await act(async () => mockLifecycle('background'));
  await act(async () => { await jest.advanceTimersByTimeAsync(10000); });
  expect(mockReport.mock.calls.map((call) => call[2])).toEqual(['foreground', 'foreground', 'background']);
  expect(mockApi.aiSessions.notifications).not.toHaveBeenCalled();
});

test('only a matching, laid-out foreground record confirms once, never a read, replay or stale hint', async () => {
  const screen = await render(surface());
  mockApi.aiSessions.notifications.mockResolvedValueOnce({ shards: [{ ...event.scope, revision: 1 }] });
  await mockDomain.start(new AbortController().signal);
  await emit({ ...event, type: 'ai-session.notification.read' });
  await emit({ ...event, replay: true });
  await emit({ ...event, payload: { ...event.payload, revision: 1 } });
  expect(mockApi.aiSessions.notifications).toHaveBeenCalledTimes(1);
  await emit({ ...event, payload: { ...event.payload, notificationId: 'different' } });
  await emit({ ...event, payload: { ...event.payload, revision: 3 } });
  expect(screen.queryByText('Title')).toBeNull();
  await emit();
  expect(mockReport.mock.calls.map((call) => call[2])).toEqual(['foreground']);
  await fireEvent(screen.getByRole('button'), 'layout', layout);
  await fireEvent(screen.getByRole('button'), 'layout', layout);
  await act(async () => frames.forEach((callback) => callback(1)));
  expect(mockNative.claim).toHaveBeenCalledTimes(1);
  expect(mockNative.claim).toHaveBeenCalledWith('sender:notification');
  expect(mockReport.mock.calls.map((call) => call.slice(2))).toEqual([['foreground'], ['presented', 'notification']]);
  await fireEvent.press(screen.getByRole('button'));
  expect(mockRouter.push).toHaveBeenCalledTimes(1);
});

test('a short drag springs back and swiping up dismisses without opening or reading', async () => {
  const screen = await render(surface());
  await emit();
  await fireEvent(screen.getByRole('button'), 'layout', layout);
  const drag = async (translationY: number) => {
    await act(async () => {
      fireGestureHandler<PanGesture>(getByGestureTestId('notification-swipe'), [
        { state: State.BEGAN, translationY: 0 }, { state: State.ACTIVE, translationY },
        { state: State.END, translationY, velocityY: -100 },
      ]);
      frames.splice(0).forEach(callback => callback(performance.now() + 300));
    });
  };
  await drag(-16);
  expect(screen.getByText('Title')).toBeTruthy();
  await drag(-60);
  expect(screen.queryByText('Title')).toBeNull();
  expect(mockRouter.push).not.toHaveBeenCalled();
  expect(mockApi.aiSessions.readNotification).not.toHaveBeenCalled();
});

test('leaving the foreground before the display frame releases push and never acknowledges', async () => {
  const screen = await render(surface());
  await emit();
  await fireEvent(screen.getByRole('button'), 'layout', layout);
  await act(async () => {
    AppState.currentState = 'background';
    mockLifecycle('background');
    frames.forEach((callback) => callback(1));
  });
  expect(screen.queryByText('Title')).toBeNull();
  expect(mockReport.mock.calls.map((call) => call[2])).toEqual(['foreground', 'background']);
  expect(mockNative.claim).not.toHaveBeenCalled();
});

test('system notification wins both before the fetch completes and at the display frame', async () => {
  const screen = await render(surface());
  mockNative.presented.mockResolvedValueOnce(true);
  await emit();
  expect(screen.queryByText('Title')).toBeNull();
  mockNative.claim.mockResolvedValueOnce(false);
  await emit();
  await fireEvent(screen.getByRole('button'), 'layout', layout);
  await act(async () => frames.forEach((callback) => callback(1)));
  expect(screen.queryByText('Title')).toBeNull();
  expect(mockReport).toHaveBeenCalledTimes(1);
});

test('cold launch cannot switch back to a previous pairing', async () => {
  mockNative.takeOpened.mockResolvedValueOnce(mockRoute);
  mockRuntime.profile = { ...mockProfile, access: { ...mockProfile.access, secureSessionKey: 'old' } };
  mockProfiles.active.mockResolvedValueOnce(mockRuntime.profile);
  const screen = await render(surface());
  expect(mockProfiles.setActive).not.toHaveBeenCalled();
  expect(mockRouter.push).not.toHaveBeenCalled();
  await screen.unmount();
});

test('cold launch with a denied session does not navigate or change profiles', async () => {
  mockNative.takeOpened.mockResolvedValueOnce(mockRoute);
  mockApi.aiSessions.detail.mockRejectedValueOnce(new Error('denied'));
  await render(surface());
  expect(mockProfiles.setActive).not.toHaveBeenCalled();
  expect(mockRouter.push).not.toHaveBeenCalled();
  expect(Alert.alert).toHaveBeenCalledWith('notifications.title', 'notifications.unavailable');
});

test('a completion for the currently viewed latest session is read and never presented', async () => {
  sessionView.setNotificationSessionView({ controlPlaneId: 'home', instanceId: 'inst', sessionId: 'session', canRead: true });
  mockApi.aiSessions.notifications.mockResolvedValueOnce(completionPage());
  const screen = await render(surface());
  await emit();
  await waitFor(() => expect(mockApi.aiSessions.readNotification).toHaveBeenCalledWith({
    instanceId: 'inst', notificationId: 'notification', revision: 2,
  }));
  expect(screen.queryByText('Title')).toBeNull();
  expect(mockNative.claim).toHaveBeenCalledWith('sender:notification');
  expect(mockReport.mock.calls.map((call) => call.slice(2))).toContainEqual(['presented', 'notification']);
});

test('a completion for the viewed session before the latest reply is hidden and read once latest becomes visible', async () => {
  sessionView.setNotificationSessionView({ controlPlaneId: 'home', instanceId: 'inst', sessionId: 'session', canRead: false });
  mockApi.aiSessions.notifications.mockResolvedValueOnce(completionPage());
  const screen = await render(surface());
  await emit();
  await waitFor(() => expect(mockNative.claim).toHaveBeenCalledWith('sender:notification'));
  expect(screen.queryByText('Title')).toBeNull();
  expect(mockApi.aiSessions.readNotification).not.toHaveBeenCalled();
  expect(mockReport.mock.calls.map((call) => call.slice(2))).toContainEqual(['presented', 'notification']);
  await act(async () => {
    sessionView.setNotificationSessionView({ controlPlaneId: 'home', instanceId: 'inst', sessionId: 'session', canRead: true });
  });
  await waitFor(() => expect(mockApi.aiSessions.readNotification).toHaveBeenCalledWith({
    instanceId: 'inst', notificationId: 'notification', revision: 2,
  }));
});

test('a completion for another session or without a viewed session still presents a banner', async () => {
  sessionView.setNotificationSessionView({ controlPlaneId: 'home', instanceId: 'inst', sessionId: 'other', canRead: true });
  mockApi.aiSessions.notifications.mockResolvedValueOnce(completionPage());
  const screen = await render(surface());
  await emit();
  expect(await screen.findByText('Title')).toBeTruthy();
  expect(mockApi.aiSessions.readNotification).not.toHaveBeenCalled();
});

test('entering the viewed session dismisses an existing completion banner and reads it', async () => {
  mockApi.aiSessions.notifications.mockResolvedValueOnce(completionPage());
  const screen = await render(surface());
  await emit();
  expect(await screen.findByText('Title')).toBeTruthy();
  await act(async () => {
    sessionView.setNotificationSessionView({ controlPlaneId: 'home', instanceId: 'inst', sessionId: 'session', canRead: true });
  });
  await waitFor(() => expect(screen.queryByText('Title')).toBeNull());
  expect(mockApi.aiSessions.readNotification).toHaveBeenCalledWith({
    instanceId: 'inst', notificationId: 'notification', revision: 2,
  });
  expect(mockNative.claim).toHaveBeenCalledWith('sender:notification');
  expect(mockReport.mock.calls.map((call) => call.slice(2))).toContainEqual(['presented', 'notification']);
});

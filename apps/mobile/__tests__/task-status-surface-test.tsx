import { act, render } from '@testing-library/react-native';

const mockRuntime = { profile: { identity: { controlPlaneId: 'home' } }, api: {}, phase: 'connected',
  liveActivityCapability: undefined as boolean | undefined };
const mockSettings = { available: true, loaded: true, autoStart: true };
const mockSync = jest.fn(async (..._args: unknown[]) => new Date(Date.now() + 600_000).toISOString());
let mockSnapshot: { instances: Array<{ instanceId: string }> } | undefined;
const mockDirectoryInstances: Array<{ id: string; name: string; connectionStatus: string }> = [];
const mockProjectTaskStatus = jest.fn((_snapshot: unknown) => ({ props: {} }));
let mockPhase = 'active';
let mockLifecycle: (phase: string) => void;
jest.mock('../src/platform/lifecycle', () => ({ subscribeToAppLifecycle: (listener: typeof mockLifecycle) => {
  mockLifecycle = listener; listener(mockPhase); return jest.fn();
} }));
jest.mock('expo-linking', () => ({ createURL: () => 'app://home' }));
jest.mock('../src/ai-sessions/use-active-sessions', () => ({ useActiveAiSessions: () => ({ controlPlaneId: 'home', state: { messages: {}, snapshot: mockSnapshot } }) }));
jest.mock('../src/directories/use-directories', () => ({ useActiveDirectoryInstances: () => mockDirectoryInstances }));
jest.mock('../src/i18n', () => ({ useI18n: () => ({ locale: 'zh-CN' }) }));
jest.mock('../src/control-plane/use-mobile-control-plane-runtime', () => ({ useMobileControlPlaneRuntime: () => mockRuntime }));
jest.mock('../src/task-status/settings', () => ({ useTaskStatusSettings: () => mockSettings }));
jest.mock('../src/task-status/model', () => ({ projectTaskStatus: (snapshot: unknown) => mockProjectTaskStatus(snapshot),
  projectSessionTaskStatus: () => ({ props: {}, shouldShowLiveActivity: true }) }));
jest.mock('../src/task-status/runtime', () => ({ syncTaskStatusSurfaces: async () => undefined }));
jest.mock('../src/notifications/devices', () => ({ syncActivitySubscription: mockSync,
  nativePush: { configured: true, activityRegistration: jest.fn(), addListener: () => ({ remove: jest.fn() }) } }));
const { TaskStatusSurface } = jest.requireActual<typeof import('../src/task-status/TaskStatusSurface')>('../src/task-status/TaskStatusSurface');

beforeEach(() => {
  jest.clearAllMocks();
  mockSettings.autoStart = true;
  mockPhase = 'active';
  mockRuntime.liveActivityCapability = true;
  mockSnapshot = undefined;
  mockDirectoryInstances.splice(0, mockDirectoryInstances.length);
});

test('an unverified identity cannot revoke a subscription, but an explicit opt-out still can', async () => {
  mockRuntime.liveActivityCapability = undefined;
  const screen = await render(<TaskStatusSurface />);
  expect(mockSync).not.toHaveBeenCalled();
  mockSettings.autoStart = false;
  await screen.rerender(<TaskStatusSurface />);
  expect(mockSync).toHaveBeenCalledTimes(1);
  expect(mockSync.mock.calls[0][2]).toBeUndefined();
});

test('a connection completed in the background registers on foreground without a second reconnect', async () => {
  mockPhase = 'background';
  await render(<TaskStatusSurface />);
  expect(mockSync).not.toHaveBeenCalled();
  await act(async () => mockLifecycle('active'));
  await act(async () => mockLifecycle('active'));
  expect(mockSync).toHaveBeenCalledTimes(1);
  expect(mockSync.mock.calls[0][2]).toEqual({ kind: 'summary' });
});

test('excludes offline instances from local status projection', async () => {
  mockSnapshot = { instances: [{ instanceId: 'online' }, { instanceId: 'offline' }] };
  mockDirectoryInstances.push(
    { id: 'online', name: 'Online', connectionStatus: 'online' },
    { id: 'offline', name: 'Offline', connectionStatus: 'offline' },
  );
  await render(<TaskStatusSurface />);
  expect(mockProjectTaskStatus).toHaveBeenCalled();
  const projected = mockProjectTaskStatus.mock.calls.at(-1)?.[0] as { instances: Array<{ instanceId: string }> };
  expect(projected.instances.map((entry) => entry.instanceId)).toEqual(['online']);
});

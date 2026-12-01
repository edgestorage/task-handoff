import { act, fireEvent, screen, waitFor } from '@testing-library/react-native';
import { router, Stack } from 'expo-router';
import { renderRouter } from 'expo-router/testing-library';
import { View } from 'react-native';

import CloudControlPlanesScreen from '../app/cloud-control-planes';
import {
  mobileProfileStore,
  reconcileCloudControlPlaneProfiles,
  restoreActiveCloudAccountSession,
} from '../src/control-plane/runtime';

jest.mock('../src/control-plane/runtime', () => ({
  mobileProfileStore: { put: jest.fn() },
  reconcileCloudControlPlaneProfiles: jest.fn(),
  restoreActiveCloudAccountSession: jest.fn(),
}));
jest.mock('../src/platform/build-variant', () => ({ isMobileFeatureEnabled: () => true }));

const mockList = jest.fn();
const mockPut = jest.mocked(mobileProfileStore.put);
const mockRestore = jest.mocked(restoreActiveCloudAccountSession);
const mockReconcile = jest.mocked(reconcileCloudControlPlaneProfiles);

const fingerprint = `sha256:${'a'.repeat(43)}`;
const sharedFingerprint = `sha256:${'b'.repeat(43)}`;
const owner = {
  bindingId: 'binding_owner', controlPlaneId: 'cp_owner', displayName: { default: 'Owner Studio' }, publicKeyFingerprint: fingerprint,
  bindingRevision: 1, remoteAccess: 'enabled' as const, relayUsageBytes: 0, access: { kind: 'owner' as const },
};
const shared = {
  bindingId: 'binding_shared', controlPlaneId: 'cp_shared', displayName: { default: 'Shared Studio' }, publicKeyFingerprint: sharedFingerprint,
  bindingRevision: 2, remoteAccess: 'enabled' as const, relayUsageBytes: 0,
  access: { kind: 'shared' as const, shareId: 'shr_cp_shared', revision: 3, role: 'role_viewer' as const, expiresAt: '2026-11-19T00:00:00.000Z' },
};

beforeEach(() => {
  jest.resetAllMocks();
  mockList.mockResolvedValue([owner, shared]);
  mockReconcile.mockResolvedValue([]);
  mockRestore.mockResolvedValue({
    origin: 'https://cloud.thandoff.com',
    client: { listControlPlanes: mockList },
    reference: () => ({ id: 'device_a', secureCredentialKey: 'cloud.account.device_a' }),
  } as unknown as Awaited<ReturnType<typeof restoreActiveCloudAccountSession>>);
});

afterEach(() => jest.useRealTimers());

async function renderDirectory(initialUrl = '/cloud-control-planes') {
  await act(async () => {
    renderRouter({
      _layout: () => <Stack />,
      '(tabs)/_layout': () => <Stack />,
      '(tabs)/(main)/_layout': () => <Stack />,
      '(tabs)/(main)/inbox/_layout': () => <Stack />,
      '(tabs)/(main)/inbox/index': () => <View testID="fixture-inbox" />,
      '(tabs)/(main)/instances/index': () => null,
      profiles: () => null,
      'cloud-account-security': () => null,
      'cloud-control-planes': CloudControlPlanesScreen,
    }, { initialUrl });
  });
  return screen;
}

test('shared and owned Control Planes share the existing list, connection profile and direct open action', async () => {
  const screen = await renderDirectory();

  expect(await screen.findByText('Shared · Viewer')).toBeTruthy();
  expect(screen.getByText('Owned by you')).toBeTruthy();
  expect(mockReconcile).toHaveBeenCalledWith('device_a', [owner, shared]);

  await fireEvent.press(screen.getByLabelText('Open Shared Studio'));

  await waitFor(() => expect(mockPut).toHaveBeenCalledTimes(1));
  expect(mockPut.mock.calls[0][0]).toMatchObject({
    identity: { controlPlaneId: 'cp_shared', publicKeyFingerprint: sharedFingerprint },
    access: {
      kind: 'cloud-relay',
      bindingId: 'binding_shared',
      resourceAccess: { kind: 'shared', shareId: 'shr_cp_shared', revision: 3, role: 'role_viewer' },
    },
  });
  expect(screen.getByTestId('fixture-inbox')).toBeTruthy();
  expect(router.canGoBack()).toBe(false);
});

test.each(['/inbox', '/instances', '/profiles'])('selecting a Control Plane from %s clears the setup and previous workspace history', async (initialUrl) => {
  const screen = await renderDirectory(initialUrl);
  if (initialUrl !== '/profiles') await act(() => router.push('/profiles'));
  await act(() => router.push('/cloud-account-security'));
  await act(() => router.push('/cloud-control-planes'));
  expect(router.canGoBack()).toBe(true);

  await fireEvent.press(await screen.findByLabelText('Open Owner Studio'));

  await screen.findByTestId('fixture-inbox');
  expect(router.canGoBack()).toBe(false);
});

test('keeps the directory open when saving the selected Control Plane fails', async () => {
  mockPut.mockRejectedValue(new Error('Cannot save profile'));
  const screen = await renderDirectory('/profiles');
  await act(() => router.push('/cloud-control-planes'));

  await fireEvent.press(await screen.findByLabelText('Open Owner Studio'));

  expect(await screen.findByText('The result cannot be confirmed yet. Refresh state before retrying.')).toBeTruthy();
  expect(screen.getByLabelText('Open Owner Studio')).toBeTruthy();
  expect(router.canGoBack()).toBe(true);
});

test('shows a custom shared role ID instead of falling back to Viewer', async () => {
  mockList.mockResolvedValue([owner, { ...shared, access: { ...shared.access, role: 'role_researcher' } }]);
  const screen = await renderDirectory();

  expect(await screen.findByText('Shared · role_researcher')).toBeTruthy();
  expect(screen.queryByText('Shared · Viewer')).toBeNull();
});

test('the directory shows a loading state until Control Planes arrive', async () => {
  let resolveDirectory: (value: unknown[]) => void = () => undefined;
  mockList.mockReturnValue(new Promise((resolve) => { resolveDirectory = resolve; }));
  const screen = await renderDirectory();

  expect(screen.getByLabelText('Loading cloud Control Planes…')).toBeTruthy();
  expect(screen.queryByText('No accessible Control Planes.')).toBeNull();

  resolveDirectory([owner, shared]);

  expect(await screen.findByLabelText('Open Owner Studio')).toBeTruthy();
  expect(screen.queryByLabelText('Loading cloud Control Planes…')).toBeNull();
});

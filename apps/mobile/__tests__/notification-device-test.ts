import type { ControlPlaneClient } from '@task-handoff/control-plane-client';
import type { NotificationDeviceRequest } from '@task-handoff/protocol/node-notifications';
import type { MobileControlPlaneProfile } from '../src/control-plane/profile';
import { notificationProfiles } from '../src/notifications/navigation';

const mockStore = new Map<string, string>();
const mockNative = {
  activityRegistration: jest.fn(async () => ({ token: 'abcdef012345', tokenKey: 't'.repeat(43), previewX: 'x'.repeat(43), previewY: 'y'.repeat(43) })),
  configureActivity: jest.fn(async (_json: string | null) => undefined),
  configured: true, token: jest.fn(async () => 'private-push-token'),
  tokenVersion: jest.fn(async () => 'first'),
  generateKey: jest.fn(async () => ({ kty: 'EC', crv: 'P-256', x: 'x'.repeat(43), y: 'y'.repeat(43) })),
  configure: jest.fn(async () => undefined), remove: jest.fn(async () => undefined),
};
const mockFetch = jest.fn(async (url: string, _init: RequestInit) => ({ ok: true,
  json: async () => ({ data: { status: url.endsWith('/register') ? 'pending' : 'revoked' } }),
}));
let mockAlias = 0;
jest.mock('expo', () => ({ requireOptionalNativeModule: () => mockNative }));
jest.mock('expo-crypto', () => ({ getRandomBytes: (size: number) => new Uint8Array(size).fill(17), randomUUID: () => `key-${++mockAlias}`,
  CryptoDigestAlgorithm: { SHA256: 'sha256' }, digest: async () => new Uint8Array(32) }));
jest.mock('../src/platform/secure-storage', () => ({ ExpoSecureValueStore: class {
  get(name: string) { return mockStore.get(name); }
  set(name: string, value: string) { mockStore.set(name, value); }
} }));
jest.mock('../src/cloud-discovery', () => ({ mobileCloudDiscovery: { isTrustedOrigin: (origin: string) => origin === 'https://push.example.test' } }));
jest.mock('../src/cloud-discovery/transport', () => ({ defaultCloudFetch: mockFetch }));
const devices = jest.requireActual<typeof import('../src/notifications/devices')>('../src/notifications/devices');

function profile(controlPlaneId: string, account?: string, day = 1) {
  return { identity: { controlPlaneId, publicKeyFingerprint: 'key' }, updatedAt: `2026-01-0${day}T00:00:00Z`,
    access: account ? { kind: 'cloud-relay', accountSession: { id: account, secureCredentialKey: `cred.${account}` } }
      : { kind: 'direct', secureSessionKey: `session.${controlPlaneId}` } } as MobileControlPlaneProfile;
}

function controlPlane(origin = 'https://push.example.test') {
  let revision = 0;
  const request = jest.fn(async ({ device }: NotificationDeviceRequest) => {
    expect(JSON.stringify(device)).not.toContain('private-push-token');
    if (device.action === 'activity-prepare') return { status: 'activity-pending', origin, grant: {
      installationId: device.installationId, senderPublicKey: 's'.repeat(43), grantRevision: ++revision,
      expiresAt: new Date(Date.now() + 600_000).toISOString() } };
    if (device.action === 'prepare') return { status: 'pending', origin, grant: {
      mode: device.mode, installationId: device.installationId, encryptionKey: device.encryptionKey,
      senderPublicKey: 's'.repeat(43), grantRevision: ++revision, expiresAt: new Date(Date.now() + 60000).toISOString() } };
    expect(device.signature).toHaveLength(86);
    return { status: device.action === 'activate' || device.action === 'activity-activate' ? 'active' : 'recorded' };
  });
  return { api: { aiSessions: { notificationDevice: request } } as unknown as ControlPlaneClient, request };
}

beforeEach(() => { mockStore.clear(); jest.clearAllMocks(); });

test('activity tracking is independent of alert permission and never leaks the selected session to the gateway', async () => {
  const { api, request } = controlPlane();
  const direct = profile('home');
  direct.identity.publicKeyFingerprint = `sha256:${'A'.repeat(43)}`;
  const target = { kind: 'session' as const, instanceId: 'private-instance', sessionId: 'private-session' };
  const sync = () => devices.syncActivitySubscription(api, direct, target, 'zh', () => true);
  await devices.removeSubscriptions(direct, true, api);
  const expires = await sync();
  expect(expires).toBeTruthy();
  expect(await sync()).toBe(expires);
  expect(mockNative.token).not.toHaveBeenCalled();
  expect(request.mock.calls.map(([input]) => input.device.action)).toEqual(['activity-prepare', 'activity-activate']);
  expect(request.mock.calls[0][0].device).toMatchObject({ previewKey: { kty: 'EC', crv: 'P-256', x: 'x'.repeat(43), y: 'y'.repeat(43) } });
  expect(JSON.stringify(mockFetch.mock.calls)).not.toContain('x'.repeat(43));
  expect(JSON.stringify(request.mock.calls)).not.toContain('abcdef012345');
  expect(JSON.stringify(mockFetch.mock.calls)).not.toContain('private-session');
  expect(mockFetch.mock.calls[0][0]).toMatch(/activity\/register$/);
  await devices.removeSubscriptions(direct, true, api);
  expect(mockFetch).toHaveBeenCalledTimes(1);
  await devices.selectNotificationProfile(profile('elsewhere'));
  expect(mockNative.configureActivity).toHaveBeenLastCalledWith(null);
  expect(mockFetch.mock.calls[1][0]).toMatch(/activity\/revoke$/);
});

test('direct push never requests cloud login and replaces the old key without leaking the OS token', async () => {
  const { api, request } = controlPlane();
  const direct = profile('home');
  const first = await devices.subscribeDevice(api, direct, { preview: false, sound: true });
  await devices.reportDevice(api, first, 'foreground');
  await devices.reportDevice(api, first, 'presented', 'ntf');
  await devices.reportDevice(api, first, 'background');
  expect(request.mock.calls.map(([input]) => input.device.action)).toEqual(['prepare', 'activate', 'foreground', 'presented', 'background']);
  expect(request.mock.calls.every(([input]) => input.scope === 'control-plane' && !('nodeId' in input))).toBe(true);
  expect(mockFetch.mock.calls[0][1].headers).not.toHaveProperty('authorization');
  expect(mockStore.get('subscriptions')).not.toContain('private-push-token');
  const next = await devices.subscribeDevice(api, direct, first);
  expect(next.grant.grantRevision).toBe(2);
  expect(next.alias).not.toBe(first.alias);
  expect(mockNative.remove).toHaveBeenCalledWith(first.alias, first.grant.senderPublicKey);
  expect(await devices.subscriptions(direct)).toHaveLength(1);
  await expect(devices.reportDevice(api, first, 'foreground')).resolves.toBeUndefined();
  await devices.removeSubscriptions(direct);
  expect(await devices.subscriptions(direct)).toEqual([]);
});

test('registration rejects an untrusted push destination before sending device or account credentials', async () => {
  await expect(devices.subscribeDevice(controlPlane('https://other.example.test').api, profile('cp', 'alice'),
    { preview: true, sound: false })).rejects.toThrow('Untrusted');
  expect(mockFetch).not.toHaveBeenCalled();
  expect(mockNative.remove).toHaveBeenCalled();
});

test('cloud logout retires the receiving key and invalidates a previously verified tap', async () => {
  const cloud = profile('one', 'alice');
  const item = await devices.subscribeDevice(controlPlane().api, cloud, { preview: true, sound: false });
  expect(mockFetch.mock.calls[0][1].headers).not.toHaveProperty('authorization');
  const tap = { senderPublicKey: item.grant.senderPublicKey, grantRevision: '1', id: 'ntf', instanceId: 'inst', sessionId: 'ses' };
  expect(await devices.originatingSubscription(tap, [profile('one', 'bob')])).toBeUndefined();
  expect(await devices.originatingSubscription(tap, [cloud])).toBeDefined();
  await devices.removeSubscriptions();
  expect(await devices.originatingSubscription(tap, [cloud])).toBeUndefined();
  expect(mockNative.remove).toHaveBeenCalledWith(item.alias, item.grant.senderPublicKey);
});

test('automatic subscription follows the selected control plane and remembers an explicit opt-out', async () => {
  const first = profile('one', 'alice');
  const second = profile('two', 'alice');
  second.identity.publicKeyFingerprint = 'other';
  const { api, request } = controlPlane();
  const item = await devices.subscribeDevice(api, first);
  expect(await devices.subscribeDevice(api, first)).toEqual(item);
  expect(request).toHaveBeenCalledTimes(2);
  await devices.selectNotificationProfile(second);
  expect(await devices.subscriptions(first)).toEqual([]);
  expect(mockFetch.mock.calls.at(-1)?.[0]).toMatch(/revoke$/);
  await devices.subscribeDevice(api, second);
  await devices.removeSubscriptions(second, true, api);
  expect(request.mock.calls.at(-1)?.[0].device.action).toBe('revoke');
  await expect(devices.subscribeDevice(api, second)).rejects.toThrow('disabled');
  expect(await devices.subscriptions(second)).toEqual([]);
  await devices.subscribeDevice(api, first);
  expect(await devices.subscriptions(first)).toHaveLength(1);
});

test('offline switch drops the old key immediately and retries only the retired grant on reconnection', async () => {
  const first = profile('one');
  const second = profile('two');
  const { api } = controlPlane();
  const item = await devices.subscribeDevice(api, first);
  mockFetch.mockRejectedValueOnce(new Error('offline'));
  await devices.selectNotificationProfile(second);
  expect(await devices.subscriptions(first)).toEqual([]);
  expect(mockNative.remove).toHaveBeenCalledWith(item.alias, item.grant.senderPublicKey);
  expect(JSON.parse(mockStore.get('revocations')!)).toEqual([{ grant: item.grant, origin: item.origin }]);
  const active = await devices.subscribeDevice(api, second);
  await devices.retryNotificationRevocations();
  expect(JSON.parse(String(mockFetch.mock.calls.at(-1)?.[1].body)).grantRevision).toBe(item.grant.grantRevision);
  expect(await devices.subscriptions(second)).toEqual([active]);
  expect(mockStore.get('revocations')).toBe('[]');
});

test('token rotation binds renewal to the existing grant and cannot resurrect a removed subscription', async () => {
  const { api, request } = controlPlane();
  const direct = profile('home');
  const first = await devices.subscribeDevice(api, direct, { preview: true, sound: true });
  mockNative.tokenVersion.mockResolvedValueOnce('second');
  const next = await devices.subscribeDevice(api, direct, first, first);
  expect(next.tokenVersion).toBe('second');
  expect(request.mock.calls[2][0].device).toMatchObject({ action: 'prepare', previousGrantRevision: first.grant.grantRevision });
  await devices.removeSubscriptions(direct);
  await expect(devices.subscribeDevice(api, direct, next, next)).rejects.toThrow('Subscription changed');
  expect(mockNative.token).toHaveBeenCalledTimes(2);
});

test('navigation never changes control planes, even on the same account', () => {
  const origin = profile('one', 'alice');
  const newer = profile('two', 'alice', 3);
  const active = profile('three', 'alice', 2);
  const direct = profile('one');
  const candidates = [profile('one', 'bob'), origin, direct, newer, active, profile('two')];
  expect(notificationProfiles(origin, candidates, active)).toEqual([]);
  expect(notificationProfiles(direct, candidates, active)).toEqual([]);
  expect(notificationProfiles(origin, candidates, origin)).toEqual([origin]);
});

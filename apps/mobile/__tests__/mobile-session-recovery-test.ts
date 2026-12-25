import type { MobileControlPlaneProfile } from '../src/control-plane/profile';
import { cloudAccountReauthenticationRoute, mobileSessionRecoveryRoute } from '../src/control-plane/session-recovery';

const profile: MobileControlPlaneProfile = {
  version: 1,
  identity: { controlPlaneId: 'control_plane_reauth', publicKeyFingerprint: `sha256:${'a'.repeat(43)}` },
  access: { kind: 'direct', origin: 'https://control.example.com', secureSessionKey: 'session.reauth' },
  capabilities: { authentication: 'required', aiSessions: true, nodes: true, instanceBoard: true, triggers: true },
  createdAt: '2026-09-09T00:00:00.000Z',
  updatedAt: '2026-09-09T00:00:00.000Z',
};

test('an expired direct session routes to in-place reauthentication', () => {
  expect(mobileSessionRecoveryRoute('session-expired', profile, '/inbox')).toEqual({
    pathname: '/control-planes/add',
    params: { reauthenticate: profile.identity.controlPlaneId },
  });
  expect(mobileSessionRecoveryRoute('connected', profile, '/inbox')).toBeUndefined();
  expect(mobileSessionRecoveryRoute('session-expired', profile, '/control-planes/add')).toBeUndefined();
});

test('an expired direct session does not interrupt switching to a Thandoff account', () => {
  const routes = ['/control-planes/add', '/cloud-account', '/cloud-account-totp', '/cloud-control-planes', '/cloud-account-security'];
  for (const pathname of routes) {
    expect(mobileSessionRecoveryRoute('session-expired', profile, pathname)).toBeUndefined();
  }
  expect(mobileSessionRecoveryRoute('session-expired', profile, '/inbox')?.params.reauthenticate).toBe(profile.identity.controlPlaneId);
});

test('a revoked account session offers the account sign-in route without trapping the login screen', () => {
  expect(cloudAccountReauthenticationRoute('/inbox')).toEqual({
    pathname: '/cloud-account',
    params: { reason: 'reauthentication' },
  });
  expect(cloudAccountReauthenticationRoute('/cloud-account')).toBeUndefined();
  expect(cloudAccountReauthenticationRoute('/cloud-account-totp')).toBeUndefined();
  expect(cloudAccountReauthenticationRoute('/cloud-control-planes')?.pathname).toBe('/cloud-account');
  expect(cloudAccountReauthenticationRoute('/cloud-account-security')?.pathname).toBe('/cloud-account');
});

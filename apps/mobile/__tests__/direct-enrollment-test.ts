import * as Crypto from 'expo-crypto';
import nacl from 'tweetnacl';
import { controlPlaneIdentitySigningInput } from '@task-handoff/protocol/control-plane-access';
import { DirectEnrollmentError, assertDirectIdentityCompatible, existingDirectControlPlaneProfile, loginDirectControlPlane, mobileSessionStorageKey, normalizeDirectControlPlaneOrigin, probeDirectControlPlane } from '../src/control-plane/direct-enrollment';

function base64Url(value: Uint8Array) {
  let binary = '';
  for (const byte of value) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

describe('direct Control Plane enrollment', () => {
  test('normalizes a secure origin', () => {
    expect(normalizeDirectControlPlaneOrigin(' https://control.example.com/ ')).toBe('https://control.example.com');
  });

  test.each([
    'http://control.example.com',
    'https://user:password@control.example.com',
    'https://control.example.com/api',
    'https://control.example.com?target=other',
    'javascript:alert(1)',
  ])('rejects unsafe target %s before probing', (input) => {
    expect(() => normalizeDirectControlPlaneOrigin(input)).toThrow(DirectEnrollmentError);
  });

  test('allows HTTP only when the caller explicitly enables test-mode access', () => {
    expect(normalizeDirectControlPlaneOrigin('http://127.0.0.1:8787', { allowInsecureHttp: true })).toBe('http://127.0.0.1:8787');
    expect(normalizeDirectControlPlaneOrigin('http://192.168.1.2:8787', { allowInsecureHttp: true })).toBe('http://192.168.1.2:8787');
    expect(() => normalizeDirectControlPlaneOrigin('http://192.168.1.2:8787')).toThrow('must use HTTPS');
  });

  test('blocks an origin whose saved signing identity changed', () => {
    const target = {
      origin: 'https://control.example.com',
      identity: {
        version: 1 as const,
        kind: 'control-plane' as const,
        controlPlaneId: 'control_plane_one',
        publicKey: { algorithm: 'Ed25519' as const, encoding: 'base64url' as const, value: 'a'.repeat(43), fingerprint: `sha256:${'b'.repeat(43)}` },
        capabilities: { authentication: 'required' as const, aiSessions: true, nodes: true, instanceBoard: true, triggers: true },
        protocolVersion: '2026-08-05',
        issuedAt: '2026-08-05T00:00:00.000Z',
        expiresAt: '2026-08-05T00:05:00.000Z',
      },
    };
    const existing = [{
      version: 1 as const,
      identity: { controlPlaneId: 'control_plane_one', publicKeyFingerprint: `sha256:${'c'.repeat(43)}` },
      access: { kind: 'direct' as const, origin: target.origin, secureSessionKey: 'session.old' },
      capabilities: target.identity.capabilities,
      createdAt: '2026-08-05T00:00:00.000Z',
      updatedAt: '2026-08-05T00:00:00.000Z',
    }];

    expect(() => assertDirectIdentityCompatible(target, existing)).toThrow('different signing identity');
  });

  test('recognizes the same signed identity as an address update instead of a duplicate profile', () => {
    const target = {
      origin: 'https://new.example.com',
      identity: {
        version: 1 as const, kind: 'control-plane' as const, controlPlaneId: 'cp',
        publicKey: { algorithm: 'Ed25519' as const, encoding: 'base64url' as const, value: 'a'.repeat(43), fingerprint: `sha256:${'b'.repeat(43)}` },
        capabilities: { authentication: 'required' as const, aiSessions: true, nodes: true, instanceBoard: true, triggers: true },
        protocolVersion: '2026-08-05', issuedAt: '2026-08-05T00:00:00.000Z', expiresAt: '2026-08-05T00:05:00.000Z',
      },
    };
    const profile = {
      version: 1 as const, identity: { controlPlaneId: 'cp', publicKeyFingerprint: target.identity.publicKey.fingerprint },
      access: { kind: 'direct' as const, origin: 'https://old.example.com', secureSessionKey: 'session.cp' }, capabilities: target.identity.capabilities,
      createdAt: '2026-08-05T00:00:00.000Z', updatedAt: '2026-08-05T00:00:00.000Z',
    };
    expect(existingDirectControlPlaneProfile(target, [profile])).toBe(profile);
  });

  test('isolates secure bearer keys by both signing key and Control Plane identity', async () => {
    const publicKey = { algorithm: 'Ed25519' as const, encoding: 'base64url' as const, value: 'a'.repeat(43), fingerprint: `sha256:${'b'.repeat(43)}` };
    await expect(mobileSessionStorageKey({ controlPlaneId: 'cp-a', publicKey })).resolves.not.toBe(
      await mobileSessionStorageKey({ controlPlaneId: 'cp-b', publicKey }),
    );
  });

  test('rejects TLS/network failures and non-Control-Plane targets before credentials', async () => {
    await expect(probeDirectControlPlane('https://control.example.com', { fetchImpl: jest.fn().mockRejectedValue(new Error('TLS failed')) })).rejects.toMatchObject({ code: 'DIRECT_TLS_OR_NETWORK_FAILED' });
    await expect(probeDirectControlPlane('https://control.example.com', { fetchImpl: jest.fn().mockResolvedValue(new Response(JSON.stringify({ data: { service: 'node-agent' } }), { status: 200 })) })).rejects.toMatchObject({ code: 'DIRECT_TARGET_NOT_CONTROL_PLANE' });
  });

  test('accepts a valid signed identity when the local clock is an hour off', async () => {
    const keys = nacl.sign.keyPair();
    const publicKeyValue = base64Url(keys.publicKey);
    const digest = await Crypto.digest(Crypto.CryptoDigestAlgorithm.SHA256, keys.publicKey.slice().buffer as ArrayBuffer);
    const identity = {
      version: 1 as const,
      kind: 'control-plane' as const,
      controlPlaneId: 'cp_skewed_clock',
      publicKey: { algorithm: 'Ed25519' as const, encoding: 'base64url' as const, value: publicKeyValue, fingerprint: `sha256:${base64Url(new Uint8Array(digest))}` },
      capabilities: { authentication: 'required' as const, aiSessions: true, nodes: true, instanceBoard: true, triggers: true },
      protocolVersion: '2026-08-05',
      issuedAt: new Date(Date.now() + 60 * 60_000).toISOString(),
      expiresAt: new Date(Date.now() + 2 * 60 * 60_000).toISOString(),
    };
    const signature = base64Url(nacl.sign.detached(new TextEncoder().encode(controlPlaneIdentitySigningInput(identity)), keys.secretKey));
    const fetchImpl = jest.fn().mockResolvedValue(new Response(JSON.stringify({ data: { payload: identity, signature } }), { status: 200, headers: { 'content-type': 'application/json' } }));

    await expect(probeDirectControlPlane('https://control.example.com', { fetchImpl })).resolves.toMatchObject({ identity });
  });

  test('still rejects an identity whose validity window is inverted', async () => {
    const keys = nacl.sign.keyPair();
    const publicKeyValue = base64Url(keys.publicKey);
    const digest = await Crypto.digest(Crypto.CryptoDigestAlgorithm.SHA256, keys.publicKey.slice().buffer as ArrayBuffer);
    const identity = {
      version: 1 as const,
      kind: 'control-plane' as const,
      controlPlaneId: 'cp_inverted_window',
      publicKey: { algorithm: 'Ed25519' as const, encoding: 'base64url' as const, value: publicKeyValue, fingerprint: `sha256:${base64Url(new Uint8Array(digest))}` },
      capabilities: { authentication: 'required' as const, aiSessions: true, nodes: true, instanceBoard: true, triggers: true },
      protocolVersion: '2026-08-05',
      issuedAt: new Date(Date.now() + 60 * 60_000).toISOString(),
      expiresAt: new Date(Date.now() + 30 * 60_000).toISOString(),
    };
    const signature = base64Url(nacl.sign.detached(new TextEncoder().encode(controlPlaneIdentitySigningInput(identity)), keys.secretKey));
    const fetchImpl = jest.fn().mockResolvedValue(new Response(JSON.stringify({ data: { payload: identity, signature } }), { status: 200, headers: { 'content-type': 'application/json' } }));

    await expect(probeDirectControlPlane('https://control.example.com', { fetchImpl })).rejects.toMatchObject({ code: 'DIRECT_IDENTITY_STALE' });
  });

  test('refuses auth-disabled public targets without sending a login request', async () => {
    const fetchImpl = jest.fn();
    const storage = { available: async () => true, get: async () => undefined, set: async () => undefined, remove: async () => undefined };
    const target = {
      origin: 'https://control.example.com',
      identity: {
        version: 1 as const, kind: 'control-plane' as const, controlPlaneId: 'cp',
        publicKey: { algorithm: 'Ed25519' as const, encoding: 'base64url' as const, value: 'a'.repeat(43), fingerprint: `sha256:${'b'.repeat(43)}` },
        capabilities: { authentication: 'disabled' as const, aiSessions: true, nodes: true, instanceBoard: true, triggers: true },
        protocolVersion: '2026-08-05', issuedAt: '2026-08-05T00:00:00.000Z', expiresAt: '2026-08-05T00:05:00.000Z',
      },
    };
    await expect(loginDirectControlPlane(target, { username: 'admin', password: 'secret' }, storage, { fetchImpl })).rejects.toMatchObject({ code: 'DIRECT_AUTH_REQUIRED' });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  test('preserves the temporary-password requirement returned by the verified Control Plane', async () => {
    const storage = { available: async () => true, get: async () => 'device-test', set: async () => undefined, remove: async () => undefined };
    const target = {
      origin: 'https://control.example.com',
      identity: {
        version: 1 as const, kind: 'control-plane' as const, controlPlaneId: 'cp',
        publicKey: { algorithm: 'Ed25519' as const, encoding: 'base64url' as const, value: 'a'.repeat(43), fingerprint: `sha256:${'b'.repeat(43)}` },
        capabilities: { authentication: 'required' as const, aiSessions: true, nodes: true, instanceBoard: true, triggers: true },
        protocolVersion: '2026-08-05', issuedAt: '2026-08-05T00:00:00.000Z', expiresAt: '2026-08-05T00:05:00.000Z',
      },
    };
    const fetchImpl = jest.fn().mockResolvedValue(new Response(JSON.stringify({
      error: { code: 'AUTH_PASSWORD_CHANGE_REQUIRED', message: 'Change the temporary password first.' },
    }), { status: 403, headers: { 'content-type': 'application/json' } }));

    await expect(loginDirectControlPlane(target, { username: 'admin', password: 'temporary-password' }, storage, { fetchImpl })).rejects.toMatchObject({
      code: 'AUTH_PASSWORD_CHANGE_REQUIRED',
      message: 'Change the temporary password first.',
      retryable: false,
      status: 403,
    });
  });

  test('reauthentication replaces the credential for the same verified profile in place', async () => {
    const values = new Map<string, string>([['mobile-device-id', 'device-test']]);
    const storage = {
      available: async () => true,
      get: async (key: string) => values.get(key),
      set: async (key: string, value: string) => { values.set(key, value); },
      remove: async (key: string) => { values.delete(key); },
    };
    const target = {
      origin: 'https://control.example.com',
      identity: {
        version: 1 as const, kind: 'control-plane' as const, controlPlaneId: 'cp',
        publicKey: { algorithm: 'Ed25519' as const, encoding: 'base64url' as const, value: 'a'.repeat(43), fingerprint: `sha256:${'b'.repeat(43)}` },
        capabilities: { authentication: 'required' as const, aiSessions: true, nodes: true, instanceBoard: true, triggers: true },
        protocolVersion: '2026-09-09', issuedAt: '2026-09-09T00:00:00.000Z', expiresAt: '2026-09-09T00:05:00.000Z',
      },
    };
    const secureSessionKey = await mobileSessionStorageKey(target.identity);
    values.set(secureSessionKey, 'expired-token');
    const fetchImpl = jest.fn().mockResolvedValue(new Response(JSON.stringify({ data: {
      sessionToken: 'replacement-mobile-session-token-that-is-long-enough',
      session: {
        id: 'msess_reauthenticated', userId: 'user_1', identityId: 'identity_1', clientType: 'mobile',
        createdAt: '2026-09-09T00:00:00.000Z', expiresAt: '2026-09-23T00:00:00.000Z',
        device: { id: 'device-test', name: 'Phone', platform: 'ios' },
        user: { id: 'user_1', displayName: 'Admin', primaryUsername: 'admin', status: 'active', createdAt: '2026-09-09T00:00:00.000Z', updatedAt: '2026-09-09T00:00:00.000Z' },
      },
      authorization: { userId: 'user_1', identityId: 'identity_1', roleIds: ['role_admin'], permissionIds: [], nodeScope: { kind: 'all' }, authorizationRevision: 1 },
    } }), { status: 200, headers: { 'content-type': 'application/json' } }));

    const profile = await loginDirectControlPlane(target, { username: 'admin', password: 'password123' }, storage, { fetchImpl });
    expect(profile.identity.controlPlaneId).toBe(target.identity.controlPlaneId);
    expect(profile.access).toEqual({ kind: 'direct', origin: target.origin, secureSessionKey });
    expect(values.get(secureSessionKey)).toBe('replacement-mobile-session-token-that-is-long-enough');
  });
});

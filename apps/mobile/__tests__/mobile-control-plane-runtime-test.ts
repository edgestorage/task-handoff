import type { ControlPlaneClient } from '@task-handoff/control-plane-client';
import { controlPlaneIdentitySigningInput } from '@task-handoff/protocol/control-plane-access';
import * as Crypto from 'expo-crypto';
import nacl from 'tweetnacl';
import type { CloudClientTrustOutcome } from '@task-handoff/cloud-contracts/mobile';

import type { MobileControlPlaneProfile } from '../src/control-plane/profile';
import { MobileStoryListController } from '../src/stories/list-controller';
import { MobileDeviceTrustError } from '../src/control-plane/device-trust-error';
import {
  MOBILE_BACKGROUND_CONNECTION_GRACE_MS,
  MobileControlPlaneConnectionCoordinator,
  type MobileControlPlaneDomain,
} from '../src/control-plane/use-mobile-control-plane-runtime';
import type {
  MobileControlPlaneEventHandlers,
  MobileControlPlaneTransport,
} from '../src/control-plane/transport';
import { MobileControlPlaneTransportError } from '../src/control-plane/transport';
import { diagnosticLog } from '../src/observability/diagnostic-logs';

const profile: MobileControlPlaneProfile = {
  version: 1,
  identity: {
    controlPlaneId: 'control_plane_runtime',
    publicKeyFingerprint: `sha256:${'b'.repeat(43)}`,
    protocolVersion: '2026-08-05',
  },
  access: { kind: 'direct', origin: 'https://control.example.com', secureSessionKey: 'session.runtime' },
  capabilities: { authentication: 'required', aiSessions: true, nodes: true, instanceBoard: true, triggers: true },
  createdAt: '2026-08-05T00:00:00.000Z',
  updatedAt: '2026-08-05T00:00:00.000Z',
};

async function flushCoordinator() {
  jest.runAllTicks();
  for (let index = 0; index < 32; index += 1) await Promise.resolve();
}

function domain(key: string, topics: string[], background = false): MobileControlPlaneDomain {
  return {
    key,
    topics,
    snapshotTopics: topics,
    background,
    start: jest.fn().mockResolvedValue(undefined),
    stop: jest.fn(),
    offline: jest.fn(),
    onEvent: jest.fn(),
    onConnectionError: jest.fn(),
  };
}

function harness(selected: MobileControlPlaneProfile = profile) {
  let handlers: MobileControlPlaneEventHandlers | undefined;
  const close = jest.fn();
  const updateTopics = jest.fn((topics: readonly string[]) => { if (handlers) handlers.topics = [...topics]; });
  const updateAiSessionTransient = jest.fn();
  const revalidate = jest.fn().mockResolvedValue(undefined);
  const ready = new Set<() => void>();
  const suspend = jest.fn();
  const authorizeDeviceTrustRetry = jest.fn();
  const connectEvents = jest.fn((next: MobileControlPlaneEventHandlers) => {
    handlers = next;
    next.onOpen();
    return { close, updateTopics, updateAiSessionTransient };
  });
  const authSession = jest.fn().mockResolvedValue({ authenticated: true });
  const renewMobileSession = jest.fn().mockResolvedValue({ expiresAt: '2026-09-12T00:00:00.000Z' });
  const identity = jest.fn().mockResolvedValue({ data: { payload: {
    version: 1,
    kind: 'control-plane',
    controlPlaneId: profile.identity.controlPlaneId,
    publicKey: { algorithm: 'Ed25519', encoding: 'base64url', value: 'a'.repeat(43), fingerprint: profile.identity.publicKeyFingerprint },
    capabilities: { ...profile.capabilities, stories: true },
    protocolVersion: profile.identity.protocolVersion,
    issuedAt: '2026-09-02T00:00:00.000Z',
    expiresAt: '2026-09-02T00:05:00.000Z',
  }, signature: 'a'.repeat(86) } });
  const api = { auth: { session: authSession, identity, renewMobileSession } } as unknown as ControlPlaneClient;
  const transport = {
    profile,
    revalidate,
    subscribeReady(listener: () => void) {
      ready.add(listener);
      return () => ready.delete(listener);
    },
    suspend,
    authorizeDeviceTrustRetry,
    connectEvents,
  } as unknown as MobileControlPlaneTransport;
  return {
    coordinator: new MobileControlPlaneConnectionCoordinator(selected, api, transport),
    ready,
    authSession,
    authorizeDeviceTrustRetry,
    close,
    connectEvents,
    identity,
    renewMobileSession,
    get handlers() { return handlers; },
    revalidate,
    suspend,
    updateAiSessionTransient,
    updateTopics,
  };
}

function trustOutcome(state: CloudClientTrustOutcome['state'], overrides: Partial<CloudClientTrustOutcome> = {}): CloudClientTrustOutcome {
  const now = Date.now();
  return {
    protocolVersion: '2026-10-26',
    audience: 'task-handoff:cloud-device-trust',
    state,
    ...(state === 'pending' ? { reason: 'first-seen' as const, requestId: 'devtrust_pending' } : {}),
    controlPlaneId: profile.identity.controlPlaneId,
    bindingId: 'binding_a',
    ticketId: 'rtt_ticket_a',
    accountId: 'account_a',
    deviceSessionId: 'device_a',
    controlPlanePublicKey: 'q'.repeat(43),
    device: { name: 'Test phone', kind: 'mobile', platform: 'test', version: '1.0.0' },
    devicePublicKeyFingerprint: `sha256:${'p'.repeat(43)}`,
    comparisonCode: 'ABCD-EFGH-JKMN-NPQR',
    issuedAt: new Date(now).toISOString(),
    expiresAt: new Date(now + 60 * 60_000).toISOString(),
    signature: 's'.repeat(86),
    ...overrides,
  };
}

describe('MobileControlPlaneConnectionCoordinator', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => {
    jest.restoreAllMocks();
    jest.useRealTimers();
  });

  test('releases each topic loading state after its snapshot, independently of slower domains and socket open', async () => {
    const runtime = harness();
    let openSocket: (() => void) | undefined;
    let failSocket: (() => void) | undefined;
    runtime.connectEvents.mockImplementation((handlers) => {
      openSocket = handlers.onOpen;
      failSocket = () => handlers.onError(new MobileControlPlaneTransportError('DISCONNECTED', 'Disconnected', true));
      return { close: runtime.close, updateTopics: runtime.updateTopics, updateAiSessionTransient: runtime.updateAiSessionTransient };
    });
    let finishSlow: (() => void) | undefined;
    const slow = domain('apps', ['app.sessions']);
    slow.start = jest.fn(() => new Promise<void>((resolve) => { finishSlow = resolve; }));
    runtime.coordinator.register(domain('ai', ['ai.sessions']));
    runtime.coordinator.register(slow);
    runtime.coordinator.setEnvironment({ foreground: true });
    const listener = jest.fn();
    runtime.coordinator.subscribe(listener);
    await flushCoordinator();

    expect(runtime.coordinator.snapshot().phase).toBe('loading');
    expect(runtime.coordinator.isTopicSyncing('ai.sessions')).toBe(false);
    expect(runtime.coordinator.isTopicSyncing('app.sessions')).toBe(true);
    expect(runtime.connectEvents).not.toHaveBeenCalled();
    listener.mockClear();
    finishSlow?.();
    await flushCoordinator();
    expect(listener).toHaveBeenCalled();
    expect(runtime.connectEvents).toHaveBeenCalledTimes(1);
    expect(runtime.coordinator.snapshot().phase).toBe('loading');
    expect(runtime.coordinator.isTopicSyncing('app.sessions')).toBe(false);

    openSocket?.();
    expect(runtime.coordinator.snapshot().phase).toBe('connected');
    failSocket?.();
    expect(runtime.coordinator.snapshot().phase).toBe('reconnecting');
    expect(runtime.coordinator.isTopicSyncing('ai.sessions')).toBe(true);
    expect(runtime.coordinator.isTopicSyncing('app.sessions')).toBe(true);
    runtime.coordinator.stop();
  });

  test('Story list readiness does not wait for approval or detail consumers of the same event topic', async () => {
    const runtime = harness();
    let finishApproval!: () => void;
    const list = domain('stories-list', ['stories']);
    const approval = domain('mobile-approval-center', ['stories']);
    approval.snapshotTopics = undefined;
    approval.start = jest.fn(() => new Promise<void>((resolve) => { finishApproval = resolve; }));
    const detail = domain('story-detail', ['stories']);
    detail.snapshotTopics = undefined;
    runtime.coordinator.register(list);
    runtime.coordinator.register(approval);
    runtime.coordinator.register(detail);
    runtime.coordinator.setEnvironment({ foreground: true });
    await flushCoordinator();
    expect(runtime.coordinator.snapshot().phase).toBe('loading');
    expect(runtime.coordinator.isTopicSyncing('stories')).toBe(false);
    finishApproval();
    await flushCoordinator();
    runtime.coordinator.stop();
  });

  test('shared Story ownership survives an immediate consumer remount without another snapshot request', async () => {
    const runtime = harness();
    const list = jest.fn().mockResolvedValue({ stories: [], unavailableNodeIds: [] });
    const stories = new MobileStoryListController({ stories: { list } } as unknown as ControlPlaneClient);
    const release = stories.acquire(runtime.coordinator);
    runtime.coordinator.setEnvironment({ foreground: true });
    await flushCoordinator();
    expect(list).toHaveBeenCalledTimes(1);
    release();
    const releaseAgain = stories.acquire(runtime.coordinator);
    await flushCoordinator();
    expect(stories.snapshot().phase).toBe('ready');
    expect(list).toHaveBeenCalledTimes(1);
    releaseAgain();
    await flushCoordinator();
    expect(stories.snapshot().phase).toBe('offline');
    runtime.coordinator.stop();
  });

  test('a suspended snapshot completion cannot finish the next foreground recovery', async () => {
    const runtime = harness();
    const completions: (() => void)[] = [];
    const ai = domain('ai', ['ai.sessions']);
    ai.start = jest.fn(() => new Promise<void>((resolve) => { completions.push(resolve); }));
    runtime.coordinator.register(ai);
    runtime.coordinator.setEnvironment({ foreground: true });
    await flushCoordinator();
    expect(completions).toHaveLength(1);
    runtime.coordinator.setEnvironment({ foreground: false });
    jest.advanceTimersByTime(MOBILE_BACKGROUND_CONNECTION_GRACE_MS);
    await flushCoordinator();
    runtime.coordinator.setEnvironment({ foreground: true });
    await flushCoordinator();
    expect(completions).toHaveLength(2);
    completions[0]();
    await flushCoordinator();
    expect(runtime.coordinator.isTopicSyncing('ai.sessions')).toBe(true);
    completions[1]();
    await flushCoordinator();
    expect(runtime.coordinator.isTopicSyncing('ai.sessions')).toBe(false);
    runtime.coordinator.stop();
  });

  test.each(['cloud', 'direct', 'wrong-key', 'tampered'])('resolves push for a cloud directory ID distinct from the signed local ID: %s', async (mode) => {
    const keys = nacl.sign.keyPair();
    const encode = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
    const digest = await Crypto.digest(Crypto.CryptoDigestAlgorithm.SHA256, keys.publicKey.slice().buffer as ArrayBuffer);
    const fingerprint = `sha256:${encode(new Uint8Array(digest))}`;
    const runtime = harness({ ...profile,
      identity: { ...profile.identity, controlPlaneId: 'cp_directory', publicKeyFingerprint: mode === 'wrong-key' ? profile.identity.publicKeyFingerprint : fingerprint },
      access: mode === 'direct' ? profile.access : { kind: 'cloud-relay', serviceOrigin: 'https://cloud.example.com', bindingId: 'binding', bindingRevision: 1,
        accountSession: { id: 'account', secureCredentialKey: 'credential' }, transport: { request: true, stream: true, webSocket: true } },
    });
    const { data } = await runtime.identity();
    Object.assign(data.payload.publicKey, { value: encode(keys.publicKey), fingerprint });
    data.payload.capabilities.notificationPush = true;
    data.signature = encode(nacl.sign.detached(new TextEncoder().encode(controlPlaneIdentitySigningInput(data.payload)), keys.secretKey));
    if (mode === 'tampered') data.payload.capabilities.stories = false;
    runtime.identity.mockResolvedValue({ data });
    runtime.coordinator.register(domain('ai', ['ai.sessions']));
    runtime.coordinator.setEnvironment({ foreground: true, connected: true });
    await flushCoordinator();
    expect(runtime.coordinator.currentCapabilities.notificationPush).toBe(mode === 'cloud');
    expect(runtime.coordinator.liveActivityCapability).toBe(mode === 'cloud' ? false : undefined);
    expect(runtime.coordinator.snapshot().phase).toBe('connected');
    runtime.coordinator.stop();
  });

  test('a lost identity response leaves activity support unknown until a verified reconnect', async () => {
    const runtime = harness();
    const identity = await runtime.identity();
    identity.data.payload.capabilities.liveActivities = true;
    runtime.identity.mockResolvedValue(identity);
    runtime.coordinator.register(domain('ai', ['ai.sessions']));
    runtime.coordinator.setEnvironment({ foreground: true });
    await flushCoordinator();
    expect(runtime.coordinator.liveActivityCapability).toBe(true);
    runtime.identity.mockRejectedValueOnce(new MobileControlPlaneTransportError('RELAY_SOCKET_ERROR', 'Reset', true));
    runtime.handlers?.onClose();
    jest.advanceTimersByTime(0);
    await flushCoordinator();
    expect(runtime.coordinator.snapshot().phase).toBe('connected');
    expect(runtime.coordinator.liveActivityCapability).toBeUndefined();
    runtime.handlers?.onClose();
    jest.advanceTimersByTime(250);
    await flushCoordinator();
    expect(runtime.coordinator.liveActivityCapability).toBe(true);
    runtime.coordinator.stop();
  });

  test('starts multiple domains through one authentication and event connection', async () => {
    const runtime = harness();
    const ai = domain('ai', ['ai.sessions'], true);
    const directories = domain('directories', ['instances', 'nodes']);
    const apps = domain('apps', ['app.sessions']);

    runtime.coordinator.setEnvironment({ foreground: true, connected: true });
    runtime.coordinator.register(ai);
    runtime.coordinator.register(directories);
    runtime.coordinator.register(apps);
    await flushCoordinator();

    expect(runtime.revalidate).toHaveBeenCalledTimes(1);
    expect(runtime.renewMobileSession).toHaveBeenCalledTimes(1);
    expect(runtime.authSession).toHaveBeenCalledTimes(1);
    expect(runtime.identity).toHaveBeenCalledTimes(1);
    expect(runtime.coordinator.currentCapabilities.stories).toBe(true);
    expect(ai.start).toHaveBeenCalledTimes(1);
    expect(directories.start).toHaveBeenCalledTimes(1);
    expect(apps.start).toHaveBeenCalledTimes(1);
    expect(runtime.connectEvents).toHaveBeenCalledTimes(1);
    expect(runtime.connectEvents.mock.calls[0][0].topics).toEqual(['ai.sessions', 'app.sessions', 'instances', 'nodes']);
    expect(runtime.coordinator.snapshot().phase).toBe('connected');

    runtime.handlers?.onClose();
    jest.advanceTimersByTime(1_000);
    await flushCoordinator();

    expect(runtime.revalidate).toHaveBeenCalledTimes(2);
    expect(runtime.renewMobileSession).toHaveBeenCalledTimes(2);
    expect(runtime.authSession).toHaveBeenCalledTimes(2);
    expect(runtime.connectEvents).toHaveBeenCalledTimes(2);
    runtime.coordinator.stop();
  });

  test('records connection stages and time to open the event subscription', async () => {
    const info = jest.spyOn(diagnosticLog, 'info');
    const runtime = harness();
    let openEvents: (() => void) | undefined;
    runtime.connectEvents.mockImplementationOnce((handlers) => {
      openEvents = handlers.onOpen;
      return { close: runtime.close, updateTopics: runtime.updateTopics, updateAiSessionTransient: runtime.updateAiSessionTransient };
    });
    runtime.coordinator.setEnvironment({ foreground: true, connected: true });
    runtime.coordinator.register(domain('directories', ['nodes']));
    await flushCoordinator();

    const connection = info.mock.calls.find(([event]) => event === 'runtime.connect.start')?.[1];
    const expectedStages = [
      'runtime.transport.revalidate.end', 'runtime.auth.renew.end', 'runtime.auth.session.end', 'runtime.auth.identity.end',
    ];
    expect(connection?.connectionId).toEqual(expect.any(String));
    for (const event of expectedStages) {
      expect(info).toHaveBeenCalledWith(event, expect.objectContaining({
        connectionId: connection?.connectionId, durationMs: expect.any(Number), outcome: 'completed',
      }));
    }
    expect(info).toHaveBeenCalledWith('runtime.domain.load.end', expect.objectContaining({
      controlPlaneId: connection?.controlPlaneId, connectionSequence: connection?.connectionSequence, domainKey: 'directories',
    }));
    expect(info).toHaveBeenCalledWith('runtime.events.subscribe.start', { connectionId: connection?.connectionId, topicCount: 1 });
    expect(openEvents).toBeDefined();
    jest.advanceTimersByTime(150);
    openEvents?.();
    expect(info).toHaveBeenCalledWith('runtime.connected', expect.objectContaining({
      connectionId: connection?.connectionId, eventSubscribeMs: 150,
    }));
    runtime.coordinator.stop();
  });

  test('shows a pending device trust request and resumes automatically after approval', async () => {
    const runtime = harness();
    const ai = domain('ai', ['ai.sessions']);
    runtime.revalidate.mockRejectedValueOnce(new MobileDeviceTrustError(trustOutcome('pending')));
    let releaseSession: ((value: { authenticated: boolean }) => void) | undefined;
    runtime.authSession.mockImplementationOnce(() => new Promise((resolve) => { releaseSession = resolve; }));

    runtime.coordinator.setEnvironment({ foreground: true, connected: true });
    runtime.coordinator.register(ai);
    await flushCoordinator();

    expect(runtime.coordinator.snapshot()).toMatchObject({
      phase: 'waiting-device-approval',
      deviceTrust: { state: 'pending', requestId: 'devtrust_pending' },
    });
    expect(ai.onConnectionError).not.toHaveBeenCalledWith(expect.objectContaining({ code: 'CLOUD_DEVICE_TRUST_REQUIRED' }));
    expect(runtime.revalidate).toHaveBeenCalledTimes(1);

    jest.advanceTimersByTime(1_999);
    await flushCoordinator();
    expect(runtime.revalidate).toHaveBeenCalledTimes(1);
    jest.advanceTimersByTime(1);
    await flushCoordinator();
    expect(runtime.revalidate).toHaveBeenCalledTimes(2);
    expect(runtime.coordinator.snapshot().phase).toBe('waiting-device-approval');

    releaseSession?.({ authenticated: true });
    await flushCoordinator();
    expect(runtime.coordinator.snapshot().phase).toBe('connected');
    expect(runtime.connectEvents).toHaveBeenCalledTimes(1);
    runtime.coordinator.stop();
  });

  test('stops automatic reconnects after rejection and only retries on explicit request', async () => {
    const runtime = harness();
    const ai = domain('ai', ['ai.sessions']);
    runtime.revalidate.mockRejectedValueOnce(new MobileDeviceTrustError(trustOutcome('rejected', {
      reason: 'admin-rejected',
      requestId: 'devtrust_rejected',
    })));

    runtime.coordinator.setEnvironment({ foreground: true, connected: true });
    runtime.coordinator.register(ai);
    await flushCoordinator();
    expect(runtime.coordinator.snapshot()).toMatchObject({ phase: 'rejected', deviceTrust: { requestId: 'devtrust_rejected' } });

    jest.advanceTimersByTime(60_000);
    await flushCoordinator();
    expect(runtime.revalidate).toHaveBeenCalledTimes(1);

    runtime.coordinator.setEnvironment({ foreground: false, connected: false });
    await flushCoordinator();
    runtime.coordinator.setEnvironment({ foreground: true, connected: true });
    await flushCoordinator();
    expect(runtime.revalidate).toHaveBeenCalledTimes(1);
    expect(runtime.coordinator.snapshot().phase).toBe('rejected');

    runtime.revalidate.mockResolvedValue(undefined);
    expect(runtime.coordinator.retryDeviceTrust()).toBe(true);
    await flushCoordinator();

    expect(runtime.authorizeDeviceTrustRetry).toHaveBeenCalledTimes(1);
    expect(runtime.revalidate).toHaveBeenCalledTimes(2);
    expect(runtime.coordinator.snapshot().phase).toBe('connected');
    runtime.coordinator.stop();
  });

  test('treats stale shared authorization as terminal until the user retries', async () => {
    const runtime = harness();
    const ai = domain('ai', ['ai.sessions']);
    runtime.revalidate.mockRejectedValueOnce(new MobileDeviceTrustError(trustOutcome('rejected', {
      reason: 'authorization-stale',
    })));

    runtime.coordinator.setEnvironment({ foreground: true, connected: true });
    runtime.coordinator.register(ai);
    await flushCoordinator();
    expect(runtime.coordinator.snapshot()).toMatchObject({
      phase: 'rejected',
      deviceTrust: { state: 'rejected', reason: 'authorization-stale' },
    });

    jest.advanceTimersByTime(60_000);
    await flushCoordinator();
    expect(runtime.revalidate).toHaveBeenCalledTimes(1);

    runtime.revalidate.mockResolvedValue(undefined);
    expect(runtime.coordinator.retryDeviceTrust()).toBe(true);
    await flushCoordinator();
    expect(runtime.authorizeDeviceTrustRetry).toHaveBeenCalledTimes(1);
    expect(runtime.revalidate).toHaveBeenCalledTimes(2);
    expect(runtime.coordinator.snapshot().phase).toBe('connected');
    runtime.coordinator.stop();
  });

  test('moves an unapproved request to expired locally when its TTL ends', async () => {
    const runtime = harness();
    const ai = domain('ai', ['ai.sessions']);
    runtime.revalidate.mockRejectedValueOnce(new MobileDeviceTrustError(trustOutcome('pending', {
      expiresAt: new Date(Date.now() + 1_000).toISOString(),
    })));

    runtime.coordinator.setEnvironment({ foreground: true, connected: true });
    runtime.coordinator.register(ai);
    await flushCoordinator();
    expect(runtime.coordinator.snapshot().phase).toBe('waiting-device-approval');

    jest.advanceTimersByTime(1_000);
    await flushCoordinator();
    expect(runtime.coordinator.snapshot().phase).toBe('expired');
    jest.advanceTimersByTime(60_000);
    await flushCoordinator();
    expect(runtime.revalidate).toHaveBeenCalledTimes(1);
    runtime.coordinator.stop();
  });

  test('does not offer a retry for an unsupported client trust result', async () => {
    const runtime = harness();
    const ai = domain('ai', ['ai.sessions']);
    runtime.revalidate.mockRejectedValueOnce(new MobileDeviceTrustError(trustOutcome('trust-required', {
      reason: 'unsupported-client',
      requestId: undefined,
    })));

    runtime.coordinator.setEnvironment({ foreground: true, connected: true });
    runtime.coordinator.register(ai);
    await flushCoordinator();
    expect(runtime.coordinator.snapshot().phase).toBe('trust-required');
    expect(runtime.coordinator.retryDeviceTrust()).toBe(false);
    expect(runtime.authorizeDeviceTrustRetry).not.toHaveBeenCalled();
    runtime.coordinator.stop();
  });

  test('route domain registration during authentication joins the startup without restarting', async () => {
    const runtime = harness();
    const ai = domain('ai', ['ai.sessions'], true);
    const directories = domain('directories', ['instances', 'nodes']);
    let releaseFirstSession: ((value: { authenticated: boolean }) => void) | undefined;
    runtime.authSession.mockImplementationOnce(() => new Promise((resolve) => { releaseFirstSession = resolve; }));

    runtime.coordinator.setEnvironment({ foreground: true, connected: true });
    runtime.coordinator.register(ai);
    await flushCoordinator();
    expect(runtime.authSession).toHaveBeenCalledTimes(1);

    runtime.coordinator.register(directories);
    await flushCoordinator();
    expect(runtime.coordinator.snapshot().phase).toBe('verifying');
    expect(runtime.revalidate).toHaveBeenCalledTimes(1);
    expect(runtime.authSession).toHaveBeenCalledTimes(1);
    expect(ai.start).not.toHaveBeenCalled();
    expect(directories.start).not.toHaveBeenCalled();
    expect(runtime.connectEvents).not.toHaveBeenCalled();

    releaseFirstSession?.({ authenticated: true });
    await flushCoordinator();
    expect(runtime.authSession).toHaveBeenCalledTimes(1);
    expect(ai.start).toHaveBeenCalledTimes(1);
    expect(directories.start).toHaveBeenCalledTimes(1);
    expect(runtime.connectEvents).toHaveBeenCalledTimes(1);
    expect(runtime.connectEvents.mock.calls[0][0].topics).toEqual(['ai.sessions', 'instances', 'nodes']);
    expect(runtime.coordinator.snapshot().phase).toBe('connected');
    runtime.coordinator.stop();
  });

  test('route registration during transport verification keeps the startup attempt alive', async () => {
    const runtime = harness();
    const ai = domain('ai', ['ai.sessions'], true);
    const directories = domain('directories', ['instances', 'nodes']);
    let firstSignal: AbortSignal | undefined;
    let releaseRevalidation: (() => void) | undefined;
    runtime.revalidate.mockImplementationOnce((signal?: AbortSignal) => new Promise<void>((resolve) => {
      firstSignal = signal;
      releaseRevalidation = resolve;
    }));

    runtime.coordinator.setEnvironment({ foreground: true, connected: true });
    runtime.coordinator.register(ai);
    await flushCoordinator();
    expect(runtime.revalidate).toHaveBeenCalledTimes(1);
    expect(runtime.authSession).not.toHaveBeenCalled();

    runtime.coordinator.register(directories);
    await flushCoordinator();
    expect(firstSignal?.aborted).toBe(false);
    expect(runtime.revalidate).toHaveBeenCalledTimes(1);
    expect(runtime.authSession).not.toHaveBeenCalled();
    expect(runtime.connectEvents).not.toHaveBeenCalled();

    releaseRevalidation?.();
    await flushCoordinator();
    expect(runtime.revalidate).toHaveBeenCalledTimes(1);
    expect(runtime.authSession).toHaveBeenCalledTimes(1);
    expect(ai.start).toHaveBeenCalledTimes(1);
    expect(directories.start).toHaveBeenCalledTimes(1);
    expect(runtime.connectEvents).toHaveBeenCalledTimes(1);
    expect(runtime.connectEvents.mock.calls[0][0].topics).toEqual(['ai.sessions', 'instances', 'nodes']);
    expect(runtime.coordinator.snapshot().phase).toBe('connected');
    runtime.coordinator.stop();
  });

  test('an offline node in a page joining startup does not block other snapshots or events', async () => {
    const runtime = harness();
    const ai = domain('ai', ['ai.sessions']);
    let finish!: () => void;
    jest.mocked(ai.start).mockImplementationOnce(() => new Promise<void>((resolve) => { finish = resolve; }));
    runtime.coordinator.register(ai);
    runtime.coordinator.setEnvironment({ foreground: true });
    await flushCoordinator();
    const page = domain('decisions', ['stories', 'node.state']);
    page.scope = 'page';
    const offline = new MobileControlPlaneTransportError('CONTROL_PLANE_INTERNAL_ERROR', 'Offline node', true, 503);
    page.start = jest.fn().mockRejectedValue(offline);
    runtime.coordinator.register(page);
    await flushCoordinator();
    finish();
    await flushCoordinator();
    expect(runtime.coordinator.snapshot().phase).toBe('connected');
    expect(page.onConnectionError).toHaveBeenCalledWith(offline);
    expect(ai.onConnectionError).not.toHaveBeenCalled();
    expect(runtime.handlers?.topics).toEqual(['ai.sessions', 'node.state', 'stories']);
    runtime.handlers?.onClose();
    jest.advanceTimersByTime(0);
    await flushCoordinator();
    expect(runtime.coordinator.snapshot().phase).toBe('connected');
    expect(page.start).toHaveBeenCalledTimes(2);
    runtime.coordinator.stop();
  });

  test('a failed shared snapshot still prevents event subscription', async () => {
    const runtime = harness();
    const ai = domain('ai', ['ai.sessions']);
    ai.start = jest.fn().mockRejectedValue(new Error('snapshot failed'));
    runtime.coordinator.register(ai);
    runtime.coordinator.setEnvironment({ foreground: true });
    await flushCoordinator();
    expect(runtime.coordinator.snapshot().phase).toBe('reconnecting');
    expect(runtime.connectEvents).not.toHaveBeenCalled();
    runtime.coordinator.stop();
  });

  test('page isolation does not suppress a device trust challenge during startup', async () => {
    const runtime = harness();
    const page = domain('decisions', ['stories']);
    page.scope = 'page';
    jest.mocked(page.start).mockRejectedValueOnce(new MobileDeviceTrustError(trustOutcome('pending')));
    runtime.coordinator.register(page);
    runtime.coordinator.setEnvironment({ foreground: true });
    await flushCoordinator();
    expect(runtime.coordinator.snapshot().phase).toBe('waiting-device-approval');
    expect(runtime.connectEvents).not.toHaveBeenCalled();
    expect(runtime.ready.size).toBe(0);
    runtime.coordinator.stop();
  });

  test('route removal during startup drops the domain before events connect', async () => {
    const runtime = harness();
    const ai = domain('ai', ['ai.sessions'], true);
    const detail = domain('ai-session-detail', ['ai.sessions']);
    let releaseSession: ((value: { authenticated: boolean }) => void) | undefined;
    runtime.authSession.mockImplementationOnce(() => new Promise((resolve) => { releaseSession = resolve; }));

    runtime.coordinator.setEnvironment({ foreground: true, connected: true });
    runtime.coordinator.register(ai);
    const unregisterDetail = runtime.coordinator.register(detail);
    await flushCoordinator();
    unregisterDetail();
    await flushCoordinator();

    releaseSession?.({ authenticated: true });
    await flushCoordinator();

    expect(runtime.revalidate).toHaveBeenCalledTimes(1);
    expect(runtime.authSession).toHaveBeenCalledTimes(1);
    expect(detail.stop).toHaveBeenCalledTimes(1);
    expect(detail.start).not.toHaveBeenCalled();
    expect(ai.start).toHaveBeenCalledTimes(1);
    expect(runtime.connectEvents).toHaveBeenCalledTimes(1);
    expect(runtime.connectEvents.mock.calls[0][0].topics).toEqual(['ai.sessions']);
    expect(runtime.coordinator.snapshot().phase).toBe('connected');
    runtime.coordinator.stop();
  });

  test('keeps the connection through a short background interruption', async () => {
    const runtime = harness();
    const ai = domain('ai', ['ai.sessions'], true);
    runtime.coordinator.setEnvironment({ foreground: true, connected: true });
    runtime.coordinator.register(ai);
    await flushCoordinator();
    expect(runtime.coordinator.snapshot().phase).toBe('connected');

    runtime.coordinator.setEnvironment({ foreground: false });
    jest.advanceTimersByTime(MOBILE_BACKGROUND_CONNECTION_GRACE_MS - 1);
    await flushCoordinator();

    expect(runtime.suspend).not.toHaveBeenCalled();
    expect(runtime.close).not.toHaveBeenCalled();
    expect(runtime.connectEvents).toHaveBeenCalledTimes(1);
    expect(runtime.coordinator.snapshot().phase).toBe('connected');

    runtime.coordinator.setEnvironment({ foreground: true });
    jest.advanceTimersByTime(MOBILE_BACKGROUND_CONNECTION_GRACE_MS);
    await flushCoordinator();

    expect(runtime.suspend).not.toHaveBeenCalled();
    expect(runtime.connectEvents).toHaveBeenCalledTimes(1);
    expect(runtime.coordinator.snapshot().phase).toBe('connected');
    runtime.coordinator.stop();
  });

  test('suspends the transport after the background grace period expires', async () => {
    const runtime = harness();
    const ai = domain('ai', ['ai.sessions'], true);
    runtime.coordinator.setEnvironment({ foreground: true, connected: true });
    runtime.coordinator.register(ai);
    await flushCoordinator();
    expect(runtime.coordinator.snapshot().phase).toBe('connected');

    runtime.coordinator.setEnvironment({ foreground: false });
    jest.advanceTimersByTime(MOBILE_BACKGROUND_CONNECTION_GRACE_MS);
    await flushCoordinator();

    expect(runtime.close).toHaveBeenCalledTimes(1);
    expect(runtime.suspend).toHaveBeenCalledTimes(1);
    expect(runtime.coordinator.snapshot().phase).toBe('idle');
    runtime.coordinator.stop();
  });

  test('revalidates before reusing a connection after a frozen background timeout', async () => {
    const runtime = harness();
    const ai = domain('ai', ['ai.sessions'], true);
    runtime.coordinator.setEnvironment({ foreground: true, connected: true });
    runtime.coordinator.register(ai);
    await flushCoordinator();
    expect(runtime.coordinator.snapshot().phase).toBe('connected');

    const backgroundedAt = Date.now();
    runtime.coordinator.setEnvironment({ foreground: false });
    jest.setSystemTime(backgroundedAt + MOBILE_BACKGROUND_CONNECTION_GRACE_MS);
    runtime.coordinator.setEnvironment({ foreground: true });
    await flushCoordinator();

    expect(runtime.revalidate).toHaveBeenCalledTimes(2);
    expect(runtime.close).toHaveBeenCalledTimes(1);
    expect(runtime.connectEvents).toHaveBeenCalledTimes(2);
    expect(runtime.coordinator.snapshot().phase).toBe('connected');
    runtime.coordinator.stop();
  });

  test('continues with session verification when v0.0.28 does not support renewal', async () => {
    const runtime = harness();
    runtime.renewMobileSession.mockRejectedValue(new MobileControlPlaneTransportError('DIRECT_HTTP_ERROR', 'Not found', false, 404));
    const ai = domain('ai', ['ai.sessions']);
    runtime.coordinator.setEnvironment({ foreground: true, connected: true });
    runtime.coordinator.register(ai);
    await flushCoordinator();

    expect(runtime.authSession).toHaveBeenCalledTimes(1);
    expect(runtime.coordinator.snapshot().phase).toBe('connected');
    runtime.handlers?.onClose();
    jest.advanceTimersByTime(1_000);
    await flushCoordinator();
    expect(runtime.renewMobileSession).toHaveBeenCalledTimes(1);
    expect(runtime.authSession).toHaveBeenCalledTimes(2);
    runtime.coordinator.stop();
  });

  test('keeps control-plane-closed visible while reconnect attempts are still pending', async () => {
    const runtime = harness();
    const ai = domain('ai', ['ai.sessions']);
    runtime.coordinator.setEnvironment({ foreground: true, connected: true });
    runtime.coordinator.register(ai);
    await flushCoordinator();

    const closed = new MobileControlPlaneTransportError('RELAY_PEER_DETACHED', 'The Control Plane is closed.', true);
    runtime.handlers?.onError(closed);

    expect(runtime.coordinator.snapshot()).toEqual({ phase: 'control-plane-closed', error: 'The Control Plane is closed.' });
    expect(ai.onConnectionError).toHaveBeenCalledWith(closed);

    let releaseReconnect: (() => void) | undefined;
    runtime.revalidate.mockImplementationOnce(() => new Promise<void>((resolve) => { releaseReconnect = resolve; }));
    jest.advanceTimersByTime(1_000);
    await flushCoordinator();

    expect(runtime.revalidate).toHaveBeenCalledTimes(2);
    expect(runtime.coordinator.snapshot().phase).toBe('control-plane-closed');

    releaseReconnect?.();
    await flushCoordinator();
    expect(runtime.coordinator.snapshot().phase).toBe('connected');
    runtime.coordinator.stop();
  });

  test('treats an unavailable Control Plane during initial connection as closed', async () => {
    const runtime = harness();
    const ai = domain('ai', ['ai.sessions']);
    const closed = new MobileControlPlaneTransportError('CONTROL_PLANE_CONNECTION_UNAVAILABLE', 'Control Plane is unavailable.', true, 409);
    runtime.revalidate.mockRejectedValueOnce(closed);
    runtime.coordinator.setEnvironment({ foreground: true, connected: true });
    runtime.coordinator.register(ai);
    await flushCoordinator();

    expect(runtime.coordinator.snapshot()).toEqual({ phase: 'control-plane-closed', error: 'The Control Plane is closed.' });
    expect(ai.onConnectionError).toHaveBeenCalledWith(closed);

    jest.advanceTimersByTime(1_000);
    await flushCoordinator();
    expect(runtime.coordinator.snapshot().phase).toBe('connected');
    runtime.coordinator.stop();
  });

  test.each(['frozen', 'suspended', 'brief'])('foreground resets accumulated failures after a %s background', async (mode) => {
    const runtime = harness();
    runtime.revalidate.mockRejectedValue(new Error('unreachable'));
    runtime.coordinator.register(domain('ai', ['ai.sessions']));
    runtime.coordinator.setEnvironment({ foreground: true });
    await flushCoordinator();
    for (let retry = 0; retry < 9; retry++) {
      jest.advanceTimersToNextTimer();
      await flushCoordinator();
    }
    const before = runtime.revalidate.mock.calls.length;
    runtime.coordinator.setEnvironment({ foreground: true });
    await flushCoordinator();
    expect(runtime.revalidate).toHaveBeenCalledTimes(before);
    runtime.coordinator.setEnvironment({ foreground: false });
    if (mode === 'frozen') jest.setSystemTime(Date.now() + 120_000);
    if (mode === 'suspended') jest.advanceTimersByTime(MOBILE_BACKGROUND_CONNECTION_GRACE_MS);
    await flushCoordinator();
    runtime.coordinator.setEnvironment({ foreground: true });
    await flushCoordinator();
    expect(runtime.revalidate).toHaveBeenCalledTimes(before + 1);
    runtime.revalidate.mockResolvedValue(undefined);
    jest.advanceTimersByTime(0);
    await flushCoordinator();
    expect(runtime.coordinator.snapshot().phase).toBe('connected');
    runtime.coordinator.stop();
  });

  test('a page restoring the transport wakes the backoff and re-authenticates without resetting the new channel', async () => {
    const runtime = harness();
    const ai = domain('ai', ['ai.sessions']);
    runtime.revalidate.mockRejectedValue(new Error('attach pending'));
    runtime.coordinator.register(ai);
    runtime.coordinator.setEnvironment({ foreground: true });
    await flushCoordinator();
    jest.advanceTimersByTime(0);
    await flushCoordinator();
    expect(runtime.ready.size).toBe(1);
    const [notify] = runtime.ready;
    notify();
    await flushCoordinator();
    expect(runtime.coordinator.snapshot().phase).toBe('connected');
    expect(runtime.ready.size).toBe(0);
    expect(runtime.authSession).toHaveBeenCalledTimes(1);
    expect(ai.start).toHaveBeenCalledTimes(1);
    expect(runtime.connectEvents).toHaveBeenCalledTimes(1);
    expect(jest.mocked(ai.start).mock.invocationCallOrder[0]).toBeLessThan(runtime.connectEvents.mock.invocationCallOrder[0]);
    notify();
    jest.advanceTimersByTime(1_000);
    await flushCoordinator();
    expect(runtime.revalidate).toHaveBeenCalledTimes(2);
    expect(runtime.connectEvents).toHaveBeenCalledTimes(1);
    runtime.coordinator.stop();
  });

  test('does not reconnect immediately while an idempotent relay request is still pending', async () => {
    const runtime = harness();
    const ai = domain('ai', ['ai.sessions']);
    runtime.revalidate.mockRejectedValueOnce(new MobileControlPlaneTransportError(
      'IDEMPOTENCY_REQUEST_IN_PROGRESS',
      'The idempotent request is still in progress.',
      true,
      409,
    ));
    runtime.coordinator.setEnvironment({ foreground: true, connected: true });
    runtime.coordinator.register(ai);
    await flushCoordinator();

    expect(runtime.revalidate).toHaveBeenCalledTimes(1);
    expect(runtime.ready.size).toBe(0);
    runtime.coordinator.setEnvironment({ foreground: false });
    runtime.coordinator.setEnvironment({ foreground: true });
    jest.advanceTimersByTime(9_999);
    await flushCoordinator();
    expect(runtime.revalidate).toHaveBeenCalledTimes(1);

    jest.advanceTimersByTime(1);
    await flushCoordinator();
    expect(runtime.revalidate).toHaveBeenCalledTimes(2);
    runtime.coordinator.stop();
  });

  test('a late ready signal cannot wake a background or stopped coordinator', async () => {
    const runtime = harness();
    runtime.revalidate.mockRejectedValue(new Error('offline'));
    runtime.coordinator.register(domain('ai', ['ai.sessions']));
    runtime.coordinator.setEnvironment({ foreground: true });
    await flushCoordinator();
    const [notify] = runtime.ready;
    runtime.coordinator.setEnvironment({ foreground: false });
    notify();
    await flushCoordinator();
    runtime.coordinator.stop();
    expect(runtime.ready.size).toBe(0);
    notify();
    await flushCoordinator();
    expect(runtime.authSession).not.toHaveBeenCalled();
    expect(runtime.connectEvents).not.toHaveBeenCalled();
    expect(runtime.coordinator.snapshot().phase).toBe('idle');
  });

  test('route domain registration and removal update one live connection in place', async () => {
    const runtime = harness();
    const ai = domain('ai', ['ai.sessions'], true);
    runtime.coordinator.setEnvironment({ foreground: true, connected: true });
    runtime.coordinator.register(ai);
    await flushCoordinator();
    expect(runtime.connectEvents).toHaveBeenCalledTimes(1);
    expect(runtime.updateTopics).not.toHaveBeenCalled();

    const detail = domain('ai-session-detail', ['ai.sessions']);
    const unregister = runtime.coordinator.register(detail);
    await flushCoordinator();

    expect(runtime.revalidate).toHaveBeenCalledTimes(1);
    expect(runtime.connectEvents).toHaveBeenCalledTimes(1);
    expect(runtime.close).not.toHaveBeenCalled();
    expect(detail.start).toHaveBeenCalledTimes(1);
    expect(ai.stop).not.toHaveBeenCalled();
    expect(runtime.updateTopics).toHaveBeenLastCalledWith(['ai.sessions']);
    expect(runtime.coordinator.snapshot().phase).toBe('connected');

    unregister();
    await flushCoordinator();
    expect(detail.stop).toHaveBeenCalledTimes(1);
    expect(runtime.connectEvents).toHaveBeenCalledTimes(1);
    expect(runtime.revalidate).toHaveBeenCalledTimes(1);
    expect(ai.start).toHaveBeenCalledTimes(1);
    runtime.coordinator.stop();
  });

  test('a route domain start failure does not tear down the shared connection', async () => {
    const runtime = harness();
    const ai = domain('ai', ['ai.sessions'], true);
    runtime.coordinator.setEnvironment({ foreground: true, connected: true });
    runtime.coordinator.register(ai);
    await flushCoordinator();

    const detail = domain('ai-session-detail', ['ai.sessions']);
    detail.start = jest.fn().mockRejectedValue(new Error('session detail read failed'));
    runtime.coordinator.register(detail);
    await flushCoordinator();

    expect(detail.onConnectionError).toHaveBeenCalledWith(expect.objectContaining({ code: 'CONTROL_PLANE_DOMAIN_START_FAILED', retryable: true }));
    expect(runtime.connectEvents).toHaveBeenCalledTimes(1);
    expect(runtime.close).not.toHaveBeenCalled();
    expect(runtime.revalidate).toHaveBeenCalledTimes(1);
    runtime.coordinator.stop();
  });

  test('opening a session updates transient demand on the live connection in place', async () => {
    const runtime = harness();
    const ai = domain('ai', ['ai.sessions'], true);
    runtime.coordinator.setEnvironment({ foreground: true, connected: true });
    runtime.coordinator.register(ai);
    await flushCoordinator();

    const dispose = runtime.coordinator.registerAiSessionTransientDemand({
      messageDeltas: { allInstances: false, instanceIds: ['instance-1'] },
      timelineAllSessions: false,
      timelineSessions: [{ instanceId: 'instance-1', sessionId: 'session-1' }],
    });
    await flushCoordinator();

    expect(runtime.updateAiSessionTransient).toHaveBeenCalledWith({
      messageDeltas: { allInstances: false, instanceIds: ['instance-1'] },
      timelineAllSessions: false,
      timelineSessions: [{ instanceId: 'instance-1', sessionId: 'session-1' }],
    });
    expect(runtime.revalidate).toHaveBeenCalledTimes(1);
    expect(runtime.connectEvents).toHaveBeenCalledTimes(1);
    expect(runtime.close).not.toHaveBeenCalled();
    expect(runtime.coordinator.snapshot().phase).toBe('connected');

    dispose();
    await flushCoordinator();
    expect(runtime.close).not.toHaveBeenCalled();
    runtime.coordinator.stop();
  });

  test('returning to a session changes live demand without requesting a WebSocket replay', async () => {
    const runtime = harness();
    const ai = domain('ai', ['ai.sessions'], true);
    runtime.coordinator.setEnvironment({ foreground: true, connected: true });
    runtime.coordinator.register(ai);
    await flushCoordinator();

    const sessionA = { instanceId: 'instance-1', sessionId: 'session-1' };
    const sessionB = { instanceId: 'instance-1', sessionId: 'session-2' };
    const demand = (session: typeof sessionA) => ({
      messageDeltas: { allInstances: false, instanceIds: [session.instanceId] },
      timelineAllSessions: false,
      timelineSessions: [session],
    });

    const disposeA = runtime.coordinator.registerAiSessionTransientDemand(demand(sessionA));
    await flushCoordinator();
    expect(runtime.updateAiSessionTransient).toHaveBeenLastCalledWith({
      messageDeltas: { allInstances: false, instanceIds: ['instance-1'] },
      timelineAllSessions: false,
      timelineSessions: [sessionA],
    });

    disposeA();
    const disposeB = runtime.coordinator.registerAiSessionTransientDemand(demand(sessionB));
    await flushCoordinator();
    expect(runtime.updateAiSessionTransient).toHaveBeenLastCalledWith({
      messageDeltas: { allInstances: false, instanceIds: ['instance-1'] },
      timelineAllSessions: false,
      timelineSessions: [sessionB],
    });

    disposeB();
    const disposeAgain = runtime.coordinator.registerAiSessionTransientDemand(demand(sessionA));
    await flushCoordinator();
    expect(runtime.updateAiSessionTransient).toHaveBeenLastCalledWith({
      messageDeltas: { allInstances: false, instanceIds: ['instance-1'] },
      timelineAllSessions: false,
      timelineSessions: [sessionA],
    });
    for (const [subscription] of runtime.updateAiSessionTransient.mock.calls) {
      expect(subscription).not.toHaveProperty('replaySince');
    }

    disposeAgain();
    runtime.coordinator.stop();
  });

  test('publishes session-expired when renewal and session verification reject the credential', async () => {
    const runtime = harness();
    runtime.renewMobileSession.mockRejectedValue(new MobileControlPlaneTransportError('CONTROL_PLANE_AUTH_REQUIRED', 'Unauthorized', false, 401));
    runtime.authSession.mockResolvedValue({ authenticated: false });
    const ai = domain('ai', ['ai.sessions']);
    runtime.coordinator.setEnvironment({ foreground: true, connected: true });
    runtime.coordinator.register(ai);
    await flushCoordinator();

    expect(runtime.coordinator.snapshot().phase).toBe('session-expired');
    expect(runtime.connectEvents).not.toHaveBeenCalled();
    runtime.coordinator.stop();
  });

  test('renews again when a continuously active session enters the renewal window', async () => {
    const runtime = harness();
    runtime.renewMobileSession.mockResolvedValue({ expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60_000 + 60_000).toISOString() });
    const ai = domain('ai', ['ai.sessions']);
    runtime.coordinator.setEnvironment({ foreground: true, connected: true });
    runtime.coordinator.register(ai);
    await flushCoordinator();

    expect(runtime.renewMobileSession).toHaveBeenCalledTimes(1);
    jest.advanceTimersByTime(60_000);
    await flushCoordinator();
    expect(runtime.renewMobileSession).toHaveBeenCalledTimes(2);
    runtime.coordinator.stop();
  });

  test('keeps only background-capable topics while CarPlay is connected', async () => {
    const runtime = harness();
    const ai = domain('ai', ['ai.sessions'], true);
    const directories = domain('directories', ['instances', 'nodes']);
    runtime.coordinator.setEnvironment({ foreground: true, connected: true });
    runtime.coordinator.register(ai);
    runtime.coordinator.register(directories);
    await flushCoordinator();

    runtime.coordinator.setEnvironment({ foreground: false, carPlayConnected: true });
    await flushCoordinator();

    expect(runtime.connectEvents).toHaveBeenCalledTimes(2);
    expect(runtime.connectEvents.mock.calls[1][0].topics).toEqual(['ai.sessions']);
    expect(ai.start).toHaveBeenCalledTimes(2);
    expect(directories.start).toHaveBeenCalledTimes(1);
    expect(directories.stop).toHaveBeenCalledTimes(1);
    runtime.coordinator.stop();
  });
});

import { z } from 'zod';
import { COMPACT_EVENT_ENVELOPE_VERSION } from '@task-handoff/protocol/events';
import { RELAY_BODY_CHUNK_BYTES } from '@task-handoff/protocol/relay-body';
import { OUTBOUND_CONNECTION_PROTOCOL_VERSION, RELAY_SESSION_PROTOCOL_VERSION, type RelaySessionGrant } from '@task-handoff/cloud-contracts/mobile';
import { RelayControlPlaneTransport, type EncryptedRelayChannel } from '../src/control-plane/relay-transport';
import type { RelayProofKeyProvider } from '../src/control-plane/relay-proof-key';
import type { RelayPendingOperation, RelaySessionStore } from '../src/control-plane/relay-session-store';
import { RelayWinnerCache } from '../src/control-plane/relay-winner-cache';
import { MobileControlPlaneTransportError } from '../src/control-plane/transport';
import { MobileDeviceTrustError } from '../src/control-plane/device-trust-error';
import type { ValueStore } from '../src/platform/secure-storage';
import type { MobileCloudRelayControlPlaneProfile } from '../src/control-plane/profile';
import { diagnosticLog } from '../src/observability/diagnostic-logs';

const profile: MobileCloudRelayControlPlaneProfile = {
  version: 1,
  identity: { controlPlaneId: 'control_plane_a', publicKeyFingerprint: `sha256:${'a'.repeat(43)}` },
  access: {
    kind: 'cloud-relay',
    serviceOrigin: 'https://cloud.thandoff.com',
    bindingId: 'binding_a',
    bindingRevision: 2,
    accountSession: { id: 'device_a', secureCredentialKey: 'cloud.account.device_a' },
    transport: { request: true, stream: true, webSocket: true },
  },
  capabilities: { authentication: 'required', aiSessions: true, nodes: true, instanceBoard: true, triggers: true },
  createdAt: '2026-08-10T00:00:00.000Z',
  updatedAt: '2026-08-10T00:00:00.000Z',
};

const clientProofPublicKey = 'c'.repeat(43);
const proofKey: RelayProofKeyProvider = {
  async publicKey() { return clientProofPublicKey; },
  async deviceDescriptor() { return { name: 'Test phone', kind: 'mobile', platform: 'test' }; },
  async deviceAuth() { throw new Error('The transport test uses a custom Relay channel.'); },
  async proof(grant) {
    return {
      protocolVersion: grant.protocolVersion,
      role: 'client',
      sessionId: grant.sessionId,
      grantId: grant.grantId,
      generation: grant.generation,
      allocationId: grant.allocationId,
      relayId: grant.relayId,
      nonce: 'n'.repeat(24),
      issuedAt: new Date().toISOString(),
      signature: 's'.repeat(86),
    };
  },
};

const candidates = [
  { allocationId: 'allocation_a', relayId: 'relay_a', relayRegion: 'eu-west', relayUrl: 'wss://eu.relay.thandoff.com/connect', serverScore: 0.1, clientAttach: { role: 'client' } },
  { allocationId: 'allocation_b', relayId: 'relay_b', relayRegion: 'us-east', relayUrl: 'wss://us.relay.thandoff.com/connect', serverScore: 0.4, clientAttach: { role: 'client' } },
];

function selection(overrides: Record<string, unknown> = {}) {
  return { selectionId: 'relay_selection_a', expiresAt: new Date(Date.now() + 15_000).toISOString(), preferredHonored: false, candidates, ...overrides };
}

function grantFor(candidate: (typeof candidates)[number], generation = 1, overrides: Partial<RelaySessionGrant> = {}): RelaySessionGrant {
  const now = Date.now();
  const issuedAt = new Date(now).toISOString();
  const expiresAt = overrides.expiresAt ?? new Date(now + 15 * 60_000).toISOString();
  return {
    protocolVersion: RELAY_SESSION_PROTOCOL_VERSION,
    audience: 'task-handoff:relay-session-grant',
    sessionId: 'session_a',
    grantId: `grant_${generation}`,
    generation,
    allocationId: candidate.allocationId,
    accessTicketId: 'access_ticket_a',
    relayId: candidate.relayId,
    relayRegion: candidate.relayRegion,
    relayUrl: candidate.relayUrl,
    accountId: 'account_a',
    ownerAccountId: 'account_a',
    accessMode: 'owner',
    accessRoleId: 'role_admin',
    deviceSessionId: 'device_a',
    controlPlaneId: 'control_plane_a',
    bindingId: 'binding_a',
    bindingRevision: 2,
    targetPublicKeyFingerprint: profile.identity.publicKeyFingerprint,
    clientProofPublicKey,
    controlPlaneProofPublicKey: 'p'.repeat(43),
    trafficClass: 'interactive',
    sessionTranscriptTicket: {
      protocolVersion: RELAY_SESSION_PROTOCOL_VERSION,
      audience: 'task-handoff:relay-session-transcript',
      transcriptTicketId: 'rtt_ticket_a',
      accountId: 'account_a',
      ownerAccountId: 'account_a',
      accessMode: 'owner',
      accessRoleId: 'role_admin',
      deviceSessionId: 'device_a',
      controlPlaneId: 'control_plane_a',
      bindingId: 'binding_a',
      bindingRevision: 2,
      targetPublicKeyFingerprint: profile.identity.publicKeyFingerprint,
      nonce: 'n'.repeat(24),
      issuedAt,
      expiresAt,
    },
    revocationEpoch: 0,
    issuedAt,
    expiresAt,
    signature: 's'.repeat(86),
    ...overrides,
  };
}

function bootstrapResult(overrides: Record<string, unknown> = {}) {
  return {
    relayTicket: {
      protocolVersion: OUTBOUND_CONNECTION_PROTOCOL_VERSION,
      audience: 'official.control-plane-access',
      ticketId: 'ticket_a',
      accountId: 'account_a',
      ownerAccountId: 'account_a',
      accessMode: 'owner',
      accessRoleId: 'role_admin',
      deviceSessionId: 'device_a',
      controlPlaneId: 'control_plane_a',
      bindingId: 'binding_a',
      bindingRevision: 2,
      targetPublicKeyFingerprint: profile.identity.publicKeyFingerprint,
      nonce: 'n'.repeat(24),
      trafficClasses: ['interactive', 'stream'],
      issuedAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      signature: 's'.repeat(86),
      clientProofPublicKey,
    },
    selection: selection(),
    clientProofPublicKey,
    ...overrides,
  };
}

function accountStub(probe: jest.Mock = fastestProbe()) {
  return {
    bootstrapRelaySession: jest.fn().mockResolvedValue(bootstrapResult()),
    confirmRelaySession: jest.fn(async (_selectionId: string, input: { winnerAllocationId: string }) => {
      const candidate = candidates.find((entry) => entry.allocationId === input.winnerAllocationId) ?? candidates[0];
      return { ...candidate, grant: grantFor(candidate), substituted: false };
    }),
    renewRelaySession: jest.fn(async (_sessionId: string, input: { expectedGeneration: number }) => ({ grant: grantFor(candidates[0], input.expectedGeneration + 1) })),
    probe,
  };
}

function fastestProbe(winner = 'allocation_a'): jest.Mock {
  return jest.fn(async (targets: Array<{ allocationId: string }>) => targets.map((target) => ({ allocationId: target.allocationId, sampleCount: 2, failureCount: 0, mobileRttMs: target.allocationId === winner ? 10 : 50 })));
}

function memoryStore(): ValueStore & { values: Map<string, string> } {
  const values = new Map<string, string>();
  return { values, async available() { return true; }, async get(key) { return values.get(key); }, async set(key, value) { values.set(key, value); }, async remove(key) { values.delete(key); } };
}

function memoryRelaySessionStore(): RelaySessionStore & { grant?: RelaySessionGrant; pending?: RelayPendingOperation } {
  return {
    grant: undefined,
    pending: undefined,
    async load() { return this.grant; },
    async save(grant) { this.grant = grant; },
    async clear() { this.grant = undefined; },
    async loadPending() { return this.pending; },
    async savePending(operation) { this.pending = operation; },
    async clearPending() { this.pending = undefined; },
  };
}

function transientNetworkError() {
  return Object.assign(new Error('connection reset'), { code: 'NETWORK_RESET' });
}

function e2eHandshakeTimeout() {
  return new MobileControlPlaneTransportError('RELAY_E2E_HANDSHAKE_TIMEOUT', 'E2E handshake timed out.', true);
}

type ChannelHarness = {
  channel: EncryptedRelayChannel;
  drop(error?: unknown): void;
  control(notice: any): void;
  emit(value: any): void;
};

function channelHarness(overrides: Partial<EncryptedRelayChannel> = {}): ChannelHarness {
  let listener: (value: any) => void = () => undefined;
  let closeListener: (error?: unknown) => void = () => undefined;
  let controlListener: (value: any) => void = () => undefined;
  const channel: EncryptedRelayChannel = {
    leaseExpiresAt: undefined,
    generation: 1,
    send: jest.fn((value: any) => {
      if (value.type === 'request') void Promise.resolve().then(() => listener({ type: 'response', id: value.id, status: 200, body: { data: { ok: true } } }));
    }),
    sendBody: jest.fn(),
    renew: jest.fn(async (grant) => ({ generation: grant.generation, committed: true, leaseExpiresAt: new Date(Date.now() + 10 * 60_000).toISOString() })),
    close: jest.fn(),
    subscribe(next, closed) { listener = next; closeListener = closed; return () => undefined; },
    subscribeControl(next) { controlListener = next; return () => undefined; },
    ...overrides,
  };
  return { channel, drop: (error) => closeListener(error), control: (notice) => controlListener(notice), emit: (value) => listener(value) };
}

function harness(options: { probe?: jest.Mock; startProbe?: jest.Mock; winnerCache?: RelayWinnerCache; sessionStore?: RelaySessionStore; e2eRekeyIntervalMs?: number; maxE2eHandshakeTimeouts?: number; maxResumeFailures?: number; networkFingerprint?: () => string } = {}) {
  const probe = options.probe ?? fastestProbe();
  const account = accountStub(probe) as any;
  const channels: ChannelHarness[] = [];
  const open = jest.fn(async (_input: any) => {
    const created = channelHarness();
    channels.push(created);
    return created.channel;
  });
  const transport = new RelayControlPlaneTransport(profile, account, open, {
    ...(options.startProbe ? { startRelayProbeCandidates: options.startProbe as any } : { probeRelayCandidates: probe as any }),
    proofKey,
    ...(options.winnerCache ? { winnerCache: options.winnerCache } : {}),
    ...(options.sessionStore ? { sessionStore: options.sessionStore } : {}),
    ...(options.e2eRekeyIntervalMs === undefined ? {} : { e2eRekeyIntervalMs: options.e2eRekeyIntervalMs }),
    ...(options.maxE2eHandshakeTimeouts === undefined ? {} : { maxE2eHandshakeTimeouts: options.maxE2eHandshakeTimeouts }),
    ...(options.maxResumeFailures === undefined ? {} : { maxResumeFailures: options.maxResumeFailures }),
    ...(options.networkFingerprint ? { networkFingerprint: options.networkFingerprint } : {}),
  });
  return { account, channels, open, probe, transport };
}

test('first connection performs exactly bootstrap and confirm before attaching the grant', async () => {
  const { account, channels, open, transport } = harness();
  await expect(transport.request('/api/bootstrap', z.object({ data: z.object({ ok: z.literal(true) }) }))).resolves.toEqual({ data: { ok: true } });

  expect(account.bootstrapRelaySession).toHaveBeenCalledTimes(1);
  expect(account.confirmRelaySession).toHaveBeenCalledTimes(1);
  expect(account.bootstrapRelaySession).toHaveBeenCalledWith(expect.objectContaining({ clientProofPublicKey, maxCandidates: 10 }), expect.stringMatching(/^relay_bootstrap_/));
  expect(open).toHaveBeenCalledWith(expect.objectContaining({
    mode: 'attach',
    relayUrl: candidates[0].relayUrl,
    attach: candidates[0].clientAttach,
    targetPublicKeyFingerprint: profile.identity.publicKeyFingerprint,
  }));
  expect(channels[0].channel.send).toHaveBeenCalledWith(expect.objectContaining({ type: 'request' }));
});

test('explicit device trust retry is sent on the next relay handshake', async () => {
  const first = harness();
  await first.transport.request('/api/bootstrap', z.object({ data: z.object({ ok: z.literal(true) }) }));
  expect(first.open).toHaveBeenCalledWith(expect.not.objectContaining({ trustRetry: true }));

  const retrying = harness();
  retrying.transport.authorizeDeviceTrustRetry();
  await retrying.transport.request('/api/bootstrap', z.object({ data: z.object({ ok: z.literal(true) }) }));
  expect(retrying.open).toHaveBeenCalledWith(expect.objectContaining({ trustRetry: true }));
});

test('an explicit device trust retry survives a handshake that fails before the trust outcome', async () => {
  const store = memoryStore();
  const winnerCache = new RelayWinnerCache({ store });
  await winnerCache.write('control_plane_a', { relayId: 'relay_a', relayUrl: 'wss://eu.relay.thandoff.com/connect', rttMs: 11, networkFingerprint: 'default' });
  const { account, open, transport } = harness({ winnerCache, probe: fastestProbe() });
  account.bootstrapRelaySession.mockResolvedValueOnce(bootstrapResult({ selection: selection({ preferredHonored: true }) }));
  open.mockRejectedValueOnce(new MobileControlPlaneTransportError('RELAY_SOCKET_FAILED', 'failed', true));

  transport.authorizeDeviceTrustRetry();
  await transport.request('/api/bootstrap', z.object({ data: z.object({ ok: z.literal(true) }) }));

  expect(open).toHaveBeenCalledTimes(2);
  expect(open.mock.calls[0][0]).toEqual(expect.objectContaining({ trustRetry: true }));
  expect(open.mock.calls[1][0]).toEqual(expect.objectContaining({ trustRetry: true }));
});

test('an explicit device trust retry is consumed after the Control Plane returns a trust outcome', async () => {
  const { open, transport } = harness();
  open.mockRejectedValueOnce(new MobileDeviceTrustError({
    state: 'revoked',
    reason: 'device-revoked',
    controlPlaneId: profile.identity.controlPlaneId,
    bindingId: profile.access.bindingId,
    ticketId: 'rtt_ticket_a',
    accountId: 'account_a',
    deviceSessionId: 'device_a',
    devicePublicKeyFingerprint: 'sha256:test',
    comparisonCode: 'AAAA-AAAA-AAAA-AAAA',
    controlPlanePublicKey: 'p'.repeat(43),
    issuedAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
    signature: 's'.repeat(86),
  } as any));

  transport.authorizeDeviceTrustRetry();
  await expect(transport.request('/api/bootstrap', z.object({ data: z.object({ ok: z.literal(true) }) }))).rejects.toBeInstanceOf(MobileDeviceTrustError);
  await expect(transport.request('/api/bootstrap', z.object({ data: z.object({ ok: z.literal(true) }) }))).resolves.toEqual({ data: { ok: true } });

  expect(open).toHaveBeenCalledTimes(2);
  expect(open.mock.calls[0][0]).toEqual(expect.objectContaining({ trustRetry: true }));
  expect(open.mock.calls[1][0]).toEqual(expect.not.objectContaining({ trustRetry: true }));
});

test('binary request bodies travel as chunk frames instead of a base64 envelope', async () => {
  const { channels, transport } = harness();
  const body = new TextEncoder().encode('hello').buffer;
  await expect(transport.request('/api/upload', z.object({ data: z.object({ ok: z.literal(true) }) }), {
    method: 'POST',
    headers: { 'content-type': 'application/octet-stream' },
    body,
  })).resolves.toEqual({ data: { ok: true } });

  const request = (channels[0].channel.send as jest.Mock).mock.calls
    .map(([value]: [any]) => value)
    .find((value) => value.type === 'request');
  expect(request.body.body).toBeUndefined();
  expect(request.body.binaryBody).toEqual({ bodyId: 1, size: 5 });
  const frames = (channels[0].channel.sendBody as jest.Mock).mock.calls.map(([frame]: [any]) => frame);
  expect(frames).toHaveLength(1);
  expect(frames[0]).toMatchObject({ bodyId: 1, offset: 0, final: true });
  expect(new TextDecoder().decode(frames[0].bytes)).toBe('hello');
});

const flushMicrotasks = async (rounds = 50) => { for (let round = 0; round < rounds; round += 1) await Promise.resolve(); };

function checksum(bytes: Uint8Array) {
  let value = 0x811c9dc5;
  for (const byte of bytes) {
    value ^= byte;
    value = Math.imul(value, 0x01000193);
  }
  return value >>> 0;
}

const waitForCondition = async (predicate: () => boolean) => {
  for (let attempt = 0; attempt < 50 && !predicate(); attempt += 1) await new Promise((resolve) => setTimeout(resolve, 0));
  expect(predicate()).toBe(true);
};

function uploadFrames(created: ChannelHarness) {
  return () => (created.channel.sendBody as jest.Mock).mock.calls.map(([frame]: [any]) => frame);
}

test('binary uploads stream chunks within a window and report acknowledged progress', async () => {
  const created = channelHarness({ send: jest.fn() });
  const { channels, open, transport } = harness();
  channels.push(created);
  open.mockResolvedValueOnce(created.channel);
  const chunk = RELAY_BODY_CHUNK_BYTES;
  const size = chunk * 6 + 10;
  const data = new Uint8Array(size).fill(3);
  const progress: number[] = [];
  const pending = transport.request('/api/upload', z.object({ data: z.object({ ok: z.literal(true) }) }), { method: 'POST', body: data.buffer }, (value) => progress.push(value));
  const frames = uploadFrames(created);
  await waitForCondition(() => frames().length > 0);
  const request = (created.channel.send as jest.Mock).mock.calls.map(([value]: [any]) => value).find((value) => value.type === 'request');
  expect(request.body.body).toBeUndefined();
  expect(request.body.binaryBody).toEqual({ bodyId: 1, size });
  // Four chunks (1 MiB) may be in flight before the first acknowledgement.
  expect(frames().map((frame) => frame.offset)).toEqual([0, chunk, chunk * 2, chunk * 3]);
  created.emit({ type: 'body-ack', bodyId: 1, offset: chunk });
  expect(frames().map((frame) => frame.offset)).toEqual([0, chunk, chunk * 2, chunk * 3, chunk * 4]);
  expect(progress).toEqual([chunk / size]);
  created.emit({ type: 'body-ack', bodyId: 1, offset: chunk * 5 });
  expect(frames().map((frame) => frame.offset)).toEqual([0, chunk, chunk * 2, chunk * 3, chunk * 4, chunk * 5, chunk * 6]);
  expect(frames().at(-1)!.final).toBe(true);
  expect(frames().at(-1)!.bytes.byteLength).toBe(10);
  created.emit({ type: 'body-ack', bodyId: 1, offset: size });
  expect(progress.at(-1)).toBe(1);
  created.emit({ type: 'response', id: request.id, status: 200, body: { data: { ok: true } } });
  await expect(pending).resolves.toEqual({ data: { ok: true } });
});

test('concurrent uploads share one in-flight window and release it when complete', async () => {
  const created = channelHarness({ send: jest.fn() });
  const { channels, open, transport } = harness();
  channels.push(created);
  open.mockResolvedValueOnce(created.channel);
  const chunk = RELAY_BODY_CHUNK_BYTES;
  const firstController = new AbortController();
  const secondController = new AbortController();
  const first = transport.request('/api/upload/a', z.object({ data: z.object({ ok: z.literal(true) }) }), {
    method: 'POST',
    body: new Uint8Array(chunk * 4).fill(1).buffer,
    signal: firstController.signal,
  });
  const frames = uploadFrames(created);
  await waitForCondition(() => frames().length === 4);
  expect(new Set(frames().map((frame) => frame.bodyId))).toEqual(new Set([1]));

  const second = transport.request('/api/upload/b', z.object({ data: z.object({ ok: z.literal(true) }) }), {
    method: 'POST',
    body: new Uint8Array(chunk * 4).fill(2).buffer,
    signal: secondController.signal,
  });
  await waitForCondition(() => (created.channel.send as jest.Mock).mock.calls.filter(([value]: [any]) => value.type === 'request').length === 2);
  expect(frames()).toHaveLength(4);

  // The first acknowledgement frees exactly one chunk, which goes to the
  // upload with no bytes in flight instead of extending the first upload.
  created.emit({ type: 'body-ack', bodyId: 1, offset: chunk });
  expect(frames()).toHaveLength(5);
  expect(frames().at(-1)).toMatchObject({ bodyId: 2, offset: 0, final: false });

  // Completing the first upload releases the rest of the shared window at
  // once; no further acknowledgement from it will arrive to trigger a pump.
  created.emit({ type: 'body-ack', bodyId: 1, offset: chunk * 4 });
  expect(frames().filter((frame) => frame.bodyId === 2)).toHaveLength(4);
  expect(frames().at(-1)).toMatchObject({ bodyId: 2, offset: chunk * 3, final: true });

  firstController.abort();
  secondController.abort();
  await Promise.allSettled([first, second]);
});

test('an upload acknowledgement cannot cover bytes that were never sent', async () => {
  const created = channelHarness({ send: jest.fn() });
  const { channels, open, transport } = harness();
  channels.push(created);
  open.mockResolvedValueOnce(created.channel);
  const chunk = RELAY_BODY_CHUNK_BYTES;
  const pending = transport.request('/api/upload', z.object({ data: z.object({ ok: z.literal(true) }) }), {
    method: 'POST',
    body: new Uint8Array(chunk * 8).fill(1).buffer,
  });
  const frames = uploadFrames(created);
  await waitForCondition(() => frames().length === 4);

  const rejected = expect(pending).rejects.toMatchObject({ code: 'RELAY_UPLOAD_ACK_INVALID' });
  created.emit({ type: 'body-ack', bodyId: 1, offset: chunk * 5 });
  await rejected;
  expect(frames()).toHaveLength(4);
});

test('JSON responses use existing byte chunks beyond the single-frame limit and validate the reassembled JSON', async () => {
  const created = channelHarness({ send: jest.fn() });
  const { channels, open, transport } = harness();
  channels.push(created);
  open.mockResolvedValueOnce(created.channel);
  const output = '大 Timeline activity '.repeat(90_000);
  const schema = z.object({ data: z.object({ output: z.string() }) });
  const pending = transport.request('/api/timeline/sync', schema, { method: 'POST', body: '{}' });
  await waitForCondition(() => (created.channel.send as jest.Mock).mock.calls.some(([value]: [any]) => value.type === 'request'));
  const request = (created.channel.send as jest.Mock).mock.calls.map(([value]: [any]) => value).find((value) => value.type === 'request');
  expect(request.body.responseBinary).toBe(true);
  expect(request.body.headers.accept).not.toBe('application/octet-stream, */*');
  const bytes = new TextEncoder().encode(JSON.stringify({ data: { output } }));
  expect(bytes.byteLength).toBeGreaterThan(1024 * 1024);
  created.emit({ type: 'response', id: request.id, status: 200, binaryResponse: { responseId: 42, size: bytes.byteLength, contentType: 'application/json' } });
  for (let offset = 0; offset < bytes.byteLength; offset += RELAY_BODY_CHUNK_BYTES) {
    const end = Math.min(offset + RELAY_BODY_CHUNK_BYTES, bytes.byteLength);
    created.emit({ type: 'response-chunk', responseId: 42, offset, bytes: bytes.subarray(offset, end), final: end === bytes.byteLength });
  }
  await expect(pending).resolves.toEqual({ data: { output } });
  const acks = (created.channel.send as jest.Mock).mock.calls.map(([value]: [any]) => value).filter((value) => value.type === 'response-ack');
  expect(acks.at(-1)).toEqual({ type: 'response-ack', responseId: 42, offset: bytes.byteLength });
});

test.each(['not JSON', JSON.stringify({ unexpected: true })])('chunked JSON rejects malformed or schema-invalid content: %s', async (body) => {
  const created = channelHarness({ send: jest.fn() });
  const { channels, open, transport } = harness();
  channels.push(created);
  open.mockResolvedValueOnce(created.channel);
  const pending = transport.request('/api/timeline', z.object({ data: z.string() }));
  const rejected = expect(pending).rejects.toMatchObject({ code: 'RELAY_RESPONSE_SCHEMA_INVALID' });
  await waitForCondition(() => (created.channel.send as jest.Mock).mock.calls.some(([value]: [any]) => value.type === 'request'));
  const request = (created.channel.send as jest.Mock).mock.calls.map(([value]: [any]) => value).find((value) => value.type === 'request');
  const bytes = new TextEncoder().encode(body);
  created.emit({ type: 'response', id: request.id, status: 200, binaryResponse: { responseId: 43, size: bytes.byteLength } });
  created.emit({ type: 'response-chunk', responseId: 43, offset: 0, bytes, final: true });
  await rejected;
});

test('binary downloads request framed responses, acknowledge every chunk, and reassemble byte-exact', async () => {
  const created = channelHarness({ send: jest.fn() });
  const { channels, open, transport } = harness();
  channels.push(created);
  open.mockResolvedValueOnce(created.channel);
  const size = 5 * 1024 * 1024;
  const content = new Uint8Array(size);
  for (let index = 0; index < content.length; index += 1) content[index] = index % 251;
  const pending = transport.requestBinary('/api/download');
  await waitForCondition(() => (created.channel.send as jest.Mock).mock.calls.some(([value]: [any]) => value.type === 'request'));
  const sent = (created.channel.send as jest.Mock).mock.calls.map(([value]: [any]) => value);
  const request = sent.find((value) => value.type === 'request');
  expect(request.body.responseBinary).toBe(true);
  expect(request.body.headers.accept).toBe('application/octet-stream, */*');

  const responseId = 7;
  created.emit({ type: 'response', id: request.id, status: 200, binaryResponse: { responseId, size, contentType: 'application/octet-stream', filename: 'archive.bin' } });
  for (let offset = 0; offset < size; offset += RELAY_BODY_CHUNK_BYTES) {
    const end = Math.min(offset + RELAY_BODY_CHUNK_BYTES, size);
    created.emit({ type: 'response-chunk', responseId, offset, bytes: content.subarray(offset, end), final: end === size });
  }
  const result = await pending;
  expect(result.filename).toBe('archive.bin');
  expect(result.contentType).toBe('application/octet-stream');
  expect(result.body.byteLength).toBe(size);
  expect(checksum(result.body)).toBe(checksum(content));
  const acknowledgements = (created.channel.send as jest.Mock).mock.calls.map(([value]: [any]) => value).filter((value) => value.type === 'response-ack');
  expect(acknowledgements).toHaveLength(Math.ceil(size / RELAY_BODY_CHUNK_BYTES));
  expect(acknowledgements.at(-1)).toEqual({ type: 'response-ack', responseId, offset: size });
});

test('aborting a binary download cancels the response and rejects the request', async () => {
  const created = channelHarness({ send: jest.fn() });
  const { channels, open, transport } = harness();
  channels.push(created);
  open.mockResolvedValueOnce(created.channel);
  const controller = new AbortController();
  const pending = transport.requestBinary('/api/download', { signal: controller.signal });
  await waitForCondition(() => (created.channel.send as jest.Mock).mock.calls.some(([value]: [any]) => value.type === 'request'));
  const request = (created.channel.send as jest.Mock).mock.calls.map(([value]: [any]) => value).find((value) => value.type === 'request');
  created.emit({ type: 'response', id: request.id, status: 200, binaryResponse: { responseId: 8, size: 10 } });
  created.emit({ type: 'response-chunk', responseId: 8, offset: 0, bytes: new Uint8Array([1, 2, 3]), final: false });
  controller.abort();
  await expect(pending).rejects.toMatchObject({ code: 'RELAY_REQUEST_CANCELLED' });
  expect((created.channel.send as jest.Mock).mock.calls.map(([value]: [any]) => value).find((value) => value.type === 'cancel')).toMatchObject({ id: request.id });
});

test('a stalled upload fails instead of retransmitting acknowledged data', async () => {
  jest.useFakeTimers();
  try {
    const created = channelHarness({ send: jest.fn() });
    const { channels, open, transport } = harness();
    channels.push(created);
    open.mockResolvedValueOnce(created.channel);
    const chunk = RELAY_BODY_CHUNK_BYTES;
    const data = new Uint8Array(chunk * 8).fill(1);
    const pending = transport.request('/api/upload', z.object({ data: z.object({ ok: z.literal(true) }) }), { method: 'POST', body: data.buffer });
    const frames = uploadFrames(created);
    await flushMicrotasks();
    expect(frames().length).toBe(4);
    created.emit({ type: 'body-ack', bodyId: 1, offset: chunk * 2 });
    expect(frames().length).toBe(6);
    const rejected = expect(pending).rejects.toMatchObject({ code: 'RELAY_UPLOAD_STALLED', retryable: true });
    await jest.advanceTimersByTimeAsync(15_001);
    await rejected;
    expect(frames()).toHaveLength(6);
    expect((created.channel.send as jest.Mock).mock.calls.map(([value]: [any]) => value).find((value) => value.type === 'cancel')).toBeDefined();
  } finally {
    jest.useRealTimers();
  }
});

test('another upload acknowledging data does not keep a stalled upload alive', async () => {
  jest.useFakeTimers();
  try {
    const created = channelHarness({ send: jest.fn() });
    const { channels, open, transport } = harness();
    channels.push(created);
    open.mockResolvedValueOnce(created.channel);
    const chunk = RELAY_BODY_CHUNK_BYTES;
    const firstController = new AbortController();
    const secondController = new AbortController();
    const first = transport.request('/api/upload/a', z.object({ data: z.object({ ok: z.literal(true) }) }), {
      method: 'POST',
      body: new Uint8Array(chunk * 8).fill(1).buffer,
      signal: firstController.signal,
    });
    const frames = uploadFrames(created);
    await flushMicrotasks();
    expect(frames()).toHaveLength(4);

    const second = transport.request('/api/upload/b', z.object({ data: z.object({ ok: z.literal(true) }) }), {
      method: 'POST',
      body: new Uint8Array(chunk).fill(2).buffer,
      signal: secondController.signal,
    });
    await flushMicrotasks();
    created.emit({ type: 'body-ack', bodyId: 1, offset: chunk });
    expect(frames()).toHaveLength(5);
    expect(frames().at(-1)).toMatchObject({ bodyId: 2, final: true });

    // The second upload is now fully sent and waiting for its acknowledgement.
    // A later ACK for the first upload must not refresh that idle deadline.
    let secondFailure: any;
    void second.catch((error) => { secondFailure = error; });
    await jest.advanceTimersByTimeAsync(14_000);
    created.emit({ type: 'body-ack', bodyId: 1, offset: chunk * 2 });
    await jest.advanceTimersByTimeAsync(1_001);
    await flushMicrotasks();
    expect(secondFailure).toMatchObject({ code: 'RELAY_UPLOAD_STALLED', retryable: true });

    firstController.abort();
    secondController.abort();
    await Promise.allSettled([first, second]);
  } finally {
    jest.useRealTimers();
  }
});

test('aborting an upload cancels the body and stops further chunks', async () => {
  const created = channelHarness({ send: jest.fn() });
  const { channels, open, transport } = harness();
  channels.push(created);
  open.mockResolvedValueOnce(created.channel);
  const controller = new AbortController();
  const data = new Uint8Array(RELAY_BODY_CHUNK_BYTES * 8).fill(1);
  const pending = transport.request('/api/upload', z.object({ data: z.object({ ok: z.literal(true) }) }), { method: 'POST', body: data.buffer, signal: controller.signal });
  const frames = uploadFrames(created);
  await waitForCondition(() => frames().length === 4);
  controller.abort();
  await expect(pending).rejects.toMatchObject({ code: 'RELAY_REQUEST_CANCELLED' });
  const cancel = (created.channel.send as jest.Mock).mock.calls.map(([value]: [any]) => value).find((value) => value.type === 'cancel');
  expect(cancel).toBeDefined();
  const sent = frames().length;
  // The upload state is gone, so a late acknowledgement must not restart it.
  created.emit({ type: 'body-ack', bodyId: 1, offset: RELAY_BODY_CHUNK_BYTES });
  expect(frames().length).toBe(sent);
});

test('Relay response errors preserve the Control Plane code and message in diagnostics', async () => {
  const warn = jest.spyOn(diagnosticLog, 'warn').mockImplementation(() => undefined);
  try {
    let requestFrame: any;
    const created = channelHarness({ send: jest.fn((value: any) => { if (value.type === 'request') requestFrame = value; }) });
    const { channels, open, transport } = harness();
    channels.push(created);
    open.mockResolvedValueOnce(created.channel);
    const pending = transport.request('/api/upload?name=private#secret', z.object({ data: z.object({ ok: z.literal(true) }) }));
    const rejection = expect(pending).rejects.toMatchObject({
      code: 'AI_SESSION_ATTACHMENTS_TOO_LARGE',
      message: 'File attachment must be smaller than 524288 bytes.',
      retryable: false,
      status: 413,
    });
    for (let attempt = 0; attempt < 20 && !requestFrame; attempt += 1) await new Promise((resolve) => setTimeout(resolve, 0));
    expect(requestFrame).toBeDefined();
    created.emit({
      type: 'response',
      id: requestFrame.id,
      status: 413,
      body: { error: { code: 'AI_SESSION_ATTACHMENTS_TOO_LARGE', message: 'File attachment must be smaller than 524288 bytes.', retryable: false } },
    });
    await rejection;
    expect(warn).toHaveBeenCalledWith('relay.request.failed', expect.objectContaining({
      path: '/api/upload',
      phase: 'response',
      status: 413,
      errorCode: 'AI_SESSION_ATTACHMENTS_TOO_LARGE',
      errorMessage: 'File attachment must be smaller than 524288 bytes.',
    }));
  } finally {
    warn.mockRestore();
  }
});

test('a lost bootstrap response reuses the persisted body and idempotency key', async () => {
  const sessionStore = memoryRelaySessionStore();
  const schema = z.object({ data: z.object({ ok: z.literal(true) }) });
  const first = harness({ sessionStore });
  first.account.bootstrapRelaySession.mockRejectedValueOnce(transientNetworkError());
  await expect(first.transport.request('/api/bootstrap', schema)).rejects.toMatchObject({ code: 'NETWORK_RESET', retryable: true });
  expect(sessionStore.pending).toMatchObject({ type: 'bootstrap' });
  const pending = sessionStore.pending!;
  expect(pending.type).toBe('bootstrap');

  const second = harness({ sessionStore });
  await expect(second.transport.request('/api/bootstrap', schema)).resolves.toEqual({ data: { ok: true } });
  expect(second.account.bootstrapRelaySession).toHaveBeenCalledTimes(1);
  expect(second.account.bootstrapRelaySession).toHaveBeenCalledWith(pending.body, pending.key);
  expect(sessionStore.pending).toBeUndefined();
  expect(second.account.confirmRelaySession).toHaveBeenCalledTimes(1);
});

test('a lost confirm response retries the same confirmation without a second bootstrap', async () => {
  const sessionStore = memoryRelaySessionStore();
  const schema = z.object({ data: z.object({ ok: z.literal(true) }) });
  const first = harness({ sessionStore });
  first.account.confirmRelaySession.mockRejectedValueOnce(transientNetworkError());
  await expect(first.transport.request('/api/bootstrap', schema)).rejects.toMatchObject({ code: 'NETWORK_RESET', retryable: true });
  expect(sessionStore.pending).toMatchObject({ type: 'confirm', selectionId: 'relay_selection_a' });
  const pending = sessionStore.pending!;

  const second = harness({ sessionStore });
  await expect(second.transport.request('/api/bootstrap', schema)).resolves.toEqual({ data: { ok: true } });
  expect(second.account.bootstrapRelaySession).not.toHaveBeenCalled();
  expect(second.account.confirmRelaySession).toHaveBeenCalledTimes(1);
  expect(second.account.confirmRelaySession).toHaveBeenCalledWith(pending.type === 'confirm' ? pending.selectionId : '', pending.body, pending.key);
  expect(sessionStore.pending).toBeUndefined();
});

test('a reconnect reuses an in-flight confirm instead of replaying it', async () => {
  const { account, open, transport } = harness();
  const schema = z.object({ data: z.object({ ok: z.literal(true) }) });
  let resolveConfirm!: (value: any) => void;
  account.confirmRelaySession.mockImplementationOnce((_selectionId: string, input: { winnerAllocationId: string }) => new Promise((resolve) => {
    const candidate = candidates.find((entry) => entry.allocationId === input.winnerAllocationId) ?? candidates[0];
    resolveConfirm = () => resolve({ ...candidate, grant: grantFor(candidate), substituted: false });
  }));

  const initial = transport.request('/api/bootstrap', schema).catch((error) => error);
  await waitForCondition(() => account.confirmRelaySession.mock.calls.length === 1);
  const revalidating = transport.revalidate();
  await flushMicrotasks();
  expect(account.confirmRelaySession).toHaveBeenCalledTimes(1);

  resolveConfirm(undefined);
  await expect(revalidating).resolves.toBeUndefined();
  await initial;
  expect(account.confirmRelaySession).toHaveBeenCalledTimes(1);
  expect(open).toHaveBeenCalledTimes(1);
});

test('an idempotency pending response waits and replays the same confirmation key', async () => {
  jest.useFakeTimers();
  try {
    const { account, transport } = harness();
    const schema = z.object({ data: z.object({ ok: z.literal(true) }) });
    account.confirmRelaySession.mockRejectedValueOnce(Object.assign(new Error('still in progress'), {
      code: 'IDEMPOTENCY_REQUEST_IN_PROGRESS',
      status: 409,
      retryable: true,
    }));

    const request = transport.request('/api/bootstrap', schema);
    await flushMicrotasks();
    expect(account.confirmRelaySession).toHaveBeenCalledTimes(1);
    await jest.advanceTimersByTimeAsync(1_000);
    await expect(request).resolves.toEqual({ data: { ok: true } });
    expect(account.confirmRelaySession).toHaveBeenCalledTimes(2);
    expect(account.confirmRelaySession.mock.calls[0][2]).toBe(account.confirmRelaySession.mock.calls[1][2]);
  } finally {
    jest.useRealTimers();
  }
});

test('a socket loss resumes the same grant without another bootstrap or confirm', async () => {
  const { account, channels, open, transport } = harness();
  const schema = z.object({ data: z.object({ ok: z.literal(true) }) });
  await transport.request('/api/bootstrap', schema);
  channels[0].drop(new MobileControlPlaneTransportError('RELAY_CHANNEL_CLOSED', 'closed', true));

  await expect(transport.request('/api/bootstrap', schema)).resolves.toEqual({ data: { ok: true } });
  expect(account.bootstrapRelaySession).toHaveBeenCalledTimes(1);
  expect(account.confirmRelaySession).toHaveBeenCalledTimes(1);
  expect(open).toHaveBeenLastCalledWith(expect.objectContaining({ mode: 'resume', grant: expect.objectContaining({ sessionId: 'session_a' }) }));
  expect(open).toHaveBeenCalledTimes(2);
});

test('a single E2E handshake timeout keeps the allocation for the next resume', async () => {
  const { account, channels, open, transport } = harness();
  const schema = z.object({ data: z.object({ ok: z.literal(true) }) });
  await transport.request('/api/bootstrap', schema);
  channels[0].drop(new MobileControlPlaneTransportError('RELAY_CHANNEL_CLOSED', 'closed', true));
  open.mockRejectedValueOnce(e2eHandshakeTimeout());

  await expect(transport.request('/api/bootstrap', schema)).rejects.toMatchObject({ code: 'RELAY_E2E_HANDSHAKE_TIMEOUT' });
  await expect(transport.request('/api/bootstrap', schema)).resolves.toEqual({ data: { ok: true } });
  expect(account.bootstrapRelaySession).toHaveBeenCalledTimes(1);
  expect(account.confirmRelaySession).toHaveBeenCalledTimes(1);
  expect(open.mock.calls.map(([input]: any[]) => input.mode)).toEqual(['attach', 'resume', 'resume']);
});

test('consecutive E2E handshake timeouts abandon the allocation and select a fresh Relay', async () => {
  const winnerCache = new RelayWinnerCache({ store: memoryStore() });
  const { account, channels, open, transport } = harness({ winnerCache });
  const schema = z.object({ data: z.object({ ok: z.literal(true) }) });
  await transport.request('/api/bootstrap', schema);
  channels[0].drop(new MobileControlPlaneTransportError('RELAY_CHANNEL_CLOSED', 'closed', true));
  open.mockRejectedValueOnce(e2eHandshakeTimeout()).mockRejectedValueOnce(e2eHandshakeTimeout());

  await expect(transport.request('/api/bootstrap', schema)).rejects.toMatchObject({ code: 'RELAY_E2E_HANDSHAKE_TIMEOUT' });
  await expect(transport.request('/api/bootstrap', schema)).resolves.toEqual({ data: { ok: true } });
  expect(account.bootstrapRelaySession).toHaveBeenCalledTimes(2);
  expect(account.confirmRelaySession).toHaveBeenCalledTimes(2);
  expect(account.bootstrapRelaySession.mock.calls[1][0]).not.toHaveProperty('preferredRelayId');
  expect(open.mock.calls.map(([input]: any[]) => input.mode)).toEqual(['attach', 'resume', 'resume', 'attach']);
});

test('a terminal Relay close discards the grant instead of resuming it', async () => {
  const { account, channels, open, transport } = harness();
  const schema = z.object({ data: z.object({ ok: z.literal(true) }) });
  await transport.request('/api/bootstrap', schema);
  channels[0].drop(new MobileControlPlaneTransportError(
    'RELAY_SOCKET_CLOSED',
    'Cloud Relay closed the socket (4400: RELAY_SESSION_GENERATION_STALE).',
    true,
    undefined,
    4400,
    'RELAY_SESSION_GENERATION_STALE',
  ));

  await expect(transport.request('/api/bootstrap', schema)).resolves.toEqual({ data: { ok: true } });
  expect(account.bootstrapRelaySession).toHaveBeenCalledTimes(2);
  expect(account.confirmRelaySession).toHaveBeenCalledTimes(2);
  expect(open.mock.calls.map(([input]: any[]) => input.mode)).toEqual(['attach', 'attach']);
});

test('an app restart resumes the persisted grant without bootstrap or confirm', async () => {
  const sessionStore = memoryRelaySessionStore();
  const first = harness({ sessionStore });
  const schema = z.object({ data: z.object({ ok: z.literal(true) }) });
  await first.transport.request('/api/bootstrap', schema);
  expect(sessionStore.grant).toMatchObject({ sessionId: 'session_a', generation: 1 });

  const restored = harness({ sessionStore });
  await expect(restored.transport.request('/api/bootstrap', schema)).resolves.toEqual({ data: { ok: true } });
  expect(restored.account.bootstrapRelaySession).not.toHaveBeenCalled();
  expect(restored.account.confirmRelaySession).not.toHaveBeenCalled();
  expect(restored.open).toHaveBeenCalledWith(expect.objectContaining({ mode: 'resume', grant: expect.objectContaining({ sessionId: 'session_a' }) }));
});

test('a locally expired persisted grant is still presented to the Relay and replaced only on terminal rejection', async () => {
  const sessionStore = memoryRelaySessionStore();
  sessionStore.grant = grantFor(candidates[0], 1, { expiresAt: new Date(Date.now() - 1_000).toISOString() });
  const { account, open, transport } = harness({ sessionStore });
  open.mockRejectedValueOnce(new MobileControlPlaneTransportError('RELAY_SESSION_EXPIRED', 'Relay session expired.', false, undefined, 4400, 'RELAY_SESSION_EXPIRED'));
  await transport.request('/api/bootstrap', z.object({ data: z.object({ ok: z.literal(true) }) }));
  expect(open.mock.calls.map(([input]: any[]) => input.mode)).toEqual(['resume', 'attach']);
  expect(account.bootstrapRelaySession).toHaveBeenCalledTimes(1);
  expect(open).toHaveBeenCalledWith(expect.objectContaining({ mode: 'attach' }));
  expect(sessionStore.grant?.generation).toBe(1);
  expect(Date.parse(sessionStore.grant!.expiresAt)).toBeGreaterThan(Date.now());
});

test('a transient resume failure keeps the grant and retries the same resume', async () => {
  const { account, channels, open, transport } = harness();
  const schema = z.object({ data: z.object({ ok: z.literal(true) }) });
  await transport.request('/api/bootstrap', schema);
  open.mockRejectedValueOnce(new MobileControlPlaneTransportError('RELAY_CONNECTION_FAILED', 'temporary', true));
  channels[0].drop(new MobileControlPlaneTransportError('RELAY_CHANNEL_CLOSED', 'closed', true));

  await expect(transport.request('/api/bootstrap', schema)).rejects.toMatchObject({ code: 'RELAY_CONNECTION_FAILED' });
  await expect(transport.request('/api/bootstrap', schema)).resolves.toEqual({ data: { ok: true } });
  expect(account.bootstrapRelaySession).toHaveBeenCalledTimes(1);
  expect(account.confirmRelaySession).toHaveBeenCalledTimes(1);
  expect(open.mock.calls.map(([input]: any[]) => input.mode)).toEqual(['attach', 'resume', 'resume']);
});

test('consecutive resume transport failures abandon a stale grant and reselect', async () => {
  const { account, channels, open, transport } = harness({ maxResumeFailures: 3 });
  const schema = z.object({ data: z.object({ ok: z.literal(true) }) });
  await transport.request('/api/bootstrap', schema);
  channels[0].drop(new MobileControlPlaneTransportError('RELAY_CHANNEL_CLOSED', 'closed', true));
  const closed = () => new MobileControlPlaneTransportError('RELAY_SOCKET_CLOSED', 'socket unavailable', true, undefined, 1006, 'Socket is not connected');
  open.mockRejectedValueOnce(closed()).mockRejectedValueOnce(closed()).mockRejectedValueOnce(closed());

  await expect(transport.request('/api/bootstrap', schema)).rejects.toMatchObject({ code: 'RELAY_SOCKET_CLOSED' });
  await expect(transport.request('/api/bootstrap', schema)).rejects.toMatchObject({ code: 'RELAY_SOCKET_CLOSED' });
  await expect(transport.request('/api/bootstrap', schema)).resolves.toEqual({ data: { ok: true } });
  expect(account.bootstrapRelaySession).toHaveBeenCalledTimes(2);
  expect(account.confirmRelaySession).toHaveBeenCalledTimes(2);
  expect(open.mock.calls.map(([input]: any[]) => input.mode)).toEqual(['attach', 'resume', 'resume', 'resume', 'attach']);
});

test('an authoritative revoked resume falls back to a fresh bootstrap and confirm', async () => {
  const { account, channels, open, transport } = harness();
  const schema = z.object({ data: z.object({ ok: z.literal(true) }) });
  await transport.request('/api/bootstrap', schema);
  open.mockRejectedValueOnce(new MobileControlPlaneTransportError('RELAY_SESSION_REVOKED', 'gone', false));
  channels[0].drop(new MobileControlPlaneTransportError('RELAY_CHANNEL_CLOSED', 'closed', true));

  await expect(transport.request('/api/bootstrap', schema)).resolves.toEqual({ data: { ok: true } });
  expect(account.bootstrapRelaySession).toHaveBeenCalledTimes(2);
  expect(account.confirmRelaySession).toHaveBeenCalledTimes(2);
  expect(open.mock.calls.map(([input]: any[]) => input.mode)).toEqual(['attach', 'resume', 'attach']);
});

test('a terminal Relay close during the first attach discards the grant and reselects once', async () => {
  const { account, open, transport } = harness();
  const schema = z.object({ data: z.object({ ok: z.literal(true) }) });
  open.mockRejectedValueOnce(new MobileControlPlaneTransportError(
    'RELAY_SOCKET_CLOSED',
    'Cloud Relay closed the socket (4400: RELAY_SESSION_GENERATION_STALE).',
    true,
    undefined,
    4400,
    'RELAY_SESSION_GENERATION_STALE',
  ));

  await expect(transport.request('/api/bootstrap', schema)).resolves.toEqual({ data: { ok: true } });
  expect(account.bootstrapRelaySession).toHaveBeenCalledTimes(2);
  expect(account.confirmRelaySession).toHaveBeenCalledTimes(2);
  expect(open.mock.calls.map(([input]: any[]) => input.mode)).toEqual(['attach', 'attach']);
});

test('a grant with an unsupported protocol version is rejected before attaching', async () => {
  const { account, open, transport } = harness();
  const bad = grantFor(candidates[0], 1, { protocolVersion: '2025-01-01' as any });
  account.confirmRelaySession.mockResolvedValueOnce({ ...candidates[0], grant: bad, substituted: false });
  await expect(transport.request('/api/bootstrap', z.object({ data: z.object({ ok: z.literal(true) }) }))).rejects.toMatchObject({ code: 'RELAY_GRANT_AUTHORITY_INVALID' });
  expect(open).not.toHaveBeenCalled();
});

test('page requests announce each newly established channel only once and respect unsubscribe', async () => {
  const { channels, transport } = harness();
  const ready = jest.fn();
  const unsubscribe = transport.subscribeReady(ready);
  const request = () => transport.request('/api/bootstrap', z.object({ data: z.object({ ok: z.literal(true) }) }));
  await Promise.all([request(), request()]);
  expect(ready).toHaveBeenCalledTimes(1);
  channels[0].drop();
  await request();
  expect(ready).toHaveBeenCalledTimes(2);
  unsubscribe();
  channels[1].drop();
  await request();
  expect(ready).toHaveBeenCalledTimes(2);
  transport.suspend();
});

test('revalidate resumes the existing session rather than selecting another Relay', async () => {
  const { account, channels, open, transport } = harness();
  await transport.request('/api/bootstrap', z.object({ data: z.object({ ok: z.literal(true) }) }));
  channels[0].drop();
  await transport.revalidate();
  expect(account.bootstrapRelaySession).toHaveBeenCalledTimes(1);
  expect(open.mock.calls.map(([input]: any[]) => input.mode)).toEqual(['attach', 'resume']);
});

test('revalidate does not report an intentional transport refresh as a network error', async () => {
  const { transport } = harness();
  await transport.request('/api/bootstrap', z.object({ data: z.object({ ok: z.literal(true) }) }));
  const handlers = {
    topics: ['ai.sessions'],
    onOpen: jest.fn(),
    onEvent: jest.fn(),
    onError: jest.fn(),
    onClose: jest.fn(),
  };
  const connection = transport.connectEvents(handlers);
  await flushMicrotasks();

  await transport.revalidate();
  await flushMicrotasks();

  expect(handlers.onOpen).toHaveBeenCalledTimes(1);
  expect(handlers.onError).not.toHaveBeenCalled();
  expect(handlers.onClose).not.toHaveBeenCalled();
  connection.close();
});

test('a newer revalidate cancels a frozen resume and rejects its late channel', async () => {
  const { account, channels, open, transport } = harness();
  const schema = z.object({ data: z.object({ ok: z.literal(true) }) });
  await transport.request('/api/bootstrap', schema);
  channels[0].drop();

  let firstSignal: AbortSignal | undefined;
  let resolveFirst: ((channel: EncryptedRelayChannel) => void) | undefined;
  open.mockImplementationOnce((input: any) => {
    firstSignal = input.signal;
    return new Promise<EncryptedRelayChannel>((resolve) => { resolveFirst = resolve; });
  });
  const frozen = transport.revalidate();
  await waitForCondition(() => Boolean(firstSignal && resolveFirst));

  const replacement = channelHarness();
  channels.push(replacement);
  let replacementSignal: AbortSignal | undefined;
  open.mockImplementationOnce((input: any) => {
    replacementSignal = input.signal;
    return Promise.resolve(replacement.channel);
  });
  await transport.revalidate();

  expect(firstSignal?.aborted).toBe(true);
  expect(replacementSignal?.aborted).toBe(false);
  await expect(frozen).rejects.toMatchObject({ code: 'RELAY_ATTEMPT_CANCELLED' });

  const late = channelHarness();
  channels.push(late);
  resolveFirst?.(late.channel);
  await flushMicrotasks();
  expect(late.channel.close).toHaveBeenCalledWith(1000, 'attempt-cancelled');

  await transport.request('/api/bootstrap', schema);
  expect(replacement.channel.send).toHaveBeenCalledWith(expect.objectContaining({ type: 'request' }));
  expect(late.channel.send).not.toHaveBeenCalled();
  expect(account.bootstrapRelaySession).toHaveBeenCalledTimes(1);
});

test('suspending cancels a frozen resume and keeps the grant for the next foreground', async () => {
  const { account, channels, open, transport } = harness();
  const schema = z.object({ data: z.object({ ok: z.literal(true) }) });
  await transport.request('/api/bootstrap', schema);
  channels[0].drop();

  let suspendedSignal: AbortSignal | undefined;
  open.mockImplementationOnce((input: any) => {
    suspendedSignal = input.signal;
    return new Promise<EncryptedRelayChannel>(() => undefined);
  });
  const frozen = transport.revalidate();
  await waitForCondition(() => Boolean(suspendedSignal));

  transport.suspend();
  expect(suspendedSignal?.aborted).toBe(true);
  await expect(frozen).rejects.toMatchObject({ code: 'RELAY_ATTEMPT_CANCELLED' });

  await expect(transport.request('/api/bootstrap', schema)).resolves.toEqual({ data: { ok: true } });
  expect(account.bootstrapRelaySession).toHaveBeenCalledTimes(1);
  expect(open.mock.calls.map(([input]: any[]) => input.mode)).toEqual(['attach', 'resume', 'resume']);
});

test('lease renewal runs on the same Relay socket without replacing the channel', async () => {
  jest.useFakeTimers();
  try {
    const { account, channels, open, transport } = harness();
    channels.length = 0;
    const created = channelHarness({ leaseExpiresAt: new Date(Date.now() + 6_000).toISOString() });
    channels.push(created);
    open.mockResolvedValueOnce(created.channel);
    await transport.request('/api/bootstrap', z.object({ data: z.object({ ok: z.literal(true) }) }));
    (created.channel.renew as jest.Mock).mockResolvedValueOnce({ generation: 2, committed: true, leaseExpiresAt: new Date(Date.now() + 600_000).toISOString() });

    await jest.advanceTimersByTimeAsync(1_000);
    expect(account.renewRelaySession).toHaveBeenCalledWith('session_a', { expectedGeneration: 1 }, expect.stringMatching(/^relay_renew_/));
    expect(created.channel.renew).toHaveBeenCalledWith(expect.objectContaining({ generation: 2 }), expect.objectContaining({ generation: 2 }));
    expect(open).toHaveBeenCalledTimes(1);

    await expect(transport.request('/api/bootstrap', z.object({ data: z.object({ ok: z.literal(true) }) }))).resolves.toEqual({ data: { ok: true } });
    expect(created.channel.close).not.toHaveBeenCalled();
  } finally {
    jest.useRealTimers();
  }
});

test('the configured E2E rekey boundary re-attaches without bootstrap or confirm', async () => {
  jest.useFakeTimers();
  try {
    const { account, channels, open, transport } = harness({ e2eRekeyIntervalMs: 1_000 });
    await transport.request('/api/bootstrap', z.object({ data: z.object({ ok: z.literal(true) }) }));

    await jest.advanceTimersByTimeAsync(1_000);

    expect(open).toHaveBeenCalledTimes(2);
    expect((open.mock.calls as any[])[1][0]).toEqual(expect.objectContaining({
      mode: 'resume',
      relayUrl: candidates[0].relayUrl,
      grant: expect.objectContaining({ sessionId: 'session_a', generation: 1 }),
    }));
    expect(channels[0].channel.close).toHaveBeenCalledWith(1000, 'e2e-rekey');
    expect(account.bootstrapRelaySession).toHaveBeenCalledTimes(1);
    expect(account.confirmRelaySession).toHaveBeenCalledTimes(1);
  } finally {
    jest.useRealTimers();
  }
});

test('compatibility for mobile-v0.0.12 persisted grants without renewal policy keeps the ten-minute cadence', async () => {
  jest.useFakeTimers();
  try {
    const { account, channels, open, transport } = harness();
    const created = channelHarness({ leaseExpiresAt: new Date(Date.now() + 15 * 60_000).toISOString() });
    channels.push(created);
    open.mockResolvedValueOnce(created.channel);
    await transport.request('/api/bootstrap', z.object({ data: z.object({ ok: z.literal(true) }) }));

    await jest.advanceTimersByTimeAsync(10 * 60_000 - 1);
    expect(account.renewRelaySession).not.toHaveBeenCalled();

    await jest.advanceTimersByTimeAsync(1);
    expect(account.renewRelaySession).toHaveBeenCalledWith('session_a', { expectedGeneration: 1 }, expect.stringMatching(/^relay_renew_/));
    await jest.advanceTimersByTimeAsync(0);
    expect(open).toHaveBeenCalledTimes(1);
    expect(created.channel.close).not.toHaveBeenCalled();
    created.drop();
  } finally {
    jest.useRealTimers();
  }
});

test('the renewed grant is persisted before it is pushed to the Relay', async () => {
  jest.useFakeTimers();
  try {
    const sessionStore = memoryRelaySessionStore();
    const { channels, open, transport } = harness({ sessionStore });
    const created = channelHarness({ leaseExpiresAt: new Date(Date.now() + 6_000).toISOString() });
    channels.push(created);
    open.mockResolvedValueOnce(created.channel);
    await transport.request('/api/bootstrap', z.object({ data: z.object({ ok: z.literal(true) }) }));
    expect(sessionStore.grant?.generation).toBe(1);

    await jest.advanceTimersByTimeAsync(1_000);
    expect(sessionStore.grant?.generation).toBe(2);
    expect(created.channel.renew).toHaveBeenCalledWith(expect.objectContaining({ generation: 2 }), expect.objectContaining({ generation: 2 }));
  } finally {
    jest.useRealTimers();
  }
});

test('a failed renewal leaves the current channel usable and reuses one idempotency key', async () => {
  jest.useFakeTimers();
  try {
    const { account, channels, open, transport } = harness();
    const created = channelHarness({ leaseExpiresAt: new Date(Date.now() + 6_000).toISOString() });
    channels.push(created);
    open.mockResolvedValueOnce(created.channel);
    await transport.request('/api/bootstrap', z.object({ data: z.object({ ok: z.literal(true) }) }));
    account.renewRelaySession.mockRejectedValueOnce(new MobileControlPlaneTransportError('RELAY_RENEW_FAILED', 'temporary', true));

    await jest.advanceTimersByTimeAsync(1_000);
    await expect(transport.request('/api/bootstrap', z.object({ data: z.object({ ok: z.literal(true) }) }))).resolves.toEqual({ data: { ok: true } });
    await jest.advanceTimersByTimeAsync(10_000);
    expect(account.renewRelaySession).toHaveBeenCalledTimes(2);
    expect(account.renewRelaySession.mock.calls[0][2]).toBe(account.renewRelaySession.mock.calls[1][2]);
    expect(open).toHaveBeenCalledTimes(1);
    expect(created.channel.close).not.toHaveBeenCalled();
  } finally {
    jest.useRealTimers();
  }
});

test('in-place renewal preserves pending requests, event subscriptions and TTY streams', async () => {
  jest.useFakeTimers();
  try {
    const { account, channels, open, transport } = harness();
    const created = channelHarness({ leaseExpiresAt: new Date(Date.now() + 6_000).toISOString() });
    channels.push(created);
    open.mockResolvedValueOnce(created.channel);
    await transport.request('/api/bootstrap', z.object({ data: z.object({ ok: z.literal(true) }) }));

    const onEventError = jest.fn();
    transport.connectEvents({ onOpen: jest.fn(), onEvent: jest.fn(), onError: onEventError, onClose: jest.fn() });
    const tty = { onOpen: jest.fn(), onSnapshot: jest.fn(), onOutput: jest.fn(), onResize: jest.fn(), onExit: jest.fn(), onError: jest.fn(), onClose: jest.fn() };
    transport.connectAppSessionTty('instance_a', 'session_a', tty);
    await jest.advanceTimersByTimeAsync(0);

    const send = created.channel.send as jest.Mock;
    send.mockImplementation(() => undefined);
    const pending = transport.request('/api/bootstrap', z.object({ data: z.object({ ok: z.literal(true) }) }));
    await jest.advanceTimersByTimeAsync(0);
    const requestFrame = send.mock.calls.map(([value]: [any]) => value).filter((value) => value.type === 'request').at(-1);
    expect(requestFrame).toBeDefined();
    const sendCountBeforeRenewal = send.mock.calls.length;

    await jest.advanceTimersByTimeAsync(1_000);
    expect(account.renewRelaySession).toHaveBeenCalledTimes(1);
    expect(open).toHaveBeenCalledTimes(1);
    expect(created.channel.close).not.toHaveBeenCalled();
    expect(send.mock.calls.length).toBe(sendCountBeforeRenewal);

    created.emit({ type: 'response', id: requestFrame.id, status: 200, body: { data: { ok: true } } });
    await expect(pending).resolves.toEqual({ data: { ok: true } });
    expect(onEventError).not.toHaveBeenCalled();
    expect(tty.onError).not.toHaveBeenCalled();
  } finally {
    jest.useRealTimers();
  }
});

test('peer-detached drops the socket but keeps the grant for the next resume', async () => {
  const { account, channels, open, transport } = harness();
  const schema = z.object({ data: z.object({ ok: z.literal(true) }) });
  await transport.request('/api/bootstrap', schema);
  channels[0].control({ type: 'peer-detached', sessionId: 'session_a', retryable: true });
  await expect(transport.request('/api/bootstrap', schema)).resolves.toEqual({ data: { ok: true } });
  expect(account.bootstrapRelaySession).toHaveBeenCalledTimes(1);
  expect(open.mock.calls.map(([input]: any[]) => input.mode)).toEqual(['attach', 'resume']);
});

test('session-closed keeps a retryable grant and discards a terminal one', async () => {
  const retryable = harness();
  const schema = z.object({ data: z.object({ ok: z.literal(true) }) });
  await retryable.transport.request('/api/bootstrap', schema);
  retryable.channels[0].control({ type: 'session-closed', sessionId: 'session_a', code: 'idle-timeout', retryable: true });
  await expect(retryable.transport.request('/api/bootstrap', schema)).resolves.toEqual({ data: { ok: true } });
  expect(retryable.account.bootstrapRelaySession).toHaveBeenCalledTimes(1);
  expect(retryable.open.mock.calls.map(([input]: any[]) => input.mode)).toEqual(['attach', 'resume']);

  const terminal = harness();
  await terminal.transport.request('/api/bootstrap', schema);
  terminal.channels[0].control({ type: 'session-closed', sessionId: 'session_a', code: 'expired', retryable: false });
  await expect(terminal.transport.request('/api/bootstrap', schema)).resolves.toEqual({ data: { ok: true } });
  expect(terminal.account.bootstrapRelaySession).toHaveBeenCalledTimes(2);
  expect(terminal.open.mock.calls.map(([input]: any[]) => input.mode)).toEqual(['attach', 'attach']);
});

test('probes candidates in parallel and confirms the fastest one with measurements', async () => {
  const { account, probe, transport } = harness();
  await transport.request('/api/bootstrap', z.object({ data: z.object({ ok: z.literal(true) }) }));
  expect(probe.mock.calls[0][0]).toEqual(candidates.map(({ allocationId, relayUrl }) => ({ allocationId, relayUrl })));
  expect(account.confirmRelaySession).toHaveBeenCalledWith('relay_selection_a', expect.objectContaining({
    winnerAllocationId: 'allocation_a',
    rankedAllocationIds: ['allocation_a', 'allocation_b'],
    fallback: 'none',
    measurements: [
      { allocationId: 'allocation_a', relayId: 'relay_a', mobileRttMs: 10, sampleCount: 2, failureCount: 0 },
      { allocationId: 'allocation_b', relayId: 'relay_b', mobileRttMs: 50, sampleCount: 2, failureCount: 0 },
    ],
  }), expect.stringMatching(/^relay_confirm_/));
});

test('confirms the best settled candidate without requiring every probe to finish', async () => {
  const probe = jest.fn(async () => [
    { allocationId: 'allocation_b', sampleCount: 2, failureCount: 0, mobileRttMs: 20 },
  ]);
  const { account, transport } = harness({ probe });
  await transport.request('/api/bootstrap', z.object({ data: z.object({ ok: z.literal(true) }) }));
  expect(account.confirmRelaySession).toHaveBeenCalledTimes(1);
  expect(account.confirmRelaySession).toHaveBeenCalledWith('relay_selection_a', expect.objectContaining({
    winnerAllocationId: 'allocation_b',
    rankedAllocationIds: ['allocation_b', 'allocation_a'],
    fallback: 'partial-probe',
    measurements: [
      { allocationId: 'allocation_b', relayId: 'relay_b', mobileRttMs: 20, sampleCount: 2, failureCount: 0 },
    ],
  }), expect.stringMatching(/^relay_confirm_/));
});

test('a definite Control Plane delivery failure falls back from settled probes without waiting for the background batch', async () => {
  const ready = [
    { allocationId: 'allocation_a', sampleCount: 2, failureCount: 0, mobileRttMs: 80 },
  ];
  const complete = new Promise<Array<{ allocationId: string; sampleCount: number; failureCount: number; mobileRttMs: number }>>(() => undefined);
  const settled = [
    ...ready,
    { allocationId: 'allocation_b', sampleCount: 2, failureCount: 0, mobileRttMs: 20 },
  ];
  const startProbe = jest.fn(() => ({ ready: Promise.resolve(ready), complete, snapshot: () => settled, cancel: jest.fn() }));
  const winnerCache = new RelayWinnerCache({ store: memoryStore() });
  const { account, open, transport } = harness({ startProbe, winnerCache });
  account.confirmRelaySession.mockRejectedValueOnce(Object.assign(new Error('Control Plane cannot reach the Relay.'), {
    code: 'RELAY_CONTROL_PLANE_UNREACHABLE',
    status: 400,
  }));

  await transport.request('/api/bootstrap', z.object({ data: z.object({ ok: z.literal(true) }) }));

  expect(startProbe).toHaveBeenCalledTimes(1);
  expect(account.confirmRelaySession).toHaveBeenCalledTimes(2);
  expect(account.confirmRelaySession.mock.calls[0][1]).toEqual(expect.objectContaining({ winnerAllocationId: 'allocation_a' }));
  expect(account.confirmRelaySession.mock.calls[1][1]).toEqual(expect.objectContaining({
    winnerAllocationId: 'allocation_b',
    rankedAllocationIds: ['allocation_b', 'allocation_a'],
    fallback: 'none',
    measurements: [
      { allocationId: 'allocation_a', relayId: 'relay_a', mobileRttMs: 80, sampleCount: 2, failureCount: 0 },
      { allocationId: 'allocation_b', relayId: 'relay_b', mobileRttMs: 20, sampleCount: 2, failureCount: 0 },
    ],
  }));
  expect(open.mock.calls[0][0]).toEqual(expect.objectContaining({ relayUrl: 'wss://us.relay.thandoff.com/connect' }));
  expect(await winnerCache.read('control_plane_a', 'default')).toMatchObject({ relayId: 'relay_b', rttMs: 20 });
});

test('consecutive definite failures try every remaining background-probed candidate', async () => {
  const thirdCandidate = {
    allocationId: 'allocation_c', relayId: 'relay_c', relayRegion: 'ap-south', relayUrl: 'wss://sg.relay.thandoff.com/connect', serverScore: 0.6, clientAttach: { role: 'client' },
  };
  const selectionCandidates = [...candidates, thirdCandidate];
  const ready = [
    { allocationId: 'allocation_a', sampleCount: 2, failureCount: 0, mobileRttMs: 80 },
  ];
  const complete = [
    { allocationId: 'allocation_a', sampleCount: 2, failureCount: 0, mobileRttMs: 80 },
    { allocationId: 'allocation_b', sampleCount: 2, failureCount: 0, mobileRttMs: 20 },
    { allocationId: 'allocation_c', sampleCount: 2, failureCount: 0, mobileRttMs: 40 },
  ];
  const startProbe = jest.fn(() => ({ ready: Promise.resolve(ready), complete: Promise.resolve(complete), snapshot: () => complete, cancel: jest.fn() }));
  const { account, open, transport } = harness({ startProbe });
  account.bootstrapRelaySession.mockResolvedValueOnce(bootstrapResult({ selection: selection({ candidates: selectionCandidates }) }));
  const controlPlaneUnreachable = () => Object.assign(new Error('Control Plane cannot reach the Relay.'), {
    code: 'RELAY_CONTROL_PLANE_UNREACHABLE',
    status: 400,
  });
  account.confirmRelaySession
    .mockRejectedValueOnce(controlPlaneUnreachable())
    .mockRejectedValueOnce(controlPlaneUnreachable())
    .mockImplementationOnce(async (_selectionId: string, input: { winnerAllocationId: string }) => {
      const candidate = selectionCandidates.find((entry) => entry.allocationId === input.winnerAllocationId)!;
      return { ...candidate, grant: grantFor(candidate), substituted: false };
    });

  await transport.request('/api/bootstrap', z.object({ data: z.object({ ok: z.literal(true) }) }));

  expect(account.confirmRelaySession).toHaveBeenCalledTimes(3);
  expect(account.confirmRelaySession.mock.calls.map((call: any[]) => call[1].winnerAllocationId)).toEqual([
    'allocation_a',
    'allocation_b',
    'allocation_c',
  ]);
  expect(account.confirmRelaySession.mock.calls[2][1]).toEqual(expect.objectContaining({
    winnerAllocationId: 'allocation_c',
    rankedAllocationIds: ['allocation_c', 'allocation_a', 'allocation_b'],
  }));
  expect(open.mock.calls[0][0]).toEqual(expect.objectContaining({ relayUrl: 'wss://sg.relay.thandoff.com/connect' }));
});

test('fallback retries use candidates that finish probing after the first failure', async () => {
  const thirdCandidate = {
    allocationId: 'allocation_c', relayId: 'relay_c', relayRegion: 'ap-south', relayUrl: 'wss://sg.relay.thandoff.com/connect', serverScore: 0.6, clientAttach: { role: 'client' },
  };
  const selectionCandidates = [...candidates, thirdCandidate];
  const ready = [
    { allocationId: 'allocation_a', sampleCount: 2, failureCount: 0, mobileRttMs: 80 },
  ];
  let settled = [...ready];
  const startProbe = jest.fn(() => ({
    ready: Promise.resolve(ready),
    complete: new Promise<typeof settled>(() => undefined),
    snapshot: () => settled,
    cancel: jest.fn(),
  }));
  const { account, open, transport } = harness({ startProbe });
  account.bootstrapRelaySession.mockResolvedValueOnce(bootstrapResult({ selection: selection({ candidates: selectionCandidates }) }));
  const controlPlaneUnreachable = () => Object.assign(new Error('Control Plane cannot reach the Relay.'), {
    code: 'RELAY_CONTROL_PLANE_UNREACHABLE',
    status: 400,
  });
  account.confirmRelaySession
    .mockRejectedValueOnce(controlPlaneUnreachable())
    .mockImplementationOnce(async () => {
      settled = [
        ...settled,
        { allocationId: 'allocation_b', sampleCount: 2, failureCount: 0, mobileRttMs: 20 },
        { allocationId: 'allocation_c', sampleCount: 2, failureCount: 0, mobileRttMs: 40 },
      ];
      throw controlPlaneUnreachable();
    })
    .mockImplementationOnce(async (_selectionId: string, input: { winnerAllocationId: string }) => {
      const candidate = selectionCandidates.find((entry) => entry.allocationId === input.winnerAllocationId)!;
      return { ...candidate, grant: grantFor(candidate), substituted: false };
    });

  await transport.request('/api/bootstrap', z.object({ data: z.object({ ok: z.literal(true) }) }));

  expect(account.confirmRelaySession.mock.calls.map((call: any[]) => call[1].winnerAllocationId)).toEqual([
    'allocation_a',
    'allocation_b',
    'allocation_c',
  ]);
  expect(account.confirmRelaySession.mock.calls[2][1]).toEqual(expect.objectContaining({
    winnerAllocationId: 'allocation_c',
    measurements: [
      { allocationId: 'allocation_a', relayId: 'relay_a', mobileRttMs: 80, sampleCount: 2, failureCount: 0 },
      { allocationId: 'allocation_b', relayId: 'relay_b', mobileRttMs: 20, sampleCount: 2, failureCount: 0 },
      { allocationId: 'allocation_c', relayId: 'relay_c', mobileRttMs: 40, sampleCount: 2, failureCount: 0 },
    ],
  }));
  expect(open.mock.calls[0][0]).toEqual(expect.objectContaining({ relayUrl: 'wss://sg.relay.thandoff.com/connect' }));
});

test('a cached winner can also fall back to a background-probed candidate', async () => {
  const store = memoryStore();
  const winnerCache = new RelayWinnerCache({ store });
  await winnerCache.write('control_plane_a', { relayId: 'relay_a', relayUrl: 'wss://eu.relay.thandoff.com/connect', rttMs: 11, networkFingerprint: 'default' });
  const startProbe = jest.fn()
    .mockReturnValueOnce({
      ready: Promise.resolve([{ allocationId: 'allocation_a', sampleCount: 1, failureCount: 0, mobileRttMs: 80 }]),
      complete: Promise.resolve([{ allocationId: 'allocation_a', sampleCount: 1, failureCount: 0, mobileRttMs: 80 }]),
      snapshot: () => [{ allocationId: 'allocation_a', sampleCount: 1, failureCount: 0, mobileRttMs: 80 }],
      cancel: jest.fn(),
    })
    .mockReturnValueOnce({
      ready: Promise.resolve([]),
      complete: Promise.resolve([{ allocationId: 'allocation_b', sampleCount: 2, failureCount: 0, mobileRttMs: 20 }]),
      snapshot: () => [{ allocationId: 'allocation_b', sampleCount: 2, failureCount: 0, mobileRttMs: 20 }],
      cancel: jest.fn(),
    });
  const { account, open, transport } = harness({ winnerCache, startProbe });
  account.bootstrapRelaySession.mockResolvedValue(bootstrapResult({ selection: selection({ preferredHonored: true }) }));
  account.confirmRelaySession.mockRejectedValueOnce(Object.assign(new Error('Control Plane cannot reach the Relay.'), {
    code: 'RELAY_CONTROL_PLANE_UNREACHABLE',
    status: 400,
  }));

  await transport.request('/api/bootstrap', z.object({ data: z.object({ ok: z.literal(true) }) }));

  expect(startProbe).toHaveBeenCalledTimes(2);
  expect(startProbe.mock.calls[0][0]).toEqual([{ allocationId: 'allocation_a', relayUrl: 'wss://eu.relay.thandoff.com/connect' }]);
  expect(startProbe.mock.calls[1][0]).toEqual([{ allocationId: 'allocation_b', relayUrl: 'wss://us.relay.thandoff.com/connect' }]);
  expect(account.confirmRelaySession).toHaveBeenCalledTimes(2);
  expect(account.confirmRelaySession.mock.calls[1][1]).toEqual(expect.objectContaining({ winnerAllocationId: 'allocation_b' }));
  expect(open.mock.calls[0][0]).toEqual(expect.objectContaining({ relayUrl: 'wss://us.relay.thandoff.com/connect' }));
});

test('remembered winner is validated with one sample on the next selection', async () => {
  const store = memoryStore();
  const winnerCache = new RelayWinnerCache({ store });
  const first = harness({ winnerCache });
  await first.transport.request('/api/bootstrap', z.object({ data: z.object({ ok: z.literal(true) }) }));
  expect(store.values.get(RelayWinnerCache.key('control_plane_a'))).toEqual(expect.stringContaining('"relayId":"relay_a"'));

  const probe = fastestProbe();
  const second = harness({ winnerCache, probe });
  second.account.bootstrapRelaySession.mockResolvedValue(bootstrapResult({ selection: selection({ preferredHonored: true }) }));
  await second.transport.request('/api/bootstrap', z.object({ data: z.object({ ok: z.literal(true) }) }));
  expect(second.account.bootstrapRelaySession).toHaveBeenCalledWith(expect.objectContaining({ preferredRelayId: 'relay_a' }), expect.any(String));
  expect(probe).toHaveBeenCalledTimes(2);
  expect(probe.mock.calls[0][0]).toEqual([{ allocationId: 'allocation_a', relayUrl: 'wss://eu.relay.thandoff.com/connect' }]);
  expect(probe.mock.calls[0][1]).toEqual(expect.objectContaining({ samples: 1, budgetMs: 400 }));
  expect(probe.mock.calls[1][0]).toEqual([{ allocationId: 'allocation_b', relayUrl: 'wss://us.relay.thandoff.com/connect' }]);
  expect(probe.mock.calls[1][1]).toEqual(expect.objectContaining({ attemptId: expect.any(String) }));
});

test('a changed network fingerprint does not reuse the remembered Relay', async () => {
  const store = memoryStore();
  const winnerCache = new RelayWinnerCache({ store });
  await harness({ winnerCache, networkFingerprint: () => 'wifi' }).transport.request('/api/bootstrap', z.object({ data: z.object({ ok: z.literal(true) }) }));

  const probe = fastestProbe();
  const moved = harness({ winnerCache, probe, networkFingerprint: () => 'cellular' });
  await moved.transport.request('/api/bootstrap', z.object({ data: z.object({ ok: z.literal(true) }) }));
  expect(moved.account.bootstrapRelaySession).toHaveBeenCalledWith(expect.not.objectContaining({ preferredRelayId: expect.anything() }), expect.any(String));
  expect(probe.mock.calls[0][0]).toEqual(candidates.map(({ allocationId, relayUrl }) => ({ allocationId, relayUrl })));
});

test('all failed probes defer to the Coordinator ranking', async () => {
  const probe = jest.fn(async (targets: Array<{ allocationId: string }>) => targets.map((target) => ({ allocationId: target.allocationId, sampleCount: 2, failureCount: 2 })));
  const { account, transport } = harness({ probe });
  await transport.request('/api/bootstrap', z.object({ data: z.object({ ok: z.literal(true) }) }));
  expect(account.confirmRelaySession).toHaveBeenCalledWith('relay_selection_a', expect.objectContaining({ winnerAllocationId: 'allocation_a', fallback: 'server-order' }), expect.stringMatching(/^relay_confirm_/));
});

test('a failed cached-winner attach clears the cache and retries a full selection once', async () => {
  const store = memoryStore();
  const winnerCache = new RelayWinnerCache({ store });
  await winnerCache.write('control_plane_a', { relayId: 'relay_a', relayUrl: 'wss://eu.relay.thandoff.com/connect', rttMs: 11, networkFingerprint: 'default' });
  const probe = fastestProbe();
  const { account, channels, open, transport } = harness({ winnerCache, probe });
  account.bootstrapRelaySession.mockResolvedValueOnce(bootstrapResult({ selection: selection({ preferredHonored: true }) }));
  open.mockRejectedValueOnce(new MobileControlPlaneTransportError('RELAY_SOCKET_FAILED', 'failed', true));
  await transport.request('/api/bootstrap', z.object({ data: z.object({ ok: z.literal(true) }) }));
  expect(open).toHaveBeenCalledTimes(2);
  expect(account.bootstrapRelaySession).toHaveBeenCalledTimes(2);
  expect(account.bootstrapRelaySession).toHaveBeenLastCalledWith(expect.not.objectContaining({ preferredRelayId: 'relay_a' }), expect.any(String));
  expect(channels).toHaveLength(1);
});

test('profile cannot inject authorization, cross-origin routes or stale binding identity', async () => {
  const first = harness();
  await expect(first.transport.request('https://attacker.test/', z.any())).rejects.toMatchObject({ code: 'RELAY_ROUTE_INVALID' });
  await expect(first.transport.request('/api/health', z.any(), { headers: { authorization: 'Bearer stolen' } })).rejects.toMatchObject({ code: 'RELAY_AUTH_HEADER_FORBIDDEN' });

  const stale = bootstrapResult();
  stale.relayTicket.bindingRevision = 1;
  const account = accountStub() as any;
  account.bootstrapRelaySession.mockResolvedValue(stale);
  const transport = new RelayControlPlaneTransport(profile, account, jest.fn(), { probeRelayCandidates: fastestProbe() as any, proofKey });
  await expect(transport.request('/api/health', z.any())).rejects.toMatchObject({ code: 'RELAY_TARGET_IDENTITY_CHANGED' });
});

test('event topic updates are sent in place without reconnecting the channel', async () => {
  const { channels, open, transport } = harness();
  await transport.request('/api/bootstrap', z.object({ data: z.object({ ok: z.literal(true) }) }));
  const connection = transport.connectEvents({ topics: ['ai.sessions'], onOpen() {}, onEvent() {}, onError() {}, onClose() {} });
  await Promise.resolve();
  const request = { instanceId: 'instance-1', requestId: '2'.repeat(32) };
  const demand = { messageDeltas: { allInstances: false, instanceIds: [request.instanceId] }, timelineAllSessions: false, timelineSessions: [], messageSubscriptionRequests: [request] };
  connection.updateAiSessionTransient!(demand);
  expect(channels[0].channel.send).toHaveBeenLastCalledWith(expect.objectContaining({
    type: 'event-subscribe',
    body: expect.objectContaining({ aiSessionTransient: demand }),
  }));
  connection.updateTopics!(['nodes']);
  expect(channels[0].channel.send).toHaveBeenLastCalledWith(expect.objectContaining({
    type: 'event-subscribe',
    body: expect.objectContaining({ eventEnvelopeVersion: COMPACT_EVENT_ENVELOPE_VERSION, topics: ['nodes'], metricInstanceIds: [] }),
  }));
  expect(open).toHaveBeenCalledTimes(1);
  connection.close();
});

test.each([60, 120])('server policy renews a %i-minute grant at twenty minutes and reschedules from the next signed policy', async (ttlMinutes) => {
  jest.useFakeTimers();
  try {
    const { account, channels, open, transport } = harness();
    account.confirmRelaySession.mockImplementationOnce(async () => ({
      ...candidates[0], substituted: false,
      grant: grantFor(candidates[0], 1, { expiresAt: new Date(Date.now() + ttlMinutes * 60_000).toISOString(), renewAfterMs: 20 * 60_000 }),
    }));
    account.renewRelaySession.mockImplementationOnce(async () => ({
      grant: grantFor(candidates[0], 2, { expiresAt: new Date(Date.now() + ttlMinutes * 60_000).toISOString(), renewAfterMs: 7 * 60_000 }),
    }));
    const created = channelHarness({ leaseExpiresAt: new Date(Date.now() + ttlMinutes * 60_000).toISOString() });
    channels.push(created);
    open.mockResolvedValueOnce(created.channel);
    (created.channel.renew as jest.Mock).mockImplementation(async (grant: RelaySessionGrant) => ({ generation: grant.generation, committed: true, leaseExpiresAt: grant.expiresAt }));
    await transport.request('/api/bootstrap', z.object({ data: z.object({ ok: z.literal(true) }) }));
    await jest.advanceTimersByTimeAsync(20 * 60_000 - 1);
    expect(account.renewRelaySession).not.toHaveBeenCalled();
    await jest.advanceTimersByTimeAsync(1);
    expect(account.renewRelaySession).toHaveBeenCalledTimes(1);
    await jest.advanceTimersByTimeAsync(7 * 60_000 - 1);
    expect(account.renewRelaySession).toHaveBeenCalledTimes(1);
    await jest.advanceTimersByTimeAsync(1);
    expect(account.renewRelaySession).toHaveBeenCalledTimes(2);
    expect(open).toHaveBeenCalledTimes(1);
    created.drop();
  } finally {
    jest.useRealTimers();
  }
});

test('returning after thirty minutes resumes the persisted sixty-minute grant and promptly renews the missed interval', async () => {
  jest.useFakeTimers();
  try {
    const sessionStore = memoryRelaySessionStore();
    sessionStore.grant = grantFor(candidates[0], 1, {
      expiresAt: new Date(Date.now() + 60 * 60_000).toISOString(), renewAfterMs: 20 * 60_000,
    });
    jest.setSystemTime(Date.now() + 30 * 60_000);
    const { account, channels, open, transport } = harness({ sessionStore });
    await transport.request('/api/bootstrap', z.object({ data: z.object({ ok: z.literal(true) }) }));
    expect(open).toHaveBeenCalledWith(expect.objectContaining({ mode: 'resume' }));
    expect(account.bootstrapRelaySession).not.toHaveBeenCalled();
    expect(account.confirmRelaySession).not.toHaveBeenCalled();
    expect(account.renewRelaySession).not.toHaveBeenCalled();
    await jest.advanceTimersByTimeAsync(1_000);
    expect(account.renewRelaySession).toHaveBeenCalledTimes(1);
    expect(sessionStore.grant?.generation).toBe(2);
    expect(open).toHaveBeenCalledTimes(1);
    channels[0].drop();
  } finally {
    jest.useRealTimers();
  }
});

test('renewal intervals beyond the JS timer range re-arm without renewing early', async () => {
  jest.useFakeTimers();
  try {
    const { account, channels, open, transport } = harness({ e2eRekeyIntervalMs: 0 });
    const renewAfterMs = 30 * 24 * 60 * 60_000;
    const expiresAt = new Date(Date.now() + 2 * renewAfterMs).toISOString();
    account.confirmRelaySession.mockImplementationOnce(async () => ({
      ...candidates[0], substituted: false,
      grant: grantFor(candidates[0], 1, { expiresAt, renewAfterMs }),
    }));
    const created = channelHarness({ leaseExpiresAt: expiresAt });
    channels.push(created);
    open.mockResolvedValueOnce(created.channel);
    await transport.request('/api/bootstrap', z.object({ data: z.object({ ok: z.literal(true) }) }));
    await jest.advanceTimersByTimeAsync(2 ** 31 - 1);
    expect(account.renewRelaySession).not.toHaveBeenCalled();
    await jest.advanceTimersByTimeAsync(renewAfterMs - (2 ** 31 - 1) - 1);
    expect(account.renewRelaySession).not.toHaveBeenCalled();
    await jest.advanceTimersByTimeAsync(1);
    expect(account.renewRelaySession).toHaveBeenCalledTimes(1);
    created.drop();
  } finally {
    jest.useRealTimers();
  }
});


test('browser channel capability is optional, relays binary data, and reset closes TCP without replay', async () => {
  const h = harness();
  await h.transport.request('/api/bootstrap', z.object({ data: z.object({ ok: z.literal(true) }) }));
  const current = h.channels[0];
  expect(await h.transport.supportsBrowserChannel()).toBe(false);
  current.channel.sendBrowser = jest.fn();
  jest.mocked(current.channel.send).mockImplementation((value: any) => {
    if (value.type === 'request') queueMicrotask(() => current.emit({ type: 'response', id: value.id, status: 200, body: { data: {
      payload: { version: 1, kind: 'control-plane', controlPlaneId: 'local_cp', publicKey: { algorithm: 'Ed25519', encoding: 'base64url', value: 'a'.repeat(43), fingerprint: profile.identity.publicKeyFingerprint },
        capabilities: { ...profile.capabilities, browserTunnel: { cloudRelay: true } }, protocolVersion: '2026-10-01', issuedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 60_000).toISOString() },
      signature: 's'.repeat(86),
    } } }));
    if (value.type === 'browser-channel-open') queueMicrotask(() => current.emit({ type: 'browser-channel-opened', tunnelId: value.tunnelId }));
  });
  expect(await h.transport.supportsBrowserChannel()).toBe(true);
  const onClose = jest.fn();
  const channel = await h.transport.openBrowserChannel('instance_a', { onMessage: async () => {}, onClose });
  await channel.send({ bytes: new Uint8Array([1, 255]), binary: true });
  expect(current.channel.sendBrowser).toHaveBeenCalledWith({ tunnelId: 1, bytes: new Uint8Array([1, 255]), binary: true });
  current.drop(new Error('connection lost'));
  expect(onClose).toHaveBeenCalledTimes(1);
  await expect(channel.send({ bytes: new Uint8Array([1]), binary: true })).rejects.toMatchObject({ code: 'BROWSER_CHANNEL_CLOSED' });
  h.transport.suspend();
});

test('remote desktop signaling and fallback sockets use the Cloud Relay byte channel', async () => {
  const h = harness();
  await h.transport.request('/api/bootstrap', z.object({ data: z.object({ ok: z.literal(true) }) }));
  const current = h.channels[0];
  current.channel.sendBrowser = jest.fn();
  jest.mocked(current.channel.send).mockImplementation((value: any) => {
    if (value.type === 'request') queueMicrotask(() => current.emit({ type: 'response', id: value.id, status: 200, body: { data: {
      payload: { version: 1, kind: 'control-plane', controlPlaneId: 'local_cp', publicKey: { algorithm: 'Ed25519', encoding: 'base64url', value: 'a'.repeat(43), fingerprint: profile.identity.publicKeyFingerprint },
        capabilities: { ...profile.capabilities, remoteDesktop: { direct: true, cloudRelay: true } }, protocolVersion: '2026-10-01', issuedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 60_000).toISOString() },
      signature: 's'.repeat(86),
    } } }));
    if (value.type === 'remote-desktop-channel-open') queueMicrotask(() => current.emit({ type: 'browser-channel-opened', tunnelId: value.tunnelId }));
  });
  const onOpen = jest.fn();
  const onMessage = jest.fn();
  const onClose = jest.fn();
  const socket = h.transport.openAuthenticatedWebSocket!({
    path: '/api/controlled-instances/inst_a/remote-desktop-sessions/rdv_a/signal?ticket=ticket_a',
    protocols: ['taskhandoff.remote-desktop.2026-11-11'],
  }, { onOpen, onMessage, onClose });
  expect(socket.readyState).toBe(0);
  for (let attempt = 0; attempt < 20 && !onOpen.mock.calls.length; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  expect(onOpen).toHaveBeenCalledTimes(1);
  expect(socket.readyState).toBe(1);
  socket.send('{"type":"signalAlive"}');
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(current.channel.sendBrowser).toHaveBeenCalledWith(expect.objectContaining({ tunnelId: 1, binary: false }));
  current.emit({ type: 'browser-channel-data', browserData: {
    tunnelId: 1, bytes: new TextEncoder().encode('{"type":"ready"}'), binary: false,
  } });
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(onMessage).toHaveBeenCalledWith('{"type":"ready"}');
  current.emit({ type: 'browser-channel-data', browserData: {
    tunnelId: 1, bytes: new Uint8Array([1, 2, 3]), binary: true,
  } });
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(onMessage.mock.calls.at(-1)?.[0]).toBeInstanceOf(ArrayBuffer);
  socket.close();
  expect(socket.readyState).toBe(3);
  expect(onClose).toHaveBeenCalledTimes(1);
  h.transport.suspend();
});

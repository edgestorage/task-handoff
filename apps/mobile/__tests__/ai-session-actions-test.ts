import { ControlPlaneAiSessionsSchema, type ControlPlaneClient } from '@task-handoff/control-plane-client';
import { aiSessionMessageForMentionSpans, type AiSessionMentionSpan } from '@task-handoff/protocol/ai-sessions';

import { MobileAiSessionActionCoordinator, MobileAiSessionDraftStore, mobileAiSessionBusyKey } from '../src/ai-sessions/actions';
import { MobileAiSessionStore } from '../src/ai-sessions/store';
import type { SecureValueStore } from '../src/platform/secure-storage';
import { MOBILE_AI_SESSION_PERMISSION_TTL_MS, MobileAiSessionPermissionStore } from '../src/ai-sessions/permission-store';

function client(overrides: Partial<ControlPlaneClient['aiSessions']> = {}) {
  const snapshot = { updatedAt: '2026-08-05T00:00:00.000Z', instances: [] };
  return { aiSessions: {
    list: jest.fn().mockResolvedValue(snapshot),
    sendMessage: jest.fn().mockResolvedValue({}), approval: jest.fn().mockResolvedValue({}), interrupt: jest.fn().mockResolvedValue({}),
    close: jest.fn().mockResolvedValue({}),
    setPinned: jest.fn().mockResolvedValue({ sessionId: 'session', disposition: 'updated' }),
    markUnread: jest.fn().mockResolvedValue({ sessionId: 'session', unread: true }),
    executeCommand: jest.fn().mockResolvedValue({ command: 'goal' }),
    rename: jest.fn().mockResolvedValue({ disposition: 'renamed', aiSessionId: 'session', title: 'Renamed' }),
    updateModelSelection: jest.fn().mockResolvedValue({}),
    fork: jest.fn().mockResolvedValue({ disposition: 'created', aiSessionId: 'forked-session', providerSessionId: 'forked-provider', creationSource: 'ai-session' }),
    steerQueue: jest.fn().mockResolvedValue({}), retryQueue: jest.fn().mockResolvedValue({}), removeQueue: jest.fn().mockResolvedValue({}),
    editQueue: jest.fn().mockResolvedValue({}), reorderQueue: jest.fn().mockResolvedValue({}),
    ...overrides,
  } } as unknown as ControlPlaneClient;
}

test('busy keys isolate Control Plane, session, action, and queue identity', () => {
  expect(new Set([
    mobileAiSessionBusyKey('cp-a', 'i', 's', 'send'),
    mobileAiSessionBusyKey('cp-b', 'i', 's', 'send'),
    mobileAiSessionBusyKey('cp-a', 'i', 's', 'interrupt'),
    mobileAiSessionBusyKey('cp-a', 'i', 's', 'queue-retry', 'q-1'),
    mobileAiSessionBusyKey('cp-a', 'i', 's', 'queue-retry', 'q-2'),
  ]).size).toBe(5);
});

test('blocks duplicate action submission while the first request is unresolved', async () => {
  let resolve!: (value: unknown) => void;
  const pending = new Promise((done) => { resolve = done; });
  const api = client({ interrupt: jest.fn().mockReturnValue(pending) });
  const coordinator = new MobileAiSessionActionCoordinator('cp', api, new MobileAiSessionStore());
  const first = coordinator.interrupt('instance', 'session');
  expect(await coordinator.interrupt('instance', 'session')).toEqual({ disposition: 'duplicate-blocked' });
  resolve({});
  expect((await first).disposition).toBe('accepted');
  expect(api.aiSessions.interrupt).toHaveBeenCalledTimes(1);
});

test('color tag actions block only the pending color and wait for authoritative data', async () => {
  const timestamp = '2026-12-08T00:00:00.000Z';
  const snapshot = (colorTags: string[], revision: number) => ControlPlaneAiSessionsSchema.parse({
    updatedAt: timestamp,
    instances: [{ instanceId: 'instance', streamId: 'stream', revision, aiSessions: { updatedAt: timestamp, sessions: [{
      id: 'session', agent: 'codex', status: 'idle', phase: 'unknown', startedAt: timestamp, updatedAt: timestamp, colorTags,
    }] } }],
  });
  const refresh = jest.fn();
  const setColorTag = jest.fn().mockResolvedValue({ sessionId: 'session', disposition: 'updated' });
  const store = new MobileAiSessionStore();
  store.replaceSnapshot('cp', snapshot([], 1));
  const coordinator = new MobileAiSessionActionCoordinator('cp', client({ setColorTag, refresh }), store);
  const red = coordinator.setColorTag('instance', 'session', 'red', true);
  expect(await coordinator.setColorTag('instance', 'session', 'red', false)).toEqual({ disposition: 'duplicate-blocked' });
  const purple = coordinator.setColorTag('instance', 'session', 'purple', true);
  expect(store.session('cp', 'instance', 'session')?.colorTags).toEqual([]);
  store.replaceSnapshot('cp', snapshot(['red', 'purple'], 2));
  expect((await red).disposition).toBe('accepted');
  expect((await purple).disposition).toBe('accepted');
  expect(setColorTag).toHaveBeenCalledTimes(2);
  expect(refresh).not.toHaveBeenCalled();
});

test('pin actions wait for authoritative data without mutating the local store', async () => {
  const timestamp = '2026-12-08T00:00:00.000Z';
  const snapshot = (pinned: boolean, revision: number) => ControlPlaneAiSessionsSchema.parse({
    updatedAt: timestamp,
    instances: [{ instanceId: 'instance', streamId: 'stream', revision, aiSessions: { updatedAt: timestamp, sessions: [{
      id: 'session', agent: 'codex', status: 'idle', phase: 'unknown', startedAt: timestamp, updatedAt: timestamp,
      ...(pinned ? { pinned: true } : {}),
    }] } }],
  });
  const refresh = jest.fn();
  const setPinned = jest.fn().mockResolvedValue({ sessionId: 'session', disposition: 'updated' });
  const store = new MobileAiSessionStore();
  store.replaceSnapshot('cp', snapshot(false, 1));
  const coordinator = new MobileAiSessionActionCoordinator('cp', client({ setPinned, refresh }), store);
  const request = coordinator.setPinned('instance', 'session', true);
  expect(await coordinator.setPinned('instance', 'session', false)).toEqual({ disposition: 'duplicate-blocked' });
  expect(store.session('cp', 'instance', 'session')?.pinned).toBeUndefined();
  store.replaceSnapshot('cp', snapshot(true, 2));
  expect((await request).disposition).toBe('accepted');
  expect(setPinned).toHaveBeenCalledWith('instance', 'session', true);
  expect(refresh).not.toHaveBeenCalled();
});

test('closes through the shared client with an idempotency key and waits for authoritative events', async () => {
  const api = client();
  const coordinator = new MobileAiSessionActionCoordinator('cp', api, new MobileAiSessionStore());
  expect((await coordinator.close('instance', 'session', 'close-request-1')).disposition).toBe('accepted');
  expect(api.aiSessions.close).toHaveBeenCalledWith('instance', 'session', 'close-request-1');
  expect(api.aiSessions.list).not.toHaveBeenCalled();
});

test('renames through the shared client without mutating the authoritative store', async () => {
  const api = client();
  const store = new MobileAiSessionStore();
  const coordinator = new MobileAiSessionActionCoordinator('cp', api, store);
  const input = { title: 'Renamed', expectedTitle: 'Original', clientRequestId: 'rename-request-1' };

  expect((await coordinator.rename('instance', 'session', input)).disposition).toBe('accepted');
  expect(api.aiSessions.rename).toHaveBeenCalledWith('instance', 'session', input);
  expect(api.aiSessions.list).not.toHaveBeenCalled();
  expect(store.session('cp', 'instance', 'session')).toBeUndefined();
});

test('marks a session unread through the shared client', async () => {
  const api = client();
  const coordinator = new MobileAiSessionActionCoordinator('cp', api, new MobileAiSessionStore());

  expect((await coordinator.markUnread('instance', 'session')).disposition).toBe('accepted');
  expect(api.aiSessions.markUnread).toHaveBeenCalledWith('instance', 'session');
  expect(api.aiSessions.list).not.toHaveBeenCalled();
});

test('bulk close limits concurrency and reports individual failures', async () => {
  let active = 0;
  let maximumActive = 0;
  const close = jest.fn().mockImplementation(async (_instanceId: string, sessionId: string) => {
    active += 1;
    maximumActive = Math.max(maximumActive, active);
    await new Promise<void>((resolve) => setImmediate(resolve));
    active -= 1;
    if (sessionId === 'session-2') throw Object.assign(new Error('rejected'), { status: 409 });
    return {};
  });
  const coordinator = new MobileAiSessionActionCoordinator('cp', client({ close }), new MobileAiSessionStore());
  const targets = Array.from({ length: 5 }, (_, index) => ({ instanceId: 'instance', sessionId: `session-${index}` }));

  expect(await coordinator.closeMany(targets, (() => { let id = 0; return () => `request-${id++}`; })(), 2)).toEqual({ total: 5, failed: 1 });
  expect(maximumActive).toBe(2);
  expect(close.mock.calls.map((call) => call[2])).toEqual(['request-0', 'request-1', 'request-2', 'request-3', 'request-4']);
});

test('updates model selection through the shared client without mutating local session state', async () => {
  const api = client();
  const store = new MobileAiSessionStore();
  const coordinator = new MobileAiSessionActionCoordinator('cp', api, store);
  const selection = { modelEntityId: 'mdl-two', modelName: 'same-name' };
  expect((await coordinator.updateModelSelection('instance', 'session', 'model-request-1', selection)).disposition).toBe('accepted');
  expect(api.aiSessions.updateModelSelection).toHaveBeenCalledWith('instance', 'session', 'model-request-1', selection);
  expect(store.session('cp', 'instance', 'session')).toBeUndefined();
});

test('keeps an authoritative action response accepted when only the follow-up snapshot refresh fails', async () => {
  const api = client({ list: jest.fn().mockRejectedValue(Object.assign(new Error('offline'), { code: 'DIRECT_NETWORK_FAILED', retryable: true })) });
  const coordinator = new MobileAiSessionActionCoordinator('cp', api, new MobileAiSessionStore());
  expect((await coordinator.interrupt('instance', 'session')).disposition).toBe('accepted');
  expect(coordinator.state(mobileAiSessionBusyKey('cp', 'instance', 'session', 'interrupt')).phase).toBe('idle');
  expect(api.aiSessions.list).not.toHaveBeenCalled();
});

test('does not replay an uncertain send and recovers from the authoritative snapshot', async () => {
  const error = Object.assign(new Error('connection lost'), { code: 'DIRECT_NETWORK_FAILED', retryable: true });
  const api = client({ sendMessage: jest.fn().mockRejectedValue(error) });
  const store = new MobileAiSessionStore();
  const coordinator = new MobileAiSessionActionCoordinator('cp', api, store);
  const result = await coordinator.send('instance', 'session', 'hello');
  expect(result).toEqual(expect.objectContaining({ disposition: 'result-unknown', error: expect.stringMatching(/result is unknown/i) }));
  expect(api.aiSessions.sendMessage).toHaveBeenCalledTimes(1);
  expect(api.aiSessions.list).toHaveBeenCalledTimes(1);
  expect(coordinator.state(mobileAiSessionBusyKey('cp', 'instance', 'session', 'send')).phase).toBe('result-unknown');
  expect((await coordinator.send('instance', 'session', 'hello')).disposition).toBe('duplicate-blocked');
  expect(api.aiSessions.sendMessage).toHaveBeenCalledTimes(1);
});

test('retries an uncertain send with the same idempotency key when the instance supports it', async () => {
  const error = Object.assign(new Error('connection lost'), { code: 'DIRECT_NETWORK_FAILED', retryable: true });
  const sendMessage = jest.fn()
    .mockRejectedValueOnce(error)
    .mockResolvedValueOnce({});
  const api = client({ sendMessage });
  const coordinator = new MobileAiSessionActionCoordinator('cp', api, new MobileAiSessionStore(), () => 'send-request-1');

  expect((await coordinator.send('instance', 'session', 'hello', undefined, [], 'auto', { idempotent: true })).disposition).toBe('result-unknown');
  expect(coordinator.state(mobileAiSessionBusyKey('cp', 'instance', 'session', 'send')).phase).toBe('failed');

  expect((await coordinator.send('instance', 'session', 'hello', undefined, [], 'auto', { idempotent: true })).disposition).toBe('accepted');
  expect(coordinator.state(mobileAiSessionBusyKey('cp', 'instance', 'session', 'send')).phase).toBe('idle');
  expect(sendMessage).toHaveBeenCalledTimes(2);
  const first = sendMessage.mock.calls[0][2];
  const second = sendMessage.mock.calls[1][2];
  expect(first.clientRequestId).toBe('send-request-1');
  expect(second.clientRequestId).toBe('send-request-1');
});

test('replays an uncertain fork only with the same idempotency key', async () => {
  const error = Object.assign(new Error('connection lost'), { code: 'DIRECT_NETWORK_FAILED', retryable: true });
  const fork = jest.fn()
    .mockRejectedValueOnce(error)
    .mockResolvedValueOnce({ disposition: 'already-created', aiSessionId: 'forked-session', providerSessionId: 'forked-provider', creationSource: 'ai-session' });
  const api = client({ fork });
  const coordinator = new MobileAiSessionActionCoordinator('cp', api, new MobileAiSessionStore());

  expect(await coordinator.fork('instance', 'session', 'turn-1', 'fork-request-1')).toEqual({
    disposition: 'accepted',
    result: expect.objectContaining({ aiSessionId: 'forked-session' }),
  });
  expect(fork).toHaveBeenCalledTimes(2);
  expect(fork).toHaveBeenNthCalledWith(1, 'instance', 'session', expect.objectContaining({ clientRequestId: 'fork-request-1', throughTurnId: 'turn-1' }));
  expect(fork).toHaveBeenNthCalledWith(2, 'instance', 'session', expect.objectContaining({ clientRequestId: 'fork-request-1', throughTurnId: 'turn-1' }));
  expect(coordinator.state(mobileAiSessionBusyKey('cp', 'instance', 'session', 'fork', 'turn-1')).phase).toBe('idle');
});

test('allows an unknown fork to be retried later without changing its idempotency key', async () => {
  const error = Object.assign(new Error('connection lost'), { code: 'DIRECT_NETWORK_FAILED', retryable: true });
  const fork = jest.fn()
    .mockRejectedValueOnce(error)
    .mockRejectedValueOnce(error)
    .mockResolvedValueOnce({ disposition: 'already-created', aiSessionId: 'forked-session', providerSessionId: 'forked-provider', creationSource: 'ai-session' });
  const api = client({ fork });
  const coordinator = new MobileAiSessionActionCoordinator('cp', api, new MobileAiSessionStore());

  expect((await coordinator.fork('instance', 'session', 'turn-1', 'original-request')).disposition).toBe('result-unknown');
  expect((await coordinator.fork('instance', 'session', 'turn-1', 'different-proposal')).disposition).toBe('accepted');
  expect(fork).toHaveBeenCalledTimes(3);
  for (const call of fork.mock.calls) expect(call[2]).toEqual(expect.objectContaining({ clientRequestId: 'original-request' }));
});

test('returns a failed action error while retaining it in coordinator diagnostics', async () => {
  const api = client({ interrupt: jest.fn().mockRejectedValue(Object.assign(new Error('Request rejected'), { status: 400 })) });
  const coordinator = new MobileAiSessionActionCoordinator('cp', api, new MobileAiSessionStore());

  expect(await coordinator.interrupt('instance', 'session')).toEqual({ disposition: 'failed', error: 'Request rejected' });
  expect(coordinator.state(mobileAiSessionBusyKey('cp', 'instance', 'session', 'interrupt'))).toEqual(expect.objectContaining({ phase: 'failed', error: 'Request rejected' }));
});

test('preserves explicit steer mode at the protocol boundary', async () => {
  const api = client();
  const coordinator = new MobileAiSessionActionCoordinator('cp', api, new MobileAiSessionStore());
  await coordinator.send('instance', 'session', 'redirect', 'ask', [], 'steer');
  expect(api.aiSessions.sendMessage).toHaveBeenCalledWith('instance', 'session', expect.objectContaining({ message: 'redirect', mode: 'steer' }));
});

test('edits and reorders queued messages with the authoritative queue revision', async () => {
  const api = client();
  const coordinator = new MobileAiSessionActionCoordinator('cp', api, new MobileAiSessionStore());
  await coordinator.editQueue('instance', 'session', 'queue-1', 7, 'revised');
  await coordinator.editQueue('instance', 'session', 'queue-2', 8, 'with attachment', [{ id: 'attachment-1', source: { type: 'retained' } }]);
  await coordinator.reorderQueue('instance', 'session', 8, ['queue-2', 'queue-1']);
  expect(api.aiSessions.editQueue).toHaveBeenCalledWith('instance', 'session', 'queue-1', { expectedRevision: 7, message: 'revised' });
  expect(api.aiSessions.editQueue).toHaveBeenCalledWith('instance', 'session', 'queue-2', { expectedRevision: 8, message: 'with attachment', attachments: [{ id: 'attachment-1', source: { type: 'retained' } }] });
  expect(api.aiSessions.reorderQueue).toHaveBeenCalledWith('instance', 'session', { expectedRevision: 8, queueIds: ['queue-2', 'queue-1'] });
});

test('pauses and resumes the queue through the shared client', async () => {
  const pauseQueue = jest.fn().mockResolvedValue({});
  const coordinator = new MobileAiSessionActionCoordinator('cp', client({ pauseQueue }), new MobileAiSessionStore());
  expect((await coordinator.pauseQueue('instance', 'session', true)).disposition).toBe('accepted');
  expect((await coordinator.pauseQueue('instance', 'session', false)).disposition).toBe('accepted');
  expect(pauseQueue).toHaveBeenNthCalledWith(1, 'instance', 'session', { paused: true });
  expect(pauseQueue).toHaveBeenNthCalledWith(2, 'instance', 'session', { paused: false });
});

test('executes goal pause, resume, and clear through the shared command endpoint', async () => {
  const executeCommand = jest.fn().mockResolvedValue({ command: 'goal' });
  const coordinator = new MobileAiSessionActionCoordinator('cp', client({ executeCommand }), new MobileAiSessionStore());

  expect((await coordinator.goal('instance', 'session', 'pause')).disposition).toBe('accepted');
  expect((await coordinator.goal('instance', 'session', 'resume')).disposition).toBe('accepted');
  expect((await coordinator.goal('instance', 'session', 'clear')).disposition).toBe('accepted');
  expect(executeCommand).toHaveBeenNthCalledWith(1, 'instance', 'session', { command: 'goal', argument: 'pause' });
  expect(executeCommand).toHaveBeenNthCalledWith(2, 'instance', 'session', { command: 'goal', argument: 'resume' });
  expect(executeCommand).toHaveBeenNthCalledWith(3, 'instance', 'session', { command: 'goal', argument: 'clear' });
});

test('executes an edited goal objective through the shared command endpoint', async () => {
  const executeCommand = jest.fn().mockResolvedValue({ command: 'goal' });
  const coordinator = new MobileAiSessionActionCoordinator('cp', client({ executeCommand }), new MobileAiSessionStore());

  expect((await coordinator.goal('instance', 'session', 'edit Ship the mobile goal editor')).disposition).toBe('accepted');
  expect(executeCommand).toHaveBeenCalledWith('instance', 'session', {
    command: 'goal',
    argument: 'edit Ship the mobile goal editor',
  });
});

test('allows an idempotent goal command to be retried after an unknown result', async () => {
  const executeCommand = jest.fn()
    .mockRejectedValueOnce(Object.assign(new Error('connection lost'), { code: 'DIRECT_NETWORK_FAILED', retryable: true }))
    .mockResolvedValueOnce({ command: 'goal' });
  const coordinator = new MobileAiSessionActionCoordinator('cp', client({ executeCommand }), new MobileAiSessionStore());

  expect((await coordinator.goal('instance', 'session', 'pause')).disposition).toBe('result-unknown');
  expect((await coordinator.goal('instance', 'session', 'pause')).disposition).toBe('accepted');
  expect(executeCommand).toHaveBeenCalledTimes(2);
});

test('send idempotency includes the exact mention target and position', async () => {
  const sendMessage = jest.fn().mockRejectedValue(new Error('connection lost'));
  const api = client({ sendMessage });
  let requests = 0;
  const coordinator = new MobileAiSessionActionCoordinator('cp', api, new MobileAiSessionStore(), () => `send-request-${++requests}`);
  const text = '  \u{1F600} @file @file  ';
  const first: AiSessionMentionSpan = { start: 10, end: 15, reference: { kind: 'file', name: 'file', path: 'first/file' } };
  const second = { ...first, reference: { ...first.reference, path: 'second/file' } };
  for (const span of [first, first, second]) {
    const { message, mentions, references } = aiSessionMessageForMentionSpans(text, [span]);
    await coordinator.send('instance', 'session', message, undefined, [], 'auto', { idempotent: true, mentions, references });
  }
  const requestsSent = sendMessage.mock.calls.map((call) => call[2]);
  expect(requestsSent.map(({ clientRequestId }) => clientRequestId)).toEqual(['send-request-1', 'send-request-1', 'send-request-2']);
  expect(requestsSent[0]).toMatchObject({ message: '\u{1F600} @file @file', mentions: [{ start: 8, end: 13, reference: first.reference }], references: [first.reference] });
  expect(requestsSent[2].mentions[0].reference.path).toBe('second/file');
});

test('drafts are versioned and isolated by complete session identity', async () => {
  const values = new Map<string, string>();
  const storage: SecureValueStore = {
    available: async () => true,
    get: async (key) => values.get(key),
    set: async (key, value) => { values.set(key, value); },
    remove: async (key) => { values.delete(key); },
  };
  const drafts = new MobileAiSessionDraftStore(storage);
  await drafts.write('cp-a', 'instance', 'session', { text: 'alpha' });
  await drafts.write('cp-b', 'instance', 'session', { text: 'beta' });
  expect(await drafts.read('cp-a', 'instance', 'session')).toEqual({ text: 'alpha' });
  expect(await drafts.read('cp-b', 'instance', 'session')).toEqual({ text: 'beta' });
  await drafts.clearProfile('cp-a');
  expect(await drafts.read('cp-a', 'instance', 'session')).toEqual({ text: '' });
  expect(await drafts.read('cp-b', 'instance', 'session')).toEqual({ text: 'beta' });
});

test('mobile-v0.0.24 plain drafts remain readable and optional spans round-trip', async () => {
  let raw = JSON.stringify({ version: 1, text: '@file @file', updatedAt: '2026-08-05T00:00:00.000Z', future: true });
  const drafts = new MobileAiSessionDraftStore({
    available: async () => true,
    get: async (key) => key.startsWith('draft.v1.') ? raw : undefined,
    set: async (key, value) => { if (key.startsWith('draft.v1.')) raw = value; },
    remove: async () => undefined,
  });
  expect(await drafts.read('cp', 'instance', 'session')).toEqual({ text: '@file @file' });
  const mention: AiSessionMentionSpan = { start: 6, end: 11, reference: { kind: 'file', name: 'file', path: 'docs/file' } };
  await drafts.write('cp', 'instance', 'session', { text: '@file @file', mentions: [mention] });
  expect(JSON.parse(raw)).toMatchObject({ version: 1, text: '@file @file' });
  expect(await drafts.read('cp', 'instance', 'session')).toEqual({ text: '@file @file', mentions: [mention] });
  raw = JSON.stringify({ ...JSON.parse(raw), mentions: [{ ...mention, end: 100 }] });
  expect(await drafts.read('cp', 'instance', 'session')).toEqual({ text: '@file @file' });
});

test('draft writes are serialized so an older native write cannot overwrite newer text', async () => {
  const values = new Map<string, string>();
  const storage: SecureValueStore = {
    available: async () => true,
    get: async (key) => values.get(key),
    set: async (key, value) => {
      if (value.includes('older')) await new Promise((resolve) => setTimeout(resolve, 10));
      values.set(key, value);
    },
    remove: async (key) => { values.delete(key); },
  };
  const drafts = new MobileAiSessionDraftStore(storage);
  await Promise.all([
    drafts.write('cp', 'instance', 'session', { text: 'older' }),
    drafts.write('cp', 'instance', 'session', { text: 'newer' }),
  ]);
  expect(await drafts.read('cp', 'instance', 'session')).toEqual({ text: 'newer' });
});

test('permission modes survive restart, expire after 30 days, and remain isolated by profile and session', async () => {
  const values = new Map<string, string>();
  const storage: SecureValueStore = {
    available: async () => true,
    get: async (key) => values.get(key),
    set: async (key, value) => { values.set(key, value); },
    remove: async (key) => { values.delete(key); },
  };
  const now = Date.parse('2026-08-06T00:00:00.000Z');
  const permissions = new MobileAiSessionPermissionStore(storage);
  await permissions.write('cp-a', 'instance', 'session', 'full-access', now);

  const afterRestart = new MobileAiSessionPermissionStore(storage);
  expect(await afterRestart.read('cp-a', 'instance', 'session', 'ask', now + 1)).toBe('full-access');
  expect(await afterRestart.read('cp-b', 'instance', 'session', 'auto-review', now + 1)).toBe('auto-review');
  expect(await afterRestart.read('cp-a', 'instance', 'other-session', 'ask', now + 1)).toBe('ask');
  expect(await afterRestart.read('cp-a', 'instance', 'session', 'auto-review', now + MOBILE_AI_SESSION_PERMISSION_TTL_MS)).toBe('auto-review');

  await afterRestart.clearProfile('cp-a');
  expect(await new MobileAiSessionPermissionStore(storage).read('cp-a', 'instance', 'session', 'ask', now + 2)).toBe('ask');
  expect(await new MobileAiSessionPermissionStore(storage).read('cp-b', 'instance', 'session', 'ask', now + 2)).toBe('auto-review');
});

test('a request finishing after page or profile switch only recovers its original Control Plane state', async () => {
  let resolve!: (value: unknown) => void;
  const oldApi = client({ approval: jest.fn().mockReturnValue(new Promise((done) => { resolve = done; })) });
  const newApi = client();
  const store = new MobileAiSessionStore();
  const oldPage = new MobileAiSessionActionCoordinator('cp-old', oldApi, store);
  const pending = oldPage.approval('instance', 'session', 'allow');
  const newPage = new MobileAiSessionActionCoordinator('cp-new', newApi, store);
  await newPage.interrupt('instance', 'session');
  resolve({});
  await pending;
  expect(oldApi.aiSessions.list).not.toHaveBeenCalled();
  expect(newApi.aiSessions.list).not.toHaveBeenCalled();
  expect(store.profile('cp-old').controlPlaneId).toBe('cp-old');
  expect(store.profile('cp-new').controlPlaneId).toBe('cp-new');
});

test('a request finishing after profile deletion cannot recreate cleared session cache', async () => {
  let resolveSnapshot!: (value: unknown) => void;
  const api = client({
    interrupt: jest.fn().mockRejectedValue(Object.assign(new Error('connection lost'), { code: 'DIRECT_NETWORK_FAILED', retryable: true })),
    list: jest.fn().mockReturnValue(new Promise((resolve) => { resolveSnapshot = resolve; })),
  });
  const store = new MobileAiSessionStore();
  store.profile('cp-deleted');
  const coordinator = new MobileAiSessionActionCoordinator('cp-deleted', api, store);
  const pending = coordinator.interrupt('instance', 'session');
  await Promise.resolve();
  store.clearProfile('cp-deleted');
  resolveSnapshot({ updatedAt: '2026-08-05T00:00:00.000Z', instances: [] });
  await pending;
  expect(store.hasProfile('cp-deleted')).toBe(false);
});

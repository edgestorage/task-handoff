import { activeMobileStreamingMessage, MOBILE_MESSAGE_TURN_LIMIT, MOBILE_TIMELINE_ITEMS_PER_TURN, MobileAiSessionStore, mobileControlPlaneQueryKeys } from '../src/ai-sessions/store';
import { MobileAiSessionController } from '../src/ai-sessions/controller';
import {
  applyControlPlaneAiSessionStreamEvent,
  type ControlPlaneAiSessions,
  type ControlPlaneClient,
} from '@task-handoff/control-plane-client';
import { AiSessionDetailSchema, AiSessionEventType, AiSessionStatusSchema, AiSessionTurnIndexSchema, type AiSessionStreamEvent } from '@task-handoff/protocol/ai-sessions';
import { supportsDirectoryAiSessionTimelineCapability } from '@task-handoff/protocol/control-plane-directory';
import { MobileControlPlaneTransportError, type MobileControlPlaneEventHandlers, type MobileControlPlaneTransport } from '../src/control-plane/transport';
import { AiSessionMessageSubscriptionReadyEventType, type AiSessionMessageSubscriptionReady, type AiSessionTransientSubscription } from '@task-handoff/protocol/events';
import type { AiSessionActiveMessageRead } from '@task-handoff/protocol/ai-sessions';

jest.mock('expo-crypto', () => ({ randomUUID: () => jest.requireActual('node:crypto').randomUUID() }));

function snapshot(instanceId: string, sessionId: string): ControlPlaneAiSessions {
  const updatedAt = '2026-08-05T00:00:00.000Z';
  return {
    updatedAt,
    instances: [{
      instanceId,
      streamId: `stream-${instanceId}`,
      revision: 1,
      aiSessions: {
        runningCount: 0,
        waitingCount: 0,
        staleCount: 0,
        updatedAt,
        sessions: [{
          id: sessionId,
          providerSessionId: sessionId,
          creationSource: 'ai-session',
          agent: 'codex',
          status: 'idle',
          phase: 'unknown',
          startedAt: updatedAt,
          updatedAt,
          queue: { revision: 0, pendingCount: 0, items: [] },
          toolCallsSinceLastMessage: 0,
          subAgents: [],
          unread: false,
        }],
      },
    }],
  };
}

describe('active assistant message recovery', () => {
  const instanceId = 'instance-recovery';
  const sessionId = 'session-recovery';
  const streamId = `stream-${instanceId}`;
  const controlPlaneId = 'control-plane-recovery';
  const generatedAt = '2026-08-05T00:00:00.000Z';
  const activeTurnId = 'provider-turn';
  const itemId = 'assistant-item';
  const prefix = 'hello \u{1F30A}';

  function projection(status: 'running' | 'idle', revision: number, generation = streamId) {
    const data = snapshot(instanceId, sessionId);
    const instance = data.instances[0];
    instance.streamId = generation;
    instance.revision = revision;
    const session = instance.aiSessions.sessions[0];
    session.status = status;
    if (status === 'running') session.activeTurnId = activeTurnId;
    return data;
  }

  const nextTick = () => new Promise<void>((resolve) => setImmediate(resolve));
  const turn = { id: 'local-turn', providerTurnId: activeTurnId, phase: 'responding', revision: 2, startedAt: generatedAt, updatedAt: generatedAt } as const;

  function indexTurn(store: MobileAiSessionStore) {
    store.setSessionTurnIndex(controlPlaneId, instanceId, 'turns-1', {
      sessionId,
      revision: 'turns-1',
      turns: [{ ...turn, status: 'running', bodyRevision: 'body-2' }],
    });
  }

  async function harness(status: 'running' | 'idle' = 'running') {
    const store = new MobileAiSessionStore();
    const reads: { resolve(value: AiSessionActiveMessageRead): void; signal: AbortSignal }[] = [];
    const activeMessage = jest.fn((_instance: string, _session: string, signal: AbortSignal) => new Promise<AiSessionActiveMessageRead>((resolve) => reads.push({ resolve, signal })));
    const list = jest.fn(async () => projection(status, 1));
    const client = { aiSessions: { list, activeMessage, sync: async () => { throw new MobileControlPlaneTransportError('NOT_FOUND', 'Missing route', false, 404); } } } as unknown as ControlPlaneClient;
    const controller = new MobileAiSessionController(controlPlaneId, client, {} as MobileControlPlaneTransport, store);
    const publish = jest.fn((_demand: AiSessionTransientSubscription) => jest.fn());
    const watch = () => controller.watchActiveMessage(instanceId, sessionId, publish);
    const ready = (request: AiSessionMessageSubscriptionReady = publish.mock.calls.at(-1)?.[0].messageSubscriptionRequests?.[0]!) => controller.applyEvent({
      type: AiSessionMessageSubscriptionReadyEventType,
      scope: { instanceId },
      payload: request,
    });
    const delta = (text: string, offset: number, sequence = 1, item = itemId, generation = streamId) => controller.applyEvent({
      type: AiSessionEventType.MessageDelta,
      scope: { instanceId },
      payload: { instanceId, sessionId, turnId: activeTurnId, itemId: item, delta: text, generatedAt },
      messagePosition: { streamId: generation, offset, itemSequence: sequence },
    });
    const read = (text = prefix, generation = streamId) => ({ message: { turnId: activeTurnId, itemId, text, position: { streamId: generation, itemSequence: 1, offset: text.length } } });
    const text = () => activeMobileStreamingMessage(store.sessionView(controlPlaneId, instanceId, sessionId).messages, { id: 'local-turn', providerTurnId: activeTurnId })?.receivedText;
    await controller.start(undefined, { managed: true });
    return { store, controller, activeMessage, reads, publish, watch, ready, delta, read, text };
  }

  test('switching back waits for the current confirmation and restores overlapping UTF-16 deltas once', async () => {
    const app = await harness();
    const leave = app.watch();
    const previous = app.publish.mock.calls[0][0].messageSubscriptionRequests?.[0];
    expect(previous?.sessionId).toBe(sessionId);
    leave();
    const leaveAgain = app.watch();
    expect(app.ready(previous)).toBe(false);
    app.delta(' suffix', prefix.length);
    expect(app.text()).toBeUndefined();
    expect(app.activeMessage).not.toHaveBeenCalled();
    expect(app.ready()).toBe(true);
    expect(app.ready()).toBe(true);
    expect(app.activeMessage).toHaveBeenCalledTimes(1);
    app.reads[0].resolve(app.read());
    await nextTick();
    app.delta(' suffix', prefix.length);
    app.delta('!', (prefix + ' suffix').length);
    expect(app.text()).toBe(prefix + ' suffix!');
    expect(app.activeMessage).toHaveBeenCalledTimes(1);
    leaveAgain();
  });

  test('an idle subscription confirmation skips the active-message recovery read', async () => {
    const app = await harness('idle');
    const leave = app.watch();
    const request = app.publish.mock.calls[0][0].messageSubscriptionRequests?.[0]!;
    expect(app.ready({ ...request, hasActiveMessage: false })).toBe(true);
    expect(app.activeMessage).not.toHaveBeenCalled();
    expect(app.text()).toBeUndefined();
    leave();
  });

  test('an active or legacy subscription confirmation still recovers the message prefix', async () => {
    const active = await harness();
    const leaveActive = active.watch();
    const activeRequest = active.publish.mock.calls[0][0].messageSubscriptionRequests?.[0]!;
    expect(active.ready({ ...activeRequest, hasActiveMessage: true })).toBe(true);
    expect(active.activeMessage).toHaveBeenCalledTimes(1);
    leaveActive();

    const legacy = await harness();
    const leaveLegacy = legacy.watch();
    expect(legacy.ready()).toBe(true);
    expect(legacy.activeMessage).toHaveBeenCalledTimes(1);
    leaveLegacy();
  });

  test('retains a prefix until the running snapshot arrives and does not reread on overlap', async () => {
    const app = await harness('idle');
    app.watch();
    app.ready();
    app.delta(' suffix', prefix.length);
    app.reads[0].resolve(app.read());
    await nextTick();
    expect(app.text()).toBeUndefined();
    expect(app.activeMessage).toHaveBeenCalledTimes(1);
    app.store.replaceSnapshot(controlPlaneId, projection('running', 2));
    expect(app.text()).toBe(prefix + ' suffix');
    expect(app.activeMessage).toHaveBeenCalledTimes(1);
  });

  test('a server without subscription confirmation still streams legacy deltas', async () => {
    const app = await harness();
    app.watch();
    for (const delta of [prefix, ' suffix']) {
      expect(app.controller.applyEvent({
        type: AiSessionEventType.MessageDelta,
        scope: { instanceId },
        payload: { instanceId, sessionId, turnId: activeTurnId, itemId, delta, generatedAt },
      })).toBe(true);
    }
    expect(app.activeMessage).not.toHaveBeenCalled();
    expect(app.text()).toBe(prefix + ' suffix');
  });

  test('an in-flight prefix cannot replace a newer item or reactivate a completed Turn', async () => {
    const app = await harness();
    app.watch();
    app.ready();
    app.delta('new item', 0, 2, 'next-item');
    app.reads[0].resolve(app.read());
    await nextTick();
    expect(app.text()).toBe('new item');
    indexTurn(app.store);
    expect(app.store.setSessionTurn(controlPlaneId, instanceId, sessionId, 'body-2', {
      ...turn, lastMessageItemId: 'next-item', lastMessage: 'final answer', status: 'completed',
    })).toBe(true);
    app.delta(' late', 8, 2, 'next-item');
    expect(app.text()).toBeUndefined();
    expect(app.store.session(controlPlaneId, instanceId, sessionId)?.turns?.[0].lastMessage).toBe('final answer');
  });

  test('a completed HTTP Turn takes precedence over a late active-message read', async () => {
    const app = await harness();
    app.watch();
    app.ready();
    app.delta(prefix, 0);
    expect(app.text()).toBe(prefix);
    indexTurn(app.store);
    expect(app.store.setSessionTurn(controlPlaneId, instanceId, sessionId, 'body-2', {
      ...turn, lastMessageItemId: itemId, lastMessage: prefix + ' final', status: 'completed',
    })).toBe(true);
    app.reads[0].resolve(app.read());
    await nextTick();
    expect(app.text()).toBeUndefined();
    expect(app.store.session(controlPlaneId, instanceId, sessionId)?.turns?.[0].lastMessage).toBe(prefix + ' final');
  });

  test('a compact completion keeps received text until the matching Turn body takes over', async () => {
    const app = await harness();
    indexTurn(app.store);
    app.store.setSessionTurn(controlPlaneId, instanceId, sessionId, 'body-2', { ...turn, status: 'running' });
    const text = prefix.repeat(150);
    app.delta(text, 0);
    expect(app.text()).toBe(text);
    const completed = projection('idle', 2);
    const summary = completed.instances[0].aiSessions.sessions[0];
    summary.latestTurnRef = { id: turn.id, bodyRevision: 'body-3' };
    summary.lastMessageItemId = itemId;
    summary.lastMessage = text.slice(0, 800);
    app.store.replaceSnapshot(controlPlaneId, completed);
    const view = () => app.store.sessionView(controlPlaneId, instanceId, sessionId);
    expect(view().messages).toEqual([expect.objectContaining({ itemId, receivedText: text, status: 'complete' })]);
    app.delta(' late', text.length);
    app.store.replaceSnapshot(controlPlaneId, completed);
    expect(app.text()).toBe(text);
    expect(app.store.setSessionTurn(controlPlaneId, instanceId, sessionId, 'body-3', {
      ...turn, revision: 3, status: 'completed', lastMessageItemId: itemId, lastMessage: 'Corrected final answer',
    }, 'body-3')).toBe(true);
    expect(view().messages).toEqual([]);
    expect(view().session?.turns?.[0].lastMessage).toBe('Corrected final answer');
  });

  test('a compact completion cannot carry a different item or Turn across the handoff', async () => {
    for (const [latestId, finalItem] of [[turn.id, 'other-item'], ['other-turn', itemId]]) {
      const app = await harness();
      indexTurn(app.store);
      app.delta(prefix, 0);
      expect(app.text()).toBe(prefix);
      const completed = projection('idle', 2);
      const summary = completed.instances[0].aiSessions.sessions[0];
      summary.latestTurnRef = { id: latestId, bodyRevision: 'body-3' };
      summary.lastMessageItemId = finalItem;
      app.store.replaceSnapshot(controlPlaneId, completed);
      expect(app.text()).toBeUndefined();
    }
  });

  test('a newer running body replaces stale text only after the HTTP timeline proves item order', async () => {
    const app = await harness();
    indexTurn(app.store);
    app.delta('old stream', 0);
    expect(app.store.setSessionTurn(controlPlaneId, instanceId, sessionId, 'body-2', {
      ...turn, lastMessageItemId: 'next-item', lastMessage: 'new body', status: 'running',
    })).toBe(true);
    const timelineMessage = (id: string, text: string) => ({ id, turnId: turn.id, type: 'ai-message' as const, text });
    app.store.applyTimelineItem(controlPlaneId, { instanceId, sessionId, providerSessionId: sessionId, generatedAt, item: timelineMessage('next-item', 'new body') });
    expect(app.text()).toBe('old stream');
    app.store.resolveTurnTimeline(controlPlaneId, instanceId, sessionId, turn, [timelineMessage(itemId, 'old stream'), timelineMessage('next-item', 'new body')]);
    expect(app.text()).toBeUndefined();
    expect(app.store.session(controlPlaneId, instanceId, sessionId)?.turns?.[0].lastMessage).toBe('new body');
    app.delta('live new stream', 0, 3, 'new-live');
    app.store.resolveTurnTimeline(controlPlaneId, instanceId, sessionId, turn, [timelineMessage(itemId, 'old stream'), timelineMessage('next-item', 'new body')]);
    expect(app.text()).toBe('live new stream');
  });

  test('a running snapshot with an older body does not replace the current stream', async () => {
    const app = await harness();
    app.delta(prefix, 0);
    const newerSnapshot = projection('running', 2);
    newerSnapshot.instances[0].aiSessions.sessions[0].turns = [{
      ...turn, status: 'running', lastMessageItemId: 'older-item', lastMessage: 'stale body',
    }];
    app.store.replaceSnapshot(controlPlaneId, newerSnapshot);
    expect(app.text()).toBe(prefix);
    app.delta(' suffix', prefix.length);
    expect(app.text()).toBe(prefix + ' suffix');
  });

  test('disconnect aborts the read and reconnect activates a new generation and request', async () => {
    const app = await harness();
    app.watch();
    const previous = app.publish.mock.calls[0][0].messageSubscriptionRequests?.[0];
    app.ready();
    app.controller.onConnectionError();
    expect(app.reads[0].signal.aborted).toBe(true);
    app.store.replaceSnapshot(controlPlaneId, projection('running', 2, 'new-stream'));
    await app.controller.start(undefined, { managed: true });
    app.store.replaceSnapshot(controlPlaneId, projection('running', 3, 'new-stream'));
    expect(app.ready(previous)).toBe(false);
    app.ready();
    app.reads[0].resolve(app.read('stale prefix'));
    app.reads[1].resolve(app.read('new generation', 'new-stream'));
    await nextTick();
    app.delta('stale event', 0, 3);
    expect(app.text()).toBe('new generation');
    app.controller.stop();
  });
});

describe('MobileAiSessionStore identity isolation', () => {
  test('selected session detail restores compact snapshot turns, queue, and sub-agents', () => {
    const store = new MobileAiSessionStore();
    const compact = snapshot('instance-detail', 'session-detail');
    const summary = compact.instances[0].aiSessions.sessions[0];
    compact.instances[0].aiSessions.sessions[0] = {
      ...summary,
      detailRevision: 'detail-1',
      turnsRevision: 'turns-1',
      turnCount: 1,
      subAgentCount: 1,
      queue: { revision: 2, pendingCount: 1, items: [] },
    };
    store.replaceSnapshot('cp-detail', compact);
    const detail = AiSessionStatusSchema.parse({
      ...summary,
      turns: [{
        id: 'turn-1',
        status: 'completed',
        phase: 'responding',
        userPrompt: 'question',
        lastMessage: 'answer',
        startedAt: summary.startedAt,
        updatedAt: summary.updatedAt,
      }],
      subAgents: [{ threadId: 'sub-1', status: 'running', message: 'working', updatedAt: summary.updatedAt }],
      queue: {
        revision: 2,
        pendingCount: 1,
        items: [{ id: 'queue-1', message: 'next', status: 'queued', createdAt: summary.startedAt, updatedAt: summary.startedAt }],
      },
      counters: { toolCalls: 0, edits: 0, approvals: 0 },
    });

    const compactSummary = compact.instances[0].aiSessions.sessions[0];
    store.setSessionDetail('cp-detail', 'instance-detail', compactSummary.detailRevision!, AiSessionDetailSchema.parse({
      id: detail.id,
      appBindingKeys: detail.appBindingKeys,
      cwd: detail.cwd,
      error: detail.error,
      providerMeta: detail.providerMeta,
      queue: detail.queue,
      subAgents: detail.subAgents,
    }));
    store.setSessionTurnIndex('cp-detail', 'instance-detail', compactSummary.turnsRevision!, AiSessionTurnIndexSchema.parse({
      sessionId: detail.id,
      revision: compactSummary.turnsRevision || 'turns-1',
      turns: detail.turns?.map((turn) => ({
        id: turn.id,
        providerTurnId: turn.providerTurnId,
        status: turn.status,
        phase: turn.phase,
        revision: turn.revision,
        startedAt: turn.startedAt,
        updatedAt: turn.updatedAt,
        completedAt: turn.completedAt,
        bodyRevision: `body-${turn.id}`,
      })),
    }));
    store.setSessionTurn('cp-detail', 'instance-detail', detail.id, 'body-turn-1', detail.turns![0]);

    const selected = store.sessionView('cp-detail', 'instance-detail', 'session-detail').session;
    expect(selected?.turns?.[0]?.lastMessage).toBe('answer');
    expect(selected?.queue.items[0]?.message).toBe('next');
    expect(selected?.subAgents[0]?.threadId).toBe('sub-1');

    compact.instances[0].aiSessions.sessions[0] = {
      ...compact.instances[0].aiSessions.sessions[0],
      detailRevision: 'detail-2',
      queue: { revision: 3, pendingCount: 0, items: [] },
    };
    store.replaceSnapshot('cp-detail', compact);
    const refreshed = store.session('cp-detail', 'instance-detail', 'session-detail');
    // The compact summary only carries queue revision/pendingCount and never
    // item or sub-agent rows, so the cache keeps the last renderable rows
    // mounted while the detail for revision 3 is still loading.
    expect(refreshed?.queue).toEqual({
      revision: 3,
      pendingCount: 0,
      items: [expect.objectContaining({ id: 'queue-1', message: 'next' })],
    });
    expect(refreshed?.turns?.[0]?.lastMessage).toBe('answer');
    expect(refreshed?.subAgents).toEqual([expect.objectContaining({ threadId: 'sub-1' })]);
  });

  test('directory timeline capabilities default old responses to unsupported and remain provider-scoped', () => {
    expect(supportsDirectoryAiSessionTimelineCapability(undefined, 'codex', 'turn-read')).toBe(false);
    expect(supportsDirectoryAiSessionTimelineCapability({ aiSessionTimeline: { turnReadAgents: ['codex'] } }, 'codex', 'turn-read')).toBe(true);
    expect(supportsDirectoryAiSessionTimelineCapability({ aiSessionTimeline: { turnReadAgents: ['codex'] } }, 'claude', 'turn-read')).toBe(false);
  });

  test('query keys include Control Plane, instance, and session identity', () => {
    expect(mobileControlPlaneQueryKeys.aiSession('cp-a', 'instance-1', 'session-1')).toEqual([
      'control-plane',
      'cp-a',
      'ai-sessions',
      'instance-1',
      'session-1',
    ]);
  });

  test('same instance and session ids remain isolated across Control Planes', () => {
    const store = new MobileAiSessionStore();
    const listenerA = jest.fn();
    const listenerB = jest.fn();
    store.subscribe('cp-a', listenerA);
    store.subscribe('cp-b', listenerB);

    store.replaceSnapshot('cp-a', snapshot('instance-1', 'session-1'));
    expect(store.session('cp-a', 'instance-1', 'session-1')?.id).toBe('session-1');
    expect(store.session('cp-b', 'instance-1', 'session-1')).toBeUndefined();
    expect(listenerA).toHaveBeenCalledTimes(1);
    expect(listenerB).not.toHaveBeenCalled();

    store.replaceSnapshot('cp-b', snapshot('instance-1', 'session-1'));
    store.clearProfile('cp-a');
    expect(store.session('cp-a', 'instance-1', 'session-1')).toBeUndefined();
    expect(store.session('cp-b', 'instance-1', 'session-1')?.id).toBe('session-1');
  });

  test('an older HTTP snapshot cannot overwrite a newer stream projection', () => {
    const store = new MobileAiSessionStore();
    const initial = snapshot('instance-1', 'session-1');
    store.replaceSnapshot('cp-monotonic', initial);
    const current = initial.instances[0].aiSessions.sessions[0];
    store.applyStreamEvent('cp-monotonic', {
      type: AiSessionEventType.Patch,
      payload: {
        meta: {
          streamId: initial.instances[0].streamId,
          instanceId: 'instance-1',
          revision: 2,
          previousRevision: 1,
          traceId: 'trace-newer',
          generatedAt: '2026-08-05T00:01:00.000Z',
          reason: 'provider-event',
        },
        upserted: [{ ...current, status: 'running', updatedAt: '2026-08-05T00:01:00.000Z' }],
        removed: [],
      },
    });

    store.replaceSnapshot('cp-monotonic', initial);

    expect(store.profile('cp-monotonic').snapshot?.instances[0].revision).toBe(2);
    expect(store.session('cp-monotonic', 'instance-1', 'session-1')?.status).toBe('running');
  });

  test('message deltas notify only their session and preserve unrelated session view snapshots', () => {
    const store = new MobileAiSessionStore();
    const initial = snapshot('instance-1', 'session-1');
    initial.instances[0].aiSessions.sessions.push({
      ...initial.instances[0].aiSessions.sessions[0],
      id: 'session-2',
      providerSessionId: 'session-2',
    });
    store.replaceSnapshot('cp-scoped', initial);
    const firstListener = jest.fn();
    const secondListener = jest.fn();
    const snapshotListener = jest.fn();
    store.subscribeSession('cp-scoped', 'instance-1', 'session-1', firstListener);
    store.subscribeSession('cp-scoped', 'instance-1', 'session-2', secondListener);
    store.subscribeSnapshot('cp-scoped', snapshotListener);
    const stableSecondView = store.sessionView('cp-scoped', 'instance-1', 'session-2');

    store.appendMessageDelta('cp-scoped', {
      instanceId: 'instance-1', sessionId: 'session-1', providerSessionId: 'session-1',
      turnId: 'turn-1', itemId: 'item-1', delta: 'hello', generatedAt: initial.updatedAt,
    });

    expect(firstListener).toHaveBeenCalledTimes(1);
    expect(secondListener).not.toHaveBeenCalled();
    expect(snapshotListener).not.toHaveBeenCalled();
    expect(store.sessionView('cp-scoped', 'instance-1', 'session-2')).toBe(stableSecondView);
    expect(store.sessionView('cp-scoped', 'instance-1', 'session-1').messages[0]?.receivedText).toBe('hello');

    store.replaceSnapshot('cp-scoped', initial);
    expect(snapshotListener).toHaveBeenCalledTimes(1);
  });

  test('message retention notifies a different session when its final message is evicted', () => {
    const store = new MobileAiSessionStore();
    store.replaceSnapshot('cp-retention', snapshot('instance-1', 'session-0'));
    for (let index = 0; index < MOBILE_MESSAGE_TURN_LIMIT; index += 1) {
      store.appendMessageDelta('cp-retention', {
        instanceId: 'instance-1', sessionId: `session-${index}`, providerSessionId: `session-${index}`,
        turnId: `turn-${index}`, itemId: `item-${index}`, delta: 'x',
        generatedAt: new Date(Date.parse('2026-08-05T00:10:00.000Z') + index).toISOString(),
      });
    }
    const evictedListener = jest.fn();
    store.subscribeSession('cp-retention', 'instance-1', 'session-0', evictedListener);
    expect(store.sessionView('cp-retention', 'instance-1', 'session-0').messages).toHaveLength(1);

    store.appendMessageDelta('cp-retention', {
      instanceId: 'instance-1', sessionId: 'session-new', providerSessionId: 'session-new',
      turnId: 'turn-new', itemId: 'item-new', delta: 'new', generatedAt: '2026-08-05T00:11:00.000Z',
    });

    expect(evictedListener).toHaveBeenCalledTimes(1);
    expect(store.sessionView('cp-retention', 'instance-1', 'session-0').messages).toHaveLength(0);
  });

  test('controller initializes snapshot then consumes stream, unread patch, and message events', async () => {
    const store = new MobileAiSessionStore();
    const initial = snapshot('instance-1', 'session-1');
    const delta = jest.fn();
    const client = {
      auth: { session: jest.fn().mockResolvedValue({ mode: 'password', enabled: true, requiresBootstrap: false, authenticated: true }) },
      aiSessions: { list: jest.fn().mockResolvedValue(initial), delta, sync: jest.fn().mockResolvedValue({ updatedAt: initial.updatedAt, instances: [], removedInstanceIds: [] }) },
    } as unknown as ControlPlaneClient;
    let handlers: MobileControlPlaneEventHandlers | undefined;
    const transport = {
      connectEvents(next: MobileControlPlaneEventHandlers) {
        handlers = next;
        return { close: jest.fn() };
      },
    } as unknown as MobileControlPlaneTransport;
    const controller = new MobileAiSessionController('cp-a', client, transport, store);
    await controller.start();
    expect(store.profile('cp-a').snapshot).toBe(initial);
    expect(handlers).toBeDefined();
    const staleHandlers = handlers;
    await controller.start();

    const current = initial.instances[0].aiSessions.sessions[0];
    const updatedAt = '2026-08-05T00:01:00.000Z';
    staleHandlers?.onEvent({
      type: AiSessionEventType.Patch,
      topic: 'ai.sessions',
      scope: { instanceId: 'instance-1' },
      payload: {
        meta: {
          streamId: 'stream-instance-1',
          instanceId: 'instance-1',
          revision: 2,
          previousRevision: 1,
          traceId: 'stale-epoch',
          generatedAt: updatedAt,
          reason: 'provider-event',
        },
        upserted: [{ ...current, status: 'failed', updatedAt }],
        removed: [],
      },
    });
    expect(store.session('cp-a', 'instance-1', 'session-1')?.status).toBe('idle');
    expect(controller.applyEvent({
      type: AiSessionEventType.Patch,
      topic: 'ai.sessions',
      scope: { instanceId: 'instance-1' },
      payload: {
        meta: {
          streamId: 'stream-instance-1',
          instanceId: 'instance-1',
          revision: 2,
          previousRevision: 1,
          traceId: 'trace-2',
          generatedAt: updatedAt,
          reason: 'provider-event',
        },
        upserted: [{ ...current, status: 'running', updatedAt }],
        removed: [],
      },
    })).toBe(true);
    expect(store.session('cp-a', 'instance-1', 'session-1')?.status).toBe('running');

    const patchEvent = (revision: number, previousRevision: number, status: 'running' | 'waiting' | 'idle') => ({
      type: AiSessionEventType.Patch,
      payload: {
        meta: {
          streamId: 'stream-instance-1',
          instanceId: 'instance-1',
          revision,
          previousRevision,
          traceId: `trace-${revision}`,
          generatedAt: `2026-08-05T00:0${revision}:00.000Z`,
          reason: 'provider-event' as const,
        },
        upserted: [{ ...current, status, updatedAt: `2026-08-05T00:0${revision}:00.000Z` }],
        removed: [],
      },
    });
    expect(store.applyStreamEvent('cp-a', patchEvent(2, 1, 'running')).kind).toBe('duplicate');
    expect(store.applyStreamEvent('cp-a', patchEvent(1, 0, 'idle')).kind).toBe('stale');
    expect(store.applyStreamEvent('cp-a', {
      ...patchEvent(3, 2, 'waiting'),
      payload: {
        ...patchEvent(3, 2, 'waiting').payload,
        meta: { ...patchEvent(3, 2, 'waiting').payload.meta, streamId: 'another-stream' },
      },
    }).kind).toBe('snapshot-required');

    delta.mockResolvedValue({
      streamId: 'stream-instance-1',
      instanceId: 'instance-1',
      sinceRevision: 2,
      latestRevision: 4,
      earliestRetainedRevision: 1,
      syncRequired: false,
      events: [patchEvent(3, 2, 'running'), patchEvent(4, 3, 'waiting')],
    });
    const gap = patchEvent(4, 3, 'waiting');
    expect(controller.applyEvent({ ...gap, scope: { instanceId: 'instance-1' } })).toBe(false);
    await controller.recoverInstance('instance-1');
    expect(store.profile('cp-a').snapshot?.instances[0].revision).toBe(4);
    expect(store.session('cp-a', 'instance-1', 'session-1')?.status).toBe('waiting');

    expect(controller.applyEvent({
      type: AiSessionEventType.Patch,
      topic: 'ai.sessions',
      scope: { instanceId: 'instance-1' },
      payload: {
        meta: {
          streamId: 'stream-instance-1',
          instanceId: 'instance-1',
          revision: 5,
          previousRevision: 4,
          traceId: 'trace-unread',
          generatedAt: updatedAt,
          reason: 'control-action',
        },
        upserted: [{ ...current, status: 'idle', unread: true, updatedAt }],
        removed: [],
      },
    })).toBe(true);
    expect(store.session('cp-a', 'instance-1', 'session-1')?.unread).toBe(true);

    expect(controller.applyEvent({
      type: AiSessionEventType.MessageDelta,
      topic: 'ai.sessions',
      scope: { instanceId: 'instance-1' },
      payload: {
        instanceId: 'instance-1',
        sessionId: 'session-1',
        providerSessionId: 'session-1',
        turnId: 'turn-1',
        itemId: 'item-1',
        delta: 'hello',
        generatedAt: updatedAt,
      },
    })).toBe(true);
    expect(Object.values(store.profile('cp-a').messages)[0]?.receivedText).toBe('hello');

    expect(controller.applyEvent({
      type: AiSessionEventType.MessageDelta,
      topic: 'ai.sessions',
      scope: { instanceId: 'instance-1' },
      payload: {
        sessionId: 'session-1',
        turnId: 'turn-1',
        itemId: 'item-2',
        delta: 'compact',
        generatedAt: updatedAt,
      },
    })).toBe(true);
    expect(Object.values(store.profile('cp-a').messages).some((message) => message.receivedText === 'compact')).toBe(true);

    expect(controller.applyEvent({
      type: AiSessionEventType.TimelineItem,
      topic: 'ai.sessions',
      scope: { instanceId: 'instance-1' },
      payload: {
        instanceId: 'instance-1',
        sessionId: 'session-1',
        providerSessionId: 'session-1',
        item: { id: 'command-1', turnId: 'provider-turn-1', type: 'activity', activityKind: 'commandExecution', title: 'Command', status: 'running', input: 'pnpm test' },
        generatedAt: updatedAt,
      },
    })).toBe(true);
    expect(store.timelineTurnState('cp-a', 'instance-1', 'session-1', { id: 'turn-1', providerTurnId: 'provider-turn-1' }).items).toEqual([
      expect.objectContaining({ id: 'command-1', status: 'running' }),
    ]);

    expect(controller.applyEvent({
      type: AiSessionEventType.TimelineItemDelta,
      topic: 'ai.sessions',
      scope: { instanceId: 'instance-1' },
      payload: {
        sessionId: 'session-1',
        turnId: 'provider-turn-1',
        itemId: 'command-1',
        field: 'output',
        delta: ' completed',
        generatedAt: updatedAt,
      },
    })).toBe(true);
    expect(store.timelineTurnState('cp-a', 'instance-1', 'session-1', { id: 'turn-1', providerTurnId: 'provider-turn-1' }).items).toEqual([
      expect.objectContaining({ id: 'command-1', output: ' completed' }),
    ]);
  });

  test('turn timeline snapshots merge live lifecycle updates and become stale on reconnect', () => {
    const store = new MobileAiSessionStore();
    const turn = { id: 'turn-local', providerTurnId: 'turn-provider' };
    store.beginTurnTimeline('cp-timeline', 'instance-1', 'session-1', turn);
    store.applyTimelineItem('cp-timeline', {
      instanceId: 'instance-1', sessionId: 'session-1', providerSessionId: 'provider-session', generatedAt: '2026-08-05T00:01:00.000Z',
      item: { id: 'command-1', turnId: 'turn-provider', type: 'activity', activityKind: 'commandExecution', title: 'Command', status: 'completed', output: 'passed' },
    });
    store.resolveTurnTimeline('cp-timeline', 'instance-1', 'session-1', turn, [
      { id: 'prompt-1', turnId: 'turn-provider', type: 'user-message', text: 'Test this' },
      { id: 'command-1', turnId: 'turn-provider', type: 'activity', activityKind: 'commandExecution', title: 'Command', status: 'running' },
    ]);

    expect(store.timelineTurnState('cp-timeline', 'instance-1', 'session-1', turn)).toEqual({
      status: 'ready',
      items: [
        expect.objectContaining({ id: 'prompt-1' }),
        expect.objectContaining({ id: 'command-1', status: 'completed', output: 'passed' }),
      ],
    });
    store.recoverTimelines('cp-timeline');
    expect(store.timelineTurnState('cp-timeline', 'instance-1', 'session-1', turn).status).toBe('stale');
    expect(store.timelineRecoveryRevision('cp-timeline')).toBe(1);
  });

  test('timeline revisions survive reconnect and not-modified responses keep cached items', () => {
    const store = new MobileAiSessionStore();
    const turn = { id: 'turn-revision', providerTurnId: 'provider-turn-revision' };
    store.resolveTurnTimeline('cp-revision', 'instance-1', 'session-1', turn, [
      { id: 'message-1', turnId: 'provider-turn-revision', type: 'ai-message', text: 'Before reconnect' },
    ], 'timeline-r1');
    expect(store.timelineTurnState('cp-revision', 'instance-1', 'session-1', turn).revision).toBe('timeline-r1');

    store.recoverTimelines('cp-revision');
    expect(store.timelineTurnState('cp-revision', 'instance-1', 'session-1', turn).status).toBe('stale');
    store.resolveTurnTimelineNotModified('cp-revision', 'instance-1', 'session-1', turn, 'timeline-r1');

    expect(store.timelineTurnState('cp-revision', 'instance-1', 'session-1', turn)).toMatchObject({
      status: 'ready',
      revision: 'timeline-r1',
      items: [expect.objectContaining({ id: 'message-1' })],
    });
  });

  test('session timeline revisions are reused only with the complete cached turn set', () => {
    const store = new MobileAiSessionStore();
    const turns = [
      { id: 'turn-1', providerTurnId: 'provider-turn-1' },
      { id: 'turn-2', providerTurnId: 'provider-turn-2' },
    ];
    store.resolveSessionTimeline('cp-session-revision', 'instance-1', 'session-1', turns, [
      { id: 'message-1', turnId: 'provider-turn-1', type: 'ai-message', text: 'One' },
      { id: 'message-2', turnId: 'provider-turn-2', type: 'ai-message', text: 'Two' },
    ], 'timeline-session-r1');

    expect(store.timelineSessionRevision('cp-session-revision', 'instance-1', 'session-1')).toBe('timeline-session-r1');
    expect(store.timelineTurnState('cp-session-revision', 'instance-1', 'session-1', turns[0])).toMatchObject({
      status: 'ready',
      revision: 'timeline-session-r1',
    });
    store.resolveSessionTimelineNotModified('cp-session-revision', 'instance-1', 'session-1', 'timeline-session-r1');
    expect(store.timelineTurnState('cp-session-revision', 'instance-1', 'session-1', turns[1]).status).toBe('ready');
  });

  test('timeline deltas append output and survive an item event arriving after its deltas', () => {
    const store = new MobileAiSessionStore();
    const event = {
      instanceId: 'instance-1',
      sessionId: 'session-1',
      providerSessionId: 'provider-session',
      generatedAt: '2026-08-05T00:01:00.000Z',
    };
    store.applyTimelineItem('cp-delta', {
      ...event,
      item: { id: 'command-1', turnId: 'turn-1', type: 'activity', activityKind: 'commandExecution', title: 'Command', status: 'running', output: 'head' },
    });
    expect(store.applyTimelineItemDelta('cp-delta', {
      ...event,
      turnId: 'turn-1',
      itemId: 'command-1',
      field: 'output',
      delta: '-tail',
    })).toBe(true);
    expect(store.timelineTurnState('cp-delta', 'instance-1', 'session-1', { id: 'turn-1' }).items[0]).toMatchObject({ output: 'head-tail' });

    expect(store.applyTimelineItemDelta('cp-delta', {
      ...event,
      turnId: 'turn-2',
      itemId: 'command-2',
      field: 'output',
      delta: ' queued',
    })).toBe(true);
    store.applyTimelineItem('cp-delta', {
      ...event,
      item: { id: 'command-2', turnId: 'turn-2', type: 'activity', activityKind: 'commandExecution', title: 'Command', status: 'running', output: 'start' },
    });
    expect(store.timelineTurnState('cp-delta', 'instance-1', 'session-1', { id: 'turn-2' }).items[0]).toMatchObject({ output: 'start queued' });
  });

  test('session sync delta updates same-position items and restores unaffected Turn state after reconnect', () => {
    const store = new MobileAiSessionStore();
    const turns = [
      { id: 'turn-1', providerTurnId: 'provider-turn-1' },
      { id: 'turn-2', providerTurnId: 'provider-turn-2' },
    ];
    const itemA = { id: 'message-1', turnId: 'provider-turn-1', type: 'ai-message' as const, text: 'Before' };
    const itemB = { id: 'message-2', turnId: 'provider-turn-2', type: 'ai-message' as const, text: 'Untouched' };
    store.resolveSessionTimelineSyncSnapshot('cp-session-delta', 'instance-1', 'session-1', turns, [
      { revision: 'revision-1', item: itemA },
      { revision: 'revision-2', item: itemB },
    ], 'timeline-r1');
    const untouched = store.timelineTurnState('cp-session-delta', 'instance-1', 'session-1', turns[1]).items[0];
    store.recoverTimelines('cp-session-delta');

    store.applySessionTimelineSyncDelta('cp-session-delta', 'instance-1', 'session-1', turns, {
      kind: 'delta',
      revision: 'timeline-r2',
      upserted: [{
        revision: 'revision-3',
        item: { ...itemA, text: 'After' },
      }],
      removed: [],
      order: ['message-1', 'message-2'],
    });

    expect(store.timelineTurnState('cp-session-delta', 'instance-1', 'session-1', turns[0])).toMatchObject({
      status: 'ready',
      revision: 'timeline-r2',
      items: [{ id: 'message-1', text: 'After' }],
    });
    expect(store.timelineTurnState('cp-session-delta', 'instance-1', 'session-1', turns[1])).toMatchObject({
      status: 'ready',
      revision: 'timeline-r2',
    });
    expect(store.timelineTurnState('cp-session-delta', 'instance-1', 'session-1', turns[1]).items[0]).toBe(untouched);
  });

  test('reconnect preserves live-only timeline items until an authoritative reader can replace them', () => {
    const store = new MobileAiSessionStore();
    const turn = { id: 'turn-local', providerTurnId: 'turn-provider' };
    store.applyTimelineItem('cp-live-only', {
      instanceId: 'instance-1', sessionId: 'session-1', providerSessionId: 'provider-session', generatedAt: '2026-08-05T00:01:00.000Z',
      item: { id: 'command-1', turnId: 'turn-provider', type: 'activity', activityKind: 'commandExecution', title: 'Command', status: 'running' },
    });

    store.recoverTimelines('cp-live-only');

    expect(store.timelineTurnState('cp-live-only', 'instance-1', 'session-1', turn).items).toEqual([
      expect.objectContaining({ id: 'command-1', status: 'running' }),
    ]);
  });

  test('evicted live timeline items cannot return out of order', () => {
    const store = new MobileAiSessionStore();
    const base = {
      instanceId: 'instance-1', sessionId: 'session-1', providerSessionId: 'provider-session', generatedAt: '2026-08-05T00:01:00.000Z',
    };
    for (let index = 0; index <= MOBILE_TIMELINE_ITEMS_PER_TURN; index += 1) {
      store.applyTimelineItem('cp-eviction', {
        ...base,
        item: { id: `activity-${index}`, turnId: 'turn-1', type: 'activity', activityKind: 'commandExecution', title: 'Command' },
      });
    }
    store.applyTimelineItem('cp-eviction', {
      ...base,
      item: { id: 'activity-0', turnId: 'turn-1', type: 'activity', activityKind: 'commandExecution', title: 'Late duplicate' },
    });

    const items = store.timelineTurnState('cp-eviction', 'instance-1', 'session-1', { id: 'turn-1' }).items;
    expect(items).toHaveLength(MOBILE_TIMELINE_ITEMS_PER_TURN);
    expect(items.some((item) => item.id === 'activity-0')).toBe(false);
    expect(items.at(0)?.id).toBe('activity-1');
  });

  test('Web projection and React Native store converge for the same reducer sequence', () => {
    const initial = snapshot('instance-contract', 'session-contract');
    const base = initial.instances[0].aiSessions.sessions[0];
    const patch: AiSessionStreamEvent = {
      type: AiSessionEventType.Patch,
      payload: {
        meta: {
          streamId: initial.instances[0].streamId,
          instanceId: 'instance-contract',
          revision: 2,
          previousRevision: 1,
          traceId: 'contract-patch',
          generatedAt: '2026-08-05T00:02:00.000Z',
          reason: 'provider-event' as const,
        },
        upserted: [{ ...base, status: 'running' as const, updatedAt: '2026-08-05T00:02:00.000Z' }],
        removed: [],
      },
    };
    const removed: AiSessionStreamEvent = {
      type: AiSessionEventType.Removed,
      payload: {
        meta: {
          streamId: initial.instances[0].streamId,
          instanceId: 'instance-contract',
          revision: 3,
          previousRevision: 2,
          traceId: 'contract-removed',
          generatedAt: '2026-08-05T00:03:00.000Z',
          reason: 'provider-event' as const,
        },
        sessionIds: ['session-contract'],
        expiresAt: '2026-08-05T01:03:00.000Z',
      },
    };

    let webEntry = initial.instances[0];
    for (const event of [patch, removed]) {
      webEntry = applyControlPlaneAiSessionStreamEvent(webEntry, event).entry!;
    }
    const nativeStore = new MobileAiSessionStore();
    nativeStore.replaceSnapshot('cp-contract', initial);
    for (const event of [patch, removed]) nativeStore.applyStreamEvent('cp-contract', event);

    expect(nativeStore.profile('cp-contract').snapshot?.instances[0]).toEqual(webEntry);
  });

  test('bounds streaming messages to the newest 50 turns per Control Plane profile', () => {
    const store = new MobileAiSessionStore();
    store.replaceSnapshot('cp-bounded', snapshot('instance-1', 'session-1'));
    for (let index = 0; index < 205; index += 1) {
      store.appendMessageDelta('cp-bounded', {
        instanceId: 'instance-1', sessionId: 'session-1', providerSessionId: 'provider-1',
        turnId: `turn-${index}`, itemId: `item-${index}`, delta: 'x',
        generatedAt: new Date(Date.parse('2026-08-05T00:10:00.000Z') + index).toISOString(),
      });
    }
    const messages = Object.values(store.profile('cp-bounded').messages);
    expect(new Set(messages.map((message) => message.turnId)).size).toBe(MOBILE_MESSAGE_TURN_LIMIT);
    expect(messages.at(-1)?.turnId).toBe('turn-204');
  });

  test('snapshot recovery restores only active streaming turns', () => {
    const initial = snapshot('instance-many', 'session-many');
    const template = initial.instances[0].aiSessions.sessions[0];
    initial.instances[0].aiSessions.sessions = Array.from({ length: 80 }, (_, index) => {
      const active = index === 79;
      const turnId = active ? 'turn-active' : `turn-${index}`;
      return {
        ...template,
        id: `session-${index}`,
        providerSessionId: `provider-${index}`,
        status: active ? 'running' as const : 'idle' as const,
        phase: active ? 'responding' as const : 'unknown' as const,
        activeTurnId: turnId,
        turns: [{
          id: turnId,
          userPrompt: `Prompt ${index}`,
          lastMessage: `Response ${index}`,
          lastMessageItemId: `item-${index}`,
          status: active ? 'running' as const : 'completed' as const,
          phase: 'responding' as const,
          revision: 1,
          startedAt: new Date(Date.parse(initial.updatedAt) + index).toISOString(),
          updatedAt: new Date(Date.parse(initial.updatedAt) + index).toISOString(),
        }],
      };
    });
    const store = new MobileAiSessionStore();

    store.replaceSnapshot('cp-many', initial);

    expect(Object.values(store.profile('cp-many').messages)).toEqual([
      expect.objectContaining({ turnId: 'turn-active', status: 'streaming', receivedText: 'Response 79' }),
    ]);
  });

  test('restores an active streaming message from an authoritative snapshot before later deltas arrive', () => {
    const initial = snapshot('instance-snapshot', 'session-snapshot');
    const current = initial.instances[0].aiSessions.sessions[0];
    current.status = 'running';
    current.phase = 'responding';
    current.activeTurnId = 'turn-snapshot';
    current.turns = [{
      id: 'turn-snapshot',
      userPrompt: 'Explain the result',
      lastMessage: 'Partial response',
      lastMessageItemId: 'item-snapshot',
      status: 'running',
      phase: 'responding',
      revision: 1,
      startedAt: initial.updatedAt,
      updatedAt: initial.updatedAt,
    }];
    const store = new MobileAiSessionStore();

    store.replaceSnapshot('cp-snapshot', initial);
    const restored = Object.values(store.profile('cp-snapshot').messages);

    expect(restored).toEqual([expect.objectContaining({
      instanceId: 'instance-snapshot',
      sessionId: 'session-snapshot',
      turnId: 'turn-snapshot',
      itemId: 'item-snapshot',
      receivedText: 'Partial response',
      status: 'streaming',
    })]);
  });

  test('keeps the newly created assistant item active when an older item receives a late delta', () => {
    const store = new MobileAiSessionStore();
    store.replaceSnapshot('cp-active', snapshot('instance-1', 'session-1'));
    const append = (itemId: string, delta: string, generatedAt: string) => store.appendMessageDelta('cp-active', {
      instanceId: 'instance-1', sessionId: 'session-1', providerSessionId: 'provider-1',
      turnId: 'turn-1', itemId, delta, generatedAt,
    });
    append('item-old', 'old', '2026-08-05T00:10:00.000Z');
    append('item-new', 'new', '2026-08-05T00:10:01.000Z');
    append('item-old', ' late', '2026-08-05T00:10:02.000Z');

    const active = activeMobileStreamingMessage(Object.values(store.profile('cp-active').messages), 'turn-1');
    expect(active).toEqual(expect.objectContaining({ itemId: 'item-new', receivedText: 'new' }));
  });

  test('a terminal turn does not duplicate full-text deltas or reactivate older items', () => {
    const store = new MobileAiSessionStore();
    const initial = snapshot('instance-terminal-delta', 'session-terminal-delta');
    store.replaceSnapshot('cp-terminal-delta', initial);
    const current = initial.instances[0].aiSessions.sessions[0];
    const generatedAt = '2026-08-05T00:10:00.000Z';
    const append = (itemId: string, delta: string, at: string) => store.appendMessageDelta('cp-terminal-delta', {
      instanceId: 'instance-terminal-delta',
      sessionId: 'session-terminal-delta',
      providerSessionId: 'session-terminal-delta',
      turnId: 'turn-1',
      itemId,
      delta,
      generatedAt: at,
    });

    append('item-final', 'partial', '2026-08-05T00:09:59.000Z');
    const result = store.applyStreamEvent('cp-terminal-delta', {
      type: AiSessionEventType.Patch,
      payload: {
        meta: {
          streamId: initial.instances[0].streamId,
          instanceId: 'instance-terminal-delta',
          revision: 2,
          previousRevision: 1,
          traceId: 'trace-terminal-delta',
          generatedAt,
          reason: 'provider-event',
        },
        upserted: [{
          ...current,
          status: 'idle',
          updatedAt: generatedAt,
          lastMessage: 'final answer',
          lastMessageItemId: 'item-final',
        }],
        removed: [],
      },
    });
    expect(result.kind).toBe('applied');

    append('item-final', 'final answer', '2026-08-05T00:10:01.000Z');
    append('item-final', 'final answer', '2026-08-05T00:10:02.000Z');
    append('item-old', 'old answer', '2026-08-05T00:10:03.000Z');

    const messages = Object.values(store.profile('cp-terminal-delta').messages);
    expect(messages.filter((message) => message.itemId === 'item-final')).toHaveLength(1);
    expect(messages.some((message) => message.itemId === 'item-old')).toBe(false);
    expect(messages[0]?.receivedText).toBe('final answer');

    store.applyStreamEvent('cp-terminal-delta', {
      type: AiSessionEventType.Patch,
      payload: {
        meta: {
          streamId: initial.instances[0].streamId,
          instanceId: 'instance-terminal-delta',
          revision: 3,
          previousRevision: 2,
          traceId: 'trace-next-turn',
          generatedAt: '2026-08-05T00:11:00.000Z',
          reason: 'provider-event',
        },
        upserted: [{
          ...current,
          status: 'running',
          activeTurnId: 'turn-2',
          updatedAt: '2026-08-05T00:11:00.000Z',
        }],
        removed: [],
      },
    });
    store.appendMessageDelta('cp-terminal-delta', {
      instanceId: 'instance-terminal-delta',
      sessionId: 'session-terminal-delta',
      providerSessionId: 'session-terminal-delta',
      turnId: 'turn-2',
      itemId: 'item-2',
      delta: 'next turn',
      generatedAt: '2026-08-05T00:11:01.000Z',
    });
    expect(store.profile('cp-terminal-delta').messages[
      JSON.stringify(['instance-terminal-delta', 'session-terminal-delta', 'turn-2', 'item-2'])
    ]?.receivedText).toBe('next turn');
  });

  test('reconnects snapshot-first after an event socket closes while the app remains active', async () => {
    jest.useFakeTimers();
    try {
      const store = new MobileAiSessionStore();
      const initial = snapshot('instance-reconnect', 'session-reconnect');
      const list = jest.fn().mockResolvedValue(initial);
      const sync = jest.fn().mockResolvedValue({ updatedAt: initial.updatedAt, instances: [], removedInstanceIds: [] });
      const client = { auth: { session: jest.fn().mockResolvedValue({ mode: 'password', enabled: true, requiresBootstrap: false, authenticated: true }) }, aiSessions: { list, sync } } as unknown as ControlPlaneClient;
      const handlers: MobileControlPlaneEventHandlers[] = [];
      const transport = {
        revalidate: jest.fn().mockResolvedValue(undefined),
        connectEvents(next: MobileControlPlaneEventHandlers) { handlers.push(next); return { close: jest.fn() }; },
      } as unknown as MobileControlPlaneTransport;
      const controller = new MobileAiSessionController('cp-reconnect', client, transport, store);
      await controller.start();
      handlers[0].onClose();
      expect(store.profile('cp-reconnect').sync.phase).toBe('stale');
      await jest.advanceTimersByTimeAsync(1_000);
      // The reconnect syncs from its checkpoint instead of re-downloading the full list.
      expect(list).toHaveBeenCalledTimes(1);
      expect(sync).toHaveBeenCalledTimes(1);
      expect(handlers).toHaveLength(2);
      expect(transport.revalidate).toHaveBeenCalledTimes(2);
      controller.stop();
    } finally {
      jest.useRealTimers();
    }
  });

  test('explicitly refreshes AI Sessions from the authoritative sync checkpoint', async () => {
    const store = new MobileAiSessionStore();
    const initial = snapshot('instance-refresh', 'session-before');
    const refreshed = snapshot('instance-refresh', 'session-after');
    const list = jest.fn().mockResolvedValue(initial);
    const sync = jest.fn().mockResolvedValue({ updatedAt: refreshed.updatedAt, instances: refreshed.instances, removedInstanceIds: [] });
    const client = { auth: { session: jest.fn().mockResolvedValue({ authenticated: true }) }, aiSessions: { list, sync } } as unknown as ControlPlaneClient;
    const transport = { connectEvents: jest.fn(() => ({ close: jest.fn() })) } as unknown as MobileControlPlaneTransport;
    const controller = new MobileAiSessionController('cp-refresh', client, transport, store);

    await controller.start();
    await controller.refresh();

    expect(list).toHaveBeenCalledTimes(1);
    expect(sync).toHaveBeenCalledWith([{ instanceId: 'instance-refresh', streamId: 'stream-instance-refresh', revision: 1 }], undefined);
    expect(store.session('cp-refresh', 'instance-refresh', 'session-after')).toBeDefined();
    controller.stop();
  });

  test('reconnect sync applies only changed instances, drops removed ones, and never re-downloads the list', async () => {
    const store = new MobileAiSessionStore();
    const endedAt = '2026-08-05T00:02:00.000Z';
    const current = { ...snapshot('instance-a', 'session-a').instances[0], aiSessions: { ...snapshot('instance-a', 'session-a').instances[0].aiSessions } };
    const initial: ControlPlaneAiSessions = { updatedAt: '2026-08-05T00:00:00.000Z', instances: [current, snapshot('instance-b', 'session-b').instances[0]] };
    const list = jest.fn().mockResolvedValue(initial);
    const sync = jest.fn().mockResolvedValue({
      updatedAt: endedAt,
      instances: [{
        instanceId: 'instance-a',
        streamId: 'stream-instance-a',
        delta: {
          streamId: 'stream-instance-a',
          instanceId: 'instance-a',
          sinceRevision: 1,
          latestRevision: 2,
          earliestRetainedRevision: 1,
          syncRequired: false,
          events: [{
            type: AiSessionEventType.Patch,
            payload: {
              meta: { streamId: 'stream-instance-a', instanceId: 'instance-a', revision: 2, previousRevision: 1, traceId: 'sync-patch', generatedAt: endedAt, reason: 'provider-event' },
              upserted: [{ ...current.aiSessions.sessions[0]!, status: 'failed' as const, updatedAt: endedAt }],
              removed: [],
            },
          }],
        },
      }],
      removedInstanceIds: ['instance-b'],
    });
    const client = { auth: { session: jest.fn().mockResolvedValue({ authenticated: true }) }, aiSessions: { list, sync } } as unknown as ControlPlaneClient;
    const transport = { connectEvents: jest.fn(() => ({ close: jest.fn() })) } as unknown as MobileControlPlaneTransport;
    const controller = new MobileAiSessionController('cp-sync', client, transport, store);

    await controller.start();
    await controller.refresh();

    expect(list).toHaveBeenCalledTimes(1);
    expect(store.session('cp-sync', 'instance-a', 'session-a')?.status).toBe('failed');
    expect(store.profile('cp-sync').snapshot?.instances.map((entry) => entry.instanceId)).toEqual(['instance-a']);
    expect(store.profile('cp-sync').snapshot?.instances[0]?.revision).toBe(2);
    controller.stop();
  });

  test('falls back to the full list when the Control Plane predates the sync route', async () => {
    const store = new MobileAiSessionStore();
    const initial = snapshot('instance-legacy', 'session-legacy');
    const list = jest.fn().mockResolvedValue(initial);
    const sync = jest.fn().mockRejectedValue(new MobileControlPlaneTransportError('DIRECT_HTTP_ERROR', 'Control Plane request failed with HTTP 404.', false, 404));
    const client = { auth: { session: jest.fn().mockResolvedValue({ authenticated: true }) }, aiSessions: { list, sync } } as unknown as ControlPlaneClient;
    const transport = { connectEvents: jest.fn(() => ({ close: jest.fn() })) } as unknown as MobileControlPlaneTransport;
    const controller = new MobileAiSessionController('cp-legacy', client, transport, store);

    await controller.start();
    await controller.refresh();

    expect(sync).toHaveBeenCalledTimes(1);
    expect(list).toHaveBeenCalledTimes(2);
    expect(store.session('cp-legacy', 'instance-legacy', 'session-legacy')).toBeDefined();
    controller.stop();
  });

  test('falls back to the full list when the relay policy forbids the sync route', async () => {
    const store = new MobileAiSessionStore();
    const initial = snapshot('instance-forbidden', 'session-forbidden');
    const list = jest.fn().mockResolvedValue(initial);
    const sync = jest.fn().mockRejectedValue(new MobileControlPlaneTransportError('DIRECT_HTTP_ERROR', 'Control Plane request failed with HTTP 403.', false, 403));
    const client = { auth: { session: jest.fn().mockResolvedValue({ authenticated: true }) }, aiSessions: { list, sync } } as unknown as ControlPlaneClient;
    const transport = { connectEvents: jest.fn(() => ({ close: jest.fn() })) } as unknown as MobileControlPlaneTransport;
    const controller = new MobileAiSessionController('cp-forbidden', client, transport, store);

    await controller.start();
    await controller.refresh();

    expect(sync).toHaveBeenCalledTimes(1);
    expect(list).toHaveBeenCalledTimes(2);
    expect(store.session('cp-forbidden', 'instance-forbidden', 'session-forbidden')).toBeDefined();
    controller.stop();
  });

  test('keeps a retryable initial load failure in loading instead of presenting an error', async () => {
    jest.useFakeTimers();
    try {
      const store = new MobileAiSessionStore();
      const failure = new MobileControlPlaneTransportError('RELAY_SOCKET_FAILED', '服务器发出错误的响应。', true);
      const list = jest.fn().mockRejectedValue(failure);
      const client = { auth: { session: jest.fn().mockResolvedValue({ authenticated: true }) }, aiSessions: { list } } as unknown as ControlPlaneClient;
      const transport = { connectEvents: jest.fn(() => ({ close: jest.fn() })) } as unknown as MobileControlPlaneTransport;
      const controller = new MobileAiSessionController('cp-retryable', client, transport, store);

      await expect(controller.start()).rejects.toBe(failure);

      expect(store.profile('cp-retryable').sync).toEqual(expect.objectContaining({ phase: 'loading' }));
      expect(store.profile('cp-retryable').sync.error).toBeUndefined();
      controller.stop();
    } finally {
      jest.useRealTimers();
    }
  });

  test('presents a non-retryable initial load failure as an error', async () => {
    const store = new MobileAiSessionStore();
    const failure = new MobileControlPlaneTransportError('DIRECT_SESSION_EXPIRED', 'The mobile Control Plane session expired.', false, 401);
    const list = jest.fn().mockRejectedValue(failure);
    const client = { auth: { session: jest.fn().mockResolvedValue({ authenticated: true }) }, aiSessions: { list } } as unknown as ControlPlaneClient;
    const transport = { connectEvents: jest.fn(() => ({ close: jest.fn() })) } as unknown as MobileControlPlaneTransport;
    const controller = new MobileAiSessionController('cp-terminal', client, transport, store);

    await expect(controller.start()).rejects.toBe(failure);

    expect(store.profile('cp-terminal').sync).toEqual(expect.objectContaining({
      phase: 'error',
      error: 'The mobile Control Plane session expired.',
    }));
    controller.stop();
  });
});

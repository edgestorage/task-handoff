import type { ControlPlaneClient } from '@task-handoff/control-plane-client';
import { ControlPlaneTriggerTemplateInputSchema, ControlPlaneTriggerTemplateSchema, SessionTriggerSchema, SessionTriggerViewSchema, type ControlPlaneTriggers } from '@task-handoff/protocol/triggers';

import { MobileTriggerController } from '../src/triggers/controller';
import { mobileTriggerDirectory } from '../src/triggers/directory';
import { emptyTriggerDraft, triggerDraft, triggerInput } from '../src/triggers/model';
import { MobileTriggerStore } from '../src/triggers/store';
import { MobileControlPlaneTransportError } from '../src/control-plane/transport';

const timestamp = '2026-08-09T00:00:00.000Z';
const emptySnapshot = (): ControlPlaneTriggers => ({ updatedAt: timestamp, triggers: [] });

function sessionTrigger(id: string, name = id) {
  return SessionTriggerSchema.parse({
    sessionTriggerId: id,
    definitionHash: 'trg_0123456789abcdef',
    name,
    source: { type: 'schedule', scheduleKind: 'interval', intervalMs: 60_000 },
    action: { promptTemplate: 'Continue' },
    policy: { maxConcurrentRuns: 1, whenBusy: 'skip' },
    target: { type: 'ai-session', aiSessionId: 'session-a' },
    lifecycle: 'temporary',
    state: 'active',
    runsAccepted: 0,
    runsSkipped: 0,
    activeRunIds: [],
    createdAt: timestamp,
    updatedAt: timestamp,
  });
}

function scriptSessionTrigger(
  id: string,
  scriptRuntime: { revision: number; status: 'starting' | 'running' | 'stopped' | 'error'; lastOutputLine?: string },
) {
  return SessionTriggerViewSchema.parse({
    ...sessionTrigger(id),
    source: { type: 'script', path: 'scripts/check.sh', args: [], runWithInstance: true },
    scriptRuntime,
  });
}

async function settle() {
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));
}

function template(id: string, source: unknown = { type: 'schedule', scheduleKind: 'interval', intervalMs: 60_000 }) {
  return ControlPlaneTriggerTemplateSchema.parse({
    templateId: id,
    definitionHash: `trg_${id.slice(-8).padStart(8, '0')}`,
    name: id,
    source,
    action: { promptTemplate: 'Continue' },
    policy: { maxConcurrentRuns: 1, whenBusy: 'skip' },
    createdAt: timestamp,
    updatedAt: timestamp,
    ownedByControlPlane: true,
  });
}

describe('mobile triggers', () => {
  test('normalizes all source forms into the shared trigger contract', () => {
    const schedule = emptyTriggerDraft();
    schedule.name = 'Hourly';
    expect(ControlPlaneTriggerTemplateInputSchema.parse(triggerInput(schedule)).source).toEqual({ type: 'schedule', scheduleKind: 'interval', intervalMs: 3_600_000 });

    const files = emptyTriggerDraft();
    files.name = 'Docs'; files.sourceType = 'file-change'; files.roots = '/workspace, /workspace/docs'; files.globs = '**/*.md';
    expect(ControlPlaneTriggerTemplateInputSchema.parse(triggerInput(files)).source).toEqual(expect.objectContaining({ type: 'file-change', roots: ['/workspace', '/workspace/docs'], globs: ['**/*.md'] }));

    const sessions = emptyTriggerDraft();
    sessions.name = 'Failures'; sessions.sourceType = 'ai-session'; sessions.statuses = ['failed']; sessions.phases = ['approval']; sessions.events = ['message'];
    expect(ControlPlaneTriggerTemplateInputSchema.parse(triggerInput(sessions)).source).toEqual({ type: 'ai-session', statuses: ['failed'], phases: ['approval'], events: ['message'] });

    const script = emptyTriggerDraft();
    script.name = 'Script'; script.sourceType = 'script'; script.scriptPath = 'scripts/check.sh'; script.scriptArgs = '--once\nvalue';
    expect(ControlPlaneTriggerTemplateInputSchema.parse(triggerInput(script)).source).toEqual(expect.objectContaining({ type: 'script', path: 'scripts/check.sh', args: ['--once', 'value'] }));

    const once = emptyTriggerDraft();
    once.name = 'Once'; once.scheduleKind = 'once'; once.onceAt = '2026-12-08T09:00:00Z';
    expect(ControlPlaneTriggerTemplateInputSchema.parse(triggerInput(once)).source).toEqual({ type: 'schedule', scheduleKind: 'once', at: '2026-12-08T09:00:00.000Z' });
  });

  test('round trips the Steer busy policy when editing a trigger', () => {
    const draft = triggerDraft({ ...template('tpl_steer'), policy: { maxConcurrentRuns: 2, whenBusy: 'steer' } });
    expect(draft.whenBusy).toBe('steer');
    expect('maxConcurrentRuns' in draft).toBe(false);
    expect(ControlPlaneTriggerTemplateInputSchema.parse(triggerInput(draft)).policy).toEqual({ cooldownMs: 0, whenBusy: 'steer' });
  });

  test('builds the directory from templates while retaining v1 deployment summaries', () => {
    const snapshot = emptySnapshot();
    snapshot.triggers.push({
      templateId: 'tpl_script',
      configHash: 'trg_00000001',
      config: { configHash: 'trg_00000001', name: 'legacy', source: { type: 'schedule', scheduleKind: 'interval', intervalMs: 60_000 }, action: { promptTemplate: 'Continue' }, policy: { maxConcurrentRuns: 1, whenBusy: 'skip' }, createdAt: timestamp, updatedAt: timestamp },
      deploymentCount: 2,
      enabledCount: 1,
      runningCount: 1,
      errorCount: 0,
      ownedByControlPlane: true,
      controlPlaneDeploymentCount: 2,
      deployments: [],
      recentRuns: [],
    });
    const entries = mobileTriggerDirectory(snapshot, [template('tpl_script'), template('tpl_once', { type: 'schedule', scheduleKind: 'once', at: '2026-12-08T09:00:00.000Z' })], true);
    expect(entries.map((entry) => entry.reference)).toEqual(['tpl_once', 'tpl_script']);
    expect(entries.find((entry) => entry.reference === 'tpl_script')?.group?.deploymentCount).toBe(2);
  });

  test('uses the template API for directory mutations and template application', async () => {
    const calls: string[] = [];
    const client = {
      auth: { session: async () => ({ authenticated: true, user: { role: 'operator' } }) },
      triggers: {
        list: async () => emptySnapshot(),
        listTemplates: async () => ({ updatedAt: timestamp, templates: [template('tpl_script')] }),
        createTemplate: async () => { calls.push('createTemplate'); return { template: template('tpl_new'), created: true }; },
        updateTemplate: async () => { calls.push('updateTemplate'); return { previousDefinitionHash: 'trg_00000001', template: template('tpl_script'), candidates: [], candidatePartialFailures: [] }; },
        removeTemplate: async () => { calls.push('removeTemplate'); return { templateId: 'tpl_script', deletedTemplate: true, results: [], partialFailures: [] }; },
        applySessionTriggerTemplate: async () => { calls.push('applyTemplate'); return { trigger: sessionTrigger('stg_template'), created: true }; },
        removeSessionTrigger: async () => { calls.push('removeSessionTrigger'); return { deleted: true, sessionTriggerId: 'deployment_1' }; },
        unbindSession: async () => { calls.push('legacyUnbind'); return { deleted: true, sessionTriggerIds: [] }; },
      },
    } as unknown as ControlPlaneClient;
    const store = new MobileTriggerStore();
    const controller = new MobileTriggerController('cp-template-api', client, store);
    await controller.start();
    expect(store.state('cp-template-api').templates?.map((entry) => entry.templateId)).toEqual(['tpl_script']);

    await controller.create({ name: 'New', source: { type: 'schedule', scheduleKind: 'interval', intervalMs: 60_000 }, action: { promptTemplate: 'Continue' } });
    await controller.update('tpl_script', { name: 'Updated', source: { type: 'schedule', scheduleKind: 'interval', intervalMs: 60_000 }, action: { promptTemplate: 'Continue' } });
    await controller.remove('tpl_script');
    await controller.bindSession('instance-a', 'session-a', 'tpl_script');
    await controller.unbindSession('instance-a', 'session-a', 'tpl_script', 'deployment_1');
    expect(calls).toEqual(['createTemplate', 'updateTemplate', 'removeTemplate', 'applyTemplate', 'removeSessionTrigger']);
  });

  test('loads role and snapshot and refreshes from trigger events', async () => {
    jest.useFakeTimers();
    let listCount = 0;
    const client = {
      auth: { session: async () => ({ authenticated: true, user: { role: 'operator' } }) },
      triggers: {
        list: async () => { listCount += 1; return emptySnapshot(); },
        listTemplates: async () => ({ updatedAt: timestamp, templates: [] }),
      },
    } as unknown as ControlPlaneClient;
    const store = new MobileTriggerStore();
    const controller = new MobileTriggerController('cp-1', client, store);
    await controller.start();
    expect(store.state('cp-1')).toEqual(expect.objectContaining({ phase: 'ready', canMutate: true }));
    expect(controller.applyEvent({ type: 'trigger.updated', topic: 'triggers' })).toBe(true);
    jest.advanceTimersByTime(100);
    await Promise.resolve();
    expect(listCount).toBe(2);
    controller.stop();
    jest.useRealTimers();
  });

  test('loads authoritative session presence and applies live trigger changes', async () => {
    const client = {
      auth: { session: async () => ({ mode: 'disabled', enabled: false, requiresBootstrap: false, authenticated: true }) },
      triggers: {
        list: async () => emptySnapshot(),
        listTemplates: async () => ({ updatedAt: timestamp, templates: [] }),
        listSessionTriggerPresence: async () => ({
          revision: 3,
          presences: [
            { instanceId: 'instance-a', sessionId: 'session-a', active: true, revision: 3 },
            { instanceId: 'instance-a', sessionId: 'session-b', active: false, revision: 3 },
          ],
        }),
      },
    } as unknown as ControlPlaneClient;
    const store = new MobileTriggerStore();
    const controller = new MobileTriggerController('cp-presence', client, store);

    await controller.start();
    expect(store.state('cp-presence').presence.presences).toEqual([
      { instanceId: 'instance-a', sessionId: 'session-a', active: true, revision: 3 },
      { instanceId: 'instance-a', sessionId: 'session-b', active: false, revision: 3 },
    ]);

    controller.applyEvent({
      type: 'trigger.session.changed',
      topic: 'triggers',
      payload: {
        instanceId: 'instance-a',
        sessionId: 'session-a',
        sessionTriggerId: 'stg_a',
        revision: 4,
        change: 'removed',
        sessionActive: false,
      },
    });
    expect(store.state('cp-presence').presence.presences).toContainEqual({
      instanceId: 'instance-a',
      sessionId: 'session-a',
      active: false,
      revision: 4,
    });
    controller.stop();
  });

  test('replays live presence events that arrive while the snapshot is in flight', async () => {
    let resolvePresence!: (value: {
      revision: number;
      presences: Array<{ instanceId: string; sessionId: string; active: boolean; revision: number }>;
    }) => void;
    const presencePromise = new Promise<{
      revision: number;
      presences: Array<{ instanceId: string; sessionId: string; active: boolean; revision: number }>;
    }>((resolve) => { resolvePresence = resolve; });
    const client = {
      auth: { session: async () => ({ mode: 'disabled', enabled: false, requiresBootstrap: false, authenticated: true }) },
      triggers: {
        list: async () => emptySnapshot(),
        listTemplates: async () => ({ updatedAt: timestamp, templates: [] }),
        listSessionTriggerPresence: async () => presencePromise,
      },
    } as unknown as ControlPlaneClient;
    const store = new MobileTriggerStore();
    const controller = new MobileTriggerController('cp-presence-race', client, store);

    const start = controller.start();
    await settle();
    controller.applyEvent({
      type: 'trigger.session.changed',
      topic: 'triggers',
      payload: {
        instanceId: 'instance-a',
        sessionId: 'session-a',
        sessionTriggerId: 'stg_a',
        revision: 4,
        change: 'removed',
        sessionActive: false,
      },
    });
    resolvePresence({
      revision: 3,
      presences: [{ instanceId: 'instance-a', sessionId: 'session-a', active: true, revision: 3 }],
    });
    await start;

    expect(store.state('cp-presence-race').presence).toEqual({
      revision: 3,
      presences: [{ instanceId: 'instance-a', sessionId: 'session-a', active: false, revision: 4 }],
    });
    controller.stop();
  });

  test('allows trigger mutations when control plane authentication is disabled', async () => {
    const client = {
      auth: { session: async () => ({ mode: 'disabled', enabled: false, requiresBootstrap: false, authenticated: true }) },
      triggers: {
        list: async () => emptySnapshot(),
        listTemplates: async () => ({ updatedAt: timestamp, templates: [] }),
      },
    } as unknown as ControlPlaneClient;
    const store = new MobileTriggerStore();
    const controller = new MobileTriggerController('cp-disabled-auth', client, store);

    await controller.start();

    expect(store.state('cp-disabled-auth')).toEqual(expect.objectContaining({ phase: 'ready', canMutate: true }));
  });

  test('keeps session trigger projections current from snapshots and revision deltas', async () => {
    const calls: unknown[][] = [];
    const client = {
      auth: { session: async () => ({ mode: 'disabled', enabled: false, requiresBootstrap: false, authenticated: true }) },
      triggers: {
        list: async () => emptySnapshot(),
        listTemplates: async () => ({ updatedAt: timestamp, templates: [] }),
        listSessionTriggers: async (instanceId: string, sessionId: string) => {
          calls.push(['snapshot', instanceId, sessionId]);
          return { revision: 2, sessionId, triggers: [sessionTrigger('stg_a')] };
        },
        syncSessionTriggers: async (instanceId: string, sessionId: string, sinceRevision: number) => {
          calls.push(['delta', instanceId, sessionId, sinceRevision]);
          return {
            revision: 4,
            sessionId,
            sinceRevision,
            syncRequired: false,
            upserts: [sessionTrigger('stg_a', 'Updated'), sessionTrigger('stg_b')],
            removedSessionTriggerIds: [],
          };
        },
      },
    } as unknown as ControlPlaneClient;
    const store = new MobileTriggerStore();
    const controller = new MobileTriggerController('cp-session', client, store);
    await controller.start();
    controller.openSession('instance-a', 'session-a');
    await new Promise((resolve) => setImmediate(resolve));
    expect(store.sessionState('cp-session', 'instance-a', 'session-a')).toEqual(expect.objectContaining({ phase: 'ready', projection: expect.objectContaining({ revision: 2 }) }));

    controller.applyEvent({
      type: 'trigger.session.changed',
      topic: 'triggers',
      payload: { instanceId: 'instance-a', sessionId: 'session-a', sessionTriggerId: 'stg_a', revision: 1, change: 'updated' },
    });
    await new Promise((resolve) => setImmediate(resolve));
    expect(calls).toEqual([['snapshot', 'instance-a', 'session-a']]);

    controller.applyEvent({
      type: 'trigger.session.changed',
      topic: 'triggers',
      payload: { instanceId: 'instance-a', sessionId: 'session-a', sessionTriggerId: 'stg_a', revision: 4, change: 'updated' },
    });
    await new Promise((resolve) => setImmediate(resolve));
    expect(store.sessionTriggers('cp-session', 'instance-a', 'session-a').map((entry) => [entry.sessionTriggerId, entry.name])).toEqual([
      ['stg_a', 'Updated'],
      ['stg_b', 'stg_b'],
    ]);
    expect(calls).toEqual([
      ['snapshot', 'instance-a', 'session-a'],
      ['delta', 'instance-a', 'session-a', 2],
    ]);
    controller.closeSession('instance-a', 'session-a');
    expect(store.sessionState('cp-session', 'instance-a', 'session-a').projection).toBeUndefined();
    controller.stop();
  });

  test('applies contiguous script runtime events and ignores stale revisions', async () => {
    const calls: unknown[][] = [];
    const client = {
      auth: { session: async () => ({ mode: 'disabled', enabled: false, requiresBootstrap: false, authenticated: true }) },
      triggers: {
        list: async () => emptySnapshot(),
        listTemplates: async () => ({ updatedAt: timestamp, templates: [] }),
        listSessionTriggers: async (instanceId: string, sessionId: string) => {
          calls.push(['snapshot', instanceId, sessionId]);
          return {
            revision: 3,
            sessionId,
            triggers: [scriptSessionTrigger('stg_script', { revision: 1, status: 'starting' })],
          };
        },
      },
    } as unknown as ControlPlaneClient;
    const store = new MobileTriggerStore();
    const controller = new MobileTriggerController('cp-script-runtime', client, store);
    await controller.start();
    controller.openSession('instance-a', 'session-a');
    await settle();

    controller.applyEvent({
      type: 'trigger.script-runtime.changed',
      topic: 'triggers',
      payload: {
        instanceId: 'instance-a',
        sessionId: 'session-a',
        sessionTriggerId: 'stg_script',
        scriptRuntime: { revision: 2, status: 'running', lastOutputLine: 'watching files' },
      },
    });
    expect(store.sessionTriggers('cp-script-runtime', 'instance-a', 'session-a')[0].scriptRuntime).toEqual({
      revision: 2,
      status: 'running',
      lastOutputLine: 'watching files',
    });

    controller.applyEvent({
      type: 'trigger.script-runtime.changed',
      topic: 'triggers',
      payload: {
        instanceId: 'instance-a',
        sessionId: 'session-a',
        sessionTriggerId: 'stg_script',
        scriptRuntime: { revision: 2, status: 'error', lastOutputLine: 'stale' },
      },
    });
    expect(store.sessionTriggers('cp-script-runtime', 'instance-a', 'session-a')[0].scriptRuntime).toEqual({
      revision: 2,
      status: 'running',
      lastOutputLine: 'watching files',
    });
    expect(calls).toEqual([['snapshot', 'instance-a', 'session-a']]);
    controller.stop();
  });

  test('recovers a watched session when a script runtime revision skips ahead', async () => {
    const calls: unknown[][] = [];
    const snapshots = [
      { revision: 3, triggers: [scriptSessionTrigger('stg_script', { revision: 1, status: 'starting' })] },
      { revision: 3, triggers: [scriptSessionTrigger('stg_script', { revision: 4, status: 'stopped', lastOutputLine: 'final line' })] },
    ];
    let snapshotIndex = 0;
    const client = {
      auth: { session: async () => ({ mode: 'disabled', enabled: false, requiresBootstrap: false, authenticated: true }) },
      triggers: {
        list: async () => emptySnapshot(),
        listTemplates: async () => ({ updatedAt: timestamp, templates: [] }),
        listSessionTriggers: async (instanceId: string, sessionId: string) => {
          calls.push(['snapshot', instanceId, sessionId]);
          const snapshot = snapshots[Math.min(snapshotIndex, snapshots.length - 1)];
          snapshotIndex += 1;
          return { ...snapshot, sessionId };
        },
      },
    } as unknown as ControlPlaneClient;
    const store = new MobileTriggerStore();
    const controller = new MobileTriggerController('cp-script-gap', client, store);
    await controller.start();
    controller.openSession('instance-a', 'session-a');
    await settle();

    controller.applyEvent({
      type: 'trigger.script-runtime.changed',
      topic: 'triggers',
      payload: {
        instanceId: 'instance-a',
        sessionId: 'session-a',
        sessionTriggerId: 'stg_script',
        scriptRuntime: { revision: 4, status: 'stopped', lastOutputLine: 'final line' },
      },
    });
    await settle();

    expect(calls).toEqual([
      ['snapshot', 'instance-a', 'session-a'],
      ['snapshot', 'instance-a', 'session-a'],
    ]);
    expect(store.sessionTriggers('cp-script-gap', 'instance-a', 'session-a')[0].scriptRuntime).toEqual({
      revision: 4,
      status: 'stopped',
      lastOutputLine: 'final line',
    });
    controller.stop();
  });

  test('recovers watched sessions only after an instance process incarnation changes', async () => {
    const calls: unknown[][] = [];
    const snapshots = [
      { revision: 1, sessionId: 'session-a', triggers: [sessionTrigger('stg_a')] },
      { revision: 1, sessionId: 'session-b', triggers: [sessionTrigger('stg_b')] },
      { revision: 2, sessionId: 'session-a', triggers: [sessionTrigger('stg_a', 'Recovered')] },
    ];
    let snapshotIndex = 0;
    const client = {
      auth: { session: async () => ({ mode: 'disabled', enabled: false, requiresBootstrap: false, authenticated: true }) },
      triggers: {
        list: async () => emptySnapshot(),
        listTemplates: async () => ({ updatedAt: timestamp, templates: [] }),
        listSessionTriggers: async (instanceId: string, sessionId: string) => {
          calls.push(['snapshot', instanceId, sessionId]);
          const snapshot = snapshots[Math.min(snapshotIndex, snapshots.length - 1)];
          snapshotIndex += 1;
          return snapshot;
        },
      },
    } as unknown as ControlPlaneClient;
    const store = new MobileTriggerStore();
    const controller = new MobileTriggerController('cp-incarnation', client, store);
    await controller.start();
    controller.openSession('instance-a', 'session-a');
    controller.openSession('instance-b', 'session-b');
    await settle();
    expect(calls).toHaveLength(2);

    const lifecycle = (revision: number, processIncarnationId?: string) => ({
      type: 'instance.lifecycle.snapshot',
      topic: 'instances',
      scope: { instanceId: 'instance-a' },
      payload: {
        instanceId: 'instance-a',
        ...(processIncarnationId ? { processIncarnationId } : {}),
        revision,
        updatedAt: timestamp,
        status: 'running',
        health: 'ok',
        connectionStatus: 'online',
        ready: true,
      },
    });

    expect(controller.applyEvent(lifecycle(1, 'incarnation-1'))).toBe(true);
    await settle();
    expect(calls).toHaveLength(2);

    expect(controller.applyEvent(lifecycle(2, 'incarnation-1'))).toBe(true);
    await settle();
    expect(calls).toHaveLength(2);

    expect(controller.applyEvent(lifecycle(3))).toBe(true);
    await settle();
    expect(calls).toHaveLength(2);

    expect(controller.applyEvent(lifecycle(4, 'incarnation-2'))).toBe(true);
    await settle();
    expect(calls).toEqual([
      ['snapshot', 'instance-a', 'session-a'],
      ['snapshot', 'instance-b', 'session-b'],
      ['snapshot', 'instance-a', 'session-a'],
    ]);
    expect(store.sessionTriggers('cp-incarnation', 'instance-a', 'session-a')[0].name).toBe('Recovered');
    expect(store.sessionTriggers('cp-incarnation', 'instance-b', 'session-b')[0].name).toBe('stg_b');
    controller.stop();
  });

  test('keeps the v1 fallback only for a missing template endpoint', async () => {
    const unbindSession = jest.fn(async () => ({ deleted: true, sessionTriggerIds: [] }));
    const removeSessionTrigger = jest.fn(async () => ({ deleted: true, sessionTriggerId: 'deployment_1' }));
    const client = {
      auth: { session: async () => ({ mode: 'disabled', enabled: false, requiresBootstrap: false, authenticated: true }) },
      triggers: {
        list: async () => emptySnapshot(),
        listTemplates: async () => { throw new MobileControlPlaneTransportError('NOT_FOUND', 'Not found', false, 404); },
        unbindSession,
        removeSessionTrigger,
      },
    } as unknown as ControlPlaneClient;
    const store = new MobileTriggerStore();
    const controller = new MobileTriggerController('cp-legacy-templates', client, store);
    await controller.start();
    expect(store.state('cp-legacy-templates').phase).toBe('ready');
    expect(store.state('cp-legacy-templates').templates).toBeUndefined();
    await controller.unbindSession('instance-a', 'session-a', 'trg_00000001', 'deployment_1');
    expect(unbindSession).toHaveBeenCalledWith('instance-a', 'session-a', 'trg_00000001');
    expect(removeSessionTrigger).not.toHaveBeenCalled();
    controller.stop();

    const failedClient = {
      auth: { session: async () => ({ mode: 'disabled', enabled: false, requiresBootstrap: false, authenticated: true }) },
      triggers: {
        list: async () => emptySnapshot(),
        listTemplates: async () => { throw new MobileControlPlaneTransportError('INTERNAL_ERROR', 'Server failed', true, 500); },
      },
    } as unknown as ControlPlaneClient;
    const failedStore = new MobileTriggerStore();
    const failed = new MobileTriggerController('cp-template-failure', failedClient, failedStore);
    await expect(failed.start()).rejects.toThrow('Server failed');
    expect(failedStore.state('cp-template-failure').phase).toBe('error');
    failed.stop();
  });

  test('reconnect recovers a watched session instead of reusing the stopped generation request', async () => {
    let resolveFirst!: (value: unknown) => void;
    let resolveSecond!: (value: unknown) => void;
    const first = new Promise((resolve) => { resolveFirst = resolve; });
    const second = new Promise((resolve) => { resolveSecond = resolve; });
    let snapshots = 0;
    const client = {
      auth: { session: async () => ({ mode: 'disabled', enabled: false, requiresBootstrap: false, authenticated: true }) },
      triggers: {
        list: async () => emptySnapshot(),
        listTemplates: async () => ({ updatedAt: timestamp, templates: [] }),
        listSessionTriggers: async (_instanceId: string, sessionId: string) => {
          snapshots += 1;
          return snapshots === 1
            ? first
            : second;
        },
        syncSessionTriggers: async (_instanceId: string, sessionId: string, sinceRevision: number) => ({
          revision: sinceRevision,
          sessionId,
          sinceRevision,
          syncRequired: false,
          upserts: [],
          removedSessionTriggerIds: [],
        }),
      },
    } as unknown as ControlPlaneClient;
    const store = new MobileTriggerStore();
    const controller = new MobileTriggerController('cp-session-reconnect', client, store);
    await controller.start();
    controller.openSession('instance-a', 'session-a');
    await new Promise((resolve) => setImmediate(resolve));

    controller.offline();
    const reconnecting = controller.start();
    await new Promise((resolve) => setImmediate(resolve));
    resolveSecond({ revision: 2, sessionId: 'session-a', triggers: [sessionTrigger('stg_new')] });
    await reconnecting;

    expect(snapshots).toBe(2);
    expect(store.sessionState('cp-session-reconnect', 'instance-a', 'session-a')).toEqual(expect.objectContaining({
      phase: 'ready',
      projection: expect.objectContaining({ revision: 2 }),
    }));

    resolveFirst({ revision: 1, sessionId: 'session-a', triggers: [sessionTrigger('stg_stale')] });
    await new Promise((resolve) => setImmediate(resolve));
    expect(store.sessionTriggers('cp-session-reconnect', 'instance-a', 'session-a').map((entry) => entry.sessionTriggerId)).toEqual(['stg_new']);
    controller.stop();
  });

  test('clearing a profile notifies subscribers even when only session state exists', () => {
    const store = new MobileTriggerStore();
    const listener = jest.fn();
    store.subscribe('cp-session-only', listener);
    store.sessionState('cp-session-only', 'instance-a', 'session-a');

    store.clearProfile('cp-session-only');

    expect(store.sessionState('cp-session-only', 'instance-a', 'session-a').phase).toBe('idle');
    expect(listener).toHaveBeenCalledTimes(1);
  });
});

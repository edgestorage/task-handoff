import { ControlPlaneClient } from '@task-handoff/control-plane-client';
import { SessionTriggerSchema, type ControlPlaneTriggers } from '@task-handoff/protocol/triggers';

import { MobileTriggerController } from '../src/triggers/controller';
import { MobileTriggerStore } from '../src/triggers/store';

const timestamp = '2026-12-08T00:00:00.000Z';
const emptySnapshot = (): ControlPlaneTriggers => ({ updatedAt: timestamp, triggers: [] });

function temporaryTrigger() {
  return SessionTriggerSchema.parse({
    sessionTriggerId: 'stg_temporary',
    definitionHash: 'trg_0123456789abcdef',
    name: 'Reminder',
    source: { type: 'schedule', scheduleKind: 'once', at: '2026-12-08T01:00:00.000Z' },
    action: { promptTemplate: 'Remind me' },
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

test('temporary session triggers stay out of the global trigger directory', async () => {
  const client = {
    auth: { session: async () => ({ mode: 'disabled', enabled: false, requiresBootstrap: false, authenticated: true }) },
    triggers: {
      list: async () => emptySnapshot(),
      listTemplates: async () => ({ updatedAt: timestamp, templates: [] }),
      listSessionTriggers: async () => ({ revision: 1, sessionId: 'session-a', triggers: [temporaryTrigger()] }),
      syncSessionTriggers: async () => ({ revision: 1, sessionId: 'session-a', sinceRevision: 0, syncRequired: false, upserts: [], removedSessionTriggerIds: [] }),
    },
  } as unknown as ControlPlaneClient;
  const store = new MobileTriggerStore();
  const controller = new MobileTriggerController('cp-session-entry', client, store);
  await controller.start();

  controller.openSession('instance-a', 'session-a');
  await new Promise((resolve) => setImmediate(resolve));

  expect(store.sessionTriggers('cp-session-entry', 'instance-a', 'session-a').map((entry) => entry.sessionTriggerId)).toEqual(['stg_temporary']);
  expect(store.state('cp-session-entry').snapshot.triggers).toEqual([]);
  controller.closeSession('instance-a', 'session-a');
  controller.stop();
});

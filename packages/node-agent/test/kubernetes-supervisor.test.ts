import assert from 'node:assert/strict';
import test from 'node:test';
import { KubernetesRuntimeSupervisor } from '../src/runtimes/kubernetes/supervisor.ts';
import { InstanceOperationGate } from '../src/instances/instance-operation-gate.ts';
const settle = async () => { await new Promise(setImmediate); await new Promise(setImmediate); };
function fixture(t: test.TestContext) {
  let instance: any = { id: 'inst_test', runtimeId: 'runtime_test', status: 'running', agentStatus: 'online', ready: true,
    workspace: { status: 'ready' },
    build: { packageVersion: 'old' }, runtimeVersion: { phase: 'matched', desiredVersion: 'old' } };
  let intent: any = { action: 'start', requestRevision: 5 };
  let liveness = 'running', restartPending = false;
  const calls: any[] = [];
  const supervisor = new KubernetesRuntimeSupervisor({ runtimeId: 'runtime_test',
    state: { listInstances: () => [instance], controlledInstances: { get: () => instance }, requireInstance: () => instance,
      instanceOperationIntent: () => intent, context: () => ({ instance, operationIntent: intent }),
      applyInstanceLifecycle: (_id: string, event: any) => {
        if (event.type === 'start-requested') { calls.push('starting'); instance.status = 'starting'; return; }
        calls.push('observation'); instance.workspace = event.observation.workspace;
      } } as any,
    adapter: { syncPrivateConfig: async () => {}, repairMissingResources: async () => {}, restartPending: () => restartPending, runtimeState: async () => liveness,
      start: async () => { calls.push('start'); return { workspace: { status: 'ready' } }; },
      restart: async (_context: unknown, onStopped: () => void) => { calls.push('restart'); onStopped(); return { workspace: { status: 'ready' } }; }, close: () => {} } as any,
    operations: new InstanceOperationGate(), enabled: () => true, desiredVersion: () => 'new',
    replay: async () => { calls.push('stop'); liveness = 'stopped'; instance.status = 'stopped'; },
    probe: async () => 'reachable',
    convergence: { schedule: async (_id: string, options: any) => {
      calls.push({ convergence: options }); instance.runtimeVersion = { phase: 'matched', desiredVersion: 'new' }; instance.build.packageVersion = 'new'; return instance;
    } } as any,
    diagnostic: (_id, error) => { calls.push({ error }); },
  });
  t.after(() => supervisor.stop());
  return { supervisor, calls, instance, setIntent: (next: any) => { intent = next; }, setRestartPending: (value: boolean) => { restartPending = value; } };
}
test('Agent upgrade drains an already matched old version instead of reattaching forever', async (t) => {
  const h = fixture(t); h.supervisor.notify(); await settle();
  assert.deepEqual(h.calls, [{ convergence: { startRequested: true, resumeCancelled: true } }]);
});
test('accepted stop repairs external replicas drift and never requests a start during deferred upgrade', async (t) => {
  const h = fixture(t); h.instance.status = 'stopped'; h.setIntent({ action: 'stop', requestRevision: 6 });
  h.supervisor.notify(); await settle();
  assert.deepEqual(h.calls, ['stop', { convergence: undefined }]);
  assert.equal(h.instance.status, 'stopped');
});
test('a same-version Agent restart reconnects without changing a live workload', async (t) => {
  const h = fixture(t); h.instance.build.packageVersion = 'new'; h.instance.runtimeVersion.desiredVersion = 'new';
  h.supervisor.notify(); await settle();
  assert.deepEqual(h.calls, []);
});

test('a live ready Pod can recover a stale workspace even after an accepted restart', async (t) => {
  const h = fixture(t); h.instance.build.packageVersion = 'new'; h.instance.runtimeVersion.desiredVersion = 'new';
  h.instance.workspace = { status: 'pending', gitProvisioning: { phase: 'pending' } };
  h.setIntent({ action: 'restart', requestRevision: 6 });
  h.supervisor.notify(); await settle();
  assert.deepEqual(h.calls, ['start', 'observation']);
  assert.equal(h.instance.workspace.status, 'ready');
  h.calls.length = 0; h.supervisor.notify(); await settle();
  assert.deepEqual(h.calls, []);
});

test('an accepted restart survives a crash before replacement even when the old Pod is healthy and matched', async (t) => {
  const h = fixture(t); h.instance.build.packageVersion = 'new'; h.instance.runtimeVersion.desiredVersion = 'new';
  h.setIntent({ action: 'restart', requestRevision: 6 }); h.setRestartPending(true);
  h.supervisor.notify(); await settle();
  assert.deepEqual(h.calls, ['restart', 'observation']);
  h.calls.length = 0; h.setRestartPending(false); h.supervisor.notify(); await settle();
  assert.deepEqual(h.calls, []);
});

test('an explicit restart replaces the old Pod before verifying the new release', async (t) => {
  const h = fixture(t);
  h.instance.status = 'stopping'; h.instance.ready = false;
  h.setIntent({ action: 'restart', requestRevision: 6 }); h.setRestartPending(true);
  h.supervisor.notify(); await settle();
  assert.deepEqual(h.calls, ['restart', 'starting', 'observation', { convergence: { startRequested: true, resumeCancelled: true } }]);
});

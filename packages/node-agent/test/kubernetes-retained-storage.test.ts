import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import Fastify from 'fastify';
import { NodeAgentInstanceLifecycleResultSchema, supportsNodeRetainedStorage } from '@task-handoff/protocol/control-plane';
import { NodeAgentState } from '../src/state.ts';
import { nodeAgentStorePaths } from '../src/persistence/paths.ts';
import { KubernetesProfileSchema } from '../src/runtimes/kubernetes/profile.ts';
import { registerRetainedStorage } from '../src/runtimes/kubernetes/retained-storage.ts';

const profile = KubernetesProfileSchema.parse({ version: 1, namespace: 'workloads', architecture: 'arm64', serviceAccountName: 'instance',
  storage: { storageClassName: 'csi-rwop', capacity: '10Gi' }, resources: { requests: {}, limits: {} }, security: { podSecurity: 'baseline', uid: 1000, gid: 1000 } });

function fixture(context: test.TestContext) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'th-retention-'));
  const paths = nodeAgentStorePaths(root);
  const open = () => {
    const state = new NodeAgentState(paths, 'node_test', undefined, undefined, 8091, 'linux', undefined, false);
    state.init();
    state.configureKubernetesRuntime(profile, 'agent-pvc');
    return state;
  };
  const state = open();
  const runtimeId = state.persistence.topology.kubernetesProfile.get()!.runtimeId;
  const timestamp = new Date().toISOString();
  const input = { id: 'inst_original', name: 'original', runtimeId, imageSelection: { imageId: 'img_test' },
    image: { id: 'img_test', origin: 'custom' as const, name: 'Image', repository: 'test/image', tag: 'test',
      requestedReference: 'test/image:test', pullPolicy: 'if-not-present' as const, capabilities: [], optionalApps: [],
      defaultEnv: {}, labels: {}, createdAt: timestamp, updatedAt: timestamp }, source: { type: 'managed' as const }, sourceSnapshot: {}, modelSelection: {} };
  const original = state.createInstance(input);
  const app = Fastify();
  let active = state;
  context.after(async () => {
    await app.close();
    await active.persistence.close();
    fs.rmSync(root, { recursive: true, force: true });
  });
  return { state, input, original, app, async reopen() {
    await active.persistence.close();
    active = open();
    return active;
  } };
}

test('accepted Kubernetes start survives disconnect and Agent restart; v0.0.74 bare responses remain readable', async (context) => {
  const { state, original, reopen } = fixture(context);
  const accepted = state.requestInstanceOperation(original.id, { action: 'start' });
  const reopened = await reopen();
  const snapshot = reopened.requireInstance(original.id);
  assert.equal(snapshot.status, 'starting');
  assert.deepEqual(reopened.instanceOperationIntent(original.id), { action: 'start', requestRevision: accepted.stateRevision });
  assert.equal(NodeAgentInstanceLifecycleResultSchema.parse(snapshot).instance.id, original.id);
  assert.equal(supportsNodeRetainedStorage({ kubernetes: { start: true } }), false);
  assert.equal(supportsNodeRetainedStorage({ retainedStorage: true }), true);
});

test('retention is atomic, lists one physical resource, and restore wins only once with fresh credentials', async (context) => {
  const { state, app, original, input, reopen } = fixture(context);
  const claims = state.persistence.topology.kubernetesClaims;
  assert.throws(() => state.removeInstance(original.id, true), { code: 'KUBERNETES_STORAGE_MISSING' });
  assert.equal(state.requireInstance(original.id).id, original.id);
  claims.bind(original.id, 'uid-original');
  state.removeInstance(original.id, true);
  const reopened = await reopen();
  const records = reopened.persistence.topology.kubernetesClaims;
  assert.throws(() => reopened.createInstance(input), { code: 'INSTANCE_ALREADY_EXISTS' });
  const [record] = records.retained();
  assert.equal(records.trackedUids().has('uid-original'), true);
  assert.ok(!JSON.stringify(record).includes(original.registrationToken!));
  let cleanups = 0;
  registerRetainedStorage(app, reopened, { verifyRetained: async () => undefined, cleanupRetained: async () => { cleanups++; } },
    input.runtimeId, () => {}, () => {});
  const url = '/api/node-agent/retained-storage';
  const list = (await app.inject({ url })).json().data;
  assert.deepEqual(list, [{ id: record.id, name: original.name, retainedAt: record.retainedAt, deleting: false }]);
  const invoke = (action: string, confirm = true) => app.inject({ method: 'POST', url: `${url}/${record.id}/${action}`, payload: { confirm } });
  assert.notEqual((await invoke('cleanup', false)).statusCode, 200);
  const [restored, cleanup] = await Promise.all([invoke('restore'), invoke('cleanup')]);
  assert.equal(restored.statusCode, 200, restored.body);
  assert.equal(cleanup.statusCode, 404);
  assert.equal(cleanups, 0);
  const instance = reopened.requireInstance(restored.json().data.instanceId);
  assert.notEqual(instance.id, original.id);
  assert.notEqual(instance.registrationToken, original.registrationToken);
  assert.equal(reopened.instanceOperationIntent(instance.id)?.action, 'stop');
  assert.equal(records.get(instance.id)?.claimUid, 'uid-original');
  assert.equal(records.get(instance.id)?.storageOwnerId, original.id);
  assert.equal(records.restoredOwners().get(instance.id), original.id);
  assert.equal(records.retained().length, 0);
  assert.throws(() => reopened.createInstance(input), { code: 'INSTANCE_ALREADY_EXISTS' });
});

test('interrupted cleanup cannot become a restore after restart and is explicitly retryable', async (context) => {
  const { original, state, input, app, reopen } = fixture(context);
  const claims = state.persistence.topology.kubernetesClaims;
  claims.bind(original.id, 'uid-original');
  state.removeInstance(original.id, true);
  const [record] = claims.retained();
  claims.markDeleting(record);
  const restarted = await reopen();
  let cleaned = '';
  registerRetainedStorage(app, restarted, { verifyRetained: async () => undefined, cleanupRetained: async (_node, item) => { cleaned = item.claimUid; } },
    input.runtimeId, () => {}, () => {});
  const invoke = (action: string) => app.inject({ method: 'POST', url: `/api/node-agent/retained-storage/${record.id}/${action}`, payload: { confirm: true } });
  assert.equal((await invoke('restore')).statusCode, 409);
  assert.equal((await invoke('cleanup')).statusCode, 200);
  assert.equal(cleaned, 'uid-original');
  assert.equal(restarted.persistence.topology.kubernetesClaims.retained().length, 0);
});

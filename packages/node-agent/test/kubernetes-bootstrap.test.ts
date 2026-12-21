import assert from 'node:assert/strict';
import test from 'node:test';
import { KubernetesBootstrapSupervisor } from '../src/runtimes/kubernetes/bootstrap.ts';
import { kubernetesDeploymentReady, KUBERNETES_WATCH_KINDS, readAgentStorage, type KubernetesWatchKind } from '../src/runtimes/kubernetes/client.ts';

test('only the named writable Pod data mount authorizes a GET of its bound RWOP filesystem claim', async () => {
  const identity = { name: 'agent', namespace: 'system', uid: 'pod-uid' };
  const mount = { name: 'data', mountPath: '/var/lib/task-handoff/node-agent' };
  const pod = { metadata: identity, spec: { containers: [{ name: 'node-agent', volumeMounts: [mount] }],
    volumes: [{ name: 'data', persistentVolumeClaim: { claimName: 'existing' } }] } };
  const claim = { metadata: { name: 'existing', uid: 'claim-uid', namespace: 'system' },
    spec: { volumeName: 'pv', volumeMode: 'Filesystem', storageClassName: 'csi-a', accessModes: ['ReadWriteOncePod'] },
    status: { phase: 'Bound', accessModes: ['ReadWriteOncePod'] } };
  let reads = 0;
  const api = { readNamespacedPod: async (request: unknown) => {
    assert.deepEqual(request, { name: 'agent', namespace: 'system' });
    return pod;
  }, readNamespacedPersistentVolumeClaim: async (request: unknown) => {
    reads++;
    assert.deepEqual(request, { name: 'existing', namespace: 'system' });
    return claim;
  } };
  await assert.rejects(readAgentStorage(identity, 'unrelated', mount.mountPath, api), /data mount/);
  await assert.rejects(readAgentStorage(identity, 'existing', '/wrong-data-dir', api), /data mount/);
  await assert.rejects(readAgentStorage({ ...identity, uid: 'replaced' }, 'existing', mount.mountPath, api), /data mount/);
  await assert.rejects(readAgentStorage(identity, 'existing', mount.mountPath, { ...api, readNamespacedPod: async () => ({ ...pod,
    spec: { ...pod.spec, containers: [{ name: 'node-agent', volumeMounts: [{ ...mount, readOnly: true }] }] } }) }), /data mount/);
  assert.equal(reads, 0);
  assert.deepEqual(await readAgentStorage(identity, 'existing', mount.mountPath, api), { uid: 'claim-uid', storageClassName: 'csi-a' });
  assert.equal(reads, 1);
  for (const override of [{ status: { phase: 'Pending' } }, { status: { phase: 'Bound', accessModes: ['ReadWriteOnce'] } },
    { metadata: { ...claim.metadata, namespace: 'workloads' } }, { metadata: { ...claim.metadata, uid: '' } },
    { metadata: { ...claim.metadata, deletionTimestamp: new Date() } }, ...[{ volumeName: '' }, { volumeMode: 'Block' },
      { storageClassName: '' }, { accessModes: ['ReadWriteOnce'] }, { accessModes: ['ReadWriteMany'] },
      { accessModes: ['ReadWriteOncePod', 'ReadWriteOnce'] }].map(fields => ({ spec: { ...claim.spec, ...fields } }))]) {
    await assert.rejects(readAgentStorage(identity, 'existing', mount.mountPath, { ...api, readNamespacedPersistentVolumeClaim: async () => ({ ...claim, ...override }) }), /bound ReadWriteOncePod/);
  }
  await assert.rejects(readAgentStorage(identity, 'existing', mount.mountPath, { ...api, readNamespacedPersistentVolumeClaim: async () => {
    throw Object.assign(new Error('sensitive body'), { code: 403 });
  } }), { code: 'KUBERNETES_API_ERROR', statusCode: 403, message: 'Kubernetes API request failed.' });
});

test('deployment readiness requires bootstrap and all fresh snapshots without enrollment or runtime admission', () => {
  const stale = new Set<KubernetesWatchKind>();
  const client = { isStale: (kind: KubernetesWatchKind) => stale.has(kind) };
  assert.equal(kubernetesDeploymentReady(true), false);
  assert.equal(kubernetesDeploymentReady(false, client), false);
  assert.equal(kubernetesDeploymentReady(true, client), true);
  for (const kind of KUBERNETES_WATCH_KINDS) {
    stale.add(kind);
    assert.equal(kubernetesDeploymentReady(true, client), false);
    stale.delete(kind);
    assert.equal(kubernetesDeploymentReady(true, client), true);
  }
});

test('a transient API failure retries bootstrap and enables runtime without restarting Agent', async () => {
  let calls = 0, failures = 0;
  let ready!: () => void;
  const done = new Promise<void>((resolve) => { ready = resolve; });
  const supervisor = new KubernetesBootstrapSupervisor({ retryMs: 1,
    verify: async () => { if (++calls === 1) throw new Error('API unavailable'); }, failed: () => { failures++; }, ready });
  const timeout = setTimeout(() => ready(), 1_000);
  try {
    supervisor.start(); await done;
    assert.equal(calls, 2); assert.equal(failures, 1);
  } finally { clearTimeout(timeout); await supervisor.stop(); }
});
test('shutdown cancels pending bootstrap and suppresses readiness from a late API response', async () => {
  let finish!: () => void;
  let calls = 0;
  const supervisor = new KubernetesBootstrapSupervisor({ verify: () => new Promise<void>((resolve) => { finish = resolve; }), ready: () => { calls++; }, failed: () => { calls++; } });
  supervisor.start(); const stopped = supervisor.stop(); finish(); await stopped;
  assert.equal(calls, 0);
});

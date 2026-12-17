import assert from 'node:assert/strict';
import test from 'node:test';
import { orphanedResources, podStartupFailure } from '../src/runtimes/kubernetes/observation.ts';
import { resourceLabels } from '../src/runtimes/kubernetes/ownership.ts';

test('init, image and scheduling failures expose actionable fixed diagnostics without API message leakage', () => {
  const secret = 'password-from-api-error';
  const pods: any[] = [
    { status: { initContainerStatuses: [{ state: { terminated: { exitCode: 1, message: secret } } }] } },
    { status: { containerStatuses: [{ state: { waiting: { reason: 'ImagePullBackOff', message: secret } } }] } },
    { status: { conditions: [{ type: 'PodScheduled', status: 'False', reason: 'Unschedulable', message: secret }] } },
  ];
  assert.deepEqual(pods.map((pod) => podStartupFailure(pod)?.code), ['KUBERNETES_INIT_FAILED', 'KUBERNETES_IMAGE_PULL_FAILED', 'KUBERNETES_POD_UNSCHEDULABLE']);
  for (const pod of pods) assert.equal(JSON.stringify(podStartupFailure(pod)).includes(secret), false);
  assert.equal(podStartupFailure({ status: { phase: 'Pending' } }), undefined);
  assert.equal(podStartupFailure({ status: { initContainerStatuses: [{ name: 'prepare', image: 'image', imageID: 'id', ready: true, restartCount: 0, state: { terminated: { exitCode: 0 } } }] } }), undefined);
});

test('orphan diagnostics distinguish known records, retained claims and other Agent identities', () => {
  const owner = { nodeId: 'node_test', runtimeId: 'runtime_test' };
  const object = (instanceId: string, nodeId = owner.nodeId) => ({ kind: 'PersistentVolumeClaim',
    metadata: { name: instanceId, uid: `uid-${instanceId}`, labels: resourceLabels({ ...owner, nodeId, instanceId }, 'storage') } });
  const known = object('inst_legacy.UPPER+opaque'), retained = object('inst_retained'), foreign = object('inst_foreign', 'node_other');
  const objects = [known, retained, foreign];
  const before = structuredClone(objects);
  assert.deepEqual(orphanedResources(objects, { ...owner, instanceIds: ['inst_legacy.UPPER+opaque'] }), [retained]);
  const ledger = { ...owner, instanceIds: [known.metadata.name], trackedClaimUids: new Set([retained.metadata.uid]) };
  assert.deepEqual(orphanedResources(objects, ledger), []);
  const replacement = { ...retained, metadata: { ...retained.metadata, uid: 'replacement' } };
  assert.deepEqual(orphanedResources([replacement], ledger), [replacement]);
  assert.deepEqual(objects, before, 'diagnosis must not adopt or mutate resources');
});

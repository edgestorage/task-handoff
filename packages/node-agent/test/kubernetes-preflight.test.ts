import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { V1ResourceAttributes } from '@kubernetes/client-node';
import { verifyAgentAccess, verifyAgentFilesystem } from '../src/runtimes/kubernetes/preflight.ts';

test('SQLite preflight uses disposable files and cleans up even if fsync fails', (context) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'th-preflight-'));
  context.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const existing = path.join(root, 'node-agent.sqlite');
  fs.writeFileSync(existing, 'existing data');
  verifyAgentFilesystem(root);
  assert.deepEqual(fs.readdirSync(root), ['node-agent.sqlite']);
  context.mock.method(fs, 'fsyncSync', () => { throw new Error('fsync failed'); });
  assert.throws(() => verifyAgentFilesystem(root), /fsync failed/);
  assert.deepEqual(fs.readdirSync(root), ['node-agent.sqlite']);
  assert.equal(fs.readFileSync(existing, 'utf8'), 'existing data');
});

function chartAllows({ namespace, resource, name, verb, group, subresource }: V1ResourceAttributes) {
  if (namespace === 'system') return verb === 'get' && !subresource && (resource === 'pods'
    || (resource === 'persistentvolumeclaims' && name === 'agent-data'));
  if (namespace !== 'workloads') return false;
  if (subresource) return resource === 'pods' && subresource === 'exec' && ['get', 'create'].includes(verb!);
  if (resource === 'pods' || resource === 'events') return ['get', 'list', 'watch'].includes(verb!);
  return (group === 'apps' ? resource === 'deployments' : !group && ['persistentvolumeclaims', 'secrets', 'services'].includes(resource!))
    && ['get', 'list', 'watch', 'create', 'patch', 'delete'].includes(verb!);
}

function verify(review: (attributes: V1ResourceAttributes) => unknown) {
  return verifyAgentAccess('system', 'workloads', 'agent-data', {
    async createSelfSubjectAccessReview({ body }) {
      assert.equal(body.kind, 'SelfSubjectAccessReview');
      return { spec: body.spec, status: review(body.spec.resourceAttributes!) as { allowed: boolean } };
    },
  });
}

test('preflight checks the named Agent claim, workload watch and exec, and rejects excess privileges', async () => {
  const checks: V1ResourceAttributes[] = [];
  await verify(attributes => {
    checks.push(attributes);
    return { allowed: chartAllows(attributes) };
  });
  for (const expected of [
    { namespace: 'system', resource: 'persistentvolumeclaims', name: 'agent-data', verb: 'get' },
    { namespace: 'system', resource: 'secrets', verb: 'patch' },
    { namespace: 'workloads', resource: 'pods', verb: 'watch' },
    { namespace: 'workloads', resource: 'pods', subresource: 'exec', verb: 'create' },
    { namespace: 'workloads', resource: 'pods', verb: 'create' },
    { resource: 'namespaces', verb: 'create' },
  ]) assert.ok(checks.some(check => Object.entries(expected).every(([key, value]) => check[key as keyof V1ResourceAttributes] === value)));
  for (const target of checks) {
    await assert.rejects(verify(attributes => ({ allowed: JSON.stringify(attributes) === JSON.stringify(target)
      ? !chartAllows(attributes) : chartAllows(attributes) })), /permissions/);
  }
});

test('missing, ambiguous and malformed access decisions do not count as permission checks', async () => {
  for (const status of [undefined, {}, { allowed: 'false' }, { allowed: false, denied: 'yes' },
    { allowed: false, evaluationError: 'unable to evaluate' }]) {
    await assert.rejects(verify(() => status), /permissions/);
  }
  await assert.rejects(verify(attributes => ({ allowed: chartAllows(attributes), denied: true })), /permissions/);
});

test('out-of-chart grants cannot allow workload controller or system resource mutations', async () => {
  const excess: V1ResourceAttributes[] = [
    { namespace: 'system', resource: 'persistentvolumeclaims', verb: 'get' },
    { namespace: 'system', group: 'apps', resource: 'deployments', verb: 'update' },
    { namespace: 'system', resource: 'secrets', verb: 'delete' },
    { namespace: 'workloads', resource: 'pods', subresource: 'attach', verb: 'get' },
    { namespace: 'workloads', group: 'networking.k8s.io', resource: 'networkpolicies', verb: 'patch' },
    { resource: 'namespaces', verb: 'delete' },
    ...['create', 'patch', 'update', 'delete', 'deletecollection'].map(verb => ({
      namespace: 'workloads', group: 'apps', resource: 'replicasets', verb,
    })),
  ];
  for (const grant of excess) {
    await assert.rejects(verify(attributes => ({ allowed: chartAllows(attributes) ||
      (['namespace', 'group', 'resource', 'subresource', 'name', 'verb'] as const).every(key => attributes[key] === grant[key]) })),
    /permissions/, JSON.stringify(grant));
  }
});

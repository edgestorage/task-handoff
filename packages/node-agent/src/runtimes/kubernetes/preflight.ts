import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { AuthorizationV1Api, type V1ResourceAttributes } from '@kubernetes/client-node';
import { inClusterConfig } from './client.ts';

export function verifyAgentFilesystem(dataDir: string) {
  const directory = fs.mkdtempSync(path.join(dataDir, '.kubernetes-preflight-'));
  const file = path.join(directory, 'probe.sqlite');
  try {
    const writer = new DatabaseSync(file);
    try {
      if (writer.prepare('PRAGMA journal_mode=WAL').get()?.journal_mode !== 'wal') throw new Error('SQLite WAL unavailable');
      writer.exec('PRAGMA synchronous=FULL; CREATE TABLE probe(value INTEGER); BEGIN IMMEDIATE; INSERT INTO probe VALUES(1)');
      const contender = new DatabaseSync(file);
      try {
        contender.exec('PRAGMA busy_timeout=0');
        let busy = false;
        try { contender.exec('BEGIN IMMEDIATE'); } catch (error) {
          if ((error as { errcode?: number }).errcode !== 5) throw error;
          busy = true;
        }
        if (!busy || contender.prepare('SELECT value FROM probe').get()) throw new Error('SQLite writer isolation failed');
      } finally { contender.close(); }
      writer.exec('COMMIT; PRAGMA wal_checkpoint(TRUNCATE)');
    } finally { writer.close(); }
    const descriptor = fs.openSync(file, 'r+');
    try { fs.fsyncSync(descriptor); } finally { fs.closeSync(descriptor); }
    const reopened = new DatabaseSync(file, { readOnly: true });
    try {
      if (reopened.prepare('SELECT value FROM probe').get()?.value !== 1) throw new Error('SQLite committed data could not be recovered');
    } finally { reopened.close(); }
  } finally { fs.rmSync(directory, { recursive: true, force: true }); }
}

export async function verifyAgentAccess(system: string, workload: string, claim: string,
  api: Pick<AuthorizationV1Api, 'createSelfSubjectAccessReview'> = inClusterConfig().makeApiClient(AuthorizationV1Api)) {
  const check = async (attributes: V1ResourceAttributes, required: boolean) => {
    const { status } = await api.createSelfSubjectAccessReview({ body: {
      apiVersion: 'authorization.k8s.io/v1', kind: 'SelfSubjectAccessReview', spec: { resourceAttributes: attributes },
    } });
    if (!status || status.evaluationError || status.allowed !== required
      || (status.denied !== undefined && typeof status.denied !== 'boolean') || (required && status.denied)) {
      throw new Error('Kubernetes ServiceAccount permissions do not match the deployment');
    }
  };
  const writes = ['create', 'patch', 'update', 'delete', 'deletecollection'];
  const read = ['get', 'list', 'watch'];
  const deny = async (attributes: V1ResourceAttributes, verbs = writes) => {
    for (const verb of verbs) await check({ ...attributes, verb }, false);
  };
  await deny({ resource: 'namespaces' });
  await deny({ namespace: system, resource: 'secrets' }, [...read, ...writes]);
  await deny({ namespace: system, resource: 'persistentvolumeclaims' }, [...read, ...writes]);
  await deny({ namespace: system, resource: 'persistentvolumeclaims', name: claim }, ['patch', 'update', 'delete']);
  await deny({ namespace: system, group: 'apps', resource: 'deployments' });
  await deny({ namespace: system, resource: 'pods', subresource: 'exec' }, ['get', 'create']);
  for (const namespace of [system, workload]) {
    await deny({ namespace, resource: 'pods' });
    await deny({ namespace, resource: 'pods', subresource: 'attach' }, ['get', 'create']);
    await deny({ namespace, group: 'apps', resource: 'replicasets' });
    await deny({ namespace, group: 'networking.k8s.io', resource: 'networkpolicies' });
    await deny({ namespace, group: 'rbac.authorization.k8s.io', resource: 'rolebindings' });
  }
  await check({ namespace: system, resource: 'pods', verb: 'get' }, true);
  await check({ namespace: system, resource: 'persistentvolumeclaims', name: claim, verb: 'get' }, true);
  for (const resource of ['pods', 'events']) {
    for (const verb of read) await check({ namespace: workload, resource, verb }, true);
  }
  for (const resource of ['deployments', 'services', 'secrets', 'persistentvolumeclaims']) {
    for (const verb of [...read, 'create', 'patch', 'delete']) {
      await check({ namespace: workload, group: resource === 'deployments' ? 'apps' : '', resource, verb }, true);
    }
  }
  for (const verb of ['get', 'create']) await check({ namespace: workload, resource: 'pods', subresource: 'exec', verb }, true);
}

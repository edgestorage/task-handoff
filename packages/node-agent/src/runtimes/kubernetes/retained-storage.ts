import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { NodeAgentState } from '../../state.ts';
import { InstanceOperationGate } from '../../instances/instance-operation-gate.ts';
import type { KubernetesRuntimeAdapter } from './adapter.ts';

const params = z.object({ storageId: z.string().trim().min(1) });

export function registerRetainedStorage(app: FastifyInstance, state: NodeAgentState,
  adapter: Pick<KubernetesRuntimeAdapter, 'cleanupRetained' | 'verifyRetained'>,
  runtimeId: string, assertCreate: () => void, sync: () => void) {
  const claims = state.persistence.topology.kubernetesClaims;
  const gate = new InstanceOperationGate();
  app.get('/api/node-agent/retained-storage', async () => ({
    data: claims.retained().filter((record) => record.recovery.runtimeId === runtimeId)
      .map(({ id, recovery, retainedAt, deleting }) => ({ id, name: recovery.name, retainedAt, deleting })),
  }));
  for (const action of ['restore', 'cleanup'] as const) {
    app.post(`/api/node-agent/retained-storage/:storageId/${action}`, async (request) => {
      const { storageId } = params.parse(request.params);
      z.object({ confirm: z.literal(true) }).parse(request.body);
      return gate.run(storageId, async () => {
        const [record] = claims.retained(storageId);
        if (!record || record.recovery.runtimeId !== runtimeId) {
          throw Object.assign(new Error('Retained storage not found.'), { code: 'STORAGE_NOT_FOUND', statusCode: 404 });
        }
        if (action === 'restore') {
          assertCreate();
          if (record.deleting) throw Object.assign(new Error('Storage cleanup has started.'), { code: 'STORAGE_UNAVAILABLE', statusCode: 409 });
          await adapter.verifyRetained(state.nodeId, record, false);
          assertCreate();
          const instanceId = state.restoreClaim(record);
          sync();
          return { data: { instanceId } };
        }
        await adapter.cleanupRetained(state.nodeId, record, () => claims.markDeleting(record));
        claims.release(record);
        return { data: { deleted: true } };
      });
    });
  }
}

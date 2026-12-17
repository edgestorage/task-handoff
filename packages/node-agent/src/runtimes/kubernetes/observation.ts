import type { KubernetesObject, V1Pod } from '@kubernetes/client-node';
import { instanceSelector, ownerSelector } from './ownership.ts';

export function orphanedResources(objects: Iterable<KubernetesObject>, owner: {
  nodeId: string; runtimeId: string; instanceIds: Iterable<string>;
  trackedClaimUids?: ReadonlySet<string>;
}) {
  const labels = ownerSelector(owner.nodeId, owner.runtimeId);
  const known = new Set([...owner.instanceIds].map((instanceId) =>
    instanceSelector({ ...owner, instanceId })['taskhandoff.com/instance-id']));
  return [...objects].filter((object) => Object.entries(labels).every(([key, value]) => object.metadata?.labels?.[key] === value)
    && !(object.kind === 'PersistentVolumeClaim' && owner.trackedClaimUids?.has(object.metadata?.uid ?? ''))
    && !known.has(object.metadata?.labels?.['taskhandoff.com/instance-id'] ?? ''));
}

/** Fixed diagnostics only: arbitrary API/Pod messages may contain credentials. */
export function podStartupFailure(pod: V1Pod): { code: string; message: string } | undefined {
  const stages = [
    ...(pod.status?.initContainerStatuses ?? []).map((status) => ({ status, init: true })),
    ...(pod.status?.containerStatuses ?? []).map((status) => ({ status, init: false })),
  ];
  for (const { status, init } of stages) {
    const waiting = status.state?.waiting?.reason;
    if (waiting === 'ErrImagePull' || waiting === 'ImagePullBackOff' || waiting === 'InvalidImageName') {
      return { code: 'KUBERNETES_IMAGE_PULL_FAILED', message: 'The workload image could not be pulled. Check the image reference and imagePullSecret.' };
    }
    if (waiting === 'CreateContainerConfigError' || waiting === 'CreateContainerError') {
      return { code: 'KUBERNETES_CONTAINER_CONFIG_FAILED', message: 'The workload container could not be created. Check its configuration and mounted resources.' };
    }
    if (init && (waiting === 'CrashLoopBackOff' || status.state?.terminated && status.state.terminated.exitCode !== 0)) {
      return { code: 'KUBERNETES_INIT_FAILED', message: 'Runtime or Git initialization failed. Check the initContainer stage diagnostics.' };
    }
    if (!init && waiting === 'CrashLoopBackOff') {
      return { code: 'KUBERNETES_INSTANCE_CRASH_LOOP', message: 'The workload process is repeatedly exiting. Check the instance logs.' };
    }
  }
  if (pod.status?.conditions?.some((condition) => condition.type === 'PodScheduled' && condition.status === 'False' && condition.reason === 'Unschedulable')) {
    return { code: 'KUBERNETES_POD_UNSCHEDULABLE', message: 'The workload cannot be scheduled. Check available resources, node selectors and PVC binding.' };
  }
  if (pod.status?.phase === 'Failed') return { code: 'KUBERNETES_POD_FAILED', message: 'The workload Pod failed. Waiting for its controller to replace it.' };
  return undefined;
}

export function isPodStartupFailure(error: unknown): error is { code: string; message: string } {
  return error instanceof Error && ['KUBERNETES_IMAGE_PULL_FAILED', 'KUBERNETES_CONTAINER_CONFIG_FAILED',
    'KUBERNETES_INIT_FAILED', 'KUBERNETES_INSTANCE_CRASH_LOOP', 'KUBERNETES_POD_UNSCHEDULABLE', 'KUBERNETES_POD_FAILED']
    .includes((error as Error & { code?: string }).code ?? '');
}

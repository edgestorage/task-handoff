import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { loadAllYaml } from '@kubernetes/client-node';

const chart = fileURLToPath(new URL('../../../charts/taskhandoff-node-agent', import.meta.url));
const helm = process.env.TASK_HANDOFF_HELM_BIN || 'helm';
const inputs = ['--set-string', `image.digest=sha256:${'a'.repeat(64)}`, '--set-string', 'storageClassName=csi.example.test'];
function render(extra: string[] = []) {
  return loadAllYaml(execFileSync(helm, ['template', 'acceptance', chart, '--namespace', 'system', ...inputs, ...extra], { encoding: 'utf8' })) as any[];
}
test('Chart renders a single persistent Agent with minimal workload permissions and retained recovery resources', () => {
  execFileSync(helm, ['lint', chart, ...inputs], { stdio: 'pipe' });
  const objects = render();
  assert.equal(objects.some((o) => o.kind === 'Namespace'), false);
  assert.equal(objects.some((o) => o.metadata?.annotations?.['helm.sh/hook']), false);
  const deployment = objects.find((o) => o.kind === 'Deployment');
  assert.equal(deployment.spec.replicas, 1);
  assert.equal(deployment.spec.strategy.type, 'Recreate');
  assert.equal(deployment.spec.template.spec.hostname, 'acceptance-node-agent');
  const container = deployment.spec.template.spec.containers[0];
  assert.match(container.image, /@sha256:[a-f0-9]{64}$/);
  assert.equal(container.readinessProbe.tcpSocket, undefined);
  assert.match(container.readinessProbe.exec.command[2], /\/api\/node-agent\/ready/);
  assert.equal(container.env.find((e: any) => e.name === 'TASK_HANDOFF_KUBERNETES_RUNTIME_ENABLED').value, '0');
  assert.equal(container.volumeMounts.find((mount: any) => mount.name === 'acceptance').readOnly, true);
  const acceptance = deployment.spec.template.spec.volumes.find((volume: any) => volume.name === 'acceptance').secret;
  assert.equal(acceptance.secretName, 'acceptance-node-agent-acceptance');
  assert.equal(acceptance.optional, true);
  assert.equal(objects.some((object) => object.kind === 'Secret' && object.metadata.name === acceptance.secretName), false);
  assert.equal(objects.find((o) => o.kind === 'PersistentVolumeClaim').spec.accessModes[0], 'ReadWriteOncePod');
  const workloadSA = objects.find((o) => o.kind === 'ServiceAccount' && o.metadata.namespace === 'taskhandoff-workloads');
  assert.equal(workloadSA.automountServiceAccountToken, false);
  for (const o of objects.filter((o) => o.kind === 'PersistentVolumeClaim' || o.kind === 'ConfigMap' || o.metadata?.namespace === 'taskhandoff-workloads' && ['ServiceAccount', 'NetworkPolicy'].includes(o.kind))) {
    assert.equal(o.metadata.annotations['helm.sh/resource-policy'], 'keep');
  }
  const roles = objects.filter((o) => o.kind === 'Role');
  assert.equal(roles.length, 2);
  for (const role of roles) for (const rule of role.rules) {
    assert.equal(rule.resources.includes('*'), false);
    assert.equal(rule.verbs.includes('*'), false);
    assert.equal(rule.resources.includes('replicasets'), false);
    if (rule.resources.includes('pods')) assert.ok(rule.verbs.every((v: string) => ['get', 'list', 'watch'].includes(v)));
  }
  const system = roles.find((o) => !o.metadata.namespace);
  assert.deepEqual(JSON.parse(JSON.stringify(system.rules)), [{ apiGroups: [''], resources: ['pods'], verbs: ['get'] }]);
  assert.doesNotMatch(JSON.stringify(objects), /joinToken|bindingToken|registrationToken|kubeconfig|cluster-admin/);
  assert.deepEqual(objects, render());
});
test('Chart validates namespaces, immutable image, positive quantities and existing claim without creating a second PVC', () => {
  for (const extra of [['--set-string', 'image.digest=latest'], ['--set-string', 'workloadNamespace=system'], ['--set-string', 'resources.requests.cpu=invalid'], ['--set-string', 'agentStorage.capacity=0Gi']]) {
    assert.notEqual(spawnSync(helm, ['template', 'acceptance', chart, '--namespace', 'system', ...inputs, ...extra], { encoding: 'utf8' }).status, 0);
  }
  const objects = render(['--set-string', 'agentStorage.existingClaim=original', '--set-string', 'resources.requests.cpu=0.5']);
  assert.equal(objects.some((o) => o.kind === 'PersistentVolumeClaim'), false);
  assert.equal(objects.find((o) => o.kind === 'Deployment').spec.template.spec.volumes.find((v: any) => v.name === 'data').persistentVolumeClaim.claimName, 'original');
});

test('a dual-architecture Chart lets the scheduler select a worker and retains explicit pins', () => {
  const imagePlatforms = ['--set', 'imageArchitectures={amd64,arm64}'];
  const auto = render(imagePlatforms);
  const podSpec = auto.find((o) => o.kind === 'Deployment').spec.template.spec;
  assert.equal(podSpec.nodeSelector['kubernetes.io/arch'], undefined);
  const requirements = podSpec.affinity.nodeAffinity.requiredDuringSchedulingIgnoredDuringExecution.nodeSelectorTerms[0].matchExpressions;
  assert.deepEqual(JSON.parse(JSON.stringify(requirements)),
    [{ key: 'kubernetes.io/arch', operator: 'In', values: ['amd64', 'arm64'] }]);
  assert.equal(JSON.parse(auto.find((o) => o.kind === 'ConfigMap').data['profile.json']).architecture, undefined);
  for (const architecture of ['amd64', 'arm64']) {
    const pinned = render([...imagePlatforms, '--set-string', `architecture=${architecture}`]);
    assert.equal(pinned.find((o) => o.kind === 'Deployment').spec.template.spec.nodeSelector['kubernetes.io/arch'], architecture);
    assert.equal(JSON.parse(pinned.find((o) => o.kind === 'ConfigMap').data['profile.json']).architecture, architecture);
  }
  assert.notEqual(spawnSync(helm, ['template', 'acceptance', chart, '--namespace', 'system', ...inputs, '--set', 'architecture=amd64'], { encoding: 'utf8' }).status, 0);
});

import assert from 'node:assert/strict';
import { execFile, execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import { promisify } from 'node:util';
import os from 'node:os';
import path from 'node:path';
import { NodeAgentKubernetesInstallationSchema } from '@task-handoff/protocol/control-plane';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { loadAllYaml } from '@kubernetes/client-node';

const chart = fileURLToPath(new URL('../../../charts/taskhandoff-node-agent', import.meta.url));
const helm = process.env.TASK_HANDOFF_HELM_BIN || 'helm';
const inputs = ['--set-string', `image.digest=sha256:${'a'.repeat(64)}`, '--set-string', 'storageClassName=csi.example.test'];
test('published descriptor and Chart select the same verified image without a values override', (context) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'node-agent-publisher-'));
  context.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const script = path.join(root, 'scripts/publish-node-agent-chart.sh');
  fs.mkdirSync(path.dirname(script));
  for (const name of ['publish-node-agent-chart.sh', 'validate-kubernetes-release.mjs']) {
    fs.copyFileSync(new URL(`../../../scripts/${name}`, import.meta.url), path.join(root, 'scripts', name));
  }
  fs.cpSync(chart, path.join(root, 'charts/taskhandoff-node-agent'), { recursive: true });
  fs.symlinkSync(execFileSync('which', [helm], { encoding: 'utf8' }).trim(), path.join(root, 'helm'));
  fs.writeFileSync(path.join(root, 'docker'), '#!/bin/sh\n[ "$1 $2 $3 $4" = "buildx imagetools inspect --raw" ] || exit 1\nprintf "%s" "$TEST_IMAGE_INDEX"\n', { mode: 0o755 });
  const manifests = ['amd64', 'arm64'].map((architecture, index) => ({
    platform: { os: 'linux', architecture }, digest: `sha256:${String(index).repeat(64)}`,
  }));
  const repository = 'registry.example/release/node-agent';
  const digest = `sha256:${'b'.repeat(64)}`;
  const publish = (verified: Record<string, string>) => execFileSync('bash', [script], { env: {
    ...process.env, PATH: `${root}:${process.env.PATH}`, TEST_IMAGE_INDEX: JSON.stringify({ manifests }),
    TASK_HANDOFF_VERSION: '1.2.3', TASK_HANDOFF_CHART_VERSION: '1.2.3', TASK_HANDOFF_NODE_AGENT_IMAGE_REPOSITORY: repository,
    TASK_HANDOFF_NODE_AGENT_IMAGE_DIGEST: digest, TASK_HANDOFF_CHART_OCI_REPOSITORY: 'oci://registry.example/charts',
    TASK_HANDOFF_KUBERNETES_STORAGE_CLASS: 'lint-only',
    ...verified,
  } });
  publish({ TASK_HANDOFF_VERIFIED_DIRECT_INSTALL_DIGEST: '', TASK_HANDOFF_VERIFIED_CLOUD_INSTALL_DIGEST: `sha256:${'a'.repeat(64)}` });
  const output = path.join(root, 'release/kubernetes');
  const descriptor = NodeAgentKubernetesInstallationSchema.parse(JSON.parse(fs.readFileSync(path.join(output, 'installation.json'), 'utf8')));
  assert.equal(descriptor.chart.imagePinned, true);
  assert.equal(descriptor.chart.managedDeployment, true);
  assert.equal(descriptor.chart.directInstallClaim, undefined);
  assert.equal(descriptor.chart.cloudInstallClaim, undefined);
  assert.deepEqual(descriptor.image, { repository, digest });
  const archive = path.join(output, `taskhandoff-node-agent-${descriptor.chart.version}.tgz`);
  const objects = loadAllYaml(execFileSync(helm, ['template', 'verify', archive], { encoding: 'utf8' })) as any[];
  const claim = objects.find(object => object.kind === 'PersistentVolumeClaim');
  assert.equal(Object.hasOwn(claim.spec, 'storageClassName'), false);
  assert.deepEqual(Array.from(claim.spec.accessModes), ['ReadWriteOncePod']);
  assert.deepEqual(JSON.parse(objects.find(object => object.kind === 'ConfigMap').data['profile.json']).storage, { capacity: '20Gi' });
  const container = objects.find(object => object.kind === 'Deployment').spec.template.spec.containers[0];
  assert.equal(container.image, `${repository}@${digest}`);
  for (const mode of ['direct', 'cloud']) {
    publish({ TASK_HANDOFF_VERIFIED_DIRECT_INSTALL_DIGEST: mode === 'direct' ? digest : '', TASK_HANDOFF_VERIFIED_CLOUD_INSTALL_DIGEST: mode === 'cloud' ? digest : '' });
    const current = NodeAgentKubernetesInstallationSchema.parse(JSON.parse(fs.readFileSync(path.join(output, 'installation.json'), 'utf8')));
    assert.equal(current.chart.cloudInstallClaim, mode === 'cloud' ? true : undefined);
    assert.equal(current.chart.directInstallClaim, mode === 'direct' ? true : undefined);
  }
});
function render(extra: string[] = []) {
  return loadAllYaml(execFileSync(helm, ['template', 'acceptance', chart, '--namespace', 'system', ...inputs, ...extra], { encoding: 'utf8' })) as any[];
}
const workload = 'taskhandoff-workloads';
test('cloud install renders only its origin and public ID, never a second enrollment target or inline secret', () => {
  const cloud = ['--set-string', 'cloudInstall.origin=https://cloud.example.test'];
  const env = (extra: string[]) => render([...cloud, ...extra]).find(item => item.kind === 'Deployment').spec.template.spec.containers[0].env
    .filter((entry: { name: string }) => entry.name.includes('NODE_INSTALL_')).map(({ name, value }: { name: string; value: string }) => [name, value]);
  const expected = [['TASK_HANDOFF_CLOUD_NODE_INSTALL_ORIGIN', 'https://cloud.example.test']];
  assert.deepEqual(env([]), expected);
  assert.deepEqual(env(['--set-string', 'cloudInstall.installId=install_one']), [...expected, ['TASK_HANDOFF_NODE_INSTALL_ID', 'install_one']]);
  for (const invalid of ['directInstall.origin=https://control.test', 'cloudInstall.bindingToken=bad', 'cloudInstall.origin=http://host',
    'cloudInstall.origin=https://user@host', 'cloudInstall.installId=bad/id']) {
    const result = spawnSync(helm, ['template', 'acceptance', chart, ...inputs, ...cloud, '--set-string', invalid]);
    assert.notEqual(result.status, 0, invalid);
  }
});
test('direct install supports origin-only GitOps, public overrides and removal without changing profile or storage', () => {
  const select = (extra: string[]) => {
    const resources = render(extra);
    const container = resources.find(resource => resource.kind === 'Deployment').spec.template.spec.containers[0];
    return { env: container.env.filter((item: { name: string }) => item.name.startsWith('TASK_HANDOFF_NODE_INSTALL_')),
      profile: resources.find(resource => resource.kind === 'ConfigMap').data, claim: resources.find(resource => resource.kind === 'PersistentVolumeClaim') };
  };
  const original = select([]);
  assert.deepEqual(original.env, []);
  const origin = ['--set-string', 'directInstall.origin=https://control.example.test:9443'];
  const waiting = select(origin);
  assert.deepEqual(JSON.parse(JSON.stringify(waiting.env)), [{ name: 'TASK_HANDOFF_NODE_INSTALL_ORIGIN', value: 'https://control.example.test:9443' }]);
  for (const installId of ['install_one', 'install_two']) {
    const updated = select([...origin, '--set-string', `directInstall.installId=${installId}`]);
    assert.deepEqual(updated.env[0], waiting.env[0]);
    assert.equal(updated.env[1].name, 'TASK_HANDOFF_NODE_INSTALL_ID');
    assert.equal(updated.env[1].value, installId);
    assert.deepEqual(updated.profile, original.profile);
    assert.deepEqual(updated.claim, original.claim);
  }
  for (const invalid of ['origin=http://host', 'origin=https://user@host', 'origin=https://host/path', 'secret=value', 'installId=bad/id']) {
    const result = spawnSync(helm, ['template', 'acceptance', chart, ...inputs, ...origin, '--set-string', `directInstall.${invalid}`]);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr.toString(), /directInstall/);
  }
});
const reservation = { apiVersion: 'v1', kind: 'Namespace', status: { phase: 'Active' }, metadata: { name: workload,
  annotations: { 'taskhandoff.com/workload-owner': 'system/acceptance' }, labels: { 'pod-security.kubernetes.io/enforce': 'baseline' } } };
async function renderAgainstApi(objects: Record<string, unknown>, extra: string[] = []) {
  const resources: Record<string, string[]> = { v1: ['Namespace', 'Pod', 'PersistentVolumeClaim', 'ConfigMap', 'Service', 'Secret'],
    'apps/v1': ['Deployment', 'DaemonSet', 'StatefulSet'], 'batch/v1': ['CronJob', 'Job'], 'rbac.authorization.k8s.io/v1': ['RoleBinding'] };
  const server = http.createServer((request, response) => {
    assert.equal(request.method, 'GET');
    const pathname = request.url!.split('?')[0];
    const version = pathname.replace(/^\/apis?\//, '');
    const key = pathname.split('/').at(-1)!;
    response.setHeader('content-type', 'application/json');
    if (resources[version]) return response.end(JSON.stringify({ groupVersion: version, resources: resources[version].map(kind => ({
      name: `${kind.toLowerCase()}s`, kind, namespaced: kind !== 'Namespace',
    })) }));
    const result = objects[pathname];
    if (result === 403) {
      response.statusCode = 403;
      return response.end(JSON.stringify({ kind: 'Status', apiVersion: 'v1', status: 'Failure', reason: 'Forbidden', message: 'Forbidden', code: 403 }));
    }
    if (result) return response.end(JSON.stringify(result));
    const kind = Object.values(resources).flat().find(name => `${name.toLowerCase()}s` === key);
    if (kind) return response.end(JSON.stringify({ apiVersion: 'v1', kind: `${kind}List`, items: [] }));
    response.statusCode = 404;
    response.end(JSON.stringify({ kind: 'Status', apiVersion: 'v1', reason: 'NotFound', code: 404 }));
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const address = server.address();
    assert.ok(address && typeof address !== 'string');
    const { stdout } = await promisify(execFile)(helm, ['template', 'acceptance', chart, '--namespace', 'system',
      '--dry-run=server', '--kube-apiserver', `http://127.0.0.1:${address.port}`, ...inputs, ...extra],
    { env: { ...process.env, KUBECONFIG: '/dev/null' }, timeout: 10000 });
    return loadAllYaml(stdout) as any[];
  } finally { server.close(); }
}
const external = ['--set-string', `workloadNamespace=${workload}`];
const namespacePath = `/api/v1/namespaces/${workload}`;
const agent = 'acceptance-node-agent';
const systemPath = '/api/v1/namespaces/system';
const configPath = `${systemPath}/configmaps/${agent}-profile`;
const claimPath = `${systemPath}/persistentvolumeclaims/${agent}`;
const helmOwner = { labels: { 'app.kubernetes.io/managed-by': 'Helm' },
  annotations: { 'meta.helm.sh/release-name': 'acceptance', 'meta.helm.sh/release-namespace': 'system' } };
const retainedClaim = { apiVersion: 'v1', kind: 'PersistentVolumeClaim', metadata: { ...helmOwner, uid: 'original-claim', name: agent },
  spec: { accessModes: ['ReadWriteOncePod'], storageClassName: 'csi.example.test' } };
function runtimePolicy(objects: any[]) {
  const pod = objects.find(object => object.kind === 'Deployment').spec.template.spec;
  const env = Object.fromEntries(pod.containers[0].env.map((entry: any) => [entry.name, entry.value]));
  return { enabled: env.TASK_HANDOFF_KUBERNETES_RUNTIME_ENABLED, mode: env.TASK_HANDOFF_KUBERNETES_ADMISSION_MODE };
}
test('standard installs request self-checks without attestation mounts and preserve maintenance and signed policy on recovery', async () => {
  const fresh = await renderAgainstApi({ [namespacePath]: reservation }, external);
  assert.deepEqual(runtimePolicy(fresh), { enabled: '1', mode: 'standard' });
  const pod = fresh.find(object => object.kind === 'Deployment').spec.template.spec;
  assert.equal(pod.volumes.some((volume: any) => ['acceptance', 'admission'].includes(volume.name)), false);
  assert.equal(pod.containers[0].volumeMounts.some((mount: any) => ['acceptance', 'admission'].includes(mount.name)), false);
  const snapshot = (objects: any[]) => {
    const config = objects.find(object => object.kind === 'ConfigMap');
    return { [namespacePath]: reservation, [claimPath]: retainedClaim, [configPath]: { ...config,
      metadata: { ...config.metadata, ...helmOwner, annotations: { ...config.metadata.annotations, ...helmOwner.annotations } } } };
  };
  const maintenance = await renderAgainstApi(snapshot(fresh), [...external, '--is-upgrade', '--set', 'enabled=false']);
  const strict = await renderAgainstApi(snapshot(fresh), [...external, '--is-upgrade', '--set', 'admissionMode=signed']);
  const legacy = snapshot(fresh);
  delete legacy[configPath].metadata.annotations['taskhandoff.com/runtime-policy'];
  for (const args of [external, [...external, '--is-upgrade']]) {
    assert.deepEqual(runtimePolicy(await renderAgainstApi(snapshot(maintenance), args)), { enabled: '0', mode: 'standard' });
    assert.deepEqual(runtimePolicy(await renderAgainstApi(snapshot(strict), args)), { enabled: '1', mode: 'signed' });
    assert.deepEqual(runtimePolicy(await renderAgainstApi(legacy, args)), { enabled: '0', mode: 'signed' });
  }
  assert.deepEqual(runtimePolicy(await renderAgainstApi(legacy, [...external, '--set', 'enabled=true,admissionMode=standard'])),
    { enabled: '1', mode: 'standard' });
  legacy[configPath].metadata.annotations['taskhandoff.com/runtime-policy'] = '{"enabled":"false","mode":"standard"}';
  await assert.rejects(renderAgainstApi(legacy, external), /Invalid retained runtime policy/);
  assert.notEqual(spawnSync(helm, ['template', 'acceptance', chart, ...inputs, '--set', 'admissionMode=unknown']).status, 0);
});
test('recovery never guesses a missing claim binding from a matching Deployment or same-name PVC', async () => {
  const objects = await renderAgainstApi({ [namespacePath]: reservation }, external);
  const config = objects.find(object => object.kind === 'ConfigMap');
  const retained = { [namespacePath]: reservation, [claimPath]: retainedClaim,
    [configPath]: { ...config, metadata: { ...helmOwner, name: config.metadata.name } } };
  const deployment = { apiVersion: 'apps/v1', kind: 'Deployment', metadata: { ...helmOwner, name: agent },
    spec: { template: { spec: { volumes: [{ name: 'data', persistentVolumeClaim: { claimName: agent } }] } } } };
  await assert.rejects(renderAgainstApi(retained, external), /original Agent claim/);
  await assert.rejects(renderAgainstApi({ ...retained, [`/apis/apps/v1/namespaces/system/deployments/${agent}`]: deployment },
    [...external, '--is-upgrade']), /original Agent claim/);
});
test('upgrade and same-release reinstall preserve retained resources and reject implicit migration before writes', async () => {
  const reinstall = await renderAgainstApi({ [namespacePath]: reservation }, external);
  const config = reinstall.find(object => object.kind === 'ConfigMap');
  const snapshot = { [namespacePath]: reservation, [claimPath]: retainedClaim, [configPath]: { ...config, metadata: { ...config.metadata, ...helmOwner,
    annotations: { ...config.metadata.annotations, ...helmOwner.annotations } } } };
  assert.equal(snapshot[configPath].metadata.annotations['taskhandoff.com/agent-claim'], agent);
  const upgrade = [...external, '--is-upgrade'];
  assert.deepEqual(await renderAgainstApi(snapshot, upgrade), reinstall);
  assert.deepEqual(await renderAgainstApi(snapshot, external), reinstall);
  await assert.rejects(renderAgainstApi({ [namespacePath]: reservation }, upgrade), /live retained profile/);
  await assert.rejects(renderAgainstApi(snapshot, ['--is-upgrade']), /original namespace/);
  await assert.rejects(renderAgainstApi(snapshot, [...upgrade, '--set-string', 'storageClassName=other']), /original storage/);
  await assert.rejects(renderAgainstApi(snapshot, [...upgrade, '--set-string', 'agentStorage.existingClaim=replacement']), /original Agent claim/);
  await assert.rejects(renderAgainstApi({ ...snapshot, [claimPath]: undefined }, external), /original Agent claim/);
  await assert.rejects(renderAgainstApi({ ...snapshot, [claimPath]: { ...retainedClaim, metadata: { name: agent } } }, external), /Cannot adopt/);
  await assert.rejects(renderAgainstApi({ ...snapshot, [claimPath]: { ...retainedClaim, spec: { ...retainedClaim.spec, accessModes: ['ReadWriteOnce'] } } }, external), /ReadWriteOncePod/);
});
test('dedicated namespaces distinguish long or ambiguous owners and reject foreign Helm metadata', async () => {
  const unique = new Set<string>();
  for (const [system, release] of [['one-two', 'three'], ['one', 'two-three'], ['one', 'three'], ['one', 'four'],
    ['a'.repeat(63), 'b'.repeat(53)], ['a'.repeat(63), 'b'.repeat(52) + 'c']]) {
    const objects = loadAllYaml(execFileSync(helm, ['template', release, chart, '--namespace', system, ...inputs], { encoding: 'utf8' })) as any[];
    const { metadata } = objects.find(object => object.kind === 'Namespace');
    assert.match(metadata.name, /^[a-z0-9-]{1,63}$/);
    assert.equal(metadata.annotations['taskhandoff.com/workload-owner'], `${system}/${release}`);
    assert.equal(metadata.labels['pod-security.kubernetes.io/enforce'], 'baseline');
    assert.equal(JSON.parse(objects.find(object => object.kind === 'ConfigMap').data['profile.json']).namespace, metadata.name);
    assert.ok(objects.filter(object => object.metadata.namespace).every(object => object.metadata.namespace === metadata.name));
    unique.add(metadata.name);
  }
  assert.equal(unique.size, 6);
  const rendered = render();
  const namespace = rendered.find(object => object.kind === 'Namespace');
  const key = `/api/v1/namespaces/${namespace.metadata.name}`;
  namespace.status = { phase: 'Active' };
  await assert.rejects(renderAgainstApi({ [key]: namespace }), /missing profile/);
  const config = rendered.find(object => object.kind === 'ConfigMap');
  config.metadata.labels = helmOwner.labels;
  Object.assign(config.metadata.annotations, helmOwner.annotations);
  const live = { [key]: namespace, [configPath]: config, [claimPath]: retainedClaim };
  assert.deepEqual(await renderAgainstApi(live), render());
  assert.deepEqual(await renderAgainstApi(live, ['--is-upgrade']), render());
  const binding = rendered.find(object => object.kind === 'RoleBinding' && object.metadata.namespace);
  const bindingsPath = `/apis/rbac.authorization.k8s.io/v1/namespaces/${namespace.metadata.name}/rolebindings`;
  const bindings = { apiVersion: 'rbac.authorization.k8s.io/v1', kind: 'RoleBindingList', items: [binding] };
  assert.deepEqual(await renderAgainstApi({ ...live, [bindingsPath]: bindings }, ['--is-upgrade']), render());
  binding.subjects[0].namespace = 'other';
  await assert.rejects(renderAgainstApi({ ...live, [bindingsPath]: bindings }, ['--is-upgrade']), /Unexpected access/);
  namespace.metadata.annotations['meta.helm.sh/release-namespace'] = 'other';
  await assert.rejects(renderAgainstApi({ [key]: namespace }), /Cannot adopt/);
});
test('external authorization is read-only and fails before emitting any manifest when unverifiable or shared', async () => {
  const offline = spawnSync(helm, ['template', 'acceptance', chart, ...inputs, ...external], { encoding: 'utf8' });
  assert.notEqual(offline.status, 0);
  assert.equal(offline.stdout.trim(), '');
  for (const [objects, expected] of [
    [{}, /live, administrator-reserved/], [{ [namespacePath]: 403 }, /forbidden/i],
    [{ [namespacePath]: { ...reservation, metadata: { ...reservation.metadata, annotations: {} } } }, /reserved exclusively/],
    [{ [namespacePath]: { ...reservation, metadata: { ...reservation.metadata, labels: { 'pod-security.kubernetes.io/enforce': 'restricted' } } } }, /baseline/],
    [{ [namespacePath]: reservation, [`${namespacePath}/pods`]: 403 }, /forbidden/i],
    [{ [namespacePath]: reservation, [`${namespacePath}/pods`]: { apiVersion: 'v1', kind: 'PodList', items: [{ metadata: {}, spec: { serviceAccountName: 'default' } }] } }, /Shared workload/],
    [{ [namespacePath]: reservation, [`/apis/rbac.authorization.k8s.io/v1/namespaces/${workload}/rolebindings`]: {
      apiVersion: 'rbac.authorization.k8s.io/v1', kind: 'RoleBindingList', items: [{ metadata: { name: 'foreign' } }] } }, /Unexpected access/],
  ] as const) {
    await assert.rejects(renderAgainstApi(objects, external), (error: Error & { stdout: string }) => {
      assert.equal(error.stdout.trim(), '');
      assert.match(error.message, expected);
      return true;
    });
  }
});
test('Chart renders a single persistent Agent with minimal workload permissions and retained recovery resources', () => {
  execFileSync(helm, ['lint', chart, ...inputs], { stdio: 'pipe' });
  const options = ['--set', 'enabled=false,admissionMode=signed'];
  const objects = render(options);
  const workloadName = objects.find(object => object.kind === 'Namespace').metadata.name;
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
  assert.equal(container.volumeMounts.find((mount: any) => mount.name === 'admission').readOnly, true);
  assert.match(container.env.find((entry: any) => entry.name === 'TASK_HANDOFF_KUBERNETES_POLICY_SHA256').value, /^[a-f0-9]{64}$/);
  const sources = deployment.spec.template.spec.volumes.find((volume: any) => volume.name === 'admission').projected.sources;
  assert.deepEqual(Array.from(sources, (source: any) => source.secret.name), ['acceptance-node-agent-authority', 'acceptance-node-agent-evidence']);
  assert.ok(sources.every((source: any) => source.secret.optional));
  const acceptance = deployment.spec.template.spec.volumes.find((volume: any) => volume.name === 'acceptance').secret;
  assert.equal(acceptance.secretName, 'acceptance-node-agent-acceptance');
  assert.equal(acceptance.optional, true);
  assert.equal(objects.some((object) => object.kind === 'Secret' && object.metadata.name === acceptance.secretName), false);
  assert.equal(objects.find((o) => o.kind === 'PersistentVolumeClaim').spec.accessModes[0], 'ReadWriteOncePod');
  const workloadSA = objects.find((o) => o.kind === 'ServiceAccount' && o.metadata.namespace === workloadName);
  assert.equal(workloadSA.automountServiceAccountToken, false);
  for (const o of objects.filter((o) => ['Namespace', 'PersistentVolumeClaim', 'ConfigMap'].includes(o.kind) || o.metadata?.namespace === workloadName && ['ServiceAccount', 'NetworkPolicy'].includes(o.kind))) {
    assert.equal(o.metadata.annotations['helm.sh/resource-policy'], 'keep');
    assert.equal(o.metadata.annotations['argocd.argoproj.io/sync-options'], 'Prune=false,Delete=false');
    assert.equal(o.metadata.annotations['kustomize.toolkit.fluxcd.io/prune'], 'disabled');
  }
  const roles = objects.filter((o) => o.kind === 'Role');
  assert.equal(roles.length, 2);
  for (const role of roles) for (const rule of role.rules) {
    assert.equal(rule.resources.includes('*'), false);
    assert.equal(rule.resources.includes('namespaces'), false);
    assert.equal(rule.verbs.includes('*'), false);
    assert.equal(rule.resources.includes('replicasets'), false);
    if (rule.resources.includes('pods')) assert.ok(rule.verbs.every((v: string) => ['get', 'list', 'watch'].includes(v)));
  }
  const system = roles.find((o) => !o.metadata.namespace);
  assert.deepEqual(JSON.parse(JSON.stringify(system.rules)), [{ apiGroups: [''], resources: ['pods'], verbs: ['get'] },
    { apiGroups: [''], resources: ['persistentvolumeclaims'], resourceNames: ['acceptance-node-agent'], verbs: ['get'] }]);
  assert.doesNotMatch(JSON.stringify(objects), /joinToken|bindingToken|registrationToken|kubeconfig|cluster-admin/);
  assert.deepEqual(objects, render(options));
});
test('Chart validates namespaces, immutable image, positive quantities and existing claim without creating a second PVC', async () => {
  for (const extra of [['--set-string', 'image.digest=latest'], ['--set-string', 'workloadNamespace=system'], ['--set-string', 'resources.requests.cpu=invalid'], ['--set-string', 'agentStorage.capacity=0Gi']]) {
    assert.notEqual(spawnSync(helm, ['template', 'acceptance', chart, '--namespace', 'system', ...inputs, ...extra], { encoding: 'utf8' }).status, 0);
  }
  const overrides = ['--set-string', 'agentStorage.existingClaim=original', '--set-string', 'resources.requests.cpu=0.5'];
  const path = `${systemPath}/persistentvolumeclaims/original`;
  await assert.rejects(renderAgainstApi({}, overrides), /live PVC/);
  await assert.rejects(renderAgainstApi({ [path]: retainedClaim }, overrides), /exclusively reserved/);
  const objects = await renderAgainstApi({ [path]: { ...retainedClaim, metadata: { name: 'original',
    annotations: { 'taskhandoff.com/agent-owner': 'system/acceptance' } } } }, overrides);
  assert.equal(objects.some((o) => o.kind === 'PersistentVolumeClaim'), false);
  assert.deepEqual(runtimePolicy(objects), { enabled: '0', mode: 'signed' });
  assert.deepEqual(Array.from(objects.find(object => object.kind === 'Role' && !object.metadata.namespace).rules[1].resourceNames), ['original']);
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

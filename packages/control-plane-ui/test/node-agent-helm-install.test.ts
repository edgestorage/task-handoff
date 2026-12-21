import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createHelmInstallSettings, nodeAgentHelmCommand, nodeAgentHelmInstall, nodeAgentHelmValues, nodeAgentKubernetesConnectCommand } from '../src/apps/control-plane/settings/nodeAgentHelmInstall.ts';
import { NodeAgentKubernetesInstallationSchema } from '@task-handoff/protocol/control-plane';
const release = { chart: { reference: 'oci://registry.example/charts/taskhandoff-node-agent', version: '1.2.3' },
  image: { repository: 'registry.example/node-agent', digest: `sha256:${'a'.repeat(64)}` }, architectures: ['arm64' as const] };
const settings = { release: 'test-agent', namespace: 'system', workloadNamespace: 'workloads', storageClassName: 'rwop' };
test('cloud install is independently gated and contains only the canonical target and public ID', () => {
  const chart = { ...release.chart, managedDeployment: true, imagePinned: true, cloudInstallClaim: true };
  const current = NodeAgentKubernetesInstallationSchema.parse({ ...release, chart });
  const target = { mode: 'cloud' as const, origin: 'https://cloud.example.test/', installId: 'install_cloud', bindingToken: 'never-copy' };
  const install = nodeAgentHelmInstall(current, settings, target)!;
  const values = JSON.parse(install.values);
  assert.deepEqual(values.cloudInstall, { origin: 'https://cloud.example.test', installId: 'install_cloud' });
  assert.equal(values.directInstall, undefined);
  assert.equal(Object.hasOwn(values, 'enabled'), false);
  assert.doesNotMatch(install.command, /never-copy|token|credential|secret|kubectl|exec/i);
  assert.equal(nodeAgentHelmInstall(current, settings, { ...target, mode: 'direct' }), undefined);
  for (const key of ['managedDeployment', 'imagePinned', 'cloudInstallClaim']) {
    assert.equal(nodeAgentHelmInstall({ ...current, chart: { ...chart, [key]: undefined, directInstallClaim: true } }, settings, target), undefined);
  }
  assert.equal(nodeAgentHelmInstall(current, settings, { ...target, origin: 'https://user@host' }), undefined);
});
test('direct install only projects the public target for explicitly supported pinned assets', () => {
  const current = { ...release, chart: { ...release.chart, managedDeployment: true, imagePinned: true, directInstallClaim: true } };
  const target = { origin: 'https://control.example.test/', installId: 'install_one', secret: 'must-not-escape' };
  const install = nodeAgentHelmInstall(current, settings, target)!;
  assert.deepEqual(JSON.parse(install.values).directInstall, { origin: 'https://control.example.test', installId: target.installId });
  assert.doesNotMatch(JSON.stringify(install), /must-not-escape|token|secret|exec |port-forward/i);
  assert.match(install.logs, /--namespace 'system' logs deployment\/'test-agent-node-agent' -c node-agent/);
  assert.equal(nodeAgentHelmInstall(release, settings, target), undefined);
  for (const key of ['managedDeployment', 'imagePinned', 'directInstallClaim']) {
    assert.equal(nodeAgentHelmInstall({ ...current, chart: { ...current.chart, [key]: false } }, settings, target), undefined);
  }
  for (const origin of ['http://host', 'https://user@host', 'https://host/path', 'https://host?token=oops']) {
    assert.equal(nodeAgentHelmInstall(current, settings, { ...target, origin }), undefined);
  }
  assert.equal(nodeAgentHelmInstall(current, settings, { ...target, installId: 'bad\nID' }), undefined);
});
test('managed deployments require no overrides and still support stdin enrollment; older assets keep their safeguards', () => {
  const defaults = createHelmInstallSettings();
  const current = NodeAgentKubernetesInstallationSchema.parse({ ...release, architectures: ['amd64', 'arm64'],
    chart: { ...release.chart, imagePinned: true, managedDeployment: true } });
  const install = nodeAgentHelmInstall(current, defaults)!;
  assert.deepEqual(JSON.parse(install.values), {});
  assert.match(install.command, /^helm upgrade --install .* --wait --values -/);
  assert.doesNotMatch(install.command, /kubectl|--kube-context|storageClassName|workloadNamespace/);
  assert.match(nodeAgentKubernetesConnectCommand(defaults, { cloud: true }), /--binding-token-stdin/);
  assert.deepEqual(JSON.parse(nodeAgentHelmValues(current, settings)), { workloadNamespace: 'workloads', storageClassName: 'rwop' });
  for (const field of ['workloadNamespace', 'storageClassName', 'release', 'namespace']) {
    assert.equal(nodeAgentHelmInstall(current, { ...defaults, [field]: 'invalid/$()' }), undefined);
  }
  for (const managedDeployment of [undefined, false]) {
    const older = { ...current, chart: { ...current.chart, managedDeployment } };
    assert.equal(nodeAgentHelmInstall(older, defaults), undefined);
    assert.match(nodeAgentHelmCommand(older, { ...defaults, storageClassName: 'rwop' }), /get namespace 'taskhandoff-workloads'/);
  }
});
test('version-pinned values contain no enrollment code and future release fields sanitize', () => {
  const parsed = NodeAgentKubernetesInstallationSchema.parse({ ...release, future: true, architectures: ["future-arch", "arm64"] });
  assert.deepEqual(parsed.architectures, ["arm64"]);
  assert.equal('future' in parsed, false);
  assert.deepEqual(JSON.parse(nodeAgentHelmValues(parsed, settings)).image, release.image);
  assert.equal(JSON.parse(nodeAgentHelmValues(parsed, settings)).enabled, false);
  const command = nodeAgentHelmCommand(parsed, settings);
  assert.match(command, /--version '1.2.3'/);
  assert.doesNotMatch(command, /latest|atomic|token|kubeconfig/);
  assert.equal(nodeAgentHelmValues(parsed, { ...settings, namespace: 'workloads' }), '');
  assert.equal(nodeAgentHelmCommand(parsed, { ...settings, release: 'x;touch file' }), '');
  assert.equal(JSON.parse(nodeAgentHelmValues(parsed, settings)).architecture, 'arm64');
});
test('the verified multi-architecture release generates values without an architecture pin', () => {
  const multi = NodeAgentKubernetesInstallationSchema.parse({ ...release, architectures: ['amd64', 'arm64'] });
  const values = JSON.parse(nodeAgentHelmValues(multi, settings));
  assert.equal(values.architecture, undefined);
  assert.deepEqual(values.image, release.image);
});
test('only a Chart with a declared embedded image can omit the image override', () => {
  const current = NodeAgentKubernetesInstallationSchema.parse({ ...release, architectures: ['amd64', 'arm64'],
    chart: { ...release.chart, imagePinned: true, future: true } });
  assert.equal('future' in current.chart, false);
  const values = nodeAgentHelmValues(current, settings);
  assert.deepEqual(JSON.parse(values), { enabled: false, workloadNamespace: 'workloads', storageClassName: 'rwop' });
  const command = nodeAgentHelmCommand(current, settings);
  assert.ok(command.includes(`<<'TASKHANDOFF_HELM_VALUES'\n${values}TASKHANDOFF_HELM_VALUES`));
  assert.match(command, /--version '1\.2\.3'.* --wait --values -/);
  assert.doesNotMatch(command, /sha256:|--atomic|--reuse-values|--reset-values/);
  const unpinned = { ...current, chart: { ...current.chart, imagePinned: false } };
  assert.deepEqual(JSON.parse(nodeAgentHelmValues(unpinned, settings)).image, release.image);
  assert.equal(JSON.parse(nodeAgentHelmValues({ ...current, architectures: ['arm64'] }, settings)).architecture, 'arm64');
  for (const chart of [{ ...release.chart, version: 'latest' }, { ...release.chart, imagePinned: 'true' }]) {
    assert.equal(NodeAgentKubernetesInstallationSchema.safeParse({ ...release, chart }).success, false);
  }
});
test('the install script waits in the selected context with exactly the downloaded values and preserves namespace checks', (context) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'th-helm-install-'));
  context.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, 'kubectl'), `#!/bin/sh
case "$1" in
  config) printf '%s' 'test context' ;;
  --context) [ "$2" = 'test context' ] && [ "$3" = get ] || exit 2; printf '%s' "workloads/$POLICY" ;;
  *) exit 2 ;;
esac\n`, { mode: 0o755 });
  fs.writeFileSync(path.join(dir, 'helm'), '#!/bin/sh\nprintf "%s\\n" "$@" > args\ncat > values\nexit "$HELM_EXIT"\n', { mode: 0o755 });
  const install = nodeAgentHelmInstall(release, { ...settings, existingClaim: 'kept-volume' });
  assert.ok(install);
  assert.equal(install.claim, 'kept-volume');
  assert.equal(nodeAgentHelmInstall(release, settings)?.claim, 'test-agent-node-agent');
  assert.equal(nodeAgentHelmInstall(release, { ...settings, storageClassName: '' }), undefined);
  for (const shell of ['bash', 'zsh'].filter(name => spawnSync(name, ['-c', ':']).status === 0)) {
    const run = (policy: string, exit = '0') => spawnSync(shell, ['-c', install.command], { cwd: dir,
      env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, POLICY: policy, HELM_EXIT: exit } });
    assert.equal(run('restricted').status, 1);
    assert.equal(fs.existsSync(path.join(dir, 'args')), false);
    assert.equal(run('baseline', '7').status, 7);
    assert.equal(run('baseline').status, 0);
    assert.deepEqual(fs.readFileSync(path.join(dir, 'args'), 'utf8').trim().split('\n'), [
      'upgrade', '--install', settings.release, release.chart.reference, '--version', release.chart.version,
      '--namespace', settings.namespace, '--kube-context', 'test context', '--create-namespace', '--wait', '--values', '-',
    ]);
    assert.equal(fs.readFileSync(path.join(dir, 'values'), 'utf8'), install.values);
    fs.unlinkSync(path.join(dir, 'args'));
  }
});
test('terminal/stdin enrollment keeps a shell-hostile code outside kubectl exec argv', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'th-helm-command-'));
  try {
    fs.writeFileSync(path.join(dir, 'kubectl'), '#!/bin/sh\nprintf "%s\\n" "$@" > "$ARGV_FILE"\ncat > "$STDIN_FILE"\n', { mode: 0o755 });
    const command = nodeAgentKubernetesConnectCommand(settings, { controlPlaneUrl: "https://cp.example/?x='$(touch bad)" });
    const token = "secret'$(touch injected) `echo bad`";
    const shells = ['bash', 'zsh'].filter((shell) => spawnSync(shell, ['-c', ':']).status === 0);
    assert.ok(shells.includes('bash'));
    for (const shell of shells) {
      const argvFile = path.join(dir, `${shell}-argv`);
      const stdinFile = path.join(dir, `${shell}-stdin`);
      const options = { cwd: dir, env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, ARGV_FILE: argvFile, STDIN_FILE: stdinFile } };
      assert.equal(spawnSync(shell, ['-c', command], { ...options, input: '' }).status, 1);
      assert.equal(fs.existsSync(argvFile), false);
      execFileSync(shell, ['-c', command], { ...options, input: `${token}\n` });
      assert.equal(fs.readFileSync(stdinFile, 'utf8'), token + '\n');
      assert.equal(fs.readFileSync(argvFile, 'utf8').includes(token), false);
    }
    assert.equal(fs.existsSync(path.join(dir, 'injected')), false);
    assert.equal(fs.existsSync(path.join(dir, 'bad')), false);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('Helm name truncation and storage settings match the rendered deployment boundary', () => {
  const configured = { ...settings, release: 'a'.repeat(53), storageClassName: 'csi.example.test', agentCapacity: '0.5Gi', instanceCapacity: '30Gi' };
  const values = JSON.parse(nodeAgentHelmValues(release, configured));
  assert.equal(values.agentStorage.capacity, '0.5Gi');
  assert.equal(values.instanceStorage.capacity, '30Gi');
  assert.ok(nodeAgentKubernetesConnectCommand(configured, { controlPlaneUrl: 'https://cp.example' }).includes(`deployment/'${('a'.repeat(53) + '-node-agent').slice(0, 63)}'`));
  assert.equal(nodeAgentHelmCommand(release, { ...configured, instanceCapacity: '0Gi' }), '');
  assert.equal(nodeAgentHelmCommand(release, { ...configured, storageClassName: 'a'.repeat(64) }), '');
});

test('optional overrides preserve Chart defaults and validate existing resources and scheduling boundaries', () => {
  const defaults = JSON.parse(nodeAgentHelmValues(release, settings));
  assert.equal(defaults.agentStorage, undefined);
  assert.equal(defaults.instanceStorage, undefined);
  assert.equal(defaults.instanceResources, undefined);
  const values = JSON.parse(nodeAgentHelmValues(release, { ...settings, existingClaim: 'kept-agent', imagePullSecrets: 'private-pull, second-pull',
    nodeSelector: 'pool.example/type=dev,kubernetes.io/arch=arm64', requestCpu: '250m', limitMemory: '4Gi' }));
  assert.deepEqual(values.agentStorage, { existingClaim: 'kept-agent' });
  assert.deepEqual(values.imagePullSecrets, ['private-pull', 'second-pull']);
  assert.deepEqual(values.nodeSelector, { 'pool.example/type': 'dev', 'kubernetes.io/arch': 'arm64' });
  assert.deepEqual(values.instanceResources, { requests: { cpu: '250m' }, limits: { memory: '4Gi' } });
  for (const overrides of [{ existingClaim: '../other' }, { imagePullSecrets: "name;$(touch bad)" }, { nodeSelector: 'a/b/c=value' },
    { nodeSelector: 'pool=one,pool=two' }, { nodeSelector: 'kubernetes.io/arch=amd64' }, { nodeSelector: 'kubernetes.io/os=windows' }, { requestCpu: '0m' }]) {
    assert.equal(nodeAgentHelmValues(release, { ...settings, ...overrides }), '');
  }
});

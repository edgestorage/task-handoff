import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { nodeAgentHelmCommand, nodeAgentHelmValues, nodeAgentKubernetesConnectCommand } from '../src/apps/control-plane/settings/nodeAgentHelmInstall.ts';
import { NodeAgentKubernetesInstallationSchema } from '@task-handoff/protocol/control-plane';
const release = { chart: { reference: 'oci://registry.example/charts/taskhandoff-node-agent', version: '1.2.3' },
  image: { repository: 'registry.example/node-agent', digest: `sha256:${'a'.repeat(64)}` }, architectures: ['arm64' as const] };
const settings = { release: 'test-agent', namespace: 'system', workloadNamespace: 'workloads', storageClassName: 'rwop' };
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

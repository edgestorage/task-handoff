import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { EventEmitter, once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { setImmediate, setTimeout } from 'node:timers/promises';
import { admissionExpiry, KubernetesAdmission } from '../src/runtimes/kubernetes/admission.ts';
import { KubernetesRuntimeAccess, kubernetesOperations } from '../src/runtimes/kubernetes/runtime-access.ts';
import { KubernetesProfileSchema } from '../src/runtimes/kubernetes/profile.ts';
import profile from './fixtures/kubernetes-profile.json' with { type: 'json' };

const sha = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
const ca = Buffer.from('cluster root');
const scope = { profile: KubernetesProfileSchema.parse(profile), pod: { namespace: 'system' },
  agentClaim: 'agent', agentClaimUid: 'claim-uid', policySha256: 'a'.repeat(64) };
const keys = generateKeyPairSync('ed25519');
const publicKeyPem = keys.publicKey.export({ type: 'spki', format: 'pem' }).toString();
const date = (time: number) => new Date(time).toISOString();
function issue(now: number, override: Record<string, unknown> = {}) {
  const common = { verifiedAt: date(now - 1000), expiresAt: date(now + 60000), systemNamespace: scope.pod.namespace,
    agentClaim: scope.agentClaim, profile: scope.profile, caSha256: sha(ca), version: 1 };
  const legacy = { ...common, reportId: 'legacy', checks: { rwop: true, sqliteLocking: true, fsync: true, networkPolicy: true,
    metadataIsolation: true, secretEncryption: true, baseline: true, rbac: true, fencing: true } };
  const isolated = { control: 'reachable', workload: 'blocked' };
  const report = { ...common, purpose: 'taskhandoff.kubernetes.admission', agentClaimUid: scope.agentClaimUid,
    policySha256: scope.policySha256, probes: { transcriptSha256: 'b'.repeat(64), storageClassName: scope.profile.storage.storageClassName,
      initialWorker: 'worker-one', recoveryWorker: 'worker-two', concurrentMount: 'rejected', recovery: 'data-verified',
      peer: isolated, api: isolated, metadata: isolated, callback: 'reachable', proxy: 'reachable', dns: 'resolved' },
    management: { baselineSha256: 'c'.repeat(64), encryptionAtRestSha256: 'd'.repeat(64), fencingSha256: 'e'.repeat(64) }, ...override };
  const evidence = Buffer.from(JSON.stringify(report));
  return { report, legacy, evidence, signature: sign(null, evidence, keys.privateKey), ca,
    authority: { version: 1, publicKeyPem, activeSha256: sha(evidence) } };
}

test('admission requires independent pin, signature, scope, effective probe controls and the transition gate together', () => {
  const now = Date.now();
  const valid = issue(now);
  const { authority, report, legacy, evidence } = valid;
  const check = (projection: Parameters<typeof admissionExpiry>[1]) => admissionExpiry(scope, projection, now);
  assert.equal(check(valid), now + 60000);
  assert.equal(check({ ...valid, legacy: { ...legacy, expiresAt: date(now + 100) } }), now + 100);
  assert.equal(admissionExpiry(scope, valid, now + 60000), 0);
  const other = generateKeyPairSync('ed25519');
  for (const invalid of [{ legacy: undefined }, { authority: undefined }, { authority: { ...authority, activeSha256: null } },
    { authority: { ...authority, activeSha256: '0'.repeat(64) } }, { authority: { ...authority, publicKeyPem: 'bad' } },
    { ca: Buffer.from('another cluster') }, { evidence: Buffer.concat([evidence, Buffer.from(' ')]) },
    { signature: sign(null, evidence, other.privateKey) }, { signature: Buffer.alloc(64) }]) {
    assert.equal(check({ ...valid, ...invalid }), 0);
  }
  for (const invalid of [{ agentClaim: 'wrong' }, { agentClaimUid: 'recreated' }, { caSha256: 'd'.repeat(64) },
    { policySha256: 'f'.repeat(64) }, { systemNamespace: 'other' }, { profile: { ...scope.profile, namespace: 'other' } },
    { verifiedAt: date(now + 1) }, { expiresAt: date(now) }, { purpose: 'other' }, { management: { ...report.management, fencingSha256: null } },
    { management: { ...report.management, encryptionAtRestSha256: null } }, { probes: { ...report.probes, recoveryWorker: 'worker-one' } },
    { probes: { ...report.probes, initialWorker: ' ' } }, { probes: { ...report.probes, recoveryWorker: 'worker-one ' } },
    { probes: { ...report.probes, metadata: { control: 'unreachable', workload: 'blocked' } } },
    { probes: { ...report.probes, api: { control: 'reachable', workload: 'reachable' } } }]) {
    assert.equal(check(issue(now, invalid)), 0);
  }
});

test('offline verification binds raw probe controls and management attachments to the independently authorized report', context => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'th-verification-'));
  context.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const trusted = path.join(root, 'trusted');
  const bundle = path.join(root, 'bundle');
  fs.mkdirSync(trusted);
  fs.mkdirSync(bundle);
  const run = () => spawnSync(process.execPath, [path.resolve(import.meta.dirname, '../../../scripts/verify-kubernetes-admission.mjs'), trusted, bundle], { encoding: 'utf8' });
  const baseline = issue(Date.now());
  const { report } = baseline;
  const control = { before: 'connected', after: 'connected', workload: 'timeout' };
  const endpoints = { peer: ['192.0.2.10:8080', '[2001:db8::10]:8080'], api: ['192.0.2.11:443'], metadata: ['192.0.2.12:80'] };
  const controls = (targets: string[]) => targets.map(endpoint => ({ ...control, endpoint }));
  const transcript = { version: 1, caSha256: sha(ca), policySha256: scope.policySha256, agentClaimUid: scope.agentClaimUid,
    systemNamespace: scope.pod.namespace, workloadNamespace: scope.profile.namespace,
    volume: { storageClassName: scope.profile.storage.storageClassName, initialWorker: 'worker-one', recoveryWorker: 'worker-two',
      claimUid: 'temporary', recoveredClaimUid: 'temporary', concurrentMount: 'rejected', recovery: 'data-verified', accessMode: 'ReadWriteOncePod' },
    network: { peer: controls(endpoints.peer), api: controls(endpoints.api), metadata: controls(endpoints.metadata),
      callback: 'reachable', proxy: 'reachable', dns: 'resolved' } };
  const management = { ...report.management };
  for (const name of ['baseline', 'encryptionAtRest', 'fencing'] as const) {
    const content = Buffer.from(`${name}-private-fixture`);
    fs.writeFileSync(path.join(trusted, `${name}.evidence`), content);
    management[`${name}Sha256`] = sha(content);
  }
  fs.writeFileSync(path.join(trusted, 'scope.json'), JSON.stringify({ ...scope, systemNamespace: scope.pod.namespace, endpoints }));
  fs.writeFileSync(path.join(trusted, 'ca.crt'), ca);
  fs.writeFileSync(path.join(trusted, 'report.json'), JSON.stringify(baseline.legacy));
  const publish = (input: typeof transcript) => {
    const bytes = Buffer.from(JSON.stringify(input));
    const signed = issue(Date.now(), { management, probes: { ...report.probes, transcriptSha256: sha(bytes) } });
    fs.writeFileSync(path.join(trusted, 'authority.json'), JSON.stringify(signed.authority));
    fs.writeFileSync(path.join(bundle, 'transcript.json'), bytes);
    fs.writeFileSync(path.join(bundle, 'evidence.json'), signed.evidence);
    fs.writeFileSync(path.join(bundle, 'evidence.sig'), signed.signature);
  };
  publish(transcript);
  const result = run();
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), { result: 'bundle-consistent', expiresAt: baseline.legacy.expiresAt });
  fs.appendFileSync(path.join(bundle, 'transcript.json'), '\n');
  assert.match(run().stderr, /Digest mismatch: transcript/);
  for (const invalid of [
    { ...transcript, policySha256: 'f'.repeat(64) },
    { ...transcript, volume: { ...transcript.volume, recoveredClaimUid: 'other' } },
    { ...transcript, network: { ...transcript.network, metadata: [{ ...control, endpoint: endpoints.metadata[0], after: 'timeout' }] } },
    { ...transcript, network: { ...transcript.network, metadata: controls(endpoints.api) } },
    { ...transcript, network: { ...transcript.network, peer: controls(endpoints.peer.slice(0, 1)) } },
    { ...transcript, network: { ...transcript.network, peer: controls([endpoints.peer[0], endpoints.peer[0]]) } },
    { ...transcript, network: { ...transcript.network, peer: [] } },
    { ...transcript, network: { ...transcript.network, dns: 'failed' } },
  ]) {
    publish(invalid);
    const rejected = run();
    assert.equal(rejected.status, 1);
    assert.equal(rejected.stdout, '');
  }
  publish(transcript);
  fs.writeFileSync(path.join(trusted, 'fencing.evidence'), 'replaced-private-fixture');
  const mismatch = run();
  assert.match(mismatch.stderr, /Digest mismatch: fencing/);
  assert.doesNotMatch(mismatch.stderr, /private-fixture/);
  fs.rmSync(path.join(trusted, 'report.json'));
  assert.match(run().stderr, /Missing or empty regular file: report/);
});

test('watch failure revokes access until a fresh projection and preflight, and stop cancels reconnection', async context => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'th-watch-recovery-'));
  const admission = new KubernetesAdmission(scope, { admission: root, acceptance: root, serviceAccount: root });
  const now = Date.now();
  context.mock.timers.enable({ apis: ['Date', 'setTimeout'], now });
  const watchers: EventEmitter[] = [];
  let unavailable = false;
  context.mock.method(fs, 'watch', (_directory: string, _options: unknown, listener: () => void) => {
    if (unavailable) throw new Error('temporarily unavailable');
    const watcher = Object.assign(new EventEmitter(), { close() {} });
    watcher.on('change', listener);
    watchers.push(watcher);
    return watcher;
  });
  const checks: string[] = [];
  const access = new KubernetesRuntimeAccess({ admission, enabled: () => true, ready: () => true,
    verifyAccess: async () => { checks.push('rbac'); }, verifyFilesystem: () => checks.push('sqlite'),
    changed() {}, failed: reason => assert.equal(reason, 'admission') });
  context.after(async () => { await access.stop(); fs.rmSync(root, { recursive: true, force: true }); });
  access.start();
  assert.equal(access.canRun(), false);
  const valid = issue(now);
  fs.writeFileSync(path.join(root, 'ca.crt'), ca);
  fs.writeFileSync(path.join(root, 'report.json'), JSON.stringify(valid.legacy));
  fs.writeFileSync(path.join(root, 'authority.json'), JSON.stringify(valid.authority));
  fs.writeFileSync(path.join(root, 'evidence.json'), valid.evidence);
  fs.writeFileSync(path.join(root, 'evidence.sig'), valid.signature);
  fs.symlinkSync(root, path.join(root, '..data'));
  watchers[0].emit('change');
  await setImmediate();
  assert.equal(access.canRun(), true);
  watchers[0].emit('error', new Error('interrupted'));
  assert.equal(access.canRun(), false);
  assert.equal(kubernetesOperations(access).stop, true);
  unavailable = true;
  context.mock.timers.tick(1000);
  unavailable = false;
  fs.writeFileSync(path.join(root, 'authority.json'), JSON.stringify({ ...valid.authority, activeSha256: null }));
  context.mock.timers.tick(2000);
  await setImmediate();
  assert.equal(watchers.length, 6);
  assert.equal(access.canRun(), false);
  assert.deepEqual(checks, ['rbac', 'sqlite']);
  fs.writeFileSync(path.join(root, 'authority.json'), JSON.stringify(valid.authority));
  watchers[3].emit('change');
  assert.equal(access.canRun(), false);
  await setImmediate();
  assert.equal(access.canRun(), true);
  assert.deepEqual(checks, ['rbac', 'sqlite', 'rbac', 'sqlite']);
  watchers[1].emit('error', new Error('obsolete'));
  assert.equal(access.canRun(), true);
  watchers[4].emit('close');
  assert.equal(access.canRun(), false);
  await access.stop();
  context.mock.timers.tick(60000);
  assert.equal(watchers.length, 6);
});

test('projected generation changes revoke, reject replay after restart, renew and expire without polling', async (context) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'th-admission-'));
  const directories = { admission: path.join(root, 'admission'), acceptance: path.join(root, 'legacy'), serviceAccount: path.join(root, 'sa') };
  for (const directory of Object.values(directories)) fs.mkdirSync(directory);
  const gate = new KubernetesAdmission(scope, directories);
  context.after(() => { gate.stop(); fs.rmSync(root, { recursive: true, force: true }); });
  const valid = issue(Date.now());
  fs.writeFileSync(path.join(directories.serviceAccount, 'ca.crt'), ca);
  const publish = (directory: string, files: Record<string, string | Buffer>) => {
    const generation = fs.mkdtempSync(path.join(directory, '..generation-'));
    for (const [name, content] of Object.entries(files)) fs.writeFileSync(path.join(generation, name), content);
    const link = path.join(directory, '..data');
    fs.symlinkSync(generation, `${link}_tmp`);
    fs.renameSync(`${link}_tmp`, link);
  };
  const project = (projection: ReturnType<typeof issue>, authority: unknown = projection.authority) => publish(directories.admission, {
    'authority.json': JSON.stringify(authority), 'evidence.json': projection.evidence, 'evidence.sig': projection.signature,
  });
  const acceptance = (report: typeof valid.legacy) => publish(directories.acceptance, { 'report.json': JSON.stringify(report) });
  acceptance(valid.legacy);
  fs.symlinkSync('..data/report.json', path.join(directories.acceptance, 'report.json'));
  const events: boolean[] = [];
  const notifications = new EventEmitter();
  const changed = (allowed: boolean) => {
    events.push(allowed);
    notifications.emit('changed', allowed);
  };
  const startDirectoryWatch = async () => {
    gate.start(changed);
    if (process.platform === 'darwin') await setTimeout(100);
    else await setImmediate();
  };
  const expectChange = async (update: () => void, expected: boolean) => {
    const next = once(notifications, 'changed', { signal: AbortSignal.timeout(5000) });
    update();
    const received = await next.catch(error => { throw new Error(`Missing admission transition ${events.length + 1}`, { cause: error }); });
    assert.deepEqual(received, [expected]);
  };
  project(valid);
  await startDirectoryWatch();
  assert.equal(gate.valid(), true);
  fs.writeFileSync(path.join(directories.serviceAccount, 'token'), 'rotated');
  project(valid);
  const updated = issue(Date.now(), { probes: { ...valid.report.probes, transcriptSha256: 'f'.repeat(64) } });
  await expectChange(() => project(updated), true);
  await expectChange(() => acceptance({ ...valid.legacy, reportId: 'replacement' }), true);
  await expectChange(() => project(valid, { ...valid.authority, activeSha256: null }), false);
  assert.equal(gate.valid(), false);
  gate.stop();
  const renewal = issue(Date.now(), { expiresAt: date(Date.now() + 30000) });
  project(valid, renewal.authority);
  await startDirectoryWatch();
  assert.equal(gate.valid(), false);
  await expectChange(() => project(renewal), true);
  assert.equal(gate.valid(), true);
  assert.deepEqual(events, [true, true, true, false, false, true]);
  gate.stop();
  const now = Date.now();
  context.mock.timers.enable({ apis: ['Date', 'setTimeout'], now });
  gate.start(changed);
  context.mock.timers.tick(Date.parse(renewal.report.expiresAt) - now - 1);
  assert.equal(gate.valid(), true);
  context.mock.timers.tick(1);
  assert.deepEqual(events.slice(-2), [true, false]);
  assert.equal(gate.valid(), false);
});

test('startup reconciles a projection replaced before directory notifications begin and cancels on stop', async context => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'th-admission-start-'));
  const gate = new KubernetesAdmission(scope, { admission: root, acceptance: root, serviceAccount: root });
  context.after(() => { gate.stop(); fs.rmSync(root, { recursive: true, force: true }); });
  context.mock.method(fs, 'watch', () => Object.assign(new EventEmitter(), { close() {} }));
  const valid = issue(Date.now());
  fs.writeFileSync(path.join(root, 'ca.crt'), ca);
  fs.writeFileSync(path.join(root, 'report.json'), JSON.stringify(valid.legacy));
  fs.writeFileSync(path.join(root, 'authority.json'), JSON.stringify(valid.authority));
  fs.writeFileSync(path.join(root, 'evidence.json'), valid.evidence);
  fs.writeFileSync(path.join(root, 'evidence.sig'), valid.signature);
  const events: boolean[] = [];
  gate.start(allowed => events.push(allowed));
  assert.deepEqual(events, [false]);
  fs.symlinkSync(root, path.join(root, '..data'));
  await setImmediate();
  assert.deepEqual(events, [false, true]);
  gate.stop();
  gate.start(allowed => events.push(allowed));
  fs.unlinkSync(path.join(root, '..data'));
  await setImmediate();
  assert.deepEqual(events, [false, true, true, false]);
  gate.start(allowed => events.push(allowed));
  fs.symlinkSync(root, path.join(root, '..data'));
  gate.stop();
  await setImmediate();
  assert.deepEqual(events, [false, true, true, false, false]);
  assert.equal(gate.valid(), false);
});

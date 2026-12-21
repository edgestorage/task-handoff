import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate as settle } from 'node:timers/promises';
import { KubernetesRuntimeAccess, kubernetesOperations, syncKubernetesAccess } from '../src/runtimes/kubernetes/runtime-access.ts';

const limited = { create: false, start: false, restart: false, upgrade: false, stop: true, delete: true, proxy: true, metrics: false };

test('standard admission still requires successful RBAC, SQLite and fresh observations; retry never overrides maintenance', async context => {
  context.mock.timers.enable({ apis: ['setTimeout'] });
  let attempts = 0;
  let sqlite = 0;
  let fresh = false;
  let enabled = true;
  const failures: string[] = [];
  const access = new KubernetesRuntimeAccess({ admission: 'standard', enabled: () => enabled, ready: () => fresh,
    verifyAccess: async () => { if (++attempts === 1) throw new Error('denied'); },
    verifyFilesystem: () => { if (++sqlite === 1) throw new Error('locking'); },
    changed() {}, failed: reason => failures.push(reason) });
  context.after(() => access.stop());
  access.start();
  await settle();
  assert.equal(sqlite, 0);
  assert.equal(access.allowed(), false);
  context.mock.timers.tick(1000);
  await settle();
  assert.equal(access.allowed(), false);
  assert.deepEqual(failures, ['preflight', 'preflight']);
  context.mock.timers.tick(2000);
  await settle();
  assert.equal(access.allowed(), true);
  assert.deepEqual(kubernetesOperations(access), limited);
  fresh = true;
  assert.equal(kubernetesOperations(access).create, true);
  enabled = false;
  assert.deepEqual(kubernetesOperations(access), limited);
  await access.stop();
  enabled = true;
  assert.equal(access.allowed(), false);
});

test('a superseded preflight cannot restore access; capability events follow committed runtime transitions', async context => {
  let valid = true;
  let fresh = true;
  let enabled = true;
  let status = 'unknown';
  let publish!: (approved: boolean) => void;
  const notifications: string[] = [];
  const failures: string[] = [];
  const checks: Array<() => void> = [];
  let filesystemChecks = 0;
  const changed = () => syncKubernetesAccess(access, status, next => { status = next; }, () => {
    assert.equal(kubernetesOperations(access).create, status === 'online');
    notifications.push(status);
  });
  const access = new KubernetesRuntimeAccess({
    admission: {
      start(listener) { publish = value => { valid = value; listener(value); }; publish(valid); },
      stop() { valid = false; }, valid: () => valid,
    },
    enabled: () => enabled, ready: () => fresh,
    verifyAccess: () => new Promise<void>(resolve => checks.push(resolve)),
    verifyFilesystem: () => { filesystemChecks++; },
    failed: reason => failures.push(reason), changed,
  });
  context.after(async () => { for (const resolve of checks) resolve(); await access.stop(); });
  access.start();
  assert.equal(status, 'degraded');
  publish(false);
  publish(true);
  checks[0]();
  await settle();
  assert.equal(filesystemChecks, 0);
  assert.deepEqual(kubernetesOperations(access), limited);
  assert.deepEqual(notifications, []);
  checks[1]();
  await settle();
  assert.equal(filesystemChecks, 1);
  assert.deepEqual(kubernetesOperations(access), { ...limited, create: true, start: true, restart: true, upgrade: true });
  fresh = false;
  changed();
  changed();
  assert.equal(access.allowed(), true);
  assert.deepEqual(kubernetesOperations(access), limited);
  fresh = true;
  changed();
  assert.deepEqual(notifications, ['online', 'degraded', 'online']);
  publish(true);
  assert.deepEqual(kubernetesOperations(access), limited);
  enabled = false;
  checks[2]();
  await settle();
  assert.deepEqual(kubernetesOperations(access), limited);
  enabled = true;
  changed();
  publish(false);
  assert.deepEqual(notifications, ['online', 'degraded', 'online', 'degraded', 'online', 'degraded']);
  assert.deepEqual(failures, ['admission', 'admission']);
  assert.deepEqual(kubernetesOperations(access), limited);
});

test('maintenance keeps existing management operations but cannot start admission or preflight', async () => {
  const access = new KubernetesRuntimeAccess({
    admission: { start: () => assert.fail(), valid: () => true, stop() {} },
    enabled: () => false, ready: () => true, verifyAccess: async () => assert.fail(),
    verifyFilesystem: () => assert.fail(), changed: () => assert.fail(), failed: () => assert.fail(),
  });
  access.start();
  assert.deepEqual(kubernetesOperations(access), limited);
  assert.deepEqual(kubernetesOperations(), { ...limited, stop: false, delete: false, proxy: false });
  await access.stop();
});

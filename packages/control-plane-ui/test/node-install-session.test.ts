import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate as flush } from 'node:timers/promises';
import { effectScope } from 'vue';
import type { NodeInstallSnapshot } from '@task-handoff/protocol/control-plane';
import { useNodeInstallClaim } from '../src/apps/control-plane/settings/useNodeInstallClaim.ts';

for (const mode of ['direct', 'cloud'] as const) test(`${mode} wizard restores before subscribing, fences closed sockets and recovers lost decisions`, async context => {
  const origin = 'https://control.example.test';
  const calls: string[] = [];
  const sockets: Channel[] = [];
  class Channel {
    onmessage?: (event: { data: string }) => void;
    onclose?: (event: { code: number }) => void;
    constructor(url: URL) {
      calls.push(`connect:${url.pathname}`);
      sockets.push(this);
    }
    notify(installId: string, revision: number) {
      this.onmessage?.({ data: JSON.stringify({ installId, revision }) });
    }
    close() { calls.push('close'); }
  }
  const scope = effectScope();
  const original = globalThis.WebSocket;
  Object.assign(globalThis, { window: { location: { origin } }, WebSocket: Channel });
  context.after(() => {
    scope.stop();
    Object.assign(globalThis, { WebSocket: original });
    Reflect.deleteProperty(globalThis, 'window');
  });
  const candidate = { nodeId: 'node_real', fingerprint: `sha256:${'a'.repeat(43)}`, online: true };
  let next = 0;
  let current: NodeInstallSnapshot | undefined;
  const session = scope.run(() => useNodeInstallClaim({
    async createInstallIntent(target, path) {
      assert.equal(path, mode);
      assert.equal(target, origin);
      current = { installId: `install_${++next}`, revision: 1, status: 'waiting', candidates: [], expiresAt: '2126-01-01T00:00:00.000Z' };
      return current;
    },
    async installSnapshot(installId, signal, path) {
      assert.equal(path, mode);
      assert.equal(signal?.aborted, false);
      calls.push(`snapshot:${installId}`);
      if (!current) throw Object.assign(new Error(), { code: 'NODE_INSTALL_NOT_FOUND' });
      assert.equal(current.installId, installId);
      return current;
    },
    async decideInstall(installId, decision, path) {
      assert.equal(path, mode);
      assert.ok(current);
      assert.equal(installId, current.installId);
      assert.equal(decision.expectedRevision, current.revision);
      calls.push(decision.action);
      if (decision.action === 'approve') {
        current = { ...current, status: 'approved', nodeId: decision.nodeId, candidates: [], revision: current.revision + 1 };
        throw new Error('Response lost');
      }
      current = { ...current, status: 'cancelled', candidates: [], revision: current.revision + 1 };
      return current;
    },
  }, (nodeId, fingerprint) => {
    assert.equal(fingerprint, candidate.fingerprint);
    calls.push(`approved:${nodeId}`);
  }, mode))!;
  await session.start(origin);
  const prefix = mode === 'cloud' ? '/api/node-install/cloud' : '/api/node-install';
  assert.deepEqual(calls, ['snapshot:install_1', `connect:${prefix}/intents/install_1/events`]);
  sockets[0].notify('install_1', 1);
  await session.decide({ action: 'cancel', expectedRevision: 1 });
  assert.equal(session.view.value?.status, 'cancelled');
  await session.start(origin);
  sockets[0].notify('install_1', 12);
  assert.equal(session.connected.value, false);
  current = undefined;
  await session.reconnect();
  assert.equal(session.view.value, undefined);
  await session.start(origin);
  current = { ...session.view.value!, status: 'pending', candidates: [candidate], revision: 5 };
  sockets.at(-1)!.notify('install_3', 5);
  await flush();
  await session.decide({ action: 'approve', expectedRevision: 4, ...candidate });
  assert.equal(calls.includes('approve'), false);
  await session.decide({ action: 'approve', expectedRevision: 5, ...candidate });
  assert.deepEqual(calls.slice(-4), ['approve', 'close', 'snapshot:install_3', 'approved:node_real']);
  assert.equal(session.pending.value, false);
  assert.equal(session.failed.value, undefined);
  assert.equal(sockets.length, 3);
});

test('cloud install reconnects through a temporary snapshot outage but stops on subscription denial', async context => {
  context.mock.timers.enable({ apis: ['setTimeout'] });
  const origin = 'https://control.example.test';
  const snapshot: NodeInstallSnapshot = { installId: 'install_retry', revision: 1, status: 'waiting',
    candidates: [], expiresAt: '2126-01-01T00:00:00.000Z' };
  const calls: string[] = [];
  let channel: Channel;
  class Channel {
    onclose?: (event: { code: number }) => void;
    constructor() { channel = this; calls.push('subscribe'); }
    close() {}
  }
  const scope = effectScope();
  const original = globalThis.WebSocket;
  Object.assign(globalThis, { window: { location: { origin } }, WebSocket: Channel });
  context.after(() => {
    scope.stop();
    Object.assign(globalThis, { WebSocket: original });
    Reflect.deleteProperty(globalThis, 'window');
  });
  let unavailable = false;
  const session = scope.run(() => useNodeInstallClaim({
    async createInstallIntent() { return snapshot; },
    async installSnapshot() {
      calls.push('snapshot');
      if (unavailable) throw Object.assign(new Error('Temporary outage'), { status: 503 });
      return snapshot;
    },
    async decideInstall() { return { ...snapshot, status: 'cancelled', revision: 2 }; },
  }, assert.fail, 'cloud'))!;
  await session.start(origin);
  unavailable = true;
  channel!.onclose?.({ code: 1011 });
  context.mock.timers.tick(0);
  await flush();
  assert.deepEqual(calls, ['snapshot', 'subscribe', 'snapshot']);
  unavailable = false;
  context.mock.timers.tick(250);
  await flush();
  assert.deepEqual(calls, ['snapshot', 'subscribe', 'snapshot', 'snapshot', 'subscribe']);
  channel!.onclose?.({ code: 1008 });
  context.mock.timers.tick(60_000);
  await flush();
  assert.equal(calls.length, 5);
  assert.match(String(session.failed.value), /NODE_INSTALL_SUBSCRIPTION_DENIED/);
});

test('cloud approval conflict does not attribute another approval to the local selection', async context => {
  const origin = 'https://control.example.test';
  const candidate = { nodeId: 'node_same', fingerprint: `sha256:${'a'.repeat(43)}`, online: true };
  const other = { ...candidate, fingerprint: `sha256:${'b'.repeat(43)}` };
  let snapshot: NodeInstallSnapshot = { installId: 'install_conflict', revision: 3, status: 'pending',
    candidates: [candidate, other], expiresAt: '2126-01-01T00:00:00.000Z' };
  let channel: Channel;
  class Channel {
    onmessage?: (event: { data: string }) => void;
    constructor() { channel = this; }
    close() {}
  }
  const scope = effectScope();
  const original = globalThis.WebSocket;
  Object.assign(globalThis, { window: { location: { origin } }, WebSocket: Channel });
  context.after(() => {
    scope.stop();
    Object.assign(globalThis, { WebSocket: original });
    Reflect.deleteProperty(globalThis, 'window');
  });
  const results: unknown[] = [];
  const session = scope.run(() => useNodeInstallClaim({
    async createInstallIntent() { return snapshot; },
    async installSnapshot() { return snapshot; },
    async decideInstall() {
      snapshot = { ...snapshot, revision: 4, status: 'approved', nodeId: other.nodeId, candidates: [] };
      throw Object.assign(new Error('Conflict'), { statusCode: 409 });
    },
  }, (nodeId, fingerprint) => results.push({ nodeId, fingerprint }), 'cloud'))!;
  await session.start(origin);
  channel!.onmessage?.({ data: JSON.stringify({ installId: snapshot.installId, revision: 3 }) });
  await session.decide({ action: 'approve', expectedRevision: 3, ...candidate });
  assert.deepEqual(results, [{ nodeId: other.nodeId, fingerprint: undefined }]);
});

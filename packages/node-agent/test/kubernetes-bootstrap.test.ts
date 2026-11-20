import assert from 'node:assert/strict';
import test from 'node:test';
import { KubernetesBootstrapSupervisor } from '../src/runtimes/kubernetes/bootstrap.ts';

test('a transient API failure retries bootstrap and enables runtime without restarting Agent', async () => {
  let calls = 0, failures = 0;
  let ready!: () => void;
  const done = new Promise<void>((resolve) => { ready = resolve; });
  const supervisor = new KubernetesBootstrapSupervisor({ retryMs: 1,
    verify: async () => { if (++calls === 1) throw new Error('API unavailable'); }, failed: () => { failures++; }, ready });
  const timeout = setTimeout(() => ready(), 1_000);
  try {
    supervisor.start(); await done;
    assert.equal(calls, 2); assert.equal(failures, 1);
  } finally { clearTimeout(timeout); await supervisor.stop(); }
});
test('shutdown cancels pending bootstrap and suppresses readiness from a late API response', async () => {
  let finish!: () => void;
  let calls = 0;
  const supervisor = new KubernetesBootstrapSupervisor({ verify: () => new Promise<void>((resolve) => { finish = resolve; }), ready: () => { calls++; }, failed: () => { calls++; } });
  supervisor.start(); const stopped = supervisor.stop(); finish(); await stopped;
  assert.equal(calls, 0);
});

import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import { KubeConfig } from '@kubernetes/client-node';
import { KubernetesStreamWatch } from '../src/runtimes/kubernetes/stream-watch.ts';

async function fixture(t: test.TestContext, handler: http.RequestListener) {
  const server = http.createServer(handler);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const config = new KubeConfig();
  config.loadFromOptions({ clusters: [{ name: 'fixture', server: `http://127.0.0.1:${(server.address() as any).port}`, skipTLSVerify: true }],
    users: [{ name: 'fixture', token: 'synthetic-watch-fixture' }],
    contexts: [{ name: 'fixture', cluster: 'fixture', user: 'fixture' }], currentContext: 'fixture' });
  t.after(async () => { server.closeAllConnections(); await new Promise<void>((resolve) => server.close(() => resolve())); });
  return new KubernetesStreamWatch(config, 50);
}

test('SDK auth and scoped cursor reach the API; quiet established streams outlive the header deadline', async (t) => {
  let stream!: http.ServerResponse;
  const watcher = await fixture(t, (request, response) => {
    assert.equal(request.headers.authorization, 'Bearer synthetic-watch-fixture');
    const url = new URL(request.url!, 'http://fixture');
    assert.equal(url.pathname, '/api/v1/namespaces/workloads/pods');
    assert.equal(url.searchParams.get('resourceVersion'), 'opaque:cursor');
    assert.equal(url.searchParams.get('labelSelector'), 'owner=test');
    response.writeHead(200); response.flushHeaders(); stream = response;
  });
  const events: unknown[] = [], completed: unknown[] = [];
  const controller = await watcher.watch('/api/v1/namespaces/workloads/pods', { resourceVersion: 'opaque:cursor', labelSelector: 'owner=test' },
    (type, object) => events.push({ type, object }), (error) => completed.push(error));
  t.after(() => controller.abort());
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.equal(completed.length, 0, 'quiet stream must remain connected without fake bookmarks or periodic relists');
  stream.write('{"type":"BOOK');
  stream.write('MARK","object":{"metadata":{"resourceVersion":"next"}}}\n');
  stream.write('{"type":"ERROR","object":{"code":410}}\n');
  for (let i = 0; i < 100 && events.length < 2; i++) await new Promise(setImmediate);
  assert.deepEqual(events, [{ type: 'BOOKMARK', object: { metadata: { resourceVersion: 'next' } } }, { type: 'ERROR', object: { code: 410 } }]);
  controller.abort(); stream.end();
  await new Promise(setImmediate);
  assert.equal(completed.length, 1);
});

test('a stalled header, rejected request and malformed stream terminate once without leaking response bodies', async (t) => {
  for (const kind of ['stall', 'reject', 'malformed'] as const) {
    const watcher = await fixture(t, (_request, response) => {
      if (kind === 'stall') return;
      if (kind === 'reject') { response.writeHead(403).end('sensitive-api-body'); return; }
      response.writeHead(200); response.end('sensitive-malformed-event\n');
    });
    const done: any[] = [];
    const controller = await watcher.watch('/api/v1/pods', {}, () => assert.fail('invalid event escaped'), (error) => done.push(error));
    for (let i = 0; i < 100 && !done.length; i++) await new Promise(setImmediate);
    assert.equal(done.length, 1);
    if (kind === 'stall') assert.equal(done[0].code, 'KUBERNETES_WATCH_HEADER_TIMEOUT');
    if (kind === 'reject') assert.equal(done[0].statusCode, 403);
    assert.ok(!String(done[0]).includes('sensitive'));
    controller.abort(); await new Promise(setImmediate); assert.equal(done.length, 1);
  }
});

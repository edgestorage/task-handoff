import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { setImmediate } from "node:timers/promises";
import type { Watch, KubernetesObject } from "@kubernetes/client-node";
import { KubernetesResourceWatch, type KubernetesWatchSnapshot } from "../src/runtimes/kubernetes/watch.ts";

const object = (name: string, uid: string, resourceVersion: string) => ({ apiVersion: "v1", kind: "Pod", metadata: { name, uid, resourceVersion } });
const page = (resourceVersion: string, items: KubernetesObject[] = [], cursor?: string) => ({ metadata: { resourceVersion, _continue: cursor }, items });

async function until(predicate: () => boolean) {
  for (let attempt = 0; attempt < 200; attempt++) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 1));
  }
  assert.fail("Watch did not reach the expected state");
}

function fixture(t: TestContext, list: (cursor?: string) => Promise<ReturnType<typeof page>>, metadataOnly = false) {
  const snapshots: KubernetesWatchSnapshot[] = [];
  const changes: Array<ReadonlySet<string> | undefined> = [];
  const subscriptions: { query: Record<string, unknown>; event: (phase: string, object: unknown) => void; done: () => void; controller: AbortController }[] = [];
  const sdk = { watch: async (_path: string, query: Record<string, unknown>, event: (phase: string, object: unknown) => void, done: () => void) => {
    const controller = new AbortController();
    subscriptions.push({ query, event, done, controller });
    return controller;
  } };
  const watcher = new KubernetesResourceWatch({
    watch: sdk as unknown as Pick<Watch, "watch">, path: "/api/v1/namespaces/workloads/pods", labelSelector: "owner=test",
    list, changed: (snapshot, labels) => { snapshots.push(snapshot); changes.push(labels); }, metadataOnly, retryBaseMs: 1, retryMaxMs: 2,
  }).start();
  t.after(() => watcher.stop());
  return { watcher, snapshots, subscriptions, changes };
}

test("relist invalidates all instances while changes target previous and current owners", async (context) => {
  const owned = (label: string) => ({ ...object("pod", "uid", label), metadata: {
    ...object("pod", "uid", label).metadata, labels: { "taskhandoff.com/instance-id": label },
  } });
  const { changes, subscriptions } = fixture(context, async () => page("initial", [owned("old")]));
  await until(() => subscriptions.length === 1);
  subscriptions[0].event("MODIFIED", owned("new"));
  subscriptions[0].event("DELETED", owned("new"));
  assert.deepEqual(changes, [undefined, new Set(["old", "new"]), new Set(["new"])]);
});

test("list completes all pages before watch, then watches its opaque snapshot revision without polling", async (t) => {
  const lists: (string | undefined)[] = [];
  const { watcher, subscriptions } = fixture(t, async (cursor) => {
    lists.push(cursor);
    return cursor ? page("rv:alpha", [object("two", "u2", "2")]) : page("rv:alpha", [object("one", "u1", "1")], "next-page");
  });
  await until(() => subscriptions.length === 1);
  assert.deepEqual(lists, [undefined, "next-page"]);
  assert.equal(watcher.snapshot().objects.size, 2);
  assert.equal(subscriptions[0].query.resourceVersion, "rv:alpha");
  subscriptions[0].event("MODIFIED", object("one", "u1", "rv:beta"));
  subscriptions[0].event("BOOKMARK", { metadata: { resourceVersion: "rv:bookmark" } });
  await setImmediate();
  assert.equal(watcher.snapshot().resourceVersion, "rv:bookmark");
  assert.equal(lists.length, 2, "healthy watch has no periodic list");
  const copy = watcher.snapshot();
  copy.objects.get("one")!.metadata.uid = "changed-by-consumer";
  assert.equal(watcher.snapshot().objects.get("one")!.metadata.uid, "u1");
});

test("410 and disconnect retain the last snapshot as stale and relist before resubscribing", async (t) => {
  let failLists = false;
  let lists = 0;
  const { watcher, subscriptions } = fixture(t, async () => {
    lists++;
    if (failLists) throw new Error("unreachable");
    return lists === 1 ? page("opaque:first", [object("old", "u1", "r1")]) : page("opaque:replacement", [object("new", "u2", "r2")]);
  });
  await until(() => subscriptions.length === 1);
  failLists = true;
  subscriptions[0].event("ERROR", { code: 410 });
  await until(() => lists > 1);
  assert.equal(watcher.snapshot().stale, true);
  assert.equal(watcher.snapshot().objects.has("old"), true);
  assert.equal(watcher.isStale(), true);
  failLists = false;
  await until(() => subscriptions.length === 2);
  assert.equal(watcher.snapshot().stale, false);
  assert.equal(watcher.snapshot().objects.has("old"), false);
  assert.equal(watcher.isStale(), false);
  assert.equal(subscriptions[1].query.resourceVersion, "opaque:replacement");
  assert.equal(subscriptions[0].controller.signal.aborted, true);
  subscriptions[0].event("ADDED", object("stale-watch-event", "old-watch", "invalid-late-rv"));
  assert.equal(watcher.snapshot().objects.has("stale-watch-event"), false);
  assert.equal(watcher.snapshot().resourceVersion, "opaque:replacement");
  subscriptions[1].done();
  await until(() => subscriptions.length === 3);
  assert.ok(lists >= 4);
});

test('a successful list cannot grant readiness until the replacement watch is established', async context => {
  context.mock.timers.enable({ apis: ['setTimeout'] });
  const opening = Promise.withResolvers<AbortController>();
  const transitions: boolean[] = [];
  let attempts = 0;
  let disconnect!: () => void;
  const watcher = new KubernetesResourceWatch({
    path: '/api/v1/pods', labelSelector: 'owner=test', retryBaseMs: 10,
    list: async () => page(`revision-${attempts}`, [object('pod', 'uid', 'initial')]),
    watch: { watch: async (_path, _query, event, done) => {
      if (++attempts === 1) {
        done(new Error('watch refused'));
        return new AbortController();
      }
      disconnect = () => done(null);
      event('MODIFIED', object('pod', 'uid', 'latest'), {});
      return opening.promise;
    } },
    changed: snapshot => transitions.push(snapshot.stale),
  }).start();
  context.after(async () => { opening.resolve(new AbortController()); await watcher.stop(); });
  await setImmediate();
  assert.equal(attempts, 1);
  assert.ok(transitions.every(stale => stale));
  context.mock.timers.tick(10);
  await setImmediate();
  assert.equal(attempts, 2);
  assert.equal(watcher.snapshot().stale, true);
  assert.ok(transitions.every(stale => stale));
  opening.resolve(new AbortController());
  await setImmediate();
  assert.equal(watcher.snapshot().resourceVersion, 'latest');
  assert.equal(watcher.snapshot().stale, false);
  assert.equal(transitions.filter(stale => !stale).length, 1);
  disconnect();
  assert.equal(watcher.snapshot().stale, true);
  assert.equal(transitions.at(-1), true);
});

test("late deletion of an old UID cannot delete its same-name replacement", async (t) => {
  const { watcher, subscriptions } = fixture(t, async () => page("r1", [object("pod", "new", "r1")]));
  await until(() => subscriptions.length === 1);
  subscriptions[0].event("DELETED", object("pod", "old", "r2"));
  assert.equal(watcher.snapshot().objects.get("pod")!.metadata.uid, "new");
  subscriptions[0].event("DELETED", object("pod", "new", "r3"));
  assert.equal(watcher.snapshot().objects.size, 0);
});

test("Secret watch retains only necessary metadata in snapshots and callbacks", async (t) => {
  const secret = { ...object("secret", "u1", "r1"), kind: "Secret", data: { token: "do-not-cache" }, metadata: { ...object("secret", "u1", "r1").metadata, annotations: { debug: "do-not-cache" } } };
  const { watcher, snapshots, subscriptions } = fixture(t, async () => page("r1", [secret]), true);
  await until(() => subscriptions.length === 1);
  subscriptions[0].event("MODIFIED", { ...secret, stringData: { key: "do-not-cache" } });
  assert.ok(!JSON.stringify([...watcher.snapshot().objects]).includes("do-not-cache"));
  assert.ok(snapshots.every((snapshot) => !JSON.stringify([...snapshot.objects]).includes("do-not-cache")));
});

test("stop aborts watch and suppresses callbacks/reconnections", async (t) => {
  let lists = 0;
  const { watcher, snapshots, subscriptions } = fixture(t, async () => { lists++; return page("r1"); });
  await until(() => subscriptions.length === 1);
  await watcher.stop();
  const count = snapshots.length;
  subscriptions[0].event("ADDED", object("late", "u1", "r2"));
  subscriptions[0].done();
  await setImmediate();
  assert.equal(subscriptions[0].controller.signal.aborted, true);
  assert.equal(lists, 1);
  assert.equal(snapshots.length, count);
});

test('established watch reconnects reset backoff instead of accumulating outages during healthy server rotations', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const subscriptions: (() => void)[] = [];
  const watcher = new KubernetesResourceWatch({
    watch: { watch: async (_path, _query, _event, done) => { subscriptions.push(() => done(null)); return new AbortController(); } } as Pick<Watch, 'watch'>,
    path: '/api/v1/pods', labelSelector: 'owner=test', list: async () => page('cursor'), changed: () => {}, retryBaseMs: 10, retryMaxMs: 100,
  }).start();
  t.after(() => watcher.stop());
  const settle = async () => { await setImmediate(); await setImmediate(); };
  await settle();
  for (let cycle = 1; cycle <= 5; cycle++) {
    assert.equal(subscriptions.length, cycle);
    subscriptions.at(-1)!(); await settle();
    t.mock.timers.tick(10); await settle();
    assert.equal(subscriptions.length, cycle + 1, 'healthy watch must reset the reconnect delay');
  }
});

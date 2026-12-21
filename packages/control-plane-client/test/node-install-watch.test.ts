import assert from "node:assert/strict";
import test from "node:test";
import type { NodeInstallSnapshot } from "@task-handoff/protocol/control-plane";
import { createNodeInstallWatch } from "../src/node-install-watch.ts";

const installId = "install_test";
function snapshot(revision: number): NodeInstallSnapshot {
  return { installId, revision, status: "waiting", expiresAt: "2126-01-01T00:00:00.000Z", candidates: [] };
}

test("snapshot before notifications, duplicate suppression, gap recovery and approval during disconnect", async () => {
  const received: NodeInstallSnapshot[] = [];
  const snapshots = [snapshot(1), snapshot(4), { ...snapshot(7), status: "approved" as const, nodeId: "node_one" }];
  const watch = createNodeInstallWatch({
    installId, api: { async installSnapshot() { return snapshots.shift()!; } },
    snapshot: (value) => received.push(value), failed: assert.fail,
  });
  await watch.reconnect();
  await watch.changed({ installId: "other", revision: 42 });
  await watch.changed({ installId, revision: 4 });
  await watch.changed({ installId, revision: 4 });
  await watch.changed({ installId, revision: 3 });
  watch.disconnect();
  await watch.changed({ installId, revision: 99 });
  assert.equal(snapshots.length, 1);
  await watch.reconnect();
  await watch.changed({ installId, revision: 5 });
  assert.deepEqual(received.map((view) => view.revision), [1, 4, 7]);
  assert.equal(received.at(-1)?.status, "approved");
  assert.equal(received.at(-1)?.nodeId, "node_one");
});

test("a slow snapshot cannot overwrite a decision or a new connection; queued notifications coalesce", async () => {
  const pending = Promise.withResolvers<NodeInstallSnapshot>();
  const initial = Promise.withResolvers<NodeInstallSnapshot>();
  const reads = [pending.promise, initial.promise, Promise.resolve(snapshot(9))];
  const received: number[] = [];
  const watch = createNodeInstallWatch({
    installId, api: { installSnapshot: () => reads.shift()! },
    snapshot: (view) => received.push(view.revision), failed: assert.fail,
  });
  const stale = watch.reconnect();
  const current = watch.reconnect();
  watch.changed({ installId, revision: 6 });
  watch.changed({ installId, revision: 9 });
  watch.accept(snapshot(5));
  initial.resolve(snapshot(4));
  await current;
  pending.resolve(snapshot(3));
  await stale;
  assert.deepEqual(received, [5, 9]);
  assert.equal(reads.length, 0);
});

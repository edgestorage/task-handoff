import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { TriggerRevisionTracker, triggerEventRevision } from "../src/apps/control-plane/triggerEventRecovery.ts";
import { replaceInstanceTriggerSnapshot } from "../src/apps/control-plane/instanceTriggerCache.ts";

const source = fs.readFileSync(new URL("../src/apps/control-plane/useControlPlaneEvents.ts", import.meta.url), "utf8");

function queryClientWith(instance) {
  let data = { data: [instance] };
  return {
    setQueriesData(_filters, update) {
      data = update(data) || data;
    },
    snapshot: () => data,
  };
}

function triggerSnapshot(revision, name) {
  return {
    schemaVersion: 1,
    revision,
    configs: [],
    deployments: [],
    runtime: [],
    recentRuns: [],
    updatedAt: new Date(0).toISOString(),
    displayName: name,
  };
}

test("trigger revision tracking rejects stale events and reports revision gaps", () => {
  const tracker = new TriggerRevisionTracker();
  assert.deepEqual(tracker.observe("instance-a", 4), { accepted: true, gap: false, revision: 4 });
  assert.deepEqual(tracker.observe("instance-a", 7), { accepted: true, gap: true, revision: 7 });
  assert.deepEqual(tracker.observe("instance-a", 6), { accepted: false, gap: false, revision: 6 });
  tracker.baseline("instance-a", 9);
  assert.deepEqual(tracker.observe("instance-a", 10), { accepted: true, gap: false, revision: 10 });
  tracker.reset("instance-a");
  assert.deepEqual(tracker.observe("instance-a", 1), { accepted: true, gap: false, revision: 1 });
  assert.equal(triggerEventRevision({ revision: 2 }), 2);
  assert.equal(triggerEventRevision({ revision: "2" }), undefined);
});

test("trigger snapshots reject a response older than the event that requested recovery", () => {
  const client = queryClientWith({
    id: "instance-a",
    triggers: { ...triggerSnapshot(8, "new"), configs: [{ marker: "new" }] },
  });
  replaceInstanceTriggerSnapshot(client, "instance-a", {
    schemaVersion: 1,
    revision: 7,
    configs: [{ marker: "old" }],
    deployments: [],
    runtime: [],
    recentRuns: [],
  });
  assert.equal(client.snapshot().data[0].triggers.configs[0].marker, "new");

  replaceInstanceTriggerSnapshot(client, "instance-a", {
    schemaVersion: 1,
    revision: 9,
    configs: [{ marker: "latest" }],
    deployments: [],
    runtime: [],
    recentRuns: [],
  });
  assert.equal(client.snapshot().data[0].triggers.revision, 9);
  assert.equal(client.snapshot().data[0].triggers.configs[0].config.marker, "latest");
});

test("Control Plane reconnect recovers trigger snapshots before consuming new revisions", () => {
  assert.match(source, /triggerRevisions\.reset\(instanceId \|\| undefined\)/);
  assert.match(source, /for \(const triggerInstanceId of cachedInstanceIds\(instanceId\)\)[\s\S]*recoverInstanceTriggers\(triggerInstanceId\)/);
  assert.match(source, /triggerRevisions\.observe\(instanceId, revision\)/);
  assert.match(source, /observation\.gap[\s\S]*CONTROL_PLANE_TRIGGER_REVISION_GAP/);
  assert.match(source, /const snapshot = await getControlledInstanceTriggers\(instanceId\);[\s\S]*triggerRevisions\.baseline\(instanceId, snapshot\.revision\)[\s\S]*replaceInstanceTriggerSnapshot/);
});

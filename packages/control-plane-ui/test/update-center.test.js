import assert from "node:assert/strict";
import { setImmediate as flush } from "node:timers/promises";
import { test } from "node:test";
import { effectScope, ref } from "vue";
import { useUpdateCenter } from "../src/apps/control-plane/updates/useUpdateCenter.ts";
import { groupUpdateTargets, matchesUpdateFilter, updateIndicator, updateIndicatorDisplay, updateStatusLabel } from "../src/apps/control-plane/updates/updateCenterPresentation.ts";

const target = { id: "target", nodeId: "node", kind: "node", name: "Node", status: "available", canUpdate: true };
const notice = (revision) => ({ targetId: target.id, streamId: "target_stream", revision });
const view = (revision, streamId = "view") => ({ streamId, revision, channel: "stable", available: revision ? 1 : 0, active: 0, canCheck: true });

function fixture(t, overrides = {}) {
  const scope = ref("user:1");
  const effect = effectScope();
  t.after(() => effect.stop());
  const api = { summary: async () => view(0), page: async () => ({ ...view(0), items: [target] }), ...overrides };
  return { controller: effect.run(() => useUpdateCenter(scope, api)), scope };
}

test("opening an idle center and applying out-of-order notices uses one authoritative view", async (t) => {
  let summaryReads = 0;
  let deltaReads = 0;
  const { controller } = fixture(t, {
    summary: async () => view(summaryReads++),
    delta: async (cursor) => {
      deltaReads++;
      assert.equal(cursor.revision, 0);
      return { ...view(4), kind: "changes", summary: view(4), items: [{ ...target, availableVersion: "2.0" }], removed: [] };
    },
  });
  controller.recover();
  await flush();
  assert.equal(controller.summary.value.available, 0);
  controller.show(target.id);
  await flush();
  controller.applyEvent(notice(4));
  controller.applyEvent(notice(2));
  await flush();
  controller.applyEvent(notice(4));
  assert.equal(deltaReads, 1);
  assert.equal(controller.targets.value[0].availableVersion, "2.0");
  controller.setOpen(false);
  controller.applyEvent(notice(5));
  await flush();
  assert.equal(deltaReads, 1);
  assert.equal(summaryReads, 2);
});

test("disconnect preserves last confirmed state, reconnect resets rows, and revocation rejects late reads", async (t) => {
  let summary = view(2);
  let page = async () => ({ ...summary, items: [target] });
  const { controller, scope } = fixture(t, { summary: async () => summary, page: () => page() });
  controller.recover();
  controller.show();
  await flush();
  controller.disconnect();
  assert.equal(controller.syncing.value, true);
  assert.equal(controller.targets.value.length, 1);
  summary = view(0, "new_view");
  page = async () => ({ ...summary, items: [] });
  controller.recover();
  await flush();
  assert.equal(controller.syncing.value, false);
  assert.equal(controller.targets.value.length, 0);
  const delayed = Promise.withResolvers();
  page = () => delayed.promise;
  controller.show();
  scope.value = undefined;
  delayed.resolve({ ...summary, items: [target] });
  await flush();
  assert.equal(controller.open.value, false);
  assert.equal(controller.summary.value, undefined);
  assert.deepEqual(controller.targets.value, []);
});

test("a disabled center is distinct from an older server and cannot stop existing tasks", async (t) => {
  let checked = 0;
  const { controller } = fixture(t, {
    summary: async () => { throw Object.assign(new Error("Disabled"), { status: 404, code: "UPDATE_CENTER_DISABLED" }); },
    check: async () => { checked++; },
  });
  controller.recover();
  await flush();
  controller.show();
  await controller.check();
  assert.equal(controller.disabled.value, true);
  assert.equal(controller.open.value, false);
  assert.equal(checked, 0);
});

test("the titlebar uses real desktop progress and never averages multiple tasks", () => {
  const desktop = { phase: "downloading", capabilities: { check: true, download: true, install: true }, progress: { percent: 48 } };
  assert.equal(updateIndicator(view(0), desktop).percent, 48);
  assert.equal(updateIndicator({ ...view(1), active: 1 }, desktop).percent, undefined);
  const downloaded = updateIndicator(view(0), { ...desktop, phase: "downloaded" });
  assert.equal(downloaded.local.ready, true);
  assert.equal(downloaded.targetId, "desktop");
  assert.equal(downloaded.active, 0);
  assert.equal(updateIndicator(view(0), { ...desktop, phase: "up-to-date" }).available, 0);
});

test("read available updates keep the titlebar entry visible and hide only its dot", () => {
  const available = updateIndicator(view(1), undefined);
  assert.deepEqual(updateIndicatorDisplay(available, 0), { visible: true, dot: false });
  assert.deepEqual(updateIndicatorDisplay(available, 1), { visible: true, dot: true });

  const active = updateIndicator({ ...view(1), active: 1 }, undefined);
  assert.deepEqual(updateIndicatorDisplay(active, 1), { visible: true, dot: false });

  const downloaded = updateIndicator(view(0), {
    phase: "downloaded",
    currentVersion: "1.0",
    availableVersion: "2.0",
    capabilities: { check: true, download: true, install: true },
  });
  assert.deepEqual(updateIndicatorDisplay(downloaded, 0), { visible: true, dot: true });
  assert.deepEqual(updateIndicatorDisplay(updateIndicator(view(0), undefined), 0), { visible: false, dot: false });
});

test("grouping conserves every target once, including same-name instances and active applications", () => {
  const targets = [
    { ...target, id: "server", kind: "server" },
    { ...target, id: "node" },
    { ...target, id: "a", kind: "app", instanceId: "instance-a", owner: "Same name" },
    { ...target, id: "b", kind: "app", instanceId: "instance-b", owner: "Same name" },
    { ...target, id: "active", kind: "app", instanceId: "instance-a", task: { state: "active" } },
    { ...target, id: "failed", task: { state: "failed" } },
    { ...target, id: "offline", status: "offline", task: { state: "succeeded" } },
  ];
  for (const filter of ["all", "updates", "attention"]) {
    const groups = groupUpdateTargets(targets, filter);
    const ids = groups.flatMap((group) => group.buckets.flatMap((bucket) => bucket.targets.map((item) => item.id)));
    assert.deepEqual([...ids].sort(), targets.filter((item) => matchesUpdateFilter(item, filter)).map((item) => item.id).sort());
    assert.equal(new Set(ids).size, ids.length);
  }
  const groups = groupUpdateTargets(targets, "all");
  assert.equal(groups[0].id, "active");
  assert.equal(groups.find((group) => group.id === "app").buckets.length, 2);
  // A retryable failure belongs in both actionable updates and needs-attention views.
  assert.equal(matchesUpdateFilter(targets[5], "attention"), true);
  assert.equal(matchesUpdateFilter(targets[5], "updates"), true);
  assert.equal(updateStatusLabel((key) => key, targets[6]), "settings.updateCenter.status.offline");
  assert.equal(updateStatusLabel((key) => key, { ...target, canUpdate: false, task: { state: "succeeded" } }), "settings.updateCenter.status.available");
});

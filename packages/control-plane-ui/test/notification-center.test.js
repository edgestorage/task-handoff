import assert from "node:assert/strict";
import test from "node:test";
import { ref } from "vue";
import { useNotificationCenter } from "../src/apps/control-plane/notifications/useNotificationCenter.ts";
import { NotificationChangedEvent, NotificationExpiredEvent } from "@task-handoff/protocol/node-notifications";
import { NotificationReadChangedEvent } from "@task-handoff/protocol/notification-center";
import { COMPACT_EVENT_ENVELOPE_VERSION, eventTopic, normalizeEventEnvelope, projectEventEnvelope } from "@task-handoff/protocol/events";

const scope = { nodeId: "node", instanceId: "inst" };
function page(revision, revisions, hasMore = false, readRevision = 0) {
  const items = revisions.map((value) => ({ id: `ntf${value}`, revision: value, read: value <= readRevision,
    sessionId: "session", level: "info", title: "New", message: "Message", createdAt: new Date(value * 1000).toISOString() }));
  return { shards: [{ ...scope, items, revision, readRevision, hasMore }], unavailable: [] };
}
function hint(revision) {
  return { type: NotificationChangedEvent, scope, payload: { revision, notificationId: `ntf${revision}` } };
}
const flush = () => new Promise((resolve) => setImmediate(resolve));

test("muted trailing revisions advance the delta cursor but read-all targets the latest visible record", async () => {
  const initial = page(1, [1]);
  const muted = page(2, [], false, 1);
  const read = page(2, [1], false, 2);
  const requests = [];
  const center = useNotificationCenter({
    notifications: async ({ after }) => after === 1 ? muted : requests.length ? read : initial,
    readAllNotifications: async input => {
      requests.push(input);
      return { notificationId: input.notificationId, readRevision: 2, throughRevision: 1 };
    },
  });
  await center.recover();
  center.applyEvent(hint(2));
  await flush();
  assert.equal(center.unread.value, 1);
  assert.deepEqual(center.banners.value, []);
  await center.readAll();
  assert.deepEqual(requests, [{ instanceId: 'inst', notificationId: 'ntf1', revision: 1 }]);
  assert.equal(center.unread.value, 0);
  assert.equal(center.readAllFailed.value, false);
});

test("viewing the latest reply acknowledges only that session's completions, including older pages", async () => {
  const reads = [];
  const acknowledged = Promise.withResolvers();
  const snapshot = page(4, [4, 3], true);
  snapshot.shards[0].items[0].sessionCompletion = true;
  const earlier = page(4, [2, 1]);
  earlier.shards[0].readRevision = 1;
  for (const item of earlier.shards[0].items) item.sessionCompletion = true;
  earlier.shards[0].items[0].sessionId = "other";
  const center = useNotificationCenter({
    notifications: async ({ before }) => before === 3 ? earlier : snapshot,
    readNotification: async ({ instanceId, notificationId, revision }) => {
      reads.push([instanceId, notificationId, revision]);
      await acknowledged.promise;
      return { notificationId, readRevision: reads.length };
    },
  });
  await center.recover();
  const leave = center.viewSession({ ...scope, sessionId: "session" });
  await flush();
  assert.equal(center.unread.value, 4);
  acknowledged.resolve();
  await flush();
  assert.deepEqual(reads, [["inst", "ntf4", 4], ["inst", "ntf1", 1]]);
  assert.equal(center.unread.value, 2);
  assert.deepEqual(center.items.value.filter(item => item.read).map(item => item.id), ["ntf4", "ntf1"]);
  leave();
});

test("a visible session consumes late completions before presentation and leaving restores alerts", async () => {
  const shown = [];
  const reads = [];
  const center = useNotificationCenter({
    notifications: async ({ after }) => {
      if (after === undefined) return page(0, []);
      const delta = page(after + 1, [after + 1], false, reads.length);
      delta.shards[0].items[0].sessionCompletion = true;
      return delta;
    },
    readNotification: async ({ notificationId }) => ({ notificationId, readRevision: reads.push(notificationId) }),
  }, async item => { shown.push(item.id); return false; });
  const leave = center.viewSession({ ...scope, sessionId: "session" });
  await center.recover();
  center.applyEvent(hint(1));
  await flush();
  assert.deepEqual(reads, ["ntf1"]);
  assert.deepEqual(shown, []);
  leave();
  center.applyEvent(hint(2));
  await flush();
  assert.deepEqual(shown, ["ntf2"]);
  assert.equal(center.banners.value.length, 1);
  center.viewSession({ ...scope, nodeId: "other", sessionId: "session" });
  center.viewSession({ ...scope, instanceId: "other", sessionId: "session" });
  await flush();
  assert.equal(center.unread.value, 1);
  center.viewSession({ ...scope, sessionId: "session" });
  await flush();
  assert.deepEqual(reads, ["ntf1", "ntf2"]);
  assert.equal(center.banners.value.length, 0);
  assert.equal(center.unread.value, 0);
});

test("a completion replaces its read or unread predecessor without dropping other alerts or reloading history", async () => {
  for (const read of [false, true]) {
    const snapshot = page(3, [3, 2, 1], false, Number(read));
    const [other, , previous] = snapshot.shards[0].items;
    Object.assign(other, { sessionCompletion: true, sessionId: "other" });
    previous.sessionCompletion = true;
    const delta = page(4, [4], false, 1);
    delta.shards[0].items[0].sessionCompletion = true;
    const dismissed = [];
    const center = useNotificationCenter({ notifications: async ({ after }) => after === 3 ? delta : snapshot },
      undefined, target => dismissed.push(target.id));
    await center.recover();
    center.applyEvent(hint(4));
    await flush();
    assert.deepEqual(center.items.value.map(item => item.revision), [4, 3, 2]);
    assert.equal(center.unread.value, 3);
    assert.deepEqual(center.banners.value.map(item => item.id), ["ntf4"]);
    assert.deepEqual(dismissed, ["ntf1"]);
  }
});

test("failed completion reads stay unread without showing a banner for the open session", async () => {
  const delta = page(2, [1, 2]);
  delta.shards[0].items[0].sessionCompletion = true;
  const center = useNotificationCenter({
    notifications: async ({ after }) => after === undefined ? page(0, []) : delta,
    readNotification: async () => { throw new Error("offline"); },
  });
  center.viewSession({ ...scope, sessionId: "session" });
  await center.recover();
  center.applyEvent(hint(1));
  center.applyEvent(hint(2));
  await flush();
  assert.equal(center.failed.value, true);
  assert.equal(center.unread.value, 2);
  assert.deepEqual(center.banners.value.map(item => item.id), ["ntf2"]);
});

test("an open conversation suppresses only its own completions before the latest reply is readable", async () => {
  const contexts = [];
  const views = [];
  const delta = page(3, [1, 2, 3]);
  const [current, other] = delta.shards[0].items;
  current.sessionCompletion = true;
  Object.assign(other, { sessionCompletion: true, sessionId: "other" });
  const center = useNotificationCenter({
    notifications: async ({ after }) => after === undefined ? page(0, []) : delta,
    readNotification: async () => assert.fail("not at the latest reply"),
  }, async (_item, context) => { contexts.push(context); return false; }, undefined, undefined, keys => views.push(keys));
  await center.recover();
  const leave = center.viewSession({ ...scope, sessionId: "session", canRead: false });
  center.applyEvent(hint(1));
  leave();
  center.applyEvent(hint(2));
  center.applyEvent(hint(3));
  await flush();
  assert.deepEqual(center.banners.value.map(item => item.id), ["ntf2", "ntf3"]);
  assert.deepEqual(contexts.map(context => context.viewed), [true, false, false]);
  assert.deepEqual(views, [[contexts[0].completionKey], []]);
  assert.equal(contexts[2].completionKey, undefined);
  const leaveOther = center.viewSession({ ...scope, sessionId: "other", canRead: false });
  assert.deepEqual(views.at(-1), [contexts[1].completionKey]);
  leaveOther();
  await flush();
  assert.deepEqual(center.banners.value.map(item => item.id), ["ntf3"]);
  assert.equal(center.unread.value, 3);
  assert.equal(center.failed.value, false);
});

test("turning off banners clears visible and pending alerts without disabling desktop or the inbox", async () => {
  const enabled = ref(true);
  const desktop = [];
  const delayed = Promise.withResolvers();
  const center = useNotificationCenter({ notifications: async ({ after }) =>
    after === undefined ? page(0, []) : page(after + 1, [after + 1]) }, async item => {
    desktop.push(item.id);
    return item.revision === 2 ? delayed.promise : false;
  }, undefined, enabled);
  await center.recover();
  center.applyEvent(hint(1));
  center.applyEvent(hint(2));
  await flush();
  assert.deepEqual(center.banners.value.map(item => item.id), ["ntf1"]);
  enabled.value = false;
  assert.deepEqual(center.banners.value, []);
  center.applyEvent(hint(3));
  enabled.value = true;
  delayed.resolve(false);
  await flush();
  assert.deepEqual(center.banners.value, []);
  enabled.value = false;
  center.applyEvent(hint(4));
  await flush();
  assert.deepEqual(center.banners.value, []);
  enabled.value = true;
  center.applyEvent(hint(5));
  await flush();
  assert.deepEqual(center.banners.value.map(item => item.id), ["ntf5"]);
  assert.deepEqual(desktop, ["ntf1", "ntf2", "ntf3", "ntf4", "ntf5"]);
  assert.equal(center.items.value.length, 5);
  assert.equal(center.unread.value, 5);
});

test("expiry clears cached notifications at the same revision without presenting a new alert", async () => {
  const center = useNotificationCenter({ notifications: async ({ instanceId }) => {
    if (!instanceId) return page(2, [2, 1]);
    return { shards: [{ ...page(2, [], false, 2).shards[0], expiredThrough: 2 }], unavailable: [] };
  } });
  await center.recover();
  center.applyEvent({ type: NotificationExpiredEvent, scope, payload: { expiredThrough: 2 } });
  await flush();
  assert.deepEqual(center.items.value, []);
  assert.equal(center.unread.value, 0);
  assert.deepEqual(center.banners.value, []);
});

test("a remote read-all fills the last unread gap even when its boundary was already read", async () => {
  const snapshot = page(2, [2, 1], false, 1);
  for (const item of snapshot.shards[0].items) item.read = item.revision === 2;
  const center = useNotificationCenter({ notifications: async () => snapshot });
  await center.recover();
  center.applyEvent({ type: NotificationReadChangedEvent, scope, payload: { notificationId: "ntf2", readRevision: 2, throughRevision: 2 } });
  await flush();
  assert.ok(center.items.value.every((item) => item.read));
  assert.equal(center.unread.value, 0);
});

test("only confirmed live unread items reach the desktop and a bridge failure falls back to one banner", async () => {
  const presented = [];
  const center = useNotificationCenter({ notifications: async ({ instanceId, after }) => {
    if (!instanceId) return page(1, [1]);
    if (after === undefined) return page(5, [5, 4, 3, 2, 1], false, 2);
    return page(5, [2, 3, 4, 5], false, 2);
  } }, async (item) => {
    presented.push(item);
    if (item.revision === 5) throw new Error("IPC failed");
    return true;
  });
  await center.recover();
  center.applyEvent(hint(2));
  center.applyEvent({ ...hint(3), replay: true });
  center.applyEvent(hint(4));
  center.applyEvent(hint(4));
  center.applyEvent(hint(5));
  await flush();
  assert.deepEqual(presented.map((item) => item.id), ["ntf4", "ntf5"]);
  assert.deepEqual(center.banners.value.map((item) => item.id), ["ntf5"]);
  assert.equal(center.failed.value, false);
  assert.deepEqual(center.resolve({ ...scope, id: "ntf4", revision: 4 }), presented[0]);
  assert.equal(center.resolve({ ...presented[0], nodeId: "another" }), undefined);
  center.reset();
  assert.equal(center.resolve(presented[0]), undefined);
});

test("an expanded background inbox can notify, but a late IPC response cannot restore stale banners", async () => {
  const pending = Promise.withResolvers();
  const revisions = [];
  const center = useNotificationCenter({ notifications: async ({ after }) => after === undefined ? page(1, [1]) : page(3, [2, 3]) },
    async ({ revision }) => { revisions.push(revision); return revision === 2 ? false : pending.promise; });
  await center.recover();
  center.setExpanded(true);
  center.applyEvent(hint(2));
  await flush();
  assert.deepEqual(center.banners.value, []);
  center.setExpanded(false);
  center.applyEvent(hint(3));
  await flush();
  center.reset();
  pending.resolve(false);
  await flush();
  assert.deepEqual(revisions, [2, 3]);
  assert.deepEqual(center.banners.value, []);
});

test("mark all uses the click-time boundary, includes unloaded history and leaves new arrivals unread", async () => {
  const pending = Promise.withResolvers();
  const requests = [];
  const center = useNotificationCenter({
    notifications: async ({ after }) => after === undefined ? page(51, [51, 50], true) : page(52, [52], false, 51),
    readAllNotifications: async (target) => { requests.push(target); return pending.promise; },
  });
  await center.recover();
  const marking = center.readAll();
  center.applyEvent(hint(52));
  pending.resolve({ notificationId: "ntf1", readRevision: 51 });
  await marking;
  await flush();
  assert.deepEqual(requests, [{ instanceId: "inst", notificationId: "ntf51", revision: 51 }]);
  assert.equal(center.hasMore.value, true);
  assert.deepEqual(center.items.value.filter((item) => !item.read).map((item) => item.id), ["ntf52"]);
  assert.equal(center.unread.value, 1);
});

test("mark all applies a queued click boundary offline after a newer notification arrives", async () => {
  const requests = [];
  const center = useNotificationCenter({
    notifications: async ({ after }) => {
      requests.push(after);
      if (requests.length > 2) throw new Error("offline");
      return after === undefined ? page(51, [51, 50], true) : page(52, [52]);
    },
    readAllNotifications: async ({ notificationId, revision }) => ({ notificationId, readRevision: revision, throughRevision: revision }),
  });
  await center.recover();
  center.applyEvent(hint(52));
  await center.readAll();
  assert.deepEqual(requests, [undefined, 51]);
  assert.equal(center.readAllFailed.value, false);
  assert.equal(center.unread.value, 1);
  assert.deepEqual(center.items.value.filter(item => !item.read).map(item => item.id), ["ntf52"]);
});

test("a remote read-all outside the loaded window recovers unread gaps from the server", async () => {
  let requests = 0;
  const fresh = page(5, [5, 4], true, 3);
  fresh.shards[0].items[0].read = true;
  const center = useNotificationCenter({
    notifications: async () => ++requests === 1 ? page(5, [5, 4], true) : fresh,
  });
  await center.recover();
  center.applyEvent({ type: NotificationReadChangedEvent, scope, payload: { notificationId: "ntf2", readRevision: 3, throughRevision: 2 } });
  await flush();
  assert.equal(requests, 2);
  assert.equal(center.items.value[0].read, true);
  assert.equal(center.unread.value, 2);
});

test("mark all keeps failed sources unread and retries only those sources", async () => {
  const first = page(1, [1]).shards[0];
  const requests = [];
  const center = useNotificationCenter({
    notifications: async () => ({ shards: [first, { ...first, instanceId: "second", nodeId: "node2" }], unavailable: [] }),
    readAllNotifications: async ({ instanceId, notificationId }) => {
      requests.push(instanceId);
      if (requests.length === 1) throw new Error("offline");
      return { notificationId, readRevision: 1 };
    },
  });
  await center.recover();
  await center.readAll();
  assert.equal(center.readAllFailed.value, true);
  assert.equal(center.unread.value, 1);
  await center.readAll();
  assert.deepEqual(requests, ["inst", "second", "inst"]);
  assert.equal(center.readAllFailed.value, false);
  assert.equal(center.unread.value, 0);
});

test("workbench compact notification frames deliver a notification and its personal read event", async () => {
  const requests = [];
  const center = useNotificationCenter({ notifications: async ({ after }) => {
    requests.push(after);
    return after === undefined ? page(2, [2, 1], false, 2) : page(3, [3], false, 2);
  } });
  await center.recover();
  const frames = [];
  const origin = { ...scope, agent: "private" };
  const deliver = (type, payload) => {
    const frame = projectEventEnvelope({
      v: 1, id: `event-${type}`, seq: 0, type, topic: eventTopic(type), createdAt: new Date().toISOString(), payload, scope: origin,
    }, COMPACT_EVENT_ENVELOPE_VERSION, { publicScope: true });
    frames.push(frame);
    center.applyEvent(normalizeEventEnvelope(frame));
  };
  deliver(NotificationChangedEvent, hint(3).payload);
  await flush();
  assert.deepEqual(requests, [undefined, 2]);
  assert.deepEqual(center.banners.value.map((item) => item.id), ["ntf3"]);
  deliver(NotificationReadChangedEvent, { notificationId: "ntf3", readRevision: 3 });
  await flush();
  assert.deepEqual(frames.map((frame) => [frame.v, frame.scope]), Array(2).fill([COMPACT_EVENT_ENVELOPE_VERSION, scope]));
  assert.equal(center.unread.value, 0);
  assert.deepEqual(center.banners.value, []);
});

test("only matching live alerts stack, even when a single delta contains several future hints", async () => {
  const center = useNotificationCenter({ notifications: async ({ after }) => after === undefined ? page(1, [1]) : page(7, [2, 3, 4, 5, 6, 7]) });
  await center.recover();
  center.applyEvent(hint(1));
  center.applyEvent({ ...hint(2), replay: true });
  center.applyEvent({ ...hint(3), payload: { revision: 3, notificationId: 'different' } });
  await flush();
  assert.deepEqual(center.banners.value, []);
  for (const revision of [4, 5, 5, 6, 7]) center.applyEvent(hint(revision));
  await flush();
  assert.deepEqual(center.banners.value.map((item) => item.revision), [5, 6, 7]);
  center.dismiss(center.banners.value[0]);
  center.applyEvent(hint(5));
  await flush();
  assert.deepEqual(center.banners.value.map((item) => item.revision), [6, 7]);
  assert.equal(center.unread.value, 7);
  center.applyEvent({ type: NotificationReadChangedEvent, scope, payload: { notificationId: 'ntf7', readRevision: 1 } });
  await flush();
  assert.deepEqual(center.banners.value.map((item) => item.revision), [6]);
  center.setExpanded(true);
  assert.deepEqual(center.banners.value, []);
  await center.recover();
  assert.equal(center.expanded.value, true);
  center.reset();
  assert.equal(center.expanded.value, false);
});

test("opening and closing while the request is pending never shows a delayed duplicate", async () => {
  const pending = Promise.withResolvers();
  const center = useNotificationCenter({ notifications: async ({ after }) => after === undefined ? page(1, [1]) : pending.promise });
  await center.recover();
  center.applyEvent(hint(2));
  await flush();
  center.setExpanded(true);
  center.applyEvent(hint(3));
  center.setExpanded(false);
  pending.resolve(page(3, [2, 3]));
  await flush();
  assert.deepEqual(center.banners.value, []);
  assert.equal(center.unread.value, 3);
});

test("a single-instance center ignores read and notification events from other instances", async () => {
  const requests = [];
  const center = useNotificationCenter({ notifications: async (query) => { requests.push(query); return page(1, [1]); } });
  await center.recover("inst");
  const foreign = { ...scope, instanceId: "other" };
  assert.equal(center.applyEvent({ ...hint(2), scope: foreign }), false);
  assert.equal(center.applyEvent({ type: NotificationReadChangedEvent, scope: foreign, payload: { notificationId: "ntf1", readRevision: 1 } }), false);
  await flush();
  assert.equal(requests.length, 1);
  assert.equal(center.unread.value, 1);
});

test("a hint during recovery drains ordered delta pages, deduplicates and preserves the history cursor", async () => {
  const requests = [];
  const center = useNotificationCenter({ notifications: async (query) => {
    requests.push(query);
    if (query.after === 2) return page(5, [3, 4], true);
    if (query.after === 4) return page(5, [5]);
    if (query.before === 2) return page(5, [1]);
    return page(2, [2], true);
  } });
  const recovery = center.recover();
  center.applyEvent(hint(5));
  center.applyEvent(hint(4));
  await recovery;
  await center.earlier();
  assert.equal(requests.length, 4);
  assert.deepEqual(center.items.value.map((item) => item.revision), [5, 4, 3, 2, 1]);
  assert.equal(center.unread.value, 5);
  assert.equal(center.hasMore.value, false);
});

test("personal read acknowledgement and duplicate event converge; gaps use a new shard snapshot", async () => {
  let calls = 0;
  const center = useNotificationCenter({
    notifications: async () => page(3, [3, 2, 1], false, calls++ ? 3 : 0),
    readNotification: async ({ notificationId }) => ({ notificationId, readRevision: 1 }),
  });
  await center.recover();
  await center.read(center.items.value[2]);
  assert.equal(center.unread.value, 2);
  for (const readRevision of [1, 3]) center.applyEvent({ type: NotificationReadChangedEvent, scope, payload: { notificationId: "ntf1", readRevision } });
  await flush();
  assert.equal(calls, 2);
  assert.equal(center.unread.value, 0);
  assert.ok(center.items.value.every((item) => item.read));
});

test("revoking access cancels stale snapshots and queued events without repopulating the previous user's inbox", async () => {
  const pending = Promise.withResolvers();
  const center = useNotificationCenter({ notifications: () => pending.promise });
  const recovery = center.recover();
  await flush();
  center.applyEvent(hint(3));
  center.reset();
  pending.resolve(page(2, [2, 1]));
  await recovery;
  assert.equal(center.applyEvent(hint(4)), false);
  assert.deepEqual(center.items.value, []);
  assert.equal(center.unread.value, 0);
});

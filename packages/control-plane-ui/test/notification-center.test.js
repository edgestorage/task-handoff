import assert from "node:assert/strict";
import test from "node:test";
import { useNotificationCenter } from "../src/apps/control-plane/notifications/useNotificationCenter.ts";
import { NotificationChangedEvent, NotificationExpiredEvent } from "@task-handoff/protocol/node-notifications";
import { NotificationReadChangedEvent } from "@task-handoff/protocol/notification-center";
import { COMPACT_EVENT_ENVELOPE_VERSION, normalizeEventEnvelope } from "@task-handoff/protocol/events";
import { ControlPlaneEventBus } from "../../control-plane/src/control-plane/events/bus.ts";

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

test("workbench compact subscription delivers a notification and its personal read event", async () => {
  const requests = [];
  const center = useNotificationCenter({ notifications: async ({ after }) => {
    requests.push(after);
    return after === undefined ? page(2, [2, 1], false, 2) : page(3, [3], false, 2);
  } });
  await center.recover();
  const events = new ControlPlaneEventBus();
  const frames = [];
  let subscribe;
  events.connect({ OPEN: 1, readyState: 1, on(name, handler) { if (name === "message") subscribe = handler; },
    send(raw) {
      const frame = JSON.parse(raw);
      frames.push(frame);
      center.applyEvent(normalizeEventEnvelope(frame));
    },
  }, { authorization: { userId: "reader", permissionIds: ["ai-sessions:read"], authorizationRevision: 1 } });
  subscribe(JSON.stringify({ v: 1, type: "subscribe", topics: ["*"], eventEnvelopeVersion: COMPACT_EVENT_ENVELOPE_VERSION }));
  const origin = { ...scope, agent: "private" };
  events.publish(NotificationChangedEvent, hint(3).payload, { scope: origin });
  await flush();
  assert.deepEqual(requests, [undefined, 2]);
  assert.deepEqual(center.banners.value.map((item) => item.id), ["ntf3"]);
  events.publish(NotificationReadChangedEvent, { notificationId: "ntf3", readRevision: 3 }, { scope: origin, principalUserId: "reader" });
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

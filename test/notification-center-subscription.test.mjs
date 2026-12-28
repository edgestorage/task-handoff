import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { COMPACT_EVENT_ENVELOPE_VERSION, normalizeEventEnvelope } from "../packages/protocol/src/events.ts";
import { NotificationChangedEvent } from "../packages/protocol/src/node-notifications.ts";
import { NotificationPreferencesChangedEvent, NotificationReadChangedEvent } from "../packages/protocol/src/notification-center.ts";
import { ControlPlaneEventBus } from "../packages/control-plane/src/control-plane/events/bus.ts";
import { useNotificationCenter } from "../packages/control-plane-ui/src/apps/control-plane/notifications/useNotificationCenter.ts";

function subscribe(bus, userId, permissionIds, center) {
  const frames = [];
  const socket = Object.assign(new EventEmitter(), {
    OPEN: 1,
    readyState: 1,
    send(raw) {
      const frame = JSON.parse(raw);
      frames.push(frame);
      center?.applyEvent(normalizeEventEnvelope(frame));
    },
  });
  bus.connect(socket, { authorization: { userId, permissionIds, authorizationRevision: 1 } });
  socket.emit("message", JSON.stringify({
    v: 1, type: "subscribe", topics: ["*"], eventEnvelopeVersion: COMPACT_EVENT_ENVELOPE_VERSION,
  }));
  return frames;
}

test("compact workbench subscriptions deliver notifications but only the reader receives the read event", async () => {
  const scope = { nodeId: "node", instanceId: "inst" };
  const origin = { ...scope, agent: "private" };
  const item = {
    id: "ntf3", revision: 3, sessionId: "session", read: false, level: "info",
    title: "New", message: "Message", createdAt: "2026-12-24T00:00:00.000Z",
  };
  const requests = [];
  const center = useNotificationCenter({
    async notifications({ after }) {
      requests.push(after);
      const page = after === undefined ? { revision: 2, items: [] } : { revision: 3, items: [item] };
      return { shards: [{ ...scope, ...page, readRevision: 2, hasMore: false }], unavailable: [] };
    },
  });
  await center.recover();
  const bus = new ControlPlaneEventBus();
  const reader = subscribe(bus, "reader", ["ai-sessions:read"], center);
  const other = subscribe(bus, "other", ["ai-sessions:read"]);
  const denied = subscribe(bus, "denied", []);

  bus.publish(NotificationChangedEvent, { notificationId: item.id, revision: item.revision }, { scope: origin });
  await setImmediate();
  assert.deepEqual(requests, [undefined, 2]);
  assert.equal(center.unread.value, 1);
  assert.deepEqual(center.banners.value.map((banner) => banner.id), [item.id]);

  bus.publish(NotificationReadChangedEvent, { notificationId: item.id, readRevision: 3 }, {
    scope: origin, principalUserId: "reader",
  });
  await setImmediate();
  assert.deepEqual(reader.map((frame) => frame.type), [NotificationChangedEvent, NotificationReadChangedEvent]);
  for (const frame of reader) {
    assert.equal(frame.v, COMPACT_EVENT_ENVELOPE_VERSION);
    assert.deepEqual(frame.scope, scope);
  }
  assert.deepEqual(other.map((frame) => frame.type), [NotificationChangedEvent]);
  assert.deepEqual(denied, []);
  assert.equal(center.unread.value, 0);
  assert.deepEqual(center.banners.value, []);
  bus.publish(NotificationPreferencesChangedEvent, { revision: 1 }, { principalUserId: "reader", topic: "ai.sessions" });
  await setImmediate();
  assert.equal(reader.at(-1).type, NotificationPreferencesChangedEvent);
  assert.deepEqual(reader.at(-1).payload, { revision: 1 });
  assert.deepEqual(other.map(frame => frame.type), [NotificationChangedEvent]);
  assert.deepEqual(denied, []);
});

import type { FastifyInstance, FastifyRequest } from "fastify";
import { NotificationChangedEvent, NotificationChangedSchema, NotificationDeviceRequestSchema,
  NotificationExpiredEvent, NotificationExpiredSchema } from "@task-handoff/protocol/node-notifications";
import {
  NotificationCenterQuerySchema, NotificationReadChangedEvent, NotificationReadRequestSchema,
  NotificationPreferencesChangedEvent, NotificationPreferencesMutationSchema,
  NotificationShardSchema, type NotificationShard,
} from "@task-handoff/protocol/notification-center";
import type { ControlPlaneService } from "../application/service.ts";
import { assertCan, instanceScopeAllows } from "../auth/authorization.ts";
import type { ControlPlaneEventBus } from "../events/bus.ts";
import { controlPlaneRequestActor } from "./request-actor.ts";
import { currentPreferences, notificationSourceKey, type NotificationReadScope } from "../notifications/preferences.ts";
import { notificationCenterPages } from "../notifications/center-pages.ts";
import { notificationReadWindows, type ReadWindow } from "../notifications/read-windows.ts";

const path = "/api/ai-sessions/notifications";
const batchSize = 8;
type Source = { id: string; nodeId: string };

function notFound() {
  return Object.assign(new Error("Notification source not found."), { statusCode: 404, code: "NOTIFICATION_SOURCE_NOT_FOUND" });
}

function reader(request: FastifyRequest) {
  const actor = controlPlaneRequestActor(request);
  if (actor?.type !== "user" && actor?.type !== "cloud-account") {
    throw Object.assign(new Error("A signed-in user is required."), { statusCode: 403, code: "NOTIFICATION_USER_REQUIRED" });
  }
  assertCan(actor, "read", { type: "ai-session" });
  return {
    actor,
    userId: actor.type === "user" ? actor.userId : `cloud-account:${actor.accountId}`,
    allows: (source: Source) => instanceScopeAllows(actor.nodeScope, actor.instanceScope, source.id, source.nodeId),
  };
}

export function registerNotificationCenter(app: FastifyInstance, service: Pick<ControlPlaneService,
  "requireControlledInstance" | "listControlledInstances" | "notificationPage" | "notificationDevice" | "notificationReads">, events: ControlPlaneEventBus,
  resolveMobileSession: (request: FastifyRequest) => Promise<{ id: string; userId: string; expiresAt: string } | undefined>) {
  const heads = new Map<string, Source & { revision: number }>();
  const windows = notificationReadWindows();
  function observe(nodeId: string, id: string, revision: number) {
    const key = notificationSourceKey(nodeId, id);
    if ((heads.get(key)?.revision ?? -1) < revision) heads.set(key, { nodeId, id, revision });
  }
  const unsubscribe = events.on(event => {
    const { nodeId, instanceId } = event.scope ?? {};
    if (event.type === NotificationChangedEvent && nodeId && instanceId && !event.replay) {
      const parsed = NotificationChangedSchema.safeParse(event.payload);
      if (parsed.success) observe(nodeId, instanceId, parsed.data.revision);
    } else if (event.type === NotificationExpiredEvent && nodeId && instanceId) {
      const parsed = NotificationExpiredSchema.safeParse(event.payload);
      if (parsed.success) windows.expire(nodeId, instanceId, parsed.data.expiredThrough);
    } else if (event.type === "instance.deleted" && instanceId) {
      windows.remove(nodeId, instanceId);
      for (const [key, source] of heads) if (source.id === instanceId && (!nodeId || source.nodeId === nodeId)) heads.delete(key);
    } else if (event.type === "node.deleted" || event.type === "node.connection.updated") {
      if (event.type === "node.connection.updated" && (event.payload as { connectionPhase?: string })?.connectionPhase === "healthy") return;
      const id = nodeId ?? (event.payload as { nodeId?: string })?.nodeId;
      if (id && event.type === "node.deleted") windows.remove(id);
      for (const [key, source] of heads) if (source.nodeId === id) heads.delete(key);
    }
  });
  app.addHook("onClose", async () => unsubscribe());
  const centerPage = notificationCenterPages(service, observe);
  app.get(`${path}/preferences`, async (request, reply) => {
    reply.header("cache-control", "private, no-store");
    return { data: currentPreferences(await service.notificationReads.preferences(reader(request).userId)) };
  });
  app.patch(`${path}/preferences`, async (request, reply) => {
    reply.header("cache-control", "private, no-store");
    const { userId, allows } = reader(request);
    const input = NotificationPreferencesMutationSchema.safeParse(request.body);
    if (!input.success) return reply.code(400).send({ code: "INVALID_NOTIFICATION_PREFERENCES" });
    const through = Object.fromEntries([...heads].filter(([, source]) => allows(source)).map(([key, source]) => [key, source.revision]));
    const data = await service.notificationReads.updatePreferences(userId, input.data, through);
    if (data.revision !== input.data.expectedRevision) events.publish(NotificationPreferencesChangedEvent,
      { revision: data.revision }, { principalUserId: userId, topic: "ai.sessions" });
    return { data };
  });
  async function reads(scope: NotificationReadScope, page: ReadWindow, mark?: { revision: number; all: boolean }) {
    const { nodeId, instanceId } = scope;
    const expiredThrough = page.expiredThrough ?? 0;
    if (expiredThrough) await service.notificationReads.prune(scope, expiredThrough);
    let legacy: Map<string, number> | undefined;
    if (await service.notificationReads.hasLegacy(scope)) {
      legacy = new Map();
      let after = mark?.all ? mark.revision : expiredThrough;
      while (after < page.revision) {
        const batch = await service.notificationPage(nodeId, instanceId, { after, limit: 100 });
        if ((batch.expiredThrough ?? 0) > expiredThrough || batch.revision < page.revision || !batch.items.length) {
          throw Object.assign(new Error("Notification history changed during migration."), { statusCode: 409 });
        }
        for (const item of batch.items) legacy.set(item.id, item.revision);
        after = batch.items.at(-1)!.revision;
      }
    }
    const { through, sparse, changed } = await service.notificationReads.resolve(scope, { expiredThrough, mark, legacy });
    const covered = new Set([...sparse].filter(revision => revision <= page.revision));
    for (const revision of page.supersededRevisions ?? []) {
      if (revision > through) covered.add(revision);
    }
    return { through, sparse, changed, readRevision: Math.min(through, page.revision) + covered.size };
  }
  app.post(`${path}/device`, async (request, reply) => {
    reply.header("cache-control", "private, no-store");
    const { actor, userId } = reader(request);
    const input = NotificationDeviceRequestSchema.safeParse(request.body);
    if (!input.success) throw notFound();
    const session = actor.type === "user" ? await resolveMobileSession(request) : undefined;
    const authorityId = actor.type === "cloud-account" ? actor.deviceTrustPinId : session?.id;
    if (!authorityId || (actor.type === "user" && session?.userId !== userId)) throw notFound();
    return { data: await service.notificationDevice({ principal: userId, authorityId, authorityExpiresAt: session?.expiresAt }, input.data.device) };
  });
  app.get(path, async (request, reply) => {
    reply.header("cache-control", "private, no-store");
    const { userId, allows } = reader(request);
    const history = await service.notificationReads.preferences(userId);
    const query = NotificationCenterQuerySchema.parse(request.query);
    const sources = query.instanceId ? [await service.requireControlledInstance(query.instanceId)]
      : (await service.listControlledInstances()).filter(allows)
        .filter(({ id }) => !query.cursor || id > query.cursor)
        .sort((left, right) => left.id < right.id ? -1 : left.id > right.id ? 1 : 0);
    if (query.instanceId && !allows(sources[0])) throw notFound();
    const batch = sources.slice(0, batchSize);
    const pages = await Promise.allSettled(batch.map(async ({ id: instanceId, nodeId }) => {
      const page = await centerPage({ nodeId, id: instanceId }, history, {
        before: query.before, after: query.after, limit: query.limit ?? (query.instanceId ? 50 : 10),
      });
      const scope = { userId, nodeId, instanceId };
      const { through, sparse, readRevision } = await reads(scope, page);
      const shard = NotificationShardSchema.parse({ nodeId, instanceId, revision: page.revision, expiredThrough: page.expiredThrough,
        readRevision, hasMore: page.hasMore,
        items: page.items.map((item) => ({ ...item, read: item.revision <= through || sparse.has(item.revision) })),
      });
      windows.observe(scope, page);
      return shard;
    }));
    const shards: NotificationShard[] = [];
    const unavailable: string[] = [];
    for (const [index, result] of pages.entries()) {
      if (result.status === "fulfilled") shards.push(result.value);
      else if (query.instanceId) throw result.reason;
      else if (result.reason?.code !== "NODE_NOTIFICATIONS_UNSUPPORTED") unavailable.push(batch[index].id);
    }
    return { data: { shards, unavailable, preferences: currentPreferences(history), ...(sources.length > batchSize && { nextCursor: batch.at(-1)!.id }) } };
  });
  async function markRead(request: FastifyRequest, all: boolean) {
    const { userId, allows } = reader(request);
    const { notificationId, instanceId, revision } = NotificationReadRequestSchema.parse(request.body);
    const source = await service.requireControlledInstance(instanceId);
    if (!allows(source)) throw notFound();
    const { nodeId } = source;
    const scope = { userId, nodeId, instanceId };
    let window = windows.lookup(scope, revision, notificationId);
    if (!window) {
      const page = await centerPage(source, await service.notificationReads.preferences(userId), { after: revision - 1, limit: 1 });
      if (page.items[0]?.id !== notificationId || page.items[0].revision !== revision) throw notFound();
      windows.observe(scope, page);
      window = windows.lookup(scope, revision, notificationId);
      if (!window) throw notFound();
    }
    const { changed, readRevision } = await reads(scope, window, { revision, all });
    const data = { notificationId, readRevision, ...(all && { throughRevision: revision }) };
    if (changed) events.publish(NotificationReadChangedEvent, data, { scope: { nodeId, instanceId }, principalUserId: userId });
    return { data };
  }
  app.post(`${path}/read`, (request) => markRead(request, false));
  app.post(`${path}/read-all`, (request) => markRead(request, true));
}

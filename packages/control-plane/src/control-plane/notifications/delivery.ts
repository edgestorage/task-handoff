import { NotificationChangedEvent, NotificationChangedSchema, NotificationExpiredEvent, NotificationExpiredSchema,
} from "@task-handoff/protocol/node-notifications";
import { acceptsNotification } from "./preferences.ts";
import type { ControlPlaneService } from "../application/service.ts";
import type { PushTask } from "../auth/database/notification-push.ts";
import type { ControlPlaneEventBus } from "../events/bus.ts";
import { ControlPlaneNotificationDevices, type PushOptions, type Source } from "./devices.ts";
import { notificationGateway } from "./gateway.ts";
import { ActivityDelivery } from "./activities.ts";

type Inbox = Pick<ControlPlaneService, "notificationPage" | "getNodeNotificationPolicy" | "listControlledInstances" | "requireControlledInstance">;
type LiveHint = { notificationId: string; revision: number; receivedAt: number };
const day = 86_400_000;

export class NotificationDelivery {
  readonly devices: ControlPlaneNotificationDevices;
  private readonly inbox: Inbox;
  private readonly abort = new AbortController();
  private readonly unsubscribe: () => void;
  private readonly work = new Map<string, Promise<void>>();
  private timer?: ReturnType<typeof setTimeout>;
  private running?: Promise<void>;
  private changed = false;
  private readonly warn: () => void;

  constructor(options: PushOptions & { inbox: Inbox & Partial<Pick<ControlPlaneService, "listAiSessions" | "cachedControlledInstanceAccess" | "getAiSessionActiveMessage">>; events: ControlPlaneEventBus; warn: () => void }) {
    this.devices = new ControlPlaneNotificationDevices(options);
    if (options.inbox.listAiSessions && options.inbox.cachedControlledInstanceAccess) {
      this.devices.activities = new ActivityDelivery(options, {
        cachedControlledInstanceAccess: options.inbox.cachedControlledInstanceAccess.bind(options.inbox),
        listAiSessions: options.inbox.listAiSessions.bind(options.inbox),
        getAiSessionActiveMessage: options.inbox.getAiSessionActiveMessage?.bind(options.inbox),
      }, options.warn, options.events);
    }
    this.devices.wake = () => this.wake();
    this.inbox = options.inbox;
    this.warn = options.warn;
    this.unsubscribe = options.events.on((event) => {
      if (this.devices.activities?.messages.changed(event)) this.devices.activities.schedule();
      if (event.type === "node.deleted" || event.type === "instance.deleted" || event.type === "instance.created") this.devices.activities?.schedule();
      const deleted = event.type === "node.deleted" ? (event.payload as { nodeId?: string }).nodeId : undefined;
      const nodeId = deleted ?? event.scope?.nodeId;
      const instanceId = event.scope?.instanceId;
      if (!nodeId) return;
      if (event.type === NotificationExpiredEvent && instanceId) {
        const hint = NotificationExpiredSchema.safeParse(event.payload);
        if (hint.success) void options.database.notificationReads.prune({ nodeId, instanceId }, hint.data.expiredThrough).catch(this.warn);
      } else if (event.type === NotificationChangedEvent && instanceId) {
        const hint = NotificationChangedSchema.safeParse(event.payload);
        if (!hint.success) return;
        const { notificationId, revision } = hint.data;
        const pending = this.sync({ nodeId, instanceId }, event.replay ? undefined : { notificationId, revision, receivedAt: Date.now() });
        this.devices.enqueuing.set(notificationId, pending);
        void pending.catch(this.warn).finally(() => {
          if (this.devices.enqueuing.get(notificationId) === pending) this.devices.enqueuing.delete(notificationId);
        });
      } else if (event.type === "node.deleted") {
        void this.store.cancelNode(nodeId).catch(this.warn);
      }
    });
    this.wake();
  }

  private get store() { return this.devices.options.database.notificationPush; }

  async recover(nodeId?: string) {
    this.devices.activities?.schedule();
    const reads = this.devices.options.database.notificationReads;
    const sparse = await reads.sparseSources(nodeId);
    const push = (await this.store.devices()).length > 0;
    if ((!push && !sparse.length) || this.abort.signal.aborted) return;
    const needsCleanup = new Map(sparse.map((source) => [source.instanceId, source.nodeId]));
    const sources = await this.inbox.listControlledInstances();
    for (const source of sources) {
      if (this.abort.signal.aborted) return;
      if (nodeId && nodeId !== source.nodeId) continue;
      const scope = { nodeId: source.nodeId, instanceId: source.id };
      if (needsCleanup.get(source.id) === source.nodeId) {
        await this.inbox.notificationPage(source.nodeId, source.id, { limit: 1 })
          .then((page) => reads.prune(scope, page.expiredThrough ?? 0)).catch(this.warn);
      }
      if (push) await this.sync(scope).catch((error) => {
        if (error?.code !== "NODE_NOTIFICATIONS_UNSUPPORTED") this.warn();
      });
    }
  }

  sync(source: Source, live?: LiveHint) {
    const key = JSON.stringify([source.nodeId, source.instanceId]);
    const previous = this.work.get(key) ?? Promise.resolve();
    const current = previous.catch(this.warn).then(() => this.snapshot(key, source, live)).finally(() => {
      if (this.work.get(key) === current) this.work.delete(key);
    });
    this.work.set(key, current);
    return current;
  }

  private async snapshot(key: string, source: Source, live?: LiveHint) {
    if (this.abort.signal.aborted) return;
    const { database, allows } = this.devices.options;
    const rows = await this.store.devices();
    if (!rows.length) return;
    const allowed = [];
    for (const row of rows) if (this.devices.grant(row) && await allows(row, source)) allowed.push(row);
    if (!allowed.length) return;
    const histories = new Map(await Promise.all([...new Set(allowed.map(row => row.principal))].map(async principal =>
      [principal, await database.notificationReads.preferences(principal)] as const)));
    let after = await this.store.cursor(key);
    if (after === undefined) {
      const first = await this.inbox.notificationPage(source.nodeId, source.instanceId, { limit: 1 });
      after = first.revision;
      const earliest = Math.max(Date.now() - day, Math.min(...allowed.map((row) => Date.parse(row.activatedAt))));
      let page = first;
      while (page.items.length && !this.abort.signal.aborted) {
        const oldest = page.items.at(-1)!;
        const boundary = page.items.find((item) => Date.parse(item.createdAt) < earliest);
        after = boundary?.revision ?? oldest.revision - 1;
        if (boundary || !page.hasMore || after === 0) break;
        page = await this.inbox.notificationPage(source.nodeId, source.instanceId, { before: oldest.revision, limit: 100 });
      }
      if (live) after = Math.min(after, live.revision - 1);
      await this.store.advance(key, after);
    }
    while (!this.abort.signal.aborted) {
      const page = await this.inbox.notificationPage(source.nodeId, source.instanceId, { after, limit: 50 });
      const floor = page.expiredThrough ?? 0;
      if (!page.items.length) {
        if (floor > after) await this.store.advance(key, floor);
        return;
      }
      after = Math.max(after, floor);
      const tasks: PushTask[] = [];
      for (const item of page.items) {
        if (item.instanceId !== source.instanceId || item.revision !== after + 1) throw new Error("Notification revision gap");
        after = item.revision;
        const received = live && item.id === live.notificationId && item.revision === live.revision ? live.receivedAt : Date.parse(item.createdAt);
        const expires = received + day;
        for (const row of allowed) {
          if (expires <= Date.now() || received < Date.parse(row.activatedAt) || !acceptsNotification(histories.get(row.principal)!, source.nodeId, item, true)) continue;
          tasks.push({ ...source, grantRevision: row.revision, notificationId: item.id, revision: item.revision,
            dueAt: new Date(Date.now() + (this.devices.isForeground(row.revision) ? 2500 : 0)).toISOString(),
            expiresAt: new Date(expires).toISOString(), attempts: 0 });
        }
      }
      const revision = after;
      await database.transaction(async ({ notificationPush }) => {
        const active = new Set((await notificationPush.devices()).map((row) => row.revision));
        for (let index = 0; index < tasks.length; index += 100) {
          const batch = tasks.slice(index, index + 100).filter((task) => active.has(task.grantRevision));
          for (const task of batch) if (!this.devices.isForeground(task.grantRevision)) task.dueAt = new Date().toISOString();
          await notificationPush.enqueue(batch);
        }
        await notificationPush.advance(key, revision);
      });
      this.wake();
      if (!page.hasMore) return;
    }
  }

  private wake() {
    if (this.abort.signal.aborted) return;
    clearTimeout(this.timer);
    if (this.running) { this.changed = true; return; }
    this.running = this.drain().catch(this.warn).finally(() => {
      this.running = undefined;
      if (this.changed) { this.changed = false; this.wake(); }
    });
  }

  private async drain() {
    while (!this.abort.signal.aborted) {
      const task = await this.store.first();
      if (!task || this.abort.signal.aborted) return;
      const delay = Date.parse(task.dueAt) - Date.now();
      if (delay > 0) {
        this.timer = setTimeout(() => this.wake(), delay);
        this.timer.unref?.();
        return;
      }
      const outcome = await this.send(task).catch(() => "retry" as const);
      if (this.abort.signal.aborted) return;
      if (outcome === "retry" && Date.parse(task.expiresAt) > Date.now()) {
        const backoff = Math.min(60_000, 1000 * 2 ** task.attempts);
        await this.store.retry(task, new Date(Date.now() + backoff).toISOString());
      } else if (outcome === "revoked") await this.store.remove(task.grantRevision);
      else await this.store.finish(task.grantRevision, task.notificationId);
    }
  }

  private async send(task: PushTask) {
    const { allows, signer, fetchImpl } = this.devices.options;
    const row = await this.store.lookup(task.grantRevision);
    if (!row || !this.devices.grant(row) || Date.parse(task.expiresAt) <= Date.now() || !await allows(row, task)) return "rejected";
    const source = await this.inbox.requireControlledInstance(task.instanceId);
    if (source.nodeId !== task.nodeId) return "rejected";
    const page = await this.inbox.notificationPage(task.nodeId, task.instanceId, { after: task.revision - 1, limit: 1 });
    const notification = page.items[0];
    if (notification?.id !== task.notificationId || notification.revision !== task.revision || notification.instanceId !== task.instanceId) return "rejected";
    if (!notification.sessionCompletion && !(await this.inbox.getNodeNotificationPolicy(task.nodeId)).enabled) return "rejected";
    const submit = notificationGateway({ origin: row.origin, fetchImpl, authorize: async () => {
      const recipient = this.devices.grant(row);
      if (recipient && await allows(row, task) && await this.store.pending(row.revision, notification.id)
        && acceptsNotification(await this.devices.options.database.notificationReads.preferences(row.principal), task.nodeId, notification, true)) return { signer, recipient };
    } });
    return submit({ notification, delivery: { ...task, installationId: row.installationId }, expiresAt: Date.parse(task.expiresAt), signal: this.abort.signal });
  }

  async close() {
    this.unsubscribe();
    this.abort.abort();
    clearTimeout(this.timer);
    await Promise.allSettled([...this.work.values(), this.running, this.devices.activities?.close()]);
  }
}

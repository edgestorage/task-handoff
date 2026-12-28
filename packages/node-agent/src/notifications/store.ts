import { z } from "zod";
import { createEntityId } from "@task-handoff/protocol/control-plane";
import { NodeNotificationSchema as recordSchema, NodeNotificationQuerySchema, NotificationScopeSchema, NotificationPolicySchema, type NotificationPolicyMutation } from "@task-handoff/protocol/node-notifications";
import { SendNotificationInputSchema } from "@task-handoff/protocol/notification-agent-tools";
import type { NodeAgentDatabase } from "../persistence/database.ts";

const identity = z.string().min(1);
const sourceSchema = NotificationScopeSchema.extend({ invocationId: z.string().trim().min(1) });
const quotaSchema = z.object({ windowMs: z.int().positive(), perNode: z.int().positive(), perSession: z.int().positive() });
const pageSchema = NodeNotificationQuerySchema.safeExtend({ instanceId: identity });
const retentionMs = 3 * 86_400_000;
const retainedCount = 1_000;

export type NotificationSource = z.infer<typeof sourceSchema>;
export type NodeNotification = z.infer<typeof recordSchema>;
export type NotificationQuota = z.infer<typeof quotaSchema>;

// Agent request IDs are trimmed at ingress, so this prefix cannot collide with current or historical calls.
const completionPrefix = "\nsession-completion:";
const projection = `id, instance_id AS instanceId, session_id AS sessionId, revision, invocation_id AS invocationId,
  title, message, level, created_at AS createdAt`;

function record(row: Record<string, unknown>) {
  return recordSchema.parse(typeof row.invocationId === "string" && row.invocationId.startsWith(completionPrefix)
    ? { ...row, title: excerpt(String(row.title), recordSchema.shape.title.maxLength!), sessionCompletion: true } : row);
}

function excerpt(text: string, limit: number) {
  if (text.length <= limit) return text;
  const prefix = text.slice(0, limit - 1);
  return `${prefix.replace(/[\uD800-\uDBFF]$/, "").trimEnd()}…`;
}

export class NodeNotificationStore {
  private readonly client: NodeAgentDatabase["client"];
  private readonly now: () => number;
  private nextExpiry = Infinity;
  private timer?: NodeJS.Timeout;
  private expired?: (instanceId: string, expiredThrough: number) => void;

  constructor(database: NodeAgentDatabase, now = Date.now) {
    this.client = database.client;
    this.now = now;
    const excess = this.client.prepare(`SELECT instance_id, MAX(revision) - ? AS boundary
      FROM na_notifications GROUP BY instance_id HAVING COUNT(*) > ?`).all(retainedCount, retainedCount);
    for (const row of excess) this.trim(String(row.instance_id), Number(row.boundary));
    this.schedule();
    this.expireDue();
  }

  watchExpiry(listener: NonNullable<NodeNotificationStore["expired"]>) {
    this.expired = listener;
    this.schedule();
    return () => {
      clearTimeout(this.timer);
      this.expired = undefined;
    };
  }

  private schedule() {
    clearTimeout(this.timer);
    const first = this.client.prepare("SELECT MIN(created_at) AS oldest FROM na_notifications").get()?.oldest;
    this.nextExpiry = first ? Date.parse(String(first)) + retentionMs : Infinity;
    if (!first || !this.expired) return;
    this.timer = setTimeout(() => {
      if (!this.expireDue()) this.schedule();
    }, this.nextExpiry - this.now());
    this.timer.unref();
  }

  private expireDue() {
    const now = this.now();
    if (now < this.nextExpiry) return false;
    const due = this.client.prepare(`SELECT instance_id, MAX(revision) AS boundary FROM na_notifications
      WHERE created_at <= ? GROUP BY instance_id`).all(new Date(now - retentionMs).toISOString());
    for (const row of due) {
      const instanceId = String(row.instance_id);
      const boundary = Number(row.boundary);
      if (this.trim(instanceId, boundary)) this.expired?.(instanceId, boundary);
    }
    this.schedule();
    return true;
  }

  private trim(instanceId: string, boundary: number) {
    this.client.exec("SAVEPOINT notification_trim");
    try {
      const removed = this.client.prepare("DELETE FROM na_notifications WHERE instance_id = ? AND revision <= ?").run(instanceId, boundary);
      if (removed.changes) this.client.prepare(`INSERT INTO na_notification_retention VALUES (?, ?)
        ON CONFLICT(instance_id) DO UPDATE SET expired_through = excluded.expired_through`).run(instanceId, boundary);
      this.client.exec("RELEASE notification_trim");
      return Boolean(removed.changes);
    } catch (error) {
      this.client.exec("ROLLBACK TO notification_trim; RELEASE notification_trim");
      throw error;
    }
  }

  private bounds(instanceId: string) {
    const expiredThrough = Number(this.client.prepare(`SELECT expired_through FROM na_notification_retention
      WHERE instance_id = ?`).get(instanceId)?.expired_through ?? 0);
    const revision = Number(this.client.prepare(`SELECT MAX(revision) AS revision FROM na_notifications
      WHERE instance_id = ?`).get(instanceId)?.revision ?? expiredThrough);
    return { revision, expiredThrough };
  }

  policy() {
    const row = this.client.prepare("SELECT enabled, revision FROM na_notification_policy WHERE singleton = 1").get();
    // Compatibility for v0.0.83: older Control Planes check this flag before delivering completion records.
    return NotificationPolicySchema.parse({ enabled: row?.enabled === 1, sessionCompletion: true, revision: row?.revision });
  }

  updatePolicy({ enabled, sessionCompletion, expectedRevision }: NotificationPolicyMutation) {
    if (sessionCompletion === false) throw Object.assign(new Error("Completion preferences belong to the Control Plane."), {
      statusCode: 409, code: "SESSION_COMPLETION_NOTIFICATIONS_AUTOMATIC",
    });
    const result = this.client.prepare(
      `UPDATE na_notification_policy SET enabled = ?, revision = revision + 1 WHERE singleton = 1 AND revision = ?`,
    ).run(Number(enabled), expectedRevision);
    if (!result.changes) {
      throw Object.assign(new Error("Notification policy changed."), { code: "NOTIFICATION_POLICY_CONFLICT", statusCode: 409 });
    }
    return this.policy();
  }

  accept(source: NotificationSource, input: unknown, quota?: NotificationQuota) {
    return this.insert(sourceSchema.parse(source), input, quota);
  }

  acceptCompletion(instanceId: string, sessionId: string, turnId: string, title: string, message?: string) {
    const fields = SendNotificationInputSchema.shape;
    return this.insert({ instanceId, sessionId, invocationId: completionPrefix + turnId }, {
      title: excerpt(title, fields.title.maxLength!), message: excerpt(message || "Session completed", fields.message.maxLength!), level: "success",
    });
  }

  private insert({ instanceId, sessionId, invocationId }: NotificationSource, input: unknown, quota?: NotificationQuota) {
    const { title, message, level } = SendNotificationInputSchema.parse(input);
    this.expireDue();
    let notification: NodeNotification;
    let removed = false;
    this.client.exec("BEGIN IMMEDIATE");
    try {
      const existing = this.client.prepare(`SELECT ${projection} FROM na_notifications
        WHERE instance_id = ? AND session_id = ? AND invocation_id = ?`).get(instanceId, sessionId, invocationId);
      if (existing) {
        const notification = record(existing);
        if (!notification.sessionCompletion && (notification.title !== title || notification.message !== message || notification.level !== level)) {
          throw Object.assign(new Error("Notification invocation already has different content."), {
            code: "NOTIFICATION_INVOCATION_CONFLICT", statusCode: 409,
          });
        }
        this.client.exec("COMMIT");
        return { notification, created: false };
      }
      const now = this.now();
      if (quota) {
        const { windowMs, perNode, perSession } = quotaSchema.parse(quota);
        const counts = this.client.prepare(`SELECT COUNT(*) AS total,
          COUNT(*) FILTER (WHERE instance_id = ? AND session_id = ?) AS sessionTotal
          FROM na_notifications WHERE created_at > ? AND instr(invocation_id, ?) <> 1`)
          .get(instanceId, sessionId, new Date(now - windowMs).toISOString(), completionPrefix);
        if (Number(counts?.total) >= perNode || Number(counts?.sessionTotal) >= perSession) {
          throw Object.assign(new Error("Notification rate limit reached."), { code: "NOTIFICATION_RATE_LIMITED", statusCode: 429 });
        }
      }
      const id = createEntityId("ntf");
      const { revision, expiredThrough } = this.bounds(instanceId);
      notification = record(this.client.prepare(`INSERT INTO na_notifications
        (id, instance_id, session_id, invocation_id, revision, title, message, level, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        RETURNING ${projection}`).get(id, instanceId, sessionId, invocationId, revision + 1, title, message, level, new Date(now).toISOString())!);
      const boundary = notification.revision - retainedCount;
      if (boundary > expiredThrough) removed = this.trim(instanceId, boundary);
      this.client.exec("COMMIT");
    } catch (error) {
      this.client.exec("ROLLBACK");
      throw error;
    }
    this.schedule();
    if (removed) this.expired?.(instanceId, notification.revision - retainedCount);
    return { notification, created: true };
  }

  page(input: z.input<typeof pageSchema>) {
    const { instanceId, before, after, limit, view } = pageSchema.parse(input);
    this.expireDue();
    const { revision, expiredThrough } = this.bounds(instanceId);
    const supersededRevisions = view === "center" ? this.client.prepare(`SELECT revision FROM (
      SELECT revision, MAX(revision) OVER (PARTITION BY session_id) AS latest FROM na_notifications
      WHERE instance_id = ? AND instr(invocation_id, ?) = 1
    ) WHERE revision < latest ORDER BY revision`).all(instanceId, completionPrefix).map(row => Number(row.revision)) : [];
    const range = after !== undefined ? "revision > ? ORDER BY revision ASC" : "revision < ? ORDER BY revision DESC";
    const exclude = supersededRevisions.length ? "AND revision NOT IN (SELECT value FROM json_each(?))" : "";
    const rows = this.client.prepare(`SELECT ${projection} FROM na_notifications WHERE instance_id = ? ${exclude} AND ${range} LIMIT ?`)
      .all(instanceId, ...(exclude ? [JSON.stringify(supersededRevisions)] : []), after ?? before ?? Number.MAX_SAFE_INTEGER, limit + 1);
    const items = rows.slice(0, limit).map(record);
    return { revision, ...(expiredThrough > 0 && { expiredThrough }), ...(supersededRevisions.length > 0 && { supersededRevisions }),
      items, hasMore: rows.length > limit };
  }
}

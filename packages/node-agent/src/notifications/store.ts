import { z } from "zod";
import { createEntityId } from "@task-handoff/protocol/control-plane";
import { NodeNotificationSchema as recordSchema, NodeNotificationQuerySchema, NotificationScopeSchema, NotificationPolicySchema, type NotificationPolicyMutation } from "@task-handoff/protocol/node-notifications";
import { SendNotificationInputSchema } from "@task-handoff/protocol/notification-agent-tools";
import type { NodeAgentDatabase } from "../persistence/database.ts";

const identity = z.string().min(1);
const sourceSchema = NotificationScopeSchema.extend({ invocationId: identity });
const quotaSchema = z.object({ windowMs: z.int().positive(), perNode: z.int().positive(), perSession: z.int().positive() });
const pageSchema = NodeNotificationQuerySchema.safeExtend({ instanceId: identity });

export type NotificationSource = z.infer<typeof sourceSchema>;
export type NodeNotification = z.infer<typeof recordSchema>;
export type NotificationQuota = z.infer<typeof quotaSchema>;

const projection = `id, instance_id AS instanceId, session_id AS sessionId, revision,
  title, message, level, created_at AS createdAt`;

export class NodeNotificationStore {
  private readonly client: NodeAgentDatabase["client"];
  private readonly now: () => number;

  constructor(database: NodeAgentDatabase, now = Date.now) {
    this.client = database.client;
    this.now = now;
  }

  policy() {
    const row = this.client.prepare("SELECT enabled, revision FROM na_notification_policy WHERE singleton = 1").get();
    return NotificationPolicySchema.parse({ enabled: row?.enabled === 1, revision: row?.revision });
  }

  updatePolicy({ enabled, expectedRevision }: NotificationPolicyMutation) {
    const result = this.client.prepare(
      "UPDATE na_notification_policy SET enabled = ?, revision = revision + 1 WHERE singleton = 1 AND revision = ?",
    ).run(Number(enabled), expectedRevision);
    if (!result.changes) {
      throw Object.assign(new Error("Notification policy changed."), { code: "NOTIFICATION_POLICY_CONFLICT", statusCode: 409 });
    }
    return { enabled, revision: expectedRevision + 1 };
  }

  accept(source: NotificationSource, input: unknown, quota?: NotificationQuota) {
    const { instanceId, sessionId, invocationId } = sourceSchema.parse(source);
    const { title, message, level } = SendNotificationInputSchema.parse(input);
    this.client.exec("BEGIN IMMEDIATE");
    try {
      const existing = this.client.prepare(`SELECT ${projection} FROM na_notifications
        WHERE instance_id = ? AND session_id = ? AND invocation_id = ?`).get(instanceId, sessionId, invocationId);
      if (existing) {
        const notification = recordSchema.parse(existing);
        if (notification.title !== title || notification.message !== message || notification.level !== level) {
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
          FROM na_notifications WHERE created_at > ?`).get(instanceId, sessionId, new Date(now - windowMs).toISOString());
        if (Number(counts?.total) >= perNode || Number(counts?.sessionTotal) >= perSession) {
          throw Object.assign(new Error("Notification rate limit reached."), { code: "NOTIFICATION_RATE_LIMITED", statusCode: 429 });
        }
      }
      const id = createEntityId("ntf");
      const notification = recordSchema.parse(this.client.prepare(`INSERT INTO na_notifications
        (id, instance_id, session_id, invocation_id, revision, title, message, level, created_at)
        VALUES (?, ?, ?, ?, (SELECT COALESCE(MAX(revision), 0) + 1 FROM na_notifications WHERE instance_id = ?), ?, ?, ?, ?)
        RETURNING ${projection}`).get(id, instanceId, sessionId, invocationId, instanceId, title, message, level, new Date(now).toISOString()));
      this.client.exec("COMMIT");
      return { notification, created: true };
    } catch (error) {
      this.client.exec("ROLLBACK");
      throw error;
    }
  }

  page(input: z.input<typeof pageSchema>) {
    const { instanceId, before, after, limit } = pageSchema.parse(input);
    const revision = Number(this.client.prepare(`SELECT MAX(revision) AS revision FROM na_notifications
      WHERE instance_id = ?`).get(instanceId)?.revision ?? 0);
    const range = after !== undefined ? "revision > ? ORDER BY revision ASC" : "revision < ? ORDER BY revision DESC";
    const rows = this.client.prepare(`SELECT ${projection} FROM na_notifications WHERE instance_id = ? AND ${range} LIMIT ?`)
      .all(instanceId, after ?? before ?? Number.MAX_SAFE_INTEGER, limit + 1);
    const items = rows.slice(0, limit).map((row) => recordSchema.parse(row));
    return { revision, items, hasMore: rows.length > limit };
  }
}

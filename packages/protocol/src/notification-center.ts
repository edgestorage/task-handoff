import { z } from "zod";
import { SendNotificationInputSchema } from "./notification-agent-tools.ts";

const id = z.string().min(1);
const version = z.int().nonnegative();
export const NotificationReadChangedEvent = "ai-session.notification.read";
export const NotificationPreferencesChangedEvent = "ai-session.notification.preferences-changed";
export const NotificationPreferencesChangedSchema = z.object({ revision: z.int().positive() });
export const NotificationPreferencesSchema = z.object({
  sessionCompletion: z.boolean(), agent: z.boolean(), revision: version,
});
export const NotificationPreferencesMutationSchema = NotificationPreferencesSchema.omit({ revision: true }).extend({ expectedRevision: version });
export type NotificationPreferences = z.infer<typeof NotificationPreferencesSchema>;
export type NotificationPreferencesMutation = z.infer<typeof NotificationPreferencesMutationSchema>;
export const NotificationReadRequestSchema = z.object({
  instanceId: id, notificationId: id, revision: z.int().positive(),
});
export const NotificationReadResultSchema = z.object({
  notificationId: id, readRevision: z.int().positive(), throughRevision: z.int().positive().optional(),
});
export const NotificationCenterItemSchema = SendNotificationInputSchema.extend({
  sessionCompletion: z.boolean().optional(),
  id, sessionId: id, revision: z.int().positive(), createdAt: z.iso.datetime(), read: z.boolean(),
});
export const NotificationCenterQuerySchema = z.object({
  instanceId: id.optional(), cursor: id.optional(), before: z.coerce.number().int().positive().optional(),
  after: z.coerce.number().int().nonnegative().optional(), limit: z.coerce.number().int().min(1).max(100).optional(),
}).refine(({ instanceId, cursor, before, after }) => instanceId
  ? cursor === undefined && (before === undefined || after === undefined)
  : before === undefined && after === undefined);
export const NotificationShardSchema = z.object({
  expiredThrough: version.optional(),
  nodeId: id, instanceId: id, revision: version, readRevision: version,
  items: z.array(NotificationCenterItemSchema), hasMore: z.boolean(),
});
export const NotificationCenterPageSchema = z.object({
  preferences: NotificationPreferencesSchema.optional(),
  shards: z.array(NotificationShardSchema), unavailable: z.array(id), nextCursor: id.optional(),
});
export type NotificationShard = z.infer<typeof NotificationShardSchema>;
export type NotificationReadRequest = z.infer<typeof NotificationReadRequestSchema>;
export type NotificationCenterQuery = z.infer<typeof NotificationCenterQuerySchema>;
export type NotificationCenterPage = z.infer<typeof NotificationCenterPageSchema>;

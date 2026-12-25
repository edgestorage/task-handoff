import { z } from "zod";
import { SendNotificationInputSchema } from "./notification-agent-tools.ts";

export const NotificationChangedEvent = "ai-session.notification.changed";
export const NotificationExpiredEvent = "ai-session.notification.expired";
export const NotificationExpiredSchema = z.object({ expiredThrough: z.int().positive() });
export const NotificationPolicyChangedEvent = "node.notification-policy.changed";
const identifier = z.string().min(1);
export const NotificationPolicyChangedSchema = z.object({ revision: z.int().positive() });
export const NotificationChangedSchema = z.object({ notificationId: identifier, revision: z.int().positive() });
export const NotificationScopeSchema = z.object({ instanceId: identifier, sessionId: identifier });
export type NotificationScope = z.infer<typeof NotificationScopeSchema>;
export const NotificationPolicySchema = z.object({
  enabled: z.boolean(), sessionCompletion: z.boolean().optional(), revision: z.int().nonnegative(),
});
export type NotificationPolicy = z.infer<typeof NotificationPolicySchema>;
export const NotificationPolicyMutationSchema = z.object({
  enabled: z.boolean(), sessionCompletion: z.boolean().optional(), expectedRevision: z.int().nonnegative(),
  session: z.never().optional(),
});
export type NotificationPolicyMutation = z.infer<typeof NotificationPolicyMutationSchema>;
export const NodeNotificationSchema = SendNotificationInputSchema.extend({
  sessionCompletion: z.boolean().optional(),
  id: identifier, instanceId: identifier, sessionId: identifier,
  revision: z.int().positive(), createdAt: z.iso.datetime(),
});
export const NodeNotificationQuerySchema = z.object({
  view: z.literal("center").optional(),
  before: z.coerce.number().int().positive().optional(),
  after: z.coerce.number().int().nonnegative().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
}).refine(({ before, after }) => before === undefined || after === undefined);
export const NodeNotificationPageSchema = z.object({
  supersededRevisions: z.array(z.int().positive()).optional(),
  expiredThrough: z.int().nonnegative().optional(),
  revision: z.int().nonnegative(), items: z.array(NodeNotificationSchema), hasMore: z.boolean(),
});
export type NodeNotificationQuery = z.output<typeof NodeNotificationQuerySchema>;
export type NodeNotificationPage = z.output<typeof NodeNotificationPageSchema>;
export const NotificationInvocationSchema = z.object({
  clientRequestId: z.string().trim().min(1).max(160), input: SendNotificationInputSchema,
});

const publicPart = z.string().length(43).regex(/^[A-Za-z0-9_-]+$/);
const device = z.object({ installationId: publicPart });
const mode = z.enum(["direct", "account"]);
const encryptionKey = z.object({ kty: z.literal("EC"), crv: z.literal("P-256"), x: publicPart, y: publicPart });
const prepare = device.extend({ action: z.literal("prepare"), mode, encryptionKey, previousGrantRevision: z.int().positive().optional() });
const signed = device.extend({
  grantRevision: z.int().positive(), sequence: z.int().positive(), signature: z.string().length(86).regex(/^[A-Za-z0-9_-]+$/),
});
export const ActivityScopeSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("summary") }), NotificationScopeSchema.extend({ kind: z.literal("session") }),
]);
export type ActivityScope = z.infer<typeof ActivityScopeSchema>;
export const ActivityPreviewKeySchema = encryptionKey;
export type ActivitySession = {
  id: string; status: string; phase?: string | null; unread?: boolean; title?: string;
  updatedAt?: string; completedAt?: string; lastMessage?: string; activeTurnId?: string; lastMessageItemId?: string;
  lastUserMessageAt?: string; startedAt?: string; userPrompt?: string;
  turns?: readonly { id: string; lastMessage?: string; updatedAt?: string; completedAt?: string; startedAt?: string; userPrompt?: string }[];
};
export type ActivityMessage = { text: string; updatedAt: string };

function activityTimestamp(value: string | undefined) {
  const time = value ? Date.parse(value) : NaN;
  return Number.isFinite(time) ? time : 0;
}

export function activityLastUserMessageAt(session: ActivitySession) {
  const direct = activityTimestamp(session.lastUserMessageAt);
  if (direct) return direct;
  let latest = 0;
  for (const turn of session.turns ?? []) {
    if (turn.userPrompt?.trim()) latest = Math.max(latest, activityTimestamp(turn.startedAt));
  }
  return latest || (session.userPrompt?.trim() ? activityTimestamp(session.startedAt) : 0);
}

export function activityCandidate<Session extends ActivitySession>(instanceId: string, session: Session, stream?: ActivityMessage) {
  const running = session.status === "running";
  const turn = running && session.activeTurnId ? session.turns?.find((item) => item.id === session.activeTurnId) : session.turns?.at(-1);
  const message = (running && stream?.text.trim()) || turn?.lastMessage?.trim()
    || ((!running || !session.turns?.length) && session.lastMessage?.trim()) || "";
  const changed = (running ? stream?.updatedAt : turn?.completedAt || session.completedAt) || turn?.updatedAt || session.updatedAt;
  const priority = running && stream?.text.trim() ? -1 : running && message ? 0 : session.unread && !running ? 1
    : session.status === "waiting" && session.phase === "approval" ? 2 : running ? 3 : session.status === "waiting" ? 4 : 5;
  return {
    instanceId, session, priority, changed: activityTimestamp(changed),
    userMessageAt: activityLastUserMessageAt(session), message,
  };
}

export function compareActivityCandidates(left: ReturnType<typeof activityCandidate>, right: ReturnType<typeof activityCandidate>) {
  return left.priority - right.priority || right.userMessageAt - left.userMessageAt || right.changed - left.changed
    || left.instanceId.localeCompare(right.instanceId) || left.session.id.localeCompare(right.session.id);
}

export function activityExcerpt(value: string, running: boolean) {
  const text = value.trim().replace(/\s+/g, " ");
  const points = Array.from(running ? text.slice(-280) : text.slice(0, 280));
  if (points.length <= 140) return text;
  return running ? `…${points.slice(-139).join("")}` : `${points.slice(0, 139).join("")}…`;
}
export const NotificationDeviceActionSchema = z.discriminatedUnion("action", [
  device.extend({ action: z.literal("activity-prepare"), target: ActivityScopeSchema, previewKey: encryptionKey.optional() }),
  signed.extend({ action: z.literal("activity-activate") }), signed.extend({ action: z.literal("activity-revoke") }),
  prepare, signed.extend({ action: z.literal("activate") }), signed.extend({ action: z.literal("revoke") }),
  signed.extend({ action: z.literal("foreground") }), signed.extend({ action: z.literal("background") }),
  signed.extend({ action: z.literal("presented"), notificationId: identifier }),
]);
export const NotificationDeviceRequestSchema = z.object({
  scope: z.literal("control-plane"), device: NotificationDeviceActionSchema,
});
export const NotificationDeviceResultSchema = z.discriminatedUnion("status", [
  z.object({ status: z.literal("activity-pending"), origin: z.url({ protocol: /^https$/ }), grant: device.extend({
    grantRevision: z.int().positive(), senderPublicKey: publicPart, expiresAt: z.iso.datetime(),
  }) }),
  z.object({ status: z.literal("pending"), origin: z.url({ protocol: /^https$/ }), grant: device.extend({
    mode, encryptionKey, grantRevision: z.int().positive(), senderPublicKey: publicPart, expiresAt: z.iso.datetime(),
  }) }),
  z.object({ status: z.literal("active") }), z.object({ status: z.literal("revoked") }),
  z.object({ status: z.literal("recorded"), suppressed: z.boolean().optional(), renewForegroundAfterMs: z.int().positive().optional() }),
]);
export type NotificationDeviceRequest = z.infer<typeof NotificationDeviceRequestSchema>;
export type NotificationDeviceResult = z.infer<typeof NotificationDeviceResultSchema>;
export function notificationDeviceInput(senderPublicKey: string, input: {
  action: Exclude<NotificationDeviceRequest["device"]["action"], "prepare" | "activity-prepare">;
  installationId: string; grantRevision: number; sequence: number; notificationId?: string;
}) {
  return JSON.stringify(["task-handoff:notification-device", senderPublicKey, input.installationId,
    input.grantRevision, input.sequence, input.action, input.action === "presented" ? input.notificationId : null]);
}

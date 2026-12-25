import { z } from "zod";

export const NOTIFICATION_PROTOCOL_VERSION = "2026-12-24";
export const NOTIFICATION_ENVELOPE_MAX_BYTES = 3584;

const keyPart = z.string().length(43).regex(/^[A-Za-z0-9_-]+$/);
const grant = z.object({
  installationId: z.string().min(1).max(160),
  grantRevision: z.int().positive(),
  senderPublicKey: keyPart,
  expiresAt: z.iso.datetime(),
});

export const NotificationRecipientSchema = grant.extend({
  encryptionKey: z.object({ kty: z.literal("EC"), crv: z.literal("P-256"), x: keyPart, y: keyPart }),
});
export type NotificationRecipient = z.infer<typeof NotificationRecipientSchema>;

export const NotificationEnvelopeSchema = grant.extend({
  deliveryKey: keyPart,
  ciphertext: z.string().max(NOTIFICATION_ENVELOPE_MAX_BYTES)
    .regex(/^[A-Za-z0-9_-]+\.\.[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{22}$/),
  signature: z.string().length(86).regex(/^[A-Za-z0-9_-]+$/),
}).refine((value) => new TextEncoder().encode(JSON.stringify(value)).length <= NOTIFICATION_ENVELOPE_MAX_BYTES,
  "Notification envelope exceeds the transport budget.");
export type NotificationEnvelope = z.infer<typeof NotificationEnvelopeSchema>;

export function notificationSigningInput(envelope: Omit<NotificationEnvelope, "signature">) {
  return JSON.stringify([
    "task-handoff:notification", NOTIFICATION_PROTOCOL_VERSION, envelope.senderPublicKey,
    envelope.installationId, envelope.grantRevision, envelope.deliveryKey, envelope.expiresAt, envelope.ciphertext,
  ]);
}

export const NotificationSubmissionResultSchema = z.object({ status: z.literal("accepted"), deliveryKey: keyPart });

const signature = z.string().length(86).regex(/^[A-Za-z0-9_-]+$/);
export const NotificationGrantSchema = NotificationRecipientSchema.extend({
  installationId: keyPart,
  mode: z.enum(["direct", "account"]),
});
export type NotificationGrant = z.infer<typeof NotificationGrantSchema>;
export const NotificationRegistrationSchema = NotificationGrantSchema.extend({
  platform: z.enum(["apns", "fcm"]),
  token: z.string().min(1).max(4096).regex(/^[!-~]+$/),
  sound: z.boolean(),
  signature,
});
export type NotificationRegistration = z.infer<typeof NotificationRegistrationSchema>;
export const NotificationGrantProofSchema = NotificationGrantSchema.extend({ signature });

export function notificationGrantInput(operation: "activate" | "revoke", input: NotificationGrant) {
  return JSON.stringify(["task-handoff:notification-grant", NOTIFICATION_PROTOCOL_VERSION, operation,
    input.senderPublicKey, input.installationId, input.grantRevision, input.mode, input.expiresAt,
    input.encryptionKey.x, input.encryptionKey.y]);
}

export function notificationRegistrationInput(input: Omit<NotificationRegistration, "signature">) {
  return JSON.stringify(["task-handoff:notification-registration", notificationGrantInput("activate", input),
    input.platform, input.token, input.sound]);
}

export const ActivityGrantSchema = grant.extend({ installationId: keyPart });
export type ActivityGrant = z.infer<typeof ActivityGrantSchema>;
const token = z.string().max(4096).regex(/^(?:[0-9a-f]{2})+$/);
const count = z.int().nonnegative();
export const ActivityStateSchema = z.object({ activeCount: count, waitingCount: count, approval: z.boolean(),
  unreadCount: count.optional(), preview: z.string().max(2200).regex(/^[A-Za-z0-9_-]+\.\.[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{22}$/).optional() })
  .refine((state) => !state.approval || state.waitingCount > 0);
export type ActivityState = z.infer<typeof ActivityStateSchema>;
export const ActivityRegistrationSchema = ActivityGrantSchema.extend({ token, tokenKey: keyPart, language: z.enum(["en", "zh"]), signature });
export const ActivitySubmissionSchema = ActivityGrantSchema.extend({ revision: z.int().positive(), state: ActivityStateSchema, signature });
export const ActivityRevocationSchema = ActivityGrantSchema.extend({ signature });
export const ActivityTokenSchema = ActivityGrantSchema.extend({
  generation: keyPart.nullable(), token: token.nullable(), sequence: z.int().positive(), signature,
}).refine((input) => input.token !== null || input.generation !== null);
export type ActivityRegistration = z.infer<typeof ActivityRegistrationSchema>;
export type ActivitySubmission = z.infer<typeof ActivitySubmissionSchema>;
export type ActivityToken = z.infer<typeof ActivityTokenSchema>;

function activityInput(input: ActivityGrant, operation: string, ...fields: unknown[]) {
  return JSON.stringify(["task-handoff:activity", NOTIFICATION_PROTOCOL_VERSION, operation,
    input.senderPublicKey, input.installationId, input.grantRevision, input.expiresAt, ...fields]);
}
export function activityRegistrationInput(input: Omit<ActivityRegistration, "signature">) {
  return activityInput(input, "register", input.tokenKey, input.token, input.language);
}
export function activityTokenInput(input: Omit<ActivityToken, "signature">) {
  return activityInput(input, "token", input.sequence, input.generation, input.token);
}
export function activitySubmissionInput(input: Omit<ActivitySubmission, "signature">) {
  const { activeCount, waitingCount, approval } = input.state;
  const { unreadCount, preview } = input.state;
  return activityInput(input, "state", input.revision, activeCount, waitingCount, approval,
    ...(unreadCount !== undefined || preview ? [unreadCount ?? 0, preview ?? null] : []));
}
export function activityRevocationInput(input: ActivityGrant) { return activityInput(input, "revoke"); }

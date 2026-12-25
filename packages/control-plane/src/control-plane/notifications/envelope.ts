import { createHash, createPublicKey, verify } from "node:crypto";
import { CompactEncrypt, compactDecrypt, type JWK } from "jose";
import { z } from "zod";
import {
  NotificationEnvelopeSchema, NotificationRecipientSchema, notificationSigningInput,
  type NotificationEnvelope, type NotificationRecipient,
} from "@task-handoff/cloud-contracts";
import { SendNotificationInputSchema } from "@task-handoff/protocol/notification-agent-tools";
import type { NodeNotificationPage } from "@task-handoff/protocol/node-notifications";
type NodeNotification = NodeNotificationPage["items"][number];

const payloadSchema = SendNotificationInputSchema.extend({
  id: z.string().min(1), instanceId: z.string().min(1), sessionId: z.string().min(1), createdAt: z.iso.datetime(),
});

export type NotificationSigner = { publicKey: string; sign: (input: string) => string };

function deliveryKey(recipient: NotificationRecipient, id: string) {
  return createHash("sha256").update(JSON.stringify([
    "task-handoff:delivery", recipient.senderPublicKey, recipient.installationId, recipient.grantRevision, id,
  ])).digest("base64url");
}

export async function sealNotification(input: {
  notification: NodeNotification;
  signer: NotificationSigner;
  recipient: NotificationRecipient;
  expiresAt: number;
}): Promise<NotificationEnvelope> {
  const recipient = NotificationRecipientSchema.parse(input.recipient);
  const expiresAt = Math.min(input.expiresAt, Date.parse(recipient.expiresAt));
  if (recipient.senderPublicKey !== input.signer.publicKey || !(expiresAt > Date.now())) {
    throw new Error("Notification grant is not valid for this sender.");
  }
  const payload = payloadSchema.parse(input.notification);
  const ciphertext = await new CompactEncrypt(Buffer.from(JSON.stringify(payload)))
    .setProtectedHeader({ alg: "ECDH-ES", enc: "A256GCM" }).encrypt(recipient.encryptionKey);
  const unsigned = {
    installationId: recipient.installationId, grantRevision: recipient.grantRevision,
    senderPublicKey: recipient.senderPublicKey, deliveryKey: deliveryKey(recipient, payload.id),
    expiresAt: new Date(expiresAt).toISOString(), ciphertext,
  };
  const signature = input.signer.sign(notificationSigningInput(unsigned));
  const parsed = NotificationEnvelopeSchema.safeParse({ ...unsigned, signature });
  if (!parsed.success) throw Object.assign(new Error("Notification envelope is invalid or exceeds the transport budget."), {
    code: "NOTIFICATION_ENVELOPE_INVALID",
  });
  return parsed.data;
}

export async function openNotification(input: {
  envelope: unknown;
  recipient: NotificationRecipient;
  privateKey: JWK;
}) {
  const envelope = NotificationEnvelopeSchema.parse(input.envelope);
  const recipient = NotificationRecipientSchema.parse(input.recipient);
  const expiry = Date.parse(envelope.expiresAt);
  if (recipient.installationId !== envelope.installationId || recipient.grantRevision !== envelope.grantRevision
    || recipient.senderPublicKey !== envelope.senderPublicKey || expiry <= Date.now() || expiry > Date.parse(recipient.expiresAt)
    || recipient.encryptionKey.x !== input.privateKey.x || recipient.encryptionKey.y !== input.privateKey.y) {
    throw new Error("Notification does not match the active subscription.");
  }
  const publicKey = createPublicKey({ key: { kty: "OKP", crv: "Ed25519", x: recipient.senderPublicKey }, format: "jwk" });
  if (!verify(null, Buffer.from(notificationSigningInput(envelope)), publicKey, Buffer.from(envelope.signature, "base64url"))) {
    throw new Error("Notification signature is invalid.");
  }
  const { plaintext } = await compactDecrypt(envelope.ciphertext, input.privateKey, {
    keyManagementAlgorithms: ["ECDH-ES"], contentEncryptionAlgorithms: ["A256GCM"],
  });
  const payload = payloadSchema.parse(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(plaintext)));
  if (envelope.deliveryKey !== deliveryKey(recipient, payload.id)) throw new Error("Notification delivery mismatch.");
  return payload;
}

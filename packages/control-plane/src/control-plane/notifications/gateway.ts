import { NotificationSubmissionResultSchema, type NotificationRecipient } from "@task-handoff/cloud-contracts";
import type { NodeNotificationPage } from "@task-handoff/protocol/node-notifications";
import { sealNotification, type NotificationSigner } from "./envelope.ts";
type NodeNotification = NodeNotificationPage["items"][number];
type NotificationDelivery = { installationId: string; grantRevision: number; notificationId: string };
type SubmitNotification = (input: { delivery: NotificationDelivery; notification: NodeNotification; expiresAt: number; signal: AbortSignal }) =>
  Promise<"accepted" | "revoked" | "retry" | "rejected">;

type Authorization = { recipient: NotificationRecipient; signer: NotificationSigner };

export function notificationGateway(options: {
  origin: string;
  authorize: (delivery: NotificationDelivery, notification: NodeNotification) => Authorization | undefined | Promise<Authorization | undefined>;
  fetchImpl?: typeof fetch;
}): SubmitNotification {
  const endpoint = new URL("/api/v1/notifications/submit", options.origin);
  if (endpoint.protocol !== "https:" || endpoint.username || endpoint.password) {
    throw new Error("Notification gateway requires an HTTPS origin without credentials.");
  }
  const send = options.fetchImpl ?? fetch;
  return async ({ delivery, notification, expiresAt, signal }) => {
    const grant = await options.authorize(delivery, notification);
    if (!grant || grant.recipient.installationId !== delivery.installationId
      || grant.recipient.grantRevision !== delivery.grantRevision || grant.recipient.senderPublicKey !== grant.signer.publicKey
      || Date.parse(grant.recipient.expiresAt) <= Date.now()) return "rejected";
    const envelope = await sealNotification({ ...grant, notification, expiresAt }).catch((error) => {
      if (error?.code === "NOTIFICATION_ENVELOPE_INVALID") return undefined;
      throw error;
    });
    if (!envelope) return "rejected";
    signal.throwIfAborted();
    const current = (await options.authorize(delivery, notification))?.recipient;
    if (!current || current.installationId !== delivery.installationId || current.grantRevision !== delivery.grantRevision
      || current.senderPublicKey !== envelope.senderPublicKey || current.encryptionKey.x !== grant.recipient.encryptionKey.x
      || current.encryptionKey.y !== grant.recipient.encryptionKey.y || Date.parse(current.expiresAt) < Date.parse(envelope.expiresAt)
      || Date.parse(envelope.expiresAt) <= Date.now()) return "rejected";
    const response = await send(endpoint, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(envelope),
      redirect: "error", signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]),
    });
    if (!response.ok) {
      await response.body?.cancel();
      if (response.status === 410) return "revoked";
      if (response.status === 408 || response.status === 429 || response.status >= 500) return "retry";
      return "rejected";
    }
    const body = await response.json() as { data?: unknown };
    const receipt = NotificationSubmissionResultSchema.safeParse(body?.data);
    return receipt.success && receipt.data.deliveryKey === envelope.deliveryKey ? "accepted" : "retry";
  };
}

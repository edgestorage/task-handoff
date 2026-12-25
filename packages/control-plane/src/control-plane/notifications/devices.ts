import { createPublicKey, verify } from "node:crypto";
import { NotificationGrantSchema, NotificationRecipientSchema, notificationGrantInput, type NotificationGrant } from "@task-handoff/cloud-contracts";
import { notificationDeviceInput, type NotificationDeviceRequest, type NotificationDeviceResult } from "@task-handoff/protocol/node-notifications";
import type { ControlPlaneDatabase } from "../persistence/database/index.ts";
import type { PushDevice } from "../auth/database/notification-push.ts";
import type { NotificationSigner } from "./envelope.ts";
import type { ActivityDelivery } from "./activities.ts";
import type { ActivityDevice } from "../auth/database/notification-push.ts";

export type Authority = { principal: string; authorityId: string; authorityExpiresAt?: string };
export type Source = { nodeId: string; instanceId: string };
export type PushOptions = {
  database: ControlPlaneDatabase; signer: NotificationSigner; origin?: string; fetchImpl?: typeof fetch;
  allows: (authority: Authority, source?: Source) => Promise<boolean>;
};
type Pending = Authority & { grant: NotificationGrant; origin: string; deadline: number; previous?: number };

function denied(): never {
  throw Object.assign(new Error("Notification authorization unavailable."), { statusCode: 403, code: "NOTIFICATION_DEVICE_FORBIDDEN" });
}

export class ControlPlaneNotificationDevices {
  readonly options: PushOptions;
  private pending = new Map<number, Pending>();
  private offers = new Map<number, { deadline: number; row: ActivityDevice }>();
  activities?: ActivityDelivery;
  private foreground = new Map<number, number>();
  wake = () => {};
  enqueuing = new Map<string, Promise<void>>();

  constructor(options: PushOptions) { this.options = options; }

  isForeground(revision: number) { return (this.foreground.get(revision) ?? 0) > Date.now(); }

  grant(row: PushDevice) {
    let value: unknown;
    try { value = JSON.parse(row.grantJson); } catch { return; }
    const parsed = NotificationGrantSchema.safeParse(value);
    if (!parsed.success || row.origin !== this.options.origin) return;
    const grant = parsed.data;
    if (grant.grantRevision === row.revision && grant.installationId === row.installationId && grant.mode === "direct"
      && grant.senderPublicKey === this.options.signer.publicKey && Date.parse(grant.expiresAt) > Date.now()) return grant;
  }

  private async gateway(action: "activate" | "revoke", grant: NotificationGrant) {
    const proof = notificationGrantInput(action, grant);
    const response = await (this.options.fetchImpl ?? fetch)(new URL(`/api/v1/notifications/${action}`, this.options.origin), {
      method: "POST", redirect: "error", headers: { "content-type": "application/json" }, signal: AbortSignal.timeout(12_000),
      body: JSON.stringify({ ...grant, signature: this.options.signer.sign(proof) }),
    });
    if (!response.ok) { await response.body?.cancel(); denied(); }
    const result = await response.json() as { data?: unknown };
    if (action === "activate" && notificationGrantInput(action, { ...NotificationRecipientSchema.parse(result.data), mode: "direct" }) !== proof) denied();
  }

  async remove(row: PushDevice) {
    this.foreground.delete(row.revision);
    await this.options.database.notificationPush.remove(row.revision);
    const grant = this.grant(row);
    if (grant) await this.gateway("revoke", grant).catch(() => undefined);
  }

  async reconcile() {
    this.activities?.schedule();
    for (const row of await this.options.database.notificationPush.devices()) {
      if (!this.grant(row) || !await this.options.allows(row)) await this.remove(row);
    }
  }

  private async checkRenewal(pending: Pending) {
    if (!pending.previous) return;
    const previous = await this.options.database.notificationPush.lookup(pending.previous);
    if (!previous || !this.grant(previous) || previous.installationId !== pending.grant.installationId
      || previous.principal !== pending.principal || previous.authorityId !== pending.authorityId) denied();
  }

  async handle(authority: Authority, device: NotificationDeviceRequest["device"]): Promise<NotificationDeviceResult> {
    const { database, origin, signer, allows } = this.options;
    const store = database.notificationPush;
    const now = Date.now();
    for (const [revision, offer] of this.pending) if (offer.deadline <= now) this.pending.delete(revision);
    for (const [revision, offer] of this.offers) if (offer.deadline <= now) this.offers.delete(revision);
    if (device.action === "prepare" || device.action === "activity-prepare") {
      if ((device.action === "prepare" && device.mode !== "direct") || this.pending.size + this.offers.size >= 256 || !origin || !origin.startsWith("https://") || new URL(origin).origin !== origin
        || !await allows(authority)) denied();
      const expires = Math.min(now + 30 * 86_400_000, authority.authorityExpiresAt ? Date.parse(authority.authorityExpiresAt) : Infinity);
      if (!(expires > now)) denied();
      if (device.action === "activity-prepare") {
        if (!this.activities) denied();
        const grant = { installationId: device.installationId, grantRevision: await store.nextRevision(),
          senderPublicKey: signer.publicKey, expiresAt: new Date(expires).toISOString() };
        this.offers.set(grant.grantRevision, { deadline: now + 120_000, row: {
          installationId: grant.installationId, revision: grant.grantRevision, principal: authority.principal,
          authorityId: authority.authorityId, origin, grantJson: JSON.stringify(grant),
          targetJson: JSON.stringify({ ...device.target, previewKey: device.previewKey }),
        } });
        return { status: "activity-pending", origin, grant };
      }
      const grant: NotificationGrant = { installationId: device.installationId, grantRevision: await store.nextRevision(),
        mode: "direct", senderPublicKey: signer.publicKey, encryptionKey: device.encryptionKey, expiresAt: new Date(expires).toISOString() };
      const pending = { ...authority, origin, grant, deadline: now + 120_000, previous: device.previousGrantRevision };
      await this.checkRenewal(pending);
      this.pending.set(grant.grantRevision, pending);
      return { status: "pending", origin, grant };
    }
    const revision = device.grantRevision;
    const key = createPublicKey({ format: "jwk", key: { kty: "OKP", crv: "Ed25519", x: device.installationId } });
    if (!verify(null, Buffer.from(notificationDeviceInput(signer.publicKey, device)), key, Buffer.from(device.signature, "base64url"))) denied();
    if (device.action === "activity-activate" || device.action === "activity-revoke") {
      const activate = device.action === "activity-activate";
      const row = activate ? this.offers.get(revision)?.row : (await store.activities()).find((entry) => entry.revision === revision);
      if (!this.activities || !row || row.principal !== authority.principal || row.authorityId !== authority.authorityId
        || row.installationId !== device.installationId) denied();
      if (!activate) { await this.activities.remove(row); return { status: "revoked" }; }
      this.offers.delete(revision);
      if (!await allows(authority) || !await store.saveActivity(row)) denied();
      this.activities.schedule();
      return { status: "active" };
    }
    if (device.action === "activate") {
      const pending = this.pending.get(revision);
      if (!pending || pending.principal !== authority.principal || pending.authorityId !== authority.authorityId
        || pending.grant.installationId !== device.installationId) denied();
      this.pending.delete(revision);
      await this.checkRenewal(pending);
      await this.gateway("activate", pending.grant);
      try {
        if (pending.deadline <= Date.now() || !await allows(authority)) denied();
        await database.transaction(async ({ notificationPush }) => {
          const previous = (await notificationPush.devices()).find((row) => row.installationId === device.installationId);
          if ((previous && previous.revision >= revision) || (pending.previous && previous?.revision !== pending.previous)) denied();
          if (previous) await notificationPush.remove(previous.revision);
          await notificationPush.insert({ installationId: device.installationId, revision, sequence: device.sequence,
            principal: authority.principal, authorityId: authority.authorityId, origin: pending.origin,
            grantJson: JSON.stringify(pending.grant), activatedAt: new Date().toISOString() });
        });
      } catch (error) {
        await this.gateway("revoke", pending.grant).catch(() => undefined);
        throw error;
      }
      return { status: "active" };
    }
    const row = await store.lookup(revision);
    if (!row || !this.grant(row) || row.principal !== authority.principal || row.authorityId !== authority.authorityId
      || row.installationId !== device.installationId || !await store.sequence(revision, device.sequence)) denied();
    if (device.action === "revoke") { await this.remove(row); return { status: "revoked" }; }
    if (device.action === "foreground") {
      this.foreground.set(revision, now + 300_000);
      return { status: "recorded", renewForegroundAfterMs: 240_000 };
    }
    if (device.action === "background") {
      this.foreground.delete(revision);
      await store.release(revision, new Date().toISOString());
      this.wake();
    }
    if (device.action === "presented") {
      await this.enqueuing.get(device.notificationId);
      return { status: "recorded", suppressed: this.isForeground(revision)
        && await store.suppress(revision, device.notificationId, new Date().toISOString()) };
    }
    return { status: "recorded" };
  }
}

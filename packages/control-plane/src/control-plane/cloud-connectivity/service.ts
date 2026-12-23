import crypto from "node:crypto";
import os from "node:os";
import { z } from "zod";
import { JsonFile, createId } from "@task-handoff/runtime-shared/persistence/store";
import type { ControlPlaneIdentityService } from "../identity/service.ts";
import type { CloudAccountSessionService } from "./account-session.ts";

const CloudConnectivityStateSchema = z.object({
  version: z.union([z.literal(1), z.literal(2)]),
  serviceOrigin: z.string().url(),
  status: z.enum(["unbound", "pending-claim", "active", "pending-revocation", "clone-conflict"]),
  /** `nodeRelay` remains on the wire for N-1 clients, but is no longer a switch. */
  scopes: z.object({ deviceAccess: z.boolean(), nodeRelay: z.boolean() }).optional(),
  /** Pre-scope state files only carried the single remote-access switch. */
  remoteAccessEnabled: z.boolean().optional(),
  accountId: z.string().optional(),
  /** Coordinator-generated identity; never derived from the local identity. */
  cloudControlPlaneId: z.string().trim().min(3).max(160).optional(),
  bindingId: z.string().optional(),
  ownerUserId: z.string().trim().min(1).optional(),
  bindingRevision: z.number().int().positive().optional(),
  backgroundCredential: z.string().min(32).optional(),
  updatedAt: z.string().datetime(),
  connectionEpoch: z.number().int().nonnegative().default(0),
  /** Monotonic version of the local role catalog projection. */
  catalogRevision: z.number().int().positive().optional(),
  catalogPublication: z.object({
    status: z.enum(["pending", "published", "failed"]),
    revision: z.number().int().positive().optional(),
    publishedAt: z.string().datetime().optional(),
    errorCode: z.string().trim().min(1).max(120).optional(),
  }).optional(),
}).strip();

/** Serialized shape retained for compatibility with Control Planes at v0.0.46. */
export type CloudRelayScopes = { deviceAccess: boolean; nodeRelay: boolean };
type StoredCloudConnectivityState = z.infer<typeof CloudConnectivityStateSchema>;
export type CloudConnectivityState = Omit<StoredCloudConnectivityState, "scopes" | "remoteAccessEnabled"> & { scopes: CloudRelayScopes };

type ChallengeEntry = {
  digest?: Buffer;
  ownerUserId?: string;
  requestId?: string;
  payload: ReturnType<CloudConnectivityService["challengePayload"]>;
  expiresAtMs: number;
};

export class CloudConnectivityService {
  private readonly state: JsonFile<StoredCloudConnectivityState>;
  private pendingClaim?: ChallengeEntry;
  private readonly identity: ControlPlaneIdentityService;
  private readonly serviceOrigin: string;
  private readonly clock: () => number;

  constructor(options: { statePath: string; identity: ControlPlaneIdentityService; serviceOrigin: string; clock?: () => number }) {
    this.identity = options.identity;
    this.serviceOrigin = new URL(options.serviceOrigin).origin;
    this.clock = options.clock ?? Date.now;
    this.state = new JsonFile<StoredCloudConnectivityState>(options.statePath, () => ({ version: 2, serviceOrigin: this.serviceOrigin, status: "unbound", scopes: { deviceAccess: true, nodeRelay: true }, updatedAt: new Date(this.clock()).toISOString(), connectionEpoch: 0, catalogRevision: 1 }), {
      schema: CloudConnectivityStateSchema,
      directoryMode: 0o700,
      fileMode: 0o600,
    });
  }

  init(legacySession?: Pick<CloudAccountSessionService, "bindingOwner">) {
    this.state.init();
    const raw = this.state.get();
    // Compatibility for v0.0.46: an unbound file also pinned an origin (and
    // possibly a cloud-generated identity). None of it belongs to the new cloud.
    if (raw.serviceOrigin !== this.serviceOrigin && !raw.bindingId && !raw.backgroundCredential
      && (raw.status === "unbound" || raw.status === "pending-claim")) {
      this.resetForConfiguredOrigin();
      return;
    }
    // Compatibility for v0.0.79: challenges cannot survive restart; a real binding's
    // original local owner used to live only in the matching account session.
    const orphanedClaim = raw.status === "pending-claim" && !raw.bindingId && !raw.backgroundCredential;
    const legacyOwner = raw.bindingId && !raw.ownerUserId ? legacySession?.bindingOwner(raw.serviceOrigin) : undefined;
    const migratedOwner = legacyOwner && legacyOwner.accountId === raw.accountId ? legacyOwner.ownerUserId : undefined;
    // Older state files had one remote-access switch; it becomes the
    // device-access scope. Compatibility for v0.0.46: node relay used to be a
    // separate switch, so migrate every persisted value to its permanent,
    // always-enabled wire value. Only the binding decides whether it applies.
    if (orphanedClaim || migratedOwner || !raw.scopes || raw.version !== 2 || raw.catalogRevision === undefined || raw.scopes.nodeRelay !== true) {
      this.state.put({
        ...raw,
        status: orphanedClaim ? "unbound" : raw.status,
        ownerUserId: raw.ownerUserId ?? migratedOwner,
        version: 2,
        scopes: { deviceAccess: raw.scopes?.deviceAccess ?? raw.remoteAccessEnabled !== false, nodeRelay: true },
        catalogRevision: raw.catalogRevision ?? 1,
        ...(raw.catalogPublication ? { catalogPublication: raw.catalogPublication } : {}),
      });
    }
  }

  snapshot() {
    const { backgroundCredential: _secret, ownerUserId: _owner, connectionEpoch: _internalEpoch, remoteAccessEnabled: _legacy, scopes, ...safe } = this.current();
    const status = safe.status === "unbound" && this.liveClaim() ? "pending-claim" as const : safe.status;
    return { ...safe, status, scopes, remoteAccessEnabled: scopes.deviceAccess, identity: this.identity.publicIdentity(), hasBackgroundCredential: Boolean(_secret),
      ...(safe.serviceOrigin !== this.serviceOrigin ? { originConflict: { configuredServiceOrigin: this.serviceOrigin } } : {}),
    };
  }

  resetConflictingBinding() {
    if (!this.snapshot().originConflict) throw cloudError("BINDING_STATE_CONFLICT", "Only a cloud origin conflict can be cleared locally.");
    this.pendingClaim = undefined;
    this.resetForConfiguredOrigin();
    return this.snapshot();
  }

  private resetForConfiguredOrigin() {
    this.state.put({ version: 2, serviceOrigin: this.serviceOrigin, status: "unbound",
      scopes: { deviceAccess: false, nodeRelay: true }, updatedAt: new Date(this.clock()).toISOString(),
      connectionEpoch: 0, catalogRevision: 1 });
  }

  catalogRevision() {
    return this.current().catalogRevision ?? 1;
  }

  catalogPublication() {
    return this.current().catalogPublication;
  }

  markCatalogChanged() {
    const current = this.current();
    const revision = (current.catalogRevision ?? 1) + 1;
    this.state.put({ ...current, version: 2, catalogRevision: revision, catalogPublication: { status: "pending", revision }, updatedAt: new Date(this.clock()).toISOString() });
    return revision;
  }

  recordCatalogPublication(input: { revision: number; publishedAt?: string; errorCode?: string }) {
    const current = this.current();
    const publication = input.errorCode
      ? { status: "failed" as const, revision: input.revision, errorCode: input.errorCode }
      : { status: "published" as const, revision: input.revision, ...(input.publishedAt ? { publishedAt: input.publishedAt } : {}) };
    this.state.put({ ...current, version: 2, catalogPublication: publication, ...(input.errorCode ? {} : { catalogRevision: Math.max(current.catalogRevision ?? 1, input.revision) }), updatedAt: new Date(this.clock()).toISOString() });
  }

  ownerUserId() {
    const current = this.current();
    return current.status === "unbound" ? this.liveClaim()?.ownerUserId : current.ownerUserId;
  }

  cancelChallenge(challengeId: string) {
    if (this.pendingClaim?.payload.challengeId === challengeId) this.pendingClaim = undefined;
  }

  trackClaimRequest(challengeId: string, requestId: string) {
    const claim = this.liveClaim();
    if (claim?.payload.challengeId === challengeId) claim.requestId = requestId;
  }

  cancelClaimRequest(requestId: string) {
    if (this.pendingClaim?.requestId === requestId) this.pendingClaim = undefined;
  }

  createChallenge(ownerUserId?: string) {
    const current = this.current();
    assertCloudOriginMatches(this.snapshot());
    if (["active", "pending-revocation", "clone-conflict"].includes(current.status)) throw cloudError(current.status === "active" ? "CONTROL_PLANE_ALREADY_BOUND" : "BINDING_STATE_CONFLICT", "Existing cloud binding must be resolved first.");
    const pending = this.liveClaim();
    if (pending && (!pending.digest || pending.ownerUserId !== ownerUserId)) throw cloudError("BINDING_STATE_CONFLICT", "A binding claim is already in progress.");
    const challengeId = createId("binding_challenge");
    const challengeCode = crypto.randomBytes(32).toString("base64url");
    const payload = this.challengePayload(challengeId);
    const signature = this.identity.signCloudBindingChallenge(payload);
    this.pendingClaim = { digest: digest(challengeCode), ownerUserId, payload, expiresAtMs: Date.parse(payload.expiresAt) };
    return { challengeCode: `${challengeId}.${challengeCode}`, authorizationUrl: `${this.serviceOrigin}/bindings/authorize`, payload, signature };
  }

  consumeChallenge(input: { challengeCode: string; controlPlaneId: string; fingerprint: string }) {
    const separator = input.challengeCode.indexOf(".");
    const challengeId = input.challengeCode.slice(0, separator);
    const secret = input.challengeCode.slice(separator + 1);
    const entry = this.liveClaim();
    if (!entry?.digest || entry.payload.challengeId !== challengeId || !safeEqual(entry.digest, digest(secret))) throw cloudError("BINDING_CHALLENGE_INVALID_OR_CONSUMED", "Binding challenge is invalid, expired, or consumed.");
    entry.digest = undefined;
    if (entry.payload.controlPlaneId !== input.controlPlaneId || entry.payload.publicKeyFingerprint !== input.fingerprint) {
      this.cancelChallenge(challengeId);
      throw cloudError("BINDING_IDENTITY_CONFLICT", "Binding challenge identity does not match.");
    }
    return entry.payload;
  }

  activate(input: { accountId: string; bindingId: string; bindingRevision: number; backgroundCredential: string }) {
    const current = this.current();
    if (current.status === "active") {
      if (current.accountId === input.accountId && current.bindingId === input.bindingId && current.bindingRevision === input.bindingRevision) return this.snapshot();
      throw cloudError("CONTROL_PLANE_ALREADY_BOUND", "Control Plane is already bound to another account.");
    }
    const claim = this.liveClaim();
    if (current.status !== "unbound" || !claim || claim.digest) throw cloudError("BINDING_STATE_CONFLICT", "Control Plane has no verified binding claim.");
    const { accountId, bindingId, bindingRevision, backgroundCredential } = input;
    this.state.put({ ...current, status: "active", accountId, bindingId, bindingRevision, backgroundCredential,
      ownerUserId: claim.ownerUserId, updatedAt: new Date(this.clock()).toISOString() });
    this.pendingClaim = undefined;
    return this.snapshot();
  }

  /** Updates account-device access. Node relay follows the active binding. */
  setScopes(scopes: Pick<CloudRelayScopes, "deviceAccess">) {
    const current = this.current();
    this.state.put({ ...current, scopes: { deviceAccess: scopes.deviceAccess === true, nodeRelay: true }, updatedAt: new Date(this.clock()).toISOString() });
    return this.snapshot();
  }

  /** Legacy single-switch helper: it only moves the device-access scope. */
  setRemoteAccess(enabled: boolean) {
    return this.setScopes({ deviceAccess: enabled === true });
  }

  setCloudControlPlaneId(cloudControlPlaneId: string) {
    const current = this.current();
    if (current.cloudControlPlaneId === cloudControlPlaneId) return this.snapshot();
    this.state.put({ ...current, cloudControlPlaneId, updatedAt: new Date(this.clock()).toISOString() });
    return this.snapshot();
  }

  cloudControlPlaneId() {
    return this.current().cloudControlPlaneId;
  }

  beginRevocation() {
    const current = this.current();
    this.pendingClaim = undefined;
    if (current.status === "unbound") return this.snapshot();
    this.state.put({ ...current, status: "pending-revocation", scopes: { deviceAccess: false, nodeRelay: true }, updatedAt: new Date(this.clock()).toISOString() });
    return this.snapshot();
  }

  confirmRevocation() {
    const current = this.current();
    this.pendingClaim = undefined;
    this.state.put({
      version: 2,
      serviceOrigin: current.serviceOrigin,
      status: "unbound",
      scopes: { deviceAccess: false, nodeRelay: true },
      ...(current.cloudControlPlaneId ? { cloudControlPlaneId: current.cloudControlPlaneId } : {}),
      updatedAt: new Date(this.clock()).toISOString(),
      connectionEpoch: current.connectionEpoch,
      catalogRevision: current.catalogRevision ?? 1,
    });
    return this.snapshot();
  }

  markCloneConflict() {
    const current = this.current();
    this.pendingClaim = undefined;
    this.state.put({ ...current, status: "clone-conflict", scopes: { deviceAccess: false, nodeRelay: true }, backgroundCredential: undefined, updatedAt: new Date(this.clock()).toISOString() });
    return this.snapshot();
  }

  backgroundCredential() {
    const current = this.current();
    return current.status === "active" ? current.backgroundCredential : undefined;
  }

  /**
   * A pending revocation still needs its credential: the only way to finish a
   * remote revoke is to re-open the outbound connection that authenticates the
   * binding. This value is intentionally internal and never part of snapshot().
   */
  revocationCredential() {
    const current = this.current();
    return current.status === "pending-revocation" ? current.backgroundCredential : undefined;
  }

  nextConnectionEpoch() {
    const current = this.current();
    const connectionEpoch = current.connectionEpoch + 1;
    this.state.put({ ...current, connectionEpoch, updatedAt: new Date(this.clock()).toISOString() });
    return connectionEpoch;
  }

  private challengePayload(challengeId: string) {
    const identity = this.identity.publicIdentity();
    const issuedAt = this.clock();
    const hostname = os.hostname().trim().slice(0, 160);
    return {
      protocolVersion: "2026-08-10",
      audience: "task-handoff:binding",
      serviceOrigin: this.serviceOrigin,
      challengeId,
      controlPlaneId: identity.controlPlaneId,
      publicKey: identity.publicKey,
      publicKeyFingerprint: identity.fingerprint,
      nonce: crypto.randomBytes(24).toString("base64url"),
      issuedAt: new Date(issuedAt).toISOString(),
      expiresAt: new Date(issuedAt + 5 * 60_000).toISOString(),
      ...(hostname ? { hostname } : {}),
    } as const;
  }

  private current(): StoredCloudConnectivityState & { scopes: CloudRelayScopes } {
    const raw = this.state.get();
    return { ...raw, scopes: { deviceAccess: raw.scopes?.deviceAccess ?? raw.remoteAccessEnabled !== false, nodeRelay: true } };
  }

  private liveClaim() {
    if (this.pendingClaim && this.pendingClaim.expiresAtMs <= this.clock()) this.pendingClaim = undefined;
    return this.pendingClaim;
  }
}

function digest(value: string) {
  return crypto.createHash("sha256").update(value).digest();
}

function safeEqual(left: Buffer, right: Buffer) {
  return left.length === right.length && crypto.timingSafeEqual(left, right);
}

function cloudError(code: string, message: string) {
  return Object.assign(new Error(message), { code, statusCode: code.includes("CONFLICT") || code.includes("BOUND") ? 409 : 400 });
}

/** Runtime policy derived from binding authority and configuration, never persisted. */
export function assertCloudOriginMatches(state: { originConflict?: { configuredServiceOrigin: string } }) {
  if (state.originConflict) throw cloudError("CLOUD_SERVICE_ORIGIN_CHANGED", "Cloud service origin does not match persisted binding authority.");
}

import crypto from "node:crypto";
import { z } from "zod";
import {
  ControlPlanePublicIdentityDocumentSchema,
  ControlPlanePublicIdentityPayloadSchema,
  CONTROL_PLANE_ACCESS_PROTOCOL_VERSION,
  controlPlaneIdentitySigningInput,
  type ControlPlanePublicCapabilities,
} from "@task-handoff/protocol/control-plane-access";
import {
  CLOUD_DEVICE_AUTH_PROTOCOL_VERSION,
  CLOUD_DEVICE_TRUST_AUDIENCE,
  CloudClientTrustOutcomeSchema,
  acceptControlPlaneHandshake,
  cloudClientTrustOutcomeSigningInput,
  outboundConnectionRegistrationSigningInput,
  outboundConnectionRegistrationV2SigningInput,
  relayRoleProofSigningInput,
  type AuthenticatedClientHandshake,
  type CloudClientTrustOutcome,
  type RelayRoleProof,
  type RelayRoleProofPayload,
} from "@task-handoff/cloud-contracts";
import { JsonFile } from "@task-handoff/runtime-shared/persistence/store";

const IDENTITY_DOCUMENT_TTL_MS = 5 * 60 * 1000;

const ControlPlaneSigningIdentitySchema = z.object({
  algorithm: z.literal("Ed25519"),
  publicKey: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
  privateKeyPkcs8: z.string().regex(/^[A-Za-z0-9_-]{64}$/),
}).strip();

type ControlPlaneSigningIdentity = z.infer<typeof ControlPlaneSigningIdentitySchema>;

function generateSigningIdentity(): ControlPlaneSigningIdentity {
  const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519");
  const jwk = publicKey.export({ format: "jwk" });
  if (!jwk.x) throw new Error("Generated Control Plane identity did not contain an Ed25519 public key.");
  return {
    algorithm: "Ed25519",
    publicKey: jwk.x,
    privateKeyPkcs8: privateKey.export({ format: "der", type: "pkcs8" }).toString("base64url"),
  };
}

function publicKeyFingerprint(publicKey: string) {
  return `sha256:${crypto.createHash("sha256").update(Buffer.from(publicKey, "base64url")).digest("base64url")}`;
}

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value && typeof value === "object") return `{${Object.entries(value).sort(([left], [right]) => left.localeCompare(right)).map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item)}`).join(",")}}`;
  return JSON.stringify(value);
}

export class ControlPlaneIdentityService {
  private readonly identity: JsonFile<ControlPlaneSigningIdentity>;
  private readonly controlPlaneId: () => string;

  constructor(
    identityPath: string,
    controlPlaneId: () => string,
    logger?: (message: string, details: Record<string, unknown>) => void,
  ) {
    this.controlPlaneId = controlPlaneId;
    this.identity = new JsonFile(identityPath, generateSigningIdentity, {
      schema: ControlPlaneSigningIdentitySchema,
      logger,
      directoryMode: 0o700,
      fileMode: 0o600,
    });
  }

  init() {
    this.identity.init();
    this.privateKey();
  }

  publicDocument(authentication: "required" | "disabled", now = Date.now(), extendedCapabilities = false, directInstall = false, cloudInstall = false) {
    const identity = this.identity.get();
    const capabilities: ControlPlanePublicCapabilities = {
      authentication,
      // Compatibility for mobile-v0.0.12 / v0.0.49: legacy clients reconstruct
      // signed identities through a fixed schema. Only opt-in clients see this.
      ...(extendedCapabilities ? {
        ...((directInstall || cloudInstall) && authentication === "required" ? {
          nodeInstallClaims: { ...(directInstall ? { direct: true } : {}), ...(cloudInstall ? { cloud: true } : {}) },
        } : {}),
        browserTunnel: { direct: true, cloudRelay: true },
        notificationPush: true,
        liveActivities: true,
        remoteDesktop: { direct: true, cloudRelay: true },
      } : {}),
      aiSessions: true,
      nodes: true,
      instanceBoard: true,
      triggers: true,
      stories: true,
      // Compatibility for the CLI release: additive capability with no frozen-payload projection for
      // older clients; they must move to CONTROL_PLANE_ACCESS_PROTOCOL_VERSION 2026-10-01.
      cliSessions: authentication === "required",
      // 本地信任会话只在 disabled 模式可用，且仅对 loopback 来源生效。
      localCliSessions: authentication === "disabled",
      ...(authentication === "required" ? {
        accessManagement: {
          userManagement: {
            users: true,
            identities: true,
            sessions: true,
          },
          authentication: {
            externalIdentity: {
              oidc: true,
              oauthAdapters: ["github"],
            },
          },
          authorization: {
            customRoles: true,
            nodeScopes: true,
            instanceScopes: true,
            authorizationRevisions: true,
          },
        },
      } : {}),
    };
    const payload = ControlPlanePublicIdentityPayloadSchema.parse({
      version: 1,
      kind: "control-plane",
      controlPlaneId: this.controlPlaneId(),
      publicKey: {
        algorithm: "Ed25519",
        encoding: "base64url",
        value: identity.publicKey,
        fingerprint: publicKeyFingerprint(identity.publicKey),
      },
      capabilities,
      protocolVersion: CONTROL_PLANE_ACCESS_PROTOCOL_VERSION,
      issuedAt: new Date(now).toISOString(),
      expiresAt: new Date(now + IDENTITY_DOCUMENT_TTL_MS).toISOString(),
    });
    const signature = crypto.sign(
      null,
      Buffer.from(controlPlaneIdentitySigningInput(payload)),
      this.privateKey(),
    ).toString("base64url");
    return ControlPlanePublicIdentityDocumentSchema.parse({ data: { payload, signature } });
  }

  publicIdentity() {
    const identity = this.identity.get();
    return {
      controlPlaneId: this.controlPlaneId(),
      algorithm: identity.algorithm,
      publicKey: identity.publicKey,
      fingerprint: publicKeyFingerprint(identity.publicKey),
    } as const;
  }

  notificationSigner() {
    const key = this.privateKey();
    return { publicKey: this.publicIdentity().publicKey, sign: (input: string) => {
      const domain = JSON.parse(input)?.[0];
      if (!["task-handoff:notification", "task-handoff:notification-grant", "task-handoff:activity"].includes(domain)) throw new Error("Invalid notification domain");
      return crypto.sign(null, Buffer.from(input), key).toString("base64url");
    } };
  }

  signCloudBindingChallenge(payload: unknown) {
    return crypto.sign(
      null,
      Buffer.from(`task-handoff:cloud-binding-challenge:v1\n${canonicalJson(payload)}`),
      this.privateKey(),
    ).toString("base64url");
  }

  signCloudOutboundRegistration(payload: unknown) {
    return crypto.sign(null, Buffer.from(outboundConnectionRegistrationSigningInput(payload)), this.privateKey()).toString("base64url");
  }

  signCloudOutboundRegistrationV2(payload: unknown) {
    return crypto.sign(null, Buffer.from(outboundConnectionRegistrationV2SigningInput(payload)), this.privateKey()).toString("base64url");
  }

  /** Proof of possession for one Relay session grant. */
  signRelayRoleProof(payload: RelayRoleProofPayload): RelayRoleProof {
    return {
      ...payload,
      signature: crypto.sign(null, Buffer.from(relayRoleProofSigningInput(payload)), this.privateKey()).toString("base64url"),
    };
  }

  /**
   * Signs the node-relay handshake accept. The caller passes the exact signing
   * input text so both sides of the channel derive it from the same schema.
   */
  signNodeRelayHandshake(input: string) {
    return crypto.sign(null, Buffer.from(input), this.privateKey()).toString("base64url");
  }

  acceptCloudAccessHandshake(authenticated: AuthenticatedClientHandshake) {
    const identity = this.publicIdentity();
    return acceptControlPlaneHandshake({
      authenticated,
      controlPlaneFingerprint: identity.fingerprint,
      controlPlanePrivateKey: this.privateKey(),
    });
  }

  signCloudClientTrustOutcome(input: Omit<CloudClientTrustOutcome, "protocolVersion" | "audience" | "controlPlanePublicKey" | "signature">) {
    const identity = this.publicIdentity();
    const unsigned = {
      protocolVersion: CLOUD_DEVICE_AUTH_PROTOCOL_VERSION,
      audience: CLOUD_DEVICE_TRUST_AUDIENCE,
      controlPlanePublicKey: identity.publicKey,
      ...input,
    };
    return CloudClientTrustOutcomeSchema.parse({
      ...unsigned,
      signature: crypto.sign(null, Buffer.from(cloudClientTrustOutcomeSigningInput(unsigned)), this.privateKey()).toString("base64url"),
    });
  }

  private privateKey() {
    const identity = this.identity.get();
    const privateKey = crypto.createPrivateKey({
      key: Buffer.from(identity.privateKeyPkcs8, "base64url"),
      format: "der",
      type: "pkcs8",
    });
    const derivedPublic = crypto.createPublicKey(privateKey).export({ format: "jwk" });
    if (derivedPublic.x !== identity.publicKey) {
      throw new Error("Stored Control Plane signing identity public and private keys do not match.");
    }
    return privateKey;
  }
}

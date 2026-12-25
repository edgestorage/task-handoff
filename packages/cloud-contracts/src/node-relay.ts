import { z } from "zod";
import { DateTimeSchema, IdSchema, OpaqueSecretSchema, Sha256DigestSchema } from "./common.ts";
import { NodeAccessFieldsSchema, NodeRelayHandleSchema, NodeResourceAccessSchema, RESOURCE_SHARING_CAPABILITY_HEADER, TrafficClassSchema, validateNodeAccessFields } from "./relay.ts";
import { NODE_RELAY_CONTROL_PROTOCOL_VERSION, OfficialAudience, OUTBOUND_CONNECTION_PROTOCOL_VERSION, RELAY_FRAMING_PROTOCOL_VERSION } from "./versions.ts";

/** Ed25519 public keys are 32-byte base64url strings, same shape as every other cloud key. */
export const PublicKeySchema = z.string().regex(/^[A-Za-z0-9_-]{43}$/);

/**
 * Scope vocabulary lives in `relay.ts` because the outbound registration
 * payload carries it; re-exported here so node-relay consumers keep one import.
 */
export { CloudRelayScopeSchema, CloudRelayScopesSchema } from "./relay.ts";
export type { CloudRelayScope, CloudRelayScopes } from "./relay.ts";

export const NodeRelayRegistryStatusSchema = z.enum(["active", "suspended", "revoked"]);

/**
 * The only node fields the cloud may hold or project. Endpoints, credentials and
 * business state stay out; the handle is opaque and resolves to nothing by itself.
 */
export const NodeRelayRegistryProjectionSchema = z.object({
  nodeHandle: NodeRelayHandleSchema,
  displayName: z.string().trim().min(1).max(160).optional(),
  publicKeyFingerprint: Sha256DigestSchema,
  status: NodeRelayRegistryStatusSchema,
  revision: z.number().int().positive(),
  createdAt: DateTimeSchema,
  updatedAt: DateTimeSchema,
  /** Aggregate node-channel bytes settled for this handle; optional for N-1 Coordinators. */
  usageBytes: z.number().int().nonnegative().optional(),
  access: NodeResourceAccessSchema.optional(),
});

/**
 * One-time binding token. Plaintext is shown exactly once (inside the command);
 * the cloud stores only its hash, bound to an account with a TTL. The optional
 * onboarding hint carries the Control Plane that generated the command so the
 * cloud can notify it once the node binds; the hint never becomes registry state.
 */
export const NodeRelayBindingTokenIssueRequestSchema = z.object({
  displayName: z.string().trim().min(1).max(160).optional(),
  onboardingControlPlaneId: IdSchema.optional(),
  onboardingBindingRevision: z.number().int().positive().optional(),
}).superRefine((value, context) => {
  if (Boolean(value.onboardingControlPlaneId) !== Boolean(value.onboardingBindingRevision)) context.addIssue({ code: "custom", message: "onboarding hint requires both controlPlaneId and bindingRevision" });
});

export const NodeRelayBindingTokenIssueSchema = z.object({
  tokenId: IdSchema,
  expiresAt: DateTimeSchema,
  /** Full install/CLI command, rendered once and never returned by list endpoints. */
  command: z.string().min(1).max(4096),
  /**
   * The one-time plaintext token, so a Control Plane that generated the command
   * can wrap it into its own install script invocation. Shown exactly once.
   */
  bindingToken: OpaqueSecretSchema.optional(),
});

export const NodeRelayBindingRedemptionRequestSchema = z.object({
  token: OpaqueSecretSchema,
  /** Stable Node Agent identity, forwarded to the claiming Control Plane. */
  nodeId: IdSchema.optional(),
  nodePublicKey: PublicKeySchema,
  nodePublicKeyFingerprint: Sha256DigestSchema,
  displayName: z.string().trim().min(1).max(160).optional(),
});

export const NodeRelayAccountHintSchema = z.object({
  maskedEmail: z.string().max(320).regex(/^[^@\s*]?\*{3}@[^@\s]+$/u).optional(),
});

export function maskNodeRelayEmail(email: string | undefined) {
  const parts = email?.trim().split("@");
  if (!parts || parts.length !== 2 || !parts[0] || !parts[1] || /\s/.test(email!)) return undefined;
  const local = Array.from(parts[0]);
  return `${local.length > 1 && local[0] !== "*" ? local[0] : ""}***@${parts[1]}`;
}

export const NodeRelayCredentialSchema = z.object({
  credential: OpaqueSecretSchema,
  expiresAt: DateTimeSchema,
});

export const NodeRelayBindingRedemptionSchema = z.object({
  nodeHandle: NodeRelayHandleSchema,
  accountId: IdSchema,
  /** The cloud origin the node pins its trust to; never contains the token. */
  serviceOrigin: z.string().url(),
  credential: OpaqueSecretSchema,
  credentialExpiresAt: DateTimeSchema,
  /**
   * The cloud signing key that verifies claim grants and attach capabilities,
   * shipped once at redemption so the node pins a trust anchor instead of
   * trusting whatever arrives over the same channel as the grant.
   */
  serviceSigningKey: z.object({ kid: z.string().trim().min(1).max(160), publicKey: PublicKeySchema }).optional(),
});

/** Credential-authenticated node requests: renewal and node-side unbind share this shape. */
export const NodeRelayCredentialRequestSchema = z.object({
  credential: OpaqueSecretSchema,
});
export const NodeRelayCredentialRenewalRequestSchema = NodeRelayCredentialRequestSchema;

/**
 * Node-channel attach capability. Roles pair `node-agent` with `control-plane`;
 * it never carries the access-only `deviceSessionId`/`ticketId` fields. The
 * node-agent role uses its own audience, the Control Plane keeps the existing
 * control-plane attach audience.
 */
export const RelayNodeChannelAttachRoleSchema = z.enum(["node-agent", "control-plane"]);
export const RelayNodeChannelAttachCapabilitySchema = z.object({
  protocolVersion: z.literal(RELAY_FRAMING_PROTOCOL_VERSION),
  channelKind: z.literal("node"),
  audience: z.enum([OfficialAudience.RelayNodeAgentAttach, OfficialAudience.RelayControlPlaneAttach]),
  allocationId: IdSchema,
  relayId: IdSchema,
  role: RelayNodeChannelAttachRoleSchema,
  controlPlaneId: IdSchema,
  accountId: IdSchema,
  bindingId: IdSchema,
  bindingRevision: z.number().int().positive(),
  nodeHandle: NodeRelayHandleSchema,
  trafficClass: TrafficClassSchema,
  rateLimit: z.object({ bytesPerSecond: z.number().int().positive(), burstBytes: z.number().int().positive() }).optional(),
  maxConcurrentChannels: z.number().int().positive().optional(),
  nonce: z.string().min(16).max(256),
  issuedAt: DateTimeSchema,
  expiresAt: DateTimeSchema,
  signature: OpaqueSecretSchema,
  ...NodeAccessFieldsSchema.shape,
}).superRefine((value, context) => {
  const expected = value.role === "node-agent" ? OfficialAudience.RelayNodeAgentAttach : OfficialAudience.RelayControlPlaneAttach;
  if (value.audience !== expected) context.addIssue({ code: "custom", path: ["audience"], message: `audience must match ${value.role} role` });
  validateNodeAccessFields(value, context);
});

/**
 * Cloud-signed claim grant. The node verifies it (canonical JSON + Ed25519) to
 * authorize exactly one (nodeHandle, controlPlaneId, bindingRevision) channel.
 */
export const NodeRelayClaimGrantPayloadSchema = z.object({
  protocolVersion: z.literal(RELAY_FRAMING_PROTOCOL_VERSION),
  audience: z.literal(OfficialAudience.RelayNodeClaimGrant),
  grantId: IdSchema,
  allocationId: IdSchema,
  nodeHandle: NodeRelayHandleSchema,
  controlPlaneId: IdSchema,
  accountId: IdSchema,
  bindingId: IdSchema,
  bindingRevision: z.number().int().positive(),
  relayId: IdSchema,
  relayRegion: z.string().trim().min(1).max(80),
  relayUrl: z.string().url(),
  nonce: z.string().min(16).max(256),
  issuedAt: DateTimeSchema,
  expiresAt: DateTimeSchema,
  /**
   * One-shot explicit retry inside this signed, allocation-bound grant. Present
   * only for a node that advertised trust-retry support; it can reopen a
   * rejected or expired request as pending, never approve it.
   */
  trustRetry: z.literal(true).optional(),
  /**
   * The claiming Control Plane's cloud identity key. The node verifies the
   * Control Plane's end-to-end handshake signature with it, so a Relay (or
   * anyone else) cannot impersonate the Control Plane. A node that needs to
   * authenticate the peer must refuse a grant that omits it.
   */
  controlPlanePublicKey: PublicKeySchema.optional(),
  ...NodeAccessFieldsSchema.shape,
}).superRefine((value, context) => validateNodeAccessFields(value, context));
export const NodeRelayClaimGrantSchema = NodeRelayClaimGrantPayloadSchema.safeExtend({ signature: OpaqueSecretSchema });

/**
 * Capabilities advertised on allocation polls share the package-wide header.
 * Older Coordinators ignore the header; current consumers parse it with the
 * same token helper as every other capability boundary.
 */
export const NODE_RELAY_TRUST_RETRY_CAPABILITY = "node-relay-trust-retry-v1";
export const NODE_RELAY_CAPABILITIES_HEADER = RESOURCE_SHARING_CAPABILITY_HEADER;

/**
 * Explicit Relay failures reported alongside a refresh request. This is a
 * separate signal from `refreshControlPlaneIds`: pending trust also needs a
 * fresh allocation, but it must not cool down a healthy Relay. Headers keep the
 * signal compatible with older strict allocation-request schemas.
 */
export const NODE_RELAY_FAILED_CONTROL_PLANE_IDS_HEADER = "x-task-handoff-node-relay-failed-control-plane-ids";

export const NODE_RELAY_TRUST_RETRY_UNSUPPORTED_NODE_AGENT = "node-agent-upgrade-required";
export const NODE_RELAY_TRUST_RETRY_UNSUPPORTED_NOT_OBSERVED = "node-agent-capability-not-observed";
export const NodeRelayTrustRetryUnsupportedReasonSchema = z.enum([
  NODE_RELAY_TRUST_RETRY_UNSUPPORTED_NODE_AGENT,
  NODE_RELAY_TRUST_RETRY_UNSUPPORTED_NOT_OBSERVED,
]);

export function parseNodeRelayFailedControlPlaneIds(value: string | undefined) {
  const ids = new Set<string>();
  for (const token of (value ?? "").split(",")) {
    const parsed = IdSchema.safeParse(token.trim());
    if (!parsed.success) continue;
    ids.add(parsed.data);
    if (ids.size === 8) break;
  }
  return [...ids];
}

/** The allocation the node fetches for itself (credential-authenticated node API). */
export const NodeRelayNodeAllocationSchema = z.object({
  allocationId: IdSchema,
  relayId: IdSchema,
  relayRegion: z.string().trim().min(1).max(80),
  relayUrl: z.string().url(),
  claimGrant: NodeRelayClaimGrantSchema,
  nodeAttach: RelayNodeChannelAttachCapabilitySchema,
  expiresAt: DateTimeSchema,
});

/** The allocation the Coordinator pushes to the claiming Control Plane. */
export const NodeRelayAllocationEventSchema = z.object({
  type: z.literal("node-relay-allocation"),
  protocolVersion: z.literal(OUTBOUND_CONNECTION_PROTOCOL_VERSION),
  allocationId: IdSchema,
  relayId: IdSchema,
  relayRegion: z.string().trim().min(1).max(80),
  relayUrl: z.string().url(),
  nodeHandle: NodeRelayHandleSchema,
  /** Lets a Control Plane avoid dialing a machine it already manages directly. */
  nodeId: IdSchema.optional(),
  accountId: IdSchema.optional(),
  controlPlaneId: IdSchema,
  bindingId: IdSchema,
  bindingRevision: z.number().int().positive(),
  controlPlaneAttach: RelayNodeChannelAttachCapabilitySchema,
  expiresAt: DateTimeSchema,
  /**
   * Non-secret identity of the node the Control Plane is about to meet: the
   * fingerprint pins the relay public key the node must prove possession of,
   * and the display name is the registry label for the local node record.
   */
  nodePublicKeyFingerprint: Sha256DigestSchema.optional(),
  displayName: z.string().trim().min(1).max(160).optional(),
  ...NodeAccessFieldsSchema.shape,
}).superRefine((value, context) => {
  if (value.accessMode) validateNodeAccessFields(value, context);
  else if (value.ownerAccountId !== undefined || value.shareGrantId !== undefined || value.shareRevision !== undefined || value.shareRole !== undefined) context.addIssue({ code: "custom", message: "shared access fields require accessMode" });
});

/**
 * What the node asks for when it (re)connects. A Control Plane whose previous
 * Relay attach was already consumed asks for a fresh allocation; otherwise the
 * Coordinator may reuse a live lease so repeated polls stay idempotent.
 */
export const NodeRelayAllocationRequestSchema = z.object({
  /** Stable Node Agent identity, used to backfill bindings created before it was recorded. */
  nodeId: IdSchema.optional(),
  controlPlaneId: IdSchema.optional(),
  refreshControlPlaneIds: z.array(IdSchema).max(8).optional(),
});

export const NodeRelayAllocationResponseSchema = z.object({
  allocations: z.array(NodeRelayNodeAllocationSchema),
});

/** Reconnect probing is deliberately small: at most ten peers, two samples, one shared budget. */
export const NODE_RELAY_PROBE_TARGET_LIMIT = 10;
export const NODE_RELAY_PROBE_SAMPLE_COUNT = 2;
export const NODE_RELAY_PROBE_BUDGET_MS = 1_200;
export const NODE_RELAY_ADAPTIVE_SELECTION_UNSUPPORTED_CODE = "NODE_RELAY_ADAPTIVE_SELECTION_UNSUPPORTED";

export const NodeRelayProbeTargetSchema = z.object({
  relayId: IdSchema,
  relayUrl: z.string().url(),
});

/**
 * Attempt-scoped target discovery. The response deliberately carries no CP
 * hint, server score, claim grant or attach capability: those stay server-side
 * until one winner has been selected.
 */
export const NodeRelayProbeTargetsRequestSchema = z.object({
  /** Client-owned response budget, bounded by the shared target limit. */
  maxTargets: z.number().int().min(1).max(NODE_RELAY_PROBE_TARGET_LIMIT).optional(),
  nodeId: IdSchema.optional(),
  controlPlaneIds: z.array(IdSchema).max(8).optional(),
});

export const NodeRelayProbeTargetsResponseSchema = z.object({
  targets: z.array(NodeRelayProbeTargetSchema).max(NODE_RELAY_PROBE_TARGET_LIMIT),
});

/**
 * Numeric and sample bounds are validated again by the Coordinator and invalid
 * rows are ignored, so one malformed measurement cannot fail a whole reconnect.
 */
export const NodeRelayProbeMeasurementSchema = z.object({
  relayId: IdSchema,
  rttMs: z.number().finite().nonnegative().optional(),
  sampleCount: z.number().int().nonnegative(),
  failureCount: z.number().int().nonnegative(),
  measuredAt: DateTimeSchema.optional(),
});

export const NodeRelayProbeEvidenceSchema = z.object({
  measurements: z.array(NodeRelayProbeMeasurementSchema).max(32),
});

/** Node Relay allocation v2. The winner is still the unchanged v1 allocation shape. */
export const NodeRelayAllocationRequestV2Schema = z.object({
  nodeId: IdSchema.optional(),
  controlPlaneId: IdSchema.optional(),
  refreshControlPlaneIds: z.array(IdSchema).max(8).optional(),
  probeEvidence: NodeRelayProbeEvidenceSchema.optional(),
});

export const NodeRelayAllocationErrorSchema = z.object({
  error: z.object({
    code: z.string().trim().min(1).max(80),
    message: z.string().trim().min(1).max(512),
    retryable: z.boolean().optional(),
  }),
});

/**
 * The node control connection only wakes the Node Agent. Allocation bodies stay
 * on the HTTPS snapshot endpoint, so an event can be lost or duplicated without
 * corrupting relay state.
 */
export const NodeRelayControlRegisterSchema = z.object({
  type: z.literal("register"),
  protocolVersion: z.literal(NODE_RELAY_CONTROL_PROTOCOL_VERSION),
  nodeId: IdSchema.optional(),
});

export const NodeRelayControlRegisteredSchema = z.object({
  type: z.literal("registered"),
  protocolVersion: z.literal(NODE_RELAY_CONTROL_PROTOCOL_VERSION),
  nodeHandle: NodeRelayHandleSchema,
  leaseExpiresAt: DateTimeSchema,
});

export const NodeRelayControlHeartbeatSchema = z.object({
  type: z.literal("heartbeat"),
  protocolVersion: z.literal(NODE_RELAY_CONTROL_PROTOCOL_VERSION),
});

export const NodeRelayControlHeartbeatAckSchema = z.object({
  type: z.literal("heartbeat-ack"),
  protocolVersion: z.literal(NODE_RELAY_CONTROL_PROTOCOL_VERSION),
  leaseExpiresAt: DateTimeSchema,
});

export const NodeRelayControlChangedSchema = z.object({
  type: z.literal("node-relay-changed"),
  protocolVersion: z.literal(NODE_RELAY_CONTROL_PROTOCOL_VERSION),
  reason: z.string().trim().min(1).max(80),
});

export const NodeRelayControlErrorSchema = z.object({
  type: z.literal("error"),
  protocolVersion: z.literal(NODE_RELAY_CONTROL_PROTOCOL_VERSION),
  code: z.string().trim().min(1).max(80),
  message: z.string().trim().min(1).max(512),
});

export const NodeRelayControlClientMessageSchema = z.discriminatedUnion("type", [
  NodeRelayControlRegisterSchema,
  NodeRelayControlHeartbeatSchema,
]);

export const NodeRelayControlServerMessageSchema = z.discriminatedUnion("type", [
  NodeRelayControlRegisteredSchema,
  NodeRelayControlHeartbeatAckSchema,
  NodeRelayControlChangedSchema,
  NodeRelayControlErrorSchema,
]);

export type NodeRelayRegistryProjection = z.infer<typeof NodeRelayRegistryProjectionSchema>;
export type RelayNodeChannelAttachCapability = z.infer<typeof RelayNodeChannelAttachCapabilitySchema>;
export type NodeRelayClaimGrant = z.infer<typeof NodeRelayClaimGrantSchema>;
export type NodeRelayNodeAllocation = z.infer<typeof NodeRelayNodeAllocationSchema>;
export type NodeRelayAllocationEvent = z.infer<typeof NodeRelayAllocationEventSchema>;
export type NodeRelayBindingRedemption = z.infer<typeof NodeRelayBindingRedemptionSchema>;
export type NodeRelayProbeTarget = z.infer<typeof NodeRelayProbeTargetSchema>;
export type NodeRelayProbeTargetsRequest = z.infer<typeof NodeRelayProbeTargetsRequestSchema>;
export type NodeRelayProbeTargetsResponse = z.infer<typeof NodeRelayProbeTargetsResponseSchema>;
export type NodeRelayProbeMeasurement = z.infer<typeof NodeRelayProbeMeasurementSchema>;
export type NodeRelayProbeEvidence = z.infer<typeof NodeRelayProbeEvidenceSchema>;
export type NodeRelayAllocationRequestV2 = z.infer<typeof NodeRelayAllocationRequestV2Schema>;
export type NodeRelayAllocationError = z.infer<typeof NodeRelayAllocationErrorSchema>;
export type NodeRelayControlRegister = z.infer<typeof NodeRelayControlRegisterSchema>;
export type NodeRelayControlRegistered = z.infer<typeof NodeRelayControlRegisteredSchema>;
export type NodeRelayControlChanged = z.infer<typeof NodeRelayControlChangedSchema>;

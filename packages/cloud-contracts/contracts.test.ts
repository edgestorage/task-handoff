import assert from "node:assert/strict";
import { createHash, generateKeyPairSync } from "node:crypto";
import test from "node:test";
import * as publicContracts from "./src/index.ts";
import {
  AccessTicketSchema,
  AccountApiContextSchema,
  AccountPublicProfileSchema,
  BindingChallengeCapabilitySchema,
  CONTROL_PLANE_SHARED_ACCESS_CAPABILITY,
  ControlPlaneDirectoryEntrySchema,
  DeviceSessionSchema,
  NodeRelayAllocationErrorSchema,
  NodeRelayAllocationEventSchema,
  NodeRelayAllocationRequestSchema,
  NodeRelayAllocationRequestV2Schema,
  NodeRelayClaimGrantPayloadSchema,
  NODE_RELAY_CAPABILITIES_HEADER,
  NODE_RELAY_FAILED_CONTROL_PLANE_IDS_HEADER,
  NODE_RELAY_TRUST_RETRY_CAPABILITY,
  NodeRelayProbeTargetsResponseSchema,
  parseNodeRelayFailedControlPlaneIds,
  OfficialAudience,
  OutboundConnectionRegistrationSchema,
  OutboundConnectionRegistrationV2Schema,
  ControlPlaneRegistrationChallengeSchema,
  ControlPlaneRegistrationRejectedSchema,
  outboundConnectionRegistrationV2SigningInput,
  OFFICIAL_ACCOUNT_API_PROTOCOL_VERSION,
  CONTROL_PLANE_BINDING_PROTOCOL_VERSION,
  OUTBOUND_CONNECTION_PROTOCOL_VERSION,
  CONTROL_PLANE_REGISTRATION_PROTOCOL_VERSION,
  CONTROL_PLANE_REGISTRATION_PROTOCOL_VERSION_V2,
  RELAY_FRAMING_PROTOCOL_VERSION,
  RelayAttachCapabilitySchema,
  RelayChannelSchema,
  RelayNodeChannelAttachCapabilitySchema,
  RelayRevocationSchema,
  ControlPlaneResourceAccessSchema,
  NodeResourceAccessSchema,
  RESOURCE_SHARING_CLIENT_CAPABILITY,
  CLOUD_CLIENT_HANDSHAKE_AUDIENCE,
  CLOUD_DEVICE_AUTH_PROTOCOL_VERSION,
  CLOUD_DEVICE_TRUST_AUDIENCE,
  ClientHelloSchema,
  CloudClientHandshakeReplySchema,
  CloudDeviceAuthSchema,
  RELAY_SESSION_PROTOCOL_VERSION,
  RelaySessionAudience,
  RelayCapabilityReportSchema,
  relaySessionCapabilitiesFromHeader,
  normalizeRelayCapabilities,
  acceptControlPlaneHandshake,
  beginClientHandshake,
  cloudClientTranscriptSigningInput,
  cloudClientTrustOutcomeSigningInput,
  cloudDeviceAuthBindings,
  cloudDeviceAuthSigningInput,
  cloudDeviceComparisonCodeInput,
  cloudDeviceFingerprintInput,
  formatCloudDeviceComparisonCode,
  finishClientHandshake,
  type AccessTicket,
  type RelaySessionGrant,
  type RelaySessionTranscriptTicket,
} from "./src/index.ts";

const at = "2026-08-10T00:00:00.000Z";
const fingerprint = `sha256:${"a".repeat(43)}`;

test("v0.0.80 mobile sessions remain independent of notification subscriptions", () => {
  const device = { id: "session_a", kind: "mobile", deviceName: "Phone", createdAt: at, expiresAt: at };
  assert.deepEqual(DeviceSessionSchema.parse({ ...device, notificationToken: "private" }), device);
  const recipient = {
    senderPublicKey: "a".repeat(43), grantRevision: 1, installationId: "installed-device", expiresAt: at,
    encryptionKey: { kty: "EC", crv: "P-256", x: "b".repeat(43), y: "c".repeat(43) },
  };
  for (const mode of ["direct", "cloud-relay"]) {
    assert.deepEqual(publicContracts.NotificationRecipientSchema.parse({
      ...recipient, mode, platformToken: "private", accountId: "hidden", future: {},
      encryptionKey: { ...recipient.encryptionKey, d: "not public" },
    }), recipient);
  }
  assert.equal(publicContracts.NotificationRecipientSchema.safeParse({ ...recipient, grantRevision: 0 }).success, false);
  assert.equal(publicContracts.NotificationRecipientSchema.safeParse({ ...recipient, encryptionKey: undefined }).success, false);
});

test("notification wire fields exclude private content and do not accept plaintext as a ciphertext", () => {
  const envelope = {
    installationId: "device", grantRevision: 1, senderPublicKey: "a".repeat(43), deliveryKey: "b".repeat(43),
    signature: "c".repeat(86), expiresAt: at, ciphertext: `abc..${"x".repeat(16)}.abcd.${"x".repeat(22)}`,
  };
  assert.deepEqual(publicContracts.NotificationEnvelopeSchema.parse({
    ...envelope, title: "secret", message: "not-for-cloud", instanceId: "private", future: true,
  }), envelope);
  for (const ciphertext of ["plaintext", `abc..${"x".repeat(16)}.${"y".repeat(3400)}.${"z".repeat(22)}`]) {
    assert.equal(publicContracts.NotificationEnvelopeSchema.safeParse({ ...envelope, ciphertext }).success, false);
  }
  assert.deepEqual(publicContracts.NotificationSubmissionResultSchema.parse({ status: "accepted", deliveryKey: envelope.deliveryKey, future: true }),
    { status: "accepted", deliveryKey: envelope.deliveryKey });
});

test("public protocol versions use independent YYYY-MM-DD constants", () => {
  for (const version of [OFFICIAL_ACCOUNT_API_PROTOCOL_VERSION, CONTROL_PLANE_BINDING_PROTOCOL_VERSION, CONTROL_PLANE_REGISTRATION_PROTOCOL_VERSION, CONTROL_PLANE_REGISTRATION_PROTOCOL_VERSION_V2, OUTBOUND_CONNECTION_PROTOCOL_VERSION, RELAY_FRAMING_PROTOCOL_VERSION]) {
    assert.match(version, /^\d{4}-\d{2}-\d{2}$/);
  }
  assert.equal(AccountApiContextSchema.safeParse({ protocolVersion: OFFICIAL_ACCOUNT_API_PROTOCOL_VERSION, audience: OfficialAudience.AccountApi }).success, true);
});

test("account API projections contain only client-visible fields", () => {
  const profile = { id: "account_a", email: "USER@example.com", emailVerified: true, hasPassword: true, status: "active", createdAt: at };
  assert.equal(AccountPublicProfileSchema.parse(profile).email, "user@example.com");
  assert.equal("passwordHash" in AccountPublicProfileSchema.parse({ ...profile, passwordHash: "leak" }), false);

  const device = { id: "session_a", kind: "mobile", deviceName: "Phone", createdAt: at, expiresAt: at };
  assert.deepEqual(DeviceSessionSchema.parse(device), device);
  const projectedDevice = DeviceSessionSchema.parse({ ...device, accountId: "account_a", tokenFamilyId: "family_a" });
  assert.equal("accountId" in projectedDevice, false);
  assert.equal("tokenFamilyId" in projectedDevice, false);
  // Control Planes sign in as their own device session, so the public device list must
  // keep accepting the kind the cloud service returns for them.
  assert.equal(DeviceSessionSchema.safeParse({ ...device, kind: "control-plane", platform: "control-plane" }).success, true);
  assert.equal(DeviceSessionSchema.safeParse({ ...device, kind: "cli" }).success, false);
});

test("public package does not export Cloud persistence or credential models", () => {
  for (const internalName of ["OfficialAccountSchema", "TokenFamilySchema", "SecurityEventSchema", "StoredRecordEnvelopeSchema", "parseStoredRecord"]) {
    assert.equal(internalName in publicContracts, false, `${internalName} must remain Cloud-internal`);
  }
});

test("node relay v2 contracts are additive and keep the allocation winner opaque", () => {
  const v1Request = { nodeId: "node_machine", refreshControlPlaneIds: ["control_plane_a"] };
  assert.equal(NodeRelayAllocationRequestSchema.safeParse(v1Request).success, true);
  assert.deepEqual(NodeRelayAllocationRequestSchema.parse({ ...v1Request, probeEvidence: { measurements: [] } }), v1Request);

  const targets = {
    targets: [
      { relayId: "relay_a", relayUrl: "wss://relay-a.example.test/connect" },
      { relayId: "relay_b", relayUrl: "wss://relay-b.example.test/connect" },
      { relayId: "relay_c", relayUrl: "wss://relay-c.example.test/connect" },
    ],
  };
  assert.deepEqual(NodeRelayProbeTargetsResponseSchema.parse(targets), targets);
  assert.equal(NodeRelayProbeTargetsResponseSchema.safeParse({ targets: Array.from({ length: 11 }, () => targets.targets[0]) }).success, false);
  assert.equal("claimGrant" in NodeRelayProbeTargetsResponseSchema.parse({ targets: [{ ...targets.targets[0], claimGrant: "leak" }] }).targets[0], false);

  const v2Request = {
    nodeId: "node_machine",
    refreshControlPlaneIds: ["control_plane_a"],
    probeEvidence: {
      measurements: [{ relayId: "relay_a", rttMs: 24.5, sampleCount: 2, failureCount: 0, measuredAt: at }],
    },
  };
  assert.deepEqual(NodeRelayAllocationRequestV2Schema.parse(v2Request), v2Request);
  assert.equal("batchId" in NodeRelayAllocationRequestV2Schema.parse({ ...v2Request, batchId: "batch_a" }), false);
  assert.equal("unexpected" in NodeRelayAllocationRequestV2Schema.parse({ ...v2Request, unexpected: true }), false);
  assert.equal(NodeRelayAllocationRequestV2Schema.safeParse({ ...v2Request, probeEvidence: { measurements: [{ ...v2Request.probeEvidence.measurements[0], rttMs: -1 }] } }).success, false);
  assert.equal(NodeRelayAllocationErrorSchema.safeParse({ error: { code: "NODE_RELAY_ADAPTIVE_SELECTION_UNSUPPORTED", message: "Not available." } }).success, true);
  assert.equal("secret" in NodeRelayAllocationErrorSchema.parse({ error: { code: "NO", message: "Not available.", secret: "leak" } }).error, false);
});

test("binding directory excludes node, instance, endpoint, and business state", () => {
  const challenge = {
    protocolVersion: CONTROL_PLANE_BINDING_PROTOCOL_VERSION,
    audience: OfficialAudience.Binding,
    challengeId: "challenge_a",
    challenge: "c".repeat(32),
    serviceOrigin: "https://cloud.example.test",
    identity: { controlPlaneId: "control_plane_a", algorithm: "Ed25519", publicKey: "p".repeat(43), fingerprint },
    nonce: "n".repeat(16),
    initiatingAdminSessionId: "session_admin",
    issuedAt: at,
    expiresAt: at,
  };
  assert.equal(BindingChallengeCapabilitySchema.safeParse(challenge).success, true);
  assert.equal("nodeId" in BindingChallengeCapabilitySchema.parse({ ...challenge, nodeId: "node_a" }), false);

  const entry = { bindingId: "binding_a", controlPlaneId: "control_plane_a", displayName: { default: "Office" }, publicKeyFingerprint: fingerprint, bindingRevision: 1, remoteAccess: "enabled", relayUsageBytes: 0 };
  assert.equal(ControlPlaneDirectoryEntrySchema.safeParse(entry).success, true);
  for (const forbidden of [{ nodeId: "node_a" }, { instanceId: "instance_a" }, { business: "online" }, { endpoint: "http://127.0.0.1:8091" }]) {
    const parsed = ControlPlaneDirectoryEntrySchema.parse({ ...entry, ...forbidden });
    for (const key of Object.keys(forbidden)) assert.equal(key in parsed, false);
  }
});

test("ticket, registration, and relay contracts bind authority identities", () => {
  const ticket = { protocolVersion: OUTBOUND_CONNECTION_PROTOCOL_VERSION, audience: OfficialAudience.ControlPlaneAccess, ticketId: "ticket_a", accountId: "account_a", deviceSessionId: "session_mobile", controlPlaneId: "control_plane_a", bindingId: "binding_a", bindingRevision: 2, targetPublicKeyFingerprint: fingerprint, nonce: "n".repeat(16), trafficClasses: ["interactive"], ownerAccountId: "account_a", accessMode: "owner", accessRoleId: "role_admin", issuedAt: at, expiresAt: at, signature: "s".repeat(32) };
  assert.equal(AccessTicketSchema.safeParse(ticket).success, true);
  assert.equal("endpoint" in AccessTicketSchema.parse({ ...ticket, endpoint: "tcp://node:1" }), false);

  const attach = { protocolVersion: RELAY_FRAMING_PROTOCOL_VERSION, audience: OfficialAudience.RelayClientAttach, allocationId: "allocation_a", relayId: "relay_a", role: "client", controlPlaneId: "control_plane_a", accountId: "account_a", deviceSessionId: "session_mobile", bindingId: "binding_a", ticketId: "ticket_a", bindingRevision: 2, trafficClass: "interactive", nonce: "n".repeat(16), ownerAccountId: "account_a", accessMode: "owner", accessRoleId: "role_admin", issuedAt: at, expiresAt: at, signature: "s".repeat(32) };
  assert.equal(RelayAttachCapabilitySchema.safeParse(attach).success, true);
  assert.equal(RelayAttachCapabilitySchema.safeParse({ ...attach, audience: OfficialAudience.RelayControlPlaneAttach }).success, false);
  assert.equal(RelayChannelSchema.safeParse({ channelId: "channel_a", allocationId: "allocation_a", controlPlaneId: "control_plane_a", bindingRevision: 2, trafficClass: "interactive", state: "waiting-for-peer", clientAttached: true, controlPlaneAttached: false, leaseExpiresAt: at }).success, true);

  const registration = { protocolVersion: CONTROL_PLANE_REGISTRATION_PROTOCOL_VERSION, audience: OfficialAudience.CoordinatorControl, connectionId: "connection_a", processInstanceId: "process_a", reportedControlPlaneId: "control_plane_a", publicKey: "p".repeat(43), publicKeyFingerprint: fingerprint, epoch: 1, capabilities: ["request", "stream", "websocket"], issuedAt: at, expiresAt: at, signature: "s".repeat(32) };
  assert.equal(OutboundConnectionRegistrationSchema.safeParse(registration).success, true);
  assert.equal(OutboundConnectionRegistrationSchema.safeParse({ ...registration, bindingId: "binding_a" }).success, false);
});

test("v2 registration uses a Coordinator challenge and keeps rejection codes extensible", () => {
  const challenge = {
    type: "connect-challenge",
    protocolVersion: CONTROL_PLANE_REGISTRATION_PROTOCOL_VERSION_V2,
    challengeId: "registration_challenge_a",
    nonce: "n".repeat(32),
    serverTime: at,
    expiresAt: at,
  };
  assert.equal(ControlPlaneRegistrationChallengeSchema.safeParse(challenge).success, true);
  assert.equal(ControlPlaneRegistrationChallengeSchema.safeParse({ ...challenge, nonce: "short" }).success, false);
  assert.equal("futureField" in ControlPlaneRegistrationChallengeSchema.parse({ ...challenge, futureField: true }), false);

  const base = {
    protocolVersion: CONTROL_PLANE_REGISTRATION_PROTOCOL_VERSION_V2,
    audience: OfficialAudience.CoordinatorControl,
    challengeId: challenge.challengeId,
    nonce: challenge.nonce,
    connectionId: "connection_a",
    processInstanceId: "process_a",
    reportedControlPlaneId: "control_plane_a",
    publicKey: "p".repeat(43),
    publicKeyFingerprint: fingerprint,
    epoch: 1,
    capabilities: ["request", "stream", "websocket"],
    signature: "s".repeat(32),
  };
  assert.equal(OutboundConnectionRegistrationV2Schema.safeParse(base).success, true);
  const v2WithTimestamps = OutboundConnectionRegistrationV2Schema.parse({ ...base, issuedAt: at, expiresAt: at });
  assert.equal("issuedAt" in v2WithTimestamps, false);
  assert.equal("expiresAt" in v2WithTimestamps, false);
  assert.equal(OutboundConnectionRegistrationV2Schema.safeParse({ ...base, challengeId: undefined }).success, false);
  assert.equal(OutboundConnectionRegistrationV2Schema.safeParse({ ...base, bindingId: "binding_a" }).success, false);
  assert.equal(OutboundConnectionRegistrationSchema.safeParse(base).success, false, "the v1 schema must not accept v2 registrations");

  const { signature: _signature, ...payload } = base;
  const signingInput = outboundConnectionRegistrationV2SigningInput(payload);
  assert.match(signingInput, /^task-handoff:outbound-control-registration:v2\n/);
  assert.notEqual(signingInput, outboundConnectionRegistrationV2SigningInput({ ...payload, nonce: "n".repeat(33) }));

  const rejected = {
    type: "register-rejected",
    code: "CONTROL_PLANE_REGISTRATION_CLOCK_SKEW",
    message: "The Control Plane clock is out of sync with the Coordinator.",
    retryable: true,
    details: { serverTime: at, clientIssuedAt: at, clockSkewMs: 120_000, bindingStatus: "active", futureDetail: "ignored" },
  };
  const parsed = ControlPlaneRegistrationRejectedSchema.parse(rejected);
  assert.equal(parsed.details?.clockSkewMs, 120_000);
  assert.equal((parsed.details as Record<string, unknown> | undefined)?.futureDetail, undefined);
  assert.equal(ControlPlaneRegistrationRejectedSchema.safeParse({ ...rejected, retryable: "yes" }).success, false);
  assert.equal(ControlPlaneRegistrationRejectedSchema.safeParse({ ...rejected, code: "FUTURE_CODE" }).success, true);
});

test("shared authority fields are complete and resource-role scoped", () => {
  assert.equal(RESOURCE_SHARING_CLIENT_CAPABILITY, "resource-sharing-v1");
  assert.equal(CONTROL_PLANE_SHARED_ACCESS_CAPABILITY, "shared-access-v1");
  assert.equal(ControlPlaneResourceAccessSchema.safeParse({ kind: "owner" }).success, true);
  assert.equal(ControlPlaneResourceAccessSchema.safeParse({ kind: "shared", shareId: "share_a", revision: 2, role: "role_viewer", expiresAt: at }).success, true);
  assert.equal(ControlPlaneResourceAccessSchema.safeParse({ kind: "shared", shareId: "share_a", revision: 2, role: "viewer", expiresAt: at }).success, false);
  assert.equal(ControlPlaneResourceAccessSchema.safeParse({ kind: "shared", shareId: "share_a", revision: 2, role: "use", expiresAt: at }).success, false);
  assert.equal(NodeResourceAccessSchema.safeParse({ kind: "shared", shareId: "share_a", revision: 2, role: "use", expiresAt: at }).success, true);
  assert.equal(NodeResourceAccessSchema.safeParse({ kind: "shared", shareId: "share_a", revision: 2, role: "role_viewer", expiresAt: at }).success, false);
  assert.equal(NodeResourceAccessSchema.safeParse({ kind: "shared", shareId: "share_a", revision: 2, expiresAt: at }).success, false);

  const ownerTicket = { protocolVersion: OUTBOUND_CONNECTION_PROTOCOL_VERSION, audience: OfficialAudience.ControlPlaneAccess, ticketId: "ticket_owner", accountId: "account_owner", deviceSessionId: "session_a", controlPlaneId: "control_plane_a", bindingId: "binding_a", bindingRevision: 2, targetPublicKeyFingerprint: fingerprint, nonce: "n".repeat(32), trafficClasses: ["interactive"], issuedAt: at, expiresAt: at, signature: "s".repeat(64), ownerAccountId: "account_owner", accessMode: "owner", accessRoleId: "role_admin" };
  const sharedTicket = { ...ownerTicket, ticketId: "ticket_shared", accountId: "account_grantee", accessMode: "shared", shareGrantId: "share_a", shareRevision: 3, accessRoleId: "role_operator" };
  assert.equal(AccessTicketSchema.safeParse(ownerTicket).success, true);
  assert.equal(AccessTicketSchema.safeParse(sharedTicket).success, true);
  assert.equal(AccessTicketSchema.safeParse({ ...ownerTicket, accessRoleId: undefined }).success, false);
  assert.equal(AccessTicketSchema.safeParse({ ...ownerTicket, accessMode: undefined }).success, false);
  assert.equal(AccessTicketSchema.safeParse({ ...ownerTicket, ownerAccountId: undefined }).success, false);
  assert.equal(AccessTicketSchema.safeParse({ ...ownerTicket, accessMode: "shared" }).success, false);
  assert.equal(AccessTicketSchema.safeParse({ ...sharedTicket, shareRevision: undefined }).success, false);
  assert.equal(AccessTicketSchema.safeParse({ ...sharedTicket, accessRoleId: "viewer" }).success, false);
  assert.equal("shareRole" in AccessTicketSchema.parse({ ...sharedTicket, shareRole: "use" }), false);
  assert.equal(AccessTicketSchema.safeParse({ ...sharedTicket, ownerAccountId: "account_grantee" }).success, false);

  const attach = { protocolVersion: RELAY_FRAMING_PROTOCOL_VERSION, audience: OfficialAudience.RelayClientAttach, allocationId: "allocation_a", relayId: "relay_a", role: "client", controlPlaneId: "control_plane_a", accountId: "account_grantee", deviceSessionId: "session_a", bindingId: "binding_a", ticketId: "ticket_shared", bindingRevision: 2, trafficClass: "interactive", nonce: "n".repeat(16), issuedAt: at, expiresAt: at, signature: "s".repeat(32), ownerAccountId: "account_owner", accessMode: "shared", shareGrantId: "share_a", shareRevision: 3, accessRoleId: "role_operator" };
  assert.equal(RelayAttachCapabilitySchema.safeParse(attach).success, true);
  assert.equal(RelayAttachCapabilitySchema.safeParse({ ...attach, accessRoleId: undefined }).success, false);
  assert.equal(RelayAttachCapabilitySchema.safeParse({ ...attach, accessRoleId: "operator" }).success, false);
  assert.equal("shareRole" in RelayAttachCapabilitySchema.parse({ ...attach, shareRole: "use" }), false);
  assert.equal(RelayAttachCapabilitySchema.safeParse({ ...attach, shareGrantId: undefined }).success, false);
  assert.equal("shareRole" in RelayAttachCapabilitySchema.parse({ ...attach, shareRole: "use" }), false);
});

test("node grants and revocations carry complete shared node authority", () => {
  const shared = { ownerAccountId: "account_owner", accessMode: "shared", shareGrantId: "share_node_a", shareRevision: 4, shareRole: "use" };
  const nodeAttach = { protocolVersion: RELAY_FRAMING_PROTOCOL_VERSION, channelKind: "node", audience: OfficialAudience.RelayControlPlaneAttach, allocationId: "allocation_node", relayId: "relay_a", role: "control-plane", controlPlaneId: "control_plane_a", accountId: "account_grantee", bindingId: "binding_a", bindingRevision: 2, nodeHandle: "node_alpha", trafficClass: "interactive", nonce: "n".repeat(16), issuedAt: at, expiresAt: at, signature: "s".repeat(32), ...shared };
  assert.equal(RelayNodeChannelAttachCapabilitySchema.safeParse(nodeAttach).success, true);
  assert.equal(RelayNodeChannelAttachCapabilitySchema.safeParse({ ...nodeAttach, shareRole: "viewer" }).success, false);
  assert.equal("accessRoleId" in RelayNodeChannelAttachCapabilitySchema.parse({ ...nodeAttach, accessRoleId: "role_admin" }), false);
  assert.equal(RelayNodeChannelAttachCapabilitySchema.safeParse({ ...nodeAttach, accessMode: undefined }).success, false);

  const claimGrant = { protocolVersion: RELAY_FRAMING_PROTOCOL_VERSION, audience: OfficialAudience.RelayNodeClaimGrant, grantId: "grant_a", allocationId: "allocation_node", nodeHandle: "node_alpha", controlPlaneId: "control_plane_a", accountId: "account_grantee", bindingId: "binding_a", bindingRevision: 2, relayId: "relay_a", relayRegion: "test", relayUrl: "https://relay.example.test", nonce: "n".repeat(16), issuedAt: at, expiresAt: at, controlPlanePublicKey: "p".repeat(43), ...shared };
  assert.equal(NodeRelayClaimGrantPayloadSchema.safeParse(claimGrant).success, true);
  assert.equal(NodeRelayClaimGrantPayloadSchema.safeParse({ ...claimGrant, shareRevision: undefined }).success, false);
  assert.equal(NodeRelayClaimGrantPayloadSchema.safeParse({ ...claimGrant, trustRetry: true }).success, true);
  assert.equal(NodeRelayClaimGrantPayloadSchema.safeParse({ ...claimGrant, trustRetry: false }).success, false);
  assert.equal(NODE_RELAY_TRUST_RETRY_CAPABILITY, "node-relay-trust-retry-v1");
  assert.equal(NODE_RELAY_CAPABILITIES_HEADER, "x-task-handoff-capabilities");
  assert.equal(NODE_RELAY_FAILED_CONTROL_PLANE_IDS_HEADER, "x-task-handoff-node-relay-failed-control-plane-ids");
  assert.deepEqual(parseNodeRelayFailedControlPlaneIds("control_plane_a, bad id,control_plane_a,control_plane_b"), ["control_plane_a", "control_plane_b"]);

  const allocationEvent = { type: "node-relay-allocation", protocolVersion: OUTBOUND_CONNECTION_PROTOCOL_VERSION, allocationId: "allocation_node", relayId: "relay_a", relayRegion: "test", relayUrl: "https://relay.example.test", nodeHandle: "node_alpha", accountId: "account_grantee", controlPlaneId: "control_plane_a", bindingId: "binding_a", bindingRevision: 2, controlPlaneAttach: nodeAttach, expiresAt: at, ...shared };
  assert.equal(NodeRelayAllocationEventSchema.safeParse(allocationEvent).success, true);
  assert.equal(NodeRelayAllocationEventSchema.safeParse({ ...allocationEvent, ownerAccountId: undefined }).success, false);

  const revocation = { protocolVersion: RELAY_FRAMING_PROTOCOL_VERSION, audience: OfficialAudience.RelayRevocation, revocationId: "revocation_share", channelKind: "node", shareGrantId: "share_node_a", shareRevision: 4, accessMode: "shared", shareRole: "use", issuedAt: at, expiresAt: at, signature: "s".repeat(32) };
  assert.equal(RelayRevocationSchema.safeParse(revocation).success, true);
  assert.equal(RelayRevocationSchema.safeParse({ ...revocation, shareRevision: undefined }).success, false);
  assert.equal(RelayRevocationSchema.safeParse({ ...revocation, shareRole: "role_viewer" }).success, false);
  assert.equal(RelayRevocationSchema.safeParse({ ...revocation, accessRoleId: "role_viewer" }).success, false);

  const ownerRevocation = { protocolVersion: RELAY_FRAMING_PROTOCOL_VERSION, audience: OfficialAudience.RelayRevocation, revocationId: "revocation_owner", channelKind: "access", bindingId: "binding_a", ownerAccountId: "account_owner", accessMode: "owner", issuedAt: at, expiresAt: at, signature: "s".repeat(32) };
  assert.equal(RelayRevocationSchema.safeParse(ownerRevocation).success, true);
  assert.equal(RelayRevocationSchema.safeParse({ ...ownerRevocation, ownerAccountId: undefined }).success, false);
  assert.equal(RelayRevocationSchema.safeParse({ ...ownerRevocation, shareGrantId: "share_a", shareRevision: 1 }).success, false);
  assert.equal(RelayRevocationSchema.safeParse({ ...ownerRevocation, channelKind: "node" }).success, false);

  const accessRevocation = { ...revocation, revocationId: "revocation_access", channelKind: "access", shareGrantId: "share_a", shareRole: undefined, accessRoleId: "role_viewer" };
  assert.equal(RelayRevocationSchema.safeParse(accessRevocation).success, true);
  assert.equal(RelayRevocationSchema.safeParse({ ...accessRevocation, accessRoleId: undefined }).success, false);
});

test("registration capabilities are additive for independently upgraded clients", () => {
  const registration = { protocolVersion: CONTROL_PLANE_REGISTRATION_PROTOCOL_VERSION, audience: OfficialAudience.CoordinatorControl, connectionId: "connection_a", processInstanceId: "process_a", reportedControlPlaneId: "control_plane_a", publicKey: "p".repeat(43), publicKeyFingerprint: fingerprint, epoch: 1, capabilities: ["request", CONTROL_PLANE_SHARED_ACCESS_CAPABILITY], issuedAt: at, expiresAt: at, signature: "s".repeat(32) };
  assert.equal(OutboundConnectionRegistrationSchema.safeParse(registration).success, true);
  assert.equal(OutboundConnectionRegistrationSchema.safeParse({ ...registration, capabilities: ["future-capability-v1"] }).success, true);
  const capabilities = [...Array.from({ length: 1022 }, (_, index) => `future-capability-${index}`), "relay-session-policy-v1", "x".repeat(80)];
  assert.equal(OutboundConnectionRegistrationSchema.safeParse({ ...registration, capabilities }).success, true);
  assert.deepEqual(RelayCapabilityReportSchema.parse({ capabilities }).capabilities, capabilities);
  assert.deepEqual(relaySessionCapabilitiesFromHeader(capabilities.join(",")), capabilities);
  assert.deepEqual(normalizeRelayCapabilities([...capabilities, null, "", "  relay-session-policy-v1 "]), capabilities);
  for (const invalid of [[...capabilities, "overflow"], ["x".repeat(81)]]) {
    assert.equal(OutboundConnectionRegistrationSchema.safeParse({ ...registration, capabilities: invalid }).success, false);
    assert.equal(RelayCapabilityReportSchema.safeParse({ capabilities: invalid }).success, false);
    assert.equal(RelayCapabilityReportSchema.safeParse({ capabilities: [], requiredCapabilities: invalid }).success, false);
    assert.throws(() => normalizeRelayCapabilities(invalid));
  }
});

test("X25519 session key is bound to the signed Control Plane and ticket transcript", () => {
  const controlPlane = generateKeyPairSync("ed25519");
  const publicX = controlPlane.publicKey.export({ format: "jwk" }).x;
  assert.ok(publicX);
  const fingerprint = `sha256:${createHash("sha256").update(Buffer.from(publicX, "base64url")).digest("base64url")}`;
  const ticket: AccessTicket = { protocolVersion: OUTBOUND_CONNECTION_PROTOCOL_VERSION, audience: OfficialAudience.ControlPlaneAccess, ticketId: "ticket_a", accountId: "account_a", deviceSessionId: "session_a", controlPlaneId: "control_plane_a", bindingId: "binding_a", bindingRevision: 2, trafficClasses: ["interactive"], ownerAccountId: "account_a", accessMode: "owner", accessRoleId: "role_admin", nonce: "n".repeat(32), targetPublicKeyFingerprint: fingerprint, issuedAt: at, expiresAt: "2026-08-10T00:05:00.000Z", signature: "s".repeat(64) };
  const client = beginClientHandshake(ticket);
  const accepted = acceptControlPlaneHandshake({ authenticated: { ticket, clientEphemeralPublicKey: client.hello.clientEphemeralPublicKey }, controlPlaneFingerprint: fingerprint, controlPlanePrivateKey: controlPlane.privateKey });
  const clientKey = finishClientHandshake(client.privateState, accepted.response, controlPlane.publicKey);
  assert.deepEqual(clientKey, accepted.sessionKey);
  assert.throws(() => finishClientHandshake({ ...client.privateState, ticket: { ...ticket, bindingRevision: 1 } }, accepted.response, controlPlane.publicKey), { code: "E2E_HANDSHAKE_INVALID" });

  const sharedTicket: AccessTicket = { ...ticket, accountId: "account_grantee", ownerAccountId: "account_owner", accessMode: "shared", shareGrantId: "share_a", shareRevision: 3, accessRoleId: "role_viewer" };
  const sharedClient = beginClientHandshake(sharedTicket);
  const sharedAccepted = acceptControlPlaneHandshake({ authenticated: { ticket: sharedTicket, clientEphemeralPublicKey: sharedClient.hello.clientEphemeralPublicKey }, controlPlaneFingerprint: fingerprint, controlPlanePrivateKey: controlPlane.privateKey });
  assert.deepEqual(finishClientHandshake(sharedClient.privateState, sharedAccepted.response, controlPlane.publicKey), sharedAccepted.sessionKey);
  assert.throws(() => finishClientHandshake({ ...sharedClient.privateState, ticket: { ...sharedTicket, shareRevision: 4 } }, sharedAccepted.response, controlPlane.publicKey), { code: "E2E_HANDSHAKE_INVALID" });
});

test("device auth canonical input binds the full device and access context", () => {
  const sessionAt = "2026-10-26T00:00:00.000Z";
  const expiresAt = "2026-10-26T00:10:00.000Z";
  const ticket: RelaySessionTranscriptTicket = {
    protocolVersion: RELAY_SESSION_PROTOCOL_VERSION,
    audience: RelaySessionAudience.Transcript,
    transcriptTicketId: "rtt_ticket_a",
    accountId: "account_a",
    deviceSessionId: "device_a",
    controlPlaneId: "control_plane_a",
    bindingId: "binding_a",
    bindingRevision: 2,
    targetPublicKeyFingerprint: fingerprint,
    nonce: "n".repeat(24),
    ownerAccountId: "account_a",
    accessMode: "owner",
    accessRoleId: "role_admin",
    issuedAt: sessionAt,
    expiresAt,
  };
  const grant: RelaySessionGrant = {
    protocolVersion: RELAY_SESSION_PROTOCOL_VERSION,
    audience: RelaySessionAudience.Grant,
    sessionId: "session_a",
    grantId: "grant_a",
    generation: 1,
    allocationId: "allocation_a",
    accessTicketId: "ticket_a",
    relayId: "relay_a",
    relayRegion: "test",
    relayUrl: "wss://relay.example.test/connect",
    accountId: "account_a",
    deviceSessionId: "device_a",
    controlPlaneId: "control_plane_a",
    bindingId: "binding_a",
    bindingRevision: 2,
    targetPublicKeyFingerprint: fingerprint,
    clientProofPublicKey: "p".repeat(43),
    controlPlaneProofPublicKey: "q".repeat(43),
    trafficClass: "interactive",
    sessionTranscriptTicket: ticket,
    revocationEpoch: 0,
    ownerAccountId: "account_a",
    accessMode: "owner",
    accessRoleId: "role_admin",
    issuedAt: sessionAt,
    expiresAt,
    signature: "s".repeat(86),
  };
  const device = { name: "Alice's phone", kind: "mobile", platform: "ios", version: "1.2.3" };
  const input = { ticket, grant, clientEphemeralPublicKey: "e".repeat(43), device };
  const bindings = cloudDeviceAuthBindings(input);
  assert.deepEqual(bindings, {
    protocolVersion: CLOUD_DEVICE_AUTH_PROTOCOL_VERSION,
    audience: "task-handoff:cloud-device-auth",
    ticketId: "rtt_ticket_a",
    accountId: "account_a",
    deviceSessionId: "device_a",
    controlPlaneId: "control_plane_a",
    bindingId: "binding_a",
    bindingRevision: 2,
    targetPublicKeyFingerprint: fingerprint,
    nonce: "n".repeat(24),
    ownerAccountId: "account_a",
    accessMode: "owner",
    accessRoleId: "role_admin",
    clientProofPublicKey: "p".repeat(43),
    clientEphemeralPublicKey: "e".repeat(43),
    device,
  });
  assert.equal(cloudDeviceAuthBindings({ ...input, device: { ...device, name: "Other name" } }).clientEphemeralPublicKey, "e".repeat(43));
  assert.notEqual(cloudDeviceAuthSigningInput(input), cloudDeviceAuthSigningInput({ ...input, device: { ...device, name: "Other name" } }));
  assert.notEqual(cloudDeviceAuthSigningInput(input), cloudDeviceAuthSigningInput({ ...input, trustRetry: true }));
  assert.match(cloudDeviceAuthSigningInput({ ...input, trustRetry: true }), /"trustRetry":true/);
  assert.throws(() => cloudDeviceAuthBindings({
    ...input,
    grant: { ...grant, targetPublicKeyFingerprint: `sha256:${"z".repeat(43)}` },
  }), { code: "CLOUD_DEVICE_AUTH_INVALID" });

  const sharedTicket: RelaySessionTranscriptTicket = {
    ...ticket,
    accountId: "account_guest",
    ownerAccountId: "account_owner",
    accessMode: "shared",
    shareGrantId: "share_docs",
    shareRevision: 3,
    accessRoleId: "role_operator",
  };
  const sharedGrant: RelaySessionGrant = {
    ...grant,
    accountId: sharedTicket.accountId,
    ownerAccountId: sharedTicket.ownerAccountId,
    accessMode: sharedTicket.accessMode,
    shareGrantId: sharedTicket.shareGrantId,
    shareRevision: sharedTicket.shareRevision,
    accessRoleId: sharedTicket.accessRoleId,
    sessionTranscriptTicket: sharedTicket,
  };
  const sharedInput = { ...input, ticket: sharedTicket, grant: sharedGrant };
  const sharedSigningInput = cloudDeviceAuthSigningInput(sharedInput);
  const tamperedContext = (
    ticketChanges: Partial<RelaySessionTranscriptTicket>,
    grantChanges: Partial<RelaySessionGrant> = {},
  ) => {
    const ticket = { ...sharedTicket, ...ticketChanges };
    return { ticket, grant: { ...sharedGrant, ...grantChanges, sessionTranscriptTicket: ticket } };
  };
  const tamperedContexts: Array<[string, { ticket: RelaySessionTranscriptTicket; grant: RelaySessionGrant }]> = [
    ["device proof key", tamperedContext({}, { clientProofPublicKey: "k".repeat(43) })],
    ["account", tamperedContext({ accountId: "account_other_guest" }, { accountId: "account_other_guest" })],
    ["binding", tamperedContext({ bindingId: "binding_b" }, { bindingId: "binding_b" })],
    ["owner", tamperedContext({ ownerAccountId: "account_other_owner" }, { ownerAccountId: "account_other_owner" })],
    ["share grant", tamperedContext({ shareGrantId: "share_other" }, { shareGrantId: "share_other" })],
    ["share revision", tamperedContext({ shareRevision: 4 }, { shareRevision: 4 })],
    ["cloud role", tamperedContext({ accessRoleId: "role_cloud_admin" }, { accessRoleId: "role_cloud_admin" })],
  ];
  for (const [name, tampered] of tamperedContexts) {
    assert.notEqual(cloudDeviceAuthSigningInput({ ...sharedInput, ...tampered }), sharedSigningInput, `${name} must be signed`);
  }

  const accessTicket: AccessTicket = {
    protocolVersion: OUTBOUND_CONNECTION_PROTOCOL_VERSION,
    audience: OfficialAudience.ControlPlaneAccess,
    ticketId: "rtt_ticket_a",
    accountId: "account_a",
    deviceSessionId: "device_a",
    controlPlaneId: "control_plane_a",
    bindingId: "binding_a",
    bindingRevision: 2,
    trafficClasses: ["interactive"],
    ownerAccountId: "account_a",
    accessMode: "owner",
    accessRoleId: "role_admin",
    nonce: "n".repeat(32),
    targetPublicKeyFingerprint: fingerprint,
    issuedAt: sessionAt,
    expiresAt,
    signature: "s".repeat(64),
  };
  assert.throws(() => cloudDeviceAuthBindings({ ...input, ticket: accessTicket }), { code: "CLOUD_DEVICE_AUTH_UNSUPPORTED_CLIENT" });

  assert.deepEqual(new TextDecoder().decode(cloudDeviceFingerprintInput("p".repeat(43))), "p".repeat(43));
  const comparisonInput = new TextDecoder().decode(cloudDeviceComparisonCodeInput("binding_a", "p".repeat(43)));
  assert.equal(comparisonInput, `task-handoff:cloud-device-sas:v1\0binding_a\0${"p".repeat(43)}`);
  assert.match(formatCloudDeviceComparisonCode(createHash("sha256").update(comparisonInput).digest()), /^[0-9A-HJKMNP-TV-Z]{4}(?:-[0-9A-HJKMNP-TV-Z]{4}){3}$/);
});

test("device auth, trust outcomes and handshake replies reject unsupported wire shapes", () => {
  const device = { name: "Future device", kind: "embedded-client", platform: "harmony.next" };
  assert.equal(CloudDeviceAuthSchema.safeParse({ protocolVersion: CLOUD_DEVICE_AUTH_PROTOCOL_VERSION, device, signature: "s".repeat(86) }).success, true);
  assert.equal(CloudDeviceAuthSchema.safeParse({ protocolVersion: CLOUD_DEVICE_AUTH_PROTOCOL_VERSION, device, signature: "s".repeat(85) }).success, false);
  assert.equal("secret" in CloudDeviceAuthSchema.parse({ protocolVersion: CLOUD_DEVICE_AUTH_PROTOCOL_VERSION, device, signature: "s".repeat(86), secret: "leak" }), false);
  assert.equal(ClientHelloSchema.safeParse({ ticketId: "ticket_a", deviceSessionId: "device_a", clientEphemeralPublicKey: "e".repeat(43) }).success, true);
  assert.equal(ClientHelloSchema.safeParse({ ticketId: "ticket_a", deviceSessionId: "device_a", clientEphemeralPublicKey: "e".repeat(43), trustRetry: true }).success, true);
  assert.equal(ClientHelloSchema.safeParse({ ticketId: "ticket_a", deviceSessionId: "device_a", clientEphemeralPublicKey: "e".repeat(43), trustRetry: false }).success, false);

  const outcome = {
    protocolVersion: CLOUD_DEVICE_AUTH_PROTOCOL_VERSION,
    audience: CLOUD_DEVICE_TRUST_AUDIENCE,
    state: "pending",
    reason: "first-seen",
    requestId: "devtrust_a",
    controlPlaneId: "control_plane_a",
    bindingId: "binding_a",
    ticketId: "rtt_ticket_a",
    accountId: "account_a",
    deviceSessionId: "device_a",
    controlPlanePublicKey: "q".repeat(43),
    device,
    devicePublicKeyFingerprint: fingerprint,
    comparisonCode: "ABCD-EFGH-JKMN-NPQR",
    issuedAt: at,
    expiresAt: "2026-10-26T00:05:00.000Z",
    signature: "s".repeat(86),
  };
  assert.equal(CloudClientHandshakeReplySchema.safeParse(outcome).success, true);
  assert.match(cloudClientTrustOutcomeSigningInput(outcome), /"state":"pending"/);
  assert.doesNotMatch(cloudClientTrustOutcomeSigningInput(outcome), /"signature"/);
  assert.equal(CloudClientHandshakeReplySchema.safeParse({ ...outcome, state: "rejected", reason: "admin-rejected", requestId: undefined }).success, true);
  assert.equal(CloudClientHandshakeReplySchema.safeParse({ ...outcome, state: "rejected", reason: "authorization-stale", requestId: undefined }).success, true);
  assert.equal(CloudClientHandshakeReplySchema.safeParse({ ...outcome, reason: undefined }).success, false);
  assert.equal("unexpected" in CloudClientHandshakeReplySchema.parse({ ...outcome, unexpected: true }), false);
  assert.equal(CloudClientHandshakeReplySchema.safeParse({
    protocolVersion: CLOUD_DEVICE_AUTH_PROTOCOL_VERSION,
    audience: CLOUD_CLIENT_HANDSHAKE_AUDIENCE,
    state: "accepted",
    controlPlaneId: "control_plane_a",
    bindingId: "binding_a",
    ticketId: "rtt_ticket_a",
    deviceSessionId: "device_a",
    controlPlanePublicKey: "q".repeat(43),
    serverEphemeralPublicKey: "s".repeat(43),
    transcript: "t".repeat(43),
    signature: "v".repeat(86),
  }).success, true);
});


test("mobile login providers ignore additive fields but still validate known fields", async () => {
  let provider: unknown = { id: "email", displayName: "Email", futureField: true };
  const client = new publicContracts.OfficialMobileAccountClient({ origin: "https://cloud.example.test", accessToken: async () => "token", request: async () => ({ ok: true, status: 200, json: async () => ({ data: [provider], futureEnvelopeField: true }) }) });
  assert.deepEqual(await client.publicProviders(), [{ id: "email", displayName: "Email" }]);
  provider = { id: "email", displayName: 42 };
  await assert.rejects(() => client.publicProviders());
  provider = { id: "email" };
  await assert.rejects(() => client.publicProviders());
});

test("mobile account deletion uses the account endpoint with the step-up proof", async () => {
  let seen: { url: string; init?: RequestInit } | undefined;
  const stepUp = { accountId: "account_a", deviceSessionId: "device_a", methods: ["password"], authenticatedAt: at, expiresAt: at };
  const client = new publicContracts.OfficialMobileAccountClient({
    origin: "https://cloud.example.test",
    accessToken: async () => "token",
    request: async (url, init) => {
      seen = { url, init };
      return { ok: true, status: 200, json: async () => ({ data: { scheduled: true } }) };
    },
  });

  assert.deepEqual(await client.deleteAccount({ stepUp }), { scheduled: true });
  assert.equal(seen?.url, "https://cloud.example.test/api/v1/account");
  assert.equal(seen?.init?.method, "DELETE");
  assert.deepEqual(JSON.parse(String(seen?.init?.body)), { stepUp });
});

test("official client refreshes and retries once after an authenticated request is rejected", async () => {
  let token = "old-token";
  const authorizations: string[] = [];
  let refreshes = 0;
  const client = new publicContracts.OfficialMobileAccountClient({
    origin: "https://cloud.example.test",
    accessToken: async () => token,
    refreshAccessToken: async (rejected) => {
      refreshes += 1;
      assert.equal(rejected, "old-token");
      token = "new-token";
      return token;
    },
    request: async (_url, init) => {
      const authorization = new Headers(init?.headers).get("authorization") ?? "";
      authorizations.push(authorization);
      return authorization === "Bearer new-token"
        ? { ok: true, status: 200, json: async () => ({ data: { revoked: true } }) }
        : { ok: false, status: 401, json: async () => ({ error: { code: "UNAUTHORIZED", message: "expired" } }) };
    },
  });

  assert.deepEqual(await client.logout(), { data: { revoked: true } });
  assert.equal(refreshes, 1);
  assert.deepEqual(authorizations, ["Bearer old-token", "Bearer new-token"]);
});

test("cloud access settings ignore additive fields at both levels and preserve authority checks", () => {
  const role = { roleId: "role_admin", name: "Admin", system: true, status: "active" };
  const view = { bindingId: "binding_a", ownerRoleId: role.roleId, availableRoleIds: [role.roleId], settingsRevision: 1, updatedAt: at, catalogRevision: 1, roles: [role] };
  assert.deepEqual(publicContracts.ControlPlaneAccessSettingsViewSchema.parse({ ...view, futureField: true, roles: [{ ...role, futureField: true }] }), view);
  for (const invalid of [{ ...view, ownerRoleId: "role_missing" }, { ...view, availableRoleIds: [role.roleId, role.roleId] }, { ...view, roles: [{ ...role, system: "yes" }] }, { ...view, settingsRevision: undefined }]) {
    assert.equal(publicContracts.ControlPlaneAccessSettingsViewSchema.safeParse(invalid).success, false);
  }
});

test("Relay lifecycle responses ignore additive fields and reject invalid known fields", () => {
  const common = { role: "client", sessionId: "session_a", generation: 1, leaseExpiresAt: at };
  const cases = [
    [publicContracts.RelaySessionResumeResultSchema, { ...common, type: "attached", allocationId: "allocation_a", channelId: "channel_a", state: "open" }, { generation: "1" }],
    [publicContracts.RelaySessionRenewalResultSchema, { ...common, type: "renewed", committed: true }, { committed: "yes" }],
    [publicContracts.RelaySessionClosedMessageSchema, { type: "session-closed", sessionId: "session_a", code: "idle-timeout", retryable: true }, { retryable: "yes" }],
  ] as const;
  for (const [schema, baseline, invalid] of cases) {
    assert.deepEqual(schema.parse({ ...baseline, futureField: { nested: true } }), baseline);
    assert.equal(schema.safeParse({ ...baseline, ...invalid }).success, false);
    assert.equal(schema.safeParse({ ...baseline, sessionId: undefined }).success, false);
  }
});

test("candidate rankings and Node probe budgets accept ten entries and reject eleven", () => {
  const ids = Array.from({ length: 10 }, (_, index) => `allocation_${index}`);
  assert.equal(publicContracts.RelaySelectionConfirmationSchema.safeParse({ winnerAllocationId: ids[0], rankedAllocationIds: ids, measurements: ids.map(allocationId => ({ allocationId, relayId: "relay_a", sampleCount: 2, failureCount: 0 })) }).success, true);
  assert.equal(publicContracts.RelaySelectionConfirmationSchema.safeParse({ winnerAllocationId: ids[0], rankedAllocationIds: [...ids, "overflow"] }).success, false);
  const targets = ids.map((_, index) => ({ relayId: `relay_${index}`, relayUrl: "wss://relay.example.test/connect" }));
  assert.equal(NodeRelayProbeTargetsResponseSchema.safeParse({ targets }).success, true);
  assert.equal(NodeRelayProbeTargetsResponseSchema.safeParse({ targets: [] }).success, true);
  assert.equal(NodeRelayProbeTargetsResponseSchema.safeParse({ targets: targets.slice(0, 2) }).success, true);
  assert.equal(NodeRelayProbeTargetsResponseSchema.safeParse({ targets: [...targets, targets[0]] }).success, false);
  assert.equal(publicContracts.NodeRelayProbeTargetsRequestSchema.safeParse({ maxTargets: 10 }).success, true);
  assert.equal(publicContracts.NodeRelayProbeTargetsRequestSchema.safeParse({ maxTargets: 11 }).success, false);
});

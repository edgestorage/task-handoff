import { RelayBrowserMultiplexer, isRelayBrowserData, decodeRelayBrowserData, encodeRelayBrowserData, type BrowserChannel, type BrowserChannelHandlers, type RelayBrowserData } from "@task-handoff/protocol/relay-browser-channel";
import WebSocket from "ws";
import nacl from "tweetnacl";
import { deflateRawSync, inflateRawSync } from "node:zlib";
import { PassThrough, type Readable } from "node:stream";
import {
  NodeRelayAllocationEventSchema,
  RELAY_FRAME_HEADER_BYTES,
  RelayAttachCapabilitySchema,
  RelayRoleProofSchema,
  RelaySessionClosedMessageSchema,
  RelaySessionDetachedMessageSchema,
  RelaySessionGrantSchema,
  RELAY_SESSION_PROTOCOL_VERSION,
  ClientHelloSchema,
  decodeRelayFrame,
  encodeRelayFrame,
  packRelayPayload,
  unpackRelayPayload,
  type RelayFramePayload,
  type RelayRoleProofPayload,
  type RelaySessionGrant,
} from "@task-handoff/cloud-contracts";
import { COMPACT_EVENT_ENVELOPE_VERSION, AiSessionTransientSubscriptionSchema, type AiSessionTransientSubscription, type EventEnvelope } from "@task-handoff/protocol/events";
import { AiSessionConsumerHierarchyCapabilitiesSchema, type AiSessionConsumerHierarchyCapabilities } from "@task-handoff/protocol/ai-session-provider-capabilities";
import {
  RELAY_BODY_CHUNK_BYTES,
  RelayBinaryBodySchema,
  RelayBinaryResponseSchema,
  RelayResponseAckSchema,
  decodeRelayBodyFrame,
  decodeRelayResponseFrame,
  encodeRelayResponseFrame,
  isRelayBodyFrame,
  isRelayResponseFrame,
  type RelayBodyFrame,
  type RelayResponseFrame,
} from "@task-handoff/protocol/relay-body";
import type { ControlPlaneActor } from "../auth/authorization.ts";
import type { ControlPlaneIdentityService } from "../identity/service.ts";
import { projectCompactPublicEvent } from "../events/bus.ts";
import type { RelayTraceRecorder } from "./relay-trace.ts";
import { observeRelaySocketErrors } from "./relay-socket.ts";
import { cloudEnvironmentForServiceOrigin, isTrustedCloudRelayUrl } from "../../../../../shared/cloud-environments.cjs";
import { authenticateCloudClient, CloudClientAuthenticationError, deviceComparisonCode, fingerprintDevicePublicKey, type CloudClientAuthContext } from "./client-auth.ts";
import type { CloudDeviceObservation, CloudDeviceTrustService } from "../device-trust/service.ts";
import type { TrustedDeviceSessionRegistry } from "../device-trust/trusted-device-sessions.ts";

type RelayEnvelope = { type: string; id?: string; status?: number; body?: any; binaryResponse?: unknown; bodyId?: number; responseId?: number; offset?: number; event?: unknown; streamId?: string; data?: unknown; pendingEscape?: unknown; cols?: unknown; rows?: unknown; code?: number | null; signal?: string | null; sentAt?: string; receivedAt?: string };
export type RelaySessionBridge = {
  openBrowser?(actor: ControlPlaneActor, instanceId: string, handlers: BrowserChannelHandlers): Promise<BrowserChannel>;
  openRemoteDesktop?(actor: ControlPlaneActor, input: { path: string; protocols: string[] }, handlers: BrowserChannelHandlers): Promise<BrowserChannel>;
  request(actor: ControlPlaneActor, input: { path: string; method: string; headers: Record<string, string>; body?: unknown; bodyStream?: Readable; binaryResponse?: boolean; signal?: AbortSignal }): Promise<{ status: number; body?: unknown; binary?: { bytes: Uint8Array; contentType?: string; filename?: string } }>;
  subscribe(actor: ControlPlaneActor, topics: string[], listener: (event: EventEnvelope) => void, aiSessionTransient?: AiSessionTransientSubscription, resourceMetricInstanceIds?: string[], aiSessionHierarchy?: AiSessionConsumerHierarchyCapabilities): () => void;
  openTty?(actor: ControlPlaneActor, input: { instanceId: string; sessionId: string }, listener: (message: RelayEnvelope) => void): Promise<{ send(data: string): void; resize(cols: number, rows: number): void; close(): void }>;
};

/**
 * One binary request body being assembled from `body` frames. The stream is fed
 * straight into the local Fastify instance, so the body is never buffered whole
 * on the Control Plane the way a base64 envelope had to be.
 */
type RelayBodyAssembly = {
  bodyId: number;
  requestId: string;
  size: number;
  received: number;
  acknowledged: number;
  pendingAck?: number;
  drainBound: boolean;
  stream: PassThrough;
  timer?: ReturnType<typeof setTimeout>;
};

type PendingRelayResponse = {
  responseId: number;
  requestId: string;
  data: Buffer;
  size: number;
  acked: number;
  nextOffset: number;
  resolve(): void;
  reject(error: unknown): void;
  timer?: ReturnType<typeof setTimeout>;
};

type ActiveRelayRequest = {
  cancelled: boolean;
  abortController: AbortController;
};

/** How long a partially received body may sit idle before the Control Plane aborts it. */
const RELAY_BODY_IDLE_TIMEOUT_MS = 60_000;
const RELAY_RESPONSE_WINDOW_BYTES = 4 * RELAY_BODY_CHUNK_BYTES;
// Keep the aggregate in-flight response bytes under the Relay socket's 2 MiB
// backpressure guard when several downloads are active at once. The window is
// shared fairly across responses instead of granting each one 1 MiB.
const RELAY_RESPONSE_GLOBAL_WINDOW_BYTES = 4 * RELAY_BODY_CHUNK_BYTES;
const RELAY_RESPONSE_STALL_TIMEOUT_MS = 15_000;
// `ws` answers a ping with a pong from the event loop, so a half-open TCP socket
// is detected even when the operating system has not reported a close.
const RELAY_HEARTBEAT_INTERVAL_MS = 15_000;
const RELAY_HEARTBEAT_TIMEOUT_MS = 10_000;
// The Coordinator waits 15 seconds for the allocation request. Timing out here
// first turns a silent Relay attach into a definite failure instead of leaving
// the request pending until the Coordinator has to treat delivery as unknown.
const DEFAULT_RELAY_ATTACH_TIMEOUT_MS = 10_000;
// After the Relay accepts the channel, the client still has to complete the
// end-to-end handshake. Bound that background wait too, otherwise a client that
// disappears after attach leaves the socket and session pending indefinitely.
const DEFAULT_RELAY_HANDSHAKE_TIMEOUT_MS = 15_000;

export function verifyCoordinatorRelayAllocation(raw: unknown, state: { snapshot(): any }) {
  const event = raw as any;
  const attach = RelayAttachCapabilitySchema.parse(event?.attach);
  const grant = RelaySessionGrantSchema.parse(event?.grant);
  const ticket = grant.sessionTranscriptTicket;
  const current = state.snapshot();
  const relayUrl = new URL(String(event?.relayUrl));
  const ownerAccountId = grant.ownerAccountId;
  const accessMode = grant.accessMode;
  const sharedIdentityMatches = sameOptional(attach.ownerAccountId, grant.ownerAccountId)
    && sameOptional(attach.accessMode, grant.accessMode)
    && sameOptional(attach.shareGrantId, grant.shareGrantId)
    && sameOptional(attach.shareRevision, grant.shareRevision)
    && sameOptional(attach.accessRoleId, grant.accessRoleId);
  if (event?.type !== "relay-allocation" || event?.allocationId !== grant.allocationId || attach.allocationId !== grant.allocationId ||
      attach.role !== "control-plane" || attach.relayId !== grant.relayId ||
      attach.controlPlaneId !== grant.controlPlaneId || attach.accountId !== grant.accountId ||
      attach.deviceSessionId !== grant.deviceSessionId || attach.bindingId !== grant.bindingId || attach.bindingRevision !== grant.bindingRevision ||
      attach.ticketId !== grant.accessTicketId ||
      !sharedIdentityMatches ||
      current.status !== "active" || current.scopes.deviceAccess !== true || current.cloudControlPlaneId !== grant.controlPlaneId ||
      current.accountId !== ownerAccountId || current.bindingId !== grant.bindingId || current.bindingRevision !== grant.bindingRevision ||
      grant.targetPublicKeyFingerprint !== current.identity.fingerprint || ticket.controlPlaneId !== grant.controlPlaneId) throw relayError("RELAY_ALLOCATION_AUTHORITY_INVALID");
  if (accessMode === "shared" && !grant.shareGrantId) throw relayError("RELAY_ALLOCATION_AUTHORITY_INVALID");
  if (!trustedRelayUrl(relayUrl, current.serviceOrigin)) throw relayError("UNTRUSTED_RELAY_URL");
  if (new URL(grant.relayUrl).href !== relayUrl.href) throw relayError("RELAY_ALLOCATION_AUTHORITY_INVALID");
  return { allocationId: grant.allocationId, relayUrl: relayUrl.href, epoch: Date.parse(grant.issuedAt), channelKind: "access" as const, attach, grant, ticket };
}

/** A replayed grant may arrive before this Control Plane has a local channel. */
export function verifyCoordinatorRelaySessionGrant(raw: unknown, state: { snapshot(): any }) {
  const event = raw as any;
  const grant = RelaySessionGrantSchema.parse(event?.type === "relay-session-grant" ? event.grant : event?.grant ?? event);
  const current = state.snapshot();
  const relayUrl = new URL(grant.relayUrl);
  const ownerAccountId = grant.ownerAccountId;
  const accessMode = grant.accessMode;
  if ((event?.type && event.type !== "relay-session-grant") || current.status !== "active" || current.scopes.deviceAccess !== true ||
      current.cloudControlPlaneId !== grant.controlPlaneId || current.accountId !== ownerAccountId ||
      current.bindingId !== grant.bindingId || current.bindingRevision !== grant.bindingRevision ||
      grant.targetPublicKeyFingerprint !== current.identity.fingerprint) throw relayError("RELAY_SESSION_AUTHORITY_INVALID");
  if (accessMode === "shared" && !grant.shareGrantId) throw relayError("RELAY_SESSION_AUTHORITY_INVALID");
  if (!trustedRelayUrl(relayUrl, current.serviceOrigin)) throw relayError("UNTRUSTED_RELAY_URL");
  return { allocationId: grant.allocationId, relayUrl: relayUrl.href, epoch: Date.parse(grant.issuedAt), channelKind: "access" as const, grant, ticket: grant.sessionTranscriptTicket };
}

/**
 * Node-relay allocation pushed to this Control Plane. The active local binding
 * identity gates it; the claim grant itself is verified by the node agent.
 */
export function verifyCoordinatorNodeRelayAllocation(raw: unknown, state: { snapshot(): any }) {
  const event = NodeRelayAllocationEventSchema.parse(raw);
  const attach = event.controlPlaneAttach;
  const current = state.snapshot();
  const relayUrl = new URL(event.relayUrl);
  const accessMode = event.accessMode ?? attach.accessMode ?? "owner";
  const granteeAccountId = event.accountId ?? attach.accountId;
  const ownerAccountId = event.ownerAccountId ?? attach.ownerAccountId ?? (accessMode === "owner" ? granteeAccountId : undefined);
  const sharedIdentityMatches = sameOptional(attach.ownerAccountId, event.ownerAccountId)
    && sameOptional(attach.accessMode, event.accessMode)
    && sameOptional(attach.shareGrantId, event.shareGrantId)
    && sameOptional(attach.shareRevision, event.shareRevision)
    && sameOptional(attach.shareRole, event.shareRole);
  const sharedAuthorityValid = accessMode === "owner"
    ? Boolean(ownerAccountId) && ownerAccountId === granteeAccountId && attach.shareGrantId === undefined && attach.shareRevision === undefined && attach.shareRole === undefined
    : Boolean(ownerAccountId && granteeAccountId && ownerAccountId !== granteeAccountId && event.shareGrantId && event.shareRevision && event.shareRole === "use");
  if (current.status !== "active" || current.cloudControlPlaneId !== event.controlPlaneId ||
      attach.channelKind !== "node" || attach.role !== "control-plane" || attach.controlPlaneId !== event.controlPlaneId ||
      attach.accountId !== granteeAccountId || !sharedIdentityMatches || !sharedAuthorityValid ||
      attach.bindingId !== event.bindingId || attach.bindingRevision !== event.bindingRevision ||
      current.accountId !== granteeAccountId || current.bindingId !== event.bindingId || current.bindingRevision !== event.bindingRevision ||
      // The fingerprint is what pins the node's handshake key to the claimed
      // registry entry; an event without it cannot be authenticated end to end.
      typeof event.nodePublicKeyFingerprint !== "string") throw relayError("RELAY_ALLOCATION_AUTHORITY_INVALID");
  if (!trustedRelayUrl(relayUrl, current.serviceOrigin)) throw relayError("UNTRUSTED_RELAY_URL");
  return {
    allocationId: event.allocationId,
    relayUrl: relayUrl.href,
    epoch: Date.parse(attach.issuedAt),
    channelKind: "node" as const,
    attach,
    event,
    nodeHandle: event.nodeHandle,
    ...(event.nodeId ? { nodeId: event.nodeId } : {}),
    nodePublicKeyFingerprint: event.nodePublicKeyFingerprint,
    displayName: event.displayName,
  };
}

type RelayReceiveDiagnostic = {
  errorCode: string; channelId: string; role: "client"; expectedSequence: number; receiveCounter: number;
  actualSequence?: number; frameKind?: string; frameBytes?: number;
};

type RelayResponseDiagnostic = {
  channelId: string; requestId?: string; responseId?: number; status?: number;
  sequence: number; plaintextBytes: number; wireBytes: number; bufferedAmount: number;
  responseBytes?: number; minimumChunks?: number; offset?: number; chunkBytes?: number; final?: boolean;
};
type RelaySessionDiagnostics = {
  onProtocolError?: (details: RelayReceiveDiagnostic) => void;
  onResponseSent?: (details: RelayResponseDiagnostic) => void;
};

type CloudRelayConnectorOptions = {
  identity: ControlPlaneIdentityService;
  bridge: RelaySessionBridge;
  deviceTrust: CloudDeviceTrustService;
  trustedSessions: TrustedDeviceSessionRegistry;
  webSocket?: typeof WebSocket;
  trace?: RelayTraceRecorder;
  heartbeatIntervalMs?: number;
  heartbeatTimeoutMs?: number;
  attachTimeoutMs?: number;
  handshakeTimeoutMs?: number;
  trustOutcomeCloseTimeoutMs?: number;
  resolveCloudOwner?: (input: { accountId: string; ownerAccountId: string; accessMode: "owner" | "shared" }) => Promise<{ userId: string; authorizationRevision: number } | undefined> | { userId: string; authorizationRevision: number } | undefined;
  onProtocolError?: (details: RelayReceiveDiagnostic & { allocationId: string; sessionId: string; relayId: string; generation: number }) => void;
  onResponseSent?: (details: RelayResponseDiagnostic & { allocationId: string; sessionId: string; relayId: string }) => void;
  onHandshakeError?: (error: unknown, context: { allocationId: string; controlPlaneId: string; bindingId: string; deviceSessionId: string }) => void;
};

const DEFAULT_TRUST_OUTCOME_CLOSE_TIMEOUT_MS = 2_000;

export class CloudRelayConnector {
  private readonly options: CloudRelayConnectorOptions;
  constructor(options: CloudRelayConnectorOptions) { this.options = options; }

  async connect(input: Record<string, any>) {
    const allocation = input.allocation as any;
    const attach = RelayAttachCapabilitySchema.parse(allocation.attach);
    const grant = RelaySessionGrantSchema.parse(allocation.grant);
    const ticket = grant.sessionTranscriptTicket;
    const Socket = this.options.webSocket ?? WebSocket;
    const socket = new Socket(input.relayUrl, { followRedirects: false, handshakeTimeout: 10_000, perMessageDeflate: false });
    observeRelaySocketErrors(socket);
    await socketOpen(socket);
    startRelayHeartbeat(socket, this.options.heartbeatIntervalMs, this.options.heartbeatTimeoutMs);
    const handshake = socketFrameWaiter(socket, (frame) => frame.kind === "handshake");
    try {
      socket.send(JSON.stringify({ type: "attach", capability: attach, grant, proof: this.roleProof(grant) }));
      const attached = await socketMessage(socket, (value) => value?.type === "attached", positiveDuration(this.options.attachTimeoutMs, DEFAULT_RELAY_ATTACH_TIMEOUT_MS));
      this.options.trace?.record({
        channelId: String(attached.channelId),
        direction: "in",
        kind: "channel-opened",
        plaintext: Buffer.from(JSON.stringify({ channelId: attached.channelId, allocationId: attached.allocationId, leaseExpiresAt: attached.leaseExpiresAt, at: new Date().toISOString() })),
        sealedBytes: 0,
        wireBytes: 0,
        detail: {
          channelId: boundedText(attached.channelId, 64),
          allocationId: boundedText(attached.allocationId, 64),
          leaseExpiresAt: boundedText(attached.leaseExpiresAt, 40),
          leaseMs: Number.isFinite(Date.parse(String(attached.leaseExpiresAt))) ? Date.parse(String(attached.leaseExpiresAt)) - Date.now() : undefined,
          attachIssuedAt: boundedText(attach.issuedAt, 40),
          attachExpiresAt: boundedText(attach.expiresAt, 40),
          attachMs: Number.isFinite(Date.parse(String(attach.expiresAt))) ? Date.parse(String(attach.expiresAt)) - Date.now() : undefined,
          ticketIssuedAt: boundedText(ticket.issuedAt, 40),
          ticketExpiresAt: boundedText(ticket.expiresAt, 40),
          ticketMs: Number.isFinite(Date.parse(String(ticket.expiresAt))) ? Date.parse(String(ticket.expiresAt)) - Date.now() : undefined,
        },
      });
      return continueEncryptedSession(socket, attached.channelId, ticket, grant, this.options, input.onDisconnected, handshake.promise, positiveDuration(this.options.handshakeTimeoutMs, DEFAULT_RELAY_HANDSHAKE_TIMEOUT_MS));
    } catch (error) {
      handshake.dispose();
      if (socket.readyState < WebSocket.CLOSING) socket.close(4400, "relay-attach-failed");
      throw error;
    }
  }

  async resume(input: { relayUrl: string; grant: unknown; onDisconnected?: () => void }) {
    const grant = RelaySessionGrantSchema.parse(input.grant);
    const Socket = this.options.webSocket ?? WebSocket;
    const socket = new Socket(input.relayUrl, { followRedirects: false, handshakeTimeout: 10_000, perMessageDeflate: false });
    observeRelaySocketErrors(socket);
    await socketOpen(socket);
    startRelayHeartbeat(socket, this.options.heartbeatIntervalMs, this.options.heartbeatTimeoutMs);
    const handshake = socketFrameWaiter(socket, (frame) => frame.kind === "handshake");
    try {
      socket.send(JSON.stringify({ type: "session-attach", grant, proof: this.roleProof(grant) }));
      const attached = await socketMessage(socket, (value) => value?.type === "attached", positiveDuration(this.options.attachTimeoutMs, DEFAULT_RELAY_ATTACH_TIMEOUT_MS));
      this.options.trace?.record({
        channelId: String(attached.channelId),
        direction: "in",
        kind: "channel-resumed",
        plaintext: Buffer.from(JSON.stringify({ channelId: attached.channelId, allocationId: attached.allocationId, leaseExpiresAt: attached.leaseExpiresAt, at: new Date().toISOString() })),
        sealedBytes: 0,
        wireBytes: 0,
        detail: { channelId: boundedText(attached.channelId, 64), allocationId: boundedText(attached.allocationId, 64), generation: grant.generation },
      });
      return continueEncryptedSession(socket, attached.channelId, grant.sessionTranscriptTicket, grant, this.options, input.onDisconnected, handshake.promise, positiveDuration(this.options.handshakeTimeoutMs, DEFAULT_RELAY_HANDSHAKE_TIMEOUT_MS));
    } catch (error) {
      handshake.dispose();
      if (socket.readyState < WebSocket.CLOSING) socket.close(4400, "relay-attach-failed");
      throw error;
    }
  }

  private roleProof(grant: RelaySessionGrant) {
    return RelayRoleProofSchema.parse(this.options.identity.signRelayRoleProof(relayRoleProofPayload(grant)));
  }
}

// The Coordinator hands the client its attach capability only after this Control Plane
// acknowledges the allocation, while the encrypted handshake can only finish once that
// client joins the Relay. Acknowledge as soon as the Relay accepted this peer and keep
// completing the handshake in the background so both sides cannot wait on each other.
function continueEncryptedSession(socket: WebSocket, channelId: string, ticket: any, grant: RelaySessionGrant, options: CloudRelayConnectorOptions, onDisconnected: (() => void) | undefined, handshakePromise: Promise<RelayFramePayload>, handshakeTimeoutMs = DEFAULT_RELAY_HANDSHAKE_TIMEOUT_MS) {
  let session: { close(reason?: string): Promise<void> | void } | undefined;
  let closeReason: string | undefined;
  let intentional = false;
  let disconnected = false;
  let latestGrant = grant;
  // Relay control messages can arrive before the close frame is observed by the
  // peer. Treat either signal as one logical disconnect so the session manager
  // can resume immediately without waiting on socket teardown.
  const reportDisconnected = () => {
    if (intentional || disconnected) return;
    disconnected = true;
    onDisconnected?.();
  };
  socket.once("close", reportDisconnected);
  const established = establishEncryptedSession(socket, channelId, ticket, grant, options, handshakeWithTimeout(handshakePromise, handshakeTimeoutMs), reportDisconnected).then((value) => {
    session = value;
    if (closeReason !== undefined) void value.close(closeReason);
    return value;
  });
  void established.catch((error) => {
    options.onHandshakeError?.(error, {
      allocationId: grant.allocationId,
      controlPlaneId: grant.controlPlaneId,
      bindingId: grant.bindingId,
      deviceSessionId: grant.deviceSessionId,
    });
    if (socket.readyState < WebSocket.CLOSING) socket.close(4400, "relay-handshake-failed");
  });
  return {
    renew(nextGrant: unknown) {
      latestGrant = RelaySessionGrantSchema.parse(nextGrant);
      if (socket.readyState !== WebSocket.OPEN) return;
      socket.send(JSON.stringify({ type: "session-renew", grant: latestGrant, proof: RelayRoleProofSchema.parse(options.identity.signRelayRoleProof(relayRoleProofPayload(latestGrant))) }));
    },
    async close(reason = "normal") {
      intentional = true;
      closeReason = reason;
      if (session) return session.close(reason);
      if (socket.readyState < WebSocket.CLOSING) socket.close(1000, String(reason).slice(0, 120));
      return undefined;
    },
  };
}

async function establishEncryptedSession(
  socket: WebSocket,
  channelId: string,
  ticket: unknown,
  grant: RelaySessionGrant,
  options: CloudRelayConnectorOptions,
  handshakePromise: Promise<RelayFramePayload>,
  onPeerDetached?: () => void,
) {
  const handshake = await handshakePromise;
  if (handshake.sequence !== 0) throw relayError("RELAY_HANDSHAKE_SEQUENCE_INVALID");
  const rawHello = JSON.parse(Buffer.from(handshake.payload).toString("utf8"));
  let auth: CloudClientAuthContext;
  try {
    auth = authenticateCloudClient({
      ticket,
      grant,
      clientHello: rawHello,
      controlPlaneFingerprint: options.identity.publicIdentity().fingerprint,
    });
  } catch (error) {
    if (error instanceof CloudClientAuthenticationError && error.trustRequired === "unsupported-client") {
      sendTrustOutcome(socket, options, unsupportedClientOutcomeInput(grant));
      return trustOutcomeHandle(socket, "device-trust-unsupported-client", options);
    }
    throw error;
  }

  // A revoke or role-catalog close can commit after an active-pin read but
  // before this socket registers. The claim makes that close invalidate the
  // registration instead of allowing a stale session to start afterwards.
  const sessionClaim = options.trustedSessions.beginClaim();
  const observation = await options.deviceTrust.observeClient(auth, { explicitRetry: auth.trustRetry });
  if (observation.kind !== "active") {
    sendTrustOutcome(socket, options, trustOutcomeInput(observation, auth));
    return trustOutcomeHandle(socket, `device-trust-${observation.kind}`, options);
  }

  const accepted = options.identity.acceptCloudAccessHandshake({
    ticket: auth.ticket,
    grant: auth.grant,
    clientEphemeralPublicKey: ClientHelloSchema.parse(rawHello).clientEphemeralPublicKey,
  });
  const response = { ...accepted.response, controlPlanePublicKey: options.identity.publicIdentity().publicKey };
  const ownerUserId = auth.ticket.accessMode === "owner"
    ? await options.resolveCloudOwner?.({
        accountId: auth.ticket.accountId,
        ownerAccountId: auth.ticket.ownerAccountId,
        accessMode: auth.ticket.accessMode,
      })
    : undefined;
  const actor: ControlPlaneActor = {
    type: "cloud-account",
    accountId: auth.ticket.accountId,
    deviceSessionId: auth.ticket.deviceSessionId,
    bindingId: auth.ticket.bindingId,
    bindingRevision: auth.ticket.bindingRevision,
    ownerAccountId: auth.ticket.ownerAccountId,
    accessMode: auth.ticket.accessMode,
    accessRoleId: auth.ticket.accessRoleId,
    roleIds: observation.role.roleIds,
    permissionIds: observation.role.permissionIds,
    authorizationRevision: observation.role.authorizationRevision,
    deviceTrustPinId: observation.pin.id,
    ...(ownerUserId ? {
      ownerUserId: ownerUserId.userId,
      ownerAuthorizationRevision: ownerUserId.authorizationRevision,
    } : {}),
    nodeScope: { kind: "all" },
    instanceScope: { kind: "inherit-node-scope" },
    ...(auth.ticket.accessMode === "shared" ? {
      shareGrantId: auth.ticket.shareGrantId,
      shareRevision: auth.ticket.shareRevision,
    } : {}),
  };
  const session = new EncryptedControlPlaneRelaySession(socket, channelId, accepted.sessionKey, actor, options.bridge, options.trace, onPeerDetached, {
    onProtocolError: (details) => options.onProtocolError?.({
      ...details, allocationId: grant.allocationId, sessionId: grant.sessionId, relayId: grant.relayId, generation: grant.generation,
    }),
    onResponseSent: (details) => options.onResponseSent?.({
      ...details, allocationId: grant.allocationId, sessionId: grant.sessionId, relayId: grant.relayId,
    }),
  });
  let registered = true;
  const unregister = options.trustedSessions.register(observation.pin.id, observation.pin.authorizationRevision, sessionClaim, {
    close(reason: string) {
      if (registered) {
        registered = false;
        unregister();
      }
      return session.close(reason);
    },
  });
  if (!unregister) return closedHandle(socket, "device-trust-state-changed");
  socket.once("close", () => {
    if (!registered) return;
    registered = false;
    unregister();
  });
  socket.send(encodeRelayFrame({ kind: "handshake", sequence: 0, payload: Buffer.from(JSON.stringify(response)) }));
  session.start();
  return {
    close: (reason = "normal") => {
      if (registered) {
        registered = false;
        unregister();
      }
      return session.close(reason);
    },
  };
}

function sendTrustOutcome(socket: WebSocket, options: CloudRelayConnectorOptions, input: Parameters<ControlPlaneIdentityService["signCloudClientTrustOutcome"]>[0]) {
  const outcome = options.identity.signCloudClientTrustOutcome(input);
  if (socket.readyState < WebSocket.CLOSING) {
    socket.send(encodeRelayFrame({ kind: "handshake", sequence: 0, payload: Buffer.from(JSON.stringify(outcome)) }));
  }
  return outcome;
}

function closedHandle(socket: WebSocket, reason: string) {
  if (socket.readyState < WebSocket.CLOSING) socket.close(4401, reason.slice(0, 120));
  return { close() { if (socket.readyState < WebSocket.CLOSING) socket.close(1000, "normal"); } };
}

function trustOutcomeHandle(socket: WebSocket, reason: string, options: CloudRelayConnectorOptions) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const clear = () => {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
  };
  const close = () => {
    clear();
    if (socket.readyState < WebSocket.CLOSING) socket.close(4401, reason.slice(0, 120));
  };
  // Give the Relay time to deliver the signed outcome before the close control
  // races it. The client closes as soon as it has consumed the outcome; this
  // bound also releases clients that cannot understand the trust protocol.
  timer = setTimeout(close, positiveDuration(options.trustOutcomeCloseTimeoutMs, DEFAULT_TRUST_OUTCOME_CLOSE_TIMEOUT_MS));
  timer.unref?.();
  socket.once("close", clear);
  return {
    close() {
      clear();
      if (socket.readyState < WebSocket.CLOSING) socket.close(1000, "normal");
    },
  };
}

function unsupportedClientOutcomeInput(grant: RelaySessionGrant) {
  const now = Date.now();
  return {
    state: "trust-required" as const,
    reason: "unsupported-client" as const,
    controlPlaneId: grant.controlPlaneId,
    bindingId: grant.bindingId,
    ticketId: grant.sessionTranscriptTicket.transcriptTicketId,
    accountId: grant.accountId,
    deviceSessionId: grant.deviceSessionId,
    device: { name: "Unsupported client", kind: "unknown", platform: "unknown" },
    devicePublicKeyFingerprint: fingerprintDevicePublicKey(grant.clientProofPublicKey),
    comparisonCode: deviceComparisonCode(grant.bindingId, grant.clientProofPublicKey),
    issuedAt: new Date(now).toISOString(),
    expiresAt: new Date(now + 5 * 60_000).toISOString(),
  };
}

function trustOutcomeInput(observation: Exclude<CloudDeviceObservation, { kind: "active" }>, auth: CloudClientAuthContext) {
  const now = Date.now();
  const request = "request" in observation ? observation.request : undefined;
  return {
    state: observation.kind === "authorization-stale" ? "rejected" as const : observation.kind,
    ...(observation.kind === "authorization-stale" ? { reason: "authorization-stale" as const } : {}),
    ...(observation.kind === "pending" ? { reason: observation.reason } : {}),
    ...(observation.kind === "rejected" ? { reason: "admin-rejected" as const } : {}),
    ...(observation.kind === "expired" ? { reason: "request-expired" as const } : {}),
    ...(observation.kind === "revoked" ? { reason: "device-revoked" as const } : {}),
    ...(request ? { requestId: request.id } : {}),
    controlPlaneId: auth.ticket.controlPlaneId,
    bindingId: auth.ticket.bindingId,
    ticketId: auth.ticket.transcriptTicketId,
    accountId: auth.ticket.accountId,
    deviceSessionId: auth.ticket.deviceSessionId,
    device: auth.device,
    devicePublicKeyFingerprint: auth.deviceFingerprint,
    comparisonCode: auth.comparisonCode,
    issuedAt: new Date(now).toISOString(),
    expiresAt: new Date(Math.max(now + 5 * 60_000, request ? Date.parse(request.expiresAt) : 0)).toISOString(),
  };
}

// Exported so tests can drive the decrypted envelope path (sequence, nonce and
// metric scope parsing) without standing up a Relay socket.
export class EncryptedControlPlaneRelaySession {
  private receiveSequence = 1;
  private sendSequence = 1;
  private receiveCounter = 0;
  private sendCounter = 0;
  private unsubscribe?: () => void;
  private nextResponseId = 0;
  private closing = false;
  private pumpingResponses = false;
  private readonly browser: RelayBrowserMultiplexer;
  private readonly ttys = new Map<string, { send(data: string): void; resize(cols: number, rows: number): void; close(): void }>();
  private readonly bodies = new Map<number, RelayBodyAssembly>();
  private readonly bodyByRequest = new Map<string, number>();
  private readonly activeRequests = new Map<string, ActiveRelayRequest>();
  private readonly responses = new Map<number, PendingRelayResponse>();
  private readonly responseByRequest = new Map<string, number>();
  private readonly socket: WebSocket;
  private readonly channelId: string;
  private readonly key: Uint8Array;
  private readonly actor: ControlPlaneActor;
  private readonly bridge: RelaySessionBridge;
  private readonly trace?: RelayTraceRecorder;
  private readonly onPeerDetached?: () => void;
  private readonly diagnostics?: RelaySessionDiagnostics;
  constructor(socket: WebSocket, channelId: string, key: Uint8Array, actor: ControlPlaneActor, bridge: RelaySessionBridge, trace?: RelayTraceRecorder, onPeerDetached?: () => void, diagnostics?: RelaySessionDiagnostics) {
    this.socket = socket;
    this.channelId = channelId;
    this.key = key;
    this.actor = actor;
    this.bridge = bridge;
    this.trace = trace;
    this.onPeerDetached = onPeerDetached;
    this.diagnostics = diagnostics;
    this.browser = new RelayBrowserMultiplexer({
      control: (value) => this.send(value),
      data: (value) => this.sendBrowserData(value),
      accept: async (target, handlers) => {
        if (target.kind === "browser") {
          if (!this.bridge.openBrowser) throw relayError("BROWSER_CHANNEL_UNSUPPORTED");
          return this.bridge.openBrowser(this.actor, target.instanceId, handlers);
        }
        if (!this.bridge.openRemoteDesktop) throw relayError("REMOTE_DESKTOP_CHANNEL_UNSUPPORTED");
        return this.bridge.openRemoteDesktop(this.actor, { path: target.path, protocols: target.protocols }, handlers);
      },
    });
  }
  start() {
    this.socket.on("message", (raw, isBinary) => {
      void this.receive(raw, isBinary).catch((error: unknown) => {
        const detail = error && typeof error === "object" ? error as { code?: unknown; message?: unknown; name?: unknown } : {};
        if (detail.code !== "RELAY_FRAME_SEQUENCE_INVALID") this.diagnostics?.onProtocolError?.({
          errorCode: typeof detail.code === "string" ? detail.code.slice(0, 80) : "RELAY_FRAME_INVALID",
          channelId: this.channelId, role: "client", expectedSequence: this.receiveSequence, receiveCounter: this.receiveCounter,
        });
        this.trace?.record({
          channelId: this.channelId,
          direction: "in",
          kind: "channel-error",
          plaintext: Buffer.alloc(0),
          sealedBytes: 0,
          wireBytes: 0,
          detail: {
            code: boundedText(detail.code, 160) ?? "RELAY_CHANNEL_ERROR",
            message: boundedText(detail.message, 512),
            name: boundedText(detail.name, 96),
          },
        });
        if (this.socket.readyState < WebSocket.CLOSING) this.socket.close(4400, "encrypted-protocol-error");
      });
    });
    this.socket.once("close", (code, reason) => {
      this.closing = true;
      this.trace?.record({
        channelId: this.channelId,
        direction: "in",
        kind: "channel-closed",
        plaintext: Buffer.from(JSON.stringify({ code, reason: reason?.toString(), at: new Date().toISOString() })),
        sealedBytes: 0,
        wireBytes: 0,
        detail: { code, reason: boundedText(reason?.toString(), 120) },
      });
      this.unsubscribeSafely();
      this.closeTtys();
      this.abortActiveRequests();
      this.browser.close();
      for (const assembly of [...this.bodies.values()]) this.abortBody(assembly, "RELAY_CHANNEL_CLOSED");
      for (const response of [...this.responses.values()]) this.abortResponse(response, relayError("RELAY_CHANNEL_CLOSED"));
    });
  }
  async close(reason: string) {
    this.closing = true;
    this.unsubscribeSafely();
    this.closeTtys();
    this.abortActiveRequests();
    this.browser.close();
    for (const assembly of [...this.bodies.values()]) this.abortBody(assembly, "RELAY_CHANNEL_CLOSED");
    for (const response of [...this.responses.values()]) this.abortResponse(response, relayError("RELAY_CHANNEL_CLOSED"));
    if (this.socket.readyState < WebSocket.CLOSING) this.socket.close(1000, reason.slice(0, 120));
  }
  private async receive(raw: WebSocket.RawData, isBinary: boolean) {
    if (!isBinary) {
      const control = JSON.parse(rawBytes(raw).toString("utf8"));
      // Relay control text is separate from the E2E data path. Grant updates
      // arrive over the Coordinator channel; this is only an acknowledgement.
      if (control?.type === "session-closed") { RelaySessionClosedMessageSchema.parse(control); return; }
      if (control?.type === "peer-detached") {
        RelaySessionDetachedMessageSchema.parse(control);
        this.onPeerDetached?.();
        if (this.socket.readyState < WebSocket.CLOSING) this.socket.close(1000, "peer-detached");
        return;
      }
      if (control?.type === "renewed") return;
      throw relayError("RELAY_FRAME_ENCODING_INVALID");
    }
    const frame = decodeRelayFrame(rawBytes(raw));
    if (frame.sequence !== this.receiveSequence) {
      this.diagnostics?.onProtocolError?.({
        errorCode: "RELAY_FRAME_SEQUENCE_INVALID", channelId: this.channelId, role: "client",
        expectedSequence: this.receiveSequence, actualSequence: frame.sequence, receiveCounter: this.receiveCounter,
        frameKind: frame.kind, frameBytes: RELAY_FRAME_HEADER_BYTES + frame.payload.byteLength,
      });
      throw relayError("RELAY_FRAME_SEQUENCE_INVALID");
    }
    this.receiveSequence += 1;
    const opened = nacl.secretbox.open(frame.payload, nonce(1, this.receiveCounter++), this.key);
    if (!opened) throw relayError("RELAY_E2E_DECRYPT_FAILED");
    const plaintext = unpackRelayPayload(opened, frame.flags ?? 0, (input) => inflateRawSync(input));
    // Binary bodies replace the base64 envelope for large payloads; the first
    // byte tells the two apart (`{` for JSON, the body magic otherwise).
    if (isRelayBrowserData(plaintext)) {
      this.browser.data(decodeRelayBrowserData(plaintext));
      return;
    }
    if (isRelayBodyFrame(plaintext)) {
      const chunk = decodeRelayBodyFrame(plaintext);
      this.trace?.record({ channelId: this.channelId, direction: "in", kind: "body", plaintext: Buffer.alloc(0), sealedBytes: frame.payload.byteLength, wireBytes: RELAY_FRAME_HEADER_BYTES + frame.payload.byteLength, detail: { bodyId: chunk.bodyId, offset: chunk.offset, bytes: chunk.bytes.byteLength, final: chunk.final } });
      this.acceptBodyChunk(chunk);
      return;
    }
    if (isRelayResponseFrame(plaintext)) {
      decodeRelayResponseFrame(plaintext);
      throw relayError("RELAY_RESPONSE_FRAME_UNSUPPORTED");
    }
    const envelope = JSON.parse(Buffer.from(plaintext).toString("utf8"));
    // Captured before dispatch so a failing handler still leaves the evidence behind.
    this.trace?.record({ channelId: this.channelId, direction: "in", kind: typeof envelope?.type === "string" ? envelope.type : "unknown", plaintext, sealedBytes: frame.payload.byteLength, wireBytes: RELAY_FRAME_HEADER_BYTES + frame.payload.byteLength, detail: envelopeDetail(envelope) });
    await this.dispatch(envelope);
  }
  private async dispatch(value: RelayEnvelope) {
    // Both tunnel families share the multiplexer's credit/window state machine;
    // only the open frame differs. Keeping this list explicit prevents an
    // unknown envelope from being mistaken for a desktop control frame.
    if (value.type.startsWith("browser-channel-") || value.type === "remote-desktop-channel-open") {
      this.browser.control(value);
      return;
    }
    if (value.type === "response-ack") {
      const ack = RelayResponseAckSchema.safeParse(value);
      if (!ack.success) throw relayError("RELAY_RESPONSE_ACK_INVALID");
      this.acceptResponseAck(ack.data.responseId, ack.data.offset);
      return;
    }
    if (value.type === "request" && value.id) {
      if (this.activeRequests.has(value.id)) throw relayError("RELAY_REQUEST_DUPLICATE");
      const request: ActiveRelayRequest = { cancelled: false, abortController: new AbortController() };
      this.activeRequests.set(value.id, request);
      const binaryBody = value.body?.binaryBody === undefined ? undefined : RelayBinaryBodySchema.parse(value.body.binaryBody);
      // Register the assembly before the first await so chunks that arrive while
      // the route is still starting up are accepted in order.
      const assembly = binaryBody ? this.openBody(value.id, binaryBody) : undefined;
      let responseStarted = false;
      try {
        const result = await this.bridge.request(this.actor, {
          path: String(value.body?.path ?? ""),
          method: String(value.body?.method ?? "GET"),
          headers: (value.body?.headers ?? {}) as Record<string, string>,
          binaryResponse: value.body?.responseBinary === true,
          signal: request.abortController.signal,
          ...(assembly ? { bodyStream: assembly.stream } : { body: value.body?.body }),
        });
        if (request.cancelled) return;
        if (assembly) this.flushBodyAck(assembly);
        if (result.binary) {
          responseStarted = true;
          await this.sendBinaryResponse(value.id, result.status, result.binary);
        } else {
          this.send({ type: "response", id: value.id, status: result.status, body: result.body });
        }
      }
      catch (error) {
        const detail = error && typeof error === "object" ? error as { statusCode?: unknown; code?: unknown; message?: unknown; retryable?: unknown } : {};
        if (request.cancelled || detail.code === "RELAY_RESPONSE_CANCELLED") return;
        if (responseStarted) {
          if (this.socket.readyState < WebSocket.CLOSING) this.socket.close(4413, "response-transfer-failed");
        } else {
          this.send({
            type: "response",
            id: value.id,
            status: Number(detail.statusCode) || 500,
            body: {
              error: {
                code: typeof detail.code === "string" ? detail.code : "CONTROL_PLANE_ERROR",
                message: typeof detail.message === "string" && detail.message ? detail.message : "Control Plane request failed.",
                ...(typeof detail.retryable === "boolean" ? { retryable: detail.retryable } : {}),
              },
            },
          });
        }
      }
      finally {
        if (this.activeRequests.get(value.id!) === request) this.activeRequests.delete(value.id!);
        if (assembly) this.closeBody(assembly);
      }
      return;
    }
    if (value.type === "event-subscribe") {
      this.unsubscribe?.();
      const topics = Array.isArray(value.body?.topics) ? value.body.topics.map(String) : ["*"];
      const transient = AiSessionTransientSubscriptionSchema.safeParse(value.body?.aiSessionTransient);
      // Resource metrics ride the `instances` topic even though they are pure
      // telemetry, so they need their own scope. Absence keeps the legacy full
      // metrics stream; an explicit list (including an empty one) narrows it.
      const resourceMetricInstanceIds = Array.isArray(value.body?.metricInstanceIds)
        ? value.body.metricInstanceIds.map(String).filter(Boolean)
        : undefined;
      const hierarchy = AiSessionConsumerHierarchyCapabilitiesSchema.safeParse(value.body?.aiSessionHierarchy);
      const compact = value.body?.eventEnvelopeVersion === COMPACT_EVENT_ENVELOPE_VERSION;
      this.unsubscribe = this.bridge.subscribe(this.actor, topics, (event) => this.sendFromBridge({ type: "event", event: compact ? projectCompactPublicEvent(event) : event }), transient.success ? transient.data : undefined, resourceMetricInstanceIds, hierarchy.success ? hierarchy.data : undefined);
      return;
    }
    // The Relay carries an idle channel to nothing, so a client that only
    // listens (every mobile event stream) has to keep the channel warm. The
    // direct event transport answers the same frame so both paths behave alike.
    if (value.type === "ping") { this.send({ type: "pong", sentAt: value.sentAt, receivedAt: new Date().toISOString() }); return; }
    if (value.type === "tty-open" && value.streamId && this.bridge.openTty) {
      const streamId = value.streamId;
      const tty = await this.bridge.openTty(this.actor, value.body, (event) => this.sendFromBridge({ ...event, streamId }));
      if (this.closing) {
        try { tty.close(); } catch { /* The relay channel already owns the failure. */ }
        return;
      }
      this.ttys.set(streamId, tty);
      this.send({ type: "tty-opened", streamId });
      return;
    }
    const tty = value.streamId ? this.ttys.get(value.streamId) : undefined;
    if (tty && value.type === "tty-input") return tty.send(String(value.data ?? ""));
    if (tty && value.type === "tty-resize") return tty.resize(Number(value.body?.cols), Number(value.body?.rows));
    if (tty && value.type === "tty-close") { tty.close(); this.ttys.delete(value.streamId!); this.send({ type: "tty-closed", streamId: value.streamId }); return; }
    // A client that aborts an upload sends `cancel`; unwinding the stream stops
    // the local route (and its controlled-instance draft) immediately.
    if (value.type === "cancel" && value.id) {
      const request = this.activeRequests.get(value.id);
      if (request) {
        request.cancelled = true;
        request.abortController.abort(relayError("RELAY_REQUEST_CANCELLED"));
      }
      const bodyId = this.bodyByRequest.get(value.id);
      const assembly = bodyId === undefined ? undefined : this.bodies.get(bodyId);
      if (assembly) this.abortBody(assembly, "RELAY_BODY_CANCELLED");
      const responseId = this.responseByRequest.get(value.id);
      const response = responseId === undefined ? undefined : this.responses.get(responseId);
      if (response) this.abortResponse(response, relayError("RELAY_RESPONSE_CANCELLED"));
      return;
    }
    if (value.type !== "cancel") throw relayError("RELAY_ENVELOPE_UNSUPPORTED");
  }
  private sendFromBridge(value: RelayEnvelope) {
    if (this.closing) return;
    try {
      this.send(value);
    } catch {
      // Bridge callbacks run inside stream/event emitters. Letting a failed
      // Relay write escape there terminates the process instead of reconnecting.
      void this.close("relay-send-failed").catch(() => undefined);
    }
  }
  private send(value: RelayEnvelope) {
    if (this.closing) return;
    if (this.socket.readyState !== WebSocket.OPEN || this.socket.bufferedAmount > 2 * 1024 * 1024) throw relayError("RELAY_BACKPRESSURE_LIMIT");
    const plaintext = Buffer.from(JSON.stringify(value));
    const packed = packRelayPayload(plaintext, (input) => deflateRawSync(input));
    const wire = this.sendEncryptedFrame(packed.payload, packed.flags, value.type === "cancel" ? "cancel" : "data");
    // plaintextBytes against wireBytes is the point of the trace: every relayed byte
    // pays the secretbox MAC and the fixed frame header before it reaches the Relay.
    this.trace?.record({ channelId: this.channelId, direction: "out", kind: value.type, plaintext, sealedBytes: wire.byteLength - RELAY_FRAME_HEADER_BYTES, wireBytes: wire.byteLength, detail: envelopeDetail(value) });
    // Size-only summaries remain available without enabling plaintext relay trace.
    if (value.type === "response" && (plaintext.byteLength >= 64 * 1024 || value.binaryResponse)) {
      const binary = value.binaryResponse as { responseId: number; size: number } | undefined;
      this.diagnostics?.onResponseSent?.({
        channelId: this.channelId, requestId: value.id, status: value.status,
        sequence: this.sendSequence - 1, plaintextBytes: plaintext.byteLength, wireBytes: wire.byteLength,
        bufferedAmount: this.socket.bufferedAmount,
        ...(binary ? { responseId: binary.responseId, responseBytes: binary.size, minimumChunks: Math.ceil(binary.size / RELAY_BODY_CHUNK_BYTES) } : { responseBytes: plaintext.byteLength, minimumChunks: 1 }),
      });
    }
  }
  private sendBrowserData(value: RelayBrowserData) {
    if (this.closing || this.socket.readyState !== WebSocket.OPEN || this.socket.bufferedAmount > 1024 * 1024) throw relayError("BROWSER_CHANNEL_BACKPRESSURE");
    this.sendEncryptedFrame(encodeRelayBrowserData(value));
  }
  private sendEncryptedFrame(payload: Uint8Array, flags = 0, kind: "data" | "cancel" = "data") {
    // Encoding can reject an oversized frame. Commit both cursors only after
    // the socket accepts it, so a request error cannot poison the next frame.
    const sealed = nacl.secretbox(payload, nonce(2, this.sendCounter), this.key);
    const wire = encodeRelayFrame({ kind, sequence: this.sendSequence, payload: sealed, flags });
    try {
      this.socket.send(wire);
    } catch (error) {
      // A socket write has uncertain delivery; never reuse its nonce on this channel.
      void this.close("relay-send-failed").catch(() => undefined);
      throw error;
    }
    this.sendCounter += 1;
    this.sendSequence += 1;
    return wire;
  }
  private unsubscribeSafely() {
    const unsubscribe = this.unsubscribe;
    this.unsubscribe = undefined;
    try { unsubscribe?.(); } catch { /* The Relay channel is already closing. */ }
  }
  private closeTtys() {
    const ttys = [...this.ttys.values()];
    this.ttys.clear();
    for (const tty of ttys) {
      try { tty.close(); } catch { /* The Relay channel is already closing. */ }
    }
  }
  private abortActiveRequests() {
    for (const request of this.activeRequests.values()) {
      request.cancelled = true;
      request.abortController.abort(relayError("RELAY_CHANNEL_CLOSED"));
    }
  }
  private sendBinaryResponse(requestId: string, status: number, binary: { bytes: Uint8Array; contentType?: string; filename?: string }) {
    const responseId = ++this.nextResponseId;
    const metadata = RelayBinaryResponseSchema.parse({
      responseId,
      size: binary.bytes.byteLength,
      ...(binary.contentType ? { contentType: binary.contentType } : {}),
      ...(binary.filename ? { filename: binary.filename } : {}),
    });
    const data = Buffer.isBuffer(binary.bytes)
      ? binary.bytes
      : Buffer.from(binary.bytes.buffer as ArrayBuffer, binary.bytes.byteOffset, binary.bytes.byteLength);
    this.send({ type: "response", id: requestId, status, binaryResponse: metadata });
    if (data.byteLength === 0) return Promise.resolve();
    return new Promise<void>((resolve, reject) => {
      const transfer: PendingRelayResponse = {
        responseId,
        requestId,
        data,
        size: data.byteLength,
        acked: 0,
        nextOffset: 0,
        resolve,
        reject,
      };
      this.responses.set(responseId, transfer);
      this.responseByRequest.set(requestId, responseId);
      this.pumpResponses();
    });
  }

  /** Sends at most one chunk per response per round, within a channel-wide window. */
  private pumpResponses() {
    if (this.closing || this.pumpingResponses) return;
    this.pumpingResponses = true;
    try {
      const progressed = new Set<PendingRelayResponse>();
      let advanced = true;
      while (advanced) {
        advanced = false;
        const transfers = [...this.responses.values()]
          .filter((transfer) => transfer.nextOffset < transfer.size)
          .sort((left, right) => (left.nextOffset - left.acked) - (right.nextOffset - right.acked));
        for (const transfer of transfers) {
          if (this.responses.get(transfer.responseId) !== transfer) continue;
          if (transfer.nextOffset - transfer.acked >= RELAY_RESPONSE_WINDOW_BYTES) continue;
          const available = RELAY_RESPONSE_GLOBAL_WINDOW_BYTES - this.responseInFlightBytes();
          if (available <= 0) break;
          const end = Math.min(transfer.nextOffset + RELAY_BODY_CHUNK_BYTES, transfer.size, transfer.nextOffset + available);
          try {
            this.sendResponseFrame({ responseId: transfer.responseId, offset: transfer.nextOffset, bytes: transfer.data.subarray(transfer.nextOffset, end), final: end >= transfer.size });
          } catch (error) {
            this.abortResponse(transfer, error);
            continue;
          }
          transfer.nextOffset = end;
          progressed.add(transfer);
          advanced = true;
        }
      }
      for (const transfer of this.responses.values()) this.armResponseStallTimer(transfer, progressed.has(transfer));
    } finally {
      this.pumpingResponses = false;
    }
  }

  private responseInFlightBytes() {
    let bytes = 0;
    for (const transfer of this.responses.values()) bytes += transfer.nextOffset - transfer.acked;
    return bytes;
  }
  private sendResponseFrame(frame: RelayResponseFrame) {
    if (this.socket.readyState !== WebSocket.OPEN || this.socket.bufferedAmount > 2 * 1024 * 1024) throw relayError("RELAY_BACKPRESSURE_LIMIT");
    const plaintext = encodeRelayResponseFrame(frame);
    const packed = packRelayPayload(plaintext, (input) => deflateRawSync(input));
    const wire = this.sendEncryptedFrame(packed.payload, packed.flags);
    this.trace?.record({
      channelId: this.channelId,
      direction: "out",
      kind: "response-body",
      plaintext: Buffer.alloc(0),
      sealedBytes: wire.byteLength - RELAY_FRAME_HEADER_BYTES,
      wireBytes: wire.byteLength,
      detail: { responseId: frame.responseId, offset: frame.offset, bytes: frame.bytes.byteLength, final: frame.final },
    });
    if (frame.offset === 0 || frame.final) this.diagnostics?.onResponseSent?.({
      channelId: this.channelId, responseId: frame.responseId, sequence: this.sendSequence - 1,
      plaintextBytes: plaintext.byteLength, wireBytes: wire.byteLength, bufferedAmount: this.socket.bufferedAmount,
      offset: frame.offset, chunkBytes: frame.bytes.byteLength, final: frame.final,
    });
  }
  private armResponseStallTimer(transfer: PendingRelayResponse, refresh = false) {
    if (transfer.nextOffset <= transfer.acked) {
      if (transfer.timer) clearTimeout(transfer.timer);
      transfer.timer = undefined;
      return;
    }
    // Silencing one response's idle timer must not happen just because another
    // response made progress on the shared channel.
    if (transfer.timer && !refresh) return;
    if (transfer.timer) clearTimeout(transfer.timer);
    transfer.timer = setTimeout(() => {
      if (this.responses.get(transfer.responseId) !== transfer) return;
      this.abortResponse(transfer, relayError("RELAY_RESPONSE_STALLED"));
    }, RELAY_RESPONSE_STALL_TIMEOUT_MS);
    transfer.timer.unref?.();
  }
  private acceptResponseAck(responseId: number, offset: number) {
    const transfer = this.responses.get(responseId);
    if (!transfer) return;
    if (offset <= transfer.acked || offset > transfer.size) return this.abortResponse(transfer, relayError("RELAY_RESPONSE_ACK_INVALID"));
    if (offset > transfer.nextOffset) return this.abortResponse(transfer, relayError("RELAY_RESPONSE_ACK_INVALID"));
    transfer.acked = offset;
    if (transfer.timer) clearTimeout(transfer.timer);
    transfer.timer = undefined;
    if (transfer.acked >= transfer.size) {
      this.finishResponse(transfer);
      this.pumpResponses();
      return;
    }
    this.pumpResponses();
  }
  private finishResponse(transfer: PendingRelayResponse) {
    if (this.responses.get(transfer.responseId) !== transfer) return;
    this.responses.delete(transfer.responseId);
    this.responseByRequest.delete(transfer.requestId);
    if (transfer.timer) clearTimeout(transfer.timer);
    transfer.timer = undefined;
    transfer.resolve();
  }
  private abortResponse(transfer: PendingRelayResponse, error: unknown) {
    if (this.responses.get(transfer.responseId) !== transfer) return;
    this.responses.delete(transfer.responseId);
    this.responseByRequest.delete(transfer.requestId);
    if (transfer.timer) clearTimeout(transfer.timer);
    transfer.timer = undefined;
    transfer.reject(error);
    // A cancelled or stalled response releases its share of the shared window.
    // Waiting responses may have no in-flight bytes and therefore no timer of
    // their own; without this pump they would wait for an unrelated ACK.
    this.pumpResponses();
  }
  private openBody(requestId: string, input: { bodyId: number; size: number }) {
    const stream = new PassThrough({ highWaterMark: RELAY_BODY_CHUNK_BYTES });
    // An early route rejection (for example a size limit) abandons the payload
    // while chunks may still be in flight; the no-op listener keeps a stray
    // write error from crashing the process, and `destroyed` stops those writes.
    stream.on("error", () => undefined);
    const assembly: RelayBodyAssembly = { bodyId: input.bodyId, requestId, size: input.size, received: 0, acknowledged: 0, drainBound: false, stream };
    assembly.timer = setTimeout(() => this.abortBody(assembly, "RELAY_BODY_IDLE_TIMEOUT"), RELAY_BODY_IDLE_TIMEOUT_MS);
    assembly.timer.unref?.();
    this.bodies.set(assembly.bodyId, assembly);
    this.bodyByRequest.set(requestId, assembly.bodyId);
    return assembly;
  }
  private acceptBodyChunk(chunk: RelayBodyFrame) {
    const assembly = this.bodies.get(chunk.bodyId);
    // A chunk that races a completed or aborted body is dropped: the sender
    // stops on the response, and a new request always gets a fresh body id.
    if (!assembly || assembly.stream.destroyed) return;
    // WebSocket/TCP already preserves ordering. A non-contiguous offset means
    // the peer violated this protocol, not that chunks need reordering.
    if (chunk.offset !== assembly.received) throw relayError("RELAY_BODY_OFFSET_INVALID");
    assembly.received += chunk.bytes.byteLength;
    if (assembly.received > assembly.size) throw relayError("RELAY_BODY_SIZE_MISMATCH");
    const writable = assembly.stream.write(chunk.bytes);
    if (assembly.timer) assembly.timer.refresh();
    assembly.pendingAck = assembly.received;
    if (writable) this.flushBodyAck(assembly);
    else this.armBodyDrain(assembly);
    if (chunk.final) {
      if (assembly.received !== assembly.size) throw relayError("RELAY_BODY_SIZE_MISMATCH");
      assembly.stream.end();
    }
  }
  private armBodyDrain(assembly: RelayBodyAssembly) {
    if (assembly.drainBound) return;
    assembly.drainBound = true;
    assembly.stream.once("drain", () => {
      assembly.drainBound = false;
      if (this.bodies.get(assembly.bodyId) !== assembly) return;
      this.flushBodyAck(assembly);
    });
  }
  private flushBodyAck(assembly: RelayBodyAssembly) {
    if (assembly.pendingAck === undefined || assembly.pendingAck <= assembly.acknowledged) return;
    assembly.acknowledged = assembly.pendingAck;
    assembly.pendingAck = undefined;
    this.send({ type: "body-ack", bodyId: assembly.bodyId, offset: assembly.acknowledged });
  }
  private closeBody(assembly: RelayBodyAssembly) {
    if (this.bodies.get(assembly.bodyId) !== assembly) return;
    this.bodies.delete(assembly.bodyId);
    this.bodyByRequest.delete(assembly.requestId);
    if (assembly.timer) clearTimeout(assembly.timer);
    if (!assembly.stream.destroyed) assembly.stream.destroy();
  }
  private abortBody(assembly: RelayBodyAssembly, reason: string) {
    if (this.bodies.get(assembly.bodyId) !== assembly) return;
    this.bodies.delete(assembly.bodyId);
    this.bodyByRequest.delete(assembly.requestId);
    if (assembly.timer) clearTimeout(assembly.timer);
    // Destroying with an error rejects the pending `inject`, which unwinds the
    // local route and the controlled-instance draft it was streaming into.
    if (!assembly.stream.destroyed) assembly.stream.destroy(relayError(reason));
  }
}

function relayRoleProofPayload(grant: RelaySessionGrant): RelayRoleProofPayload {
  return {
    protocolVersion: RELAY_SESSION_PROTOCOL_VERSION,
    role: "control-plane",
    sessionId: grant.sessionId,
    grantId: grant.grantId,
    generation: grant.generation,
    allocationId: grant.allocationId,
    relayId: grant.relayId,
    nonce: Buffer.from(nacl.randomBytes(24)).toString("base64url"),
    issuedAt: new Date().toISOString(),
  };
}

// Relay trust follows the environment bound to the persisted service origin:
// registered environments use their declared Relay hosts, ad-hoc local clouds keep
// the legacy "same host, plain ws allowed over HTTP" behaviour.
export function trustedRelayUrl(url: URL, serviceOrigin: string) {
  return isTrustedCloudRelayUrl(cloudEnvironmentForServiceOrigin(serviceOrigin), url);
}
function startRelayHeartbeat(socket: WebSocket, intervalOption?: number, timeoutOption?: number) {
  const intervalMs = positiveDuration(intervalOption, RELAY_HEARTBEAT_INTERVAL_MS);
  const timeoutMs = positiveDuration(timeoutOption, RELAY_HEARTBEAT_TIMEOUT_MS);
  let closed = false;
  let pingTimer: ReturnType<typeof setTimeout> | undefined;
  let pongTimer: ReturnType<typeof setTimeout> | undefined;
  function cleanup() {
    if (closed) return;
    closed = true;
    if (pingTimer) clearTimeout(pingTimer);
    if (pongTimer) clearTimeout(pongTimer);
    pingTimer = undefined;
    pongTimer = undefined;
    socket.off("pong", onPong);
    socket.off("close", cleanup);
    socket.off("error", cleanup);
  }
  function fail() {
    cleanup();
    try { socket.terminate(); }
    catch { if (socket.readyState < WebSocket.CLOSING) socket.close(4408, "heartbeat-timeout"); }
  }
  function schedulePing() {
    if (closed) return;
    pingTimer = setTimeout(() => {
      pingTimer = undefined;
      if (closed || socket.readyState !== WebSocket.OPEN) return;
      try { socket.ping(); }
      catch { fail(); return; }
      pongTimer = setTimeout(fail, timeoutMs);
      unrefTimer(pongTimer);
    }, intervalMs);
    unrefTimer(pingTimer);
  }
  function onPong() {
    if (closed || !pongTimer) return;
    clearTimeout(pongTimer);
    pongTimer = undefined;
    schedulePing();
  }
  socket.on("pong", onPong);
  socket.once("close", cleanup);
  socket.once("error", cleanup);
  schedulePing();
}
function positiveDuration(value: number | undefined, fallback: number) {
  return Number.isFinite(value) && Number(value) > 0 ? Number(value) : fallback;
}
function unrefTimer(timer: ReturnType<typeof setTimeout>) { (timer as unknown as { unref?(): void }).unref?.(); }
function socketOpen(socket: WebSocket) { return new Promise<void>((resolve, reject) => { socket.once("open", resolve); socket.once("error", reject); socket.once("close", (code, reason) => reject(relaySocketClosedError(code, reason))); }); }
function socketMessage(socket: WebSocket, predicate: (value: any) => boolean, timeoutMs: number) {
  return new Promise<any>((resolve, reject) => {
    let settled = false;
    const finish = (action: () => void) => {
      if (settled) return;
      settled = true;
      cleanup();
      action();
    };
    const onMessage = (raw: WebSocket.RawData) => {
      try {
        const value = JSON.parse(raw.toString());
        if (predicate(value)) finish(() => resolve(value));
      } catch (error) {
        finish(() => reject(error));
      }
    };
    const onClose = (code: number, reason: Buffer) => finish(() => reject(relaySocketClosedError(code, reason)));
    const timer = setTimeout(() => finish(() => reject(Object.assign(new Error("Cloud Relay attach timed out."), {
      code: "RELAY_ATTACH_TIMEOUT",
      retryable: true,
    }))), timeoutMs);
    unrefTimer(timer);
    const cleanup = () => {
      clearTimeout(timer);
      socket.off("message", onMessage);
      socket.off("close", onClose);
    };
    socket.on("message", onMessage);
    socket.once("close", onClose);
  });
}
// The Relay writes `attached` and then flushes a buffered peer handshake. Keep
// this listener armed before sending the attach frame: both messages may be
// emitted in the same event-loop turn, before a listener added after `attached`
// can run.
function socketFrameWaiter(socket: WebSocket, predicate: (frame: RelayFramePayload) => boolean) {
  let settled = false;
  let cleanup = () => undefined;
  const promise = new Promise<RelayFramePayload>((resolve, reject) => {
    const finish = (action: () => void) => {
      if (settled) return;
      settled = true;
      cleanup();
      action();
    };
    const onMessage = (raw: WebSocket.RawData, isBinary: boolean) => {
      try {
        if (!isBinary) return;
        const frame = decodeRelayFrame(rawBytes(raw));
        if (predicate(frame)) finish(() => resolve(frame));
      } catch (error) { finish(() => reject(error)); }
    };
    const onClose = (code: number, reason: Buffer) => finish(() => reject(relaySocketClosedError(code, reason)));
    cleanup = () => { socket.off("message", onMessage); socket.off("close", onClose); };
    socket.on("message", onMessage); socket.once("close", onClose);
  });
  // A close can race the attach acknowledgement, rejecting this waiter before
  // connect() reaches the point where it routes the rejection into the
  // encrypted-session setup. Mark that expected transport rejection observed;
  // callers still receive it through the promise and decide how to surface it.
  void promise.catch(() => undefined);
  return {
    promise,
    dispose() {
      if (settled) return;
      settled = true;
      cleanup();
    },
  };
}
function handshakeWithTimeout(handshake: Promise<RelayFramePayload>, timeoutMs: number) {
  return new Promise<RelayFramePayload>((resolve, reject) => {
    const timer = setTimeout(() => reject(Object.assign(new Error("Cloud Relay encrypted handshake timed out."), {
      code: "RELAY_HANDSHAKE_TIMEOUT",
      retryable: true,
    })), timeoutMs);
    unrefTimer(timer);
    handshake.then(resolve, reject).finally(() => clearTimeout(timer));
  });
}
function rawBytes(raw: WebSocket.RawData) { return Buffer.isBuffer(raw) ? raw : Array.isArray(raw) ? Buffer.concat(raw) : Buffer.from(raw as ArrayBuffer); }
// Only shape metadata is captured here; the payload itself becomes the trace entry body.
function envelopeDetail(value: any): Record<string, unknown> | undefined {
  if (!value || typeof value !== "object") return undefined;
  const detail: Record<string, unknown> = {};
  if (typeof value.id === "string") detail.id = value.id.slice(0, 64);
  if (typeof value.streamId === "string") detail.streamId = value.streamId.slice(0, 64);
  if (value.type === "request") { detail.path = boundedText(value.body?.path, 512); detail.method = boundedText(value.body?.method, 16); }
  if (value.type === "response" && typeof value.status === "number") detail.status = value.status;
  if (value.type === "event") detail.eventType = boundedText(value.event?.type, 96);
  if (value.type === "event-subscribe") {
    const topics = value.body?.topics;
    detail.topics = Array.isArray(topics) ? topics.slice(0, 24).map((topic: unknown) => boundedText(topic, 64)) : "*";
    if (Array.isArray(value.body?.metricInstanceIds)) detail.metricInstanceIds = value.body.metricInstanceIds.length;
    const transient = value.body?.aiSessionTransient;
    if (transient && typeof transient === "object") detail.aiSessionTransient = {
      ...(boundedText(transient.replaySince, 40) ? { replaySince: boundedText(transient.replaySince, 40) } : {}),
      ...(transient.messageDeltas ? { messageDeltas: { allInstances: transient.messageDeltas.allInstances === true, instances: Array.isArray(transient.messageDeltas.instanceIds) ? transient.messageDeltas.instanceIds.length : 0 } } : {}),
      ...(Array.isArray(transient.timelineSessions) ? { timelineSessions: transient.timelineSessions.length } : {}),
      ...(transient.timelineAllSessions ? { timelineAllSessions: true } : {}),
    };
  }
  return Object.fromEntries(Object.entries(detail).filter(([, item]) => item !== undefined));
}
function boundedText(value: unknown, limit: number) { return typeof value === "string" ? value.slice(0, limit) : undefined; }
function sameOptional<T>(left: T | undefined, right: T | undefined) { return left === right; }
function nonce(direction: number, counter: number) { const value = new Uint8Array(24); value[0] = direction; new DataView(value.buffer).setBigUint64(16, BigInt(counter), false); return value; }
function relayError(code: string) { return Object.assign(new Error("Cloud Relay session is invalid."), { code, retryable: true }); }
function relaySocketClosedError(code?: number, reason?: Buffer) {
  const closeReason = boundedText(reason?.toString(), 120);
  const detail = Number.isFinite(code) ? `${code}${closeReason ? `: ${closeReason}` : ""}` : closeReason || "unknown";
  return Object.assign(new Error(`Cloud Relay closed the session (${detail}).`), {
    code: "RELAY_SOCKET_CLOSED",
    retryable: true,
    ...(Number.isFinite(code) ? { relayCloseCode: code } : {}),
    ...(closeReason ? { relayCloseReason: closeReason } : {}),
  });
}

import { generateRelayKeyPair, relayKeySigner } from "./keys.ts";
import WebSocket from "ws";
import type { NodeRelayClaimGrant, NodeRelayNodeAllocation } from "@task-handoff/cloud-contracts";
import type { NodeAgentCloudRelayStatus } from "@task-handoff/protocol/control-plane";
import { NODE_AGENT_CONTROL_PLANE_TRUST_CHANGED_EVENT_TYPE } from "@task-handoff/protocol/node-agent-control-plane-trust";
import { initiateNodeRelayHandshake, nodeRelayFingerprint, writeNodeAgentControlPlaneTrustOutcome, type NodeRelayFrameSocket } from "@task-handoff/runtime-shared/cloud-relay/node-relay-session";
import { EventConnectionRetryTimer } from "@task-handoff/runtime-shared/events/connection-retry";
import { WebSocketConnectionSupervisor } from "@task-handoff/runtime-shared/transport/websocket-connection-supervisor";
import type { NodeAgentIdentityService } from "../identity/service.ts";
import { NodeRelayCloudClient } from "./cloud-client.ts";
import { verifyNodeRelayClaimGrant } from "./claim-grant.ts";
import { NodeRelayNodeChannel, type NodeRelayTunnelHost } from "./channel.ts";
import { NodeRelayControlConnection } from "./control-connection.ts";
import { probeNodeRelayTargets } from "./probe.ts";
import type { NodeAgentCloudRelayBinding, NodeAgentCloudRelayStoredError } from "./types.ts";
import type {
  NodeAgentCloudControlPlanePin,
  NodeAgentCloudControlPlaneTrustContext,
  NodeAgentCloudControlPlaneTrustObservation,
  NodeAgentCloudControlPlaneTrustRequest,
} from "./trust-types.ts";
import { cloudOriginError, resolveCloudOrigin, trustedNodeRelayUrl } from "./trust.ts";
import { CloudEndpointResolver, hostMatchesSuffix, type CloudDiscoveryConfig } from "../../../../shared/cloud-discovery.cjs";

const DEFAULT_LEASE_RENEWAL_RATIO = 0.15;
const DEFAULT_CREDENTIAL_RENEW_BEFORE_MS = 5 * 24 * 60 * 60 * 1000;
const DEFAULT_ATTACH_TIMEOUT_MS = 10_000;
const DEFAULT_TRUST_OUTCOME_SETTLE_MS = 1_500;
const CREDENTIAL_GRACE_MS = 5 * 60 * 1000;
const POLL_RETRY_BASE_MS = 1_000;
const POLL_RETRY_MAX_MS = 30_000;
const POLL_RETRY_AFTER_MAX_MS = 5 * 60_000;
const ALLOCATION_REFRESH_LEAD_RATIO = 0.1;
const MIN_MAINTENANCE_DELAY_MS = 1_000;
const MIN_CREDENTIAL_MAINTENANCE_DELAY_MS = 60_000;
const MAX_MAINTENANCE_DELAY_MS = 2_147_000_000;

type VerifiedAllocation = { allocation: NodeRelayNodeAllocation; grant: NodeRelayClaimGrant };

type ChannelAttempt = {
  id: number;
  allocationId: string;
  phase: "dialing" | "attaching" | "trust-checking" | "handshaking";
  startedAt: number;
  controller: AbortController;
  socket?: WebSocket;
};

type ChannelEntry = {
  controlPlaneId: string;
  allocationId?: string;
  expiresAt?: string;
  /** Server-issued lease length and local receipt time; avoids comparing clocks. */
  leaseDurationMs?: number;
  leaseReceivedAt?: number;
  status: "connecting" | "connected" | "reconnecting" | "failed";
  channel?: NodeRelayNodeChannel;
  socket?: WebSocket;
  supervisor?: WebSocketConnectionSupervisor;
  retry: EventConnectionRetryTimer;
  attempt?: ChannelAttempt;
  connectedAt?: string;
  lastDisconnectedAt?: string;
  nextRetryAt?: string;
  error?: string;
  activePinId?: string;
  activeContextKey?: string;
  suppressedContextKey?: string;
  pendingTrustSignature?: string;
};

export type NodeAgentCloudRelayClientOptions = {
  identity: NodeAgentIdentityService;
  host: NodeRelayTunnelHost;
  nodeId: string;
  fetchImpl?: typeof fetch;
  relayProbeFetch?: typeof fetch;
  cloudDiscovery?: CloudDiscoveryConfig;
  discoveryCachePath?: string;
  webSocket?: typeof WebSocket;
  /** Test-only control socket injection; false disables the wake channel. */
  controlWebSocket?: typeof WebSocket | false;
  attachTimeoutMs?: number;
  trustOutcomeSettleMs?: number;
  leaseRenewalRatio?: number;
  credentialRenewBeforeMs?: number;
  now?: () => number;
  random?: () => number;
};

function controlPlaneTrustContext(binding: NodeAgentCloudRelayBinding, grant: NodeRelayClaimGrant, nodeId: string): NodeAgentCloudControlPlaneTrustContext {
  if (!grant.controlPlanePublicKey) throw relayError("NODE_AGENT_CLOUD_RELAY_CONTROL_PLANE_KEY_MISSING");
  const accessMode = grant.accessMode ?? "owner";
  const ownerAccountId = grant.ownerAccountId ?? grant.accountId;
  return {
    nodeId,
    nodeHandle: grant.nodeHandle,
    controlPlaneId: grant.controlPlaneId,
    controlPlanePublicKey: grant.controlPlanePublicKey,
    bindingId: grant.bindingId,
    bindingRevision: grant.bindingRevision,
    accountId: grant.accountId,
    ownerAccountId,
    accessMode,
    ...(accessMode === "shared" && grant.shareGrantId ? { shareGrantId: grant.shareGrantId } : {}),
    ...(accessMode === "shared" && grant.shareRole ? { shareRole: grant.shareRole } : {}),
    ...(accessMode === "shared" && grant.shareRevision ? { shareRevision: grant.shareRevision } : {}),
  };
}

function controlPlaneTrustContextKey(context: NodeAgentCloudControlPlaneTrustContext) {
  return [
    context.nodeHandle,
    context.controlPlaneId,
    context.controlPlanePublicKey,
    context.bindingId,
    context.accountId,
    context.ownerAccountId,
    context.accessMode,
    context.shareGrantId ?? "",
    context.shareRole ?? "",
  ].join("\0");
}

function controlPlaneTrustContextKeyFromPin(pin: NodeAgentCloudControlPlanePin) {
  return controlPlaneTrustContextKey({
    nodeId: pin.nodeId,
    nodeHandle: pin.nodeHandle,
    controlPlaneId: pin.controlPlaneId,
    controlPlanePublicKey: pin.controlPlanePublicKey,
    bindingId: pin.bindingId,
    bindingRevision: pin.bindingRevision,
    accountId: pin.accessAccountId,
    ownerAccountId: pin.ownerAccountId,
    accessMode: pin.accessMode,
    ...(pin.shareGrantId ? { shareGrantId: pin.shareGrantId } : {}),
    ...(pin.shareRole ? { shareRole: pin.shareRole } : {}),
    ...(pin.shareRevision ? { shareRevision: pin.shareRevision } : {}),
  });
}

function controlPlaneTrustContextKeyFromRequest(request: NodeAgentCloudControlPlaneTrustRequest) {
  return controlPlaneTrustContextKey({
    nodeId: request.nodeId,
    nodeHandle: request.nodeHandle,
    controlPlaneId: request.controlPlaneId,
    controlPlanePublicKey: request.controlPlanePublicKey,
    bindingId: request.bindingId,
    bindingRevision: request.bindingRevision,
    accountId: request.accessAccountId,
    ownerAccountId: request.ownerAccountId,
    accessMode: request.accessMode,
    ...(request.shareGrantId ? { shareGrantId: request.shareGrantId } : {}),
    ...(request.shareRole ? { shareRole: request.shareRole } : {}),
    ...(request.shareRevision ? { shareRevision: request.shareRevision } : {}),
  });
}

function relayErrorCode(error: unknown) {
  const code = (error as { code?: unknown } | undefined)?.code;
  return typeof code === "string" ? code : "NODE_AGENT_CLOUD_RELAY_CONNECT_FAILED";
}

function socketCloseMessage(code: number, reason: Buffer | string) {
  const text = Buffer.from(reason).toString("utf8").trim();
  return text ? `Cloud relay socket closed (${code}: ${text}).` : `Cloud relay socket closed (${code}).`;
}

function socketOpen(socket: WebSocket, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    if (socket.readyState === WebSocket.OPEN) {
      resolve();
      return;
    }
    let settled = false;
    const cleanup = () => {
      socket.off("open", onOpen);
      socket.off("error", onError);
      socket.off("close", onClose);
      signal.removeEventListener("abort", onAbort);
    };
    const finish = (error?: unknown) => {
      if (settled) return;
      settled = true;
      cleanup();
      if (error === undefined) resolve();
      else reject(error);
    };
    const onOpen = () => finish();
    const onError = (error: Error) => finish(error);
    const onClose = (code: number, reason: Buffer) => finish(relayError("NODE_AGENT_CLOUD_RELAY_SOCKET_CLOSED", socketCloseMessage(code, reason)));
    const onAbort = () => finish(signal.reason instanceof Error ? signal.reason : relayError("NODE_AGENT_CLOUD_RELAY_ATTEMPT_ABORTED"));
    socket.once("open", onOpen);
    socket.once("error", onError);
    socket.once("close", onClose);
    signal.addEventListener("abort", onAbort, { once: true });
    if (signal.aborted) onAbort();
  });
}

function socketMessage(socket: WebSocket, predicate: (value: any) => boolean, options: {
  signal: AbortSignal;
  timeoutMs: number;
  timeoutCode: string;
  timeoutMessage: string;
}) {
  return new Promise<any>((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => finish(relayError(options.timeoutCode, options.timeoutMessage)), options.timeoutMs);
    timer.unref?.();
    const cleanup = () => {
      clearTimeout(timer);
      socket.off("message", onMessage);
      socket.off("close", onClose);
      socket.off("error", onError);
      options.signal.removeEventListener("abort", onAbort);
    };
    const finish = (error?: unknown, value?: any) => {
      if (settled) return;
      settled = true;
      cleanup();
      if (error === undefined) resolve(value);
      else reject(error);
    };
    const onMessage = (raw: WebSocket.RawData) => {
      try {
        const value = JSON.parse(raw.toString());
        if (value?.type === "error" || value?.type === "relay-error") {
          const code = typeof value.code === "string" ? value.code : "NODE_AGENT_CLOUD_RELAY_ATTACH_REJECTED";
          const message = typeof value.message === "string" ? value.message : "The relay rejected the node channel attach.";
          finish(relayError(code, message));
          return;
        }
        if (predicate(value)) {
          finish(undefined, value);
        }
      } catch (error) {
        finish(error);
      }
    };
    const onClose = (code: number, reason: Buffer) => finish(relayError("NODE_AGENT_CLOUD_RELAY_SOCKET_CLOSED", socketCloseMessage(code, reason)));
    const onError = (error: Error) => finish(error);
    const onAbort = () => finish(options.signal.reason instanceof Error ? options.signal.reason : relayError("NODE_AGENT_CLOUD_RELAY_ATTEMPT_ABORTED"));
    socket.on("message", onMessage);
    socket.once("close", onClose);
    socket.once("error", onError);
    options.signal.addEventListener("abort", onAbort, { once: true });
    if (options.signal.aborted) onAbort();
  });
}

/**
 * The Relay clears frames queued before the Control Plane attaches as soon as
 * the node detaches. Give the peer a bounded moment to read the signed trust
 * outcome and close first, then close locally if it never arrives.
 */
function waitForPeerSettlement(socket: WebSocket, signal: AbortSignal, timeoutMs: number) {
  return new Promise<void>((resolve) => {
    if (socket.readyState >= WebSocket.CLOSING) {
      resolve();
      return;
    }
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.off("close", finish);
      socket.off("error", finish);
      signal.removeEventListener("abort", finish);
      resolve();
    };
    const timer = setTimeout(finish, timeoutMs);
    timer.unref?.();
    socket.once("close", finish);
    socket.once("error", finish);
    signal.addEventListener("abort", finish, { once: true });
  });
}

function relayError(code: string, message = "Cloud relay channel is unavailable.") {
  return Object.assign(new Error(message), { code, retryable: true });
}

/** Poll failures back off aggressively; a Coordinator or proxy 429 is never retried at channel cadence. */
export function cloudRelayPollRetryDelayMs(attempt: number, error: unknown, random: () => number = Math.random) {
  const normalizedAttempt = Math.max(1, Math.floor(attempt));
  const exponential = Math.min(POLL_RETRY_MAX_MS, POLL_RETRY_BASE_MS * (2 ** Math.min(5, normalizedAttempt - 1)));
  const jittered = Math.round(exponential * (0.75 + random() * 0.5));
  const retryAfter = Number((error as { retryAfterMs?: unknown } | null)?.retryAfterMs);
  const serverDelay = Number.isFinite(retryAfter) && retryAfter > 0 ? Math.min(POLL_RETRY_AFTER_MAX_MS, retryAfter) : 0;
  return Math.max(jittered, serverDelay);
}

function credentialRejected(error: unknown) {
  const record = error as { code?: unknown; statusCode?: unknown } | undefined;
  const code = typeof record?.code === "string" ? record.code : "";
  if (code === "NODE_RELAY_CREDENTIAL_INVALID" || code === "NODE_RELAY_CREDENTIAL_EXPIRED" ||
      code === "NODE_RELAY_NOT_FOUND" || code === "NODE_RELAY_NOT_ACTIVE") return true;
  return record?.statusCode === 401;
}

/**
 * Owns the node end of the account relay: redemption and credential lifecycle,
 * authoritative allocation snapshots, one independent channel per claiming
 * Control Plane, and the pairing each first claim pins. Nothing here touches
 * local instances or the existing direct/reverse connections.
 */
export class NodeAgentCloudRelayClient {
  private readonly options: NodeAgentCloudRelayClientOptions;
  private readonly channels = new Map<string, ChannelEntry>();
  private readonly discoveryResolvers = new Map<string, Promise<CloudEndpointResolver | undefined>>();
  private readonly refreshControlPlaneIds = new Set<string>();
  private readonly failedControlPlaneIds = new Set<string>();
  private readonly control: NodeRelayControlConnection;
  private pollTimer?: ReturnType<typeof setTimeout>;
  private pollDueAt?: number;
  private polling = false;
  private pollAgain = false;
  private pollRetryAttempt = 0;
  private stopped = true;
  private attemptSequence = 0;
  private readonly adaptiveSelectionUnsupported = new Set<string>();
  private lastError?: NodeAgentCloudRelayStoredError;

  constructor(options: NodeAgentCloudRelayClientOptions) {
    this.options = options;
    this.control = new NodeRelayControlConnection({
      resolveTarget: async () => {
        const binding = this.binding();
        if (!binding || binding.status !== "active") return undefined;
        const cloud = await this.boundCloudClient(binding);
        return { origin: cloud.origin, credential: binding.credential, nodeId: this.options.nodeId };
      },
      onSnapshotRequired: () => this.schedulePoll(0),
      onCredentialRejected: (error) => this.markRebindRequired(error),
      onOriginFailure: (origin, error) => this.reportControlOriginFailure(origin, error),
      ...(options.controlWebSocket === undefined ? {} : { webSocket: options.controlWebSocket }),
      now: () => this.now(),
      ...(options.random ? { random: options.random } : {}),
      log: options.host.log,
    });
  }

  start() {
    this.stopped = false;
    if (this.binding()?.status === "active") this.control.start();
  }

  stop() {
    this.stopped = true;
    this.clearPoll();
    this.control.stop();
    this.closeAllChannels("node-agent-stopped");
  }

  binding() {
    return this.options.identity.cloudRelayBinding();
  }

  private validatePinnedOrigin(origin: string) {
    const discovery = this.options.cloudDiscovery;
    const parsed = new URL(origin);
    if (discovery && parsed.protocol === "https:" && !discovery.allowedHostSuffixes.some(suffix => hostMatchesSuffix(parsed.hostname, suffix))) {
      throw cloudOriginError("NODE_AGENT_CLOUD_RELAY_ORIGIN_UNTRUSTED", "Cloud relay origin must belong to the configured cloud environment.");
    }
  }

  prepareInstallClaim(target: { origin?: string; installId?: string }) {
    return this.options.identity.prepareCloudInstallClaim(target, origin => this.validatePinnedOrigin(origin));
  }

  assertNodeManager(keyId?: string, local?: boolean) {
    if (local) return;
    const authority = keyId && this.options.identity.resolveControlPlaneAuthority(keyId);
    if (authority && !this.binding()?.pairedControlPlaneIds.includes(authority.controlPlaneId)) return;
    throw Object.assign(new Error("An independent node management connection is required."), { statusCode: 403, code: "NODE_AGENT_CLOUD_RELAY_MANAGER_REQUIRED" });
  }

  async accountStatus(): Promise<NodeAgentCloudRelayStatus> {
    const current = this.binding();
    if (!current || current.status !== "active" || Date.parse(current.credentialExpiresAt) <= this.now()) return this.status();
    try {
      const hint = await (await this.boundCloudClient(current)).accountHint(current.credential);
      const status = this.status();
      if (!status.rebindRequired && this.binding()?.relayPublicKey === current.relayPublicKey) return { ...status, ...hint };
    } catch (error) {
      this.options.host.log.debug?.({ code: (error as { code?: string }).code }, "node cloud account hint unavailable");
    }
    return this.status();
  }

  private changingBinding = false;

  private async changeBinding<Result>(change: () => Promise<Result>) {
    if (this.changingBinding) throw Object.assign(new Error("A cloud binding change is in progress."), { statusCode: 409, code: "NODE_AGENT_CLOUD_RELAY_BUSY" });
    this.changingBinding = true;
    try { return await change(); } finally { this.changingBinding = false; }
  }

  bind(input: { cloudOrigin?: string; bindingToken: string; displayName?: string; expectedNodeHandle?: string; targetAccountId?: string }) {
    return this.changeBinding(() => this.bindAccount(input));
  }

  private async bindAccount(input: { cloudOrigin?: string; bindingToken: string; displayName?: string; expectedNodeHandle?: string; targetAccountId?: string }) {
    const current = this.binding();
    if (input.expectedNodeHandle && input.expectedNodeHandle !== current?.nodeHandle) {
      throw Object.assign(new Error("The node binding changed before confirmation."), { statusCode: 409, code: "CLOUD_NODE_BINDING_CHANGED" });
    }
    if (current?.status === "active" && !input.expectedNodeHandle) {
      throw Object.assign(new Error("This node is already bound to a cloud account."), { statusCode: 409, code: "NODE_AGENT_CLOUD_RELAY_ALREADY_BOUND" });
    }
    const explicitOrigin = input.cloudOrigin?.trim();
    const discovery = this.options.cloudDiscovery;
    const requestedOrigin = explicitOrigin || discovery?.fallbackOrigin;
    if (!requestedOrigin) {
      throw Object.assign(new Error("Cloud relay origin is required when the build has no cloud discovery record."), {
        statusCode: 400,
        code: "NODE_AGENT_CLOUD_RELAY_ORIGIN_REQUIRED",
      });
    }
    const cloudOrigin = resolveCloudOrigin(requestedOrigin);
    if (explicitOrigin) this.validatePinnedOrigin(cloudOrigin);
    // An explicit command-line origin is a pin, not a discovery fallback. The
    // npm package ships the production discovery record, so consulting it here
    // would silently redirect a staging --cloud-origin to production.
    const resolver = explicitOrigin ? undefined : await this.discoveryResolver(cloudOrigin);
    const cloud = await this.cloudClient(cloudOrigin, !explicitOrigin);
    const relayKeys = generateRelayKeyPair();
    // Redemption is the only step that can fail before anything local changes:
    // an invalid, expired or replayed token leaves the node exactly as it was.
    const redeemed = await cloud.redeem({
      bindingToken: input.bindingToken,
      nodeId: this.options.nodeId,
      publicKey: relayKeys.publicKey,
      ...(input.displayName ? { displayName: input.displayName } : {}),
    });
    const redeemedOrigin = new URL(redeemed.serviceOrigin).origin;
    const serviceOriginTrusted = resolver ? resolver.isTrustedOrigin(redeemedOrigin) : redeemedOrigin === cloudOrigin;
    if (!serviceOriginTrusted) {
      throw Object.assign(new Error("The cloud returned a different service origin than the one the command pinned."), {
        statusCode: 400,
        code: "NODE_AGENT_CLOUD_RELAY_ORIGIN_MISMATCH",
      });
    }
    if (!redeemed.serviceSigningKey) {
      throw Object.assign(new Error("The cloud did not return the signing key needed to verify claim grants."), {
        statusCode: 400,
        code: "NODE_AGENT_CLOUD_RELAY_TRUST_ANCHOR_MISSING",
      });
    }
    const previous = this.binding();
    if (previous?.relayPublicKey !== current?.relayPublicKey || (input.targetAccountId && input.targetAccountId !== redeemed.accountId)
      || (previous && !input.expectedNodeHandle && previous.accountId !== redeemed.accountId)) {
      await cloud.unbind(redeemed.credential).catch(() => undefined);
      throw Object.assign(new Error("The node binding or destination account changed."), { statusCode: 409, code: "CLOUD_NODE_BINDING_CHANGED" });
    }
    const timestamp = new Date(this.now()).toISOString();
    const retained = previous?.nodeHandle === redeemed.nodeHandle && previous.accountId === redeemed.accountId && previous.serviceOrigin === redeemedOrigin;
    try {
      this.options.identity.replaceCloudRelayBinding({
        status: "active",
        nodeHandle: redeemed.nodeHandle,
        accountId: redeemed.accountId,
        cloudOrigin,
        cloudOriginMode: explicitOrigin ? "pinned" : "discovered",
        serviceOrigin: redeemedOrigin,
        credential: redeemed.credential,
        credentialExpiresAt: redeemed.credentialExpiresAt,
        serviceSigningKey: redeemed.serviceSigningKey,
        relayPublicKey: relayKeys.publicKey,
        relayPrivateKey: relayKeys.privateKey,
        pairedControlPlaneIds: retained ? previous.pairedControlPlaneIds : [],
        boundAt: timestamp,
      });
    } catch (error) {
      await cloud.unbind(redeemed.credential).catch(() => undefined);
      throw error;
    }
    if (previous) {
      this.clearPoll();
      this.control.stop();
      this.closeAllChannels("binding-replaced");
    }
    this.lastError = undefined;
    this.stopped = false;
    this.control.restart();
    if (previous && !retained && previous.status === "active") {
      await this.revokeRegistration(previous);
    }
    return this.status();
  }

  private async revokeRegistration(binding: NodeAgentCloudRelayBinding) {
    let cloudUnbind: "confirmed" | "unavailable" = "unavailable";
    try {
      await (await this.boundCloudClient(binding)).unbind(binding.credential);
      cloudUnbind = "confirmed";
    } catch (error) {
      this.options.host.log.warn({
        nodeId: this.options.nodeId,
        code: (error as { code?: unknown })?.code,
      }, "node agent cloud relay unbind could not be confirmed with the cloud");
    }
    return cloudUnbind;
  }

  unbind() {
    return this.changeBinding(() => this.unbindAccount());
  }

  private async unbindAccount() {
    const binding = this.binding();
    if (!binding) return { unbound: false, cloudUnbind: "not-bound" as const };
    const cloudUnbind = await this.revokeRegistration(binding);
    this.closeAllChannels("unbound");
    this.control.stop();
    this.clearPoll();
    this.options.identity.clearCloudRelayPairings();
    this.options.identity.clearCloudRelayBinding();
    this.lastError = undefined;
    return { unbound: true, nodeHandle: binding.nodeHandle, cloudUnbind };
  }

  status(): NodeAgentCloudRelayStatus {
    const binding = this.binding();
    const channels = [...this.channels.values()]
      .sort((left, right) => left.controlPlaneId.localeCompare(right.controlPlaneId))
      .map((entry) => ({
        controlPlaneId: entry.controlPlaneId,
        status: entry.status,
        ...(entry.connectedAt ? { connectedAt: entry.connectedAt } : {}),
        ...(entry.lastDisconnectedAt ? { lastDisconnectedAt: entry.lastDisconnectedAt } : {}),
        ...(entry.nextRetryAt ? { nextRetryAt: entry.nextRetryAt } : {}),
        ...(entry.error ? { error: entry.error } : {}),
      }));
    const lastError = this.lastError ?? binding?.lastError;
    return {
      bound: Boolean(binding),
      ...(binding?.status === "rebind-required" ? { rebindRequired: true } : {}),
      ...(binding?.nodeHandle ? { nodeHandle: binding.nodeHandle } : {}),
      ...(binding?.accountId ? { accountId: binding.accountId } : {}),
      ...(binding?.cloudOrigin ? { cloudOrigin: binding.cloudOrigin } : {}),
      ...(binding?.boundAt ? { boundAt: binding.boundAt } : {}),
      ...(binding?.credentialExpiresAt ? { credentialExpiresAt: binding.credentialExpiresAt } : {}),
      channels,
      ...(lastError ? { lastError } : {}),
    };
  }

  /** Forces one reconciliation; used by tests and by channel failure recovery. */
  pollNow() {
    this.schedulePoll(0);
  }

  controlPlaneTrustChanged(revoked?: NodeAgentCloudControlPlanePin) {
    if (revoked) {
      for (const entry of this.channels.values()) {
        if (entry.activePinId !== revoked.id && entry.activeContextKey !== controlPlaneTrustContextKeyFromPin(revoked)) continue;
        entry.activePinId = undefined;
        entry.activeContextKey = undefined;
        entry.status = "reconnecting";
        entry.error = "The local Control Plane trust was revoked.";
        entry.lastDisconnectedAt = new Date(this.now()).toISOString();
        this.releaseChannel(entry, "control-plane-trust-revoked");
        this.refreshControlPlaneIds.add(entry.controlPlaneId);
      }
    }
    this.schedulePoll(0);
  }

  controlPlaneTrustRetried(request: NodeAgentCloudControlPlaneTrustRequest) {
    const key = controlPlaneTrustContextKeyFromRequest(request);
    for (const entry of this.channels.values()) {
      if (entry.suppressedContextKey === key) entry.suppressedContextKey = undefined;
    }
    this.refreshControlPlaneIds.add(request.controlPlaneId);
    this.schedulePoll(0);
  }

  private async cloudClient(cloudOrigin: string, useDiscovery = true) {
    const resolver = useDiscovery ? await this.discoveryResolver(cloudOrigin) : undefined;
    return new NodeRelayCloudClient({
      cloudOrigin: resolver ? () => resolver.activeOrigin : cloudOrigin,
      ...(this.options.fetchImpl ? { fetchImpl: this.options.fetchImpl } : {}),
      ...(resolver ? {
        onOriginSuccess: (origin: string) => resolver.markSuccess(origin),
        onOriginFailure: (origin: string, error: unknown) => this.markCloudOriginFailure(resolver, origin, error),
      } : {}),
    });
  }

  private boundCloudClient(binding: NodeAgentCloudRelayBinding) {
    return this.cloudClient(binding.cloudOrigin, binding.cloudOriginMode === "discovered");
  }

  private reportControlOriginFailure(origin: string, error: Error) {
    let binding: NodeAgentCloudRelayBinding | undefined;
    try {
      binding = this.binding();
    } catch {
      return;
    }
    if (!binding || binding.cloudOriginMode !== "discovered") return;
    void this.discoveryResolver(binding.cloudOrigin).then((resolver) => {
      if (resolver) this.markCloudOriginFailure(resolver, origin, error);
    }).catch(() => {});
  }

  private markCloudOriginFailure(resolver: CloudEndpointResolver, origin: string, error: unknown) {
    const previousOrigin = resolver.activeOrigin;
    resolver.markFailure(origin);
    const nextOrigin = resolver.activeOrigin;
    if (nextOrigin === previousOrigin) return;
    this.options.host.log.warn({
      nodeId: this.options.nodeId,
      origin,
      nextOrigin,
      error: error instanceof Error ? error.message : String(error),
    }, "node agent cloud origin failed over");
  }

  private discoveryResolver(cloudOrigin: string) {
    const canonicalOrigin = new URL(cloudOrigin).origin;
    const existing = this.discoveryResolvers.get(canonicalOrigin);
    if (existing) return existing;
    const pending = (async () => {
      const discovery = this.options.cloudDiscovery;
      if (!discovery) return undefined;
      const parsed = new URL(canonicalOrigin);
      if (parsed.protocol !== "https:") return undefined;
      if (!discovery.allowedHostSuffixes.some((suffix) => hostMatchesSuffix(parsed.hostname, suffix))) return undefined;
      const resolver = new CloudEndpointResolver({
        config: { ...discovery, fallbackOrigin: canonicalOrigin },
        fallbackOrigin: canonicalOrigin,
        ...(this.options.fetchImpl ? { fetchImpl: this.options.fetchImpl } : {}),
        ...(this.options.discoveryCachePath ? { cachePath: this.options.discoveryCachePath } : {}),
        now: () => this.now(),
      });
      await resolver.initializeForFirstRequest();
      return resolver;
    })();
    this.discoveryResolvers.set(canonicalOrigin, pending);
    return pending;
  }

  private now() {
    return this.options.now ? this.options.now() : Date.now();
  }

  private clearPoll() {
    if (this.pollTimer) clearTimeout(this.pollTimer);
    this.pollTimer = undefined;
    this.pollDueAt = undefined;
  }

  private recordLease(entry: ChannelEntry, allocation: NodeRelayNodeAllocation, grant: NodeRelayClaimGrant) {
    entry.expiresAt = allocation.expiresAt;
    const issuedAt = Date.parse(grant.issuedAt);
    const expiresAt = Date.parse(grant.expiresAt);
    entry.leaseDurationMs = Number.isFinite(issuedAt) && Number.isFinite(expiresAt) && expiresAt > issuedAt ? expiresAt - issuedAt : undefined;
    entry.leaseReceivedAt = this.now();
  }

  private schedulePoll(delayMs: number) {
    if (this.stopped) return;
    const due = this.now() + Math.max(0, delayMs);
    if (this.pollTimer && this.pollDueAt !== undefined && this.pollDueAt <= due) return;
    if (this.pollTimer) clearTimeout(this.pollTimer);
    this.pollDueAt = due;
    this.pollTimer = setTimeout(() => {
      this.pollTimer = undefined;
      this.pollDueAt = undefined;
      void this.poll().catch(() => {});
    }, Math.max(0, delayMs));
    this.pollTimer.unref?.();
  }

  private async poll() {
    let binding: NodeAgentCloudRelayBinding | undefined;
    try {
      binding = this.binding();
    } catch {
      // The identity store can already be closed while a poll was in flight.
      return;
    }
    if (!binding || this.stopped || binding.status !== "active") return;
    if (this.polling) {
      this.pollAgain = true;
      return;
    }
    this.polling = true;
    try {
      await this.renewCredentialIfDue(binding);
      if (this.stopped) return;
      const current = this.binding();
      if (!current || current.relayPublicKey !== binding.relayPublicKey || current.status !== "active") return;
      const refreshControlPlaneIds = [...this.refreshControlPlaneIds];
      const failedControlPlaneIds = [...this.failedControlPlaneIds];
      const allocations = await this.reconnectAllocations(current, refreshControlPlaneIds, failedControlPlaneIds);
      if (this.stopped || this.binding()?.relayPublicKey !== current.relayPublicKey) return;
      for (const controlPlaneId of failedControlPlaneIds) this.failedControlPlaneIds.delete(controlPlaneId);
      if (this.applyAllocations(current, allocations)) {
        this.lastError = undefined;
        this.pollRetryAttempt = 0;
      }
      this.scheduleMaintenance(current);
    } catch (error) {
      if (this.stopped) return;
      const failed = this.binding();
      if (failed?.relayPublicKey !== binding.relayPublicKey) return;
      if (credentialRejected(error)) {
        this.markRebindRequired(error);
        return;
      }
      this.lastError = {
        code: (error as { code?: unknown })?.code !== undefined ? String((error as { code?: unknown }).code) : "NODE_AGENT_CLOUD_RELAY_POLL_FAILED",
        message: error instanceof Error ? error.message : String(error),
        at: new Date(this.now()).toISOString(),
        retryable: true,
      };
      if (failed?.status === "active") {
        this.pollRetryAttempt += 1;
        this.schedulePoll(cloudRelayPollRetryDelayMs(this.pollRetryAttempt, error, this.options.random));
      }
    } finally {
      this.polling = false;
      if (this.pollAgain) {
        this.pollAgain = false;
        this.schedulePoll(0);
      }
    }
  }

  private async reconnectAllocations(binding: NodeAgentCloudRelayBinding, refreshControlPlaneIds: string[], failedControlPlaneIds: string[] = []) {
    const cloud = await this.boundCloudClient(binding);
    const request = {
      nodeId: this.options.nodeId,
      ...(refreshControlPlaneIds.length ? { refreshControlPlaneIds } : {}),
    };
    if (!refreshControlPlaneIds.length || this.adaptiveSelectionUnsupported.has(binding.serviceOrigin)) {
      return cloud.allocations(binding.credential, { ...request, failedControlPlaneIds });
    }
    try {
      const targets = await cloud.probeTargets(binding.credential, { nodeId: this.options.nodeId, controlPlaneIds: refreshControlPlaneIds });
      if (!targets.length) return cloud.allocations(binding.credential, { ...request, failedControlPlaneIds });
      const probe = await probeNodeRelayTargets({
        targets,
        serviceOrigin: binding.serviceOrigin,
        fetchImpl: this.options.relayProbeFetch ?? fetch,
        now: () => this.now(),
      });
      return await cloud.allocationsV2(binding.credential, {
        ...request,
        failedControlPlaneIds,
        probeEvidence: { measurements: probe.measurements },
      });
    } catch (error) {
      if (isRateLimitedCloudRelayError(error)) {
        this.options.host.log.warn({
          nodeId: this.options.nodeId,
          code: (error as { code?: unknown })?.code ?? "RATE_LIMITED",
          retryAfterMs: (error as { retryAfterMs?: unknown })?.retryAfterMs,
          reason: "rate-limited",
        }, "node agent cloud relay adaptive selection deferred");
        throw error;
      }
      if ((error as { unsupported?: unknown })?.unsupported === true) this.adaptiveSelectionUnsupported.add(binding.serviceOrigin);
      this.options.host.log.warn({
        nodeId: this.options.nodeId,
        code: (error as { code?: unknown })?.code ?? "NODE_AGENT_CLOUD_RELAY_ADAPTIVE_FALLBACK",
        reason: this.adaptiveSelectionUnsupported.has(binding.serviceOrigin) ? "unsupported" : "request-failed",
      }, "node agent cloud relay adaptive selection fell back to v1");
      return cloud.allocations(binding.credential, { ...request, failedControlPlaneIds });
    }
  }

  /** Lease renewal is a deadline, not a state-sync poll. */
  private scheduleMaintenance(binding: NodeAgentCloudRelayBinding) {
    if (this.stopped) return;
    const now = this.now();
    const delays: number[] = [];
    for (const entry of this.channels.values()) {
      if (entry.status === "failed") continue;
      const duration = entry.leaseDurationMs;
      if (!Number.isFinite(duration) || entry.leaseReceivedAt === undefined) continue;
      const remaining = duration! - (now - entry.leaseReceivedAt);
      const lead = Math.max(60_000, Math.floor(duration! * ALLOCATION_REFRESH_LEAD_RATIO));
      delays.push(Math.max(MIN_MAINTENANCE_DELAY_MS, remaining - lead));
    }
    const credentialExpiresAt = Date.parse(binding.credentialExpiresAt);
    if (Number.isFinite(credentialExpiresAt)) {
      const renewBefore = this.options.credentialRenewBeforeMs ?? DEFAULT_CREDENTIAL_RENEW_BEFORE_MS;
      delays.push(Math.max(MIN_CREDENTIAL_MAINTENANCE_DELAY_MS, credentialExpiresAt - now - renewBefore));
    }
    if (delays.length) this.schedulePoll(Math.min(MAX_MAINTENANCE_DELAY_MS, ...delays));
  }

  private async renewCredentialIfDue(binding: NodeAgentCloudRelayBinding) {
    const renewBefore = this.options.credentialRenewBeforeMs ?? DEFAULT_CREDENTIAL_RENEW_BEFORE_MS;
    if (Date.parse(binding.credentialExpiresAt) - this.now() > renewBefore) return;
    const renewed = await (await this.boundCloudClient(binding)).renew(binding.credential);
    if (this.stopped || this.binding()?.relayPublicKey !== binding.relayPublicKey) return;
    this.options.identity.updateCloudRelayBinding((current) => ({
      ...current,
      credential: renewed.credential,
      credentialExpiresAt: renewed.expiresAt,
    }));
    this.control.restart();
  }

  private markRebindRequired(error: unknown) {
    const record = error as { code?: unknown } | undefined;
    const at = new Date(this.now()).toISOString();
    const stored: NodeAgentCloudRelayStoredError = {
      code: typeof record?.code === "string" ? record.code : "NODE_AGENT_CLOUD_RELAY_REBIND_REQUIRED",
      message: "The node credential was refused; bind the node to an account again.",
      at,
      retryable: false,
    };
    this.clearPoll();
    this.control.stop();
    this.closeAllChannels("credential-refused");
    this.options.identity.markCloudRelayRebindRequired(stored);
    this.lastError = stored;
    this.options.host.log.warn({ nodeId: this.options.nodeId, code: stored.code }, "node agent cloud relay requires rebinding");
  }

  /** Applies one poll result; returns false when any allocation failed verification so the caller keeps the error visible. */
  private applyAllocations(binding: NodeAgentCloudRelayBinding, allocations: NodeRelayNodeAllocation[]) {
    let complete = true;
    const seen = new Set<string>();
    for (const allocation of allocations) {
      let verified: VerifiedAllocation;
      let controlPlaneId: string;
      try {
        controlPlaneId = String(allocation.claimGrant?.controlPlaneId ?? "");
        // An allocation that fails verification still proves the Coordinator
        // continues to list this claim. Keep its diagnostic entry visible until
        // a later authoritative snapshot actually withdraws it.
        if (controlPlaneId) seen.add(controlPlaneId);
        verified = this.verifyAllocation(binding, allocation);
      } catch (error) {
        complete = false;
        this.recordAllocationError(controlPlaneId, error);
        continue;
      }
      seen.add(verified.grant.controlPlaneId);
      const entry = this.ensureEntry(verified.grant.controlPlaneId);
      const trustContextKey = controlPlaneTrustContextKey(controlPlaneTrustContext(binding, verified.grant, this.options.nodeId));
      const trustRetry = verified.grant.trustRetry === true;
      if (entry.suppressedContextKey === trustContextKey && !trustRetry) {
        this.recordLease(entry, allocation, verified.grant);
        continue;
      }
      entry.suppressedContextKey = undefined;
      // A refresh is complete only when the Coordinator actually issues a new
      // allocation id. Reusing the old id would replay an attach capability
      // that the Relay has already consumed.
      if (this.refreshControlPlaneIds.has(verified.grant.controlPlaneId) && entry.allocationId === allocation.allocationId) {
        complete = false;
        entry.status = "failed";
        entry.error ??= "The Coordinator reused a consumed cloud relay allocation after a refresh request.";
        this.scheduleEntryRetry(entry);
        continue;
      }
      this.refreshControlPlaneIds.delete(verified.grant.controlPlaneId);
      const live = entry.status === "connected" || Boolean(entry.attempt);
      if (live && entry.allocationId === allocation.allocationId) {
        this.recordLease(entry, allocation, verified.grant);
        continue;
      }
      this.releaseChannel(entry, "allocation-superseded");
      entry.allocationId = allocation.allocationId;
      this.recordLease(entry, allocation, verified.grant);
      void this.openEntry(entry, verified);
    }
    for (const [controlPlaneId, entry] of [...this.channels]) {
      if (seen.has(controlPlaneId)) continue;
      // The allocation list is authoritative: once the Coordinator withdraws a
      // claim the live channel must go too, not just the reconnect attempt.
      entry.error ??= "The cloud withdrew this Control Plane's allocation.";
      this.releaseChannel(entry, "allocation-withdrawn");
      this.channels.delete(controlPlaneId);
    }
    this.withdrawMissingTrustRequests(binding, allocations);
    return complete;
  }

  /**
   * A pending trust request only makes sense while the Coordinator still lists
   * the claim. Drop it as soon as the authoritative snapshot removes the claim
   * instead of leaving the approval prompt until its 24 hour TTL.
   */
  private withdrawMissingTrustRequests(binding: NodeAgentCloudRelayBinding, allocations: NodeRelayNodeAllocation[]) {
    const active = new Set(allocations.map((allocation) => String(allocation.claimGrant?.controlPlaneId ?? "")).filter(Boolean));
    const withdrawn = new Set<string>();
    for (const request of this.options.identity.listCloudControlPlaneTrust().requests) {
      if (request.status !== "pending" || request.nodeHandle !== binding.nodeHandle || active.has(request.controlPlaneId) || withdrawn.has(request.controlPlaneId)) continue;
      withdrawn.add(request.controlPlaneId);
      try {
        const expired = this.options.identity.withdrawCloudControlPlaneTrustRequests(request.controlPlaneId, "claim-withdrawn");
        for (const withdrawnRequest of expired) this.publishTrustRequestChanged(withdrawnRequest);
      } catch {
        // A failed local trust cleanup must not block the relay snapshot.
      }
    }
  }

  private verifyAllocation(binding: NodeAgentCloudRelayBinding, allocation: NodeRelayNodeAllocation): VerifiedAllocation {
    if (!binding.serviceSigningKey) throw relayError("NODE_AGENT_CLOUD_RELAY_TRUST_ANCHOR_MISSING");
    const grant = verifyNodeRelayClaimGrant({ grant: allocation.claimGrant, trust: binding.serviceSigningKey });
    const attach = allocation.nodeAttach;
    const accessMode = grant.accessMode ?? "owner";
    const ownerAccountId = grant.ownerAccountId ?? grant.accountId;
    const authorityValid = accessMode === "shared"
      ? ownerAccountId === binding.accountId && grant.accountId !== ownerAccountId && Boolean(grant.shareGrantId) && Boolean(grant.shareRevision) && grant.shareRole === "use"
      : ownerAccountId === binding.accountId && grant.accountId === ownerAccountId && grant.shareGrantId === undefined && grant.shareRevision === undefined && grant.shareRole === undefined;
    const attachAuthorityMatches = attach.accountId === grant.accountId
      && sameOptional(attach.ownerAccountId, grant.ownerAccountId)
      && sameOptional(attach.accessMode, grant.accessMode)
      && sameOptional(attach.shareGrantId, grant.shareGrantId)
      && sameOptional(attach.shareRevision, grant.shareRevision)
      && sameOptional(attach.shareRole, grant.shareRole);
    if (grant.allocationId !== allocation.allocationId || grant.relayId !== allocation.relayId || grant.relayUrl !== allocation.relayUrl ||
        grant.nodeHandle !== binding.nodeHandle || !authorityValid || !attachAuthorityMatches || !grant.controlPlanePublicKey ||
        attach.channelKind !== "node" || attach.role !== "node-agent" || attach.allocationId !== allocation.allocationId ||
        attach.relayId !== grant.relayId || attach.controlPlaneId !== grant.controlPlaneId || attach.nodeHandle !== grant.nodeHandle ||
        attach.bindingId !== grant.bindingId || attach.bindingRevision !== grant.bindingRevision || attach.expiresAt !== grant.expiresAt) {
      throw relayError("NODE_AGENT_CLOUD_RELAY_ALLOCATION_MISMATCH");
    }
    if (!trustedNodeRelayUrl(allocation.relayUrl, binding.serviceOrigin)) throw relayError("NODE_AGENT_CLOUD_RELAY_UNTRUSTED_RELAY");
    return { allocation, grant };
  }

  private ensureEntry(controlPlaneId: string) {
    const existing = this.channels.get(controlPlaneId);
    if (existing) return existing;
    const entry: ChannelEntry = { controlPlaneId, status: "connecting", retry: new EventConnectionRetryTimer(this.options.random) };
    this.channels.set(controlPlaneId, entry);
    return entry;
  }

  private recordAllocationError(controlPlaneId: string, error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    const code = (error as { code?: unknown })?.code !== undefined ? String((error as { code?: unknown }).code) : "NODE_AGENT_CLOUD_RELAY_ALLOCATION_INVALID";
    if (!controlPlaneId) {
      this.lastError = { code, message, at: new Date(this.now()).toISOString(), retryable: true };
      this.pollRetryAttempt += 1;
      this.schedulePoll(cloudRelayPollRetryDelayMs(this.pollRetryAttempt, error, this.options.random));
      return;
    }
    const entry = this.ensureEntry(controlPlaneId);
    entry.status = "failed";
    entry.expiresAt = undefined;
    entry.error = message;
    this.lastError = { code, message, at: new Date(this.now()).toISOString(), retryable: true };
    this.scheduleEntryRetry(entry);
  }

  private async openEntry(entry: ChannelEntry, verified: VerifiedAllocation) {
    const binding = this.binding();
    if (this.stopped || !binding || binding.status !== "active") return;
    if (entry.attempt?.allocationId === verified.allocation.allocationId) return;
    if (entry.attempt) this.abortAttempt(entry, entry.attempt, "allocation-superseded");
    const attempt: ChannelAttempt = {
      id: ++this.attemptSequence,
      allocationId: verified.allocation.allocationId,
      phase: "dialing",
      startedAt: this.now(),
      controller: new AbortController(),
    };
    entry.attempt = attempt;
    entry.status = entry.connectedAt ? "reconnecting" : "connecting";
    entry.error = undefined;
    entry.nextRetryAt = undefined;
    const Socket = this.options.webSocket ?? WebSocket;
    const socket = new Socket(verified.allocation.relayUrl, { followRedirects: false, handshakeTimeout: 10_000, perMessageDeflate: false });
    attempt.socket = socket;
    entry.socket = socket;
    socket.on("error", (error) => this.log("debug", {
      nodeId: this.options.nodeId,
      controlPlaneId: entry.controlPlaneId,
      allocationId: attempt.allocationId,
      attemptId: attempt.id,
      phase: attempt.phase,
      error: error.message,
    }, "node agent cloud relay socket error"));
    this.log("info", {
      nodeId: this.options.nodeId,
      controlPlaneId: entry.controlPlaneId,
      allocationId: attempt.allocationId,
      attemptId: attempt.id,
      relayUrl: verified.allocation.relayUrl,
    }, "node agent cloud relay connecting");
    try {
      await socketOpen(socket, attempt.controller.signal);
      this.assertCurrentAttempt(entry, attempt);
      attempt.phase = "attaching";
      this.log("debug", {
        nodeId: this.options.nodeId,
        controlPlaneId: entry.controlPlaneId,
        allocationId: attempt.allocationId,
        attemptId: attempt.id,
      }, "node agent cloud relay websocket opened");
      socket.send(JSON.stringify({ type: "attach", capability: verified.allocation.nodeAttach }));
      this.log("debug", {
        nodeId: this.options.nodeId,
        controlPlaneId: entry.controlPlaneId,
        allocationId: attempt.allocationId,
        attemptId: attempt.id,
      }, "node agent cloud relay attach sent");
      const attachTimeoutMs = this.options.attachTimeoutMs ?? DEFAULT_ATTACH_TIMEOUT_MS;
      const attached = await socketMessage(socket, (value) => value?.type === "attached", {
        signal: attempt.controller.signal,
        timeoutMs: attachTimeoutMs,
        timeoutCode: "NODE_AGENT_CLOUD_RELAY_ATTACH_TIMEOUT",
        timeoutMessage: `Cloud relay attach timed out after ${attachTimeoutMs}ms.`,
      });
      this.assertCurrentAttempt(entry, attempt);
      if (attached.allocationId !== undefined && String(attached.allocationId) !== attempt.allocationId) {
        throw relayError("NODE_AGENT_CLOUD_RELAY_ATTACH_MISMATCH", "The relay attached the node to an unexpected allocation.");
      }
      this.log("info", {
        nodeId: this.options.nodeId,
        controlPlaneId: entry.controlPlaneId,
        allocationId: attempt.allocationId,
        attemptId: attempt.id,
      }, "node agent cloud relay attach accepted");
      attempt.phase = "trust-checking";
      const grant = verified.grant;
      const trustContext = controlPlaneTrustContext(binding, grant, this.options.nodeId);
      const trustContextKey = controlPlaneTrustContextKey(trustContext);
      let trustObservation = this.options.identity.observeCloudControlPlaneTrust(trustContext);
      const trustRetry = grant.trustRetry === true;
      if (trustRetry) {
        if (trustObservation.kind === "rejected" || trustObservation.kind === "expired") {
          try {
            this.options.identity.retryCloudControlPlaneTrustRequest(trustObservation.request.id, {
              type: "control-plane",
              id: grant.controlPlaneId,
              connectionType: "cloud-relay",
            }, { now: new Date(this.now()).toISOString() });
            trustObservation = this.options.identity.observeCloudControlPlaneTrust(trustContext);
            this.log("info", {
              nodeId: this.options.nodeId,
              controlPlaneId: grant.controlPlaneId,
              allocationId: grant.allocationId,
              requestId: trustObservation.kind === "active" ? undefined : trustObservation.request.id,
            }, "node agent cloud relay trust request reopened");
          } catch (error) {
            this.log("warn", {
              nodeId: this.options.nodeId,
              controlPlaneId: grant.controlPlaneId,
              allocationId: grant.allocationId,
              code: relayErrorCode(error),
            }, "node agent cloud relay trust retry failed");
          }
        }
      }
      this.publishPendingTrustChange(entry, trustObservation);
      if (trustObservation.kind !== "active") {
        const request = trustObservation.request;
        const issuedAt = new Date(this.now()).toISOString();
        const peerSettled = waitForPeerSettlement(
          socket,
          attempt.controller.signal,
          this.options.trustOutcomeSettleMs ?? DEFAULT_TRUST_OUTCOME_SETTLE_MS,
        );
        writeNodeAgentControlPlaneTrustOutcome({
          socket: socket as unknown as NodeRelayFrameSocket,
          node: relayKeySigner(binding),
          outcome: {
            type: "node-agent.control-plane-trust",
            protocolVersion: "2026-10-26.1",
            audience: "task-handoff:node-agent-control-plane-trust",
            allocationId: grant.allocationId,
            relayId: grant.relayId,
            nodeHandle: grant.nodeHandle,
            nodeId: this.options.nodeId,
            nodePublicKey: binding.relayPublicKey,
            nodePublicKeyFingerprint: nodeRelayFingerprint(binding.relayPublicKey),
            controlPlaneId: grant.controlPlaneId,
            controlPlanePublicKeyFingerprint: nodeRelayFingerprint(grant.controlPlanePublicKey),
            bindingId: grant.bindingId,
            bindingRevision: grant.bindingRevision,
            access: {
              accountId: trustContext.accountId,
              ownerAccountId: trustContext.ownerAccountId,
              accessMode: trustContext.accessMode,
              ...(trustContext.shareGrantId ? { shareGrantId: trustContext.shareGrantId } : {}),
              ...(trustContext.shareRole ? { shareRole: trustContext.shareRole } : {}),
              ...(trustContext.shareRevision ? { shareRevision: trustContext.shareRevision } : {}),
            },
            state: trustObservation.kind,
            reason: trustObservation.kind === "pending" ? trustObservation.reason : trustObservation.kind,
            requestId: request.id,
            requestedAt: request.requestedAt,
            ...(trustObservation.kind === "pending" ? { expiresAt: request.expiresAt } : {}),
            issuedAt,
          },
        });
        if (trustObservation.kind === "rejected") entry.suppressedContextKey = trustContextKey;
        // The outcome is already written. Let the Control Plane close after it
        // reads the frame; only close ourselves after that bounded wait.
        await peerSettled;
        try {
          if (socket.readyState < WebSocket.CLOSING) socket.close(4403, `node-agent-control-plane-trust-${trustObservation.kind}`);
        } catch {
          // The Relay may already have closed after forwarding the outcome.
        }
        const error = relayError(
          `NODE_AGENT_CONTROL_PLANE_TRUST_${trustObservation.kind.toUpperCase()}`,
          trustObservation.kind === "pending"
            ? "The Control Plane must be approved locally before this node opens an encrypted channel."
            : "The local node rejected this Control Plane trust request.",
        );
        error.retryable = trustObservation.kind === "pending";
        throw error;
      }
      entry.activePinId = trustObservation.pin.id;
      entry.activeContextKey = trustContextKey;
      entry.suppressedContextKey = undefined;
      entry.pendingTrustSignature = undefined;
      attempt.phase = "handshaking";
      const storedPairing = this.options.identity.cloudRelayPairing(grant.controlPlaneId);
      const handshake = await initiateNodeRelayHandshake({
        socket: socket as unknown as NodeRelayFrameSocket,
        grant: {
          allocationId: grant.allocationId,
          relayId: grant.relayId,
          nodeHandle: grant.nodeHandle,
          controlPlaneId: grant.controlPlaneId,
          accountId: grant.accountId,
          bindingId: grant.bindingId,
          bindingRevision: grant.bindingRevision,
          controlPlanePublicKey: grant.controlPlanePublicKey ?? "",
        },
        node: { ...relayKeySigner(binding), nodeId: this.options.nodeId },
        ...(storedPairing ? { pairing: storedPairing } : {}),
      });
      this.assertCurrentAttempt(entry, attempt);
      let pairing = storedPairing;
      if (handshake.pairing) {
        this.options.identity.saveCloudRelayPairing({ controlPlaneId: grant.controlPlaneId, keyId: handshake.pairing.keyId, secret: handshake.pairing.secret });
        pairing = handshake.pairing;
      }
      if (!pairing) throw relayError("NODE_AGENT_CLOUD_RELAY_PAIRING_MISSING");
      const channel = new NodeRelayNodeChannel({
        nodeId: this.options.nodeId,
        pairing,
        host: this.options.host,
        socket: socket as unknown as NodeRelayFrameSocket,
        key: handshake.key,
        onClosed: (reason) => this.handleChannelClosed(entry, channel, reason),
      });
      entry.channel = channel;
      const supervisor = new WebSocketConnectionSupervisor({
        ping: () => channel.sendPing(),
        onTimeout: (kind) => {
          entry.error = `Cloud relay channel ${kind} timeout.`;
          channel.close(`heartbeat-${kind}`);
        },
        onStable: () => entry.retry.reset(),
      });
      entry.supervisor = supervisor;
      supervisor.start();
      supervisor.opened();
      channel.on("pong", () => supervisor.pong());
      channel.start();
      supervisor.healthy();
      entry.status = "connected";
      entry.connectedAt = new Date(this.now()).toISOString();
      entry.error = undefined;
      entry.retry.reset();
      this.log("info", {
        nodeId: this.options.nodeId,
        controlPlaneId: entry.controlPlaneId,
        allocationId: attempt.allocationId,
        attemptId: attempt.id,
        durationMs: Math.max(0, this.now() - attempt.startedAt),
      }, "node agent cloud relay connected");
    } catch (error) {
      if (!this.attemptCurrent(entry, attempt)) return;
      if (entry.socket === socket) entry.socket = undefined;
      try {
        if (socket.readyState < WebSocket.CLOSING) socket.close(4400, "node-relay-handshake-failed");
      } catch {
        // The socket may already be gone.
      }
      entry.status = "failed";
      entry.lastDisconnectedAt = new Date(this.now()).toISOString();
      entry.error = error instanceof Error ? error.message : String(error);
      this.log("warn", {
        nodeId: this.options.nodeId,
        controlPlaneId: entry.controlPlaneId,
        allocationId: attempt.allocationId,
        attemptId: attempt.id,
        phase: attempt.phase,
        code: relayErrorCode(error),
        error: entry.error,
        durationMs: Math.max(0, this.now() - attempt.startedAt),
      }, "node agent cloud relay connect failed");
      entry.activePinId = undefined;
      entry.activeContextKey = undefined;
      if (attempt.phase === "dialing" || attempt.phase === "attaching") this.failedControlPlaneIds.add(entry.controlPlaneId);
      if ((error as { retryable?: unknown })?.retryable === false) entry.retry.cancel();
      else {
        if (relayErrorCode(error) === "RELAY_ATTACH_REPLAYED") this.schedulePoll(0);
        this.scheduleEntryRetry(entry);
      }
    } finally {
      if (entry.attempt === attempt) entry.attempt = undefined;
    }
  }

  private publishPendingTrustChange(entry: ChannelEntry, observation: NodeAgentCloudControlPlaneTrustObservation) {
    if (observation.kind !== "pending") {
      entry.pendingTrustSignature = undefined;
      return;
    }
    const request = observation.request;
    const signature = `${request.id}:${request.revision}`;
    if (entry.pendingTrustSignature === signature) return;
    entry.pendingTrustSignature = signature;
    this.publishTrustRequestChanged(request);
  }

  private publishTrustRequestChanged(request: NodeAgentCloudControlPlaneTrustRequest) {
    this.options.host.nodeAgentEventForwarder?.publish?.(
      NODE_AGENT_CONTROL_PLANE_TRUST_CHANGED_EVENT_TYPE,
      {
        controlPlaneId: request.controlPlaneId,
        requestId: request.id,
        state: request.status,
      },
      { nodeId: this.options.nodeId },
    );
  }

  private handleChannelClosed(entry: ChannelEntry, channel: NodeRelayNodeChannel, reason: string) {
    if (entry.channel !== channel) return;
    entry.channel = undefined;
    entry.supervisor?.close();
    entry.supervisor = undefined;
    if (entry.socket) {
      try {
        if (entry.socket.readyState < WebSocket.CLOSING) entry.socket.close(1000, reason.slice(0, 120));
      } catch {
        // The socket is already gone.
      }
      entry.socket = undefined;
    }
    entry.status = "reconnecting";
    entry.lastDisconnectedAt = new Date(this.now()).toISOString();
    entry.error = reason;
    this.failedControlPlaneIds.add(entry.controlPlaneId);
    this.scheduleEntryRetry(entry);
  }

  private scheduleEntryRetry(entry: ChannelEntry) {
    if (this.stopped) return;
    // Relay attach capabilities are single-use, so every retry requests a fresh
    // allocation. A Relay failure is reported separately and only by paths that
    // actually failed to dial, attach or lost a live socket.
    this.refreshControlPlaneIds.add(entry.controlPlaneId);
    const scheduled = entry.retry.schedule(() => {
      if (this.stopped) return;
      void this.poll();
    });
    if (scheduled) {
      entry.nextRetryAt = new Date(this.now() + scheduled.delay).toISOString();
    }
  }

  private releaseChannel(entry: ChannelEntry, reason: string) {
    entry.retry.cancel();
    entry.nextRetryAt = undefined;
    if (entry.attempt) this.abortAttempt(entry, entry.attempt, reason);
    const channel = entry.channel;
    entry.channel = undefined;
    entry.supervisor?.close();
    entry.supervisor = undefined;
    const socket = entry.socket;
    entry.socket = undefined;
    if (channel) channel.close(reason);
    else if (socket) {
      try {
        if (socket.readyState < WebSocket.CLOSING) socket.close(1000, reason.slice(0, 120));
      } catch {
        // The socket is already gone.
      }
    }
  }

  private attemptCurrent(entry: ChannelEntry, attempt: ChannelAttempt) {
    return !this.stopped && !attempt.controller.signal.aborted && entry.attempt === attempt && this.channels.get(entry.controlPlaneId) === entry;
  }

  private assertCurrentAttempt(entry: ChannelEntry, attempt: ChannelAttempt) {
    if (!this.attemptCurrent(entry, attempt)) throw relayError("NODE_AGENT_CLOUD_RELAY_ATTEMPT_SUPERSEDED", "The cloud relay connection attempt was superseded.");
  }

  private abortAttempt(entry: ChannelEntry, attempt: ChannelAttempt, reason: string) {
    if (entry.attempt === attempt) entry.attempt = undefined;
    attempt.controller.abort(relayError("NODE_AGENT_CLOUD_RELAY_ATTEMPT_ABORTED", `Cloud relay connection attempt was aborted: ${reason}.`));
    const socket = attempt.socket;
    if (socket) {
      try {
        if (socket.readyState < WebSocket.CLOSING) socket.close(1000, reason.slice(0, 120));
      } catch {
        // The socket may already be gone.
      }
    }
    this.log("debug", {
      nodeId: this.options.nodeId,
      controlPlaneId: entry.controlPlaneId,
      allocationId: attempt.allocationId,
      attemptId: attempt.id,
      phase: attempt.phase,
      reason,
    }, "node agent cloud relay attempt aborted");
  }

  private log(level: "debug" | "info" | "warn", data: Record<string, unknown>, message: string) {
    if (level === "warn") {
      this.options.host.log.warn(data, message);
      return;
    }
    this.options.host.log[level]?.(data, message);
  }

  private closeAllChannels(reason: string) {
    for (const entry of this.channels.values()) this.releaseChannel(entry, reason);
    this.channels.clear();
    this.refreshControlPlaneIds.clear();
    this.failedControlPlaneIds.clear();
  }
}

function isRateLimitedCloudRelayError(error: unknown) {
  const record = error as { code?: unknown; statusCode?: unknown } | null | undefined;
  return record?.statusCode === 429 || record?.code === "RATE_LIMITED";
}

function sameOptional(left: unknown, right: unknown) {
  return left === undefined ? right === undefined : left === right;
}

import crypto from "node:crypto";
import WebSocket from "ws";
import {
  CLOUD_NODE_INSTALL_CAPABILITY,
  CONTROL_PLANE_REGISTRATION_PROTOCOL_VERSION,
  CONTROL_PLANE_REGISTRATION_CHALLENGE_CAPABILITY,
  CONTROL_PLANE_REGISTRATION_PROTOCOL_VERSION_V2,
  CONTROL_PLANE_ACCESS_ROLE_CATALOG_CAPABILITY,
  CONTROL_PLANE_LEASE_RENEWAL_CAPABILITY,
  CONTROL_PLANE_SHARED_ACCESS_CAPABILITY,
  ControlPlaneAccessSettingsViewSchema,
  ControlPlaneRegistrationChallengeSchema,
  ControlPlaneRegistrationRejectedSchema,
  NODE_RELAY_TRUST_RETRY_UNSUPPORTED_NODE_AGENT,
  NODE_RELAY_TRUST_RETRY_UNSUPPORTED_NOT_OBSERVED,
  OutboundConnectionRegistrationResponseSchema,
  RELAY_SESSION_RESUME_CAPABILITY,
  RELAY_SESSION_POLICY_CAPABILITY,
  RESOURCE_SHARING_CAPABILITY_HEADER,
  RESOURCE_SHARING_CLIENT_CAPABILITY,
} from "@task-handoff/cloud-contracts";
import { CloudAuthorityEventConsumer } from "./authority-events.ts";
import { CloudNodeInstallProxy } from "./node-install-proxy.ts";
import { CloudControlConnectionManager, CloudRelayDataConnectionManager } from "./connections.ts";
import { CloudConnectivityLifecycle } from "./lifecycle.ts";
import type { CloudAccountSessionService } from "./account-session.ts";
import { assertCloudOriginMatches, type CloudConnectivityService } from "./service.ts";
import type { ControlPlaneIdentityService } from "../identity/service.ts";
import { CloudRelayConnector, verifyCoordinatorRelayAllocation, verifyCoordinatorRelaySessionGrant, type RelaySessionBridge } from "./relay-connector.ts";
import { CloudNodeRelayConnector } from "./node-relay-connector.ts";
import { CloudNodeRelayChannels, type CloudNodeRelayChannelConnector, type CloudNodeRelayChannelTransport, type CloudNodeRelayChannelsOptions } from "./node-relay-channels.ts";
import type { NodeRelayFrameSocket } from "@task-handoff/runtime-shared/cloud-relay/node-relay-session";
import { RelayLinkProbeLoop } from "./relay-link-probe.ts";
import { RelayTraceRecorder } from "./relay-trace.ts";
import type { CloudEndpointResolver } from "../../../../../shared/cloud-discovery.cjs";
import type { CloudDeviceTrustService } from "../device-trust/service.ts";
import type { TrustedDeviceSessionRegistry } from "../device-trust/trusted-device-sessions.ts";

type CloudRegistration = ReturnType<typeof OutboundConnectionRegistrationResponseSchema.parse>;
type RpcConnection = { request(operation: string, payload?: unknown): Promise<unknown>; close(reason?: string): Promise<void> };
type RegistrationChallenge = ReturnType<typeof ControlPlaneRegistrationChallengeSchema.parse>;
type RegistrationRejection = ReturnType<typeof ControlPlaneRegistrationRejectedSchema.parse>;
type CloudAccountScope = "account:sign-in" | "control-plane:bind" | "control-plane:sign-in-and-bind";
type CreateRequestResult = { requestId: string; scope: string; expiresAt: string; authorizationUrl: string };
const ACCOUNT_REQUEST_SCOPES = ["account:read", "control-plane:manage"];
const DEFAULT_CONTROL_REGISTRATION_TIMEOUT_MS = 15_000;
const DEFAULT_CONTROL_REQUEST_TIMEOUT_MS = 30_000;
const CONTROL_HEARTBEAT_MAX_INTERVAL_MS = 30_000;
const NODE_RELAY_RECONCILE_INTERVAL_MS = 30_000;
const NODE_RELAY_STALE_CLAIM_GRACE_MS = 60_000;
// Check often, but refresh only after the cached access token enters its expiry window. A remote
// revocation therefore surfaces within one access-token lifetime instead of waiting half a day.
const ACCOUNT_RENEWAL_INTERVAL_MS = 60_000;

/** Keep the heartbeat safely inside the lease the Coordinator granted. */
export function controlPlaneHeartbeatIntervalMs(leaseExpiresAt: unknown, now = Date.now()) {
  const remaining = typeof leaseExpiresAt === "string" ? Date.parse(leaseExpiresAt) - now : Number.NaN;
  if (!Number.isFinite(remaining) || remaining <= 0) return CONTROL_HEARTBEAT_MAX_INTERVAL_MS;
  return Math.min(CONTROL_HEARTBEAT_MAX_INTERVAL_MS, Math.max(1_000, Math.floor(remaining / 3)));
}

export class CloudCoordinatorConnector {
  private current?: RpcConnection;
  private readonly options: { identity: ControlPlaneIdentityService; onDisconnected(details?: { closeCode?: number; closeReason?: string; errorCode?: string }): void; onRegistered(registration: CloudRegistration): void; onMessageError?(details: { messageType?: string; eventType?: string; operation?: string; errorCode?: string; errorMessage: string }): void; onRequest(operation: string, payload: unknown): Promise<unknown>; webSocket?: typeof WebSocket; supportsRelaySessionResume?: boolean; registrationTimeoutMs?: number; requestTimeoutMs?: number };

  constructor(options: { identity: ControlPlaneIdentityService; onDisconnected(details?: { closeCode?: number; closeReason?: string; errorCode?: string }): void; onRegistered(registration: CloudRegistration): void; onMessageError?(details: { messageType?: string; eventType?: string; operation?: string; errorCode?: string; errorMessage: string }): void; onRequest(operation: string, payload: unknown): Promise<unknown>; webSocket?: typeof WebSocket; supportsRelaySessionResume?: boolean; registrationTimeoutMs?: number; requestTimeoutMs?: number }) {
    this.options = options;
  }

  async connect(input: Record<string, any>) {
    const identity = this.options.identity.publicIdentity();
    const now = Date.now();
    const capabilities = ["request", "stream", "websocket", CONTROL_PLANE_SHARED_ACCESS_CAPABILITY, CONTROL_PLANE_ACCESS_ROLE_CATALOG_CAPABILITY, CONTROL_PLANE_LEASE_RENEWAL_CAPABILITY, CONTROL_PLANE_REGISTRATION_CHALLENGE_CAPABILITY, CLOUD_NODE_INSTALL_CAPABILITY, ...(this.options.supportsRelaySessionResume ? [RELAY_SESSION_RESUME_CAPABILITY, RELAY_SESSION_POLICY_CAPABILITY] : [])];
    const common = {
      audience: "task-handoff:coordinator-control",
      connectionId: `connection_${crypto.randomUUID().replaceAll("-", "_")}`,
      processInstanceId: input.processInstanceId, reportedControlPlaneId: identity.controlPlaneId,
      ...(input.cloudControlPlaneId ? { expectedControlPlaneId: input.cloudControlPlaneId } : {}),
      publicKey: identity.publicKey, publicKeyFingerprint: identity.fingerprint,
      ...(input.bindingId ? { bindingId: input.bindingId, bindingRevision: input.bindingRevision } : {}),
      scopes: input.scopes,
      epoch: input.epoch, capabilities,
    };
    const legacyPayload = {
      ...common,
      protocolVersion: CONTROL_PLANE_REGISTRATION_PROTOCOL_VERSION,
      issuedAt: new Date(now).toISOString(), expiresAt: new Date(now + 5 * 60_000).toISOString(),
    };
    const socketUrl = new URL("/api/v1/control-plane/connect", input.serviceOrigin);
    socketUrl.protocol = socketUrl.protocol === "https:" ? "wss:" : "ws:";
    const Socket = this.options.webSocket ?? WebSocket;
    const socket = new Socket(socketUrl.href, { followRedirects: false, handshakeTimeout: 10_000 });
    let connection: RpcConnection | undefined;
    return openRpcConnection(socket, {
      registration: {
        initial: { type: "register", registration: { ...legacyPayload, signature: this.options.identity.signCloudOutboundRegistration(legacyPayload) }, backgroundCredential: input.credential },
        challengeResponse: (challenge) => {
          const payload = { ...common, protocolVersion: CONTROL_PLANE_REGISTRATION_PROTOCOL_VERSION_V2, challengeId: challenge.challengeId, nonce: challenge.nonce };
          return { type: "register", registration: { ...payload, signature: this.options.identity.signCloudOutboundRegistrationV2(payload) }, backgroundCredential: input.credential };
        },
      },
      onEvent: event => { if (connection && this.current === connection) return input.onEvent(event); },
      onRegistered: (registration, active) => {
        connection = active;
        this.current = active;
        this.options.onRegistered(registration);
      },
      onMessageError: this.options.onMessageError,
      onRequest: this.options.onRequest,
      registrationTimeoutMs: this.options.registrationTimeoutMs,
      requestTimeoutMs: this.options.requestTimeoutMs,
      onDisconnected: (details) => {
        if (this.current !== connection) return;
        this.current = undefined;
        this.options.onDisconnected(details);
      },
    });
  }

  async request(operation: string, payload?: unknown) {
    if (!this.current) throw runtimeError("CLOUD_CONTROL_CONNECTION_UNAVAILABLE");
    return this.current.request(operation, payload);
  }
}

export class CloudConnectivityBackgroundRuntime {
  readonly nodeInstalls: CloudNodeInstallProxy;
  readonly lifecycle: CloudConnectivityLifecycle;
  readonly dataConnections: CloudRelayDataConnectionManager;
  /** Decoded relay traffic capture; disabled recorder unless the host injects one. */
  readonly relayTrace: RelayTraceRecorder;
  /** Background Control Plane -> Relay RTT measurements, reported as selection hints. */
  readonly relayLinks: RelayLinkProbeLoop;
  private readonly connector: CloudCoordinatorConnector;
  private readonly control: CloudControlConnectionManager;
  private readonly events: CloudAuthorityEventConsumer;
  private timer?: ReturnType<typeof setTimeout>;
  private accountRenewalTimer?: ReturnType<typeof setInterval>;
  private nodeRelayReconcileTimer?: ReturnType<typeof setInterval>;
  private running = false;
  private connecting?: Promise<unknown>;
  private reconciling?: Promise<void>;
  private revoking?: Promise<void>;
  private rotatingCredentials?: Promise<void>;
  private catalogPublishLoop?: Promise<void>;
  private catalogPublishQueued = false;
  private nodeRelayRestore?: Promise<void>;
  private nodeRelayReconciling?: Promise<void>;
  private readonly nodeRelayClaimQueues = new Map<string, Promise<unknown>>();
  private readonly nodeRelayRecoveryTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly nodeRelayRecoveryAttempts = new Map<string, number>();
  private readonly nodeRelayRecoveryInFlight = new Set<string>();
  private readonly nodeRelayRecoveryFailedRelayIds = new Map<string, string>();
  private readonly revokedNodeRelayClaims = new Set<string>();
  private readonly nodeRelayAttaches = new Map<string, Set<Promise<unknown>>>();
  private accessToken?: { value: string; expiresAt: number };
  private readonly nodeRelayChannels?: CloudNodeRelayChannels;
  private readonly onboardingHints = new Map<string, { tokenId?: string; at: string }>();
  private readonly options: CloudRuntimeOptions;
  private readonly clock: () => number;

  constructor(options: CloudRuntimeOptions) {
    this.options = { ...options, fetch: options.fetch ?? globalThis.fetch };
    this.nodeInstalls = new CloudNodeInstallProxy({
      state: options.state,
      request: payload => this.connector.request("node-install", payload),
      approved: nodeHandle => { void this.handleNodeBound({ nodeHandle }); },
    });
    this.clock = options.clock ?? Date.now;
    this.relayTrace = options.relayTrace ?? new RelayTraceRecorder();
    const relayConnector = options.relayConnector ?? (options.relayBridge && options.deviceTrust && options.trustedDeviceSessions
      ? new CloudRelayConnector({
          identity: options.identity,
          bridge: options.relayBridge,
          deviceTrust: options.deviceTrust,
          trustedSessions: options.trustedDeviceSessions,
          webSocket: options.webSocket,
          trace: this.relayTrace,
          resolveCloudOwner: options.resolveCloudOwner,
          onResponseSent: (details) => {
            this.options.logger?.info?.(details, "cloud_relay_response_sent");
          },
          onProtocolError: (details) => {
            this.options.logger?.warn?.({ code: "CLOUD_RELAY_RECEIVE_FAILED", ...details }, "cloud_relay_receive_failed");
          },
          onHandshakeError: (error, context) => {
            const code = errorCode(error);
            this.options.logger?.warn?.({
              code: code ?? "CLOUD_RELAY_HANDSHAKE_FAILED",
              ...(code ? { errorCode: code } : {}),
              errorName: error instanceof Error ? error.name : typeof error,
              errorMessage: boundedErrorMessage(error),
              ...context,
            }, "cloud_relay_handshake_failed");
          },
        })
      : { async connect() { throw runtimeError("CLOUD_RELAY_CONNECTOR_UNAVAILABLE"); } });
    const verifyGrant = options.verifyRelaySessionGrant ?? ((grant) => verifyCoordinatorRelaySessionGrant(grant, options.state));
    const persistResume = Boolean(options.cloudRelaySessionsPath)
      && typeof (relayConnector as { resume?: unknown }).resume === "function";
    this.connector = new CloudCoordinatorConnector({ identity: options.identity, webSocket: options.webSocket, supportsRelaySessionResume: persistResume, onMessageError: (details) => {
      this.options.logger?.warn?.({ code: "CLOUD_CONTROL_MESSAGE_FAILED", ...details }, "cloud_control_message_failed");
    }, onDisconnected: (details) => {
      this.nodeInstalls.registered();
      this.control.disconnected(details);
      this.schedule();
      this.options.logger?.warn?.({ code: "CLOUD_CONTROL_CONNECTION_CLOSED", ...details }, "cloud_control_connection_closed");
    }, onRegistered: (registration) => {
      options.state.setCloudControlPlaneId(registration.controlPlaneId);
      this.nodeInstalls.registered(registration);
      if (options.state.snapshot().status === "active") void this.publishAccessRoleCatalog();
    }, onRequest: (operation, payload) => this.handleRequest(operation, payload) });
    this.dataConnections = new CloudRelayDataConnectionManager({
      verifyAllocation: options.verifyAllocation ?? ((allocation) => verifyCoordinatorRelayAllocation(allocation, options.state)),
      verifyGrant,
      connector: relayConnector,
      ...(persistResume ? { sessionStatePath: options.cloudRelaySessionsPath } : {}),
      logger: options.logger,
      clock: this.clock,
    });
    this.events = new CloudAuthorityEventConsumer({
      state: options.state,
      connections: { stop: (reason) => this.control.stop(reason) },
      dataConnections: this.dataConnections,
      // Revocation and scope narrowing must drop node channels too; the
      // consumer is built first, so the lookup stays lazy.
      nodeChannels: { closeAll: (reason) => { this.nodeRelayChannels?.closeAll(reason); } },
    });
    this.control = new CloudControlConnectionManager({ state: options.state, connector: this.connector, coordinatorOrigins: options.coordinatorOrigins, clock: this.clock, onOriginFailover: options.onOriginFailover, ...(options.cloudDiscovery ? {
      originResolver: {
        activeOrigin: () => options.cloudDiscovery!.activeOrigin,
        endpoints: () => options.cloudDiscovery!.endpoints,
        markSuccess: (origin) => options.cloudDiscovery!.markSuccess(origin),
        markFailure: (origin) => options.cloudDiscovery!.markFailure(origin),
      },
    } : {}), onEvent: async (event) => {
      if ((event as { type?: string })?.type === "node-install-changed") return this.nodeInstalls.changed(event);
      // Onboarding hints are plain bookkeeping: they carry no binding revision
      // and only wake this Control Plane to claim the node it helped install.
      if ((event as any)?.type === "node-relay-node-bound") { await this.handleNodeBound(event as any); return; }
      // Node allocations are pushed as events so the node's allocation poll can
      // return immediately. Attaching may wait for the node's E2E handshake, so
      // it must not block the event acknowledgement; failures stay visible in
      // the node-relay channel state.
      if ((event as any)?.type === "node-relay-allocation") {
        if (!this.nodeRelayChannels) return;
        const nodeHandle = (event as any)?.nodeHandle;
        if (this.revokedNodeRelayClaims.has(nodeHandle)) return;
        this.relayLinks.observe((event as any)?.relayUrl);
        const attach = this.nodeRelayChannels.attach(event).then((result) => {
          if (typeof nodeHandle !== "string" || this.revokedNodeRelayClaims.has(nodeHandle)) return;
          if (result.status === "trust-required" && result.trust.state === "pending") {
            this.scheduleNodeRelayRecovery(nodeHandle);
          } else {
            this.resetNodeRelayRecovery(nodeHandle);
          }
        }).catch((error) => {
          if (typeof nodeHandle !== "string" || this.revokedNodeRelayClaims.has(nodeHandle)) return;
          const retryable = (error as { retryable?: unknown } | undefined)?.retryable !== false;
          this.nodeRelayChannels?.forgetClaim(nodeHandle);
          this.options.logger?.warn?.({
            code: "NODE_RELAY_CHANNEL_ATTACH_FAILED",
            nodeHandle,
            relayId: boundedText((event as any)?.relayId, 64),
            relayUrl: boundedText((event as any)?.relayUrl, 512),
            allocationId: boundedText((event as any)?.allocationId, 64),
            errorCode: errorCode(error) ?? "NODE_RELAY_CHANNEL_FAILED",
            retryable,
          }, "node_relay_channel_attach_failed");
          const failedRelayId = (error as { relayConnectionFailed?: unknown } | undefined)?.relayConnectionFailed === true
            && typeof (event as any)?.relayId === "string"
            ? (event as any).relayId as string
            : undefined;
          if (retryable) this.scheduleNodeRelayRecovery(nodeHandle, failedRelayId);
        });
        const attaches = this.nodeRelayAttaches.get(nodeHandle) ?? new Set<Promise<unknown>>();
        attaches.add(attach);
        this.nodeRelayAttaches.set(nodeHandle, attaches);
        void attach.finally(() => {
          attaches.delete(attach);
          if (!attaches.size) this.nodeRelayAttaches.delete(nodeHandle);
        });
        return;
      }
      if ((event as any)?.type === "relay-session-grant") {
        try {
          await this.dataConnections.applyGrant(event);
        } catch (error) {
          // A Relay grant is a data-plane concern. Its attach can fail while the
          // Coordinator connection is healthy, and the data manager already
          // retains the grant and backs off transient resume failures. Closing
          // the control socket here would replay the grant immediately and turn
          // one Relay admission error into a reconnect storm.
          this.options.logger?.warn?.({
            code: "CLOUD_RELAY_SESSION_APPLY_FAILED",
            allocationId: boundedText((event as any)?.grant?.allocationId, 64),
            errorCode: errorCode(error) ?? "RELAY_SESSION_APPLY_FAILED",
            errorMessage: boundedErrorMessage(error),
          }, "cloud_relay_session_apply_failed");
        }
        return;
      }
      await this.events.apply(event as any);
    } });
    this.relayLinks = options.relayLinks ?? new RelayLinkProbeLoop({
      serviceOrigin: () => options.cloudDiscovery?.activeOrigin ?? options.state.snapshot().serviceOrigin,
      // Hints only matter once the Control Plane is bound and reachable, and they
      // feed both channel kinds, so either scope keeps the probe running.
      enabled: () => options.state.snapshot().status === "active" && !options.state.snapshot().originConflict,
      report: (links) => this.request("report-relay-links", { links }),
      fetch: this.options.fetch,
      clock: this.clock,
      intervalMs: options.relayLinkProbeIntervalMs,
    });
    this.lifecycle = new CloudConnectivityLifecycle({ state: options.state, connections: {
      stop: (reason) => this.control.stop(reason),
      ensure: () => this.ensureConnected(),
    }, dataConnections: this.dataConnections, remote: {
      revoke: async ({ bindingId }) => this.connector.request("revoke-binding", { bindingId }) as Promise<{ status: "revoked" }>,
      setRemoteAccess: async ({ bindingId, scopes }) => { await this.connector.request("set-remote-access", { bindingId, scopes }); },
    }, ...(options.nodeRelay?.nodes ? {
      nodeChannels: {
        closeAll: (reason: string) => { this.nodeRelayChannels?.closeAll(reason); },
      },
    } : {}) });
    if (options.nodeRelay?.nodes) {
      this.nodeRelayChannels = new CloudNodeRelayChannels({
        state: options.state,
        connector: options.nodeRelay.connector ?? new CloudNodeRelayConnector({ identity: options.identity, webSocket: options.webSocket }),
        transport: () => options.nodeRelay?.transport?.(),
        nodes: options.nodeRelay.nodes,
        audit: options.nodeRelay.audit,
        ...(options.nodeRelay.onChanged ? { onChanged: options.nodeRelay.onChanged } : {}),
        ...(options.nodeRelay.onTrustChanged ? { onTrustChanged: options.nodeRelay.onTrustChanged } : {}),
        onPreserveLocalConnection: async (nodeHandle) => { await this.revokeAccountNodeClaim(nodeHandle); },
        onChannelClosed: ({ nodeHandle, nodeId, relayId, reason }) => {
          this.options.logger?.warn?.({
            code: "NODE_RELAY_CHANNEL_CLOSED",
            nodeHandle,
            nodeId,
            relayId,
            reason: boundedText(reason, 240),
          }, "node_relay_channel_closed");
          this.scheduleNodeRelayRecovery(nodeHandle, relayId);
        },
      });
    }
  }

  start() {
    this.running = true;
    this.relayLinks.start();
    if (!this.accountRenewalTimer) {
      this.accountRenewalTimer = setInterval(() => { void this.renewAccountCredential().catch(() => undefined); }, this.options.accountRenewalIntervalMs ?? ACCOUNT_RENEWAL_INTERVAL_MS);
      this.accountRenewalTimer.unref();
    }
    if (this.nodeRelayChannels && !this.nodeRelayReconcileTimer) {
      this.nodeRelayReconcileTimer = setInterval(() => {
        void this.reconcileNodeRelayClaims().catch(() => undefined);
      }, positiveDuration(this.options.nodeRelayReconcileIntervalMs, NODE_RELAY_RECONCILE_INTERVAL_MS));
      this.nodeRelayReconcileTimer.unref();
    }
    // The stored access token is normally stale after a restart, so rotating once at boot keeps
    // the sliding expiry fresh and surfaces a remote revocation without waiting for the interval.
    void this.renewAccountCredential().catch(() => undefined);
    // A pending revocation also needs a connection: it is how the runtime
    // finishes the remote revoke after a restart or a previous network error.
    if (!this.options.state.snapshot().originConflict) void this.dataConnections.resumePersistedSessions().catch(() => undefined);
    this.schedule(0);
  }
  async stop() {
    this.nodeInstalls.registered();
    this.running = false;
    if (this.timer) clearTimeout(this.timer);
    if (this.accountRenewalTimer) clearInterval(this.accountRenewalTimer);
    this.accountRenewalTimer = undefined;
    if (this.nodeRelayReconcileTimer) clearInterval(this.nodeRelayReconcileTimer);
    this.nodeRelayReconcileTimer = undefined;
    for (const timer of this.nodeRelayRecoveryTimers.values()) clearTimeout(timer);
    this.nodeRelayRecoveryTimers.clear();
    this.nodeRelayRecoveryAttempts.clear();
    this.nodeRelayRecoveryInFlight.clear();
    this.relayLinks.stop();
    this.relayTrace.close();
    this.nodeRelayChannels?.closeAll("runtime-stopped");
    await Promise.all([this.control.stop("control-plane-stopping"), this.dataConnections.closeAll("control-plane-stopping", { preserveSessions: true })]);
  }

  /**
   * Asks the Coordinator for a browser-approvable authorization request and remembers it
   * locally, so the Control Plane UI can show "waiting for approval" without ever seeing a
   * code the user would have to copy.
   */
  async beginAccountRequest(input: { scope: CloudAccountScope; challengeCode?: string; ownerUserId?: string }) {
    const result = await this.request("create-control-plane-request", { scope: input.scope, ...(input.challengeCode ? { challengeCode: input.challengeCode } : {}) }) as CreateRequestResult;
    this.options.accountSession.beginRequest({ requestId: result.requestId, authorizationUrl: result.authorizationUrl, scope: result.scope, expiresAt: result.expiresAt, ...(input.ownerUserId ? { ownerUserId: input.ownerUserId } : {}) });
    return result;
  }

  /**
   * Older Coordinators only understand the two independent scopes. Keep the new
   * one-consent path when available and fall back to the old sign-in request so
   * the UI can continue with its existing automatic binding step.
   */
  async beginSignInAndBindRequest(input: { challengeCode: string; ownerUserId?: string }) {
    try {
      return await this.beginAccountRequest({ scope: "control-plane:sign-in-and-bind", challengeCode: input.challengeCode, ownerUserId: input.ownerUserId });
    } catch (error) {
      if (errorCode(error) !== "AUTHORIZATION_SCOPE_INVALID") throw error;
      return this.beginAccountRequest({ scope: "account:sign-in", ownerUserId: input.ownerUserId });
    }
  }

  /** Reuse the latest role snapshot revision; reconnects and retries never mint a revision. */
  async publishAccessRoleCatalog() {
    this.catalogPublishQueued = true;
    if (!this.catalogPublishLoop) {
      this.catalogPublishLoop = (async () => {
        while (this.catalogPublishQueued) {
          this.catalogPublishQueued = false;
          await this.publishCatalogRevision();
        }
      })().finally(() => { this.catalogPublishLoop = undefined; });
    }
    return this.catalogPublishLoop;
  }

  async notifyAccessRoleCatalogChanged() {
    this.options.state.markCatalogChanged();
    await this.publishAccessRoleCatalog();
  }

  async accessRoleSettings() {
    const bindingId = this.requireActiveBindingId();
    const result = await this.request("get-control-plane-access-settings", { bindingId });
    return ControlPlaneAccessSettingsViewSchema.parse(result);
  }

  async updateCloudAvailableRoles(input: { expectedSettingsRevision: number; availableRoleIds: string[] }) {
    const bindingId = this.requireActiveBindingId();
    const result = await this.request("update-control-plane-available-roles", { bindingId, ...input });
    return ControlPlaneAccessSettingsViewSchema.parse(result);
  }

  private async publishCatalogRevision() {
    const snapshot = this.options.state.snapshot();
    if (snapshot.status !== "active" || !snapshot.bindingId || !this.options.roleCatalog) return;
    const catalogRevision = this.options.state.catalogRevision();
    try {
      const roles = await this.options.roleCatalog();
      await this.request("publish-access-role-catalog", { bindingId: snapshot.bindingId, catalogRevision, roles });
      this.options.state.recordCatalogPublication({ revision: catalogRevision, publishedAt: new Date(this.clock()).toISOString() });
    } catch (error) {
      this.options.state.recordCatalogPublication({ revision: catalogRevision, errorCode: errorCode(error) ?? "ACCESS_ROLE_CATALOG_PUBLICATION_FAILED" });
      this.options.logger?.warn?.({ code: "ACCESS_ROLE_CATALOG_PUBLICATION_FAILED", revision: catalogRevision, errorCode: errorCode(error) }, "access_role_catalog_publication_failed");
    }
  }

  private requireActiveBindingId() {
    const snapshot = this.options.state.snapshot();
    if (snapshot.status !== "active" || !snapshot.bindingId) throw runtimeError("CLOUD_BINDING_UNAVAILABLE");
    return snapshot.bindingId;
  }

  /** Sign-out clears the local account session; an existing relay binding is a separate concern. */
  async signOutAccount() {
    try { await this.request("revoke-account-session", {}); } catch { /* the local session is cleared regardless */ }
    const pending = this.options.accountSession.pendingRequest();
    if (pending) this.options.state.cancelClaimRequest(pending.requestId);
    return this.options.accountSession.signOut();
  }

  /** Account node directory, read through the signed-in account session (never the binding credential). */
  async listAccountNodes() {
    return this.accountRequest("/api/v1/nodes", { method: "GET" }, (data) => {
      if (!data || typeof data !== "object" || !Array.isArray((data as { items?: unknown }).items)) {
        throw new Error("Cloud account node directory response is invalid.");
      }
      return (data as { items: unknown[] }).items;
    });
  }

  /**
   * Claims an account node for this Control Plane. The Relay allocation arrives
   * as a pushed event once the node asks for it; nothing is created here.
   */
  async claimAccountNode(nodeHandle: string, options: { refreshAllocation?: boolean; failedRelayId?: string; trustRetry?: boolean } = {}) {
    if (this.options.nodeRelay?.nodes.resolve(nodeHandle)?.preserveLocalConnection) {
      throw Object.assign(new Error("This node is already managed through its existing connection."), {
        code: "CLOUD_NODE_ALREADY_MANAGED",
        statusCode: 409,
      });
    }
    if (!options.refreshAllocation) this.revokedNodeRelayClaims.delete(nodeHandle);
    // Serialize per-node claims instead of collapsing a concurrent request to
    // "pending". In particular an explicit trust reapply carries a one-shot
    // directive; dropping it because a background restore happened to be in
    // flight would make the UI report success while the node never reopens.
    return this.enqueueNodeRelayOperation(nodeHandle, async () => {
      if (options.refreshAllocation && this.revokedNodeRelayClaims.has(nodeHandle)) return { status: "revoked" as const };
      const result = await this.request("claim-node-relay-node", this.nodeRelayBindingPayload({
        nodeHandle,
        ...(options.refreshAllocation === true ? { refreshAllocation: true } : {}),
        ...(options.failedRelayId ? { failedRelayId: options.failedRelayId } : {}),
        ...(options.trustRetry === true ? { trustRetry: true } : {}),
      })) as { status?: string; trustRetryQueued?: unknown; trustRetryUnsupportedReason?: unknown };
      if (!this.revokedNodeRelayClaims.has(nodeHandle)) this.nodeRelayChannels?.noteClaim(nodeHandle);
      return result;
    });
  }

  /** Explicitly reopen a rejected or expired local trust request; never approves it. */
  async reapplyAccountNodeClaim(nodeHandle: string) {
    const result = await this.claimAccountNode(nodeHandle, { trustRetry: true }) as {
      trustRetryQueued?: unknown;
      trustRetryUnsupportedReason?: unknown;
    };
    if (result?.trustRetryQueued === true) return result;
    if (result?.trustRetryUnsupportedReason === NODE_RELAY_TRUST_RETRY_UNSUPPORTED_NODE_AGENT) {
      throw Object.assign(new Error("The Node Agent must be upgraded before it can reopen a rejected trust request."), {
        code: "CLOUD_NODE_TRUST_RETRY_NODE_AGENT_UNSUPPORTED",
        statusCode: 409,
      });
    }
    if (result?.trustRetryUnsupportedReason === NODE_RELAY_TRUST_RETRY_UNSUPPORTED_NOT_OBSERVED) {
      throw Object.assign(new Error("The Coordinator has not observed trust-retry support from this Node Agent. Upgrade the Node Agent, or wait for it to reconnect and try again."), {
        code: "CLOUD_NODE_TRUST_RETRY_NODE_AGENT_NOT_OBSERVED",
        statusCode: 409,
      });
    }
    throw Object.assign(new Error("The Coordinator did not confirm the trust retry request. Upgrade the Coordinator before reapplying."), {
      code: "CLOUD_NODE_TRUST_RETRY_COORDINATOR_UNSUPPORTED",
      statusCode: 409,
    });
  }

  /** Removes this Control Plane's claim; other Control Planes keep their channels. */
  async revokeAccountNodeClaim(nodeHandle: string) {
    this.revokedNodeRelayClaims.add(nodeHandle);
    this.resetNodeRelayRecovery(nodeHandle);
    this.nodeRelayChannels?.forgetNode(nodeHandle);
    try {
      // A claim RPC already in flight may land after the revoke. Queue the
      // remote revoke behind it so the final Coordinator state is always
      // revoked; local invalidation above happens immediately.
      return await this.enqueueNodeRelayOperation(nodeHandle, () =>
        this.request("revoke-node-relay-claim", this.nodeRelayBindingPayload({ nodeHandle })));
    } catch (error) {
      // Unbinding is idempotent: an already-revoked or absent claim already
      // reached the desired state, so local deletion can continue.
      const code = errorCode(error);
      if (code === "NODE_RELAY_CLAIM_ALREADY_REVOKED" || code === "NODE_RELAY_CLAIM_NOT_FOUND") {
        return { nodeHandle, status: "revoked" as const };
      }
      throw error;
    } finally {
      // Even if the remote revoke cannot be delivered now, stop using the
      // local relay channel. A later stale allocation is then ignored because
      // the node stays linked through its original local connection.
      this.nodeRelayChannels?.forgetNode(nodeHandle);
    }
  }

  /** Wait for pre-cancellation writes before removing an unfinished node record. */
  async settleNodeRelayAttaches(nodeHandle: string) {
    await Promise.allSettled([...(this.nodeRelayAttaches.get(nodeHandle) ?? [])]);
  }

  private enqueueNodeRelayOperation<T>(nodeHandle: string, operation: () => Promise<T>) {
    const previous = this.nodeRelayClaimQueues.get(nodeHandle) ?? Promise.resolve();
    const current = previous.catch(() => undefined).then(operation);
    this.nodeRelayClaimQueues.set(nodeHandle, current);
    return current.finally(() => {
      if (this.nodeRelayClaimQueues.get(nodeHandle) === current) this.nodeRelayClaimQueues.delete(nodeHandle);
    });
  }

  /**
   * One-time node binding token plus the cloud-rendered CLI command. The
   * onboarding hint is only for a node this Control Plane is introducing to
   * the account for the first time. Publishing an already-managed node must
   * leave that node on its existing local connection instead of claiming it
   * back through the cloud relay.
   */
  async issueNodeBindingToken(input: { displayName?: string; onboarding?: boolean } = {}) {
    return await this.request("issue-node-relay-binding-token", this.nodeRelayBindingPayload({
      ...(input.displayName ? { displayName: input.displayName } : {}),
      onboarding: input.onboarding !== false,
    })) as { tokenId: string; expiresAt: string; command: string; bindingToken?: string };
  }

  async cancelNodeBindingToken(tokenId: string) {
    await this.request("cancel-node-relay-binding-token", this.nodeRelayBindingPayload({ tokenId }));
    return { tokenId, cancelled: true as const };
  }

  /**
   * Node relay RPCs are authorized against the live binding, not just the
   * long-lived outbound connection. Include the binding identity explicitly so
   * a stale connection cannot issue tokens or claims after a re-bind.
   */
  private nodeRelayBindingPayload(payload: Record<string, unknown>) {
    const bindingId = this.options.state.snapshot().bindingId;
    if (!bindingId) throw runtimeError("CLOUD_BINDING_UNAVAILABLE");
    return { ...payload, bindingId };
  }

  nodeRelayState() {
    return {
      ...(this.nodeRelayChannels?.state() ?? { channels: [], claims: [], errors: [] }),
      onboarding: [...this.onboardingHints.entries()].map(([nodeHandle, hint]) => ({ nodeHandle, ...hint })),
    };
  }

  /**
   * A node generated by this Control Plane finished binding: claim it
   * immediately, exactly like a manual claim. Failures stay recorded so the UI
   * can explain and retry without losing the node in the account directory.
   */
  private async handleNodeBound(event: { nodeHandle?: unknown; tokenId?: unknown }) {
    if (!this.nodeRelayChannels) return { applied: false, reason: "node-relay-disabled" };
    const nodeHandle = typeof event?.nodeHandle === "string" ? event.nodeHandle : "";
    if (!nodeHandle) return { applied: false, reason: "invalid-hint" };
    if (this.revokedNodeRelayClaims.has(nodeHandle)) return { applied: false, reason: "claim-revoked" };
    this.onboardingHints.set(nodeHandle, {
      ...(typeof event.tokenId === "string" ? { tokenId: event.tokenId } : {}),
      at: new Date(this.clock()).toISOString(),
    });
    this.nodeRelayChannels.notifyChanged("onboarding-hint", { nodeHandle });
    await this.claimAccountNode(nodeHandle).catch(() => undefined);
    return { applied: true };
  }

  /**
   * An authenticated account request. The access token is refreshed on demand
   * and never leaves this method; a rejected token signs the session out so the
   * UI falls back to the sign-in guidance.
   */
  private async accountRequest<T = any>(path: string, init: RequestInit = {}, validate?: (value: unknown) => T): Promise<T> {
    const session = this.options.accountSession;
    if (!session.credentials()) throw accountError("CLOUD_ACCOUNT_SIGNED_OUT");
    if (!this.hasFreshAccessToken()) await this.refreshAccountCredential();
    const token = this.accessToken?.value;
    if (!token) throw accountError("CLOUD_ACCOUNT_SIGNED_OUT");
    const method = String(init.method ?? "GET").toUpperCase();
    const retryable = method === "GET" || method === "HEAD";
    const attempts = retryable && this.options.cloudDiscovery
      ? Math.max(1, new Set(this.options.cloudDiscovery.endpoints).size)
      : 1;
    let lastError: unknown;
    for (let attempt = 0; attempt < attempts; attempt += 1) {
      const { response, origin } = await this.cloudFetch(path, {
        ...init,
        headers: {
          ...(init.body ? { "content-type": "application/json" } : {}),
          ...(init.headers as Record<string, string> | undefined),
          authorization: `Bearer ${token}`,
          "x-task-handoff-client": "control-plane",
          [RESOURCE_SHARING_CAPABILITY_HEADER]: RESOURCE_SHARING_CLIENT_CAPABILITY,
        },
      });
      const body = await response.json().catch(() => undefined) as any;
      if (response.status === 401 || response.status === 403) {
        session.signOut("credential-rejected");
        throw accountError("CLOUD_ACCOUNT_SIGNED_OUT");
      }
      if (!response.ok) throw Object.assign(new Error(body?.error?.message || `Cloud account request failed with HTTP ${response.status}`), {
        code: typeof body?.error?.code === "string" ? body.error.code : "CLOUD_ACCOUNT_REQUEST_FAILED",
        statusCode: response.status,
      });
      try {
        if (!body || typeof body !== "object" || Array.isArray(body)) throw new Error("Cloud account returned an invalid response.");
        const data = (body as { data?: unknown }).data ?? body;
        return validate ? validate(data) : data as T;
      } catch (cause) {
        lastError = Object.assign(new Error("Cloud account returned an invalid response."), {
          code: "CLOUD_ACCOUNT_RESPONSE_INVALID",
          statusCode: response.status,
          retryable: true,
          cause,
        });
        this.markInvalidCloudResponse("CLOUD_ACCOUNT_RESPONSE_INVALID", origin);
        if (retryable && attempt < attempts - 1) continue;
        throw lastError;
      }
    }
    throw lastError ?? accountError("CLOUD_ACCOUNT_REQUEST_FAILED");
  }

  /** Serialized so two callers share one credential rotation instead of replaying each other. */
  refreshAccountCredential() {
    if (!this.rotatingCredentials) this.rotatingCredentials = this.rotateAccountCredential().finally(() => { this.rotatingCredentials = undefined; });
    return this.rotatingCredentials;
  }

  async publishBindingChallenge(challenge: { payload: unknown; signature: string }) {
    await this.ensureConnected();
    await this.connector.request("publish-binding-challenge", { payload: challenge.payload, signature: challenge.signature });
  }

  private async request(operation: string, payload: unknown) {
    await this.ensureConnected();
    return this.connector.request(operation, payload);
  }

  private async handleRequest(operation: string, payload: any) {
    if (operation === "consume-binding-challenge") {
      const identity = this.options.identity.publicIdentity();
      return this.options.state.consumeChallenge({ challengeCode: payload?.challengeCode, controlPlaneId: identity.controlPlaneId, fingerprint: identity.fingerprint });
    }
    if (operation === "deliver-binding-credential") {
      const snapshot = this.options.state.activate(payload);
      const pending = this.options.accountSession.pendingRequest();
      if (pending) this.options.accountSession.resolveRequest({ requestId: pending.requestId, status: "delivered" });
      return snapshot;
    }
    if (operation === "deliver-account-credential") return this.acceptAccountCredential(payload);
    if (operation === "control-plane-request-resolved") {
      const requestId = String(payload?.requestId ?? "");
      if (requestId) this.applyAccountRequestResolution(requestId, payload);
      return { accepted: true };
    }
    if (operation === "relay-allocation") {
      // Relay authorization is suffix-based; this is the first time the Control Plane
      // learns a concrete host that actually resolves, so let the background prober
      // measure it for the next selection.
      this.relayLinks.observe(payload?.relayUrl);
      const startedAt = this.clock();
      try {
        const result = await this.dataConnections.attach(payload);
        this.options.logger?.info?.({ code: "CLOUD_RELAY_ALLOCATION_ATTACHED", allocationId: boundedText(payload?.allocationId, 64), relayUrl: boundedText(payload?.relayUrl, 256), durationMs: Math.max(0, this.clock() - startedAt) }, "cloud_relay_allocation_attached");
        return result;
      } catch (error) {
        this.options.logger?.warn?.({ code: "CLOUD_RELAY_ALLOCATION_ATTACH_FAILED", allocationId: boundedText(payload?.allocationId, 64), relayUrl: boundedText(payload?.relayUrl, 256), errorCode: errorCode(error) ?? "UNKNOWN", errorMessage: boundedErrorMessage(error), retryable: isRetryable(error), durationMs: Math.max(0, this.clock() - startedAt) }, "cloud_relay_allocation_attach_failed");
        throw error;
      }
    }
    if (operation === "relay-session-grant") return this.dataConnections.applyGrant(payload);
    if (operation === "node-relay-allocation") {
      if (!this.nodeRelayChannels) throw runtimeError("NODE_RELAY_UNAVAILABLE");
      this.relayLinks.observe(payload?.relayUrl);
      return this.nodeRelayChannels.attach(payload);
    }
    throw runtimeError("CLOUD_CONTROL_OPERATION_UNSUPPORTED");
  }

  private async ensureConnected() {
    assertCloudOriginMatches(this.options.state.snapshot());
    if (!this.connecting) this.connecting = this.control.connectOnce().finally(() => { this.connecting = undefined; });
    const result = await this.connecting as { status: string; reused?: boolean; revocationFallback?: boolean };
    if (result.status !== "connected") throw runtimeError("CLOUD_CONTROL_CONNECTION_DISABLED");
    // The Coordinator only accepts an unbound registration when this identity
    // has no live binding. That means the revoked credential is stale and the
    // local pending revocation can be confirmed without another remote call.
    if (result.revocationFallback) this.options.state.confirmRevocation();
    else if (this.options.state.snapshot().status === "pending-revocation") await this.completePendingRevocation();
    // Claims live in the Coordinator and the Control Plane's in-memory channel
    // index. A process restart or Coordinator reconnect therefore has to ask
    // for the existing cloud-relay nodes again; node records and pairings stay
    // intact, so this is not a re-add or a re-pair operation.
    if (!result.reused) this.restoreNodeRelayClaims();
    if (!result.reused && !this.reconciling) this.reconciling = this.reconcileAccount().catch(() => undefined).finally(() => { this.reconciling = undefined; });
  }

  private restoreNodeRelayClaims() {
    if (!this.running || !this.nodeRelayChannels || !this.options.nodeRelay?.nodes.listForClaim) return;
    if (this.nodeRelayRestore) return;
    const snapshot = this.options.state.snapshot();
    if (snapshot.status !== "active" || !snapshot.bindingId) return;
    const bindingId = snapshot.bindingId;
    this.nodeRelayRestore = (async () => {
      const nodes = await Promise.resolve(this.options.nodeRelay!.nodes.listForClaim!());
      for (const node of nodes) {
        if (!this.running) return;
        const current = this.options.state.snapshot();
        if (current.status !== "active" || current.bindingId !== bindingId) return;
        if (this.revokedNodeRelayClaims.has(node.nodeHandle) || this.nodeRelayChannels?.hasClaimOrChannel(node.nodeHandle)) continue;
        try {
          await this.claimAccountNode(node.nodeHandle);
        } catch (error) {
          this.nodeRelayChannels?.recordClaimFailure(node.nodeHandle, error);
        }
      }
    })().catch(() => undefined).finally(() => { this.nodeRelayRestore = undefined; });
  }

  /**
   * A Coordinator claim is only a request; the usable state is an attached
   * channel. Close callbacks normally repair a missing channel immediately,
   * but a suspended process or a missed callback must not leave one node
   * permanently unreachable while the control connection is reused.
   */
  private async reconcileNodeRelayClaims() {
    if (!this.running || !this.nodeRelayChannels || !this.options.nodeRelay?.nodes.listForClaim || this.nodeRelayRestore) return;
    if (this.nodeRelayReconciling) return this.nodeRelayReconciling;
    const snapshot = this.options.state.snapshot();
    if (snapshot.status !== "active" || !snapshot.bindingId) return;
    const bindingId = snapshot.bindingId;
    this.nodeRelayReconciling = (async () => {
      const nodes = await Promise.resolve(this.options.nodeRelay!.nodes.listForClaim!());
      const claimGraceMs = positiveDuration(this.options.nodeRelayClaimGraceMs, NODE_RELAY_STALE_CLAIM_GRACE_MS);
      for (const node of nodes) {
        if (!this.running) return;
        const current = this.options.state.snapshot();
        if (current.status !== "active" || current.bindingId !== bindingId) return;
        if (this.revokedNodeRelayClaims.has(node.nodeHandle)) continue;
        if (this.nodeRelayAttaches.has(node.nodeHandle)
          || this.nodeRelayRecoveryInFlight.has(node.nodeHandle)
          || this.nodeRelayClaimQueues.has(node.nodeHandle)) continue;
        const channelState = this.nodeRelayChannels?.channelState(node.nodeHandle);
        if (channelState === "live") {
          this.resetNodeRelayRecovery(node.nodeHandle);
          continue;
        }
        if (channelState === "disconnected") {
          this.nodeRelayChannels?.closeNode(node.nodeHandle, "node-relay-channel-liveness-lost");
          this.scheduleNodeRelayRecovery(node.nodeHandle);
          continue;
        }
        const claimAgeMs = this.nodeRelayChannels?.claimAgeMs(node.nodeHandle, this.clock());
        if (claimAgeMs !== undefined && claimAgeMs < claimGraceMs) continue;
        if (claimAgeMs !== undefined) this.nodeRelayChannels?.forgetClaim(node.nodeHandle);
        this.scheduleNodeRelayRecovery(node.nodeHandle);
      }
    })().catch(() => undefined).finally(() => { this.nodeRelayReconciling = undefined; });
    await this.nodeRelayReconciling;
  }

  private scheduleNodeRelayRecovery(nodeHandle: string, failedRelayId?: string) {
    if (failedRelayId) this.nodeRelayRecoveryFailedRelayIds.set(nodeHandle, failedRelayId);
    else this.nodeRelayRecoveryFailedRelayIds.delete(nodeHandle);
    if (!this.running || !this.nodeRelayChannels || this.revokedNodeRelayClaims.has(nodeHandle) || this.nodeRelayRecoveryTimers.has(nodeHandle) || this.nodeRelayRecoveryInFlight.has(nodeHandle)) return;
    const attempt = (this.nodeRelayRecoveryAttempts.get(nodeHandle) ?? 0) + 1;
    this.nodeRelayRecoveryAttempts.set(nodeHandle, attempt);
    const delayMs = Math.min(30_000, 250 * (2 ** Math.min(7, attempt - 1)));
    const timer = setTimeout(() => {
      this.nodeRelayRecoveryTimers.delete(nodeHandle);
      void this.recoverNodeRelayClaim(nodeHandle);
    }, delayMs);
    timer.unref?.();
    this.nodeRelayRecoveryTimers.set(nodeHandle, timer);
  }

  private async recoverNodeRelayClaim(nodeHandle: string) {
    if (!this.running || !this.nodeRelayChannels || this.nodeRelayRecoveryInFlight.has(nodeHandle)) return;
    const snapshot = this.options.state.snapshot();
    if (snapshot.status !== "active") return;
    this.nodeRelayRecoveryInFlight.add(nodeHandle);
    let failure: unknown;
    let pending = false;
    try {
      const failedRelayId = this.nodeRelayRecoveryFailedRelayIds.get(nodeHandle);
      const result = await this.claimAccountNode(nodeHandle, {
        refreshAllocation: true,
        ...(failedRelayId ? { failedRelayId } : {}),
      });
      this.nodeRelayRecoveryFailedRelayIds.delete(nodeHandle);
      pending = (result as { status?: unknown } | undefined)?.status === "pending";
    } catch (error) {
      failure = error;
      if (this.revokedNodeRelayClaims.has(nodeHandle)) return;
      this.nodeRelayChannels.recordClaimFailure(nodeHandle, error);
      this.options.logger?.warn?.({
        code: "NODE_RELAY_ALLOCATION_REFRESH_FAILED",
        nodeHandle,
        errorCode: errorCode(error) ?? "NODE_RELAY_CHANNEL_FAILED",
      }, "node_relay_allocation_refresh_failed");
    } finally {
      this.nodeRelayRecoveryInFlight.delete(nodeHandle);
    }
    if (failure !== undefined || pending) this.scheduleNodeRelayRecovery(nodeHandle);
  }

  private resetNodeRelayRecovery(nodeHandle: string) {
    const timer = this.nodeRelayRecoveryTimers.get(nodeHandle);
    if (timer) clearTimeout(timer);
    this.nodeRelayRecoveryTimers.delete(nodeHandle);
    this.nodeRelayRecoveryAttempts.delete(nodeHandle);
    this.nodeRelayRecoveryFailedRelayIds.delete(nodeHandle);
  }

  /**
   * A revocation that could not reach the cloud stays pending locally. Retry it
   * on every connection (including the one opened at process start) so the
   * state eventually becomes unbound and the account can sign in / re-bind.
   */
  private async completePendingRevocation() {
    if (!this.revoking) this.revoking = (async () => {
      const snapshot = this.options.state.snapshot();
      if (snapshot.status !== "pending-revocation" || !snapshot.bindingId) return;
      try {
        const result = await this.connector.request("revoke-binding", { bindingId: snapshot.bindingId }) as { status?: string } | undefined;
        if (result?.status === "revoked") this.options.state.confirmRevocation();
      } catch (error) {
        // The binding may already be gone (for example revoked from the
        // account page). In that case local confirmation is safe and unblocks
        // a fresh sign-in/bind. Other failures stay pending for another retry.
        if ((error as { code?: string } | undefined)?.code === "BINDING_NOT_FOUND") this.options.state.confirmRevocation();
        else this.schedule(15_000);
      }
    })().finally(() => { this.revoking = undefined; });
    await this.revoking;
  }

  /**
   * Runs on every fresh connection: picks up a decision the Control Plane missed while it was
   * offline and keeps the account credential rotated. While the connection is healthy the
   * Coordinator pushes resolution; this snapshot is only needed on reconnect.
   */
  private async reconcileAccount() {
    const pending = this.options.accountSession.pendingRequest();
    if (pending) {
      try {
        const result = await this.request("poll-control-plane-request", { requestId: pending.requestId }) as { status?: string; errorCode?: string } | undefined;
        this.applyAccountRequestResolution(pending.requestId, result);
      } catch { /* the request keeps its own TTL and the UI can retry */ }
    }
    if (this.options.accountSession.refreshCredential() && !this.hasFreshAccessToken()) await this.refreshAccountCredential();
  }

  private applyAccountRequestResolution(requestId: string, result: { status?: unknown; errorCode?: unknown } | undefined) {
    const status = result?.status;
    if (status !== "denied" && status !== "expired" && status !== "delivered" && status !== "delivery-failed") return;
    if (status !== "delivered") this.options.state.cancelClaimRequest(requestId);
    this.options.accountSession.resolveRequest({
      requestId,
      status,
      ...(typeof result?.errorCode === "string" ? { errorCode: result.errorCode } : {}),
    });
  }

  private acceptAccountCredential(payload: any) {
    const requestId = String(payload?.requestId ?? "");
    if (!payload?.accountId || !payload?.deviceSessionId || !payload?.refreshCredential) throw runtimeError("CLOUD_ACCOUNT_CREDENTIAL_INVALID");
    const preservePendingRequest = payload?.preservePendingRequest === true;
    const snapshot = this.options.accountSession.complete({
      requestId,
      accountId: payload.accountId, email: typeof payload.email === "string" ? payload.email : undefined,
      deviceSessionId: payload.deviceSessionId, refreshCredential: payload.refreshCredential,
      sessionExpiresAt: typeof payload.expiresAt === "string" ? payload.expiresAt : undefined,
    }, { preservePending: preservePendingRequest });
    if (typeof payload.accessToken === "string") this.accessToken = { value: payload.accessToken, expiresAt: this.clock() + accessTokenLifetimeSeconds(payload.accessExpiresIn) * 1_000 };
    if (requestId && !preservePendingRequest) this.options.accountSession.resolveRequest({ requestId, status: "delivered" });
    return snapshot;
  }

  private hasFreshAccessToken() {
    return Boolean(this.accessToken && this.accessToken.expiresAt > this.clock() + 30_000);
  }

  private async rotateAccountCredential() {
    const session = this.options.accountSession;
    const credentials = session.credentials();
    if (!credentials) return;
    const result = await this.cloudFetch("/api/v1/auth/refresh", {
      method: "POST", headers: { "content-type": "application/json", "x-task-handoff-client": "mobile" },
      body: JSON.stringify({ refreshCredential: credentials.refreshCredential, deviceSessionId: credentials.deviceSessionId, scopes: ACCOUNT_REQUEST_SCOPES }),
    }).catch(() => undefined);
    // A network failure or a server fault must not throw away a working session; the stored
    // credential is still current and rotation can be retried on the next connection.
    if (!result) return;
    const { response, origin } = result;
    const body = await response.json().catch(() => undefined) as any;
    // The official API wraps every success in `{ data: ... }`.
    const tokens = body?.data ?? body;
    if (!response.ok) {
      // Rotation is the only authoritative "your session is gone" signal we can get here.
      if (response.status === 401 || response.status === 403 || response.status === 400) session.signOut("credential-rejected");
      return;
    }
    if (!tokens?.refreshCredential || !tokens?.accountId || !tokens?.deviceSessionId) {
      this.markInvalidCloudResponse("CLOUD_ACCOUNT_REFRESH_RESPONSE_INVALID", origin);
      return;
    }
    this.accessToken = typeof tokens.accessToken === "string" ? { value: tokens.accessToken, expiresAt: this.clock() + accessTokenLifetimeSeconds(tokens.accessExpiresIn) * 1_000 } : undefined;
    session.complete({ accountId: tokens.accountId, email: credentials.email, deviceSessionId: tokens.deviceSessionId, refreshCredential: tokens.refreshCredential, sessionExpiresAt: typeof tokens.sessionExpiresAt === "string" ? tokens.sessionExpiresAt : credentials.sessionExpiresAt }, { preservePending: true });
  }

  private async renewAccountCredential() {
    if (!this.running || !this.options.accountSession.refreshCredential() || this.hasFreshAccessToken()) return;
    await this.refreshAccountCredential();
  }

  private async cloudFetch(path: string, init?: RequestInit) {
    assertCloudOriginMatches(this.options.state.snapshot());
    if (this.options.cloudDiscovery) return this.options.cloudDiscovery.requestWithOrigin(path, init);
    const origin = this.options.accountSession.origin;
    const response = await this.options.fetch(`${origin}${path}`, init);
    return { response, origin };
  }

  private markInvalidCloudResponse(code: string, fromOrigin: string) {
    const discovery = this.options.cloudDiscovery;
    if (!discovery) {
      this.options.logger?.warn?.({ code, fromOrigin }, "cloud_coordinator_response_invalid");
      return;
    }
    const previousActiveOrigin = discovery.activeOrigin;
    discovery.markFailure(fromOrigin);
    const toOrigin = discovery.activeOrigin;
    if (toOrigin !== previousActiveOrigin) {
      try { this.options.onOriginFailover?.({ fromOrigin, toOrigin, reason: code }); }
      catch { /* observability cannot prevent failover */ }
    }
    this.options.logger?.warn?.({ code, fromOrigin, toOrigin }, "cloud_coordinator_response_invalid");
  }

  private schedule(delay = this.control.reconnectDelay()) {
    if (!this.running || this.timer) return;
    const state = this.options.state.snapshot();
    if (state.originConflict) return;
    const active = state.status === "active";
    const revoking = state.status === "pending-revocation" && Boolean(state.bindingId) && Boolean(this.options.state.revocationCredential());
    const awaitingAuthorization = Boolean(this.options.accountSession.pendingRequest());
    if (!active && !revoking && !awaitingAuthorization) return;
    this.timer = setTimeout(() => { this.timer = undefined; void this.ensureConnected().catch(() => this.schedule()); }, delay);
    this.timer.unref();
  }
}

function openRpcConnection(socket: WebSocket, options: { registration: { initial: unknown; challengeResponse(challenge: RegistrationChallenge): unknown }; onEvent(event: unknown): void; onRegistered(registration: CloudRegistration, connection: RpcConnection): void; onMessageError?(details: { messageType?: string; eventType?: string; operation?: string; errorCode?: string; errorMessage: string }): void; onRequest?(operation: string, payload: unknown): Promise<unknown>; onDisconnected(details?: { closeCode?: number; closeReason?: string; errorCode?: string }): void; registrationTimeoutMs?: number; requestTimeoutMs?: number }): Promise<RpcConnection> {
  return new Promise((resolve, reject) => {
    const pending = new Map<string, { resolve(value: unknown): void; reject(error: Error): void }>();
    let registered = false;
    let intentional = false;
    let lastErrorCode: string | undefined;
    let heartbeat: ReturnType<typeof setInterval> | undefined;
    let heartbeatIntervalMs: number | undefined;
    let registrationFailure: Error | undefined;
    let challengeAnswered = false;
    const requestTimeoutMs = positiveDuration(options.requestTimeoutMs, DEFAULT_CONTROL_REQUEST_TIMEOUT_MS);
    let registrationTimer: ReturnType<typeof setTimeout> | undefined;
    const clearRegistrationTimer = () => {
      if (!registrationTimer) return;
      clearTimeout(registrationTimer);
      registrationTimer = undefined;
    };
    const fail = (error: Error) => { for (const item of pending.values()) item.reject(error); pending.clear(); if (!registered) reject(error); };
    const startHeartbeat = (leaseExpiresAt: unknown) => {
      const nextIntervalMs = controlPlaneHeartbeatIntervalMs(leaseExpiresAt, Date.now());
      if (heartbeat && heartbeatIntervalMs === nextIntervalMs) return;
      if (heartbeat) clearInterval(heartbeat);
      heartbeatIntervalMs = nextIntervalMs;
      heartbeat = setInterval(() => socket.readyState === WebSocket.OPEN && socket.send(JSON.stringify({ type: "heartbeat" })), nextIntervalMs);
      heartbeat.unref();
    };
    const scheduleRegistrationTimeout = (durationMs: number, code = "CLOUD_CONTROL_REGISTRATION_TIMEOUT") => {
      clearRegistrationTimer();
      registrationTimer = setTimeout(() => {
        registrationTimer = undefined;
        if (registered) return;
        fail(runtimeError(code));
        try { socket.terminate(); } catch { try { socket.close(); } catch { /* already closed */ } }
      }, durationMs);
      registrationTimer.unref?.();
    };
    scheduleRegistrationTimeout(positiveDuration(options.registrationTimeoutMs, DEFAULT_CONTROL_REGISTRATION_TIMEOUT_MS));
    const connection: RpcConnection = {
      request(operation, payload) {
        if (socket.readyState !== WebSocket.OPEN) return Promise.reject(runtimeError("CLOUD_CONTROL_CONNECTION_UNAVAILABLE"));
        const requestId = `request_${crypto.randomUUID().replaceAll("-", "_")}`;
        return new Promise((requestResolve, requestReject) => {
          const timer = setTimeout(() => {
            if (!pending.delete(requestId)) return;
            requestReject(runtimeError("CLOUD_CONTROL_REQUEST_TIMEOUT"));
          }, requestTimeoutMs);
          timer.unref?.();
          pending.set(requestId, {
            resolve(value) { clearTimeout(timer); requestResolve(value); },
            reject(error) { clearTimeout(timer); requestReject(error); },
          });
          try {
            socket.send(JSON.stringify({ type: "request", requestId, operation, payload }));
          } catch (error) {
            pending.delete(requestId);
            clearTimeout(timer);
            requestReject(error instanceof Error ? error : runtimeError("CLOUD_CONTROL_REQUEST_FAILED"));
          }
        });
      },
      async close(reason = "normal") { intentional = true; if (heartbeat) clearInterval(heartbeat); heartbeat = undefined; heartbeatIntervalMs = undefined; socket.close(1000, reason.slice(0, 120)); },
    };
    socket.on("open", () => socket.send(JSON.stringify(options.registration.initial)));
    const handleMessage = async (raw: WebSocket.RawData) => {
      let message: any; try { message = JSON.parse(raw.toString()); } catch { return socket.close(1002, "invalid-json"); }
      if (message.type === "connect-challenge") {
        if (registered || challengeAnswered) throw runtimeError("CLOUD_CONTROL_REGISTRATION_CHALLENGE_INVALID");
        const challenge = ControlPlaneRegistrationChallengeSchema.parse(message);
        challengeAnswered = true;
        socket.send(JSON.stringify(options.registration.challengeResponse(challenge)));
        const challengeWindowMs = Date.parse(challenge.expiresAt) - Date.parse(challenge.serverTime);
        scheduleRegistrationTimeout(positiveDuration(challengeWindowMs, DEFAULT_CONTROL_REGISTRATION_TIMEOUT_MS));
        return;
      }
      if (message.type === "register-rejected") {
        const rejection = ControlPlaneRegistrationRejectedSchema.parse(message);
        registrationFailure = registrationRejectedError(rejection);
        lastErrorCode = errorCode(registrationFailure) ?? rejection.code;
        clearRegistrationTimer();
        fail(registrationFailure);
        return;
      }
      if (message.type === "registered") {
        const registration = OutboundConnectionRegistrationResponseSchema.parse(message);
        if (registered) return socket.close(1002, "duplicate-registration");
        options.onRegistered(registration, connection);
        registered = true;
        clearRegistrationTimer();
        startHeartbeat(registration.leaseExpiresAt);
        return resolve(connection);
      }
      if (message.type === "heartbeat-ack") { startHeartbeat(message.leaseExpiresAt); return; }
      if (message.type === "event") return await options.onEvent(message.event);
      if (message.type === "response") {
        const item = pending.get(message.requestId);
        if (!item) return;
        pending.delete(message.requestId);
        return message.error
          ? item.reject(Object.assign(new Error(message.error.message), {
              code: message.error.code,
              ...(typeof message.error.statusCode === "number" ? { statusCode: message.error.statusCode } : {}),
              ...(typeof message.error.retryable === "boolean" ? { retryable: message.error.retryable } : {}),
              ...(message.error.details && typeof message.error.details === "object" ? { details: message.error.details } : {}),
            }))
          : item.resolve(message.data);
      }
      if (message.type === "request" && options.onRequest) {
        try { socket.send(JSON.stringify({ type: "response", requestId: message.requestId, data: await options.onRequest(message.operation, message.payload) })); }
        catch (error) {
          const record = error !== null && typeof error === "object" ? error as Record<string, unknown> : {};
          socket.send(JSON.stringify({
            type: "response",
            requestId: message.requestId,
            error: {
              code: typeof record.code === "string" ? record.code : "REQUEST_FAILED",
              message: error instanceof Error ? error.message : String(error),
              ...(typeof record.statusCode === "number" ? { statusCode: record.statusCode } : {}),
              retryable: record.retryable === true,
              ...(record.details && typeof record.details === "object" ? { details: record.details } : {}),
            },
          }));
        }
      }
    };
    socket.on("message", (raw) => {
      let messageType: string | undefined;
      let eventType: string | undefined;
      let operation: string | undefined;
      try { const parsed = JSON.parse(raw.toString()); messageType = typeof parsed?.type === "string" ? parsed.type : undefined; eventType = typeof parsed?.event?.type === "string" ? parsed.event.type : undefined; operation = typeof parsed?.operation === "string" ? parsed.operation : undefined; } catch { /* handled below */ }
      void handleMessage(raw).catch((error) => {
        options.onMessageError?.({
          ...(messageType ? { messageType } : {}),
          ...(eventType ? { eventType } : {}),
          ...(operation ? { operation } : {}),
          ...(errorCode(error) ? { errorCode: errorCode(error) } : {}),
          errorMessage: boundedText(error instanceof Error ? error.message : String(error), 300),
        });
        if (socket.readyState === WebSocket.OPEN) socket.close(1011, "message-handler-failed");
      });
    });
    socket.on("error", (error) => { clearRegistrationTimer(); lastErrorCode = errorCode(error); fail(error); });
    socket.on("close", (code, reason) => {
      clearRegistrationTimer();
      if (heartbeat) clearInterval(heartbeat);
      heartbeat = undefined;
      heartbeatIntervalMs = undefined;
      const closeReason = boundedText(reason.toString("utf8"), 120);
      // Compatibility for v0.0.46: the Coordinator reports a live remote
      // binding by closing registration with this reason instead of an RPC
      // error. Preserve it as a recoverable business error for the HTTP/UI
      // boundary rather than exposing a generic 500 connection failure.
      const legacyRegistrationError = closeReason === "BACKGROUND_CREDENTIAL_REQUIRED"
        ? Object.assign(new Error("The cloud platform still has a binding for this Control Plane. Disconnect or unbind this Control Plane in the cloud platform, then sign in again."), {
            code: "CLOUD_REMOTE_BINDING_EXISTS",
            statusCode: 409,
            retryable: false,
          })
        : runtimeError("CLOUD_CONTROL_CONNECTION_CLOSED");
      const registrationError = registrationFailure ?? legacyRegistrationError;
      if (!registrationFailure && closeReason) lastErrorCode = closeReason;
      fail(registrationError);
      if (!intentional) options.onDisconnected({ closeCode: code, closeReason: boundedText(reason.toString("utf8"), 120), ...(lastErrorCode ? { errorCode: lastErrorCode } : {}) });
    });
  });
}

type CloudRuntimeLogger = {
  info?: (data: Record<string, unknown>, message?: string) => void;
  warn?: (data: Record<string, unknown>, message?: string) => void;
};

type CloudRuntimeOptions = {
  state: CloudConnectivityService;
  accountSession: CloudAccountSessionService;
  identity: ControlPlaneIdentityService;
  logger?: CloudRuntimeLogger;
  relayBridge?: RelaySessionBridge;
  deviceTrust?: CloudDeviceTrustService;
  trustedDeviceSessions?: TrustedDeviceSessionRegistry;
  resolveCloudOwner?: (input: { accountId: string; ownerAccountId: string; accessMode: "owner" | "shared" }) => Promise<{ userId: string; authorizationRevision: number } | undefined> | { userId: string; authorizationRevision: number } | undefined;
  roleCatalog?: () => Promise<Array<{ roleId: string; name: string; description?: string; system: boolean; status: "active" | "archived" }>>;
  relayConnector?: { connect(input: Record<string, unknown>): Promise<{ close(reason?: string): Promise<void> | void }> };
  relayTrace?: RelayTraceRecorder;
  relayLinks?: RelayLinkProbeLoop;
  relayLinkProbeIntervalMs?: number;
  accountRenewalIntervalMs?: number;
  nodeRelayReconcileIntervalMs?: number;
  nodeRelayClaimGraceMs?: number;
  verifyAllocation?: (allocation: unknown) => any;
  verifyRelaySessionGrant?: (grant: unknown) => any;
  cloudRelaySessionsPath?: string;
  cloudDiscovery?: CloudEndpointResolver;
  /** Alternate Coordinator transports; the persisted canonical origin stays first. */
  coordinatorOrigins?: readonly string[];
  onOriginFailover?: (entry: { fromOrigin: string; toOrigin: string; reason: string }) => void;
  nodeRelay?: {
    connector?: CloudNodeRelayChannelConnector;
    transport?: () => CloudNodeRelayChannelTransport | undefined;
    nodes: CloudNodeRelayChannelsOptions["nodes"];
    audit?: CloudNodeRelayChannelsOptions["audit"];
    onChanged?: CloudNodeRelayChannelsOptions["onChanged"];
    onTrustChanged?: CloudNodeRelayChannelsOptions["onTrustChanged"];
  };
  webSocket?: typeof WebSocket;
  fetch?: typeof fetch;
  clock?: () => number;
};

function accessTokenLifetimeSeconds(value: unknown) {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 300;
}

function positiveDuration(value: unknown, fallback: number) {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : fallback;
}

const REGISTRATION_REJECTION_ERRORS: Record<string, { code: string; message: string }> = {
  CONTROL_PLANE_REGISTRATION_CLOCK_SKEW: {
    code: "CLOUD_CLOCK_SKEW",
    message: "The local clock is out of sync with the cloud platform. Enable automatic time synchronization and try again.",
  },
  CLOUD_REMOTE_BINDING_EXISTS: {
    code: "CLOUD_REMOTE_BINDING_EXISTS",
    message: "The cloud platform still has a binding for this Control Plane. Disconnect or unbind this Control Plane in the cloud platform, then sign in again.",
  },
  CONTROL_PLANE_BINDING_CREDENTIAL_REQUIRED: {
    code: "CLOUD_BINDING_CREDENTIAL_REQUIRED",
    message: "The local binding is missing its cloud credential. Sign in again to restore it.",
  },
  CONTROL_PLANE_REGISTRATION_CHALLENGE_REQUIRED: {
    code: "CLOUD_CONTROL_REGISTRATION_RETRY_REQUIRED",
    message: "The cloud registration challenge is no longer valid. Retry the connection.",
  },
  CONTROL_PLANE_REGISTRATION_CHALLENGE_INVALID: {
    code: "CLOUD_CONTROL_REGISTRATION_RETRY_REQUIRED",
    message: "The cloud registration challenge is no longer valid. Retry the connection.",
  },
  CONTROL_PLANE_REGISTRATION_CHALLENGE_EXPIRED: {
    code: "CLOUD_CONTROL_REGISTRATION_RETRY_REQUIRED",
    message: "The cloud registration challenge expired. Retry the connection.",
  },
  CONTROL_PLANE_IDENTITY_CLONE: {
    code: "CONTROL_PLANE_IDENTITY_CLONE",
    message: "This Control Plane identity is already connected elsewhere.",
  },
  CONTROL_PLANE_IDENTITY_CONFLICT: {
    code: "CONTROL_PLANE_IDENTITY_CONFLICT",
    message: "The local Control Plane identity no longer matches the cloud identity.",
  },
  BINDING_REVISION_MISMATCH: {
    code: "BINDING_REVISION_MISMATCH",
    message: "The local binding is stale. Sign in again to restore it.",
  },
};

function registrationRejectedError(rejection: RegistrationRejection) {
  const mapped = REGISTRATION_REJECTION_ERRORS[rejection.code];
  return Object.assign(new Error(mapped?.message ?? "The cloud platform rejected Control Plane registration."), {
    code: mapped?.code ?? rejection.code,
    statusCode: 409,
    retryable: rejection.retryable,
    ...(rejection.details ? { details: rejection.details } : {}),
  });
}

function runtimeError(code: string) { return Object.assign(new Error("Cloud background connection is unavailable."), { code, retryable: true }); }
function accountError(code: string) { return Object.assign(new Error("Cloud account session is unavailable."), { code, statusCode: 409 }); }
function errorCode(error: unknown) { return error !== null && typeof error === "object" && "code" in error && typeof error.code === "string" ? error.code : undefined; }
function isRetryable(error: unknown) { return error !== null && typeof error === "object" && "retryable" in error && error.retryable === true; }
function boundedText(value: unknown, limit: number) { return typeof value === "string" ? value.slice(0, limit) : undefined; }
function boundedErrorMessage(error: unknown) { const message = error instanceof Error ? error.message : String(error ?? ""); return message.slice(0, 240); }

import crypto from "node:crypto";
import { createEntityId } from "@task-handoff/protocol/control-plane";
import {
  THCTL_INSTANCE_CONNECTIONS_PROTOCOL_VERSION,
  normalizeThctlInstanceConnectionSnapshot,
  type ThctlInstanceConnectionDecision,
  type ThctlInstanceConnectionDecisionResult,
  type ThctlInstanceConnectionRequestView,
  type ThctlInstanceConnectionRevoke,
  type ThctlInstanceConnectionRevokeResult,
  type ThctlInstanceConnectionSnapshot,
  type ThctlInstanceConnectionsChangedEvent,
} from "@task-handoff/protocol/thctl-instance-connections";

export const THCTL_INSTANCE_CONNECTION_REQUEST_TTL_MS = 5 * 60_000;
const MAX_PENDING_REQUESTS = 32;
const MAX_CONNECTIONS = 32;

export type ThctlConnectionChannelSocket = {
  send(data: string | Uint8Array): void;
  close(code?: number, reason?: string): void;
  readyState?: number;
};

export class ThctlInstanceConnectionError extends Error {
  readonly code: string;
  readonly statusCode: number;
  readonly details: Record<string, unknown>;

  constructor(code: string, message: string, statusCode: number, details: Record<string, unknown> = {}) {
    super(message);
    this.name = "ThctlInstanceConnectionError";
    this.code = code;
    this.statusCode = statusCode;
    this.details = details;
  }
}

type DecisionRecord = {
  decision: "approve" | "deny";
  decidedAt: string;
  revision: number;
};

type RequestRecord = {
  view: ThctlInstanceConnectionRequestView;
  state: "pending" | "expired" | "cancelled";
  expiresAtMs: number;
  decisions: Map<string, DecisionRecord>;
};

type ChannelRecord = {
  state: "connecting" | "connected" | "disconnected";
  generation: number;
  connectedAt?: string;
};

type AuthorizationRecord = {
  controlPlaneId: string;
  displayName: string;
  authorizationRevision: number;
  grantedAt: string;
  expiresAt?: string;
  connection: ChannelRecord;
  socket?: ThctlConnectionChannelSocket;
};

export type ThctlInstanceConnectionRequestOutcome = {
  requestRef: string;
  state: "pending" | "expired" | "cancelled" | "decided";
  createdAt: string;
  expiresAt: string;
  decisions: Array<{ controlPlaneId: string; decision: "approve" | "deny" }>;
};

export type ThctlInstanceConnectionServiceOptions = {
  instanceId: string;
  generation?: string;
  now?: () => number;
  requestTtlMs?: number;
};

export type ThctlInstanceConnectionChange = ThctlInstanceConnectionsChangedEvent;

function rfc3339(ms: number) {
  return new Date(ms).toISOString();
}

function newRequestRef() {
  return createEntityId("thcreq");
}

function newGeneration() {
  return createEntityId("thcig");
}

function trimmedIdentity(value: string, field: string) {
  const normalized = value.trim();
  if (!normalized || normalized.length > 160) {
    throw new ThctlInstanceConnectionError(
      "THCTL_CONNECTION_IDENTITY_REQUIRED",
      `A verified ${field} is required.`,
      403,
    );
  }
  return normalized;
}

/**
 * Instance-authoritative in-memory state for managed thctl connections.
 *
 * The instance decides whether a Control Plane may connect; it does not own
 * approvals or execution credentials. Each Control Plane gets at most one
 * durable authorization entry, while pending requests stay visible to every
 * Control Plane that has not decided on them yet.
 */
export class ThctlInstanceConnectionService {
  readonly instanceId: string;
  readonly generation: string;
  private readonly now: () => number;
  private readonly requestTtlMs: number;
  private revisionValue = 0;
  private readonly requests = new Map<string, RequestRecord>();
  private readonly authorizations = new Map<string, AuthorizationRecord>();
  private readonly authorizationRevisions = new Map<string, number>();
  private readonly listeners = new Set<(change: ThctlInstanceConnectionChange) => void>();

  constructor(options: ThctlInstanceConnectionServiceOptions) {
    this.instanceId = trimmedIdentity(options.instanceId, "instance id");
    this.generation = options.generation?.trim() || newGeneration();
    this.now = options.now || Date.now;
    this.requestTtlMs = options.requestTtlMs ?? THCTL_INSTANCE_CONNECTION_REQUEST_TTL_MS;
  }

  revision() {
    this.expire();
    return this.revisionValue;
  }

  subscribe(listener: (change: ThctlInstanceConnectionChange) => void) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /**
   * Internal execution broker projection. Sockets never leave the instance
   * boundary; Control Plane routes and MCP execution share this authoritative
   * authorization state instead of maintaining a second connection table.
   */
  authorizedConnections() {
    this.expire();
    return [...this.authorizations.values()].map((record) => ({
      controlPlaneId: record.controlPlaneId,
      displayName: record.displayName,
      authorizationRevision: record.authorizationRevision,
      expiresAt: record.expiresAt,
      state: record.connection.state,
      socket: record.connection.state === "connected" ? record.socket : undefined,
    }));
  }

  /**
   * Snapshot projected for one authenticated Control Plane. Requests already
   * decided by this Control Plane are removed, but approvals by another
   * Control Plane never consume this caller's approval opportunity.
   */
  snapshotFor(controlPlaneId: string): ThctlInstanceConnectionSnapshot {
    const caller = trimmedIdentity(controlPlaneId, "Control Plane id");
    this.expire();
    const pendingRequests = [...this.requests.values()]
      .filter((record) => record.state === "pending" && !record.decisions.has(caller))
      .map((record) => ({ ...record.view }))
      .sort((left, right) => left.createdAt.localeCompare(right.createdAt) || left.requestRef.localeCompare(right.requestRef));
    const connections = [...this.authorizations.values()]
      .map((record) => ({
        controlPlaneId: record.controlPlaneId,
        displayName: record.displayName,
        scope: "instance" as const,
        authorizationRevision: record.authorizationRevision,
        grantedAt: record.grantedAt,
        ...(record.expiresAt ? { expiresAt: record.expiresAt } : {}),
        connection: {
          state: record.connection.state,
          generation: record.connection.generation,
          ...(record.connection.connectedAt ? { connectedAt: record.connection.connectedAt } : {}),
        },
      }))
      .sort((left, right) => left.displayName.localeCompare(right.displayName) || left.controlPlaneId.localeCompare(right.controlPlaneId));
    const snapshot = normalizeThctlInstanceConnectionSnapshot({
      protocolVersion: THCTL_INSTANCE_CONNECTIONS_PROTOCOL_VERSION,
      instanceId: this.instanceId,
      generation: this.generation,
      revision: this.revisionValue,
      pendingRequests,
      connections,
    });
    if (!snapshot) {
      throw new ThctlInstanceConnectionError(
        "THCTL_CONNECTION_STATE_INVALID",
        "The instance connection snapshot could not be normalized.",
        500,
      );
    }
    return snapshot;
  }

  /**
   * Create or reuse the pending request owned by one AI Session. The caller
   * never supplies requester identity; the runtime resolved it from MCP.
   */
  requestConnection(requesterSessionId: string, options: { restart?: boolean } = {}): ThctlInstanceConnectionRequestView {
    const sessionId = trimmedIdentity(requesterSessionId, "AI Session id");
    this.expire();
    for (const record of this.requests.values()) {
      if (record.state !== "pending" || record.view.requesterSessionId !== sessionId) continue;
      if (!options.restart) return { ...record.view };
      record.state = "cancelled";
      record.view = { ...record.view, revision: record.view.revision + 1 };
    }
    if (this.pendingRequestCount() >= MAX_PENDING_REQUESTS) {
      throw new ThctlInstanceConnectionError(
        "THCTL_CONNECTION_REQUEST_LIMIT",
        "Too many instance connection requests are pending.",
        429,
      );
    }
    const now = this.now();
    const view: ThctlInstanceConnectionRequestView = {
      requestRef: newRequestRef(),
      revision: 0,
      requesterSessionId: sessionId,
      scope: "instance",
      createdAt: rfc3339(now),
      expiresAt: rfc3339(now + this.requestTtlMs),
    };
    this.requests.set(view.requestRef, {
      view,
      state: "pending",
      expiresAtMs: now + this.requestTtlMs,
      decisions: new Map(),
    });
    this.bumpRevision();
    this.emitChanged();
    return { ...view };
  }

  /**
   * Private execution/Tool projection of one request. It never exposes which
   * Control Plane is eligible, only the decisions the instance has received.
   */
  requestOutcome(requestRef: string): ThctlInstanceConnectionRequestOutcome | undefined {
    this.expire();
    const record = this.requests.get(requestRef);
    if (!record) return undefined;
    return {
      requestRef: record.view.requestRef,
      state: record.state === "pending" && record.decisions.size > 0 ? "decided" : record.state,
      createdAt: record.view.createdAt,
      expiresAt: record.view.expiresAt,
      decisions: [...record.decisions.entries()].map(([controlPlaneId, decision]) => ({
        controlPlaneId,
        decision: decision.decision,
      })),
    };
  }

  latestRequestForSession(requesterSessionId: string): ThctlInstanceConnectionRequestOutcome | undefined {
    const sessionId = requesterSessionId.trim();
    if (!sessionId) return undefined;
    this.expire();
    let latest: RequestRecord | undefined;
    for (const record of this.requests.values()) {
      if (record.view.requesterSessionId !== sessionId) continue;
      if (!latest || record.view.createdAt.localeCompare(latest.view.createdAt) > 0) latest = record;
    }
    return latest ? this.requestOutcome(latest.view.requestRef) : undefined;
  }

  decide(
    controlPlaneId: string,
    displayName: string,
    requestRef: string,
    decision: ThctlInstanceConnectionDecision,
  ): ThctlInstanceConnectionDecisionResult {
    const caller = trimmedIdentity(controlPlaneId, "Control Plane id");
    const name = trimmedIdentity(displayName, "Control Plane display name");
    this.assertGeneration(decision.expectedGeneration);
    this.expire();
    const record = this.requests.get(requestRef);
    if (!record || record.state !== "pending") {
      throw new ThctlInstanceConnectionError(
        "THCTL_CONNECTION_REQUEST_STALE",
        "The instance connection request is no longer pending.",
        409,
        { requestRef },
      );
    }
    if (record.decisions.has(caller)) {
      throw new ThctlInstanceConnectionError(
        "THCTL_CONNECTION_ALREADY_DECIDED",
        "This Control Plane already decided the instance connection request.",
        409,
        { requestRef, decision: record.decisions.get(caller)?.decision },
      );
    }
    if (decision.expectedRequestRevision !== record.view.revision) {
      throw new ThctlInstanceConnectionError(
        "THCTL_CONNECTION_REQUEST_STALE",
        "The instance connection request changed before it was decided.",
        409,
        { requestRef, actualRevision: record.view.revision },
      );
    }
    const existing = this.authorizations.get(caller);
    if (decision.decision === "approve" && !existing && this.authorizations.size >= MAX_CONNECTIONS) {
      throw new ThctlInstanceConnectionError(
        "THCTL_CONNECTION_LIMIT",
        "Too many Control Planes are authorized for this instance.",
        429,
      );
    }
    const now = this.now();
    record.view = { ...record.view, revision: record.view.revision + 1 };
    record.decisions.set(caller, {
      decision: decision.decision,
      decidedAt: rfc3339(now),
      revision: record.view.revision,
    });
    if (decision.decision === "approve") {
      const nextAuthorizationRevision = (this.authorizationRevisions.get(caller) || 0) + 1;
      this.authorizationRevisions.set(caller, nextAuthorizationRevision);
      if (existing) {
        existing.displayName = name;
        existing.authorizationRevision = nextAuthorizationRevision;
        existing.grantedAt = rfc3339(now);
        if (existing.connection.state !== "connected") existing.connection.state = "connecting";
        existing.expiresAt = undefined;
      } else {
        this.authorizations.set(caller, {
          controlPlaneId: caller,
          displayName: name,
          authorizationRevision: nextAuthorizationRevision,
          grantedAt: rfc3339(now),
          connection: { state: "connecting", generation: 0 },
        });
      }
    }
    this.bumpRevision();
    this.emitChanged();
    return {
      generation: this.generation,
      requestRef,
      decision: decision.decision,
      requestRevision: record.view.revision,
      snapshotRevision: this.revisionValue,
      decidedAt: rfc3339(now),
    };
  }

  revoke(
    controlPlaneId: string,
    revoked: ThctlInstanceConnectionRevoke,
  ): ThctlInstanceConnectionRevokeResult {
    const caller = trimmedIdentity(controlPlaneId, "Control Plane id");
    this.assertGeneration(revoked.expectedGeneration);
    const authorization = this.authorizations.get(caller);
    if (!authorization || authorization.authorizationRevision !== revoked.expectedAuthorizationRevision) {
      throw new ThctlInstanceConnectionError(
        "THCTL_CONNECTION_AUTHORIZATION_STALE",
        "The instance connection authorization is no longer current.",
        409,
        {
          controlPlaneId: caller,
          ...(authorization ? { actualAuthorizationRevision: authorization.authorizationRevision } : {}),
        },
      );
    }
    this.closeSocket(authorization, 4002, "Control Plane revoked its instance connection authorization.");
    this.authorizations.delete(caller);
    this.bumpRevision();
    this.emitChanged();
    return {
      generation: this.generation,
      controlPlaneId: caller,
      snapshotRevision: this.revisionValue,
      revokedAt: rfc3339(this.now()),
    };
  }

  /**
   * Attach the private Control Plane backend channel. A channel cannot be
   * opened for a Control Plane that has not been approved by the instance.
   */
  attachChannel(controlPlaneId: string, socket: ThctlConnectionChannelSocket, displayName?: string) {
    const caller = trimmedIdentity(controlPlaneId, "Control Plane id");
    const authorization = this.authorizations.get(caller);
    if (!authorization) {
      throw new ThctlInstanceConnectionError(
        "THCTL_CONNECTION_AUTHORIZATION_REQUIRED",
        "The Control Plane is not authorized to connect to this instance.",
        403,
        { controlPlaneId: caller },
      );
    }
    if (authorization.socket && authorization.socket !== socket) {
      this.closeSocket(authorization, 4001, "A newer instance connection channel replaced this one.");
    }
    if (displayName) authorization.displayName = trimmedIdentity(displayName, "Control Plane display name");
    authorization.socket = socket;
    authorization.connection = {
      state: "connected",
      generation: authorization.connection.generation + 1,
      connectedAt: rfc3339(this.now()),
    };
    this.bumpRevision();
    this.emitChanged();
    return { generation: this.generation, revision: this.revisionValue };
  }

  detachChannel(controlPlaneId: string, socket: ThctlConnectionChannelSocket) {
    const authorization = this.authorizations.get(controlPlaneId.trim());
    if (!authorization || authorization.socket !== socket) return false;
    authorization.socket = undefined;
    authorization.connection = {
      state: "disconnected",
      generation: authorization.connection.generation,
    };
    this.bumpRevision();
    this.emitChanged();
    return true;
  }

  cleanupSession(requesterSessionId: string) {
    const sessionId = requesterSessionId.trim();
    if (!sessionId) return 0;
    this.expire();
    let cancelled = 0;
    for (const record of this.requests.values()) {
      if (record.state !== "pending" || record.view.requesterSessionId !== sessionId) continue;
      record.state = "cancelled";
      record.view = { ...record.view, revision: record.view.revision + 1 };
      cancelled += 1;
    }
    if (cancelled) {
      this.bumpRevision();
      this.emitChanged();
    }
    return cancelled;
  }

  close() {
    for (const authorization of this.authorizations.values()) {
      this.closeSocket(authorization, 1001, "The controlled instance is shutting down.");
      authorization.socket = undefined;
    }
    this.listeners.clear();
  }

  private expire() {
    const now = this.now();
    let changed = false;
    for (const record of this.requests.values()) {
      if (record.state !== "pending" || record.expiresAtMs > now) continue;
      record.state = "expired";
      record.view = { ...record.view, revision: record.view.revision + 1 };
      changed = true;
    }
    if (changed) {
      this.bumpRevision();
      this.emitChanged();
    }
  }

  private pendingRequestCount() {
    let count = 0;
    for (const record of this.requests.values()) if (record.state === "pending") count += 1;
    return count;
  }

  private assertGeneration(expected: string) {
    if (expected !== this.generation) {
      throw new ThctlInstanceConnectionError(
        "THCTL_CONNECTION_GENERATION_STALE",
        "The controlled instance restarted; recover the authoritative snapshot.",
        409,
        { actualGeneration: this.generation },
      );
    }
  }

  private bumpRevision() {
    this.revisionValue += 1;
  }

  private changeNotice(): ThctlInstanceConnectionChange {
    return {
      type: "thctl.instance-connections.changed",
      instanceId: this.instanceId,
      generation: this.generation,
      revision: this.revisionValue,
    };
  }

  private emitChanged() {
    const change = this.changeNotice();
    for (const listener of this.listeners) {
      try {
        listener(change);
      } catch {
        // A consumer failure must not corrupt the instance-authoritative state.
      }
    }
  }

  private closeSocket(authorization: AuthorizationRecord, code: number, reason: string) {
    const socket = authorization.socket;
    authorization.socket = undefined;
    try {
      socket?.close(code, reason);
    } catch {
      // Already closed.
    }
  }
}

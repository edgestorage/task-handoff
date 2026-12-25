import type {
  ThctlInstanceConnectionToolInput,
  ThctlInstanceConnectionToolOutput,
} from "@task-handoff/protocol/thctl-instance-agent-tools";
import type { ThctlInstanceConnectionService } from "./thctl-instance-connection-service.ts";
import type { InternalSessionTriggers } from "../triggers/internal-session-triggers.ts";

const DEFAULT_CONNECTION_WAIT_MS = 60_000;

type Options = {
  connections: ThctlInstanceConnectionService;
  triggers?: InternalSessionTriggers;
  now?: () => number;
  connectionWaitMs?: number;
};

/**
 * MCP-facing adapter over the instance-authoritative connection service. It
 * never accepts caller-provided identity and only projects connection state
 * through the public tool model. Commands themselves run through ordinary
 * `thctl` processes and are not represented as MCP tools.
 */
export class ThctlInstanceAgentTools {
  private readonly connections: ThctlInstanceConnectionService;
  private readonly now: () => number;
  private readonly connectionWaitMs: number;
  private readonly triggers?: InternalSessionTriggers;

  constructor(options: Options) {
    this.connections = options.connections;
    this.triggers = options.triggers;
    this.now = options.now || Date.now;
    this.connectionWaitMs = options.connectionWaitMs ?? DEFAULT_CONNECTION_WAIT_MS;
  }

  async connection(
    requesterSessionId: string,
    input: ThctlInstanceConnectionToolInput = {},
    signal?: AbortSignal,
  ): Promise<ThctlInstanceConnectionToolOutput> {
    const continuation = this.triggers?.begin(requesterSessionId);
    let armed = false;
    try {
      const waiting = this.connections.authorizedConnections().length === 0;
      const output = await this.request(requesterSessionId, input, signal);
      const requestRef = output.requestRef;
      if (continuation && waiting && !signal?.aborted && requestRef && (output.status === "pending"
        || (output.status === "granted" && !output.connections.some((entry) => entry.state === "connected")))) {
        armed = continuation.arm(
          () => this.connections.continuationState(requestRef, requesterSessionId),
          "THCTL",
          "The approved thctl connection is ready. Continue the task that was waiting for this authorization. Do not replay completed operations.",
        );
        if (armed) output.message = "End this turn and tell the user you are waiting for the thctl connection. This session will resume automatically once approved and connected. Do not poll or request access again.";
      }
      return output;
    } finally {
      if (!armed) continuation?.cancel();
    }
  }

  private async request(requesterSessionId: string, input: ThctlInstanceConnectionToolInput, signal?: AbortSignal) {
    if (this.connections.authorizedConnections().length > 0) {
      return this.connectionOutput(requesterSessionId);
    }

    let outcome = this.connections.latestRequestForSession(requesterSessionId);
    const definitive = outcome && this.definitiveOutcomeMessage(outcome);
    if (definitive && !input.retry) return this.connectionOutput(requesterSessionId, outcome);

    if (!input.retry && outcome?.state === "pending") {
      await this.waitForAuthorization(requesterSessionId, outcome.expiresAt, signal);
      return this.connectionOutput(requesterSessionId);
    }

    const request = this.connections.requestConnection(requesterSessionId);
    await this.waitForAuthorization(requesterSessionId, request.expiresAt, signal);
    outcome = this.connections.requestOutcome(request.requestRef);
    return this.connectionOutput(requesterSessionId, outcome);
  }

  private connectionOutput(
    requesterSessionId: string,
    outcome = this.connections.latestRequestForSession(requesterSessionId),
  ): ThctlInstanceConnectionToolOutput {
    const defaultControlPlaneId = this.connections.defaultControlPlaneId();
    const connections = this.connections.authorizedConnections().map((connection) => ({
      controlPlaneId: connection.controlPlaneId,
      displayName: connection.displayName,
      state: connection.state,
      ...(connection.expiresAt ? { expiresAt: connection.expiresAt } : {}),
    }));
    if (connections.length > 0) {
      const connected = connections.filter((connection) => connection.state === "connected");
      const defaultConnection = defaultControlPlaneId
        ? connections.find((connection) => connection.controlPlaneId === defaultControlPlaneId)
        : undefined;
      const select = defaultControlPlaneId
        ? defaultConnection?.state === "connected"
          ? "Run ordinary `thctl` commands in this AI Session shell; they use the default Control Plane automatically."
          : "The default Control Plane is not connected. Reconnect it in the instance connection panel; ordinary `thctl` commands will not fall back to another Control Plane."
        : connected.length === 1
          ? "Run ordinary `thctl` commands in this AI Session shell."
          : connected.length > 1
            ? "Choose a default Control Plane in the instance connection panel, or set TASK_HANDOFF_THCTL_CONTROL_PLANE_ID for an explicit one-off override."
            : connections.every((connection) => connection.state === "disconnected")
              ? "An instance connection is already authorized. Reconnect that Control Plane in the instance connection panel; a new approval is not required."
              : "The approved Control Plane connection is still being established.";
      return {
        status: "granted",
        ...(outcome ? { requestRef: outcome.requestRef } : {}),
        ...(defaultControlPlaneId ? { defaultControlPlaneId } : {}),
        connections,
        pendingRequests: [],
        message: select,
      };
    }
    const definitive = outcome ? this.definitiveOutcomeMessage(outcome) : undefined;
    if (definitive) return definitive;
    const pending = outcome?.state === "pending" && Date.parse(outcome.expiresAt) > this.now();
    return {
      status: pending ? "pending" : "unavailable",
      ...(outcome ? { requestRef: outcome.requestRef } : {}),
      connections: [],
      pendingRequests: pending && outcome
        ? [{ requestRef: outcome.requestRef, createdAt: outcome.createdAt, expiresAt: outcome.expiresAt }]
        : [],
      message: pending
        ? "Approve this instance in a Control Plane approval center, then call thctl_instance_connection again."
        : "No Control Plane connection is available. Call thctl_instance_connection to request access.",
    };
  }

  private definitiveOutcomeMessage(
    outcome: NonNullable<ReturnType<ThctlInstanceConnectionService["requestOutcome"]>>,
  ): ThctlInstanceConnectionToolOutput | undefined {
    if (outcome.state === "expired") {
      return {
        status: "expired",
        requestRef: outcome.requestRef,
        connections: [],
        pendingRequests: [],
        message: "The instance connection approval expired. Call thctl_instance_connection with retry=true when the user wants to request a new approval.",
      };
    }
    if (outcome.state === "cancelled") {
      return {
        status: "cancelled",
        requestRef: outcome.requestRef,
        connections: [],
        pendingRequests: [],
        message: "The AI Session closed before the instance connection was approved. Call thctl_instance_connection with retry=true to request a new approval.",
      };
    }
    if (outcome.state === "decided" && outcome.decisions.length > 0 && outcome.decisions.every((entry) => entry.decision === "deny")) {
      return {
        status: "denied",
        requestRef: outcome.requestRef,
        connections: [],
        pendingRequests: [],
        message: "The available Control Plane denied this instance connection. Call thctl_instance_connection with retry=true only when the user wants to request a new approval.",
      };
    }
    return undefined;
  }

  private async waitForAuthorization(requesterSessionId: string, expiresAt: string, signal?: AbortSignal) {
    if (this.connectionWaitMs <= 0 || signal?.aborted) return;
    const deadline = Math.min(Date.parse(expiresAt), this.now() + this.connectionWaitMs);
    if (!Number.isFinite(deadline) || deadline <= this.now()) return;
    await new Promise<void>((resolve) => {
      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        unsubscribe();
        signal?.removeEventListener("abort", finish);
        resolve();
      };
      const timer = setTimeout(finish, Math.max(0, deadline - this.now()));
      timer.unref?.();
      const unsubscribe = this.connections.subscribe(() => {
        const ready = this.connections.authorizedConnections().some((entry) => entry.state === "connected" && entry.socket);
        const outcome = this.connections.latestRequestForSession(requesterSessionId);
        if (ready || (outcome && this.definitiveOutcomeMessage(outcome))) finish();
      });
      signal?.addEventListener("abort", finish, { once: true });
    });
  }
}

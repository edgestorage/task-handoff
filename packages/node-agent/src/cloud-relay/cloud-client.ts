import {
  NODE_RELAY_ADAPTIVE_SELECTION_UNSUPPORTED_CODE,
  NODE_RELAY_CAPABILITIES_HEADER,
  NODE_RELAY_PROBE_TARGET_LIMIT,
  NODE_RELAY_FAILED_CONTROL_PLANE_IDS_HEADER,
  NODE_RELAY_TRUST_RETRY_CAPABILITY,
  NodeRelayAllocationResponseSchema,
  NodeRelayAccountHintSchema,
  NodeRelayAllocationRequestV2Schema,
  NodeRelayBindingRedemptionRequestSchema,
  NodeRelayBindingRedemptionSchema,
  NodeRelayCredentialRenewalRequestSchema,
  NodeRelayCredentialSchema,
  NodeRelayProbeTargetsRequestSchema,
  NodeRelayProbeTargetsResponseSchema,
  type NodeRelayProbeEvidence,
  type NodeRelayProbeTarget,
  type NodeRelayNodeAllocation,
} from "@task-handoff/cloud-contracts";
import { nodeRelayFingerprint } from "@task-handoff/runtime-shared/cloud-relay/node-relay-session";

const REQUEST_TIMEOUT_MS = 15_000;

export type CloudRelayRedemption = {
  nodeHandle: string;
  accountId: string;
  serviceOrigin: string;
  credential: string;
  credentialExpiresAt: string;
  serviceSigningKey?: { kid: string; publicKey: string };
};

function normalizedOrigin(value: string) {
  return new URL(value).origin;
}

function originFailureStatus(status: number) {
  return status === 408 || status === 425 || status === 429 || status >= 500;
}

/**
 * The node-facing Coordinator API: redemption, credential renewal, allocation
 * snapshots and unbind. Every request is a plain outbound HTTPS call; nothing
 * here ever exposes a node endpoint, an instance or a local path.
 */
export class NodeRelayCloudClient {
  private readonly cloudOrigin: string | (() => string);
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;
  private readonly onOriginSuccess?: (origin: string) => void;
  private readonly onOriginFailure?: (origin: string, error: unknown) => void;

  constructor(options: {
    cloudOrigin: string | (() => string);
    fetchImpl?: typeof fetch;
    timeoutMs?: number;
    onOriginSuccess?: (origin: string) => void;
    onOriginFailure?: (origin: string, error: unknown) => void;
  }) {
    this.cloudOrigin = options.cloudOrigin;
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.timeoutMs = options.timeoutMs ?? REQUEST_TIMEOUT_MS;
    this.onOriginSuccess = options.onOriginSuccess;
    this.onOriginFailure = options.onOriginFailure;
  }

  get origin() {
    return normalizedOrigin(typeof this.cloudOrigin === "function" ? this.cloudOrigin() : this.cloudOrigin);
  }

  async redeem(input: { bindingToken: string; nodeId: string; publicKey: string; displayName?: string }): Promise<CloudRelayRedemption> {
    const body = NodeRelayBindingRedemptionRequestSchema.parse({
      token: input.bindingToken,
      nodeId: input.nodeId,
      nodePublicKey: input.publicKey,
      nodePublicKeyFingerprint: nodeRelayFingerprint(input.publicKey),
      ...(input.displayName ? { displayName: input.displayName } : {}),
    });
    return this.post("/api/v1/node-relay/v1/redeem", body, {}, (data) => NodeRelayBindingRedemptionSchema.parse(data));
  }

  async renew(credential: string) {
    const body = NodeRelayCredentialRenewalRequestSchema.parse({ credential });
    return this.post("/api/v1/node-relay/v1/credential/renew", body, { credential }, (data) => NodeRelayCredentialSchema.parse(data));
  }

  async allocations(credential: string, input: { nodeId: string; controlPlaneId?: string; refreshControlPlaneIds?: string[]; failedControlPlaneIds?: string[] }): Promise<NodeRelayNodeAllocation[]> {
    return this.post("/api/v1/node-relay/v1/allocations", {
      nodeId: input.nodeId,
      ...(input.controlPlaneId ? { controlPlaneId: input.controlPlaneId } : {}),
      ...(input.refreshControlPlaneIds?.length ? { refreshControlPlaneIds: input.refreshControlPlaneIds } : {}),
    }, { credential, advertiseCapabilities: true, failedControlPlaneIds: input.failedControlPlaneIds }, (data) => NodeRelayAllocationResponseSchema.parse(data).allocations);
  }

  async probeTargets(credential: string, input: { nodeId: string; controlPlaneIds?: string[] }): Promise<NodeRelayProbeTarget[]> {
    const body = NodeRelayProbeTargetsRequestSchema.parse({
      maxTargets: NODE_RELAY_PROBE_TARGET_LIMIT,
      nodeId: input.nodeId,
      ...(input.controlPlaneIds?.length ? { controlPlaneIds: input.controlPlaneIds } : {}),
    });
    return this.post("/api/v1/node-relay/v2/probe-targets", body, { credential, advertiseCapabilities: true }, (data) => NodeRelayProbeTargetsResponseSchema.parse(data).targets);
  }

  async allocationsV2(credential: string, input: { nodeId: string; controlPlaneId?: string; refreshControlPlaneIds?: string[]; failedControlPlaneIds?: string[]; probeEvidence?: NodeRelayProbeEvidence }): Promise<NodeRelayNodeAllocation[]> {
    const body = NodeRelayAllocationRequestV2Schema.parse({
      nodeId: input.nodeId,
      ...(input.controlPlaneId ? { controlPlaneId: input.controlPlaneId } : {}),
      ...(input.refreshControlPlaneIds?.length ? { refreshControlPlaneIds: input.refreshControlPlaneIds } : {}),
      ...(input.probeEvidence ? { probeEvidence: input.probeEvidence } : {}),
    });
    return this.post("/api/v1/node-relay/v2/allocations", body, { credential, advertiseCapabilities: true, failedControlPlaneIds: input.failedControlPlaneIds }, (data) => NodeRelayAllocationResponseSchema.parse(data).allocations);
  }

  async accountHint(credential: string) {
    return this.post("/api/v1/node-relay/v1/account", {}, { credential }, (data) => NodeRelayAccountHintSchema.parse(data));
  }

  async unbind(credential: string) {
    const body = NodeRelayCredentialRenewalRequestSchema.parse({ credential });
    return this.post("/api/v1/node-relay/v1/unbind", body, { credential }, (data) => Boolean((data as { unbound?: unknown })?.unbound));
  }

  private async post<T>(
    path: string,
    body: unknown,
    options: { credential?: string; advertiseCapabilities?: boolean; failedControlPlaneIds?: string[] },
    parse: (data: unknown) => T,
  ): Promise<T> {
    const origin = this.origin;
    let response: Response;
    try {
      response = await this.fetchImpl(new URL(path, origin).toString(), {
        method: "POST",
        headers: {
          "content-type": "application/json",
          ...(options.credential ? { authorization: `Bearer ${options.credential}` } : {}),
          ...(options.advertiseCapabilities ? { [NODE_RELAY_CAPABILITIES_HEADER]: NODE_RELAY_TRUST_RETRY_CAPABILITY } : {}),
          ...(options.failedControlPlaneIds?.length ? { [NODE_RELAY_FAILED_CONTROL_PLANE_IDS_HEADER]: options.failedControlPlaneIds.join(",") } : {}),
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (cause) {
      const error = cloudRelayClientError("NODE_AGENT_CLOUD_RELAY_UNREACHABLE", cause instanceof Error ? cause.message : String(cause));
      this.onOriginFailure?.(origin, error);
      throw error;
    }
    let payload: { data?: unknown; error?: { code?: unknown; message?: unknown } } = {};
    try {
      payload = await response.json() as typeof payload;
    } catch (cause) {
      if (response.ok) {
        const error = cloudRelayClientError("NODE_AGENT_CLOUD_RELAY_RESPONSE_INVALID", "Cloud relay returned an invalid JSON response.");
        this.onOriginFailure?.(origin, error);
        throw error;
      }
    }
    if (!response.ok) {
      const code = typeof payload.error?.code === "string" ? payload.error.code : `NODE_AGENT_CLOUD_RELAY_HTTP_${response.status}`;
      const message = typeof payload.error?.message === "string" ? payload.error.message : `Cloud relay request failed with HTTP ${response.status}.`;
      const retryAfterMs = parseRetryAfter(response.headers.get("retry-after"));
      const error = Object.assign(cloudRelayClientError(code, message), {
        statusCode: response.status,
        unsupported: isAdaptiveSelectionUnsupported(response.status, code, message),
        ...(retryAfterMs !== undefined ? { retryAfterMs } : {}),
      });
      if (originFailureStatus(response.status)) this.onOriginFailure?.(origin, error);
      throw error;
    }
    let data: T;
    try {
      data = parse(payload.data);
    } catch (error) {
      this.onOriginFailure?.(origin, error);
      throw error;
    }
    this.onOriginSuccess?.(origin);
    return data;
  }
}

/** Retry-After is either delta-seconds or an HTTP date; invalid values are ignored. */
export function parseRetryAfter(value: string | null, now = Date.now()): number | undefined {
  if (!value) return undefined;
  const trimmed = value.trim();
  if (/^\d+$/.test(trimmed)) return Math.max(0, Number(trimmed) * 1_000);
  const at = Date.parse(trimmed);
  return Number.isFinite(at) ? Math.max(0, at - now) : undefined;
}

/**
 * Only an explicit capability signal or a real missing route may disable the
 * v2 path. A business 404 (for example a missing pairing) must stay retryable,
 * otherwise one transient error would pin the node to v1 for that origin.
 */
function isAdaptiveSelectionUnsupported(status: number, code: string, message: string) {
  if (code === NODE_RELAY_ADAPTIVE_SELECTION_UNSUPPORTED_CODE || status === 405) return true;
  return status === 404 && code === "NOT_FOUND" && /route not found/i.test(message);
}

export function cloudRelayClientError(code: string, message: string) {
  return Object.assign(new Error(message), { code });
}

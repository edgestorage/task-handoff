import { z } from "zod";

/** Public Control Plane <-> controlled-instance contract for thctl connections. */
export const THCTL_INSTANCE_CONNECTIONS_PROTOCOL_VERSION = "2026-11-26";

/** Dedicated managed transport exposed by a controlled instance. */
export const THCTL_INSTANCE_CONNECTIONS_PATH = "/api/thctl-instance-connections";
export const THCTL_INSTANCE_CONNECTIONS_SNAPSHOT_PATH = THCTL_INSTANCE_CONNECTIONS_PATH;
/** Private Control Plane backend channel; never exposed through the generic instance proxy. */
export const THCTL_INSTANCE_CONNECTIONS_PRIVATE_CHANNEL_PATH = "/api/internal/thctl-instance-connection";
export const THCTL_INSTANCE_CONNECTIONS_WEBSOCKET_SUBPROTOCOL = `task-handoff.thctl-instance.${THCTL_INSTANCE_CONNECTIONS_PROTOCOL_VERSION}`;
export const THCTL_INSTANCE_CONNECTIONS_CONTROL_PLANE_HEADER = "x-task-handoff-control-plane-id";
export const THCTL_INSTANCE_CONNECTIONS_USER_HEADER = "x-task-handoff-user-id";

/** Additive capability for the multiplexed HTTP/WebSocket stream transport. */
export const THCTL_INSTANCE_STREAM_TRANSPORT_PROTOCOL_VERSION = "2026-11-26";
export const THCTL_INSTANCE_STREAM_TRANSPORT_MAX_FRAME_BYTES = 128 * 1024;
export const THCTL_INSTANCE_STREAM_TRANSPORT_MAX_STREAMS = 64;

export function thctlInstanceConnectionDecisionPath(requestRef: string) {
  return `${THCTL_INSTANCE_CONNECTIONS_PATH}/requests/${encodeURIComponent(requestRef)}/decision`;
}

export function thctlInstanceConnectionRevokePath(controlPlaneId: string) {
  return `${THCTL_INSTANCE_CONNECTIONS_PATH}/connections/${encodeURIComponent(controlPlaneId)}`;
}

export const THCTL_INSTANCE_CONNECTIONS_DEFAULT_PATH = `${THCTL_INSTANCE_CONNECTIONS_PATH}/default`;
export const THCTL_INSTANCE_CONNECTIONS_CONNECT_PATH = `${THCTL_INSTANCE_CONNECTIONS_PATH}/connect`;

const ProtocolVersionSchema = z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/);
const IdSchema = z.string().trim().min(1).max(160);
const RequestRefSchema = z.string().trim().min(1).max(240);
const TimestampSchema = z.string().datetime();
const RevisionSchema = z.number().int().nonnegative();
const ControlPlaneAddressSchema = z.string().trim().min(1).max(255);

export const ThctlInstanceStreamTransportCapabilitiesSchema = z.object({
  supported: z.boolean().default(false),
  protocolVersion: ProtocolVersionSchema.optional(),
  maxFrameBytes: z.number().int().min(1_024).max(1024 * 1024).optional(),
  maxStreams: z.number().int().min(1).max(256).optional(),
}).strip();

export type ThctlInstanceStreamTransportCapabilities = {
  supported: boolean;
  protocolVersion?: string;
  maxFrameBytes: number;
  maxStreams: number;
};

export function unsupportedThctlInstanceStreamTransportCapabilities(): ThctlInstanceStreamTransportCapabilities {
  return {
    supported: false,
    maxFrameBytes: THCTL_INSTANCE_STREAM_TRANSPORT_MAX_FRAME_BYTES,
    maxStreams: THCTL_INSTANCE_STREAM_TRANSPORT_MAX_STREAMS,
  };
}

export function normalizeThctlInstanceStreamTransportCapabilities(capabilities: unknown): ThctlInstanceStreamTransportCapabilities {
  const parsed = ThctlInstanceStreamTransportCapabilitiesSchema.safeParse(capabilities);
  if (!parsed.success || parsed.data.supported !== true || parsed.data.protocolVersion !== THCTL_INSTANCE_STREAM_TRANSPORT_PROTOCOL_VERSION) {
    return unsupportedThctlInstanceStreamTransportCapabilities();
  }
  return {
    supported: true,
    protocolVersion: THCTL_INSTANCE_STREAM_TRANSPORT_PROTOCOL_VERSION,
    maxFrameBytes: Math.min(parsed.data.maxFrameBytes ?? THCTL_INSTANCE_STREAM_TRANSPORT_MAX_FRAME_BYTES, THCTL_INSTANCE_STREAM_TRANSPORT_MAX_FRAME_BYTES),
    maxStreams: Math.min(parsed.data.maxStreams ?? THCTL_INSTANCE_STREAM_TRANSPORT_MAX_STREAMS, THCTL_INSTANCE_STREAM_TRANSPORT_MAX_STREAMS),
  };
}

export const ThctlInstanceConnectionProviderSchema = z.enum(["codex", "opencode"]);
export type ThctlInstanceConnectionProvider = z.infer<typeof ThctlInstanceConnectionProviderSchema>;

const THCTL_INSTANCE_CONNECTION_PROVIDERS = ThctlInstanceConnectionProviderSchema.options;
const WireProviderSchema = z.string().trim().min(1).max(64);
const WireScopeSchema = z.string().trim().min(1).max(64);

export const ThctlInstanceConnectionsCapabilitiesSchema = z.object({
  supported: z.boolean().default(false),
  protocolVersion: ProtocolVersionSchema.optional(),
  contractVersion: z.string().trim().min(1).max(64).optional(),
  providers: z.array(WireProviderSchema).max(32).default([]),
  authorizationScopes: z.array(WireScopeSchema).max(8).default(["instance"]),
  defaultSelection: z.boolean().default(false),
  activeConnect: z.boolean().default(false),
  streamTransport: ThctlInstanceStreamTransportCapabilitiesSchema.optional(),
}).strip();

type ThctlInstanceConnectionsCapabilitiesWire = z.infer<typeof ThctlInstanceConnectionsCapabilitiesSchema>;

export type ThctlInstanceConnectionsCapabilities = Omit<
  ThctlInstanceConnectionsCapabilitiesWire,
  "providers" | "authorizationScopes" | "streamTransport"
> & {
  providers: ThctlInstanceConnectionProvider[];
  authorizationScopes: "instance"[];
  streamTransport: ThctlInstanceStreamTransportCapabilities;
};

export function unsupportedThctlInstanceConnectionsCapabilities(): ThctlInstanceConnectionsCapabilities & {
  providers: ThctlInstanceConnectionProvider[];
  authorizationScopes: "instance"[];
} {
  return {
    supported: false,
    providers: [],
    authorizationScopes: [],
    defaultSelection: false,
    activeConnect: false,
    streamTransport: unsupportedThctlInstanceStreamTransportCapabilities(),
  };
}

/**
 * Normalize the additive capability before any caller decides to request,
 * subscribe, or render this domain. A missing or future protocol version is
 * unsupported here; it must not affect unrelated instance capabilities.
 */
export function normalizeThctlInstanceConnectionsCapabilities(capabilities: unknown): ThctlInstanceConnectionsCapabilities {
  const parsed = ThctlInstanceConnectionsCapabilitiesSchema.safeParse(capabilities);
  if (!parsed.success || parsed.data.supported !== true) return unsupportedThctlInstanceConnectionsCapabilities();
  if (parsed.data.protocolVersion !== THCTL_INSTANCE_CONNECTIONS_PROTOCOL_VERSION) {
    return unsupportedThctlInstanceConnectionsCapabilities();
  }
  return {
    ...parsed.data,
    providers: [...new Set(parsed.data.providers.filter(
      (provider): provider is ThctlInstanceConnectionProvider => THCTL_INSTANCE_CONNECTION_PROVIDERS.includes(provider as ThctlInstanceConnectionProvider),
    ))],
    authorizationScopes: parsed.data.authorizationScopes.filter((scope): scope is "instance" => scope === "instance"),
    streamTransport: normalizeThctlInstanceStreamTransportCapabilities(parsed.data.streamTransport),
  };
}

export function supportsThctlInstanceConnections(capabilities: unknown) {
  return normalizeThctlInstanceConnectionsCapabilities(capabilities).supported;
}

export function supportsThctlInstanceStreamTransport(capabilities: unknown) {
  return normalizeThctlInstanceConnectionsCapabilities(capabilities).streamTransport.supported;
}

export function supportsThctlInstanceDefaultSelection(capabilities: unknown) {
  return normalizeThctlInstanceConnectionsCapabilities(capabilities).defaultSelection;
}

export function supportsThctlInstanceActiveConnect(capabilities: unknown) {
  return normalizeThctlInstanceConnectionsCapabilities(capabilities).activeConnect;
}

export const ThctlInstanceConnectionRequestViewSchema = z.object({
  requestRef: RequestRefSchema,
  revision: RevisionSchema,
  /** Display origin only; never used for ownership, selection, or authorization. */
  requesterSessionId: IdSchema,
  scope: z.literal("instance"),
  createdAt: TimestampSchema,
  expiresAt: TimestampSchema,
}).strip().superRefine((request, context) => {
  if (Date.parse(request.expiresAt) <= Date.parse(request.createdAt)) {
    context.addIssue({ code: "custom", path: ["expiresAt"], message: "expiresAt must be later than createdAt." });
  }
});

export type ThctlInstanceConnectionRequestView = z.infer<typeof ThctlInstanceConnectionRequestViewSchema>;

export const ThctlInstanceConnectionStateSchema = z.enum(["connecting", "connected", "disconnected"]);
export type ThctlInstanceConnectionState = z.infer<typeof ThctlInstanceConnectionStateSchema>;

export const ThctlInstanceAuthorizedControlPlaneSchema = z.object({
  controlPlaneId: IdSchema,
  displayName: z.string().trim().min(1).max(160),
  /** Optional display address reported by the Control Plane; never used for routing. */
  address: ControlPlaneAddressSchema.optional(),
  scope: z.literal("instance"),
  authorizationRevision: RevisionSchema,
  grantedAt: TimestampSchema,
  expiresAt: TimestampSchema.optional(),
  connection: z.object({
    state: ThctlInstanceConnectionStateSchema,
    generation: z.number().int().nonnegative(),
    connectedAt: TimestampSchema.optional(),
  }).strip(),
}).strip();

export type ThctlInstanceAuthorizedControlPlane = z.infer<typeof ThctlInstanceAuthorizedControlPlaneSchema>;

/**
 * Authority projection consumed by every Control Plane. `generation` changes
 * when the instance process restarts; `revision` is monotonic inside one
 * generation. WebSocket notifications carry only these identifiers and force
 * the consumer to recover this snapshot after a gap.
 */
export const ThctlInstanceConnectionSnapshotSchema = z.object({
  protocolVersion: z.literal(THCTL_INSTANCE_CONNECTIONS_PROTOCOL_VERSION),
  instanceId: IdSchema,
  generation: IdSchema,
  revision: RevisionSchema,
  defaultControlPlaneId: IdSchema.optional(),
  defaultControlPlaneRevision: RevisionSchema.default(0),
  pendingRequests: z.array(ThctlInstanceConnectionRequestViewSchema).max(32),
  connections: z.array(ThctlInstanceAuthorizedControlPlaneSchema).max(32),
}).strip();

export type ThctlInstanceConnectionSnapshot = z.infer<typeof ThctlInstanceConnectionSnapshotSchema>;

export function normalizeThctlInstanceConnectionSnapshot(snapshot: unknown) {
  const parsed = ThctlInstanceConnectionSnapshotSchema.safeParse(snapshot);
  if (!parsed.success) return undefined;
  const seenControlPlanes = new Set<string>();
  const connections = parsed.data.connections.filter((connection) => {
    if (seenControlPlanes.has(connection.controlPlaneId)) return false;
    seenControlPlanes.add(connection.controlPlaneId);
    return true;
  });
  const defaultControlPlaneId = parsed.data.defaultControlPlaneId
    && connections.some((connection) => connection.controlPlaneId === parsed.data.defaultControlPlaneId)
    ? parsed.data.defaultControlPlaneId
    : undefined;
  return ThctlInstanceConnectionSnapshotSchema.parse({
    ...parsed.data,
    ...(defaultControlPlaneId ? { defaultControlPlaneId } : { defaultControlPlaneId: undefined }),
    pendingRequests: [...parsed.data.pendingRequests].sort((left, right) => left.createdAt.localeCompare(right.createdAt) || left.requestRef.localeCompare(right.requestRef)),
    connections: connections.sort((left, right) => left.displayName.localeCompare(right.displayName) || left.controlPlaneId.localeCompare(right.controlPlaneId)),
  });
}

export const ThctlInstanceConnectionDecisionSchema = z.object({
  decision: z.enum(["approve", "deny"]),
  expectedGeneration: IdSchema,
  expectedRequestRevision: RevisionSchema,
}).strict();

export type ThctlInstanceConnectionDecision = z.infer<typeof ThctlInstanceConnectionDecisionSchema>;

export const ThctlInstanceConnectionDecisionResultSchema = z.object({
  generation: IdSchema,
  requestRef: RequestRefSchema,
  decision: z.enum(["approve", "deny"]),
  requestRevision: RevisionSchema,
  snapshotRevision: RevisionSchema,
  decidedAt: TimestampSchema,
}).strip();

export type ThctlInstanceConnectionDecisionResult = z.infer<typeof ThctlInstanceConnectionDecisionResultSchema>;

export const ThctlInstanceConnectionRevokeSchema = z.object({
  expectedGeneration: IdSchema,
  expectedAuthorizationRevision: RevisionSchema,
}).strict();

export type ThctlInstanceConnectionRevoke = z.infer<typeof ThctlInstanceConnectionRevokeSchema>;

export const ThctlInstanceConnectionRevokeResultSchema = z.object({
  generation: IdSchema,
  controlPlaneId: IdSchema,
  snapshotRevision: RevisionSchema,
  revokedAt: TimestampSchema,
}).strip();

export type ThctlInstanceConnectionRevokeResult = z.infer<typeof ThctlInstanceConnectionRevokeResultSchema>;

export const ThctlInstanceConnectionDefaultSchema = z.object({
  expectedGeneration: IdSchema,
  expectedDefaultRevision: RevisionSchema,
}).strict();

export type ThctlInstanceConnectionDefault = z.infer<typeof ThctlInstanceConnectionDefaultSchema>;

export const ThctlInstanceConnectionConnectSchema = z.object({
  expectedGeneration: IdSchema,
}).strict();

export type ThctlInstanceConnectionConnect = z.infer<typeof ThctlInstanceConnectionConnectSchema>;

export const ThctlInstanceConnectionConnectAuthorizeSchema = z.object({
  expectedGeneration: IdSchema,
  displayName: z.string().trim().min(1).max(160),
  address: ControlPlaneAddressSchema.optional(),
}).strict();

export type ThctlInstanceConnectionConnectAuthorize = z.infer<typeof ThctlInstanceConnectionConnectAuthorizeSchema>;

export const ThctlInstanceConnectionConnectResultSchema = z.object({
  generation: IdSchema,
  controlPlaneId: IdSchema,
  authorizationRevision: RevisionSchema,
  snapshotRevision: RevisionSchema,
  authorizedAt: TimestampSchema,
}).strip();

export type ThctlInstanceConnectionConnectResult = z.infer<typeof ThctlInstanceConnectionConnectResultSchema>;

export const ThctlInstanceConnectionDefaultResultSchema = z.object({
  generation: IdSchema,
  controlPlaneId: IdSchema,
  defaultRevision: RevisionSchema,
  snapshotRevision: RevisionSchema,
  setAt: TimestampSchema,
}).strip();

export type ThctlInstanceConnectionDefaultResult = z.infer<typeof ThctlInstanceConnectionDefaultResultSchema>;

/** WebSocket payload is an invalidation notice, never an authoritative state copy. */
export const ThctlInstanceConnectionsChangedEventSchema = z.object({
  type: z.literal("thctl.instance-connections.changed"),
  instanceId: IdSchema,
  generation: IdSchema,
  revision: RevisionSchema,
}).strip();

export type ThctlInstanceConnectionsChangedEvent = z.infer<typeof ThctlInstanceConnectionsChangedEventSchema>;

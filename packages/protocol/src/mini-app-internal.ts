import { z } from "zod";
import {
  MINI_APP_PROTOCOL_VERSION as FULL_STACK_MINI_APP_PROTOCOL_VERSION,
  MiniAppArtifactFileSchema,
  MiniAppBackendArtifactRefSchema,
  MiniAppBackendStatusSchema,
  MiniAppCapabilitySchema,
  MiniAppClientInvokeInputSchema,
  MiniAppDigestSchema,
  MiniAppEngineCapabilitySchema,
  MiniAppFrontendArtifactRefSchema,
  MiniAppInvokeOutcomeSchema,
  MiniAppManifestSchema,
  MINI_APP_MANIFEST_FILE,
  isSafeMiniAppPackagePath,
  parseMiniAppManifest,
  type MiniAppArtifactFile,
  type MiniAppBackendArtifactRef,
  type MiniAppBackendStatus,
  type MiniAppEngineCapability,
  type MiniAppFrontendArtifactRef,
  type MiniAppInvokeOutcome,
  type MiniAppManifest,
} from "@task-handoff/mini-app-protocol";

/**
 * Wire models for instance-owned mini apps. Package bytes and the private
 * storage layout stay inside the controlled instance; these schemas only
 * describe what crosses the API and Bridge boundaries.
 */
export const MINI_APP_PROTOCOL_VERSION = FULL_STACK_MINI_APP_PROTOCOL_VERSION;
export const MINI_APP_PACKAGE_SCHEMA_VERSION = 1;
export const MINI_APP_PACKAGE_MANIFEST_FILE = MINI_APP_MANIFEST_FILE;
export const MINI_APP_DEFAULT_MAX_ACTIVE_APPS = 20;
export const MINI_APP_DEFAULT_IDLE_ARCHIVE_AFTER_MS = 30 * 24 * 60 * 60 * 1_000;
export const MINI_APP_OPENING_LEASE_TTL_MS = 2 * 60 * 1_000;
export const MINI_APP_BRIDGE_SESSION_TTL_MS = 30 * 60 * 1_000;

export const MiniAppBridgeCapabilitiesSchema = z
  .object({
    invoke: z.boolean().default(false),
    cancel: z.boolean().default(false),
    catalog: z.boolean().default(false),
  })
  .passthrough();
export type MiniAppBridgeCapabilities = z.infer<typeof MiniAppBridgeCapabilitiesSchema>;

/** Additive instance capability. Absence disables mini-app entries and calls. */
export const MiniAppCapabilitiesSchema = z
  .object({
    protocolVersion: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    renderers: z.array(z.string().trim().min(1).max(64)).default([]),
    engines: z.array(MiniAppEngineCapabilitySchema).max(32).default([]),
    bridge: MiniAppBridgeCapabilitiesSchema.default({ invoke: false, cancel: false, catalog: false }),
  })
  .passthrough();
export type MiniAppCapabilities = z.infer<typeof MiniAppCapabilitiesSchema>;

export function unsupportedMiniAppCapabilities(): MiniAppCapabilities {
  return {
    protocolVersion: MINI_APP_PROTOCOL_VERSION,
    renderers: [],
    engines: [],
    bridge: { invoke: false, cancel: false, catalog: false },
  };
}

/** Capability for an instance that hosts built web frontend and optional backend packages. */
export function supportedMiniAppCapabilities(options: { engines?: readonly MiniAppEngineCapability[] } = {}): MiniAppCapabilities {
  return {
    protocolVersion: MINI_APP_PROTOCOL_VERSION,
    renderers: ["web"],
    engines: (options.engines || []).map((engine) => MiniAppEngineCapabilitySchema.parse(engine)),
    bridge: { invoke: true, cancel: true, catalog: true },
  };
}

export const MiniAppEventType = {
  Changed: "mini-app.changed",
} as const;

export const MiniAppArtifactDigestSchema = MiniAppDigestSchema;
export type MiniAppArtifactDigest = z.infer<typeof MiniAppArtifactDigestSchema>;

export {
  MiniAppArtifactFileSchema,
  MiniAppBackendArtifactRefSchema,
  MiniAppFrontendArtifactRefSchema,
  type MiniAppArtifactFile,
  type MiniAppBackendArtifactRef,
  type MiniAppBackendStatus,
  type MiniAppFrontendArtifactRef,
  type MiniAppInvokeOutcome,
};

/**
 * Private node-agent → controlled-instance garbage collection contract. The
 * instance only removes content that is not referenced by the authoritative
 * node-agent index and has exceeded a safety grace period.
 */
export const MiniAppPackageGcInputSchema = z
  .object({
    liveManifestDigests: z.array(MiniAppArtifactDigestSchema).max(100_000),
    liveFrontendDigests: z.array(MiniAppArtifactDigestSchema).max(100_000),
    liveBackendDigests: z.array(MiniAppArtifactDigestSchema).max(100_000),
    minimumAgeMs: z.number().int().nonnegative().max(7 * 24 * 60 * 60 * 1_000).default(10 * 60_000),
  })
  .strict();
export type MiniAppPackageGcInput = z.infer<typeof MiniAppPackageGcInputSchema>;

export const MiniAppPackageGcResultSchema = z
  .object({
    removedManifestDigests: z.array(MiniAppArtifactDigestSchema),
    removedFrontendDigests: z.array(MiniAppArtifactDigestSchema),
    removedBackendDigests: z.array(MiniAppArtifactDigestSchema),
    skippedRecent: z.number().int().nonnegative(),
  })
  .strict();
export type MiniAppPackageGcResult = z.infer<typeof MiniAppPackageGcResultSchema>;

export const MiniAppFrontendDeliverySchema = z
  .object({
    ref: MiniAppFrontendArtifactRefSchema,
    entry: z.string().trim().min(1).max(1_024),
    files: z.array(MiniAppArtifactFileSchema),
  })
  .strict();
export type MiniAppFrontendDelivery = z.infer<typeof MiniAppFrontendDeliverySchema>;

/** The immutable frontend revision a file download must belong to. */
export const MiniAppFrontendFileExpectationSchema = z
  .object({
    revision: z.number().int().positive(),
    digest: MiniAppArtifactDigestSchema,
  })
  .strict();
export type MiniAppFrontendFileExpectation = z.infer<typeof MiniAppFrontendFileExpectationSchema>;

/** One authoritative App revision binds frontend and optional backend atomically. */
export const MiniAppAppRevisionSchema = z
  .object({
    revision: z.number().int().positive(),
    manifestDigest: MiniAppArtifactDigestSchema,
    frontend: MiniAppFrontendArtifactRefSchema,
    backend: MiniAppBackendArtifactRefSchema.optional(),
  })
  .strict();
export type MiniAppAppRevision = z.infer<typeof MiniAppAppRevisionSchema>;

export const MiniAppPreparedRevisionSchema = z
  .object({
    appRevision: MiniAppAppRevisionSchema,
    manifest: MiniAppManifestSchema,
  })
  .strict();
export type MiniAppPreparedRevision = z.infer<typeof MiniAppPreparedRevisionSchema>;

export const MiniAppPackageErrorCodeSchema = z.enum([
  "invalid_package",
  "invalid_manifest",
  "invalid_schema",
  "wrong_package_kind",
  "unsafe_path",
  "symlink",
  "non_regular_file",
  "missing_entry",
  "too_many_files",
  "file_too_large",
  "package_too_large",
  "duplicate_method",
  "missing_dependency",
  "unsupported_engine",
  "unsupported_abi",
  "runtime_incompatible",
]);
export type MiniAppPackageErrorCode = z.infer<typeof MiniAppPackageErrorCodeSchema>;

export const MiniAppPackageErrorSchema = z
  .object({
    code: MiniAppPackageErrorCodeSchema,
    message: z.string().trim().min(1).max(4_000),
    path: z.string().max(1_024).optional(),
  })
  .strict();
export type MiniAppPackageError = z.infer<typeof MiniAppPackageErrorSchema>;

export const MiniAppIdSchema = z.string().trim().min(1).max(160);
export type MiniAppId = z.infer<typeof MiniAppIdSchema>;

export const MiniAppStatusSchema = z.enum(["active", "archived"]);
export type MiniAppStatus = z.infer<typeof MiniAppStatusSchema>;

/** The node-agent instance index is the authoritative App metadata model. */
export const MiniAppRecordSchema = z
  .object({
    id: MiniAppIdSchema,
    instanceId: z.string().trim().min(1).max(160),
    storyId: z.string().trim().min(1).max(160).optional(),
    name: z.string().trim().min(1).max(120),
    description: z.string().trim().max(500).optional(),
    revision: z.number().int().positive(),
    manifestDigest: MiniAppArtifactDigestSchema,
    stateRevision: z.number().int().positive(),
    status: MiniAppStatusSchema,
    frontend: MiniAppFrontendArtifactRefSchema,
    backend: MiniAppBackendArtifactRefSchema.optional(),
    lastOpenedAt: z.string().datetime({ offset: true }).optional(),
    idleSinceAt: z.string().datetime({ offset: true }),
    archivedAt: z.string().datetime({ offset: true }).optional(),
    createdAt: z.string().datetime({ offset: true }),
    updatedAt: z.string().datetime({ offset: true }),
  })
  .strict();
export type MiniAppRecord = z.infer<typeof MiniAppRecordSchema>;

export const MiniAppSettingsSchema = z
  .object({
    maxActiveApps: z.number().int().min(1).max(1_000),
    /** null disables time-based automatic archiving. */
    idleArchiveAfterMs: z.number().int().min(60_000).max(365 * 24 * 60 * 60 * 1_000).nullable(),
  })
  .strict();
export type MiniAppSettings = z.infer<typeof MiniAppSettingsSchema>;

export const DEFAULT_MINI_APP_SETTINGS: MiniAppSettings = Object.freeze({
  maxActiveApps: MINI_APP_DEFAULT_MAX_ACTIVE_APPS,
  idleArchiveAfterMs: MINI_APP_DEFAULT_IDLE_ARCHIVE_AFTER_MS,
});

export const MiniAppSettingsUpdateInputSchema = MiniAppSettingsSchema.partial().strict();
export type MiniAppSettingsUpdateInput = z.infer<typeof MiniAppSettingsUpdateInputSchema>;

export const MiniAppSnapshotSchema = z
  .object({
    instanceId: z.string().trim().min(1).max(160),
    revision: z.number().int().nonnegative(),
    apps: z.array(MiniAppRecordSchema),
    settings: MiniAppSettingsSchema,
    activeAppCount: z.number().int().nonnegative(),
  })
  .strict();
export type MiniAppSnapshot = z.infer<typeof MiniAppSnapshotSchema>;

export const MiniAppChangeTypeSchema = z.enum(["created", "updated", "archived", "restored", "deleted"]);
export type MiniAppChangeType = z.infer<typeof MiniAppChangeTypeSchema>;

export const MiniAppChangeEventSchema = z
  .object({
    type: MiniAppChangeTypeSchema,
    instanceId: z.string().trim().min(1).max(160),
    appId: MiniAppIdSchema,
    /** Monotonic per-instance event revision, independent of App revision. */
    revision: z.number().int().nonnegative(),
    stateRevision: z.number().int().positive(),
    app: MiniAppRecordSchema.optional(),
  })
  .strict();
export type MiniAppChangeEvent = z.infer<typeof MiniAppChangeEventSchema>;

export const MiniAppEventsPageSchema = z
  .object({
    instanceId: z.string().trim().min(1).max(160),
    revision: z.number().int().nonnegative(),
    events: z.array(MiniAppChangeEventSchema),
    resetRequired: z.boolean().default(false),
  })
  .strict();
export type MiniAppEventsPage = z.infer<typeof MiniAppEventsPageSchema>;

/** Signals that a consumer without its own event cursor must recover the snapshot. */
export const MiniAppSnapshotChangedEventSchema = z
  .object({
    type: z.literal("mini-app.snapshot-changed"),
    instanceId: z.string().trim().min(1).max(160),
    revision: z.number().int().nonnegative(),
  })
  .strict();
export type MiniAppSnapshotChangedEvent = z.infer<typeof MiniAppSnapshotChangedEventSchema>;

export const MiniAppPackageSourceSchema = z
  .object({
    /** Project directory containing mini-app.json, frontend/, and optional backend/. */
    projectPath: z.string().trim().min(1).max(4_096),
  })
  .strict();
export type MiniAppPackageSource = z.infer<typeof MiniAppPackageSourceSchema>;

export const MiniAppCreateInputSchema = MiniAppPackageSourceSchema.extend({
  storyId: z.string().trim().min(1).max(160).optional(),
}).strict();
export type MiniAppCreateInput = z.infer<typeof MiniAppCreateInputSchema>;

export const MiniAppUpdateInputSchema = z
  .object({
    expectedRevision: z.number().int().positive(),
    projectPath: z.string().trim().min(1).max(4_096),
  })
  .strict();
export type MiniAppUpdateInput = z.infer<typeof MiniAppUpdateInputSchema>;

export const MiniAppOpenInputSchema = z
  .object({
    clientRequestId: z.string().trim().min(1).max(160),
    expectedRevision: z.number().int().positive(),
    frontendDigest: MiniAppArtifactDigestSchema,
  })
  .strict();
export type MiniAppOpenInput = z.infer<typeof MiniAppOpenInputSchema>;

export const MiniAppOpeningLeaseSchema = z
  .object({
    leaseId: z.string().trim().min(1).max(160),
    instanceId: z.string().trim().min(1).max(160),
    appId: MiniAppIdSchema,
    revision: z.number().int().positive(),
    frontendDigest: MiniAppArtifactDigestSchema,
    expiresAt: z.string().datetime({ offset: true }),
    app: MiniAppRecordSchema,
  })
  .strict();
export type MiniAppOpeningLease = z.infer<typeof MiniAppOpeningLeaseSchema>;

const MiniAppBridgeActorRefSchema = z.string().trim().min(16).max(160).regex(/^[a-z0-9:_-]+$/);
const MiniAppBridgeViewIdSchema = z.string().trim().min(1).max(160);
const MiniAppBridgeSessionIdSchema = z.string().trim().min(1).max(160);

export const MiniAppBridgeErrorCodeSchema = z.enum([
  "bridge_session_not_found",
  "bridge_session_expired",
  "bridge_session_conflict",
  "bridge_capability_denied",
  "bridge_revision_mismatch",
  "bridge_package_mismatch",
  "bridge_feature_disabled",
  "bridge_execution_failed",
]);
export type MiniAppBridgeErrorCode = z.infer<typeof MiniAppBridgeErrorCodeSchema>;

export const MiniAppBridgeSessionCreateInputSchema = z
  .object({
    viewId: MiniAppBridgeViewIdSchema,
    expectedRevision: z.number().int().positive(),
    frontendDigest: MiniAppArtifactDigestSchema,
  })
  .strict();
export type MiniAppBridgeSessionCreateInput = z.infer<typeof MiniAppBridgeSessionCreateInputSchema>;

export const MiniAppBridgeSessionSchema = z
  .object({
    id: MiniAppBridgeSessionIdSchema,
    instanceId: z.string().trim().min(1).max(160),
    appId: MiniAppIdSchema,
    viewId: MiniAppBridgeViewIdSchema,
    revision: z.number().int().positive(),
    frontendDigest: MiniAppArtifactDigestSchema,
    storyId: z.string().trim().min(1).max(160).optional(),
    bridge: MiniAppBridgeCapabilitiesSchema,
    backend: MiniAppBackendStatusSchema,
    expiresAt: z.string().datetime({ offset: true }),
  })
  .strict();
export type MiniAppBridgeSession = z.infer<typeof MiniAppBridgeSessionSchema>;

export const MiniAppBridgeCloseResultSchema = z.object({ closed: z.boolean() }).strict();
export type MiniAppBridgeCloseResult = z.infer<typeof MiniAppBridgeCloseResultSchema>;

export const MiniAppBridgeInvokeInputSchema = MiniAppClientInvokeInputSchema.extend({
  requestId: z.string().trim().min(1).max(160),
}).strict();
export type MiniAppBridgeInvokeInput = z.infer<typeof MiniAppBridgeInvokeInputSchema>;

export const MiniAppBridgeInvokeResultSchema = MiniAppInvokeOutcomeSchema;
export type MiniAppBridgeInvokeResult = MiniAppInvokeOutcome;

export const MiniAppBridgeDebugHostCallSchema = z
  .object({
    at: z.string().datetime(),
    operation: z.string().trim().min(1).max(120),
    capability: z.union([MiniAppCapabilitySchema, z.literal("app")]),
    outcome: z.enum(["allowed", "denied", "failed"]),
  })
  .strict();
export type MiniAppBridgeDebugHostCall = z.infer<typeof MiniAppBridgeDebugHostCallSchema>;

export const MiniAppBridgeDebugStderrSchema = z
  .object({
    at: z.string().datetime(),
    line: z.string().max(2_000),
  })
  .strict();
export type MiniAppBridgeDebugStderr = z.infer<typeof MiniAppBridgeDebugStderrSchema>;

export const MiniAppBridgeDebugTraceSchema = z
  .object({
    hostCalls: z.array(MiniAppBridgeDebugHostCallSchema).max(100),
    stderr: z.array(MiniAppBridgeDebugStderrSchema).max(80),
    hostCallsTruncated: z.boolean(),
    stderrTruncated: z.boolean(),
  })
  .strict();
export type MiniAppBridgeDebugTrace = z.infer<typeof MiniAppBridgeDebugTraceSchema>;

export const MiniAppBridgeDebugInvokeResultSchema = z
  .object({
    outcome: MiniAppInvokeOutcomeSchema,
    trace: MiniAppBridgeDebugTraceSchema,
  })
  .strict();
export type MiniAppBridgeDebugInvokeResult = {
  outcome: MiniAppInvokeOutcome;
  trace: MiniAppBridgeDebugTrace;
};
export function parseMiniAppBridgeDebugInvokeResult(input: unknown): MiniAppBridgeDebugInvokeResult {
  return MiniAppBridgeDebugInvokeResultSchema.parse(input) as MiniAppBridgeDebugInvokeResult;
}

export const MiniAppBridgeCancelInputSchema = z.object({ requestId: z.string().trim().min(1).max(160) }).strict();
export type MiniAppBridgeCancelInput = z.infer<typeof MiniAppBridgeCancelInputSchema>;
export const MiniAppBridgeCancelResultSchema = z.object({ cancelled: z.boolean() }).strict();
export type MiniAppBridgeCancelResult = z.infer<typeof MiniAppBridgeCancelResultSchema>;

export const MiniAppBridgeCatalogResultSchema = MiniAppBackendStatusSchema;
export type MiniAppBridgeCatalogResult = MiniAppBackendStatus;

/**
 * Private binding shared by Control Plane, node-agent, and the controlled
 * instance. Callers never provide these fields directly; they are derived from
 * the server-side Bridge session and the authoritative App index.
 */
export const MiniAppBridgeBindingSchema = z
  .object({
    sessionId: MiniAppBridgeSessionIdSchema,
    actorRef: MiniAppBridgeActorRefSchema,
    appId: MiniAppIdSchema,
    viewId: MiniAppBridgeViewIdSchema,
    revision: z.number().int().positive(),
    manifestDigest: MiniAppArtifactDigestSchema,
    frontendDigest: MiniAppArtifactDigestSchema,
    /** Private execution binding. Never project this to a client. */
    backendDigest: MiniAppArtifactDigestSchema.optional(),
    storyId: z.string().trim().min(1).max(160).optional(),
  })
  .strict();
export type MiniAppBridgeBinding = z.infer<typeof MiniAppBridgeBindingSchema>;

/**
 * Control Plane ↔ node-agent response for creating a Bridge session. The
 * public session is returned to the client; the binding remains inside the
 * server-side proxy and is resolved again from the authoritative App index on
 * every backend call.
 */
export const MiniAppBridgeSessionCreatedSchema = z
  .object({
    session: MiniAppBridgeSessionSchema,
    binding: MiniAppBridgeBindingSchema,
  })
  .strict();
export type MiniAppBridgeSessionCreated = z.infer<typeof MiniAppBridgeSessionCreatedSchema>;

export function assertSafeMiniAppRelativePath(value: string, field = "path") {
  if (!isSafeMiniAppPackagePath(value)) {
    throw new Error(`${field} must be a non-empty package-relative POSIX path without . or .. segments.`);
  }
  return value;
}

export { parseMiniAppManifest, type MiniAppManifest };

export function bindMiniAppRevision(input: {
  revision: number;
  manifestDigest: string;
  frontend: z.infer<typeof MiniAppFrontendArtifactRefSchema>;
  backend?: z.infer<typeof MiniAppBackendArtifactRefSchema>;
}) {
  return MiniAppAppRevisionSchema.parse(input);
}

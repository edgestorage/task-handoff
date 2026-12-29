import { z } from "zod";
import {
  TH_MINI_APP_PROTOCOL_VERSION as FULL_STACK_TH_MINI_APP_PROTOCOL_VERSION,
  ThMiniAppArtifactFileSchema,
  ThMiniAppBackendArtifactRefSchema,
  ThMiniAppBackendStatusSchema,
  ThMiniAppCapabilitySchema,
  ThMiniAppClientInvokeInputSchema,
  ThMiniAppDigestSchema,
  ThMiniAppEngineCapabilitySchema,
  ThMiniAppFrontendArtifactRefSchema,
  ThMiniAppInvokeOutcomeSchema,
  ThMiniAppManifestSchema,
  ThMiniAppIconPathSchema,
  TH_MINI_APP_MANIFEST_FILE,
  ThMiniAppSemVerSchema,
  isSafeThMiniAppPackagePath,
  parseThMiniAppManifest,
  type ThMiniAppArtifactFile,
  type ThMiniAppBackendArtifactRef,
  type ThMiniAppBackendStatus,
  type ThMiniAppEngineCapability,
  type ThMiniAppFrontendArtifactRef,
  type ThMiniAppInvokeOutcome,
  type ThMiniAppManifest,
} from "@task-handoff/th-mini-app-protocol";

/**
 * Wire models for instance-owned TH Apps. Package bytes and the private
 * storage layout stay inside the controlled instance; these schemas only
 * describe what crosses the API and Bridge boundaries.
 */
export const TH_MINI_APP_PROTOCOL_VERSION = FULL_STACK_TH_MINI_APP_PROTOCOL_VERSION;
export const TH_MINI_APP_PACKAGE_SCHEMA_VERSION = 1;
export const TH_MINI_APP_PACKAGE_MANIFEST_FILE = TH_MINI_APP_MANIFEST_FILE;
export const TH_MINI_APP_DEFAULT_MAX_TEMPORARY_APPS = 20;
export const TH_MINI_APP_DEFAULT_TEMPORARY_IDLE_AFTER_MS = 30 * 24 * 60 * 60 * 1_000;
export const TH_MINI_APP_OPENING_LEASE_TTL_MS = 2 * 60 * 1_000;
export const TH_MINI_APP_BRIDGE_SESSION_TTL_MS = 30 * 60 * 1_000;

export const ThMiniAppBridgeCapabilitiesSchema = z
  .object({
    invoke: z.boolean().default(false),
    cancel: z.boolean().default(false),
    catalog: z.boolean().default(false),
  })
  .passthrough();
export type ThMiniAppBridgeCapabilities = z.infer<typeof ThMiniAppBridgeCapabilitiesSchema>;

/** Additive instance capability. Absence disables th-mini-app entries and calls. */
export const ThMiniAppCapabilitiesSchema = z
  .object({
    protocolVersion: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    renderers: z.array(z.string().trim().min(1).max(64)).default([]),
    engines: z.array(ThMiniAppEngineCapabilitySchema).max(32).default([]),
    bridge: ThMiniAppBridgeCapabilitiesSchema.default({ invoke: false, cancel: false, catalog: false }),
    surfaces: z
      .object({
        widget: z.boolean().default(false),
      })
      .passthrough()
      .default({ widget: false }),
    agentTools: z.boolean().default(false),
  })
  .passthrough();
export type ThMiniAppCapabilities = z.infer<typeof ThMiniAppCapabilitiesSchema>;

export function unsupportedThMiniAppCapabilities(): ThMiniAppCapabilities {
  return {
    protocolVersion: TH_MINI_APP_PROTOCOL_VERSION,
    renderers: [],
    engines: [],
    bridge: { invoke: false, cancel: false, catalog: false },
    surfaces: { widget: false },
    agentTools: false,
  };
}

/** Capability for an instance that hosts built web frontend and optional backend packages. */
export function supportedThMiniAppCapabilities(options: { engines?: readonly ThMiniAppEngineCapability[] } = {}): ThMiniAppCapabilities {
  return {
    protocolVersion: TH_MINI_APP_PROTOCOL_VERSION,
    renderers: ["web"],
    engines: (options.engines || []).map((engine) => ThMiniAppEngineCapabilitySchema.parse(engine)),
    bridge: { invoke: true, cancel: true, catalog: true },
    surfaces: { widget: true },
    agentTools: true,
  };
}

export function thMiniAppSupportsWidgetSurface(capabilities: ThMiniAppCapabilities | undefined) {
  return capabilities?.protocolVersion === TH_MINI_APP_PROTOCOL_VERSION
    && capabilities.renderers.includes("web")
    && capabilities.surfaces.widget === true;
}

export function thMiniAppSupportsAgentTools(capabilities: ThMiniAppCapabilities | undefined) {
  return thMiniAppSupportsWidgetSurface(capabilities) && capabilities?.agentTools === true;
}

export const ThMiniAppEventType = {
  Changed: "th-mini-app.changed",
} as const;

export const ThMiniAppArtifactDigestSchema = ThMiniAppDigestSchema;
export type ThMiniAppArtifactDigest = z.infer<typeof ThMiniAppArtifactDigestSchema>;

export {
  ThMiniAppArtifactFileSchema,
  ThMiniAppBackendArtifactRefSchema,
  ThMiniAppFrontendArtifactRefSchema,
  type ThMiniAppArtifactFile,
  type ThMiniAppBackendArtifactRef,
  type ThMiniAppBackendStatus,
  type ThMiniAppFrontendArtifactRef,
  type ThMiniAppInvokeOutcome,
};

/**
 * Private node-agent → controlled-instance garbage collection contract. The
 * instance only removes content that is not referenced by the authoritative
 * node-agent index and has exceeded a safety grace period.
 */
export const ThMiniAppPackageGcInputSchema = z
  .object({
    deletedAppIds: z.array(z.string().min(1)).max(1000),
    liveManifestDigests: z.array(ThMiniAppArtifactDigestSchema).max(100_000),
    liveProjectDigests: z.array(ThMiniAppArtifactDigestSchema).max(100_000),
    liveFrontendDigests: z.array(ThMiniAppArtifactDigestSchema).max(100_000),
    liveBackendDigests: z.array(ThMiniAppArtifactDigestSchema).max(100_000),
    minimumAgeMs: z.number().int().nonnegative().max(7 * 24 * 60 * 60 * 1_000).default(10 * 60_000),
  });
export type ThMiniAppPackageGcInput = z.infer<typeof ThMiniAppPackageGcInputSchema>;

export const ThMiniAppPackageGcResultSchema = z
  .object({
    removedManifestDigests: z.array(ThMiniAppArtifactDigestSchema),
    removedFrontendDigests: z.array(ThMiniAppArtifactDigestSchema),
    removedBackendDigests: z.array(ThMiniAppArtifactDigestSchema),
    skippedRecent: z.number().int().nonnegative(),
  });
export type ThMiniAppPackageGcResult = z.infer<typeof ThMiniAppPackageGcResultSchema>;

export const ThMiniAppFrontendDeliverySchema = z
  .object({
    ref: ThMiniAppFrontendArtifactRefSchema,
    entry: z.string().trim().min(1).max(1_024),
    files: z.array(ThMiniAppArtifactFileSchema),
  });
export type ThMiniAppFrontendDelivery = z.infer<typeof ThMiniAppFrontendDeliverySchema>;

/** The immutable frontend revision a file download must belong to. */
export const ThMiniAppFrontendFileExpectationSchema = z
  .object({
    revision: z.number().int().positive(),
    digest: ThMiniAppArtifactDigestSchema,
  });
export type ThMiniAppFrontendFileExpectation = z.infer<typeof ThMiniAppFrontendFileExpectationSchema>;

/** One authoritative App revision binds frontend and optional backend atomically. */
export const ThMiniAppAppRevisionSchema = z
  .object({
    revision: z.number().int().positive(),
    manifestDigest: ThMiniAppArtifactDigestSchema,
    frontend: ThMiniAppFrontendArtifactRefSchema,
    backend: ThMiniAppBackendArtifactRefSchema.optional(),
  });
export type ThMiniAppAppRevision = z.infer<typeof ThMiniAppAppRevisionSchema>;

export const ThMiniAppPreparedRevisionSchema = z
  .object({
    appRevision: ThMiniAppAppRevisionSchema,
    projectDigest: ThMiniAppArtifactDigestSchema,
    manifest: ThMiniAppManifestSchema,
  });
export type ThMiniAppPreparedRevision = z.infer<typeof ThMiniAppPreparedRevisionSchema>;

export const ThMiniAppPackageErrorCodeSchema = z.enum([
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
export type ThMiniAppPackageErrorCode = z.infer<typeof ThMiniAppPackageErrorCodeSchema>;

export const ThMiniAppPackageErrorSchema = z
  .object({
    code: ThMiniAppPackageErrorCodeSchema,
    message: z.string().trim().min(1).max(4_000),
    path: z.string().max(1_024).optional(),
  });
export type ThMiniAppPackageError = z.infer<typeof ThMiniAppPackageErrorSchema>;

export const ThMiniAppIdSchema = z.string().trim().min(1).max(160);
export type ThMiniAppId = z.infer<typeof ThMiniAppIdSchema>;

export const ThMiniAppStatusSchema = z.enum(["active", "archived"]);
export const ThMiniAppRetentionSchema = z.enum(["temporary", "saved"]);
export type ThMiniAppRetention = z.infer<typeof ThMiniAppRetentionSchema>;
export const ThMiniAppLifecycleInputSchema = z.object({
  expectedRevision: z.number().int().positive(),
  action: z.enum(["save", "unsave", "fork"]),
});
export type ThMiniAppLifecycleInput = z.infer<typeof ThMiniAppLifecycleInputSchema>;
export type ThMiniAppStatus = z.infer<typeof ThMiniAppStatusSchema>;

export const ThMiniAppStoreOriginRecordSchema = z
  .object({
    miniAppId: ThMiniAppIdSchema,
    version: ThMiniAppSemVerSchema,
    packageDigest: ThMiniAppArtifactDigestSchema,
    installedRevision: z.number().int().positive(),
  })
  .passthrough();
export type ThMiniAppStoreOriginRecord = z.infer<typeof ThMiniAppStoreOriginRecordSchema>;

/** The node-agent instance index is the authoritative App metadata model. */
export const ThMiniAppRecordSchema = z
  .object({
    id: ThMiniAppIdSchema,
    instanceId: z.string().trim().min(1).max(160),
    storyId: z.string().trim().min(1).max(160).optional(),
    name: z.string().trim().min(1).max(120),
    description: z.string().trim().max(500).optional(),
    revision: z.number().int().positive(),
    manifestDigest: ThMiniAppArtifactDigestSchema,
    stateRevision: z.number().int().positive(),
    status: ThMiniAppStatusSchema,
    retention: ThMiniAppRetentionSchema,
    hasProject: z.boolean().optional(),
    supportsTab: z.boolean().optional(),
    icon: ThMiniAppIconPathSchema.optional(),
    frontend: ThMiniAppFrontendArtifactRefSchema,
    backend: ThMiniAppBackendArtifactRefSchema.optional(),
    storeOrigin: ThMiniAppStoreOriginRecordSchema.optional(),
    lastOpenedAt: z.string().datetime({ offset: true }).optional(),
    idleSinceAt: z.string().datetime({ offset: true }),
    archivedAt: z.string().datetime({ offset: true }).optional(),
    createdAt: z.string().datetime({ offset: true }),
    updatedAt: z.string().datetime({ offset: true }),
  });
export type ThMiniAppRecord = z.infer<typeof ThMiniAppRecordSchema>;

export const ThMiniAppSettingsSchema = z
  .object({
    maxTemporaryApps: z.number().int().min(1).max(1_000),
    /** null disables time-based temporary cleanup. */
    temporaryIdleAfterMs: z.number().int().min(60_000).max(365 * 24 * 60 * 60 * 1_000).nullable(),
  });
export type ThMiniAppSettings = z.infer<typeof ThMiniAppSettingsSchema>;

export const DEFAULT_TH_MINI_APP_SETTINGS: ThMiniAppSettings = Object.freeze({
  maxTemporaryApps: TH_MINI_APP_DEFAULT_MAX_TEMPORARY_APPS,
  temporaryIdleAfterMs: TH_MINI_APP_DEFAULT_TEMPORARY_IDLE_AFTER_MS,
});

export const ThMiniAppSettingsUpdateInputSchema = ThMiniAppSettingsSchema.partial();
export type ThMiniAppSettingsUpdateInput = z.infer<typeof ThMiniAppSettingsUpdateInputSchema>;

export const ThMiniAppSnapshotSchema = z
  .object({
    instanceId: z.string().trim().min(1).max(160),
    revision: z.number().int().nonnegative(),
    apps: z.array(ThMiniAppRecordSchema),
    settings: ThMiniAppSettingsSchema,
    temporaryAppCount: z.number().int().nonnegative(),
  });
export type ThMiniAppSnapshot = z.infer<typeof ThMiniAppSnapshotSchema>;

export const ThMiniAppChangeTypeSchema = z.enum(["created", "updated", "archived", "restored", "deleted"]);
export type ThMiniAppChangeType = z.infer<typeof ThMiniAppChangeTypeSchema>;

export const ThMiniAppChangeEventSchema = z
  .object({
    type: ThMiniAppChangeTypeSchema,
    instanceId: z.string().trim().min(1).max(160),
    appId: ThMiniAppIdSchema,
    /** Monotonic per-instance event revision, independent of App revision. */
    revision: z.number().int().nonnegative(),
    stateRevision: z.number().int().positive(),
    app: ThMiniAppRecordSchema.optional(),
  });
export type ThMiniAppChangeEvent = z.infer<typeof ThMiniAppChangeEventSchema>;

export const ThMiniAppEventsPageSchema = z
  .object({
    instanceId: z.string().trim().min(1).max(160),
    revision: z.number().int().nonnegative(),
    events: z.array(ThMiniAppChangeEventSchema),
    resetRequired: z.boolean().default(false),
  });
export type ThMiniAppEventsPage = z.infer<typeof ThMiniAppEventsPageSchema>;

/** Signals that a consumer without its own event cursor must recover the snapshot. */
export const ThMiniAppSnapshotChangedEventSchema = z
  .object({
    type: z.literal("th-mini-app.snapshot-changed"),
    instanceId: z.string().trim().min(1).max(160),
    revision: z.number().int().nonnegative(),
  });
export type ThMiniAppSnapshotChangedEvent = z.infer<typeof ThMiniAppSnapshotChangedEventSchema>;

export const ThMiniAppPackageSourceSchema = z
  .object({
    /** Project directory containing thapp.json, frontend/, and optional backend/. */
    projectPath: z.string().trim().min(1).max(4_096),
  });
export type ThMiniAppPackageSource = z.infer<typeof ThMiniAppPackageSourceSchema>;

export const ThMiniAppCreateInputSchema = ThMiniAppPackageSourceSchema.extend({
  retention: ThMiniAppRetentionSchema.optional(),
  storyId: z.string().trim().min(1).max(160).optional(),
});
export type ThMiniAppCreateInput = z.infer<typeof ThMiniAppCreateInputSchema>;

export const ThMiniAppUpdateInputSchema = z
  .object({
    expectedRevision: z.number().int().positive(),
    projectPath: z.string().trim().min(1).max(4_096),
  });
export type ThMiniAppUpdateInput = z.infer<typeof ThMiniAppUpdateInputSchema>;

export const ThMiniAppOpenInputSchema = z
  .object({
    clientRequestId: z.string().trim().min(1).max(160),
    expectedRevision: z.number().int().positive(),
    frontendDigest: ThMiniAppArtifactDigestSchema,
  });
export type ThMiniAppOpenInput = z.infer<typeof ThMiniAppOpenInputSchema>;

export const ThMiniAppOpeningLeaseSchema = z
  .object({
    leaseId: z.string().trim().min(1).max(160),
    instanceId: z.string().trim().min(1).max(160),
    appId: ThMiniAppIdSchema,
    revision: z.number().int().positive(),
    frontendDigest: ThMiniAppArtifactDigestSchema,
    expiresAt: z.string().datetime({ offset: true }),
    app: ThMiniAppRecordSchema,
  });
export type ThMiniAppOpeningLease = z.infer<typeof ThMiniAppOpeningLeaseSchema>;

const ThMiniAppBridgeActorRefSchema = z.string().trim().min(16).max(160).regex(/^[a-z0-9:_-]+$/);
const ThMiniAppBridgeViewIdSchema = z.string().trim().min(1).max(160);
const ThMiniAppBridgeSessionIdSchema = z.string().trim().min(1).max(160);

export const ThMiniAppBridgeErrorCodeSchema = z.enum([
  "bridge_session_not_found",
  "bridge_session_expired",
  "bridge_session_conflict",
  "bridge_capability_denied",
  "bridge_revision_mismatch",
  "bridge_package_mismatch",
  "bridge_feature_disabled",
  "bridge_execution_failed",
]);
export type ThMiniAppBridgeErrorCode = z.infer<typeof ThMiniAppBridgeErrorCodeSchema>;

export const ThMiniAppBridgeSessionCreateInputSchema = z
  .object({
    viewId: ThMiniAppBridgeViewIdSchema,
    expectedRevision: z.number().int().positive(),
    frontendDigest: ThMiniAppArtifactDigestSchema,
  });
export type ThMiniAppBridgeSessionCreateInput = z.infer<typeof ThMiniAppBridgeSessionCreateInputSchema>;

export const ThMiniAppBridgeSessionSchema = z
  .object({
    id: ThMiniAppBridgeSessionIdSchema,
    instanceId: z.string().trim().min(1).max(160),
    appId: ThMiniAppIdSchema,
    viewId: ThMiniAppBridgeViewIdSchema,
    revision: z.number().int().positive(),
    frontendDigest: ThMiniAppArtifactDigestSchema,
    storyId: z.string().trim().min(1).max(160).optional(),
    bridge: ThMiniAppBridgeCapabilitiesSchema,
    hostPermissions: z.array(z.string()).optional(),
    frontendTools: z.array(z.string()).optional(),
    backend: ThMiniAppBackendStatusSchema,
    expiresAt: z.string().datetime({ offset: true }),
  });
export type ThMiniAppBridgeSession = z.infer<typeof ThMiniAppBridgeSessionSchema>;

export const ThMiniAppBridgeCloseResultSchema = z.object({ closed: z.boolean() });
export type ThMiniAppBridgeCloseResult = z.infer<typeof ThMiniAppBridgeCloseResultSchema>;

export const ThMiniAppBridgeInvokeInputSchema = z.object({
  ...ThMiniAppClientInvokeInputSchema.shape,
  requestId: z.string().trim().min(1).max(160),
});
export type ThMiniAppBridgeInvokeInput = z.infer<typeof ThMiniAppBridgeInvokeInputSchema>;

export const ThMiniAppBridgeInvokeResultSchema = ThMiniAppInvokeOutcomeSchema;
export type ThMiniAppBridgeInvokeResult = ThMiniAppInvokeOutcome;

export const ThMiniAppBridgeDebugHostCallSchema = z
  .object({
    at: z.string().datetime(),
    operation: z.string().trim().min(1).max(120),
    capability: z.union([ThMiniAppCapabilitySchema, z.literal("app")]),
    outcome: z.enum(["allowed", "denied", "failed"]),
  });
export type ThMiniAppBridgeDebugHostCall = z.infer<typeof ThMiniAppBridgeDebugHostCallSchema>;

export const ThMiniAppBridgeDebugStderrSchema = z
  .object({
    at: z.string().datetime(),
    line: z.string().max(2_000),
  });
export type ThMiniAppBridgeDebugStderr = z.infer<typeof ThMiniAppBridgeDebugStderrSchema>;

export const ThMiniAppBridgeDebugTraceSchema = z
  .object({
    hostCalls: z.array(ThMiniAppBridgeDebugHostCallSchema).max(100),
    stderr: z.array(ThMiniAppBridgeDebugStderrSchema).max(80),
    hostCallsTruncated: z.boolean(),
    stderrTruncated: z.boolean(),
  });
export type ThMiniAppBridgeDebugTrace = z.infer<typeof ThMiniAppBridgeDebugTraceSchema>;

export const ThMiniAppBridgeDebugInvokeResultSchema = z
  .object({
    outcome: ThMiniAppInvokeOutcomeSchema,
    trace: ThMiniAppBridgeDebugTraceSchema,
  });
export type ThMiniAppBridgeDebugInvokeResult = {
  outcome: ThMiniAppInvokeOutcome;
  trace: ThMiniAppBridgeDebugTrace;
};
export function parseThMiniAppBridgeDebugInvokeResult(input: unknown): ThMiniAppBridgeDebugInvokeResult {
  return ThMiniAppBridgeDebugInvokeResultSchema.parse(input) as ThMiniAppBridgeDebugInvokeResult;
}

export const ThMiniAppBridgeCancelInputSchema = z.object({ requestId: z.string().trim().min(1).max(160) });
export type ThMiniAppBridgeCancelInput = z.infer<typeof ThMiniAppBridgeCancelInputSchema>;
export const ThMiniAppBridgeCancelResultSchema = z.object({ cancelled: z.boolean() });
export type ThMiniAppBridgeCancelResult = z.infer<typeof ThMiniAppBridgeCancelResultSchema>;

export const ThMiniAppBridgeCatalogResultSchema = ThMiniAppBackendStatusSchema;
export type ThMiniAppBridgeCatalogResult = ThMiniAppBackendStatus;

/**
 * Private binding shared by Control Plane, node-agent, and the controlled
 * instance. Callers never provide these fields directly; they are derived from
 * the server-side Bridge session and the authoritative App index.
 */
export const ThMiniAppBridgeBindingSchema = z
  .object({
    sessionId: ThMiniAppBridgeSessionIdSchema,
    actorRef: ThMiniAppBridgeActorRefSchema,
    appId: ThMiniAppIdSchema,
    viewId: ThMiniAppBridgeViewIdSchema,
    revision: z.number().int().positive(),
    manifestDigest: ThMiniAppArtifactDigestSchema,
    frontendDigest: ThMiniAppArtifactDigestSchema,
    /** Private execution binding. Never project this to a client. */
    backendDigest: ThMiniAppArtifactDigestSchema.optional(),
    storyId: z.string().trim().min(1).max(160).optional(),
  });
export type ThMiniAppBridgeBinding = z.infer<typeof ThMiniAppBridgeBindingSchema>;

/**
 * Control Plane ↔ node-agent response for creating a Bridge session. The
 * public session is returned to the client; the binding remains inside the
 * server-side proxy and is resolved again from the authoritative App index on
 * every backend call.
 */
export const ThMiniAppBridgeSessionCreatedSchema = z
  .object({
    session: ThMiniAppBridgeSessionSchema,
    binding: ThMiniAppBridgeBindingSchema,
  });
export type ThMiniAppBridgeSessionCreated = z.infer<typeof ThMiniAppBridgeSessionCreatedSchema>;

export function assertSafeThMiniAppRelativePath(value: string, field = "path") {
  if (!isSafeThMiniAppPackagePath(value)) {
    throw new Error(`${field} must be a non-empty package-relative POSIX path without . or .. segments.`);
  }
  return value;
}

export { parseThMiniAppManifest, type ThMiniAppManifest };

export function bindThMiniAppRevision(input: {
  revision: number;
  manifestDigest: string;
  frontend: z.infer<typeof ThMiniAppFrontendArtifactRefSchema>;
  backend?: z.infer<typeof ThMiniAppBackendArtifactRefSchema>;
}) {
  return ThMiniAppAppRevisionSchema.parse(input);
}

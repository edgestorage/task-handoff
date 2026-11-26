import { z } from "zod";
import {
  AiAgentKindSchema,
  AiSessionModelSelectionSchema,
  AiSessionReasoningEffortSchema,
} from "./ai-sessions.ts";

/**
 * Wire models for instance-owned mini apps. Package bytes and the private
 * storage layout stay inside the controlled instance; these schemas only
 * describe what crosses the API and Bridge boundaries.
 */
export const MINI_APP_PROTOCOL_VERSION = "2026-11-26";
export const MINI_APP_PACKAGE_SCHEMA_VERSION = 1;
export const MINI_APP_PACKAGE_MANIFEST_FILE = "mini-app.json";
export const MINI_APP_DEFAULT_MAX_ACTIVE_APPS = 20;
export const MINI_APP_DEFAULT_IDLE_ARCHIVE_AFTER_MS = 30 * 24 * 60 * 60 * 1_000;
export const MINI_APP_OPENING_LEASE_TTL_MS = 2 * 60 * 1_000;
export const MINI_APP_BRIDGE_SESSION_TTL_MS = 30 * 60 * 1_000;
export const MINI_APP_BRIDGE_FILE_MAX_BYTES = 1024 * 1024;
export const MINI_APP_SCRIPT_DEFAULT_TIMEOUT_MS = 30_000;
export const MINI_APP_SCRIPT_MAX_TIMEOUT_MS = 15 * 60_000;
export const MINI_APP_SCRIPT_DEFAULT_MAX_OUTPUT_BYTES = 1024 * 1024;
export const MINI_APP_SCRIPT_MAX_OUTPUT_BYTES = 16 * 1024 * 1024;
export const MINI_APP_SCRIPT_MAX_CONCURRENT_RUNS = 2;
export const MINI_APP_SCRIPT_RUN_RETENTION_MS = 60 * 60 * 1_000;

/** Capability names declared by a frontend manifest and granted by the host. */
export const MINI_APP_BRIDGE_CAPABILITY = {
  FileRead: "workspace.file.read",
  AiSessionRead: "ai-session.read",
  AiSessionCreate: "ai-session.create",
  ScriptExecute: "script.execute",
} as const;

export const MiniAppBridgeCapabilitiesSchema = z.object({
  fileRead: z.boolean().default(false),
  aiSessionRead: z.boolean().default(false),
  aiSessionCreate: z.boolean().default(false),
  scriptExecute: z.boolean().default(false),
}).passthrough();
export type MiniAppBridgeCapabilities = z.infer<typeof MiniAppBridgeCapabilitiesSchema>;

/** Additive instance capability. Absence disables mini-app entries and calls. */
export const MiniAppCapabilitiesSchema = z.object({
  protocolVersion: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  renderers: z.array(z.string().trim().min(1).max(64)).default([]),
  bridge: MiniAppBridgeCapabilitiesSchema.default({ fileRead: false, aiSessionRead: false, aiSessionCreate: false, scriptExecute: false }),
}).passthrough();
export type MiniAppCapabilities = z.infer<typeof MiniAppCapabilitiesSchema>;

export function unsupportedMiniAppCapabilities(): MiniAppCapabilities {
  return {
    protocolVersion: MINI_APP_PROTOCOL_VERSION,
    renderers: [],
    bridge: { fileRead: false, aiSessionRead: false, aiSessionCreate: false, scriptExecute: false },
  };
}

/** Capability for an instance that hosts built web frontend packages. */
export function supportedMiniAppCapabilities(options: { scriptExecute?: boolean } = {}): MiniAppCapabilities {
  return {
    protocolVersion: MINI_APP_PROTOCOL_VERSION,
    renderers: ["web"],
    bridge: { fileRead: true, aiSessionRead: true, aiSessionCreate: true, scriptExecute: options.scriptExecute === true },
  };
}

export const MiniAppEventType = {
  Changed: "mini-app.changed",
} as const;

export const MiniAppArtifactKindSchema = z.enum(["frontend", "instance"]);
export type MiniAppArtifactKind = z.infer<typeof MiniAppArtifactKindSchema>;

export const MiniAppArtifactDigestSchema = z
  .string()
  .regex(/^sha256:[a-f0-9]{64}$/, "Artifact digest must be sha256:<64 lowercase hex characters>.");
export type MiniAppArtifactDigest = z.infer<typeof MiniAppArtifactDigestSchema>;

/**
 * Private node-agent → controlled-instance garbage collection contract. The
 * instance only removes content that is not referenced by the authoritative
 * node-agent index and has exceeded a safety grace period.
 */
export const MiniAppPackageGcInputSchema = z
  .object({
    liveFrontendDigests: z.array(MiniAppArtifactDigestSchema).max(100_000),
    liveInstanceDigests: z.array(MiniAppArtifactDigestSchema).max(100_000),
    minimumAgeMs: z.number().int().nonnegative().max(7 * 24 * 60 * 60 * 1_000).default(10 * 60_000),
  })
  .strict();
export type MiniAppPackageGcInput = z.infer<typeof MiniAppPackageGcInputSchema>;

export const MiniAppPackageGcResultSchema = z
  .object({
    removedFrontendDigests: z.array(MiniAppArtifactDigestSchema),
    removedInstanceDigests: z.array(MiniAppArtifactDigestSchema),
    skippedRecent: z.number().int().nonnegative(),
  })
  .strict();
export type MiniAppPackageGcResult = z.infer<typeof MiniAppPackageGcResultSchema>;

export const MiniAppScriptIdSchema = z
  .string()
  .trim()
  .min(1)
  .max(80)
  .regex(/^[a-z0-9][a-z0-9._-]*$/, "Script IDs use lowercase letters, digits, dots, underscores, or dashes.");

const MiniAppSchemaObject = z.record(z.string(), z.unknown());

export const MiniAppScriptContractSchema = z
  .object({
    id: MiniAppScriptIdSchema,
    inputSchema: MiniAppSchemaObject.optional(),
    outputSchema: MiniAppSchemaObject.optional(),
  })
  .strict();
export type MiniAppScriptContract = z.infer<typeof MiniAppScriptContractSchema>;

export const MiniAppInstanceScriptSchema = MiniAppScriptContractSchema.extend({
  /** Package-relative POSIX path to the script implementation. */
  entry: z.string().trim().min(1).max(1024),
  timeoutMs: z.number().int().positive().max(15 * 60_000).optional(),
  maxOutputBytes: z.number().int().positive().max(16 * 1024 * 1024).optional(),
}).strict();
export type MiniAppInstanceScript = z.infer<typeof MiniAppInstanceScriptSchema>;

export const MiniAppHostRequirementsSchema = z
  .object({
    safeArea: z.boolean().optional(),
    minWidth: z.number().int().positive().max(16_384).optional(),
    minHeight: z.number().int().positive().max(16_384).optional(),
  })
  .strict();

/**
 * Frontend package manifest. It declares the built static entry and the
 * Bridge/script contracts the UI will request, but never carries script
 * implementations or instance-private data.
 */
export const MiniAppFrontendManifestSchema = z
  .object({
    schemaVersion: z.literal(MINI_APP_PACKAGE_SCHEMA_VERSION),
    kind: z.literal("frontend"),
    name: z.string().trim().min(1).max(120),
    description: z.string().trim().max(500).optional(),
    /** Package-relative POSIX path to the built HTML entry. */
    entry: z.string().trim().min(1).max(1024),
    renderer: z.literal("web"),
    host: MiniAppHostRequirementsSchema.optional(),
    capabilities: z.array(z.string().trim().min(1).max(120)).max(64).optional(),
    scripts: z.array(MiniAppScriptContractSchema).max(64).optional(),
  })
  .strict();
export type MiniAppFrontendManifest = z.infer<typeof MiniAppFrontendManifestSchema>;

/** Instance package manifest. Its script implementations never leave the instance. */
export const MiniAppInstanceManifestSchema = z
  .object({
    schemaVersion: z.literal(MINI_APP_PACKAGE_SCHEMA_VERSION),
    kind: z.literal("instance"),
    scripts: z.array(MiniAppInstanceScriptSchema).max(64),
  })
  .strict();
export type MiniAppInstanceManifest = z.infer<typeof MiniAppInstanceManifestSchema>;

export const MiniAppArtifactRefSchema = z
  .object({
    kind: MiniAppArtifactKindSchema,
    digest: MiniAppArtifactDigestSchema,
    manifestDigest: MiniAppArtifactDigestSchema,
    sizeBytes: z.number().int().nonnegative(),
    fileCount: z.number().int().positive(),
  })
  .strict();
export type MiniAppArtifactRef = z.infer<typeof MiniAppArtifactRefSchema>;

export const MiniAppArtifactFileSchema = z
  .object({
    path: z.string().trim().min(1).max(4_096),
    sizeBytes: z.number().int().nonnegative(),
    digest: MiniAppArtifactDigestSchema,
  })
  .strict();
export type MiniAppArtifactFile = z.infer<typeof MiniAppArtifactFileSchema>;

export const MiniAppFrontendArtifactRefSchema = MiniAppArtifactRefSchema.extend({ kind: z.literal("frontend") }).strict();
export const MiniAppInstanceArtifactRefSchema = MiniAppArtifactRefSchema.extend({ kind: z.literal("instance") }).strict();
export type MiniAppFrontendArtifactRef = z.infer<typeof MiniAppFrontendArtifactRefSchema>;
export type MiniAppInstanceArtifactRef = z.infer<typeof MiniAppInstanceArtifactRefSchema>;

export const MiniAppFrontendDeliverySchema = z
  .object({
    ref: MiniAppFrontendArtifactRefSchema,
    entry: z.string().trim().min(1).max(4_096),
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

/** One authoritative App revision binds both artifact digests atomically. */
export const MiniAppAppRevisionSchema = z
  .object({
    revision: z.number().int().positive(),
    frontend: MiniAppFrontendArtifactRefSchema,
    instance: MiniAppInstanceArtifactRefSchema.optional(),
  })
  .strict();
export type MiniAppAppRevision = z.infer<typeof MiniAppAppRevisionSchema>;

export const MiniAppPackageErrorCodeSchema = z.enum([
  "invalid_package",
  "invalid_manifest",
  "wrong_package_kind",
  "unsafe_path",
  "symlink",
  "non_regular_file",
  "missing_entry",
  "too_many_files",
  "file_too_large",
  "package_too_large",
  "contract_mismatch",
]);
export type MiniAppPackageErrorCode = z.infer<typeof MiniAppPackageErrorCodeSchema>;

export const MiniAppPackageErrorSchema = z
  .object({
    code: MiniAppPackageErrorCodeSchema,
    message: z.string().trim().min(1).max(2000),
    path: z.string().max(1024).optional(),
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
    stateRevision: z.number().int().positive(),
    status: MiniAppStatusSchema,
    frontend: MiniAppFrontendArtifactRefSchema,
    instance: MiniAppInstanceArtifactRefSchema.optional(),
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
    /** Built frontend package directory in the target instance workspace. */
    frontendPath: z.string().trim().min(1).max(4_096),
    /** Optional instance-only script package directory in the same workspace. */
    instancePath: z.string().trim().min(1).max(4_096).optional(),
  })
  .strict();
export type MiniAppPackageSource = z.infer<typeof MiniAppPackageSourceSchema>;

export const MiniAppCreateInputSchema = MiniAppPackageSourceSchema.extend({
  name: MiniAppRecordSchema.shape.name,
  description: MiniAppRecordSchema.shape.description.optional(),
  storyId: z.string().trim().min(1).max(160).optional(),
}).strict();
export type MiniAppCreateInput = z.infer<typeof MiniAppCreateInputSchema>;

export const MiniAppUpdateInputSchema = z
  .object({
    expectedRevision: z.number().int().positive(),
    frontendPath: z.string().trim().min(1).max(4_096).optional(),
    /** null removes the instance package; absence retains the current one. */
    instancePath: z.string().trim().min(1).max(4_096).nullable().optional(),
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
  "bridge_workspace_unavailable",
  "bridge_path_forbidden",
  "bridge_file_not_found",
  "bridge_file_not_regular",
  "bridge_file_too_large",
  "bridge_file_not_utf8",
  "bridge_ai_session_not_found",
  "bridge_ai_session_forbidden",
  "bridge_ai_session_create_failed",
  "bridge_script_not_found",
  "bridge_script_input_invalid",
  "bridge_script_busy",
  "bridge_script_run_not_found",
  "bridge_script_run_conflict",
  "bridge_script_unavailable",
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
    instanceDigest: MiniAppArtifactDigestSchema.optional(),
    storyId: z.string().trim().min(1).max(160).optional(),
    capabilities: MiniAppBridgeCapabilitiesSchema,
    /** Stable identifier for the authorized file root; never an absolute path. */
    workspaceId: z.string().trim().min(1).max(80),
    expiresAt: z.string().datetime({ offset: true }),
  })
  .strict();
export type MiniAppBridgeSession = z.infer<typeof MiniAppBridgeSessionSchema>;

export const MiniAppBridgeCloseResultSchema = z.object({ closed: z.boolean() }).strict();
export type MiniAppBridgeCloseResult = z.infer<typeof MiniAppBridgeCloseResultSchema>;

export const MiniAppBridgeFileEncodingSchema = z.enum(["utf8", "base64"]);
export type MiniAppBridgeFileEncoding = z.infer<typeof MiniAppBridgeFileEncodingSchema>;

export const MiniAppBridgeFileReadInputSchema = z
  .object({
    path: z.string().trim().min(1).max(4_096),
    encoding: MiniAppBridgeFileEncodingSchema.default("utf8"),
  })
  .strict();
export type MiniAppBridgeFileReadInput = z.infer<typeof MiniAppBridgeFileReadInputSchema>;

export const MiniAppBridgeFileReadResultSchema = z
  .object({
    path: z.string().trim().min(1).max(4_096),
    encoding: MiniAppBridgeFileEncodingSchema,
    content: z.string(),
    sizeBytes: z.number().int().nonnegative().max(MINI_APP_BRIDGE_FILE_MAX_BYTES),
    digest: MiniAppArtifactDigestSchema,
  })
  .strict();
export type MiniAppBridgeFileReadResult = z.infer<typeof MiniAppBridgeFileReadResultSchema>;

export const MiniAppBridgePaginationSchema = z
  .object({
    page: z.number().int().min(1),
    pageSize: z.number().int().min(1).max(100),
    totalItems: z.number().int().nonnegative(),
    totalPages: z.number().int().nonnegative(),
    hasMore: z.boolean(),
  })
  .strict();
export type MiniAppBridgePagination = z.infer<typeof MiniAppBridgePaginationSchema>;

const MiniAppBridgePageInputSchema = z
  .object({
    page: z.number().int().min(1).max(500).default(1),
    pageSize: z.number().int().min(1).max(100).default(20),
  })
  .strict();

export const MiniAppBridgeAiSessionListInputSchema = MiniAppBridgePageInputSchema;
export type MiniAppBridgeAiSessionListInput = z.infer<typeof MiniAppBridgeAiSessionListInputSchema>;

export const MiniAppBridgeAiSessionSummarySchema = z
  .object({
    id: z.string().trim().min(1).max(120),
    agent: z.string().trim().min(1).max(40),
    title: z.string().trim().max(240).optional(),
    status: z.string().trim().min(1).max(40),
    storyId: z.string().trim().min(1).max(160).optional(),
    updatedAt: z.string().datetime({ offset: true }),
  })
  .strict();
export type MiniAppBridgeAiSessionSummary = z.infer<typeof MiniAppBridgeAiSessionSummarySchema>;

export const MiniAppBridgeAiSessionListResultSchema = z
  .object({
    sessions: z.array(MiniAppBridgeAiSessionSummarySchema).max(100),
    pagination: MiniAppBridgePaginationSchema,
  })
  .strict();
export type MiniAppBridgeAiSessionListResult = z.infer<typeof MiniAppBridgeAiSessionListResultSchema>;

export const MiniAppBridgeAiSessionReadInputSchema = z
  .object({
    sessionId: z.string().trim().min(1).max(120),
  })
  .strict();
export type MiniAppBridgeAiSessionReadInput = z.infer<typeof MiniAppBridgeAiSessionReadInputSchema>;

export const MiniAppBridgeAiSessionTurnSchema = z
  .object({
    id: z.string().trim().min(1).max(240),
    status: z.string().trim().min(1).max(40),
    phase: z.string().trim().min(1).max(40),
    startedAt: z.string().datetime({ offset: true }),
    updatedAt: z.string().datetime({ offset: true }),
    completedAt: z.string().datetime({ offset: true }).optional(),
  })
  .strict();
export type MiniAppBridgeAiSessionTurn = z.infer<typeof MiniAppBridgeAiSessionTurnSchema>;

export const MiniAppBridgeAiSessionReadResultSchema = z
  .object({
    session: MiniAppBridgeAiSessionSummarySchema,
    cwd: z.string().trim().min(1).max(4_096).optional(),
    modelName: z.string().trim().min(1).max(240).optional(),
    reasoningEffort: z.string().trim().min(1).max(40).optional(),
    turns: z.array(MiniAppBridgeAiSessionTurnSchema).max(50),
  })
  .strict();
export type MiniAppBridgeAiSessionReadResult = z.infer<typeof MiniAppBridgeAiSessionReadResultSchema>;

export const MiniAppBridgeAiSessionTurnReadInputSchema = z
  .object({
    sessionId: z.string().trim().min(1).max(120),
    turnId: z.string().trim().min(1).max(240),
    page: z.number().int().min(1).max(500).default(1),
    pageSize: z.number().int().min(1).max(100).default(50),
    maxTextChars: z.number().int().min(256).max(32_000).default(8_000),
  })
  .strict();
export type MiniAppBridgeAiSessionTurnReadInput = z.infer<typeof MiniAppBridgeAiSessionTurnReadInputSchema>;

const MiniAppBridgeAiSessionItemBaseSchema = z
  .object({
    id: z.string().trim().min(1).max(240),
    type: z.enum(["user-message", "ai-message", "activity"]),
  })
  .strict();

export const MiniAppBridgeAiSessionItemSchema = z.discriminatedUnion("type", [
  MiniAppBridgeAiSessionItemBaseSchema.extend({
    type: z.literal("user-message"),
    text: z.string().max(32_000),
  }).strict(),
  MiniAppBridgeAiSessionItemBaseSchema.extend({
    type: z.literal("ai-message"),
    text: z.string().max(32_000),
  }).strict(),
  MiniAppBridgeAiSessionItemBaseSchema.extend({
    type: z.literal("activity"),
    activityKind: z.string().trim().min(1).max(120),
    title: z.string().trim().min(1).max(240),
    status: z.enum(["running", "completed", "failed", "waiting"]).optional(),
    summary: z.string().max(32_000).optional(),
    input: z.string().max(32_000).optional(),
    output: z.string().max(32_000).optional(),
  }).strict(),
]);
export type MiniAppBridgeAiSessionItem = z.infer<typeof MiniAppBridgeAiSessionItemSchema>;

export const MiniAppBridgeAiSessionTurnReadResultSchema = z
  .object({
    sessionId: z.string().trim().min(1).max(120),
    turnId: z.string().trim().min(1).max(240),
    items: z.array(MiniAppBridgeAiSessionItemSchema).max(100),
    pagination: MiniAppBridgePaginationSchema,
  })
  .strict();
export type MiniAppBridgeAiSessionTurnReadResult = z.infer<typeof MiniAppBridgeAiSessionTurnReadResultSchema>;

export const MiniAppBridgeAiSessionCreateInputSchema = z
  .object({
    clientRequestId: z.string().trim().min(1).max(160),
    message: z.string().trim().min(1).max(20_000),
    agent: AiAgentKindSchema.default("codex"),
    /** Frontend packages may only request an approval-gated session. */
    permissionMode: z.literal("ask").default("ask"),
    modelSelection: AiSessionModelSelectionSchema.optional(),
    reasoningEffort: AiSessionReasoningEffortSchema.optional(),
  })
  .strict();
export type MiniAppBridgeAiSessionCreateInput = z.infer<typeof MiniAppBridgeAiSessionCreateInputSchema>;

export const MiniAppBridgeAiSessionCreateResultSchema = z
  .object({
    disposition: z.enum(["created", "already-created"]),
    aiSessionId: z.string().trim().min(1).max(120),
  })
  .strict();
export type MiniAppBridgeAiSessionCreateResult = z.infer<typeof MiniAppBridgeAiSessionCreateResultSchema>;

export const MiniAppScriptRunStatusSchema = z.enum([
  "running",
  "succeeded",
  "failed",
  "timed-out",
  "cancelled",
  "output-too-large",
]);
export type MiniAppScriptRunStatus = z.infer<typeof MiniAppScriptRunStatusSchema>;

export const MiniAppScriptRunErrorCodeSchema = z.enum([
  "script_failed",
  "script_output_invalid",
  "script_timeout",
  "script_output_too_large",
  "script_cancelled",
  "script_isolation_unavailable",
]);
export type MiniAppScriptRunErrorCode = z.infer<typeof MiniAppScriptRunErrorCodeSchema>;

export const MiniAppScriptRunErrorSchema = z
  .object({
    code: MiniAppScriptRunErrorCodeSchema,
    message: z.string().trim().min(1).max(4_000),
  })
  .strict();
export type MiniAppScriptRunError = z.infer<typeof MiniAppScriptRunErrorSchema>;

export const MiniAppBridgeScriptExecuteInputSchema = z
  .object({
    clientRequestId: z.string().trim().min(1).max(160),
    scriptId: MiniAppScriptIdSchema,
    input: z.unknown().refine((value) => value !== undefined, "Script input is required."),
  })
  .strict();
export type MiniAppBridgeScriptExecuteInput = z.infer<typeof MiniAppBridgeScriptExecuteInputSchema>;

export const MiniAppBridgeScriptRunInputSchema = z
  .object({
    runId: z.string().trim().min(1).max(160),
  })
  .strict();
export type MiniAppBridgeScriptRunInput = z.infer<typeof MiniAppBridgeScriptRunInputSchema>;

export const MiniAppScriptRunSchema = z
  .object({
    runId: z.string().trim().min(1).max(160),
    clientRequestId: z.string().trim().min(1).max(160),
    appId: MiniAppIdSchema,
    revision: z.number().int().positive(),
    frontendDigest: MiniAppArtifactDigestSchema,
    instanceDigest: MiniAppArtifactDigestSchema,
    scriptId: MiniAppScriptIdSchema,
    status: MiniAppScriptRunStatusSchema,
    startedAt: z.string().datetime({ offset: true }),
    completedAt: z.string().datetime({ offset: true }).optional(),
    output: z.unknown().optional(),
    error: MiniAppScriptRunErrorSchema.optional(),
    stdout: z.string(),
    stderr: z.string(),
    outputBytes: z.number().int().nonnegative(),
    outputTruncated: z.boolean(),
  })
  .strict();
export type MiniAppScriptRun = z.infer<typeof MiniAppScriptRunSchema>;

/**
 * Private binding shared by Control Plane, node-agent, and the controlled
 * instance. Callers never provide these fields directly; they are derived from
 * the server-side Bridge session and the App index.
 */
export const MiniAppBridgeBindingSchema = z
  .object({
    sessionId: MiniAppBridgeSessionIdSchema,
    actorRef: MiniAppBridgeActorRefSchema,
    appId: MiniAppIdSchema,
    viewId: MiniAppBridgeViewIdSchema,
    revision: z.number().int().positive(),
    frontendDigest: MiniAppArtifactDigestSchema,
    instanceDigest: MiniAppArtifactDigestSchema.optional(),
    storyId: z.string().trim().min(1).max(160).optional(),
  })
  .strict();
export type MiniAppBridgeBinding = z.infer<typeof MiniAppBridgeBindingSchema>;

function isSafeRelativePath(value: string) {
  if (!value || value.includes("\0") || value.includes("\\") || value.startsWith("/")) return false;
  if (/^[a-zA-Z]:/.test(value)) return false;
  const segments = value.split("/");
  return segments.every((segment) => segment.length > 0 && segment !== "." && segment !== "..");
}

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .filter(([, item]) => item !== undefined)
        .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
        .map(([key, item]) => [key, canonicalize(item)]),
    );
  }
  return value;
}

export function canonicalMiniAppJson(value: unknown) {
  return JSON.stringify(canonicalize(value));
}

export function assertSafeMiniAppRelativePath(value: string, field = "path") {
  if (!isSafeRelativePath(value)) {
    throw new Error(`${field} must be a non-empty package-relative POSIX path without . or .. segments.`);
  }
  return value;
}

export function parseMiniAppFrontendManifest(input: unknown) {
  const manifest = MiniAppFrontendManifestSchema.parse(input);
  assertSafeMiniAppRelativePath(manifest.entry, "frontend entry");
  for (const script of manifest.scripts || []) {
    if (!MiniAppScriptIdSchema.safeParse(script.id).success) {
      throw new Error(`Invalid frontend script ID ${JSON.stringify(script.id)}.`);
    }
  }
  return manifest;
}

export function parseMiniAppInstanceManifest(input: unknown) {
  const manifest = MiniAppInstanceManifestSchema.parse(input);
  const ids = new Set<string>();
  for (const script of manifest.scripts) {
    assertSafeMiniAppRelativePath(script.entry, `script ${script.id} entry`);
    if (ids.has(script.id)) throw new Error(`Duplicate instance script ID ${script.id}.`);
    ids.add(script.id);
  }
  return manifest;
}

function sameContractValue(left: unknown, right: unknown) {
  return canonicalMiniAppJson(left) === canonicalMiniAppJson(right);
}

/**
 * Cross-checks the frontend's declared script contract against the instance
 * package implementation. Extra instance scripts are allowed for future UI
 * versions; a frontend claim without a matching implementation is not.
 */
export function miniAppScriptContractIssues(
  frontend: MiniAppFrontendManifest,
  instance: MiniAppInstanceManifest | undefined,
): MiniAppPackageError[] {
  const issues: MiniAppPackageError[] = [];
  const declared = frontend.scripts || [];
  const implemented = new Map((instance?.scripts || []).map((script) => [script.id, script]));
  const seen = new Set<string>();
  for (const script of declared) {
    if (seen.has(script.id)) {
      issues.push({ code: "contract_mismatch", message: `Frontend declares script ${script.id} more than once.`, path: "mini-app.json" });
      continue;
    }
    seen.add(script.id);
    const target = implemented.get(script.id);
    if (!target) {
      issues.push({
        code: "contract_mismatch",
        message: `Frontend declares script ${script.id}, but the instance package does not implement it.`,
        path: "mini-app.json",
      });
      continue;
    }
    if (!sameContractValue(script.inputSchema, target.inputSchema) || !sameContractValue(script.outputSchema, target.outputSchema)) {
      issues.push({
        code: "contract_mismatch",
        message: `Frontend and instance contracts differ for script ${script.id}.`,
        path: "mini-app.json",
      });
    }
  }
  return issues;
}

export function assertMiniAppScriptContracts(
  frontend: MiniAppFrontendManifest,
  instance: MiniAppInstanceManifest | undefined,
) {
  const issues = miniAppScriptContractIssues(frontend, instance);
  if (issues.length) {
    const detail = issues.map((issue) => issue.message).join(" ");
    throw Object.assign(new Error(detail), { code: issues[0].code, issues });
  }
}

export function bindMiniAppRevision(input: {
  revision: number;
  frontend: MiniAppArtifactRef;
  instance?: MiniAppArtifactRef;
}) {
  return MiniAppAppRevisionSchema.parse(input);
}

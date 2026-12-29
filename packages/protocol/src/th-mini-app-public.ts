/**
 * Public th-mini-app wire contract shared with Web, desktop, and mobile clients.
 *
 * Package manifests, private Bridge bindings, GC commands, and package-store
 * helpers live in `th-mini-app-internal.ts` and are available only through the internal
 * package entry.
 */
import { z } from "zod";
import { ThMiniAppIconPathSchema, ThMiniAppSemVerSchema, type ThMiniAppBackendStatus } from "@task-handoff/th-mini-app-protocol";
import {
  DEFAULT_TH_MINI_APP_SETTINGS,
  TH_MINI_APP_DEFAULT_TEMPORARY_IDLE_AFTER_MS,
  TH_MINI_APP_DEFAULT_MAX_TEMPORARY_APPS,
  TH_MINI_APP_PROTOCOL_VERSION,
  ThMiniAppArtifactDigestSchema,
  ThMiniAppBridgeCancelInputSchema,
  ThMiniAppBridgeCancelResultSchema,
  ThMiniAppBridgeCapabilitiesSchema,
  ThMiniAppBridgeCatalogResultSchema,
  ThMiniAppBridgeCloseResultSchema,
  ThMiniAppBridgeErrorCodeSchema,
  ThMiniAppBridgeInvokeInputSchema,
  ThMiniAppBridgeInvokeResultSchema,
  ThMiniAppBridgeSessionCreateInputSchema,
  ThMiniAppBridgeSessionSchema,
  ThMiniAppCapabilitiesSchema,
  ThMiniAppChangeTypeSchema,
  ThMiniAppCreateInputSchema,
  ThMiniAppEventType,
  ThMiniAppFrontendArtifactRefSchema,
  ThMiniAppFrontendDeliverySchema,
  ThMiniAppFrontendFileExpectationSchema,
  ThMiniAppIdSchema,
  ThMiniAppOpenInputSchema,
  ThMiniAppSettingsSchema,
  ThMiniAppSettingsUpdateInputSchema,
  ThMiniAppSnapshotChangedEventSchema,
  ThMiniAppStatusSchema,
  ThMiniAppRetentionSchema,
  ThMiniAppLifecycleInputSchema,
  type ThMiniAppRetention,
  type ThMiniAppLifecycleInput,
  ThMiniAppUpdateInputSchema,
  assertSafeThMiniAppRelativePath,
  supportedThMiniAppCapabilities,
  unsupportedThMiniAppCapabilities,
  type ThMiniAppArtifactDigest,
  type ThMiniAppArtifactFile,
  type ThMiniAppBridgeCancelInput,
  type ThMiniAppBridgeCancelResult,
  type ThMiniAppBridgeCapabilities,
  type ThMiniAppBridgeCatalogResult,
  type ThMiniAppBridgeCloseResult,
  type ThMiniAppBridgeErrorCode,
  type ThMiniAppBridgeInvokeInput,
  type ThMiniAppBridgeInvokeResult,
  type ThMiniAppBridgeSession,
  type ThMiniAppBridgeSessionCreateInput,
  type ThMiniAppCapabilities,
  type ThMiniAppChangeType,
  type ThMiniAppCreateInput,
  type ThMiniAppFrontendArtifactRef,
  type ThMiniAppFrontendDelivery,
  type ThMiniAppFrontendFileExpectation,
  type ThMiniAppId,
  type ThMiniAppInvokeOutcome,
  type ThMiniAppOpenInput,
  type ThMiniAppSettings,
  type ThMiniAppSettingsUpdateInput,
  type ThMiniAppSnapshotChangedEvent,
  type ThMiniAppStatus,
  type ThMiniAppUpdateInput,
} from "./th-mini-app-internal.ts";

/**
 * Client-facing App metadata. The backend artifact reference and digest are an
 * execution binding owned by the node-agent and are intentionally absent.
 */
export const ThMiniAppRecordSchema = z
  .object({
    id: ThMiniAppIdSchema,
    instanceId: z.string().trim().min(1).max(160),
    storyId: z.string().trim().min(1).max(160).optional(),
    name: z.string().trim().min(1).max(120),
    description: z.string().trim().max(500).optional(),
    revision: z.number().int().positive(),
    stateRevision: z.number().int().positive(),
    status: ThMiniAppStatusSchema,
    retention: ThMiniAppRetentionSchema,
    hasProject: z.boolean().optional(),
    supportsTab: z.boolean().optional(),
    icon: ThMiniAppIconPathSchema.optional(),
    frontend: ThMiniAppFrontendArtifactRefSchema,
    hasBackend: z.boolean(),
    storeOrigin: z.object({
      miniAppId: ThMiniAppIdSchema,
      version: ThMiniAppSemVerSchema,
      locallyModified: z.boolean(),
    }).passthrough().optional(),
    lastOpenedAt: z.string().datetime({ offset: true }).optional(),
    idleSinceAt: z.string().datetime({ offset: true }),
    archivedAt: z.string().datetime({ offset: true }).optional(),
    createdAt: z.string().datetime({ offset: true }),
    updatedAt: z.string().datetime({ offset: true }),
  });
export type ThMiniAppRecord = z.infer<typeof ThMiniAppRecordSchema>;

export function canOpenThMiniAppTab(app: Pick<ThMiniAppRecord, "supportsTab">) {
  // Compatibility for v0.0.83: existing tab launches predate the per-revision surface flag.
  return app.supportsTab !== false;
}

export const ThMiniAppSnapshotSchema = z
  .object({
    instanceId: z.string().trim().min(1).max(160),
    revision: z.number().int().nonnegative(),
    apps: z.array(ThMiniAppRecordSchema),
    settings: ThMiniAppSettingsSchema,
    temporaryAppCount: z.number().int().nonnegative(),
  });
export type ThMiniAppSnapshot = z.infer<typeof ThMiniAppSnapshotSchema>;

export const ThMiniAppChangeEventSchema = z
  .object({
    type: ThMiniAppChangeTypeSchema,
    instanceId: z.string().trim().min(1).max(160),
    appId: ThMiniAppIdSchema,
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

/**
 * Binds the host-injected entry document to the Bridge session that the shell
 * will hand a MessagePort to. Static apps authorize without either field.
 */
export const ThMiniAppEntryDocumentInputSchema = z
  .object({
    bridgeSessionId: z.string().trim().min(1).max(160).optional(),
    handshakeNonce: z.string().min(32).max(200).optional(),
    bridgeTransport: z.enum(["message-port", "electron-debug"]).optional(),
  });
export type ThMiniAppEntryDocumentInput = z.infer<typeof ThMiniAppEntryDocumentInputSchema>;

export const ThMiniAppEntryDocumentResultSchema = z
  .object({
    entryDocumentUrl: z.string().trim().regex(/^\/(?!\/)/).max(4_096),
    expiresAt: z.string().datetime({ offset: true }),
  });
export type ThMiniAppEntryDocumentResult = z.infer<typeof ThMiniAppEntryDocumentResultSchema>;

export {
  DEFAULT_TH_MINI_APP_SETTINGS,
  TH_MINI_APP_DEFAULT_TEMPORARY_IDLE_AFTER_MS,
  TH_MINI_APP_DEFAULT_MAX_TEMPORARY_APPS,
  TH_MINI_APP_PROTOCOL_VERSION,
  ThMiniAppArtifactDigestSchema,
  ThMiniAppBridgeCancelInputSchema,
  ThMiniAppBridgeCancelResultSchema,
  ThMiniAppBridgeCapabilitiesSchema,
  ThMiniAppBridgeCatalogResultSchema,
  ThMiniAppBridgeCloseResultSchema,
  ThMiniAppBridgeErrorCodeSchema,
  ThMiniAppBridgeInvokeInputSchema,
  ThMiniAppBridgeInvokeResultSchema,
  ThMiniAppBridgeSessionCreateInputSchema,
  ThMiniAppBridgeSessionSchema,
  ThMiniAppCapabilitiesSchema,
  ThMiniAppChangeTypeSchema,
  ThMiniAppCreateInputSchema,
  ThMiniAppEventType,
  ThMiniAppFrontendArtifactRefSchema,
  ThMiniAppFrontendDeliverySchema,
  ThMiniAppFrontendFileExpectationSchema,
  ThMiniAppIdSchema,
  ThMiniAppOpenInputSchema,
  ThMiniAppSettingsSchema,
  ThMiniAppSettingsUpdateInputSchema,
  ThMiniAppSnapshotChangedEventSchema,
  ThMiniAppStatusSchema,
  ThMiniAppRetentionSchema,
  ThMiniAppLifecycleInputSchema,
  type ThMiniAppRetention,
  type ThMiniAppLifecycleInput,
  ThMiniAppUpdateInputSchema,
  assertSafeThMiniAppRelativePath,
  supportedThMiniAppCapabilities,
  unsupportedThMiniAppCapabilities,
  type ThMiniAppArtifactDigest,
  type ThMiniAppArtifactFile,
  type ThMiniAppBackendStatus,
  type ThMiniAppBridgeCancelInput,
  type ThMiniAppBridgeCancelResult,
  type ThMiniAppBridgeCapabilities,
  type ThMiniAppBridgeCatalogResult,
  type ThMiniAppBridgeCloseResult,
  type ThMiniAppBridgeErrorCode,
  type ThMiniAppBridgeInvokeInput,
  type ThMiniAppBridgeInvokeResult,
  type ThMiniAppBridgeSession,
  type ThMiniAppBridgeSessionCreateInput,
  type ThMiniAppCapabilities,
  type ThMiniAppChangeType,
  type ThMiniAppCreateInput,
  type ThMiniAppFrontendArtifactRef,
  type ThMiniAppFrontendDelivery,
  type ThMiniAppFrontendFileExpectation,
  type ThMiniAppId,
  type ThMiniAppInvokeOutcome,
  type ThMiniAppOpenInput,
  type ThMiniAppSettings,
  type ThMiniAppSettingsUpdateInput,
  type ThMiniAppSnapshotChangedEvent,
  type ThMiniAppStatus,
  type ThMiniAppUpdateInput,
} from "./th-mini-app-internal.ts";

export {
  TH_MINI_APP_SDK_CHANNEL,
  TH_MINI_APP_SDK_CHANNEL_VERSION,
  ThMiniAppSdkRequestSchema,
  ThMiniAppSdkResponseSchema,
  type ThMiniAppError,
  type ThMiniAppSdkRequest,
  type ThMiniAppSdkResponse,
} from "@task-handoff/th-mini-app-protocol";

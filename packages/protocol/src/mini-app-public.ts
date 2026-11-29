/**
 * Public mini-app wire contract shared with Web, desktop, and mobile clients.
 *
 * Package manifests, private Bridge bindings, GC commands, and package-store
 * helpers live in `mini-app-internal.ts` and are available only through the internal
 * package entry.
 */
import { z } from "zod";
import type { MiniAppBackendStatus } from "@task-handoff/mini-app-protocol";
import {
  DEFAULT_MINI_APP_SETTINGS,
  MINI_APP_DEFAULT_IDLE_ARCHIVE_AFTER_MS,
  MINI_APP_DEFAULT_MAX_ACTIVE_APPS,
  MINI_APP_PROTOCOL_VERSION,
  MiniAppArtifactDigestSchema,
  MiniAppBridgeCancelInputSchema,
  MiniAppBridgeCancelResultSchema,
  MiniAppBridgeCapabilitiesSchema,
  MiniAppBridgeCatalogResultSchema,
  MiniAppBridgeCloseResultSchema,
  MiniAppBridgeErrorCodeSchema,
  MiniAppBridgeInvokeInputSchema,
  MiniAppBridgeInvokeResultSchema,
  MiniAppBridgeSessionCreateInputSchema,
  MiniAppBridgeSessionSchema,
  MiniAppCapabilitiesSchema,
  MiniAppChangeTypeSchema,
  MiniAppCreateInputSchema,
  MiniAppEventType,
  MiniAppFrontendArtifactRefSchema,
  MiniAppFrontendDeliverySchema,
  MiniAppFrontendFileExpectationSchema,
  MiniAppIdSchema,
  MiniAppOpenInputSchema,
  MiniAppSettingsSchema,
  MiniAppSettingsUpdateInputSchema,
  MiniAppSnapshotChangedEventSchema,
  MiniAppStatusSchema,
  MiniAppUpdateInputSchema,
  assertSafeMiniAppRelativePath,
  supportedMiniAppCapabilities,
  unsupportedMiniAppCapabilities,
  type MiniAppArtifactDigest,
  type MiniAppArtifactFile,
  type MiniAppBridgeCancelInput,
  type MiniAppBridgeCancelResult,
  type MiniAppBridgeCapabilities,
  type MiniAppBridgeCatalogResult,
  type MiniAppBridgeCloseResult,
  type MiniAppBridgeErrorCode,
  type MiniAppBridgeInvokeInput,
  type MiniAppBridgeInvokeResult,
  type MiniAppBridgeSession,
  type MiniAppBridgeSessionCreateInput,
  type MiniAppCapabilities,
  type MiniAppChangeType,
  type MiniAppCreateInput,
  type MiniAppFrontendArtifactRef,
  type MiniAppFrontendDelivery,
  type MiniAppFrontendFileExpectation,
  type MiniAppId,
  type MiniAppInvokeOutcome,
  type MiniAppOpenInput,
  type MiniAppSettings,
  type MiniAppSettingsUpdateInput,
  type MiniAppSnapshotChangedEvent,
  type MiniAppStatus,
  type MiniAppUpdateInput,
} from "./mini-app-internal.ts";

/**
 * Client-facing App metadata. The backend artifact reference and digest are an
 * execution binding owned by the node-agent and are intentionally absent.
 */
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
    hasBackend: z.boolean(),
    lastOpenedAt: z.string().datetime({ offset: true }).optional(),
    idleSinceAt: z.string().datetime({ offset: true }),
    archivedAt: z.string().datetime({ offset: true }).optional(),
    createdAt: z.string().datetime({ offset: true }),
    updatedAt: z.string().datetime({ offset: true }),
  })
  .strict();
export type MiniAppRecord = z.infer<typeof MiniAppRecordSchema>;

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

export const MiniAppChangeEventSchema = z
  .object({
    type: MiniAppChangeTypeSchema,
    instanceId: z.string().trim().min(1).max(160),
    appId: MiniAppIdSchema,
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

/**
 * Binds the host-injected entry document to the Bridge session that the shell
 * will hand a MessagePort to. Static apps authorize without either field.
 */
export const MiniAppEntryDocumentInputSchema = z
  .object({
    bridgeSessionId: z.string().trim().min(1).max(160).optional(),
    handshakeNonce: z.string().min(32).max(200).optional(),
    bridgeTransport: z.enum(["message-port", "electron-debug"]).optional(),
  })
  .strict();
export type MiniAppEntryDocumentInput = z.infer<typeof MiniAppEntryDocumentInputSchema>;

export const MiniAppEntryDocumentResultSchema = z
  .object({
    entryDocumentUrl: z.string().trim().regex(/^\/(?!\/)/).max(4_096),
    expiresAt: z.string().datetime({ offset: true }),
  })
  .strict();
export type MiniAppEntryDocumentResult = z.infer<typeof MiniAppEntryDocumentResultSchema>;

export {
  DEFAULT_MINI_APP_SETTINGS,
  MINI_APP_DEFAULT_IDLE_ARCHIVE_AFTER_MS,
  MINI_APP_DEFAULT_MAX_ACTIVE_APPS,
  MINI_APP_PROTOCOL_VERSION,
  MiniAppArtifactDigestSchema,
  MiniAppBridgeCancelInputSchema,
  MiniAppBridgeCancelResultSchema,
  MiniAppBridgeCapabilitiesSchema,
  MiniAppBridgeCatalogResultSchema,
  MiniAppBridgeCloseResultSchema,
  MiniAppBridgeErrorCodeSchema,
  MiniAppBridgeInvokeInputSchema,
  MiniAppBridgeInvokeResultSchema,
  MiniAppBridgeSessionCreateInputSchema,
  MiniAppBridgeSessionSchema,
  MiniAppCapabilitiesSchema,
  MiniAppChangeTypeSchema,
  MiniAppCreateInputSchema,
  MiniAppEventType,
  MiniAppFrontendArtifactRefSchema,
  MiniAppFrontendDeliverySchema,
  MiniAppFrontendFileExpectationSchema,
  MiniAppIdSchema,
  MiniAppOpenInputSchema,
  MiniAppSettingsSchema,
  MiniAppSettingsUpdateInputSchema,
  MiniAppSnapshotChangedEventSchema,
  MiniAppStatusSchema,
  MiniAppUpdateInputSchema,
  assertSafeMiniAppRelativePath,
  supportedMiniAppCapabilities,
  unsupportedMiniAppCapabilities,
  type MiniAppArtifactDigest,
  type MiniAppArtifactFile,
  type MiniAppBackendStatus,
  type MiniAppBridgeCancelInput,
  type MiniAppBridgeCancelResult,
  type MiniAppBridgeCapabilities,
  type MiniAppBridgeCatalogResult,
  type MiniAppBridgeCloseResult,
  type MiniAppBridgeErrorCode,
  type MiniAppBridgeInvokeInput,
  type MiniAppBridgeInvokeResult,
  type MiniAppBridgeSession,
  type MiniAppBridgeSessionCreateInput,
  type MiniAppCapabilities,
  type MiniAppChangeType,
  type MiniAppCreateInput,
  type MiniAppFrontendArtifactRef,
  type MiniAppFrontendDelivery,
  type MiniAppFrontendFileExpectation,
  type MiniAppId,
  type MiniAppInvokeOutcome,
  type MiniAppOpenInput,
  type MiniAppSettings,
  type MiniAppSettingsUpdateInput,
  type MiniAppSnapshotChangedEvent,
  type MiniAppStatus,
  type MiniAppUpdateInput,
} from "./mini-app-internal.ts";

export {
  MINI_APP_SDK_CHANNEL,
  MINI_APP_SDK_CHANNEL_VERSION,
  MiniAppSdkRequestSchema,
  MiniAppSdkResponseSchema,
  type MiniAppError,
  type MiniAppSdkRequest,
  type MiniAppSdkResponse,
} from "@task-handoff/mini-app-protocol";

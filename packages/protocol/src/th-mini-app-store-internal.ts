import { z } from "zod";
import {
  TH_MINI_APP_MAX_PACKAGE_BYTES,
  ThMiniAppArtifactRefSchema,
  ThMiniAppDigestSchema,
  ThMiniAppIdSchema,
  ThMiniAppManifestSchema,
  ThMiniAppSemVerSchema,
} from "@task-handoff/th-mini-app-protocol";
import { ThMiniAppCatalogPackageSchema } from "./th-mini-app-catalog.ts";
import { ThMiniAppStoreOriginRecordSchema } from "./th-mini-app-internal.ts";
import { ThMiniAppRecordSchema } from "./th-mini-app-public.ts";

/** Capability added to Node Agent documents; absence closes only the store domain. */
export const ThMiniAppStoreCapabilitiesSchema = z
  .object({
    install: z.boolean().default(false),
    packageDownload: z.boolean().default(false),
    storeOrigin: z.boolean().default(false),
  })
  .strip();
export type ThMiniAppStoreCapabilities = z.infer<typeof ThMiniAppStoreCapabilitiesSchema>;

export function unsupportedThMiniAppStoreCapabilities(): ThMiniAppStoreCapabilities {
  return { install: false, packageDownload: false, storeOrigin: false };
}

export const ThMiniAppStoreOriginSchema = ThMiniAppStoreOriginRecordSchema;
export type ThMiniAppStoreOrigin = z.infer<typeof ThMiniAppStoreOriginSchema>;

export const ThMiniAppResolvedCatalogEntrySchema = z
  .object({
    miniAppId: ThMiniAppIdSchema,
    version: ThMiniAppSemVerSchema,
    name: z.string().trim().min(1).max(120),
    localizedNames: z.record(z.string(), z.string().trim().min(1).max(120)).optional(),
    description: z.string().trim().max(500).optional(),
    localizedDescriptions: z.record(z.string(), z.string().trim().max(500)).optional(),
    package: ThMiniAppCatalogPackageSchema,
    provenance: z.array(z.object({
      sourceId: z.string().trim().min(1).max(160),
      sourceKind: z.enum(["official", "third-party"]),
      sourceUrl: z.string().url().max(4_096),
    }).passthrough()).min(1),
  })
  .passthrough();
export type ThMiniAppResolvedCatalogEntry = z.infer<typeof ThMiniAppResolvedCatalogEntrySchema>;

export const ThMiniAppStoreOperationSchema = z.enum(["install", "update"]);
export type ThMiniAppStoreOperation = z.infer<typeof ThMiniAppStoreOperationSchema>;

/** Control Plane → Node Agent private command. It carries a reference, never package bytes. */
export const ThMiniAppStoreInstallCommandSchema = z
  .object({
    requestId: z.string().trim().min(1).max(160),
    entry: ThMiniAppResolvedCatalogEntrySchema,
    expectedRevision: z.number().int().positive().optional(),
    overwriteLocalChanges: z.boolean().default(false),
  })
  .passthrough();
export type ThMiniAppStoreInstallCommand = z.infer<typeof ThMiniAppStoreInstallCommandSchema>;

export const ThMiniAppStoreInstallCommandResultSchema = z
  .object({
    app: ThMiniAppRecordSchema,
    created: z.boolean(),
    replayed: z.boolean().default(false),
  })
  .passthrough();
export type ThMiniAppStoreInstallCommandResult = z.infer<typeof ThMiniAppStoreInstallCommandResultSchema>;

/** Node Agent → Controlled Instance result after safe archive ingestion. */
export const ThMiniAppStoreIngestResultSchema = z
  .object({
    manifest: ThMiniAppManifestSchema,
    manifestDigest: ThMiniAppDigestSchema,
    projectDigest: ThMiniAppDigestSchema,
    frontend: ThMiniAppArtifactRefSchema.extend({ kind: z.literal("frontend") }),
    backend: ThMiniAppArtifactRefSchema.extend({ kind: z.literal("backend") }).optional(),
  })
  .passthrough();
export type ThMiniAppStoreIngestResult = z.infer<typeof ThMiniAppStoreIngestResultSchema>;

export const TH_MINI_APP_STORE_ARCHIVE_FORMAT = "tar.gz";
export const TH_MINI_APP_STORE_ARCHIVE_CONTENT_TYPE = "application/gzip";
export const TH_MINI_APP_STORE_INGEST_PATH = "/api/internal/node-agent/th-mini-apps/store/ingest";
export const TH_MINI_APP_STORE_INSTALL_ROUTE_SUFFIX = "/store/install";
export const TH_MINI_APP_STORE_DIGEST_HEADER = "x-th-mini-app-package-digest";
export const TH_MINI_APP_STORE_SIZE_HEADER = "x-th-mini-app-package-size";
export const TH_MINI_APP_STORE_MAX_ARCHIVE_BYTES = TH_MINI_APP_MAX_PACKAGE_BYTES;

import { z } from "zod";
import {
  TH_MINI_APP_MAX_PACKAGE_BYTES,
  compareThMiniAppSemVer,
  ThMiniAppDigestSchema,
  ThMiniAppIdSchema,
  ThMiniAppSemVerSchema,
} from "@task-handoff/th-mini-app-protocol";
import { ThMiniAppRecordSchema, type ThMiniAppRecord } from "./th-mini-app-public.ts";

export { compareThMiniAppSemVer };

export const TH_MINI_APP_CATALOG_SCHEMA_VERSION = "2026-12-18";
export const TH_MINI_APP_OFFICIAL_CATALOG_SOURCE_ID = "source_official";
export const TH_MINI_APP_CATALOG_CHANGED_EVENT_TYPE = "th-mini-app-catalog.changed";
export const DEFAULT_TH_MINI_APP_OFFICIAL_CATALOG_URL = "https://images.thandoff.com/th-mini-apps/v1/catalog.json";

const CatalogLocaleSchema = z.string().trim().min(2).max(35);
const CatalogLocalizedTextMapSchema = z.record(CatalogLocaleSchema, z.string().trim().min(1).max(500));
const CatalogImageUrlSchema = z.string().trim().max(4_096).refine((url) => isAllowedThMiniAppStoreUrl(url), "Expected a public HTTPS image URL.");
const catalogImages = {
  iconUrl: CatalogImageUrlSchema.optional(),
  imageUrl: CatalogImageUrlSchema.optional(),
};

export const ThMiniAppCatalogSourceKindSchema = z.enum(["official", "third-party"]);
export type ThMiniAppCatalogSourceKind = z.infer<typeof ThMiniAppCatalogSourceKindSchema>;

export const ThMiniAppCatalogSourceStatusSchema = z.enum(["ready", "stale", "error", "pending"]);
export type ThMiniAppCatalogSourceStatus = z.infer<typeof ThMiniAppCatalogSourceStatusSchema>;

export const ThMiniAppCatalogPackageSchema = z
  .object({
    url: z.string().url().max(4_096),
    digest: ThMiniAppDigestSchema,
    sizeBytes: z.number().int().positive().max(TH_MINI_APP_MAX_PACKAGE_BYTES),
  })
  .passthrough();
export type ThMiniAppCatalogPackage = z.infer<typeof ThMiniAppCatalogPackageSchema>;

/** Static catalog document published by the official or a third-party source. */
export const ThMiniAppCatalogEntrySchema = z
  .object({
    miniAppId: ThMiniAppIdSchema,
    version: ThMiniAppSemVerSchema,
    name: z.string().trim().min(1).max(120),
    localizedNames: z.record(CatalogLocaleSchema, z.string().trim().min(1).max(120)).optional(),
    description: z.string().trim().max(500).optional(),
    localizedDescriptions: CatalogLocalizedTextMapSchema.optional(),
    ...catalogImages,
    package: ThMiniAppCatalogPackageSchema,
  })
  .passthrough();
export type ThMiniAppCatalogEntry = z.infer<typeof ThMiniAppCatalogEntrySchema>;

export const ThMiniAppCatalogDocumentSchema = z
  .object({
    schemaVersion: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    defaultLanguage: CatalogLocaleSchema,
    entries: z.array(ThMiniAppCatalogEntrySchema).max(10_000),
  })
  .passthrough()
  .superRefine((document, context) => {
    if (document.schemaVersion !== TH_MINI_APP_CATALOG_SCHEMA_VERSION) {
      context.addIssue({
        code: "custom",
        message: `Unsupported catalog schema version ${document.schemaVersion}.`,
        path: ["schemaVersion"],
      });
    }
    const seen = new Set<string>();
    for (const [index, entry] of document.entries.entries()) {
      if (seen.has(entry.miniAppId)) {
        context.addIssue({
          code: "custom",
          message: `Catalog contains duplicate miniAppId ${entry.miniAppId}.`,
          path: ["entries", index, "miniAppId"],
        });
      }
      seen.add(entry.miniAppId);
    }
  });
export type ThMiniAppCatalogDocument = z.infer<typeof ThMiniAppCatalogDocumentSchema>;

const ThMiniAppCatalogProvenanceSchema = z
  .object({
    sourceId: z.string().trim().min(1).max(160),
    sourceKind: ThMiniAppCatalogSourceKindSchema,
    sourceUrl: z.string().url().max(4_096),
  })
  .passthrough();
export type ThMiniAppCatalogProvenance = z.infer<typeof ThMiniAppCatalogProvenanceSchema>;

export const ThMiniAppCatalogSourceSchema = z
  .object({
    id: z.string().trim().min(1).max(160),
    kind: ThMiniAppCatalogSourceKindSchema,
    url: z.string().url().max(4_096),
    enabled: z.boolean(),
    status: ThMiniAppCatalogSourceStatusSchema,
    lastAttemptAt: z.string().datetime({ offset: true }).optional(),
    lastSuccessAt: z.string().datetime({ offset: true }).optional(),
    lastError: z.string().trim().max(2_000).optional(),
  })
  .passthrough();
export type ThMiniAppCatalogSource = z.infer<typeof ThMiniAppCatalogSourceSchema>;

export const ThMiniAppCatalogCandidateVersionSchema = z
  .object({
    version: ThMiniAppSemVerSchema,
    name: z.string().trim().min(1).max(120),
    localizedNames: z.record(CatalogLocaleSchema, z.string().trim().min(1).max(120)).optional(),
    description: z.string().trim().max(500).optional(),
    localizedDescriptions: CatalogLocalizedTextMapSchema.optional(),
    ...catalogImages,
    sizeBytes: z.number().int().positive().max(TH_MINI_APP_MAX_PACKAGE_BYTES),
    sourceIds: z.array(z.string().trim().min(1).max(160)).min(1),
  })
  .passthrough();
export type ThMiniAppCatalogCandidateVersion = z.infer<typeof ThMiniAppCatalogCandidateVersionSchema>;

export const ThMiniAppCatalogConflictSchema = z
  .object({
    code: z.literal("same_version_mismatch"),
    message: z.string().trim().min(1).max(2_000),
    version: ThMiniAppSemVerSchema,
    sourceIds: z.array(z.string().trim().min(1).max(160)).min(2),
  })
  .passthrough();
export type ThMiniAppCatalogConflict = z.infer<typeof ThMiniAppCatalogConflictSchema>;

export const ThMiniAppCatalogCandidateSchema = z
  .object({
    miniAppId: ThMiniAppIdSchema,
    versions: z.array(ThMiniAppCatalogCandidateVersionSchema).min(1),
    selectedVersion: ThMiniAppSemVerSchema.optional(),
    conflict: ThMiniAppCatalogConflictSchema.optional(),
  })
  .passthrough();
export type ThMiniAppCatalogCandidate = z.infer<typeof ThMiniAppCatalogCandidateSchema>;

export const ThMiniAppCatalogSnapshotSchema = z
  .object({
    catalogRevision: z.number().int().nonnegative(),
    generatedAt: z.string().datetime({ offset: true }),
    defaultLanguage: CatalogLocaleSchema,
    sources: z.array(ThMiniAppCatalogSourceSchema),
    candidates: z.array(ThMiniAppCatalogCandidateSchema),
  })
  .passthrough();
export type ThMiniAppCatalogSnapshot = z.infer<typeof ThMiniAppCatalogSnapshotSchema>;

export const ThMiniAppCatalogMutationResultSchema = z
  .object({
    snapshot: ThMiniAppCatalogSnapshotSchema,
    changed: z.boolean(),
  })
  .passthrough();
export type ThMiniAppCatalogMutationResult = z.infer<typeof ThMiniAppCatalogMutationResultSchema>;

export const ThMiniAppCatalogChangedEventSchema = z
  .object({
    type: z.literal(TH_MINI_APP_CATALOG_CHANGED_EVENT_TYPE),
    catalogRevision: z.number().int().nonnegative(),
  })
  .passthrough();
export type ThMiniAppCatalogChangedEvent = z.infer<typeof ThMiniAppCatalogChangedEventSchema>;

export const ThMiniAppCatalogSourceCreateInputSchema = z
  .object({
    url: z.string().trim().url().max(4_096),
  })
  .passthrough();
export type ThMiniAppCatalogSourceCreateInput = z.infer<typeof ThMiniAppCatalogSourceCreateInputSchema>;

export const ThMiniAppCatalogSourceUpdateInputSchema = z
  .object({
    enabled: z.boolean(),
  })
  .passthrough();
export type ThMiniAppCatalogSourceUpdateInput = z.infer<typeof ThMiniAppCatalogSourceUpdateInputSchema>;

/** The single public store action; clients never supply package URLs. */
export const ThMiniAppStoreInstallInputSchema = z
  .object({
    instanceId: z.string().trim().min(1).max(160),
    miniAppId: ThMiniAppIdSchema,
    clientRequestId: z.string().trim().min(1).max(160),
    expectedRevision: z.number().int().positive().optional(),
    overwriteLocalChanges: z.boolean().default(false),
  })
  .passthrough();
export type ThMiniAppStoreInstallInput = z.infer<typeof ThMiniAppStoreInstallInputSchema>;

export const ThMiniAppStoreInstallResultSchema = z
  .object({
    app: ThMiniAppRecordSchema,
    created: z.boolean(),
    replayed: z.boolean().default(false),
  })
  .passthrough();
export type ThMiniAppStoreInstallResult = z.infer<typeof ThMiniAppStoreInstallResultSchema>;

export const ThMiniAppCatalogSourceActionSchema = z.enum(["add", "update", "remove", "refresh"]);
export type ThMiniAppCatalogSourceAction = z.infer<typeof ThMiniAppCatalogSourceActionSchema>;

export const ThMiniAppCatalogErrorCodeSchema = z.enum([
  "TH_MINI_APP_CATALOG_SOURCE_NOT_FOUND",
  "TH_MINI_APP_CATALOG_SOURCE_DUPLICATE",
  "TH_MINI_APP_CATALOG_SOURCE_IMMUTABLE",
  "TH_MINI_APP_CATALOG_SOURCE_INVALID",
  "TH_MINI_APP_CATALOG_REFRESH_FAILED",
  "TH_MINI_APP_STORE_ENTRY_NOT_FOUND",
  "TH_MINI_APP_STORE_ENTRY_CONFLICT",
  "TH_MINI_APP_STORE_CAPABILITY_UNAVAILABLE",
  "TH_MINI_APP_STORE_DOWNLOAD_FAILED",
  "TH_MINI_APP_STORE_DOWNLOAD_DIGEST_MISMATCH",
  "TH_MINI_APP_STORE_DOWNLOAD_SIZE_MISMATCH",
  "TH_MINI_APP_STORE_MANIFEST_MISMATCH",
  "TH_MINI_APP_STORE_DOWNGRADE",
  "TH_MINI_APP_STORE_VERSION_CONFLICT",
  "TH_MINI_APP_STORE_LOCAL_MODIFICATIONS",
  "TH_MINI_APP_STORE_OPERATION_CONFLICT",
]);
export type ThMiniAppCatalogErrorCode = z.infer<typeof ThMiniAppCatalogErrorCodeSchema>;

const LOOPBACK_HOSTNAMES = new Set(["localhost", "localhost.localdomain"]);

function normalizeHostname(hostname: string) {
  return hostname.trim().toLowerCase().replace(/^\[|\]$/g, "");
}

function isLoopbackLiteral(hostname: string) {
  const value = normalizeHostname(hostname);
  return LOOPBACK_HOSTNAMES.has(value) || value === "::1" || /^127(?:\.\d{1,3}){3}$/.test(value);
}

function isPrivateIpv4(hostname: string) {
  const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(hostname);
  if (!match) return false;
  const [a, b] = [Number(match[1]), Number(match[2])];
  if ([a, b, Number(match[3]), Number(match[4])].some((value) => value > 255)) return false;
  return a === 0 || a === 10 || a === 127 || (a === 100 && b >= 64 && b <= 127)
    || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)
    || (a === 198 && (b === 18 || b === 19)) || a >= 224;
}

function isPrivateIpv6(hostname: string) {
  const value = normalizeHostname(hostname);
  if (!value.includes(":")) return false;
  if (value === "::" || value === "::1") return true;
  const first = value.split(":")[0];
  if (!first) return value.startsWith("::ffff:") || /^[0-9a-f]*:0*:[0-9a-f]+$/i.test(value);
  const prefix = Number.parseInt(first, 16);
  return Number.isFinite(prefix) && ((prefix & 0xfe00) === 0xfc00 || (prefix & 0xffc0) === 0xfe80);
}

export function isThMiniAppLoopbackHostname(hostname: string) {
  return isLoopbackLiteral(hostname);
}

export function isThMiniAppPrivateHostname(hostname: string) {
  const value = normalizeHostname(hostname);
  return isPrivateIpv4(value) || isPrivateIpv6(value);
}

/** Pure URL policy shared by catalog and package retrieval. DNS checks happen at fetch time. */
export function isAllowedThMiniAppStoreUrl(input: string, options: { allowLoopbackDev?: boolean } = {}) {
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    return false;
  }
  if (url.username || url.password) return false;
  const loopback = isLoopbackLiteral(url.hostname);
  if (loopback) return Boolean(options.allowLoopbackDev) && (url.protocol === "http:" || url.protocol === "https:");
  if (url.protocol !== "https:") return false;
  if (isPrivateIpv4(normalizeHostname(url.hostname)) || isPrivateIpv6(normalizeHostname(url.hostname))) return false;
  return true;
}

export function resolveThMiniAppCatalogText(
  input: { defaultValue?: string; localized?: Record<string, string> },
  locale?: string,
): string | undefined {
  if (locale) {
    const exact = input.localized?.[locale];
    if (exact) return exact;
    const language = locale.split(/[-_]/)[0]?.toLowerCase();
    if (language) {
      const match = Object.entries(input.localized || {}).find(([key]) => key.toLowerCase() === language || key.toLowerCase().startsWith(`${language}-`));
      if (match?.[1]) return match[1];
    }
  }
  return input.defaultValue;
}

export type ThMiniAppStoreCandidateState =
  | "install"
  | "update"
  | "current"
  | "conflict"
  | "downgrade"
  | "archived"
  | "unavailable";

export function selectedThMiniAppStoreVersion(candidate: ThMiniAppCatalogCandidate): ThMiniAppCatalogCandidateVersion | undefined {
  if (candidate.conflict || !candidate.selectedVersion) return undefined;
  return candidate.versions.find((entry) => entry.version === candidate.selectedVersion);
}

export function findInstalledStoreApp(apps: readonly ThMiniAppRecord[], miniAppId: string) {
  return apps.find((app) => app.storeOrigin?.miniAppId === miniAppId);
}

export function thMiniAppStoreCandidateState(
  candidate: ThMiniAppCatalogCandidate,
  installed: ThMiniAppRecord | undefined,
): ThMiniAppStoreCandidateState {
  if (candidate.conflict) return "conflict";
  const selected = selectedThMiniAppStoreVersion(candidate);
  if (!selected) return "unavailable";
  if (!installed?.storeOrigin) return "install";
  if (installed.status === "archived") return "archived";
  if (installed.storeOrigin.version === selected.version) {
    return installed.storeOrigin.locallyModified ? "update" : "current";
  }
  const comparison = compareThMiniAppSemVer(selected.version, installed.storeOrigin.version);
  if (comparison < 0) return "downgrade";
  if (comparison === 0) return "conflict";
  return "update";
}

export function thMiniAppStoreCandidateSources(
  candidate: ThMiniAppCatalogCandidate,
  sources: readonly ThMiniAppCatalogSource[],
): ThMiniAppCatalogSource[] {
  const version = selectedThMiniAppStoreVersion(candidate);
  const sourceIds = candidate.conflict?.sourceIds || version?.sourceIds || candidate.versions[0]?.sourceIds || [];
  const byId = new Map(sources.map((source) => [source.id, source]));
  return sourceIds.flatMap((sourceId) => {
    const source = byId.get(sourceId);
    return source ? [source] : [];
  });
}

export function thMiniAppStoreCandidateLabel(
  candidate: ThMiniAppCatalogCandidate,
  locale: string | undefined,
) {
  const version = selectedThMiniAppStoreVersion(candidate) || candidate.versions[0];
  if (!version) {
    return {
      name: candidate.miniAppId,
      description: undefined,
    };
  }
  return {
    name: resolveThMiniAppCatalogText({
      defaultValue: version.name,
      localized: version.localizedNames,
    }, locale) || candidate.miniAppId,
    description: resolveThMiniAppCatalogText({
      defaultValue: version.description,
      localized: version.localizedDescriptions,
    }, locale),
  };
}

export function canActOnThMiniAppStoreCandidate(state: ThMiniAppStoreCandidateState) {
  return state === "install" || state === "update";
}

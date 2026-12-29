import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import {
  DEFAULT_TH_MINI_APP_OFFICIAL_CATALOG_URL,
  TH_MINI_APP_OFFICIAL_CATALOG_SOURCE_ID,
  ThMiniAppCatalogDocumentSchema,
  isAllowedThMiniAppStoreUrl,
  isThMiniAppLoopbackHostname,
  isThMiniAppPrivateHostname,
  type ThMiniAppCatalogCandidate,
  type ThMiniAppCatalogCandidateVersion,
  type ThMiniAppCatalogDocument,
  type ThMiniAppCatalogEntry,
  type ThMiniAppCatalogSource,
  type ThMiniAppCatalogSnapshot,
} from "@task-handoff/protocol/th-mini-app-catalog";
import { compareThMiniAppSemVer } from "@task-handoff/th-mini-app-protocol";
import type { ThMiniAppResolvedCatalogEntry } from "@task-handoff/protocol/th-mini-app-store-internal";

export const TH_MINI_APP_CATALOG_MAX_DOCUMENT_BYTES = 4 * 1024 * 1024;
export const TH_MINI_APP_CATALOG_FETCH_TIMEOUT_MS = 15_000;
export const TH_MINI_APP_CATALOG_MAX_REDIRECTS = 3;

export type ThMiniAppCatalogLookup = (
  hostname: string,
) => Promise<readonly { address: string }[]>;

export class ThMiniAppCatalogError extends Error {
  readonly code: string;
  readonly statusCode: number;

  constructor(code: string, message: string, statusCode = 400) {
    super(message);
    this.name = "ThMiniAppCatalogError";
    this.code = code;
    this.statusCode = statusCode;
  }
}

export type ThMiniAppCatalogLoadedSource = {
  source: ThMiniAppCatalogSource;
  document?: ThMiniAppCatalogDocument;
};

export type ThMiniAppCatalogAggregate = {
  defaultLanguage: string;
  candidates: ThMiniAppCatalogCandidate[];
  resolved: Map<string, ThMiniAppResolvedCatalogEntry>;
};

export function officialThMiniAppCatalogUrl() {
  return process.env.TASK_HANDOFF_TH_MINI_APP_OFFICIAL_CATALOG_URL?.trim() || DEFAULT_TH_MINI_APP_OFFICIAL_CATALOG_URL;
}

export function officialThMiniAppCatalogSource(): ThMiniAppCatalogSource {
  return {
    id: TH_MINI_APP_OFFICIAL_CATALOG_SOURCE_ID,
    kind: "official",
    url: officialThMiniAppCatalogUrl(),
    enabled: true,
    status: "pending",
  };
}

function allowLoopbackDevUrl(options: { allowLoopbackDev?: boolean } = {}) {
  return options.allowLoopbackDev ?? process.env.TASK_HANDOFF_TH_MINI_APP_STORE_ALLOW_LOOPBACK === "1";
}

/** Normalizes a catalog source URL so duplicate checks compare the same origin and path. */
export function normalizeThMiniAppCatalogSourceUrl(
  input: string,
  options: { allowLoopbackDev?: boolean } = {},
): string {
  let url: URL;
  try {
    url = new URL(input.trim());
  } catch {
    throw new ThMiniAppCatalogError("TH_MINI_APP_CATALOG_SOURCE_INVALID", "Catalog URL is invalid.");
  }
  if (url.username || url.password) {
    throw new ThMiniAppCatalogError("TH_MINI_APP_CATALOG_SOURCE_INVALID", "Catalog URL must not contain credentials.");
  }
  url.hash = "";
  if ((url.protocol === "https:" && url.port === "443") || (url.protocol === "http:" && url.port === "80")) {
    url.port = "";
  }
  const normalized = url.toString();
  if (!isAllowedThMiniAppStoreUrl(normalized, { allowLoopbackDev: allowLoopbackDevUrl(options) })) {
    throw new ThMiniAppCatalogError(
      "TH_MINI_APP_CATALOG_SOURCE_INVALID",
      "Catalog URL must use HTTPS and must not target credentials or a private network.",
    );
  }
  return normalized;
}

function normalizedCatalogEntry(entry: ThMiniAppCatalogEntry): ThMiniAppCatalogEntry {
  return {
    miniAppId: entry.miniAppId,
    version: entry.version,
    name: entry.name,
    ...(entry.localizedNames ? { localizedNames: entry.localizedNames } : {}),
    ...(entry.description ? { description: entry.description } : {}),
    ...(entry.localizedDescriptions ? { localizedDescriptions: entry.localizedDescriptions } : {}),
    ...(entry.iconUrl ? { iconUrl: entry.iconUrl } : {}),
    ...(entry.imageUrl ? { imageUrl: entry.imageUrl } : {}),
    package: {
      url: entry.package.url,
      digest: entry.package.digest,
      sizeBytes: entry.package.sizeBytes,
    },
  };
}

export function parseThMiniAppCatalogDocument(
  input: unknown,
  options: { allowLoopbackDev?: boolean } = {},
): ThMiniAppCatalogDocument {
  const parsed = ThMiniAppCatalogDocumentSchema.safeParse(input);
  if (!parsed.success) {
    throw new ThMiniAppCatalogError(
      "TH_MINI_APP_CATALOG_SOURCE_INVALID",
      `Catalog document is invalid: ${parsed.error.message}`,
    );
  }
  const allowLoopback = allowLoopbackDevUrl(options);
  for (const entry of parsed.data.entries) {
    if (!isAllowedThMiniAppStoreUrl(entry.package.url, { allowLoopbackDev: allowLoopback })) {
      throw new ThMiniAppCatalogError(
        "TH_MINI_APP_CATALOG_SOURCE_INVALID",
        `Catalog package URL for ${entry.miniAppId}@${entry.version} must use HTTPS and a public host.`,
      );
    }
  }
  return {
    schemaVersion: parsed.data.schemaVersion,
    defaultLanguage: parsed.data.defaultLanguage,
    entries: parsed.data.entries.map(normalizedCatalogEntry),
  };
}

async function assertPublicFetchTarget(
  url: URL,
  options: { allowLoopbackDev?: boolean; lookupImpl?: ThMiniAppCatalogLookup } = {},
) {
  if (!isAllowedThMiniAppStoreUrl(url.toString(), { allowLoopbackDev: allowLoopbackDevUrl(options) })) {
    throw new ThMiniAppCatalogError(
      "TH_MINI_APP_CATALOG_SOURCE_INVALID",
      "Catalog URL must use HTTPS and must not target credentials or a private network.",
    );
  }
  const hostname = url.hostname.replace(/^\[|\]$/g, "");
  if (isThMiniAppLoopbackHostname(hostname)) return;
  if (isIP(hostname)) {
    if (isThMiniAppPrivateHostname(hostname)) {
      throw new ThMiniAppCatalogError("TH_MINI_APP_CATALOG_SOURCE_INVALID", "Catalog URL must not target a private address.");
    }
    return;
  }
  let addresses: readonly { address: string }[];
  try {
    const resolve: (hostname: string) => Promise<readonly { address: string }[]> = options.lookupImpl
      ?? ((name) => lookup(name, { all: true, verbatim: true }));
    addresses = await resolve(hostname);
  } catch (error) {
    throw new ThMiniAppCatalogError(
      "TH_MINI_APP_CATALOG_REFRESH_FAILED",
      `Catalog host could not be resolved: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  if (!addresses.length || addresses.some(({ address }) => isThMiniAppPrivateHostname(address))) {
    throw new ThMiniAppCatalogError("TH_MINI_APP_CATALOG_SOURCE_INVALID", "Catalog URL resolves to a private network address.");
  }
}

async function readLimitedJsonResponse(response: Response, maxBytes: number) {
  const declaredLength = Number(response.headers.get("content-length") || 0);
  if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
    throw new ThMiniAppCatalogError("TH_MINI_APP_CATALOG_SOURCE_INVALID", "Catalog document exceeds the maximum size.");
  }
  if (!response.body) {
    const text = await response.text();
    if (Buffer.byteLength(text, "utf8") > maxBytes) {
      throw new ThMiniAppCatalogError("TH_MINI_APP_CATALOG_SOURCE_INVALID", "Catalog document exceeds the maximum size.");
    }
    return text;
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        throw new ThMiniAppCatalogError("TH_MINI_APP_CATALOG_SOURCE_INVALID", "Catalog document exceeds the maximum size.");
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks.map((chunk) => Buffer.from(chunk)), total).toString("utf8");
}

export async function fetchThMiniAppCatalogDocument(
  urlInput: string,
  options: {
    fetchImpl?: typeof fetch;
    allowLoopbackDev?: boolean;
    timeoutMs?: number;
    maxBytes?: number;
    maxRedirects?: number;
    lookupImpl?: ThMiniAppCatalogLookup;
  } = {},
): Promise<ThMiniAppCatalogDocument> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const maxBytes = options.maxBytes ?? TH_MINI_APP_CATALOG_MAX_DOCUMENT_BYTES;
  const maxRedirects = options.maxRedirects ?? TH_MINI_APP_CATALOG_MAX_REDIRECTS;
  let current: URL;
  try {
    current = new URL(normalizeThMiniAppCatalogSourceUrl(urlInput, options));
  } catch (error) {
    if (error instanceof ThMiniAppCatalogError) throw error;
    throw new ThMiniAppCatalogError("TH_MINI_APP_CATALOG_SOURCE_INVALID", "Catalog URL is invalid.");
  }
  for (let redirect = 0; redirect <= maxRedirects; redirect += 1) {
    await assertPublicFetchTarget(current, options);
    let response: Response;
    try {
      response = await fetchImpl(current, {
        method: "GET",
        headers: { accept: "application/json" },
        redirect: "manual",
        signal: AbortSignal.timeout(options.timeoutMs ?? TH_MINI_APP_CATALOG_FETCH_TIMEOUT_MS),
      });
    } catch (error) {
      throw new ThMiniAppCatalogError(
        "TH_MINI_APP_CATALOG_REFRESH_FAILED",
        `Catalog request failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    if (response.status >= 300 && response.status < 400) {
      response.body?.cancel().catch(() => undefined);
      const location = response.headers.get("location");
      if (!location || redirect === maxRedirects) {
        throw new ThMiniAppCatalogError("TH_MINI_APP_CATALOG_REFRESH_FAILED", "Catalog redirect could not be followed.");
      }
      try {
        current = new URL(location, current);
      } catch {
        throw new ThMiniAppCatalogError("TH_MINI_APP_CATALOG_REFRESH_FAILED", "Catalog redirect URL is invalid.");
      }
      continue;
    }
    if (!response.ok) {
      response.body?.cancel().catch(() => undefined);
      throw new ThMiniAppCatalogError("TH_MINI_APP_CATALOG_REFRESH_FAILED", `Catalog request failed with HTTP ${response.status}.`);
    }
    let raw: unknown;
    try {
      raw = JSON.parse(await readLimitedJsonResponse(response, maxBytes));
    } catch (error) {
      if (error instanceof ThMiniAppCatalogError) throw error;
      throw new ThMiniAppCatalogError("TH_MINI_APP_CATALOG_REFRESH_FAILED", "Catalog response is not valid JSON.");
    }
    return parseThMiniAppCatalogDocument(raw, options);
  }
  throw new ThMiniAppCatalogError("TH_MINI_APP_CATALOG_REFRESH_FAILED", "Catalog redirect limit exceeded.");
}

function sourceRank(source: ThMiniAppCatalogSource) {
  return source.kind === "official" ? 0 : 1;
}

function entryIdentity(entry: ThMiniAppCatalogEntry) {
  return `${entry.package.digest}\u0000${entry.package.sizeBytes}`;
}

export function aggregateThMiniAppCatalog(
  loaded: readonly ThMiniAppCatalogLoadedSource[],
  defaultLanguage = "zh-CN",
): ThMiniAppCatalogAggregate {
  const byMiniAppId = new Map<string, Array<{ source: ThMiniAppCatalogSource; entry: ThMiniAppCatalogEntry }>>();
  for (const { source, document } of loaded) {
    if (!source.enabled || !document) continue;
    for (const entry of document.entries) {
      const list = byMiniAppId.get(entry.miniAppId) ?? [];
      list.push({ source, entry });
      byMiniAppId.set(entry.miniAppId, list);
    }
  }
  const candidates: ThMiniAppCatalogCandidate[] = [];
  const resolved = new Map<string, ThMiniAppResolvedCatalogEntry>();
  for (const [miniAppId, entries] of [...byMiniAppId.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    const versionGroups = new Map<string, typeof entries>();
    for (const item of entries) {
      const group = versionGroups.get(item.entry.version) ?? [];
      group.push(item);
      versionGroups.set(item.entry.version, group);
    }
    const versions = [...versionGroups.entries()]
      .map(([version, items]) => {
        const representative = [...items].sort((left, right) => sourceRank(left.source) - sourceRank(right.source)
          || left.source.id.localeCompare(right.source.id)
          || left.entry.package.url.localeCompare(right.entry.package.url))[0].entry;
        const sourceIds = [...new Set(items.map((item) => item.source.id))].sort();
        return {
          version,
          name: representative.name,
          ...(representative.localizedNames ? { localizedNames: representative.localizedNames } : {}),
          ...(representative.description ? { description: representative.description } : {}),
          ...(representative.localizedDescriptions ? { localizedDescriptions: representative.localizedDescriptions } : {}),
          ...(representative.iconUrl ? { iconUrl: representative.iconUrl } : {}),
          ...(representative.imageUrl ? { imageUrl: representative.imageUrl } : {}),
          sizeBytes: representative.package.sizeBytes,
          sourceIds,
        } satisfies ThMiniAppCatalogCandidateVersion;
      })
      .sort((left, right) => compareThMiniAppSemVer(right.version, left.version) || right.version.localeCompare(left.version));
    const topVersion = versions[0]?.version;
    const topEntries = topVersion
      ? entries.filter((item) => compareThMiniAppSemVer(item.entry.version, topVersion) === 0)
        .sort((left, right) => sourceRank(left.source) - sourceRank(right.source)
          || left.source.id.localeCompare(right.source.id)
          || left.entry.package.url.localeCompare(right.entry.package.url))
      : [];
    const exactVersions = [...new Set(topEntries.map((item) => item.entry.version))];
    const packageIdentities = [...new Set(topEntries.map((item) => entryIdentity(item.entry)))];
    const sourceIds = [...new Set(topEntries.map((item) => item.source.id))].sort();
    let conflict: ThMiniAppCatalogCandidate["conflict"];
    if (topEntries.length > 1 && (exactVersions.length > 1 || packageIdentities.length > 1)) {
      conflict = {
        code: "same_version_mismatch",
        message: exactVersions.length > 1
          ? `Sources provide different exact versions with the same SemVer precedence (${exactVersions.join(", ")}).`
          : `Sources provide different package content for ${miniAppId}@${topVersion}.`,
        version: topVersion,
        sourceIds,
      };
    }
    if (!conflict && topEntries.length) {
      const winner = topEntries[0];
      const packageDigest = winner.entry.package.digest;
      const packageSize = winner.entry.package.sizeBytes;
      if (topEntries.some((item) => item.entry.package.digest !== packageDigest || item.entry.package.sizeBytes !== packageSize)) {
        conflict = {
          code: "same_version_mismatch",
          message: `Sources provide conflicting package metadata for ${miniAppId}@${winner.entry.version}.`,
          version: topVersion,
          sourceIds,
        };
      }
    }
    const provenance = conflict ? [] : topEntries.map(({ source }) => ({
      sourceId: source.id,
      sourceKind: source.kind,
      sourceUrl: source.url,
    })).filter((item, index, all) => all.findIndex((candidate) => candidate.sourceId === item.sourceId) === index);
    if (!conflict && topEntries.length) {
      const winner = topEntries[0].entry;
      resolved.set(miniAppId, {
        miniAppId,
        version: winner.version,
        name: winner.name,
        ...(winner.localizedNames ? { localizedNames: winner.localizedNames } : {}),
        ...(winner.description ? { description: winner.description } : {}),
        ...(winner.localizedDescriptions ? { localizedDescriptions: winner.localizedDescriptions } : {}),
        package: { ...winner.package },
        provenance,
      });
    }
    candidates.push({
      miniAppId,
      versions,
      ...(topVersion && !conflict ? { selectedVersion: topVersion } : {}),
      ...(conflict ? { conflict } : {}),
    });
  }
  const activeDocuments = loaded.filter((item) => item.source.enabled && item.document);
  const language = activeDocuments.find((item) => item.source.kind === "official" && item.document!.entries.length > 0)?.document?.defaultLanguage
    || activeDocuments.find((item) => item.document!.entries.length > 0)?.document?.defaultLanguage
    || activeDocuments.find((item) => item.source.kind === "official")?.document?.defaultLanguage
    || activeDocuments[0]?.document?.defaultLanguage
    || defaultLanguage;
  return { defaultLanguage: language, candidates, resolved };
}

export function projectCatalogSnapshot(input: {
  catalogRevision: number;
  generatedAt: string;
  defaultLanguage: string;
  loaded: readonly ThMiniAppCatalogLoadedSource[];
  aggregate: ThMiniAppCatalogAggregate;
}): ThMiniAppCatalogSnapshot {
  return {
    catalogRevision: input.catalogRevision,
    generatedAt: input.generatedAt,
    defaultLanguage: input.aggregate.defaultLanguage,
    sources: input.loaded.map(({ source }) => source),
    candidates: input.aggregate.candidates,
  };
}

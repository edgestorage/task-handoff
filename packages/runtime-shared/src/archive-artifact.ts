import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { createGunzip } from "node:zlib";
import { setTimeout as delay } from "node:timers/promises";
import { isTransientWindowsWriteError } from "@task-handoff/core/storage/atomic-write";
import { extract as extractTar, list as listTar, type ReadEntry } from "tar";

export const DEFAULT_ARCHIVE_MAX_BYTES = 512 * 1024 * 1024;
export const DEFAULT_ARCHIVE_MAX_ENTRIES = 100_000;
export const DEFAULT_ARCHIVE_MAX_EXTRACTED_BYTES = 2 * 1024 * 1024 * 1024;
export const DEFAULT_ARTIFACT_DOWNLOAD_TOTAL_TIMEOUT_MS = 10 * 60_000;
export const DEFAULT_ARTIFACT_DOWNLOAD_IDLE_TIMEOUT_MS = 60_000;
export const DEFAULT_ARTIFACT_REDIRECT_LIMIT = 8;

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const INTEGRITY_PATTERN = /^sha(256|512)-([A-Za-z0-9+/]+={0,2})$/;

export class ArchiveArtifactError extends Error {
  readonly code: string;
  readonly retryable: boolean;

  constructor(code: string, message: string, retryable = false) {
    super(message);
    this.name = "ArchiveArtifactError";
    this.code = code;
    this.retryable = retryable;
  }
}

export type ArchiveEntryType = "file" | "directory" | "symlink" | "hardlink";

export type ArchiveEntry = {
  path: string;
  type?: ArchiveEntryType;
};

export type ArchiveLimits = {
  maxArtifactBytes?: number;
  maxEntries?: number;
  maxExtractedBytes?: number;
};

export type ArchiveValidationOptions = ArchiveLimits & {
  /** Require every archive entry to live under this single top-level directory. */
  rootDirectory?: string;
  /** Keep only those paths, relative to rootDirectory. Directories may be omitted from this list. */
  includePrefixes?: string[];
};

export type ArtifactDownloadOptions = ArchiveLimits & {
  url: string;
  destination: string;
  fetcher?: typeof fetch;
  sha256?: string;
  integrity?: string;
  totalTimeoutMs?: number;
  idleTimeoutMs?: number;
  redirectLimit?: number;
  headers?: HeadersInit;
  onProgress?: (progress: { receivedBytes: number; totalBytes?: number }) => void;
};

export type ArtifactTextResponse = {
  status: number;
  body: string;
  etag?: string;
};

export function validArtifactIntegrity(value: string) {
  const match = INTEGRITY_PATTERN.exec(value);
  if (!match) return false;
  const digest = Buffer.from(match[2], "base64");
  return digest.length === (match[1] === "256" ? 32 : 64) && digest.toString("base64") === match[2];
}

export function sha256Buffer(value: Uint8Array | string) {
  return crypto.createHash("sha256").update(value).digest("hex");
}

export function sha256File(filePath: string) {
  return crypto.createHash("sha256").update(fs.readFileSync(filePath)).digest("hex");
}

export function safeRelativeArchivePath(value: string) {
  const normalized = value.replaceAll("\\", "/").replace(/^(?:\.\/)+/, "");
  if (!normalized || normalized.startsWith("/") || /^[a-zA-Z]:\//.test(normalized)) return undefined;
  const segments = normalized.split("/").filter((segment) => segment && segment !== ".");
  if (!segments.length || segments.some((segment) => segment === "..")) return undefined;
  return segments.join("/");
}

export function validateArchiveEntries(entries: ArchiveEntry[]) {
  const normalized: string[] = [];
  for (const entry of entries) {
    const safePath = safeRelativeArchivePath(entry.path);
    if (!safePath || entry.type === "symlink" || entry.type === "hardlink") {
      throw new ArchiveArtifactError("unsafe_archive", "The artifact contains an unsafe path or link.");
    }
    normalized.push(safePath);
  }
  return normalized;
}

function rootRelativePath(safePath: string, rootDirectory: string | undefined) {
  if (!rootDirectory) return safePath;
  if (safePath === rootDirectory) return "";
  const prefix = `${rootDirectory}/`;
  return safePath.startsWith(prefix) ? safePath.slice(prefix.length) : undefined;
}

function pathIncluded(relativePath: string, includePrefixes: string[] | undefined) {
  if (!includePrefixes?.length) return true;
  return includePrefixes.some((prefix) => {
    const normalized = prefix.replace(/^\/+|\/+$/g, "");
    return !normalized || relativePath === normalized || relativePath.startsWith(`${normalized}/`);
  });
}

function archiveEntryKind(entry: ReadEntry): ArchiveEntryType | undefined {
  if (["File", "OldFile", "ContiguousFile"].includes(entry.type)) return "file";
  if (["Directory", "GNUDumpDir"].includes(entry.type)) return "directory";
  if (entry.type === "SymbolicLink") return "symlink";
  if (entry.type === "Link") return "hardlink";
  return undefined;
}

/**
 * Builds a tar entry filter with the same traversal, link, duplicate, entry and
 * extracted-size limits for every managed artifact caller.
 */
export function createArchiveValidator(options: ArchiveValidationOptions = {}) {
  const maxEntries = options.maxEntries ?? DEFAULT_ARCHIVE_MAX_ENTRIES;
  const maxExtractedBytes = options.maxExtractedBytes ?? DEFAULT_ARCHIVE_MAX_EXTRACTED_BYTES;
  const rootDirectory = options.rootDirectory?.replace(/^\/+|\/+$/g, "");
  const paths = new Set<string>();
  let entries = 0;
  let extractedBytes = 0;
  return (entry: ReadEntry) => {
    if (entry.meta) return true;
    const kind = archiveEntryKind(entry);
    if (!kind) {
      throw new ArchiveArtifactError("unsafe_archive", `Archive contains unsupported entry type ${entry.type}.`);
    }
    if (entry.path.includes("\\") || entry.path.includes("\0")) {
      throw new ArchiveArtifactError("unsafe_archive", "The artifact contains an unsafe path.");
    }
    const [safePath] = validateArchiveEntries([{ path: entry.path, type: kind }]);
    const relativePath = rootRelativePath(safePath, rootDirectory);
    if (relativePath === undefined) {
      throw new ArchiveArtifactError("unsafe_archive", `Archive entry is outside the required ${rootDirectory}/ root.`);
    }
    if (!relativePath || !pathIncluded(relativePath, options.includePrefixes)) return false;
    if (paths.has(relativePath)) {
      throw new ArchiveArtifactError("unsafe_archive", `Archive contains duplicate path: ${relativePath}`);
    }
    paths.add(relativePath);
    entries += 1;
    if (entries > maxEntries) throw new ArchiveArtifactError("archive_too_large", "Artifact contains too many entries.");
    if (!Number.isSafeInteger(entry.size) || entry.size < 0) {
      throw new ArchiveArtifactError("unsafe_archive", "Artifact contains an invalid entry size.");
    }
    extractedBytes += entry.size;
    if (extractedBytes > maxExtractedBytes) {
      throw new ArchiveArtifactError("archive_too_large", "Extracted artifact exceeds the managed size limit.");
    }
    return true;
  };
}

export function canonicalHttpsArtifactUrl(value: string | URL) {
  try {
    const url = value instanceof URL ? new URL(value.toString()) : new URL(value.trim());
    if (url.protocol !== "https:" || !url.hostname || url.username || url.password || url.search || url.hash) return undefined;
    return url;
  } catch {
    return undefined;
  }
}

async function fetchHttpsResponse(
  url: string,
  fetcher: typeof fetch,
  init: RequestInit = {},
  redirectLimit = DEFAULT_ARTIFACT_REDIRECT_LIMIT,
) {
  let current = canonicalHttpsArtifactUrl(url);
  if (!current) {
    throw new ArchiveArtifactError(
      "invalid_artifact_url",
      "Managed artifacts require a canonical HTTPS URL without credentials, query strings, or fragments.",
    );
  }
  for (let redirects = 0; ; redirects += 1) {
    let response: Response;
    try {
      response = await fetcher(current.toString(), { ...init, redirect: "manual" });
    } catch (error) {
      throw new ArchiveArtifactError("download_failed", error instanceof Error ? error.message : String(error), true);
    }
    if (response.url && !canonicalHttpsArtifactUrl(response.url)) {
      throw new ArchiveArtifactError("invalid_artifact_url", "Managed artifacts must not resolve to an unsafe URL.");
    }
    if (!REDIRECT_STATUSES.has(response.status)) return response;
    if (redirects >= redirectLimit) {
      await response.body?.cancel().catch(() => undefined);
      throw new ArchiveArtifactError("download_failed", "The artifact download exceeded the redirect limit.", true);
    }
    const location = response.headers.get("location");
    if (!location) {
      await response.body?.cancel().catch(() => undefined);
      throw new ArchiveArtifactError("download_failed", "The artifact download returned a redirect without a location.", true);
    }
    let next: URL;
    try {
      next = new URL(location, current);
    } catch {
      await response.body?.cancel().catch(() => undefined);
      throw new ArchiveArtifactError("download_failed", "The artifact download returned an invalid redirect location.", true);
    }
    await response.body?.cancel().catch(() => undefined);
    current = canonicalHttpsArtifactUrl(next);
    if (!current) {
      throw new ArchiveArtifactError("invalid_artifact_url", "Managed artifacts must not redirect to an unsafe URL.");
    }
  }
}

async function readLimitedBody(response: Response, maxBytes: number) {
  const stream = response.body;
  if (stream) {
    const reader = stream.getReader();
    const chunks: Buffer[] = [];
    let total = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined);
        throw new ArchiveArtifactError("artifact_too_large", `Artifact response exceeds the ${maxBytes}-byte limit.`);
      }
      chunks.push(Buffer.from(value));
    }
    return Buffer.concat(chunks);
  }
  const buffer = Buffer.from(await response.arrayBuffer());
  if (buffer.byteLength > maxBytes) {
    throw new ArchiveArtifactError("artifact_too_large", `Artifact response exceeds the ${maxBytes}-byte limit.`);
  }
  return buffer;
}

export async function fetchHttpsArtifactResponse(options: {
  url: string;
  fetcher?: typeof fetch;
  init?: RequestInit;
  redirectLimit?: number;
}) {
  return fetchHttpsResponse(options.url, options.fetcher ?? fetch, options.init ?? {}, options.redirectLimit);
}

export async function fetchHttpsText(options: {
  url: string;
  fetcher?: typeof fetch;
  headers?: HeadersInit;
  maxBytes?: number;
  timeoutMs?: number;
  redirectLimit?: number;
}): Promise<ArtifactTextResponse> {
  const response = await fetchHttpsResponse(options.url, options.fetcher ?? fetch, {
    headers: options.headers,
    signal: AbortSignal.timeout(options.timeoutMs ?? 10_000),
  }, options.redirectLimit);
  if (response.status === 304) return { status: 304, body: "" };
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined);
    throw new ArchiveArtifactError("download_failed", `Artifact request failed with HTTP ${response.status}.`, true);
  }
  const body = (await readLimitedBody(response, options.maxBytes ?? 1024 * 1024)).toString("utf8");
  const etag = response.headers.get("etag") || undefined;
  return { status: response.status, body, ...(etag ? { etag } : {}) };
}

export async function downloadVerifiedArtifact(options: ArtifactDownloadOptions) {
  if (options.integrity && !validArtifactIntegrity(options.integrity)) {
    throw new ArchiveArtifactError("invalid_artifact_integrity", "The managed artifact integrity value is invalid.");
  }
  const integrityMatch = options.integrity?.match(/^(sha256|sha512)-(.+)$/);
  const algorithm = integrityMatch?.[1] || "sha256";
  const expected = integrityMatch?.[2] || options.sha256;
  if (!expected || (!integrityMatch && !/^[a-f0-9]{64}$/i.test(expected))) {
    throw new ArchiveArtifactError("invalid_artifact_integrity", "Managed artifacts require an exact SHA-256 or SRI checksum.");
  }

  const maxBytes = options.maxArtifactBytes ?? DEFAULT_ARCHIVE_MAX_BYTES;
  const totalTimeoutMs = options.totalTimeoutMs ?? DEFAULT_ARTIFACT_DOWNLOAD_TOTAL_TIMEOUT_MS;
  const idleTimeoutMs = options.idleTimeoutMs ?? DEFAULT_ARTIFACT_DOWNLOAD_IDLE_TIMEOUT_MS;
  const controller = new AbortController();
  let timedOut: "total" | "idle" | undefined;
  let idleTimer: ReturnType<typeof setTimeout> | undefined;
  let rejectTimeout = (_error: ArchiveArtifactError) => {};
  const timeout = new Promise<never>((_resolve, reject) => { rejectTimeout = reject; });
  const timeoutError = () => new ArchiveArtifactError(
    "download_timeout",
    timedOut === "idle"
      ? `Artifact download received no data for ${idleTimeoutMs}ms.`
      : `Artifact download timed out after ${totalTimeoutMs}ms.`,
    true,
  );
  const fail = (kind: "total" | "idle") => {
    if (timedOut) return;
    timedOut = kind;
    rejectTimeout(timeoutError());
    controller.abort();
  };
  const totalTimer = setTimeout(() => fail("total"), Math.max(1, totalTimeoutMs));
  totalTimer.unref?.();
  const resetIdle = () => {
    if (timedOut) return;
    if (idleTimer) clearTimeout(idleTimer);
    idleTimer = setTimeout(() => fail("idle"), Math.max(1, idleTimeoutMs));
    idleTimer.unref?.();
  };
  resetIdle();

  let fd: number | undefined;
  let iterator: AsyncIterator<Uint8Array> | undefined;
  try {
    const response = await Promise.race([
      fetchHttpsResponse(options.url, options.fetcher ?? fetch, {
        headers: options.headers,
        signal: controller.signal,
      }, options.redirectLimit),
      timeout,
    ]);
    if (!response.ok || !response.body) {
      throw new ArchiveArtifactError("download_failed", `Artifact download failed with HTTP ${response.status}.`, true);
    }
    const declaredLength = Number(response.headers.get("content-length"));
    if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
      throw new ArchiveArtifactError("artifact_too_large", "Artifact exceeds the managed download limit.");
    }
    fd = fs.openSync(options.destination, "wx", 0o600);
    const hash = crypto.createHash(algorithm);
    let received = 0;
    iterator = (response.body as unknown as AsyncIterable<Uint8Array>)[Symbol.asyncIterator]();
    for (;;) {
      resetIdle();
      const next = await Promise.race([iterator.next(), timeout]);
      resetIdle();
      if (next.done) break;
      const chunk = next.value;
      received += chunk.byteLength;
      if (received > maxBytes) {
        throw new ArchiveArtifactError("artifact_too_large", "Artifact exceeds the managed download limit.");
      }
      fs.writeSync(fd, chunk);
      hash.update(chunk);
      options.onProgress?.({
        receivedBytes: received,
        ...(Number.isFinite(declaredLength) && declaredLength > 0 ? { totalBytes: declaredLength } : {}),
      });
    }
    const actual = integrityMatch ? hash.digest("base64") : hash.digest("hex");
    if (integrityMatch ? actual !== expected : actual.toLowerCase() !== expected.toLowerCase()) {
      throw new ArchiveArtifactError("checksum_mismatch", "Artifact checksum does not match the signed manifest.");
    }
    return { bytes: received, sha256: algorithm === "sha256" ? actual : undefined };
  } catch (error) {
    if (timedOut) throw timeoutError();
    throw error;
  } finally {
    clearTimeout(totalTimer);
    if (idleTimer) clearTimeout(idleTimer);
    if (timedOut) {
      try { void iterator?.return?.().catch(() => undefined); } catch {}
    }
    if (fd !== undefined) fs.closeSync(fd);
  }
}

async function pipeGzipTarball(artifactPath: string, target: NodeJS.WritableStream, timeoutMs: number) {
  const source = fs.createReadStream(artifactPath).pipe(createGunzip());
  const timer = setTimeout(() => source.destroy(new Error(`Archive decompression timed out after ${timeoutMs}ms.`)), timeoutMs);
  timer.unref?.();
  try {
    await consumeArchiveStream(source, target);
  } finally {
    clearTimeout(timer);
  }
}

async function consumeArchiveStream(source: NodeJS.ReadableStream & AsyncIterable<Buffer>, target: NodeJS.WritableStream) {
  let targetError: unknown;
  let cleanupCompletionListeners = () => {};
  const completed = new Promise<void>((resolve) => {
    const complete = () => {
      cleanupCompletionListeners();
      resolve();
    };
    const fail = (error: unknown) => {
      targetError = error;
      destroyReadable(source, error);
      complete();
    };
    cleanupCompletionListeners = () => {
      target.off("error", fail);
      target.off("close", complete);
      target.off("finish", complete);
      target.off("end", complete);
    };
    target.once("error", fail);
    target.once("close", complete);
    target.once("finish", complete);
    target.once("end", complete);
  });
  try {
    for await (const chunk of source) {
      if (targetError) throw targetError;
      if (!target.write(chunk)) await waitForDrain(target);
    }
    if (targetError) throw targetError;
    target.end();
    await completed;
    if (targetError) throw targetError;
  } catch (error) {
    abortWritable(target, error);
    throw error;
  } finally {
    cleanupCompletionListeners();
  }
}

function waitForDrain(target: NodeJS.WritableStream) {
  return new Promise<void>((resolve, reject) => {
    const cleanup = () => {
      target.off("drain", drained);
      target.off("error", failed);
      target.off("close", closed);
    };
    const drained = () => {
      cleanup();
      resolve();
    };
    const failed = (error: unknown) => {
      cleanup();
      reject(error);
    };
    const closed = () => {
      cleanup();
      reject(new ArchiveArtifactError("archive_extraction_failed", "Archive parser closed before accepting the complete stream."));
    };
    target.once("drain", drained);
    target.once("error", failed);
    target.once("close", closed);
  });
}

function destroyReadable(source: NodeJS.ReadableStream, error: unknown) {
  const destroy = (source as NodeJS.ReadableStream & { destroy?: (error?: Error) => void }).destroy;
  if (typeof destroy === "function") destroy.call(source, error instanceof Error ? error : new Error(String(error)));
}

function abortWritable(target: NodeJS.WritableStream, error: unknown) {
  const abort = (target as NodeJS.WritableStream & { abort?: (error?: Error) => void }).abort;
  if (typeof abort === "function") abort.call(target, error instanceof Error ? error : new Error(String(error)));
}

export async function inspectTarGzArtifact(artifactPath: string, options: ArchiveValidationOptions & { timeoutMs?: number } = {}) {
  const validate = createArchiveValidator(options);
  const entries: string[] = [];
  let extractedBytes = 0;
  const parser = listTar({
    strict: true,
    maxMetaEntrySize: 1024 * 1024,
    filter: (_entryPath, entry) => {
      const included = validate(entry as ReadEntry);
      if (included && !(entry as ReadEntry).meta) {
        const parsed = entry as ReadEntry;
        const [safePath] = validateArchiveEntries([{ path: parsed.path, type: archiveEntryKind(parsed) }]);
        const relativePath = rootRelativePath(safePath, options.rootDirectory?.replace(/^\/+|\/+$/g, ""));
        if (relativePath && archiveEntryKind(parsed) === "file") {
          entries.push(relativePath);
          extractedBytes += parsed.size || 0;
        }
      }
      return included;
    },
  });
  await pipeGzipTarball(artifactPath, parser, options.timeoutMs ?? 60_000);
  return { entries: entries.sort(), extractedBytes };
}

export async function extractTarGzArtifact(
  artifactPath: string,
  destination: string,
  options: ArchiveValidationOptions & { timeoutMs?: number } = {},
) {
  const rootDirectory = options.rootDirectory?.replace(/^\/+|\/+$/g, "");
  const validate = createArchiveValidator(options);
  const unpack = extractTar({
    cwd: destination,
    strict: true,
    preservePaths: false,
    preserveOwner: false,
    chmod: false,
    strip: rootDirectory ? 1 : 0,
    maxDepth: 100,
    unlink: true,
    maxMetaEntrySize: 1024 * 1024,
    filter: (_entryPath, entry) => validate(entry as ReadEntry),
  });
  await pipeGzipTarball(artifactPath, unpack, options.timeoutMs ?? 5 * 60_000);
}

export function listExtractedFiles(root: string, current = root): string[] {
  const directory = fs.lstatSync(current);
  if (directory.isSymbolicLink() || !directory.isDirectory()) {
    throw new ArchiveArtifactError("unsafe_archive", "Archive root must be a real directory.");
  }
  const values: string[] = [];
  for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
    const absolute = path.join(current, entry.name);
    const relative = path.relative(root, absolute);
    const stat = fs.lstatSync(absolute);
    if (stat.isSymbolicLink()) {
      throw new ArchiveArtifactError("unsafe_archive", "Extracted archive contains a symbolic link.");
    }
    if (stat.isDirectory()) values.push(...listExtractedFiles(root, absolute));
    else if (stat.isFile()) values.push(relative.split(path.sep).join("/"));
    else throw new ArchiveArtifactError("unsafe_archive", "Extracted archive contains an unsupported file type.");
  }
  return values.sort();
}

type DirectoryOptions = {
  platform?: NodeJS.Platform;
  wait?: (milliseconds: number) => Promise<void>;
  log?: (message: string) => void;
};

async function directoryExists(directory: string) {
  try {
    await fs.promises.lstat(directory);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}

async function renameDirectory(source: string, destination: string, phase: string, budget: number, options: DirectoryOptions) {
  const windows = (options.platform ?? process.platform) === "win32";
  let waited = 0;
  let backoff = 100;
  for (;;) {
    if (await directoryExists(destination)) throw new Error(`[${phase}] Destination already exists: ${destination}`);
    try {
      await fs.promises.rename(source, destination);
      return;
    } catch (error) {
      if (!windows || !isTransientWindowsWriteError(error)) throw error;
      const code = (error as NodeJS.ErrnoException).code;
      if (waited >= budget) {
        throw new Error(`[${phase}] ${code} after ${waited}ms of retries. Close programs using the app and retry. ${error}`, { cause: error });
      }
      const milliseconds = Math.min(backoff, budget - waited);
      options.log?.(`[${phase}] ${code}, retrying in ${milliseconds}ms (${waited}ms waited)`);
      await (options.wait ?? delay)(milliseconds);
      waited += milliseconds;
      backoff = Math.min(backoff * 2, 2_000);
    }
  }
}

export async function cleanupDirectory(directory: string, options: DirectoryOptions = {}) {
  try {
    await fs.promises.rm(directory, {
      recursive: true, force: true, maxRetries: (options.platform ?? process.platform) === "win32" ? 3 : 0, retryDelay: 100,
    });
  } catch (error) {
    options.log?.(`[cleanup] Warning: could not remove ${directory}: ${error}`);
  }
}

export async function replaceDirectoryAtomically(target: string, staging: string, options: DirectoryOptions & { backupPrefix?: string } = {}) {
  const parent = path.dirname(target);
  await fs.promises.mkdir(parent, { recursive: true, mode: 0o700 });
  const previous = `${target}.${options.backupPrefix || "previous"}-${crypto.randomUUID()}`;
  const hadTarget = await directoryExists(target);
  let candidate = staging;
  if (hadTarget && (options.platform ?? process.platform) === "win32") {
    candidate = path.join(path.dirname(staging), "ready");
    await renameDirectory(staging, candidate, "prepare", 30_000, options);
  }
  if (hadTarget) await renameDirectory(target, previous, "backup", 30_000, options);
  try {
    await renameDirectory(candidate, target, "replace", hadTarget ? 700 : 30_000, options);
  } catch (error) {
    if (!hadTarget) throw error;
    try {
      await renameDirectory(previous, target, "rollback", 30_000, options);
    } catch (rollback) {
      throw new AggregateError([error, rollback], `${error}; rollback failed: ${rollback}. Recovery path: ${previous}`);
    }
    throw new Error(`${error}; previous installation restored.`, { cause: error });
  }
  if (hadTarget) await cleanupDirectory(previous, options);
}
